import asyncio
import hashlib
import json

import pytest
import test_session_workflow_review as workflow
from fastapi import HTTPException
from test_session_workflow_review import OWNER, SLUG, git

from app.services import indexed_kubernetes_review as kube

# Register the existing @pytest.fixture here and keep it importable by downstream tests.
setup = workflow.setup

SERVICE = """apiVersion: v1
kind: Service
metadata:
  name: test-service
  namespace: test
spec:
  selector:
    app: test-app
"""
WORKLOAD = """apiVersion: apps/v1
kind: Deployment
metadata:
  name: test-app
  namespace: test
spec:
  selector:
    matchLabels:
      app: test-app
  template:
    metadata:
      labels:
        app: test-app
    spec:
      containers:
      - name: app
        env:
        - name: TOKEN
          value: synthetic-secret-canary
"""

def enroll(setup, files):
    _, db, repo, _, _ = setup
    for name, text in files.items():
        dest = repo / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(text)
    git(repo, "add", ".")
    git(repo, "commit", "-qm", "declarations")
    sha = git(repo, "rev-parse", "HEAD")
    db.rag_snapshots.rows[0].update(commitSha=sha, validAt=sha)
    return db, repo, sha

def call(owner=OWNER, slug=SLUG):
    return asyncio.run(kube.project_indexed_kubernetes(user_id=owner, slug_id=slug))

def pair():
    return {"k8s/service.yaml": SERVICE, "kubernetes/workload.yml": WORKLOAD}

def refusal(owner=OWNER, slug=SLUG):
    with pytest.raises(HTTPException) as caught:
        call(owner, slug)
    assert caught.value.status_code == 409
    assert caught.value.detail == "Kubernetes declaration unavailable"

def test_positive_and_committed_not_working_tree(setup):
    db, repo, sha = enroll(setup, pair())
    (repo / "k8s/service.yaml").write_text("dirty")
    (repo / "k8s/untracked.yaml").write_text("untracked")
    result = call()
    assert result["commit"] == sha and result["repository"] == "example/repo"
    assert result["runtime"] == "unknown" and len(result["selectedFiles"]) == 2
    assert len(result["declaredMatchesInSelection"]) == 1
    service = result["declaredMatchesInSelection"][0]["service"]
    assert service["blobSha"] == git(repo, "rev-parse", "HEAD:k8s/service.yaml")
    assert service["sha256"] == hashlib.sha256(SERVICE.encode()).hexdigest()
    assert service["lines"]["name"] == 4
    assert "synthetic-secret-canary" not in json.dumps(result)
    assert "dirty" not in json.dumps(result) and "untracked" not in json.dumps(result)

@pytest.mark.parametrize("mutant", [
    {"k8s/other.yaml": WORKLOAD.replace("name: test-app", "name: other", 1)},
    {"k8s/other.yaml": SERVICE},
    {"k8s/other.yaml": "kind: Secret\napiVersion: v1\ndata: {token: synthetic-canary}\n"},
    {"k8s/other.yaml": "kind: ConfigMap\napiVersion: v1\ndata: {token: synthetic-canary}\n"},
    {"k8s/overlays/other.yaml": SERVICE},
    {"k8s/other.yaml": SERVICE + "\n---\n"+SERVICE},
    {"k8s/other.yaml": SERVICE.replace("namespace: test", "namespace: other")},
    {"k8s/other.yaml": SERVICE.replace("namespace: test", "namespace: test\n  namespace: test")},
    {"k8s/other.yaml": SERVICE.replace("namespace: test", "namespace: &a test")},
    {"k8s/other.yaml": SERVICE.replace("name: test-service","name: |-\n    test-service")},
    {"k8s/other.yaml": "# prefix\u0085"+SERVICE},
])
def test_complete_selection_refuses(setup, mutant):
    enroll(setup, {**pair(), **mutant})
    refusal()

def test_no_manifests(setup):
    refusal()

def test_missing_pair(setup):
    enroll(setup, {"k8s/only.yaml": SERVICE})
    refusal()

def test_foreign_owner(setup):
    enroll(setup, pair())
    refusal("other-owner")

def test_stale_index(setup):
    db, _, _ = enroll(setup, pair())
    db.rag_snapshots.rows[0]["validAt"] = "0"*40
    refusal()

def test_symlink(setup):
    db, repo, _ = enroll(setup, pair())
    (repo / "k8s/link.yaml").symlink_to("service.yaml")
    git(repo, "add", ".")
    git(repo, "commit", "-qm", "link")
    sha = git(repo, "rev-parse", "HEAD")
    db.rag_snapshots.rows[0].update(commitSha=sha, validAt=sha)
    refusal()

@pytest.mark.parametrize("field,value", [("corpusHash","changed"),("status","stale"),("_id","other")])
def test_post_projection_index_change(setup, monkeypatch, field, value):
    db, _, _ = enroll(setup, pair())
    original = kube._project
    def change(ctx):
        result = original(ctx)
        db.rag_snapshots.rows[0][field] = value
        return result
    monkeypatch.setattr(kube, "_project", change)
    refusal()

def test_post_projection_session_replacement(setup, monkeypatch):
    db, _, _ = enroll(setup, pair())
    original = kube._project
    def change(ctx):
        result = original(ctx)
        db.sessions.rows[0]["_id"] = "replacement"
        db.rag_snapshots.rows[0]["sessionId"] = "replacement"
        return result
    monkeypatch.setattr(kube, "_project", change)
    refusal()

def test_post_projection_head_change(setup, monkeypatch):
    db, repo, _ = enroll(setup, pair())
    original = kube._project
    def change(ctx):
        result = original(ctx)
        git(repo, "commit", "--allow-empty", "-qm", "new revision")
        sha = git(repo, "rev-parse", "HEAD")
        db.rag_snapshots.rows[0].update(commitSha=sha, validAt=sha)
        return result
    monkeypatch.setattr(kube, "_project", change)
    refusal()


@pytest.mark.parametrize("change_kind", ["index", "origin"])
def test_final_session_reread_race_first_request_refuses(setup, monkeypatch, change_kind):
    db, repo, _ = enroll(setup, pair())
    real = db.sessions.find_one
    count = 0

    async def change(*args):
        nonlocal count
        count += 1
        if count == 4:
            if change_kind == "index":
                db.rag_snapshots.rows[0]["status"] = "stale"
            else:
                git(repo, "remote", "set-url", "origin", "https://github.com/example/foreign")
        return await real(*args)

    monkeypatch.setattr(db.sessions, "find_one", change)
    first_refused = False
    try:
        first = call()
        print("first result:", first["status"])
    except HTTPException as exc:
        assert exc.status_code == 409
        first_refused = True
        print("first request: refused", exc.status_code)
    assert count == 4
    refusal()
    assert first_refused, "First request returned a stale declaration"


@pytest.mark.parametrize("stage,field,value", [
    ("workspace", "repoUrl", "https://github.com/example/reassigned"),
    ("index", "repoUrl", "https://github.com/example/reassigned"),
    ("index", "repositoryId", "replacement-repository"),
    ("index", "userId", "foreign-owner"),
    ("index", "_id", "replacement-session"),
])
def test_session_rebound_during_post_projection_recheck(setup, monkeypatch, stage, field, value):
    db, _, _ = enroll(setup, pair())
    if stage == "workspace":
        target, method = kube.admission.WorkspaceService, "read_existing_workspace"
    else:
        target, method = db.rag_snapshots, "find_one"
    original = getattr(target, method)
    reads = 0

    async def rebind(*args, **kwargs):
        nonlocal reads
        reads += 1
        if reads == 4:  # Second lookup in the post-projection admission.
            db.sessions.rows[0][field] = value
        return await original(*args, **kwargs)

    monkeypatch.setattr(target, method, rebind)
    refusal()
    assert reads == 4
    refusal()


@pytest.mark.parametrize("field", range(4))
def test_exact_request_identity_refusal(setup, monkeypatch, field):
    db, _, sha = enroll(setup, pair())
    expected = [db.sessions.rows[0]["_id"], "example/repo", sha, git(setup[2], "rev-parse", "--abbrev-ref", "HEAD")]
    expected[field] = "mismatch"
    def forbidden(_):
        pytest.fail("projection must not run for mismatched request")
    monkeypatch.setattr(kube, "_project", forbidden)
    with pytest.raises(HTTPException) as caught:
        asyncio.run(kube.project_indexed_kubernetes(user_id=OWNER, slug_id=SLUG, expected=tuple(expected)))
    assert caught.value.status_code == 409


def test_exact_request_identity_valid(setup):
    db, _, sha = enroll(setup, pair())
    # Derive branch from the same committed workspace, not user input.
    branch = git(setup[2], "rev-parse", "--abbrev-ref", "HEAD")
    result = asyncio.run(kube.project_indexed_kubernetes(user_id=OWNER, slug_id=SLUG,
        expected=(db.sessions.rows[0]["_id"], "example/repo", sha, branch)))
    assert result["commit"] == sha


def test_kubernetes_route_no_source_echo_and_explicit_pin(setup):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from app.api import deps
    from app.api.routes.workflow_review import router
    db, repo, sha = enroll(setup, pair())
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[deps.get_current_user] = lambda: {"_id": OWNER, "clerkId": "fixture-account"}
    request = {"sessionId": db.sessions.rows[0]["_id"], "repository": "example/repo", "sha": sha,
               "branch": git(repo, "rev-parse", "--abbrev-ref", "HEAD")}
    with TestClient(app) as client:
        url = f"/{SLUG}/code/kubernetes-infrastructure"
        ok = client.post(url, json=request)
        assert ok.status_code == 200 and ok.headers["cache-control"] == "no-store"
        data = ok.json()
        assert data["accountId"] == "fixture-account" and data["sessionOwnerId"] == OWNER
        assert data["sessionId"] == request["sessionId"] and data["slugId"] == SLUG
        assert data["commit"] == sha and "synthetic-secret-canary" not in ok.text
        for bad in ({**request,"sha":"0"*40}, {**request,"sessionId":"foreign-session"}):
            response = client.post(url, json=bad)
            assert response.status_code == 409 and response.headers["cache-control"] == "no-store"
        response = client.post(url, json={**request,"source":"synthetic-echo-canary"})
        assert response.status_code == 422 and "synthetic-echo-canary" not in response.text
        assert client.post(url, json={"sessionId":request["sessionId"],"repository":"example/repo"}).status_code == 422
