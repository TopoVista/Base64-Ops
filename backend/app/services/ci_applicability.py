"""Conservative applicability checks for a specific GitHub Actions path failure."""

import hashlib
import re
from collections.abc import Callable
from enum import StrEnum
from pathlib import PurePosixPath

import yaml
from pydantic import BaseModel, Field


class CIFailureApplicability(StrEnum):
    CURRENT = "current"
    HISTORICAL_FIXED = "historical_fixed"
    HISTORICAL_NEEDS_VERIFICATION = "historical_needs_verification"


class CIApplicabilityResult(BaseModel):
    status: CIFailureApplicability
    reason: str
    failed_run_sha: str
    current_head_sha: str | None = None
    compared_paths: list[str] = Field(default_factory=list)
    evidence_ids: list[str] = Field(default_factory=list)


class _UniqueLoader(yaml.SafeLoader):
    """Reject conflicting mappings instead of silently taking the last key."""


def _unique_mapping(loader, node):
    result = {}
    for key_node, value_node in node.value:
        key = loader.construct_object(key_node, deep=True)
        if not isinstance(key, (str, bool, int, float)) or key in result:
            raise yaml.YAMLError("Ambiguous mapping")
        result[key] = loader.construct_object(value_node, deep=True)
    return result


_UniqueLoader.add_constructor(yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG, _unique_mapping)


def _parse_workflow(text: str) -> dict | None:
    # Logs and workflows are untrusted data. No YAML aliases, custom tags or
    # excessive nesting; do not evaluate GitHub expressions or run commands.
    if len(text.encode("utf-8")) > 256_000:
        return None
    try:
        for index, token in enumerate(yaml.scan(text)):
            if index >= 20_000 or isinstance(
                token, (yaml.tokens.AliasToken, yaml.tokens.AnchorToken, yaml.tokens.TagToken)
            ):
                return None
        doc = yaml.load(text, Loader=_UniqueLoader)
    except (yaml.YAMLError, ValueError, TypeError, RecursionError):
        return None
    return doc if isinstance(doc, dict) else None


def _dir_from_defaults(mapping: dict) -> str | None:
    defaults = mapping.get("defaults")
    run = defaults.get("run") if isinstance(defaults, dict) else None
    return run.get("working-directory") if isinstance(run, dict) else None


def _normalize_dir(value: object) -> str | None:
    if not isinstance(value, str) or not value or "${{" in value or "\\" in value or "\x00" in value:
        return None
    path = PurePosixPath(value)
    if path.is_absolute() or ".." in path.parts or any(ch in value for ch in ":*?[]\n\r\t"):
        return None
    if len(value) > 512:
        return None
    return str(path)


def _working_dir(
    text: str, job_name: str | None, step_name: str | None, revision: str
) -> tuple[str | None, str | None, str | None]:
    doc = _parse_workflow(text)
    if doc is None:
        return None, None, None
    jobs = doc.get("jobs")
    if not isinstance(jobs, dict):
        if job_name is not None or step_name is not None:
            return None, None, None
        return None, None, None
    matches = (
        [
            (key, value)
            for key, value in jobs.items()
            if isinstance(key, str) and isinstance(value, dict) and (job_name == key or job_name == value.get("name"))
        ]
        if job_name
        else [(key, value) for key, value in jobs.items() if isinstance(key, str) and isinstance(value, dict)]
    )
    if len(matches) != 1:
        return None, None, None
    job_id, job = matches[0]
    if (
        job.get("uses")
        or "if" in job
        or "container" in job
        or "env" in job
        or "env" in doc
        or "strategy" in job
        or not re.fullmatch(r"ubuntu-(?:latest|[0-9]{2}\.[0-9]{2})", str(job.get("runs-on", "")))
    ):
        return None, None, None
    steps = job.get("steps")
    if not isinstance(steps, list) or not steps:
        return None, None, None
    run_steps = [step for step in steps if isinstance(step, dict) and isinstance(step.get("run"), str)]

    def step_ident(step: dict) -> tuple:
        run = step["run"]
        first = run.splitlines()[0] if run.splitlines() else ""
        return step.get("id"), step.get("name"), f"Run {first}"

    matches = [step for step in run_steps if step_name in step_ident(step)] if step_name else run_steps
    if len(matches) != 1:
        return None, None, None
    step = matches[0]
    # Deliberate narrow execution proof: only a single standard root checkout
    # may precede the literal npm command; unknown actions/scripts may mutate files.
    index = next(i for i, item in enumerate(steps) if item is step)
    if index != 1 or not isinstance(steps[0], dict):
        return None, None, None
    checkout = steps[0]
    if not re.fullmatch(r"actions/checkout@(?:v[23456](?:\.\d+){0,2}|[a-f0-9]{40})", str(checkout.get("uses", ""))):
        return None, None, None
    if set(checkout) - {"uses", "name", "id", "with"}:
        return None, None, None
    options = checkout.get("with", {})
    if not isinstance(options, dict) or set(options) - {"ref", "fetch-depth", "persist-credentials"}:
        return None, None, None
    if "fetch-depth" in options and (
        not isinstance(options["fetch-depth"], (str, int))
        or not re.fullmatch(r"[0-9]{1,5}", str(options["fetch-depth"]))
    ):
        return None, None, None
    if "persist-credentials" in options and options["persist-credentials"] not in (True, False, "true", "false"):
        return None, None, None
    if "ref" in options and options["ref"] != revision:
        return None, None, None
    if set(step) - {"run", "name", "id", "working-directory"}:
        return None, None, None
    if step["run"].strip() not in {"npm ci", "npm install"}:
        return None, None, None
    # Explicit defaults precedence: step > job > workflow. An omitted
    # effective directory after an edit is ambiguous for path-repair evidence.
    value = None
    for scope in (doc, job):
        defaults = scope.get("defaults", {})
        if not isinstance(defaults, dict):
            return None, None, None
        run = defaults.get("run", {})
        if not isinstance(run, dict) or "shell" in run:
            return None, None, None
        if "working-directory" in run:
            value = run["working-directory"]
    if "working-directory" in step:
        value = step["working-directory"]
    identity = step.get("id") or step.get("name") or step_ident(step)[2]
    command_digest = hashlib.sha256(step["run"].encode()).hexdigest()
    return _normalize_dir(value), job_id, f"{identity}:{command_digest}"


def npm_missing_manifest_path(log: str) -> str | None:
    """Extract a unique reported package.json path from a bounded ENOENT log."""
    if not re.search(r"(?i)enoent|no such file or directory", log):
        return None
    paths = set()
    lines = log.splitlines()
    for index, line in enumerate(lines):
        nearby = "\n".join(lines[max(0, index - 3) : index + 4])
        if not re.search(r"(?i)enoent|no such file or directory", nearby):
            continue
        for pattern in (
            r"""(?i)['"]([^'"]{1,1024}[/\\]package\.json)['"]""",
            r"""(?i)(?:open|path)\s+((?:[A-Za-z]:)?[/\\][^\s'",;]{1,1024}package\.json)""",
        ):
            for match in re.finditer(pattern, line):
                paths.add(match.group(1).replace("\\", "/"))
    return next(iter(paths)) if len(paths) == 1 else None


def npm_missing_manifest(log: str) -> bool:
    """Recognize only a bounded missing-package.json condition, not arbitrary npm failures."""
    return bool(
        re.search(r"(?i)enoent|no such file or directory", log)
        and re.search(r"(?i)(?:^|[/\\\s'\"])package\.json(?:$|[\s'\"])", log)
    )


def workflow_path_applicability(**kwargs) -> CIFailureApplicability:
    return assess_workflow_path(**kwargs).status


def assess_workflow_path(
    *,
    failed_workflow: str,
    current_workflow: str | None,
    failed_run_sha: str,
    current_head_sha: str | None,
    evidence_ids: list[str] | None = None,
    failed_job_name: str | None = None,
    failed_step_name: str | None = None,
    missing_package_json: bool = False,
    failed_manifest_path: str | None = None,
    current_manifest_exists: Callable[[str], bool | None] | None = None,
    repository_full_name: str | None = None,
    run_event: str | None = None,
) -> CIApplicabilityResult:
    """Require job/step identity and exact current-tree proof before claiming a historical path fix."""
    paths = ["working-directory"]

    def result(status, reason):
        return CIApplicabilityResult(
            status=status,
            reason=reason,
            failed_run_sha=failed_run_sha,
            current_head_sha=current_head_sha,
            compared_paths=paths.copy(),
            evidence_ids=evidence_ids or [],
        )

    unknown = CIFailureApplicability.HISTORICAL_NEEDS_VERIFICATION
    if not current_head_sha or current_workflow is None:
        return result(unknown, "Current workflow state is unavailable for comparison.")
    if failed_run_sha == current_head_sha:
        return result(CIFailureApplicability.CURRENT, "The failed-run revision is the current revision.")
    if (
        not missing_package_json
        or current_manifest_exists is None
        or run_event != "push"
        or not repository_full_name
        or not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", repository_full_name)
    ):
        return result(unknown, "The historical missing-manifest condition or current-tree proof is unavailable.")
    failed, failed_job, failed_step = _working_dir(failed_workflow, failed_job_name, failed_step_name, failed_run_sha)
    current, current_job, current_step = _working_dir(
        current_workflow, failed_job_name, failed_step_name, current_head_sha
    )
    if failed is None or current is None or failed_job != current_job or failed_step != current_step:
        return result(unknown, "The exact failed job/step working-directory could not be compared safely.")
    expected_failed_path = str(PurePosixPath(failed) / "package.json")
    repo = repository_full_name.split("/")[-1]
    if failed_manifest_path != f"/home/runner/work/{repo}/{repo}/{expected_failed_path}":
        return result(unknown, "The reported missing manifest does not match the selected failed step directory.")
    target = str(PurePosixPath(current) / "package.json")
    paths.append(target)
    try:
        present = current_manifest_exists(target)
    except Exception:
        present = None
    if present is None:
        return result(unknown, "The applicable package manifest could not be verified at current HEAD.")
    if failed == current:
        if present is False:
            return result(
                CIFailureApplicability.CURRENT,
                "The same failed working-directory still lacks package.json at current HEAD.",
            )
        return result(unknown, "The directory is unchanged but package.json now exists; repair needs verification.")
    if present is not True:
        return result(unknown, "The working-directory changed, but package.json was not verified in the new target.")
    return result(
        CIFailureApplicability.HISTORICAL_FIXED,
        "The exact failed job/step working-directory changed and its package.json exists at current HEAD; "
        "this path condition is repaired, not proof of passing CI.",
    )
