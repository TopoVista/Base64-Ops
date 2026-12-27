import {type Kind,type Stack,type Workflow,validate} from "./model.ts";
import {parseStandard,allowedByStandard} from "./standards.ts";
export const PURPOSES=[
 {id:"quality",label:"Pre-merge quality",description:"Lint and test changes before review.",checks:["lint","test"],retry:0},
 {id:"build",label:"Build readiness",description:"Test and verify a reproducible build.",checks:["test","build"],retry:0},
 {id:"recovery",label:"Dependency recovery",description:"Validate all checks after a bounded install retry.",checks:["lint","test","build"],retry:1},
] as const;
export type Purpose=typeof PURPOSES[number]["id"];
export type Answers={purpose:Purpose;stack:Stack;retry:0|1|2};
export type GuidedPlan={schemaVersion:1;answers:Answers;workflow:Workflow;reasons:{step:Kind;why:string}[]};
export function assemblePlan(answers:Answers,standard:unknown):GuidedPlan{
 const policy=parseStandard(standard);
 const goal=PURPOSES.find(p=>p.id===answers?.purpose);
 if(!goal||!["node","python"].includes(answers.stack)||![0,1,2].includes(answers.retry))throw Error("Choose a supported purpose, runtime and retry budget.");
 if(answers.retry>policy.maxSetupRetries)throw Error("Retry budget exceeds the selected company standard.");
 const goalChecks=new Set<Kind>(goal.checks),required=new Set<Kind>(policy.requiredChecks);
 const selected=(["lint","test","build"] as Kind[]).filter(k=>goalChecks.has(k)||required.has(k));
 const workflow:Workflow={stack:answers.stack,steps:[],edges:[]};
 workflow.steps=(["trigger","checkout","setup",...selected,"review","report"] as Kind[]).map(id=>({id,retry:id==="setup"?answers.retry:0}));
 workflow.edges=[{from:"trigger",to:"checkout"},{from:"checkout",to:"setup"}];
 // Quality stops early (lint → test → build if required); build readiness
 // joins lint/test before compilation; recovery lets independent checks
 // run in parallel after their own bounded setup.
 if(goal.id==="quality"){
  let previous:Kind="setup";for(const check of selected){workflow.edges.push({from:previous,to:check});previous=check}workflow.edges.push({from:previous,to:"review"});
 }else if(goal.id==="build"){
  const beforeBuild=selected.filter(k=>k!=="build");
  for(const check of beforeBuild)workflow.edges.push({from:"setup",to:check});
  for(const check of beforeBuild)workflow.edges.push({from:check,to:"build"});
  if(!beforeBuild.length)workflow.edges.push({from:"setup",to:"build"});
  workflow.edges.push({from:"build",to:"review"});
 }else for(const check of selected){workflow.edges.push({from:"setup",to:check},{from:check,to:"review"})}
 workflow.edges.push({from:"review",to:"report"});
 if(validate(workflow).length||!allowedByStandard(workflow,policy))throw Error("Unable to assemble a compliant draft.");
 const reasons:GuidedPlan["reasons"]=[
  {step:"trigger",why:"Start the local plan; exported YAML remains manual dispatch only."},
  {step:"checkout",why:"Read source at the checked-out revision without persisted credentials."},
  {step:"setup",why:`Install dependencies with ${answers.retry} bounded retry allowance per check job; unknown failures stop.`},
  ...selected.map(step=>({step,why:(goalChecks.has(step)&&required.has(step)?"Selected purpose and company standard require this check.":goalChecks.has(step)?"Required by the selected purpose.":"Added by the company standard.")+(goal.id==="quality"?" Checks run in fail-early sequence.":goal.id==="build"?" Build waits for upstream checks.":" Independent checks run in parallel.")})),
  {step:"review",why:"Mandatory external human review after included checks; no automatic approval."},
  {step:"report",why:"Preserve local decisions and evidence for team handoff."},
 ];
 return {schemaVersion:1,answers:{...answers},workflow,reasons};
}
