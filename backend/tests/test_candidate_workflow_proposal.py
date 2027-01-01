"""Synthetic static proposal compiler tests; no provider or workflow execution."""

import hashlib
import json
import subprocess
from pathlib import Path

import pytest
import yaml

from app.services.candidate_workflow_proposal import (
    TARGET,
    CandidateWorkflowUnavailable,
    compile_node_verification,
)

SOURCE = ".github/workflows/build.yml"


def git(root: Path, *args: str) -> str:
    return subprocess.check_output(["git", "-C", str(root), *args], text=True).strip()


def fixture(root: Path, *, command: str = "npm run build", extra: str = "", directory: str = "web"):
    root.mkdir()
    (root / ".github/workflows").mkdir(parents=True)
    (root / directory).mkdir()
    source = (
        "name: Node CI\non: [pull_request]\njobs:\n  build:\n    runs-on: ubuntu-latest\n"
        "    steps:\n      - uses: actions/setup-node@v4\n        with:\n          node-version: 22\n"
        f"      - run: |\n          cd {directory}\n          npm ci\n"
        f"      - run: |\n          cd {directory}\n          {command}\n" + extra
    ).encode()
    (root / SOURCE).write_bytes(source)
    (root / directory / "package.json").write_text(json.dumps({"scripts": {"build": "vite build"}}))
    (root / directory / "package-lock.json").write_text(json.dumps({"lockfileVersion": 3}))
    git(root, "init", "-q")
    git(root, "config", "user.name", "Synthetic")
    git(root, "config", "user.email", "synthetic@example.test")
    git(root, "add", ".")
    git(root, "commit", "-qm", "fixture")
    sha = git(root, "rev-parse", "HEAD")
    digest = hashlib.sha256(source).hexdigest()
    return sha, digest


def compile_source(
    root,
    sha,
    digest,
    *,
    owner="a",
    session="s-a",
    evidence_owner=None,
    evidence_session=None,
    repository="https://github.com/example/synthetic.git",
):
    return compile_node_verification(
        repo_path=root,
        owner_id=owner,
        session_id=session,
        repository_id=repository,
        base_sha=sha,
        workflow_path=SOURCE,
        job_id="build",
        expected_workflow_sha256=digest,
        evidence=[
            {
                "id": "synthetic-evidence",
                "userId": evidence_owner or owner,
                "sessionId": evidence_session or session,
                "repositoryId": repository,
                "commitSha": sha,
                "path": SOURCE,
                "sourceType": "repo_file",
                "metadata": {"state": "current"},
            }
        ],
    )


def test_node_workflow_proposal_is_exact_bounded_no_write(tmp_path):
    root = tmp_path / "repo"
    sha, digest = fixture(root)
    result = compile_source(root, sha, digest)
    assert result["status"] == "proposed_not_executed"
    assert result["base_sha"] == sha and result["owner_id"] == "a"
    edit = result["proposal"]["edits"][0]
    assert edit["operation"] == "create" and edit["path"] == TARGET
    content = edit["proposed_content"]
    parsed = yaml.load(content, Loader=yaml.BaseLoader)
    assert set(parsed["on"]) == {"workflow_dispatch"}
    assert parsed["permissions"] == {"contents": "read"}
    job = parsed["jobs"]["verify-node-build"]
    assert job["timeout-minutes"] == "15"
    assert job["steps"][0]["with"] == {"persist-credentials": "false"}
    assert job["steps"][1]["with"] == {"node-version": "22"}
    assert [s["run"] for s in job["steps"] if "run" in s] == ["npm ci", "npm run build"]
    assert all(s["working-directory"] == "web" for s in job["steps"] if "run" in s)
    assert "secrets" not in content and "pull_request_target" not in content
    assert result["source_receipts"][0]["sha256"] == digest
    assert result["proposed_content_sha256"] == hashlib.sha256(content.encode()).hexdigest()
    assert result["unified_diff"].startswith("--- /dev/null\n+++ b/" + TARGET)
    assert not (root / TARGET).exists()
    assert not git(root, "status", "--porcelain")


def test_owner_session_scope_and_stale_source_fail_closed(tmp_path):
    a, b = tmp_path / "a", tmp_path / "b"
    sha_a, hash_a = fixture(a)
    sha_b, hash_b = fixture(b, directory="other")
    with pytest.raises(CandidateWorkflowUnavailable, match="owner-scoped"):
        compile_source(
            a, sha_a, hash_a, owner="b", session="s-b", evidence_owner="a", evidence_session="s-a"
        )
    with pytest.raises(CandidateWorkflowUnavailable, match="revision changed"):
        compile_source(b, sha_a, hash_a, owner="b", session="s-b")
    with pytest.raises(CandidateWorkflowUnavailable, match="source hash changed"):
        compile_source(b, sha_b, hash_a, owner="b", session="s-b")
    result = compile_source(b, sha_b, hash_b, owner="b", session="s-b")
    assert 'working-directory: "other"' in result["proposal"]["edits"][0]["proposed_content"]
    assert result["owner_id"] == "b"


@pytest.mark.parametrize(
    "command",
    ["npm run deploy", "npm run build && curl example.test", "npm run build -- --unknown"],
)
def test_unknown_commands_are_not_translated_or_executed(tmp_path, command):
    root = tmp_path / "repo"
    sha, digest = fixture(root, command=command)
    with pytest.raises(CandidateWorkflowUnavailable, match="lacks one exact"):
        compile_source(root, sha, digest)
    assert not (root / TARGET).exists()


def test_worktree_edit_does_not_change_pinned_source_and_existing_target_refused(tmp_path):
    root = tmp_path / "repo"
    sha, digest = fixture(root)
    original = compile_source(root, sha, digest)
    (root / SOURCE).write_text("not the committed workflow")
    assert (
        compile_source(root, sha, digest)["proposed_content_sha256"]
        == original["proposed_content_sha256"]
    )
    (root / TARGET).write_text("existing unrelated local workflow")
    with pytest.raises(CandidateWorkflowUnavailable, match="already exists"):
        compile_source(root, sha, digest)
    assert (root / TARGET).read_text() == "existing unrelated local workflow"


def test_alias_and_missing_lockfile_abstain(tmp_path):
    root = tmp_path / "repo"
    sha, digest = fixture(root, extra="      - run: &unsupported npm test\n")
    with pytest.raises(CandidateWorkflowUnavailable, match="aliases"):
        compile_source(root, sha, digest)
    clean = tmp_path / "clean"
    sha, digest = fixture(clean)
    git(clean, "rm", "web/package-lock.json")
    git(clean, "commit", "-qm", "remove lock")
    sha = git(clean, "rev-parse", "HEAD")
    with pytest.raises(CandidateWorkflowUnavailable, match="not in the pinned revision"):
        compile_source(clean, sha, digest)


def test_generated_yaml_is_real_high_risk_create_plan_without_delivery(tmp_path):
    from app.schemas.patch import PatchProposal
    from app.services.patch_engine import PatchEngine

    root = tmp_path / "repo"
    sha, digest = fixture(root)
    result = compile_source(root, sha, digest)
    typed = PatchProposal.model_validate(result["proposal"])
    plan, _ = PatchEngine().build_delivery_plan(
        proposal=typed,
        user_id="a",
        session_id="s-a",
        run_id="synthetic",
        repository_id="https://github.com/example/synthetic.git",
        base_branch="main",
        base_sha=sha,
        repo_path=root,
        evidence=[{"id": "synthetic-evidence", "path": SOURCE}],
        repo_map={"ci": [SOURCE]},
    )
    assert plan.base_sha == sha and plan.risk_level == "high"
    assert len(plan.files) == 1 and plan.files[0].change_type == "create"
    assert plan.files[0].proposed_hash == result["proposed_content_sha256"]
    assert not (root / TARGET).exists()
    assert not git(root, "status", "--porcelain")
