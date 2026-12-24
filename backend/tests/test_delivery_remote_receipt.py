from datetime import UTC, datetime

import pytest

from app.schemas.delivery import DeliveryPlan
from app.services import delivery_service
from app.services.delivery_service import DeliveryService


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "case",
    ["exact", "stale_base", "stale_head", "unknown", "post_error", "receipt_error", "push_timeout", "push_error"],
)
async def test_execution_persists_exact_observed_pr_or_partial(tmp_path, monkeypatch, case):
    plan = DeliveryPlan(
        id="dpl_fixture_record",
        user_id="user",
        session_id="session",
        run_id="run",
        repository_id="https://github.com/owner/repo",
        base_branch="main",
        base_sha="a" * 40,
        title="Fix fixture",
        rationale="Synthetic",
        files=[],
        validation_steps=[],
        risk_level="low",
        created_at=datetime.now(UTC),
    )
    approval = {"id": "approval", "delivery_plan_id": plan.id, "user_id": "user", "status": "approved"}

    class Collection:
        def __init__(self, value=None):
            self.value = value
            self.records = []
            self.updates = []

        async def find_one(self, *_args, **_kwargs):
            return self.value

        async def find_one_and_update(self, *_args, **_kwargs):
            return {**self.value, "status": "executing"}

        async def insert_one(self, value):
            self.records.append(dict(value))

        async def update_one(self, query, update):
            self.updates.append(update)

    class DB:
        approvals = Collection(approval)
        delivery_plans = Collection(plan.model_dump())
        delivery_results = Collection()

    db = DB()
    monkeypatch.setattr(delivery_service, "get_db", lambda: db)

    async def auth(*_args, **_kwargs):
        return None

    monkeypatch.setattr(delivery_service.PolicyAuthorityService, "assert_execution_authorized", auth)

    async def receipt(*_args, **_kwargs):
        if case == "receipt_error":
            raise RuntimeError("synthetic signer unavailable")
        return {"id": "receipt", "manifestHash": "hash"}

    monkeypatch.setattr(delivery_service.AssuranceLedgerService, "record_delivery_receipt", receipt)
    service = DeliveryService()
    monkeypatch.setattr(service, "validate_binding", lambda *_: None)
    monkeypatch.setattr(service, "validate_plan", lambda *_: [])

    class Workspace:
        async def verified_ci_head(self, *_args):
            return "a" * 40

        async def remote_branch_head(self, *_args):
            return "a" * 40

        async def ensure_branch(self, *_args):
            return {"success": True}

        def commit_all(self, *_args):
            return {"success": True}

        def head_commit(self, *_args):
            return "b" * 40

        def push_branch(self, *_args):
            if case == "push_timeout":
                raise TimeoutError("synthetic timeout after possible push")
            if case == "push_error":
                return {"success": False, "output": "synthetic error"}
            return {"success": True}

    service.workspace = Workspace()
    calls = []

    async def api(_user, method, path, **kwargs):
        calls.append((method, path))
        if case == "post_error":
            raise TimeoutError("synthetic untrusted error")
        branch = kwargs["json"]["head"]
        if case == "unknown":
            return {"number": 7, "html_url": "https://untrusted.invalid/secret"}
        return {
            "number": 7,
            "html_url": "https://untrusted.invalid/secret",
            "draft": True,
            "base": {
                "sha": ("c" if case == "stale_base" else "a") * 40,
                "ref": "main",
                "repo": {"full_name": "owner/repo"},
            },
            "head": {
                "sha": ("d" if case == "stale_head" else "b") * 40,
                "ref": branch,
                "repo": {"full_name": "owner/repo"},
            },
        }

    monkeypatch.setattr(delivery_service, "github_api", api)
    outcome = await service.execute(
        user_id="user", approval_id="approval", repo_path=tmp_path, repo_url=plan.repository_id
    )
    assert len(db.delivery_results.records) == 1
    assert outcome["status"] == ("success" if case == "exact" else "partial")
    result = outcome["result"]
    assert result["expected_base_sha"] == "a" * 40
    assert result["branch_push_attempted"]
    if case in {"push_timeout", "push_error"}:
        assert not result["branch_push_confirmed"] and not result["pr_request_attempted"]
        assert result["commit_sha"] == "b" * 40 and result["branch_name"].startswith("base64/")
        assert not calls and result["pull_request_number"] is None
        assert db.approvals.updates[-1]["$set"]["status"] == "failed"
        return
    assert result["branch_push_confirmed"] and result["pr_request_attempted"]
    assert result["commit_sha"] == "b" * 40
    assert calls == [("POST", "/repos/owner/repo/pulls")]
    assert result["pull_request_url"] == (None if case == "post_error" else "https://github.com/owner/repo/pull/7")
    assert result["observed_pr_base_sha"] == (
        None if case in {"unknown", "post_error"} else ("c" if case == "stale_base" else "a") * 40
    )
    assert result["observed_pr_head_sha"] == (
        None if case in {"unknown", "post_error"} else ("d" if case == "stale_head" else "b") * 40
    )
    assert db.approvals.updates[-1]["$set"]["status"] == ("executed" if case == "exact" else "failed")
    assert "untrusted.invalid" not in str(outcome)
