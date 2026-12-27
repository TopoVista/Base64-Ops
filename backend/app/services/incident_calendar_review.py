"""Read-only Google Calendar handoff preview; deliberately no provider gateway."""

from app.services.incident_reminder import _sha


def preview_calendar_handoff(plan):
    """Project only generic, reviewed details. Never create authorization or write receipts."""
    event = {
        "summary": "Base64 Ops incident follow-up",
        "startUtc": plan["startUtc"],
        "endUtc": plan["endUtc"],
        "status": "tentative",
        "visibility": "private",
        "attendees": [],
    }
    data = {
        "accountId": plan["accountId"],
        "incidentId": plan["incidentId"],
        "planHash": plan["planHash"],
        "eventPreview": event,
        "provider": "google_calendar",
        "state": "review_only",
        "authorizationAvailable": False,
        "externalWrites": False,
        "providerReceipt": None,
    }
    return {**data, "previewHash": _sha(data)}
