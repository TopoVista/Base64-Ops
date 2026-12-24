import pytest

from app.services.ci_applicability import CIFailureApplicability as Status
from app.services.ci_applicability import assess_workflow_path, npm_missing_manifest, npm_missing_manifest_path


def assess(failed, current, *, job=None, step=None, present=(), proof=True, missing=True, head="b" * 40):
    return assess_workflow_path(
        failed_workflow=failed,
        current_workflow=current,
        failed_run_sha="a" * 40,
        current_head_sha=head,
        failed_job_name=job,
        failed_step_name=step,
        missing_package_json=missing,
        current_manifest_exists=(lambda path: path in present) if proof else None,
        repository_full_name="owner/repo",
        run_event="push",
        failed_manifest_path="/home/runner/work/repo/repo/server/package.json",
    )


def single(directory):
    return f"""jobs:
  ci:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npm ci
        working-directory: ./{directory}
"""


SERVER = single("server")
CLIENT = single("client")


def workflow(first, second):
    return f"""jobs:
  unrelated:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Setup
        run: npm ci
        working-directory: ./{first}
  failing:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Install
        run: npm ci
        working-directory: ./{second}
"""


@pytest.mark.parametrize(
    ("old", "new", "kwargs", "expected"),
    [
        (SERVER, SERVER, {}, Status.CURRENT),
        (SERVER, CLIENT, {"present": ("client/package.json",)}, Status.HISTORICAL_FIXED),
        (SERVER, None, {}, Status.HISTORICAL_NEEDS_VERIFICATION),
        (SERVER, CLIENT, {"head": None}, Status.HISTORICAL_NEEDS_VERIFICATION),
        (SERVER, "working-directory: ./does-not-exist", {}, Status.HISTORICAL_NEEDS_VERIFICATION),
        (workflow("one", "server"), workflow("two", "server"), {"job": "failing", "step": "Install"}, Status.CURRENT),
        (
            workflow("one", "server"),
            workflow("one", "client"),
            {"job": "failing", "step": "Install", "present": ("client/package.json",)},
            Status.HISTORICAL_FIXED,
        ),
        (SERVER, "run: npm test", {}, Status.HISTORICAL_NEEDS_VERIFICATION),
        (workflow("one", "server"), workflow("two", "server"), {}, Status.HISTORICAL_NEEDS_VERIFICATION),
        (SERVER, CLIENT, {"proof": False}, Status.HISTORICAL_NEEDS_VERIFICATION),
        (SERVER, CLIENT, {"missing": False}, Status.HISTORICAL_NEEDS_VERIFICATION),
        (SERVER, SERVER, {"present": ("server/package.json",)}, Status.HISTORICAL_NEEDS_VERIFICATION),
        ("name: CI\n" + SERVER, "name: Renamed CI\n" + SERVER, {}, Status.CURRENT),
        (
            SERVER,
            "working-directory: ../outside",
            {"present": ("outside/package.json",)},
            Status.HISTORICAL_NEEDS_VERIFICATION,
        ),
        (SERVER, "working-directory: ${{ matrix.dir }}", {}, Status.HISTORICAL_NEEDS_VERIFICATION),
        (SERVER, "working-directory: ./client\nworking-directory: ./other", {}, Status.HISTORICAL_NEEDS_VERIFICATION),
    ],
)
def test_historical_applicability(old, new, kwargs, expected):
    assert assess(old, new, **kwargs).status == expected


def test_npm_missing_manifest_requires_actual_signal():
    assert npm_missing_manifest("npm ERR! enoent ENOENT: no such file or directory, open '/repo/server/package.json'")
    assert not npm_missing_manifest("npm ERR! failed to install dependencies")
    assert not npm_missing_manifest("ERROR no such file: unrelated.txt")


def test_reported_manifest_path_must_match_selected_directory():
    result = assess_workflow_path(
        failed_workflow=SERVER,
        current_workflow=CLIENT,
        failed_run_sha="a" * 40,
        current_head_sha="b" * 40,
        missing_package_json=True,
        failed_manifest_path="/repo/another/package.json",
        current_manifest_exists=lambda _: True,
    )
    assert result.status == Status.HISTORICAL_NEEDS_VERIFICATION


def test_missing_package_path_extraction_is_unique():
    first = "error ENOENT: open '/repo/server/package.json'"
    assert npm_missing_manifest_path(first) == "/repo/server/package.json"
    assert npm_missing_manifest_path(first + "\n" + "error ENOENT: open '/repo/else/package.json'") is None


def test_changed_command_does_not_prove_same_failed_step():
    old = workflow("one", "server")
    new = workflow("one", "client").replace("run: npm ci", "run: npm install")
    result = assess(old, new, job="failing", step="Install", present=("client/package.json",))
    assert result.status == Status.HISTORICAL_NEEDS_VERIFICATION


@pytest.mark.parametrize(
    "mutated",
    [
        CLIENT.replace("actions/checkout@v4", "actions/checkout@v4\n        with:\n          ref: " + "a" * 40),
        CLIENT.replace("actions/checkout@v4", "actions/checkout@v4\n        with:\n          repository: foreign/repo"),
        CLIENT.replace("actions/checkout@v4", "actions/checkout@v4\n        with:\n          path: src"),
        CLIENT.replace("actions/checkout@v4", "actions/checkout@v4\n        with:\n          ref: ${{ github.ref }}"),
        CLIENT.replace("      - uses: actions/checkout@v4\n", ""),
        CLIENT.replace("      - run: npm ci", "      - run: rm client/package.json\n      - run: npm ci"),
        CLIENT.replace("    runs-on:", "    if: false\n    runs-on:"),
    ],
)
def test_checkout_provenance_abstains(mutated):
    assert assess(SERVER, mutated, present=("client/package.json",)).status == Status.HISTORICAL_NEEDS_VERIFICATION


def test_foreign_absolute_path_abstains():
    assert (
        assess_workflow_path(
            failed_workflow=SERVER,
            current_workflow=CLIENT,
            failed_run_sha="a" * 40,
            current_head_sha="b" * 40,
            repository_full_name="owner/repo",
            run_event="push",
            missing_package_json=True,
            failed_manifest_path="/tmp/foreign/server/package.json",
            current_manifest_exists=lambda _: True,
        ).status
        == Status.HISTORICAL_NEEDS_VERIFICATION
    )


def test_dynamic_checkout_non_ref_option_is_not_authoritative():
    mutated = CLIENT.replace(
        "actions/checkout@v4", "actions/checkout@v4\n        with:\n          fetch-depth: ${{ inputs.depth }}"
    )
    assert assess(SERVER, mutated, present=("client/package.json",)).status == Status.HISTORICAL_NEEDS_VERIFICATION
