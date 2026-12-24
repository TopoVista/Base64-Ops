from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException

from app.api.routes import system
from app.schemas.session import ApprovalDecisionRequest
from app.services import candidate_verification_service, delivery_service, session_service
from app.services import patch_delivery_mode as mode


@pytest.mark.parametrize(("configuration", "environment", "hosted", "expected"), [
    (None, "development", False, "enabled"),
    (None, "test", False, "enabled"),
    (None, "production", False, "read-only"),
    (None, "development", True, "read-only"),
    ("enabled", "production", True, "enabled"),
    ("enabled", "production", False, "enabled"),
    ("enabled", "development", False, "enabled"),
    ("enabled", "development", True, "read-only"),
    ("enabled", "unknown", False, "read-only"),
    ("read-only", "development", False, "read-only"),
    ("read-only", "production", True, "read-only"),
    ("typo", "production", True, "read-only"),
    ("", "development", False, "read-only"),
    (" ENABLED ", "production", True, "read-only"),
])
def test_resolver(configuration, environment, hosted, expected):
    assert mode.resolve_patch_delivery_mode(configuration, environment, hosted=hosted) == expected


@pytest.fixture
def paused(monkeypatch):
    monkeypatch.setattr(mode, "get_settings", lambda: SimpleNamespace(
        patch_delivery_mode="read-only", environment="production"
    ))


@pytest.mark.asyncio
@pytest.mark.parametrize("action", ["create_draft_pull_request", "dispatch_candidate_verification"])
@pytest.mark.parametrize("decision", ["approve", "edit"])
async def test_pending_approval_is_not_consumed_when_paused(monkeypatch, paused, action, decision):
    session = {"_id": "session", "repoUrl": "https://github.com/example/synthetic"}
    approval = {"id": "approval", "status": "pending", "action_type": action, "deliveryPlanId": "plan"}
    db = SimpleNamespace(
        sessions=SimpleNamespace(find_one=AsyncMock(return_value=session)),
        approvals=SimpleNamespace(
            find_one=AsyncMock(return_value=approval),
            find_one_and_update=AsyncMock(side_effect=AssertionError("must not reserve approval")),
            update_one=AsyncMock(side_effect=AssertionError("must not consume approval")),
        ),
    )
    monkeypatch.setattr(session_service, "get_db", lambda: db)
    with pytest.raises(HTTPException) as exc:
        await session_service.decide_approval(
            "user", "slug", "approval", ApprovalDecisionRequest(decision=decision),
            delivery_contract="base64.delivery.v1",
        )
    assert exc.value.status_code == 503
    assert "No branch, draft pull request, or workflow dispatch was initiated" in exc.value.detail
    assert approval["status"] == "pending"
    db.approvals.find_one_and_update.assert_not_awaited()
    db.approvals.update_one.assert_not_awaited()


@pytest.mark.asyncio
async def test_direct_delivery_stops_before_database_or_provider(monkeypatch, paused):
    def forbidden(*_args, **_kwargs):
        raise AssertionError("no DB read or provider call while paused")
    monkeypatch.setattr(delivery_service, "get_db", forbidden)
    monkeypatch.setattr(delivery_service, "github_api", forbidden)
    with pytest.raises(HTTPException) as exc:
        await delivery_service.DeliveryService().execute(
            user_id="user", approval_id="synthetic", repo_path=Path("unused"),
            repo_url="https://github.com/example/synthetic",
        )
    assert exc.value.status_code == 503


@pytest.mark.asyncio
async def test_direct_candidate_dispatch_stops_before_policy_database_or_provider(monkeypatch, paused):
    def forbidden(*_args, **_kwargs):
        raise AssertionError("no provider action while paused")
    monkeypatch.setattr(candidate_verification_service, "github_installation_api", forbidden)
    monkeypatch.setattr(
        candidate_verification_service.PolicyAuthorityService, "assert_execution_authorized", forbidden
    )
    with pytest.raises(HTTPException) as exc:
        await candidate_verification_service.CandidateVerificationService().dispatch_approved(
            user_id="user", approval={}, plan=None
        )
    assert exc.value.status_code == 503


@pytest.mark.asyncio
async def test_capabilities_truthfully_report_paused_scope(monkeypatch, paused):
    monkeypatch.setattr(system.DockerSandboxRuntime, "is_available", lambda: False)
    monkeypatch.setattr(system, "github_app_is_configured", lambda: True)
    result = await system.get_system_capabilities()
    assert result["github"]["candidate_verification"]["configured"] is True
    assert result["github"]["candidate_verification"]["mode"] == "static_only"
    assert result["github"]["candidate_verification"]["accessible"] is False
    assert "paused" in result["github"]["candidate_verification"]["unavailable_reason"]
    assert result["patch_delivery"] == {
        "mode": "read-only",
        "enabled": False,
        "scope": "approved_patch_delivery_and_candidate_verification",
    }
    assert "github" in result and "execution" in result


@pytest.mark.parametrize("request_path,payload", [
    ("/slug/approval/approval", {"decision": "approve"}),
    ("/apply-patch", {"slugId": "slug", "approvalId": "approval"}),
])
def test_actual_approval_http_routes_refuse_before_mutation(monkeypatch, paused, request_path, payload):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from app.api.routes import diagnostic, session

    record = {"id": "approval", "status": "pending",
              "action_type": "create_draft_pull_request", "deliveryPlanId": "plan"}
    db = SimpleNamespace(
        sessions=SimpleNamespace(find_one=AsyncMock(return_value={"_id": "session"})),
        approvals=SimpleNamespace(
            find_one=AsyncMock(return_value=record),
            find_one_and_update=AsyncMock(side_effect=AssertionError("must not consume approval")),
        ),
    )
    monkeypatch.setattr(session_service, "get_db", lambda: db)
    app = FastAPI()
    app.include_router(session.router)
    app.include_router(diagnostic.router)
    app.dependency_overrides[session.get_current_user] = lambda: {"_id": "user"}
    with TestClient(app) as client:
        result = client.post(request_path, json=payload, headers={"X-Base64-Delivery-Contract": "base64.delivery.v1"})
    assert result.status_code == 503
    assert result.headers["cache-control"] == "no-store"
    assert "No branch, draft pull request, or workflow dispatch was initiated" in result.json()["detail"]
    db.approvals.find_one_and_update.assert_not_awaited()


@pytest.mark.asyncio
async def test_reject_pending_approval_remains_available(monkeypatch, paused):
    record = {"id": "approval", "status": "pending",
              "action_type": "create_draft_pull_request", "deliveryPlanId": "plan"}
    db = SimpleNamespace(
        sessions=SimpleNamespace(find_one=AsyncMock(return_value={"_id": "session"})),
        approvals=SimpleNamespace(find_one=AsyncMock(return_value=record), update_one=AsyncMock()),
        investigations=SimpleNamespace(update_many=AsyncMock()),
    )
    monkeypatch.setattr(session_service, "get_db", lambda: db)
    monkeypatch.setattr(session_service, "append_message", AsyncMock(return_value={"content": "No action ran."}))
    result = await session_service.decide_approval(
        "user", "slug", "approval", ApprovalDecisionRequest(decision="reject")
    )
    assert result["approval"]["status"] == "reject"
    db.approvals.update_one.assert_awaited_once()
