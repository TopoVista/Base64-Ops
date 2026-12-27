import type {Target} from "./repo-draft.ts";
const CANDIDATE=".github/workflows/base64-local-review.yml";
const repoPattern=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
const pathPattern=/^\.github\/workflows\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\.ya?ml$/;
const shaPattern=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i,hashPattern=/^[a-f0-9]{64}$/i;
export const MAX_PREFLIGHT_BYTES=32768;
export type Inventory={schemaVersion:1;repo:string;observedSha:string;baselinePath:string;baselineHash:string|null;complete:boolean;workflowPaths:string[]};
export type PreflightStatus="ready-for-external-review"|"stale"|"mismatch"|"collision"|"unknown"|"unavailable";
type Finding={name:string;status:"match"|"mismatch"|"stale"|"present"|"absent-in-summary"|"unknown";detail:string};
export type PreflightReport={schemaVersion:1;status:PreflightStatus;source:"manual-inventory-summary";findings:Finding[];providerVerified:false;externalReviewRequired:true;inventory:Inventory|null};
export function parseInventory(value:unknown):Inventory{
 if(!value||typeof value!=="object"||Array.isArray(value))throw Error("Expected a preflight inventory object.");
 const v=value as Record<string,unknown>,keys=["schemaVersion","repo","observedSha","baselinePath","baselineHash","complete","workflowPaths"];
 if(Object.keys(v).length!==keys.length||keys.some(k=>!Object.hasOwn(v,k))||v.schemaVersion!==1||typeof v.repo!=="string"||!repoPattern.test(v.repo)||typeof v.observedSha!=="string"||!shaPattern.test(v.observedSha)||typeof v.baselinePath!=="string"||!pathPattern.test(v.baselinePath)||!(v.baselineHash===null||(typeof v.baselineHash==="string"&&hashPattern.test(v.baselineHash)))||typeof v.complete!=="boolean"||!Array.isArray(v.workflowPaths)||v.workflowPaths.length>200||v.workflowPaths.some(p=>typeof p!=="string"||!pathPattern.test(p))||new Set(v.workflowPaths).size!==v.workflowPaths.length)throw Error("Invalid schema v1 inventory. Use the example; no raw files, logs or extra fields.");
 return {schemaVersion:1,repo:v.repo,observedSha:v.observedSha.toLowerCase(),baselinePath:v.baselinePath,baselineHash:typeof v.baselineHash==="string"?v.baselineHash.toLowerCase():null,complete:v.complete,workflowPaths:[...v.workflowPaths].sort()};
}
export function readInventory(text:string):Inventory{
 if(new TextEncoder().encode(text).length>MAX_PREFLIGHT_BYTES)throw Error("Inventory must be at most 32 KB.");
 let parsed:unknown;try{parsed=JSON.parse(text)}catch{throw Error("Invalid inventory JSON. Use the example schema.")}
 return parseInventory(parsed);
}
function report(status:PreflightStatus,findings:Finding[],inventory:Inventory|null):PreflightReport{
 return {schemaVersion:1,status,findings,inventory,source:"manual-inventory-summary",providerVerified:false,externalReviewRequired:true};
}
export function inspectPreflight(target:Target,value:unknown):PreflightReport{
 let inv:Inventory;try{inv=parseInventory(value)}catch{return report("unavailable",[{name:"Inventory",status:"unknown",detail:"No valid bounded inventory summary available."}],null)}
 const repo=inv.repo===target.repo,rev=inv.observedSha===target.baseSha,basePath=inv.baselinePath===target.baselinePath;
 const baseExists=inv.workflowPaths.includes(target.baselinePath),pathMissing=inv.complete&&!baseExists;
 const baseMatch=basePath&&inv.baselineHash!==null&&inv.baselineHash===target.baselineHash&&!pathMissing;
 const candidatePresent=inv.workflowPaths.some(p=>p.toLowerCase()===CANDIDATE);
 const findings:Finding[]=[
  {name:"Repository",status:repo?"match":"mismatch",detail:repo?"Same supplied repository slug.":"Inventory repository differs from pinned target."},
  {name:"Base revision",status:rev?"match":"stale",detail:rev?"Full observed SHA matches the pinned target.":"Observed SHA differs from the pinned base."},
  {name:"Baseline file",status:baseMatch?"match":!basePath||pathMissing||inv.baselineHash!==null?"mismatch":"unknown",detail:baseMatch?"Supplied baseline digest matches.":!basePath||pathMissing?"Baseline path differs or is missing from a declared complete inventory.":inv.baselineHash===null?"No baseline digest supplied.":"Baseline digest differs."},
  {name:"Candidate destination",status:candidatePresent?"present":inv.complete?"absent-in-summary":"unknown",detail:candidatePresent?"Candidate path already appears in the inventory.":inv.complete?"Not listed in the user-declared complete workflow inventory.":"Incomplete inventory cannot establish absence."},
 ];
 const status:PreflightStatus=!repo?"mismatch":!rev?"stale":!basePath||pathMissing||(inv.baselineHash!==null&&!baseMatch)?"mismatch":candidatePresent?"collision":!baseMatch||!inv.complete?"unknown":"ready-for-external-review";
 return report(status,findings,inv);
}
export const PREFLIGHT_EXAMPLE:Inventory={schemaVersion:1,repo:"fixture/repo",observedSha:"a".repeat(40),baselinePath:".github/workflows/ci.yml",baselineHash:"b".repeat(64),complete:false,workflowPaths:[".github/workflows/ci.yml"]};
