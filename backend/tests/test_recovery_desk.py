"""Recovery Desk route contracts with synthetic authorized provider and DB doubles."""
from copy import deepcopy
from datetime import datetime
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI, HTTPException

from app.api.deps import get_current_user
from app.api.routes import incidents as routes
from app.services import recovery_service as svc

NOW = datetime(2026, 12, 31, 12, 0)
SHA = "a" * 40
OTHER_SHA = "b" * 40


class Cursor:
    def __init__(self, rows):
        self.rows = rows

    def sort(self, *_):
        return self

    def limit(self, limit):
        self.rows = self.rows[:limit]
        return self

    async def to_list(self, limit):
        return deepcopy(self.rows[:limit])

    async def __aiter__(self):
        for row in self.rows:
            yield deepcopy(row)


def matches(row, query):
    for k, value in query.items():
        if isinstance(value, dict):
            if "$in" in value and row.get(k) not in value["$in"]:
                return False
            if "$ne" in value and row.get(k) == value["$ne"]:
                return False
        elif row.get(k) != value:
            return False
    return True


class Collection:
    def __init__(self, rows):
        self.rows = rows

    def find(self, query):
        return Cursor([row for row in self.rows if matches(row, query)])

    async def find_one(self, query):
        return next((deepcopy(row) for row in self.rows if matches(row, query)), None)

    async def update_one(self, query, update):
        for row in self.rows:
            if matches(row, query):
                row.update(deepcopy(update.get("$set", {})))
                for key, entry in update.get("$push", {}).items():
                    row.setdefault(key, []).append(deepcopy(entry))
                return SimpleNamespace(matched_count=1)
        return SimpleNamespace(matched_count=0)


@pytest.fixture
def workspace(monkeypatch):
    def incident(id_, owner, repo, session, **extra):
        return {
            "_id": id_, "userId": owner, "repositoryId": repo, "sessionId": session,
            "repositoryName": "fixture/repo", "headSha": SHA, "currentHeadSha": SHA,
            "status": "evidence_collected", "applicability": "current", "evidenceStrength": "supported",
            "incomplete": False, "workflowRunId": 824, "workflowRunAttempt": 2, "limitations": [],
            "evidenceIds": ["e1", "cross"], "updatedAt": NOW, "createdAt": NOW,
            "failureCategories": [], "workflowEvidenceIds": [], "relevantPaths": [],
            "deliveryHistory": [{"state": "previous targeted result retained"}],
            **extra,
        }
    records = [incident("a", "user-a", "10", "sa"),
               incident("revoked", "user-a", "20", "sr"),
               incident("b", "user-b", "30", "sb"),
               incident("historical", "user-a", "10", "sa", applicability="historical_fixed"),
               incident("unknown", "user-a", "10", "sa", applicability="historical_needs_verification")]
    db = SimpleNamespace(
        incidents=Collection(records),
        repository_automation_settings=Collection([
            {"userId": "user-a", "repositoryId": "10", "enabled": True},
            {"userId": "user-a", "repositoryId": "20", "enabled": True},
            {"userId": "user-b", "repositoryId": "30", "enabled": True},
        ]),
        sessions=Collection([
            {"_id": "sa", "userId": "user-a", "repoUrl": "https://github.com/fixture/repo.git",
             "defaultBranch": "main", "slugId": "session-a"},
            {"_id": "sr", "userId": "user-a", "repoUrl": "https://github.com/fixture/revoked.git"},
            {"_id": "sb", "userId": "user-b", "repoUrl": "https://github.com/fixture/other.git"},
        ]),
        evidence=Collection([
            {"id": "e1", "userId": "user-a", "sessionId": "sa", "path": "fixture.py",
             "excerpt": "Authorization: Bearer synthetic-fixture-secret"},
            {"id": "cross", "userId": "user-b", "sessionId": "sb", "excerpt": "OTHER TENANT"},
        ]),
    )
    state = {"user": "user-a", "denied": False, "head": SHA, "allowed": True}
    monkeypatch.setattr(routes, "get_db", lambda: db)
    monkeypatch.setattr(svc, "get_db", lambda: db)

    async def list_current(user):
        if state["denied"]:
            raise HTTPException(status_code=503, detail="fixture provider unavailable")
        if user=="user-a" and state["allowed"]:
            return [{"id": 10, "fullName": "fixture/repo", "cloneUrl": "https://github.com/fixture/repo.git"}]
        return []

    async def resolve(user, url):
        if state["denied"]:
            raise HTTPException(status_code=503, detail="fixture provider unavailable")
        if user!="user-a" or "revoked" in url or not state["allowed"]:
            raise HTTPException(status_code=404, detail="Incident not found")
        return {"repositoryId": "10"}

    async def gh_api(user, method, path):
        assert user=="user-a"
        assert method=="GET"
        assert path.endswith("/commits/main")
        return {"sha":state["head"]}

    monkeypatch.setattr(svc, "list_current_repositories", list_current)
    monkeypatch.setattr(svc, "resolve_authorized_repository", resolve)
    monkeypatch.setattr(svc, "github_api", gh_api)
    app = FastAPI()
    app.include_router(routes.router, prefix="/api/incidents")
    app.dependency_overrides[get_current_user] = lambda: {"_id": state["user"], "clerkId": state["user"]}
    return app, state, records


@pytest.mark.asyncio
async def test_feed_authorized_only_and_no_store(workspace):
    app, state, _ = workspace
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        r = await c.get("/api/incidents/recovery")
        assert r.status_code==200
        assert r.headers["cache-control"]=="no-store"
        assert {i["id"] for i in r.json()["incidents"]}=={"a","historical","unknown"}
        assert r.json()["accountId"]=="user-a"
        state["allowed"]=False
        assert (await c.get("/api/incidents/recovery")).json()["incidents"]==[]
        state["denied"]=True
        assert (await c.get("/api/incidents/recovery")).status_code==503


@pytest.mark.asyncio
async def test_direct_detail_and_export_cross_tenant_revoked(workspace):
    app, state, _ = workspace
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        r=await c.get("/api/incidents/recovery/a")
        assert r.status_code==200
        assert r.headers["cache-control"]=="no-store"
        data=r.json()
        assert data["headObservation"]["comparison"]=="matched"
        assert data["incident"]["workflowRunAttempt"]==2
        assert data["evidence"][0]["excerpt"]=="Authorization: Bearer [REDACTED]"
        assert len(data["evidence"])==1
        assert data["brief"]["mode"]=="collect"
        assert data["brief"]["assistantQuestion"] is None
        assert data["brief"]["modelInvoked"] is False
        assert "cross" not in data["brief"]["evidenceIds"]
        for id_ in ["b","revoked"]:
            assert (await c.get(f"/api/incidents/recovery/{id_}")).status_code==404
            assert (await c.get(f"/api/incidents/recovery/{id_}/handoff")).status_code==404
        state["allowed"]=False
        assert (await c.get("/api/incidents/recovery/a")).status_code==404
        assert (await c.get("/api/incidents/a")).status_code==404
        assert (await c.get("/api/incidents/a/export")).status_code==404
        assert (await c.put("/api/incidents/a/feedback",json={"disposition":"helpful"})).status_code==404


@pytest.mark.asyncio
async def test_append_only_cas_and_head_drift_preserves_prior_history(workspace):
    app,state,records=workspace
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url="http://test") as c:
        base="/api/incidents/recovery/a"
        v=(await c.get(base)).json()["recovery"]
        p={"basis":v["basis"],"version":v["version"],"decision":"review_current","note":"token=fixture-secret"}
        r=await c.put(base+"/decision",json=p)
        assert r.status_code==200
        assert r.json()["recovery"]["decision"]["note"]=="token=[REDACTED]"
        assert (await c.put(base+"/decision",json=p)).status_code==409
        state["head"]=OTHER_SHA
        changed=(await c.get(base)).json()
        assert changed["headObservation"]["comparison"]=="moved"
        assert changed["recovery"]["decisionStale"] is True
        assert "review_current" not in changed["recovery"]["availableDecisions"]
        p["version"]=1
        assert (await c.put(base+"/decision",json=p)).status_code==409
        p["decision"]="hold"
        assert (await c.put(base+"/decision",json=p)).status_code==200
        assert len(records[0]["recoveryDecisionHistory"])==2
        assert records[0]["deliveryHistory"]==[{"state":"previous targeted result retained"}]


@pytest.mark.asyncio
async def test_historical_unknown_no_action_and_handoff_parity(workspace):
    app,_,records=workspace
    records[0]["incomplete"]=True
    records[0]["history"]={"same_sha_failure_count":2,"same_sha_success_count":0}
    records[0]["limitations"]=["synthetic logs unavailable"]
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url="http://test") as c:
        for id_ in ["historical","unknown"]:
            d=(await c.get("/api/incidents/recovery/"+id_)).json()
            v=d["recovery"]
            assert "review_current" not in v["availableDecisions"]
            p={"basis":v["basis"],"version":v["version"],"decision":"review_current"}
            assert (await c.put(f"/api/incidents/recovery/{id_}/decision",json=p)).status_code==409
        h=(await c.get("/api/incidents/recovery/a/handoff")).text
        assert "Collection completeness: Incomplete" in h
        assert "Same-SHA successful runs: 0" in h
        assert "synthetic logs unavailable" in h and "synthetic-fixture-secret" not in h
        assert "OTHER TENANT" not in h
        assert "do not prove" in h
