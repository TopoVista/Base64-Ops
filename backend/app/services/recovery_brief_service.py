"""Evidence-bound review brief; pure orchestration, no providers or mutations."""

from __future__ import annotations

import hashlib
import json
import re
from typing import Any

from app.services.incident_export_service import incident_evidence_ids

_SHA = re.compile(r"[0-9a-fA-F]{40}")
_ID = re.compile(r"[A-Za-z0-9_-]{1,100}")
_CHECKS = {
    "dependency_failure": (
        "Compare the retained dependency manifest and lockfile at the failed revision "
        "against the observed revision; identify missing version evidence."
    ),
    "configuration_failure": (
        "Inspect the recorded workflow inputs and configuration at both revisions; "
        "distinguish an observed difference from causation."
    ),
    "missing_file": (
        "Check the expected file and workflow working directory at the exact failed revision and observed HEAD."
    ),
    "test_failure": (
        "Identify the failing test and compare recorded results only for matching code and comparable environments."
    ),
    "typecheck_failure": "Review the retained type diagnostic and affected source references at the failed revision.",
    "lint_failure": (
        "Inspect the recorded lint diagnostic and relevant configuration; identify missing source evidence."
    ),
    "build_failure": (
        "Inspect the bounded build diagnostic and relevant source/configuration evidence; "
        "do not infer an unretained root cause."
    ),
    "network_failure": (
        "Check the recorded network symptom and whether independent same-revision evidence "
        "supports a transient condition; do not assume a retry is warranted."
    ),
    "timeout": (
        "Check available timing and job context; distinguish an observed timeout from a proven performance regression."
    ),
    "missing_environment": (
        "Identify the missing environment prerequisite in authorized evidence without exposing secret values."
    ),
    "permission_failure": (
        "Ask the repository owner to confirm expected access scope; do not request or "
        "change credentials or permissions."
    ),
    "deployment_failure": (
        "Separate CI job failure from actual deployment outcome; inspect only retained "
        "deployment receipts if available."
    ),
    "unknown": "Collect an exact step-specific failure excerpt before assigning a cause.",
}


def _positive(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value > 0


def _sha(value: Any) -> str | None:
    return value if isinstance(value, str) and _SHA.fullmatch(value) else None


def build_recovery_brief(incident: dict, export: dict, head: dict, *, model_available: bool = False) -> dict:
    """Use only an already authorized export, fail closed on missing identity/citations.

    This is a deterministic stage evaluation, not simulated model/agent execution.
    The optional question includes fixed wording, validated identifiers and no log text.
    """
    failed = _sha(incident.get("headSha"))
    recorded = _sha(incident.get("currentHeadSha"))
    observed = _sha(head.get("sha"))
    run = incident.get("workflowRunId")
    attempt = incident.get("workflowRunAttempt")
    evidence_attempt = incident.get("evidenceRunAttempt")
    jobs = incident.get("failedJobIds") or []
    jobs = sorted(set(j for j in jobs if _positive(j))) if isinstance(jobs, list) else []
    exact = bool(
        failed
        and _positive(run)
        and _positive(attempt)
        and _positive(evidence_attempt)
        and attempt == evidence_attempt
        and jobs
    )
    expected = set(incident_evidence_ids(incident))
    evidence = [
        e
        for e in export.get("evidence", [])
        if isinstance(e, dict) and isinstance(e.get("id"), str) and e["id"] in expected and _ID.fullmatch(e["id"])
    ]
    # Only references retained for the failed/current revision are admitted.
    referenced = sorted(
        {e["id"] for e in evidence if _sha(e.get("commitSha")) in {failed, recorded} and _sha(e.get("commitSha"))}
    )
    failed_log_ids = {str(v) for v in incident.get("evidenceIds", [])}
    failed_refs = sorted(
        {
            e["id"]
            for e in evidence
            if failed and e.get("commitSha") == failed and e["id"] in failed_log_ids and e.get("excerpt")
        }
    )
    current_refs = sorted(
        {e["id"] for e in evidence if recorded and e.get("commitSha") == recorded and e.get("excerpt")}
    )
    current_citations = bool(recorded and (recorded == failed or current_refs))
    has_citations = bool(failed_refs) and current_citations and expected.issubset({e["id"] for e in evidence})
    fresh = bool(recorded and observed and recorded == observed and head.get("comparison") == "matched")
    categories = sorted({c for c in incident.get("failureCategories", []) if isinstance(c, str) and c in _CHECKS})
    complete = incident.get("incomplete") is False and incident.get("status") == "evidence_collected"
    strong = incident.get("evidenceStrength") == "supported"
    historical = incident.get("applicability") == "historical_fixed"
    current = incident.get("applicability") == "current"
    bound = exact and has_citations and fresh and complete and strong
    mode = "review" if bound and current else "monitor" if bound and historical else "collect"
    steps = [
        {
            "label": "Exact failed attempt",
            "state": "supported" if exact else "missing",
            "detail": "Signed event attempt, retained attempt, failed SHA and job identity match."
            if exact
            else "An exact run, attempt, SHA or failed job identity is unavailable or inconsistent.",
            "evidenceIds": failed_refs[:8],
        },
        {
            "label": "Recorded classification",
            "state": "supported" if categories and has_citations and complete else "incomplete",
            "detail": "Observed categories: " + ", ".join(c.replace("_", " ") for c in categories)
            if categories
            else "No recognized failure category retained.",
            "evidenceIds": failed_refs[:8],
        },
        {
            "label": "Current applicability",
            "state": "supported" if fresh and current_citations and (current or historical) else "unverified",
            "detail": (
                "Current condition recorded." if current else "Historical correction recorded; not verified recovery."
            )
            if fresh and current_citations and (current or historical)
            else "Current comparison or revision-bound retained citation is missing, moved or inconclusive.",
            "evidenceIds": referenced[:8],
        },
        {
            "label": "Evidence review gate",
            "state": "supported" if bound else "incomplete",
            "detail": (
                "Exact identity and retained citations are available for human review; no causal "
                "proof or recovery established."
            )
            if bound
            else (
                "Missing or incomplete evidence, weak diagnosis or changed HEAD blocks an "
                "incident-specific assistant draft."
            ),
            "evidenceIds": referenced[:8],
        },
    ]
    checks = []
    if not exact:
        checks.append(
            "Identify the exact failed run, original attempt and failed jobs from authorized "
            "records; do not substitute the latest attempt."
        )
    if not has_citations:
        checks.append(
            "Recover missing authorized redacted evidence and verify its exact revision; do not "
            "infer an omitted source."
        )
    if not current_citations:
        checks.append("Recover authorized evidence tied to the observed revision before asserting applicability.")
    if not fresh:
        checks.append("Refresh the recorded-versus-current comparison before deciding what is applicable.")
    if not complete or not strong:
        checks.append("Resolve collection limitations before treating the recorded hypothesis as supported.")
    checks.extend(_CHECKS[c] for c in categories[:3])
    if not categories:
        checks.append(_CHECKS["unknown"])
    if historical:
        checks.append(
            "Monitor an independently observed relevant result; do not propose a new repair "
            "from historical correction alone."
        )
    verification = [
        (
            "Record the exact candidate revision and relevant independent CI result if a "
            "separate reviewed change is later made."
        ),
        (
            "Keep draft, delivery, verification and observed recovery separate; a later success "
            "alone does not establish causation."
        ),
    ]
    fingerprint = hashlib.sha256(
        json.dumps(
            [
                failed,
                recorded,
                observed,
                run,
                attempt,
                evidence_attempt,
                jobs,
                referenced,
                str(incident.get("updatedAt")),
                mode,
            ],
            sort_keys=True,
        ).encode()
    ).hexdigest()
    question = None
    if mode == "review" and categories and len(referenced) <= 30 and len(jobs) <= 20:
        question = (
            f"Read-only evidence review for failed CI run {run}, attempt {attempt}, "
            f"jobs {', '.join(map(str, jobs[:20]))}. "
            f"Failed revision {failed}; observed revision {observed}. Evidence IDs: {', '.join(referenced)}. "
            "Use only authorized evidence for these revisions. Distinguish observation, "
            "hypothesis, missing evidence and an independent verification checklist. "
            "If the cited IDs or exact revisions cannot be retrieved, say so and stop. Do not "
            "execute commands, create a patch, change permissions, rerun CI, or take repository action."
        )
    return {
        "schemaVersion": "recovery-brief-v1",
        "mode": mode,
        "snapshot": fingerprint,
        "source": "deterministic",
        "modelAvailable": model_available,
        "modelInvoked": False,
        "stages": steps,
        "checks": checks,
        "verification": verification,
        "assistantQuestion": question,
        "evidenceIds": referenced[:30],
    }
