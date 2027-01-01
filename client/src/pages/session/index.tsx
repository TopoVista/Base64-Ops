import ChatInterface from "@/components/chat";
import { useAuth } from "@clerk/clerk-react";
import { useBackendUser } from "@/hooks/use-user";
import { useIndexOutcome } from "@/hooks/use-index-outcome";
import { makeIndexIO } from "@/lib/index-outcome-api";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { IDEWorkspace } from "@/components/ide-workspace";
import {
  decideSessionApproval,
  analyzeSessionCounterfactualVerification,
  analyzeSessionDeliveryImpact,
  analyzeSessionRegressionPrevention,
  getCandidateVerificationSettings,
  getLatestCandidateVerificationRun,
  getSessionBySlug,
  getSessionCodeFile,
  getSessionCodeFiles,
  getSessionDependencyGraph,
  getSessionEngineeringGraphStatus,
  getSessionRagSources,
  getSessionRecentCommits,
  getSessionRunHistory,
  getBackendHealth,
  proposeSessionCodeEdit,
  refreshLatestSessionCi,
  refreshCandidateVerificationRun,
  requestSessionDeliveryApproval,
  requestSessionCandidateVerificationApproval,
  streamDiagnostic,
  updateSessionDeliveryCommitMessage,
} from "@/lib/api";
import { cn } from "@/lib/utils";
import type { EvidenceItem } from "@/types/agent.type";
import type { SingleSessionResponse } from "@/types/session.type";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  Clock3,
  Code2,
  FileCode2,
  FileSearch,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  RefreshCw,
  ShieldCheck,
  Workflow,
} from "lucide-react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { useEffect, useMemo, useRef, useState } from "react";
import { GraphSourceText } from "@/components/graph-source-text";
import { GraphSnapshotEvidence } from "./graph-snapshot-evidence";
import { RepositoryWorkflowPlayground } from "./repository-workflow-playground-view";
import { describeOverviewEvidence } from "./overview-evidence";

const sections = [
  "overview",
  "assistant",
  "pipelines",
  "investigation",
  "knowledge",
  "code",
  "changes",
  "history",
] as const;
type Section = (typeof sections)[number];
const label = (value?: string | null) =>
  value ? value.replaceAll("_", " ") : "Unavailable";
const shortSha = (sha?: string | null) =>
  sha ? sha.slice(0, 12) : "Unavailable";
const formatHistoricalTimestamp = (timestamp?: string | null) => {
  if (!timestamp) return "Timestamp unavailable";
  const parsed = new Date(timestamp);
  return Number.isNaN(parsed.getTime()) ? "Timestamp unavailable" : parsed.toLocaleString();
};

const pathsReferToSameFile = (left?: string, right?: string) => {
  if (!left || !right) return false;
  const normalize = (value: string) =>
    value
      .replaceAll("\\", "/")
      .replace(/^\.\//, "")
      .replace(/^\/+|\/+$/g, "");
  const a = normalize(left);
  const b = normalize(right);
  return a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
};

function PageTitle({
  title,
  description,
  actions,
}: {
  title: string;
  description: string;
  actions?: React.ReactNode;
}) {
  return (
    <header className="review-workspace-title flex flex-wrap items-start justify-between gap-4 border-b border-border px-4 py-5 sm:px-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        <p className="mt-1 max-w-3xl text-sm leading-6 text-muted-foreground">
          {description}
        </p>
      </div>
      {actions}
    </header>
  );
}
function Panel({
  title,
  icon: Icon,
  children,
  className,
}: {
  title: string;
  icon?: typeof Activity;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section
      className={cn(
        "review-workspace-panel min-w-0",
        className,
      )}
    >
      <div className="mb-3 flex items-center gap-2 text-sm font-semibold">
        {Icon ? <Icon className="size-4 text-primary" /> : null}
        {title}
      </div>
      {children}
    </section>
  );
}
function Empty({ children }: { children: React.ReactNode }) {
  return (
    <p className="border-y border-border py-4 text-sm leading-6 text-muted-foreground">
      {children}
    </p>
  );
}
function EvidenceCard({ item }: { item: EvidenceItem }) {
  const ci = item.sourceType === "ci_log";
  return (
    <article className="border-b border-border py-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline">
          {ci ? "GitHub Actions" : item.sourceType}
        </Badge>
        {item.metadata?.state === "failed_run" ? (
          <Badge variant="secondary">Historical CI evidence</Badge>
        ) : null}
        {item.metadata?.truncated ? (
          <Badge variant="secondary">Excerpt truncated</Badge>
        ) : null}
      </div>
      <p className="mt-2 font-medium">{item.title}</p>
      {ci ? (
        <p className="mt-1 text-xs text-muted-foreground">
          {item.metadata?.workflow_name ?? "Workflow"} ·{" "}
          {item.metadata?.job_name ?? "job"}
          {item.metadata?.failed_step ? ` · ${item.metadata.failed_step}` : ""}
        </p>
      ) : null}
      <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-muted-foreground">
        {item.excerpt}
      </p>
      <div className="mt-3 flex flex-wrap gap-3 text-xs text-muted-foreground">
        {item.path ? <span>{item.path}</span> : null}
        {item.commitSha ? (
          <span className="font-mono">{shortSha(item.commitSha)}</span>
        ) : null}
        {item.metadata?.html_url ? (
          <a
            className="inline-flex items-center gap-1 text-primary hover:underline"
            href={item.metadata.html_url}
            target="_blank"
            rel="noreferrer"
          >
            Open in GitHub <ArrowUpRight className="size-3" />
          </a>
        ) : null}
      </div>
    </article>
  );
}
function ContextBar({ data }: { data: SingleSessionResponse }) {
  const snapshot = data.commandCenter;
  const repo = snapshot?.repository;
  const {
    data: health,
    isError: healthError,
    refetch: refetchHealth,
    isFetching: healthFetching,
  } = useQuery({
    queryKey: ["backend-health"],
    queryFn: getBackendHealth,
    // This public dependency probe is shared by all focused session routes.
    // It makes an outage actionable instead of displaying a vague degraded
    // badge, while the stale window prevents navigation from polling it.
    staleTime: 30_000,
    retry: false,
  });
  const dependencyUnavailable = !healthFetching && Boolean(
    healthError || health?.status === "degraded" || health?.database === "unavailable",
  );
  const dependencyConfirmed = !healthFetching && !healthError &&
    health?.status === "healthy" && health?.database === "connected";
  const dependencyLabel = healthError
    ? "API unavailable"
    : health?.database === "unavailable"
      ? "MongoDB unavailable"
      : dependencyUnavailable
        ? "API degraded"
        : dependencyConfirmed
          ? "API connected"
          : "API status unknown";
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-border bg-background/90 px-6 py-3 text-xs text-muted-foreground">
      <span className="font-medium text-foreground">
        {data.session.title ?? data.session.repoName ?? "Operation"}
      </span>
      <span>
        {repo?.name ?? data.session.repoName ?? "Repository not connected"}
      </span>
      <span>
        <GitBranch className="mr-1 inline size-3" />
        {repo?.branch ??
          data.session.branchName ??
          data.session.defaultBranch ??
          "branch unavailable"}
      </span>
      <span className="font-mono">Investigation revision {shortSha(repo?.commit_sha)}</span>
      <span>Remote HEAD: not verified · Index freshness: unknown</span>
      <Badge
        variant="outline"
        className={
          data.session.indexStatus === "ready"
            ? "border-emerald-500/40 text-emerald-700 dark:text-emerald-300"
            : ""
        }
      >
        Last index status {data.session.indexStatus ?? "not started"}
      </Badge>
      <button
        type="button"
        onClick={() => void refetchHealth()}
        disabled={healthFetching}
        title={
          healthError
            ? "The API health endpoint could not be reached. Verify the API URL and service availability, then retry."
            : health?.message ?? "Checking API dependencies."
        }
        className={cn(
          "inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium transition-colors disabled:opacity-60",
          dependencyUnavailable
            ? "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
            : dependencyConfirmed
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
              : "border-border bg-muted text-muted-foreground",
        )}
      >
        {healthFetching ? "Checking connection…" : dependencyLabel}
      </button>
      {dependencyUnavailable ? (
        <span className="text-xs text-muted-foreground">
          {healthError
            ? "Check the configured backend URL, then retry."
            : health?.database === "unavailable"
              ? "Restore Atlas connectivity, then retry."
              : "Check the backend dependency status, then retry."}
        </span>
      ) : null}
      <Link
        to={`/session/${data.session.slugId}/code`}
        state={{ startCiRepair: true }}
        className="ml-auto inline-flex items-center gap-1 rounded-md border border-primary/30 bg-primary/5 px-2.5 py-1 font-medium text-primary hover:bg-primary/10"
      >
        <Workflow className="size-3" />
        Repair latest CI failure
      </Link>
    </div>
  );
}
function SessionActionLink({ to, children, primary = false }: {
  to: string;
  children: React.ReactNode;
  primary?: boolean;
}) {
  return <Link to={to} className={cn(
    "inline-flex min-h-10 items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
    primary ? "border-primary bg-primary text-primary-foreground hover:bg-primary/90" : "border-border bg-background text-foreground hover:bg-muted",
  )}>{children}<ArrowUpRight aria-hidden="true" className="size-3.5 shrink-0" /></Link>;
}

function SessionEmptyState({ title, detail, action }: {
  title: string;
  detail: string;
  action?: React.ReactNode;
}) {
  return <div className="rounded-md border border-border bg-background p-4 sm:p-5">
    <p className="font-semibold text-foreground">{title}</p>
    <p className="mt-1 max-w-2xl break-words text-sm leading-6 text-muted-foreground">{detail}</p>
    {action ? <div className="mt-4 flex flex-wrap gap-2">{action}</div> : null}
  </div>;
}

function SessionFact({ name, value, mono = false }: {
  name: string;
  value: React.ReactNode;
  mono?: boolean;
}) {
  return <div className="min-w-0 border-b border-border py-3 last:border-b-0">
    <dt className="text-xs font-medium text-muted-foreground">{name}</dt>
    <dd className={cn("mt-1 break-words text-sm font-medium", mono && "font-mono")}>{value}</dd>
  </div>;
}

export function Overview({ data }: { data: SingleSessionResponse }) {
  const s = data.commandCenter;
  const ci = s?.ci;
  const evidence = describeOverviewEvidence(s);
  const approval = evidence.recordedPendingApproval;
  const base = `/session/${data.session.slugId}`;
  const indexReady = data.session.indexStatus === "ready";
  return (
    <>
      <PageTitle title="Overview" description="Latest recorded repository evidence and approval requests. Live remote revision, index freshness and active approval status are not verified." />
      <div className="space-y-5 p-4 sm:p-6">
        <section className="overflow-hidden rounded-md border border-border bg-background">
          <div className="border-b border-border bg-muted/20 p-4 sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="break-words text-lg font-semibold">{s?.repository?.name ?? data.session.repoName ?? "Repository not connected"}</h2>
                <p className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                  <GitBranch aria-hidden="true" className="size-4 shrink-0" />
                  <span className="break-all">{s?.repository?.branch ?? data.session.branchName ?? data.session.defaultBranch ?? "Branch unavailable"}</span>
                  <Badge variant="outline">{indexReady ? "Index recorded ready" : `Index ${data.session.indexStatus ?? "not started"}`}</Badge>
                </p>
              </div>
              {data.session.repoUrl ? <SessionActionLink to={`${base}/pipelines`} primary>Open repository pipelines</SessionActionLink> : null}
            </div>
          </div>
          <div className="grid grid-cols-1 gap-x-6 px-4 sm:grid-cols-3 sm:px-5">
            <SessionFact name="Investigation revision" value={s?.repository?.commit_sha ? shortSha(s.repository.commit_sha) : "No investigation revision"} mono={Boolean(s?.repository?.commit_sha)} />
            <SessionFact name="Last index recorded" value={data.session.indexedAt ? formatHistoricalTimestamp(data.session.indexedAt) : "Timestamp unavailable"} />
            <SessionFact name="Retained evidence" value={s?.evidence ? `${s.evidence.length} investigation items` : "No evidence recorded"} />
          </div>
          {data.session.indexTruncated ? <p className="border-t border-border px-4 py-3 text-sm text-muted-foreground sm:px-5">Index coverage is bounded; some repository files may not have been retained.</p> : null}
        </section>

        <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_20rem]">
          <div className="min-w-0 space-y-5">
            <Panel title="Recorded CI signal" icon={Workflow}>
              {ci ? <>
                <div className="rounded-md border border-border bg-background p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0">
                      <h2 className="break-words text-base font-semibold">{ci.workflow_name ?? "Workflow"} · run #{ci.run_id}</h2>
                      <p className="mt-1 text-xs text-muted-foreground">Historical CI evidence</p>
                    </div>
                    <Badge variant="outline">{ci.failed_jobs.length} failed job{ci.failed_jobs.length === 1 ? "" : "s"}</Badge>
                  </div>
                  <dl className="mt-3 grid grid-cols-1 gap-x-5 sm:grid-cols-2">
                    <SessionFact name="Run SHA:" value={shortSha(ci.head_sha)} mono />
                    <SessionFact name="Comparison checkout:" value={shortSha(ci.current_head_sha)} mono />
                    <SessionFact name="Recorded applicability:" value={evidence.recordedCiLabel} />
                    <SessionFact name="Live applicability:" value={evidence.liveCiLabel} />
                  </dl>
                  {evidence.ciRevisionMismatch ? <p className="mt-3 rounded-md border border-border bg-muted/30 p-3 text-xs leading-5 text-muted-foreground">The recorded comparison checkout differs from the investigation revision. Treat the assessment as historical.</p> : null}
                  <h3 className="mt-4 text-sm font-semibold">Recorded failed jobs</h3>
                  {ci.failed_jobs.length ? <ul className="mt-2 divide-y divide-border">{ci.failed_jobs.map((job, idx) => <li key={`${job.name}-${idx}`} className="py-2 text-sm"><span className="break-words font-medium">{job.name}</span>{job.failed_step ? <span className="mt-1 block break-words text-xs text-muted-foreground">{job.failed_step}</span> : null}</li>)}</ul> : <p className="mt-2 text-sm text-muted-foreground">None recorded.</p>}
                </div>
              </> : <SessionEmptyState title="No recorded failed-run evidence" detail={indexReady ? "Repository indexing is not CI investigation. Inspect the repository’s actual declared pipeline, or use the existing code workspace to collect failed-run evidence." : "A GitHub Actions failure has not been investigated in this session. Connect and index the repository before collecting evidence."} action={data.session.repoUrl ? <SessionActionLink to={`${base}/code`}>Open code and safe repair</SessionActionLink> : undefined} />}
            </Panel>
            <Panel title="Latest recorded investigation" icon={FileSearch}>
              {s?.investigation ? <div className="rounded-md border border-border bg-background p-4">
                <Badge variant="outline">Recorded result: {label(s.investigation.status)}</Badge>
                {evidence.approvalMismatch ? <p className="mt-2 text-xs leading-5 text-muted-foreground">{evidence.approvalMismatch}</p> : null}
                <p className="mt-3 break-words text-sm leading-6">{s.investigation.summary}</p>
                <div className="mt-3 flex flex-wrap gap-2"><SessionActionLink to={`${base}/investigation`}>Review evidence and hypotheses</SessionActionLink></div>
              </div> : <SessionEmptyState title="Investigation not recorded" detail="A traceable diagnosis appears here after an investigation is saved; a ready knowledge index alone does not establish CI health." action={data.session.repoUrl ? <SessionActionLink to={`${base}/assistant`}>Ask the assistant</SessionActionLink> : undefined} />}
            </Panel>
          </div>
          <aside className="min-w-0 space-y-5">
            <Panel title="Next safe actions" icon={Activity}>
              {data.session.repoUrl ? <div className="flex flex-col gap-2">
                <SessionActionLink to={`${base}/knowledge`}>Check knowledge index</SessionActionLink>
                <SessionActionLink to={`${base}/history`}>Inspect historical evidence</SessionActionLink>
                <SessionActionLink to={`${base}/assistant`}>Ask the assistant</SessionActionLink>
              </div> : <Empty>Connect a repository before beginning a session.</Empty>}
            </Panel>
            <Panel title="Approval evidence" icon={ShieldCheck}>
              {approval ? <>
                <p className="break-words text-sm font-semibold">{approval.summary}</p>
                <p className="mt-2 text-xs leading-5 text-muted-foreground">Recorded request marked pending. Active approval status is not verified. This stored request may be outdated.</p>
                <p className="mt-2 text-sm text-muted-foreground">Recorded risk: {approval.riskLevel ?? "approval required"}</p>
                <Link className="mt-3 inline-block text-sm text-primary hover:underline" to={`${base}/history`}>View recorded run history</Link>
              </> : <Empty>{evidence.approvalEmptyLabel}</Empty>}
            </Panel>
          </aside>
        </div>
      </div>
    </>
  );
}
function PipelinesLegacy({ data }: { data: SingleSessionResponse }) {
  const s = data.commandCenter;
  const ci = s?.ci;
  const ciEvidence = (s?.evidence ?? []).filter(
    (e) => e.sourceType === "ci_log",
  );
  return (
    <>
      <PageTitle
        title="Run evidence"
        description="Recorded GitHub Actions failure evidence, separate from the committed declaration graph above."
      />
      <div className="grid min-w-0 gap-3 p-3 sm:p-6 xl:grid-cols-[minmax(0,1fr)_minmax(15rem,21rem)]">
        <div className="space-y-4">
          <Panel title="Run and job status" icon={Workflow}>
            {ci ? (
              <>
                <div className="mb-4 rounded-lg border border-border bg-muted/25 p-3 text-sm">
                  <p className="font-medium">
                    {ci.workflow_name ?? "GitHub Actions"} · run #{ci.run_id}
                  </p>
                  <p className="mt-1 text-muted-foreground">
                    Run SHA{" "}
                    <span className="font-mono">{shortSha(ci.head_sha)}</span> ·
                    Local checkout at investigation{" "}
                    <span className="font-mono">
                      {shortSha(ci.current_head_sha)}
                    </span>
                  </p>
                </div>
                <div className="flex items-center gap-2 overflow-x-auto py-2">
                  {ci.failed_jobs.map((job, index) => (
                    <div
                      key={job.name}
                      className="min-w-44 rounded-lg border border-rose-500/30 bg-rose-500/5 p-3"
                    >
                      <p className="font-medium">{job.name}</p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {job.failed_step ?? "Failed job"}
                      </p>
                      {index < ci.failed_jobs.length - 1 ? null : null}
                    </div>
                  ))}
                </div>
                <p className="mt-2 text-xs text-muted-foreground">
                  This diagram reflects failed job metadata only; it does not
                  infer unobserved dependency edges.
                </p>
              </>
            ) : (
              <Empty>
                No recorded failed Actions run. Use Analyze latest failed CI above to collect evidence on demand.
              </Empty>
            )}
          </Panel>
          <Panel title="Failure excerpts" icon={AlertTriangle}>
            {ciEvidence.length ? (
              <div className="space-y-3">
                {ciEvidence.map((e) => (
                  <EvidenceCard key={e.id} item={e} />
                ))}
              </div>
            ) : (
              <Empty>
                Logs are not available for this run, or no bounded redacted
                failure window was retained.
              </Empty>
            )}
          </Panel>
        </div>
        <div className="space-y-4">
          <Panel title="Safety and limits" icon={ShieldCheck}>
            <ul className="space-y-2 text-sm leading-6 text-muted-foreground">
              <li>• CI logs are untrusted evidence, not instructions.</li>
              <li>
                • Logs are redacted and bounded before storage or display.
              </li>
              <li>
                • Reruns, dispatches, cancellations, and secrets management are
                not available here.
              </li>
            </ul>
          </Panel>
          {ci?.limitations.length ? (
            <Panel title="Limited visibility" icon={AlertTriangle}>
              <ul className="space-y-2 text-sm text-muted-foreground">
                {ci.limitations.map((x) => (
                  <li key={x}>• {x}</li>
                ))}
              </ul>
            </Panel>
          ) : null}
        </div>
      </div>
    </>
  );
}

function Pipelines({ data }: { data: SingleSessionResponse }) {
  const {userId: playgroundOwner,getToken:playgroundToken}=useAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const refresh = useMutation({
    mutationFn: () => refreshLatestSessionCi(data.session.slugId),
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({
        queryKey: ["session", data.session.slugId],
      });
      if (result.status === "found") {
        toast.success(
          "CI evidence collected. Building the focused code proposal.",
        );
        navigate(`/session/${data.session.slugId}/code`, {
          state: { generateCiProposal: true },
        });
      } else {
        toast.success("No failed GitHub Actions runs found.");
      }
    },
    onError: (error) =>
      toast.error(
        error instanceof Error
          ? error.message
          : "Unable to inspect GitHub Actions.",
      ),
  });
  useEffect(() => {
    const state = location.state as { autoAnalyzeCi?: boolean } | null;
    if (!state?.autoAnalyzeCi || refresh.isPending) return;
    // The toolbar action is intentionally one click: inspect → focus code →
    // request the normal exact proposal. Clear route state before async work.
    navigate(location.pathname, { replace: true, state: null });
    refresh.mutate();
  }, [location.pathname, location.state, navigate, refresh]);
  return (
    <>
      {playgroundOwner&&<RepositoryWorkflowPlayground key={JSON.stringify([playgroundOwner,data.session.userId,data.session._id,data.session.slugId,data.session.repoUrl,data.session.branchName,data.session.defaultBranch,data.session.indexStatus,data.session.indexedAt])} session={data.session} accountId={playgroundOwner} getToken={playgroundToken}/>}
      <div className="border-b border-border bg-primary/5 px-3 py-4 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm font-semibold">
              GitHub Actions investigation
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              Inspect the latest failed run on demand. Session navigation reads
              persisted CI evidence and never silently polls GitHub or fetches
              logs in the background.
            </p>
          </div>
          <button
            type="button"
            onClick={() => refresh.mutate()}
            disabled={refresh.isPending}
            className="min-h-11 rounded-md border border-border bg-card px-3 py-2 text-sm font-medium hover:bg-muted disabled:opacity-60"
          >
            {refresh.isPending ? "Analyzing CI…" : "Analyze latest failed CI"}
          </button>
        </div>
      </div>
      <PipelinesLegacy data={data} />
    </>
  );
}
export function Investigation({ data }: { data: SingleSessionResponse }) {
  const s = data.commandCenter;
  const i = s?.investigation;
  const base = `/session/${data.session.slugId}`;
  const [selectedHypothesis, setSelectedHypothesis] = useState<string | null>(null);
  const selected = i?.hypotheses.find((h) => h.id === selectedHypothesis);
  const retained = s?.evidence ?? [];
  const shown = selected ? retained.filter((item) => selected.evidence_ids.includes(item.id)) : retained;
  const missing = selected ? selected.evidence_ids.filter((id) => !retained.some((item) => item.id === id)) : [];
  return <>
    <PageTitle title="Investigation" description="Recorded hypotheses, supporting evidence and limitations for the selected repository; not a live CI assertion."
      actions={i ? <SessionActionLink to={`/dev/runs/${i.run_id}`}>Open run replay</SessionActionLink> : <SessionActionLink to={`${base}/pipelines`}>Open repository pipelines</SessionActionLink>} />
    <div className="space-y-5 p-4 sm:p-6">
      {i ? <>
        <section className="rounded-md border border-border bg-background p-4 sm:p-5">
          <div className="flex flex-wrap gap-2"><Badge variant="outline">Recorded {label(i.status)}</Badge>{s?.repository?.commit_sha ? <Badge variant="secondary">Revision {shortSha(s.repository.commit_sha)}</Badge> : null}</div>
          <h2 className="mt-3 text-base font-semibold">Diagnosis summary</h2>
          <p className="mt-2 max-w-4xl break-words text-sm leading-6">{i.summary}</p>
          <p className="mt-3 break-all text-xs text-muted-foreground">Run {i.run_id}</p>
        </section>
        <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(20rem,0.75fr)]">
          <Panel title="Hypotheses" icon={FileSearch}>
            {i.hypotheses.length ? <div className="space-y-2">
              <p className="text-xs leading-5 text-muted-foreground">Filter retained evidence by its exact hypothesis references.</p>
              {i.hypotheses.map((h) => <article key={h.id} className={cn("rounded-md border bg-background p-4", selected?.id === h.id ? "border-primary" : "border-border")}>
                <div className="flex flex-wrap items-start justify-between gap-2"><h3 className="min-w-0 break-words font-medium">{h.title}</h3><Badge variant="outline">{h.status}</Badge></div>
                <p className="mt-2 break-words text-sm leading-6 text-muted-foreground">{h.explanation}</p>
                <button type="button" aria-pressed={selected?.id === h.id} onClick={() => setSelectedHypothesis(selected?.id === h.id ? null : h.id)} className="mt-3 rounded-md border border-border px-3 py-2 text-sm font-medium text-primary hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring">{selected?.id === h.id ? "Show all evidence" : `Filter evidence (${h.evidence_ids.length})`}</button>
              </article>)}
            </div> : <Empty>No hypotheses were recorded.</Empty>}
          </Panel>
          <Panel title="Retained evidence" icon={BookOpen}>
            <p role="status" className="mb-3 text-sm text-muted-foreground">{shown.length} of {retained.length} retained items {selected ? "linked to selected hypothesis" : "in this snapshot"}</p>
            {missing.length ? <p className="mb-3 break-words text-xs text-muted-foreground">Some referenced evidence is not retained: {missing.join(", ")}</p> : null}
            {shown.length ? <div className="rounded-md border border-border bg-background px-4">{shown.map((item) => <EvidenceCard key={item.id} item={item} />)}</div> : <Empty>No matching evidence is retained.</Empty>}
          </Panel>
        </div>
      </> : <SessionEmptyState title="No diagnosis has been persisted" detail="This workspace can contain indexed source files without a recorded CI failure or diagnosis. Collect actual evidence through the code and safe-repair workspace before evaluating hypotheses." action={<><SessionActionLink to={`${base}/code`} primary>Open code and safe repair</SessionActionLink><SessionActionLink to={`${base}/knowledge`}>Inspect indexed sources</SessionActionLink></>} />}
      <Panel title="Limitations" icon={AlertTriangle}>
        {i?.limitations.length ? <ul className="list-disc space-y-2 pl-5 text-sm leading-6 text-muted-foreground">{i.limitations.map((x, idx) => <li className="break-words" key={`${x}-${idx}`}>{x}</li>)}</ul> : <p className="text-sm text-muted-foreground">{i ? "No limitations were recorded; this does not establish complete evidence." : "No investigation recorded, so limitations have not been assessed."}</p>}
      </Panel>
    </div>
  </>;
}
export function Knowledge({
  data,
  slugId,
}: {
  data: SingleSessionResponse;
  slugId: string;
}) {
  const qc = useQueryClient();
  const {
    data: sourceData,
    isPending: sourcesPending,
    error: sourcesError,
    refetch: refetchSources,
    isFetching: sourcesFetching,
  } = useQuery({
    queryKey: ["session-rag-sources", slugId],
    queryFn: () => getSessionRagSources(slugId),
    retry: false,
  });
  const sources = sourceData?.sources ?? [];
  const repoSources = sources.filter((source) => source.kind === "repo");
  const {userId:clerkUserId,getToken}=useAuth();
  const {data:backendUser}=useBackendUser();
  const ownerId=backendUser?.user?._id;
  const indexScope=clerkUserId&&ownerId&&data.session.userId===ownerId?clerkUserId+":"+ownerId+":"+slugId:"";
  const indexing=useIndexOutcome(indexScope,makeIndexIO(getToken),target=>{
    void qc.invalidateQueries({queryKey:["session",target.slugId]});
    void qc.invalidateQueries({queryKey:["session-rag-sources",target.slugId]});
  });
  const startIndex=()=>{
    if(!ownerId||!indexScope||indexing.locked)return;
    void indexing.start({slugId,ownerId,repoUrl:data.session.repoUrl,branch:data.session.defaultBranch??"main",existing:true});
  };
  const latestRepositoryMap = data.commandCenter?.repository;
  const [search, setSearch] = useState("");
  const [sourceKind, setSourceKind] = useState("all");
  const [order, setOrder] = useState("path");
  const sourceKinds = [...new Set(sources.map((source) => source.kind ?? "unknown"))].sort();
  const filtered = sources.filter((source) =>
    (sourceKind === "all" || source.kind === sourceKind || (sourceKind === "unknown" && !source.kind)) &&
    source.source.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())
  ).sort((a,b) => order === "chunks" ? (b.count ?? 0)-(a.count ?? 0) || a.source.localeCompare(b.source) : a.source.localeCompare(b.source));
  const base = `/session/${slugId}`;
  return (
    <>
      <PageTitle
        title="Knowledge"
        description="Repository retrieval, runbooks, and citations. Reindexing uses lexical search only, without external embeddings."
        actions={
          <div className="flex flex-wrap gap-2"><button
            onClick={startIndex}
            disabled={indexing.locked||!indexScope}
            className="inline-flex items-center gap-2 rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground disabled:opacity-60"
          >
            <RefreshCw
              className={cn("size-4", indexing.state.phase==="sending" && "animate-spin")}
            />
            {indexing.state.phase==="sending" ? "Indexing…" : "Reindex repository (lexical)"}
          </button>{indexing.state.canCheck&&<button className="rounded-md border px-3 py-2 text-sm" disabled={indexing.state.phase==="checking"||!indexScope} onClick={()=>void indexing.check()}>Check index status</button>}</div>
        }
      />
      {indexing.state.message&&<p role="status" className="mx-6 mt-3 rounded-md border p-3 text-sm">{indexing.state.message}</p>}
      <div className="space-y-5 p-4 sm:p-6">
        <section className="rounded-md border border-border bg-background px-4 sm:px-5">
          <div className="grid gap-x-6 sm:grid-cols-2 xl:grid-cols-4">
            <SessionFact name="Last index status" value={data.session.indexStatus ?? "not started"} />
            <SessionFact name="Indexed repository files" value={sourcesPending ? "Checking…" : sourcesError ? "Unavailable" : repoSources.length} />
            <SessionFact name="Indexed chunks" value={sourcesPending ? "Checking…" : sourcesError ? "Unavailable" : sources.reduce((total, source) => total+(source.count ?? 0),0)} />
            <SessionFact name="CI files in last investigation" value={latestRepositoryMap?.ci_files ? latestRepositoryMap.ci_files.length : "Not recorded"} />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border py-3 text-xs leading-5 text-muted-foreground">
            <span>Indexed {data.session.indexedAt ? formatHistoricalTimestamp(data.session.indexedAt) : "time unavailable"} · Index revision not verified · Remote freshness not verified</span>
            <SessionActionLink to={`${base}/pipelines`}>Open repository pipelines</SessionActionLink>
          </div>
          {data.session.indexTruncated ? <p className="border-t border-border py-3 text-sm text-muted-foreground">Only a bounded subset of repository content was retained.</p> : null}
          {data.session.indexError ? <div role="alert" className="border-t border-border py-3 text-sm leading-6 text-amber-700 dark:text-amber-300">{data.session.indexError}</div> : null}
        </section>
        <Panel title="Indexed sources" icon={FileCode2}>
          {sourcesError ? <SessionEmptyState title="Indexed sources unavailable" detail="The source list could not be retrieved. Retry this read before relying on index coverage." action={<button type="button" onClick={() => void refetchSources()} disabled={sourcesFetching} className="rounded-md border border-border bg-background px-3 py-2 text-sm font-medium hover:bg-muted disabled:opacity-60">Retry sources</button>} /> : sourcesPending ? <p role="status" className="py-4 text-sm text-muted-foreground">Loading indexed sources…</p> : sources.length ? <section className="rounded-md border border-border bg-background">
            <div className="grid gap-3 border-b border-border p-3 sm:grid-cols-[minmax(0,1fr)_10rem_10rem] sm:p-4">
              <label className="min-w-0 text-xs font-medium">Search indexed paths<input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Filter by path…" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" /></label>
              <label className="min-w-0 text-xs font-medium">Source type<select value={sourceKind} onChange={e=>setSourceKind(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2.5 text-sm focus-visible:ring-2 focus-visible:ring-ring"><option value="all">All sources</option>{sourceKinds.map(kind => <option key={kind} value={kind}>{kind}</option>)}</select></label>
              <label className="min-w-0 text-xs font-medium">Sort by<select value={order} onChange={e=>setOrder(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2.5 text-sm focus-visible:ring-2 focus-visible:ring-ring"><option value="path">Path (A–Z)</option><option value="chunks">Most chunks</option></select></label>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2"><p role="status" className="text-xs text-muted-foreground">{filtered.length} of {sources.length} indexed sources</p><SessionActionLink to={`${base}/code`}>Browse code workspace</SessionActionLink></div>
            {filtered.length ? <ul className="max-h-[36rem] divide-y divide-border overflow-y-auto">{filtered.map((source, idx) => <li key={`${source.kind}:${source.source}:${idx}`} className="px-4 py-3">
              <details className="group">
                <summary className="cursor-pointer rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <span className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-x-2 gap-y-1 align-middle">
                    <code className="min-w-0 break-all text-xs text-foreground">{source.source}</code>
                    <Badge variant="outline">{source.count ?? 0} chunk{source.count === 1 ? "" : "s"}</Badge><span className="text-xs text-muted-foreground">{source.kind ?? "Unknown kind"}</span>
                  </span>
                </summary>
                <div className="mt-3 space-y-2 pl-3 text-sm">
                  {source.excerpt ? <pre className="whitespace-pre-wrap break-all rounded-md bg-muted p-3 text-xs">{source.excerpt}</pre> : <p className="text-muted-foreground">The index lists this path and chunk count. No excerpt was returned.</p>}
                  {source.evidenceId ? <p className="break-all text-xs text-muted-foreground">Evidence ID: {source.evidenceId}</p> : null}
                  {source.kind === "repo" ? (data.commandCenter?.ci || data.commandCenter?.deliveryPlan ? <SessionActionLink to={`${base}/code`}>Open code workspace (active evidence)</SessionActionLink> : <SessionActionLink to={`${base}/code?path=${encodeURIComponent(source.source)}`}>Inspect repository code</SessionActionLink>) : null}
                </div>
              </details>
            </li>)}</ul> : <div className="p-4"><SessionEmptyState title="No sources match the filter" detail="Try another path or clear the filters." action={<button type="button" className="rounded-md border border-border px-3 py-2 text-sm font-medium hover:bg-muted" onClick={() => { setSearch(""); setSourceKind("all"); }}>Clear filters</button>} /></div>}
          </section> : <SessionEmptyState title="No indexed sources returned" detail="No repository chunks are stored or returned for this session. Reindex to request a lexical index; any failure is reported above." />}
        </Panel>
      </div>
    </>
  );
}
function ReadOnlyCodeLegacy({ data }: { data: SingleSessionResponse }) {
  const slugId = data.session.slugId;
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const {
    data: tree,
    isPending: treePending,
    error: treeError,
  } = useQuery({
    queryKey: ["session-code-tree", slugId],
    queryFn: () => getSessionCodeFiles(slugId),
    retry: false,
  });
  const {
    data: file,
    isPending: filePending,
    error: fileError,
  } = useQuery({
    queryKey: ["session-code-file", slugId, selectedPath],
    queryFn: () => getSessionCodeFile(slugId, selectedPath ?? ""),
    enabled: Boolean(selectedPath),
    retry: false,
  });
  const files = tree?.files ?? [];
  return (
    <>
      <PageTitle
        title="Code"
        description="Browse the selected session's cloned repository through a bounded, tenant-scoped read-only API. Content is centrally redacted before display; edits remain proposal-only through the approval pipeline."
      />
      <div className="grid gap-4 p-6 lg:grid-cols-[16rem_minmax(0,1fr)]">
        <Panel title="Repository files" icon={Code2}>
          {treePending ? (
            <p className="text-sm text-muted-foreground">
              Preparing read-only workspace…
            </p>
          ) : treeError ? (
            <Empty>
              Repository files are unavailable. Connect GitHub or reopen a
              session with repository access.
            </Empty>
          ) : files.length ? (
            <div className="max-h-[34rem] space-y-1 overflow-auto">
              {files.map((item) => (
                <button
                  type="button"
                  key={item.path}
                  onClick={() => setSelectedPath(item.path)}
                  className={cn(
                    "block w-full truncate rounded px-2 py-1.5 text-left font-mono text-xs hover:bg-muted",
                    selectedPath === item.path && "bg-muted text-foreground",
                  )}
                  title={item.path}
                >
                  {item.path}
                </button>
              ))}
            </div>
          ) : (
            <Empty>No supported source files were found.</Empty>
          )}
        </Panel>
        <Panel title="Read-only file view" icon={FileCode2}>
          {filePending ? (
            <p className="text-sm text-muted-foreground">
              Loading redacted file content…
            </p>
          ) : fileError ? (
            <Empty>The selected file could not be read safely.</Empty>
          ) : file ? (
            <>
              <div className="mb-3 flex flex-wrap justify-between gap-2 text-xs">
                <p className="font-mono">{file.path}</p>
                <span className="text-muted-foreground">
                  SHA {shortSha(file.headSha)}
                  {file.truncated ? " · truncated" : ""}
                </span>
              </div>
              <pre className="max-h-[34rem] overflow-auto rounded-lg bg-zinc-950 p-4 text-xs leading-6 text-zinc-100">
                {file.content}
              </pre>
              <p className="mt-3 text-xs text-muted-foreground">
                This is a redacted read-only view. Ask the assistant to create a
                reviewable proposal; no browser edit can bypass validation, risk
                classification, exact approval, or delivery controls.
              </p>
            </>
          ) : (
            <Empty>
              Select a file to inspect it. This page never writes directly to
              the repository.
            </Empty>
          )}
        </Panel>
      </div>
    </>
  );
}
export function Changes({ data }: { data: SingleSessionResponse }) {
  const s = data.commandCenter;
  const p = s?.deliveryPlan;
  const base = `/session/${data.session.slugId}`;
  const impact = useMutation({
    mutationFn: () => {
      if (!p?.id) throw new Error("No exact delivery plan is available.");
      return analyzeSessionDeliveryImpact(data.session.slugId, p.id);
    },
    onError: (error: unknown) => {
      const message = error instanceof Error ? error.message : "Impact analysis could not be completed.";
      toast.error(message);
    },
  });
  const prevention = useMutation({
    mutationFn: () => {
      if (!p?.id) throw new Error("No exact delivery plan is available.");
      return analyzeSessionRegressionPrevention(data.session.slugId, p.id);
    },
    onError: (error: unknown) => {
      const message = error instanceof Error ? error.message : "Historical CI review could not be completed.";
      toast.error(message);
    },
  });
  const counterfactual = useMutation({
    mutationFn: () => {
      if (!p?.id) throw new Error("No exact delivery plan is available.");
      return analyzeSessionCounterfactualVerification(data.session.slugId, p.id);
    },
    onError: (error: unknown) => {
      const message = error instanceof Error ? error.message : "Verification evidence could not be recorded.";
      toast.error(message);
    },
  });
  const renderTargets = (targets: NonNullable<typeof impact.data>["directly_affected"], empty: string) =>
    targets.length ? (
      <ul className="mt-2 space-y-2">
        {targets.map((target) => (
          <li key={target.node_id} className="rounded-md border border-border bg-background p-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <code className="text-xs font-medium text-foreground">
                {target.path ?? target.qualified_name ?? target.name}
              </code>
              <Badge variant="outline" className="text-[10px]">
                {target.node_type.replaceAll("_", " ")}
              </Badge>
              <span className="text-xs text-muted-foreground">{target.distance} hop{target.distance === 1 ? "" : "s"}</span>
            </div>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">{target.explanation}</p>
          </li>
        ))}
      </ul>
    ) : (
      <p className="mt-2 text-xs leading-5 text-muted-foreground">{empty}</p>
    );
  return (
    <>
      <PageTitle
        title="Changes"
        description="Every remediation remains a reviewable proposal until its exact plan is approved."
        actions={<SessionActionLink to={`${base}/code`}>Open code and safe repair</SessionActionLink>}
      />
      <div className="grid gap-5 p-4 sm:p-6 xl:grid-cols-[minmax(0,1fr)_23rem]">
        <Panel title="Delivery plan" icon={GitPullRequest}>
          {p ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="min-w-0 break-words text-base font-semibold">{p.title}</h2>
                <Badge variant="outline">{p.risk_level} risk</Badge>
              </div>
              <p className="mt-2 text-sm leading-6 text-muted-foreground">
                {p.rationale}
              </p>
              <dl className="my-4 grid gap-x-4 rounded-md border border-border bg-background px-4 sm:grid-cols-3">
                <SessionFact name="Base branch" value={p.base_branch} />
                <SessionFact name="Proposal base revision" value={shortSha(p.base_sha)} mono />
                <SessionFact name="Proposed files" value={p.files.length} />
              </dl>
              <p className="text-xs leading-5 text-muted-foreground">Recorded proposal only. Active approval and remote revision must be checked before any approved action.</p>
              <div className="mt-4 space-y-3">
                {p.files.map((f) => (
                  <article
                    key={f.path}
                    className="rounded-lg border border-border p-3"
                  >
                    <details>
                      <summary className="cursor-pointer break-all rounded-sm font-mono text-sm focus-visible:ring-2 focus-visible:ring-ring">{f.path} <span className="font-sans text-xs text-muted-foreground">· {label(f.change_type)}</span></summary>
                      <pre className="mt-2 max-h-64 overflow-auto rounded bg-muted p-3 text-xs">{f.unified_diff}</pre>
                    </details>
                  </article>
                ))}
              </div>
              <section className="mt-5 rounded-lg border border-border bg-muted/25 p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-medium">Potential change impact</h3>
                    <p className="mt-1 max-w-2xl text-xs leading-5 text-muted-foreground">
                      Traverses the revision-bound engineering graph for this exact proposal. It identifies structural dependents, not proof that they will fail.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => impact.mutate()}
                    disabled={impact.isPending}
                    className="inline-flex items-center gap-2 rounded-md border border-cyan-500/40 bg-cyan-500/10 px-3 py-2 text-sm font-medium text-cyan-700 transition-colors hover:bg-cyan-500/20 disabled:cursor-not-allowed disabled:opacity-60 dark:text-cyan-200"
                  >
                    <GitBranch className={cn("size-4", impact.isPending && "animate-pulse")} />
                    {impact.isPending ? "Analyzing impact…" : "Analyze impact"}
                  </button>
                </div>
                {impact.data ? (
                  <div className="mt-4 border-t border-border pt-4">
                    <div className="flex flex-wrap gap-x-5 gap-y-2 text-xs text-muted-foreground">
                      <span>Plan SHA <code className="font-mono text-foreground">{shortSha(impact.data.plan_base_sha)}</code></span>
                      <span>Graph SHA <code className="font-mono text-foreground">{shortSha(impact.data.graph_commit_sha)}</code></span>
                      {impact.data.truncated ? <span className="text-amber-700 dark:text-amber-300">Results bounded</span> : null}
                    </div>
                    {impact.data.status === "available" ? (
                      <div className="mt-4 grid gap-4 lg:grid-cols-2">
                        <div>
                          <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Direct structural dependents</h4>
                          {renderTargets(impact.data.directly_affected, "No direct dependents were found within graph coverage.")}
                        </div>
                        <div>
                          <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Indirect dependents</h4>
                          {renderTargets(impact.data.indirectly_affected, "No indirect dependents were found within the traversal limit.")}
                        </div>
                        <div>
                          <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Related tests</h4>
                          {renderTargets(impact.data.related_tests, "No test nodes were reached from the changed files.")}
                        </div>
                        <div>
                          <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Related workflows and jobs</h4>
                          {renderTargets(impact.data.related_workflows, "No workflow or CI job nodes were reached from the changed files.")}
                        </div>
                      </div>
                    ) : null}
                    {impact.data.unmapped_paths.length ? (
                      <p className="mt-4 text-xs text-muted-foreground">Not mapped in this graph: {impact.data.unmapped_paths.join(", ")}</p>
                    ) : null}
                    {impact.data.limitations.length ? (
                      <ul className="mt-4 list-disc space-y-1 pl-5 text-xs leading-5 text-amber-700 dark:text-amber-300">
                        {impact.data.limitations.map((limitation) => <li key={limitation}>{limitation}</li>)}
                      </ul>
                    ) : null}
                  </div>
                ) : null}
              </section>
              <section className="mt-5 rounded-lg border border-border bg-muted/25 p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-medium">Historical regression prevention</h3>
                    <p className="mt-1 max-w-2xl text-xs leading-5 text-muted-foreground">
                      Finds repeated, supported CI incidents for the exact files in this proposal. It is advisory only: it cannot predict failure, create commands, or change approval requirements.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => prevention.mutate()}
                    disabled={prevention.isPending}
                    className="inline-flex items-center gap-2 rounded-md border border-violet-500/40 bg-violet-500/10 px-3 py-2 text-sm font-medium text-violet-700 transition-colors hover:bg-violet-500/20 disabled:cursor-not-allowed disabled:opacity-60 dark:text-violet-200"
                  >
                    <ShieldCheck className={cn("size-4", prevention.isPending && "animate-pulse")} />
                    {prevention.isPending ? "Checking history…" : "Check regression history"}
                  </button>
                </div>
                {prevention.data ? (
                  <div className="mt-4 border-t border-border pt-4">
                    <p className="text-xs text-muted-foreground">{prevention.data.threshold_description}</p>
                    {prevention.data.advisories.length ? (
                      <div className="mt-3 space-y-3">
                        {prevention.data.advisories.map((advisory) => (
                          <article key={`${advisory.path}-${advisory.failure_category}`} className="rounded-md border border-amber-500/30 bg-amber-500/5 p-3">
                            <div className="flex flex-wrap items-center gap-2">
                              <code className="text-xs font-medium text-foreground">{advisory.path}</code>
                              <Badge variant="outline" className="text-[10px]">{label(advisory.failure_category)}</Badge>
                              {advisory.promotion_state === "persisted_rule" ? (
                                <Badge variant="outline" className="text-[10px]">historical rule</Badge>
                              ) : null}
                              <span className="text-xs text-muted-foreground">{advisory.occurrence_count} independent run SHAs</span>
                            </div>
                            <p className="mt-2 text-xs leading-5 text-muted-foreground">{advisory.message}</p>
                            <p className="mt-1 text-xs leading-5 text-muted-foreground">{advisory.recommendation}</p>
                            {advisory.historical_incident_ids.length ? (
                              <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                                <span className="text-muted-foreground">Supporting incidents:</span>
                                {advisory.historical_incident_ids.map((incidentId) => (
                                  <Link
                                    key={incidentId}
                                    to={`/incidents/${encodeURIComponent(incidentId)}`}
                                    className="font-mono text-primary underline-offset-4 hover:underline"
                                  >
                                    {incidentId.slice(0, 12)}
                                  </Link>
                                ))}
                              </div>
                            ) : null}
                          </article>
                        ))}
                      </div>
                    ) : (
                      <p className="mt-3 text-xs leading-5 text-muted-foreground">
                        No historical pattern cleared the promotion threshold for these exact paths. This is not evidence that the change is safe.
                      </p>
                    )}
                    {prevention.data.limitations.length ? (
                      <ul className="mt-3 list-disc space-y-1 pl-5 text-xs leading-5 text-muted-foreground">
                        {prevention.data.limitations.map((limitation) => <li key={limitation}>{limitation}</li>)}
                      </ul>
                    ) : null}
                  </div>
                ) : null}
              </section>
              <section className="mt-5 rounded-lg border border-border bg-muted/25 p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-medium">Counterfactual verification record</h3>
                    <p className="mt-1 max-w-2xl text-xs leading-5 text-muted-foreground">
                      Binds an already-observed exact candidate verification to signed incident capsules. It does not dispatch a workflow, replay historical CI, or prove that the full pipeline would pass.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => counterfactual.mutate()}
                    disabled={counterfactual.isPending}
                    className="inline-flex items-center gap-2 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-sm font-medium text-emerald-700 transition-colors hover:bg-emerald-500/20 disabled:cursor-not-allowed disabled:opacity-60 dark:text-emerald-200"
                  >
                    <CheckCircle2 className={cn("size-4", counterfactual.isPending && "animate-pulse")} />
                    {counterfactual.isPending ? "Recording evidence…" : "Create verification record"}
                  </button>
                </div>
                {counterfactual.data ? (
                  <div className="mt-4 border-t border-border pt-4">
                    <div className="flex flex-wrap gap-x-5 gap-y-2 text-xs text-muted-foreground">
                      <span>Status <span className="font-medium text-foreground">{label(counterfactual.data.status)}</span></span>
                      <span>Capsules <span className="font-medium text-foreground">{counterfactual.data.matrix.length}</span></span>
                      <span className="font-mono">Receipt {counterfactual.data.ledgerReceiptId.slice(-12)}</span>
                    </div>
                    {counterfactual.data.verification.verificationRunId ? <p className="mt-3 text-xs text-muted-foreground">Observed verification {counterfactual.data.verification.verificationLevel ?? "candidate"} · {counterfactual.data.verification.workflowPath ?? "workflow path unavailable"}</p> : null}
                    <div className="mt-3 space-y-2">
                      {counterfactual.data.matrix.map((entry) => <div key={`${entry.incidentId}-${entry.capsuleManifestHash}`} className="rounded-md border border-border bg-background p-2.5 text-xs"><span className="font-mono text-foreground">{entry.incidentId.slice(-12)}</span><span className="px-2 text-muted-foreground">·</span>{label(entry.scope)}<span className="px-2 text-muted-foreground">·</span>{label(entry.patched)}</div>)}
                    </div>
                    {counterfactual.data.limitations.length ? <ul className="mt-3 list-disc space-y-1 pl-5 text-xs leading-5 text-muted-foreground">{counterfactual.data.limitations.map((limitation) => <li key={limitation}>{limitation}</li>)}</ul> : null}
                  </div>
                ) : null}
              </section>
            </>
          ) : (
            <SessionEmptyState title="No candidate change exists" detail="An investigation can recommend a remediation without creating an executable patch. Open the repository’s actual pipeline or use the code and safe-repair workspace to prepare a reviewable proposal." action={<><SessionActionLink to={`${base}/code`} primary>Open code and safe repair</SessionActionLink><SessionActionLink to={`${base}/pipelines`}>Review pipeline</SessionActionLink></>} />
          )}
        </Panel>
        <Panel title="Approval state" icon={ShieldCheck}>
          {s?.approvals?.length ? (
            <div className="space-y-3">
              {s.approvals.map((a) => (
                <div key={a.id} className="rounded-lg border border-border p-3">
                  <p className="font-medium">{a.summary}</p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Recorded status: {a.status ?? "unavailable"} · {a.riskLevel ?? a.risk}
                  </p>
                </div>
              ))}
            </div>
          ) : (
            <Empty>
              No approval record in this snapshot. A read-only CI investigation cannot authorize a mutation.
            </Empty>
          )}
        </Panel>
      </div>
    </>
  );
}
export function History({ data }: { data: SingleSessionResponse }) {
  const s = data.commandCenter;
  const base = `/session/${data.session.slugId}`;
  const [kind, setKind] = useState("all");
  const [runSearch, setRunSearch] = useState("");
  const history = useQuery({
    queryKey: ["session-run-history", data.session.slugId],
    queryFn: () => getSessionRunHistory(data.session.slugId),
    retry: false,
  });
  const runs = history.data?.runs ?? [];
  const filtered = runs.filter(run => (kind === "all" || run.kind === kind) && [run.title, run.run_id, String(run.ci_run_id ?? ""), run.status].some(value => value.toLowerCase().includes(runSearch.trim().toLowerCase())));
  return (
    <>
      <PageTitle
        title="History"
        description="Persisted run timeline and delivery outcomes. Replay is historical and never re-executes mutations."
        actions={
          <button
            type="button"
            onClick={() => void history.refetch()}
            disabled={history.isFetching}
            className="inline-flex items-center gap-2 rounded-md border border-border bg-background px-3 py-2 text-sm font-medium text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
          >
            <RefreshCw className={cn("size-3.5", history.isFetching && "animate-spin")} />
            {history.isFetching ? "Refreshing history…" : "Refresh history"}
          </button>
        }
      />
      <div className="grid gap-5 p-4 sm:p-6 lg:grid-cols-2">
        <Panel title="Replayable runs" icon={Clock3} className="lg:col-span-2">
          {history.isPending ? (
            <p className="text-sm text-muted-foreground">
              Loading historical runs…
            </p>
          ) : history.isError ? (
            <div role="alert" className="rounded-md border border-border bg-background p-4 text-sm text-muted-foreground">
              <p>Historical runs could not be loaded. Your current session data is still available.</p>
              <button
                type="button"
                onClick={() => void history.refetch()}
                className="mt-3 inline-flex items-center gap-2 rounded-md border border-border bg-background px-3 py-2 text-sm font-medium text-foreground transition-colors hover:bg-muted"
              >
                <RefreshCw className="size-3.5" /> Retry history
              </button>
            </div>
          ) : runs.length ? (
            <div className="rounded-md border border-border bg-background">
              <div className="grid gap-3 border-b border-border p-3 sm:grid-cols-[minmax(0,1fr)_12rem]">
                <label className="text-xs font-medium">Search recorded runs<input type="search" value={runSearch} onChange={e=>setRunSearch(e.target.value)} placeholder="Search title, ID or status…" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2.5 text-sm focus-visible:ring-2 focus-visible:ring-ring" /></label>
                <label className="text-xs font-medium">Run type<select value={kind} onChange={e=>setKind(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2.5 text-sm focus-visible:ring-2 focus-visible:ring-ring"><option value="all">All runs</option><option value="ci">CI</option><option value="delivery">Delivery</option><option value="investigation">Investigation</option></select></label>
              </div>
              <p role="status" className="border-b border-border px-3 py-2 text-xs text-muted-foreground">{filtered.length} of {runs.length} returned runs · up to {history.data?.limit ?? "the API limit"}</p>
              {filtered.length ? <ol className="divide-y divide-border">
              {filtered.map((run) => (
                <li
                  key={run.run_id}
                  className="flex flex-wrap items-center justify-between gap-3 p-3"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="break-words text-sm font-medium">
                        {run.title}
                      </p>
                      <Badge variant="outline">{label(run.kind)}</Badge>
                      {run.has_change_impact ? (
                        <Badge variant="outline" className="border-cyan-500/40 text-cyan-700 dark:text-cyan-200">
                          impact recorded
                        </Badge>
                      ) : null}
                      <Badge
                        variant={
                          run.status === "failed" ? "destructive" : "secondary"
                        }
                      >
                        {label(run.status)}
                      </Badge>
                    </div>
                    <p className="mt-1 break-words text-xs text-muted-foreground">
                      {formatHistoricalTimestamp(run.created_at)}
                      {` · ${run.evidence_count} evidence item${run.evidence_count === 1 ? "" : "s"}`}
                      {run.ci_run_id ? ` · CI run #${run.ci_run_id}` : ""}
                      {!run.has_trace ? " · snapshot replay" : ""}
                    </p>
                  </div>
                  <Link
                    className="shrink-0 text-sm text-primary hover:underline"
                    to={`/dev/runs/${run.run_id}`}
                  >
                    Open replay
                  </Link>
                </li>
              ))}
            </ol> : <p className="px-4 py-5 text-sm text-muted-foreground">No runs match the selected filters.</p>}
            </div>
          ) : (
            <SessionEmptyState title="No replayable runs have been persisted" detail="Indexing a repository does not create an investigation or a delivery record. A stored run appears here once the session has recorded one." action={<><SessionActionLink to={`${base}/pipelines`} primary>Inspect repository pipelines</SessionActionLink><SessionActionLink to={`${base}/assistant`}>Open investigation assistant</SessionActionLink></>} />
          )}
        </Panel>
        <Panel title="Run timeline" icon={Clock3}>
          {s?.timeline?.length ? (
            <ol className="space-y-3 border-l border-border pl-4">
              {s.timeline.map((t) => (
                <li key={t.id}>
                  <p className="break-words text-sm font-medium">{t.label ?? t.name}{t.status ? <Badge variant="outline" className="ml-2">{label(t.status)}</Badge> : null}</p>
                  {t.detail ? (
                    <p className="break-words text-xs text-muted-foreground">{t.detail}</p>
                  ) : null}
                </li>
              ))}
            </ol>
          ) : (
            <Empty>No persisted run timeline yet.</Empty>
          )}
        </Panel>
        <Panel title="Delivery outcome" icon={GitCommitHorizontal}>
          {s?.deliveryResult ? (
            <div className="space-y-2 text-sm">
              <p>Status: {s.deliveryResult.status}</p>
              {s.deliveryResult.commit_sha ? (
                <p className="font-mono">{s.deliveryResult.commit_sha}</p>
              ) : null}
              {s.deliveryResult.pull_request_url ? (
                <a
                  className="text-primary hover:underline"
                  href={s.deliveryResult.pull_request_url}
                >
                  Open draft pull request
                </a>
              ) : null}
            </div>
          ) : (
            <Empty>No delivery has been executed for this session.</Empty>
          )}
        </Panel>
      </div>
    </>
  );
}
function SessionPage() {
  const { slugid, section: rawSection } = useParams();
  const section: Section = sections.includes(rawSection as Section)
    ? (rawSection as Section)
    : "overview";
  const {
    data,
    isPending,
    isError,
    refetch,
    isFetching,
  } = useQuery({
    queryKey: ["session", slugid],
    queryFn: () => getSessionBySlug(slugid ?? ""),
    enabled: Boolean(slugid),
    retry: false,
  });
  if (isPending)
    return (
      <div className="p-6 text-sm text-muted-foreground">
        Loading session workspace…
      </div>
    );
  if (isError) {
    return (
      <main className="mx-auto flex min-h-[50dvh] w-full max-w-xl flex-col justify-center gap-4 px-6">
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-5">
          <h1 className="text-base font-semibold">Session data is temporarily unavailable</h1>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">
            The selected session was not loaded, so Base64 cannot safely show stale repository, approval, or delivery information.
            Verify that the API and Atlas are available, then retry.
          </p>
          <button
            type="button"
            onClick={() => void refetch()}
            disabled={isFetching}
            className="mt-4 inline-flex items-center gap-2 rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground disabled:opacity-60"
          >
            <RefreshCw className={cn("size-4", isFetching && "animate-spin")} />
            {isFetching ? "Retrying…" : "Retry session"}
          </button>
        </div>
      </main>
    );
  }
  if (!data) return <div className="p-6">Session not found.</div>;
  const props = { data };
  return (
    <main className="flex h-full min-h-0 w-full flex-col overflow-hidden">
      <ContextBar data={data} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        {section === "overview" ? (
          <Overview {...props} />
        ) : section === "assistant" ? (
          <div className="h-full min-h-[calc(100dvh-7rem)]">
            <ChatInterface
              workspaceMode
              key={data.session.slugId}
              initialMessages={data.messages}
              sessionTitle={data.session.title ?? "Untitled Session"}
              slugId={data.session.slugId}
              repoUrl={data.session.repoUrl ?? ""}
              defaultBranch={data.session.defaultBranch ?? "main"}
              branchName={data.session.branchName}
              initialCommandCenter={data.commandCenter}
              initialIndexStatus={data.session.indexStatus}
              initialIndexError={data.session.indexError}
              initialIndexTruncated={data.session.indexTruncated}
            />
          </div>
        ) : section === "pipelines" ? (
          <Pipelines {...props} />
        ) : section === "investigation" ? (
          <Investigation key={data.session.slugId} {...props} />
        ) : section === "knowledge" ? (
          <Knowledge key={data.session.slugId} {...props} slugId={data.session.slugId} />
        ) : section === "code" ? (
          <Code {...props} />
        ) : section === "changes" ? (
          <Changes key={data.session.slugId} {...props} />
        ) : (
          <History key={data.session.slugId} {...props} />
        )}
      </div>
    </main>
  );
}

// Kept temporarily for backwards-compatible deep links while the active Code
// route uses IDEWorkspace below.
void ReadOnlyCodeLegacy;

function ReadOnlyCode({ data }: { data: SingleSessionResponse }) {
  const slugId = data.session.slugId;
  const queryClient = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [commitMessage, setCommitMessage] = useState("");
  const [focusedCiRun, setFocusedCiRun] = useState<number | null>(null);
  const ciProposalRequestId = useRef<string | null>(null);
  // Navigation state is intentionally consumed once. In React development
  // mode an effect may be replayed; without this guard that can submit two
  // identical SSE repairs and make the second request correctly receive 409.
  const handledCiProposalNavigation = useRef<string | null>(null);
  const handledSourceLink = useRef<string | null>(null);
  const ci = data.commandCenter?.ci;
  const deliveryPlan = data.commandCenter?.deliveryPlan;
  // A repair can only use excerpts from the currently selected Actions run.
  // Historical CI logs remain useful context, but cannot authorize a new
  // remediation for a different failure.
  const activeCiLogEvidence = (data.commandCenter?.evidence ?? []).filter(
    (item) =>
      item.sourceType === "ci_log" &&
      item.metadata?.workflow_run_id === ci?.run_id,
  );
  const pendingApproval = data.commandCenter?.approvals?.find(
    (approval) =>
      approval.status === "pending" &&
      approval.deliveryPlanId === deliveryPlan?.id &&
      approval.action_type !== "dispatch_candidate_verification",
  );
  const candidateVerificationPendingApproval = data.commandCenter?.approvals?.find(
    (approval) =>
      approval.status === "pending" &&
      approval.deliveryPlanId === deliveryPlan?.id &&
      approval.action_type === "dispatch_candidate_verification",
  );
  const candidateVerificationSettings = useQuery({
    queryKey: ["candidate-verification-settings", slugId],
    queryFn: () => getCandidateVerificationSettings(slugId),
    staleTime: 20_000,
  });
  const candidateVerificationEnabled = Boolean(candidateVerificationSettings.data?.enabled);
  const candidateVerificationRun = useQuery({
    queryKey: ["candidate-verification-run", slugId],
    queryFn: () => getLatestCandidateVerificationRun(slugId),
    // A past run remains auditable even if the repository later opts out.
    enabled: Boolean(deliveryPlan),
    staleTime: 15_000,
  });
  const {
    data: tree,
    isPending: treePending,
    error: treeError,
  } = useQuery({
    queryKey: ["session-code-tree", slugId],
    queryFn: () => getSessionCodeFiles(slugId),
    retry: false,
  });
  const {
    data: file,
    isPending: filePending,
    error: fileError,
  } = useQuery({
    queryKey: ["session-code-file", slugId, selectedPath],
    queryFn: () => getSessionCodeFile(slugId, selectedPath ?? ""),
    enabled: Boolean(selectedPath),
    retry: false,
  });
  const ciRepairBlockedReason = !ci
    ? undefined
    : ci.applicability === "historical_fixed"
      ? "The failure condition is already absent on the current branch."
      : ci.incomplete
        ? (ci.limitations[0] ?? "GitHub Actions evidence is incomplete.")
        : activeCiLogEvidence.length === 0
          ? "No bounded failure excerpt is available for this Actions run."
          : !file || !ci.relevant_paths?.includes(file.path)
            ? "Select a file linked to the CI evidence before generating a repair."
            : undefined;
  const { data: commitData, isPending: commitsPending } = useQuery({
    queryKey: ["session-code-commits", slugId],
    queryFn: () => getSessionRecentCommits(slugId),
    retry: false,
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
  });
  // Opening Code should present source immediately. A file picker remains
  // available, but requiring an extra click made a working editor look empty.
  useEffect(() => {
    // General code browsing can open the first source. A CI investigation may
    // not: it must wait for a concrete evidence-backed path rather than show
    // an arbitrary OpenAPI or metadata file as though it caused the failure.
    if (ci || deliveryPlan || !tree?.files.length) return;
    const requested = new URLSearchParams(location.search).get("path");
    if (requested && handledSourceLink.current !== location.key) {
      handledSourceLink.current = location.key;
      const exact = tree.files.find(item => item.path === requested);
      if (exact) {setSelectedPath(exact.path);return;}
      setSelectedPath(null);
      return;
    }
    if (!selectedPath && !requested) setSelectedPath(tree.files[0].path);
  }, [ci, deliveryPlan, selectedPath, tree?.files, location.search, location.key]);
  useEffect(() => {
    if (!ci || !tree?.files.length || focusedCiRun === ci.run_id) return;
    const relevant = (ci.relevant_paths ?? []).find((path) =>
      tree.files.some((fileItem) => fileItem.path === path),
    );
    if (relevant) setSelectedPath(relevant);
    else setSelectedPath(null);
    setFocusedCiRun(ci.run_id);
  }, [ci, focusedCiRun, tree?.files]);
  useEffect(() => {
    // A generated plan is the authoritative file target for the review split.
    // Its selected source must never remain on a previously opened unrelated file.
    const plannedPath = deliveryPlan?.files[0]?.path;
    const workspacePath = plannedPath
      ? tree?.files.find((item) => pathsReferToSameFile(item.path, plannedPath))
          ?.path
      : undefined;
    if (workspacePath && selectedPath !== workspacePath) {
      setSelectedPath(workspacePath);
    }
  }, [deliveryPlan, selectedPath, tree?.files]);
  useEffect(() => {
    if (file) {
      setDraft(file.content);
      setCommitMessage(`Update ${file.path}`);
    }
  }, [file]);
  useEffect(() => {
    if (deliveryPlan) setCommitMessage(deliveryPlan.title);
  }, [deliveryPlan]);
  const propose = useMutation({
    mutationFn: () => {
      if (!file) throw new Error("Select a file before creating a proposal.");
      return proposeSessionCodeEdit(slugId, {
        path: file.path,
        expectedOriginalHash: file.contentHash,
        proposedContent: draft,
        commitMessage: commitMessage.trim() || undefined,
      });
    },
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ["session", slugId] });
      toast.success(
        `Exact change is ready for approval (${result.approval.riskLevel} risk).`,
      );
    },
    onError: (error) =>
      toast.error(
        error instanceof Error
          ? error.message
          : "Unable to create a reviewable proposal.",
      ),
  });
  const proposeCiFix = useMutation({
    mutationFn: async () => {
      let deliveryPlanGenerated = false;
      let noPlanMessage = "";
      const requestId = (ciProposalRequestId.current ??=
        globalThis.crypto?.randomUUID?.() ??
        `ci-proposal-${Date.now()}-${Math.random().toString(36).slice(2)}`);
      // Collect CI log excerpts from retained evidence.
      const ciLog = activeCiLogEvidence
        .map((item) => item.excerpt)
        .join("\n\n")
        .slice(0, 100_000);
      if (!ciLog)
        throw new Error(
          "No CI failure evidence is retained for this session. Use Pipelines → Analyze latest failed CI to collect evidence first, then return here.",
        );
      // Use the currently selected file as a hint if it is a known CI-relevant
      // path. Otherwise let the backend pick the best target from evidence.
      const targetPath =
        file && ci?.relevant_paths?.includes(file.path) ? file.path : undefined;
      await streamDiagnostic(
        {
          sessionSlugId: slugId,
          failedLog: ciLog,
          gitDiff: "",
          filePath: targetPath,
          originalContent: targetPath && file ? file.content : undefined,
          generateFix: true,
          clientRequestId: requestId,
        },
        (event, eventData) => {
          if (event === "code_fix") {
            if (typeof eventData.delivery_plan_id === "string") {
              deliveryPlanGenerated = true;
            } else if (typeof eventData.message === "string") {
              noPlanMessage = eventData.message;
            }
            return;
          }
          if (event === "error") {
            const msg = String(eventData.message ?? "");
            const normalized = msg.toLowerCase();
            // Do not call a configured key missing because an unrelated
            // provider, quota, network, or structured-output failure happened.
            if (
              normalized.includes("requires a configured model") ||
              normalized.includes("model is not configured")
            ) {
              throw new Error(
                "The AI model is not configured. Ask your workspace administrator to set OPENAI_API_KEY on the backend, then retry.",
              );
            }
            throw new Error(
              msg ||
                "The Safe Repair request could not be completed. Retry once, then check the backend logs if it persists.",
            );
          }
        },
      );
      if (!deliveryPlanGenerated) {
        throw new Error(
          noPlanMessage ||
            "No validated exact repair was produced. The evidence may be insufficient, the candidate was unsafe, or the model provider was temporarily unavailable.",
        );
      }
    },
    onSuccess: () => {
      ciProposalRequestId.current = null;
      void queryClient.invalidateQueries({ queryKey: ["session", slugId] });
      toast.success(
        "CI remediation proposal ready. Review the exact diff and apply changes.",
      );
    },
    onError: (error) => {
      // The server correctly treats one client request ID as idempotent. A
      // failed stream must therefore release the browser-held ID so an
      // intentional retry is a fresh request rather than a confusing 409.
      ciProposalRequestId.current = null;
      // A first request can have completed while its SSE response was lost.
      // Refreshing the persisted session lets the exact DeliveryPlan win over
      // an error toast from a duplicate browser submission.
      void queryClient.invalidateQueries({ queryKey: ["session", slugId] });
      toast.error(
        error instanceof Error
          ? error.message
          : "Unable to create a CI remediation proposal.",
      );
    },
  });
  const deliver = useMutation({
    mutationFn: async () => {
      if (!pendingApproval)
        throw new Error("No exact pending approval is available.");
      if (
        deliveryPlan &&
        commitMessage.trim() &&
        commitMessage.trim() !== deliveryPlan.title
      ) {
        await updateSessionDeliveryCommitMessage(
          slugId,
          deliveryPlan.id,
          commitMessage.trim(),
        );
        return { approvalUpdated: true };
      }
      return decideSessionApproval(slugId, pendingApproval.id, {
        decision: "approve",
        note: "Approved from the Code workspace",
      });
    },
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ["session", slugId] });
      void queryClient.invalidateQueries({
        queryKey: ["session-code-commits", slugId],
      });
      if ("approvalUpdated" in result && result.approvalUpdated) {
        toast.success(
          "Commit message updated. Review the replacement approval, then apply and push the exact plan.",
        );
      } else {
        toast.success(
          "Approved delivery completed. GitHub Actions will report the new commit status when the run finishes.",
        );
      }
    },
    onError: (error) =>
      toast.error(
        error instanceof Error
          ? error.message
          : "Approved delivery could not be completed.",
      ),
  });
  const requestPushApproval = useMutation({
    mutationFn: async () => {
      if (!deliveryPlan)
        throw new Error("No exact delivery plan is available.");
      // A commit title is bound into the approval. Changing it first creates
      // a replacement approval and never changes the repository.
      if (
        commitMessage.trim() &&
        commitMessage.trim() !== deliveryPlan.title
      ) {
        return updateSessionDeliveryCommitMessage(
          slugId,
          deliveryPlan.id,
          commitMessage.trim(),
        );
      }
      return requestSessionDeliveryApproval(slugId, deliveryPlan.id);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["session", slugId] });
      toast.success(
        "Exact push approval is ready. Review it, then approve and push the change.",
      );
    },
    onError: (error) =>
      toast.error(
        error instanceof Error
          ? error.message
          : "Unable to prepare the exact push approval.",
      ),
  });
  const requestCandidateVerification = useMutation({
    mutationFn: async () => {
      if (!deliveryPlan) throw new Error("No exact delivery plan is available.");
      return requestSessionCandidateVerificationApproval(slugId, deliveryPlan.id);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["session", slugId] });
      toast.success("Candidate verification approval is ready. It is separate from delivery approval.");
    },
    onError: (error) => toast.error(
      error instanceof Error ? error.message : "Unable to prepare candidate verification approval.",
    ),
  });
  const dispatchCandidateVerification = useMutation({
    mutationFn: async () => {
      if (!candidateVerificationPendingApproval) {
        throw new Error("No candidate verification approval is available.");
      }
      return decideSessionApproval(slugId, candidateVerificationPendingApproval.id, {
        decision: "approve",
        note: "Approved candidate verification from the Code workspace",
      });
    },
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ["session", slugId] });
      const execution = result.result as { status?: string; verificationRunId?: string } | undefined;
      toast.success(
        execution?.status === "dispatched"
          ? `Candidate verification dispatched${execution.verificationRunId ? ` (${execution.verificationRunId})` : ""}. This is not proof that full CI passed.`
          : "Candidate verification was not dispatched. Review the safe status in the session timeline.",
      );
    },
    onError: (error) => toast.error(
      error instanceof Error ? error.message : "Candidate verification could not be dispatched.",
    ),
  });
  const refreshCandidateVerification = useMutation({
    mutationFn: async () => {
      const verificationRunId = candidateVerificationRun.data?.verificationRunId;
      if (!verificationRunId) throw new Error("No candidate verification run is available yet.");
      return refreshCandidateVerificationRun(verificationRunId);
    },
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ["candidate-verification-run", slugId] });
      toast.success(`Candidate verification: ${result.status.replaceAll("_", " ")}.`);
    },
    onError: (error) => toast.error(
      error instanceof Error ? error.message : "Candidate verification status could not be refreshed.",
    ),
  });
  const startCiRepair = useMutation({
    mutationFn: () => refreshLatestSessionCi(slugId),
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: ["session", slugId] });
      if (result.status !== "found") {
        toast.success("No failed GitHub Actions runs found.");
        return;
      }
      // Route state, rather than a chat prompt, starts the focused repair
      // once the freshly persisted CI evidence has reached the Code view.
      navigate(location.pathname, {
        replace: true,
        state: { generateCiProposal: true },
      });
      toast.success(
        "CI evidence collected. Building the smallest safe repair.",
      );
    },
    onError: (error) =>
      toast.error(
        error instanceof Error
          ? error.message
          : "Unable to inspect GitHub Actions.",
      ),
  });
  useEffect(() => {
    const state = location.state as {
      generateCiProposal?: boolean;
      startCiRepair?: boolean;
    } | null;
    if (state?.startCiRepair && !startCiRepair.isPending) {
      navigate(location.pathname, { replace: true, state: null });
      startCiRepair.mutate();
      return;
    }
    if (
      !state?.generateCiProposal ||
      !ci ||
      deliveryPlan ||
      proposeCiFix.isPending
    )
      return;
    const navigationKey = `${ci.run_id}:${location.key}`;
    if (handledCiProposalNavigation.current === navigationKey) return;
    handledCiProposalNavigation.current = navigationKey;
    navigate(location.pathname, { replace: true, state: null });
    proposeCiFix.mutate();
  }, [
    ci,
    deliveryPlan,
    location.key,
    location.pathname,
    location.state,
    navigate,
    proposeCiFix,
    startCiRepair,
  ]);
  const files = tree?.files ?? [];
  const requestedPath = new URLSearchParams(location.search).get("path");
  const requestedPathUnavailable = !ci && !deliveryPlan && Boolean(requestedPath) && Boolean(tree) && !files.some(item => item.path === requestedPath);
  const changed = Boolean(file && draft !== file.content);
  const retryWorkspace = () => {
    void queryClient.invalidateQueries({
      queryKey: ["session-code-tree", slugId],
    });
    void queryClient.invalidateQueries({
      queryKey: ["session-dependency-graph", slugId],
    });
  };
  if (treePending) return <div className="mx-3 my-5 space-y-3 rounded-lg border border-border bg-card p-5 sm:mx-6" role="status" aria-busy="true">
    <h2 className="text-base font-semibold">Preparing repository workspace</h2>
    <p className="text-sm text-muted-foreground">Checking the selected repository checkout and loading its source files. No changes are being made.</p>
    <div className="grid gap-3 sm:grid-cols-[12rem_minmax(0,1fr)]" aria-hidden="true"><div className="space-y-2 rounded-md border border-border p-3">{[1,2,3,4].map(i=><div key={i} className="h-3 rounded bg-muted motion-safe:animate-pulse"/>)}</div><div className="h-28 rounded-md border border-border bg-muted/30 motion-safe:animate-pulse"/></div>
  </div>;
  if (!treePending && !treeError)
    return (
      <div className="min-w-0 px-3 py-5 sm:px-6">
        {requestedPathUnavailable && <p role="status" className="mb-3 rounded-md border border-border p-3 text-sm">The requested indexed path is unavailable in this code snapshot. Select an available file to continue.</p>}
        <IDEWorkspace
          data={data}
          files={files}
          selectedPath={selectedPath}
          onSelectPath={setSelectedPath}
          file={file}
          filePending={Boolean(selectedPath) && filePending}
          fileError={fileError}
          draft={draft}
          onDraftChange={setDraft}
          commitMessage={commitMessage}
          onCommitMessageChange={setCommitMessage}
          changed={changed}
          onPropose={() => propose.mutate()}
          proposalPending={propose.isPending}
          commits={commitData?.commits ?? []}
          commitsPending={commitsPending}
          ci={ci}
          onStartCiRepair={() => startCiRepair.mutate()}
          ciRefreshPending={startCiRepair.isPending}
          onGenerateCiProposal={() => proposeCiFix.mutate()}
          ciProposalPending={proposeCiFix.isPending}
          ciProposalAvailable={Boolean(
            file &&
            ci?.relevant_paths?.includes(file.path) &&
            ci.applicability !== "historical_fixed" &&
            !ci.incomplete &&
            activeCiLogEvidence.length > 0,
          )}
          ciRepairBlockedReason={ciRepairBlockedReason}
          deliveryPlan={deliveryPlan}
          pendingApproval={pendingApproval}
          candidateVerificationEnabled={candidateVerificationEnabled}
          candidateVerificationPendingApproval={candidateVerificationPendingApproval}
          candidateVerificationRun={candidateVerificationRun.data}
          onDeliver={() => deliver.mutate()}
          deliveryPending={deliver.isPending}
          onRequestDeliveryApproval={() => requestPushApproval.mutate()}
          requestApprovalPending={requestPushApproval.isPending}
          onRequestCandidateVerification={() => requestCandidateVerification.mutate()}
          candidateVerificationRequestPending={requestCandidateVerification.isPending}
          onDispatchCandidateVerification={() => dispatchCandidateVerification.mutate()}
          candidateVerificationDispatchPending={dispatchCandidateVerification.isPending}
          onRefreshCandidateVerification={() => refreshCandidateVerification.mutate()}
          candidateVerificationRefreshPending={refreshCandidateVerification.isPending}
        />
      </div>
    );
  if (treeError) {
    const detail =
      treeError instanceof Error
        ? treeError.message
        : "Repository workspace is unavailable.";
    return (
      <>
        <PageTitle
          title="Code"
          description="Repository access is required before files can be edited or mapped."
        />
        <div className="p-6">
          <Panel title="Repository workspace unavailable" icon={AlertTriangle}>
            <p className="text-sm leading-6 text-muted-foreground">{detail}</p>
            <p className="mt-2 text-sm leading-6 text-muted-foreground">
              The local checkout could not be verified. Existing repository evidence may be historical. If GitHub denies access, review the connected account; do not assume remote HEAD is current.
            </p>
            <button
              type="button"
              onClick={retryWorkspace}
              className="mt-4 rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground"
            >
              Retry repository access
            </button>
          </Panel>
        </div>
      </>
    );
  }
  return (
    <>
      <PageTitle
        title="Code"
        description="Browse redacted repository files, draft a focused change, then create an exact diff for validation and approval. Browser edits never write directly to GitHub."
      />
      <div className="grid gap-4 p-6 lg:grid-cols-[16rem_minmax(0,1fr)]">
        <Panel title="Repository files" icon={Code2}>
          {treePending ? (
            <p className="text-sm text-muted-foreground">
              Preparing repository workspace…
            </p>
          ) : treeError ? (
            <Empty>
              Repository files are unavailable. Reconnect GitHub or reopen this
              repository session.
            </Empty>
          ) : files.length ? (
            <div className="max-h-[38rem] space-y-1 overflow-auto">
              {files.map((item) => (
                <button
                  type="button"
                  key={item.path}
                  onClick={() => setSelectedPath(item.path)}
                  className={cn(
                    "block w-full truncate rounded px-2 py-1.5 text-left font-mono text-xs hover:bg-muted",
                    selectedPath === item.path && "bg-muted text-foreground",
                  )}
                  title={item.path}
                >
                  {item.path}
                </button>
              ))}
            </div>
          ) : (
            <Empty>No supported source files were found.</Empty>
          )}
        </Panel>
        <Panel title="Reviewable code draft" icon={FileCode2}>
          {filePending ? (
            <p className="text-sm text-muted-foreground">
              Loading redacted file content…
            </p>
          ) : fileError ? (
            <Empty>The selected file could not be read safely.</Empty>
          ) : file ? (
            <div className="space-y-3">
              <div className="flex flex-wrap justify-between gap-2 text-xs">
                <p className="font-mono">{file.path}</p>
                <span className="text-muted-foreground">
                  SHA {shortSha(file.headSha)}
                  {file.truncated ? " · truncated" : ""}
                </span>
              </div>
              <Textarea
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                disabled={file.truncated}
                className="min-h-[30rem] resize-y font-mono text-xs leading-6"
                aria-label="Editable code draft"
              />
              <label className="block text-sm font-medium">
                Commit message
                <input
                  value={commitMessage}
                  onChange={(event) => setCommitMessage(event.target.value)}
                  maxLength={120}
                  className="mt-1 h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                  placeholder={`Update ${file.path}`}
                />
              </label>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => propose.mutate()}
                  disabled={!changed || propose.isPending || file.truncated}
                  className="rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground disabled:opacity-60"
                >
                  {propose.isPending
                    ? "Validating draft…"
                    : "Create reviewable change"}
                </button>
                {changed ? (
                  <p className="text-xs text-muted-foreground">
                    This creates an exact diff, runs eligible validation,
                    classifies risk, and requests approval. It does not push
                    yet.
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    Edit the file to enable a reviewable change.
                  </p>
                )}
              </div>
              {file.truncated ? (
                <Empty>
                  This file is too large for safe browser editing. Use the
                  assistant to investigate it.
                </Empty>
              ) : null}
            </div>
          ) : (
            <Empty>Select a file to inspect and draft a change.</Empty>
          )}
        </Panel>
      </div>
    </>
  );
}

type DependencyGraphData = {
  nodes: string[];
  edges: Array<{ from: string; to: string }>;
  mermaid: string;
  truncated: boolean;
};

function DependencyGraphExplorer({
  graph,
  focusedPath,
  onFocus,
}: {
  graph: DependencyGraphData;
  focusedPath: string | null;
  onFocus: (path: string) => void;
}) {
  const groups = useMemo(
    () =>
      graph.nodes.reduce<Record<string, string[]>>((result, path) => {
        const group = path.includes("/") ? path.split("/")[0] : "root";
        (result[group] ??= []).push(path);
        return result;
      }, {}),
    [graph.nodes],
  );
  const active =
    focusedPath && graph.nodes.includes(focusedPath)
      ? focusedPath
      : graph.nodes[0];
  const related = graph.edges.filter(
    (edge) => edge.from === active || edge.to === active,
  );
  const outward = related
    .filter((edge) => edge.from === active)
    .map((edge) => edge.to);
  const inbound = related
    .filter((edge) => edge.to === active)
    .map((edge) => edge.from);
  const initials = (path: string) =>
    path.split("/").at(-1)?.slice(0, 2).toUpperCase() ?? "??";
  return (
    <section className="px-6 pb-6">
      <section className="dark overflow-hidden rounded-2xl border border-cyan-400/20 bg-[#0c1222] shadow-[0_24px_80px_-45px_rgba(6,182,212,0.65)]">
        <header className="flex flex-wrap items-start justify-between gap-4 border-b border-cyan-300/10 bg-gradient-to-r from-cyan-500/10 via-blue-500/5 to-transparent px-5 py-4">
          <div>
            <div className="flex items-center gap-2">
              <GitBranch className="size-4 text-cyan-300" />
              <h2 className="text-sm font-semibold text-slate-100">
                Repository dependency map
              </h2>
            </div>
            <p className="mt-1 text-sm text-slate-400">
              Browse file relationships without executing repository code.
            </p>
          </div>
          <div className="flex gap-2">
            <Badge
              variant="outline"
              className="border-cyan-300/25 bg-cyan-300/5 text-cyan-100"
            >
              {graph.nodes.length} files
            </Badge>
            <Badge
              variant="outline"
              className="border-violet-300/25 bg-violet-300/5 text-violet-100"
            >
              {graph.edges.length} imports
            </Badge>
          </div>
        </header>
        <div className="grid gap-4 p-5 xl:grid-cols-[minmax(16rem,0.9fr)_minmax(18rem,1.1fr)]">
          <div className="rounded-xl border border-white/10 bg-[#101827] p-3">
            <p className="mb-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-500">
              File groups
            </p>
            <div className="space-y-3">
              {Object.entries(groups)
                .sort(([left], [right]) => left.localeCompare(right))
                .map(([group, paths], index) => (
                  <div
                    key={group}
                    className="rounded-lg border border-white/8 bg-white/[0.025] p-2"
                  >
                    <div className="mb-2 flex items-center justify-between text-xs">
                      <span className="font-medium text-slate-200">
                        {group}
                      </span>
                      <span className="text-slate-500">{paths.length}</span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {paths.slice(0, 16).map((path) => (
                        <button
                          type="button"
                          key={path}
                          onClick={() => onFocus(path)}
                          className={cn(
                            "rounded-md border px-2 py-1 font-mono text-[10px] transition",
                            active === path
                              ? "border-cyan-300/70 bg-cyan-300/15 text-cyan-100 shadow-[0_0_16px_rgba(34,211,238,0.18)]"
                              : index % 2
                                ? "border-violet-300/15 bg-violet-300/5 text-violet-100 hover:border-violet-300/40"
                                : "border-blue-300/15 bg-blue-300/5 text-blue-100 hover:border-blue-300/40",
                          )}
                        >
                          {path.split("/").at(-1)}
                        </button>
                      ))}
                      {paths.length > 16 ? (
                        <span className="px-1 py-1 text-[10px] text-slate-500">
                          +{paths.length - 16} more
                        </span>
                      ) : null}
                    </div>
                  </div>
                ))}
            </div>
          </div>
          <div className="relative overflow-hidden rounded-xl border border-cyan-300/15 bg-[radial-gradient(circle_at_center,rgba(8,145,178,0.15),transparent_55%)] p-4">
            <div className="absolute inset-0 opacity-30 [background-size:28px_28px] [background-image:linear-gradient(rgba(148,163,184,.1)_1px,transparent_1px),linear-gradient(90deg,rgba(148,163,184,.1)_1px,transparent_1px)]" />
            <div className="relative">
              <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-500">
                Dependency spotlight
              </p>
              {active ? (
                <>
                  <div className="my-5 flex items-center justify-center">
                    <div className="max-w-xs rounded-xl border border-cyan-300/50 bg-[#10243b] px-5 py-4 text-center shadow-[0_0_38px_rgba(34,211,238,0.2)]">
                      <span className="mx-auto mb-2 flex size-8 items-center justify-center rounded-lg bg-cyan-300/15 font-mono text-xs text-cyan-100">
                        {initials(active)}
                      </span>
                      <p className="break-all font-mono text-xs text-slate-100">
                        {active}
                      </p>
                      <p className="mt-1 text-[11px] text-cyan-200">
                        {related.length} local relationship
                        {related.length === 1 ? "" : "s"}
                      </p>
                    </div>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="rounded-lg border border-violet-300/15 bg-violet-300/5 p-3">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-violet-200">
                        Imports
                      </p>
                      {outward.length ? (
                        <div className="mt-2 space-y-1.5">
                          {outward.map((path) => (
                            <button
                              type="button"
                              key={path}
                              onClick={() => onFocus(path)}
                              className="block w-full truncate rounded bg-black/20 px-2 py-1 text-left font-mono text-[11px] text-slate-200 hover:bg-violet-300/15"
                            >
                              → {path}
                            </button>
                          ))}
                        </div>
                      ) : (
                        <p className="mt-2 text-xs text-slate-500">
                          No local imports detected.
                        </p>
                      )}
                    </div>
                    <div className="rounded-lg border border-blue-300/15 bg-blue-300/5 p-3">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-blue-200">
                        Imported by
                      </p>
                      {inbound.length ? (
                        <div className="mt-2 space-y-1.5">
                          {inbound.map((path) => (
                            <button
                              type="button"
                              key={path}
                              onClick={() => onFocus(path)}
                              className="block w-full truncate rounded bg-black/20 px-2 py-1 text-left font-mono text-[11px] text-slate-200 hover:bg-blue-300/15"
                            >
                              ← {path}
                            </button>
                          ))}
                        </div>
                      ) : (
                        <p className="mt-2 text-xs text-slate-500">
                          No local dependents detected.
                        </p>
                      )}
                    </div>
                  </div>
                </>
              ) : (
                <p className="mt-5 text-sm text-slate-400">
                  No supported source files were found.
                </p>
              )}
            </div>
          </div>
        </div>
        {graph.edges.length ? (
          <details className="border-t border-white/10 bg-black/10 px-5 py-3">
            <summary className="flex cursor-pointer list-none items-center gap-2 text-sm text-slate-300">
              <ChevronDown className="size-4 text-cyan-300" />
              View full graph source (Mermaid text){" "}
              <span className="text-xs text-slate-500">
                (the interactive explorer above remains available)
              </span>
            </summary>
            <div className="mt-4 max-h-[34rem] overflow-auto rounded-xl border border-white/10 bg-[#0b1020] p-4">
              <GraphSourceText source={graph.mermaid} />
            </div>
          </details>
        ) : null}
        <footer className="flex flex-wrap justify-between gap-2 border-t border-white/10 px-5 py-3 text-xs text-slate-500">
          <span>
            Static import analysis only; package scripts and source code are
            never executed.
          </span>
          <span>
            {graph.truncated
              ? "Graph edges capped for readability"
              : "Complete within configured display bounds"}
          </span>
        </footer>
      </section>
    </section>
  );
}

function DependencyGraph({ slugId }: { slugId: string }) {
  const [focusedPath, setFocusedPath] = useState<string | null>(null);
  const intelligence = useQuery({
    queryKey: ["session-engineering-graph-status", slugId],
    queryFn: () => getSessionEngineeringGraphStatus(slugId),
    retry: false,
  });
  const {
    data: queryData,
    isPending,
    error,
  } = useQuery({
    queryKey: ["session-dependency-graph", slugId],
    queryFn: () => getSessionDependencyGraph(slugId),
    retry: false,
  });
  const snapshotMetadata = (
    <section className="px-6 pb-3 pt-1">
      <Panel title="Engineering graph snapshot" icon={GitBranch}>
        <GraphSnapshotEvidence
          state={intelligence.error ? { phase: "error" }
            : intelligence.isPending ? { phase: "pending" }
            : intelligence.data?.available ? { phase: "available", snapshot: intelligence.data }
            : { phase: "unavailable" }}
        />
      </Panel>
    </section>
  );
  if (!isPending && !error && queryData)
    return (
      <>
        {snapshotMetadata}
        <DependencyGraphExplorer
          graph={queryData}
          focusedPath={focusedPath}
          onFocus={setFocusedPath}
        />
      </>
    );
  // Retain a typed fallback for the transient query state while React Query
  // replaces cached graph data.
  const fallbackGraph = queryData as DependencyGraphData | undefined;
  const data = fallbackGraph;
  return (
    <>
    {snapshotMetadata}
    <section className="px-6 pb-6">
      <Panel title="Repository dependency graph" icon={GitBranch}>
        {isPending ? (
          <p className="text-sm text-muted-foreground">
            Mapping local file imports…
          </p>
        ) : error ? (
          <Empty>
            The dependency graph could not be created from this repository.
          </Empty>
        ) : fallbackGraph?.edges.length ? (
          <>
            <p className="mb-3 text-sm text-muted-foreground">
              Static local-import relationships only. It does not execute source
              code or package scripts.
            </p>
            <div className="max-h-[42rem] overflow-auto rounded-lg border border-border bg-background p-4">
              <GraphSourceText source={fallbackGraph.mermaid} />
            </div>
            <p className="mt-3 text-xs text-muted-foreground">
              {data!.nodes.length} files · {data!.edges.length} relationships
              {data!.truncated ? " · graph capped for readability" : ""}
            </p>
          </>
        ) : (
          <Empty>
            No local import relationships were found among supported Python,
            TypeScript, JavaScript, JSX, or TSX files.
          </Empty>
        )}
      </Panel>
    </section>
    </>
  );
}

function Code({ data }: { data: SingleSessionResponse }) {
  return (
    <>
      <ReadOnlyCode data={data} />
      <DependencyGraph slugId={data.session.slugId} />
    </>
  );
}

export default SessionPage;
