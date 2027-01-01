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


class UniqueLoader(yaml.BaseLoader):
    """Reject duplicate keys, tags, aliases and excessively complex mappings."""

    def construct_mapping(self, node, deep=False):
        result = {}
        for key, val in self.construct_pairs(node, deep=deep):
            if not isinstance(key, str) or key in result:
                raise SimulationUnavailable("Invalid or duplicate workflow key.")
            result[key] = val
        return result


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
        runner = value.get("runs-on")
        if not isinstance(runner, str) or "${{" in runner or not runner.strip():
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
            "Readiness assumes the workflow was triggered; events, permissions and global controls are not evaluated.",
            "No steps, expressions, shell commands, secrets, runner platform or deployment are evaluated or executed.",
            "Unknown job controls are not resolved; proposed dependencies are graph-only, not safe-to-apply verdicts.",
            "Historical replay and actual validated runner execution are not implemented in this model.",
        ),
    )
