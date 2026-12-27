import pytest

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


def test_index_readiness_is_bound_to_exact_pool_generation(monkeypatch) -> None:
    monkeypatch.setattr(mongo, "_client", object())
    monkeypatch.setattr(mongo, "_connection_epoch", 1)
    monkeypatch.setattr(mongo, "_indexes_ready_epoch", None)

    generation = mongo.begin_index_initialization()
    assert not mongo.mongo_indexes_ready()
    mongo.complete_index_initialization(generation)
    assert mongo.mongo_indexes_ready()

    # Simulate a connection replacement without accessing any live provider.
    monkeypatch.setattr(mongo, "_client", object())
    monkeypatch.setattr(mongo, "_connection_epoch", 2)
    assert not mongo.mongo_indexes_ready()
    with pytest.raises(mongo.MongoUnavailableError):
        mongo.complete_index_initialization(generation)
    assert not mongo.mongo_indexes_ready()
    current = mongo.begin_index_initialization()
    mongo.complete_index_initialization(current)
    assert mongo.mongo_indexes_ready()

    monkeypatch.setattr(mongo, "_client", None)
    assert not mongo.mongo_indexes_ready()
    with pytest.raises(mongo.MongoUnavailableError):
        mongo.complete_index_initialization(current)
    with pytest.raises(mongo.MongoUnavailableError):
        mongo.begin_index_initialization()


async def test_close_clears_index_readiness(monkeypatch) -> None:
    class Client:
        def close(self) -> None:
            pass

    monkeypatch.setattr(mongo, "_client", Client())
    monkeypatch.setattr(mongo, "_connection_epoch", 3)
    monkeypatch.setattr(mongo, "_indexes_ready_epoch", 3)
    assert mongo.mongo_indexes_ready()
    await mongo.close_mongo()
    assert mongo._indexes_ready_epoch is None
    assert not mongo.mongo_indexes_ready()
