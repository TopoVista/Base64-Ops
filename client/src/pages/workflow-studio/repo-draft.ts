import type {Workflow} from "./model.ts";
import {inspectPreflight} from "./preflight.ts";
import {compileStandardDraft,inspectStandard,parseStandard,type CompanyStandard} from "./standards.ts";
export const DRAFT_PATH=".github/workflows/base64-local-review.yml";
export type Target={schemaVersion:1;repo:string;baseSha:string;baselinePath:string;baselineHash:string;source:"workspace-snapshot"|"manual-unverified"};
type Snapshot={path:string;headSha?:string;contentHash:string;truncated:boolean;containsRedactions:boolean;editable:boolean};
const slug=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
const path=/^\.github\/workflows\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\.ya?ml$/;
const sha=/^[a-f0-9]{40}$|^[a-f0-9]{64}$/i,hash=/^[a-f0-9]{64}$/i;
export function parseTarget(value:unknown):Target{
 if(!value||typeof value!=="object"||Array.isArray(value))throw Error("Missing repository target.");
 const v=value as Record<string,unknown>;
 if(v.schemaVersion!==1||Object.keys(v).length!==6||typeof v.repo!=="string"||!slug.test(v.repo)||typeof v.baseSha!=="string"||!sha.test(v.baseSha)||typeof v.baselinePath!=="string"||!path.test(v.baselinePath)||v.baselinePath.toLowerCase()===DRAFT_PATH||typeof v.baselineHash!=="string"||!hash.test(v.baselineHash)||!["workspace-snapshot","manual-unverified"].includes(v.source as string))throw Error("Target needs repository owner/name, exact full commit SHA, existing workflow path and SHA-256 digest. Candidate path must be separate.");
 return {schemaVersion:1,repo:v.repo,baseSha:v.baseSha.toLowerCase(),baselinePath:v.baselinePath,baselineHash:v.baselineHash.toLowerCase(),source:v.source as Target["source"]};
}
export function snapshotTarget(repoUrl:unknown,file:Snapshot|undefined):Target|null{
 // Never transfer file content, URL credentials, auth data or provider identifiers.
 if(typeof repoUrl!=="string"||!file||file.truncated!==false||file.containsRedactions!==false||file.editable!==true)return null;
 const match=/^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99})\/?$/i.exec(repoUrl.replace(/\.git$/i,""));
 if(!match)return null;
 try{return parseTarget({schemaVersion:1,repo:match[1],baseSha:file.headSha,baselinePath:file.path,baselineHash:file.contentHash,source:"workspace-snapshot"})}catch{return null}
}
export async function hashBytes(content:BufferSource):Promise<string>{
 if(!globalThis.crypto?.subtle)throw Error("Secure browser hashing is unavailable.");
 const digest=await crypto.subtle.digest("SHA-256",content);
 return Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,"0")).join("");
}
export async function manualTarget(repo:string,baseSha:string,baselinePath:string,fileName:string,bytes:ArrayBuffer,acknowledged:boolean){
 if(acknowledged!==true)throw Error("Acknowledge authorized redacted input first.");
 if(bytes.byteLength<1||bytes.byteLength>65536)throw Error("Choose a redacted baseline YAML file of 1–64 KB.");
 if(!path.test(baselinePath)||fileName!==baselinePath.split("/").at(-1))throw Error("The selected YAML filename must match the existing workflow path.");
 return parseTarget({schemaVersion:1,repo,baseSha,baselinePath,baselineHash:await hashBytes(bytes),source:"manual-unverified"});
}
export type BudgetInput={minutesPerJob:number;ratePerMinute:number;currency:"USD"|"INR"};
export function plannedBudget(workflow:Workflow,input:BudgetInput){
 if(!input||![input.minutesPerJob,input.ratePerMinute].every(Number.isFinite)||input.minutesPerJob<=0||input.minutesPerJob>60||input.ratePerMinute<0||input.ratePerMinute>100||!["USD","INR"].includes(input.currency))throw Error("Enter a per-job minutes estimate (0–60) and a per-minute rate (0–100).");
 const checkJobs=workflow.steps.filter(s=>["lint","test","build"].includes(s.id)).length;
 return {currency:input.currency,checkJobs,estimatedMinutes:checkJobs*input.minutesPerJob,estimatedCost:Math.round(checkJobs*input.minutesPerJob*input.ratePerMinute*10000)/10000,source:"user-supplied estimate only; retries, queue, provider billing and concurrent runs excluded"};
}
export async function draftPacket(workflow:Workflow,standard:CompanyStandard,target:unknown,acknowledged:boolean,budget?:BudgetInput,inventory?:unknown){
 const pinned=parseTarget(target);if(acknowledged!==true)throw Error("Acknowledge the external review and new-file collision check.");
 const preflight=inventory===undefined?null:inspectPreflight(pinned,inventory);
 if(preflight&&preflight.status!=="ready-for-external-review")throw Error("Supplied preflight does not support this exact draft. Resolve or clear it.");
 const policy=parseStandard(standard),yaml=compileStandardDraft(workflow,policy,true),draftHash=await hashBytes(new TextEncoder().encode(yaml));
 return {schemaVersion:1,scope:"local-manual-ci-candidate",target:pinned,candidate:{path:DRAFT_PATH,operation:"propose-new-file-only",sha256:draftHash,content:yaml},policy,findings:inspectStandard(workflow,policy),estimate:budget?plannedBudget(workflow,budget):null,preflight,externalReviewRequired:true,providerVerified:false,baselineModified:false,destinationAbsenceVerified:false,ciExecuted:false};
}
