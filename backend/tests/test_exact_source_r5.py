import hashlib
import subprocess

import pytest
from fastapi import HTTPException

from app.execution.policy import ExecutionPolicy, ExecutionPolicyError
from app.schemas.patch import FileEditIntent, PatchProposal
from app.services import delivery_service
from app.services.delivery_service import DeliveryService, content_hash
from app.services.exact_source import line_convention
from app.services.patch_engine import PatchEngine, PatchSafetyError
from app.services.workspace_service import WorkspaceService


def git(root, *args, input=None):
    return subprocess.run(["git", *args], cwd=root, input=input, check=True, capture_output=True).stdout


def setup_repo(root):
    git(root, "init", "-q")
    git(root, "config", "user.name", "Synthetic Test")
    git(root, "config", "user.email", "test@example.invalid")
    git(root, "config", "core.autocrlf", "false")


def plan_for(root, original, proposed):
    target = root / "fixture.py"
    target.write_bytes(original.encode())
    intent = FileEditIntent(
        path="fixture.py",
        operation="modify",
        reason="synthetic",
        evidence_ids=["evd"],
        expected_original_hash=content_hash(original),
        proposed_content=proposed,
    )
    proposal = PatchProposal(
        summary="Synthetic review", rationale="Compare source", evidence_ids=["evd"], edits=[intent]
    )
    return PatchEngine().build_delivery_plan(
        proposal=proposal,
        user_id="u",
        session_id="s",
        run_id="r",
        repository_id="https://github.com/owner/repo",
        base_branch="main",
        base_sha="a" * 40,
        repo_path=root,
        evidence=[{"id": "evd", "path": "fixture.py"}],
        repo_map={},
    )[0]


@pytest.mark.parametrize(
    "old,new",
    [
        ("a = 1\n", "a = 2\n"),
        ("a = 1\r\nb = 2\r\n", "a = 3\r\nb = 2\r\n"),
        ("a = 1", "a = 2"),
        ("# utf8 \ufeff \u2028\r\na = 1", "# utf8 \ufeff \u2028\r\na = 2"),
        ("a = 1\r\n", "a = 1"),
    ],
)
def test_exact_engine_hash_diff_and_git_apply(tmp_path, old, new):
    setup_repo(tmp_path)
    plan = plan_for(tmp_path, old, new)
    change = plan.files[0]
    assert change.original_hash == hashlib.sha256(old.encode()).hexdigest()
    assert change.proposed_hash == hashlib.sha256(new.encode()).hexdigest()
    assert change.proposed_content == new
    assert WorkspaceService().read_file(tmp_path, "fixture.py") == old
    assert PatchEngine._read_text(tmp_path / "fixture.py") == old
    git(tmp_path, "apply", "--check", "-", input=change.unified_diff.encode())
    git(tmp_path, "apply", "-", input=change.unified_diff.encode())
    assert (tmp_path / "fixture.py").read_bytes() == new.encode()
    WorkspaceService().write_file(tmp_path, "fixture.py", new)
    git(tmp_path, "add", "fixture.py")
    git(tmp_path, "commit", "-qm", "fixture")
    sha = git(tmp_path, "rev-parse", "HEAD").decode().strip()
    assert WorkspaceService().read_file_at_ref(tmp_path, "fixture.py", sha) == new


@pytest.mark.parametrize(
    "old,new",
    [
        ("a=1\r\nb=2\n", "a=3\r\nb=2\n"),
        ("a=1\rb=2", "a=2\rb=2"),
        ("a=1\r\n", "a=2\n"),
        ("a=1\n", "a=2\r\n"),
        ("a=1\n", "a=2\x00\n"),
    ],
)
def test_mixed_changed_binary_unsupported_edits_fail_closed(tmp_path, old, new):
    with pytest.raises(PatchSafetyError):
        plan_for(tmp_path, old, new)
    assert (tmp_path / "fixture.py").read_bytes() == old.encode()


def test_invalid_encoding_rejected_and_mixed_read_retains_exact_bytes(tmp_path):
    f = tmp_path / "fixture.py"
    f.write_bytes(b"abc\xff")
    with pytest.raises(HTTPException) as err:
        WorkspaceService().read_file(tmp_path, "fixture.py")
    assert err.value.status_code == 415
    with pytest.raises(PatchSafetyError):
        PatchEngine._read_text(f)
    f.write_bytes(b"a\r\nb\n")
    assert WorkspaceService().read_file(tmp_path, "fixture.py") == "a\r\nb\n"
    assert line_convention(WorkspaceService().read_file(tmp_path, "fixture.py")) == "mixed"


def test_validator_rejects_newline_only_change(tmp_path):
    f = tmp_path / "fixture.py"
    f.write_bytes(b"a\r\n")
    before = ExecutionPolicy.snapshot_workspace(tmp_path)
    expected = {"fixture.py": hashlib.sha256(b"a\r\n").hexdigest()}
    ExecutionPolicy.verify_workspace_integrity(tmp_path, expected, before)
    f.write_bytes(b"a\n")
    with pytest.raises(ExecutionPolicyError):
        ExecutionPolicy.verify_workspace_integrity(tmp_path, expected, before)


@pytest.mark.asyncio
@pytest.mark.parametrize("normalize_commit,tampered_diff", [(False, False), (True, False), (False, True)])
async def test_actual_local_commit_byte_gate_never_pushes_changed_blob(
    tmp_path, monkeypatch, normalize_commit, tampered_diff
):
    setup_repo(tmp_path)
    old = "a = 1\r\n"
    new = "a = 2\r\n"
    plan = plan_for(tmp_path, old, new)
    git(tmp_path, "add", "fixture.py")
    git(tmp_path, "commit", "-qm", "baseline")
    base = git(tmp_path, "rev-parse", "HEAD").decode().strip()
    if normalize_commit:
        (tmp_path / ".gitattributes").write_bytes(b"fixture.py text eol=lf\n")
        git(tmp_path, "add", ".gitattributes")
        git(tmp_path, "commit", "-qm", "fixture configuration")
        base = git(tmp_path, "rev-parse", "HEAD").decode().strip()
    plan.base_sha = base
    plan.validation_steps = []
    approval = {"id": "approval", "user_id": "u", "delivery_plan_id": plan.id, "status": "approved"}
    persisted = plan.model_dump()
    persisted["files"][0]["proposed_content"] = new
    if tampered_diff:
        persisted["files"][0]["unified_diff"] = ""

    class Collection:
        def __init__(self, value=None):
            self.value = value

        async def find_one(self, *a, **kw):
            return self.value

        async def find_one_and_update(self, *a, **kw):
            return self.value

        async def insert_one(self, *a, **kw):
            pass

        async def update_one(self, *a, **kw):
            pass

    class DB:
        approvals = Collection(approval)
        delivery_plans = Collection(persisted)
        delivery_results = Collection()

    monkeypatch.setattr(delivery_service, "get_db", lambda: DB())
    monkeypatch.setattr(delivery_service, "require_patch_delivery", lambda: None)

    async def auth(*a, **kw):
        pass

    monkeypatch.setattr(delivery_service.PolicyAuthorityService, "assert_execution_authorized", auth)

    async def receipt(*a, **kw):
        return {"id": "receipt", "manifestHash": "hash"}

    monkeypatch.setattr(delivery_service.AssuranceLedgerService, "record_delivery_receipt", receipt)
    service = DeliveryService()
    monkeypatch.setattr(service, "validate_binding", lambda *_: None)
    monkeypatch.setattr(service, "validate_plan", lambda *_: [])
    pushes = []

    class LocalWorkspace(WorkspaceService):
        async def verified_ci_head(self, *_a):
            return base

        async def remote_branch_head(self, *_a):
            return base

        async def ensure_branch(self, *_a):
            return {"success": True}

        def push_branch(self, *_a):
            pushes.append(True)
            return {"success": False, "output": "synthetic stop before actual network"}

    service.workspace = LocalWorkspace()
    result = await service.execute(user_id="u", approval_id="approval", repo_path=tmp_path, repo_url=plan.repository_id)
    sha = git(tmp_path, "rev-parse", "HEAD").decode().strip()
    observed = service.workspace.read_file_at_ref(tmp_path, "fixture.py", sha)
    if tampered_diff:
        assert sha == base
        assert observed == old
        assert (tmp_path / "fixture.py").read_bytes() == old.encode()
        assert not pushes
        assert result["result"]["failure_stage"] == "patch"
    elif normalize_commit:
        assert observed == "a = 2\n"
        assert not pushes
        assert result["result"]["failure_stage"] == "commit"
    else:
        assert observed == new
        assert pushes == [True]  # test double only; no external action
        assert result["result"]["failure_stage"] == "push"


@pytest.mark.asyncio
async def test_browser_source_entrypoint_exact_hash_and_mixed_readonly(tmp_path, monkeypatch):
    from app.schemas.session import CodeEditProposalRequest
    from app.services import session_service

    class DB:
        class Sessions:
            async def find_one(self, query):
                assert query == {"userId": "u", "slugId": "s"}
                return {"_id": "s", "repoUrl": "https://github.com/owner/repo", "defaultBranch": "main"}

        sessions = Sessions()

    class LocalWorkspace(WorkspaceService):
        async def ensure_workspace(self, *_args):
            return tmp_path, "fixture"

        def head_commit(self, *_args):
            return "a" * 40

    monkeypatch.setattr(session_service, "get_db", lambda: DB())
    monkeypatch.setattr(session_service, "WorkspaceService", LocalWorkspace)
    f = tmp_path / "fixture.py"
    raw = b"a = 1\r\nb = 2\r\n"
    f.write_bytes(raw)
    result = await session_service.read_session_code_file("u", "s", "fixture.py")
    assert result["content"].encode() == raw
    assert result["contentHash"] == hashlib.sha256(raw).hexdigest()
    assert result["editable"] and result["lineEndings"] == "CRLF"
    changed = CodeEditProposalRequest(
        path="fixture.py", expectedOriginalHash=result["contentHash"], proposedContent="a = 3\nb = 2\n"
    )
    with pytest.raises(HTTPException) as err:
        await session_service.propose_code_edit("u", "s", changed)
    assert err.value.status_code == 422
    mixed = b"a = 1\r\nb = 2\n"
    f.write_bytes(mixed)
    result = await session_service.read_session_code_file("u", "s", "fixture.py")
    assert result["content"].encode() == mixed
    assert not result["editable"] and result["lineEndings"] == "mixed"
    assert f.read_bytes() == mixed
