"""Offline admission proof for exact, nonempty Git text changes."""

from pathlib import Path

import pytest
from test_exact_source_r5 import git, setup_repo

from app.schemas.patch import FileEditIntent, PatchProposal
from app.services.delivery_service import content_hash
from app.services.patch_engine import PatchEngine, PatchSafetyError


def plan(root: Path, intent: FileEditIntent, evidence_path="fixture.py"):
    proposal = PatchProposal(
        summary="Fixture", rationale="Explicit source review", evidence_ids=["evd"], edits=[intent]
    )
    return PatchEngine().build_delivery_plan(
        proposal=proposal,
        user_id="u",
        session_id="s",
        run_id="r",
        repository_id="repo",
        base_branch="main",
        base_sha="a" * 40,
        repo_path=root,
        evidence=[{"id": "evd", "path": evidence_path}],
        repo_map={},
    )[0]


@pytest.mark.parametrize(
    "operation,exists,old,new,expected,match",
    [
        ("create", False, "", "", None, "No reviewable text diff"),
        ("delete", True, "", None, content_hash(""), "Empty-file deletion"),
        ("delete", True, "newer\n", None, content_hash("older\n"), "source file changed"),
        ("delete", True, "a\n", None, None, "requires the exact expected"),
        ("create", True, "existing\n", "replacement\n", None, "Creation target already exists"),
        ("modify", True, "a\n", "a\n", content_hash("a\n"), "No reviewable text diff"),
        ("create", False, "", "a\n", content_hash(""), "requires an absent source"),
    ],
)
def test_invalid_operations_rejected_before_candidate_copy(
    tmp_path, monkeypatch, operation, exists, old, new, expected, match
):
    f = tmp_path / "fixture.py"
    if exists:
        f.write_bytes(old.encode())

    def forbidden(*_args, **_kwargs):
        pytest.fail("Rejected admission must not allocate a candidate tree")

    monkeypatch.setattr("app.services.patch_engine.tempfile.mkdtemp", forbidden)
    intent = FileEditIntent(
        path="fixture.py",
        operation=operation,
        reason="Synthetic",
        evidence_ids=["evd"],
        expected_original_hash=expected,
        proposed_content=new,
    )
    with pytest.raises(PatchSafetyError, match=match):
        plan(tmp_path, intent)
    assert f.exists() == exists
    if exists:
        assert f.read_bytes() == old.encode()


@pytest.mark.parametrize(
    "old,new",
    [
        ("", "a = 1\r\n"),
        ("", "a = 1"),
        ("a = 1\r\n", ""),
        ("a = 1", ""),
    ],
)
def test_valid_nonempty_create_and_delete_reviewed_diff_applies_exactly(tmp_path, old, new):
    setup_repo(tmp_path)
    f = tmp_path / "fixture.py"
    if old:
        f.write_bytes(old.encode())
        git(tmp_path, "add", "fixture.py")
    operation = "delete" if old else "create"
    intent = FileEditIntent(
        path="fixture.py",
        operation=operation,
        reason="Synthetic",
        evidence_ids=["evd"],
        expected_original_hash=content_hash(old) if old else None,
        proposed_content=new if new else None,
    )
    change = plan(tmp_path, intent).files[0]
    assert change.unified_diff
    assert change.original_hash == (content_hash(old) if old else None)
    assert change.proposed_hash == content_hash(new)
    git(tmp_path, "apply", "--check", "-", input=change.unified_diff.encode())
    git(tmp_path, "apply", "-", input=change.unified_diff.encode())
    if new:
        assert f.read_bytes() == new.encode()
    else:
        assert not f.exists()


def test_delete_requires_evidence_for_actual_path(tmp_path):
    (tmp_path / "fixture.py").write_bytes(b"a\n")
    intent = FileEditIntent(
        path="fixture.py",
        operation="delete",
        reason="Synthetic",
        evidence_ids=["evd"],
        expected_original_hash=content_hash("a\n"),
    )
    with pytest.raises(PatchSafetyError, match="outside the investigation candidate set"):
        plan(tmp_path, intent, evidence_path="different.py")


def test_duplicate_target_is_rejected_before_copy(tmp_path, monkeypatch):
    f = tmp_path / "fixture.py"
    f.write_bytes(b"a=1\n")
    first = FileEditIntent(
        path="fixture.py",
        operation="modify",
        reason="Synthetic",
        evidence_ids=["evd"],
        expected_original_hash=content_hash("a=1\n"),
        proposed_content="a=2\n",
    )
    second = first.model_copy(update={"proposed_content": "a=3\n"})
    proposal = PatchProposal(
        summary="Fixture", rationale="Explicit source review", evidence_ids=["evd"], edits=[first, second]
    )

    def forbidden(*_args, **_kwargs):
        pytest.fail("Duplicate target must not allocate a candidate tree")

    monkeypatch.setattr("app.services.patch_engine.tempfile.mkdtemp", forbidden)
    with pytest.raises(PatchSafetyError, match="Multiple edits"):
        PatchEngine().build_delivery_plan(
            proposal=proposal,
            user_id="u",
            session_id="s",
            run_id="r",
            repository_id="repo",
            base_branch="main",
            base_sha="a" * 40,
            repo_path=tmp_path,
            evidence=[{"id": "evd", "path": "fixture.py"}],
            repo_map={},
        )
    assert f.read_bytes() == b"a=1\n"
