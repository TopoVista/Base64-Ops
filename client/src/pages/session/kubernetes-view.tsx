import {useEffect,useRef,useState} from "react";
import {BASE_API_URL} from "@/lib/env";
import {DependencyCanvas} from "./dependency-canvas";
import {assertWorkflowScope,requestWorkflowReview,type WorkflowScope} from "./workflow-snapshot-auth";
import type {Inventory} from "./repository-workflow-playground";

type FileRef={path:string;blobSha:string;sha256:string};
type Declaration=FileRef&{kind:"Service"|"Deployment"|"StatefulSet";name:string;namespace:string;lines:Record<string,number|[number,number]>};
type Match={service:Declaration;workload:Declaration};
type Result={selectedFiles:FileRef[];declaredMatchesInSelection:Match[]};
type Pin=Pick<Inventory,"repository"|"branch"|"headSha">;
const roots=["k8s","kubernetes","manifests"];
const dns=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const line=(n:unknown):n is number=>typeof n==="number"&&Number.isSafeInteger(n)&&n>0&&n<=65536;
const span=(n:unknown)=>Array.isArray(n)&&n.length===2&&line(n[0])&&line(n[1])&&n[0]<=n[1];
const fileOk=(f:FileRef)=>typeof f.path==="string"&&typeof f.blobSha==="string"&&typeof f.sha256==="string"&&f.path.length<=200&&f.path.split("/").length<=8&&/^(k8s|kubernetes|manifests)\/(?:[A-Za-z0-9][A-Za-z0-9_.-]*\/)*[A-Za-z0-9][A-Za-z0-9_.-]*\.ya?ml$/.test(f.path)&&/^[a-f0-9]{40}$/.test(f.blobSha)&&/^[a-f0-9]{64}$/.test(f.sha256);
const sameFile=(a:FileRef,b:FileRef)=>a.path===b.path&&a.blobSha===b.blobSha&&a.sha256===b.sha256;
const id=(d:Declaration)=>`${d.namespace}/${d.kind}/${d.name}`;

export function validateKubernetes(raw:unknown,scope:WorkflowScope,sessionId:string,pin:Pin):Result {
 assertWorkflowScope(raw,scope);
 const data=raw as Result&{sessionId:string;repository:string;commit:string;branch:string;status:string;runtime:string;scope:string;selectionRoots:string[]};
 if(Object.keys(data).length!==13||data.sessionId!==sessionId||data.repository!==pin.repository||data.commit!==pin.headSha||data.branch!==pin.branch||data.runtime!=="unknown"||data.status!=="declared"||data.scope!=="selected-committed-roots"||JSON.stringify(data.selectionRoots)!==JSON.stringify(roots)||!Array.isArray(data.selectedFiles)||data.selectedFiles.length<2||data.selectedFiles.length>32||!data.selectedFiles.every(f=>Object.keys(f).length===3&&fileOk(f))||new Set(data.selectedFiles.map(f=>f.path)).size!==data.selectedFiles.length||!Array.isArray(data.declaredMatchesInSelection)||data.declaredMatchesInSelection.length<1||data.declaredMatchesInSelection.length>=data.selectedFiles.length)throw Error();
 const records=new Map<string,Declaration>(),services=new Set<string>(),paths=new Map<string,string>();
 for(const pair of data.declaredMatchesInSelection){
  if(Object.keys(pair).length!==2)throw Error();
  const {service,workload}=pair;
  if(service.kind!=="Service"||!["Deployment","StatefulSet"].includes(workload.kind)||service.namespace!==workload.namespace||services.has(id(service)))throw Error();
  services.add(id(service));
  for(const d of [service,workload]){
   if(Object.keys(d).length!==7||!fileOk(d)||!data.selectedFiles.some(f=>sameFile(f,d))||typeof d.name!=="string"||typeof d.namespace!=="string"||!dns.test(d.name)||!dns.test(d.namespace)||!d.lines||Object.keys(d.lines).length!==(d.kind==="Service"?5:6)||!["apiVersion","kind","name","namespace"].every(k=>line(d.lines[k]))||(d.kind==="Service"?!span(d.lines.selector):!span(d.lines.matchLabels)||!span(d.lines.podLabels)))throw Error();
   const key=id(d),prior=records.get(key);
   if(prior&&JSON.stringify(prior)!==JSON.stringify(d))throw Error();
   if(paths.has(d.path)&&paths.get(d.path)!==key)throw Error();
   records.set(key,d);paths.set(d.path,key);
  }
 }
 return {selectedFiles:data.selectedFiles,declaredMatchesInSelection:data.declaredMatchesInSelection};
}

function KubeGraph({data,pin}:{data:Result;pin:Pin}){
 const records=new Map<string,Declaration>(),services:string[]=[],workloads:string[]=[];
 for(const {service,workload} of data.declaredMatchesInSelection){
  records.set(id(service),service);records.set(id(workload),workload);services.push(id(service));if(!workloads.includes(id(workload)))workloads.push(id(workload));
 }
 const [selected,setSelected]=useState(services[0]);
 const active=records.get(selected)??records.get(services[0])!;
 const matches=data.declaredMatchesInSelection.filter(e=>id(e.service)===id(active)||id(e.workload)===id(active));
 const repoParts=pin.repository.split("/");
 const link=repoParts.length===2&&repoParts.every(p=>/^[A-Za-z0-9_.-]+$/.test(p))?`https://github.com/${repoParts.map(encodeURIComponent).join("/")}/blob/${pin.headSha}/${active.path.split("/").map(encodeURIComponent).join("/")}#L${active.lines.name}`:null;
 return <div className="space-y-3">
 <div className="grid min-w-0 gap-3 xl:grid-cols-[minmax(0,1fr)_minmax(14rem,20rem)]">
 <DependencyCanvas nodes={[...records].map(([key,d])=>({id:key,line:Number(d.lines.name),detail:d.kind+" · "+d.name}))} layers={[services,workloads]} edges={data.declaredMatchesInSelection.map(({service,workload})=>({from:id(service),to:id(workload)}))} selected={id(active)} onSelect={setSelected} label="Scrollable Kubernetes selector canvas" nodeLabel="matched resources" layerLabels={["Services","Selected workloads"]} help="Arrows mean a declared selector match, not deployment order, reachability or observed traffic."/>
 <aside aria-label="Selected Kubernetes resource" className="min-w-0 rounded-md border border-border p-3">
 <p className="text-xs text-muted-foreground">Selected resource</p><h5 className="mt-1 break-all font-semibold">{active.kind} · {active.name}</h5>
 <p className="text-xs text-muted-foreground">Namespace {active.namespace}</p><p className="mt-2 break-all text-xs">{active.path} · line {active.lines.name}</p>
 {link&&<a className="mt-2 inline-block text-sm text-primary underline focus-visible:outline-2" target="_blank" rel="noreferrer" href={link}>Inspect committed definition</a>}
 <h6 className="mt-3 text-xs font-semibold">Declared selector matches</h6>
 {matches.map(({service,workload})=><p key={id(service)} className="mt-1 break-words text-xs">{service.name} selects {workload.name}</p>)}
 </aside></div>
 <ul aria-label="Declared Kubernetes selector matches" className="divide-y divide-border border-y border-border">{data.declaredMatchesInSelection.map(({service,workload})=><li key={id(service)} className="py-2 text-xs break-words">{id(service)} selects {id(workload)} · selector lines {String(service.lines.selector)} · pod label lines {String(workload.lines.podLabels)}</li>)}</ul>
 <details><summary className="cursor-pointer">Selected committed file identities ({data.selectedFiles.length})</summary>{data.selectedFiles.map(f=><div key={f.path} className="mt-2 break-all text-xs"><strong>{f.path}</strong><p className="font-mono">Git blob {f.blobSha}</p><p className="font-mono">SHA-256 {f.sha256}</p></div>)}</details>
 </div>;
}
export function KubernetesView({scope,sessionId,inventory,getToken}:{scope:WorkflowScope;sessionId:string;inventory:Pin;getToken:()=>Promise<string|null>}){
 const [result,setResult]=useState<Result|"error"|"loading"|null>(null);
 const request=useRef<AbortController|null>(null);
 useEffect(()=>()=>request.current?.abort(),[]);
 async function load(){
  request.current?.abort(); const controller=new AbortController();request.current=controller;setResult("loading");
  try{
   const raw=await requestWorkflowReview(BASE_API_URL,scope,getToken,"kubernetes-infrastructure",{sessionId,repository:inventory.repository,sha:inventory.headSha,branch:inventory.branch},controller.signal);
   const checked=validateKubernetes(raw,scope,sessionId,inventory);
   if(!controller.signal.aborted)setResult(checked);
  }catch{if(!controller.signal.aborted)setResult("error");}
 }
 return <section aria-label="Kubernetes declarations" className="space-y-3 rounded-lg border border-border p-3">
 <h4 className="font-semibold">Infrastructure · Kubernetes</h4>
 <p className="text-muted-foreground">Committed declarations only. Runtime state is unknown. Reads supported plain Service, Deployment and StatefulSet manifests in k8s/, kubernetes/ and manifests/. Only unambiguous same-namespace selector matches are shown; other resources, Helm, overlays and cluster state are not represented.</p>
 <button type="button" disabled={result==="loading"} onClick={()=>void load()} className="min-h-11 rounded-md border border-border px-3 text-sm font-medium hover:bg-muted focus-visible:outline-2 disabled:opacity-50">{result===null?"Load Kubernetes declarations":"Reload Kubernetes declarations"}</button>
 {result==="loading"?<p role="status">Reading committed manifests…</p>:result==="error"?<p role="alert">Kubernetes declaration unavailable. No supported, unambiguous match was verified for this exact indexed revision. Check the manifests and session index, then reload. No graph shown.</p>:result&&<KubeGraph data={result} pin={inventory}/>}
 </section>;
}
