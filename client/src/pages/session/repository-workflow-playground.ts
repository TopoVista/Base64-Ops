import { addDependency, digest, inspect } from "../workflow-studio/source-graph.ts";
import {isMap,isSeq,isScalar,parseDocument} from "yaml";
import {createTwoFilesPatch} from "diff";
import {retryInstallScript} from "../workflow-studio/retry-policy.ts";
import type { Graph } from "../workflow-studio/source-graph.ts";

const REPO=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
const SHA=/^[a-f0-9]{40}$/;
const HASH=/^[a-f0-9]{64}$/;
const PATH=/^\.github\/workflows\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\.ya?ml$/;
export type WorkflowEntry={path:string;blobSha:string};
export type Inventory={repository:string;headSha:string;branch:string;workflows:WorkflowEntry[];truncated:boolean};
export type Snapshot={repository:string;headSha:string;branch:string;path:string;blobSha:string;sha256:string;content:string};
export type Loaded={snapshot:Snapshot;graph:Graph};
const isRecord=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
const branchOk=(b:unknown):b is string=>typeof b==="string"&&b.length>0&&b.length<=250&&!/[\u0000-\u001f\u007f]/.test(b);
export function repositorySlug(url:string):string{
 const match=/^https:\/\/github\.com\/([^/?#]+\/[^/?#]+)\/?$/i.exec(url.replace(/\.git$/i,""));
 if(!match||!REPO.test(match[1]))throw Error("Session repository identity is unavailable.");
 return match[1];
}
export function verifyInventory(value:unknown,repo:string):Inventory{
 if(!isRecord(value)||typeof value.repository!=="string"||value.repository.toLowerCase()!==repo.toLowerCase()||
 typeof value.headSha!=="string"||!SHA.test(value.headSha)||!branchOk(value.branch)||
 !Array.isArray(value.workflows)||value.workflows.length>40||typeof value.truncated!=="boolean")throw Error("Repository workflow inventory identity is unavailable.");
 const workflows=value.workflows.map((entry:unknown)=>{
  if(!isRecord(entry)||typeof entry.path!=="string"||!PATH.test(entry.path)||typeof entry.blobSha!=="string"||!SHA.test(entry.blobSha))throw Error("Repository inventory contains an invalid workflow.");
  return {path:entry.path,blobSha:entry.blobSha};
 });
 if(new Set(workflows.map(w=>w.path)).size!==workflows.length)throw Error("Duplicate workflow paths are not supported.");
 return {repository:value.repository,headSha:value.headSha,branch:value.branch,workflows,truncated:value.truncated};
}
export async function loadSnapshot(value:unknown,inventory:Inventory,entry:WorkflowEntry):Promise<Loaded>{
 if(!isRecord(value)||value.repository!==inventory.repository||value.headSha!==inventory.headSha||value.branch!==inventory.branch||
 value.path!==entry.path||value.blobSha!==entry.blobSha||!inventory.workflows.some(w=>w.path===entry.path&&w.blobSha===entry.blobSha)||
 typeof value.sha256!=="string"||!HASH.test(value.sha256)||typeof value.content!=="string"||
 new TextEncoder().encode(value.content).byteLength>65536||await digest(value.content)!==value.sha256)throw Error("The workflow bytes do not match the selected committed snapshot.");
 const snapshot:Snapshot={repository:value.repository,headSha:value.headSha,branch:value.branch,path:value.path,blobSha:value.blobSha,sha256:value.sha256,content:value.content};
 return {snapshot,graph:inspect(snapshot.content)};
}
export function previewDependency(loaded:Loaded,from:string,to:string){
 const s=loaded.snapshot;
 // Reuse exact static parser and byte-preserving mutation. Its generic manual
 // identity is not a provenance claim; only our separately verified snapshot
 // metadata is returned in this protected review receipt.
 const result=addDependency(s.content,from,to,{repo:s.repository,sha:s.headSha,path:s.path,source:"manual-unverified"});
 return {schemaVersion:1,kind:"dependency" as const,source:"committed-workspace-snapshot" as const,repository:s.repository,branch:s.branch,headSha:s.headSha,path:s.path,blobSha:s.blobSha,sha256:s.sha256,
  from,to,affected:result.affected,after:result.after,patch:result.patch,scope:"local-review-only" as const,providerVerified:false,executed:false,repositoryModified:false};
}
// Bounded recovery is an actual YAML step replacement, not a simulated AI
// or newly invented runner. Only an existing simple unquoted Node install
// step on a supported Ubuntu manual/read-only workflow may be changed.
const INSTALL_COMMAND="npm ci --ignore-scripts";
const SUPPORTED_RUNNERS=new Set(["ubuntu-latest","ubuntu-24.04","ubuntu-22.04"]);
const checkedDocument=(source:string)=>parseDocument(source,{version:"1.2",uniqueKeys:true,strict:true});
export type RetryOption={job:string;step:number};
export function eligibleRetrySteps(loaded:Loaded):RetryOption[]{
 if(loaded.graph.editBlocked)return [];
 const doc=checkedDocument(loaded.snapshot.content),jobs=doc.get("jobs",true);
 if(!isMap(jobs))return [];
 const options:RetryOption[]=[];
 for(const job of loaded.graph.jobs){
  const node=jobs.get(job.id,true);
  if(!isMap(node)||!SUPPORTED_RUNNERS.has(String(node.get("runs-on"))))continue;
  const steps=node.get("steps",true);
  if(!isSeq(steps))continue;
  steps.items.forEach((step,index)=>{
   if(!isMap(step)||step.flow||!step.items.every(p=>isScalar(p.key)&&["name","run"].includes(String(p.key.value))))return;
   const run=step.get("run",true);
   if(isScalar(run)&&run.value===INSTALL_COMMAND&&run.range&&loaded.snapshot.content.slice(run.range[0],run.range[1])===INSTALL_COMMAND)options.push({job:job.id,step:index});
  });
 }
 return options;
}
export function previewRetry(loaded:Loaded,option:RetryOption,budget:1|2){
 if(loaded.graph.editBlocked||![1,2].includes(budget)||!eligibleRetrySteps(loaded).some(o=>o.job===option.job&&o.step===option.step))throw Error("This committed install step is not eligible for bounded recovery.");
 const s=loaded.snapshot,doc=checkedDocument(s.content),node=doc.getIn(["jobs",option.job,"steps",option.step,"run"],true);
 if(!isScalar(node)||!node.range)throw Error("Install step layout is unsupported.");
 const [start,end]=node.range,lineStart=s.content.lastIndexOf("\n",start-1)+1,lineEnd=s.content.indexOf("\n",end);
 const header=s.content.slice(lineStart,start),tail=s.content.slice(end,lineEnd<0?s.content.length:lineEnd).replace(/\r$/,"");
 const matched=/^( *)(- )?run: +$/.exec(header);
 if(!matched||!/^ *$/.test(tail))throw Error("Install step has an unsupported inline layout; source was not changed.");
 const eol=s.content.includes("\r\n")?"\r\n":"\n";
 const indent=" ".repeat(matched[1].length+(matched[2]?4:2));
 const script=retryInstallScript("node",budget);
 const candidate=s.content.slice(0,start)+"|-"+eol+script.split("\n").map(line=>indent+line).join(eol)+s.content.slice(end);
 const parsed=checkedDocument(candidate);
 const expected=structuredClone(doc.toJS({maxAliasCount:0}));
 expected.jobs[option.job].steps[option.step].run=script;
 if(parsed.errors.length||parsed.warnings.length||JSON.stringify(expected)!==JSON.stringify(parsed.toJS({maxAliasCount:0})))throw Error("Recovery round-trip validation failed; source remains unchanged.");
 const after=inspect(candidate),seen=new Set([option.job]),queue=[option.job];
 while(queue.length){const id=queue.shift();for(const edge of after.edges)if(edge.from===id&&!seen.has(edge.to)){seen.add(edge.to);queue.push(edge.to);}}
 return {schemaVersion:1,kind:"retry" as const,source:"committed-workspace-snapshot" as const,repository:s.repository,branch:s.branch,headSha:s.headSha,path:s.path,blobSha:s.blobSha,sha256:s.sha256,job:option.job,step:option.step,budget,affected:[...seen].sort(),after,patch:createTwoFilesPatch("a/"+s.path,"b/"+s.path,s.content,candidate,"","",{context:2}),scope:"local-review-only" as const,providerVerified:false,executed:false,repositoryModified:false};
}
export type Proposal=ReturnType<typeof previewDependency>|ReturnType<typeof previewRetry>;
