import { CANDIDATE_SHA, DIFF_SHA256, FAILED_SHA, fixtures, type DemoState } from "./fixture";

export const skill = {
  title: "Generate Test Cases From Requirements",
  version: "1.0.0",
  creator: "Souradeep Ghosh",
  url: "https://agensi.io/skills/generate-test-cases-from-requirements",
  execution: "local adaptation; no Agensi API or remote execution",
} as const;

type TestCase = {
  id: string;
  requirement: string;
  precondition: string;
  steps: string;
  expected: string;
  priority: "P0" | "P1";
  status: "NOT_RUN";
};

export function verificationPlan(state: DemoState) {
  const tests: TestCase[] = [
    { id: "T01", requirement: "R01: Bind the failed workflow to the authoritative current revision.",
      precondition: "Read-only access to failed run and current branch.",
      steps: "Compare immutable failed-workflow SHA, checkout path and current branch SHA.",
      expected: "If source provenance is missing or disputed, abstain.",
      priority: "P0", status: "NOT_RUN" },
    { id: "T02", requirement: "R02: Check whether the failing manifest path is still absent.",
      precondition: "Verified current tree; no dynamic checkout or prior workspace mutation.",
      steps: "Inspect the named directory and tracked package.json at the exact current revision.",
      expected: "Current defect: propose only the path repair. Already fixed or unknown: no patch.",
      priority: "P0", status: "NOT_RUN" },
    { id: "T03", requirement: "R03: Authorize only the reviewed change and revision.",
      precondition: "Current applicability established; exact candidate diff and message available.",
      steps: "Try approving without acknowledgement, then with a changed SHA or diff.",
      expected: "Refuse each missing or stale approval; require fresh exact review.",
      priority: "P0", status: "NOT_RUN" },
    { id: "T04", requirement: "R04: Distinguish delivery from verification.",
      precondition: "An authorized change has been attempted in an isolated test repository.",
      steps: "Compare returned base and head to the expected SHAs; simulate a lost acknowledgement.",
      expected: "Mismatch or timeout: report partial/uncertain; preserve attempted refs; no blind retry.",
      priority: "P0", status: "NOT_RUN" },
    { id: "T05", requirement: "R05: Verify only a trustworthy run for the exact candidate commit.",
      precondition: "Approved candidate delivered; matching CI run available.",
      steps: "Inspect exact head, workflow and conclusion; test queued and failed CI cases.",
      expected: "Queued, wrong commit or failed CI is not verified. Success requires observed exact run.",
      priority: "P0", status: "NOT_RUN" },
  ];
  const current = state.scenario === "current";
  const approved = current && state.stage === "outcome" && state.acknowledged;
  return {
    schema: "base64.synthetic-verification-plan.v1",
    source: skill,
    scope: "synthetic demo, not a real incident or executed test report",
    scenario: state.scenario,
    fixture: {
      applicability: fixtures[state.scenario].status,
      failedSha: FAILED_SHA,
      remoteSha: fixtures[state.scenario].remoteSha,
      reviewedDiffSha256: current && state.stage !== "evidence" ? DIFF_SHA256 : null,
      illustrativeApproval: approved,
      illustrativeCandidateSha: approved ? CANDIDATE_SHA : null,
      illustrativeOutcome: approved ? state.outcome : null,
    },
    openQuestions: [
      "TBD: Real CI job, exact checkout configuration, and matching run conclusion.",
      ...(state.scenario === "unknown" ? ["TBD: Authoritative remote revision and tree proof before applicability."] : []),
    ],
    tests,
    coverage: tests.map(test => ({ requirement: test.requirement.split(":")[0], tests: [test.id] })),
    externalActionsExecuted: 0,
    testsExecuted: 0,
    approvalEffect: "none",
  };
}
