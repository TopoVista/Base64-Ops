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
        "    steps:\n      - uses: actions/checkout@v4\n"
        "      - uses: actions/setup-node@v4\n        with:\n          node-version: 22\n"
        f"      - run: |\n          cd {directory}\n          npm ci\n"
        f"      - run: |\n          cd {directory}\n          {command}\n" + extra
    ).encode()
    (root / SOURCE).write_bytes(source)
    (root / directory / "package.json").write_text(
        json.dumps({"name": "fixture", "version": "1.0.0", "scripts": {"build": "vite build"}})
    )
    (root / directory / "package-lock.json").write_text(
        json.dumps(
            {
                "name": "fixture",
                "version": "1.0.0",
                "lockfileVersion": 3,
                "packages": {"": {"name": "fixture", "version": "1.0.0"}},
            }
        )
    )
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
        compile_source(a, sha_a, hash_a, owner="b", session="s-b", evidence_owner="a", evidence_session="s-a")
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
    assert compile_source(root, sha, digest)["proposed_content_sha256"] == original["proposed_content_sha256"]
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


@pytest.mark.parametrize(
    "change",
    [
        lambda s: s.replace("      - uses: actions/checkout@v4\n", ""),
        lambda s: s.replace(
            "      - uses: actions/checkout@v4\n",
            "      - uses: actions/checkout@v4\n        with:\n          ref: main\n",
        ),
        lambda s: s.replace(
            "      - uses: actions/checkout@v4\n", "      - run: npm test\n      - uses: actions/checkout@v4\n"
        ),
        lambda s: s.replace("          npm ci\n", "          npm ci\n      - run: npm run generate\n"),
        lambda s: s.replace("      - uses: actions/checkout@v4\n", "").replace(
            "          node-version: 22\n", "          node-version: 22\n      - uses: actions/checkout@v4\n"
        ),
        lambda s: s.replace("      - run: |\n", "      - if: success()\n        run: |\n", 1),
        lambda s: s.replace("      - run: |\n", "      - env:\n          X: y\n        run: |\n", 1),
        lambda s: s + "      - run: npm audit\n",
    ],
)
def test_unknown_prerequisites_and_sequence_abstain(tmp_path, change):
    root = tmp_path / "repo"
    fixture(root)
    source = change((root / SOURCE).read_text()).encode()
    (root / SOURCE).write_bytes(source)
    git(root, "add", ".")
    git(root, "commit", "-qm", "unsupported sequence")
    with pytest.raises(CandidateWorkflowUnavailable, match="lacks one exact"):
        compile_source(root, git(root, "rev-parse", "HEAD"), hashlib.sha256(source).hexdigest())


@pytest.mark.parametrize(
    "lock",
    [
        {"lockfileVersion": 3},
        {"name": "fixture", "version": "1.0.0", "lockfileVersion": 3, "packages": {}},
        {
            "name": "fixture",
            "version": "1.0.0",
            "lockfileVersion": 3,
            "packages": {"": {"name": "different", "version": "1.0.0"}},
        },
        {
            "name": "fixture",
            "version": "1.0.0",
            "lockfileVersion": 3,
            "packages": {"": {"name": "fixture", "version": "1.0.0", "dependencies": {"other": "^1.0.0"}}},
        },
    ],
)
def test_invalid_lock_root_abstains(tmp_path, lock):
    root = tmp_path / "repo"
    _, digest = fixture(root)
    (root / "web/package-lock.json").write_text(json.dumps(lock))
    git(root, "add", ".")
    git(root, "commit", "-qm", "bad lock")
    with pytest.raises(CandidateWorkflowUnavailable, match="manifest or lockfile"):
        compile_source(root, git(root, "rev-parse", "HEAD"), digest)


@pytest.mark.parametrize("race", ["head", "target"])
def test_recheck_return_boundary(tmp_path, monkeypatch, race):
    import app.services.candidate_workflow_proposal as module

    root = tmp_path / "repo"
    sha, digest = fixture(root)
    original = module._validate_manifest_lock

    def change_after_validation(manifest, lock):
        original(manifest, lock)
        if race == "head":
            git(root, "commit", "--allow-empty", "-qm", "concurrent update")
        else:
            (root / TARGET).write_text("concurrent target")

    monkeypatch.setattr(module, "_validate_manifest_lock", change_after_validation)
    with pytest.raises(CandidateWorkflowUnavailable, match="revision changed|already exists"):
        compile_source(root, sha, digest)
    if race == "target":
        assert (root / TARGET).read_text() == "concurrent target"


def test_nested_workflow_not_discoverable(tmp_path):
    import app.services.candidate_workflow_proposal as module

    root = tmp_path / "repo"
    sha, digest = fixture(root)
    nested = ".github/workflows/nested/build.yml"
    with pytest.raises(CandidateWorkflowUnavailable, match="Select a tracked"):
        module.compile_node_verification(
            repo_path=root,
            owner_id="a",
            session_id="s-a",
            repository_id="repo",
            base_sha=sha,
            workflow_path=nested,
            job_id="build",
            expected_workflow_sha256=digest,
            evidence=[
                {
                    "id": "e",
                    "userId": "a",
                    "sessionId": "s-a",
                    "repositoryId": "repo",
                    "commitSha": sha,
                    "path": nested,
                    "sourceType": "repo_file",
                    "metadata": {"state": "current"},
                }
            ],
        )


def test_replacement_commit_cannot_substitute_pinned_tree(tmp_path):
    root = tmp_path / "repo"
    sha, digest = fixture(root)
    original = compile_source(root, sha, digest)
    (root / SOURCE).write_text((root / SOURCE).read_text().replace("node-version: 22", "node-version: 20"))
    git(root, "add", ".")
    git(root, "commit", "-qm", "replacement")
    replacement = git(root, "rev-parse", "HEAD")
    git(root, "reset", "--hard", sha)
    git(root, "replace", sha, replacement)
    # Ordinary git sees substituted bytes; guarded compiler sees original.
    assert "node-version: 20" in git(root, "show", f"{sha}:{SOURCE}")
    assert compile_source(root, sha, digest)["proposed_content_sha256"] == original["proposed_content_sha256"]


def test_inherited_git_scope_ignored(tmp_path, monkeypatch):
    root, other = tmp_path / "repo", tmp_path / "other"
    sha, digest = fixture(root)
    fixture(other, directory="elsewhere")
    monkeypatch.setenv("GIT_DIR", str(other / ".git"))
    monkeypatch.setenv("GIT_WORK_TREE", str(other))
    monkeypatch.setenv("GIT_OBJECT_DIRECTORY", str(other / ".git/objects"))
    monkeypatch.setenv("GIT_CONFIG_COUNT", "1")
    monkeypatch.setenv("GIT_CONFIG_KEY_0", "core.bare")
    monkeypatch.setenv("GIT_CONFIG_VALUE_0", "true")
    assert compile_source(root, sha, digest)["base_sha"] == sha


def test_missing_object_fails_closed_without_lazy_fetch(tmp_path):
    root = tmp_path / "repo"
    sha, digest = fixture(root)
    oid = git(root, "rev-parse", f"{sha}:{SOURCE}")
    loose = root / ".git/objects" / oid[:2] / oid[2:]
    assert loose.is_file()
    remote = tmp_path / "synthetic-remote"
    git(root, "clone", "--no-hardlinks", "--bare", str(root), str(remote))
    assert git(remote, "cat-file", "-t", oid) == "blob"
    loose.unlink()
    # A real local synthetic promisor has the missing blob; fetching must remain disabled.
    git(root, "config", "remote.origin.url", str(remote))
    git(root, "config", "remote.origin.promisor", "true")
    git(root, "config", "remote.origin.partialclonefilter", "blob:none")
    with pytest.raises(CandidateWorkflowUnavailable, match="immutable Git evidence"):
        compile_source(root, sha, digest)
    assert not loose.exists()
