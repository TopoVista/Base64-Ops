import { useRef, useState, type ReactNode } from "react";
import { IncidentAttemptTimeline } from "./attempt-timeline";
import { Link } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, FileSearch, GitCommitHorizontal, GitPullRequest, ShieldCheck } from "lucide-react";
import { decideSessionApproval } from "@/lib/api";
import { approvalKind, approvalOutcome, normalizeDeliverySnapshot } from "@/lib/delivery-contract";
import type { ApprovalRequest, EvidenceItem } from "@/types/agent.type";
import type { SingleSessionResponse } from "@/types/session.type";

type Decision = "approve" | "reject";
type OrdinaryDecision = { approval: ApprovalRequest; decision: Decision };
const statusLabel = (value?: string | null) => value ? value.replaceAll("_", " ") : "Not established";
const sha = (value?: string | null) => value ? value.slice(0, 12) : "Unavailable";
const panel = "min-w-0 rounded-xl border border-border bg-card p-4 sm:p-5";
const link = "inline-flex min-h-11 items-center gap-1.5 rounded-md border border-border px-3 py-2 text-sm font-medium hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2";
const primary = "inline-flex min-h-11 items-center gap-1.5 rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground focus-visible:outline-2 focus-visible:outline-offset-2";
const smallLabel = "text-xs font-medium uppercase tracking-wide text-muted-foreground";

function EvidenceExcerpt({ item }: { item: EvidenceItem }) {
  return <article className="min-w-0 rounded-lg border border-border bg-background p-3" data-evidence-id={item.id}>
    <div className="flex flex-wrap gap-2 text-xs text-muted-foreground"><span>{item.sourceType}</span><span>{item.metadata?.state === "failed_run" ? "Historical run" : "Source report"}</span>{item.metadata?.truncated ? <span>Excerpt truncated</span> : null}</div>
    <p className="mt-1 break-words text-sm font-medium">{item.title}</p>
    <pre className="mt-2 max-h-36 overflow-auto whitespace-pre-wrap break-words text-xs leading-5 text-muted-foreground">{item.excerpt}</pre>
    <p className="mt-2 break-words text-xs text-muted-foreground">{item.path ?? "Source path unavailable"} · SHA {sha(item.commitSha)}{item.lineStart ? ` · Lines ${item.lineStart}–${item.lineEnd ?? item.lineStart}` : ""}</p>
  </article>;
}

export function IncidentWorkspaceView({ data, onDecision, busyId, message, attemptTimeline }: {
  data: SingleSessionResponse;
  onDecision: (request: OrdinaryDecision) => void;
  busyId?: string | null;
  message?: string | null;
  attemptTimeline?: ReactNode;
}) {
  const s = data.commandCenter;
  const ci = s?.ci;
  const plan = s?.deliveryPlan;
  const files = Array.isArray(plan?.files) ? plan.files : [];
  const currentSha=ci?.current_head_sha ?? s?.repository?.commit_sha;
  const recordedBaseMismatch=Boolean(plan?.base_sha && currentSha && plan.base_sha!==currentSha);
  const delivery = normalizeDeliverySnapshot(s?.deliveryResult, plan?.id);
  const confirmed = delivery?.status === "success" && delivery.receipt_metadata_bound === true;
  const base = `/session/${encodeURIComponent(data.session.slugId)}`;
  const evidence = s?.evidence ?? [];
  const ciEvidence = ci ? evidence.filter(item => item.sourceType === "ci_log" && item.metadata?.workflow_run_id === ci.run_id) : [];
  const activeEvidence = ci ? ciEvidence : evidence;
  const approvals = (s?.approvals ?? []).filter(a => a.status === "pending");
  const ordinary = approvals.filter(a => approvalKind(a) === "ordinary");
  const uncertain = approvals.filter(a => approvalKind(a) === "unknown");
  const pendingDelivery = approvals.filter(a => approvalKind(a) === "delivery" && a.deliveryPlanId === plan?.id);
  const pendingVerification = approvals.filter(a => approvalKind(a) === "verification" && a.deliveryPlanId === plan?.id);
  const incidentState = !ci ? "No selected CI incident" : ci.incomplete ? "Evidence incomplete" : ci.applicability === "historical_fixed" ? "Historical run · current fix reported" : ci.applicability === "historical_needs_verification" ? "Historical run · current applicability needs verification" : "Selected CI incident";
  const [decisionIntent,setDecisionIntent] = useState<OrdinaryDecision | null>(null);
  const triggerRef=useRef<HTMLButtonElement|null>(null);
  const addressed = decisionIntent && ordinary.some(a=>a.id===decisionIntent.approval.id) ? decisionIntent : null;
  return <div className="mx-auto w-full max-w-7xl px-4 py-5 sm:px-6 sm:py-7" aria-labelledby="incident-title">
    <header className="border-b border-border pb-5">
      <p className={smallLabel}>Incident workspace · {incidentState}</p>
      <h1 id="incident-title" className="mt-2 break-words text-2xl font-semibold tracking-tight sm:text-3xl">{ci ? `${ci.workflow_name ?? "GitHub Actions"} · run #${ci.run_id}` : "Repository investigation"}</h1>
      <p className="mt-2 max-w-3xl text-sm leading-6 text-muted-foreground">Inspect the selected evidence, review exact change bytes, and decide separately whether to verify or deliver. Navigation does not execute a change.</p>
      <div className="mt-4 grid gap-2 text-xs sm:grid-cols-2 lg:grid-cols-3" aria-label="Incident identity">
        <p className="min-w-0 break-words rounded-md bg-muted/40 px-3 py-2">Repository <strong>{s?.repository?.name ?? data.session.repoName ?? "Unavailable"}</strong></p>
        <p className="rounded-md bg-muted/40 px-3 py-2">Failed-run SHA <strong className="font-mono" title={ci?.head_sha}>{sha(ci?.head_sha)}</strong></p>
        <p className="rounded-md bg-muted/40 px-3 py-2">Current SHA <strong className="font-mono" title={ci?.current_head_sha ?? s?.repository?.commit_sha}>{sha(ci?.current_head_sha ?? s?.repository?.commit_sha)}</strong></p>
      </div>
      <nav className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-3" aria-label="Incident stages">
        <a className={link} href="#incident-evidence">01 · Evidence</a><a className={link} href="#incident-change">02 · Exact change</a><a className={link} href="#incident-delivery">03 · Verify / deliver</a>
      </nav>
      {ordinary.length || uncertain.length ? <a className={`${link} mt-2`} href="#other-approvals">{ordinary.length} ordinary · {uncertain.length} unclassified approval(s)</a> : null}
    </header>
    <div className="mt-5 grid min-w-0 gap-5 xl:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="min-w-0 space-y-5">
        <section id="incident-evidence" tabIndex={-1} className={`${panel} scroll-mt-4`} aria-labelledby="evidence-title">
          <h2 id="evidence-title" className="flex items-center gap-2 text-lg font-semibold"><FileSearch className="size-5 text-primary" aria-hidden="true"/>01 · Evidence</h2>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">{ci?.applicability_reason ?? s?.investigation?.summary ?? "No persisted diagnosis is available. Begin by inspecting the repository's failed run."}</p>
          {ci?.failed_jobs?.length ? <ul className="mt-3 space-y-1 text-sm">{ci.failed_jobs.map((job,i)=><li key={`${job.name}-${i}`} className="break-words">{job.name}{job.failed_step ? ` · ${job.failed_step}` : ""}</li>)}</ul> : null}
          {(ci?.limitations ?? []).length ? <details className="mt-3 rounded-lg border border-amber-500/30 p-3 text-sm"><summary className="cursor-pointer font-medium">Evidence limitations ({ci?.limitations.length})</summary><ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">{ci?.limitations.map((item,i)=><li key={i}>{item}</li>)}</ul></details> : null}
          {attemptTimeline}
          <div className="mt-4 grid gap-2 sm:grid-cols-2">{activeEvidence.slice(0,4).map(item=><EvidenceExcerpt key={item.id} item={item}/>)}</div>
          <p className="mt-2 text-xs text-muted-foreground">{activeEvidence.length ? `Showing ${Math.min(4,activeEvidence.length)} of ${activeEvidence.length} selected evidence items.` : "No evidence for the selected scope. Do not infer a fix from missing logs."}</p>
          <div className="mt-4 flex flex-wrap gap-2"><Link to={`${base}/pipelines`} className={link}>Inspect failed run <ArrowUpRight className="size-4" aria-hidden="true"/></Link><Link to={`${base}/investigation`} className={link}>All evidence and hypotheses</Link></div>
        </section>
        <section id="incident-change" tabIndex={-1} className={`${panel} scroll-mt-4`} aria-labelledby="change-title">
          <h2 id="change-title" className="flex items-center gap-2 text-lg font-semibold"><GitCommitHorizontal className="size-5 text-primary" aria-hidden="true"/>02 · Exact change</h2>
          {plan ? <><p className="mt-3 break-words font-medium">{plan.title}</p><p className="mt-1 text-sm leading-6 text-muted-foreground">{plan.rationale}</p><div className="mt-3 flex flex-wrap gap-2 text-xs"><span className="rounded-md bg-muted px-2 py-1">Base {plan.base_branch} @ <span className="font-mono" title={plan.base_sha}>{sha(plan.base_sha)}</span></span><span className="rounded-md bg-muted px-2 py-1">Risk {plan.risk_level}</span><span className="rounded-md bg-muted px-2 py-1">{files.length} file(s) in exact plan</span></div>{recordedBaseMismatch ? <p className="mt-3 rounded-md border border-amber-500/30 p-2 text-xs">Recorded plan base differs from recorded current SHA. Refresh before approving.</p> : null}<ul className="mt-3 space-y-1 text-sm">{files.map(f=><li key={f.path} className="break-all"><span className="font-mono text-xs">{f.path}</span> · {f.change_type}</li>)}</ul><p className="mt-3 text-xs text-muted-foreground">The source editor and full exact diff remain in Code Review. A local draft is not an approval or committed change.</p></> : <p className="mt-3 text-sm text-muted-foreground">No exact plan is persisted. No edit or delivery is ready for approval.</p>}
          <div className="mt-4 flex flex-wrap gap-2"><Link to={`${base}/code`} className={primary}>Open Code Review <ArrowUpRight className="size-4" aria-hidden="true"/></Link>{plan ? <Link to={`${base}/changes`} className={link}>Plan details and full evidence</Link> : null}</div>
        </section>
        <section id="incident-delivery" tabIndex={-1} className={`${panel} scroll-mt-4`} aria-labelledby="delivery-title">
          <h2 id="delivery-title" className="flex items-center gap-2 text-lg font-semibold"><ShieldCheck className="size-5 text-primary" aria-hidden="true"/>03 · Verify / deliver</h2>
          <p className="mt-2 text-sm text-muted-foreground">These are independent actions. Dispatch is not completed CI; static checks are not a remote PR.</p>
          <div className="mt-4 grid gap-3 md:grid-cols-2">
            <article className="min-w-0 rounded-lg border border-border bg-background p-3"><p className={smallLabel}>Candidate verification</p><h3 className="mt-1 font-medium">Check candidate changes</h3><p className="mt-2 text-sm text-muted-foreground">{pendingVerification.length ? "Separate exact verification approval pending." : plan?.candidateVerification ? `Recorded candidate check: ${statusLabel(plan.candidateVerification.status)}. Inspect actual CI status in Code Review.` : "No verification approval or candidate result is recorded here."}</p><Link to={`${base}/code`} className={`${link} mt-3`}>Review verification</Link></article>
            <article className="min-w-0 rounded-lg border border-border bg-background p-3" data-delivery-status={delivery?.status ?? "absent"}><p className={smallLabel}>Draft pull request</p><h3 className="mt-1 flex items-center gap-2 font-medium"><GitPullRequest className="size-4" aria-hidden="true"/>Deliver exact plan</h3><p className="mt-2 text-sm text-muted-foreground">{confirmed ? "Draft pull request confirmed by the recorded receipt metadata. CI is separate." : delivery ? `Delivery ${statusLabel(delivery.status)}. Inspect before retrying; remote effects may exist.` : pendingDelivery.length ? "Exact delivery approval pending. No delivery result recorded." : "No confirmed delivery is recorded."}</p>{confirmed && delivery?.pull_request_url ? <a className={`${link} mt-3`} href={delivery.pull_request_url} target="_blank" rel="noreferrer">Open confirmed draft PR</a> : null}<Link to={`${base}/code`} className={`${link} mt-3`}>Review delivery</Link></article>
          </div>
        </section>
      </div>
      <aside id="other-approvals" tabIndex={-1} className="min-w-0 space-y-4 scroll-mt-4" aria-labelledby="other-approvals-title">
        <section className={panel}>
          <h2 id="other-approvals-title" className="text-base font-semibold">Other pending approvals</h2>
          <p className="mt-2 text-xs leading-5 text-muted-foreground">Ordinary agent approvals are separate from patch delivery. They remain available while exact delivery is paused. Up to 20 current records are shown. Archived snapshots are not actionable.</p>
          {ordinary.length === 0 ? <p className="mt-3 text-sm text-muted-foreground">No ordinary approval is pending.</p> : ordinary.map(a=><article key={a.id} className="mt-3 min-w-0 rounded-lg border border-border p-3" data-ordinary-approval={a.id}><p className="break-words text-sm font-medium">{a.action}</p><p className="mt-1 break-words text-xs leading-5 text-muted-foreground">{a.summary}</p>{a.blastRadius ? <p className="mt-2 text-xs">Impact: {a.blastRadius}</p> : null}{a.rollback ? <p className="mt-1 text-xs text-muted-foreground">Rollback: {a.rollback}</p> : null}<details className="mt-2 text-xs"><summary className="cursor-pointer">Action arguments</summary><pre className="mt-1 max-h-28 overflow-auto whitespace-pre-wrap break-words">{JSON.stringify(a.args ?? {},null,2)}</pre></details><div className="mt-3 flex flex-wrap gap-2"><button className={link} type="button" disabled={Boolean(busyId)} onClick={e=>{triggerRef.current=e.currentTarget;setDecisionIntent({approval:a,decision:"approve"})}}>Review approval</button><button className={link} type="button" disabled={Boolean(busyId)} onClick={e=>{triggerRef.current=e.currentTarget;setDecisionIntent({approval:a,decision:"reject"})}}>Review rejection</button></div>{addressed?.approval.id===a.id ? <div className="mt-3 rounded-md border border-amber-500/30 p-2" role="group" aria-label={`Confirm ${addressed.decision} ${a.action}`}><p className="text-xs font-medium">{addressed.decision === "approve" ? "Confirm this ordinary action only?" : "Reject this ordinary approval?"}</p><div className="mt-2 flex flex-wrap gap-2"><button autoFocus className={primary} type="button" disabled={Boolean(busyId)} onClick={()=>{onDecision(addressed);setDecisionIntent(null)}}>Confirm {addressed.decision}</button><button className={link} type="button" onClick={()=>{setDecisionIntent(null);triggerRef.current?.focus()}}>Cancel</button></div></div> : null}</article>)}
          {uncertain.length ? <div className="mt-4 rounded-lg border border-amber-500/40 p-3"><p className="text-sm font-medium">{uncertain.length} unclassified approval(s)</p><p className="mt-1 text-xs text-muted-foreground">Refresh the canonical action details. No execution is offered for unknown bindings.</p><Link to={`${base}/assistant`} className={`${link} mt-2`}>Review in assistant</Link></div> : null}
          {message ? <p className="mt-3 break-words text-xs" role="status">{message}</p> : null}
        </section>
        <section className={panel} aria-label="Supporting views"><h2 className="text-base font-semibold">Supporting views</h2><div className="mt-3 grid gap-2"><Link className={link} to={`${base}/history`}>Run history</Link><Link className={link} to={`${base}/knowledge`}>Repository knowledge</Link><Link className={link} to={`${base}/assistant`}>Assistant and prior messages</Link></div></section>
      </aside>
    </div>
  </div>;
}

export function IncidentWorkspace({ data }: { data: SingleSessionResponse }) {
  const queryClient = useQueryClient();
  const [message,setMessage]=useState<string|null>(null);
  const decision=useMutation({
    mutationFn:({approval,decision}:OrdinaryDecision)=>{
      if (approvalKind(approval)!=="ordinary" || approval.status!=="pending") throw new Error("Refresh this ordinary approval before deciding.");
      return decideSessionApproval(data.session.slugId,approval,{decision});
    },
    onSuccess:async(result,request)=>{
      if(result.approval?.id!==request.approval.id) setMessage("Approval outcome is unconfirmed. Refresh before retrying.");
      else {
        const outcome=approvalOutcome(result.approval,result.result,request.decision,request.approval.id);
        setMessage(outcome.message);
      }
      await queryClient.invalidateQueries({queryKey:["session",data.session.slugId]});
    },
    onError:(error)=>setMessage(error instanceof Error ? error.message : "The approval was not confirmed. Refresh before retrying."),
  });
  return <IncidentWorkspaceView data={data} attemptTimeline={<IncidentAttemptTimeline data={data}/>} busyId={decision.isPending ? decision.variables?.approval.id : null} message={message} onDecision={request=>{if(!decision.isPending){setMessage(null);decision.mutate(request)}}}/>;
}
