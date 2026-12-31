"""Explicitly activated Mongo store for isolated immutable lexical generations.

No imports or callers from existing app runtime. No provider, checkout, task queue,
session writes, legacy index reads, automatic retry/reclaim, or cleanup.
"""

from __future__ import annotations

import secrets
from collections.abc import Sequence
from typing import Any, cast
from uuid import uuid4

from pymongo import ReadPreference, ReturnDocument
from pymongo.errors import DuplicateKeyError
from pymongo.read_concern import ReadConcern
from pymongo.write_concern import WriteConcern

from app.intelligence.lexical_generation.models import (
    MAX_CHUNKS,
    MAX_GENERATIONS,
    CorpusProof,
    GenerationConflict,
    GenerationIntegrityError,
    GenerationReceipt,
    GenerationScope,
    LexicalChunk,
    Reservation,
    State,
    WriterPermit,
    corpus_proof,
    validate_request_id,
    validate_revision,
)
from app.utils.datetime import utc_now


class LexicalGenerationStore:
    """The caller supplies already-authorized scope and an explicit DB boundary."""

    manifest_collection = "lexical_generation_manifests"
    chunk_collection = "lexical_generation_chunks"

    def __init__(self, db: Any) -> None:
        options = {
            "write_concern": WriteConcern(w="majority"),
            "read_concern": ReadConcern("majority"),
            "read_preference": ReadPreference.PRIMARY,
        }
        self._manifests = db[self.manifest_collection].with_options(**options)
        self._chunks = db[self.chunk_collection].with_options(**options)
        self._ready = False

    async def ensure_indexes(self) -> None:
        """Dormant: future explicit activation must also integrate Mongo epoch readiness."""
        self._ready = False
        await self._manifests.create_index(
            [("userId", 1), ("requestId", 1)], unique=True, name="lexgen_request_once"
        )
        await self._manifests.create_index(
            [("userId", 1), ("sessionId", 1), ("slot", 1)], unique=True, name="lexgen_bounded_slots"
        )
        await self._manifests.create_index(
            [("userId", 1), ("sessionId", 1)],
            unique=True,
            partialFilterExpression={"active": True},
            name="lexgen_one_active",
        )
        await self._chunks.create_index(
            [("userId", 1), ("sessionId", 1), ("generationId", 1), ("ordinal", 1)],
            unique=True,
            name="lexgen_ordinal_once",
        )
        self._ready = True

    def _require_ready(self) -> None:
        if not self._ready:
            raise GenerationConflict("Generation store indexes are not verified")

    @staticmethod
    def _identity(scope: GenerationScope, request_id: str) -> dict[str, str]:
        validate_request_id(request_id)
        return {**scope.fields(), "requestId": request_id}

    @staticmethod
    def _receipt(row: dict[str, Any]) -> GenerationReceipt:
        state = row["state"]
        if state not in {"reserved", "staging", "ready", "empty"}:
            raise GenerationIntegrityError("Unknown manifest state")
        requested_revision = row.get("requestedRevision")
        request_kind = row.get("requestKind")
        # New reservations carry an explicit independent kind, so Mongo's
        # missing/null equality cannot silently turn a bound operation unbound.
        if "requestKind" not in row:
            if "requestedRevision" in row:
                raise GenerationIntegrityError("Missing request kind for revision marker")
            # Historical unmarked rows cannot attest their original request kind.
        elif request_kind == "revision_bound":
            if requested_revision is None:
                raise GenerationIntegrityError("Bound request revision marker is missing or null")
        elif request_kind != "legacy_unbound" or requested_revision is not None:
            raise GenerationIntegrityError("Invalid request kind or revision marker")
        if requested_revision is not None:
            try:
                validate_revision(requested_revision)
                if row.get("revision") != requested_revision:
                    raise ValueError("Request and receipt revisions differ")
            except (ValueError, TypeError) as exc:
                raise GenerationIntegrityError("Invalid request revision binding") from exc
        proof = None
        if state in {"ready", "empty"}:
            try:
                proof = CorpusProof(row["chunkCount"], row["byteCount"], row["corpusDigest"])
                validate_revision(row["revision"])
                if (state == "empty") != (proof.chunk_count == 0) or type(row["truncated"]) is not bool:
                    raise ValueError("Inconsistent published manifest")
            except (KeyError, ValueError, TypeError) as exc:
                raise GenerationIntegrityError("Invalid published manifest") from exc
        return GenerationReceipt(
            request_id=row["requestId"],
            generation_id=row["generationId"],
            state=cast(State, state),
            created_at=row["createdAt"],
            updated_at=row["updatedAt"],
            revision=row.get("revision"),
            proof=proof,
            truncated=row.get("truncated") if proof is not None else None,
        )

    async def _existing(
        self, scope: GenerationScope, request_id: str, requested_revision: str | None
    ) -> Reservation | None:
        row = await self._manifests.find_one({"userId": scope.user_id, "requestId": request_id})
        if row is None:
            return None
        if any(row.get(key) != value for key, value in scope.fields().items()):
            raise GenerationConflict("Request ID is already bound to a different scope")
        receipt = self._receipt(row)
        if row.get("requestedRevision") != requested_revision:
            raise GenerationConflict("Request ID is already bound to a different revision contract")
        # A duplicate can read the receipt but can never recover the write permit.
        return Reservation(receipt, None)

    async def reserve(
        self, scope: GenerationScope, request_id: str, *, requested_revision: str | None = None
    ) -> Reservation:
        self._require_ready()
        validate_request_id(request_id)
        if requested_revision is not None:
            validate_revision(requested_revision)
        existing = await self._existing(scope, request_id, requested_revision)
        if existing is not None:
            return existing
        # Unique slots bound retained generations per session, including incomplete
        # ones. No expiry or count-then-insert claim of atomicity.
        session_key = {"userId": scope.user_id, "sessionId": scope.session_id}
        slots = await self._manifests.find(session_key, {"slot": 1}).limit(MAX_GENERATIONS).to_list(MAX_GENERATIONS)
        used = {row["slot"] for row in slots}
        slot = next((n for n in range(MAX_GENERATIONS) if n not in used), None)
        if slot is None:
            raise GenerationConflict("Retained generation cap reached; no index started")
        now = utc_now()
        generation_id = str(uuid4())
        token = secrets.token_urlsafe(32)
        document = {
            **self._identity(scope, request_id),
            "generationId": generation_id,
            "slot": slot,
            "state": "reserved",
            "active": True,
            "requestKind": "revision_bound" if requested_revision is not None else "legacy_unbound",
            "writerToken": token,
            "createdAt": now,
            "updatedAt": now,
            **(
                {"requestedRevision": requested_revision, "revision": requested_revision}
                if requested_revision is not None else {}
            ),
        }
        try:
            await self._manifests.insert_one(document)
        except DuplicateKeyError:
            # Unique request/slot/active constraints arbitrate simultaneous writers.
            existing = await self._existing(scope, request_id, requested_revision)
            if existing is not None:
                return existing
            raise GenerationConflict("Another generation is active or reserved this slot") from None
        return Reservation(
            self._receipt(document), WriterPermit(scope, request_id, generation_id, token, requested_revision)
        )

    async def get_receipt(self, scope: GenerationScope, request_id: str) -> GenerationReceipt | None:
        """Read exact metadata only; never list latest, retry, reclaim, or expose permits."""
        self._require_ready()
        row = await self._manifests.find_one(self._identity(scope, request_id))
        return self._receipt(row) if row is not None else None

    @staticmethod
    def _chunk_identity(scope: GenerationScope, generation_id: str, revision: str) -> dict[str, str]:
        return {**scope.fields(), "generationId": generation_id, "revision": revision}

    async def _verified_chunks(
        self,
        scope: GenerationScope,
        generation_id: str,
        revision: str,
        expected: CorpusProof,
    ) -> tuple[LexicalChunk, ...]:
        # Read the entire bounded exact-generation set, never any legacy/latest data.
        query = {**scope.fields(), "generationId": generation_id}
        rows = await self._chunks.find(query).sort("ordinal", 1).limit(MAX_CHUNKS + 1).to_list(MAX_CHUNKS + 1)
        if len(rows) != expected.chunk_count or any(
            type(row.get("ordinal")) is not int or row["ordinal"] != i or row.get("revision") != revision
            for i, row in enumerate(rows)
        ):
            raise GenerationIntegrityError("Generation chunk count or ordinals do not match")
        try:
            chunks = tuple(
                LexicalChunk(row["source"], row["text"], row["lineStart"], row["lineEnd"]) for row in rows
            )
            actual = corpus_proof(chunks)
        except (KeyError, ValueError, TypeError) as exc:
            raise GenerationIntegrityError("Invalid stored generation chunk") from exc
        if actual != expected:
            raise GenerationIntegrityError("Generation corpus hash or byte count does not match")
        return chunks

    async def stage_and_publish(
        self,
        permit: WriterPermit,
        revision: str,
        chunks: Sequence[LexicalChunk],
        *,
        truncated: bool,
    ) -> GenerationReceipt:
        self._require_ready()
        validate_revision(revision)
        if permit.requested_revision is not None and permit.requested_revision != revision:
            raise GenerationConflict("Writer revision differs from the reserved request")
        if type(truncated) is not bool:
            raise ValueError("Truncation must be explicit")
        # Freeze and validate before reserving the one staging transition.
        if len(chunks) > MAX_CHUNKS:
            raise ValueError("Generation chunk cap exceeded")
        staged = tuple(chunks)
        proof = corpus_proof(staged)
        identity = {
            **self._identity(permit.scope, permit.request_id),
            "generationId": permit.generation_id,
            "writerToken": permit.token,
            "requestedRevision": permit.requested_revision,
            "requestKind": "revision_bound" if permit.requested_revision is not None else "legacy_unbound",
            "active": True,
        }
        now = utc_now()
        pinned = {
            "revision": revision,
            "chunkCount": proof.chunk_count,
            "byteCount": proof.byte_count,
            "corpusDigest": proof.digest,
            "truncated": truncated,
        }
        prior = await self._manifests.find_one_and_update(
            {**identity, "state": "reserved", "revision": permit.requested_revision},
            {"$set": {**pinned, "state": "staging", "updatedAt": now}},
            return_document=ReturnDocument.AFTER,
        )
        if prior is None:
            raise GenerationConflict("Writer no longer owns the single staging transition")
        if staged:
            # An interruption may leave some rows, but never a published manifest.
            # No application-level replay or delete, even if the result is unknown.
            await self._chunks.insert_many(
                [
                    {
                        **self._chunk_identity(permit.scope, permit.generation_id, revision),
                        "ordinal": ordinal,
                        **chunk.fields(),
                    }
                    for ordinal, chunk in enumerate(staged)
                ],
                ordered=True,
            )
        await self._verified_chunks(permit.scope, permit.generation_id, revision, proof)
        published = await self._manifests.find_one_and_update(
            {**identity, **pinned, "state": "staging"},
            {
                "$set": {"state": "ready" if staged else "empty", "active": False, "updatedAt": utc_now()},
                "$unset": {"writerToken": ""},
            },
            return_document=ReturnDocument.AFTER,
        )
        if published is None:
            raise GenerationConflict("Generation was not published by this writer")
        return self._receipt(published)

    async def read_complete(self, scope: GenerationScope, request_id: str) -> tuple[LexicalChunk, ...] | None:
        """Internal bounded reader pins one published generation, or returns unavailable."""
        receipt = await self.get_receipt(scope, request_id)
        if receipt is None or receipt.state not in {"ready", "empty"}:
            return None
        if receipt.proof is None or receipt.revision is None:
            raise GenerationIntegrityError("Published manifest has no exact proof")
        validate_revision(receipt.revision)
        return await self._verified_chunks(scope, receipt.generation_id, receipt.revision, receipt.proof)
