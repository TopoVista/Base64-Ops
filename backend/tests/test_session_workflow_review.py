"""Real local Git snapshot and synthetic tenant metadata tests; no external providers."""

import json
import subprocess
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.middleware import is_expensive_path
from app.api.routes import workflow_review
from app.services import session_workflow_review as review
from app.services import workflow_snapshot_service as snapshots
from app.services import workspace_service as workspace
from app.services.candidate_workflow_proposal import TARGET

OWNER = "owner-a"
SLUG = "session-a"
SESSION_ID = "session-db-a"
REPO_URL = "https://github.com/example/repo"
PATH = ".github/workflows/ci.yml"
ROUTE = f"/api/session/{SLUG}/code/"


def git(root: Path, *args: str) -> str:
    return subprocess.check_output(["git", "-C", str(root), *args], text=True).strip()


class FakeCollection:
    def __init__(self, rows):
        self.rows = rows
        self.queries = []

    def matching(self, query):
        def value(row, key):
            for part in key.split("."):
                if not isinstance(row, dict):
                    return None
                row = row.get(part)
            return row

        def match(row):
            return all(
                (
                    isinstance(value(row, key), int) and value(row, key) > want["$gt"]
                    if isinstance(want, dict) and "$gt" in want
                    else value(row, key) in want["$in"] if isinstance(want, dict) and "$in" in want
                    else value(row, key) == want
                )
                for key, want in query.items()
            )
        return [row.copy() for row in self.rows if match(row)]

    async def find_one(self, query, *_args):
        self.queries.append(query)
        return next(iter(self.matching(query)), None)

    def find(self, query, *_args):
        self.queries.append(query)
        return Cursor(self.matching(query))


class Cursor:
    def __init__(self, rows):
        self.rows = rows

    def limit(self, count):
        assert count == 100
        self.rows = self.rows[:count]
        return self

    async def to_list(self, length):
        assert length == 100
        return self.rows[:length]


@pytest.fixture
def setup(monkeypatch, tmp_path):
    owned = tmp_path / OWNER / SLUG
    repo = owned / "repo"
    (repo / ".github/workflows").mkdir(parents=True)
    source = """name: Exact fixture
on: [pull_request]
jobs:
  lint:
    runs-on: ubuntu-latest
    steps:
      - run: echo fixture
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci
      - run: npm run build
"""
    (repo / PATH).write_text(source)
    (repo / ".github/workflows/protected.yml").write_text("token: sk-synthetic-token-1234567890123456\n")
    (repo / "package.json").write_text(json.dumps({
        "name": "fixture", "version": "1.0.0", "scripts": {"build": "vite build"},
    }))
    (repo / "package-lock.json").write_text(json.dumps({
        "name": "fixture", "version": "1.0.0", "lockfileVersion": 3,
        "packages": {"": {"name": "fixture", "version": "1.0.0"}},
    }))
    git(repo, "init", "-b", "main")
    git(repo, "config", "user.email", "fixture@example.invalid")
    git(repo, "config", "user.name", "Fixture")
    git(repo, "remote", "add", "origin", REPO_URL)
    git(repo, "add", ".")
    git(repo, "commit", "-qm", "fixture")
    sha = git(repo, "rev-parse", "HEAD")
    blob = git(repo, "rev-parse", f"HEAD:{PATH}")
    session = {
        "_id": SESSION_ID, "userId": OWNER, "slugId": SLUG, "repoUrl": REPO_URL,
        "defaultBranch": "main", "branchName": "agent/other",
    }
    indexed = {
        "_id": "index-a", "userId": OWNER, "sessionId": SESSION_ID, "repositoryId": REPO_URL,
        "commitSha": sha, "validAt": sha, "status": "ready", "chunkCount": 4,
        "corpusHash": "a"*64, "knownAt": "fixture-index-time",
    }
    evidence = {
        "id": "evidence-a", "userId": OWNER, "sessionId": SESSION_ID, "repositoryId": REPO_URL,
        "commitSha": sha, "path": PATH, "sourceType": "repo_file", "metadata": {"state": "current"},
        "contentHash": "b"*64, "retrievedAt": "fixture-evidence-time",
    }
    db = type("DB", (), {})()
    db.sessions = FakeCollection([session])
    db.rag_snapshots = FakeCollection([indexed])
    db.evidence = FakeCollection([evidence])
    monkeypatch.setattr(review, "get_db", lambda: db)
    monkeypatch.setattr(snapshots, "get_db", lambda: db)

    def owned_path(user_id, slug):
        assert user_id == OWNER and slug == SLUG, "Cross-tenant workspace access"
        return owned

    monkeypatch.setattr(workspace, "workspace_path", owned_path)

    def forbidden(*_args, **_kwargs):
        pytest.fail("No provider, clone, fetch, prepare, or persistence should be invoked")

    monkeypatch.setattr(workspace, "get_github_access_token", forbidden)
    monkeypatch.setattr(workspace.WorkspaceService, "_publish_checkout", forbidden)
    monkeypatch.setattr(workspace.WorkspaceService, "ensure_workspace", forbidden)

    app = FastAPI()
    app.include_router(workflow_review.router, prefix="/api/session")
    user = {"_id": OWNER, "clerkId": "clerk-a"}
    app.dependency_overrides[workflow_review.get_current_user] = lambda: user
    return TestClient(app), db, repo, user, {"sha": sha, "branch": "main", "path": PATH, "blob": blob}


def test_exact_indexed_source_scenario_and_no_mutation(setup):
    client, db, repo, _user, identity = setup
    before = git(repo, "status", "--porcelain")
    body = {**identity, "outcomes": [{"job": "lint", "outcome": "failure"}],
            "addDependency": {"from": "lint", "to": "build"}}
    response = client.post(ROUTE + "workflow-simulation", json=body)
    assert response.status_code == 200, response.text
    result = response.json()
    assert response.headers["Cache-Control"] == "no-store"
    assert result["accountId"] == "clerk-a" and result["sessionOwnerId"] == OWNER
    assert result["headSha"] == identity["sha"] and result["blobSha"] == identity["blob"]
    assert result["simulation"]["mode"] == "declared_static_dry_run"
    assert result["simulation"]["executed"] is False
    rows = {row["id"]: row for row in result["simulation"]["after"]}
    assert rows["build"]["state"] == "blocked_by_prerequisite"
    assert rows["build"]["declared_stage"] == 2
    assert git(repo, "status", "--porcelain") == before
    assert not db.evidence.queries


def test_candidate_preview_requires_real_current_evidence_and_never_writes(setup):
    client, db, repo, _user, identity = setup
    response = client.post(ROUTE + "workflow-node-proposal", json={**identity, "job": "build"})
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["proposal"]["status"] == "proposed_not_executed"
    assert result["proposal"]["source_receipts"][0]["git_blob_oid"] == identity["blob"]
    assert result["proposal"]["proposal"]["edits"][0]["path"] == TARGET
    initial_query = {
        "userId": OWNER, "sessionId": SESSION_ID, "repositoryId": REPO_URL,
        "commitSha": identity["sha"], "path": PATH, "sourceType": "repo_file", "metadata.state": "current",
    }
    assert db.evidence.queries == [initial_query, {**initial_query, "id": {"$in": ["evidence-a"]}}]
    assert not (repo / TARGET).exists()
    assert git(repo, "status", "--porcelain") == ""
    db.evidence.rows[0]["metadata"]["state"] = "historical"
    refused = client.post(ROUTE + "workflow-node-proposal", json={**identity, "job": "build"})
    assert refused.status_code == 409
    assert "No matching current-source" in refused.json()["detail"]


@pytest.mark.parametrize("route,extra", [
    ("workflow-simulation", {}), ("workflow-node-proposal", {"job": "build"}),
])
def test_cross_tenant_stops_before_index_or_workspace(setup, route, extra):
    client, db, _repo, user, identity = setup
    user["_id"] = "owner-b"
    result = client.post(ROUTE + route, json={**identity, **extra})
    assert result.status_code == 404
    assert db.rag_snapshots.queries == []
    assert db.evidence.queries == []


def test_foreign_stale_or_empty_index_denied_before_sources(setup):
    client, db, _repo, _user, identity = setup
    index = db.rag_snapshots.rows[0]
    for field, value in (("userId", "owner-b"), ("validAt", "f"*40), ("commitSha", "f"*40),
                         ("status", "empty"), ("chunkCount", 0)):
        original = index[field]
        index[field] = value
        result = client.post(ROUTE + "workflow-simulation", json=identity)
        assert result.status_code == 409 and "exact-revision index" in result.json()["detail"]
        index[field] = original


@pytest.mark.parametrize("update", [
    {"blob": "a"*40}, {"branch": "foreign"}, {"path": ".github/workflows/missing.yml"},
])
def test_forged_snapshot_identity_rejected(setup, update):
    client, _db, _repo, _user, identity = setup
    assert client.post(ROUTE + "workflow-simulation", json={**identity, **update}).status_code == 409


def test_protected_source_redacts_error_and_does_not_simulate(setup):
    client, _db, repo, _user, identity = setup
    path = ".github/workflows/protected.yml"
    blob = git(repo, "rev-parse", f"HEAD:{path}")
    response = client.post(ROUTE + "workflow-simulation", json={**identity, "path": path, "blob": blob})
    assert response.status_code == 409
    assert "protected source" in response.json()["detail"]
    assert "synthetic-token" not in response.text


def test_changed_checkout_is_rejected_even_when_index_exists(setup):
    client, _db, repo, _user, identity = setup
    git(repo, "commit", "--allow-empty", "-qm", "new")
    response = client.post(ROUTE + "workflow-simulation", json=identity)
    assert response.status_code == 409
    assert "revision changed" in response.json()["detail"]


@pytest.mark.parametrize("extra", [
    {"repository": "other/repo"}, {"owner_id": "owner-b"}, {"evidence": ["forged"]},
    {"source": "jobs: {}"}, {"outcomes": [{"job": "lint", "outcome": "success"}] * 41},
])
def test_request_cannot_supply_authority_or_bytes(setup, extra):
    client, db, _repo, _user, identity = setup
    response = client.post(ROUTE + "workflow-simulation", json={**identity, **extra})
    assert response.status_code == 422
    assert db.sessions.queries == []


def test_rate_limit_classification():
    assert is_expensive_path(ROUTE + "workflow-simulation")
    assert is_expensive_path(ROUTE + "workflow-node-proposal")



@pytest.mark.parametrize("lane", ["simulation", "proposal"])
@pytest.mark.parametrize("mutation", [
    "index_removed", "index_id", "index_chunks", "index_status", "index_valid_at",
    "index_republished", "index_corpus", "session_branch", "session_repo_id",
    "session_owner", "session_repo_url", "checkout_branch", "checkout_sha",
])
def test_midflight_revalidation_rejects_changed_admission(setup, monkeypatch, lane, mutation):
    client, db, repo, _user, identity = setup

    def mutate():
        index = db.rag_snapshots.rows[0]
        session = db.sessions.rows[0]
        if mutation == "index_removed":
            db.rag_snapshots.rows.clear()
        elif mutation == "index_id":
            index["_id"] = "replacement"
        elif mutation == "index_chunks":
            index["chunkCount"] = 5
        elif mutation == "index_status":
            index["status"] = "empty"
        elif mutation == "index_valid_at":
            index["validAt"] = "f"*40
        elif mutation == "index_republished":
            index["knownAt"] = "later-index-time"
        elif mutation == "index_corpus":
            index["corpusHash"] = "c"*64
        elif mutation == "session_branch":
            session["branchName"] = "agent/other-new"
        elif mutation == "session_repo_id":
            session["repositoryId"] = REPO_URL
        elif mutation == "session_owner":
            session["userId"] = "owner-b"
        elif mutation == "session_repo_url":
            session["repoUrl"] = "https://github.com/example/other"
        elif mutation == "checkout_branch":
            git(repo, "checkout", "-b", "agent/other")
        elif mutation == "checkout_sha":
            git(repo, "commit", "--allow-empty", "-qm", "new revision")

    if lane == "simulation":
        original = review.simulate

        def model(*args):
            result = original(*args)
            # Mutation occurs in the worker thread before the result is returned.
            mutate()
            return result

        monkeypatch.setattr(review, "simulate", model)
        result = client.post(ROUTE + "workflow-simulation", json=identity)
    else:
        original = review.compile_node_verification

        def compiler(**kwargs):
            result = original(**kwargs)
            mutate()
            return result

        monkeypatch.setattr(review, "compile_node_verification", compiler)
        result = client.post(ROUTE + "workflow-node-proposal", json={**identity, "job": "build"})
    assert result.status_code in {404, 409}, result.text
    assert "simulation" not in result.json() and "proposal" not in result.json()
    assert not (repo / TARGET).exists()


@pytest.mark.parametrize("mutation", ["historical", "deleted", "content_hash", "retrieved_at", "owner", "duplicate"])
def test_midflight_evidence_provenance_change_discards_proposal(setup, monkeypatch, mutation):
    client, db, repo, _user, identity = setup
    original = review.compile_node_verification

    def compiler(**kwargs):
        result = original(**kwargs)
        evidence = db.evidence.rows[0]
        if mutation == "historical":
            evidence["metadata"]["state"] = "historical"
        elif mutation == "deleted":
            db.evidence.rows.clear()
        elif mutation == "content_hash":
            evidence["contentHash"] = "c"*64
        elif mutation == "retrieved_at":
            evidence["retrievedAt"] = "later"
        elif mutation == "owner":
            evidence["userId"] = "owner-b"
        elif mutation == "duplicate":
            db.evidence.rows.append(evidence.copy())
        return result

    monkeypatch.setattr(review, "compile_node_verification", compiler)
    result = client.post(ROUTE + "workflow-node-proposal", json={**identity, "job": "build"})
    assert result.status_code == 409, result.text
    assert "evidence" in result.json()["detail"].lower()
    assert db.evidence.queries[-1]["id"] == {"$in": ["evidence-a"]}
    assert not (repo / TARGET).exists()
