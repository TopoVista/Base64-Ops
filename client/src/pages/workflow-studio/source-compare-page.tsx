import {RepositoryEntry} from "@/components/repository-entry";
import {PublicNavigation} from "./public-navigation";
import {useEffect,useRef,useState} from "react";
import {Link} from "react-router-dom";
import {ArrowRight,ShieldCheck} from "lucide-react";
import {compareWorkflows,reviewText,type LocalSnapshot,type Review} from "./source-compare";
import "./source-graph.css";
import "./source-compare.css";

import { SYNTHETIC_BASE, SYNTHETIC_HEAD } from "./source-compare-fixture";
function declaredNeeds(summary:Review["base"],id:string){
 const needs=summary.jobs?.find(job=>job.id===id)?.needs;
 return needs===undefined?"Unknown":needs.join(", ")||"None";
}
function download(review:Review){
 const url=URL.createObjectURL(new Blob([JSON.stringify(review,null,2)],{type:"application/json"}));const a=document.createElement("a");a.href=url;a.download="base64-workflow-comparison.json";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
export default function SourceCompare(){
 const [base,setBase]=useState<LocalSnapshot|null>(null),[head,setHead]=useState<LocalSnapshot|null>(null);
 const [allowed,setAllowed]=useState(false),[sameWorkflow,setSameWorkflow]=useState(false),[reviewed,setReviewed]=useState(false),[fixture,setFixture]=useState(false),[showInputs,setShowInputs]=useState(true);
 const [result,setResult]=useState<Review|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
 const sequence=useRef(0),loads=useRef({base:0,head:0}),baseInput=useRef<HTMLInputElement>(null),headInput=useRef<HTMLInputElement>(null);
 const resultHeading=useRef<HTMLHeadingElement>(null),inputHeading=useRef<HTMLHeadingElement>(null),pendingFocus=useRef<"result"|"inputs"|null>(null);
 useEffect(()=>{
  if(pendingFocus.current==="result"&&result&&!showInputs){pendingFocus.current=null;resultHeading.current?.focus();}
  else if(pendingFocus.current==="inputs"&&showInputs){pendingFocus.current=null;inputHeading.current?.focus();}
 },[result,showInputs]);
 const blockedReason=!allowed&&!fixture?"Confirm the authorized-file checkbox to enable file selection, or load the synthetic example.":!base||!head?"Select both base and candidate YAML files.":!sameWorkflow?"Confirm that the two files represent the same workflow before comparing.":busy?"Comparing local declarations.":"Both files are ready. Compare local declarations.";
 const invalidate=()=>{sequence.current++;setResult(null);setReviewed(false);setError("");setNotice("");setBusy(false);};
 const reset=()=>{if(!showInputs)pendingFocus.current="inputs";setShowInputs(true);invalidate();loads.current.base++;loads.current.head++;setBase(null);setHead(null);setFixture(false);setSameWorkflow(false);if(baseInput.current)baseInput.current.value="";if(headInput.current)headInput.current.value="";};
 async function load(which:"base"|"head",file:File|undefined){
  invalidate();const ticket=++loads.current[which];setFixture(false);setSameWorkflow(false);const setter=which==="base"?setBase:setHead;setter(null);
  if(!file)return;
  try{
   if(!allowed||file.size<1||file.size>65536||!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\.ya?ml$/.test(file.name))throw Error("Select an authorized YAML file of 1–64 KB.");
   const bytes=new Uint8Array(await file.arrayBuffer());if(bytes[0]===239&&bytes[1]===187&&bytes[2]===191)throw Error("UTF-8 BOM is unsupported.");
   const source=new TextDecoder("utf-8",{fatal:true}).decode(bytes);if(ticket===loads.current[which])setter({name:file.name,source});
  }catch(e){if(ticket===loads.current[which])setError(e instanceof Error?e.message:"File import failed.");}
 }
 function loadFixture(){reset();setFixture(true);setBase(SYNTHETIC_BASE);setHead(SYNTHETIC_HEAD);setSameWorkflow(true);}
 async function compare(){
  if(!base||!head||!sameWorkflow||(!allowed&&!fixture))return;
  invalidate();const ticket=sequence.current;setBusy(true);
  try{const value=await compareWorkflows(base,head);if(ticket===sequence.current){pendingFocus.current="result";setResult(value);setShowInputs(false);}}
  catch(e){if(ticket===sequence.current)setError(e instanceof Error?e.message:"Comparison unavailable.");}
  finally{if(ticket===sequence.current)setBusy(false);}
 }
 return <main className="sg-page sc-page">
 <PublicNavigation/>
  <section className="sg-title"><div><span className="sg-label">WORKFLOW / REVISION REVIEW</span><h1>Review what changed.</h1><p>Compare two local GitHub Actions files, inspect declared job and dependency changes, and prepare a review receipt. Nothing runs or changes in GitHub.</p></div><div className="sg-scope"><ShieldCheck size={19}/> LOCAL ONLY<small>Unverified source identity · no execution</small></div></section>
  <RepositoryEntry description="For actual repository changes, open a saved repository’s Pipelines and Changes tabs. The comparison below is an optional two-file local review with unverified source identity."/>
  <section className="sc-panel" aria-label="Workflow comparison inputs"><header><div><span className="sg-label">01 / TWO FILES</span><h2 ref={inputHeading} tabIndex={-1}>Base → candidate</h2></div>{showInputs?<button onClick={loadFixture}>Load synthetic example</button>:<div className="sc-controls"><button onClick={()=>{pendingFocus.current="inputs";setShowInputs(true);}}>Change inputs</button><button onClick={reset}>Clear files</button></div>}</header>{showInputs?<div className="sc-inputs"><label className="sg-ack"><input type="checkbox" checked={allowed} onChange={e=>{reset();setAllowed(e.target.checked);}}/> Public or authorized redacted files only</label><p id="sc-file-help">File selection unlocks only after the checkbox is confirmed. YAML files must be 1–64 KB; the synthetic example needs no local files.</p><div className="sc-files"><label>Base YAML<input ref={baseInput} aria-describedby="sc-file-help" type="file" accept=".yml,.yaml" disabled={!allowed} onChange={e=>void load("base",e.target.files?.[0])}/><small>{base?.name??"No file selected"}</small></label><label>Candidate YAML<input ref={headInput} aria-describedby="sc-file-help" type="file" accept=".yml,.yaml" disabled={!allowed} onChange={e=>void load("head",e.target.files?.[0])}/><small>{head?.name??"No file selected"}</small></label></div><label className="sg-ack"><input type="checkbox" checked={sameWorkflow} disabled={!base||!head} onChange={e=>{invalidate();setSameWorkflow(e.target.checked);}}/> These represent the same workflow (manually asserted, not verified).</label><p id="sc-compare-help" role="status">{blockedReason}</p><div className="sc-controls"><button className="sg-primary" aria-describedby="sc-compare-help" onClick={()=>void compare()} disabled={!base||!head||!sameWorkflow||(!allowed&&!fixture)||busy}>{busy?"Comparing…":"Compare declared changes"}</button><button onClick={reset}>Clear files</button>{fixture&&<span className="sg-label">SYNTHETIC EXAMPLE</span>}</div>{error&&<p role="alert" className="sg-warning">{error}</p>}</div>:<div className="sc-compact">{base?.name} → {head?.name} <span className="sg-label">{fixture?"SYNTHETIC EXAMPLE":"LOCAL SOURCE IDENTITY UNVERIFIED"}</span></div>}</section>
  {result&&<><section className="sc-panel" aria-label="Comparison result"><header><div><span className="sg-label">02 / CHANGES</span><h2 ref={resultHeading} tabIndex={-1}>{result.changes===null?"Analysis unknown":result.changes.length===0?"No declared job changes":result.changes.length+" changed job"+(result.changes.length===1?"":"s")}</h2></div><span className="sg-label">{result.bytesChanged?"BYTES DIFFER":"IDENTICAL BYTES"}</span></header>
    <div className="sc-result"><div className="sc-summary"><span>Trigger declarations: <strong>{result.triggerChanged===null?"Unknown":result.triggerChanged?"Changed":"Unchanged"}</strong></span><span>Other workflow fields: <strong>{result.otherWorkflowFieldsChanged===null?"Unknown":result.otherWorkflowFieldsChanged?"Changed":"Unchanged"}</strong></span></div>
    {result.triggerChanges?.length?<ul className="sc-trigger">{result.triggerChanges.map(c=><li key={c.event}><strong>{c.event}</strong> — {c.kind}{c.fields.length?": "+c.fields.join(", "):""}</li>)}</ul>:null}
    {result.workflowFieldsChanged?.length?<p>Other changed fields: {result.workflowFieldsChanged.join(", ")}</p>:null}
    {result.changes===null?<p className="sg-warning">Static comparison withheld. At least one input is unsupported.</p>:<ul className="sc-changes">{result.changes.map(c=><li key={c.id}><span className={"sc-kind "+c.kind}>{c.kind}</span><div><strong>{c.id}</strong><small>Base line {c.baseLine??"—"} / candidate line {c.headLine??"—"}</small><span>Fields: {c.fields.join(", ")||"none"}</span>{c.kind==="modified"&&c.fields.includes("needs")&&<dl className="sc-needs" aria-label="Declared prerequisite change"><div><dt>Base needs</dt><dd>{declaredNeeds(result.base,c.id)}</dd></div><div><dt>Candidate needs</dt><dd>{declaredNeeds(result.head,c.id)}</dd></div></dl>}</div></li>)}</ul>}
    <div className="sc-edge"><div><h3>Added dependencies</h3>{result.edgesAdded===null?<p>Unknown</p>:result.edgesAdded.length?result.edgesAdded.map(e=><p key={e.from+":"+e.to}>{e.from} → {e.to}</p>):<p>None</p>}</div><div><h3>Removed dependencies</h3>{result.edgesRemoved===null?<p>Unknown</p>:result.edgesRemoved.length?result.edgesRemoved.map(e=><p key={e.from+":"+e.to}>{e.from} → {e.to}</p>):<p>None</p>}</div></div>
    <h3>Potential downstream review</h3>{result.impact?<div className="sc-edge"><div><h3>Base declared reachability</h3><p>{result.impact.base.join(", ")||"None"}</p></div><div><h3>Candidate declared reachability</h3><p>{result.impact.head.join(", ")||"None"}</p></div></div>:<p className="sg-warning">Unknown — no runtime or dependent-job impact inferred.</p>}
    <ul className="sc-limit">{result.limitations.map(l=><li key={l}>{l}</li>)}</ul></div></section>
    <section className="sc-panel" aria-label="Declared source evidence"><header><div><span className="sg-label">03 / EVIDENCE</span><h2>Exact local content</h2></div><Link to="/source-graph">Explore one graph <ArrowRight size={14}/></Link></header><div className="sc-evidence">{[["Base",result.base],["Candidate",result.head]].map(([label,source])=>{const s=source as Review["base"];return <div key={String(label)}><h3>{String(label)}</h3><strong>{s.name}</strong><span className="sg-label">SHA-256</span><code>{s.sha256}</code><p>Events: {s.events?.join(", ")??"Unknown"}</p><details><summary>Declared job evidence ({s.jobs?.length??"unknown"})</summary>{s.error?<p>{s.error}</p>:<ul>{s.jobs?.map(j=><li key={j.id}><strong>{j.id}</strong> · line {j.line}<small>Needs: {j.needs.join(", ")||"None"}</small></li>)}</ul>}</details></div>})}</div></section>
    <section className="sc-panel" aria-label="Review receipt"><header><div><span className="sg-label">04 / HANDOFF</span><h2>Prepare a review receipt</h2></div></header><div className="sc-inputs"><p>Exports contain declaration names, changes, local hashes and limitations only. No raw workflow source, credentials, execution instructions, or remote actions.</p><label className="sg-ack"><input type="checkbox" checked={reviewed} onChange={e=>{setReviewed(e.target.checked);setNotice("");}}/> I reviewed this local comparison and its limitations.</label><div className="sc-controls"><button disabled={!reviewed} onClick={()=>download(result)}>Download JSON receipt</button><button disabled={!reviewed} onClick={()=>void navigator.clipboard.writeText(reviewText(result)).then(()=>setNotice("Review copied."),()=>setNotice("Clipboard unavailable; download JSON instead."))}>Copy Markdown review</button><span role="status">{notice}</span></div></div></section></>}
  <footer className="sg-footer">Read-only comparison. Declared relationships are not live topology or a verified remote revision.</footer>
 </main>;
}
