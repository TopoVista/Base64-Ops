import re
from datetime import UTC, datetime, timedelta

import pytest
from app.api.deps import get_current_user
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routes import incidents
from app.services.incident_reminder import ReminderConflict, ReminderDraft, plan_reminder

OWNER = {"_id": "usr_a", "clerkId": "clerk_a"}
OTHER = {"_id": "usr_b", "clerkId": "clerk_b"}
PATH = "/api/incidents/inc1/review-reminder/"
NOW = datetime.now(UTC)
TIME = (NOW + timedelta(days=2)).replace(second=0, microsecond=0).strftime("%Y-%m-%dT%H:%M:00Z")
DOC = {
    "_id": "inc1",
    "userId": "usr_a",
    "repositoryId": "repo_a",
    "repositoryName": "PRIVATE REPO",
    "workflowRunId": 42,
    "headSha": "a" * 40,
    "status": "failed",
    "evidenceStrength": "observed",
    "evidenceIds": ["private evidence"],
    "updatedAt": NOW,
    "createdAt": NOW,
    "diagnosisSummary": "PRIVATE DIAGNOSIS",
}
PAYLOAD = {
    "expected_revision": "a" * 40,
    "expected_updated_at": NOW.isoformat(),
    "starts_at_utc": TIME,
    "duration_minutes": 30,
}


class Collection:
    def __init__(self):
        self.doc = DOC.copy()
        self.queries = []

    async def find_one(self, query):
        self.queries.append(query)
        if all(self.doc.get(k) == v for k, v in query.items()):
            return self.doc.copy()


@pytest.fixture
def fixture(monkeypatch):
    db = type("Db", (), {"incidents": Collection()})()
    monkeypatch.setattr(incidents, "get_db", lambda: db)
    app = FastAPI()
    app.include_router(incidents.router, prefix="/api/incidents")
    return app, TestClient(app), db.incidents


def test_anonymous_and_other_owner_do_not_read_or_export(fixture):
    app, client, coll = fixture
    assert client.post(PATH + "draft", json=PAYLOAD).status_code == 401
    assert not coll.queries
    app.dependency_overrides[get_current_user] = lambda: OTHER
    for endpoint, payload in [("draft", PAYLOAD), ("export", {**PAYLOAD, "approved_plan_hash": "a" * 64})]:
        assert client.post(PATH + endpoint, json=payload).status_code == 404
    assert coll.queries == [{"_id": "inc1", "userId": "usr_b"}] * 2


def test_plan_exact_and_export_fresh_reads(fixture):
    app, client, coll = fixture
    app.dependency_overrides[get_current_user] = lambda: OWNER
    response = client.post(PATH + "draft", json=PAYLOAD)
    assert response.status_code == 200, response.text
    plan = response.json()
    assert plan["accountId"] == "clerk_a" and plan["recipients"] == [] and plan["externalWrites"] is False
    assert plan["status"] == "TENTATIVE" and plan["revision"] == "a" * 40 and plan["runId"] == "42"
    assert "not a verified passing outcome" in plan["source"]
    export = {**PAYLOAD, "approved_plan_hash": plan["planHash"]}
    r = client.post(PATH + "export", json=export)
    assert r.status_code == 200, r.text
    result = r.json()
    assert (
        result["accountId"] == "clerk_a"
        and result["planHash"] == plan["planHash"]
        and result["externalWrites"] is False
    )
    ics = result["ics"].replace("\r\n ", "")
    assert f"UID:{plan['planHash']}@base64-ops.local" in ics
    assert "STATUS:TENTATIVE" in ics and "TRANSP:TRANSPARENT" in ics
    assert not re.search(r"PRIVATE REPO|PRIVATE DIAGNOSIS|ATTENDEE|ORGANIZER|clerk_a|private evidence", ics)
    assert max(map(len, result["ics"].split("\r\n"))) <= 75
    assert coll.queries == [{"_id": "inc1", "userId": "usr_a"}] * 2
    assert client.post(PATH + "export", json={**export, "duration_minutes": 60}).status_code == 409
    coll.doc["diagnosisSummary"] = "Updated assessment without timestamp change"
    assert client.post(PATH + "export", json=export).status_code == 409
    coll.doc["diagnosisSummary"] = DOC["diagnosisSummary"]
    coll.doc["headSha"] = "b" * 40
    assert client.post(PATH + "export", json=export).status_code == 409


@pytest.mark.parametrize(
    "change",
    [
        {"outcome": "validated"},
        {"duration_minutes": True},
        {"duration_minutes": 17},
        {"starts_at_utc": "2026-02-30T12:00:00Z"},
        {"starts_at_utc": "2000-02-03T12:00:00Z"},
        {"starts_at_utc": "2026-12-27T12:00:00+05:30"},
        {"expected_revision": "b" * 40},
        {"expected_updated_at": "2020-01-01T00:00:00Z"},
        {"approved_plan_hash": "a" * 64},
    ],
)
def test_invalid_or_unexpected_input_rejected(fixture, change):
    app, client, _ = fixture
    app.dependency_overrides[get_current_user] = lambda: OWNER
    assert client.post(PATH + "draft", json={**PAYLOAD, **change}).status_code in (409, 422)


def test_approval_binding_covers_schedule_owner_and_consent():
    source = incidents._incident_response(DOC)
    payload = ReminderDraft(**PAYLOAD)
    a = plan_reminder(incident=source, owner=OWNER, payload=payload)
    b = plan_reminder(incident=source, owner=OTHER, payload=payload)
    assert a["planHash"] != b["planHash"]
    for changed in (
        {"duration_minutes": 15},
        {"starts_at_utc": (NOW + timedelta(days=3)).replace(second=0, microsecond=0).strftime("%Y-%m-%dT%H:%M:00Z")},
    ):
        assert (
            plan_reminder(incident=source, owner=OWNER, payload=ReminderDraft(**{**PAYLOAD, **changed}))["planHash"]
            != a["planHash"]
        )
    with pytest.raises(ReminderConflict):
        plan_reminder(incident=source, owner=OWNER, payload=payload, now=NOW + timedelta(days=3))


def test_private_incident_read_exposes_only_own_account_binding(fixture):
    app, client, coll = fixture
    route = "/api/incidents/inc1"
    app.dependency_overrides[get_current_user] = lambda: OTHER
    assert client.get(route).status_code == 404
    app.dependency_overrides[get_current_user] = lambda: OWNER
    result = client.get(route)
    assert result.status_code == 200
    assert result.json()["accountId"] == "clerk_a"
    assert "userId" not in result.json()


def test_google_preview_never_authorizes_or_delivers_and_requires_owned_fresh_plan(fixture, monkeypatch):
    app, client, coll = fixture
    monkeypatch.setenv("BASE64_GOOGLE_CALENDAR_ENABLED", "true")
    monkeypatch.setenv("BASE64_GOOGLE_CALENDAR_CLIENT_ID", "synthetic")
    request = {**PAYLOAD, "approved_plan_hash": "a" * 64}
    assert client.post(PATH + "google-preview", json=request).status_code == 401
    app.dependency_overrides[get_current_user] = lambda: OTHER
    assert client.post(PATH + "google-preview", json=request).status_code == 404
    app.dependency_overrides[get_current_user] = lambda: OWNER
    assert client.post(PATH + "google-preview", json=request).status_code == 409
    plan = client.post(PATH + "draft", json=PAYLOAD).json()
    approved = {**PAYLOAD, "approved_plan_hash": plan["planHash"]}
    result = client.post(PATH + "google-preview", json=approved).json()
    assert result["externalWrites"] is False and result["authorizationAvailable"] is False
    assert result["providerReceipt"] is None
    assert result["scopeGranted"] is False and result["reservationCreated"] is False
    assert result["eventPreview"]["status"] == "provider_assigned"
    assert result["eventPreview"]["attendees"] == []
    assert client.post(PATH + "google-preview", json=approved).json() == result
    coll.doc["diagnosisSummary"] = "changed"
    assert client.post(PATH + "google-preview", json=approved).status_code == 409
