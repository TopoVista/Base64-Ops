import { Download, ExternalLink } from "lucide-react";
import { verificationPlan, skill } from "./verification-plan-data";
import type { DemoState } from "./fixture";

export default function VerificationPlan({ state }: { state: DemoState }) {
  const plan = verificationPlan(state);
  function download() {
    const url = URL.createObjectURL(new Blob([JSON.stringify(plan, null, 2)+"\n"], {type:"application/json"}));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "base64-synthetic-verification-plan.json";
    anchor.click();
    URL.revokeObjectURL(url);
  }
  return <details className="mt-5 rounded-xl border border-slate-700 bg-slate-900 p-4 sm:p-5">
    <summary className="min-h-11 cursor-pointer rounded text-sm font-semibold text-cyan-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-300">
      Optional: Build a verification plan
      <span className="ml-2 text-xs font-normal text-slate-400">5 proposed checks · none executed</span>
    </summary>
    <div className="mt-3 border-t border-slate-700 pt-4">
      <p className="text-sm leading-6 text-slate-300">Based on <strong>{skill.title} v{skill.version}</strong>, an Agensi skill by {skill.creator}. This local adaptation maps requirements to proposed tests; it does not run the skill remotely, check GitHub, approve changes or establish recovery.</p>
      <a href={skill.url} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex min-h-11 items-center gap-2 text-sm text-cyan-200 underline underline-offset-4">View original free skill <ExternalLink aria-hidden="true" className="size-4"/></a>
      <p className="mt-3 text-xs font-semibold uppercase tracking-wide text-slate-400">Current fixture decision: {plan.fixture.applicability}</p>
      <ol className="mt-3 divide-y divide-slate-700 border-y border-slate-700">
        {plan.tests.map(t=><li key={t.id} className="grid gap-2 py-3 sm:grid-cols-[85px_minmax(0,1fr)]">
          <div><p className="font-mono text-xs font-semibold text-cyan-200">{t.id} · {t.priority}</p><p className="mt-1 text-xs text-amber-200">Not run</p></div>
          <div className="min-w-0"><p className="text-sm font-semibold">{t.requirement}</p><p className="mt-1 text-xs leading-5 text-slate-300">{t.steps}</p><p className="mt-1 text-xs leading-5 text-slate-300"><strong>Expected:</strong> {t.expected}</p></div>
        </li>)}
      </ol>
      <div className="mt-4"><h3 className="text-sm font-semibold">Open questions before real verification</h3><ul className="mt-1 list-disc pl-5 text-xs leading-5 text-slate-300">{plan.openQuestions.map(q=><li key={q}>{q}</li>)}</ul></div>
      <button type="button" onClick={download} className="mt-4 inline-flex min-h-11 items-center gap-2 rounded-md border border-slate-600 px-4 py-2 text-sm font-semibold text-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-300"><Download aria-hidden="true" className="size-4"/> Download synthetic plan JSON</button>
      <p className="mt-2 text-xs text-slate-400">Downloaded locally. No credentials, raw logs, external requests, or approval effects.</p>
    </div>
  </details>;
}
