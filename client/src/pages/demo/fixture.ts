/** Public synthetic fixture only: no API or GitHub calls. */
export type Scenario = "current" | "fixed" | "unknown";
export type Stage = "evidence" | "review" | "outcome";
export type Outcome = "exact" | "stale" | "unconfirmed";
export type DemoState = {
  scenario: Scenario;
  stage: Stage;
  acknowledged: boolean;
  outcome: Outcome;
};
export type DemoAction =
  | { type: "scenario"; scenario: Scenario }
  | { type: "review" }
  | { type: "acknowledge"; value: boolean }
  | { type: "approve" }
  | { type: "outcome"; outcome: Outcome }
  | { type: "reset" };

export const FAILED_SHA = "a842000000000000000000000000000000000000";
export const FIXED_SHA = "b842000000000000000000000000000000000000";
export const CANDIDATE_SHA = "c842000000000000000000000000000000000000";
export const WORKFLOW = ".github/workflows/ci.yml";
export const DIFF = "--- a/.github/workflows/ci.yml\n+++ b/.github/workflows/ci.yml\n@@ -7,1 +7,1 @@\n-        working-directory: ./server\n+        working-directory: ./client\n";
export const DIFF_SHA256 = "bf64250a30de90e3cfc06561270224bb6b1f5115fbc5b56b84801a8c4b2b0224";
export const INITIAL: DemoState = { scenario: "current", stage: "evidence", acknowledged: false, outcome: "exact" };

export const fixtures = {
  current: {
    title: "Current path defect", status: "CURRENT",
    description: "The failing path is still absent at the same remote revision.",
    remoteSha: FAILED_SHA, remoteDirectory: "./server",
    manifest: "server/package.json absent; client/package.json tracked",
    verdict: "Review one narrow repair. CI has not been rerun.",
  },
  fixed: {
    title: "Historical path fixed", status: "HISTORICAL_FIXED",
    description: "The later source already uses the correct tracked manifest.",
    remoteSha: FIXED_SHA, remoteDirectory: "./client",
    manifest: "client/package.json tracked and valid",
    verdict: "Do not duplicate the patch. The path condition is fixed; CI is unverified.",
  },
  unknown: {
    title: "Current state unknown", status: "NEEDS_VERIFICATION",
    description: "Remote revision or manifest evidence cannot be established.",
    remoteSha: null, remoteDirectory: "Unavailable",
    manifest: "No verified current-tree proof",
    verdict: "Abstain. Refresh evidence before proposing a change.",
  },
} as const;

export function demoReducer(state: DemoState, action: DemoAction): DemoState {
  switch (action.type) {
    case "scenario": return { ...INITIAL, scenario: action.scenario };
    case "reset": return { ...INITIAL, scenario: state.scenario };
    case "review": return state.scenario === "current" && state.stage === "evidence"
      ? { ...state, stage: "review", acknowledged: false } : state;
    case "acknowledge": return state.scenario === "current" && state.stage === "review"
      ? { ...state, acknowledged: action.value } : state;
    case "approve": return state.scenario === "current" && state.stage === "review" && state.acknowledged
      ? { ...state, stage: "outcome" } : state;
    case "outcome": return state.stage === "outcome" && state.scenario === "current"
      ? { ...state, outcome: action.outcome } : state;
  }
}
