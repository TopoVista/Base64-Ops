"""Synthetic races through the real ordinary decision service; no remote actions."""

import asyncio
from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException

from app.schemas.session import ApprovalDecisionRequest
from app.services import session_service as service


def ordinary(user="owner", session="s", approval="a", run="run"):
    return {
        "id": approval,
        "userId": user,
        "sessionId": session,
        "status": "pending",
        "action": "Inspect fictional file",
        "runId": run,
    }


def matches(row, query):
    return all(row.get(key) == value for key, value in query.items())


class Persistence:
    def __init__(self, monkeypatch, *, gated=None, run="run", with_receipt=True):
        self.gated = gated
        self.entering = asyncio.Event()
        self.release = asyncio.Event()
        self.rows = [
            ordinary(run=run),
            ordinary(session="s2", run=run),
            ordinary(user="other", session="s3", run=run),
            ordinary(approval="sibling", run=run),
        ]
        self.snapshots = [
            {"userId": r["userId"], "sessionId": r["sessionId"], "runId": r["runId"],
             "approvals": [deepcopy(r)]}
            for r in self.rows[:3]
        ]
        self.snapshots[0]["approvals"].append(deepcopy(self.rows[3]))
        if with_receipt:
            self.snapshots[0]["deliveryResult"] = {
                "status": "success", "delivery_plan_id": "previous", "ledgerReceiptId": "fixture"
            }
        self.initial = deepcopy((self.rows, self.snapshots))
        self.writes = []
        self.resume = AsyncMock(return_value={"final": "Synthetic result"})
        self.messages = AsyncMock(return_value={"content": "Synthetic result"})
        db = SimpleNamespace(
            sessions=SimpleNamespace(find_one=self.find_session),
            approvals=SimpleNamespace(find_one=self.find_approval, update_one=self.write),
            investigations=SimpleNamespace(update_many=self.write_snapshot),
        )
        monkeypatch.setattr(service, "get_db", lambda: db)
        monkeypatch.setattr(service, "append_message", self.messages)
        monkeypatch.setattr(service.agent_graph, "resume", self.resume)

    async def find_session(self, query):
        session_ids = {("owner", "slug"): "s", ("owner", "other-slug"): "s2",
                       ("other", "slug"): "s3"}
        session = session_ids.get((query["userId"], query["slugId"]))
        return {"_id": session} if session else None

    async def find_approval(self, query):
        return next((deepcopy(r) for r in self.rows if matches(r, query)), None)

    async def write(self, query, changes):
        value = changes["$set"]
        if value["decision"]["note"] == self.gated and self.gated is not None:
            self.entering.set()
            await self.release.wait()
        self.writes.append((deepcopy(query), deepcopy(value)))
        assert query == {"id": "a", "userId": "owner", "sessionId": "s", "status": "pending"}
        # No awaits between checking pending and writing the terminal decision:
        # one synthetic atomic update, equivalent to Mongo update_one semantics.
        row = next((r for r in self.rows if matches(r, query)), None)
        if row is None:
            return SimpleNamespace(matched_count=0)
        row.update(deepcopy(value))
        return SimpleNamespace(matched_count=1)

    async def write_snapshot(self, query, changes):
        assert query == {"userId": "owner", "sessionId": "s", "runId": "run", "approvals.id": "a"}
        assert changes == {"$set": {"approvals.$.status": "reject"}}
        for snapshot in self.snapshots:
            if matches(snapshot, {k: v for k, v in query.items() if k != "approvals.id"}):
                item = next((a for a in snapshot["approvals"] if a["id"] == query["approvals.id"]), None)
                if item is not None:
                    item["status"] = "reject"

    def assert_isolated(self, *, winner, run="run"):
        assert self.rows[0]["status"] == winner
        assert self.rows[1:] == self.initial[0][1:]
        assert self.snapshots[1:] == self.initial[1][1:]
        expected = deepcopy(self.initial[1][0])
        if winner == "reject" and run:
            expected["approvals"][0]["status"] = "reject"
        assert self.snapshots[0] == expected


def payload(decision, note=None):
    return ApprovalDecisionRequest(
        decision=decision,
        editedArgs={"path": "synthetic.txt"} if decision == "edit" else None,
        note=note,
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("stale,winner", [
    ("approve", "reject"), ("edit", "reject"), ("reject", "approve"),
    ("reject", "edit"), ("approve", "approve"), ("edit", "edit"),
    ("edit", "approve"), ("approve", "edit"),
])
async def test_single_winner_under_stale_reads(monkeypatch, stale, winner):
    p = Persistence(monkeypatch, gated="stale")
    previous = asyncio.create_task(service.decide_approval("owner", "slug", "a", payload(stale, "stale")))
    try:
        await asyncio.wait_for(p.entering.wait(), timeout=5)
        accepted = await service.decide_approval("owner", "slug", "a", payload(winner, "winner"))
        assert accepted["approval"]["status"] == winner
    finally:
        p.release.set()
    with pytest.raises(HTTPException) as exc:
        await previous
    assert exc.value.status_code == 409
    p.assert_isolated(winner=winner)
    assert p.rows[0]["decision"]["note"] == "winner"
    assert len(p.writes) == 2
    p.messages.assert_awaited_once()
    if winner == "reject":
        p.resume.assert_not_awaited()
    else:
        p.resume.assert_awaited_once_with("slug", payload(winner, "winner").model_dump())


@pytest.mark.asyncio
@pytest.mark.parametrize("winner", ["approve", "edit", "reject"])
async def test_runless_decision_preserves_absent_delivery_and_neighbors(monkeypatch, winner):
    p = Persistence(monkeypatch, run=None, with_receipt=False)
    accepted = await service.decide_approval("owner", "slug", "a", payload(winner))
    assert accepted["approval"]["status"] == winner
    p.assert_isolated(winner=winner, run=None)
    assert "deliveryResult" not in p.snapshots[0]
    with pytest.raises(HTTPException) as exc:
        await service.decide_approval("owner", "slug", "a", payload("approve"))
    assert exc.value.status_code == 409
    assert len(p.writes) == 1
    assert p.messages.await_count == 1
    assert p.resume.await_count == int(winner != "reject")


@pytest.mark.asyncio
async def test_foreign_or_other_session_approval_not_selected(monkeypatch):
    p = Persistence(monkeypatch)
    # Give the current owner's row a different identifier; foreign/session
    # rows still contain the requested ID.
    p.rows[0]["id"] = "elsewhere"
    expected = deepcopy((p.rows, p.snapshots))
    with pytest.raises(HTTPException) as exc:
        await service.decide_approval("owner", "slug", "a", payload("approve"))
    assert exc.value.status_code == 404
    assert (p.rows, p.snapshots) == expected
    assert p.writes == []
    p.resume.assert_not_awaited()
    p.messages.assert_not_awaited()


@pytest.mark.asyncio
async def test_resume_failure_keeps_claim_and_retry_does_not_resume_again(monkeypatch):
    p = Persistence(monkeypatch)
    p.resume.side_effect = RuntimeError("Synthetic continuation failed")
    with pytest.raises(RuntimeError, match="Synthetic continuation failed"):
        await service.decide_approval("owner", "slug", "a", payload("approve"))
    p.assert_isolated(winner="approve")
    with pytest.raises(HTTPException) as exc:
        await service.decide_approval("owner", "slug", "a", payload("approve"))
    assert exc.value.status_code == 409
    p.resume.assert_awaited_once()
    p.messages.assert_not_awaited()
    assert len(p.writes) == 1
