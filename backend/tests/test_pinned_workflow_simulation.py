import hashlib
from pathlib import Path

import pytest

from app.services.pinned_workflow_simulation import (
    Outcome,
    PinnedWorkflow,
    Scenario,
    SimulationUnavailable,
    State,
    simulate,
)

PIN = "ebd688c4cee6ef09e8111b9e30edc00f7b722f95"
BLOB = "95e6676f69b058cf59293602876166cc3b91846e"
FIXTURE = Path(__file__).parent / "fixtures/pinned_workflow_simulation/base64-ebd688c4-ci.yml"


def source(raw: str) -> PinnedWorkflow:
    data = raw.encode()
    oid = hashlib.sha1(b"blob " + str(len(data)).encode() + b"\0" + data).hexdigest()
    return PinnedWorkflow("fixture/example", "1" * 40, ".github/workflows/checks.yml", oid, data)


def rows(result, side="before"):
    return {job.id: job for job in getattr(result, side)}


def test_exact_real_public_base64_workflow_failure_scenario_changes_only_projection():
    original = FIXTURE.read_bytes()
    pin = PinnedWorkflow("TopoVista/Base64-Ops", PIN, ".github/workflows/ci.yml", BLOB, original)
    result = simulate(pin, Scenario(
        (("backend-unit-tests", Outcome.FAILURE),),
        ("backend-unit-tests", "frontend-build"),
    ))
    before, after = rows(result), rows(result, "after")
    assert result.mode == "declared_static_dry_run"
    assert result.executed is False
    assert result.source_sha256 == "8c9a4cfcaca5ce90e935a1cbab40b72c9ed1522736ca7d18ed4499d5132da0b0"
    assert result.commit_sha == PIN
    assert result.affected_jobs == ("frontend-build",)
    assert before["frontend-build"].state == State.READY
    assert before["frontend-build"].declared_stage == 1
    assert after["frontend-build"].state == State.BLOCKED
    assert after["frontend-build"].blocked_by == ("backend-unit-tests",)
    assert after["frontend-build"].declared_stage == 2
    assert before["deterministic-evals"] == after["deterministic-evals"]
    assert before["backend-unit-tests"].state == State.FAILURE
    assert FIXTURE.read_bytes() == original


BASE = """on: workflow_dispatch
jobs:
  lint:
    runs-on: ubuntu-latest
    steps: [{run: echo never execute}]
  test:
    runs-on: ubuntu-latest
    steps: [{run: echo fixture}]
  build:
    runs-on: ubuntu-latest
    steps: [{run: echo fixture}]
    needs: test
  deploy:
    runs-on: ubuntu-latest
    steps: [{run: echo fixture}]
    needs: build
"""


def test_unassigned_outcomes_are_not_invented():
    result = simulate(source(BASE), Scenario((), ("lint", "build")))
    before, after = rows(result), rows(result, "after")
    assert before["lint"].state == State.READY
    assert before["test"].state == State.READY
    assert before["build"].state == State.AWAITING
    assert after["build"].awaiting == ("test", "lint")
    assert after["deploy"].state == State.AWAITING
    assert result.affected_jobs == ("build", "deploy")
    assert not result.executed


def test_explicit_success_and_failure_propagate_downstream_after_edge():
    result = simulate(source(BASE), Scenario(
        (("lint", Outcome.FAILURE), ("test", Outcome.SUCCESS), ("build", Outcome.SUCCESS)),
        ("lint", "build"),
    ))
    before, after = rows(result), rows(result, "after")
    assert before["build"].state == State.SUCCESS
    assert before["deploy"].state == State.READY
    assert after["build"].state == State.BLOCKED
    assert after["deploy"].state == State.BLOCKED
    assert after["deploy"].blocked_by == ("build",)


@pytest.mark.parametrize("outcome", (Outcome.CANCELLED, Outcome.SKIPPED))
def test_explicit_non_success_blocks_default_dependency(outcome):
    result = simulate(source(BASE), Scenario((("test", outcome),)))
    assert rows(result)["build"].state == State.BLOCKED
    assert rows(result)["deploy"].state == State.BLOCKED


def test_conditional_matrix_reusable_dynamic_approval_remain_unknown():
    data = """on: workflow_dispatch
jobs:
  failed:
    runs-on: ubuntu-latest
    steps: [{run: echo fixture}]
  conditional:
    if: always()
    needs: failed
    runs-on: ubuntu-latest
    steps: [{run: echo fixture}]
  matrix:
    runs-on: ubuntu-latest
    steps: [{run: echo fixture}]
    strategy:
      matrix:
        node: [18, 22]
  reusable:
    uses: ./.github/workflows/reusable.yml
  dynamic:
    runs-on: ${{ inputs.runner }}
    steps: [{run: echo fixture}]
  approval:
    runs-on: ubuntu-latest
    steps: [{run: echo fixture}]
    environment: production
  output:
    runs-on: ubuntu-latest
    steps: [{run: echo fixture}]
    needs: conditional
"""
    result = simulate(source(data), Scenario((("failed", Outcome.FAILURE),)))
    actual = rows(result)
    assert actual["failed"].state == State.FAILURE
    for key in ("conditional", "matrix", "reusable", "dynamic", "approval", "output"):
        assert actual[key].state == State.UNKNOWN
        assert actual[key].unknown_reasons


@pytest.mark.parametrize("edge", (("build", "test"), ("test", "deploy"), ("test", "build"), ("x", "build")))
def test_invalid_or_redundant_proposed_edges(edge):
    with pytest.raises(SimulationUnavailable):
        simulate(source(BASE), Scenario((), edge))


@pytest.mark.parametrize("data", (
    "on: push\njobs: {a: {runs-on: ubuntu, steps: [{run: echo fixture}], needs: b}}",
    "on: push\njobs: {a: {runs-on: ubuntu, steps: [{run: echo fixture}], needs: a}}",
    "on: push\njobs: {a: {runs-on: ubuntu, steps: [{run: echo fixture}], needs: [a,a]}}",
    "on: push\njobs: {a: {runs-on: ubuntu, steps: [{run: echo fixture}], needs: '${{ inputs.job }}'}}",
    "jobs: {a: {runs-on: ubuntu}, a: {runs-on: mac}}",
    "jobs: {a: &anchor {runs-on: ubuntu}, b: *anchor}",
    "jobs: {a: !unsafe {runs-on: ubuntu}}",
    "jobs: {a: {runs-on: ubuntu}}\n---\nother: x",
))
def test_unsupported_graph_is_not_simulated(data):
    with pytest.raises(SimulationUnavailable):
        simulate(source(data), Scenario(()))


def test_corrupted_source_blob_rejected():
    pin = source(BASE)
    altered = PinnedWorkflow(pin.repository, pin.commit_sha, pin.workflow_path, pin.git_blob_oid, pin.source+b" ")
    with pytest.raises(SimulationUnavailable, match="Git blob"):
        simulate(altered, Scenario(()))


@pytest.mark.parametrize("outcomes", (
    (("missing", Outcome.SUCCESS),),
    (("lint", Outcome.SUCCESS), ("lint", Outcome.FAILURE)),
    (("lint", "success"),),
))
def test_outcome_assumptions_require_valid_explicit_identity(outcomes):
    with pytest.raises(SimulationUnavailable):
        simulate(source(BASE), Scenario(outcomes))



@pytest.mark.parametrize("data", (
    "jobs: {a: {runs-on: ubuntu}}",
    "on: push\njobs: {a: {runs-on: ubuntu}}",
    "on: push\njobs: {a: {runs-on: false, steps: [{run: echo fixture}]}}",
    "on: push\njobs: {a: {runs-on: 12, steps: [{run: echo fixture}]}}",
    "on: push\njobs: {a: {runs-on: [ubuntu, false], steps: [{run: echo fixture}]}}",
    "on: push\njobs: {a: {runs-on: ubuntu, arbitrary: true, steps: [{run: echo fixture}]}}",
    "on: push\njobs: {a: {runs-on: ubuntu, steps: []}}",
    "on: push\njobs: {a: {runs-on: ubuntu, steps: [{run: false}]}}",
    "on: push\njobs: {a: {runs-on: ubuntu, steps: [{name: only name}]}}",
    "on: push\njobs: {a: {runs-on: ubuntu, steps: [{run: echo fixture, uses: a/b@v1}]}}",
    "on: push\njobs: {a: {runs-on: ubuntu, steps: [{run: echo fixture, bogus: true}]}}",
    "on: false\njobs: {a: {runs-on: ubuntu, steps: [{run: echo fixture}]}}",
    "on: arbitrary\njobs: {a: {runs-on: ubuntu, steps: [{run: echo fixture}]}}",
    "on: [push, false]\njobs: {a: {runs-on: ubuntu, steps: [{run: echo fixture}]}}",
    "on: {push: {unknown: [main]}}\njobs: {a: {runs-on: ubuntu, steps: [{run: echo fixture}]}}",
    "on: push\njobs: {a: {uses: ./some/workflow.yml}}",
    "on: push\njobs: {a: {runs-on: ubuntu, steps: [{uses: nonsense}]}}",
    "on: push\njobs: {a: {runs-on: {labels: {group: invalid}}, steps: [{run: echo fixture}]}}",
    "on: {push: {paths: [a], paths-ignore: [b]}}\njobs: {a: {runs-on: ubuntu, steps: [{run: echo fixture}]}}",
    "on: workflow_run\njobs: {a: {runs-on: ubuntu, steps: [{run: echo fixture}]}}",
    "on: push\nunknown: x\njobs: {a: {runs-on: ubuntu, steps: [{run: echo fixture}]}}",
    "on: push\njobs: {a: {uses: ./.github/workflows/a.yml, runs-on: ubuntu}}",
))
def test_structurally_invalid_workflow_never_reports_ready(data):
    with pytest.raises(SimulationUnavailable):
        simulate(source(data), Scenario(()))


def test_static_runner_label_array_is_declared_ready_not_runner_verified():
    data = """on: [push, pull_request]
jobs:
  check:
    runs-on: [self-hosted, linux, x64]
    steps: [{uses: actions/checkout@v4}]
"""
    result = simulate(source(data), Scenario(()))
    assert rows(result)["check"].state == State.READY
    assert result.executed is False


def test_group_runner_and_dynamic_label_remain_unknown():
    data = """on: workflow_dispatch
jobs:
  check:
    runs-on: {group: private, labels: linux}
    steps: [{run: echo fixture}]
  dynamic:
    runs-on: [self-hosted, "${{ inputs.runner }}"]
    steps: [{run: echo fixture}]
"""
    result = simulate(source(data), Scenario(()))
    assert rows(result)["check"].state == State.UNKNOWN
    assert rows(result)["dynamic"].state == State.UNKNOWN
