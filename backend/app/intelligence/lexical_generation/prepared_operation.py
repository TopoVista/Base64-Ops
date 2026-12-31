"""Dormant adapter for a single, explicitly requested prepared lexical corpus.

The server caller, not this adapter, must establish authorization, source
redaction and immutable source provenance. This API never reads a workspace,
invokes a provider, executes code, creates a database or retries a write.
"""
from __future__ import annotations

from collections.abc import Sequence
from typing import Protocol

from app.intelligence.lexical_generation.models import (
    MAX_CHUNKS,
    CorpusProof,
    GenerationConflict,
    GenerationIntegrityError,
    GenerationReceipt,
    GenerationScope,
    LexicalChunk,
    Reservation,
    WriterPermit,
    corpus_proof,
    validate_request_id,
    validate_revision,
)


class PreparedGenerationWriter(Protocol):
    async def reserve(
        self, scope: GenerationScope, request_id: str, *, requested_revision: str | None = None
    ) -> Reservation: ...

    async def stage_and_publish(
        self, permit: WriterPermit, revision: str, chunks: Sequence[LexicalChunk], *, truncated: bool
    ) -> GenerationReceipt: ...


def _check_receipt(
    receipt: GenerationReceipt, request_id: str, revision: str, proof: CorpusProof, truncated: bool
) -> None:
    validate_request_id(receipt.generation_id)
    if receipt.request_id != request_id or receipt.revision != revision:
        raise GenerationIntegrityError("Receipt does not match the exact requested revision")
    if receipt.state not in {"reserved", "staging", "ready", "empty"}:
        raise GenerationIntegrityError("Invalid receipt state")
    if receipt.state in {"ready", "empty"} and (
        receipt.proof != proof
        or receipt.truncated is not truncated
        or (receipt.state == "empty") != (proof.chunk_count == 0)
    ):
        raise GenerationConflict("Recorded corpus does not match this prepared request")


async def publish_prepared_generation(
    store: PreparedGenerationWriter,
    scope: GenerationScope,
    request_id: str,
    revision: str,
    chunks: Sequence[LexicalChunk],
    *,
    truncated: bool,
) -> GenerationReceipt:
    """Return recorded exact receipt, not a live read-health or provenance verdict.

    Duplicate requests return their existing receipt only; a staging/reserved
    receipt may outlive its process and is not a promise work is continuing.
    Storage failures propagate. Caller may perform an explicit exact receipt
    read, but must not retry this operation automatically or guess its outcome.
    """
    if not isinstance(scope, GenerationScope):
        raise ValueError("Expected authorized server scope")
    validate_request_id(request_id)
    validate_revision(revision)
    if type(truncated) is not bool or len(chunks) > MAX_CHUNKS:
        raise ValueError("Prepared corpus must be bounded and truncation explicit")
    frozen = tuple(chunks)
    proof = corpus_proof(frozen)
    reservation = await store.reserve(scope, request_id, requested_revision=revision)
    receipt = reservation.receipt
    _check_receipt(receipt, request_id, revision, proof, truncated)
    permit = reservation.permit
    if permit is None:
        return receipt
    if (
        receipt.state != "reserved"
        or permit.scope != scope
        or permit.request_id != request_id
        or permit.generation_id != receipt.generation_id
        or permit.requested_revision != revision
    ):
        raise GenerationIntegrityError("Writer permit does not match the requested generation")
    published = await store.stage_and_publish(permit, revision, frozen, truncated=truncated)
    _check_receipt(published, request_id, revision, proof, truncated)
    if published.generation_id != receipt.generation_id or published.state not in {"ready", "empty"}:
        raise GenerationIntegrityError("No exact completed generation was published")
    return published
