// Display only: these labels do not authorize or invoke actions.
export function evidenceRetentionLabel(evidence: readonly unknown[] | null | undefined): string {
  return Array.isArray(evidence) ? (evidence.length ? "Evidence retained in recorded snapshot." : "No evidence retained in recorded snapshot.") : "Evidence retention status unavailable.";
}
export function investigationLimitLabel(investigation: { limitations?: readonly string[] } | null | undefined): string {
  if (!investigation || !Array.isArray(investigation.limitations)) return "Investigation limitations unavailable.";
  return investigation.limitations.length ? `${investigation.limitations.length} limitation(s) listed in the recorded investigation.` : "No limitations listed in the recorded investigation. Completeness is not established.";
}
export function recordedProposalLabel(blockedReason?: string): string {
  return blockedReason ? "Proposal recorded · repair unavailable" : "Proposal recorded · verification separate";
}
