"""Read-only compiler for an exact Node build verification workflow proposal.

Call only with an already authorized server-owned session workspace. This
module never creates files, approves plans, executes a workflow, or calls a
provider. It deliberately abstains on unknown CI shapes.
"""

from __future__ import annotations

import difflib
import hashlib
import json
import re
import subprocess
from pathlib import Path, PurePosixPath
from typing import Any

import yaml
from yaml.tokens import AliasToken, AnchorToken

from app.schemas.patch import FileEditIntent, PatchProposal

TARGET = ".github/workflows/base64-candidate-verify.yml"
SHA = re.compile(r"[0-9a-f]{40}\Z")
PATH = re.compile(r"[A-Za-z0-9._/-]+\Z")
MAX_WORKFLOW = 64 * 1024
MAX_PACKAGE = 64 * 1024
MAX_LOCKFILE = 2 * 1024 * 1024


class CandidateWorkflowUnavailable(ValueError):
    """The requested source cannot support a faithful bounded proposal."""


class UniqueLoader(yaml.BaseLoader):
    def construct_mapping(self, node: Any, deep: bool = False) -> dict:
        pairs = self.construct_pairs(node, deep=deep)
        result = {}
        for key, value in pairs:
            if not isinstance(key, str) or key in result:
                raise CandidateWorkflowUnavailable("Workflow contains invalid or duplicate keys.")
            result[key] = value
        return result


def _git(root: Path, *args: str) -> bytes:
    # Fixed local Git plumbing, no shell, no fetch, no remote config reads.
    try:
        result = subprocess.run(
            ["git", "-C", str(root), *args],
            capture_output=True,
            check=True,
            timeout=5,
        )
    except (OSError, subprocess.SubprocessError):
        raise CandidateWorkflowUnavailable(
            "Requested immutable Git evidence is unavailable."
        ) from None
    return result.stdout


def _entry(root: Path, commit: str, path: str) -> tuple[str, str] | None:
    if not PATH.fullmatch(path) or any(part in {"", ".", ".."} for part in path.split("/")):
        raise CandidateWorkflowUnavailable(
            "Source path is outside the supported repository path policy."
        )
    rows = _git(root, "ls-tree", "-z", commit, "--", path).rstrip(b"\x00").split(b"\x00")
    if rows == [b""]:
        return None
    if len(rows) != 1:
        raise CandidateWorkflowUnavailable("Source object identity is ambiguous.")
    try:
        metadata, name = rows[0].split(b"\t", 1)
        mode, kind, oid = metadata.decode("ascii").split(" ")
        if (
            name.decode("utf-8") != path
            or kind != "blob"
            or mode not in {"100644", "100755"}
            or not SHA.fullmatch(oid)
        ):
            raise ValueError
    except (ValueError, UnicodeError):
        raise CandidateWorkflowUnavailable(
            "Source must be an exact tracked regular file."
        ) from None
    return mode, oid


def _blob(root: Path, commit: str, path: str, max_bytes: int) -> tuple[bytes, dict[str, str]]:
    entry = _entry(root, commit, path)
    if not entry:
        raise CandidateWorkflowUnavailable("Required source file is not in the pinned revision.")
    _, oid = entry
    try:
        size = int(_git(root, "cat-file", "-s", oid))
    except ValueError:
        raise CandidateWorkflowUnavailable("Source blob size is unavailable.") from None
    if size < 0 or size > max_bytes:
        raise CandidateWorkflowUnavailable("Source exceeds the supported evidence limit.")
    raw = _git(root, "cat-file", "blob", oid)
    if (
        len(raw) != size
        or hashlib.sha1(b"blob " + str(size).encode() + b"\0" + raw).hexdigest() != oid
    ):
        raise CandidateWorkflowUnavailable("Source object integrity could not be verified.")
    return raw, {"path": path, "git_blob_oid": oid, "sha256": hashlib.sha256(raw).hexdigest()}


def _jobs(raw: bytes) -> dict:
    try:
        text = raw.decode("utf-8")
        if any(isinstance(token, (AnchorToken, AliasToken)) for token in yaml.scan(text)):
            raise CandidateWorkflowUnavailable(
                "YAML aliases and anchors are outside this supported compiler."
            )
        data = yaml.load(text, Loader=UniqueLoader)
    except (yaml.YAMLError, UnicodeError, RecursionError):
        raise CandidateWorkflowUnavailable("Workflow YAML cannot be safely interpreted.") from None
    if not isinstance(data, dict) or not isinstance(data.get("jobs"), dict):
        raise CandidateWorkflowUnavailable("Workflow has no supported job definitions.")
    if set(data) - {"name", "on", "permissions", "concurrency", "jobs"}:
        raise CandidateWorkflowUnavailable(
            "Workflow uses additional context outside this supported compiler."
        )
    return data["jobs"]


def _working_dir(step: dict, command: str) -> str | None:
    if set(step) - {"name", "run", "working-directory"}:
        return None
    run = step.get("run")
    if not isinstance(run, str):
        return None
    lines = run.strip().splitlines()
    if len(lines) == 1 and lines[0] == command:
        directory = step.get("working-directory", ".")
    elif (
        len(lines) == 2
        and lines[0].startswith("cd ")
        and lines[1] == command
        and "working-directory" not in step
    ):
        directory = lines[0][3:]
    else:
        return None
    if not isinstance(directory, str):
        return None
    if directory == ".":
        return directory
    if not PATH.fullmatch(directory) or any(x in {"", ".", ".."} for x in directory.split("/")):
        return None
    return directory


def _node_job(jobs: dict, job_id: str) -> tuple[str, str]:
    job = jobs.get(job_id)
    if not isinstance(job, dict) or set(job) - {"name", "runs-on", "steps"}:
        raise CandidateWorkflowUnavailable(
            "Selected job has unsupported dynamic or dependent configuration."
        )
    if job.get("runs-on") not in {"ubuntu-24.04", "ubuntu-latest"}:
        raise CandidateWorkflowUnavailable("Selected job uses an unsupported runner.")
    steps = job.get("steps")
    if (
        not isinstance(steps, list)
        or len(steps) > 80
        or not all(isinstance(s, dict) for s in steps)
    ):
        raise CandidateWorkflowUnavailable("Selected job has unsupported steps.")
    versions = []
    for step in steps:
        if step.get("uses") == "actions/setup-node@v4" and set(step) <= {"name", "uses", "with"}:
            with_args = step.get("with")
            if (
                isinstance(with_args, dict)
                and set(with_args) == {"node-version"}
                and with_args["node-version"] in {"20", "22"}
            ):
                versions.append(with_args["node-version"])
    installs = [
        (i, directory)
        for i, step in enumerate(steps)
        if (directory := _working_dir(step, "npm ci")) is not None
    ]
    builds = [
        (i, directory)
        for i, step in enumerate(steps)
        if (directory := _working_dir(step, "npm run build")) is not None
    ]
    if (
        len(versions) != 1
        or len(installs) != 1
        or len(builds) != 1
        or installs[0][0] >= builds[0][0]
        or installs[0][1] != builds[0][1]
    ):
        raise CandidateWorkflowUnavailable(
            "Selected job lacks one exact Node setup, npm ci and npm run build sequence."
        )
    return versions[0], installs[0][1]


def compile_node_verification(
    *,
    repo_path: Path,
    owner_id: str,
    session_id: str,
    repository_id: str,
    base_sha: str,
    workflow_path: str,
    job_id: str,
    expected_workflow_sha256: str,
    evidence: list[dict[str, Any]],
) -> dict[str, Any]:
    """Return exact proposed YAML/diff only; no writes or provider actions."""
    if not owner_id or not session_id or not repository_id or not SHA.fullmatch(base_sha):
        raise CandidateWorkflowUnavailable(
            "A server-owned repository identity and full base SHA are required."
        )
    # The future service boundary must fetch records by the authenticated
    # owner/session. Never accept bare evidence IDs supplied by a browser.
    if not isinstance(evidence, list) or len(evidence) > 100:
        raise CandidateWorkflowUnavailable("Current-source evidence must be a bounded list.")
    evidence_ids = [
        item["id"]
        for item in evidence
        if isinstance(item, dict)
        and isinstance(item.get("id"), str)
        and item["id"]
        and item.get("userId") == owner_id
        and item.get("sessionId") == session_id
        and item.get("repositoryId") == repository_id
        and item.get("commitSha") == base_sha
        and item.get("path") == workflow_path
        and item.get("sourceType") == "repo_file"
        and isinstance(item.get("metadata"), dict)
        and item["metadata"].get("state") == "current"
    ]
    evidence_ids = list(dict.fromkeys(evidence_ids))
    if not evidence_ids:
        raise CandidateWorkflowUnavailable(
            "A matching owner-scoped current-source evidence record is required."
        )
    if (
        _git(repo_path, "rev-parse", "--verify", "HEAD^{commit}").decode("ascii").strip()
        != base_sha
    ):
        raise CandidateWorkflowUnavailable("Indexed revision changed; refresh before generating.")
    if not workflow_path.startswith(".github/workflows/") or PurePosixPath(
        workflow_path
    ).suffix not in {".yaml", ".yml"}:
        raise CandidateWorkflowUnavailable("Select a tracked GitHub Actions workflow.")
    workflow, workflow_receipt = _blob(repo_path, base_sha, workflow_path, MAX_WORKFLOW)
    if workflow_receipt["sha256"] != expected_workflow_sha256:
        raise CandidateWorkflowUnavailable("Workflow source hash changed; refresh the evidence.")
    if (
        _entry(repo_path, base_sha, TARGET)
        or (repo_path / TARGET).exists()
        or (repo_path / TARGET).is_symlink()
    ):
        raise CandidateWorkflowUnavailable(
            "Verification workflow already exists; no overwrite is proposed."
        )
    if not (repo_path / TARGET).parent.resolve().is_relative_to(repo_path.resolve()):
        raise CandidateWorkflowUnavailable("Verification target resolves outside the repository.")
    node_version, directory = _node_job(_jobs(workflow), job_id)
    prefix = "" if directory == "." else directory + "/"
    package, package_receipt = _blob(repo_path, base_sha, prefix + "package.json", MAX_PACKAGE)
    lock, lock_receipt = _blob(repo_path, base_sha, prefix + "package-lock.json", MAX_LOCKFILE)
    try:
        manifest, lockfile = json.loads(package), json.loads(lock)
        build_script = manifest["scripts"]["build"]
        if (
            not isinstance(build_script, str)
            or not build_script.strip()
            or lockfile.get("lockfileVersion") not in {2, 3}
        ):
            raise ValueError
    except (ValueError, TypeError, KeyError, AttributeError, RecursionError):
        raise CandidateWorkflowUnavailable(
            "Pinned manifest or lockfile does not prove a supported build."
        ) from None
    # Fixed command registry, never copy the arbitrary workflow command body.
    # The actual candidate can execute repo-owned package scripts: reviewer consent is essential.
    working_dir = (
        "" if directory == "." else f"        working-directory: {json.dumps(directory)}\n"
    )
    yaml_text = (
        "name: Base64 candidate Node build\n"
        "on:\n  workflow_dispatch:\n"
        "permissions:\n  contents: read\n"
        "jobs:\n  verify-node-build:\n"
        "    runs-on: ubuntu-24.04\n"
        "    timeout-minutes: 15\n"
        "    steps:\n"
        "      - uses: actions/checkout@v4\n"
        "        with:\n          persist-credentials: false\n"
        "      - uses: actions/setup-node@v4\n"
        f'        with:\n          node-version: "{node_version}"\n'
        "      - name: Install locked dependencies\n"
        f"{working_dir}        run: npm ci\n"
        "      - name: Build exact candidate\n"
        f"{working_dir}        run: npm run build\n"
    )
    proposal = PatchProposal(
        summary="Add manual candidate Node build verification",
        rationale="The selected pinned CI job declares a Node build with a committed lockfile. "
            "Add a separate manually dispatched targeted verification workflow; "
            "human review and repository setup are required.",
        evidence_ids=evidence_ids,
        edits=[
            FileEditIntent(
                path=TARGET,
                operation="create",
                reason="Dedicated reviewable candidate verification entry",
                evidence_ids=evidence_ids,
                proposed_content=yaml_text,
            )
        ],
    )
    return {
        "owner_id": owner_id,
        "session_id": session_id,
        "repository_id": repository_id,
        "base_sha": base_sha,
        "source_job": job_id,
        "source_receipts": [workflow_receipt, package_receipt, lock_receipt],
        "status": "proposed_not_executed",
        "coverage": "targeted_node_build_only",
        "proposal": proposal.model_dump(),
        "proposed_content_sha256": hashlib.sha256(yaml_text.encode()).hexdigest(),
        "unified_diff": "".join(
            difflib.unified_diff(
                [], yaml_text.splitlines(keepends=True), fromfile="/dev/null", tofile="b/" + TARGET
            )
        ),
        "required_review": [
            "Confirm exact repository, base SHA, new workflow diff and package build script.",
            "The existing GitHub App opt-in requires separate repository-scoped Contents and Actions read/write; "
            "no secret or permission is added here.",
            "The workflow must be reviewed and merged on the default branch before "
            "separate candidate-verification authorization.",
            "The workflow executes repository-owned npm lifecycle/build scripts after explicit approval; "
            "it is not a sandbox and does not verify all CI.",
            "Action version tags follow the existing repo convention and are not immutable; "
            "review/pin them according to repository policy.",
        ],
    }
