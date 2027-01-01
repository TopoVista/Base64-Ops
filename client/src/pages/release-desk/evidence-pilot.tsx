import {useState} from "react";
import {Button} from "@/components/ui/button";
import {Textarea} from "@/components/ui/textarea";
import {parseDeclaredReleaseV2,reviewDeclaredReleaseV2} from "./evidence-v2.mjs";
import type {DeclaredPacket,DeclaredReview,Component,EvidenceState} from "./evidence-v2.mjs";
const at="2027-01-01T05:00:00.000Z", revision="a".repeat(40);
const identity={kind:"check_run" as const,appId:"synthetic-ci",context:"tests"};
const syntheticComponent=(id:string,provider:"vercel"|"render",drift=false):Component=>{
 const target={provider,projectOrServiceId:"synthetic-"+id,domain:provider==="vercel"?id+".example":null};
 return {id,repoId:"synthetic-repo-"+id,revision,target,requiredChecks:[identity],
 deployment:{target,observedAt:at,complete:true,currentId:"synthetic-deploy-"+id,currentIdAtEnd:"synthetic-deploy-"+id,records:[{target,id:"synthetic-deploy-"+id,repoId:"synthetic-repo-"+id,revision:drift?"b".repeat(40):revision,state:provider==="vercel"?"READY":"live"}]},
 ci:{repoId:"synthetic-repo-"+id,revision,observedAt:at,complete:true,ordering:"declared-authoritative",records:[{repoId:"synthetic-repo-"+id,revision,identity,ordinal:1,recordId:"synthetic-check-"+id,state:"success"}]}};
};
const api=syntheticComponent("api","render",true),worker=syntheticComponent("worker","render");worker.ci=null;
const SAMPLE=JSON.stringify({schemaVersion:2,releaseId:"synthetic-release",asOf:"2027-01-01T05:01:00.000Z",maxAgeSeconds:900,maxSkewSeconds:120,components:[syntheticComponent("web","vercel"),api,worker]},null,2);
const label:Record<EvidenceState,string>={matched:"Declared match",drift:"Declared drift",incomplete:"Incomplete",unknown:"Unknown"};
function Finding({state}:{state:EvidenceState}){return <span className="desk-status" data-status={state==="drift"?"different":state==="incomplete"?"declared_hold":state}><i aria-hidden="true"/>{label[state]}</span>}
export function ReleaseEvidencePilot({close}:{close:()=>void}){
 const [text,setText]=useState(""),[result,setResult]=useState<{packet:DeclaredPacket;review:DeclaredReview;synthetic:boolean}|null>(null),[error,setError]=useState("");
 const invalidate=(raw:string)=>{setText(raw);setResult(null);setError("");};
 const evaluate=(raw:string,synthetic=false)=>{invalidate(raw);try{const review=reviewDeclaredReleaseV2(raw);const packet=parseDeclaredReleaseV2(raw);setResult({review,packet,synthetic});}catch(e){setError(e instanceof Error?e.message:"Packet rejected.");}};
 return <main className="desk-main desk-pilot">
 <header className="desk-header"><div><h1>Release reconciliation · v2 pilot</h1><p>Review declared current-target and revision-specific CI evidence together. Local evaluation only.</p></div><Button variant="outline" onClick={close}>Return to v1 (clears v2)</Button></header>
 <div className="desk-body">
 <section className="desk-import" aria-labelledby="pilot-import-heading"><h2 id="pilot-import-heading">Import declared evidence v2</h2><p className="desk-muted">Paste a normalized schema v2 packet (64 KiB maximum), or inspect the invented example. Completeness, timestamps and ordering are your declarations, not authenticated provider facts. Exclude secrets, raw logs and personal data.</p>
 <div className="desk-import-controls desk-pilot-controls"><Button variant="outline" onClick={()=>evaluate(SAMPLE,true)}>Open synthetic v2 sample</Button><Button disabled={!text.trim()} onClick={()=>evaluate(text)}>Evaluate declared packet</Button><Button variant="ghost" onClick={()=>invalidate("")}>Clear</Button></div>
 <label htmlFor="v2-json" className="desk-label">Declared packet JSON</label><Textarea id="v2-json" className="desk-textarea" rows={5} value={text} onChange={e=>invalidate(e.target.value)} placeholder='{"schemaVersion":2,...}'/>
 {error&&<p className="desk-error" role="alert">{error} No review available.</p>}
 </section>
 <p className="desk-disclosure" role="status">{result?"Review evaluated at declared packet time.": "No v2 review available."} No provider authentication, runtime health, artifact parity or deployment approval inferred. No provider or CI actions.</p>
 {result&&<section className="desk-register-list desk-pilot-results" aria-label="Declared release evidence results">
 <header className="desk-register-intro"><div className="desk-packet-label">{result.synthetic?"SYNTHETIC SAMPLE":"DECLARED IMPORT"}</div><h2>{result.review.releaseId}</h2><p className="desk-muted">As of {result.review.asOf} · max age {result.packet.maxAgeSeconds}s · max skew {result.packet.maxSkewSeconds}s</p><p>Overall declared evidence: <Finding state={result.review.status}/></p>{result.review.skewExceeded&&<p role="status">Observation skew exceeds the declared window. Review is not a coherent live snapshot.</p>}</header>
 {result.packet.components.map(c=>{const f=result.review.components.find(x=>x.id===c.id)!;const rows=c.deployment?.records.filter(r=>r.id===c.deployment?.currentId)??[];return <article className="desk-inspector desk-pilot-item" key={c.id} aria-label={"Component "+c.id}><h2>{c.id}</h2>
 <dl><dt>Expected target · {c.target.provider}</dt><dd><code>{c.target.projectOrServiceId}{c.target.domain?" · "+c.target.domain:""}</code></dd><dt>Expected repository / full revision</dt><dd><code>{c.repoId}</code><br/><code>{c.revision}</code></dd></dl>
 <div className="desk-inspector-section"><h3>Current-target alignment</h3><Finding state={f.deployment.state}/><p>{f.deployment.reason}</p><dl><dt>Declared lookup target / time</dt><dd>{c.deployment?<><code>{c.deployment.target.projectOrServiceId}{c.deployment.target.domain?" · "+c.deployment.target.domain:""}</code><br/>{c.deployment.observedAt}</>:"Unavailable"}</dd><dt>Declared current ID</dt><dd><code>{c.deployment?.currentId??"Not provided"}</code></dd><dt>Imported current-ID record (not verified)</dt><dd>{rows.length===1?<><code>{rows[0].repoId??"Repository unavailable"}</code><br/><code>{rows[0].revision??"Revision unavailable"}</code></>:"Unresolved"}</dd></dl></div>
 <div className="desk-inspector-section"><h3>Declared required CI identity &amp; order</h3><Finding state={f.ci.state}/><p>{f.ci.reason}</p><dl><dt>Declared lookup time</dt><dd>{c.ci?.observedAt??"Unavailable"}</dd><dt>Declared ordering</dt><dd>{c.ci?.ordering??"Unavailable"}</dd><dt>Required identities</dt>{c.requiredChecks.map((q,i)=><dd key={i}><code>{q.kind} · {q.appId} · {q.context}</code></dd>)}</dl><p>Workflow/run attempt provenance is not independently verified. Unknown ordering cannot establish a match.</p></div>
 <p className="desk-muted">Runtime health: not evaluated.</p></article>})}
 </section>}
 <footer className="desk-footer">Read-only pilot. Editing or clearing the packet removes the previous review; leaving this mode discards local state. No result authorizes a deployment or claims independent verification.</footer>
 </div></main>
}
