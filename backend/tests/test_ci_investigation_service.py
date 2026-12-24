from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from app.agent.graph import AgentGraph
from app.git.actions import CIFailureCategory, CILogExcerpt, WorkflowJobSummary, WorkflowRunSummary
from app.git.change_provider import ChangedPathsResult
from app.services.ci_investigation_service import (
    CIInvestigationService,
    _compare_dependency_manifests,
    _extract_safe_path_hints,
    compare_workflow_history,
    compare_workflow_versions,
)


class FakeActions:
    async def resolve_workflow_path(self, *, run, **_kwargs):
        return run.workflow_path

    async def get_workflow_run(self, **_kwargs):
        return WorkflowRunSummary(
            id=842,
            repository_id="owner/repo",
            workflow_name="Frontend CI",
            workflow_path=".github/workflows/ci.yml",
            head_sha="failed-sha",
            event="push",
            head_repository_full_name="owner/repo",
            conclusion="failure",
        )

    async def get_failed_jobs(self, **_kwargs):
        return [
            WorkflowJobSummary(id=17, run_id=842, name="frontend-build", conclusion="failure", failed_step="Run npm ci")
        ]

    async def get_job_logs(self, **_kwargs):
        return [
            CILogExcerpt(
                run_id=842,
                job_id=17,
                job_name="frontend-build",
                excerpt=(
                    "npm ERR! enoent ENOENT no such file or directory, "
                    "open '/home/runner/work/repo/repo/server/package.json'"
                ),
                categories=[CIFailureCategory.MISSING_FILE],
            )
        ]


class FakeEvidence:
    def __init__(self):
        self.calls = []

    async def record_sources(self, **kwargs):
        self.calls.append(kwargs)
        return [{"id": f"evd_{len(self.calls)}_{index}"} for index, _ in enumerate(kwargs["sources"])]


class FakeWorkspace:
    def parent_commit(self, _repo_path: Path, _ref: str):
        return "base-sha"

    def tracked_file_at_ref(self, _repo_path: Path, path: str, ref: str):
        return path == "client/package.json" and ref == "current-sha"

    def read_file_at_ref(self, _repo_path: Path, path: str, ref: str):
        versions = {
            (".github/workflows/ci.yml", "failed-sha"): (
                "jobs:\n  frontend-build:\n    runs-on: ubuntu-latest\n    steps:\n"
                "      - uses: actions/checkout@v4\n      - run: npm ci\n        working-directory: ./server"
            ),
            (".github/workflows/ci.yml", "current-sha"): (
                "jobs:\n  frontend-build:\n    runs-on: ubuntu-latest\n    steps:\n"
                "      - uses: actions/checkout@v4\n      - run: npm ci\n        working-directory: ./client"
            ),
            ("client/package.json", "failed-sha"): '{"name": "client"}',
            ("client/package.json", "current-sha"): '{"name": "client"}',
            ("backend/requirements.txt", "failed-sha"): "fastapi==1.0\n",
        }
        return versions.get((path, ref))


class FakeChanges:
    async def changed_paths(self, **_kwargs):
        return ChangedPathsResult(
            base_sha="base-sha",
            head_sha="failed-sha",
            changed_paths=[".github/workflows/ci.yml", "client/package.json"],
            source="local_git",
            complete=True,
        )


@pytest.mark.asyncio
async def test_ci_service_persists_separate_historical_current_and_changed_evidence():
    service = CIInvestigationService(actions=FakeActions(), workspace=FakeWorkspace(), changes=FakeChanges())
    evidence = FakeEvidence()
    service.evidence = evidence

    context = await service.investigate_actions_run(
        user_id="user-a",
        repository_id="owner/repo",
        run_id=842,
        session={"_id": "session-a"},
        graph_run_id="run-a",
        current_head_sha="current-sha",
        repo_path=Path("/fixture"),
    )

    assert context.head_sha == "failed-sha"
    assert context.current_head_sha == "current-sha"
    assert context.run_is_historical is True
    assert context.applicability == "historical_fixed"
    assert context.evidence_ids
    assert context.workflow_evidence_ids
    assert context.changed_file_evidence_ids
    assert "client/package.json" in context.relevant_paths
    assert [call["commit_sha"] for call in evidence.calls] == [
        "failed-sha",
        "failed-sha",
        "current-sha",
        "current-sha",
        "failed-sha",
    ]
    assert evidence.calls[1]["sources"][0]["metadata"]["state"] == "failed_run"
    assert evidence.calls[2]["sources"][0]["metadata"]["state"] == "current"
    assert evidence.calls[3]["sources"][0]["metadata"]["comparison"] == "working_directory_manifest"
    assert context.capsule_inputs["reproducibility"] == "partial"
    assert context.capsule_inputs["inputs"][0]["contentHash"]


@pytest.mark.asyncio
async def test_ci_service_preserves_failed_test_identity_as_untrusted_evidence():
    class TestActions(FakeActions):
        async def get_job_logs(self, **_kwargs):
            return [
                CILogExcerpt(
                    run_id=842,
                    job_id=17,
                    job_name="backend-tests",
                    excerpt="FAILED tests/test_login.py::test_login",
                    categories=[CIFailureCategory.TEST_FAILURE],
                    failed_test_identifiers=["tests/test_login.py::test_login"],
                )
            ]

    service = CIInvestigationService(actions=TestActions(), workspace=FakeWorkspace(), changes=FakeChanges())
    evidence = FakeEvidence()
    service.evidence = evidence
    context = await service.investigate_actions_run(
        user_id="user-a",
        repository_id="owner/repo",
        run_id=842,
        session={"_id": "session-a"},
        graph_run_id="run-a",
        current_head_sha="failed-sha",
        repo_path=Path("/fixture"),
    )

    assert context.failed_test_identifiers == ["tests/test_login.py::test_login"]
    assert evidence.calls[0]["sources"][0]["metadata"]["failed_test_identifiers"] == ["tests/test_login.py::test_login"]


@pytest.mark.asyncio
async def test_ci_service_includes_existing_manifest_for_dependency_failures():
    class DependencyActions(FakeActions):
        async def get_job_logs(self, **_kwargs):
            return [
                CILogExcerpt(
                    run_id=842,
                    job_id=17,
                    job_name="backend-tests",
                    excerpt="ModuleNotFoundError: No module named 'jwt'",
                    categories=[CIFailureCategory.DEPENDENCY_FAILURE],
                )
            ]

    service = CIInvestigationService(actions=DependencyActions(), workspace=FakeWorkspace(), changes=FakeChanges())
    evidence = FakeEvidence()
    service.evidence = evidence

    context = await service.investigate_actions_run(
        user_id="user-a",
        repository_id="owner/repo",
        run_id=842,
        session={"_id": "session-a"},
        graph_run_id="run-a",
        current_head_sha="failed-sha",
        repo_path=Path("/fixture"),
    )

    assert "backend/requirements.txt" in context.relevant_paths
    assert context.relevant_paths[0] == "backend/requirements.txt"
    changed_sources = evidence.calls[-1]["sources"]
    assert any(source["source"] == "backend/requirements.txt" for source in changed_sources)


@pytest.mark.asyncio
async def test_ci_service_continues_when_logs_are_not_permitted():
    class NoLogsActions(FakeActions):
        async def get_job_logs(self, **_kwargs):
            raise PermissionError("forbidden")

    service = CIInvestigationService(actions=NoLogsActions(), workspace=FakeWorkspace(), changes=FakeChanges())
    service.evidence = FakeEvidence()

    context = await service.investigate_actions_run(
        user_id="user-a",
        repository_id="owner/repo",
        run_id=842,
        session={"_id": "session-a"},
        graph_run_id="run-a",
        current_head_sha="current-sha",
        repo_path=Path("/fixture"),
    )

    assert context.incomplete is True
    assert context.evidence_ids == []
    assert any("did not permit access" in item for item in context.limitations)


@pytest.mark.asyncio
async def test_ci_service_persists_bounded_comparable_run_history():
    origin = datetime(2026, 10, 1, tzinfo=UTC)

    class HistoricalActions(FakeActions):
        async def get_workflow_run(self, **_kwargs):
            return WorkflowRunSummary(
                id=842,
                repository_id="owner/repo",
                workflow_id=9,
                workflow_name="Frontend CI",
                workflow_path=".github/workflows/ci.yml",
                branch="main",
                head_sha="failed-sha",
                conclusion="failure",
                created_at=origin + timedelta(minutes=10),
            )

        async def list_workflow_runs(self, **_kwargs):
            return [
                WorkflowRunSummary(
                    id=840,
                    repository_id="owner/repo",
                    workflow_id=9,
                    workflow_name="Frontend CI",
                    workflow_path=".github/workflows/ci.yml",
                    branch="main",
                    head_sha="prior-sha",
                    conclusion="success",
                    created_at=origin,
                ),
                await self.get_workflow_run(),
            ]

    service = CIInvestigationService(actions=HistoricalActions(), workspace=FakeWorkspace(), changes=FakeChanges())
    evidence = FakeEvidence()
    service.evidence = evidence

    context = await service.investigate_actions_run(
        user_id="user-a",
        repository_id="owner/repo",
        run_id=842,
        session={"_id": "session-a"},
        graph_run_id="run-a",
        current_head_sha="failed-sha",
        repo_path=Path("/fixture"),
    )

    assert context.history and context.history.assessment == "failure_after_prior_success"
    assert context.history_evidence_ids
    history_call = next(call for call in evidence.calls if call["sources"][0]["kind"] == "tool_result")
    assert "not proof of causation" in history_call["sources"][0]["excerpt"]


@pytest.mark.asyncio
async def test_ci_service_marks_unknown_workflow_path_incomplete():
    class UnknownWorkflowActions(FakeActions):
        async def resolve_workflow_path(self, **_kwargs):
            return None

    service = CIInvestigationService(actions=UnknownWorkflowActions(), workspace=FakeWorkspace(), changes=FakeChanges())
    service.evidence = FakeEvidence()
    context = await service.investigate_actions_run(
        user_id="user-a",
        repository_id="owner/repo",
        run_id=842,
        session={"_id": "session-a"},
        graph_run_id="run-a",
        current_head_sha="current-sha",
        repo_path=Path("/fixture"),
    )

    assert context.incomplete is True
    assert any("Unable to identify the workflow" in item for item in context.limitations)


def test_ci_log_path_hints_use_repository_path_policy(tmp_path: Path):
    (tmp_path / "backend").mkdir()
    (tmp_path / "backend" / "auth.py").write_text("pass\n", encoding="utf-8")

    hints = _extract_safe_path_hints(
        "ERROR backend/auth.py:42\nERROR ../../etc/passwd\nERROR /root/.ssh/id_rsa\nERROR .git/config",
        tmp_path,
    )

    assert hints == ["backend/auth.py"]


def test_workflow_history_records_prior_success_without_claiming_causation():
    origin = datetime(2026, 10, 1, tzinfo=UTC)
    success = WorkflowRunSummary(
        id=840,
        repository_id="owner/repo",
        workflow_id=9,
        workflow_name="CI",
        branch="main",
        head_sha="before-sha",
        conclusion="success",
        created_at=origin,
    )
    failure = WorkflowRunSummary(
        id=842,
        repository_id="owner/repo",
        workflow_id=9,
        workflow_name="CI",
        branch="main",
        head_sha="failed-sha",
        conclusion="failure",
        created_at=origin + timedelta(minutes=10),
    )

    history = compare_workflow_history(failed_run=failure, runs=[failure, success])

    assert history.assessment == "failure_after_prior_success"
    assert history.last_successful_run_id == 840
    assert history.last_successful_head_sha == "before-sha"
    assert history.first_observed_failure_run_id == 842


def test_workflow_history_marks_mixed_same_sha_outcomes_as_signal_not_flakiness():
    origin = datetime(2026, 10, 1, tzinfo=UTC)
    runs = [
        WorkflowRunSummary(
            id=840 + index,
            repository_id="owner/repo",
            workflow_name="CI",
            branch="main",
            head_sha="same-sha",
            conclusion=conclusion,
            created_at=origin + timedelta(minutes=index),
        )
        for index, conclusion in enumerate(["failure", "success", "failure"])
    ]

    history = compare_workflow_history(failed_run=runs[-1], runs=runs)

    assert history.assessment == "mixed_outcomes_same_sha"
    assert history.same_sha_failure_count == 2
    assert history.same_sha_success_count == 1


def test_workflow_version_comparison_is_explicitly_non_causal() -> None:
    changed = compare_workflow_versions(
        failed_workflow="jobs: { test: { runs-on: ubuntu-latest } }\n",
        prior_successful_workflow="jobs: { test: { runs-on: ubuntu-22.04 } }\n",
    )
    unchanged = compare_workflow_versions(
        failed_workflow="jobs: { test: { runs-on: ubuntu-latest } }\n",
        prior_successful_workflow="jobs: { test: { runs-on: ubuntu-latest } }\n",
    )

    assert changed["workflow_changed_since_last_success"] is True
    assert "not proof of cause" in str(changed["workflow_comparison_note"])
    assert unchanged["workflow_changed_since_last_success"] is False


def test_runner_and_dependency_comparisons_are_bounded_correlation_only() -> None:
    workflow_comparison = compare_workflow_versions(
        failed_workflow="jobs:\n  test:\n    runs-on: ubuntu-latest\n",
        prior_successful_workflow="jobs:\n  test:\n    runs-on: ubuntu-22.04\n",
    )
    assert workflow_comparison["declared_runner_changed_since_last_success"] is True
    assert "not proof" in str(workflow_comparison["runner_comparison_note"])

    class DependencyWorkspace(FakeWorkspace):
        def read_file_at_ref(self, _repo_path: Path, path: str, ref: str):
            versions = {
                ("backend/requirements.txt", "failed"): "fastapi==1.0\nhttpx==0.28\n",
                ("backend/requirements.txt", "prior"): "fastapi==1.0\n",
            }
            return versions.get((path, ref))

    comparison, prior_sources = _compare_dependency_manifests(
        workspace=DependencyWorkspace(),
        repo_path=Path("/fixture"),
        failed_sha="failed",
        prior_success_sha="prior",
        surface="python",
    )
    assert comparison["dependency_files_changed_since_last_success"] is True
    assert "not proof" in str(comparison["dependency_comparison_note"])
    assert [source["source"] for source in prior_sources] == ["backend/requirements.txt"]


@pytest.mark.asyncio
@pytest.mark.parametrize("applicability", ["historical_fixed", "historical_needs_verification"])
async def test_historical_ci_applicability_blocks_delivery_plan(applicability: str):
    result = await AgentGraph()._generate_delivery({"ci_context": {"applicability": applicability}, "timeline": []})

    assert result["action"]["name"] == "answer_with_rag"
    assert result["action"]["risk"] == "safe"
    assert "delivery_plan" not in result
    assert "approval_id" not in result


@pytest.mark.asyncio
async def test_unscoped_ci_editor_target_cannot_fall_back_to_another_patch_file():
    result = await AgentGraph()._generate_delivery(
        {
            "patch_target_path": "backend/not-evidenced.py",
            "evidence": [],
            "repository_map": {},
            "timeline": [],
        }
    )

    assert result["action"]["risk"] == "safe"
    assert "selected CI file" in result["action"]["summary"]
    assert "delivery_plan" not in result


def test_tracked_manifest_uses_exact_git_tree_not_working_directory(tmp_path):
    import subprocess

    from app.services.workspace_service import WorkspaceService

    def git(*args):
        return subprocess.check_output(["git", *args], cwd=tmp_path, text=True).strip()

    git("init", "-q")
    git("config", "user.name", "Fixture")
    git("config", "user.email", "fixture@example.invalid")
    (tmp_path / "client").mkdir()
    manifest = tmp_path / "client" / "package.json"
    manifest.write_text('{"name":"fixture"}')
    git("add", "client/package.json")
    git("commit", "-qm", "initial fixture")
    head = git("rev-parse", "HEAD")
    # Uncommitted modifications must not change pinned tree observations.
    manifest.unlink()
    (tmp_path / "server").mkdir()
    (tmp_path / "server" / "package.json").write_text("{}")
    workspace = WorkspaceService()
    assert workspace.tracked_file_at_ref(tmp_path, "client/package.json", head) is True
    assert workspace.tracked_file_at_ref(tmp_path, "server/package.json", head) is False
    assert workspace.tracked_file_at_ref(tmp_path, "client/package.json", "f" * 40) is None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "context",
    [
        {"incomplete": True},
        {"run_id": 842, "applicability": "unknown_custom"},
        {"run_id": 842, "applicability": "current", "head_sha": "a", "current_head_sha": "a"},
    ],
)
async def test_ci_delivery_abstains_without_authoritative_current_evidence(context):
    result = await AgentGraph()._generate_delivery({"ci_context": context, "timeline": []})
    assert result["action"]["risk"] == "safe"
    assert "delivery_plan" not in result


@pytest.mark.asyncio
async def test_ci_delivery_rejects_unbound_internal_evidence_ids():
    context = {
        "run_id": 842,
        "applicability": "current",
        "head_sha": "a",
        "current_head_sha": "a",
        "failed_jobs": [{"id": 17}],
        "evidence_ids": ["fake"],
        "workflow_evidence_ids": ["fake"],
    }
    result = await AgentGraph()._generate_delivery({"ci_context": context, "timeline": [], "evidence": []})
    assert result["action"]["risk"] == "safe"
    assert "delivery_plan" not in result


@pytest.mark.asyncio
@pytest.mark.parametrize(("wrong_owner", "remote_stale"), [(False, False), (True, False), (False, True)])
async def test_ci_delivery_only_selects_candidates_for_matching_evidence(monkeypatch, wrong_owner, remote_stale):
    graph = AgentGraph()
    calls = []

    async def current_head(*_args):
        return None if remote_stale else "a"

    monkeypatch.setattr(graph.workspace, "verified_ci_head", current_head)
    monkeypatch.setattr(graph.patch_engine, "candidate_files", lambda *_: calls.append("selected") or [])
    identity = {"userId": "owner", "sessionId": "session", "runId": "graph", "repositoryId": "owner/repo"}
    context = {
        "run_id": 842,
        "applicability": "current",
        "head_sha": "a",
        "current_head_sha": "a",
        "failed_jobs": [{"id": 17}],
        "evidence_ids": ["log"],
        "workflow_evidence_ids": ["wf"],
        "workflow_path": ".github/workflows/ci.yml",
    }
    logs = {
        **identity,
        "id": "log",
        "sourceType": "ci_log",
        "excerpt": "npm ENOENT synthetic",
        "commitSha": "a",
        "metadata": {"workflow_run_id": 842, "job_id": 17, "head_sha": "a"},
    }
    if wrong_owner:
        logs["userId"] = "foreign"
    workflow = {
        **identity,
        "id": "wf",
        "sourceType": "repo_file",
        "commitSha": "a",
        "path": context["workflow_path"],
        "metadata": {"workflow_run_id": 842, "head_sha": "a", "state": "failed_run"},
    }
    state = {
        "user_id": "owner",
        "session_id": "session",
        "run_id": "graph",
        "repo_url": "owner/repo",
        "ci_context": context,
        "ci_run_id": 842,
        "current_head_sha": "a",
        "failed_run_sha": "a",
        "ci_evidence_ids": ["log", "wf"],
        "repo_path": "/fixture",
        "timeline": [],
        "evidence": [logs, workflow],
    }
    await graph._generate_delivery(state)
    assert calls == ([] if wrong_owner or remote_stale else ["selected"])
