from app.services.incident_calendar_review import preview_calendar_handoff


def test_preview_is_private_and_never_claims_delivery():
    plan = {
        "accountId": "owner",
        "incidentId": "incident",
        "planHash": "a" * 64,
        "startUtc": "2099-01-01T12:00:00+00:00",
        "endUtc": "2099-01-01T12:30:00+00:00",
        "summary": "private run",
        "description": "private diagnosis",
    }
    result = preview_calendar_handoff(plan)
    assert result == preview_calendar_handoff(plan)
    assert result["state"] == "review_only"
    assert result["authorizationAvailable"] is False
    assert result["externalWrites"] is False
    assert result["providerReceipt"] is None
    assert result["scopeGranted"] is False and result["reservationCreated"] is False
    assert result["requiredScope"] == "https://www.googleapis.com/auth/calendar.events"
    event = result["eventPreview"]
    assert event["status"] == "provider_assigned" and event["calendarTarget"] == "primary"
    assert event["availability"] == "free" and event["notifications"] == "none"
    assert event["defaultReminders"] is False and event["conference"] is False
    assert result["eventPreview"]["attendees"] == []
    assert "private run" not in str(result) and "private diagnosis" not in str(result)
    assert preview_calendar_handoff({**plan, "accountId": "other"})["previewHash"] != result["previewHash"]
    assert preview_calendar_handoff({**plan, "planHash": "b" * 64})["previewHash"] != result["previewHash"]
