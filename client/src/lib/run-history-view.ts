import type { HistoricalRun } from "../types/session.type";

export type HistoryKind = HistoricalRun["kind"] | "all";
export type HistoryEvidence = "all" | "with-evidence" | "no-evidence" | "unknown";
export type HistoryFilters = { query: string; kind: HistoryKind; evidence: HistoryEvidence };

const clean = (value: unknown): string => typeof value === "string" ? value : "";
const count = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
export function evidenceCount(run: HistoricalRun): number | null { return count(run.evidence_count); }

export function filterHistory(runs: readonly HistoricalRun[], filters: HistoryFilters): HistoricalRun[] {
  const query = filters.query.trim().toLocaleLowerCase();
  return runs.filter(run => {
    if (filters.kind !== "all" && run.kind !== filters.kind) return false;
    const evidence = evidenceCount(run);
    if (filters.evidence === "with-evidence" && !(evidence !== null && evidence > 0)) return false;
    if (filters.evidence === "no-evidence" && evidence !== 0) return false;
    if (filters.evidence === "unknown" && evidence !== null) return false;
    if (!query) return true;
    return [run.title, run.run_id, run.status, run.kind, run.ci_run_id == null ? "" : String(run.ci_run_id)]
      .some(value => clean(value).toLocaleLowerCase().includes(query));
  });
}

export function summarizeHistory(runs: readonly HistoricalRun[]) {
  return {
    loaded: runs.length,
    withEvidence: runs.filter(run => (evidenceCount(run) ?? 0) > 0).length,
    noEvidence: runs.filter(run => evidenceCount(run) === 0).length,
    unknownEvidence: runs.filter(run => evidenceCount(run) === null).length,
  };
}

export function selectComparableRuns(runs: readonly HistoricalRun[], chosen: readonly string[]) {
  // Re-resolve both IDs against the current result; never retain a stale record.
  if (chosen.length !== 2 || chosen[0] === chosen[1]) return null;
  const left = runs.filter(run => run.run_id === chosen[0]);
  const right = runs.filter(run => run.run_id === chosen[1]);
  if (left.length !== 1 || right.length !== 1) return null;
  return [left[0], right[0]] as const;
}
