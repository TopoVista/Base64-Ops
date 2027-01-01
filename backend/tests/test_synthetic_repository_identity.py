from types import SimpleNamespace

import pytest
from fastapi import FastAPI, Header, HTTPException
from httpx import ASGITransport, AsyncClient

from app.api.deps import get_current_user
from app.api.routes.session import router
from app.schemas.session import SessionChatRequest
from app.services import session_service


class Collection:
    def __init__(self, records=()):
        self.records = list(records)

    async def find_one(self, query, **kwargs):
        return next((r for r in self.records if all(r.get(k) == v for k, v in query.items())), None)

    async def insert_one(self, record):
        self.records.append(record)


@pytest.fixture
def fake_db(monkeypatch):
    db = SimpleNamespace(
        sessions=Collection(
            [
                {
                    "_id": "ses_a",
                    "userId": "invented-a",
                    "slugId": "shared",
                    "repoUrl": "https://github.com/example/alpha.git",
                    "defaultBranch": "trunk",
                    "repositoryId": "101",
                },
                {
                    "_id": "ses_b",
                    "userId": "invented-b",
                    "slugId": "shared",
                    "repoUrl": "https://github.com/example/beta.git",
                    "defaultBranch": "main",
                    "repositoryId": "202",
                },
                {
                    "_id": "ses_a2",
                    "userId": "invented-a",
                    "slugId": "alpha-only",
                    "repoUrl": "https://github.com/example/alpha.git",
                    "defaultBranch": "trunk",
                    "repositoryId": "101",
                },
            ]
        ),
        approvals=Collection([{"id": "approval-a", "sessionId": "ses_a", "userId": "invented-a", "status": "pending"}]),
    )
    monkeypatch.setattr(session_service, "get_db", lambda: db)

    async def fake_resolver(user, url):
        assert user == "invented-b"
        return {
            "cloneUrl": "https://github.com/example/gamma.git",
            "defaultBranch": "develop",
            "repositoryId": "303",
            "private": True,
        }

    monkeypatch.setattr(session_service, "resolve_authorized_repository", fake_resolver)
    return db


@pytest.mark.asyncio
async def test_same_slug_two_principals_get_distinct_repositories(fake_db):
    for user, repo, branch, repo_id in [("invented-a", "alpha", "trunk", "101"), ("invented-b", "beta", "main", "202")]:
        result = await session_service.get_or_create_session(
            user,
            SessionChatRequest(slugId="shared", repoUrl=f"https://github.com/example/{repo}.git", defaultBranch=branch),
            "review",
        )
        assert result["repositoryId"] == repo_id


@pytest.mark.asyncio
@pytest.mark.parametrize("repo,branch", [("beta", "trunk"), ("alpha", "main")])
async def test_existing_slug_cannot_silently_use_wrong_repo_or_branch(fake_db, repo, branch):
    with pytest.raises(HTTPException) as result:
        await session_service.get_or_create_session(
            "invented-a",
            SessionChatRequest(slugId="shared", repoUrl=f"https://github.com/example/{repo}.git", defaultBranch=branch),
            "review",
        )
    assert result.value.status_code == 409


@pytest.mark.asyncio
async def test_omitted_branch_uses_authorized_repository_default(fake_db):
    result = await session_service.get_or_create_session(
        "invented-b", SessionChatRequest(slugId="new", repoUrl="https://github.com/example/gamma.git"), "review"
    )
    assert result["repositoryId"] == "303" and result["defaultBranch"] == "develop"


@pytest.mark.asyncio
async def test_protected_routes_reject_foreign_session_and_approval(fake_db):
    app = FastAPI()
    app.include_router(router, prefix="/api/session")

    async def principal(x_test_principal: str = Header()):
        return {"_id": x_test_principal}

    app.dependency_overrides[get_current_user] = principal
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        headers = {"x-test-principal": "invented-b"}
        paths = ["", "/rag/sources", "/evidence", "/runs", "/runs/forged", "/code/files", "/code/commits"]
        for suffix in paths:
            response = await client.get("/api/session/alpha-only" + suffix, headers=headers)
            assert response.status_code == 404, (suffix, response.status_code, response.text)
        for path, body in [
            ("/ci/refresh", None),
            ("/rag/reindex-lexical", None),
            ("/approval/approval-a", {"decision": "approve"}),
        ]:
            response = await client.post("/api/session/alpha-only" + path, headers=headers, json=body)
            # Reindex without a repository URL treats a missing owned session as invalid input.
            assert response.status_code in (400, 404), (path, response.status_code, response.text)
        response = await client.post(
            "/api/session/shared/approval/approval-a", headers=headers, json={"decision": "approve"}
        )
        assert response.status_code == 404
        assert fake_db.approvals.records[0]["status"] == "pending"


@pytest.mark.asyncio
async def test_canonical_repository_alias_preserves_session_identity(fake_db):
    result = await session_service.get_or_create_session(
        "invented-a", SessionChatRequest(slugId="shared", repoUrl="https://github.com/EXAMPLE/Alpha/"), "review"
    )
    assert result["_id"] == "ses_a" and result["defaultBranch"] == "trunk"


@pytest.mark.asyncio
async def test_lexical_reindex_canonical_identity_and_wrong_branch(fake_db, monkeypatch):
    from unittest.mock import AsyncMock

    enqueue = AsyncMock(return_value={"deduplicated": True, "id": "job-a"})
    monkeypatch.setattr(session_service, "BackgroundJobService", lambda: SimpleNamespace(enqueue_reindex=enqueue))
    monkeypatch.setattr(session_service, "get_settings", lambda: SimpleNamespace(indexing_mode="queued"))
    response = await session_service.reindex_session(
        "invented-a", "shared", repo_url="https://github.com/EXAMPLE/Alpha", default_branch="trunk", lexical_only=True
    )
    assert response["status"] == "queued"
    enqueue.assert_awaited_once_with(user_id="invented-a", session_id="ses_a", lexical_only=True)
    for repository, branch in [
        ("https://github.com/example/beta.git", "trunk"),
        ("https://github.com/example/alpha.git", "main"),
    ]:
        with pytest.raises(HTTPException) as exc:
            await session_service.reindex_session(
                "invented-a", "shared", repo_url=repository, default_branch=branch, lexical_only=True
            )
        assert exc.value.status_code == 409
    enqueue.assert_awaited_once()


@pytest.mark.asyncio
async def test_concurrent_creation_refuses_different_repo_winner(fake_db, monkeypatch):
    from pymongo.errors import DuplicateKeyError

    class RacingSessions:
        calls = 0

        async def find_one(self, query):
            self.calls += 1
            return (
                None
                if self.calls == 1
                else {
                    "_id": "race",
                    "userId": "invented-b",
                    "slugId": "new",
                    "repoUrl": "https://github.com/example/beta.git",
                    "defaultBranch": "main",
                }
            )

        async def insert_one(self, record):
            raise DuplicateKeyError("synthetic concurrent creation")

    fake_db.sessions = RacingSessions()
    with pytest.raises(HTTPException) as exc:
        await session_service.get_or_create_session(
            "invented-b", SessionChatRequest(slugId="new", repoUrl="https://github.com/example/gamma.git"), "review"
        )
    assert exc.value.status_code == 409
