import asyncio
import hashlib
import subprocess

import pytest
from fastapi import HTTPException

from app.services import workflow_snapshot_service as svc


def git(repo, *args):
    return subprocess.check_output(["git", *args], cwd=repo).decode().strip()


@pytest.fixture
def repo(tmp_path):
    git(tmp_path, "init", "-b", "main")
    git(tmp_path, "config", "user.email", "fixture@example.invalid")
    git(tmp_path, "config", "user.name", "Fixture")
    p = tmp_path / ".github/workflows"
    p.mkdir(parents=True)
    # Preserve CRLF and trailing spaces exactly; a read_text-based fixture would lose these.
    (p / "ci.yml").write_bytes(b"name: fixture\r\non: [workflow_dispatch]\r\njobs: {}  \r\n")
    (p / "second.yaml").write_bytes(b"name: second\n")
    (p / "protected.yml").write_text("token: sk-synthetic-token-1234567890123456\n")
    (p / "binary.yml").write_bytes(b"\xff\x01")
    (p / "oversize.yml").write_bytes(b"x" * 65_537)
    (p / "symlink.yml").symlink_to("ci.yml")
    git(tmp_path, "add", ".")
    git(tmp_path, "commit", "-m", "fixture")
    return tmp_path


def test_exact_committed_workflow_snapshot(repo):
    inventory = svc._capture_inventory(repo)
    paths = {item["path"]: item["blobSha"] for item in inventory["workflows"]}
    assert ".github/workflows/symlink.yml" not in paths
    assert inventory["headSha"] == git(repo, "rev-parse", "HEAD")
    assert inventory["branch"] == "main"
    path = ".github/workflows/ci.yml"
    original = (repo / path).read_bytes()
    # An agent's working-tree change must not be passed off as the committed blob.
    (repo / path).write_text("uncommitted draft")
    (repo / ".github/workflows/untracked.yml").write_text("untracked")
    result = svc._capture_blob(repo, inventory["headSha"], "main", path, paths[path])
    assert result["content"].encode() == original
    assert result["sha256"] == hashlib.sha256(original).hexdigest()
    assert result["blobSha"] == git(repo, "rev-parse", f"HEAD:{path}")
    assert not any(x["path"].endswith("untracked.yml") for x in svc._capture_inventory(repo)["workflows"])
    assert (repo / path).read_text() == "uncommitted draft"


def test_snapshot_rejects_forged_or_stale_targets_and_protected_bytes(repo):
    inventory = svc._capture_inventory(repo)
    paths = {item["path"]: item["blobSha"] for item in inventory["workflows"]}
    sha = inventory["headSha"]
    path = ".github/workflows/ci.yml"
    for args in [
        (sha, "other", path, paths[path]),
        (sha, "main", path, paths[".github/workflows/second.yaml"]),
        (sha, "main", "../private.yml", paths[path]),
        (sha, "main", ".github/workflows/protected.yml", paths[".github/workflows/protected.yml"]),
        (sha, "main", ".github/workflows/binary.yml", paths[".github/workflows/binary.yml"]),
        (sha, "main", ".github/workflows/oversize.yml", paths[".github/workflows/oversize.yml"]),
        (sha, "main", ".github/workflows/symlink.yml", paths[path]),
    ]:
        with pytest.raises(HTTPException) as exc:
            svc._capture_blob(repo, *args)
        assert exc.value.status_code in {400, 409}
        assert "synthetic-token" not in str(exc.value.detail)
    git(repo, "commit", "--allow-empty", "-m", "new revision")
    with pytest.raises(HTTPException, match="revision changed"):
        svc._capture_blob(repo, sha, "main", path, paths[path])


def test_session_ownership_precedes_workspace_read(monkeypatch, repo):
    class FakeSessions:
        async def find_one(self, query):
            assert query == {"userId": "owner-b", "slugId": "session-a"}
            return None
    class FakeDB:
        sessions = FakeSessions()
    monkeypatch.setattr(svc, "get_db", lambda: FakeDB())
    async def forbidden(*_args):
        pytest.fail("Unauthorized session must not access the workspace")
    monkeypatch.setattr(svc.WorkspaceService, "ensure_workspace", forbidden)
    with pytest.raises(HTTPException) as exc:
        asyncio.run(svc.list_workflow_snapshots("owner-b", "session-a"))
    assert exc.value.status_code == 404


def test_missing_and_evicted_checkout_never_prepares_or_obtains_token(monkeypatch, tmp_path, repo):
    from app.services import workspace_service as ws

    class FakeSessions:
        async def find_one(self, query):
            assert query == {"userId": "owner-a", "slugId": "shared-slug"}
            return {"repoUrl": "https://github.com/example/repo", "defaultBranch": "main", "branchName": "agent/work"}

    class FakeDB:
        sessions = FakeSessions()

    def forbidden(*_args, **_kwargs):
        pytest.fail("GET must not prepare, clone, publish, fetch or obtain GitHub authorization")

    monkeypatch.setattr(svc, "get_db", lambda: FakeDB())
    monkeypatch.setattr(ws, "workspace_path", lambda *_: tmp_path / "not-present")
    monkeypatch.setattr(ws, "get_github_access_token", forbidden)
    monkeypatch.setattr(ws.WorkspaceService, "_publish_checkout", forbidden)
    monkeypatch.setattr(ws.WorkspaceService, "ensure_workspace", forbidden)

    for read in (lambda: svc.list_workflow_snapshots("owner-a", "shared-slug"),
                 lambda: svc.read_workflow_snapshot("owner-a", "shared-slug", "a"*40, "main",
                                                    ".github/workflows/ci.yml", "b"*40)):
        with pytest.raises(HTTPException, match="checkout unavailable") as error:
            asyncio.run(read())
        assert error.value.status_code == 409
    assert not (tmp_path / "not-present").exists()


def test_actual_checkout_bound_to_owner_repo_branch_and_revision(monkeypatch, tmp_path, repo):
    from app.services import workspace_service as ws

    owner_workspace = tmp_path / "owned"
    owner_workspace.mkdir()
    checkout = owner_workspace / "repo"
    subprocess.run(["git", "clone", "--no-hardlinks", str(repo), str(checkout)], check=True, capture_output=True)
    git(checkout, "remote", "set-url", "origin", "https://github.com/example/repo")

    class FakeSessions:
        async def find_one(self, query):
            if query != {"userId": "owner-a", "slugId": "shared-slug"}:
                return None
            return {"repoUrl": "https://github.com/example/repo", "defaultBranch": "main", "branchName": "agent/work"}

    class FakeDB:
        sessions = FakeSessions()

    monkeypatch.setattr(svc, "get_db", lambda: FakeDB())
    monkeypatch.setattr(ws, "workspace_path", lambda *_: owner_workspace)
    monkeypatch.setattr(ws, "get_github_access_token", lambda *_: pytest.fail("Provider access forbidden"))
    inventory = asyncio.run(svc.list_workflow_snapshots("owner-a", "shared-slug"))
    assert inventory["sessionOwnerId"] == "owner-a"
    assert inventory["slugId"] == "shared-slug"
    assert inventory["branch"] == "main"
    path = ".github/workflows/ci.yml"
    blob = next(item["blobSha"] for item in inventory["workflows"] if item["path"] == path)
    snapshot = asyncio.run(svc.read_workflow_snapshot(
        "owner-a", "shared-slug", inventory["headSha"], "main", path, blob,
    ))
    assert snapshot["sessionOwnerId"] == "owner-a"
    assert snapshot["slugId"] == "shared-slug"
    git(checkout, "checkout", "-b", "unrelated")
    with pytest.raises(HTTPException, match="not part of this session"):
        asyncio.run(svc.list_workflow_snapshots("owner-a", "shared-slug"))
    with pytest.raises(HTTPException, match="not part of this session"):
        asyncio.run(svc.read_workflow_snapshot("owner-a", "shared-slug", inventory["headSha"], "unrelated", path, blob))
    with pytest.raises(HTTPException, match="revision changed"):
        asyncio.run(svc.read_workflow_snapshot("owner-a", "shared-slug", inventory["headSha"], "main", path, blob))
