import { useAuth } from "@clerk/clerk-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, useRef, useEffect, useLayoutEffect } from "react";
import { Link, useParams, useNavigate } from "react-router-dom";
import { useClerkApiToken } from "@/components/clerk-token-provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  downloadRecoveryHandoff, getRecoveryDetail, getRecoveryFeed, RecoveryApiError, saveRecoveryDecision,
  type RecoveryDecision, type RecoveryDetail, type RecoveryIncident,
} from "@/lib/recovery-api";
import { AutomationSettingsPanel } from "./index";
import "./recovery-desk.css";

const actionText: Record<RecoveryDecision,string> = {
  investigate:"Collect more evidence", hold:"Hold for human review",
  monitor_historical:"Monitor historical fix", review_current:"Review current condition",
};
const pretty=(x?:string|null)=>x?x.replaceAll("_"," "):"Unavailable";
const time=(x?:string|null)=>x&&!Number.isNaN(Date.parse(x))?new Date(x).toLocaleString():"Unavailable";
function applicability(i: {applicability?:string|null}) {
  if(i.applicability==="current") return {name:"Current condition",tone:"rd-current"};
  if(i.applicability==="historical_fixed") return {name:"Historical fixed",tone:"rd-historical"};
  return {name:"Needs evidence",tone:"rd-unknown"};
}
function resultError(error:unknown) {
  if(error instanceof RecoveryApiError && [401,403,404].includes(error.status)) return "Repository authorization is unavailable. Previous evidence is hidden; reconnect or ask your repository owner.";
  return "This request could not be verified. Previous evidence is hidden until authorization succeeds.";
}
const attention=(i:RecoveryIncident)=>!i.recovery.decision||i.recovery.decisionStale||i.incomplete||["failed","needs_attention","investigating","queued","detected"].includes(i.status);
const badge=(i:{applicability?:string|null})=>{const a=applicability(i);return <span className={"recovery-tag "+a.tone}>{a.name}</span>};

const liveTransport = {getRecoveryFeed,getRecoveryDetail,saveRecoveryDecision,downloadRecoveryHandoff};
export type RecoveryTransport = typeof liveTransport;

function DecisionPane({detail,account,getToken,onSaved,transport}:{
  detail:RecoveryDetail; account:string; getToken:()=>Promise<string|null>; onSaved:()=>void; transport:RecoveryTransport;
}) {
  const {incident:i,recovery:r}=detail;
  const [choice,setChoice]=useState<RecoveryDecision|"">("");
  const [owner,setOwner]=useState("");
  const [note,setNote]=useState("");
  const [exportState,setExportState]=useState("");
  const [exporting,setExporting]=useState(false);
  const activeAccount=useRef(account);
  useLayoutEffect(()=>{activeAccount.current=account;return ()=>{activeAccount.current="";};},[account]);
  const mutation=useMutation({
    mutationFn:async()=>{
      const token=await getToken();if(!token||!choice||activeAccount.current!==account)throw new RecoveryApiError(401);
      return transport.saveRecoveryDecision(i.id,account,token,{decision:choice,basis:r.basis,version:r.version,owner_note:owner,note});
    },
    onSuccess:()=>{if(activeAccount.current===account){setNote("");onSaved();}},
    onError:(error)=>{if(!(error instanceof RecoveryApiError)||error.status!==409)onSaved()},
  });
  async function exportHandoff() {
    setExporting(true);setExportState("");
    try{
      const token=await getToken();if(!token||activeAccount.current!==account)throw new RecoveryApiError(401);
      const blob=await transport.downloadRecoveryHandoff(i.id,account,token);
      if(activeAccount.current!==account)throw new RecoveryApiError(401);
      const url=URL.createObjectURL(blob),a=document.createElement("a");
      a.href=url;a.download="base64-recovery-handoff.md";document.body.appendChild(a);a.click();a.remove();URL.revokeObjectURL(url);
      setExportState("Redacted handoff downloaded locally.");
    }catch{setExportState("Handoff unavailable; authorization must be refreshed.");onSaved()}
    finally{setExporting(false)}
  }
  const canReview=r.availableDecisions.includes("review_current");
  return <aside className="recovery-decision" aria-label="Human decision">
    <span className="recovery-kicker">Review decision</span>
    <h2>Next safe action</h2>
    <p>{canReview?"A supported condition was observed. Review it in the existing repository session; this desk does not authorize a patch.":i.applicability==="historical_fixed"?"The historical correction is observed, not recovery verified. No new patch is justified.":"Collect evidence or hold; no actionable patch is established."}</p>
    <section className="recovery-decision-record">
      <span className="recovery-kicker">Recorded disposition</span>
      <strong>{r.decision?actionText[r.decision.decision]:"Awaiting human review"}</strong>
      {r.decision&&<p>{r.decisionStale?"Stale snapshot; review again.":`Based on observed snapshot · revision ${r.decision.version}`}</p>}
      {r.decision?.ownerNote&&<p>Owner note: {r.decision.ownerNote}</p>}
    </section>
    <form onSubmit={e=>{e.preventDefault();if(choice)mutation.mutate()}}>
      <label htmlFor="recovery-choice">Choose a disposition</label>
      <select id="recovery-choice" value={choice} onChange={e=>setChoice(e.target.value as RecoveryDecision)}>
        <option value="">Select next action</option>{r.availableDecisions.map(v=><option key={v} value={v}>{actionText[v]}</option>)}
      </select>
      <details className="recovery-optional"><summary>Optional review notes</summary><label htmlFor="recovery-owner">Owner note (optional, no external assignment)</label>
      <Input id="recovery-owner" maxLength={80} value={owner} onChange={e=>setOwner(e.target.value)}/>
      <label htmlFor="recovery-note">Review note (optional)</label>
      <Textarea id="recovery-note" maxLength={1000} value={note} onChange={e=>setNote(e.target.value)}/></details>
      <Button type="submit" disabled={!choice||mutation.isPending} className="w-full mt-3">{mutation.isPending?"Recording…":"Record disposition"}</Button>
      {mutation.isError&&<div role="alert"><p>Decision not recorded. Refresh the exact incident snapshot before retrying.</p><Button type="button" variant="outline" onClick={onSaved}>Refresh snapshot</Button></div>}
    </form>
    <div className="recovery-rule"/>
    <h3>Review & verification boundary</h3>
    <ol className="recovery-steps">
      <li><span>01</span><div><small>Collection</small><strong>{pretty(i.status)}</strong></div></li>
      <li><span>02</span><div><small>Patch approval</small><strong>Not established here</strong></div></li>
      <li><span>03</span><div><small>Delivery</small><strong>Not established here</strong></div></li>
      <li><span>04</span><div><small>Verification</small><strong>Not established here</strong></div></li>
    </ol>
    {canReview&&r.decision?.decision==="review_current"&&!r.decisionStale&&detail.sessionSlug&&
      <Button asChild variant="outline" className="w-full"><Link to={`/session/${encodeURIComponent(detail.sessionSlug)}/overview`}>Open existing repository review</Link></Button>}
    <p>Exact approval and candidate verification remain separate in the established workflow. This desk never stages or merges a PR.</p>
    <Button type="button" variant="outline" onClick={()=>void exportHandoff()} disabled={exporting} className="w-full mt-4">{exporting?"Preparing…":"Download redacted handoff"}</Button>
    <p role="status">{exportState}</p>
    <div className="recovery-rule"/>
    <h3>Decision history</h3>
    {!r.history.length&&<p>No recorded dispositions.</p>}
    <ol className="recovery-history">{[...r.history].reverse().map(v=><li key={v.version}><strong>{actionText[v.decision]}</strong><small>{time(v.recordedAt)} · revision {v.version}</small><small>Failed {v.failedSha??"unknown"} · observed {v.observedHeadSha??"unknown"}</small>{v.note&&<p>{v.note}</p>}</li>)}</ol>
  </aside>
}
function RecoveryBriefPane({detail}:{detail:RecoveryDetail}) {
  const brief=detail.brief;
  const [copyState,setCopyState]=useState("");
  if(!brief)return <section className="rd-brief-panel"><h3>Recovery brief</h3><p>Brief unavailable on this server version. Refresh or use the retained evidence below.</p></section>;
  const title=brief.mode==="review"?"Review the observed condition":brief.mode==="monitor"?"Monitor the historical correction":"Collect more evidence";
  const jump=(id:string)=>{const index=detail.evidence.findIndex(e=>e.id===id);if(index>=0)document.getElementById(`rd-evidence-${index}`)?.focus({preventScroll:false})};
  async function copyQuestion(){if(!brief?.assistantQuestion)return;try{await navigator.clipboard.writeText(brief.assistantQuestion);setCopyState("Question copied. Review it in the existing assistant before submitting.")}catch{setCopyState("Clipboard unavailable. Select the question text below.")}}
  return <section className="rd-brief-panel" aria-label="Recovery brief"><div className="rd-brief-head"><div><h3>Recovery brief</h3><strong>{title}</strong></div><span>Deterministic · no model invoked</span></div><ol className="rd-brief-stages">{brief.stages.map((stage,index)=><li key={stage.label}><div className="rd-stage-index" aria-hidden="true">{index+1}</div><div><div className="rd-stage-heading"><strong>{stage.label}</strong><span className={`rd-stage-status rd-stage-${stage.state}`}>{pretty(stage.state)}</span></div><p>{stage.detail}</p><div className="rd-citations">{stage.evidenceIds.map(id=><button type="button" key={id} onClick={()=>jump(id)} aria-label={`Inspect retained evidence ${id}`}>{id}</button>)}</div></div></li>)}</ol><h4>Next evidence checks</h4><ul className="rd-brief-checks">{brief.checks.map(check=><li key={check}>{check}</li>)}</ul><details className="rd-brief-verify"><summary>Independent verification checklist</summary><ul>{brief.verification.map(check=><li key={check}>{check}</li>)}</ul></details><div className="rd-assistant"><h4>Prepare assistant review</h4><p>{brief.modelAvailable?"An existing policy-configured assistant route is available. This brief has not invoked it.":"No configured model route is available here; the deterministic brief is usable without inference."}</p>{brief.assistantQuestion?<><details><summary>Review the exact read-only question</summary><Textarea readOnly aria-label="Prepared read-only assistant question" value={brief.assistantQuestion}/></details><div className="rd-assistant-actions"><Button type="button" variant="outline" onClick={()=>void copyQuestion()}>Copy question</Button>{detail.sessionSlug&&<Button asChild variant="outline"><Link to={`/session/${encodeURIComponent(detail.sessionSlug)}/assistant`}>Open existing assistant</Link></Button>}</div><p role="status">{copyState}</p></>:<p>Question withheld: exact, supported current evidence is not established. Use the evidence checks instead.</p>}<small>Nothing is submitted or executed here. Existing assistant governance and human approvals still apply.</small></div><small>Evidence snapshot {brief.snapshot.slice(0,12)} · re-check before any later decision.</small></section>
}
function EvidencePane({detail}:{detail:RecoveryDetail}) {
  const i=detail.incident;
  return <article className="recovery-evidence" aria-label="Incident evidence">
    <div className="recovery-breadcrumb"><span className="recovery-kicker">Incident record</span><code>{i.repositoryName} / #{i.workflowRunId}</code></div>
    <div className="recovery-title"><div><h2 id="recovery-selected-heading" tabIndex={-1}>{i.workflowName??"Workflow run"}</h2><p>Run #{i.workflowRunId} · signed event attempt {i.workflowRunAttempt??"unavailable"} · branch {i.branch??"unavailable"}</p><small>Exact evidence attempt {i.evidenceRunAttempt??"unavailable"} · failed job IDs {i.failedJobIds?.join(", ")||"unavailable"}. No guess is made.</small></div>{badge(i)}</div>
    <div className={"recovery-brief "+applicability(i).tone}><span className="recovery-kicker">{pretty(i.evidenceStrength)} evidence · {pretty(i.status)}</span><h3>Recorded assessment</h3><p>{i.diagnosisSummary??"Evidence has not established a diagnosis."}</p><p><strong>Limitations:</strong> {i.incomplete?"Collection incomplete. ":""}{i.limitations?.length?i.limitations.join("; "):"No limitations recorded; this is not proof of completeness."}</p></div>
    <h3 className="recovery-section-title">Immutable revision comparison <small>Recorded evidence</small></h3>
    <div className="recovery-revisions"><div><span className="recovery-kicker">Failed revision</span><code>{i.headSha??"Unavailable"}</code><p>{i.workflowPath??"Workflow path unavailable"}</p></div><div><span className="recovery-kicker">Checkout at investigation</span><code>{i.currentHeadSha??"Unavailable"}</code><p>{i.applicabilityReason??"No comparison reason retained."}</p></div></div>
    <div className="recovery-note"><strong>Fresh default-branch comparison: {detail.headObservation.comparison}</strong><p><code>{detail.headObservation.sha??"Unavailable"}</code> · {detail.headObservation.branch} · {time(detail.headObservation.checkedAt)}. {detail.headObservation.comparison==="matched"?"Matches the recorded comparison at this check.": "Current review eligibility is withheld; collect new evidence."}</p></div>
    <RecoveryBriefPane key={detail.brief?.snapshot??i.id} detail={detail}/>
    {i.sameShaSuccess&&<div className="recovery-note"><strong>Later same-SHA success observed</strong><p>Run #{i.sameShaSuccess.workflowRunId} at {time(i.sameShaSuccess.observedAt)}. This does not prove flakiness, cause, or recovery.</p></div>}
    {i.history&&<div className="recovery-note"><strong>Comparable workflow history</strong><p>{i.history.compared_run_ids?.length??0} recorded comparable runs · {i.history.same_sha_failure_count??"Unknown"} same-SHA failed · {i.history.same_sha_success_count??"Unknown"} same-SHA successful. Workflow-level history is correlation, not proof of comparable test environments.</p>{i.history.limitation&&<p>{i.history.limitation}</p>}</div>}
    {i.flakyObservations?.length ? <div className="recovery-note"><h3>Test-history signals</h3>{i.flakyObservations.map(o=><div key={o.id} className="recovery-test-signal"><code>{o.test_identifier}</code><p>{o.assessment==="reproducible_regression"?"Repeated workflow failure; regression suspected, not proven.":o.assessment==="suspected_flakiness"?"Possible intermittent failure; test environment equivalence is not established.":"Insufficient evidence."}</p><small>{o.same_sha_failure_count} failures · {o.same_sha_success_count} successes at recorded SHA</small></div>)}</div>:null}
    <h3 className="recovery-section-title">Authorized evidence <small>{detail.evidence.length} retained items</small></h3>
    <div className="recovery-timeline">{detail.evidence.length?detail.evidence.map((e,index)=><section key={e.id} id={`rd-evidence-${index}`} tabIndex={-1}><div className="recovery-evidence-meta"><code>{e.id}</code><small>{time(e.retrievedAt)}</small></div><div><h4>{e.title??pretty(e.sourceType)}</h4><p><code>{e.commitSha??"SHA unavailable"}</code> · {e.path??"Path unavailable"} {e.lineStart?(`:${e.lineStart}`):""}</p>{e.excerpt&&<pre>{e.excerpt}</pre>}</div></section>):<p>No authorized bounded evidence retained for this incident.</p>}</div>
    <div className="recovery-note"><strong>Current-vs-history boundary</strong><p>Observed evidence is an immutable record; a later HEAD change requires a new review. Do not equate evidence collection with passing CI or deployment. The workflow's actual verification remains separate.</p></div>
  </article>
}

export function RecoveryDeskContent({userId,ready,getToken,transport=liveTransport,allowSetup=true,fixture=false}:{
  userId:string|null|undefined; ready:boolean; getToken:()=>Promise<string|null>;
  transport?:RecoveryTransport; allowSetup?:boolean; fixture?:boolean;
}){

  const {incidentId}=useParams();const navigate=useNavigate();const queryClient=useQueryClient();
  const [search,setSearch]=useState("");const [repo,setRepo]=useState("all");const [filter,setFilter]=useState("attention");const [setup,setSetup]=useState(false);
  const feed=useQuery({queryKey:["recovery-feed",userId],enabled:ready,queryFn:async({signal})=>{const token=await getToken();if(!token||!userId)throw new RecoveryApiError(401);return transport.getRecoveryFeed(userId,token,signal)},retry:false,gcTime:0,staleTime:0,refetchOnWindowFocus:true});
  // Never show previously scoped cached data during a changed authorization
  // check, after a failed query, or when the active identity is unavailable.
  const incidents=ready&&!feed.isFetching&&!feed.isError&&feed.data&&feed.data.accountId===userId?feed.data.incidents:[];
  const visible=incidents.filter(i=>(repo==="all"||i.repositoryId===repo)&&(filter==="all"||filter==="attention"&&attention(i)||filter==="historical"&&i.applicability==="historical_fixed"||filter==="unknown"&&!["current","historical_fixed"].includes(i.applicability??""))&&(!search.trim()||[i.repositoryName,i.workflowName,i.branch,i.headSha,i.workflowRunId].some(v=>String(v??"").toLowerCase().includes(search.trim().toLowerCase()))));
  const selectedId=incidentId??visible[0]?.id;
  const clearDeepLink=()=>{if(incidentId)navigate("/incidents",{replace:true})};
  const detail=useQuery({queryKey:["recovery-detail",userId,selectedId],enabled:Boolean(ready&&selectedId&&!feed.isError&&!feed.isFetching),queryFn:async({signal})=>{const token=await getToken();if(!token||!userId||!selectedId)throw new RecoveryApiError(401);return transport.getRecoveryDetail(selectedId,userId,token,signal)},retry:false,gcTime:0,staleTime:0,refetchOnWindowFocus:true});
  const viewed=ready&&!feed.isFetching&&!feed.isError&&selectedId&&!detail.isFetching&&!detail.isError&&detail.data&&detail.data.accountId===userId&&detail.data.incident.id===selectedId?detail.data:null;
  useEffect(()=>{if(viewed&&incidentId)document.getElementById("recovery-selected-heading")?.focus({preventScroll:true});},[viewed,incidentId]);
  function refresh(){void queryClient.invalidateQueries({queryKey:["recovery-feed",userId]});void queryClient.invalidateQueries({queryKey:["recovery-detail",userId]})}
  return <main className="recovery-desk h-full overflow-y-auto bg-background"><header className="recovery-header"><div><span className="recovery-kicker">Base64 Ops / CI operations{fixture?" · Synthetic QA fixture":""}</span><h1>Recovery Desk</h1><p>Triage failed runs against their exact revisions.</p></div><div className="recovery-header-actions"><div><strong>{feed.isFetching?"Checking authorization…":feed.isError?"Access not verified":feed.data?"Authorization checked":"Not connected"}</strong><small>{feed.data&&!feed.isError&&!feed.isFetching?time(feed.data.authorizationCheckedAt):"No retained evidence displayed"}</small></div><Button variant="outline" disabled={!ready||feed.isFetching} onClick={refresh}>Refresh evidence</Button>{allowSetup&&<Button variant="ghost" onClick={()=>setSetup(v=>!v)} aria-expanded={setup}>Configure intake</Button>}</div></header>
    {setup&&ready&&!feed.isFetching&&!feed.isError&&feed.data?.accountId===userId&&<section className="recovery-setup"><p>Existing repository automation settings control signed webhook intake. Refresh does not rerun CI or start another investigation.</p><AutomationSettingsPanel key={userId??"none"} recoveryScope={feed.data?.authorizedRepositoryUrls??[]}/></section>}
    {!ready||feed.isFetching?<div className="recovery-message" role="status">Checking current account and repository authorization. No cached incident evidence is shown.</div>:feed.isError?<div className="recovery-message" role="alert">{resultError(feed.error)} <Button variant="outline" onClick={refresh}>Retry</Button></div>:
      <div className="recovery-grid"><aside className="recovery-inbox" aria-label="Latest CI attention"><div className="recovery-kicker">Latest recorded / {incidents.length} loaded</div><h2>CI attention</h2><p>Latest recorded webhook incidents; filter by repository and disposition.</p>
      <label htmlFor="recovery-repo">Repository</label><select id="recovery-repo" value={repo} onChange={e=>{setRepo(e.target.value);clearDeepLink()}}><option value="all">All authorized repos</option>{feed.data?.repositories.map(r=><option key={r.id} value={r.id}>{r.name} · {r.intakeEnabled?"enabled":"disabled"}</option>)}</select>
      <Input aria-label="Find incident" placeholder="Search repo, run or SHA" value={search} onChange={e=>{setSearch(e.target.value);clearDeepLink()}} className="mt-3"/>
      <div className="recovery-filter">{[["attention","Attention"],["all","All"],["historical","Historical"],["unknown","Unknown"]].map(([v,l])=><button key={v} aria-pressed={filter===v} onClick={()=>{setFilter(v);clearDeepLink()}}>{l}</button>)}</div>
      <div aria-live="polite" className="recovery-kicker">{visible.length} matching</div><nav aria-label="Incident queue">
        {visible.map(i=><Link key={i.id} to={`/incidents/${encodeURIComponent(i.id)}`} aria-current={selectedId===i.id?"page":undefined} className="recovery-row"><small>{i.repositoryName}</small><strong>{i.workflowName??`Run #${i.workflowRunId}`}</strong><div><code>#{i.workflowRunId} · {i.headSha?.slice(0,10)??"unknown"}</code>{badge(i)}</div><small>{i.recovery.decisionStale?"Re-review needed":i.recovery.decision?actionText[i.recovery.decision.decision]: "Unreviewed"} · {pretty(i.status)}</small></Link>)}
        {!visible.length&&<p>{incidents.length?"No incidents match the filters.":"No authorized incidents retained. Configure an opt-in repository and signed webhook for future CI failures."}</p>}
      </nav><p className="recovery-footnote">Authorized intake only. At most {feed.data?.limit??100} latest group roots; not a complete repository history.</p></aside>
      {viewed?<><EvidencePane detail={viewed}/><DecisionPane key={viewed.incident.id+":"+viewed.recovery.basis+":"+viewed.recovery.version+":"+userId} detail={viewed} account={userId!} getToken={getToken} onSaved={refresh} transport={transport}/></>:
        <section className="recovery-empty" aria-live="polite"><h2>{detail.isError?"Incident unavailable":selectedId?"Verifying selected repository":incidents.length?"Select a matching incident":"No recorded incidents"}</h2><p>{detail.isError?resultError(detail.error):selectedId?"Retained evidence is hidden until authorization succeeds.":incidents.length?"Clear or change filters to select an incident. No stale detail is displayed.":"This account has no retained, authorized incident evidence. Open an indexed repository to inspect its pipelines and run history. Intake is optional; no webhook or run is created here."}</p>{!selectedId&&!incidents.length&&<div className="flex flex-wrap gap-2"><Button asChild><Link to="/new">Open repositories</Link></Button>{allowSetup&&<Button variant="outline" onClick={()=>setSetup(true)}>Review intake settings</Button>}</div>}{incidentId&&!viewed&&<Button asChild variant="outline"><Link to="/incidents">Back to matching inbox</Link></Button>}</section>}
    </div>}
  </main>
}

// Production routes always use the authenticated live transport. The
// separately served QA entry imports RecoveryDeskContent with fixture data.
export default function RecoveryDesk(){
  const {userId,isSignedIn,getToken}=useAuth();const {isReady,hasToken}=useClerkApiToken();
  return <RecoveryDeskContent userId={userId} ready={Boolean(userId&&isSignedIn&&isReady&&hasToken)} getToken={getToken}/>;
}
