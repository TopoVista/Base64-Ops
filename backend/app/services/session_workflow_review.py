"""Read-only indexed-session admission for declared scenarios and proposal previews."""

from __future__ import annotations

import asyncio
from dataclasses import asdict
from typing import Any

from fastapi import HTTPException

from app.db.mongo import get_db
from app.services.candidate_workflow_proposal import CandidateWorkflowUnavailable, compile_node_verification
from app.services.github_service import normalize_github_repository_url
from app.services.pinned_workflow_simulation import PinnedWorkflow, Scenario, SimulationUnavailable, simulate
from app.services.workflow_snapshot_service import read_workflow_snapshot
from app.services.workspace_service import WorkspaceService


async def _indexed_snapshot(
    user_id: str, slug_id: str, sha: str, branch: str, path: str, blob: str,
) -> tuple[dict[str, Any], dict[str, Any], PinnedWorkflow]:
    db = get_db()
    session = await db.sessions.find_one({"userId": user_id, "slugId": slug_id})
    if not session:
        raise HTTPException(404, "Session not found")
    session_id = session.get("_id")
    repo_url = session.get("repoUrl")
    if not isinstance(session_id, str) or not session_id or not isinstance(repo_url, str):
        raise HTTPException(409, "Session repository identity is unavailable")
    owner, repo, _canonical = normalize_github_repository_url(repo_url)
    # A prior index of a different revision is not current source evidence.
    # No fallback to the latest snapshot or an unrelated user's record.
    index_repository = str(session.get("repositoryId") or repo_url)
    index = await db.rag_snapshots.find_one(
        {
            "userId": user_id,
            "sessionId": session_id,
            "repositoryId": index_repository,
            "commitSha": sha,
            "validAt": sha,
            "status": "ready",
            "chunkCount": {"$gt": 0},
        },
        {"_id": 1},
    )
    if not index:
        raise HTTPException(409, "No ready exact-revision index. Reindex the intended repository revision first.")
    snapshot = await read_workflow_snapshot(user_id, slug_id, sha, branch, path, blob)
    if (
        snapshot.get("repository") != f"{owner}/{repo}"
        or snapshot.get("sessionOwnerId") != user_id
        or snapshot.get("slugId") != slug_id
        or snapshot.get("headSha") != sha
        or snapshot.get("branch") != branch
        or snapshot.get("path") != path
        or snapshot.get("blobSha") != blob
    ):
        raise HTTPException(409, "Workflow snapshot identity changed; reload the repository workflows.")
    pin = PinnedWorkflow(
        repository=snapshot["repository"],
        commit_sha=sha,
        workflow_path=path,
        git_blob_oid=blob,
        source=snapshot["content"].encode("utf-8"),
    )
    # Use the actual scoped session record, not a requester-supplied repository or evidence ID.
    current = await db.sessions.find_one(
        {"_id": session_id, "userId": user_id, "slugId": slug_id, "repoUrl": repo_url}, {"_id": 1},
    )
    if not current:
        raise HTTPException(409, "Session repository identity changed; reload the repository workflows.")
    return session, snapshot, pin


def _receipt(snapshot: dict[str, Any]) -> dict[str, Any]:
    return {key: snapshot[key] for key in (
        "repository", "sessionOwnerId", "slugId", "headSha", "branch", "path", "blobSha", "sha256",
    )}


async def simulate_indexed_workflow(
    *, user_id: str, slug_id: str, sha: str, branch: str, path: str, blob: str, scenario: Scenario,
) -> dict[str, Any]:
    _session, snapshot, pin = await _indexed_snapshot(user_id, slug_id, sha, branch, path, blob)
    try:
        result = await asyncio.to_thread(simulate, pin, scenario)
    except SimulationUnavailable as exc:
        # Model-generated error strings are constant; never expose source or subprocess output.
        raise HTTPException(409, str(exc)) from None
    if result.source_sha256 != snapshot["sha256"]:
        raise HTTPException(409, "Workflow source integrity changed; reload the repository workflows.")
    return {**_receipt(snapshot), "simulation": asdict(result)}


async def preview_indexed_node_workflow(
    *, user_id: str, slug_id: str, sha: str, branch: str, path: str, blob: str, job: str,
) -> dict[str, Any]:
    session, snapshot, pin = await _indexed_snapshot(user_id, slug_id, sha, branch, path, blob)
    # The proposal compiler is stricter than static scheduling, but use the model
    # first as a guard against structurally malformed trigger/job shapes.
    try:
        parsed = await asyncio.to_thread(simulate, pin, Scenario(()))
    except SimulationUnavailable as exc:
        raise HTTPException(409, str(exc)) from None
    if parsed.source_sha256 != snapshot["sha256"]:
        raise HTTPException(409, "Workflow source integrity changed; reload the repository workflows.")
    repo_url = session["repoUrl"]
    _owner, _repo, canonical = normalize_github_repository_url(repo_url)
    evidence = await get_db().evidence.find(
        {
            "userId": user_id,
            "sessionId": session["_id"],
            "repositoryId": repo_url,
            "commitSha": sha,
            "path": path,
            "sourceType": "repo_file",
            "metadata.state": "current",
        },
        {
            "_id": 0, "id": 1, "userId": 1, "sessionId": 1, "repositoryId": 1,
            "commitSha": 1, "path": 1, "sourceType": 1, "metadata.state": 1,
        },
    ).limit(100).to_list(100)
    if not evidence:
        raise HTTPException(409, "No matching current-source investigation evidence for this pinned workflow.")
    repo_path, _name = await WorkspaceService().read_existing_workspace(user_id, slug_id, canonical)
    try:
        result = await asyncio.to_thread(
            compile_node_verification,
            repo_path=repo_path,
            owner_id=user_id,
            session_id=session["_id"],
            repository_id=repo_url,
            base_sha=sha,
            workflow_path=path,
            job_id=job,
            expected_workflow_sha256=snapshot["sha256"],
            evidence=evidence,
        )
    except CandidateWorkflowUnavailable as exc:
        raise HTTPException(409, str(exc)) from None
    # Re-validate ownership, exact index and branch/blob after local Git reads;
    # no generated proposal escapes if the selected checkout changed.
    current_session, current_snapshot, _current_pin = await _indexed_snapshot(
        user_id, slug_id, sha, branch, path, blob,
    )
    if current_session["_id"] != session["_id"] or _receipt(current_snapshot) != _receipt(snapshot):
        raise HTTPException(409, "Workflow snapshot identity changed; reload the repository workflows.")
    return {**_receipt(snapshot), "proposal": result}
