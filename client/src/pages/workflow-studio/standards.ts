import {compileDraft, validate, type Workflow} from "./model.ts";

const CHECKS=["lint","test","build"] as const;
type CheckKind=typeof CHECKS[number];
export type CompanyStandard={version:1;name:string;requiredChecks:CheckKind[];maxSetupRetries:0|1|2;requireHumanReview:true};
export type Finding={id:string;label:string;status:"pass"|"blocked";detail:string};
export const DEFAULT_STANDARD:CompanyStandard={version:1,name:"Team CI standard",requiredChecks:["lint","test","build"],maxSetupRetries:1,requireHumanReview:true};
const keys=["version","name","requiredChecks","maxSetupRetries","requireHumanReview"];

export function parseStandard(value:unknown):CompanyStandard{
 if(!value||typeof value!=="object"||Array.isArray(value))throw Error("Expected a company standard object.");
 const v=value as Record<string,unknown>;
 if(Object.keys(v).length!==keys.length||keys.some(k=>!Object.hasOwn(v,k))||v.version!==1)throw Error("Unsupported company standard schema. Expected version 1.");
 if(typeof v.name!=="string"||!(/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,59}$/).test(v.name))throw Error("Standard name must be 1–60 letters, numbers, spaces or ._-.");
 if(!Array.isArray(v.requiredChecks)||!v.requiredChecks.includes("test")||new Set(v.requiredChecks).size!==v.requiredChecks.length||v.requiredChecks.some(x=>!CHECKS.includes(x as CheckKind)))throw Error("Required checks must be unique supported check kinds and include test.");
 if(![0,1,2].includes(v.maxSetupRetries as number)||v.requireHumanReview!==true)throw Error("A maximum retry budget of 0–2 and human review are required.");
 return {version:1,name:v.name,requiredChecks:CHECKS.filter(c=>(v.requiredChecks as unknown[]).includes(c)),maxSetupRetries:v.maxSetupRetries as 0|1|2,requireHumanReview:true};
}
export function importStandard(text:string):CompanyStandard {
 if(new TextEncoder().encode(text).length>4096)throw Error("Standard file must be at most 4 KB.");
 return parseStandard(JSON.parse(text));
}
export function inspectStandard(workflow:Workflow,standard:unknown):Finding[]{
 let p:CompanyStandard;
 try{p=parseStandard(standard)}catch(e){return [{id:"schema",label:"Policy schema",status:"blocked",detail:e instanceof Error?e.message:"Invalid standard."}]}
 const errors=validate(workflow);
 const result:Finding[]=[{id:"schema",label:"Policy schema v1",status:"pass",detail:"Recognized, bounded policy."},
 {id:"graph",label:"Workflow dependencies",status:errors.length?"blocked":"pass",detail:errors.length?errors.join(" "):"All graph checks passed."}];
 // A structurally invalid graph must not proceed to standard checks or export.
 if(errors.length)return result;
 const ids=new Set(workflow.steps.map(s=>s.id));
 for(const check of p.requiredChecks)result.push({id:check,label:check==="lint"?"Lint":check==="test"?"Test suite":"Build",status:ids.has(check)?"pass":"blocked",detail:ids.has(check)?"Required node included.":"Add the required check and connect it."});
 const retry=workflow.steps.find(s=>s.id==="setup")!.retry;
 result.push({id:"retry",label:"Dependency recovery budget",status:retry<=p.maxSetupRetries?"pass":"blocked",detail:`Configured ${retry}; standard maximum ${p.maxSetupRetries} per check job.`});
 result.push({id:"review",label:"Human review boundary",status:ids.has("review")?"pass":"blocked",detail:ids.has("review")?"Review node is downstream of all included checks. Real review is external.":"Add human review and connect all checks through it."});
 return result;
}
export function allowedByStandard(workflow:Workflow,standard:unknown):boolean{return inspectStandard(workflow,standard).every(x=>x.status==="pass")}
export function compileStandardDraft(workflow:Workflow,standard:unknown,acknowledged:boolean):string{
 if(!allowedByStandard(workflow,standard))throw Error("Draft blocked by company standard.");
 if(acknowledged!==true)throw Error("Acknowledge the manual-review boundary before exporting.");
 return "# Company standard v1: local checks passed; external review still required.\n"+compileDraft(workflow);
}
export function reviewPacket(workflow:Workflow,standard:unknown) {
 const p=parseStandard(standard),findings=inspectStandard(workflow,p);
 return {schemaVersion:1,scope:"local-draft-review",policy:p,workflow,findings,status:findings.every(x=>x.status==="pass")?"ready-for-external-review":"blocked",externalReviewRequired:true,providerPolicyApplied:false,ciExecuted:false};
}
