import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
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
          <h1 id="base64-entry-title">Review CI changes before they run.</h1>
          <p>Compare two workflow revisions, see what changed in their declared jobs and dependencies, and retain an exact local review receipt.</p>
          <div className="be-actions">
            <Link className="be-cta" to="/source-graph/compare">Review workflow revisions <ArrowRight size={19} aria-hidden="true"/></Link>
            <Link className="be-secondary" to="/new">Private workspace <ArrowRight size={15} aria-hidden="true"/></Link>
          </div>
        </div>
        <FixtureEvidence/>
        <figure className="be-art">
          <img src="/images/base64-workflow-editorial.webp" width="960" height="540" alt="" loading="eager" decoding="async"/>
          <figcaption>Concept illustration · Not an actual workflow topology</figcaption>
        </figure>
      </div>
    </section>
  );
}
