from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routes import session
from app.services import ci_attempt_history as history

SHA = "a" * 40
PREFIX = "/repos/example/repo/actions/runs/10"
CI = {"run_id": 10, "head_sha": SHA}


def meta(number=7):
    return {"id": 10, "repository": {"id": 9, "full_name": "example/repo"}, "head_sha": SHA,
            "run_attempt": number}


def job(number, attempt, conclusion="success", status="completed"):
    return {"id": number, "run_id": 10, "run_url": f"https://api.github.com{PREFIX}",
            "head_sha": SHA, "run_attempt": attempt, "name": f"build-{number}",
            "status": status, "conclusion": conclusion}


def envelope(rows, total=None):
    return {"jobs": rows, "total_count": len(rows) if total is None else total}


def fixture(monkeypatch, responses, *, incident=None, second=None, authorized="9", session_row=None):
    incident = {"runId": "local", "ci": deepcopy(CI)} if incident is None else incident
    current = incident if second is None else second
    row = {"_id": "s", "repoUrl": "https://github.com/example/repo.git", "repositoryId": "9"}
    if session_row is not None:
        row = session_row
    reads = AsyncMock(side_effect=[incident, current])
    scope = SimpleNamespace(sessions=SimpleNamespace(find_one=AsyncMock(return_value=row)),
                            investigations=SimpleNamespace(find_one=reads))
    monkeypatch.setattr(history, "get_db", lambda: scope)
    authorize = AsyncMock(return_value={"repositoryId": authorized})
    monkeypatch.setattr(history, "resolve_authorized_repository", authorize)
    calls = []

    async def api(user, method, path, **kwargs):
        assert user == "owner" and method == "GET"
        page = kwargs.get("params", {}).get("page")
        if page:
            assert kwargs["params"]["per_page"] == 50
        index = (path, page) if page else path
        calls.append(index)
        response = responses[index]
        if isinstance(response, Exception):
            raise response
        return deepcopy(response)

    monkeypatch.setattr(history, "github_api", api)
    app = FastAPI()
    app.include_router(session.router)
    app.dependency_overrides[session.get_current_user] = lambda: {"_id": "owner"}

    def fetch(attempts=(6, 7), sha=SHA, run=10, bound=None):
        with TestClient(app) as client:
            return client.get("/slug/ci/attempt-history",
                              params=[("run_id", run), ("sha", sha), *[("attempt", n) for n in attempts],
                                      *(bound or {}).items()])

    return fetch, calls, scope, authorize


def test_two_attempts_with_partial_rerun_and_no_inference(monkeypatch):
    payload = {
        PREFIX: meta(),
        f"{PREFIX}/attempts/6": meta(6), f"{PREFIX}/attempts/7": meta(7),
        (f"{PREFIX}/attempts/6/jobs", 1): envelope([job(1, 6, "failure"), job(2, 6)]),
        (f"{PREFIX}/attempts/7/jobs", 1): envelope([job(3, 7), job(4, 7, None, "in_progress")]),
    }
    fetch, calls, db, authorize = fixture(monkeypatch, payload)
    response = fetch()
    assert response.status_code == 200
    body = response.json()
    assert body["mixed_observed_success_failure"] is True
    assert body["attempts"][1]["incomplete_jobs"] == 1
    assert len(body["attempts"][1]["jobs"]) == 1
    assert body["attempts"][0]["coverage"] == "reported_page_set_complete"
    assert "not evidence of flakiness" in body["limitations"][-1]
    assert len(calls) == 5
    assert db.sessions.find_one.await_count == 2
    assert all(c.args[0] == {"userId": "owner", "slugId": "slug"} for c in db.sessions.find_one.await_args_list)
    assert response.headers["cache-control"] == "no-store"
    assert body["omitted_job_presence"] == "unknown" and body["log_retention"] == "not_checked"
    assert all(c.args[0] == {"userId": "owner", "sessionId": "s"} for c in db.investigations.find_one.await_args_list)
    authorize.assert_awaited_once_with("owner", "https://github.com/example/repo.git")


def test_cap_5_attempts_2_pages_50_jobs_and_partial(monkeypatch):
    payload = {PREFIX: meta()}
    for n in range(3, 8):
        payload[f"{PREFIX}/attempts/{n}"] = meta(n)
        for page in (1, 2):
            start = n * 1000 + page * 50
            payload[(f"{PREFIX}/attempts/{n}/jobs", page)] = envelope(
                [job(i, n) for i in range(start, start + 50)], total=101)
    fetch, calls, *_ = fixture(monkeypatch, payload)
    response = fetch((3, 4, 5, 6, 7))
    assert response.status_code == 200
    rows = response.json()["attempts"]
    assert len(calls) == 16
    assert all(r["coverage"] == "partial" and r["reason"] == "page_cap_reached" and len(r["jobs"]) == 100 for r in rows)


@pytest.mark.parametrize("attempts", [(1,), (8,), (6, 6), (0,), (1, 2, 3, 4, 5, 6)])
def test_rejects_invalid_selection(monkeypatch, attempts):
    fetch, calls, *_ = fixture(monkeypatch, {PREFIX: meta()})
    assert fetch(attempts).status_code in {400, 409, 422}
    assert len(calls) <= 1


@pytest.mark.parametrize("change", [
    {"id": 11}, {"head_sha": "b" * 40}, {"repository": {"id": 99, "full_name": "example/repo"}},
    {"run_attempt": True}, {"repository": {"id": 9, "full_name": "other/repo"}},
])
def test_run_identity_mismatch_fails_closed(monkeypatch, change):
    fetch, calls, *_ = fixture(monkeypatch, {PREFIX: {**meta(), **change}})
    assert fetch().status_code == 409
    assert calls == [PREFIX]


def test_unverified_attempt_job_rows_and_retention_not_inferred(monkeypatch):
    failure = httpx.HTTPStatusError("fixture", request=httpx.Request("GET", "https://example.invalid"),
                                    response=httpx.Response(404))
    wrong = {**job(2, 7), "head_sha": "b" * 40}
    no_attempt = job(3, 7)
    del no_attempt["run_attempt"]  # Official attempt-job response can omit this field.
    payload = {PREFIX: meta(), f"{PREFIX}/attempts/6": failure, f"{PREFIX}/attempts/7": meta(7),
               (f"{PREFIX}/attempts/7/jobs", 1): envelope(
                   [wrong, {**job(4, 7), "run_attempt": 6}, no_attempt, no_attempt])}
    fetch, _, *_ = fixture(monkeypatch, payload)
    response = fetch()
    assert response.status_code == 200
    rows = response.json()["attempts"]
    assert rows[0]["reason"] == "not_found_or_unavailable" and rows[0]["jobs"] == []
    assert rows[1]["coverage"] == "partial" and rows[1]["unknown_records"] == 3
    assert rows[1]["jobs"][0]["job_id"] == 3


def test_stale_incident_after_response_and_repo_rebind(monkeypatch):
    payload = {PREFIX: meta(), f"{PREFIX}/attempts/7": meta(7),
               (f"{PREFIX}/attempts/7/jobs", 1): envelope([])}
    fetch, calls, *_ = fixture(monkeypatch, payload, second={"runId": "new", "ci": CI})
    assert fetch((7,)).status_code == 409
    assert len(calls) == 3
    fetch, calls, *_ = fixture(monkeypatch, payload, authorized="11")
    assert fetch((7,)).status_code == 409 and calls == []


def test_preserves_partial_page_error_and_does_not_follow_more(monkeypatch):
    error = httpx.HTTPStatusError("fixture", request=httpx.Request("GET", "https://example.invalid"),
                                  response=httpx.Response(429))
    payload = {PREFIX: meta(), f"{PREFIX}/attempts/7": meta(7),
               (f"{PREFIX}/attempts/7/jobs", 1): envelope([job(n, 7) for n in range(1, 51)], total=51),
               (f"{PREFIX}/attempts/7/jobs", 2): error}
    fetch, calls, *_ = fixture(monkeypatch, payload)
    body = fetch((7,)).json()["attempts"][0]
    assert body["coverage"] == "partial" and body["reason"] == "access_or_rate_limit"
    assert len(body["jobs"]) == 50 and len(calls) == 4


def test_conflicting_job_duplicates_are_order_independent(monkeypatch):
    records = [job(1, 7, "failure"), job(1, 7, "success"), job(2, 7, "success")]
    results = []
    for variants in (records, list(reversed(records))):
        fetch, _, *_ = fixture(monkeypatch, {
            PREFIX: meta(), f"{PREFIX}/attempts/7": meta(7),
            (f"{PREFIX}/attempts/7/jobs", 1): envelope(variants),
        })
        response = fetch((7,))
        assert response.status_code == 200
        result = response.json()
        attempt = result["attempts"][0]
        assert attempt["unknown_records"] == 2 and attempt["coverage"] == "partial"
        assert [j["job_id"] for j in attempt["jobs"]] == [2]
        assert result["mixed_observed_success_failure"] is False
        results.append(result)
    assert results[0] == results[1]


def test_conflicting_ids_across_attempts_excluded_in_every_attempt(monkeypatch):
    fetch, _, *_ = fixture(monkeypatch, {
        PREFIX: meta(), f"{PREFIX}/attempts/6": meta(6), f"{PREFIX}/attempts/7": meta(7),
        (f"{PREFIX}/attempts/6/jobs", 1): envelope([job(1, 6, "failure"), job(2, 6)]),
        (f"{PREFIX}/attempts/7/jobs", 1): envelope([job(1, 7, "success"), job(3, 7)]),
    })
    result = fetch().json()
    assert [[j["job_id"] for j in row["jobs"]] for row in result["attempts"]] == [[2], [3]]
    assert all(row["unknown_records"] == 1 and row["coverage"] == "partial" for row in result["attempts"])
    assert result["mixed_observed_success_failure"] is False


def test_duplicate_across_pages_and_incomplete_conflict(monkeypatch):
    records = [job(1, 7, "failure"), *[job(n, 7) for n in range(2, 51)]]
    fetch, _, *_ = fixture(monkeypatch, {
        PREFIX: meta(), f"{PREFIX}/attempts/7": meta(7),
        (f"{PREFIX}/attempts/7/jobs", 1): envelope(records, 51),
        (f"{PREFIX}/attempts/7/jobs", 2): envelope([job(1, 7, None, "in_progress")], 51),
    })
    result = fetch((7,)).json()
    attempt = result["attempts"][0]
    assert attempt["coverage"] == "partial" and attempt["unknown_records"] == 2
    assert len(attempt["jobs"]) == 49 and attempt["incomplete_jobs"] == 0
    assert not result["mixed_observed_success_failure"]


def test_invalid_duplicate_identity_poisoned_but_exact_duplicate_deduped(monkeypatch):
    invalid = {**job(1, 7), "run_attempt": 6}
    records = [job(1, 7, "failure"), invalid, job(2, 7), job(2, 7)]
    fetch, _, *_ = fixture(monkeypatch, {
        PREFIX: meta(), f"{PREFIX}/attempts/7": meta(7),
        (f"{PREFIX}/attempts/7/jobs", 1): envelope(records),
    })
    result = fetch((7,)).json()
    attempt = result["attempts"][0]
    assert attempt["unknown_records"] == 3 and attempt["coverage"] == "partial"
    assert [j["job_id"] for j in attempt["jobs"]] == [2]
    assert result["mixed_observed_success_failure"] is False


@pytest.mark.parametrize("status", [401, 403, 429])
@pytest.mark.parametrize("where", ["metadata", "jobs-first", "jobs-second"])
def test_stop_after_provider_access_or_rate_limit(monkeypatch, status, where):
    error = httpx.HTTPStatusError("fixture", request=httpx.Request("GET", "https://example.invalid"),
                                  response=httpx.Response(status))
    payload = {PREFIX: meta()}
    metadata = f"{PREFIX}/attempts/3"
    page_1 = (f"{PREFIX}/attempts/3/jobs", 1)
    page_2 = (f"{PREFIX}/attempts/3/jobs", 2)
    payload[metadata] = error if where == "metadata" else meta(3)
    payload[page_1] = error if where == "jobs-first" else envelope(
        [job(n, 3) for n in range(1, 51)], 51
    )
    payload[page_2] = error
    fetch, calls, *_ = fixture(monkeypatch, payload)
    response = fetch((3, 4, 5, 6, 7))
    assert response.status_code == 200
    attempts = response.json()["attempts"]
    assert attempts[0]["reason"] == "access_or_rate_limit"
    assert all(row["coverage"] == "unqueried" and row["reason"] == "not_queried_after_access_or_rate_limit"
               and not row["jobs"] for row in attempts[1:])
    assert calls == [PREFIX, metadata] + ([] if where == "metadata" else [page_1]) + (
        [page_2] if where == "jobs-second" else []
    )
    assert len(attempts[0]["jobs"]) == (50 if where == "jobs-second" else 0)


def test_same_redacted_or_truncated_name_not_exact_duplicate(monkeypatch):
    records = [{**job(1, 7, "failure"), "name": "a" * 200 + "X"},
               {**job(1, 7, "failure"), "name": "a" * 200 + "Y"}, job(2, 7)]
    fetch, _, *_ = fixture(monkeypatch, {
        PREFIX: meta(), f"{PREFIX}/attempts/7": meta(7),
        (f"{PREFIX}/attempts/7/jobs", 1): envelope(records),
    })
    result = fetch((7,)).json()
    attempt = result["attempts"][0]
    assert attempt["unknown_records"] == 2
    assert attempt["jobs"] == [{"job_id": 2, "name": "build-2", "conclusion": "success"}]
    assert result["mixed_observed_success_failure"] is False


def test_browser_expected_scope_rejected_before_provider_reads(monkeypatch):
    expected = {"expected_owner_id": "owner", "expected_session_id": "s", "expected_incident_id": "local"}
    payload = {PREFIX: meta(), f"{PREFIX}/attempts/7": meta(7),
               (f"{PREFIX}/attempts/7/jobs", 1): envelope([])}
    for mismatch in ({"expected_owner_id": "other"}, {"expected_session_id": "old"},
                     {"expected_incident_id": "old"}, {"expected_incident_id": None}):
        fetch, calls, _, authorize = fixture(monkeypatch, payload)
        assert fetch((7,), bound={**expected, **mismatch}).status_code in {409, 422}
        assert calls == []
        authorize.assert_not_awaited()
    fetch, calls, *_ = fixture(monkeypatch, payload)
    assert fetch((7,), bound=expected).status_code == 200
    assert len(calls) == 3
