import type { DeliveryResult } from "@/types/agent.type";

export const DELIVERY_CONTRACT_VERSION = "base64.delivery.v1";
export const DELIVERY_CONTRACT_HEADER = "X-Base64-Delivery-Contract";
export type DeliveryAvailability = "enabled" | "paused" | "incompatible" | "unavailable";

export function deliveryAvailability(value: unknown): DeliveryAvailability {
  if (!value || typeof value !== "object") return "incompatible";
  const data = value as {delivery_contract?: unknown; patch_delivery?: unknown};
  if (!data.delivery_contract || typeof data.delivery_contract !== "object" ||
      !data.patch_delivery || typeof data.patch_delivery !== "object") return "incompatible";
  const contract = data.delivery_contract as {version?: unknown; partial_is_success?: unknown};
  const delivery = data.patch_delivery as {mode?: unknown; enabled?: unknown; scope?: unknown};
  if (contract.version !== DELIVERY_CONTRACT_VERSION || contract.partial_is_success !== false ||
      delivery.scope !== "approved_patch_delivery_and_candidate_verification") return "incompatible";
  if (delivery.mode === "enabled" && delivery.enabled === true) return "enabled";
  if (delivery.mode === "read-only" && delivery.enabled === false) return "paused";
  return "incompatible";
}

export function deliveryAvailabilityMessage(status: DeliveryAvailability): string {
  if (status === "enabled") return "Matched delivery contract. Delivery actions still require exact approval and a fresh check.";
  if (status === "paused") return "Patch delivery and new exact approvals are paused by the backend. Read-only investigation remains available.";
  if (status === "unavailable") return "Delivery compatibility could not be checked. No exact approval or delivery will be sent; retry when the API is available.";
  return "Backend delivery contract is missing or incompatible. Reload the matched release before approving or delivering. Read-only investigation remains available.";
}

export async function requireCompatibleDelivery(read:()=>Promise<unknown>): Promise<Record<string,string>> {
  let status: DeliveryAvailability;
  try { status=deliveryAvailability(await read()); }
  catch { status="unavailable"; }
  if(status!=="enabled") throw new Error(deliveryAvailabilityMessage(status));
  return {[DELIVERY_CONTRACT_HEADER]:DELIVERY_CONTRACT_VERSION};
}


export type ApprovalKind = "ordinary" | "delivery" | "verification" | "unknown";
type ApprovalMetadata = {id?: unknown; deliveryPlanId?: unknown; delivery_plan_id?: unknown; action_type?: unknown; action?: unknown};

/** Browser metadata is a routing hint only. The backend checks the persisted record. */
export function approvalKind(value: unknown): ApprovalKind {
  if (!value || typeof value !== "object") return "unknown";
  const a = value as ApprovalMetadata;
  const plan = a.deliveryPlanId;
  const alias = a.delivery_plan_id;
  const type = a.action_type;
  if (plan == null && alias == null && type == null) {
    // Existing generic interrupts use action names, not delivery action_type.
    // A missing record or a recognizable exact-delivery label is not generic.
    if (typeof a.action !== "string" || !a.action.trim() || /reviewable (?:fix|code edit)|draft (?:pull request|pr)\b|candidate verification/i.test(a.action.replaceAll(/[_-]+/g, " "))) return "unknown";
    return "ordinary";
  }
  if (typeof plan !== "string" || !plan.trim() || (alias != null && alias !== plan)) return "unknown";
  return type === "create_draft_pull_request" ? "delivery" : type === "dispatch_candidate_verification" ? "verification" : "unknown";
}

export async function approvalDecisionHeaders(approval: unknown, decision: "approve" | "edit" | "reject", read:()=>Promise<unknown>) {
  if (decision === "reject" || approvalKind(approval) === "ordinary") return undefined;
  return requireCompatibleDelivery(read);
}

const plainObject = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === "object" && !Array.isArray(value) && [Object.prototype,null].includes(Object.getPrototypeOf(value)));
const object = (value: unknown): Record<string, unknown> => plainObject(value) ? value : {};
const nonempty = (v: unknown): v is string => typeof v === "string" && Boolean(v.trim());
const prUrl = (v: unknown): v is string => typeof v === "string" && /^https:\/\/github\.com\/[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?\/[A-Za-z0-9._-]{1,100}\/pull\/[1-9][0-9]*\/?$/.test(v) && ![".",".."].includes(v.split("/")[4]);

function receiptBound(row: Record<string, unknown>, planId: unknown, approvalId?: unknown): boolean {
  return row.status === "success" && nonempty(planId) && row.delivery_plan_id === planId &&
    nonempty(row.approval_id) && (approvalId === undefined || row.approval_id === approvalId) &&
    nonempty(row.ledgerReceiptId) && typeof row.ledgerManifestHash === "string" && /^[0-9a-f]{64}$/i.test(row.ledgerManifestHash) && prUrl(row.pull_request_url);
}

/** Flatten a server result only for display; historical rows lack an immediate response approval.
 * A green status requires bound receipt metadata, not cryptographic signature verification. */
export function normalizeDeliverySnapshot(value: unknown, planId: unknown, approvalId?: unknown): DeliveryResult | null {
  if (!plainObject(value)) return null;
  const outer = value;
  const envelope = Object.prototype.hasOwnProperty.call(outer,"result");
  const nested = object(outer.result);
  const validEnvelope = !envelope || plainObject(outer.result) && Object.keys(nested).length > 0;
  const row = envelope ? validEnvelope ? nested : {} : outer;
  const status = validEnvelope && nonempty(outer.status) ? outer.status : "unconfirmed";
  const confirmed = status === "success" && receiptBound(row, planId, approvalId);
  const normalized: Record<string, unknown> = {...row, status: status === "success" && !confirmed ? "unconfirmed" : status, receipt_metadata_bound:confirmed};
  if (!validEnvelope) normalized.reason = "Malformed delivery result envelope. Inspect before retrying.";
  else if (status === "success" && !confirmed) normalized.reason = "Delivery receipt metadata is missing or unbound. Inspect before retrying.";
  else if (nonempty(outer.reason)) normalized.reason = outer.reason;
  if (!confirmed) delete normalized.ciVerification;
  else if (outer.ciVerification && typeof outer.ciVerification === "object") normalized.ciVerification = outer.ciVerification;
  if (!nonempty(planId) || row.delivery_plan_id !== planId || (approvalId !== undefined && row.approval_id !== approvalId)) {
    for (const key of ["pull_request_url","pull_request_number","commit_sha","branch_name"]) delete normalized[key];
  }
  if (!prUrl(normalized.pull_request_url)) delete normalized.pull_request_url;
  return normalized as DeliveryResult;
}

export function historicalDeliveryStatus(status: unknown, receiptMetadataBound: unknown): string | undefined {
  return status === "success" && receiptMetadataBound !== true ? "unconfirmed" : nonempty(status) ? status : undefined;
}

/** Do not use generic result.status to manufacture a delivery or CI receipt. */
export function approvalOutcome(approval: unknown, result: unknown, decision: "approve" | "edit" | "reject", expectedApprovalId?: string) {
  const kind = approvalKind(approval);
  const a = object(approval) as ApprovalMetadata;
  const r = object(result);
  const reason = nonempty(r.reason) ? r.reason : null;
  const identity = nonempty(a.id) && (expectedApprovalId === undefined || a.id === expectedApprovalId);
  if (decision === "reject") return {kind, tone:"success", message:"Approval rejected", recordDelivery:false, deliveryResult:null} as const;
  if (kind === "delivery") {
    // Immediate response must have the actual nested receipt, not just a flat legacy success.
    const validEnvelope = identity && Object.keys(object(r.result)).length > 0;
    const display = normalizeDeliverySnapshot(validEnvelope ? r : {status:r.status, reason:r.reason}, a.deliveryPlanId, a.id);
    const confirmed = Boolean(validEnvelope && display?.status === "success" && display.receipt_metadata_bound === true);
    return {kind, tone:confirmed ? "success" : "error", message:confirmed ? "Draft pull request confirmed. CI is not verified." : reason ?? display?.reason ?? "Delivery was not confirmed. Inspect the outcome before retrying.", recordDelivery:identity, deliveryResult:identity ? display : null} as const;
  }
  if (kind === "verification") {
    const dispatched = identity && r.status === "dispatched" && nonempty(r.verificationRunId) && r.verificationLevel === "dispatched_not_completed";
    return {kind, tone:dispatched ? "success" : "error", message:dispatched ? `Candidate verification dispatched (${r.verificationRunId}). CI is not verified.` : reason ?? "Candidate verification was not dispatched. Inspect the session timeline.", recordDelivery:false, deliveryResult:null} as const;
  }
  return {kind, tone:kind === "ordinary" ? "info" : "error", message:kind === "ordinary" ? "Approval decision recorded. Inspect the operation outcome." : "Approval type is unconfirmed. Inspect the operation outcome; do not retry automatically.", recordDelivery:false, deliveryResult:null} as const;
}
