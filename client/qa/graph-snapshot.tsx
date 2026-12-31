import { useState } from "react";
import { createRoot } from "react-dom/client";
import { GraphSnapshotEvidence } from "../src/pages/session/graph-snapshot-evidence";
import type { EngineeringGraphStatus } from "../src/lib/api";
import "../src/index.css";

const snapshot: EngineeringGraphStatus = {
  available: true,
  commit_sha: "12abcdef3456789012abcdef3456789012abcdef",
  branch: "main",
  built_at: "2026-12-31T12:00:00Z",
  node_count: 139,
  edge_count: 166,
  coverage: { scanned_files: 97, parsed_files: 43, skipped_files: 1, unsupported_files: 53, truncated: false, limitations: ["Static parser only."] },
  limitations: ["Static parser only."],
};
function App() {
  const [scenario, setScenario] = useState("available");
  return <main className="mx-auto max-w-4xl p-4">
    <h1>Synthetic stored graph metadata</h1>
    <label>Scenario<select value={scenario} onChange={e => setScenario(e.target.value)}>
      {["available", "unknown", "zero", "pending", "error", "unavailable"].map(v => <option key={v}>{v}</option>)}
    </select></label>
    <section aria-label="Engineering graph snapshot" className="review-workspace-panel mt-4 min-w-0">
      <GraphSnapshotEvidence state={
        scenario === "pending" ? { phase: "pending" } : scenario === "error" ? { phase: "error" }
          : scenario === "unavailable" ? { phase: "unavailable" }
          : { phase: "available", snapshot: scenario === "unknown" ? { ...snapshot, commit_sha: undefined, coverage: undefined }
            : scenario === "zero" ? { ...snapshot, coverage: { scanned_files: 0, parsed_files: 0, skipped_files: 0, unsupported_files: 0, truncated: false, limitations: [] } } : snapshot }
      }/>
    </section>
  </main>;
}
createRoot(document.getElementById("root")!).render(<App />);
