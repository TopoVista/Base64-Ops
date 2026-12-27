import {useLayoutEffect,useRef,useState} from "react";
import {CalendarClock,Download} from "lucide-react";
import {Button} from "@/components/ui/button";
import {BASE_API_URL} from "@/lib/env";
import type {IncidentRecord} from "@/types/incident.type";

type Plan = {incidentId:string; accountId:string; planHash:string; revision:string; runId:string; repoId:string; summary:string; description:string; startUtc:string; endUtc:string; source:string; recipients:[]; status:"TENTATIVE"; externalWrites:false};
type Input={expected_revision:string;expected_updated_at:string;starts_at_utc:string;duration_minutes:number};
type GooglePreview={accountId:string;incidentId:string;planHash:string;previewHash:string;provider:"google_calendar";state:"review_only";externalWrites:false;authorizationAvailable:false;providerReceipt:null;eventPreview:{summary:string;startUtc:string;endUtc:string;status:"tentative";visibility:"private";attendees:[]}};
type Export={accountId:string;planHash:string;ics:string;externalWrites:false};

const DOWNLOAD_NAME="base64-incident-followup.ics";
async function request<T>(incidentId:string,action:"draft"|"export"|"google-preview",payload:unknown,token:string,signal:AbortSignal):Promise<T>{
 if(!BASE_API_URL)throw Error("API configuration unavailable.");
 const response=await fetch(BASE_API_URL.replace(/\/$/,"")+"/incidents/"+encodeURIComponent(incidentId)+"/review-reminder/"+action,{
  method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify(payload),signal,credentials:"omit"
 });
 if(!response.ok){
  if(response.status===409)throw Error("Incident or reviewed reminder changed, or schedule is invalid. Refresh the incident and prepare a new future reminder.");
  if(response.status===401||response.status===404)throw Error("This incident or account is no longer available. Reopen the incident.");
  throw Error("Reminder request unavailable. No calendar event was created.");
 }
 return response.json();
}

export function IncidentReviewReminder({incident,accountId,getToken}:{incident:IncidentRecord;accountId:string;getToken:()=>Promise<string|null>}){
 const [day,setDay]=useState(""),[time,setTime]=useState(""),[duration,setDuration]=useState(30);
 const [preview,setPreview]=useState<{plan:Plan;input:Input}|null>(null),[error,setError]=useState(""),[busy,setBusy]=useState(false),[done,setDone]=useState(false);
 const [googlePreview,setGooglePreview]=useState<GooglePreview|null>(null);
 const epoch=useRef(0),pending=useRef<AbortController|null>(null),currentAccount=useRef(accountId);
 currentAccount.current=accountId;
 useLayoutEffect(()=>()=>{epoch.current++;pending.current?.abort()},[]);
 const clear=()=>{epoch.current++;pending.current?.abort();setPreview(null);setGooglePreview(null);setError("");setDone(false);setBusy(false)};
 const call=async(action:"draft"|"export"|"google-preview",input:Input,plan?:Plan)=>{
  if(busy||!accountId)return;
  const version=++epoch.current,controller=new AbortController();pending.current?.abort();pending.current=controller;
  setBusy(true);setError("");setDone(false);
  const current=()=>version===epoch.current&&!controller.signal.aborted&&currentAccount.current===accountId;
  try{
   const token=await getToken();
   if(!current())return;
   if(!token)throw Error("Sign in again before preparing this private reminder.");
   if(action==="draft"){
    setPreview(null);
    const response=await request<Plan>(incident.id,action,input,token,controller.signal);
    if(!current())return;
    if(response.accountId!==accountId||response.incidentId!==incident.id||response.revision!==incident.headSha.toLowerCase()||response.runId!==String(incident.workflowRunId)||response.repoId!==String(incident.repositoryId)||response.externalWrites!==false||response.status!=="TENTATIVE"||response.recipients.length!==0)throw Error("The account or incident changed. Reopen the review.");
    setPreview({plan:response,input});
   }else if(action==="google-preview"){
    if(!plan)throw Error("Prepare and inspect the exact draft first.");
    setGooglePreview(null);
    const response=await request<GooglePreview>(incident.id,action,{...input,approved_plan_hash:plan.planHash},token,controller.signal);
    if(!current())return;
    const event=response.eventPreview;
    if(response.accountId!==accountId||response.incidentId!==incident.id||response.planHash!==plan.planHash||response.provider!=="google_calendar"||response.state!=="review_only"||response.authorizationAvailable!==false||response.externalWrites!==false||response.providerReceipt!==null||event.startUtc!==plan.startUtc||event.endUtc!==plan.endUtc||event.status!=="tentative"||event.visibility!=="private"||event.attendees.length!==0)throw Error("The reviewed handoff changed.");
    setGooglePreview(response);
   }else{
    if(!plan)throw Error("Prepare and inspect the exact draft first.");
    const response=await request<Export>(incident.id,action,{...input,approved_plan_hash:plan.planHash},token,controller.signal);
    if(!current())return;
    if(response.accountId!==accountId||response.planHash!==plan.planHash||response.externalWrites!==false)throw Error("The approved plan or account changed.");
    const url=URL.createObjectURL(new Blob([response.ics],{type:"text/calendar;charset=utf-8"}));const a=document.createElement("a");a.href=url;a.download=DOWNLOAD_NAME;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
    setDone(true);setPreview(null);setGooglePreview(null);
   }
  }catch(e){if(current()){setError(e instanceof Error?e.message:"Reminder unavailable.");setPreview(null);setGooglePreview(null)}}finally{if(current())setBusy(false)}
 };
 const prepare=()=>{clear();if(!day||!time){setError("Choose a date and UTC time.");return}void call("draft",{expected_revision:incident.headSha,expected_updated_at:incident.updatedAt,starts_at_utc:day+"T"+time+":00Z",duration_minutes:duration})};
 return <section className="review-evidence-section" aria-labelledby="incident-reminder-title">
  <h2 id="incident-reminder-title" className="flex items-center gap-2 font-semibold"><CalendarClock className="size-4"/> Incident follow-up reminder</h2>
  <p className="mt-2 text-sm leading-6 text-muted-foreground">Prepare a calendar file against this saved owner-scoped incident and review its exact time before downloading. No CI success or release approval is implied. Nothing is connected to or written into Google Calendar.</p>
  <div className="mt-4 grid gap-3 sm:grid-cols-3">
   <label className="grid min-w-0 gap-1 text-sm">Date (UTC)<input type="date" className="w-full min-w-0 rounded-md border bg-background p-2" value={day} onChange={e=>{clear();setDay(e.target.value)}} /></label>
   <label className="grid min-w-0 gap-1 text-sm">Time (UTC)<input type="time" className="w-full min-w-0 rounded-md border bg-background p-2" value={time} onChange={e=>{clear();setTime(e.target.value)}} /></label>
   <label className="grid min-w-0 gap-1 text-sm">Duration<select className="w-full min-w-0 rounded-md border bg-background p-2" value={duration} onChange={e=>{clear();setDuration(Number(e.target.value))}}><option value={15}>15 min</option><option value={30}>30 min</option><option value={60}>60 min</option></select></label>
  </div>
  <div className="mt-3 flex flex-wrap items-center gap-2"><Button type="button" variant="outline" disabled={busy||!day||!time} onClick={prepare}>{busy?"Checking saved incident…":"Prepare exact reminder"}</Button></div>
  {error&&<p className="mt-3 text-sm text-destructive" role="alert">{error}</p>}
  {preview&&<div className="mt-4 rounded-md border bg-background p-4 text-sm" aria-label="Reminder plan preview">
   <strong>{preview.plan.summary}</strong><p className="mt-2 text-muted-foreground">{preview.plan.description}</p>
   <dl className="mt-3 grid gap-2 sm:grid-cols-2"><div><dt className="text-xs text-muted-foreground">Start / end (UTC)</dt><dd>{preview.plan.startUtc} → {preview.plan.endUtc}</dd></div><div><dt className="text-xs text-muted-foreground">Recipient / status</dt><dd>None · Tentative</dd></div><div className="break-all sm:col-span-2"><dt className="text-xs text-muted-foreground">Exact review hash</dt><dd><code className="text-xs">{preview.plan.planHash}</code></dd></div></dl>
   <p className="mt-3 text-xs text-muted-foreground">The file contains only the shown title, description, exact UTC times and unique plan identifier. No recipients, repository name, logs, credentials or personal details. Import manually if desired.</p>
   <div className="mt-3 flex flex-wrap gap-2"><Button type="button" disabled={busy} onClick={()=>void call("export",preview.input,preview.plan)}><Download className="size-4"/> Confirm &amp; download .ics</Button><Button type="button" variant="outline" disabled={busy} onClick={()=>void call("google-preview",preview.input,preview.plan)}>Review Google handoff</Button><Button type="button" variant="ghost" onClick={clear}>Cancel preview</Button></div>
  </div>}
  {googlePreview&&<div className="mt-4 rounded-md border p-4 text-sm" role="status"><strong>Google Calendar · review only</strong><p className="mt-2">{googlePreview.eventPreview.summary}</p><p>{googlePreview.eventPreview.startUtc} → {googlePreview.eventPreview.endUtc} (UTC)</p><p>Private · Tentative · No attendees</p><p className="mt-2 text-muted-foreground">Not connected. Authorization and delivery are unavailable; no Google event or receipt exists. Use the .ics download above for manual import.</p></div>}
  {done&&<p role="status" className="mt-3 text-sm text-muted-foreground">Calendar file download requested. No external event created.</p>}
 </section>;
}
