"""Fault boundary for a disposable lexical-generation writer process only."""

from __future__ import annotations

import asyncio
import sys
from typing import Any

from lexical_generation_fixture import CHUNKS, REVISION, SCOPE, fixture_database

from app.intelligence.lexical_generation.store import LexicalGenerationStore


class FaultCollection:
    """Delegate real majority operations, pause before the application receives the next result."""

    def __init__(self, collection: Any, name: str, mode: str) -> None:
        self.collection = collection
        self.name = name
        self.mode = mode

    def with_options(self, **kwargs: Any) -> FaultCollection:
        return FaultCollection(self.collection.with_options(**kwargs), self.name, self.mode)

    def __getattr__(self, name: str) -> Any:
        return getattr(self.collection, name)

    async def insert_many(self, rows: list[dict], *, ordered: bool) -> Any:
        if self.name == LexicalGenerationStore.chunk_collection and self.mode == "partial":
            assert ordered and len(rows) == 2
            # A real majority-acknowledged first chunk exists; never insert the second.
            await self.collection.insert_one(rows[0])
            print("FIXTURE_FIRST_CHUNK_ACK", flush=True)
            await asyncio.Event().wait()
            raise AssertionError("Interrupted fixture process unexpectedly resumed")
        return await self.collection.insert_many(rows, ordered=ordered)

    async def find_one_and_update(self, query: dict, update: dict, **kwargs: Any) -> Any:
        result = await self.collection.find_one_and_update(query, update, **kwargs)
        if (
            self.name == LexicalGenerationStore.manifest_collection
            and self.mode == "lost-response"
            and update.get("$set", {}).get("state") == "ready"
        ):
            assert result is not None and result["state"] == "ready"
            print("FIXTURE_PUBLISH_ACK_BEFORE_RESPONSE", flush=True)
            await asyncio.Event().wait()
            raise AssertionError("Interrupted fixture process unexpectedly resumed")
        return result


class FaultDB:
    def __init__(self, db: Any, mode: str) -> None:
        self.db = db
        self.mode = mode

    def __getitem__(self, name: str) -> FaultCollection:
        if name not in {LexicalGenerationStore.manifest_collection, LexicalGenerationStore.chunk_collection}:
            raise RuntimeError("Unexpected legacy collection")
        return FaultCollection(self.db[name], name, self.mode)


async def main() -> None:
    if len(sys.argv) != 4 or sys.argv[3] not in {"partial", "lost-response"}:
        raise RuntimeError("Invalid fixed fixture arguments")
    name, request_id, mode = sys.argv[1:]
    client, db = await fixture_database(name)
    try:
        store = LexicalGenerationStore(FaultDB(db, mode))
        await store.ensure_indexes()
        reservation = await store.reserve(SCOPE, request_id)
        assert reservation.permit is not None
        await store.stage_and_publish(reservation.permit, REVISION, CHUNKS, truncated=False)
        raise AssertionError("Fault boundary was never reached")
    finally:
        client.close()


if __name__ == "__main__":
    asyncio.run(main())
