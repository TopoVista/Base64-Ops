from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import HTTPException
from langchain_core.documents import Document
from pydantic import ValidationError

from app.api.routes import session as session_route
from app.core.config import Settings
from app.schemas.session import RepositoryIndexRequest
from app.services import background_job_service, rag_service, session_service
from app.services.rag_service import RagService
from app.workers import worker


def test_lexical_option_is_strict_and_legacy_default_unchanged():
    assert RepositoryIndexRequest().lexicalOnly is False
    assert RepositoryIndexRequest(lexicalOnly=True).lexicalOnly is True
    for invalid in ["true", 1, None]:
        with pytest.raises(ValidationError):
            RepositoryIndexRequest(lexicalOnly=invalid)


async def test_dedicated_route_always_opts_out_and_legacy_routes_retain_default(monkeypatch):
    run = AsyncMock(return_value={"success": True})
    monkeypatch.setattr(session_route, "reindex_session", run)
    await session_route.reindex_lexical("slug", user={"_id": "owner"})
    assert run.await_args.kwargs["lexical_only"] is True
    await session_route.reindex("slug", user={"_id": "owner"})
    assert run.await_args.kwargs["lexical_only"] is False
    await session_route.reindex("slug", RepositoryIndexRequest(lexicalOnly=True), {"_id": "owner"})
    assert run.await_args.kwargs["lexical_only"] is True


@pytest.mark.parametrize("queued", [False, True])
async def test_explicit_reindex_never_calls_embedding_provider_even_when_configured(queued, monkeypatch, tmp_path):
    row = {
        "_id": "sess",
        "slugId": "slug",
        "userId": "owner",
        "repoUrl": "https://github.com/example/repo.git",
        "defaultBranch": "main",
    }
    sessions = SimpleNamespace(find_one=AsyncMock(return_value=row), update_one=AsyncMock())
    jobs = SimpleNamespace(find_one=AsyncMock(return_value=None), insert_one=AsyncMock(), update_one=AsyncMock())
    chunks = SimpleNamespace(create_index=AsyncMock())
    db = SimpleNamespace(sessions=sessions, background_jobs=jobs, rag_chunks=chunks)
    for module in (session_service, rag_service, background_job_service, worker):
        monkeypatch.setattr(module, "get_db", lambda: db)
    settings = Settings(
        indexing_mode="queued" if queued else "direct",
        rag_vector_enabled=True,
        openai_api_key="fixture-not-a-credential",
    )
    monkeypatch.setattr(session_service, "get_settings", lambda: settings)
    monkeypatch.setattr(rag_service, "get_settings", lambda: settings)
    docs = [Document(page_content="fixture source", metadata={"sessionId": "sess", "kind": "repo", "source": "src.py"})]
    monkeypatch.setattr(RagService, "_build_repository_documents", Mock(return_value=(docs, {"truncated": False})))
    persist = AsyncMock(return_value={"indexMode": "commit_snapshot_replace", "chunksInserted": 1})
    monkeypatch.setattr(RagService, "_persist_revision_rows", persist)
    monkeypatch.setattr(RagService, "_record_snapshot", AsyncMock())
    embed = AsyncMock(side_effect=AssertionError("external embedding not allowed"))
    monkeypatch.setattr(RagService, "_index_with_vector_store", embed)
    workspace = SimpleNamespace(
        ensure_workspace=AsyncMock(return_value=(tmp_path, "repo")), head_commit=lambda _path: "a" * 40
    )
    monkeypatch.setattr(session_service, "WorkspaceService", lambda: workspace)
    monkeypatch.setattr(worker, "WorkspaceService", lambda: workspace)
    graph = SimpleNamespace(build_and_store=AsyncMock(return_value=SimpleNamespace(id="snapshot")))
    monkeypatch.setattr(session_service, "EngineeringGraphService", lambda: graph)
    monkeypatch.setattr(worker, "_build_graph_snapshot", AsyncMock(return_value=SimpleNamespace(id="snapshot")))
    result = await session_service.reindex_session("owner", "slug", lexical_only=True)
    assert result["success"] and result["lexicalOnly"] is True
    sessions.find_one.assert_awaited_with({"userId": "owner", "slugId": "slug"})
    if queued:
        assert result["status"] == "queued"
        workspace.ensure_workspace.assert_not_awaited()
        job = jobs.insert_one.await_args.args[0]
        assert job["type"] == "reindex_repository_lexical"
        assert job["payload"] == {"sessionId": "sess", "lexicalOnly": True}
        await worker.run_job(job)
        sessions.find_one.assert_awaited_with({"_id": "sess", "userId": "owner"})
        recorded = jobs.update_one.await_args.args[1]["$set"]["result"]
        assert recorded["lexicalOnly"] is True and recorded["vectorIndexed"] is False
    else:
        assert result["status"] == "ready"
        assert result["storage"] == "lexical" and result["vectorIndexed"] is False
    persist.assert_awaited_once()
    embed.assert_not_awaited()
    workspace.ensure_workspace.assert_awaited_once_with("owner", "slug", row["repoUrl"], "main")


async def test_active_legacy_job_never_masquerades_as_lexical(monkeypatch):
    current = {"_id": "old", "status": "running", "type": "reindex_repository", "payload": {"sessionId": "sess"}}
    sessions = SimpleNamespace(
        find_one=AsyncMock(return_value={"_id": "sess", "userId": "owner", "slugId": "slug"}), update_one=AsyncMock()
    )
    jobs = SimpleNamespace(find_one=AsyncMock(return_value=current), insert_one=AsyncMock())
    db = SimpleNamespace(sessions=sessions, background_jobs=jobs)
    monkeypatch.setattr(session_service, "get_db", lambda: db)
    monkeypatch.setattr(session_service, "get_settings", lambda: Settings(indexing_mode="queued"))
    monkeypatch.setattr(background_job_service, "get_db", lambda: db)
    with pytest.raises(HTTPException) as exc:
        await session_service.reindex_session("owner", "slug", lexical_only=True)
    assert exc.value.status_code == 409
    sessions.update_one.assert_not_awaited()
    jobs.insert_one.assert_not_awaited()


async def test_lexical_worker_fails_closed_on_invalid_payload(monkeypatch):
    db = Mock()
    monkeypatch.setattr(worker, "get_db", lambda: db)
    with pytest.raises(ValueError):
        await worker.run_job(
            {"type": "reindex_repository_lexical", "payload": {"sessionId": "sess", "lexicalOnly": False}}
        )
    assert not db.mock_calls
