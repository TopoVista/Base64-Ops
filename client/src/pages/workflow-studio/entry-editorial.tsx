import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { postAuthRedirectQuery } from "@/lib/auth-redirect";
import { ArrowRight, GitCompare, Plus, ShieldCheck } from "lucide-react";
import { compareWorkflows, type Review } from "./source-compare";
import { SYNTHETIC_BASE, SYNTHETIC_HEAD } from "./source-compare-fixture";
import "./entry-editorial.css";

function FixtureEvidence() {
  const [result, setResult] = useState<Review | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    void compareWorkflows(SYNTHETIC_BASE, SYNTHETIC_HEAD).then(
      (review) => { if (active) setResult(review); },
      () => { if (active) setFailed(true); },
    );
    return () => { active = false; };
  }, []);
  const changes = result?.changes;
  const change = changes?.[0];
  const previous = result?.base.jobs?.find((job) => job.id === change?.id);
  const candidate = result?.head.jobs?.find((job) => job.id === change?.id);
  const edgesAdded = result?.edgesAdded;
  const impact = result?.impact;
  const usable = result && changes && change && previous && candidate && edgesAdded && impact;

  return (
    <section className="be-proof" aria-label="Computed synthetic workflow comparison">
      <header className="be-proof-top">
        <div><GitCompare size={20} aria-hidden="true"/><h2>Local comparison</h2></div>
        <span>Synthetic example</span>
      </header>
      {failed || (result && !usable) ? (
        <p role="status" className="be-proof-status">Comparison unavailable. Open the review tool to inspect the sample.</p>
      ) : !usable ? (
        <p role="status" className="be-proof-status">Comparing the bundled workflow files locally.</p>
      ) : (
        <div className="be-proof-body">
          <div className="be-result">
            <h3>{changes.length} changed job{changes.length === 1 ? "" : "s"}</h3>
            <span><code>{change.id}</code> · {change.fields.join(", ")}</span>
          </div>
          <div className="be-diff" aria-label="Normalized declared prerequisites">
            <div><span>Base · normalized needs</span><code>{previous.id}:<br/>needs: {previous.needs.length ? JSON.stringify(previous.needs) : "[]"}</code></div>
            <div><span>Candidate · normalized needs</span><code>{candidate.id}:<br/>needs: {JSON.stringify(candidate.needs)}</code></div>
          </div>
          <div className="be-proof-edge">
            <Plus size={17} aria-hidden="true"/>
            <div><strong>Added declared dependencies</strong><code>{edgesAdded.map(edge => edge.from + " → " + edge.to).join(", ") || "None"}</code></div>
          </div>
          <div className="be-reach">
            <span>Candidate downstream review</span>
            <code>{impact.head.join(", ") || "None"}</code>
          </div>
          <details className="be-provenance">
            <summary>Exact local file hashes</summary>
            <dl>
              <dt>Base SHA-256</dt><dd><code>{result.base.sha256}</code></dd>
              <dt>Candidate SHA-256</dt><dd><code>{result.head.sha256}</code></dd>
            </dl>
          </details>
        </div>
      )}
      <p className="be-proof-limit"><ShieldCheck size={17} aria-hidden="true"/>Declared relationships only. No execution or verified remote revision.</p>
    </section>
  );
}

export function EntryEditorial() {
  return (
    <section className="be-entry" aria-labelledby="base64-entry-title">
      <div className="be-entry-inner">
        <div className="be-intro">
          <h1 id="base64-entry-title">Recover failed CI with a reviewable plan.</h1>
          <p>Investigate a failed run in its repository context, review source-backed findings and proposed changes, and decide what gets approved.</p>
          <div className="be-actions">
            <Link className="be-cta" to={`/sign-in${postAuthRedirectQuery("/new")}`} reloadDocument>Open repository workspace <ArrowRight size={19} aria-hidden="true"/></Link>
            <Link className="be-secondary" to="/source-graph/compare">Compare local workflow files <ArrowRight size={15} aria-hidden="true"/></Link>
            <Link className="be-lab" to="/#local-simulator">Try the synthetic lab</Link>
          </div>
        </div>
        <FixtureEvidence/>
        <ol className="be-flow" aria-label="Repository investigation process">
          <li><span>01</span><div><strong>Investigate</strong><small>Repository and failed-run evidence</small></div></li>
          <li><span>02</span><div><strong>Review</strong><small>Source context and proposed repair</small></div></li>
          <li><span>03</span><div><strong>Decide</strong><small>Explicit human approval</small></div></li>
        </ol>
      </div>
    </section>
  );
}
