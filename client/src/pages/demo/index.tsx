import { ArrowRight, Check, ChevronLeft, FileCode2, GitBranch, ShieldCheck } from "lucide-react";
import { useEffect, useReducer, useRef } from "react";
import {
  CANDIDATE_SHA, DIFF_SHA256, FAILED_SHA, FIXED_SHA, INITIAL, WORKFLOW, demoReducer, fixtures,
} from "./fixture";
import type { Outcome, Scenario } from "./fixture";
import VerificationPlan from "./VerificationPlan";

const scenarioKeys: Scenario[] = ["current", "fixed", "unknown"];
const outcomeOptions: { id: Outcome; title: string }[] = [
  { id: "exact", title: "Exact PR response" },
  { id: "stale", title: "PR base advanced" },
  { id: "unconfirmed", title: "Push unconfirmed" },
];
const buttonClass = "inline-flex min-h-11 items-center justify-center gap-2 rounded-md px-4 py-2 text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-300";

function Revision({ label, sha }: { label: string; sha: string | null }) {
  return <div className="min-w-0"><dt className="text-xs font-semibold text-slate-400">{label}</dt>
    <dd className="mt-1 break-all font-mono text-xs leading-5 text-slate-200">{sha ?? "Unavailable"}</dd></div>;
}

export default function DemoPage() {
  const [state, dispatch] = useReducer(demoReducer, INITIAL);
  const heading = useRef<HTMLHeadingElement>(null);
  const previousStage = useRef(state.stage);
  useEffect(() => {
    if (previousStage.current !== state.stage) heading.current?.focus();
    previousStage.current = state.stage;
  }, [state.stage]);
  const fixture = fixtures[state.scenario];
  const reachedReview = state.stage !== "evidence";
  const reachedOutcome = state.stage === "outcome";
  return (
    <main className="casefile-demo min-h-dvh bg-[#090d16] px-4 py-5 text-slate-100 sm:px-8 sm:py-8">
      <div className="mx-auto max-w-[1120px]">
        <header className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-700 pb-5">
          <div>
            <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-cyan-300"><ShieldCheck className="size-4" aria-hidden="true" /> Base64 Ops · Safe Repair</p>
            <h1 className="mt-3 text-2xl font-semibold tracking-tight sm:text-3xl">One failed build. Three possible decisions.</h1>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-300">A 90-second platform engineering walkthrough: prove whether a CI failure still applies, review the minimum change, and distinguish delivery from verification.</p>
          </div>
          <a href="/" className={buttonClass + " border border-slate-700 text-slate-200"}><ChevronLeft className="size-4" aria-hidden="true" /> Product overview</a>
        </header>
        <p className="mt-4 rounded-md border border-cyan-400/30 bg-cyan-400/5 px-3 py-2 text-xs leading-5 text-cyan-100"><strong>Synthetic fixture.</strong> All revisions and outcomes below are illustrative. This page never connects GitHub, invokes a model, pushes a branch, or runs CI. No delivery or recovery is verified.</p>

        <section className="mt-5" aria-labelledby="scenario-heading">
          <h2 id="scenario-heading" className="text-sm font-semibold">Choose the incident</h2>
          <div className="mt-2 grid gap-2 sm:grid-cols-3">
            {scenarioKeys.map((key) => <button key={key} type="button" aria-pressed={state.scenario === key}
              onClick={() => dispatch({type:"scenario", scenario:key})}
              className={buttonClass + " min-w-0 justify-start border text-left " + (state.scenario === key ? "border-cyan-400 bg-cyan-400/10 text-cyan-100" : "border-slate-700 bg-slate-900 text-slate-200 hover:border-slate-400")}>
              <span><span className="block">{fixtures[key].title}</span><span className="mt-1 block text-xs font-normal leading-5 text-slate-400">{fixtures[key].description}</span></span>
            </button>)}
          </div>
        </section>
        <ol aria-label="Walkthrough progress" className="mt-5 flex flex-wrap gap-x-6 gap-y-2 border-b border-slate-700 pb-3 text-xs">
          {[
            ["evidence", "1. Inspect evidence"], ["review", "2. Review & approve"], ["outcome", "3. View outcome"]
          ].map(([stage, label]) => <li key={stage} aria-current={state.stage === stage ? "step" : undefined} className={state.stage === stage ? "font-bold text-cyan-200" : "text-slate-400"}>{label}</li>)}
        </ol>

        <section className="mt-4 grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
          <div className="min-w-0 overflow-hidden rounded-xl border border-slate-700 bg-slate-900">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-700 px-4 py-3">
              <div className="flex flex-wrap items-center gap-2 text-sm"><GitBranch className="size-4 text-cyan-300" aria-hidden="true" /><span className="font-semibold">frontend-build</span><span className="text-slate-400">/ main / run #842</span></div>
              <span className="rounded border border-rose-400/40 px-2 py-1 text-xs font-semibold text-rose-200">FAILED · npm ci</span>
            </div>
            {state.stage === "evidence" && <div className="p-4 sm:p-6">
              <h2 ref={heading} tabIndex={-1} className="text-lg font-semibold focus-visible:outline-none">Why did the run fail?</h2>
              <pre className="mt-3 overflow-x-auto rounded-md border border-slate-700 bg-[#0d1117] p-3 text-xs leading-6 text-rose-200 whitespace-pre-wrap break-words">npm ERR! ENOENT: no such file or directory, open '/home/runner/work/actions-path/actions-path/server/package.json'</pre>
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <div className="rounded border border-slate-700 p-3"><p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Failed revision</p><p className="mt-2 font-mono text-sm text-rose-200">working-directory: ./server</p><p className="mt-2 text-xs leading-5 text-slate-300">Root checkout on Ubuntu. Literal npm ci. No manifest at the reported path.</p></div>
                <div className="rounded border border-slate-700 p-3"><p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Remote revision</p><p className="mt-2 break-words font-mono text-sm text-slate-100">working-directory: {fixture.remoteDirectory}</p><p className="mt-2 text-xs leading-5 text-slate-300">{fixture.manifest}</p></div>
              </div>
              <div aria-live="polite" className="mt-4 border-l-2 border-cyan-300 pl-3"><p className="text-xs font-semibold text-cyan-200">{fixture.status}</p><p className="mt-1 text-sm leading-6">{fixture.verdict}</p></div>
              {state.scenario === "current" ? <button type="button" className={buttonClass+" mt-5 bg-cyan-300 text-slate-950 hover:bg-cyan-200"} onClick={() => dispatch({type:"review"})}>Review the one-line diff <ArrowRight className="size-4" aria-hidden="true" /></button>
                : <p className="mt-5 rounded-md border border-slate-700 bg-slate-950 p-3 text-sm font-medium">No patch · no approval · no branch · no PR · no CI run.</p>}
            </div>}
            {state.stage === "review" && <div className="p-4 sm:p-6">
              <h2 ref={heading} tabIndex={-1} className="text-lg font-semibold focus-visible:outline-none">Approve the exact change, not a suggestion</h2>
              <p className="mt-2 text-sm leading-6 text-slate-300">The manifest is tracked at client; change only the failed workflow's directory. This is a high-risk CI change, requiring an explicit review.</p>
              <div className="mt-4 overflow-hidden rounded-md border border-slate-700 bg-[#0d1117]">
                <p className="flex items-center gap-2 border-b border-slate-700 px-3 py-2 font-mono text-xs text-slate-300"><FileCode2 className="size-4" aria-hidden="true" /> {WORKFLOW} · +1 −1</p>
                <pre className="overflow-x-auto p-3 font-mono text-xs leading-7 whitespace-pre-wrap break-words"><span className="block text-rose-300">−        working-directory: ./server</span><span className="block text-emerald-300">+        working-directory: ./client</span></pre>
              </div>
              <dl className="mt-4 grid gap-3 sm:grid-cols-2"><Revision label="Approval binds base SHA" sha={FAILED_SHA} /><Revision label="Fixture diff SHA-256" sha={DIFF_SHA256}/></dl>
              <p className="mt-3 text-xs leading-5 text-slate-400">Commit message: fix(ci): run frontend workflow from client. Local validation does not establish passing GitHub Actions.</p>
              <label className="mt-5 flex cursor-pointer items-start gap-3 rounded-md border border-slate-600 p-3 text-sm leading-6"><input type="checkbox" className="mt-1 size-5 shrink-0 accent-cyan-300" checked={state.acknowledged} onChange={e => dispatch({type:"acknowledge",value:e.target.checked})} /><span>I approve this exact fixture diff, base revision, and commit message. I understand it is a simulation.</span></label>
              <button type="button" disabled={!state.acknowledged} className={buttonClass+" mt-4 bg-cyan-300 text-slate-950 hover:bg-cyan-200 disabled:cursor-not-allowed disabled:opacity-40"} onClick={() => dispatch({type:"approve"})}>Approve fixture and inspect outcomes <ArrowRight className="size-4" aria-hidden="true" /></button>
            </div>}
            {state.stage === "outcome" && <div className="p-4 sm:p-6">
              <h2 ref={heading} tabIndex={-1} className="text-lg font-semibold focus-visible:outline-none">What could happen after approval?</h2>
              <p className="mt-2 text-sm leading-6 text-slate-300">The same approved diff can have different delivery outcomes. Choose an illustrative response; no network request is made.</p>
              <div className="mt-3 flex flex-wrap gap-2" aria-label="Choose a simulated response">
                {outcomeOptions.map(option => <button key={option.id} type="button" aria-pressed={state.outcome===option.id} onClick={()=>dispatch({type:"outcome",outcome:option.id})} className={buttonClass+" border "+(state.outcome===option.id?"border-cyan-400 bg-cyan-400/10 text-cyan-100":"border-slate-700 text-slate-300")}>{option.title}</button>)}
              </div>
              <div aria-live="polite" className="mt-4 rounded-md border border-slate-700 bg-slate-950 p-4">
                <p className={"text-xs font-bold uppercase tracking-wide "+(state.outcome==="exact"?"text-cyan-200":"text-amber-200")}>{state.outcome==="exact"?"Illustration: matching revision response":"Illustration: partial outcome"}</p>
                <p className="mt-2 text-sm leading-6">{state.outcome==="exact"?"Returned base and head would match the approved revision and candidate. The next step would be reading CI for that exact head.":state.outcome==="stale"?"The returned PR base differs from the approved base. Record the mismatch, stop, and inspect remote effects. Do not blindly retry.":"The push may have reached the remote, but no acknowledgment was received. Preserve the attempted branch and commit; no PR request follows."}</p>
                <dl className="mt-4 grid gap-3 sm:grid-cols-2"><Revision label="Expected base" sha={FAILED_SHA}/><Revision label="Illustrative returned base" sha={state.outcome==="unconfirmed"?null:state.outcome==="stale"?FIXED_SHA:FAILED_SHA}/><Revision label="Candidate SHA" sha={CANDIDATE_SHA}/><Revision label="Illustrative returned head" sha={state.outcome==="unconfirmed"?null:CANDIDATE_SHA}/></dl>
                <p className="mt-4 border-t border-slate-700 pt-3 text-sm font-semibold text-slate-200">Actual GitHub status: not contacted. No branch, draft PR, or CI run created. Recovery not verified.</p>
              </div>
              <button type="button" className={buttonClass+" mt-4 border border-slate-600"} onClick={()=>dispatch({type:"reset"})}>Reset this fixture</button>
            </div>}
          </div>

          <aside aria-label="Evidence and approval details" className="min-w-0 rounded-xl border border-slate-700 bg-slate-900 p-4">
            <h2 className="text-sm font-semibold">Revision provenance</h2>
            <p className="mt-1 text-xs leading-5 text-slate-400">Fictional 40-character SHAs, shown in full.</p>
            <dl className="mt-4 space-y-3"><Revision label="Failed run SHA" sha={FAILED_SHA}/><Revision label="Failed workflow source SHA" sha={FAILED_SHA}/><Revision label="Snapshot branch SHA" sha={fixture.remoteSha}/></dl>
            <div className="mt-5 border-t border-slate-700 pt-4"><h2 className="text-sm font-semibold">Scope & gate</h2>
              <ul className="mt-3 space-y-3 text-xs leading-5 text-slate-300">
                <li className="flex gap-2"><Check className="mt-0.5 size-4 shrink-0 text-cyan-300" aria-hidden="true"/> Failed job and missing-path evidence supplied.</li>
                <li>{fixture.remoteSha ? "✓ Remote source supplied in fixture." : "— Remote evidence unavailable."}</li>
                <li>{reachedReview ? "✓ Exact diff reviewed in fixture." : "— No exact diff reviewed."}</li>
                <li>{reachedOutcome ? "✓ Fixture approval explicitly acknowledged." : "— No approval acknowledged."}</li>
                <li>— Actual branch, PR and CI verification: not run.</li>
              </ul>
            </div>
          </aside>
        </section>
        <VerificationPlan state={state} />
        <footer className="mt-5 border-t border-slate-700 pt-3 text-xs leading-5 text-slate-400">A successful draft PR is not passing CI. Real verification requires the matching commit, a trustworthy run, and a separately observed conclusion.</footer>
      </div>
    </main>
  );
}
