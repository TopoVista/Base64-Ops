"""Read-only indexed-session admission for declared scenarios and proposal previews."""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

from fastapi import HTTPException

from app.db.mongo import get_db
from app.services.candidate_workflow_proposal import CandidateWorkflowUnavailable, compile_node_verification
from app.services.github_service import normalize_github_repository_url
from app.services.pinned_workflow_simulation import PinnedWorkflow, Scenario, SimulationUnavailable, simulate
from app.services.workflow_snapshot_service import read_workflow_snapshot
from app.services.workspace_service import WorkspaceService

_SESSION_FIELDS = (
    "_id", "userId", "slugId", "repoUrl", "repositoryId", "defaultBranch", "branchName",
)
_INDEX_FIELDS = (
    "_id", "userId", "sessionId", "repositoryId", "commitSha", "validAt", "status",
    "chunkCount", "corpusHash", "truncated", "knownAt", "updatedAt",
)
_EVIDENCE_FIELDS = (
    "id", "userId", "sessionId", "repositoryId", "commitSha", "path", "sourceType",
    "contentHash", "retrievedAt", "runId", "branch",
)
_SOURCE_FIELDS = (
    "repository", "sessionOwnerId", "slugId", "headSha", "branch", "path", "blobSha", "sha256",
)


@dataclass(frozen=True)
class Admission:
    session: dict[str, Any]
    session_receipt: tuple
    index_receipt: tuple
    checkout_receipt: tuple
    repo_path: Path
    source_receipt: dict[str, Any]
    pin: PinnedWorkflow


def _fields(record: dict, keys: tuple[str, ...]) -> tuple:
    return tuple(record.get(key) for key in keys)


def _checkout_receipt(path: Path) -> tuple:
    try:
        resolved = path.resolve(strict=True)
        info = resolved.stat()
    except (OSError, RuntimeError):
        raise HTTPException(409, "Local checkout identity is unavailable; reload the repository workflows.") from None
    return (resolved, info.st_dev, info.st_ino)


@asynccontextmanager
async def indexed_checkout(user_id: str, slug_id: str, sha: str):
    """Share exact-index admission and final workspace/session checks across declaration readers."""
    db = get_db()
    session_query = {"userId": user_id, "slugId": slug_id}
    session_projection = dict.fromkeys(_SESSION_FIELDS, 1)
    session = await db.sessions.find_one(session_query, session_projection)
    if not session:
        raise HTTPException(404, "Session not found")
    session_id = session.get("_id")
    repo_url = session.get("repoUrl")
    if not isinstance(session_id, str) or not session_id or not isinstance(repo_url, str):
        raise HTTPException(409, "Session repository identity is unavailable")
    session_receipt = _fields(session, _SESSION_FIELDS)
    owner, repo, canonical = normalize_github_repository_url(repo_url)
    index_repository = str(session.get("repositoryId") or repo_url)
    index_query = {
        "userId": user_id,
        "sessionId": session_id,
        "repositoryId": index_repository,
        "commitSha": sha,
        "validAt": sha,
        "status": "ready",
        "chunkCount": {"$gt": 0},
    }
    index_projection = dict.fromkeys(_INDEX_FIELDS, 1)
    # No fallback to the latest snapshot or an unrelated user's record.
    index = await db.rag_snapshots.find_one(index_query, index_projection)
    if (
        not index or not index.get("_id") or type(index.get("chunkCount")) is not int
        or index["chunkCount"] <= 0
    ):
        raise HTTPException(409, "No ready exact-revision index. Reindex the intended repository revision first.")
    index_receipt = _fields(index, _INDEX_FIELDS)
    repo_path, _name = await WorkspaceService().read_existing_workspace(user_id, slug_id, canonical)
    checkout_receipt = await asyncio.to_thread(_checkout_receipt, repo_path)
    yield session, session_receipt, index_receipt, checkout_receipt, repo_path, f"{owner}/{repo}"
    # Verify identity again around source retrieval, not only on model completion.
    current_session = await db.sessions.find_one(session_query, session_projection)
    current_index = await db.rag_snapshots.find_one(index_query, index_projection)
    if not current_session or _fields(current_session, _SESSION_FIELDS) != session_receipt:
        raise HTTPException(409, "Session repository identity changed; reload the repository workflows.")
    if not current_index or _fields(current_index, _INDEX_FIELDS) != index_receipt:
        raise HTTPException(409, "Exact-revision index changed; reindex or reload the repository workflows.")

    async def verify_checkout_and_index() -> None:
        current_path, _ = await WorkspaceService().read_existing_workspace(user_id, slug_id, canonical)
        if await asyncio.to_thread(_checkout_receipt, current_path) != checkout_receipt:
            raise HTTPException(409, "Local checkout identity changed; reload the repository workflows.")
        latest_index = await db.rag_snapshots.find_one(index_query, index_projection)
        if not latest_index or _fields(latest_index, _INDEX_FIELDS) != index_receipt:
            raise HTTPException(409, "Index changed during workspace resolution")

    # Slugs can be reassigned during workspace resolution.
    await verify_checkout_and_index()
    latest = await db.sessions.find_one(session_query, session_projection)
    if not latest or _fields(latest, _SESSION_FIELDS) != session_receipt:
        raise HTTPException(409, "Session changed during workspace resolution")
    # The last session lookup can itself overlap an origin or index change.
    # Re-sample both against the initial binding. No writer lock is implied.
    await verify_checkout_and_index()


async def _indexed_snapshot(
    user_id: str, slug_id: str, sha: str, branch: str, path: str, blob: str,
) -> Admission:
    async with indexed_checkout(user_id, slug_id, sha) as admitted:
        session, session_receipt, index_receipt, checkout_receipt, repo_path, repository = admitted
        snapshot = await read_workflow_snapshot(user_id, slug_id, sha, branch, path, blob)
        source_receipt = {key: snapshot.get(key) for key in _SOURCE_FIELDS}
        if (
            snapshot.get("repository") != repository
            or snapshot.get("sessionOwnerId") != user_id
            or snapshot.get("slugId") != slug_id
            or snapshot.get("headSha") != sha
            or snapshot.get("branch") != branch
            or snapshot.get("path") != path
            or snapshot.get("blobSha") != blob
            or not isinstance(snapshot.get("content"), str)
        ):
            raise HTTPException(409, "Workflow snapshot identity changed; reload the repository workflows.")
        pin = PinnedWorkflow(
            repository=snapshot["repository"], commit_sha=sha, workflow_path=path,
            git_blob_oid=blob, source=snapshot["content"].encode("utf-8"),
        )
    return Admission(session, session_receipt, index_receipt, checkout_receipt, repo_path, source_receipt, pin)


async def _revalidate(
    initial: Admission, user_id: str, slug_id: str, sha: str, branch: str, path: str, blob: str,
) -> None:
    current = await _indexed_snapshot(user_id, slug_id, sha, branch, path, blob)
    if (
        current.session_receipt != initial.session_receipt
        or current.index_receipt != initial.index_receipt
        or current.checkout_receipt != initial.checkout_receipt
        or current.source_receipt != initial.source_receipt
    ):
        raise HTTPException(409, "Workflow admission changed during review; reload the repository workflows.")


async def simulate_indexed_workflow(
    *, user_id: str, slug_id: str, sha: str, branch: str, path: str, blob: str, scenario: Scenario,
) -> dict[str, Any]:
    admission = await _indexed_snapshot(user_id, slug_id, sha, branch, path, blob)
    try:
        result = await asyncio.to_thread(simulate, admission.pin, scenario)
    except SimulationUnavailable as exc:
        raise HTTPException(409, str(exc)) from None
    if result.source_sha256 != admission.source_receipt["sha256"]:
        raise HTTPException(409, "Workflow source integrity changed; reload the repository workflows.")
    await _revalidate(admission, user_id, slug_id, sha, branch, path, blob)
    return {**admission.source_receipt, "simulation": asdict(result)}


def _evidence_receipt(records: list[dict]) -> dict[str, tuple]:
    receipt = {}
    for row in records:
        identifier = row.get("id")
        metadata = row.get("metadata")
        if (
            not isinstance(identifier, str) or not identifier or identifier in receipt
            or not isinstance(metadata, dict) or metadata.get("state") != "current"
        ):
            raise HTTPException(409, "Current-source evidence identity is unavailable; refresh the investigation.")
        # Deliberately omit excerpts and raw source text.
        receipt[identifier] = (*_fields(row, _EVIDENCE_FIELDS), metadata["state"])
    return receipt


async def _current_evidence(query: dict) -> list[dict]:
    projection = {**dict.fromkeys(_EVIDENCE_FIELDS, 1), "metadata.state": 1, "_id": 0}
    return await get_db().evidence.find(query, projection).limit(100).to_list(100)


async def preview_indexed_node_workflow(
    *, user_id: str, slug_id: str, sha: str, branch: str, path: str, blob: str, job: str,
) -> dict[str, Any]:
    admission = await _indexed_snapshot(user_id, slug_id, sha, branch, path, blob)
    try:
        parsed = await asyncio.to_thread(simulate, admission.pin, Scenario(()))
    except SimulationUnavailable as exc:
        raise HTTPException(409, str(exc)) from None
    if parsed.source_sha256 != admission.source_receipt["sha256"]:
        raise HTTPException(409, "Workflow source integrity changed; reload the repository workflows.")
    session = admission.session
    repo_url = session["repoUrl"]
    evidence_query = {
        "userId": user_id,
        "sessionId": session["_id"],
        "repositoryId": repo_url,
        "commitSha": sha,
        "path": path,
        "sourceType": "repo_file",
        "metadata.state": "current",
    }
    evidence = await _current_evidence(evidence_query)
    if not evidence:
        raise HTTPException(409, "No matching current-source investigation evidence for this pinned workflow.")
    evidence_receipt = _evidence_receipt(evidence)
    try:
        result = await asyncio.to_thread(
            compile_node_verification,
            repo_path=admission.repo_path,
            owner_id=user_id,
            session_id=session["_id"],
            repository_id=repo_url,
            base_sha=sha,
            workflow_path=path,
            job_id=job,
            expected_workflow_sha256=admission.source_receipt["sha256"],
            evidence=evidence,
        )
    except CandidateWorkflowUnavailable as exc:
        raise HTTPException(409, str(exc)) from None
    # Common final admission check also applies to scenario-only results.
    await _revalidate(admission, user_id, slug_id, sha, branch, path, blob)
    current_evidence = await _current_evidence({**evidence_query, "id": {"$in": list(evidence_receipt)}})
    if _evidence_receipt(current_evidence) != evidence_receipt:
        raise HTTPException(409, "Current-source evidence changed during review; refresh the investigation.")
    return {**admission.source_receipt, "proposal": result}
