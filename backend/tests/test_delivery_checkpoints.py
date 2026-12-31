import asyncio
from copy import deepcopy
from datetime import UTC, datetime
from types import SimpleNamespace

import pytest

from app.schemas.delivery import DeliveryPlan, ProposedFileChange
from app.schemas.replay import ReplayApproval
from app.services import delivery_service
from app.services.delivery_service import DeliveryService, canonical_json, content_hash
from app.services.session_service import _public_approval

BASE = "a" * 40
COMMIT = "b" * 40
URL = "https://github.com/TopoVista/local-fixture.git"


def matches(row, query):
    for key, expected in query.items():
        value = row
        for component in key.split("."):
            value = value.get(component) if isinstance(value, dict) else None
        if value != expected:
            return False
    return True


class Approvals:
    def __init__(self, row):
        self.row = row
        self.fail_phase = None
        self.lose_cas = False
        self.apply_then_raise = False
        self.phases = []

    async def find_one(self, query):
        return deepcopy(self.row) if matches(self.row, query) else None

    async def find_one_and_update(self, query, update, **_kwargs):
        assert query["user_id"] == self.row["user_id"]
        assert query["session_id"] == self.row["session_id"]
        assert query["repository_id"] == self.row["repository_id"]
        assert query["delivery_plan_id"] == self.row["delivery_plan_id"]
        assert query["approval_hash"] == self.row["approval_hash"]
        data = update["$set"]
        phase = data["execution_checkpoint"]["phase"]
        if query["status"] == "executing":
            assert "execution_checkpoint.phase" in query
        if phase == self.fail_phase:
            if self.lose_cas:
                return None
            if self.apply_then_raise and matches(self.row, query):
                self.row.update(deepcopy(data))
            raise OSError("synthetic checkpoint persistence failure")
        if not matches(self.row, query):
            return None
        self.row.update(deepcopy(data))
        self.phases.append(phase)
        return deepcopy(self.row)

    async def update_one(self, query, update):
        if matches(self.row, query):
            self.row.update(deepcopy(update["$set"]))


class Plans:
    def __init__(self, plan):
        self.plan = plan

    async def find_one(self, query):
        assert query["session_id"] == self.plan["session_id"]
        return deepcopy(self.plan) if matches(self.plan, query) else None


class Results:
    def __init__(self):
        self.rows = []

    async def insert_one(self, value):
        self.rows.append(deepcopy(value))

    async def update_one(self, query, update):
        for row in self.rows:
            if matches(row, query):
                row.update(deepcopy(update["$set"]))


@pytest.fixture
def circuit(tmp_path, monkeypatch):
    service = DeliveryService()
    target = tmp_path / "fixture.py"
    target.write_text("before\n", encoding="utf-8")
    change = ProposedFileChange(
        path="fixture.py", change_type="modify", original_hash=content_hash("before\n"),
        proposed_hash=content_hash("after\n"), unified_diff="-before\n+after\n", proposed_content="after\n",
    )
    plan = DeliveryPlan(
        id="dpl_123456789012", user_id="fixture-user", session_id="fixture-session", run_id="run-1",
        repository_id=URL, base_branch="main", base_sha=BASE, title="Synthetic edit", rationale="Local fixture",
        files=[change], validation_steps=[], risk_level="low", created_at=datetime.now(UTC),
    )
    document = plan.model_dump()
    document["files"] = [{**change.model_dump(), "proposed_content": change.proposed_content}]
    payload = service.approval_payload(plan, "create_draft_pull_request", {})
    import hashlib
    approval = {
        **payload, "id": "approval-1", "user_id": plan.user_id, "session_id": plan.session_id,
        "approval_hash": hashlib.sha256(canonical_json(payload).encode()).hexdigest(), "status": "approved",
    }
    db = SimpleNamespace(approvals=Approvals(approval), delivery_plans=Plans(document), delivery_results=Results())
    monkeypatch.setattr(delivery_service, "get_db", lambda: db)
    events = []
    settings = {"branch": "main", "sha": BASE, "pr_error": False, "push_error": False, "receipt_error": False}
    async def authorize(*_args, **_kwargs):
        return None
    monkeypatch.setattr(delivery_service.PolicyAuthorityService, "assert_execution_authorized", authorize)
    async def receipt(*_args, **_kwargs):
        if settings["receipt_error"]:
            raise OSError("synthetic receipt outage")
        return {"id": "receipt-1", "manifestHash": "c" * 64}
    monkeypatch.setattr(delivery_service.AssuranceLedgerService, "record_delivery_receipt", receipt)
    def check(phase):
        assert db.approvals.row["execution_checkpoint"]["phase"] == phase
        events.append(phase)
    async def branch(_path, name):
        check("prepare_branch")
        settings["branch"] = name
        return {"success": True}
    def write(_path, relative, content):
        check("apply_patch")
        assert relative == "fixture.py"
        target.write_text(content, encoding="utf-8")
    def validate(_plan):
        check("validate")
        return []
    def commit(_path, _title):
        check("commit_local")
        settings["sha"] = COMMIT
        return {"success": True}
    def push(_path, _branch):
        check("push_remote")
        if settings["push_error"]:
            raise OSError("synthetic unconfirmed push")
        return {"success": True}
    async def provider(_user, method, _path, **kwargs):
        check("create_pr")
        assert method == "POST" and kwargs["json"]["draft"] is True
        if settings["pr_error"]:
            raise OSError("synthetic ambiguous PR response")
        return {"number": 17, "html_url": "https://github.com/TopoVista/local-fixture/pull/17"}
    monkeypatch.setattr(service.workspace, "current_branch", lambda _path: settings["branch"])
    monkeypatch.setattr(service.workspace, "head_commit", lambda _path: settings["sha"])
    monkeypatch.setattr(service.workspace, "ensure_branch", branch)
    monkeypatch.setattr(service.workspace, "write_file", write)
    monkeypatch.setattr(service.workspace, "read_file", lambda _path, _relative: target.read_text(encoding="utf-8"))
    monkeypatch.setattr(service, "validate_plan", validate)
    monkeypatch.setattr(service.workspace, "commit_all", commit)
    monkeypatch.setattr(service.workspace, "push_branch", push)
    monkeypatch.setattr(delivery_service, "github_api", provider)
    def run(user="fixture-user"):
        return asyncio.run(service.execute(user_id=user, approval_id="approval-1", repo_path=tmp_path, repo_url=URL))
    return db, events, settings, run, target


def test_every_phase_precedes_effect_and_success_receipt(circuit):
    db, events, _settings, run, target = circuit
    result = run()
    assert result["status"] == "success" and target.read_text(encoding="utf-8") == "after\n"
    assert db.approvals.phases == list(delivery_service.DELIVERY_EXECUTION_PHASES)
    assert events == ["prepare_branch", "apply_patch", "validate", "commit_local", "push_remote", "create_pr"]
    checkpoint = db.approvals.row["execution_checkpoint"]
    assert db.approvals.row["status"] == "executed"
    assert checkpoint["phase"] == "complete" and checkpoint["local_commit_sha"] == COMMIT
    assert checkpoint["push_reported_success"] is True and checkpoint["pr_number"] == 17
    assert set(checkpoint) == {
        "phase", "updated_at", "branch", "local_commit_sha", "push_reported_success", "pr_number",
    }
    assert len(db.delivery_results.rows) == 1 and db.delivery_results.rows[0]["ledgerReceiptId"] == "receipt-1"
    assert run()["status"] == "already_processed"
    assert events.count("create_pr") == 1


@pytest.mark.parametrize("phase,expected_count", [
    ("prepare_branch", 0), ("apply_patch", 1), ("validate", 2), ("commit_local", 3),
    ("push_remote", 4), ("create_pr", 5), ("record_result", 6), ("complete", 6),
])
def test_checkpoint_failure_stops_next_action(circuit, phase, expected_count):
    db, events, _settings, run, target = circuit
    db.approvals.fail_phase = phase
    result = run()
    assert result["status"] == "partial" and "may exist" in result["reason"]
    assert len(events) == expected_count and phase not in db.approvals.phases
    if phase in {"prepare_branch", "apply_patch"}:
        assert target.read_text(encoding="utf-8") == "before\n"
    if phase != "prepare_branch":
        assert db.approvals.row["status"] == "executing"
        assert run()["status"] == "already_processed" and len(events) == expected_count
    if phase != "complete":
        assert db.delivery_results.rows == []
    else:
        assert db.delivery_results.rows[0]["pull_request_number"] == 17
        assert _public_approval(db.approvals.row)["execution_checkpoint"]["outcome"] == "outcome_not_verified"


def test_cas_conflict_and_ambiguous_push_do_not_repeat(circuit):
    db, events, settings, run, _target = circuit
    db.approvals.fail_phase = "push_remote"
    db.approvals.lose_cas = True
    assert run()["status"] == "partial" and "push_remote" not in events
    assert db.approvals.row["execution_checkpoint"]["phase"] == "commit_local"
    assert run()["status"] == "already_processed"
    assert not db.delivery_results.rows
    assert settings["sha"] == COMMIT


@pytest.mark.parametrize("failure,phase,last", [
    ("push_error", "push_remote", "push_remote"),
    ("pr_error", "create_pr", "create_pr"),
    ("receipt_error", "record_result", "create_pr"),
])
def test_ambiguous_external_or_receipt_failure_is_not_success(circuit, failure, phase, last):
    db, events, settings, run, _target = circuit
    settings[failure] = True
    assert run()["status"] == "partial"
    assert events[-1] == last and not db.delivery_results.rows
    checkpoint = db.approvals.row["execution_checkpoint"]
    assert checkpoint["phase"] == phase and checkpoint["local_commit_sha"] == COMMIT
    if failure == "receipt_error":
        assert checkpoint["pr_number"] == 17
    assert run()["status"] == "already_processed"
    assert events.count(last) == 1


def test_replay_exposes_only_safe_bounded_checkpoint(circuit):
    db, _events, _settings, run, _target = circuit
    db.approvals.fail_phase = "complete"
    run()
    db.approvals.row["execution_checkpoint"]["extra"] = "fixture-not-public"
    view = ReplayApproval.model_validate(_public_approval(db.approvals.row)).model_dump()
    checkpoint = view["execution_checkpoint"]
    assert checkpoint["phase"] == "record_result" and checkpoint["outcome"] == "outcome_not_verified"
    assert checkpoint["local_commit_sha"] == COMMIT and checkpoint["pr_number"] == 17
    assert "extra" not in checkpoint and "proposed_content" not in str(checkpoint)


def test_ambiguous_checkpoint_write_does_not_run_side_effect(circuit):
    db, events, _settings, run, _target = circuit
    db.approvals.fail_phase = "create_pr"
    db.approvals.apply_then_raise = True
    assert run()["status"] == "partial"
    # The database may have applied the checkpoint even if the acknowledgement
    # was lost, but no provider call is made after an unconfirmed write.
    checkpoint = db.approvals.row["execution_checkpoint"]
    assert checkpoint["phase"] == "create_pr" and checkpoint["push_reported_success"] is True
    assert "create_pr" not in events and not db.delivery_results.rows
    assert run()["status"] == "already_processed"
