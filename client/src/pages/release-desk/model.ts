export const MAX_PACKET_BYTES = 64 * 1024;
export type Readiness = "ready" | "degraded" | "unreachable" | "unknown";
export type Alignment = "matched" | "different" | "declared_hold" | "unknown";
type Receipt = { revision: string; observedAt: string; sourceRef: string };
type Runtime = { status: Readiness; revision: string | null; observedAt: string; sourceRef: string };
type Hold = { revision: string; reason: string; until: string };
export type ServiceReceipt = {
  id: string; name: string; owner: string; provider: string;
  expectedRevision: string; deployment: Receipt | null; runtime: Runtime | null;
  hold: Hold | null;
};
export type ReleasePacket = {
  schemaVersion: 1; release: string; asOf: string; freshnessMinutes: number;
  services: ServiceReceipt[];
};
export type ServiceReview = {
  service: ServiceReceipt; alignment: Alignment; readiness: Readiness;
  deploymentFreshness: "missing" | "stale" | "fresh";
  runtimeFreshness: "missing" | "stale" | "fresh";
  deploymentReason: string; runtimeReason: string;
};
const object = (value: unknown, label: string, keys: string[]): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(label + " must be an object.");
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some(k => !keys.includes(k))) throw new Error(label + " contains unsupported fields.");
  if (keys.some(k => !Object.hasOwn(record, k))) throw new Error(label + " is missing required fields.");
  return record;
};
const string = (value: unknown, label: string, max: number) => {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max || /[\u0000-\u001f\u007f]/.test(value)) throw new Error(label + " must be nonempty text of at most " + max + " characters.");
  return value.trim();
};
const revision = (value: unknown,label:string) => {
  if (typeof value !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value)) throw new Error(label+" must be a full 40- or 64-character hexadecimal revision.");
  return value.toLowerCase();
};
const stamp = (value: unknown,label:string) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) throw new Error(label+" must be an ISO UTC timestamp.");
  const t = new Date(value);
  if (Number.isNaN(t.getTime()) || t.toISOString() !== (value.length === 20 ? value.replace("Z",".000Z") : value)) throw new Error(label+" must be a valid calendar timestamp.");
  return t.toISOString();
};
const statuses: Readiness[] = ["ready","degraded","unreachable","unknown"];
export function parseReleasePacket(raw: string): ReleasePacket {
  if (new TextEncoder().encode(raw).byteLength > MAX_PACKET_BYTES) throw new Error("Packet exceeds the 64 KiB limit.");
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new Error("Enter valid JSON."); }
  const root = object(parsed,"Packet",["schemaVersion","release","asOf","freshnessMinutes","services"]);
  if (root.schemaVersion !== 1) throw new Error("Only schemaVersion 1 is supported.");
  const asOf = stamp(root.asOf,"asOf");
  if (typeof root.freshnessMinutes !== "number" || !Number.isInteger(root.freshnessMinutes) || root.freshnessMinutes < 1 || root.freshnessMinutes > 10080) throw new Error("freshnessMinutes must be an integer between 1 and 10080.");
  if (!Array.isArray(root.services) || root.services.length < 1 || root.services.length > 50) throw new Error("Include 1–50 services.");
  const ids = new Set<string>();
  const services = root.services.map((input,index): ServiceReceipt => {
    const label = "Service " + (index+1);
    const item = object(input,label,["id","name","owner","provider","expectedRevision","deployment","runtime","hold"]);
    const id = string(item.id,label+" id",64);
    if (!/^[a-zA-Z0-9_-]+$/.test(id) || ids.has(id.toLowerCase())) throw new Error(label+" id must be unique and use letters, digits, _ or -.");
    ids.add(id.toLowerCase());
    const receipt = (v:unknown):Receipt|null => {
      if (v===null) return null;
      const d=object(v,label+" deployment",["revision","observedAt","sourceRef"]);
      const observedAt=stamp(d.observedAt,label+" deployment observedAt");
      if (observedAt>asOf) throw new Error(label+" deployment cannot be observed after asOf.");
      return {revision:revision(d.revision,label+" deployed revision"),observedAt,sourceRef:string(d.sourceRef,label+" deployment sourceRef",240)};
    };
    const runtime = (v:unknown):Runtime|null => {
      if (v===null) return null;
      const r=object(v,label+" runtime",["status","revision","observedAt","sourceRef"]);
      if (!statuses.includes(r.status as Readiness)) throw new Error(label+" runtime status is unsupported.");
      const observedAt=stamp(r.observedAt,label+" runtime observedAt");
      if (observedAt>asOf) throw new Error(label+" runtime cannot be observed after asOf.");
      return {status:r.status as Readiness,revision:r.revision===null?null:revision(r.revision,label+" runtime revision"),observedAt,sourceRef:string(r.sourceRef,label+" runtime sourceRef",240)};
    };
    const hold = (v:unknown):Hold|null => {
      if(v===null) return null;
      const h=object(v,label+" hold",["revision","reason","until"]);
      return {revision:revision(h.revision,label+" hold revision"),reason:string(h.reason,label+" hold reason",400),until:stamp(h.until,label+" hold until")};
    };
    return {id,name:string(item.name,label+" name",100),owner:string(item.owner,label+" owner",100),provider:string(item.provider,label+" provider",60),expectedRevision:revision(item.expectedRevision,label+" expected revision"),deployment:receipt(item.deployment),runtime:runtime(item.runtime),hold:hold(item.hold)};
  });
  return {schemaVersion:1,release:string(root.release,"Release name",120),asOf,freshnessMinutes:root.freshnessMinutes,services};
}
const freshness = (time:string|null, packet:ReleasePacket) => time===null?"missing":Date.parse(packet.asOf)-Date.parse(time)>packet.freshnessMinutes*60000?"stale":"fresh";
export function reconcile(packet:ReleasePacket):ServiceReview[] {
  return packet.services.map(service=>{
    const deploymentFreshness=freshness(service.deployment?.observedAt??null,packet);
    const runtimeFreshness=freshness(service.runtime?.observedAt??null,packet);
    let alignment:Alignment="unknown";
    let deploymentReason=deploymentFreshness==="missing"?"No deployment receipt imported.":"Deployment receipt exceeds the chosen freshness window.";
    if(deploymentFreshness==="fresh" && service.deployment){
      if(service.deployment.revision===service.expectedRevision){alignment="matched";deploymentReason="Declared deployed revision matches the expected revision.";}
      else if(service.hold?.revision===service.deployment.revision && service.hold.until>packet.asOf){alignment="declared_hold";deploymentReason="Imported hold matches this different deployed revision and has not expired. It is not an approval or readiness result.";}
      else {alignment="different";deploymentReason="Declared deployed revision differs from expected; no matching unexpired hold.";}
    }
    let readiness:Readiness="unknown";
    let runtimeReason=runtimeFreshness==="missing"?"No runtime observation imported.":"Runtime observation exceeds the chosen freshness window.";
    if(runtimeFreshness==="fresh"&&service.runtime){
      if(!service.deployment||deploymentFreshness!=="fresh"||!service.runtime.revision||service.runtime.revision!==service.deployment.revision){runtimeReason="Runtime observation is not bound to the fresh declared deployed revision.";}
      else {readiness=service.runtime.status;runtimeReason="Imported runtime status for the declared deployed revision; not independently measured.";}
    }
    return {service,alignment,readiness,deploymentFreshness,runtimeFreshness,deploymentReason,runtimeReason};
  });
}
export function makeReviewExport(packet:ReleasePacket){
  return {format:"base64-release-review-v1",verification:"declared-import-not-independently-verified",evaluationClock:packet.asOf,packet,findings:reconcile(packet)};
}
const A="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", B="bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",C="cccccccccccccccccccccccccccccccccccccccc";
const sampleDeployment=(revision:string,sourceRef:string)=>({revision,observedAt:"2026-12-26T14:10:00Z",sourceRef});
export const SAMPLE_PACKET = JSON.stringify({schemaVersion:1,release:"Synthetic · Invoice service release",asOf:"2026-12-26T14:20:00Z",freshnessMinutes:60,services:[
{id:"web",name:"Invoice web",provider:"Preview host",owner:"Frontend team",expectedRevision:A,deployment:sampleDeployment(A,"Synthetic release receipt WEB-128"),runtime:{status:"ready",revision:A,observedAt:"2026-12-26T14:12:00Z",sourceRef:"Synthetic runtime health record WEB-128"},hold:null},
{id:"api",name:"Invoice API",provider:"API host",owner:"Backend team",expectedRevision:A,deployment:sampleDeployment(B,"Synthetic API deployment receipt API-77"),runtime:{status:"degraded",revision:B,observedAt:"2026-12-26T14:15:00Z",sourceRef:"Synthetic API readiness observation"},hold:{revision:B,reason:"Backend rollout intentionally deferred while data readiness is reviewed.",until:"2026-12-26T16:00:00Z"}},
{id:"worker",name:"Reconciliation worker",provider:"Worker host",owner:"Data team",expectedRevision:C,deployment:sampleDeployment(B,"Synthetic worker deployment receipt WK-14"),runtime:null,hold:null},
{id:"export",name:"Export worker",provider:"Worker host",owner:"Reporting team",expectedRevision:C,deployment:null,runtime:null,hold:null}
]},null,2);

export type ProviderKind = "vercel" | "render" | "github";
export type ProviderEvidence = {
  kind: ProviderKind; serviceId: string; observationAt: string;
  revision: string; state: string; reference: string;
  purpose: "deployment" | "ci"; deployment: Receipt | null;
};
const rawObject = (value: unknown, label: string): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error(label + " must be a single object.");
  return value as Record<string, unknown>;
};
// Explicit association and capture timestamp are declared by the importer.
// Build readiness and CI success never establish runtime health or authorization.
export function adaptProviderReceipt(raw: string, kind: ProviderKind, serviceId: string, capturedAt: string, asOf: string): ProviderEvidence {
  if (new TextEncoder().encode(raw).byteLength > MAX_PACKET_BYTES) throw Error("Receipt exceeds 64 KiB.");
  let data: unknown;
  try { data = JSON.parse(raw); } catch { throw Error("Receipt must be valid JSON."); }
  const observationAt = stamp(capturedAt, "Capture time");
  if (observationAt > asOf) throw Error("Capture time cannot be after evaluation time.");
  let obj = rawObject(data, "Receipt"), rev: string, state: string, reference: string;
  let purpose: ProviderEvidence["purpose"] = "deployment";
  let isDeployment = false;
  const fieldId = (value: unknown) => string(typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value, "Receipt identifier", 120);
  switch (kind) {
    case "vercel": {
      const meta = rawObject(obj.meta, "Vercel metadata");
      const candidates = [meta.githubCommitSha, meta.gitlabCommitSha, meta.bitbucketCommitSha, rawObject(obj.gitSource ?? {}, "Git source").sha].filter(x => x !== undefined && x !== null);
      if (!candidates.length) throw Error("No full Vercel commit SHA found.");
      const revisions = candidates.map(x => revision(x, "Vercel SHA"));
      if (new Set(revisions).size !== 1) throw Error("Conflicting Vercel commit SHAs.");
      rev = revisions[0];
      state = string(obj.readyState ?? obj.state, "Vercel deployment state", 40);
      if (obj.readyState && obj.state && obj.readyState !== obj.state) throw Error("Conflicting Vercel deployment states.");
      reference = "Vercel deployment " + fieldId(obj.id ?? obj.uid);
      isDeployment = state === "READY" && obj.target === "production";
      break;
    }
    case "render": {
      if (obj.deploy !== undefined) obj = rawObject(obj.deploy, "Render deploy");
      rev = revision(rawObject(obj.commit, "Render commit").id, "Render commit ID");
      state = string(obj.status, "Render deployment status", 40);
      reference = "Render deployment " + fieldId(obj.id);
      isDeployment = state === "live";
      break;
    }
    case "github": {
      rev = revision(obj.head_sha, "GitHub workflow-run HEAD SHA");
      const status = string(obj.status, "GitHub run status", 40);
      const conclusion = obj.conclusion == null ? "unknown" : string(obj.conclusion, "GitHub run conclusion", 40);
      state = status + " / " + conclusion;
      reference = "GitHub workflow run " + fieldId(obj.id);
      purpose = "ci";
      break;
    }
    default: throw Error("Unsupported provider.");
  }
  return {kind,serviceId,observationAt,revision:rev,state,reference,purpose,
    deployment:isDeployment?{revision:rev,observedAt:observationAt,sourceRef:reference+" ("+state+"; imported declaration)"}:null};
}

// Track latest live and non-live observations independently for a provider.
// No non-live record can withdraw an earlier declared deployment.
export function attachProviderEvidence(packet:ReleasePacket,evidence:ProviderEvidence[],next:ProviderEvidence){
  const service=packet.services.find(s=>s.id===next.serviceId);
  if(!service)throw Error("Select a service in this packet.");
  const current=service.deployment;
  if(next.deployment&&current){
    if(next.observationAt<current.observedAt)throw Error("Older capture cannot replace a newer deployment receipt.");
    if(next.observationAt===current.observedAt&&next.revision!==current.revision)throw Error("Conflicting deployment revisions at the same capture time.");
  }
  const sameSlot=(e:ProviderEvidence)=>e.serviceId===next.serviceId&&e.kind===next.kind&&Boolean(e.deployment)===Boolean(next.deployment);
  const previous=evidence.find(sameSlot);
  if(previous&&previous.observationAt>next.observationAt)throw Error("Older capture cannot replace a newer provider record.");
  if(previous&&previous.observationAt===next.observationAt&&(previous.revision!==next.revision||previous.state!==next.state||previous.reference!==next.reference))throw Error("Conflicting provider records at the same capture time.");
  return {packet:next.deployment?{...packet,services:packet.services.map(s=>s.id===next.serviceId?{...s,deployment:next.deployment}:s)}:packet,
    providerEvidence:[...evidence.filter(e=>!sameSlot(e)),next]};
}
