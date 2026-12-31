"""Actual disposable replica-set tests, explicitly opt-in and isolated from normal pytest."""

from __future__ import annotations

import asyncio
import os
import sys
from dataclasses import replace
from pathlib import Path
from uuid import uuid4

import pytest
from lexical_generation_fixture import (
    CHUNKS,
    FIXTURE_SENTINEL,
    REVISION,
    SCOPE,
    fixture_database,
    fixture_enabled,
)
from pymongo.errors import DuplicateKeyError

from app.intelligence.lexical_generation.models import (
    MAX_GENERATIONS,
    GenerationConflict,
    GenerationIntegrityError,
    corpus_proof,
)
from app.intelligence.lexical_generation.prepared_operation import publish_prepared_generation
from app.intelligence.lexical_generation.store import LexicalGenerationStore

pytestmark = pytest.mark.skipif(not fixture_enabled(), reason="Requires guarded CI-only disposable replica set")


def new_database_name() -> str:
    return "lexgen_ci_" + uuid4().hex


async def ready_store(name: str):
    client, db = await fixture_database(name)
    try:
        store = LexicalGenerationStore(db)
        await store.ensure_indexes()
        return client, db, store
    except BaseException:
        client.close()
        raise


async def publish(store: LexicalGenerationStore):
    key = str(uuid4())
    reservation = await store.reserve(SCOPE, key)
    assert reservation.permit is not None
    return await store.stage_and_publish(reservation.permit, REVISION, CHUNKS, truncated=False)


async def stop_child(process: asyncio.subprocess.Process) -> None:
    # This is only the exact synthetic child spawned by this fixture.
    if process.returncode is None:
        process.kill()
    await asyncio.wait_for(process.wait(), timeout=10)


async def spawn_interrupted_writer(name: str, request_id: str, mode: str, marker: bytes):
    child = Path(__file__).with_name("lexical_generation_mongo_child.py")
    backend = child.parents[1]
    process = await asyncio.create_subprocess_exec(
        sys.executable,
        str(child),
        name,
        request_id,
        mode,
        cwd=str(backend),
        env={
            "PATH": os.environ.get("PATH", ""),
            "PYTHONPATH": str(backend),
            "GITHUB_ACTIONS": "true",
            "BASE64_LEXGEN_FIXTURE": FIXTURE_SENTINEL,
        },
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        assert process.stdout is not None
        received = await asyncio.wait_for(process.stdout.readline(), timeout=25)
        if received.strip() != marker:
            await stop_child(process)
            assert process.stderr is not None
            error = (await process.stderr.read()).decode("utf-8", errors="replace")[-2000:]
            raise AssertionError(f"Fixture writer did not reach exact fault boundary: {error}")
        return process
    except BaseException:
        await stop_child(process)
        raise


async def test_actual_indexes_concurrent_independent_clients_and_exact_receipts():
    name = new_database_name()
    c1, db, first = await ready_store(name)
    c2, _, second = await ready_store(name)
    try:
        indexes = await db[LexicalGenerationStore.manifest_collection].index_information()
        assert indexes["lexgen_request_once"]["unique"] is True
        assert indexes["lexgen_bounded_slots"]["unique"] is True
        assert indexes["lexgen_one_active"]["partialFilterExpression"] == {"active": True}
        assert indexes["lexgen_one_active"]["unique"] is True
        chunk_indexes = await db[LexicalGenerationStore.chunk_collection].index_information()
        assert chunk_indexes["lexgen_ordinal_once"]["unique"] is True

        key = str(uuid4())
        a, b = await asyncio.gather(first.reserve(SCOPE, key), second.reserve(SCOPE, key))
        permits = [r.permit for r in (a, b) if r.permit is not None]
        assert len(permits) == 1
        assert a.receipt.generation_id == b.receipt.generation_id
        assert await db[LexicalGenerationStore.manifest_collection].count_documents({"userId": SCOPE.user_id}) == 1
        with pytest.raises(GenerationConflict):
            await second.reserve(SCOPE, str(uuid4()))

        # Even deliberately duplicated internal permit cannot claim staging twice.
        outcomes = await asyncio.gather(
            first.stage_and_publish(permits[0], REVISION, CHUNKS, truncated=False),
            second.stage_and_publish(permits[0], REVISION, CHUNKS, truncated=False),
            return_exceptions=True,
        )
        assert sum(isinstance(value, GenerationConflict) for value in outcomes) == 1
        ready = next(value for value in outcomes if not isinstance(value, BaseException))
        reader = second
        assert ready.state == "ready" and ready.proof == corpus_proof(CHUNKS)
        assert await reader.read_complete(SCOPE, key) == CHUNKS
        assert (await reader.reserve(SCOPE, key)).permit is None
        with pytest.raises(GenerationConflict):
            await reader.reserve(replace(SCOPE, branch="other"), key)
        for wrong in (
            replace(SCOPE, user_id="other"),
            replace(SCOPE, session_id="other"),
            replace(SCOPE, repository_id="other"),
            replace(SCOPE, branch="other"),
        ):
            assert await reader.get_receipt(wrong, key) is None
            assert await reader.read_complete(wrong, key) is None
        row = await db[LexicalGenerationStore.chunk_collection].find_one({"generationId": ready.generation_id})
        row.pop("_id")
        with pytest.raises(DuplicateKeyError):
            await db[LexicalGenerationStore.chunk_collection].insert_one(row)
        print("Real Mongo indexes, competing clients, tenant binding and exact generation proof verified")
    finally:
        c1.close()
        c2.close()


async def test_actual_process_killed_after_first_chunk_old_complete_survives():
    name = new_database_name()
    client, db, store = await ready_store(name)
    child = None
    try:
        prior = await publish(store)
        key = str(uuid4())
        child = await spawn_interrupted_writer(name, key, "partial", b"FIXTURE_FIRST_CHUNK_ACK")
        # Another actual client reads while the independent writer is suspended.
        status = await store.get_receipt(SCOPE, key)
        assert status is not None and status.state == "staging" and status.proof is None and status.revision == REVISION
        assert await db[LexicalGenerationStore.chunk_collection].count_documents(
            {"generationId": status.generation_id}
        ) == 1
        assert await store.read_complete(SCOPE, key) is None
        assert await store.read_complete(SCOPE, prior.request_id) == CHUNKS
        await stop_child(child)
        assert child.returncode != 0

        restarted_client, _, restarted = await ready_store(name)
        try:
            assert (await restarted.get_receipt(SCOPE, key)).state == "staging"
            assert await restarted.read_complete(SCOPE, key) is None
            assert await restarted.read_complete(SCOPE, prior.request_id) == CHUNKS
            assert (await restarted.reserve(SCOPE, key, requested_revision=REVISION)).permit is None
            with pytest.raises(GenerationConflict):
                await restarted.reserve(SCOPE, str(uuid4()))
        finally:
            restarted_client.close()
        print("Real process killed after first majority chunk; old generation retained, partial hidden, no replay")
    finally:
        if child is not None:
            await stop_child(child)
        client.close()


async def test_actual_process_killed_after_publish_ack_before_response_and_corruption_guard():
    name = new_database_name()
    client, db, store = await ready_store(name)
    child = None
    try:
        prior = await publish(store)
        key = str(uuid4())
        child = await spawn_interrupted_writer(name, key, "lost-response", b"FIXTURE_PUBLISH_ACK_BEFORE_RESPONSE")
        await stop_child(child)
        assert child.returncode != 0
        # Brand-new client, no writer memory or successful application response.
        restarted_client, _, restarted = await ready_store(name)
        try:
            ready = await restarted.get_receipt(SCOPE, key)
            assert ready is not None and ready.state == "ready" and ready.proof == corpus_proof(CHUNKS)
            assert ready.revision == REVISION
            assert ready.generation_id != prior.generation_id
            assert await restarted.read_complete(SCOPE, key) == CHUNKS
            assert await restarted.read_complete(SCOPE, prior.request_id) == CHUNKS
            assert (await restarted.reserve(SCOPE, key, requested_revision=REVISION)).permit is None
            assert await db[LexicalGenerationStore.chunk_collection].count_documents(
                {"generationId": ready.generation_id}
            ) == len(CHUNKS)

            # Deliberate damage to exactly one synthetic row in this fresh fixture DB.
            await db[LexicalGenerationStore.chunk_collection].update_one(
                {"generationId": ready.generation_id, "ordinal": 0, "userId": SCOPE.user_id},
                {"$set": {"text": "synthetic damaged text"}},
            )
            with pytest.raises(GenerationIntegrityError):
                await restarted.read_complete(SCOPE, key)
            assert await restarted.read_complete(SCOPE, prior.request_id) == CHUNKS
        finally:
            restarted_client.close()
        print("Real majority publish survived lost response; exact receipt retained; corrupted generation fails closed")
    finally:
        if child is not None:
            await stop_child(child)
        client.close()


async def test_actual_unique_retained_slots_bound_without_cleanup():
    name = new_database_name()
    client, db, store = await ready_store(name)
    try:
        for _ in range(MAX_GENERATIONS):
            await publish(store)
        with pytest.raises(GenerationConflict, match="cap"):
            await store.reserve(SCOPE, str(uuid4()))
        manifest_count = await db[LexicalGenerationStore.manifest_collection].count_documents({"userId": SCOPE.user_id})
        chunk_count = await db[LexicalGenerationStore.chunk_collection].count_documents({"userId": SCOPE.user_id})
        assert manifest_count == MAX_GENERATIONS
        assert chunk_count == MAX_GENERATIONS * len(CHUNKS)
        print("Real Mongo retained-generation cap verified; no cleanup or deletion")
    finally:
        client.close()

async def test_actual_bound_unbound_contention_and_exact_revision_cas():
    name = new_database_name()
    c1, db, first = await ready_store(name)
    c2, _, second = await ready_store(name)
    try:
        key = str(uuid4())
        # The deliberate legacy/unbound and exact bound requests race on one owner key.
        outcomes = await asyncio.gather(
            first.reserve(SCOPE, key, requested_revision=REVISION),
            second.reserve(SCOPE, key),
            return_exceptions=True,
        )
        assert sum(isinstance(value, GenerationConflict) for value in outcomes) == 1
        winner = next(value for value in outcomes if not isinstance(value, BaseException))
        assert winner.permit is not None
        revision = winner.permit.requested_revision
        assert (await first.reserve(SCOPE, key, requested_revision=revision)).permit is None
        # Publish the winner once; then test a distinct exactly bound reservation.
        await first.stage_and_publish(winner.permit, REVISION, CHUNKS, truncated=False)
        exact = str(uuid4())
        reservation = await second.reserve(SCOPE, exact, requested_revision=REVISION)
        assert reservation.receipt.revision == REVISION
        assert reservation.permit is not None
        with pytest.raises(GenerationConflict):
            await first.reserve(SCOPE, exact, requested_revision="b" * 40)
        with pytest.raises(GenerationConflict):
            await first.stage_and_publish(reservation.permit, "b" * 40, CHUNKS, truncated=False)
        with pytest.raises(GenerationConflict):
            await first.stage_and_publish(
                replace(reservation.permit, requested_revision=None), REVISION, CHUNKS, truncated=False
            )
        assert await db[LexicalGenerationStore.chunk_collection].count_documents(
            {"generationId": reservation.receipt.generation_id}
        ) == 0
        outcome = await asyncio.gather(
            first.stage_and_publish(reservation.permit, REVISION, CHUNKS, truncated=False),
            second.stage_and_publish(reservation.permit, REVISION, CHUNKS, truncated=False),
            return_exceptions=True,
        )
        assert sum(isinstance(value, GenerationConflict) for value in outcome) == 1
        ready = await second.get_receipt(SCOPE, exact)
        assert ready.state == "ready" and ready.revision == REVISION
        assert await second.read_complete(SCOPE, exact) == CHUNKS
        assert await second.read_complete(SCOPE, key) == CHUNKS
        print("Real bound/unbound contention and exact revision CAS: single writer, prior generation preserved")
    finally:
        c1.close()
        c2.close()


@pytest.mark.parametrize("damage", ["missing", "null"])
async def test_actual_bound_marker_missing_and_null_fail_closed(damage):
    name = new_database_name()
    client, db, store = await ready_store(name)
    try:
        prior = await publish_prepared_generation(store, SCOPE, str(uuid4()), REVISION, CHUNKS, truncated=False)
        key = str(uuid4())
        reservation = await store.reserve(SCOPE, key, requested_revision="b" * 40)
        manifests = db[LexicalGenerationStore.manifest_collection]
        # Deliberate damage to one synthetic fixture row. Mongo equality with
        # None matches both missing and null; independent kind must prevent replay.
        query = {"generationId": reservation.receipt.generation_id}
        update = {"$unset": {"requestedRevision": ""}} if damage == "missing" else {
            "$set": {"requestedRevision": None}
        }
        await manifests.update_one(query, update)
        assert await manifests.count_documents({**query, "requestedRevision": None}) == 1
        with pytest.raises(GenerationIntegrityError, match="missing or null"):
            await store.get_receipt(SCOPE, key)
        with pytest.raises(GenerationIntegrityError, match="missing or null"):
            await store.reserve(SCOPE, key)
        with pytest.raises(GenerationConflict):
            await store.stage_and_publish(
                replace(reservation.permit, requested_revision=None), "b" * 40, CHUNKS, truncated=False
            )
        with pytest.raises(GenerationConflict):
            await store.stage_and_publish(reservation.permit, "b" * 40, CHUNKS, truncated=False)
        assert await store.read_complete(SCOPE, prior.request_id) == CHUNKS
        assert await db[LexicalGenerationStore.chunk_collection].count_documents(query) == 0
        print(f"Real Mongo {damage} revision marker matched null but bound request safely refused")
    finally:
        client.close()
