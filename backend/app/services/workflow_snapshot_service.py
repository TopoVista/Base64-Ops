"""Tenant-scoped committed GitHub Actions workflow snapshots, never execution."""
from __future__ import annotations

import asyncio
import hashlib
import os
import re
import subprocess
from pathlib import Path

from fastapi import HTTPException

from app.db.mongo import get_db
from app.services.github_service import normalize_github_repository_url
from app.services.redaction_service import RedactionService
from app.services.workspace_service import WorkspaceService

SHA = re.compile(r"[0-9a-f]{40}")
WORKFLOW = re.compile(r"\.github/workflows/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\.ya?ml")
SEGMENT = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\.ya?ml")
MAX_BYTES = 65_536
MAX_WORKFLOWS = 40


def _git(repo: Path, *args: str, max_bytes: int = MAX_BYTES) -> bytes:
    """Only caller-constructed literal Git read commands, without stdout normalization."""
    try:
        result = subprocess.run(
            ["git", "--no-replace-objects", *args], cwd=repo, capture_output=True, check=False, timeout=10,
            env={**os.environ, "GIT_ALLOW_PROTOCOL": "", "GIT_NO_LAZY_FETCH": "1",
                 "GIT_TERMINAL_PROMPT": "0", "GIT_OPTIONAL_LOCKS": "0"},
        )
    except (OSError, subprocess.TimeoutExpired):
        raise HTTPException(502, "Repository snapshot could not be read safely") from None
    if result.returncode != 0 or len(result.stdout) > max_bytes:
        raise HTTPException(409, "Repository snapshot is unavailable or exceeds its read limit")
    return result.stdout


def _identity(repo: Path) -> tuple[str, str]:
    try:
        sha = _git(repo, "rev-parse", "--verify", "HEAD^{commit}", max_bytes=128).decode("ascii").strip()
        branch = _git(repo, "branch", "--show-current", max_bytes=512).decode("utf-8", "strict").strip()
    except UnicodeError:
        raise HTTPException(409, "Repository revision identity is not supported") from None
    if not SHA.fullmatch(sha) or not branch or len(branch) > 250 or any(ord(ch) < 32 for ch in branch):
        raise HTTPException(409, "An exact named checkout revision is required")
    return sha, branch


def _inventory(repo: Path, sha: str) -> tuple[list[dict[str, str]], bool]:
    # The path is literal and scoped to the one supported infrastructure format.
    # No repository file is executed or opened by the operating system.
    raw = _git(repo, "ls-tree", "-z", f"{sha}:.github/workflows", max_bytes=1_000_000)
    records: list[dict[str, str]] = []
    for entry in raw.split(b"\0"):
        if not entry:
            continue
        try:
            header, name = entry.split(b"\t", 1)
            mode, kind, blob = header.decode("ascii").split(" ")
            filename = name.decode("ascii")
        except (ValueError, UnicodeError):
            continue
        if (mode not in {"100644", "100755"} or kind != "blob"
                or not SHA.fullmatch(blob) or not SEGMENT.fullmatch(filename)):
            continue
        records.append({"path": f".github/workflows/{filename}", "blobSha": blob})
    records.sort(key=lambda record: record["path"])
    return records[:MAX_WORKFLOWS], len(records) > MAX_WORKFLOWS


def _capture_inventory(repo: Path) -> dict:
    sha, branch = _identity(repo)
    # A repository with no workflow directory is simply unsupported, not a broken simulator.
    # Distinguish an absent tree from failed Git reads without exposing stderr.
    folders = _git(repo, "ls-tree", "-z", sha, "--", ".github", max_bytes=4096)
    if not folders:
        records, truncated = [], False
    else:
        dirs = _git(repo, "ls-tree", "-z", f"{sha}:.github", "--", "workflows", max_bytes=4096)
        records, truncated = _inventory(repo, sha) if dirs.startswith(b"040000 tree ") else ([], False)
    if _identity(repo) != (sha, branch):
        raise HTTPException(409, "Checkout revision changed. Reload the workflow list.")
    return {"headSha": sha, "branch": branch, "workflows": records, "truncated": truncated}


def _capture_blob(repo: Path, head_sha: str, branch: str, path: str, blob_sha: str) -> dict:
    if not SHA.fullmatch(head_sha) or not SHA.fullmatch(blob_sha) or not WORKFLOW.fullmatch(path):
        raise HTTPException(400, "Invalid workflow snapshot identity")
    if _identity(repo) != (head_sha, branch):
        raise HTTPException(409, "Checkout revision changed. Reload the workflow list.")
    # Revalidate the selected blob against the full tracked tree, not a browser-provided blob alone.
    records, _ = _inventory(repo, head_sha)
    if {"path": path, "blobSha": blob_sha} not in records:
        raise HTTPException(409, "Workflow is not part of the bounded committed inventory")
    size_raw = _git(repo, "cat-file", "-s", blob_sha, max_bytes=64)
    try:
        size = int(size_raw)
    except ValueError:
        raise HTTPException(409, "Workflow blob size could not be verified") from None
    if not 1 <= size <= MAX_BYTES:
        raise HTTPException(409, "Workflow must contain 1–64 KB of UTF-8 YAML")
    content = _git(repo, "cat-file", "blob", blob_sha)
    if len(content) != size or hashlib.sha1(f"blob {size}\0".encode("ascii") + content).hexdigest() != blob_sha:
        raise HTTPException(409, "Workflow blob identity could not be verified")
    try:
        text = content.decode("utf-8", "strict")
    except UnicodeError:
        raise HTTPException(409, "Workflow is not valid UTF-8 YAML") from None
    if not text.strip() or "\0" in text or text.startswith("\ufeff") or "\r" in text.replace("\r\n", ""):
        raise HTTPException(409, "Workflow source encoding is unsupported")
    # Do not return redacted or partially read source, or represent it as exact.
    if RedactionService().redact(text) != text:
        raise HTTPException(409, "Workflow contains protected source and cannot enter the playground")
    if _identity(repo) != (head_sha, branch):
        raise HTTPException(409, "Checkout revision changed. Reload the workflow list.")
    return {"headSha": head_sha, "branch": branch, "path": path, "blobSha": blob_sha,
            "sha256": hashlib.sha256(content).hexdigest(), "content": text}


async def _owned_workspace(user_id: str, slug_id: str) -> tuple[Path, str, set[str]]:
    session = await get_db().sessions.find_one({"userId": user_id, "slugId": slug_id})
    if not session:
        raise HTTPException(404, "Session not found")
    owner, repository, canonical = normalize_github_repository_url(session["repoUrl"])
    repo_path, _ = await WorkspaceService().read_existing_workspace(user_id, slug_id, canonical)
    allowed_branches = {branch for branch in (session.get("defaultBranch"), session.get("branchName"))
                        if isinstance(branch, str) and branch}
    if not allowed_branches:
        raise HTTPException(409, "Session checkout branch identity is unavailable")
    return repo_path, f"{owner}/{repository}", allowed_branches


async def list_workflow_snapshots(user_id: str, slug_id: str) -> dict:
    repo_path, repository, allowed_branches = await _owned_workspace(user_id, slug_id)
    inventory = await asyncio.to_thread(_capture_inventory, repo_path)
    if inventory["branch"] not in allowed_branches:
        raise HTTPException(409, "Checkout branch is not part of this session. Reindex the intended branch first.")
    return {"repository": repository, "sessionOwnerId": user_id, "slugId": slug_id, **inventory}


async def read_workflow_snapshot(user_id: str, slug_id: str, sha: str, branch: str, path: str, blob: str) -> dict:
    # Invalid parameters are rejected before preparing read access.
    if not SHA.fullmatch(sha) or not SHA.fullmatch(blob) or not WORKFLOW.fullmatch(path):
        raise HTTPException(400, "Invalid workflow snapshot identity")
    repo_path, repository, allowed_branches = await _owned_workspace(user_id, slug_id)
    if branch not in allowed_branches:
        raise HTTPException(409, "Checkout branch is not part of this session. Reindex the intended branch first.")
    snapshot = await asyncio.to_thread(_capture_blob, repo_path, sha, branch, path, blob)
    return {"repository": repository, "sessionOwnerId": user_id, "slugId": slug_id, **snapshot}
