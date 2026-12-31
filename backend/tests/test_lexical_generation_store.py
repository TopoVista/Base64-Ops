"""Synthetic database contract tests; no live database or providers."""
from __future__ import annotations

import asyncio
from copy import deepcopy
from dataclasses import replace
from uuid import uuid4

import pytest
from pymongo.errors import DuplicateKeyError

from app.intelligence.lexical_generation.models import (
    MAX_CHUNKS,
    MAX_CORPUS_BYTES,
    MAX_GENERATIONS,
    GenerationConflict,
    GenerationIntegrityError,
    GenerationScope,
    LexicalChunk,
    corpus_proof,
)
from app.intelligence.lexical_generation.prepared_operation import publish_prepared_generation
from app.intelligence.lexical_generation.store import LexicalGenerationStore

SCOPE = GenerationScope("owner", "session", "repo", "main")
REV = "a" * 40
CHUNKS = (LexicalChunk("src/a.py", "answer = 42", 1, 1), LexicalChunk("src/b.py", "print(answer)", 3, 3))


def matches(row, query):
    return all(row.get(key) == value for key, value in query.items())


class Cursor:
    def __init__(self, rows):
        self.rows = deepcopy(rows)

    def sort(self, key, _direction):
        self.rows.sort(key=lambda row: row[key])
        return self

    def limit(self, size):
        self.rows = self.rows[:size]
        return self

    async def to_list(self, size):
        await asyncio.sleep(0)
        return self.rows[:size]


class Collection:
    def __init__(self, manifests):
        self.manifests = manifests
        self.rows = []
        self.indexes = []
        self.options = None
        self.interrupt_insert = self.corrupt_insert = self.lose_publish_response = self.stop_publish = False
        self.fail_index = False
        self.insert_started = None
        self.resume_insert = None

    def with_options(self, **options):
        self.options = options
        return self

    async def create_index(self, keys, **kwargs):
        if self.fail_index:
            raise OSError("synthetic index-init failure")
        self.indexes.append((keys, kwargs))

    async def find_one(self, query):
        await asyncio.sleep(0)
        return next((deepcopy(row) for row in self.rows if matches(row, query)), None)

    def find(self, query, _projection=None):
        return Cursor([row for row in self.rows if matches(row, query)])

    async def insert_one(self, row):
        await asyncio.sleep(0)
        if self.manifests:
            for existing in self.rows:
                if existing["userId"] != row["userId"]:
                    continue
                if existing["requestId"] == row["requestId"]:
                    raise DuplicateKeyError("request unique")
                if existing["sessionId"] == row["sessionId"] and (
                    existing["slot"] == row["slot"] or (existing["active"] and row["active"])
                ):
                    raise DuplicateKeyError("session reservation unique")
        self.rows.append(deepcopy(row))

    async def insert_many(self, rows, *, ordered):
        assert ordered
        for row in rows:
            await asyncio.sleep(0)
            self.rows.append(deepcopy(row))
            if self.insert_started is not None and self.resume_insert is not None:
                self.insert_started.set()
                await self.resume_insert.wait()
            if self.corrupt_insert:
                self.rows[-1]["text"] = "corrupted"
            if self.interrupt_insert:
                raise OSError("synthetic partial chunk insert")

    async def find_one_and_update(self, query, update, *, return_document):
        assert return_document
        await asyncio.sleep(0)
        publishing = update["$set"]["state"] in {"ready", "empty"}
        if publishing and self.stop_publish:
            return None
        for row in self.rows:
            if matches(row, query):
                row.update(deepcopy(update["$set"]))
                for key in update.get("$unset", {}):
                    row.pop(key, None)
                if publishing and self.lose_publish_response:
                    raise OSError("synthetic lost response after publish")
                return deepcopy(row)
        return None


class DB:
    def __init__(self):
        self.manifests = Collection(True)
        self.chunks = Collection(False)

    def __getitem__(self, key):
        return {"lexical_generation_manifests": self.manifests, "lexical_generation_chunks": self.chunks}[key]


async def setup():
    db = DB()
    store = LexicalGenerationStore(db)
    await store.ensure_indexes()
    return db, store


async def publish(store, chunks=CHUNKS, *, truncated=False):
    r = await store.reserve(SCOPE, str(uuid4()))
    assert r.permit is not None
    return await store.stage_and_publish(r.permit, REV, chunks, truncated=truncated)


def test_exact_digest_and_bounds():
    proof = corpus_proof(CHUNKS)
    assert proof == corpus_proof(CHUNKS)
    assert proof.digest != corpus_proof(tuple(reversed(CHUNKS))).digest
    for altered in (replace(CHUNKS[0], text="x"), replace(CHUNKS[0], source="c"), replace(CHUNKS[0], line_end=2)):
        assert proof != corpus_proof((altered, CHUNKS[1]))
    with pytest.raises(ValueError, match="chunk cap"):
        corpus_proof((CHUNKS[0],) * (MAX_CHUNKS + 1))
    large = LexicalChunk("a", "x" * 16_384, 1, 1)
    with pytest.raises(ValueError, match="byte cap"):
        corpus_proof((large,) * (MAX_CORPUS_BYTES // 16_384 + 1))
    assert corpus_proof(()).chunk_count == 0


@pytest.mark.parametrize("source", ["../foo", "/foo", "C:/foo", "a\\b", "a//b", "a/./b"])
def test_relative_source_labels(source):
    with pytest.raises(ValueError):
        LexicalChunk(source, "x", 1, 1)


async def test_explicit_index_readiness_and_majority():
    db = DB()
    store = LexicalGenerationStore(db)
    with pytest.raises(GenerationConflict):
        await store.reserve(SCOPE, str(uuid4()))
    db.chunks.fail_index = True
    with pytest.raises(OSError):
        await store.ensure_indexes()
    with pytest.raises(GenerationConflict):
        await store.reserve(SCOPE, str(uuid4()))
    db.chunks.fail_index = False
    await store.ensure_indexes()
    assert db.manifests.options["write_concern"].document == {"w": "majority"}
    assert db.chunks.options["read_concern"].level == "majority"
    assert any(kw.get("partialFilterExpression") == {"active": True} for _, kw in db.manifests.indexes)


async def test_same_key_race_one_writer_and_exact_replay():
    db, store = await setup()
    key = str(uuid4())
    a, b = await asyncio.gather(store.reserve(SCOPE, key), store.reserve(SCOPE, key))
    permits = [r.permit for r in (a, b) if r.permit is not None]
    assert len(permits) == 1
    assert a.receipt.generation_id == b.receipt.generation_id
    assert await store.read_complete(SCOPE, key) is None
    ready = await store.stage_and_publish(permits[0], REV, CHUNKS, truncated=False)
    assert ready.proof == corpus_proof(CHUNKS)
    assert await store.read_complete(SCOPE, key) == CHUNKS
    assert (await store.reserve(SCOPE, key)).permit is None
    assert "writerToken" not in db.manifests.rows[0]
    with pytest.raises(GenerationConflict):
        await store.stage_and_publish(permits[0], REV, CHUNKS, truncated=False)


async def test_exact_scope_mismatch_and_other_owner():
    _, store = await setup()
    key = str(uuid4())
    await store.reserve(SCOPE, key)
    for wrong in (
        replace(SCOPE, session_id="different"),
        replace(SCOPE, branch="different"),
        replace(SCOPE, repository_id="different"),
    ):
        with pytest.raises(GenerationConflict):
            await store.reserve(wrong, key)
        assert await store.get_receipt(wrong, key) is None
        assert await store.read_complete(wrong, key) is None
    other = replace(SCOPE, user_id="other")
    assert await store.get_receipt(other, key) is None
    assert (await store.reserve(other, key)).permit is not None


async def test_active_constraint_and_storage_cap():
    db, store = await setup()
    result = await asyncio.gather(
        store.reserve(SCOPE, str(uuid4())),
        store.reserve(SCOPE, str(uuid4())),
        return_exceptions=True,
    )
    r = next(item for item in result if not isinstance(item, BaseException))
    assert sum(isinstance(item, GenerationConflict) for item in result) == 1
    await store.stage_and_publish(r.permit, REV, CHUNKS, truncated=False)
    for _ in range(MAX_GENERATIONS - 1):
        await publish(store)
    with pytest.raises(GenerationConflict, match="cap"):
        await store.reserve(SCOPE, str(uuid4()))
    assert len(db.manifests.rows) == MAX_GENERATIONS
    assert len(db.chunks.rows) == MAX_GENERATIONS * len(CHUNKS)


async def test_partial_interruption_is_invisible_and_prior_ready_preserved():
    db, store = await setup()
    prior = await publish(store)
    r = await store.reserve(SCOPE, str(uuid4()))
    db.chunks.interrupt_insert = True
    with pytest.raises(OSError):
        await store.stage_and_publish(r.permit, REV, CHUNKS, truncated=False)
    restarted = LexicalGenerationStore(db)
    await restarted.ensure_indexes()
    status = await restarted.get_receipt(SCOPE, r.receipt.request_id)
    assert status.state == "staging" and status.proof is None
    assert await restarted.read_complete(SCOPE, r.receipt.request_id) is None
    assert await restarted.read_complete(SCOPE, prior.request_id) == CHUNKS
    assert (await restarted.reserve(SCOPE, r.receipt.request_id)).permit is None
    with pytest.raises(GenerationConflict):
        await restarted.reserve(SCOPE, str(uuid4()))


async def test_lost_response_after_publish_exact_receipt():
    db, store = await setup()
    r = await store.reserve(SCOPE, str(uuid4()))
    db.manifests.lose_publish_response = True
    with pytest.raises(OSError):
        await store.stage_and_publish(r.permit, REV, CHUNKS, truncated=False)
    restarted = LexicalGenerationStore(db)
    await restarted.ensure_indexes()
    status = await restarted.get_receipt(SCOPE, r.receipt.request_id)
    assert status.state == "ready" and status.proof == corpus_proof(CHUNKS)
    assert await restarted.read_complete(SCOPE, status.request_id) == CHUNKS
    assert len(db.chunks.rows) == len(CHUNKS)


@pytest.mark.parametrize("mode", ["corrupt", "cas"])
async def test_failed_verification_or_cas_never_publishes(mode):
    db, store = await setup()
    r = await store.reserve(SCOPE, str(uuid4()))
    db.chunks.corrupt_insert = mode == "corrupt"
    db.manifests.stop_publish = mode == "cas"
    with pytest.raises(GenerationIntegrityError if mode == "corrupt" else GenerationConflict):
        await store.stage_and_publish(r.permit, REV, CHUNKS, truncated=False)
    assert await store.read_complete(SCOPE, r.receipt.request_id) is None
    with pytest.raises(GenerationConflict):
        await store.stage_and_publish(r.permit, REV, CHUNKS, truncated=False)


@pytest.mark.parametrize("corruption", ["text", "ordinal", "revision", "missing", "extra"])
async def test_read_refuses_corrupted_published_corpus(corruption):
    db, store = await setup()
    ready = await publish(store)
    if corruption == "text":
        db.chunks.rows[0]["text"] = "wrong"
    elif corruption == "ordinal":
        db.chunks.rows[0]["ordinal"] = False
    elif corruption == "revision":
        db.chunks.rows[0]["revision"] = "b" * 40
    elif corruption == "missing":
        db.chunks.rows.pop()
    else:
        db.chunks.rows.append({**db.chunks.rows[0], "ordinal": 3})
    with pytest.raises(GenerationIntegrityError):
        await store.read_complete(SCOPE, ready.request_id)


async def test_empty_truncated_and_history():
    _, store = await setup()
    first = await publish(store)
    second = await publish(store, (), truncated=True)
    assert second.state == "empty" and second.truncated is True
    assert await store.read_complete(SCOPE, second.request_id) == ()
    assert await store.read_complete(SCOPE, first.request_id) == CHUNKS


async def test_invalid_id_revision_and_forged_permit():
    db, store = await setup()
    with pytest.raises(ValueError):
        await store.reserve(SCOPE, "bad")
    r = await store.reserve(SCOPE, str(uuid4()))
    with pytest.raises(ValueError):
        await store.stage_and_publish(r.permit, "abc", CHUNKS, truncated=False)
    with pytest.raises(GenerationConflict):
        await store.stage_and_publish(replace(r.permit, token="wrong"), REV, CHUNKS, truncated=False)
    assert db.chunks.rows == []


async def test_concurrent_reader_sees_only_published_exact_generation():
    db, store = await setup()
    prior = await publish(store)
    request = await store.reserve(SCOPE, str(uuid4()))
    db.chunks.insert_started = asyncio.Event()
    db.chunks.resume_insert = asyncio.Event()
    task = asyncio.create_task(store.stage_and_publish(request.permit, REV, CHUNKS, truncated=False))
    try:
        await asyncio.wait_for(db.chunks.insert_started.wait(), 1)
        assert await store.read_complete(SCOPE, prior.request_id) == CHUNKS
        assert await store.read_complete(SCOPE, request.receipt.request_id) is None
    finally:
        db.chunks.resume_insert.set()
        ready = await task
    assert ready.state == "ready"
    assert await store.read_complete(SCOPE, ready.request_id) == CHUNKS
    assert await store.read_complete(SCOPE, prior.request_id) == CHUNKS


async def test_bound_reservation_has_revision_before_staging():
    db, store = await setup()
    key = str(uuid4())
    reserved = await store.reserve(SCOPE, key, requested_revision=REV)
    assert reserved.receipt.revision == REV
    assert reserved.receipt.state == "reserved"
    assert reserved.permit.requested_revision == REV
    assert (await store.get_receipt(SCOPE, key)).revision == REV
    for wrong in ("b" * 40, None):
        with pytest.raises(GenerationConflict, match="revision"):
            await store.reserve(SCOPE, key, requested_revision=wrong)
    with pytest.raises(GenerationConflict, match="revision"):
        await store.stage_and_publish(reserved.permit, "b" * 40, CHUNKS, truncated=False)
    with pytest.raises(GenerationConflict):
        await store.stage_and_publish(
            replace(reserved.permit, requested_revision=None), REV, CHUNKS, truncated=False
        )
    assert db.chunks.rows == []
    assert (await store.get_receipt(SCOPE, key)).state == "reserved"
    duplicate = await store.reserve(SCOPE, key, requested_revision=REV)
    assert duplicate.permit is None
    assert duplicate.receipt == reserved.receipt


async def test_legacy_unbound_receipt_cannot_be_rebound():
    db, store = await setup()
    key = str(uuid4())
    old = await store.reserve(SCOPE, key)
    with pytest.raises(GenerationConflict, match="revision"):
        await publish_prepared_generation(store, SCOPE, key, REV, CHUNKS, truncated=False)
    assert len(db.manifests.rows) == 1
    assert old.receipt.revision is None
    assert db.chunks.rows == []


async def test_prepared_duplicate_returns_exact_receipt_no_write():
    db, store = await setup()
    key = str(uuid4())
    first, second = await asyncio.gather(
        publish_prepared_generation(store, SCOPE, key, REV, CHUNKS, truncated=False),
        publish_prepared_generation(store, SCOPE, key, REV, CHUNKS, truncated=False),
    )
    assert first.generation_id == second.generation_id
    ready = await store.get_receipt(SCOPE, key)
    assert ready.state == "ready"
    assert ready.revision == REV
    assert ready.proof == corpus_proof(CHUNKS)
    assert len(db.manifests.rows) == 1
    assert len(db.chunks.rows) == len(CHUNKS)
    assert await publish_prepared_generation(store, SCOPE, key, REV, CHUNKS, truncated=False) == ready
    with pytest.raises(GenerationConflict, match="corpus"):
        await publish_prepared_generation(store, SCOPE, key, REV, CHUNKS[:1], truncated=False)
    with pytest.raises(GenerationConflict, match="corpus"):
        await publish_prepared_generation(store, SCOPE, key, REV, CHUNKS, truncated=True)
    assert len(db.chunks.rows) == len(CHUNKS)


async def test_competing_bound_revisions_cannot_acquire_permits():
    db, store = await setup()
    key = str(uuid4())
    results = await asyncio.gather(
        store.reserve(SCOPE, key, requested_revision=REV),
        store.reserve(SCOPE, key, requested_revision="b" * 40),
        return_exceptions=True,
    )
    assert sum(isinstance(result, GenerationConflict) for result in results) == 1
    assert sum(getattr(result, "permit", None) is not None for result in results) == 1
    assert len(db.manifests.rows) == 1
    assert db.chunks.rows == []


async def test_prepared_partial_and_lost_response_never_replay():
    db, store = await setup()
    prior = await publish_prepared_generation(store, SCOPE, str(uuid4()), REV, CHUNKS, truncated=False)
    key = str(uuid4())
    revision = "b" * 40
    db.chunks.interrupt_insert = True
    with pytest.raises(OSError):
        await publish_prepared_generation(store, SCOPE, key, revision, CHUNKS, truncated=False)
    assert len(db.chunks.rows) == len(CHUNKS) + 1
    db.chunks.interrupt_insert = False
    receipt = await publish_prepared_generation(store, SCOPE, key, revision, CHUNKS, truncated=False)
    assert receipt.state == "staging" and receipt.revision == revision
    assert await store.read_complete(SCOPE, key) is None
    assert await store.read_complete(SCOPE, prior.request_id) == CHUNKS
    assert len(db.chunks.rows) == len(CHUNKS) + 1
    other = replace(SCOPE, user_id="other")
    key = str(uuid4())
    db.manifests.lose_publish_response = True
    with pytest.raises(OSError):
        await publish_prepared_generation(store, other, key, revision, CHUNKS, truncated=True)
    db.manifests.lose_publish_response = False
    ready = await store.get_receipt(other, key)
    assert ready.state == "ready" and ready.revision == revision
    assert ready.truncated is True
    assert await store.get_receipt(SCOPE, key) is None
    count = len(db.chunks.rows)
    assert await publish_prepared_generation(store, other, key, revision, CHUNKS, truncated=True) == ready
    assert len(db.chunks.rows) == count


async def test_prepared_invalid_data_does_not_reserve():
    db, store = await setup()
    for revision, chunks, truncated in (
        ("abc", CHUNKS, False),
        (REV, CHUNKS, None),
        (REV, (CHUNKS[0],) * (MAX_CHUNKS + 1), False),
        (REV, ("invalid",), False),
    ):
        with pytest.raises(ValueError):
            await publish_prepared_generation(store, SCOPE, str(uuid4()), revision, chunks, truncated=truncated)
    assert db.manifests.rows == []
    assert db.chunks.rows == []


async def test_prepared_empty_distinct_from_missing_and_corrupt_marker():
    db, store = await setup()
    key = str(uuid4())
    empty = await publish_prepared_generation(store, SCOPE, key, REV, (), truncated=False)
    assert empty.state == "empty"
    assert await store.read_complete(SCOPE, key) == ()
    assert await store.read_complete(SCOPE, str(uuid4())) is None
    db.manifests.rows[0]["revision"] = "b" * 40
    with pytest.raises(GenerationIntegrityError, match="revision binding"):
        await store.get_receipt(SCOPE, key)


@pytest.mark.parametrize("damage", ["missing", "null", "missing-kind", "null-kind"])
async def test_bound_kind_and_marker_corruption_refused(damage):
    db, store = await setup()
    key = str(uuid4())
    reservation = await store.reserve(SCOPE, key, requested_revision=REV)
    row = db.manifests.rows[0]
    assert row["requestKind"] == "revision_bound"
    if damage == "missing":
        row.pop("requestedRevision")
    elif damage == "null":
        row["requestedRevision"] = None
    elif damage == "missing-kind":
        row.pop("requestKind")
    else:
        row["requestKind"] = None
    with pytest.raises(GenerationIntegrityError):
        await store.get_receipt(SCOPE, key)
    with pytest.raises(GenerationIntegrityError):
        await store.reserve(SCOPE, key)
    with pytest.raises(GenerationConflict):
        await store.stage_and_publish(
            replace(reservation.permit, requested_revision=None), REV, CHUNKS, truncated=False
        )
    assert db.chunks.rows == []


async def test_historical_unmarked_legacy_receipt_not_bound():
    db, store = await setup()
    key = str(uuid4())
    reservation = await store.reserve(SCOPE, key)
    assert db.manifests.rows[0]["requestKind"] == "legacy_unbound"
    db.manifests.rows[0].pop("requestKind")
    # Historical unmarked row has no evidence of original request kind.
    assert (await store.get_receipt(SCOPE, key)).revision is None
    assert (await store.reserve(SCOPE, key)).permit is None
    with pytest.raises(GenerationConflict):
        await store.reserve(SCOPE, key, requested_revision=REV)
    with pytest.raises(GenerationConflict):
        await store.stage_and_publish(reservation.permit, REV, CHUNKS, truncated=False)
