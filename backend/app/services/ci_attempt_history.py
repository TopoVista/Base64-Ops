"""Bounded, read-only GitHub attempt metadata; no inference from missing jobs."""

import asyncio
import hashlib
import re
from typing import Any

import httpx
from fastapi import HTTPException

from app.db.mongo import get_db
from app.services.github_service import github_api, normalize_github_repository_url, resolve_authorized_repository
from app.services.redaction_service import RedactionService

MAX_ATTEMPTS = 5
PAGE_SIZE = 50
MAX_PAGES = 2
_SHA = re.compile(r"[0-9a-fA-F]{40}")
_CONCLUSIONS = {"success", "failure", "cancelled", "skipped", "neutral", "timed_out",
                "action_required", "stale", "startup_failure"}


def _positive_int(value: Any) -> bool:
    return type(value) is int and value > 0


def _identity(row: Any, repo_id: str, repo_name: str, run_id: int, sha: str, attempt: int | None = None) -> bool:
    if not isinstance(row, dict) or not isinstance(row.get("repository"), dict):
        return False
    repo = row["repository"]
    return (
        _positive_int(row.get("id")) and row["id"] == run_id
        and _positive_int(repo.get("id")) and str(repo["id"]) == repo_id
        and isinstance(repo.get("full_name"), str) and repo["full_name"].lower() == repo_name.lower()
        and isinstance(row.get("head_sha"), str) and row["head_sha"].lower() == sha.lower()
        and _positive_int(row.get("run_attempt"))
        and (attempt is None or row["run_attempt"] == attempt)
    )


async def _read(user_id: str, path: str, **kwargs: Any) -> tuple[Any, str | None]:
    try:
        return await github_api(user_id, "GET", path, **kwargs), None
    except httpx.HTTPStatusError as exc:
        if exc.response.status_code == 404:
            return None, "not_found_or_unavailable"
        if exc.response.status_code in {401, 403, 429}:
            return None, "access_or_rate_limit"
        return None, "provider_error"
    except (httpx.RequestError, ValueError):
        return None, "provider_error"


def _job(row: Any, repo_name: str, run_id: int, sha: str, attempt: int) -> dict | None:
    if not isinstance(row, dict):
        return None
    run_url = f"https://api.github.com/repos/{repo_name}/actions/runs/{run_id}"
    if (
        not _positive_int(row.get("id")) or not _positive_int(row.get("run_id"))
        or row["run_id"] != run_id
        or not isinstance(row.get("run_url"), str) or row["run_url"].lower() != run_url.lower()
        or not isinstance(row.get("head_sha"), str) or row["head_sha"].lower() != sha.lower()
        or ("run_attempt" in row and (not _positive_int(row["run_attempt"]) or row["run_attempt"] != attempt))
        or not isinstance(row.get("name"), str) or not row["name"].strip()
        or not isinstance(row.get("status"), str)
        or (row.get("conclusion") is not None and not isinstance(row["conclusion"], str))
    ):
        return None
    conclusion = row.get("conclusion")
    return {
        "job_id": row["id"],
        "name": RedactionService().redact(row["name"][:200]),
        "completed": row.get("status") == "completed",
        # Compare source fields before redaction/truncation or normalized
        # status conversion so apparent display equality cannot hide ambiguity.
        "_source_name_hash": hashlib.sha256(row["name"].encode("utf-8", errors="surrogatepass")).hexdigest(),
        "_source_status": row["status"], "_source_conclusion": conclusion,
        "conclusion": conclusion if isinstance(conclusion, str) and conclusion in _CONCLUSIONS else "unknown",
    }


def _empty_attempt(number: int) -> dict:
    return {
        "attempt": number, "coverage": "unavailable", "jobs": [], "incomplete_jobs": 0,
        "unknown_records": 0, "reported_total": None, "reason": None,
        "_records": [], "_invalid_ids": set(),
    }


def _reconcile_jobs(rows: list[dict]) -> None:
    """Resolve all fetched identities globally, before any observed comparison.

    Conflicting records or repeated IDs across attempts are ambiguous. Exact
    same-attempt duplicates retain one observation but make coverage partial.
    """
    by_id: dict[int, list[tuple[dict, dict]]] = {}
    invalid_ids: set[int] = set()
    for attempt in rows:
        invalid_ids.update(attempt.pop("_invalid_ids"))
        for job in attempt.pop("_records"):
            by_id.setdefault(job["job_id"], []).append((attempt, job))
    for job_id, occurrences in sorted(by_id.items()):
        first_attempt, first_job = occurrences[0]
        if job_id in invalid_ids or any(
            attempt is not first_attempt or job != first_job for attempt, job in occurrences
        ):
            for attempt, _ in occurrences:
                attempt["unknown_records"] += 1
            continue
        first_attempt["unknown_records"] += len(occurrences) - 1
        if first_job["completed"]:
            first_attempt["jobs"].append({
                key: first_job[key] for key in ("job_id", "name", "conclusion")
            })
        else:
            first_attempt["incomplete_jobs"] += 1
    for attempt in rows:
        if attempt["unknown_records"] and attempt["coverage"] == "reported_page_set_complete":
            attempt["coverage"] = "partial"
            attempt["reason"] = "unverified_job_records"


async def _attempt(user_id: str, *, prefix: str, repo_id: str, repo_name: str, run_id: int,
                   sha: str, number: int) -> dict:
    result = _empty_attempt(number)
    metadata, error = await _read(user_id, f"{prefix}/attempts/{number}")
    if error or not _identity(metadata, repo_id, repo_name, run_id, sha, number):
        result["reason"] = error or "attempt_identity_unverified"
        return result
    result["coverage"] = "partial"
    count = None
    fetched = 0
    for page in range(1, MAX_PAGES + 1):
        payload, error = await _read(user_id, f"{prefix}/attempts/{number}/jobs",
                                     params={"page": page, "per_page": PAGE_SIZE})
        if error:
            result["reason"] = error
            break
        if not isinstance(payload, dict) or not isinstance(payload.get("jobs"), list):
            result["reason"] = "invalid_jobs_envelope"
            break
        total = payload.get("total_count")
        rows = payload["jobs"]
        if type(total) is not int or total < 0 or len(rows) > PAGE_SIZE or (count is not None and total != count):
            result["reason"] = "inconsistent_pagination"
            break
        count = total
        result["reported_total"] = total
        if fetched + len(rows) > total:
            result["reason"] = "inconsistent_pagination"
            break
        fetched += len(rows)
        for row in rows:
            job = _job(row, repo_name, run_id, sha, number)
            if job is None:
                result["unknown_records"] += 1
                if isinstance(row, dict) and _positive_int(row.get("id")):
                    result["_invalid_ids"].add(row["id"])
                continue
            result["_records"].append(job)
        if fetched == total:
            if result["unknown_records"]:
                result["reason"] = "unverified_job_records"
            else:
                result["coverage"] = "reported_page_set_complete"
            break
        if len(rows) < PAGE_SIZE:
            result["reason"] = "inconsistent_pagination"
            break
    if result["coverage"] == "partial" and result["reason"] is None:
        result["reason"] = "page_cap_reached"
    return result


async def read_attempt_history(
    user_id: str, slug_id: str, run_id: int, sha: str, attempts: list[int], *,
    expected_owner_id: str | None = None, expected_session_id: str | None = None,
    expected_incident_id: str | None = None,
) -> dict:
    """Scope an explicit attempt selection to the saved current incident and current OAuth repository."""
    if not _positive_int(run_id) or not _SHA.fullmatch(sha) or not 1 <= len(attempts) <= MAX_ATTEMPTS or (
        any(not _positive_int(n) for n in attempts) or len(set(attempts)) != len(attempts)
    ):
        raise HTTPException(status_code=400, detail="Select one to five distinct positive attempt numbers.")
    # The browser can hold an earlier owner/session/incident while its auth
    # token is changing. When a bound request is supplied, never fetch under
    # a different identity even if it happens to have the same slug/run/SHA.
    expected_scope = (expected_owner_id, expected_session_id, expected_incident_id)
    bound = any(value is not None for value in expected_scope)
    if bound and (not all(expected_scope) or expected_owner_id != user_id):
        raise HTTPException(status_code=409, detail="Selected attempt scope changed. Refresh the workspace.")
    session = await get_db().sessions.find_one({"userId": user_id, "slugId": slug_id})
    if not session:
        raise HTTPException(status_code=404, detail="Session not found.")
    if bound and session["_id"] != expected_session_id:
        raise HTTPException(status_code=409, detail="Selected attempt scope changed. Refresh the workspace.")
    lookup = {"userId": user_id, "sessionId": session["_id"]}
    incident = await get_db().investigations.find_one(lookup, sort=[("createdAt", -1)])
    ci = incident.get("ci") if isinstance(incident, dict) else None
    if (
        not isinstance(ci, dict) or not _positive_int(ci.get("run_id"))
        or ci["run_id"] != run_id or ci.get("head_sha") != sha
        or not isinstance(incident.get("runId"), str) or not incident["runId"]
        or (bound and incident["runId"] != expected_incident_id)
    ):
        raise HTTPException(status_code=409, detail="Selected incident changed. Refresh before reading attempts.")
    try:
        async with asyncio.timeout(30):
            repo_url = session["repoUrl"]
            owner, repository, _ = normalize_github_repository_url(repo_url)
            repo_name = f"{owner}/{repository}"
            authorized = await resolve_authorized_repository(user_id, repo_url)
            repo_id = authorized.get("repositoryId")
            if not isinstance(repo_id, str) or not repo_id.isdecimal() or repo_id != session.get("repositoryId"):
                raise HTTPException(
                    status_code=409, detail="Repository identity changed. Refresh the repository session."
                )
            prefix = f"/repos/{repo_name}/actions/runs/{run_id}"
            metadata, error = await _read(user_id, prefix)
            if error or not _identity(metadata, repo_id, repo_name, run_id, sha):
                raise HTTPException(status_code=409, detail="Workflow run identity is unavailable or unverified.")
            latest = metadata["run_attempt"]
            if any(n > latest or n < max(1, latest - MAX_ATTEMPTS + 1) for n in attempts):
                raise HTTPException(status_code=409, detail=f"Choose among the last five attempts; latest is {latest}.")
            rows = []
            stopped = False
            for n in sorted(attempts):
                if stopped:
                    row = _empty_attempt(n)
                    row.update(coverage="unqueried", reason="not_queried_after_access_or_rate_limit")
                else:
                    row = await _attempt(user_id, prefix=prefix, repo_id=repo_id, repo_name=repo_name,
                                         run_id=run_id, sha=sha, number=n)
                    stopped = row["reason"] == "access_or_rate_limit"
                rows.append(row)
            _reconcile_jobs(rows)
    except TimeoutError:
        raise HTTPException(status_code=503, detail="Attempt metadata timed out. No result was recorded.") from None
    # Recheck persisted incident scope before returning during an asynchronous selection switch.
    current_session = await get_db().sessions.find_one({"userId": user_id, "slugId": slug_id})
    current = await get_db().investigations.find_one(lookup, sort=[("createdAt", -1)])
    if (
        not current_session or current_session.get("_id") != session["_id"]
        or current_session.get("repositoryId") != repo_id or current_session.get("repoUrl") != repo_url
        or not current or current.get("runId") != incident.get("runId") or current.get("ci") != ci
    ):
        raise HTTPException(status_code=409, detail="Selected incident changed. Refresh before reading attempts.")
    observed = {job["conclusion"] for row in rows for job in row["jobs"]}
    return {
        "repository_id": repo_id, "run_id": run_id, "head_sha": sha, "latest_attempt": latest,
        "attempts": rows, "mixed_observed_success_failure": {"success", "failure"} <= observed,
        "omitted_job_presence": "unknown", "log_retention": "not_checked",
        "limitations": [
            "Only completed jobs returned by selected endpoints are shown; missing or omitted jobs remain unknown.",
            "Partial reruns need not include every prior job. Names are labels, not stable job identity.",
            "Conflicting job identities are excluded; attempts after an access or rate limit are not queried.",
            "Log availability and retention were not checked. Mixed success and failure is not evidence of flakiness.",
        ],
    }
