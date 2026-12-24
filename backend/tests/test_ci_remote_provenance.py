"""Offline branch provenance: real Git objects, synthetic authenticated API."""

import subprocess

import pytest

from app.services import workspace_service
from app.services.workspace_service import WorkspaceService


def git(path, *args):
    return subprocess.check_output(["git", *args], cwd=path, text=True, stderr=subprocess.DEVNULL).strip()


@pytest.mark.asyncio
async def test_remote_advance_fetches_object_but_abstains_on_stale_checkout(tmp_path, monkeypatch):
    remote = tmp_path / "remote"
    remote.mkdir()
    git(remote, "init", "-q", "-b", "main")
    git(remote, "config", "user.name", "Fixture")
    git(remote, "config", "user.email", "f@example.invalid")
    (remote / "manifest").write_text("old")
    git(remote, "add", ".")
    git(remote, "commit", "-qm", "old")
    old = git(remote, "rev-parse", "HEAD")
    local = tmp_path / "local"
    git(tmp_path, "clone", "-q", str(remote), str(local))
    (remote / "manifest").write_text("new")
    git(remote, "commit", "-qam", "new")
    latest = git(remote, "rev-parse", "HEAD")
    workspace = WorkspaceService()

    async def get_tip(*_args, **_kwargs):
        return {"name": "main", "commit": {"sha": latest}}

    async def token(*_args):
        return "synthetic"

    monkeypatch.setattr(workspace_service, "github_api", get_tip)
    monkeypatch.setattr(workspace_service, "get_github_access_token", token)
    monkeypatch.setattr(workspace, "_with_token", lambda *_: str(remote))
    repo = "https://github.com/owner/repo"
    assert await workspace.verified_ci_head("user", repo, "main", local) is None
    assert git(local, "cat-file", "-t", latest) == "commit"
    assert await workspace.verified_ci_head("user", repo, "main", local, require_checkout=False) == latest
    assert git(local, "rev-parse", "HEAD") == old
    assert (local / "manifest").read_text() == "old"
    # Explicitly simulate a new independently synchronized clean checkout.
    git(local, "reset", "--hard", latest)
    assert await workspace.verified_ci_head("user", repo, "main", local) == latest
    (local / "manifest").write_text("dirty")
    assert await workspace.verified_ci_head("user", repo, "main", local) is None


@pytest.mark.asyncio
async def test_branch_resolution_mismatch_and_unavailable_are_unknown(monkeypatch):
    workspace = WorkspaceService()

    async def mismatch(*_args, **_kwargs):
        return {"name": "other", "commit": {"sha": "a" * 40}}

    monkeypatch.setattr(workspace_service, "github_api", mismatch)
    assert await workspace.remote_branch_head("user", "https://github.com/owner/repo", "main") is None

    async def unavailable(*_args, **_kwargs):
        raise TimeoutError()

    monkeypatch.setattr(workspace_service, "github_api", unavailable)
    assert await workspace.remote_branch_head("user", "https://github.com/owner/repo", "main") is None
