"""Read-only Google Calendar handoff preview; deliberately no provider gateway."""

from app.services.incident_reminder import _sha


def preview_calendar_handoff(plan):
    """Project only generic, reviewed details. Never create authorization or write receipts."""
    event = {
        "summary": "Base64 Ops incident follow-up",
        "startUtc": plan["startUtc"],
        "endUtc": plan["endUtc"],
        "status": "provider_assigned",
        "calendarTarget": "primary",
        "availability": "free",
        "notifications": "none",
        "defaultReminders": False,
        "conference": False,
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
        "scopeGranted": False,
        "requiredScope": "https://www.googleapis.com/auth/calendar.events",
        "reservationCreated": False,
        "externalWrites": False,
        "providerReceipt": None,
    }
    return {**data, "previewHash": _sha(data)}
