from pymongo.errors import ServerSelectionTimeoutError

from app.core.config import Settings
from app.db import mongo


async def test_mongo_connection_uses_a_bounded_pool(monkeypatch) -> None:
    captured: dict[str, object] = {}

    class Admin:
        async def command(self, name: str) -> None:
            assert name == "ping"

    class Client:
        admin = Admin()

        def close(self) -> None:
            captured["closed"] = True

    def create_client(_uri: str, **kwargs: object) -> Client:
        captured.update(kwargs)
        return Client()

    monkeypatch.setattr(
        mongo,
        "get_settings",
        lambda: Settings(
            mongo_uri="mongodb://example",
            mongo_connect_max_retries=0,
            mongo_max_pool_size=17,
            mongo_wait_queue_timeout_ms=4_321,
        ),
    )
    monkeypatch.setattr(mongo, "AsyncIOMotorClient", create_client)
    mongo._client = None

    await mongo.connect_mongo()
    await mongo.close_mongo()

    assert captured["maxPoolSize"] == 17
    assert captured["waitQueueTimeoutMS"] == 4_321
    assert captured["closed"] is True


async def test_failed_liveness_ping_discards_the_stale_client() -> None:
    captured: dict[str, bool] = {}

    class Admin:
        async def command(self, _name: str) -> None:
            raise ServerSelectionTimeoutError("Atlas unavailable")

    class Client:
        admin = Admin()

        def close(self) -> None:
            captured["closed"] = True

    mongo._client = Client()

    assert await mongo.ping_mongo() is False
    assert mongo._client is None
    assert captured["closed"] is True


async def test_index_initialization_does_not_expose_provisional_client(monkeypatch):
    import asyncio

    import pytest

    class Client:
        def __getitem__(self, _key):
            return "synthetic-db"

        def close(self):
            pass

    monkeypatch.setattr(mongo, "_client", Client())

    async def outside_setup():
        assert not mongo.mongo_is_connected()
        with pytest.raises(mongo.MongoUnavailableError):
            mongo.get_db()

    # Create separate task before context entry (request context does not inherit index context).
    proceed = asyncio.Event()

    async def request():
        await proceed.wait()
        await outside_setup()

    task = asyncio.create_task(request())
    try:
        with mongo.index_setup():
            assert mongo.get_db() == "synthetic-db"
            proceed.set()
            await task
        assert mongo.mongo_is_connected()
    finally:
        await mongo.close_mongo()
