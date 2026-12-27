from datetime import UTC, datetime, timedelta

from pymongo.errors import ServerSelectionTimeoutError

from app import main
from app.db.mongo import MongoUnavailableError
from app.services.session_service import ci_refresh_due


async def test_lifespan_keeps_api_available_when_mongo_is_unavailable(monkeypatch) -> None:
    calls: list[str] = []

    async def unavailable_mongo() -> None:
        raise ConnectionError("database endpoint unavailable")

    async def close_database() -> None:
        calls.append("closed")

    monkeypatch.setattr(main, "connect_mongo", unavailable_mongo)
    monkeypatch.setattr(main, "close_mongo", close_database)

    async with main.lifespan(main.app):
        calls.append("started")

    assert calls == ["started", "closed"]


async def test_lifespan_fails_closed_if_required_database_indexes_cannot_be_created(monkeypatch) -> None:
    calls: list[str] = []
    state = {"connected": False}

    async def connected_mongo() -> None:
        state["connected"] = True
        calls.append("connected")

    async def unavailable_indexes() -> None:
        calls.append("indexes")
        raise RuntimeError("unique index migration failed")

    async def close_database() -> None:
        state["connected"] = False
        calls.append("closed")

    monkeypatch.setattr(main, "connect_mongo", connected_mongo)
    monkeypatch.setattr(main, "_ensure_database_indexes", unavailable_indexes)
    monkeypatch.setattr(main, "close_mongo", close_database)
    monkeypatch.setattr(main, "mongo_is_connected", lambda: state["connected"])

    async with main.lifespan(main.app):
        calls.append("started")

    assert calls[:4] == ["connected", "indexes", "closed", "started"]


async def test_unhandled_error_response_does_not_expose_internal_details() -> None:
    response = await main.app_exception_handler(None, RuntimeError("mongodb://user:password@host"))

    assert response.status_code == 500
    assert b"password" not in response.body
    assert b"server could not complete" in response.body


async def test_database_outage_returns_a_safe_retryable_response() -> None:
    response = await main.app_exception_handler(None, MongoUnavailableError())

    assert response.status_code == 503
    assert b"saved sessions are safe" in response.body
    assert b"MONGO_URI" not in response.body


async def test_post_startup_atlas_error_returns_the_same_safe_retryable_response(monkeypatch) -> None:
    calls: list[str] = []

    async def close_database() -> None:
        calls.append("closed")

    monkeypatch.setattr(main, "close_mongo", close_database)

    response = await main.app_exception_handler(None, ServerSelectionTimeoutError("atlas host unreachable"))

    assert response.status_code == 503
    assert calls == ["closed"]
    assert b"atlas" not in response.body


async def test_health_reports_a_degraded_database_dependency(monkeypatch) -> None:
    monkeypatch.setattr(main, "mongo_is_connected", lambda: False)

    payload = await main.health()

    assert payload["status"] == "degraded"
    assert payload["database"] == "unavailable"


async def test_readiness_refuses_customer_traffic_when_database_is_unavailable(monkeypatch) -> None:
    monkeypatch.setattr(main, "mongo_is_connected", lambda: False)

    response = await main.readiness()

    assert response.status_code == 503
    assert b'"status":"not_ready"' in response.body
    assert response.headers["cache-control"] == "no-store"


async def test_readiness_accepts_traffic_only_after_database_connection(monkeypatch) -> None:
    monkeypatch.setattr(main, "mongo_is_connected", lambda: True)
    monkeypatch.setattr(main, "mongo_indexes_ready", lambda: True)

    response = await main.readiness()

    assert response.status_code == 200
    assert b'"status":"ready"' in response.body


async def test_readiness_refuses_customer_traffic_when_fail_closed_rate_limits_are_down(monkeypatch) -> None:
    class UnavailableRateLimitStore:
        async def is_available(self) -> bool:
            return False

    monkeypatch.setattr(main, "mongo_is_connected", lambda: True)
    monkeypatch.setattr(main, "mongo_indexes_ready", lambda: True)
    monkeypatch.setattr(main, "rate_limit_store", UnavailableRateLimitStore())
    monkeypatch.setattr(main, "settings", main.settings.model_copy(update={"rate_limit_fail_closed": True}))

    response = await main.readiness()

    assert response.status_code == 503
    assert b'"rateLimit":"unavailable"' in response.body


def test_ci_auto_refresh_interval_is_deterministic() -> None:
    assert ci_refresh_due(None)
    assert not ci_refresh_due(datetime.now(UTC))
    assert ci_refresh_due(datetime.now(UTC) - timedelta(minutes=2))
    assert not ci_refresh_due(
        datetime.now(UTC) - timedelta(seconds=10), interval=timedelta(seconds=60)
    )
    assert ci_refresh_due(
        datetime.now(UTC) - timedelta(seconds=61), interval=timedelta(seconds=60)
    )


def test_cors_does_not_allow_ambient_browser_credentials() -> None:
    cors = next(item for item in main.app.user_middleware if item.cls.__name__ == "CORSMiddleware")

    assert cors.kwargs["allow_credentials"] is False
    assert "PUT" in cors.kwargs["allow_methods"]


async def test_connected_pool_with_pending_indexes_is_not_ready(monkeypatch) -> None:
    monkeypatch.setattr(main, "mongo_is_connected", lambda: True)
    monkeypatch.setattr(main, "mongo_indexes_ready", lambda: False)
    health = await main.health()
    assert health["database"] == "connected"
    assert health["indexes"] == "pending"
    assert health["status"] == "degraded"
    response = await main.readiness()
    assert response.status_code == 503
    assert b'"indexes":"pending"' in response.body


async def test_readiness_rechecks_pool_after_rate_limit_await(monkeypatch) -> None:
    state = {"indexes_ready": True}

    class ReplacingLimiter:
        async def is_available(self) -> bool:
            # A pool replacement starts while readiness awaits a dependency.
            state["indexes_ready"] = False
            return True

    monkeypatch.setattr(main, "mongo_is_connected", lambda: True)
    monkeypatch.setattr(main, "mongo_indexes_ready", lambda: state["indexes_ready"])
    monkeypatch.setattr(main, "rate_limit_store", ReplacingLimiter())
    monkeypatch.setattr(main, "settings", main.settings.model_copy(update={
        "rate_limit_enabled": True, "rate_limit_fail_closed": True,
    }))
    response = await main.readiness()
    assert response.status_code == 503
    assert b'"rateLimit":"connected"' in response.body
    assert b'"indexes":"pending"' in response.body


async def test_index_initializer_marks_completion_only_after_all_indexes(monkeypatch) -> None:
    import pytest

    calls: list[str] = []

    class Service:
        async def ensure_indexes(self) -> None:
            calls.append("service")

    class Incidents:
        async def create_index(self, *_args, **_kwargs) -> None:
            calls.append("incident")

    class Database:
        incidents = Incidents()

    async def ordinary_index() -> None:
        calls.append("function")

    def begin() -> int:
        calls.append("begin")
        return 7

    def complete(epoch: int) -> None:
        assert epoch == 7
        calls.append("complete")

    async def last_index() -> None:
        calls.append("last")

    monkeypatch.setattr(main, "begin_index_initialization", begin)
    monkeypatch.setattr(main, "complete_index_initialization", complete)
    for name in (
        "UsageService", "BillingService", "BackgroundJobService", "AssuranceLedgerService",
        "PolicyAuthorityService", "GitHubWebhookService", "PreventionRuleService",
        "CandidateVerificationService", "CounterfactualVerificationService",
        "OrganizationIncidentGraphService", "EngineeringGraphStore", "ChangeImpactStore",
    ):
        monkeypatch.setattr(main, name, Service)
    monkeypatch.setattr(main, "ensure_github_indexes", ordinary_index)
    monkeypatch.setattr(main, "ensure_session_indexes", ordinary_index)
    monkeypatch.setattr(main, "get_db", Database)
    monkeypatch.setattr(main, "ensure_user_indexes", last_index)

    await main._ensure_database_indexes()
    assert calls == ["begin", *(["service"] * 5), "function",
                     *(["service"] * 5), "function", "service", "service",
                     "incident", "last", "complete"]

    async def failing_last_index() -> None:
        raise RuntimeError("synthetic index unavailable")

    monkeypatch.setattr(main, "ensure_user_indexes", failing_last_index)
    calls.clear()
    with pytest.raises(RuntimeError):
        await main._ensure_database_indexes()
    assert calls[0] == "begin"
    assert "complete" not in calls
