import { isAlias, isMap, isScalar, isSeq, parseDocument, visit } from "yaml";
import { createTwoFilesPatch } from "diff";

const ID=/^[A-Za-z_][A-Za-z0-9_-]{0,79}$/;
const PATH=/^\.github\/workflows\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\.ya?ml$/;
const SHA=/^[a-f0-9]{40}$/i;
const REPO=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
function reject(message:string):never{throw Error(message)}
export type Job={id:string;needs:string[];line:number;layer:number;conditional:boolean;reusable:boolean};
type Edit={start:number;end:number;text:string};
export type Graph={jobs:Job[];edges:{from:string;to:string}[];layers:string[][];editBlocked:string|null};
export type Identity={repo:string;sha:string;path:string;source:"manual-unverified"|"synthetic"};
export const SAMPLE="name: Review checks\non: [workflow_dispatch]\npermissions:\n  contents: read\njobs:\n  lint:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo lint fixture\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo test fixture\n  build:\n    needs: [test]\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo build fixture\n";
export const SAMPLE_ID:Identity={repo:"example/review-fixture",sha:"0".repeat(40),path:".github/workflows/review.yml",source:"synthetic"};
export function validateIdentity(value:Identity):Identity {
 if(!REPO.test(value.repo)||!SHA.test(value.sha)||!PATH.test(value.path)||!["manual-unverified","synthetic"].includes(value.source))reject("Enter a repository, 40-character commit SHA and workflow YAML path.");
 return {...value,sha:value.sha.toLowerCase()};
}
export async function digest(source:string):Promise<string>{
 const data=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(source));
 return Array.from(new Uint8Array(data),x=>x.toString(16).padStart(2,"0")).join("");
}
function lineAt(source:string,position:number){return source.slice(0,position).split("\n").length;}
function checkedSource(source:string){
 if(typeof source!=="string"||new TextEncoder().encode(source).length>65536||!source.trim()||source.includes("\0")||source.charCodeAt(0)===0xfeff||source.replace(/\r\n/g,"").includes("\r"))reject("Use one nonempty UTF-8 YAML file, at most 64 KB, without BOM or lone CR.");
 const doc=parseDocument(source,{version:"1.2",uniqueKeys:true,strict:true});
 if(doc.errors.length||doc.warnings.length||!isMap(doc.contents))reject("YAML is malformed, multiple-document or unsupported.");
 let count=0;
 visit(doc,{Node(_key,node){count++;if(count>10000||isAlias(node)||node.anchor||node.tag)reject("Aliases, anchors, explicit tags and excessive YAML complexity are unsupported.");}});
 const jobs=doc.get("jobs",true);
 if(!isMap(jobs)||jobs.items.length<1||jobs.items.length>40)reject("Expected 1–40 named jobs in a jobs mapping.");
 const raw=new Map<string,{needs:string[];line:number;conditional:boolean;reusable:boolean;node:import("yaml").YAMLMap;keyStart:number;needsNode:unknown}>();
 for(const pair of jobs.items){
  if(!isScalar(pair.key)||typeof pair.key.value!=="string"||!ID.test(pair.key.value)||["__proto__","prototype","constructor"].includes(pair.key.value)||!isMap(pair.value)||!pair.key.range)reject("Unsupported job identifier or structure.");
  const id=pair.key.value, node=pair.value; const n:unknown=node.get("needs",true);
  const values=n===undefined?[]:isScalar(n)?[n.value]:isSeq(n)?n.items.map(v=>isScalar(v)?v.value:null):reject("Only static job dependency names are supported.");
  if(values.some(v=>typeof v!=="string"||!ID.test(v))||new Set(values).size!==values.length)reject("Malformed or repeated dependency names.");
  raw.set(id,{needs:values as string[],line:lineAt(source,pair.key.range[0]),conditional:node.has("if"),reusable:node.has("uses"),node,keyStart:pair.key.range[0],needsNode:n});
 }
 const done=new Map<string,number>(), visiting=new Set<string>();
 const depth=(id:string):number=>{
  if(done.has(id))return done.get(id)!;
  if(visiting.has(id))reject("Dependency cycle in imported workflow.");
  const current=raw.get(id);if(!current)reject("Dependency references a missing job.");
  visiting.add(id);const d=1+Math.max(0,...current.needs.map(depth));visiting.delete(id);done.set(id,d);return d;
 };
 const rows=Array.from(raw.entries()).map(([id,v])=>({id,needs:v.needs,line:v.line,layer:depth(id),conditional:v.conditional,reusable:v.reusable}));
 const layers=Array.from({length:Math.max(...rows.map(r=>r.layer))},(_,i)=>rows.filter(r=>r.layer===i+1).map(r=>r.id));
 const edges=rows.flatMap(j=>j.needs.map(from=>({from,to:j.id})));
 // Inspect all valid static graphs, but do not edit any workflow with release/control
 // semantics, dynamic predicates, reusable workflows, or explicit data-output edges.
 const plain=doc.toJS({maxAliasCount:0});
 const rootKeys=Object.keys(plain);
 const safeRoot=rootKeys.every(k=>["name","on","permissions","jobs"].includes(k));
 const triggers=plain.on;
 const safeTriggers=Array.isArray(triggers)?triggers.length===1&&triggers[0]==="workflow_dispatch":triggers==="workflow_dispatch";
 const allowedKeys=new Set(["name","runs-on","needs","steps","timeout-minutes"]);
 const safeJob=Array.from(raw.values()).every(v=>!v.conditional&&!v.reusable&&v.node.items.every(p=>isScalar(p.key)&&typeof p.key.value==="string"&&allowedKeys.has(p.key.value)));
 const forbidden=/\$\{\{|\bdeploy\b|\bpublish\b|\brelease\b|\bproduction\b|\bsecret\b|\bpermission\b|\bconcurrency\b/i;
 const plainJobs=JSON.stringify(plain.jobs);
 const safePermission=plain.permissions&&typeof plain.permissions==="object"&&Object.keys(plain.permissions).length===1&&plain.permissions.contents==="read";
 // Only manually dispatched simple read-only check workflows are editable; others are view-only.
 const editBlocked=!safeRoot||!safeTriggers||!safeJob||!safePermission||forbidden.test(plainJobs)?"View only: unsupported conditions, outputs, job controls, release semantics or permissions.":"";
 const graph:Graph={jobs:rows,edges,layers,editBlocked:editBlocked||null};
 return {doc,raw,graph,plain};
}
export function inspect(source:string):Graph{return checkedSource(source).graph;}
function closure(graph:Graph,id:string){const found=new Set([id]);const queue=[id];while(queue.length){for(const edge of graph.edges){if(edge.from===queue[0]&&!found.has(edge.to)){found.add(edge.to);queue.push(edge.to);}}queue.shift();}return [...found].sort();}
export function addDependency(source:string,from:string,to:string,identity:Identity){
 const target=validateIdentity(identity), base=checkedSource(source);
 if(base.graph.editBlocked)reject(base.graph.editBlocked);
 if(!ID.test(from)||!ID.test(to)||from===to||!base.raw.has(from)||!base.raw.has(to))reject("Choose two different existing jobs.");
 const row=base.raw.get(to)!;
 if(row.needs.includes(from)||closure(base.graph,from).includes(to))reject("This dependency is already present or transitively satisfied.");
 if(closure(base.graph,to).includes(from))reject("The new dependency would create a cycle.");
 const n:unknown=row.node.get("needs",true);let edit:Edit;
 if(n===undefined){
  const keyLineStart=source.lastIndexOf("\n",row.keyStart-1)+1;
  const keyLineEnd=source.indexOf("\n",row.keyStart);
  const firstKey=row.node.items[0]?.key;
  if(keyLineEnd<0||!isScalar(firstKey)||!firstKey.range||row.node.flow)reject("Unsupported target layout.");
  const part=source.slice(keyLineStart,keyLineEnd).replace(/\r$/,"");
  const indent=source.slice(source.lastIndexOf("\n",firstKey.range[0]-1)+1,firstKey.range[0]);
  if(!new RegExp("^ *"+to+": *$").test(part)||!/^ +$/.test(indent)||indent.length<=row.keyStart-keyLineStart)reject("Unsupported job header; no source changes made.");
  const eol=source.slice(keyLineEnd-1,keyLineEnd)==="\r"?"\r\n":"\n";
  edit={start:keyLineEnd+1,end:keyLineEnd+1,text:indent+"needs: ["+from+"]"+eol};
 } else {
  if((!isScalar(n)&&!isSeq(n))||!n.range||row.node.flow)reject("Unsupported dependency layout.");
  const [start,end]=n.range;const piece=source.slice(start,end);
  if(isScalar(n)&&typeof n.value==="string"&&piece===n.value&&ID.test(piece)){
   edit={start,end,text:"["+piece+", "+from+"]"};
  } else if(isSeq(n)&&n.flow&&/^\[(?:[A-Za-z_][A-Za-z0-9_-]*(?: *, *[A-Za-z_][A-Za-z0-9_-]*)*)?\]$/.test(piece)){
   edit={start:end-1,end:end-1,text:(row.needs.length?", ":"")+from};
  } else reject("Only plain scalar or single-line flow needs lists can be edited; the original is unchanged.");
 }
 const candidate=source.slice(0,edit.start)+edit.text+source.slice(edit.end);
 const next=checkedSource(candidate);
 const expected=structuredClone(base.plain);expected.jobs[to].needs=[...row.needs,from];
 // Compare semantic content after normalizing the one changed field; no other field may change.
 const actual=next.plain;
 const compare=(a:unknown,b:unknown):boolean=>{
  if(a===b)return true;
  if(Array.isArray(a)&&Array.isArray(b))return a.length===b.length&&a.every((v,i)=>compare(v,b[i]));
  if(a&&b&&typeof a==="object"&&typeof b==="object"&&!Array.isArray(a)&&!Array.isArray(b)){
   const x=a as Record<string,unknown>,y=b as Record<string,unknown>;return Object.keys(x).length===Object.keys(y).length&&Object.keys(x).every(k=>Object.hasOwn(y,k)&&compare(x[k],y[k]));
  }return false;
 };
 if(!compare(expected,actual)||next.graph.editBlocked)reject("Round-trip validation failed; no candidate produced.");
 return {target,before:base.graph,after:next.graph,affected:closure(next.graph,to),edit,candidate,patch:createTwoFilesPatch("a/"+target.path,"b/"+target.path,source,candidate,"","",{context:2}),scope:"local-review-only" as const,executed:false as const};
}
