import {parseDocument} from "yaml";
import {digest,inspect,type Graph} from "./source-graph.ts";

export type LocalSnapshot={name:string;source:string};
type Declaration={id:string;fields:string[];needs:string[];line:number};
type Change={id:string;kind:"added"|"removed"|"modified";fields:string[];baseLine:number|null;headLine:number|null};
type Edge={from:string;to:string};
type TriggerChange={event:string;kind:"added"|"removed"|"modified";fields:string[]};
type Parsed={graph:Graph;jobs:Record<string,Record<string,unknown>>;trigger:Record<string,unknown>;events:string[];topologyUnknown:string[];root:Record<string,unknown>};
type Summary={name:string;sha256:string;events:string[]|null;jobs:Declaration[]|null;edges:Edge[]|null;error:string|null};
export type Review={schemaVersion:1;scope:"local-declarations-only";providerVerified:false;executed:false;base:Summary;head:Summary;bytesChanged:boolean;changes:Change[]|null;edgesAdded:Edge[]|null;edgesRemoved:Edge[]|null;triggerChanged:boolean|null;triggerChanges:TriggerChange[]|null;otherWorkflowFieldsChanged:boolean|null;workflowFieldsChanged:string[]|null;impact:{base:string[];head:string[]}|null;limitations:string[]};

const NAME=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\.ya?ml$/;
const EVENT=/^[a-z_][a-z0-9_]{0,79}$/;
const FIELD=/^[A-Za-z][A-Za-z0-9_-]{0,79}$/;
const isRecord=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==="object"&&!Array.isArray(value);
function canonical(value:unknown):string {
 if(Array.isArray(value))return "["+value.map(canonical).join(",")+"]";
 if(isRecord(value))return "{"+Object.keys(value).sort().map(k=>JSON.stringify(k)+":"+canonical(value[k])).join(",")+"}";
 if(typeof value==="number"&&!Number.isFinite(value))return "nonfinite:"+String(value);
 return JSON.stringify(value)??"undefined";
}
function namedEvents(value:unknown):string[] {
 const names=typeof value==="string"?[value]:Array.isArray(value)?value:isRecord(value)?Object.keys(value):[];
 if(!names.length||names.some(v=>typeof v!=="string"||!EVENT.test(v))||new Set(names).size!==names.length)throw Error("Trigger declarations are not a recognizable static event list.");
 return (names as string[]).sort();
}
function triggerMap(value:unknown):Record<string,unknown>{
 const names=namedEvents(value);
 const map=Object.fromEntries(names.map(name=>[name,isRecord(value)?value[name]??null:null]));
 if(Object.values(map).some(v=>v!==null&&!isRecord(v)))throw Error("Unsupported trigger configuration.");
 return map;
}
function parse(source:string):Parsed {
 const graph=inspect(source);
 // inspect already applies strict YAML/no aliases or tags, bounded AST/dependency validation.
 const root:unknown=parseDocument(source,{version:"1.2",strict:true,uniqueKeys:true}).toJS({maxAliasCount:0});
 if(!isRecord(root)||!isRecord(root.jobs))throw Error("Workflow declaration shape is unsupported.");
 const jobs:Record<string,Record<string,unknown>>=Object.create(null);
 const topologyUnknown:string[]=[];
 for(const job of graph.jobs){
  const value=root.jobs[job.id];
  if(!isRecord(value))throw Error("Unsupported job declaration.");
  jobs[job.id]=value;
  if(job.conditional||job.reusable||Object.hasOwn(value,"strategy")||Object.hasOwn(value,"continue-on-error")||Object.hasOwn(value,"concurrency")){
   topologyUnknown.push(job.id);
  }else if(typeof value["runs-on"]!=="string"||value["runs-on"].includes("${{")){
   topologyUnknown.push(job.id);
  }
 }
 // Even predictable static edges do not imply runner availability, success or actual execution.
 return {graph,jobs,trigger:triggerMap(root.on),events:namedEvents(root.on),root,topologyUnknown};
}
function load(snapshot:LocalSnapshot){
 if(!NAME.test(snapshot.name)||new TextEncoder().encode(snapshot.source).length>65536||!snapshot.source.trim())throw Error("Select a nonempty workflow .yml/.yaml file of at most 64 KB.");
 try{return {parsed:parse(snapshot.source),error:null as string|null};}catch{return {parsed:null,error:"Static declaration comparison unavailable for this input. No unsupported structure was inferred."};}
}
function fields(a:Record<string,unknown>,b:Record<string,unknown>):string[]{
 return [...new Set([...Object.keys(a),...Object.keys(b)])].filter(k=>Object.hasOwn(a,k)!==Object.hasOwn(b,k)||canonical(a[k])!==canonical(b[k])).map(k=>FIELD.test(k)?k:"other declaration").filter((v,i,vv)=>vv.indexOf(v)===i).sort();
}
function edgeKey(e:Edge){return e.from+"\u0000"+e.to;}
function edgeDiff(a:Edge[],b:Edge[]){const keys=new Set(b.map(edgeKey));return a.filter(e=>!keys.has(edgeKey(e))).sort((x,y)=>edgeKey(x).localeCompare(edgeKey(y)));}
function reachable(graph:Graph,changed:string[]){
 const known=new Set(graph.jobs.map(j=>j.id)),seen=new Set(changed.filter(j=>known.has(j))),queue=[...seen];
 while(queue.length){const current=queue.shift();for(const e of graph.edges){if(e.from===current&&!seen.has(e.to)){seen.add(e.to);queue.push(e.to);}}}
 return [...seen].sort();
}
function summary(snapshot:LocalSnapshot,sha256:string,parsed:Parsed|null,error:string|null):Summary{
 return {name:snapshot.name,sha256,events:parsed?.events??null,jobs:parsed?.graph.jobs.map(j=>({id:j.id,needs:j.needs,line:j.line,fields:Object.keys(parsed.jobs[j.id]).map(k=>FIELD.test(k)?k:"other declaration").sort()}))??null,edges:parsed?.graph.edges??null,error};
}
export async function compareWorkflows(base:LocalSnapshot,head:LocalSnapshot):Promise<Review>{
 const a=load(base),b=load(head);
 const [baseHash,headHash]=await Promise.all([digest(base.source),digest(head.source)]);
 const result:Review={schemaVersion:1,scope:"local-declarations-only",providerVerified:false,executed:false,base:summary(base,baseHash,a.parsed,a.error),head:summary(head,headHash,b.parsed,b.error),bytesChanged:baseHash!==headHash,changes:null,edgesAdded:null,edgesRemoved:null,triggerChanged:null,triggerChanges:null,otherWorkflowFieldsChanged:null,workflowFieldsChanged:null,impact:null,limitations:["Local bytes only; repository, revision lineage and current remote HEAD are not verified.","Declared changes are not a safety, CI execution, runtime, or release verdict."]};
 if(!a.parsed||!b.parsed){result.limitations.push("At least one file cannot be parsed as a supported static workflow. Change and impact analysis withheld.");return result;}
 const left=a.parsed,right=b.parsed;
 const names=[...new Set([...Object.keys(left.jobs),...Object.keys(right.jobs)])].sort();
 const changes:Change[]=[];
 for(const id of names){
  const original=left.jobs[id],candidate=right.jobs[id],baseJob=left.graph.jobs.find(j=>j.id===id),headJob=right.graph.jobs.find(j=>j.id===id),baseLine=baseJob?.line??null,headLine=headJob?.line??null;
  if(!original&&candidate)changes.push({id,kind:"added",fields:fields({},candidate),baseLine,headLine});
  else if(original&&!candidate)changes.push({id,kind:"removed",fields:fields(original,{}),baseLine,headLine});
  else if(original&&candidate){
   if(!baseJob||!headJob)throw Error("Static job graph is inconsistent.");
   // GitHub needs accepts a string or list of prerequisite identifiers.
   // The already-validated graph determines that dependency set; text/order
   // changes remain visible in exact hashes, not a false semantic job change.
   // Preserve comparison ordering for every other declaration (steps, filters, matrix).
   const changed=fields(original,candidate).filter(key=>key!=="needs");
   if(canonical([...baseJob.needs].sort())!==canonical([...headJob.needs].sort()))changed.push("needs");
   if(changed.length)changes.push({id,kind:"modified",fields:changed.sort(),baseLine,headLine});
  }
 }
 result.changes=changes;
 result.edgesAdded=edgeDiff(right.graph.edges,left.graph.edges);
 result.edgesRemoved=edgeDiff(left.graph.edges,right.graph.edges);
 result.triggerChanges=[];
 for(const event of [...new Set([...left.events,...right.events])].sort()){
  const had=Object.hasOwn(left.trigger,event),has=Object.hasOwn(right.trigger,event),a=left.trigger[event],b=right.trigger[event];
  if(!had&&has)result.triggerChanges.push({event,kind:"added",fields:isRecord(b)?fields({},b):[]});
  else if(had&&!has)result.triggerChanges.push({event,kind:"removed",fields:isRecord(a)?fields(a,{}):[]});
  else if(canonical(a)!==canonical(b)){
   const changed=fields(isRecord(a)?a:{},isRecord(b)?b:{});
   result.triggerChanges.push({event,kind:"modified",fields:changed.length?changed:["configuration"]});
  }
 }
 result.triggerChanged=result.triggerChanges.length>0;
 const other=(value:Record<string,unknown>)=>Object.fromEntries(Object.entries(value).filter(([key])=>key!=="jobs"&&key!=="on"));
 result.workflowFieldsChanged=fields(other(left.root),other(right.root));
 result.otherWorkflowFieldsChanged=result.workflowFieldsChanged.length>0;
 if(left.topologyUnknown.length||right.topologyUnknown.length){
  result.limitations.push("Dependency impact unknown: conditional, reusable, matrix, dynamic runner or advanced job declarations are present. Static declared edges only.");
 }else{
  result.impact={base:reachable(left.graph,changes.map(c=>c.id)),head:reachable(right.graph,changes.map(c=>c.id))};
  result.limitations.push("Affected sets are static downstream reachability from changed job declarations, not runtime outcomes or durations.");
 }
 if(result.triggerChanged||result.otherWorkflowFieldsChanged)result.limitations.push("Workflow-level or trigger changes may affect eligibility and behavior beyond this dependency graph; their runtime impact is unknown.");
 return result;
}
export function reviewText(review:Review):string{
 const lines=["# Local workflow declaration review","Scope: local bytes only; repository identity and remote HEAD unverified. No execution.","","Base: "+review.base.name+" — SHA-256 "+review.base.sha256,"Candidate: "+review.head.name+" — SHA-256 "+review.head.sha256,"Bytes changed: "+(review.bytesChanged?"yes":"no"),""];
 if(!review.changes)lines.push("Change analysis: unknown.");
 else{
  lines.push("Changed jobs: "+review.changes.length);
  for(const c of review.changes)lines.push("- "+c.kind+": "+c.id+" ("+c.fields.join(", ")+")");
  lines.push("Trigger declaration changed: "+(review.triggerChanged?"yes":"no"),"Other workflow declarations changed: "+(review.otherWorkflowFieldsChanged?"yes":"no"));
  for(const c of review.triggerChanges??[])lines.push("- "+c.kind+" event: "+c.event+" ("+c.fields.join(", ")+")");
  if(review.workflowFieldsChanged?.length)lines.push("Other changed fields: "+review.workflowFieldsChanged.join(", "));
  for(const e of review.edgesAdded??[])lines.push("- Added dependency: "+e.from+" → "+e.to);
  for(const e of review.edgesRemoved??[])lines.push("- Removed dependency: "+e.from+" → "+e.to);
  lines.push(review.impact?"Declared downstream sets: base ["+review.impact.base.join(", ")+"]; candidate ["+review.impact.head.join(", ")+"]":"Declared downstream impact: unknown.");
 }
 lines.push("","Limitations:",...review.limitations.map(x=>"- "+x));
 return lines.join("\n");
}
