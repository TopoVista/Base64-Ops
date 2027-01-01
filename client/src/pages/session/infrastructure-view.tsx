import {useLayoutEffect, useState} from "react";
import {loadInfrastructure} from "@/lib/api";
import {assertWorkflowScope, type WorkflowScope} from "./workflow-snapshot-auth";
import type {Inventory} from "./repository-workflow-playground";

type Edge = {consumer:string; prerequisite:string; condition:string; line:number};
type FileRow = {path:string; status:"unsupported"} | {
  path:string; status:"declared"; blobSha:string; sha256:string; runtime:"unknown";
  services:{name:string;line:number;dependsOn:boolean}[]; dependencies:Edge[];
};
type Result = {sessionId:string; repository:string; headSha:string; branch:string; runtime:string; files:FileRow[]};
const label = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;
const line = (n:number)=>Number.isSafeInteger(n)&&n>0&&n<=65536;
// Reject the entire response if any one file cannot be ordered by its declared dependencies.
function assertAcyclic(names:Set<string>, edges:Edge[]) {
  const incoming=new Map<string,number>();
  const consumers=new Map<string,string[]>();
  for(const name of names){
    incoming.set(name,0);
    consumers.set(name,[]);
  }
  for(const {prerequisite,consumer} of edges){
    consumers.get(prerequisite)!.push(consumer);
    incoming.set(consumer,incoming.get(consumer)!+1);
  }
  const ready=[...names].filter(name=>incoming.get(name)===0);
  for(let i=0;i<ready.length;i++){
    for(const consumer of consumers.get(ready[i])!){
      const count=incoming.get(consumer)!-1;
      incoming.set(consumer,count);
      if(count===0) ready.push(consumer);
    }
  }
  if(ready.length!==names.size) throw Error();
}

function checked(raw:unknown, scope:WorkflowScope, sessionId:string, inventory:Pick<Inventory,"repository"|"branch"|"headSha">) {
  assertWorkflowScope(raw,scope);
  const r=raw as Result;
  if(Object.keys(r).length!==9||r.sessionId!==sessionId || r.repository!==inventory.repository || r.headSha!==inventory.headSha ||
     r.branch!==inventory.branch || r.runtime!=="unknown" || !Array.isArray(r.files) || r.files.length>4 ||
     new Set(r.files.map(f=>f.path)).size!==r.files.length) throw Error();
  for(const f of r.files){
    if(typeof f.path!=="string"||!/^(docker-)?compose\.ya?ml$/.test(f.path)) throw Error();
    if(f.status==="unsupported" && Object.keys(f).length===2) continue;
    if(f.status!=="declared" || Object.keys(f).length!==7 || typeof f.blobSha!=="string" || typeof f.sha256!=="string" || f.runtime!=="unknown" || !/^[a-f0-9]{40}$/.test(f.blobSha) ||
       !/^[a-f0-9]{64}$/.test(f.sha256) || !Array.isArray(f.services) || !f.services.length ||
       f.services.length>100 || !Array.isArray(f.dependencies) || f.dependencies.length>f.services.length**2) throw Error();
    const names=new Set(f.services.map(s=>s.name));
    if(names.size!==f.services.length || f.services.some(s=>Object.keys(s).length!==3||typeof s.dependsOn!=="boolean"||s.dependsOn!==f.dependencies.some(e=>e.consumer===s.name)||typeof s.name!=="string" || !label.test(s.name) || !line(s.line)) ||
       new Set(f.dependencies.map(e=>e.consumer+":"+e.prerequisite)).size!==f.dependencies.length ||
       f.dependencies.some(e=>Object.keys(e).length!==4||!names.has(e.consumer)||!names.has(e.prerequisite)||!line(e.line)||
         !["implicit","service_started","service_healthy","service_completed_successfully"].includes(e.condition))) throw Error();
    assertAcyclic(names,f.dependencies);
  }
  return r.files;
}

export function InfrastructureView({scope,sessionId,inventory,getToken,read=loadInfrastructure}:{
  scope:WorkflowScope; sessionId:string; inventory:Pick<Inventory,"repository"|"branch"|"headSha">; getToken:()=>Promise<string|null>; read?:typeof loadInfrastructure;
}) {
  const [files,setFiles]=useState<FileRow[]|"error"|null>(null);
  const {repository,headSha,branch}=inventory;
  const {accountId,sessionOwnerId,slugId,branches}=scope;
  const allowed=JSON.stringify(branches);
  useLayoutEffect(()=>{
    const controller=new AbortController();
    const requestScope={accountId,sessionOwnerId,slugId,branches:JSON.parse(allowed)};
    setFiles(null);
    read(requestScope,getToken,{sessionId,repository,sha:headSha,branch},controller.signal)
      .then(raw=>{if(!controller.signal.aborted)setFiles(checked(raw,requestScope,sessionId,inventory))})
      .catch(()=>{if(!controller.signal.aborted)setFiles("error")});
    return ()=>controller.abort();
  },[accountId,sessionOwnerId,slugId,allowed,sessionId,repository,headSha,branch,inventory,getToken,read]);

  return <section aria-label="Infrastructure" className="mt-4 space-y-3 text-sm [overflow-wrap:anywhere]">
    <h3 className="font-semibold">Infrastructure · Docker Compose</h3>
    <div>{repository} · {branch}<p className="mt-1 font-mono text-xs">{headSha}</p></div>
    <p className="text-muted-foreground">Committed declarations only. Runtime state is unknown. Each file is shown separately.</p>
    {files===null?<p role="status">Reading committed files…</p>:files==="error"?
      <p role="alert">Could not verify this revision. Check the session index and reload.</p>:
      !files.length?<p>No supported root Compose files at this commit.</p>:files.map(f=>
      <article key={f.path} className="space-y-3 rounded-lg border border-border p-3">
        <h4 className="font-semibold">{f.path}</h4>
        {f.status==="unsupported"?<p>Unsupported declaration. No graph shown.</p>:<>
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{f.services.map(s=>{
            const edges=f.dependencies.filter(e=>e.consumer===s.name);
            return <li key={s.name} className="rounded-md border border-border bg-muted/30 p-3">
              <strong>{s.name}</strong> · line {s.line}
              {!edges.length?<p className="mt-2 text-muted-foreground">No explicit depends_on</p>:edges.map(e=>
                <p className="mt-2" key={e.prerequisite}>Depends on <strong>{e.prerequisite}</strong> · line {e.line}
                  {e.condition!=="implicit"&&<span className="block text-xs">{e.condition}</span>}</p>)}
            </li>})}</ul>
          <details><summary className="cursor-pointer">File identity</summary>
            <p className="font-mono text-xs">Git blob {f.blobSha}</p><p className="font-mono text-xs">SHA-256 {f.sha256}</p>
          </details>
        </>}
      </article>)}
  </section>;
}
