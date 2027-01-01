import type { CommandCenterSnapshot } from "../../types/agent.type";

// Command-center evidence is a persisted snapshot. Neither its checkout nor
// an applicability result verifies today's remote branch.
export function describeOverviewEvidence(snapshot?: CommandCenterSnapshot | null) {
  const approvals = snapshot?.approvals;
  // Older snapshots can contain requests whose status was not serialized.
  const knownStatuses = new Set(["pending", "approved", "rejected", "approve", "edit", "reject", "invalidated", "executed", "failed"]);
  const approvalListKnown = Array.isArray(approvals) &&
    approvals.every((approval) => typeof approval.status === "string" && knownStatuses.has(approval.status));
  const pendingApproval = approvals?.find((approval) => approval.status === "pending");
  const awaitingApproval = snapshot?.investigation?.status === "awaiting_approval";
  const approvalEmptyLabel = approvalListKnown
    ? "No pending approval request in this snapshot. Read-only investigation never needs approval."
    : "Approval request status is incomplete or unavailable in this snapshot. Pending status is unknown.";
  const approvalMismatch = awaitingApproval && !pendingApproval
    ? (approvalListKnown
        ? "The investigation awaited approval when recorded; this snapshot contains no pending request."
        : "The investigation awaited approval when recorded; its active request status is unknown.")
    : null;
  const ci = snapshot?.ci;
  const recordedCiLabel = ci?.applicability === "current"
    ? "Failure condition present at recorded checkout"
    : ci?.applicability === "historical_fixed"
      ? "Identified condition corrected at recorded checkout"
      : ci?.applicability === "historical_needs_verification"
        ? "Historical condition needed verification"
        : "Assessment unavailable";
  const liveCiLabel = "Unknown — remote HEAD not verified";
  const ciRevisionMismatch = Boolean(ci?.current_head_sha && snapshot?.repository?.commit_sha &&
    ci.current_head_sha !== snapshot.repository.commit_sha);
  return { pendingApproval, approvalEmptyLabel, approvalMismatch, recordedCiLabel, liveCiLabel, ciRevisionMismatch };
}
