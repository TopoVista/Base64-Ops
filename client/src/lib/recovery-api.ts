import { BASE_API_URL } from "@/lib/env";
import type { IncidentRecord } from "@/types/incident.type";

export type RecoveryDecision = "investigate" | "hold" | "monitor_historical" | "review_current";
export type RecoveryEntry = {
  decision: RecoveryDecision; basis: string; version: number; ownerNote: string; note: string;
  recordedAt: string; failedSha?: string; observedHeadSha?: string;
};
export type RecoveryView = {
  basis: string; version: number; availableDecisions: RecoveryDecision[];
  decision: RecoveryEntry | null; decisionStale: boolean; history: RecoveryEntry[]; historyLimit: number;
};
export type RecoveryIncident = IncidentRecord & { workflowRunAttempt?: number | null; evidenceRunAttempt?:number|null; failedJobIds?:number[]; recovery: RecoveryView };
export type RecoveryEvidence = {
  id: string; title?: string; sourceType?: string; path?: string; commitSha?: string;
  lineStart?: number; lineEnd?: number; retrievedAt?: string; excerpt?: string;
};
export type RecoveryFeed = {
  accountId: string; repositories: { id: string; name: string; intakeEnabled: boolean }[];
  incidents: RecoveryIncident[]; authorizationCheckedAt: string; limit: number; authorizedRepositoryUrls: string[];
};
export type RecoveryBrief = {
  schemaVersion:"recovery-brief-v1"; mode:"review"|"monitor"|"collect"; snapshot:string; source:"deterministic";
  modelAvailable:boolean; modelInvoked:false; stages:{label:string;state:"supported"|"incomplete"|"missing"|"unverified";detail:string;evidenceIds:string[]}[];
  checks:string[];verification:string[];assistantQuestion:string|null;evidenceIds:string[];
};
export type RecoveryDetail = {
  accountId: string; incident: IncidentRecord & {workflowRunAttempt?:number|null; evidenceRunAttempt?:number|null; failedJobIds?:number[]}; recovery: RecoveryView; evidence: RecoveryEvidence[]; brief?: RecoveryBrief;
  sessionSlug?: string; authorizationCheckedAt: string; headObservation: {branch:string;sha?:string|null;comparison:"matched"|"moved"|"unknown";checkedAt:string};
};
export class RecoveryApiError extends Error {
  status: number;
  constructor(status: number) { super("Recovery Desk request unavailable."); this.status=status; }
}
async function authorizedRequest(path: string, account: string, token: string, signal?: AbortSignal, init?: RequestInit) {
  if (!BASE_API_URL || !account || !token || signal?.aborted) throw new RecoveryApiError(401);
  const response = await fetch(BASE_API_URL.replace(/\/$/, "") + path, {
    ...init, headers: {Authorization: `Bearer ${token}`, "Content-Type":"application/json"},
    credentials:"omit", cache:"no-store", signal,
  });
  if (!response.ok) throw new RecoveryApiError(response.status);
  return response;
}
export async function getRecoveryFeed(account:string,token:string,signal?:AbortSignal):Promise<RecoveryFeed> {
  const response=await authorizedRequest("/incidents/recovery", account,token,signal);
  const data:RecoveryFeed=await response.json();
  if(data.accountId!==account) throw new RecoveryApiError(401);
  return data;
}
export async function getRecoveryDetail(id:string,account:string,token:string,signal?:AbortSignal):Promise<RecoveryDetail> {
  const response=await authorizedRequest("/incidents/recovery/"+encodeURIComponent(id),account,token,signal);
  const data:RecoveryDetail=await response.json();
  if(data.accountId!==account||data.incident.id!==id)throw new RecoveryApiError(401);
  return data;
}
export async function saveRecoveryDecision(id:string,account:string,token:string, payload:{
  decision:RecoveryDecision; basis:string;version:number;owner_note:string;note:string
},signal?:AbortSignal):Promise<RecoveryView>{
  const response=await authorizedRequest("/incidents/recovery/"+encodeURIComponent(id)+"/decision",account,token,signal,
    {method:"PUT",body:JSON.stringify(payload)});
  const data:{accountId:string;incidentId:string;recovery:RecoveryView}=await response.json();
  if(data.accountId!==account||data.incidentId!==id)throw new RecoveryApiError(401);
  return data.recovery;
}
export async function downloadRecoveryHandoff(id:string,account:string,token:string,signal?:AbortSignal):Promise<Blob>{
  const response=await authorizedRequest("/incidents/recovery/"+encodeURIComponent(id)+"/handoff",account,token,signal);
  return response.blob();
}
