"""Read-only compiler for an exact Node build verification workflow proposal.

Call only with an already authorized server-owned session workspace. This
module never creates files, approves plans, executes a workflow, or calls a
provider. It deliberately abstains on unknown CI shapes.
"""

from __future__ import annotations

import difflib
import hashlib
import json
import os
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
    # Fixed local Git plumbing, no shell or provider fetch. Drop inherited Git
    # variables (GIT_DIR, GIT_WORK_TREE, object paths, config and namespaces)
    # so callers cannot redirect the server-owned repository or its objects.
    env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
    env.update(
        {
            "GIT_ALLOW_PROTOCOL": "",
            "GIT_NO_LAZY_FETCH": "1",
            "GIT_TERMINAL_PROMPT": "0",
            "GIT_OPTIONAL_LOCKS": "0",
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_CONFIG_GLOBAL": os.devnull,
        }
    )
    try:
        result = subprocess.run(
            ["git", "--no-replace-objects", "-C", str(root), *args],
            capture_output=True,
            check=True,
            timeout=5,
            env=env,
        )
    except (OSError, subprocess.SubprocessError):
        raise CandidateWorkflowUnavailable("Requested immutable Git evidence is unavailable.") from None
    return result.stdout


def _entry(root: Path, commit: str, path: str) -> tuple[str, str] | None:
    if not PATH.fullmatch(path) or any(part in {"", ".", ".."} for part in path.split("/")):
        raise CandidateWorkflowUnavailable("Source path is outside the supported repository path policy.")
    rows = _git(root, "ls-tree", "-z", commit, "--", path).rstrip(b"\x00").split(b"\x00")
    if rows == [b""]:
        return None
    if len(rows) != 1:
        raise CandidateWorkflowUnavailable("Source object identity is ambiguous.")
    try:
        metadata, name = rows[0].split(b"\t", 1)
        mode, kind, oid = metadata.decode("ascii").split(" ")
        if name.decode("utf-8") != path or kind != "blob" or mode not in {"100644", "100755"} or not SHA.fullmatch(oid):
            raise ValueError
    except (ValueError, UnicodeError):
        raise CandidateWorkflowUnavailable("Source must be an exact tracked regular file.") from None
    return mode, oid


def _blob(root: Path, commit: str, path: str, max_bytes: int) -> tuple[bytes, dict[str, str]]:
    entry = _entry(root, commit, path)
    if not entry:
        raise CandidateWorkflowUnavailable("Required source file is not in the pinned revision.")
    _, oid = entry
    raw_size = _git(root, "cat-file", "-s", oid)
    try:
        size = int(raw_size)
    except ValueError:
        raise CandidateWorkflowUnavailable("Source blob size is unavailable.") from None
    if size < 0 or size > max_bytes:
        raise CandidateWorkflowUnavailable("Source exceeds the supported evidence limit.")
    raw = _git(root, "cat-file", "blob", oid)
    if len(raw) != size or hashlib.sha1(b"blob " + str(size).encode() + b"\0" + raw).hexdigest() != oid:
        raise CandidateWorkflowUnavailable("Source object integrity could not be verified.")
    return raw, {"path": path, "git_blob_oid": oid, "sha256": hashlib.sha256(raw).hexdigest()}


def _jobs(raw: bytes) -> dict:
    try:
        text = raw.decode("utf-8")
        if any(isinstance(token, (AnchorToken, AliasToken)) for token in yaml.scan(text)):
            raise CandidateWorkflowUnavailable("YAML aliases and anchors are outside this supported compiler.")
        data = yaml.load(text, Loader=UniqueLoader)
    except (yaml.YAMLError, UnicodeError, RecursionError):
        raise CandidateWorkflowUnavailable("Workflow YAML cannot be safely interpreted.") from None
    if not isinstance(data, dict) or not isinstance(data.get("jobs"), dict):
        raise CandidateWorkflowUnavailable("Workflow has no supported job definitions.")
    if set(data) - {"name", "on", "permissions", "concurrency", "jobs"}:
        raise CandidateWorkflowUnavailable("Workflow uses additional context outside this supported compiler.")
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
    elif len(lines) == 2 and lines[0].startswith("cd ") and lines[1] == command and "working-directory" not in step:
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
        raise CandidateWorkflowUnavailable("Selected job has unsupported dynamic or dependent configuration.")
    if job.get("runs-on") not in {"ubuntu-24.04", "ubuntu-latest"}:
        raise CandidateWorkflowUnavailable("Selected job uses an unsupported runner.")
    steps = job.get("steps")
    if not isinstance(steps, list) or len(steps) < 4 or not all(isinstance(s, dict) for s in steps):
        raise CandidateWorkflowUnavailable("Selected job lacks one exact four-step sequence.")
    checkout, setup, install, build = steps[:4]
    if (
        checkout.get("uses") != "actions/checkout@v4"
        or set(checkout) - {"name", "uses", "with"}
        or "with" in checkout
        and checkout["with"] != {"persist-credentials": "false"}
        or setup.get("uses") != "actions/setup-node@v4"
        or set(setup) - {"name", "uses", "with"}
        or not isinstance(setup.get("with"), dict)
        or set(setup["with"]) != {"node-version"}
        or setup["with"]["node-version"] not in {"20", "22"}
    ):
        raise CandidateWorkflowUnavailable(
            "Selected job lacks one exact checkout and Node setup sequence at steps 1–2; review the original workflow."
        )
    install_dir = _working_dir(install, "npm ci")
    build_dir = _working_dir(build, "npm run build")
    if install_dir is None or build_dir != install_dir:
        raise CandidateWorkflowUnavailable(
            "Selected job lacks one exact npm ci and npm run build sequence at steps 3–4; review the original workflow."
        )
    if len(steps) != 4:
        raise CandidateWorkflowUnavailable(
            "Selected job lacks one exact four-step sequence: step 5 and later are unsupported; "
            "review the original workflow."
        )
    return setup["with"]["node-version"], install_dir


def _assert_current_target(root: Path, base_sha: str) -> None:
    if _git(root, "rev-parse", "--verify", "HEAD^{commit}").decode("ascii").strip() != base_sha:
        raise CandidateWorkflowUnavailable("Indexed revision changed; refresh before generating.")
    if _entry(root, base_sha, TARGET) or (root / TARGET).exists() or (root / TARGET).is_symlink():
        raise CandidateWorkflowUnavailable("Verification workflow already exists; no overwrite is proposed.")
    if not (root / TARGET).parent.resolve().is_relative_to(root.resolve()):
        raise CandidateWorkflowUnavailable("Verification target resolves outside the repository.")


def _validate_manifest_lock(manifest: Any, lockfile: Any) -> None:
    # Structural consistency check only: no install, resolution or compatibility claim.
    if not isinstance(manifest, dict) or not isinstance(lockfile, dict):
        raise ValueError
    build_script = manifest["scripts"]["build"]
    if not isinstance(build_script, str) or not build_script.strip():
        raise ValueError
    if type(lockfile.get("lockfileVersion")) is not int or lockfile["lockfileVersion"] not in {2, 3}:
        raise ValueError
    if not isinstance(lockfile.get("packages"), dict) or "workspaces" in manifest:
        raise ValueError
    root = lockfile["packages"][""]
    if not isinstance(root, dict):
        raise ValueError
    for key in ("name", "version"):
        if not isinstance(manifest.get(key), str) or not manifest[key].strip():
            raise ValueError
        if root.get(key) != manifest[key] or lockfile.get(key) != manifest[key]:
            raise ValueError
    for key in ("dependencies", "devDependencies", "optionalDependencies", "peerDependencies"):
        declared = manifest.get(key, {})
        if not isinstance(declared, dict) or root.get(key, {}) != declared:
            raise ValueError
        for name, spec in declared.items():
            if not isinstance(name, str) or not isinstance(spec, str) or not name or not spec:
                raise ValueError
            if not isinstance(lockfile["packages"].get("node_modules/" + name), dict):
                raise ValueError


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
        raise CandidateWorkflowUnavailable("A server-owned repository identity and full base SHA are required.")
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
        raise CandidateWorkflowUnavailable("A matching owner-scoped current-source evidence record is required.")
    _assert_current_target(repo_path, base_sha)
    if PurePosixPath(workflow_path).parent.as_posix() != ".github/workflows" or PurePosixPath(
        workflow_path
    ).suffix not in {".yaml", ".yml"}:
        raise CandidateWorkflowUnavailable("Select a tracked GitHub Actions workflow.")
    workflow, workflow_receipt = _blob(repo_path, base_sha, workflow_path, MAX_WORKFLOW)
    if workflow_receipt["sha256"] != expected_workflow_sha256:
        raise CandidateWorkflowUnavailable("Workflow source hash changed; refresh the evidence.")
    node_version, directory = _node_job(_jobs(workflow), job_id)
    prefix = "" if directory == "." else directory + "/"
    package, package_receipt = _blob(repo_path, base_sha, prefix + "package.json", MAX_PACKAGE)
    lock, lock_receipt = _blob(repo_path, base_sha, prefix + "package-lock.json", MAX_LOCKFILE)
    try:
        manifest, lockfile = json.loads(package), json.loads(lock)
        _validate_manifest_lock(manifest, lockfile)
    except (ValueError, TypeError, KeyError, AttributeError, RecursionError):
        raise CandidateWorkflowUnavailable("Pinned manifest or lockfile does not prove a supported build.") from None
    # Fixed command registry, never copy the arbitrary workflow command body.
    # The actual candidate can execute repo-owned package scripts: reviewer consent is essential.
    working_dir = "" if directory == "." else f"        working-directory: {json.dumps(directory)}\n"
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
        rationale="The selected pinned CI job declares a four-step Node build "
        "with structurally matching lock metadata. "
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
    _assert_current_target(repo_path, base_sha)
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
            difflib.unified_diff([], yaml_text.splitlines(keepends=True), fromfile="/dev/null", tofile="b/" + TARGET)
        ),
        "required_review": [
            "Confirm exact repository, base SHA, new workflow diff and package build script.",
            "The existing GitHub App opt-in requires separate repository-scoped Contents and Actions read/write; "
            "no secret or permission is added here.",
            "The workflow must be reviewed and merged on the default branch before "
            "separate candidate-verification authorization.",
            "The workflow executes repository-owned npm lifecycle/build scripts after explicit approval; "
            "it is not a sandbox and does not verify all CI or lockfile installability.",
            "Action version tags follow the existing repo convention and are not immutable; "
            "review/pin them according to repository policy.",
        ],
    }
