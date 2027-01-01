import {loadInfrastructure} from "@/lib/api";
import {InfrastructureView} from "./infrastructure-view";
import { useLayoutEffect, useRef, useState } from "react";
import { ArrowDownToLine, GitBranch, GitCompare, RefreshCw, ShieldCheck, Workflow } from "lucide-react";
import type { SessionRecord } from "@/types/session.type";
import { getSessionWorkflowInventory, getSessionWorkflowSnapshot } from "@/lib/api";
import {assertWorkflowScope,type WorkflowScope} from "./workflow-snapshot-auth";
import { eligibleRetrySteps, loadSnapshot, previewDependency, previewRetry, repositorySlug, verifyInventory, type Inventory, type Loaded, type Proposal, type WorkflowEntry } from "./repository-workflow-playground";
import {WorkflowScenarioPanel,type ScenarioTransport} from "./workflow-scenario-panel";
import {DependencyCanvas} from "./dependency-canvas";
import type { Graph } from "../workflow-studio/source-graph";

const message="The stored workflow could not be loaded or its identity could not be verified. If the local checkout is unavailable, prepare or reindex the repository from its session first. Otherwise reload the workflow list; no source was changed.";
function Canvas({graph,selected,onSelect}:{graph:Graph;selected:string;onSelect:(id:string)=>void}){
 return <DependencyCanvas nodes={graph.jobs.map(j=>({id:j.id,line:j.line,detail:j.needs.length+" prerequisite"+(j.needs.length===1?"":"s")}))} layers={graph.layers} edges={graph.edges} selected={selected} onSelect={onSelect} label="Scrollable committed workflow canvas" nodeLabel="jobs"/>;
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
 return <section aria-label="Repository workflow playground" className="mx-3 my-5 min-w-0 rounded-lg border border-border bg-card p-3 sm:mx-6 sm:p-5">
  <header className="space-y-3 border-b border-border pb-4">
   <div className="min-w-0"><h2 className="flex items-center gap-2 text-lg font-semibold"><Workflow size={20}/> Repository workflow playground</h2><p className="mt-1 max-w-2xl break-words text-sm text-muted-foreground">{session.repoUrl.replace(/^https:\/\/github\.com\//i,"")} · {session.branchName||session.defaultBranch||"Branch not set"}</p><p className="mt-2 text-sm leading-6 text-muted-foreground">Inspect this session’s committed workflows and infrastructure. Explore dependencies and preview changes without running jobs or changing source.</p></div><div className="flex flex-wrap items-center gap-2">
   <button type="button" onClick={()=>void start()} className="inline-flex min-h-11 items-center gap-2 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground hover:opacity-90 focus-visible:outline-2" aria-busy={busy}><RefreshCw size={16}/> {inventory?"Reload workflows":"Load repository workflows"}</button>
   <button type="button" aria-pressed={infra} onClick={()=>void start(true)}
    className="min-h-11 rounded-md border border-border px-3 text-sm font-medium hover:bg-muted aria-pressed:bg-muted">Infrastructure</button></div>
  </header>
  {!inventory&&!infra&&!busy&&!error&&<div className="mt-4 rounded-md border border-dashed border-border p-5"><h3 className="font-semibold">Open the committed pipeline</h3><p className="mt-2 max-w-xl text-sm text-muted-foreground">Load this repository’s workflow files, then pick a workflow. The graph shows actual declared jobs and prerequisites. No demonstration data is used.</p></div>}
  {pin&&infra&&<InfrastructureView scope={scope} sessionId={session._id} inventory={pin} getToken={getToken} read={transport.infrastructure}/>}
  {error&&<p role="alert" className="mt-3 rounded-md border border-amber-600/40 p-3 break-words text-sm text-foreground">{error}</p>}
  {busy&&<p role="status" className="mt-3 text-sm text-muted-foreground">Reading the selected committed revision…</p>}
  {inventory&&!infra&&<div className="mt-4 space-y-3">
   <div className="min-w-0 rounded-md border border-border p-3 text-xs"><div className="flex flex-wrap items-center gap-2"><GitBranch size={15}/><strong className="break-all">{inventory.repository}</strong><span className="break-all text-muted-foreground">{inventory.branch}</span></div><p className="mt-2 break-all font-mono text-muted-foreground">{inventory.headSha}</p><p className="mt-1 text-muted-foreground">Named local checkout revision, not verified current remote HEAD.{inventory.truncated?" Inventory limited to 40 supported workflows.":""}</p></div>
   {inventory.workflows.length===0?<p className="text-sm text-muted-foreground">No supported committed GitHub Actions YAML files. No template is substituted.</p>:<div aria-label="Committed workflows" className="flex flex-wrap gap-2">{inventory.workflows.map(entry=><button type="button" key={entry.path} aria-pressed={loaded?.snapshot.path===entry.path} onClick={()=>void choose(entry)} title={entry.path} className="min-h-11 max-w-full break-all rounded-md border border-border px-3 text-left text-xs hover:bg-muted focus-visible:outline-2 aria-pressed:border-primary">{entry.path.split("/").at(-1)}</button>)}</div>}
  </div>}
  {loaded&&<div className="mt-5 space-y-3">
   <div className="min-w-0"><h3 className="break-all text-base font-semibold">{loaded.snapshot.path}</h3><p className="mt-1 break-all font-mono text-xs text-muted-foreground">SHA-256 {loaded.snapshot.sha256}</p><p className="mt-2 text-sm">{loaded.graph.jobs.length} jobs · {loaded.graph.edges.length} declared dependencies · {loaded.graph.layers.length} levels</p></div>
   <div className="grid min-w-0 gap-3 xl:grid-cols-[minmax(0,1fr)_minmax(15rem,22rem)]">
    <Canvas graph={loaded.graph} selected={selected} onSelect={select}/>
    {active&&<aside aria-label="Selected job details" className="min-w-0 rounded-md border border-border p-4 text-sm">
     <h4 className="text-xs font-medium text-muted-foreground">Selected job</h4><strong className="mt-2 block break-all text-base">{active.id}</strong><p className="mt-1 text-xs text-muted-foreground">Stage {active.layer} · source line {active.line}{active.conditional?" · Conditional":""}{active.reusable?" · Reusable workflow":""}</p>
     <h5 className="mb-1 mt-4 text-xs font-semibold">Prerequisites</h5>{active.needs.length?<ul className="space-y-1">{active.needs.map(id=><li key={id} className="break-all text-sm">{id}</li>)}</ul>:<p className="text-xs text-muted-foreground">None declared.</p>}
     <h5 className="mb-1 mt-4 text-xs font-semibold">Direct dependents</h5>{loaded.graph.edges.some(e=>e.from===active.id)?<ul className="space-y-1">{loaded.graph.edges.filter(e=>e.from===active.id).map(e=><li key={e.to} className="break-all text-sm">{e.to}</li>)}</ul>:<p className="text-xs text-muted-foreground">None declared.</p>}
     <p className="mt-4 border-t border-border pt-3 text-xs text-muted-foreground">Edges are committed prerequisite declarations, not runtime dataflow. Review the exact source identity above.</p>
    </aside>}
   </div>
   <WorkflowScenarioPanel key={JSON.stringify([scope.accountId,scope.sessionOwnerId,session._id,scope.slugId,loaded.snapshot.branch,loaded.snapshot.headSha,loaded.snapshot.path,loaded.snapshot.blobSha,loaded.snapshot.sha256,session.indexStatus,session.indexedAt])} loaded={loaded} scope={scope} session={session} getToken={getToken} selected={selected} transport={scenarioTransport}/>
   {loaded.graph.editBlocked?<p className="text-sm text-muted-foreground"><ShieldCheck className="mr-1 inline" size={15}/>{loaded.graph.editBlocked} Static declared graph only. No in-place patch is available for this workflow. Separate targeted verification may qualify.</p>:<div className="flex flex-wrap items-end gap-3 rounded-md border border-border p-3"><label className="min-w-0 flex-[1_1_14rem] text-sm">Additional prerequisite<select aria-label="Additional prerequisite" value={from} onChange={e=>{setFrom(e.target.value);setProposal(null);setAck(false);setError("");}} className="mt-1 block min-h-11 w-full rounded-md border border-border bg-background px-2">{loaded.graph.jobs.map(job=><option key={job.id} value={job.id}>{job.id}</option>)}</select></label><button type="button" onClick={propose} disabled={!active||!from||from===selected} className="inline-flex min-h-11 w-full max-w-full items-center justify-center gap-2 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground disabled:opacity-60 focus-visible:outline-2 sm:w-auto"><GitCompare size={16}/> Preview prerequisite gate</button></div>}
   {recoveryOptions.length>0&&<div className="rounded-md border border-border p-3 text-sm"><strong>Bounded install recovery</strong><p className="mb-2 mt-1 text-muted-foreground">Replace only an eligible existing npm install step with the fixed one-retry network-failure policy. Unknown failures stop; logs are suppressed. This is a YAML patch, not an executed agent.</p>{recoveryOptions.map(item=><button type="button" key={item.step} onClick={()=>recovery(item.step)} className="min-h-11 rounded-md border border-border px-3 hover:bg-muted">Preview recovery for step {item.step+1}</button>)}</div>}
   {proposal&&<section aria-label="Local workflow proposal" className="space-y-3 rounded-md border border-border p-3"><h3 className="text-sm font-semibold">{proposal.kind==="dependency"?`Candidate prerequisite: ${proposal.from} → ${proposal.to}`:`Candidate recovery: ${proposal.job}, step ${proposal.step+1} (one retry)`}</h3><Canvas graph={proposal.after} selected={selected} onSelect={select}/><p className="break-all text-sm">Affected jobs: {proposal.affected.join(", ")}</p><pre aria-label="Exact proposed unified diff" className="max-h-72 overflow-auto rounded-md bg-[#0b1424] p-3 text-xs text-slate-100">{proposal.patch}</pre><label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={ack} onChange={e=>setAck(e.target.checked)}/> I reviewed this local proposal; external validation and approval are still required.</label><button type="button" onClick={download} disabled={!ack} className="inline-flex min-h-11 items-center gap-2 rounded-md border border-border px-3 text-sm disabled:opacity-60"><ArrowDownToLine size={16}/> Download local review receipt</button></section>}
  </div>}
  <p className="mt-4 text-xs leading-5 text-muted-foreground">Local declaration review only. No Kubernetes, Kafka, runtime dataflow, CI execution, deployment, or GitHub writes are inferred or performed.</p>
 </section>;
}
