"""Recovery Desk. Read-only provider access; decisions are human annotations, never approvals."""
from __future__ import annotations

import asyncio
import hashlib
import json
from typing import Any, Literal
from urllib.parse import quote

import httpx
from fastapi import HTTPException, status
from pydantic import BaseModel, Field

from app.db.mongo import get_db
from app.services.github_service import (
    github_api,
    list_current_repositories,
    normalize_github_repository_url,
    resolve_authorized_repository,
)
from app.services.incident_export_service import build_incident_export, incident_evidence_ids
from app.services.recovery_brief_service import build_recovery_brief
from app.services.redaction_service import RedactionService
from app.utils.datetime import utc_now

Decision = Literal["investigate", "review_current", "monitor_historical", "hold"]
MAX_DECISIONS = 100


class RecoveryDecisionRequest(BaseModel):
    decision: Decision
    basis: str = Field(min_length=64, max_length=64)
    version: int = Field(ge=0)
    owner_note: str = Field(default="", max_length=80)
    note: str = Field(default="", max_length=1000)


def incident_basis(incident: dict[str, Any]) -> str:
    """Bind the user's review to the stored evidence snapshot, not just a run ID."""
    payload = {
        "id": str(incident["_id"]),
        "failed": incident.get("headSha"),
        "current": incident.get("currentHeadSha"),
        "applicability": incident.get("applicability"),
        "strength": incident.get("evidenceStrength"),
        "incomplete": incident.get("incomplete"),
        "status": incident.get("status"),
        "evidence": incident_evidence_ids(incident),
        "revision": str(incident.get("updatedAt")),
    }
    return hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()


def available_decisions(incident: dict[str, Any]) -> list[str]:
    decisions = ["investigate", "hold"]
    # No patch or approval can be generated here. Even a review entry point
    # requires a supported, complete recorded comparison and an observed HEAD.
    if (
        incident.get("applicability") == "current"
        and incident.get("status") == "evidence_collected"
        and incident.get("evidenceStrength") == "supported"
        and incident.get("incomplete") is False
        and bool(incident.get("currentHeadSha"))
    ):
        decisions.insert(0, "review_current")
    if incident.get("applicability") == "historical_fixed":
        decisions.insert(0, "monitor_historical")
    return decisions


def _safe_note(value: Any) -> str:
    return RedactionService().redact(str(value or ""))


def _decision_entry(entry: dict[str, Any]) -> dict[str, Any]:
    return {
        "decision": entry.get("decision"),
        "basis": entry.get("basis"),
        "version": entry.get("version"),
        "ownerNote": _safe_note(entry.get("ownerNote")),
        "note": _safe_note(entry.get("note")),
        "recordedAt": entry.get("recordedAt"),
        "failedSha": entry.get("failedSha"),
        "observedHeadSha": entry.get("observedHeadSha"),
    }


def decision_view(incident: dict[str, Any]) -> dict[str, Any]:
    basis = incident_basis(incident)
    last = incident.get("recoveryDecision")
    history = incident.get("recoveryDecisionHistory") or []
    return {
        "basis": basis,
        "version": int(incident.get("recoveryDecisionVersion") or 0),
        "availableDecisions": available_decisions(incident),
        "decision": _decision_entry(last) if isinstance(last, dict) else None,
        "decisionStale": isinstance(last, dict) and last.get("basis") != basis,
        "history": [_decision_entry(entry) for entry in history if isinstance(entry, dict)],
        "historyLimit": MAX_DECISIONS,
    }


async def current_repository_ids(user_id: str) -> dict[str, dict[str, Any]]:
    """Use fresh GitHub authority, not the metadata cache; fail closed on outage."""
    try:
        repos = await asyncio.wait_for(list_current_repositories(user_id), timeout=12)
    except (TimeoutError, httpx.RequestError):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Repository authorization is temporarily unavailable.",
        ) from None
    return {str(repo["id"]): repo for repo in repos if repo.get("id")}


async def authorized_incident(user_id: str, incident_id: str) -> tuple[dict, dict]:
    db = get_db()
    incident = await db.incidents.find_one({"_id": incident_id, "userId": user_id})
    if not incident:
        raise HTTPException(status_code=404, detail="Incident not found")
    session = await db.sessions.find_one({"_id": incident.get("sessionId"), "userId": user_id})
    if not session or not session.get("repoUrl"):
        raise HTTPException(status_code=404, detail="Incident not found")
    try:
        repo = await asyncio.wait_for(resolve_authorized_repository(user_id, str(session["repoUrl"])), timeout=12)
    except (TimeoutError, httpx.RequestError):
        raise HTTPException(status_code=503, detail="Repository authorization is temporarily unavailable.") from None
    if str(repo.get("repositoryId")) != str(incident.get("repositoryId")):
        raise HTTPException(status_code=404, detail="Incident not found")
    return incident, session


async def current_head_observation(user_id: str, incident: dict, session: dict) -> dict:
    """Compare the worker's recorded default-branch HEAD to a fresh read only."""
    owner, repo, _url = normalize_github_repository_url(str(session["repoUrl"]))
    branch = str(session.get("defaultBranch") or "main")
    path = f"/repos/{quote(owner, safe='')}/{quote(repo, safe='')}/commits/{quote(branch, safe='')}"
    try:
        data = await asyncio.wait_for(github_api(user_id, "GET", path), timeout=8)
    except httpx.HTTPStatusError as exc:
        if exc.response.status_code in {401, 403, 404}:
            raise HTTPException(status_code=404, detail="Incident not found") from None
        data = None
    except (TimeoutError, httpx.RequestError):
        data = None
    sha = data.get("sha") if isinstance(data, dict) else None
    if not isinstance(sha, str) or not sha:
        sha = None
    recorded = incident.get("currentHeadSha")
    comparison = "unknown" if not (recorded and sha) else "matched" if recorded == sha else "moved"
    return {"branch": branch, "sha": sha, "comparison": comparison, "checkedAt": utc_now()}


def decision_view_with_head(incident: dict, head: dict) -> dict:
    view = decision_view(incident)
    if head["comparison"] != "matched":
        view["availableDecisions"] = ["investigate", "hold"]
        if view["decision"] and view["decision"]["decision"] in {"review_current", "monitor_historical"}:
            view["decisionStale"] = True
    return view


async def recovery_export(user_id: str, incident: dict[str, Any]) -> dict:
    evidence_ids = incident_evidence_ids(incident)
    evidence = []
    if evidence_ids:
        evidence = await get_db().evidence.find({
            "id": {"$in": evidence_ids},
            "userId": user_id,
            "sessionId": incident["sessionId"],
        }).to_list(len(evidence_ids))
    exported = build_incident_export(incident=incident, evidence=evidence)
    # Re-redact all human-readable text for the new convenience surface;
    # do not add raw logs, routing fields or any external provider output.
    return exported


async def append_decision(user_id: str, incident: dict, payload: RecoveryDecisionRequest) -> dict:
    basis = incident_basis(incident)
    version = int(incident.get("recoveryDecisionVersion") or 0)
    if payload.basis != basis or payload.version != version:
        raise HTTPException(status_code=409, detail="Incident snapshot changed. Refresh before recording a decision.")
    if payload.decision not in available_decisions(incident):
        raise HTTPException(status_code=409, detail="This evidence does not support that next action.")
    if len(incident.get("recoveryDecisionHistory") or []) >= MAX_DECISIONS:
        raise HTTPException(status_code=409, detail="Decision history limit reached; existing records were preserved.")
    entry = {
        "decision": payload.decision,
        "basis": basis,
        "version": version + 1,
        "ownerNote": _safe_note(payload.owner_note.strip()),
        "note": _safe_note(payload.note.strip()),
        "recordedAt": utc_now(),
        "failedSha": incident.get("headSha"),
        "observedHeadSha": incident.get("currentHeadSha"),
    }
    query = {
        "_id": incident["_id"],
        "userId": user_id,
        "updatedAt": incident.get("updatedAt"),
        "headSha": incident.get("headSha"),
        "currentHeadSha": incident.get("currentHeadSha"),
        "applicability": incident.get("applicability"),
        "recoveryDecisionVersion": version if version else {"$in": [None, 0]},
    }
    result = await get_db().incidents.update_one(query, {
        "$set": {"recoveryDecision": entry, "recoveryDecisionVersion": version + 1},
        "$push": {"recoveryDecisionHistory": entry},
    })
    if not result.matched_count:
        raise HTTPException(
            status_code=409, detail="Incident or decision changed. Refresh before recording a decision.",
        )
    # Prior entries, provider verification, approvals and delivery history
    # remain untouched. The annotation is not repository authorization.
    return decision_view({
        **incident,
        "recoveryDecision": entry,
        "recoveryDecisionVersion": version + 1,
        "recoveryDecisionHistory": [*(incident.get("recoveryDecisionHistory") or []), entry],
    })


def handoff_markdown(incident: dict, export: dict, head: dict | None = None) -> str:
    """Literal, redacted handoff rendered from the same authorized snapshot."""
    view = decision_view_with_head(incident, head) if head else decision_view(incident)
    redactor = RedactionService()
    lines = ["# Base64 Ops — recovery handoff", "", "Recorded evidence, not a verified repair.", ""]
    def literal(label: str, value: Any) -> None:
        safe = redactor.redact(str(value if value is not None and value != "" else "Unavailable"))
        parts = safe.splitlines() or ["Unavailable"]
        lines.extend([f"    {label}: {parts[0]}", *[f"    {part}" for part in parts[1:]], ""])
    for label, key in (
        ("Incident", "_id"), ("Repository", "repositoryName"), ("Workflow run", "workflowRunId"),
        ("Recorded event attempt", "workflowRunAttempt"), ("Exact evidence attempt", "evidenceRunAttempt"),
        ("Failed job IDs", "failedJobIds"), ("Failed SHA", "headSha"),
        ("Observed HEAD", "currentHeadSha"), ("Applicability", "applicability"),
        ("Reason", "applicabilityReason"), ("Evidence strength", "evidenceStrength"), ("Collection status", "status"),
        ("Assessment", "diagnosisSummary"),
    ):
        literal(label, incident.get(key))
    if head:
        literal("Fresh HEAD comparison", head.get("comparison"))
        literal("Freshly observed HEAD", head.get("sha"))
    lines.extend(["## Limitations", ""])
    incomplete = incident.get("incomplete")
    literal("Collection completeness", "Incomplete" if incomplete is True else
            "Not marked incomplete" if incomplete is False else "Unknown")
    for limitation in incident.get("limitations") or ["No limitations recorded; not proof of completeness."]:
        literal("Limitation", limitation)
    lines.extend(["## Comparable workflow observations", ""])
    history = incident.get("history")
    if isinstance(history, dict):
        for label, key in (
            ("Assessment", "assessment"), ("Same-SHA failed runs", "same_sha_failure_count"),
            ("Same-SHA successful runs", "same_sha_success_count"),
            ("History limitation", "limitation"),
        ):
            literal(label, history.get(key))
    else:
        literal("Comparable history", "Unavailable")
    success = incident.get("sameShaSuccess")
    if isinstance(success, dict):
        literal("Later same-SHA successful run", success.get("workflowRunId"))
        literal("Later observed at", success.get("observedAt"))
    else:
        literal("Later same-SHA success", "Not recorded; not evidence of failure absence")
    lines.extend([
        "Workflow-level observations do not prove comparable environment, causation, flakiness, or recovery.", ""
    ])
    lines.extend(["## Human decision", ""])
    if view["decision"]:
        last = view["decision"]
        literal("Disposition", last["decision"])
        literal("Owner note (not a provider assignment)", last["ownerNote"])
        literal("Review note", last["note"])
        literal("Snapshot", "Stale; refresh" if view["decisionStale"] else "Matches recorded evidence")
    else:
        literal("Disposition", "Not reviewed")
    if head:
        brief = build_recovery_brief(incident, export, head)
        lines.extend(["## Deterministic recovery brief", "", "No model was invoked. Review only.", ""])
        literal("Review mode", brief["mode"])
        literal("Evidence snapshot", brief["snapshot"])
        for stage in brief["stages"]:
            stage_ids = ", ".join(stage["evidenceIds"]) or "None"
            literal(stage["label"], f'{stage["state"]}: {stage["detail"]}; IDs: {stage_ids}')
        for check in brief["checks"]:
            literal("Next evidence check", check)
        for check in brief["verification"]:
            literal("Independent verification", check)
    lines.extend(["## Bounded evidence", ""])
    for record in export.get("evidence", []):
        literal("Evidence ID", record.get("id"))
        literal("Commit", record.get("commitSha"))
        literal("Path", record.get("path"))
        literal("Line start", record.get("lineStart"))
        literal("Line end", record.get("lineEnd"))
        literal("Retrieved", record.get("retrievedAt"))
        literal("Excerpt", record.get("excerpt"))
    lines.extend(["No patch approval, delivery, CI success or recovery is established by this handoff.", ""])
    return "\n".join(lines)
