"""Review-only calendar file for a persisted CI incident. No provider gateway."""

import json
import re
from datetime import UTC, datetime, timedelta
from hashlib import sha256

from fastapi.encoders import jsonable_encoder
from pydantic import BaseModel, ConfigDict, Field, StrictInt


class ReminderDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: str = Field(pattern=r"^[0-9a-fA-F]{40}$")
    expected_updated_at: str = Field(min_length=1, max_length=40)
    starts_at_utc: str = Field(pattern=r"^20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:00Z$")
    duration_minutes: StrictInt = Field(ge=15, le=60)


class ReminderExport(ReminderDraft):
    approved_plan_hash: str = Field(pattern=r"^[0-9a-f]{64}$")


class ReminderConflict(ValueError):
    pass


def _sha(value):
    encoded = json.dumps(jsonable_encoder(value), sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()
    if len(encoded) > 2_000_000:
        raise ReminderConflict("Incident exceeds the bounded review size.")
    return sha256(encoded).hexdigest()


def _instant(v):
    try:
        d = v if isinstance(v, datetime) else datetime.fromisoformat(v)
        return d.replace(tzinfo=UTC) if d.tzinfo is None else d.astimezone(UTC)
    except (ValueError, TypeError, AttributeError, OverflowError):
        raise ReminderConflict("Incident or schedule timestamp is invalid.") from None


def plan_reminder(*, incident, owner, payload, now=None):
    """Resolve provenance server-side; caller has already enforced record ownership."""
    now = now or datetime.now(UTC)
    revision = incident.get("headSha")
    run_id = incident.get("workflowRunId")
    if not isinstance(revision, str) or not re.fullmatch(r"[0-9a-fA-F]{40}", revision):
        raise ReminderConflict("Incident lacks an exact recorded commit SHA.")
    if isinstance(run_id, bool) or not isinstance(run_id, int) or not 0 < run_id <= 2**63 - 1:
        raise ReminderConflict("Incident lacks an exact recorded workflow run.")
    if not incident.get("repositoryId") or not incident.get("id"):
        raise ReminderConflict("Incident lacks a repository or incident identity.")
    if payload.expected_revision.lower() != revision.lower() or _instant(payload.expected_updated_at) != _instant(
        incident.get("updatedAt")
    ):
        raise ReminderConflict("Incident changed; refresh the saved review before preparing a reminder.")
    if not owner.get("_id") or not isinstance(owner.get("clerkId"), str) or not owner["clerkId"]:
        raise ReminderConflict("Account identity unavailable; sign in again.")
    start = _instant(payload.starts_at_utc)
    if start.strftime("%Y-%m-%dT%H:%M:00Z") != payload.starts_at_utc:
        raise ReminderConflict("Choose an exact UTC calendar time.")
    if start <= now or start > now + timedelta(days=365):
        raise ReminderConflict("Choose a future time within the next 365 days.")
    if payload.duration_minutes not in (15, 30, 60):
        raise ReminderConflict("Choose a 15, 30 or 60 minute duration.")
    end = start + timedelta(minutes=payload.duration_minutes)
    summary = f"Base64 Ops incident follow-up: CI run {run_id}"
    description = (
        f"Review recorded CI run {run_id} at commit {revision.lower()}. "
        "This reminder is not a passed CI verdict or release approval."
    )
    data = {
        "schema": "base64-incident-reminder-v1",
        "incidentId": incident["id"],
        "accountId": owner["clerkId"],
        "incidentDigest": _sha(incident),
        "runId": str(run_id),
        "revision": revision.lower(),
        "repoId": str(incident["repositoryId"]),
        "summary": summary,
        "description": description,
        "startUtc": start.isoformat(),
        "endUtc": end.isoformat(),
        "recipients": [],
        "status": "TENTATIVE",
        "source": "owner-scoped recorded incident; not a verified passing outcome",
        "externalWrites": False,
    }
    return {**data, "planHash": _sha({"owner": str(owner["_id"]), "plan": data})}


def _calendar_line(line):
    # Content is ASCII by design (fixed title, numeric run ID and hexadecimal SHA).
    return "\r\n ".join(line[i : i + 74] for i in range(0, len(line), 74))


def render_calendar(plan, now=None):
    """Only export the freshly recomputed exact plan; no attendee or provider."""
    def stamp(value):
        return _instant(value).strftime("%Y%m%dT%H%M%SZ")

    lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//Base64 Ops//Incident follow-up//EN",
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
        "BEGIN:VEVENT",
        f"UID:{plan['planHash']}@base64-ops.local",
        f"DTSTAMP:{stamp(now or datetime.now(UTC))}",
        f"DTSTART:{stamp(plan['startUtc'])}",
        f"DTEND:{stamp(plan['endUtc'])}",
        f"SUMMARY:{plan['summary']}",
        f"DESCRIPTION:{plan['description']}",
        "STATUS:TENTATIVE",
        "TRANSP:TRANSPARENT",
        "END:VEVENT",
        "END:VCALENDAR",
        "",
    ]
    return "\r\n".join(_calendar_line(line) for line in lines)
