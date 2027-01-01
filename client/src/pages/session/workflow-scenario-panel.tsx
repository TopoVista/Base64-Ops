import {useLayoutEffect,useRef,useState} from "react";
import {GitCompare,ShieldCheck} from "lucide-react";
import type {SessionRecord} from "@/types/session.type";
import {simulateSessionWorkflow,proposeSessionNodeWorkflow} from "@/lib/api";
import {identity,outcomes,verifyNodeReview,verifyScenario,type Assumption,type ScenarioInput,type Outcome,type Projection,type ScenarioResult,type NodeReview} from "./workflow-scenario-model";
import type {Loaded} from "./repository-workflow-playground";
import type {WorkflowScope} from "./workflow-snapshot-auth";

export type ScenarioTransport={
 simulate:(scope:WorkflowScope,token:()=>Promise<string|null>,body:unknown,signal?:AbortSignal)=>Promise<unknown>;
 nodeProposal:(scope:WorkflowScope,token:()=>Promise<string|null>,body:unknown,signal?:AbortSignal)=>Promise<unknown>;
};
const production:ScenarioTransport={simulate:simulateSessionWorkflow,nodeProposal:proposeSessionNodeWorkflow};
const stateLabel:Record<Projection["state"],string>={
 ready_if_triggered:"Ready if triggered",awaiting_prerequisite_outcomes:"Awaiting prerequisites",unknown_semantics:"Unknown controls",blocked_by_prerequisite:"Blocked by prerequisite",
 scenario_success:"Assumed success",scenario_failure:"Assumed failure",scenario_cancelled:"Assumed cancelled",scenario_skipped:"Assumed skipped"
};
const tone=(state:Projection["state"])=>state==="scenario_success"||state==="ready_if_triggered"?"border-emerald-500/40":state==="blocked_by_prerequisite"||state==="scenario_failure"?"border-rose-500/50":"border-border";
const detail=(job:Projection)=>[job.blocked_by.length?"Blocked by "+job.blocked_by.join(", "):"",job.awaiting.length?"Awaiting "+job.awaiting.join(", "):"",...job.unknown_reasons].filter(Boolean).join(" · ");
function Decision({job}:{job:Projection}){return <div className={`min-w-0 rounded-md border p-3 ${tone(job.state)}`}><p className="text-xs font-semibold">{stateLabel[job.state]}</p><p className="mt-1 break-all text-xs text-muted-foreground">Stage {job.declared_stage} · {job.needs.length?job.needs.join(", "):"No prerequisites"}</p>{detail(job)&&<p className="mt-1 break-words text-xs text-muted-foreground">{detail(job)}</p>}</div>}
function Decisions({result}:{result:ScenarioResult}){return <section aria-label="Static scenario decisions" className="space-y-3">
 <h4 className="text-sm font-semibold">Declared decisions {result.after?"before and after":"under your assumptions"}</h4>
 {result.before.map(job=><div key={job.id} className="min-w-0 rounded-md border border-border p-3"><p className="mb-2 break-all text-xs font-semibold">{job.id}</p><div className={`grid gap-2 ${result.after?"sm:grid-cols-2":""}`}><div className="min-w-0"><p className="mb-1 text-xs text-muted-foreground">Current graph</p><Decision job={job}/></div>{result.after&&<div className="min-w-0"><p className="mb-1 text-xs text-muted-foreground">Proposed graph</p><Decision job={result.after.find(x=>x.id===job.id)!}/></div>}</div></div>)}
 {result.after&&<p className="break-words text-xs text-muted-foreground">Affected jobs: {result.affected_jobs.join(", ")||"None"}</p>}
 <details className="text-xs text-muted-foreground"><summary className="cursor-pointer">Model limitations</summary><ul className="mt-2 list-disc space-y-1 pl-4">{result.limitations.map(line=><li key={line}>{line}</li>)}</ul></details>
 </section>}
export function WorkflowScenarioPanel({loaded,scope,session,getToken,selected,transport=production}:{loaded:Loaded;scope:WorkflowScope;session:SessionRecord;getToken:()=>Promise<string|null>;selected:string;transport?:ScenarioTransport}){
 const [assumptions,setAssumptions]=useState<Record<string,Outcome>>({});
 const [from,setFrom]=useState(""),[to,setTo]=useState("");
 const [result,setResult]=useState<ScenarioResult|null>(null),[node,setNode]=useState<NodeReview|null>(null);
 const [ack,setAck]=useState(false),[busy,setBusy]=useState<"scenario"|"node"|null>(null),[error,setError]=useState("");
 const generation=useRef(0),pending=useRef<AbortController|null>(null);
 const clear=()=>{generation.current++;pending.current?.abort();pending.current=null;setBusy(null);setResult(null);setNode(null);setAck(false);setError("")};
 useLayoutEffect(()=>()=>{generation.current++;pending.current?.abort()},[]);
 useLayoutEffect(()=>{clear()},[selected,session.indexStatus,session.indexedAt]);
 const ready=session.indexStatus==="ready";
 const begin=(kind:"scenario"|"node")=>{clear();const ticket=generation.current,controller=new AbortController();pending.current=controller;setBusy(kind);return {ticket,controller}};
 const fail=(ticket:number)=>{if(ticket===generation.current)setError("Review unavailable for this exact indexed revision or selected job. Check index/source evidence and supported semantics. No execution or change occurred.")};
 const finish=(ticket:number)=>{if(ticket===generation.current){setBusy(null);pending.current=null}};
 const run=async()=>{if(!ready)return;const {ticket,controller}=begin("scenario");
  const input:ScenarioInput={outcomes:Object.entries(assumptions).map(([job,outcome])=>({job,outcome} as Assumption)).sort((a,b)=>a.job.localeCompare(b.job)),addDependency:from&&to?{from,to}:null};
  try{const response=await transport.simulate(scope,getToken,{...identity(loaded),...input},controller.signal);const verified=verifyScenario(response,scope,loaded,input);if(ticket===generation.current)setResult(verified)}catch{fail(ticket)}finally{finish(ticket)}};
 const propose=async()=>{if(!ready||!selected)return;const {ticket,controller}=begin("node");
  try{const response=await transport.nodeProposal(scope,getToken,{...identity(loaded),job:selected},controller.signal);const verified=await verifyNodeReview(response,scope,loaded,selected,session._id,session.repoUrl);if(ticket===generation.current)setNode(verified)}catch{fail(ticket)}finally{finish(ticket)}};
 const download=()=>{if(!node||!ack)return;const url=URL.createObjectURL(new Blob([JSON.stringify({source:identity(loaded),repository:loaded.snapshot.repository,sha256:loaded.snapshot.sha256,selectedJob:selected,...node,reviewedLocally:true},null,2)],{type:"application/json"}));const a=document.createElement("a");a.href=url;a.download="base64-node-verification-review.json";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)};
 const jobs=loaded.graph.jobs;
 return <section aria-label="Indexed workflow scenario" className="space-y-4 rounded-md border border-border p-3 sm:p-4">
  <header><h3 className="flex items-center gap-2 text-sm font-semibold"><GitCompare size={16}/> Test a declared workflow scenario</h3><p className="mt-1 text-xs leading-5 text-muted-foreground">Choose hypothetical job outcomes and an optional new prerequisite. The server models the exact indexed commit. No job is run, no timing or runtime success is predicted.</p></header>
  {!ready&&<p role="status" className="rounded-md border border-border p-3 text-xs text-muted-foreground">A ready repository index is required. Prepare or reindex this session first; no synthetic fallback is used.</p>}
  <div className="grid gap-2 sm:grid-cols-2">{jobs.map(job=><label key={job.id} className="min-w-0 text-xs font-medium"><span className="block break-all">{job.id} assumption</span><select aria-label={job.id+" assumption"} value={assumptions[job.id]??""} disabled={!ready} onChange={e=>{const next={...assumptions};if(e.target.value)next[job.id]=e.target.value as Outcome;else delete next[job.id];setAssumptions(next);clear()}} className="mt-1 block min-h-11 w-full rounded-md border border-border bg-background px-2 text-sm"><option value="">Not assumed</option>{outcomes.map(o=><option key={o} value={o}>{o}</option>)}</select></label>)}</div>
  <fieldset className="grid min-w-0 gap-2 rounded-md border border-border p-3 sm:grid-cols-2"><legend className="px-1 text-xs font-medium">Optional proposed prerequisite</legend>
   <label className="min-w-0 text-xs">Upstream job<select aria-label="Scenario upstream job" value={from} disabled={!ready} onChange={e=>{setFrom(e.target.value);clear()}} className="mt-1 block min-h-11 w-full rounded-md border border-border bg-background px-2 text-sm"><option value="">None</option>{jobs.map(j=><option key={j.id}>{j.id}</option>)}</select></label>
   <label className="min-w-0 text-xs">Downstream job<select aria-label="Scenario downstream job" value={to} disabled={!ready} onChange={e=>{setTo(e.target.value);clear()}} className="mt-1 block min-h-11 w-full rounded-md border border-border bg-background px-2 text-sm"><option value="">None</option>{jobs.map(j=><option key={j.id}>{j.id}</option>)}</select></label>
   <p className="text-xs text-muted-foreground sm:col-span-2">A scenario-only graph change, not a safe-to-apply patch.</p></fieldset>
  <button type="button" disabled={!ready||busy!==null||!!from!==!!to||!!from&&from===to} onClick={()=>void run()} className="min-h-11 w-full rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground disabled:opacity-60 sm:w-auto">Evaluate static scenario</button>
  {result&&<Decisions result={result}/>}
  <div className="space-y-2 rounded-md border border-border p-3"><h4 className="flex items-center gap-2 text-sm font-semibold"><ShieldCheck size={16}/> Optional Node verification proposal</h4><p className="break-words text-xs text-muted-foreground">Selected source job: {selected||"none"}. Only supported exact Node build declarations with current matching source evidence qualify. Other jobs may be ineligible. This never launches a runner.</p><button type="button" disabled={!ready||!selected||busy!==null} onClick={()=>void propose()} className="min-h-11 max-w-full rounded-md border border-border px-3 text-sm disabled:opacity-60">Check eligibility and preview</button></div>
  {busy&&<p role="status" className="text-xs text-muted-foreground">Checking exact indexed source…</p>}{error&&<p role="alert" className="break-words text-xs text-amber-500">{error}</p>}
  {node&&<section aria-label="Node verification review proposal" className="space-y-3 rounded-md border border-border p-3"><h4 className="text-sm font-semibold">Targeted Node build proposal · not executed</h4><p className="text-xs text-muted-foreground">One proposed new manual workflow. Not full CI validation or installability verification.</p><pre aria-label="Node verification unified diff" className="max-h-72 overflow-auto rounded-md bg-[#0b1424] p-3 text-xs text-slate-100">{node.unified_diff}</pre><p className="break-all text-xs text-muted-foreground">Proposed content SHA-256: {node.proposed_content_sha256}</p><p className="text-xs text-muted-foreground">{node.evidence_ids.length} matching current-source evidence record{node.evidence_ids.length===1?"":"s"} included in the review receipt.</p><ul className="list-disc space-y-1 pl-4 text-xs text-muted-foreground">{node.required_review.map(line=><li key={line}>{line}</li>)}</ul><label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={ack} onChange={e=>setAck(e.target.checked)}/> I reviewed this proposal. Separate repository authorization and human approval are still required.</label><button type="button" disabled={!ack} onClick={download} className="min-h-11 rounded-md border border-border px-3 text-sm disabled:opacity-60">Download Node review receipt</button></section>}
 </section>
}
