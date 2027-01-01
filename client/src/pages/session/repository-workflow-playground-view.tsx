import {loadInfrastructure} from "@/lib/api";
import {InfrastructureView} from "./infrastructure-view";
import { useLayoutEffect, useRef, useState } from "react";
import { ArrowDownToLine, GitBranch, GitCompare, RefreshCw, ShieldCheck, Workflow } from "lucide-react";
import type { SessionRecord } from "@/types/session.type";
import { getSessionWorkflowInventory, getSessionWorkflowSnapshot } from "@/lib/api";
import {assertWorkflowScope,type WorkflowScope} from "./workflow-snapshot-auth";
import { eligibleRetrySteps, loadSnapshot, previewDependency, previewRetry, repositorySlug, verifyInventory, type Inventory, type Loaded, type Proposal, type WorkflowEntry } from "./repository-workflow-playground";
import {WorkflowScenarioPanel,type ScenarioTransport} from "./workflow-scenario-panel";
import type { Graph } from "../workflow-studio/source-graph";

const message="The stored workflow could not be loaded or its identity could not be verified. If the local checkout is unavailable, prepare or reindex the repository from its session first. Otherwise reload the workflow list; no source was changed.";
function Canvas({ graph, selected, onSelect }: {graph:Graph;selected:string;onSelect:(id:string)=>void}) {
 const [nodeWidth,nodeHeight,dx,dy]=[184,76,232,108];
 const width=graph.layers.length*dx+24, height=Math.max(...graph.layers.map(x=>x.length))*dy+36;
 const positions=new Map(graph.layers.flatMap((layer,i)=>layer.map((id,j)=>[id,{x:24+i*dx,y:24+j*dy}] as const)));
 return <div tabIndex={0} aria-label="Scrollable committed workflow canvas" className="overflow-auto rounded-lg border border-border bg-[#0b1424] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300">
  <div className="relative" style={{width,height}}>
   <svg aria-hidden="true" className="pointer-events-none absolute inset-0" width={width} height={height}>
    {graph.edges.map(({from,to})=>{const a=positions.get(from)!,b=positions.get(to)!;return <path key={from+"→"+to} d={`M ${a.x+nodeWidth} ${a.y+nodeHeight/2} C ${a.x+dx-10} ${a.y+nodeHeight/2}, ${b.x-18} ${b.y+nodeHeight/2}, ${b.x} ${b.y+nodeHeight/2}`} fill="none" stroke={selected===from||selected===to?"#9cc8ff":"#607998"} strokeWidth={selected===from||selected===to?3:1.5}/>;})}
   </svg>
   {graph.jobs.map(job=>{const p=positions.get(job.id)!;return <button type="button" key={job.id} aria-pressed={selected===job.id} style={{left:p.x,top:p.y,width:nodeWidth,height:nodeHeight}} onClick={()=>onSelect(job.id)} title={job.id} className={`absolute flex flex-col justify-center rounded-md border px-3 text-left text-xs focus-visible:outline-2 focus-visible:outline-sky-300 ${selected===job.id?"border-sky-300 bg-[#223651] text-white":"border-[#405775] bg-[#15233a] text-slate-100"}`}>
    <span className="w-full truncate font-semibold">{job.id}</span><span className="mt-1 text-slate-300">Level {job.layer} · line {job.line}</span><span className="text-slate-300">{job.needs.length} declared prerequisite{job.needs.length===1?"":"s"}</span>
   </button>})}
  </div>
 </div>;
}
export type RepositoryWorkflowTransport={
 infrastructure?:typeof loadInfrastructure;
 inventory:(scope:WorkflowScope,getToken:()=>Promise<string|null>)=>Promise<unknown>;
 snapshot:(scope:WorkflowScope,getToken:()=>Promise<string|null>,inventory:Inventory,entry:WorkflowEntry)=>Promise<unknown>;
};
const productionTransport:RepositoryWorkflowTransport={inventory:getSessionWorkflowInventory,snapshot:getSessionWorkflowSnapshot};
export function RepositoryWorkflowPlayground({session,accountId,getToken,transport=productionTransport,scenarioTransport}:{session:SessionRecord;accountId:string;getToken:()=>Promise<string|null>;transport?:RepositoryWorkflowTransport;scenarioTransport?:ScenarioTransport}) {
 // Parent keys this component by user/session/repository/branch. No source
 // goes into navigation state, query cache, storage or the public simulator.
 const [infra,setInfra]=useState(false);
 const [pin,setPin]=useState<Pick<Inventory,"repository"|"branch"|"headSha">|null>(null);
 const generation=useRef(0);
 const scope:WorkflowScope={accountId,sessionOwnerId:session.userId,slugId:session.slugId,branches:[session.defaultBranch,session.branchName].filter((b):b is string=>!!b)};
 const [inventory,setInventory]=useState<Inventory|null>(null);
 const [loaded,setLoaded]=useState<Loaded|null>(null);
 const [selected,setSelected]=useState("");
 const [from,setFrom]=useState("");
 const [proposal,setProposal]=useState<Proposal|null>(null);
 const [ack,setAck]=useState(false);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState("");
 useLayoutEffect(()=>()=>{generation.current++;},[]);
 const clear=()=>{setLoaded(null);setSelected("");setFrom("");setProposal(null);setAck(false);setError("");};
 const start=async(infrastructure=false)=>{setInfra(infrastructure);setPin(null);const ticket=++generation.current;clear();setInventory(null);setBusy(true);
  try{const repo=repositorySlug(session.repoUrl);if(infrastructure){
   const raw=await (transport.infrastructure??loadInfrastructure)(scope,getToken,{sessionId:session._id,repository:repo},new AbortController().signal);
   assertWorkflowScope(raw,scope);
   const pin=raw as {sessionId:string;repository:string;branch:string;headSha:string;runtime:string};
   if(Object.keys(pin).length!==8||pin.sessionId!==session._id||pin.repository!==repo||pin.runtime!=="unknown"||typeof pin.headSha!=="string"||!/^[a-f0-9]{40}$/.test(pin.headSha))throw Error();
   if(ticket===generation.current)setPin({repository:repo,branch:pin.branch,headSha:pin.headSha});
   return;
  }
  const result=await transport.inventory(scope,getToken);assertWorkflowScope(result,scope);const data=verifyInventory(result,repo);if(ticket===generation.current)setInventory(data);}
  catch{if(ticket===generation.current)setError(infrastructure?"Infrastructure unavailable. Check the session and exact revision index.":message);}finally{if(ticket===generation.current)setBusy(false);}
 };
 const choose=async(entry:WorkflowEntry)=>{if(!inventory)return;const ticket=++generation.current;clear();setBusy(true);
  try{const response=await transport.snapshot(scope,getToken,inventory,entry);assertWorkflowScope(response,scope);const result=await loadSnapshot(response,inventory,entry);if(ticket!==generation.current)return;setLoaded(result);setSelected(result.graph.jobs[0]?.id??"");setFrom(result.graph.jobs[1]?.id??"");}
  catch{if(ticket===generation.current)setError(message);}finally{if(ticket===generation.current)setBusy(false);}
 };
 const select=(id:string)=>{setSelected(id);setProposal(null);setAck(false);setError("");};
 const propose=()=>{setProposal(null);setAck(false);setError("");try{if(loaded)setProposal(previewDependency(loaded,from,selected));}catch(e){setError(e instanceof Error?e.message:"Dependency preview rejected.");}};
 const download=()=>{if(!proposal||!ack)return;const url=URL.createObjectURL(new Blob([JSON.stringify(proposal,null,2)],{type:"application/json"}));const a=document.createElement("a");a.href=url;a.download="base64-workflow-review.json";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
 const active=loaded?.graph.jobs.find(job=>job.id===selected);
 const recoveryOptions=loaded?eligibleRetrySteps(loaded).filter(item=>item.job===selected):[];
 const recovery=(step:number)=>{setProposal(null);setAck(false);setError("");try{if(loaded)setProposal(previewRetry(loaded,{job:selected,step},1));}catch(e){setError(e instanceof Error?e.message:"Recovery preview rejected.");}};
 return <section aria-label="Repository workflow playground" className="mx-4 my-5 min-w-0 rounded-lg border border-border bg-card p-4 sm:mx-6 sm:p-5">
  <header className="flex flex-wrap justify-between gap-3">
   <div className="min-w-0"><p className="flex items-center gap-2 text-sm font-semibold"><Workflow size={17}/> Repository workflow playground</p><p className="mt-1 max-w-2xl text-sm leading-6 text-muted-foreground">Inspect committed GitHub Actions workflows or Docker Compose declarations from this session. Review changes without executing CI or writing to the repository.</p></div>
   <button type="button" onClick={()=>void start()} className="inline-flex min-h-11 items-center gap-2 rounded-md border border-border px-3 text-sm font-medium hover:bg-muted focus-visible:outline-2" aria-busy={busy}><RefreshCw size={16}/> {inventory?"Reload workflows":"Load repository workflows"}</button>
   <button type="button" aria-pressed={infra} onClick={()=>void start(true)}
    className="min-h-11 rounded-md border border-border px-3 text-sm font-medium hover:bg-muted aria-pressed:bg-muted">Infrastructure</button>
  </header>
  {pin&&infra&&<InfrastructureView scope={scope} sessionId={session._id} inventory={pin} getToken={getToken} read={transport.infrastructure}/>}
  {error&&<p role="alert" className="mt-3 break-words text-sm text-amber-400">{error}</p>}
  {busy&&<p role="status" className="mt-3 text-sm text-muted-foreground">Reading the selected committed revision…</p>}
  {inventory&&!infra&&<div className="mt-4 space-y-3">
   <div className="min-w-0 rounded-md border border-border p-3 text-xs"><div className="flex flex-wrap items-center gap-2"><GitBranch size={15}/><strong className="break-all">{inventory.repository}</strong><span className="break-all text-muted-foreground">{inventory.branch}</span></div><p className="mt-2 break-all font-mono text-muted-foreground">{inventory.headSha}</p><p className="mt-1 text-muted-foreground">Named local checkout revision, not verified current remote HEAD.{inventory.truncated?" Inventory limited to 40 supported workflows.":""}</p></div>
   {inventory.workflows.length===0?<p className="text-sm text-muted-foreground">No supported committed GitHub Actions YAML files. No template is substituted.</p>:<div aria-label="Committed workflows" className="flex flex-wrap gap-2">{inventory.workflows.map(entry=><button type="button" key={entry.path} aria-pressed={loaded?.snapshot.path===entry.path} onClick={()=>void choose(entry)} title={entry.path} className="min-h-11 max-w-full break-all rounded-md border border-border px-3 text-left text-xs hover:bg-muted focus-visible:outline-2 aria-pressed:border-primary">{entry.path.split("/").at(-1)}</button>)}</div>}
  </div>}
  {loaded&&<div className="mt-5 space-y-3">
   <div className="min-w-0"><h3 className="break-all text-base font-semibold">{loaded.snapshot.path}</h3><p className="mt-1 break-all font-mono text-xs text-muted-foreground">SHA-256 {loaded.snapshot.sha256}</p><p className="mt-2 text-sm">{loaded.graph.jobs.length} jobs · {loaded.graph.edges.length} declared dependencies · {loaded.graph.layers.length} levels</p></div>
   <Canvas graph={loaded.graph} selected={selected} onSelect={select}/>
   <WorkflowScenarioPanel key={JSON.stringify([scope.accountId,scope.sessionOwnerId,session._id,scope.slugId,loaded.snapshot.branch,loaded.snapshot.headSha,loaded.snapshot.path,loaded.snapshot.blobSha,loaded.snapshot.sha256,session.indexStatus,session.indexedAt])} loaded={loaded} scope={scope} session={session} getToken={getToken} selected={selected} transport={scenarioTransport}/>
   {active&&<div className="rounded-md border border-border p-3 text-sm"><strong className="break-all">{active.id}</strong><p className="mt-1 break-all text-muted-foreground">Prerequisites: {active.needs.join(", ")||"None"}. Source line {active.line}.{active.conditional?" Conditional.":""}{active.reusable?" Reusable workflow.":""}</p></div>}
   {loaded.graph.editBlocked?<p className="text-sm text-muted-foreground"><ShieldCheck className="mr-1 inline" size={15}/>{loaded.graph.editBlocked} Static declared graph only. No in-place patch is available for this workflow. Separate targeted verification may qualify.</p>:<div className="flex flex-wrap items-end gap-3 rounded-md border border-border p-3"><label className="min-w-0 flex-[1_1_14rem] text-sm">Additional prerequisite<select aria-label="Additional prerequisite" value={from} onChange={e=>{setFrom(e.target.value);setProposal(null);setAck(false);setError("");}} className="mt-1 block min-h-11 w-full rounded-md border border-border bg-background px-2">{loaded.graph.jobs.map(job=><option key={job.id} value={job.id}>{job.id}</option>)}</select></label><button type="button" onClick={propose} disabled={!active||!from||from===selected} className="inline-flex min-h-11 w-full max-w-full items-center justify-center gap-2 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground disabled:opacity-60 focus-visible:outline-2 sm:w-auto"><GitCompare size={16}/> Preview prerequisite gate</button></div>}
   {recoveryOptions.length>0&&<div className="rounded-md border border-border p-3 text-sm"><strong>Bounded install recovery</strong><p className="mb-2 mt-1 text-muted-foreground">Replace only an eligible existing npm install step with the fixed one-retry network-failure policy. Unknown failures stop; logs are suppressed. This is a YAML patch, not an executed agent.</p>{recoveryOptions.map(item=><button type="button" key={item.step} onClick={()=>recovery(item.step)} className="min-h-11 rounded-md border border-border px-3 hover:bg-muted">Preview recovery for step {item.step+1}</button>)}</div>}
   {proposal&&<section aria-label="Local workflow proposal" className="space-y-3 rounded-md border border-border p-3"><h3 className="text-sm font-semibold">{proposal.kind==="dependency"?`Candidate prerequisite: ${proposal.from} → ${proposal.to}`:`Candidate recovery: ${proposal.job}, step ${proposal.step+1} (one retry)`}</h3><Canvas graph={proposal.after} selected={selected} onSelect={select}/><p className="break-all text-sm">Affected jobs: {proposal.affected.join(", ")}</p><pre aria-label="Exact proposed unified diff" className="max-h-72 overflow-auto rounded-md bg-[#0b1424] p-3 text-xs text-slate-100">{proposal.patch}</pre><label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={ack} onChange={e=>setAck(e.target.checked)}/> I reviewed this local proposal; external validation and approval are still required.</label><button type="button" onClick={download} disabled={!ack} className="inline-flex min-h-11 items-center gap-2 rounded-md border border-border px-3 text-sm disabled:opacity-60"><ArrowDownToLine size={16}/> Download local review receipt</button></section>}
  </div>}
  <p className="mt-4 text-xs leading-5 text-muted-foreground">Local declaration review only. No Kubernetes, Kafka, runtime dataflow, CI execution, deployment, or GitHub writes are inferred or performed.</p>
 </section>;
}
