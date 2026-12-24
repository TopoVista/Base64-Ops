from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace
from unittest.mock import AsyncMock

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routes import diagnostic, session, system
from app.services import patch_delivery_mode as mode
from app.services import session_service
from app.services.delivery_contract import DELIVERY_CONTRACT, DELIVERY_HEADER


def test_capability_and_admission(monkeypatch):
    app = FastAPI()
    app.include_router(session.router, prefix="/session")
    app.include_router(diagnostic.router)
    app.include_router(system.router)
    app.dependency_overrides[session.get_current_user] = lambda: {"_id": "fake"}
    app.dependency_overrides[diagnostic.get_current_user] = lambda: {"_id": "fake"}
    monkeypatch.setattr(system.DockerSandboxRuntime, "is_available", lambda: False)
    monkeypatch.setattr(
        mode, "get_settings", lambda: SimpleNamespace(patch_delivery_mode="read-only", environment="production")
    )
    records = {
        "a": {"id": "a", "status": "pending", "action_type": "create_draft_pull_request", "deliveryPlanId": "p"},
        "v": {"id": "v", "status": "pending", "action_type": "dispatch_candidate_verification", "deliveryPlanId": "p"},
        "g": {"id": "g", "status": "pending", "action": "synthetic_ordinary_interrupt"},
        "unknown": {"id": "unknown", "status": "pending", "deliveryPlanId": "p", "action_type": "unrecognized"},
        "missing": {"id": "missing", "status": "pending", "action_type": "create_draft_pull_request"},
        "alias": {
            "id": "alias",
            "status": "pending",
            "deliveryPlanId": "p",
            "delivery_plan_id": "q",
            "action_type": "create_draft_pull_request",
        },
        "label": {"id": "label", "status": "pending", "action": "Create reviewable fix"},
        "blank": {"id": "blank", "status": "pending"},
        "legacy": {"id": "legacy", "status": "pending", "action": "Create draft PR"},
    }
    db = SimpleNamespace(
        sessions=SimpleNamespace(find_one=AsyncMock(return_value={"_id": "s"})),
        approvals=SimpleNamespace(
            find_one=AsyncMock(side_effect=lambda q: records.get(q["id"])),
            find_one_and_update=AsyncMock(side_effect=AssertionError("no approval reservation")),
            update_one=AsyncMock(return_value=SimpleNamespace(matched_count=1)),
        ),
        investigations=SimpleNamespace(update_many=AsyncMock()),
    )
    monkeypatch.setattr(session_service, "get_db", lambda: db)
    monkeypatch.setattr(session_service, "append_message", AsyncMock(return_value={"content": "synthetic"}))
    resume = AsyncMock(return_value={"status": "success", "final": "ordinary outcome"})
    monkeypatch.setattr(session_service.agent_graph, "resume", resume)
    headers = {DELIVERY_HEADER: DELIVERY_CONTRACT}
    with TestClient(app) as client:
        caps = client.get("/system/capabilities")
        assert caps.status_code == 200 and caps.headers["cache-control"] == "no-store"
        assert caps.json()["delivery_contract"] == {"version": DELIVERY_CONTRACT, "partial_is_success": False}
        assert caps.json()["patch_delivery"]["mode"] == "read-only"

        # A lying or stale browser cannot bypass persisted action classification.
        def attempt(i):
            version = {DELIVERY_HEADER: "bad-version"} if i % 2 else {}
            return client.post(
                "/session/demo/approval/a", json={"decision": "approve", "action_type": "ordinary"}, headers=version
            ).status_code

        with ThreadPoolExecutor(max_workers=4) as pool:
            assert list(pool.map(attempt, range(8))) == [409] * 8
        for name in ("a", "v"):
            assert (
                client.post(f"/session/demo/approval/{name}", json={"decision": "approve"}, headers=headers).status_code
                == 503
            )
        for name in ("unknown", "missing", "alias", "label", "blank", "legacy"):
            assert (
                client.post(f"/session/demo/approval/{name}", json={"decision": "approve"}, headers=headers).status_code
                == 409
            )
        assert client.post("/apply-patch", json={"slugId": "demo", "approvalId": "a"}).status_code == 409
        assert (
            client.post("/apply-patch", json={"slugId": "demo", "approvalId": "g"}, headers=headers).status_code == 409
        )
        assert (
            client.post("/apply-patch", json={"slugId": "demo", "approvalId": "v"}, headers=headers).status_code == 409
        )
        assert client.post("/session/demo/delivery-plan/p/approval").status_code == 409
        assert client.post("/session/demo/delivery-plan/p/candidate-verification/approval").status_code == 409
        assert (
            client.patch("/session/demo/delivery-plan/p/commit-message", json={"commitMessage": "test"}).status_code
            == 409
        )
        db.approvals.update_one.assert_not_awaited()
        resume.assert_not_awaited()
        # Generic approval and rejection remain usable without delivery header during pause.
        generic = client.post("/session/demo/approval/g", json={"decision": "approve"})
        assert generic.status_code == 200 and generic.json()["approval"]["id"] == "g"
        resume.assert_awaited_once()
        assert client.post("/session/demo/approval/a", json={"decision": "reject"}).status_code == 200
        assert db.approvals.update_one.await_count == 2
        db.approvals.find_one_and_update.assert_not_awaited()


def test_real_app_cors_allows_contract_header():
    from app.main import app

    client = TestClient(app)
    response = client.options(
        "/api/session/demo/approval/a",
        headers={
            "Origin": "http://localhost:5173",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type,x-base64-delivery-contract",
        },
    )
    assert response.status_code == 200
    assert "x-base64-delivery-contract" in response.headers["access-control-allow-headers"].lower()


def test_delivery_display_record_requires_bound_persisted_receipt_metadata():
    from app.services.delivery_contract import delivery_display_record

    row = {
        "status": "success",
        "approval_id": "a",
        "delivery_plan_id": "p",
        "ledgerReceiptId": "id",
        "ledgerManifestHash": "a" * 64,
        "pull_request_url": "https://github.com/fixture/repo/pull/1",
        "ciVerification": {"status": "pending"},
    }
    assert delivery_display_record(row, "p")["receipt_metadata_bound"] is True
    for bad in (
        {**row, "ledgerManifestHash": "not-a-digest"},
        {**row, "ledgerReceiptId": None},
        {**row, "delivery_plan_id": "other"},
        {**row, "approval_id": None},
        {**row, "pull_request_url": "https://example.invalid/pr/1"},
    ):
        result = delivery_display_record(bad, "p")
        assert result["status"] == "unconfirmed" and result["receipt_metadata_bound"] is False
        assert "ciVerification" not in result
    assert "pull_request_url" not in delivery_display_record(row, "other")
    assert delivery_display_record({"status": "success", "result": row}, "p")["status"] == "success"
    assert delivery_display_record({"status": "partial", "result": row}, "p")["status"] == "partial"
    assert delivery_display_record({"status": "success"}, "p")["status"] == "unconfirmed"


def test_explicit_malformed_envelope_and_noncanonical_pr_never_promote_flat_fields():
    from app.services.delivery_contract import delivery_display_record

    row = {
        "status": "success",
        "approval_id": "a",
        "delivery_plan_id": "p",
        "ledgerReceiptId": "r",
        "ledgerManifestHash": "a" * 64,
        "pull_request_url": "https://github.com/org/repo/pull/1",
    }
    assert delivery_display_record(row, "p")["status"] == "success"
    for nested in ({}, None, [], [row], "bad", 1, False, {"status": "partial"}):
        actual = delivery_display_record({**row, "result": nested}, "p")
        assert actual["status"] == "unconfirmed" and actual["receipt_metadata_bound"] is False
    for url in (
        "https://github.com/../repo/pull/1",
        "https://github.com/org/../pull/1",
        "https://github.com/org/./pull/1",
        "https://github.com/org/repo\\/pull/1",
        "https://github.com/org/%2e%2e/pull/1",
        "https://github.com/org/repo/pull/01",
    ):
        actual = delivery_display_record({**row, "pull_request_url": url}, "p")
        assert actual["status"] == "unconfirmed" and "pull_request_url" not in actual


def test_rejection_does_not_replace_plan_or_delivery_evidence(monkeypatch):
    """Exercise actual HTTP route/service with synthetic scoped persistence."""
    from copy import deepcopy

    app = FastAPI()
    app.include_router(session.router, prefix="/session")
    app.dependency_overrides[session.get_current_user] = lambda: {"_id": "owner"}
    original_receipt = {"status": "success", "delivery_plan_id": "p", "ledgerReceiptId": "synthetic"}
    for kind in ("ordinary", "ordinary-without-run", "candidate", "exact", "unknown"):
        ordinary = {"id": "ordinary", "status": "pending", "action": "ordinary interrupt", "runId": "run"}
        candidate = {
            "id": "candidate",
            "status": "pending",
            "deliveryPlanId": "p",
            "runId": "run",
            "action_type": "dispatch_candidate_verification",
        }
        exact = {
            "id": "exact",
            "status": "pending",
            "deliveryPlanId": "p",
            "runId": "run",
            "action_type": "create_draft_pull_request",
        }
        unknown = {"id": "unknown", "status": "pending", "deliveryPlanId": "p", "runId": "run"}
        record = {
            "ordinary": ordinary,
            "ordinary-without-run": {**ordinary, "runId": None},
            "candidate": candidate,
            "exact": exact,
            "unknown": unknown,
        }[kind]
        snapshot = {
            "approvals": deepcopy([ordinary, candidate, exact, unknown]),
            "deliveryPlan": {"id": "p"},
            "deliveryResult": deepcopy(original_receipt),
        }

        async def update_snapshot(query, changes, record=record, snapshot=snapshot):
            assert query == {"userId": "owner", "sessionId": "s", "runId": "run", "approvals.id": record["id"]}
            assert changes == {"$set": {"approvals.$.status": "reject"}}
            for item in snapshot["approvals"]:
                if item["id"] == record["id"]:
                    item["status"] = "reject"

        db = SimpleNamespace(
            sessions=SimpleNamespace(find_one=AsyncMock(return_value={"_id": "s"})),
            approvals=SimpleNamespace(find_one=AsyncMock(return_value=record), update_one=AsyncMock()),
            investigations=SimpleNamespace(update_many=AsyncMock(side_effect=update_snapshot)),
        )
        monkeypatch.setattr(session_service, "get_db", lambda db=db: db)
        monkeypatch.setattr(session_service, "append_message", AsyncMock(return_value={"content": "rejected"}))
        resume = AsyncMock(side_effect=AssertionError("rejection must never resume action"))
        monkeypatch.setattr(session_service.agent_graph, "resume", resume)
        with TestClient(app) as client:
            response = client.post(f"/session/demo/approval/{record['id']}", json={"decision": "reject"})
        assert response.status_code == 200 and response.json()["approval"]["status"] == "reject"
        assert snapshot["deliveryResult"] == original_receipt and snapshot["deliveryPlan"] == {"id": "p"}
        assert len(snapshot["approvals"]) == 4
        assert all(
            item["status"] == ("reject" if item["id"] == record["id"] and record.get("runId") else "pending")
            for item in snapshot["approvals"]
        )
        assert db.investigations.update_many.await_count == (1 if record.get("runId") else 0)
        db.approvals.update_one.assert_awaited_once()
        assert db.approvals.update_one.await_args.args[0] == {
            "id": record["id"],
            "userId": "owner",
            "sessionId": "s",
            "status": "pending",
        }
        resume.assert_not_awaited()


def test_rejection_loses_pending_race_without_message_or_snapshot(monkeypatch):
    app = FastAPI()
    app.include_router(session.router, prefix="/session")
    app.dependency_overrides[session.get_current_user] = lambda: {"_id": "owner"}
    db = SimpleNamespace(
        sessions=SimpleNamespace(find_one=AsyncMock(return_value={"_id": "s"})),
        approvals=SimpleNamespace(
            find_one=AsyncMock(return_value={"id": "a", "status": "pending", "action": "ordinary", "runId": "r"}),
            update_one=AsyncMock(return_value=SimpleNamespace(matched_count=0)),
        ),
        investigations=SimpleNamespace(update_many=AsyncMock()),
    )
    monkeypatch.setattr(session_service, "get_db", lambda: db)
    append = AsyncMock()
    monkeypatch.setattr(session_service, "append_message", append)
    with TestClient(app) as client:
        response = client.post("/session/demo/approval/a", json={"decision": "reject"})
    assert response.status_code == 409
    append.assert_not_awaited()
    db.investigations.update_many.assert_not_awaited()
