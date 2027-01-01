import {assertWorkflowScope,type WorkflowScope} from "./workflow-snapshot-auth.ts";
import {digest} from "../workflow-studio/source-graph.ts";
import type {Loaded} from "./repository-workflow-playground.ts";
export const outcomes=["success","failure","cancelled","skipped"] as const;
export type Outcome=typeof outcomes[number];
export type Assumption={job:string;outcome:Outcome};
export type Dependency={from:string;to:string};
export type ScenarioInput={outcomes:Assumption[];addDependency:Dependency|null};
const states=["ready_if_triggered","awaiting_prerequisite_outcomes","unknown_semantics","blocked_by_prerequisite","scenario_success","scenario_failure","scenario_cancelled","scenario_skipped"] as const;
export type Projection={id:string;needs:string[];declared_stage:number;state:typeof states[number];blocked_by:string[];awaiting:string[];unknown_reasons:string[]};
export type ScenarioResult={before:Projection[];after:Projection[]|null;affected_jobs:string[];limitations:string[]};
export type NodeReview={unified_diff:string;required_review:string[];proposed_content_sha256:string;source_receipts:{path:string;git_blob_oid:string;sha256:string}[];status:"proposed_not_executed";coverage:"targeted_node_build_only"};
const rec=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
const list=(v:unknown,max=100):v is string[]=>Array.isArray(v)&&v.length<=max&&v.every(i=>typeof i==="string"&&i.length<=2000);
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const invalid=()=>Error("Review response did not match the selected source, account, or scenario.");
export function identity(loaded:Loaded){const s=loaded.snapshot;return {sha:s.headSha,branch:s.branch,path:s.path,blob:s.blobSha};}
function verifyPinned(value:unknown,scope:WorkflowScope,loaded:Loaded){
 assertWorkflowScope(value,scope);
 const s=loaded.snapshot;
 if(!rec(value)||value.repository!==s.repository||value.headSha!==s.headSha||value.branch!==s.branch||
   value.path!==s.path||value.blobSha!==s.blobSha||value.sha256!==s.sha256)throw invalid();
 return value;
}
export function verifyScenario(value:unknown,scope:WorkflowScope,loaded:Loaded,input:ScenarioInput):ScenarioResult{
 const envelope=verifyPinned(value,scope,loaded),s=loaded.snapshot,m=envelope.simulation;
 if(!rec(m)||m.repository!==s.repository||m.commit_sha!==s.headSha||m.workflow_path!==s.path||
  m.source_sha256!==s.sha256||m.git_blob_oid!==s.blobSha||m.mode!=="declared_static_dry_run"||m.executed!==false||
  !same(m.assumed_outcomes,input.outcomes.map(x=>[x.job,x.outcome]))||
  !same(m.proposed_dependency,input.addDependency?[input.addDependency.from,input.addDependency.to]:null))throw invalid();
 const jobs=new Set(loaded.graph.jobs.map(j=>j.id));
 const ids=(v:unknown):v is string[]=>list(v,40)&&v.every(x=>jobs.has(x))&&new Set(v).size===v.length;
 const projections=(v:unknown):v is Projection[]=>Array.isArray(v)&&v.length===jobs.size&&
  v.every(j=>rec(j)&&typeof j.id==="string"&&jobs.has(j.id)&&ids(j.needs)&&ids(j.blocked_by)&&ids(j.awaiting)&&
    list(j.unknown_reasons,40)&&typeof j.declared_stage==="number"&&Number.isInteger(j.declared_stage)&&
    j.declared_stage>=0&&j.declared_stage<=40&&states.includes(j.state as typeof states[number]))&&
  new Set(v.map(j=>j.id)).size===jobs.size;
 if(!projections(m.before)||(!input.addDependency?m.after!==null:!projections(m.after))||!ids(m.affected_jobs)||!list(m.limitations,30))throw invalid();
 for(const row of m.before)if(!same([...row.needs].sort(),[...loaded.graph.jobs.find(j=>j.id===row.id)!.needs].sort()))throw invalid();
 if(Array.isArray(m.after)&&input.addDependency)for(const row of m.after){
  const old=m.before.find(j=>j.id===row.id)!;
  const expected=row.id===input.addDependency.to?[...old.needs,input.addDependency.from]:old.needs;
  if(!same([...row.needs].sort(),[...expected].sort()))throw invalid();
 }
 return {before:m.before,after:m.after as Projection[]|null,affected_jobs:m.affected_jobs,limitations:m.limitations};
}
const TARGET=".github/workflows/base64-candidate-verify.yml";
const hash=(v:unknown):v is string=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
export async function verifyNodeReview(value:unknown,scope:WorkflowScope,loaded:Loaded,job:string,sessionId:string,repoUrl:string):Promise<NodeReview>{
 const envelope=verifyPinned(value,scope,loaded),p=envelope.proposal,s=loaded.snapshot;
 if(!rec(p)||p.owner_id!==scope.sessionOwnerId||p.session_id!==sessionId||p.repository_id!==repoUrl||
   p.base_sha!==s.headSha||p.source_job!==job||p.status!=="proposed_not_executed"||p.coverage!=="targeted_node_build_only"||
   !hash(p.proposed_content_sha256)||typeof p.unified_diff!=="string"||p.unified_diff.length>65536||!list(p.required_review,20)||
   !Array.isArray(p.source_receipts)||p.source_receipts.length!==3||!rec(p.proposal)||!Array.isArray(p.proposal.edits)||p.proposal.edits.length!==1)throw invalid();
 const [workflow,pkg,lock]=p.source_receipts,edit=p.proposal.edits[0];
 if(![workflow,pkg,lock].every(r=>rec(r)&&typeof r.path==="string"&&typeof r.git_blob_oid==="string"&&/^[a-f0-9]{40}$/.test(r.git_blob_oid)&&hash(r.sha256))||
   workflow.path!==s.path||workflow.git_blob_oid!==s.blobSha||workflow.sha256!==s.sha256||
   !/(^|\/)package\.json$/.test(pkg.path)||lock.path!==pkg.path.replace(/package\.json$/,"package-lock.json")||
   !rec(edit)||edit.path!==TARGET||edit.operation!=="create"||typeof edit.proposed_content!=="string"||
   await digest(edit.proposed_content)!==p.proposed_content_sha256)throw invalid();
 const raw=p.unified_diff.split("\n");if(raw[0]!=="--- /dev/null"||raw[1]!=="+++ b/"+TARGET||!/^@@ -0,0 \+1,\d+ @@$/.test(raw[2])||!raw.slice(3,-1).every(line=>line.startsWith("+"))||
   raw.slice(3,-1).map(line=>line.slice(1)).join("\n")+"\n"!==edit.proposed_content)throw invalid();
 return {unified_diff:p.unified_diff,required_review:p.required_review,proposed_content_sha256:p.proposed_content_sha256,source_receipts:p.source_receipts as NodeReview["source_receipts"],status:p.status,coverage:p.coverage};
}
