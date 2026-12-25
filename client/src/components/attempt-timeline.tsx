import { useLayoutEffect, useRef, useState } from "react";
import { useAuth } from "@clerk/clerk-react";
import { useBackendUser } from "@/hooks/use-user";
import { BASE_API_URL } from "@/lib/env";
import type { SingleSessionResponse } from "@/types/session.type";

export type AttemptScope = {
  authKey: string;
  ownerId: string;
  sessionId: string;
  slug: string;
  incidentId: string;
  repositoryId: string;
  runId: number;
  sha: string;
};
type Job = { job_id: number; name: string; conclusion: string };
type Coverage = "unavailable" | "partial" | "reported_page_set_complete" | "unqueried";
type Attempt = {
  attempt: number;
  coverage: Coverage;
  jobs: Job[];
  incomplete_jobs: number;
  unknown_records: number;
  reported_total: number | null;
  reason: string | null;
};
type History = {
  repository_id: string;
  run_id: number;
  head_sha: string;
  latest_attempt: number;
  attempts: Attempt[];
  mixed_observed_success_failure: boolean;
};
export type AttemptLoader = (scope: AttemptScope, ids: number[], signal: AbortSignal) => Promise<unknown>;

const positive = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) > 0;
const nonnegative = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) >= 0;
const record = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
// This is a current-read-only wire contract. In particular, no cached/stale
// or alternative provenance is defined by this backend version. Reject unknown
// fields on the envelope, attempt or job rather than implying a verified read.
const envelopeKeys = new Set(["repository_id", "run_id", "head_sha", "latest_attempt", "attempts",
  "mixed_observed_success_failure", "omitted_job_presence", "log_retention", "limitations"]);
const attemptKeys = new Set(["attempt", "coverage", "jobs", "incomplete_jobs", "unknown_records",
  "reported_total", "reason"]);
const jobKeys = new Set(["job_id", "name", "conclusion"]);
const onlyKeys = (value: Record<string, unknown>, allowed: Set<string>) =>
  Object.keys(value).every(key => allowed.has(key));
const coverages = new Set(["unavailable", "partial", "reported_page_set_complete", "unqueried"]);
const conclusions = new Set(["success", "failure", "cancelled", "skipped", "neutral", "timed_out", "action_required",
  "stale", "startup_failure", "unknown"]);
const reasons: Record<string, string> = {
  not_found_or_unavailable: "Not found or unavailable; absence is unknown.",
  access_or_rate_limit: "Access denied or rate limited; reads stopped.",
  provider_error: "Provider returned an error.",
  attempt_identity_unverified: "Attempt identity could not be verified.",
  invalid_jobs_envelope: "Job response was not valid.",
  inconsistent_pagination: "Pagination was inconsistent.",
  unverified_job_records: "Duplicate or unverified job records.",
  page_cap_reached: "Two-page limit reached.",
  not_queried_after_access_or_rate_limit: "Unqueried after an access or rate limit.",
};

function parseSelection(text: string): number[] | null {
  const pieces = text.split(",").map(s => s.trim());
  if (!pieces.length || pieces.length > 5 || pieces.some(s => !/^[1-9][0-9]*$/.test(s))) return null;
  const ids = pieces.map(Number);
  return ids.every(positive) && new Set(ids).size === ids.length ? ids.sort((a, b) => a-b) : null;
}

function validateHistory(raw: unknown, scope: AttemptScope, selection: number[]): History {
  const fail = (): never => { throw new Error("Attempt response could not be verified. Refresh the incident and try again."); };
  if (!record(raw) || !onlyKeys(raw, envelopeKeys) ||
      (Object.hasOwn(raw, "limitations") && (!Array.isArray(raw.limitations) ||
        raw.limitations.length > 16 || raw.limitations.some(item => typeof item !== "string" || item.length > 1000))) ||
      raw.repository_id !== scope.repositoryId || raw.run_id !== scope.runId ||
      raw.head_sha !== scope.sha || !positive(raw.latest_attempt) || !Array.isArray(raw.attempts) ||
      raw.attempts.length !== selection.length || raw.omitted_job_presence !== "unknown" ||
      raw.log_retention !== "not_checked" || typeof raw.mixed_observed_success_failure !== "boolean") return fail();
  const ids = new Set<number>();
  let success = false;
  let failure = false;
  let readsStopped = false;
  for (let index = 0; index < selection.length; index++) {
    const row: unknown = raw.attempts[index];
    if (!record(row) || !onlyKeys(row, attemptKeys) || row.attempt !== selection[index] || !positive(row.attempt) ||
        row.attempt > raw.latest_attempt || row.attempt < Math.max(1, raw.latest_attempt - 4) ||
        typeof row.coverage !== "string" || !coverages.has(row.coverage) ||
        !Array.isArray(row.jobs) || row.jobs.length > 100 ||
        !nonnegative(row.incomplete_jobs) || !nonnegative(row.unknown_records) ||
        (row.reported_total !== null && !nonnegative(row.reported_total)) ||
        (row.reason !== null && typeof row.reason !== "string")) return fail();
    if (row.coverage !== "reported_page_set_complete" &&
        (typeof row.reason !== "string" || !Object.hasOwn(reasons, row.reason))) return fail();
    // The server stops the ordered selection at the first access/rate limit.
    // Do not display later evidence alongside a contradictory "reads stopped" claim,
    // or an unqueried row that has no preceding stop.
    if (readsStopped) {
      if (row.coverage !== "unqueried" || row.reason !== "not_queried_after_access_or_rate_limit") return fail();
    } else {
      if (row.coverage === "unqueried" || row.reason === "not_queried_after_access_or_rate_limit") return fail();
      if (row.reason === "access_or_rate_limit") readsStopped = true;
    }
    if (row.coverage === "unavailable" || row.coverage === "unqueried") {
      if (row.jobs.length || row.incomplete_jobs || row.unknown_records || row.reported_total !== null) return fail();
    }
    if (row.coverage === "reported_page_set_complete" &&
        (row.unknown_records || row.reason !== null || row.jobs.length + row.incomplete_jobs !== row.reported_total)) return fail();
    if (row.reported_total !== null && row.jobs.length + row.incomplete_jobs + row.unknown_records > row.reported_total) return fail();
    for (const job of row.jobs) {
      if (!record(job) || !onlyKeys(job, jobKeys) || !positive(job.job_id) || ids.has(job.job_id) || typeof job.name !== "string" ||
          job.name.length > 1000 || typeof job.conclusion !== "string" || !conclusions.has(job.conclusion)) return fail();
      ids.add(job.job_id);
      success ||= job.conclusion === "success";
      failure ||= job.conclusion === "failure";
    }
  }
  if (raw.mixed_observed_success_failure !== (success && failure)) return fail();
  return raw as unknown as History;
}

const labels: Record<Coverage, string> = {
  reported_page_set_complete: "Reported pages complete",
  partial: "Partial coverage",
  unavailable: "Unavailable",
  unqueried: "Unqueried",
};
const button = "inline-flex min-h-11 items-center rounded-md border border-border px-3 py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-50";

export function AttemptTimeline({ scope, load }: { scope: AttemptScope; load: AttemptLoader }) {
  // Scope remount clears selection, results, errors and the active controller.
  const key = JSON.stringify([scope.authKey, scope.ownerId, scope.sessionId, scope.slug, scope.incidentId,
    scope.repositoryId, scope.runId, scope.sha]);
  return <AttemptTimelineScoped key={key} scope={scope} load={load}/>;
}

function AttemptTimelineScoped({ scope, load }: { scope: AttemptScope; load: AttemptLoader }) {
  const [selection, setSelection] = useState("");
  const [history, setHistory] = useState<History | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const request = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => { request.current?.abort(); request.current = null; }, []);
  const read = async () => {
    if (request.current) return;
    const ids = parseSelection(selection);
    setHistory(null); setError(null);
    if (!ids) { setError("Enter one to five distinct positive attempt numbers separated by commas."); return; }
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    try {
      const value = await load(scope, ids, controller.signal);
      if (controller.signal.aborted || request.current !== controller) return;
      setHistory(validateHistory(value, scope, ids));
    } catch (err) {
      if (controller.signal.aborted || request.current !== controller) return;
      setError(err instanceof Error ? err.message : "Attempt metadata could not be loaded.");
    } finally {
      if (request.current === controller) { request.current = null; setPending(false); }
    }
  };
  return <section aria-label="Workflow attempts" className="mt-4 min-w-0 rounded-lg border border-border bg-background p-3 sm:p-4">
    <h3 className="text-sm font-semibold">Workflow attempts · read-only</h3>
    <p className="mt-1 text-xs leading-5 text-muted-foreground">Compare completed jobs reported for this run and SHA. Enter up to five attempt numbers shown in GitHub, within the latest five. No logs, reruns or changes are initiated.</p>
    <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={e=>{e.preventDefault();void read();}}>
      <label className="min-w-0 flex-1 text-xs font-medium">Attempt numbers
        <input className="mt-1 min-h-11 w-full rounded-md border border-border bg-background px-3 text-sm"
          type="text" placeholder="e.g. 2, 3" maxLength={90} disabled={pending} value={selection}
          onChange={e=>{setSelection(e.target.value);setHistory(null);setError(null);}}/>
      </label>
      <button className={button} type="submit" disabled={pending}>{pending ? "Reading…" : "Read attempts"}</button>
      {pending && <button className={button} type="button" onClick={()=>{request.current?.abort();request.current=null;setPending(false);setError("Read cancelled. No result displayed.");}}>Cancel read</button>}
    </form>
    {pending && <p role="status" className="mt-2 text-xs">Loading selected attempt metadata…</p>}
    {error && <p role="alert" className="mt-3 rounded-md border border-amber-500/40 p-2 text-sm break-words">{error}</p>}
    {history && <div className="mt-4 min-w-0 space-y-3" aria-label="Observed attempt results">
      <p className="text-xs text-muted-foreground">Latest attempt reported: {history.latest_attempt}. Omitted job presence is unknown. Log retention not checked.</p>
      {history.mixed_observed_success_failure
        ? <p className="rounded-md border border-amber-500/40 p-2 text-sm">Mixed observed success and failure; this does not establish flaky tests.</p>
        : <p className="text-xs text-muted-foreground">No mixed success/failure in the observed jobs; omitted jobs remain unknown.</p>}
      {history.attempts.map(row=><article key={row.attempt} data-attempt={row.attempt} className="min-w-0 rounded-md border border-border p-3">
        <div className="flex flex-wrap items-center justify-between gap-2"><h4 className="text-sm font-semibold">Attempt #{row.attempt}</h4><span className="rounded-md bg-muted px-2 py-1 text-xs">{labels[row.coverage]}</span></div>
        {row.reason && <p className="mt-1 text-xs text-muted-foreground">{reasons[row.reason] ?? "Unverified metadata limitation."}</p>}
        <p className="mt-2 text-xs text-muted-foreground">{row.jobs.length} completed observed · {row.incomplete_jobs} incomplete · {row.unknown_records} unverified · reported total {row.reported_total ?? "unknown"}</p>
        {row.jobs.length ? <ul className="mt-2 space-y-1 text-xs">{row.jobs.map(job=><li key={job.job_id} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-2 rounded bg-muted/40 p-2"><span className="break-words">{job.name} <span className="text-muted-foreground">#{job.job_id}</span></span><strong className="break-words text-right">{job.conclusion.replaceAll("_"," ")}</strong></li>)}</ul> : <p className="mt-2 text-xs text-muted-foreground">No completed job observation available.</p>}
      </article>)}
      <p className="text-xs leading-5 text-muted-foreground">Partial reruns may omit prior jobs. Job names are labels, not proof of identity between attempts.</p>
    </div>}
  </section>;
}

export async function fetchAttempts(
  scope: AttemptScope, ids: number[], signal: AbortSignal, getToken: () => Promise<string | null>, apiUrl=BASE_API_URL,
) {
  if (!apiUrl) throw new Error("Attempt metadata API is not configured.");
  if (signal.aborted) throw new Error("Read cancelled.");
  const token = await getToken();
  if (signal.aborted) throw new Error("Read cancelled.");
  if (!token) throw new Error("Sign in again before reading attempts.");
  const query = new URLSearchParams({run_id:String(scope.runId),sha:scope.sha,
    expected_owner_id:scope.ownerId,expected_session_id:scope.sessionId,expected_incident_id:scope.incidentId});
  ids.forEach(id=>query.append("attempt",String(id)));
  const response = await fetch(`${apiUrl.replace(/\/$/,"")}/session/${encodeURIComponent(scope.slug)}/ci/attempt-history?${query}`,{
    headers:{Authorization:`Bearer ${token}`,Accept:"application/json"},
    credentials:"omit",cache:"no-store",redirect:"error",signal:AbortSignal.any([signal,AbortSignal.timeout(35_000)]),
  });
  if (!response.ok) {
    if (response.status===409) {
      const body:unknown=await response.json().catch(()=>null);
      const detail=record(body)&&typeof body.detail==="string"?body.detail:"";
      if (/^Choose among the last five attempts; latest is [1-9][0-9]*\.$/.test(detail)) throw new Error(detail);
      throw new Error("Attempt scope or run identity changed. Refresh the incident before retrying.");
    }
    throw new Error("Attempt metadata unavailable. Check sign-in and GitHub access, then retry explicitly.");
  }
  return response.json();
}

export function IncidentAttemptTimeline({ data }: { data: SingleSessionResponse }) {
  const auth=useAuth();
  const backendUser=useBackendUser();
  const ci=data.commandCenter?.ci;
  const incidentId=data.commandCenter?.runId;
  const session=data.session;
  if (!ci || !incidentId || !positive(ci.run_id) || !/^[0-9a-fA-F]{40}$/.test(ci.head_sha)) return null;
  if (!auth.isLoaded || !auth.isSignedIn || !auth.userId || !auth.sessionId ||
      backendUser.data?.user._id!==session.userId || !session._id || !session.repositoryId?.match(/^[0-9]+$/)) {
    return <p className="mt-3 text-xs text-muted-foreground">Attempt reads are unavailable until the current signed-in session and repository are verified.</p>;
  }
  const scope:AttemptScope={authKey:JSON.stringify([auth.userId,auth.sessionId]),ownerId:session.userId,sessionId:session._id,
    slug:session.slugId,incidentId,repositoryId:session.repositoryId,runId:ci.run_id,sha:ci.head_sha};
  return <AttemptTimeline scope={scope} load={(current, ids, signal)=>fetchAttempts(current,ids,signal,()=>auth.getToken())}/>;
}
