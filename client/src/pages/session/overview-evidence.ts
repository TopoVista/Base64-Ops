import type { CommandCenterSnapshot } from "../../types/agent.type";

// Command-center evidence is a persisted snapshot. Neither its checkout nor
// an applicability result verifies today's remote branch. Approval entries can
// be persisted fallback records even when a canonical active lookup is empty.
export function describeOverviewEvidence(snapshot?: CommandCenterSnapshot | null) {
  const approvals = snapshot?.approvals;
  // Older snapshots can contain requests whose status was not serialized.
  const knownStatuses = new Set(["pending", "approved", "rejected", "approve", "edit", "reject", "invalidated", "executed", "failed"]);
  const approvalListKnown = Array.isArray(approvals) &&
    approvals.every((approval) => typeof approval.status === "string" && knownStatuses.has(approval.status));
  const recordedPendingApproval = approvals?.find((approval) => approval.status === "pending");
  const awaitingApproval = snapshot?.investigation?.status === "awaiting_approval";
  const approvalEmptyLabel = approvalListKnown
    ? "No pending approval request recorded in this snapshot. Active approval status is not verified."
    : "Approval request status is incomplete or unavailable in this snapshot. Active approval status is not verified.";
  const approvalMismatch = awaitingApproval && !recordedPendingApproval
    ? (approvalListKnown
        ? "The investigation awaited approval when recorded; no pending request is recorded in this snapshot."
        : "The investigation awaited approval when recorded; its active request status is not verified.")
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
  return { recordedPendingApproval, approvalEmptyLabel, approvalMismatch, recordedCiLabel, liveCiLabel, ciRevisionMismatch };
}
