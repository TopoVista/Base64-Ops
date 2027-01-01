"""Offline, declared GitHub Actions dependency scenario model.

Only call with source bytes and identity obtained from an owner-authorized
immutable repository snapshot; this module does not authenticate repositories
or retrieve sources. No commands, runners, provider calls or patches execute.
"""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass
from enum import StrEnum

import yaml
from yaml.tokens import AliasToken, AnchorToken

MAX_BYTES = 64 * 1024
MAX_JOBS = 40
MAX_NODES = 10000
ID = re.compile(r"[A-Za-z_][A-Za-z0-9_-]{0,79}\Z")
REPO = re.compile(r"[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}\Z")
SHA = re.compile(r"[0-9a-f]{40}\Z")
PATH = re.compile(r"\.github/workflows/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\.ya?ml\Z")


class SimulationUnavailable(ValueError):
    """The requested scenario cannot be modeled faithfully."""


class Outcome(StrEnum):
    SUCCESS = "success"
    FAILURE = "failure"
    CANCELLED = "cancelled"
    SKIPPED = "skipped"


class State(StrEnum):
    READY = "ready_if_triggered"
    AWAITING = "awaiting_prerequisite_outcomes"
    UNKNOWN = "unknown_semantics"
    BLOCKED = "blocked_by_prerequisite"
    SUCCESS = "scenario_success"
    FAILURE = "scenario_failure"
    CANCELLED = "scenario_cancelled"
    SKIPPED = "scenario_skipped"


@dataclass(frozen=True)
class PinnedWorkflow:
    repository: str
    commit_sha: str
    workflow_path: str
    git_blob_oid: str
    source: bytes


@dataclass(frozen=True)
class Job:
    id: str
    needs: tuple[str, ...]
    unknown: tuple[str, ...]


@dataclass(frozen=True)
class JobProjection:
    id: str
    needs: tuple[str, ...]
    declared_stage: int
    state: State
    blocked_by: tuple[str, ...]
    awaiting: tuple[str, ...]
    unknown_reasons: tuple[str, ...]


@dataclass(frozen=True)
class Scenario:
    # Explicit caller assumptions, never fabricated or persisted by this model.
    outcomes: tuple[tuple[str, Outcome], ...]
    add_dependency: tuple[str, str] | None = None


@dataclass(frozen=True)
class Simulation:
    repository: str
    commit_sha: str
    workflow_path: str
    source_sha256: str
    git_blob_oid: str
    mode: str
    executed: bool
    assumed_outcomes: tuple[tuple[str, Outcome], ...]
    proposed_dependency: tuple[str, str] | None
    before: tuple[JobProjection, ...]
    after: tuple[JobProjection, ...] | None
    affected_jobs: tuple[str, ...]
    limitations: tuple[str, ...]


class UniqueLoader(yaml.SafeLoader):
    """Reject duplicate keys, tags, aliases and excessively complex mappings."""

    # GitHub workflow syntax uses "on" as a string key, not a YAML 1.1
    # boolean. Keep typed scalar values (e.g. false, null and numbers) so
    # malformed runners, dependency names and steps cannot become strings.
    yaml_implicit_resolvers = {
        key: [(tag, regex) for tag, regex in rules if tag != "tag:yaml.org,2002:bool"]
        for key, rules in yaml.SafeLoader.yaml_implicit_resolvers.items()
    }

    def construct_mapping(self, node, deep=False):
        result = {}
        for key, val in self.construct_pairs(node, deep=deep):
            if not isinstance(key, str) or key in result:
                raise SimulationUnavailable("Invalid or duplicate workflow key.")
            result[key] = val
        return result



UniqueLoader.add_implicit_resolver(
    "tag:yaml.org,2002:bool", re.compile(r"^(?:true|True|TRUE|false|False|FALSE)$"), list("tTfF"),
)

# Explicitly bounded supported declarations, not a full GitHub schema validator.
ROOT_KEYS = {"name", "run-name", "on", "permissions", "env", "defaults", "concurrency", "jobs"}
EVENT_KEYS = {
    "push": {"branches", "branches-ignore", "tags", "tags-ignore", "paths", "paths-ignore"},
    "pull_request": {"types", "branches", "branches-ignore", "paths", "paths-ignore"},
    "pull_request_target": {"types", "branches", "branches-ignore", "paths", "paths-ignore"},
    "workflow_dispatch": {"inputs"},
    "workflow_call": {"inputs", "secrets", "outputs"},
    "workflow_run": {"workflows", "types", "branches", "branches-ignore"},
    "repository_dispatch": {"types"},
    "release": {"types"},
    "issues": {"types"},
    "issue_comment": {"types"},
    "pull_request_review": {"types"},
    "pull_request_review_comment": {"types"},
    "check_run": {"types"},
    "check_suite": {"types"},
    "deployment": set(),
    "deployment_status": set(),
    "create": set(),
    "delete": set(),
    "fork": set(),
    "gollum": set(),
    "label": {"types"},
    "milestone": {"types"},
    "page_build": set(),
    "public": set(),
    "registry_package": {"types"},
    "status": set(),
    "watch": {"types"},
    "merge_group": {"types"},
    "discussion": {"types"},
    "discussion_comment": {"types"},
    "schedule": set(),
}
NORMAL_JOB_KEYS = {
    "name", "needs", "if", "runs-on", "permissions", "environment", "concurrency",
    "outputs", "env", "defaults", "steps", "timeout-minutes", "strategy",
    "continue-on-error", "container", "services",
}
REUSABLE_JOB_KEYS = {
    "name", "needs", "if", "uses", "with", "secrets", "permissions", "strategy", "concurrency",
}
STEP_KEYS = {
    "id", "name", "if", "uses", "run", "working-directory", "shell",
    "with", "env", "continue-on-error", "timeout-minutes",
}
ACTION_REFERENCE = re.compile(
    r"(?:\./[^\s]+|docker://[^\s]+|[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+(?:/[^@\s]+)?@[^\s]+)\Z"
)
REUSABLE_REFERENCE = re.compile(
    r"(?:\./\.github/workflows/[A-Za-z0-9_.-]+\.ya?ml|"
    r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/\.github/workflows/[A-Za-z0-9_.-]+\.ya?ml@[^\s]+)\Z"
)


def _nonempty(value) -> bool:
    return isinstance(value, str) and bool(value.strip())


def _trigger(root: dict) -> None:
    if set(root) - ROOT_KEYS:
        raise SimulationUnavailable("Workflow contains unsupported root fields.")
    value = root.get("on")
    if _nonempty(value):
        events = {value: None}
    elif isinstance(value, list) and value and all(_nonempty(event) for event in value):
        if len(set(value)) != len(value):
            raise SimulationUnavailable("Workflow has duplicate trigger events.")
        events = dict.fromkeys(value)
    elif isinstance(value, dict) and value:
        events = value
    else:
        raise SimulationUnavailable("Workflow requires a supported nonempty trigger.")
    for event, config in events.items():
        if event not in EVENT_KEYS:
            raise SimulationUnavailable("Workflow trigger is outside the supported structural subset.")
        if event == "schedule":
            if not isinstance(config, list) or not config or any(
                not isinstance(entry, dict) or set(entry) - {"cron", "timezone"}
                or not _nonempty(entry.get("cron"))
                or ("timezone" in entry and not _nonempty(entry["timezone"]))
                for entry in config
            ):
                raise SimulationUnavailable("Workflow schedule requires cron declarations.")
        elif event == "workflow_run" and (
            not isinstance(config, dict) or not config.get("workflows")
        ):
            raise SimulationUnavailable("workflow_run requires named workflows.")
        elif config is not None:
            if not isinstance(config, dict) or set(config) - EVENT_KEYS[event]:
                raise SimulationUnavailable("Unsupported trigger configuration.")
            if any(key in config and key + "-ignore" in config for key in ("branches", "paths", "tags")):
                raise SimulationUnavailable("Trigger cannot mix inclusion and exclusion filters.")
            for key, item in config.items():
                if key in {"inputs", "secrets", "outputs"}:
                    if not isinstance(item, dict) or any(not isinstance(part, dict) for part in item.values()):
                        raise SimulationUnavailable("Trigger inputs, outputs and secrets must be mappings.")
                elif not isinstance(item, list) or not item or any(not _nonempty(part) for part in item):
                    raise SimulationUnavailable("Trigger filters must be nonempty string lists.")


def _step_structure(steps) -> None:
    if not isinstance(steps, list) or not steps:
        raise SimulationUnavailable("Ordinary jobs require a nonempty steps list.")
    for step in steps:
        if not isinstance(step, dict) or set(step) - STEP_KEYS:
            raise SimulationUnavailable("Unsupported workflow step structure.")
        if ("run" in step) == ("uses" in step):
            raise SimulationUnavailable("Each step requires exactly one run or uses declaration.")
        key = "run" if "run" in step else "uses"
        if not _nonempty(step[key]):
            raise SimulationUnavailable("Step run or uses must be a nonempty string.")
        if key == "uses" and not ACTION_REFERENCE.fullmatch(step[key]):
            raise SimulationUnavailable("Action step reference is outside the supported structural subset.")
        if key == "uses" and ("shell" in step or "working-directory" in step):
            raise SimulationUnavailable("Action steps cannot declare shell or working-directory.")
        if key == "run" and "with" in step:
            raise SimulationUnavailable("Run steps cannot declare action inputs.")


def _runner_unknown(runner) -> bool:
    if _nonempty(runner):
        return "${{" in runner
    if isinstance(runner, list) and runner and all(_nonempty(label) for label in runner):
        return any("${{" in label for label in runner)
    # Runner-group objects are outside this bounded static model.
    if isinstance(runner, dict) and set(runner) <= {"group", "labels"} and runner:
        if "group" in runner and not _nonempty(runner["group"]):
            raise SimulationUnavailable("Runner group must be a nonempty string.")
        if "labels" in runner:
            labels = runner["labels"]
            if not _nonempty(labels) and not (
                isinstance(labels, list) and labels and all(_nonempty(label) for label in labels)
            ):
                raise SimulationUnavailable("Runner group labels must be nonempty strings.")
        return True
    raise SimulationUnavailable("Ordinary jobs require a valid runs-on string or labels.")


def _decode(source: PinnedWorkflow) -> dict:
    if not all((
        isinstance(source.repository, str) and REPO.fullmatch(source.repository),
        isinstance(source.commit_sha, str) and SHA.fullmatch(source.commit_sha),
        isinstance(source.workflow_path, str) and PATH.fullmatch(source.workflow_path),
        isinstance(source.git_blob_oid, str) and SHA.fullmatch(source.git_blob_oid),
        isinstance(source.source, bytes) and 0 < len(source.source) <= MAX_BYTES,
    )):
        raise SimulationUnavailable("A bounded exact repository revision and workflow blob are required.")
    if any(part in {".", ".."} for part in source.repository.split("/")):
        raise SimulationUnavailable("Invalid repository identity.")
    actual = hashlib.sha1(b"blob " + str(len(source.source)).encode() + b"\0" + source.source).hexdigest()
    if actual != source.git_blob_oid:
        raise SimulationUnavailable("Workflow source does not match its declared Git blob.")
    try:
        text = source.source.decode("utf-8")
        if "\0" in text or text.startswith("\ufeff"):
            raise SimulationUnavailable("Only UTF-8 workflow YAML without BOM or NUL is supported.")
        for index, token in enumerate(yaml.scan(text)):
            if index >= MAX_NODES or isinstance(token, (AliasToken, AnchorToken, yaml.tokens.TagToken)):
                raise SimulationUnavailable("YAML aliases, tags, anchors and excessive complexity are unsupported.")
        root = yaml.load(text, Loader=UniqueLoader)
    except (yaml.YAMLError, UnicodeError, RecursionError):
        raise SimulationUnavailable("Workflow YAML cannot be safely interpreted.") from None
    if not isinstance(root, dict) or not isinstance(root.get("jobs"), dict):
        raise SimulationUnavailable("Workflow has no supported jobs mapping.")
    _trigger(root)
    return root


def _jobs(root: dict) -> dict[str, Job]:
    raw = root["jobs"]
    if not 1 <= len(raw) <= MAX_JOBS:
        raise SimulationUnavailable("Expected 1–40 declared jobs.")
    jobs: dict[str, Job] = {}
    # Job-local controls can change conditional readiness, matrix expansion,
    # permissions, required approvals or execution behavior outside this model.
    unknown_fields = {
        "if", "uses", "strategy", "continue-on-error", "concurrency", "environment",
    }
    for job_id, value in raw.items():
        if not ID.fullmatch(job_id) or not isinstance(value, dict):
            raise SimulationUnavailable("Invalid job identifier or declaration.")
        needs = value.get("needs", [])
        if isinstance(needs, str):
            needs = [needs]
        if (
            not isinstance(needs, list)
            or any(not isinstance(x, str) or not ID.fullmatch(x) for x in needs)
            or len(needs) != len(set(needs))
        ):
            raise SimulationUnavailable("Only unique static dependency names are supported.")
        unknown = sorted(unknown_fields.intersection(value))
        if "uses" in value:
            if set(value) - REUSABLE_JOB_KEYS or not _nonempty(value["uses"]) or not REUSABLE_REFERENCE.fullmatch(
                value["uses"]
            ):
                raise SimulationUnavailable("Invalid or unsupported reusable workflow job.")
        else:
            if set(value) - NORMAL_JOB_KEYS:
                raise SimulationUnavailable("Unsupported ordinary job fields.")
            _step_structure(value.get("steps"))
            if _runner_unknown(value.get("runs-on")):
                unknown.append("runner selection")
        jobs[job_id] = Job(job_id, tuple(needs), tuple(unknown))
    if any(dep not in jobs for job in jobs.values() for dep in job.needs):
        raise SimulationUnavailable("Dependency references a missing job.")
    return jobs


def _stages(jobs: dict[str, Job]) -> dict[str, int]:
    stages: dict[str, int] = {}
    visiting: set[str] = set()

    def stage(job_id: str) -> int:
        if job_id in stages:
            return stages[job_id]
        if job_id in visiting:
            raise SimulationUnavailable("Workflow dependency cycle.")
        visiting.add(job_id)
        stages[job_id] = 1 + max((stage(dep) for dep in jobs[job_id].needs), default=0)
        visiting.remove(job_id)
        return stages[job_id]

    for job_id in jobs:
        stage(job_id)
    return stages


def _descendants(jobs: dict[str, Job], root: str) -> set[str]:
    result = {root}
    while True:
        new = result | {job.id for job in jobs.values() if result.intersection(job.needs)}
        if new == result:
            return result
        result = new


def _project(jobs: dict[str, Job], outcomes: dict[str, Outcome]) -> tuple[JobProjection, ...]:
    stages = _stages(jobs)
    results: dict[str, JobProjection] = {}
    failed = {State.FAILURE, State.CANCELLED, State.SKIPPED, State.BLOCKED}
    for job_id in sorted(jobs, key=lambda key: (stages[key], key)):
        job = jobs[job_id]
        blocked_by = tuple(dep for dep in job.needs if results[dep].state in failed)
        awaiting = tuple(dep for dep in job.needs if results[dep].state not in failed | {State.SUCCESS})
        unknown_reasons = list(job.unknown)
        if any(results[dep].state == State.UNKNOWN for dep in job.needs):
            unknown_reasons.append("prerequisite semantics unknown")
        if job.unknown:
            # An explicit condition can override ordinary needs-success;
            # a matrix/reusable/approval may change semantics or cardinality.
            state = State.UNKNOWN
        elif blocked_by:
            state = State.BLOCKED
        elif unknown_reasons:
            state = State.UNKNOWN
        elif awaiting:
            state = State.AWAITING
        elif job_id in outcomes:
            state = State("scenario_" + outcomes[job_id].value)
        else:
            state = State.READY
        results[job_id] = JobProjection(
            job_id, job.needs, stages[job_id], state,
            blocked_by if state == State.BLOCKED else (), awaiting, tuple(unknown_reasons),
        )
    return tuple(results.values())


def simulate(source: PinnedWorkflow, scenario: Scenario) -> Simulation:
    """Compare one explicit scenario; no observed outcomes or live runner evidence."""
    root = _decode(source)
    jobs = _jobs(root)
    if (
        not isinstance(scenario.outcomes, tuple)
        or len(scenario.outcomes) > len(jobs)
        or any(
            not isinstance(pair, tuple) or len(pair) != 2
            or not isinstance(pair[0], str) or pair[0] not in jobs
            or not isinstance(pair[1], Outcome)
            for pair in scenario.outcomes
        )
        or len(set(pair[0] for pair in scenario.outcomes)) != len(scenario.outcomes)
    ):
        raise SimulationUnavailable("Scenario outcomes must be explicit, unique and refer to declared jobs.")
    outcomes = dict(scenario.outcomes)
    before = _project(jobs, outcomes)
    after = None
    affected: tuple[str, ...] = ()
    if scenario.add_dependency is not None:
        edge = scenario.add_dependency
        if (
            not isinstance(edge, tuple) or len(edge) != 2
            or any(not isinstance(key, str) or key not in jobs for key in edge)
            or edge[0] == edge[1]
        ):
            raise SimulationUnavailable("Propose a dependency between two different declared jobs.")
        upstream, downstream = edge
        if downstream in _descendants(jobs, upstream):
            raise SimulationUnavailable("The proposed dependency already exists directly or transitively.")
        if upstream in _descendants(jobs, downstream):
            raise SimulationUnavailable("The proposed dependency would create a cycle.")
        candidate = {**jobs, downstream: Job(
            downstream, (*jobs[downstream].needs, upstream), jobs[downstream].unknown,
        )}
        after = _project(candidate, outcomes)
        affected = tuple(sorted(_descendants(candidate, downstream)))
    return Simulation(
        source.repository,
        source.commit_sha,
        source.workflow_path,
        hashlib.sha256(source.source).hexdigest(),
        source.git_blob_oid,
        "declared_static_dry_run",
        False,
        scenario.outcomes,
        scenario.add_dependency,
        before,
        after,
        affected,
        (
            "Input outcomes are explicit scenario assumptions, not observed CI outcomes.",
            "Stages describe declared precedence, not time, runners, capacity or actual execution.",
            "Readiness assumes the workflow was triggered; filters, permissions and global controls are not evaluated.",
            "Structural validation covers a bounded subset, not GitHub runner or workflow validation.",
            "No steps, expressions, shell commands, secrets, runner platform or deployment are evaluated or executed.",
            "Unknown job controls are not resolved; proposed dependencies are graph-only, not safe-to-apply verdicts.",
            "Historical replay and actual validated runner execution are not implemented in this model.",
        ),
    )
