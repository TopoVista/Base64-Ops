"""Compose projection diagnostics and file isolation through the private ASGI route."""
import logging
from unittest.mock import AsyncMock, Mock

import pytest
import test_session_workflow_review as workflow
from fastapi import HTTPException
from pymongo.errors import ServerSelectionTimeoutError
from test_session_workflow_review import ROUTE, SESSION_ID, git

from app.db.mongo import MongoUnavailableError
from app.services import compose_projection as projection
from app.services.workspace_service import WorkspaceService

setup = workflow.setup


def request(context, repository="example/repo"):
    client, _, _, _, pin = context
    body = dict(sessionId=SESSION_ID, repository=repository, sha=pin["sha"], branch="main")
    return client.post(ROUTE + "infrastructure", json=body)


def assert_refusal(response):
    assert response.status_code == 409
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {"detail": "Infrastructure declaration unavailable"}


@pytest.mark.parametrize("condition", ["[service_started]", "{nested: service_started}", "unknown", "null", ""])
def test_bad_condition_is_local_to_file(setup, condition, caplog):
    _, db, repo, _, pin = setup
    (repo / "compose.yaml").write_text(
        "services:\n  db: {image: example}\n  web:\n    depends_on:\n      db:\n        condition: " + condition + "\n"
    )
    (repo / "docker-compose.yml").write_text("services: {worker: {image: example}}\n")
    git(repo, "add", "compose.yaml", "docker-compose.yml")
    git(repo, "commit", "-qm", "Local condition fixture")
    pin["sha"] = git(repo, "rev-parse", "HEAD")
    db.rag_snapshots.rows[0].update(commitSha=pin["sha"], validAt=pin["sha"])
    response = request(setup)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    bad, good = response.json()["files"]
    assert bad == {"path": "compose.yaml", "status": "unsupported"}
    assert good["path"] == "docker-compose.yml" and good["status"] == "declared"
    assert good["services"] == [{"name": "worker", "line": 1, "dependsOn": False}]
    assert good["runtime"] == response.json()["runtime"] == "unknown"
    assert not [r for r in caplog.records if r.name == projection.__name__]


@pytest.mark.parametrize("failure, category", [
    (MongoUnavailableError("PRIVATE_MARKER"), "database"),
    (ServerSelectionTimeoutError("PRIVATE_MARKER"), "database"),
    (HTTPException(502, "PRIVATE_MARKER"), "snapshot"),
    (ConnectionError("PRIVATE_MARKER"), "unexpected"),
    (OSError("PRIVATE_MARKER"), "unexpected"),
    (RuntimeError("PRIVATE_MARKER"), "unexpected"),
    (ValueError("PRIVATE_MARKER"), "unexpected"),
])
def test_safe_failure_signal(setup, monkeypatch, caplog, failure, category):
    _, db, _, _, _ = setup
    if category == "database" or isinstance(failure, ConnectionError):
        monkeypatch.setattr(db.sessions, "find_one", AsyncMock(side_effect=failure))
    elif isinstance(failure, OSError):
        monkeypatch.setattr(WorkspaceService, "read_existing_workspace", AsyncMock(side_effect=failure))
    else:
        monkeypatch.setattr(projection.snapshot, "_git", Mock(side_effect=failure))
    assert_refusal(request(setup))
    assert "PRIVATE_MARKER" not in caplog.text
    records = [r for r in caplog.records if r.name == projection.__name__]
    assert [r.getMessage() for r in records] == ["Compose projection failed (" + category + ")"]
    record = records[0]
    assert record.levelno == logging.WARNING
    assert not record.exc_info and not record.stack_info and not record.args


def test_expected_binding_refusals_are_quiet(setup, caplog):
    assert_refusal(request(setup, "other/repo"))
    setup[1].rag_snapshots.rows.clear()
    assert_refusal(request(setup))
    assert not [r for r in caplog.records if r.name == projection.__name__]


def test_no_diagnostic_extras(setup, monkeypatch, caplog):
    failure = RuntimeError("PRIVATE_MARKER")
    monkeypatch.setattr(projection.snapshot, "_git", Mock(side_effect=failure))
    assert_refusal(request(setup))
    record, = [r for r in caplog.records if r.name == projection.__name__]
    standard = vars(logging.makeLogRecord({})).keys() | {"message", "asctime"}
    assert vars(record).keys() <= standard
    assert "PRIVATE_MARKER" not in repr(vars(record))
