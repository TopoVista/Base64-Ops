"""Dormant, read-only projection of one explicitly selected lexical generation.

No database construction, runtime callers, repository discovery or raw text output.
The caller must supply an already-authorized server-owned scope and exact revision.
"""
from __future__ import annotations

import re
from collections import Counter
from dataclasses import dataclass
from typing import Literal, Protocol

from app.intelligence.lexical_generation.models import (
    MAX_CHUNKS,
    CorpusProof,
    GenerationReceipt,
    GenerationScope,
    LexicalChunk,
    corpus_proof,
    validate_request_id,
    validate_revision,
)

MAX_DISPLAY_SOURCES = 50
MAX_DISPLAY_LABEL_LENGTH = 160
_SAFE_LABEL = re.compile(r"[A-Za-z0-9][A-Za-z0-9_./-]{0,159}")
_CONFIDENTIAL_LABEL = re.compile(r"credential|secret|password|token|private[_-]?key|\.pem$|\.key$", re.I)

ProjectionStatus = Literal[
    "not_found", "not_complete", "revision_mismatch", "unavailable", "verified", "verified_empty_generation"
]


class CompleteGenerationReader(Protocol):
    """Read-only boundary; the existing dormant store satisfies this protocol."""

    async def get_receipt(self, scope: GenerationScope, request_id: str) -> GenerationReceipt | None: ...

    async def read_complete(self, scope: GenerationScope, request_id: str) -> tuple[LexicalChunk, ...] | None: ...


@dataclass(frozen=True, slots=True)
class RecordedReceipt:
    """Persisted metadata observed before revalidation; not proof of readability."""

    request_id: str
    generation_id: str
    recorded_state: Literal["reserved", "staging", "ready", "empty"]
    recorded_revision: str | None


@dataclass(frozen=True, slots=True)
class SourceSummary:
    source_index: int
    display_name: str | None
    chunk_count: int


@dataclass(frozen=True, slots=True)
class VerifiedManifest:
    generation_id: str
    stored_revision: str
    chunk_count: int
    canonical_corpus_bytes: int
    corpus_digest: str
    distinct_sources_in_generation: int
    omitted_source_summaries: int
    coverage: Literal["truncated", "no_truncation_recorded"]
    sources: tuple[SourceSummary, ...]


@dataclass(frozen=True, slots=True)
class KnowledgeReadProjection:
    status: ProjectionStatus
    recorded_receipt: RecordedReceipt | None = None
    verified_manifest: VerifiedManifest | None = None


def _recorded(receipt: GenerationReceipt, request_id: str) -> RecordedReceipt:
    if not isinstance(receipt, GenerationReceipt) or receipt.request_id != request_id:
        raise ValueError("Invalid receipt identity")
    validate_request_id(receipt.generation_id)
    if receipt.state not in ("reserved", "staging", "ready", "empty"):
        raise ValueError("Invalid receipt state")
    if receipt.revision is not None:
        validate_revision(receipt.revision)
    if receipt.state in ("ready", "empty"):
        if (
            not isinstance(receipt.proof, CorpusProof)
            or type(receipt.truncated) is not bool
            or receipt.revision is None
        ):
            raise ValueError("Incomplete published receipt")
        if (receipt.state == "empty") != (receipt.proof.chunk_count == 0):
            raise ValueError("Inconsistent empty generation")
    return RecordedReceipt(receipt.request_id, receipt.generation_id, receipt.state, receipt.revision)


def _display_label(source: str, approved_names: frozenset[str]) -> str | None:
    # Even repository-relative file names can be confidential. No default disclosure,
    # no guessing from file contents, and no hashing of individual private paths.
    if (
        source not in approved_names
        or len(source) > MAX_DISPLAY_LABEL_LENGTH
        or not _SAFE_LABEL.fullmatch(source)
        or any(part.startswith(".") for part in source.split("/"))
        or _CONFIDENTIAL_LABEL.search(source)
    ):
        return None
    return source


def _summarize(
    receipt: GenerationReceipt,
    chunks: tuple[LexicalChunk, ...],
    approved_names: frozenset[str],
) -> VerifiedManifest:
    if not isinstance(chunks, tuple) or len(chunks) > MAX_CHUNKS:
        raise ValueError("Unbounded generation result")
    proof = corpus_proof(chunks)
    if receipt.proof != proof or receipt.revision is None or type(receipt.truncated) is not bool:
        raise ValueError("Manifest proof mismatch")
    counts = Counter(chunk.source for chunk in chunks)
    # User-selected, explicitly approved names can be displayed. Stable ordinal labels
    # are sufficient for all other sources; no paths or raw corpus strings leave here.
    summaries = tuple(
        SourceSummary(index, _display_label(source, approved_names), count)
        for index, (source, count) in enumerate(sorted(counts.items())[:MAX_DISPLAY_SOURCES], 1)
    )
    return VerifiedManifest(
        generation_id=receipt.generation_id,
        stored_revision=receipt.revision,
        chunk_count=proof.chunk_count,
        canonical_corpus_bytes=proof.byte_count,
        corpus_digest=proof.digest,
        distinct_sources_in_generation=len(counts),
        omitted_source_summaries=len(counts) - len(summaries),
        coverage="truncated" if receipt.truncated else "no_truncation_recorded",
        sources=summaries,
    )


async def project_generation(
    reader: CompleteGenerationReader,
    scope: GenerationScope,
    request_id: str,
    expected_revision: str,
    *,
    approved_source_names: frozenset[str] = frozenset(),
) -> KnowledgeReadProjection:
    """Return metadata only for a pinned, reverified complete generation.

    A read failure is unknown, not an empty corpus. Exact receipt identity is
    checked both before and after the existing complete read. Scope is supplied by
    the already-authorized server caller; this function grants no access itself.
    The raw chunks remain internal to this bounded proof check.
    """
    if not isinstance(scope, GenerationScope):
        raise ValueError("Expected an authorized generation scope")
    validate_request_id(request_id)
    validate_revision(expected_revision)
    if not isinstance(approved_source_names, frozenset) or len(approved_source_names) > MAX_CHUNKS or any(
        not isinstance(name, str) or len(name) > 512 for name in approved_source_names
    ):
        raise ValueError("Invalid explicit source disclosure list")
    recorded = None
    try:
        receipt = await reader.get_receipt(scope, request_id)
        if receipt is None:
            return KnowledgeReadProjection("not_found")
        recorded = _recorded(receipt, request_id)
        if receipt.state not in ("ready", "empty"):
            return KnowledgeReadProjection("not_complete", recorded)
        if receipt.revision != expected_revision:
            return KnowledgeReadProjection("revision_mismatch", recorded)
        chunks = await reader.read_complete(scope, request_id)
        if chunks is None:
            return KnowledgeReadProjection("unavailable", recorded)
        manifest = _summarize(receipt, chunks, approved_source_names)
        after = await reader.get_receipt(scope, request_id)
        if after != receipt:
            return KnowledgeReadProjection("unavailable", recorded)
        return KnowledgeReadProjection(
            "verified" if manifest.chunk_count else "verified_empty_generation", recorded, manifest
        )
    except Exception:
        # Storage failures, interrupted reads and invalid proofs are not exposed as
        # exception text, stale source counts, or verified empty results. Async task
        # cancellation is not swallowed (CancelledError inherits BaseException).
        return KnowledgeReadProjection("unavailable", recorded)
