import asyncio
import subprocess
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.services import workspace_service
from app.services.workspace_service import WorkspaceService

URL = "https://github.com/TopoVista/local-fixture.git"


def git(cwd, *args):
    return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True).stdout.strip()


@pytest.fixture
def fixtures(tmp_path, monkeypatch):
    source = tmp_path / "local-source"
    source.mkdir()
    git(source, "init", "-b", "main")
    (source / "readme.md").write_text("Synthetic owned CI fixture.\n", encoding="utf-8")
    (source / "service.py").write_text("def run(): return 1\n", encoding="utf-8")
    git(source, "add", ".")
    git(source, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "fixture")
    root = tmp_path / "workspaces"
    monkeypatch.setattr(workspace_service, "workspace_path", lambda user, slug: root / user / slug)
    async def token(_user):
        return "synthetic-token"
    monkeypatch.setattr(workspace_service, "get_github_access_token", token)
    original_run = WorkspaceService._run
    guard = threading.Lock()
    counts = {"clone": 0}
    def local_clone(self, args, cwd, **kwargs):
        if args[:2] != ["git", "clone"]:
            return original_run(self, args, cwd, **kwargs)
        # Substitute a local owned fixture for every provider operation.
        assert args[-2].startswith("https://x-access-token:")
        with guard:
            counts["clone"] += 1
        time.sleep(0.15)
        target = Path(args[-1])
        result = original_run(
            self, ["git", "clone", "--depth", "1", "--branch", "main", source.as_uri(), str(target)], cwd, **kwargs
        )
        if result["success"]:
            git(target, "remote", "set-url", "origin", URL)
        return result
    monkeypatch.setattr(WorkspaceService, "_run", local_clone)
    return root, source, counts, local_clone


def ensure(user="fixture-user", slug="session"):
    return asyncio.run(WorkspaceService().ensure_workspace(user, slug, URL, "main"))[0]


def test_independent_concurrent_calls_publish_one_verified_checkout(fixtures):
    root, source, counts, _ = fixtures
    async def calls():
        one, two = await asyncio.gather(
            WorkspaceService().ensure_workspace("fixture-user", "session", URL, "main"),
            WorkspaceService().ensure_workspace("fixture-user", "session", URL, "main"),
        )
        return one[0], two[0]
    first, second = asyncio.run(calls())
    assert first == second == root / "fixture-user" / "session" / "local-fixture"
    assert counts["clone"] == 1
    assert WorkspaceService().head_commit(first) == git(source, "rev-parse", "HEAD")
    assert {p.name for p in WorkspaceService().iter_indexable_files(first)} == {"readme.md", "service.py"}
    assert not any(first.parent.glob(".base64-stage-*"))
    assert not any(first.parent.glob("*.publish.lock"))
    assert ensure() == first and counts["clone"] == 1


def test_partial_existing_checkout_is_preserved_and_recovered_in_new_slot(fixtures):
    root, _, counts, _ = fixtures
    old = root / "fixture-user" / "session" / "local-fixture"
    old.mkdir(parents=True)
    (old / "partial.txt").write_text("keep this", encoding="utf-8")
    ready = ensure()
    assert ready == old.parent / ".base64-ready-local-fixture"
    assert (old / "partial.txt").read_text(encoding="utf-8") == "keep this"
    assert ensure() == ready and counts["clone"] == 1


def test_failed_clone_preserves_legacy_and_only_cleans_own_stage(fixtures, monkeypatch):
    root, _, _, local_clone = fixtures
    old = root / "fixture-user" / "session" / "local-fixture"
    old.mkdir(parents=True)
    (old / "prior.txt").write_text("retain", encoding="utf-8")
    def fail(self, args, cwd, **kwargs):
        if args[:2] == ["git", "clone"]:
            Path(args[-1]).mkdir()
            (Path(args[-1]) / "unfinished").write_text("synthetic", encoding="utf-8")
            return {"success": False, "exitCode": 128, "output": "synthetic error; not returned"}
        return local_clone(self, args, cwd, **kwargs)
    monkeypatch.setattr(WorkspaceService, "_run", fail)
    with pytest.raises(HTTPException, match="checkout failed"):
        ensure()
    assert (old / "prior.txt").read_text(encoding="utf-8") == "retain"
    assert not any(old.parent.glob(".base64-stage-*"))
    assert not any(old.parent.glob("*.publish.lock"))
    assert not (old.parent / ".base64-ready-local-fixture").exists()


def test_wrong_origin_is_rejected_without_touching_checkout(fixtures):
    _, _, counts, _ = fixtures
    ready = ensure()
    git(ready, "remote", "set-url", "origin", "https://github.com/TopoVista/other-fixture.git")
    with pytest.raises(HTTPException, match="identity does not match"):
        ensure()
    assert (ready / "service.py").exists() and counts["clone"] == 1


def test_owner_and_session_slots_are_separate(fixtures):
    _, _, counts, _ = fixtures
    one, two, three = ensure(), ensure("other-user"), ensure("fixture-user", "other-session")
    assert len({one, two, three}) == 3 and counts["clone"] == 3


def test_cancellation_does_not_delete_checkout_under_worker(fixtures):
    root, _, counts, _ = fixtures
    async def cancelled():
        task = asyncio.create_task(WorkspaceService().ensure_workspace("fixture-user", "session", URL, "main"))
        while not counts["clone"]:
            await asyncio.sleep(0.01)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    asyncio.run(cancelled())  # shutdown waits for the worker-owned thread
    ready = root / "fixture-user" / "session" / "local-fixture"
    assert ready.is_dir() and ensure() == ready and counts["clone"] == 1
    assert not any(ready.parent.glob(".base64-stage-*"))


def test_existing_lock_is_never_stolen(fixtures, monkeypatch):
    root, _, counts, _ = fixtures
    folder = root / "fixture-user" / "session"
    folder.mkdir(parents=True)
    lock = folder / ".base64-local-fixture.publish.lock"
    lock.mkdir()
    (lock / "owned.txt").write_text("existing", encoding="utf-8")
    monkeypatch.setattr(workspace_service, "WORKSPACE_LOCK_WAIT_SECONDS", 0.01)
    with pytest.raises(HTTPException, match="preparation is busy"):
        ensure()
    assert (lock / "owned.txt").read_text(encoding="utf-8") == "existing"
    assert not any(folder.glob(".base64-stage-*")) and counts["clone"] == 0


def test_unavailable_credential_does_not_remove_legacy_files(fixtures, monkeypatch):
    root, _, counts, _ = fixtures
    old = root / "fixture-user" / "session" / "local-fixture"
    old.mkdir(parents=True)
    (old / "existing.txt").write_text("preserved", encoding="utf-8")
    async def unavailable(_user):
        raise HTTPException(status_code=401, detail="GitHub connection unavailable")
    monkeypatch.setattr(workspace_service, "get_github_access_token", unavailable)
    with pytest.raises(HTTPException) as error:
        ensure()
    assert error.value.status_code == 401
    assert (old / "existing.txt").read_text(encoding="utf-8") == "preserved"
    assert counts["clone"] == 0 and not any(old.parent.glob(".base64-stage-*"))


def test_actual_workspace_scope_and_containment(tmp_path, monkeypatch):
    root = tmp_path / "managed-workspaces"
    monkeypatch.setattr(workspace_service, "get_settings", lambda: SimpleNamespace(workspace_root=root))
    workspace = workspace_service.workspace_path("user_01", "session-01")
    assert workspace == root.resolve() / "user_01" / "session-01"
    assert workspace.relative_to(root.resolve()).parts == ("user_01", "session-01")
    for user, slug in (("user with space", "session-01"), ("user_01", ""), ("user_01", "session with space")):
        with pytest.raises(HTTPException) as error:
            workspace_service.workspace_path(user, slug)
        assert error.value.status_code == 400
    service = WorkspaceService()
    assert service._contained(workspace / "fixture", workspace)
    sibling = root / "user_02" / "session-01" / "fixture"
    assert not service._contained(sibling, workspace)
