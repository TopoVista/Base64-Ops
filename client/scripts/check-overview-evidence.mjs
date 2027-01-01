import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describeOverviewEvidence } from "../src/pages/session/overview-evidence.ts";
const snapshot = (overrides = {}) => ({
  repository: { commit_sha: "checkout-b" },
  ci: { head_sha: "failed-a", current_head_sha: "checkout-a", applicability: "current" },
  investigation: { status: "awaiting_approval" },
  approvals: [], ...overrides,
});
test("historical CI condition does not claim live status for mismatched checkouts", () => {
  const result = describeOverviewEvidence(snapshot());
  assert.equal(result.recordedCiLabel, "Failure condition present at recorded checkout");
  assert.equal(result.liveCiLabel, "Unknown — remote HEAD not verified");
  assert.equal(result.ciRevisionMismatch, true);
});
test("matching recorded checkout still cannot prove remote HEAD", () => {
  const result = describeOverviewEvidence(snapshot({repository: {commit_sha: "checkout-a"}}));
  assert.equal(result.liveCiLabel, "Unknown — remote HEAD not verified");
  assert.equal(result.ciRevisionMismatch, false);
});
test("historical fixed or unverified findings remain historical", () => {
  const fixed = describeOverviewEvidence(snapshot({ci: {applicability: "historical_fixed"}}));
  assert.match(fixed.recordedCiLabel, /corrected at recorded checkout/);
  assert.match(fixed.liveCiLabel, /Unknown/);
  assert.match(describeOverviewEvidence(snapshot({ci: {applicability: "historical_needs_verification"}})).recordedCiLabel, /needed verification/);
  assert.equal(describeOverviewEvidence({}).recordedCiLabel, "Assessment unavailable");
});
test("recorded awaiting approval is not a pending request if all requests are terminal", () => {
  const result = describeOverviewEvidence(snapshot({approvals: [{status: "approved"},{status: "invalidated"}]}));
  assert.equal(result.recordedPendingApproval, undefined);
  assert.match(result.approvalMismatch, /no pending request is recorded/);
  assert.match(result.approvalEmptyLabel, /No pending approval request recorded in this snapshot/);
});
test("missing or incomplete approval list does not become a negative assertion", () => {
  const result = describeOverviewEvidence(snapshot({approvals: undefined}));
  assert.match(result.approvalEmptyLabel, /not verified/);
  assert.match(result.approvalMismatch, /not verified/);
  assert.match(describeOverviewEvidence(snapshot({approvals: [{}]})).approvalEmptyLabel, /not verified/);
});
test("recorded pending approval remains visible but does not establish active status for any investigation result", () => {
  const pending = {status: "pending", summary: "Review exact diff"};
  for (const status of ["awaiting_approval", "complete", "failed"]) {
    const result = describeOverviewEvidence(snapshot({investigation: {status}, approvals: [{status: "approved"}, pending]}));
    assert.equal(result.recordedPendingApproval, pending);
    assert.equal(result.approvalMismatch, null);
  }
});
test("Overview wires historical claims and pending link into the rendered entry point", () => {
  const source = readFileSync(new URL("../src/pages/session/index.tsx", import.meta.url), "utf8");
  const overview = source.split("function Overview(")[1].split("function PipelinesLegacy(")[0];
  assert.match(overview, /describeOverviewEvidence\(s\)/);
  assert.match(overview, /Recorded applicability:/);
  assert.match(overview, /Live applicability:/);
  assert.doesNotMatch(overview, /Current status:/);
  assert.match(overview, /evidence\.approvalMismatch/);
  assert.match(overview, /evidence\.approvalEmptyLabel/);
  assert.match(overview, /Recorded request marked pending/);
  assert.match(overview, / Active approval status is not verified/);
  assert.match(overview, /View recorded run history/);
  assert.doesNotMatch(overview, /Review exact change|\/changes\x60/);
  assert.match(overview, /grid-cols-1/);
  assert.match(overview, /break-words/);
});
