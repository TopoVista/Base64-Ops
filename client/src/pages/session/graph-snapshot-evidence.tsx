import type { EngineeringGraphStatus } from "@/lib/api";

type SnapshotState =
  | { phase: "pending" }
  | { phase: "error" }
  | { phase: "unavailable" }
  | { phase: "available"; snapshot: EngineeringGraphStatus };

const count = (value?: number) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value.toLocaleString("en-US")
    : "Unknown";

/** Stored facts only: no network, remote HEAD inference, or graph mutations. */
export function GraphSnapshotEvidence({ state }: { state: SnapshotState }) {
  if (state.phase !== "available") {
    const message = {
      pending: "Loading stored engineering graph metadata.",
      error: "Stored graph metadata could not be retrieved. The file-import graph is a separate view; its revision is not established here.",
      unavailable: "No stored engineering graph snapshot is available. The file-import graph is a separate view; its revision is not established here.",
    }[state.phase];
    return <p role="status" className="text-sm leading-6 text-muted-foreground">{message}</p>;
  }
  const snapshot = state.snapshot;
  const coverage = snapshot.coverage;
  const sha = snapshot.commit_sha;
  const exactSha = sha && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(sha) ? sha : null;
  const builtAt = snapshot.built_at ? new Date(snapshot.built_at) : null;
  const limits = [...new Set([...(snapshot.limitations ?? []), ...(coverage?.limitations ?? [])])];
  return (
    <div className="min-w-0 space-y-4 text-sm" aria-label="Stored graph evidence">
      <p className="text-xs leading-5 text-muted-foreground">
        Recorded static analysis. Not a live dependency map or proof of current remote HEAD.
        The file-import graph below is separate; this metadata describes the stored engineering snapshot only.
      </p>
      <dl className="grid min-w-0 gap-3 sm:grid-cols-2">
        <div className="min-w-0 sm:col-span-2">
          <dt className="text-xs text-muted-foreground">Stored snapshot revision</dt>
          <dd className="mt-1 select-all break-all font-mono text-xs text-foreground">
            {exactSha ?? "Exact revision unknown"}
          </dd>
          <dd className="mt-1 break-all text-xs text-muted-foreground">
            Branch: {snapshot.branch || "Unknown"} · Built: {builtAt && !Number.isNaN(builtAt.getTime()) ? builtAt.toISOString() : "Unknown"}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Recorded static facts</dt>
          <dd className="mt-1 font-medium text-foreground">
            {count(snapshot.node_count)} nodes · {count(snapshot.edge_count)} relationships
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Recorded parsing coverage</dt>
          <dd className="mt-1 text-foreground">
            {coverage ? `${count(coverage.parsed_files)} of ${count(coverage.scanned_files)} scanned files parsed` : "Unknown — coverage not recorded"}
          </dd>
          {coverage && <dd className="mt-1 text-xs text-muted-foreground">
            {count(coverage.skipped_files)} skipped · {count(coverage.unsupported_files)} unsupported
            {coverage.truncated === true ? " · Scan capped" : ""}
          </dd>}
        </div>
      </dl>
      {limits.length > 0 && <p className="break-words text-xs leading-5 text-muted-foreground">{limits.join(" ")}</p>}
    </div>
  );
}
