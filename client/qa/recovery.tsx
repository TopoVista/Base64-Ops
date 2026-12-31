import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { RecoveryDeskContent, type RecoveryTransport } from "../src/pages/incidents/recovery-desk";
import { RecoveryApiError, type RecoveryBrief, type RecoveryDetail, type RecoveryIncident, type RecoveryView } from "../src/lib/recovery-api";
import "../src/index.css";
import fixtureBriefs from "./recovery-brief.json";

const now="2026-12-31T14:08:00Z";
const sha="3a1bc90000000000000000000000000000000000";
const head="8bc412d000000000000000000000000000000000";
const account="synthetic-qa-account";
const token="synthetic-fixture-token";
const base=(id:string,repo:string,patch:boolean,kind:string):RecoveryIncident=>({
  id,repositoryId:id,repositoryName:repo,workflowRunId:patch?824:819,
  workflowName:kind,workflowPath:".github/workflows/ci.yml",branch:"main",headSha:sha,
  currentHeadSha:patch?sha:head,workflowRunAttempt:2,evidenceRunAttempt:2,failedJobIds:[17],
  status:"evidence_collected",failureCategories:["configuration_failure"],evidenceStrength:"supported",
  diagnosisSummary:patch?"The failed build looked for package.json in ./server; the observed HEAD still uses that path. The package is located under ./client.":"The failed run referenced ./server; the observed HEAD already changed the path to ./client.",
  evidenceIds:["qa-e01"],workflowEvidenceIds:["qa-e02"],changedFileEvidenceIds:[],relevantPaths:[".github/workflows/ci.yml"],
  applicability:patch?"current":"historical_fixed",applicabilityReason:patch?"The relevant working-directory remains unchanged.":"The observed workflow at HEAD changed the relevant working-directory.",
  incomplete:false,limitations:["Fixture only. No production impact or live execution established."],
  history:{compared_run_ids:patch?[820,824]:[818,819],same_sha_failure_count:1,same_sha_success_count:0,assessment:"repeated failure signal",limitation:"Runner equivalence unknown."},
  createdAt:now,updatedAt:now,recovery:{basis:"a".repeat(64),version:0,availableDecisions:patch?["review_current","investigate","hold"]:["monitor_historical","hold","investigate"],decision:null,decisionStale:false,history:[],historyLimit:100},
});
const items=[base("qa-current","atlas/storefront",true,"Frontend verification"),base("qa-historical","atlas/checkout",false,"Historical workflow failure")];
const verify=(a:string,t:string)=>{if(a!==account||t!==token)throw new RecoveryApiError(403)};
const selected=(id:string)=>{const row=items.find(v=>v.id===id);if(!row)throw new RecoveryApiError(404);return row;};
const clone=<T,>(obj:T):T=>structuredClone(obj);
const transport:RecoveryTransport={
 async getRecoveryFeed(a,t){verify(a,t);return clone({accountId:a,repositories:items.map(i=>({id:i.repositoryId,name:i.repositoryName,intakeEnabled:true})),authorizedRepositoryUrls:[],incidents:items,authorizationCheckedAt:now,limit:100});},
 async getRecoveryDetail(id,a,t){verify(a,t);const i=selected(id);const d:RecoveryDetail={accountId:a,incident:i,recovery:i.recovery,sessionSlug:undefined,brief:(fixtureBriefs as Record<string,RecoveryBrief>)[id],authorizationCheckedAt:now,headObservation:{branch:"main",sha:i.currentHeadSha,comparison:"matched",checkedAt:now},evidence:[{id:"qa-e01",title:"Failed build log",sourceType:"ci_log",path:`github-actions/run/${i.workflowRunId}/job/17`,commitSha:i.headSha,retrievedAt:now,excerpt:"ENOENT: package.json not found under ./server"},{id:"qa-e02",title:"Observed workflow",sourceType:"repo_file",path:".github/workflows/ci.yml",commitSha:i.currentHeadSha??undefined,retrievedAt:now,excerpt:i.applicability==="current"?"working-directory: ./server":"working-directory: ./client"}]};return clone(d);},
 async saveRecoveryDecision(id,a,t,p){verify(a,t);const i=selected(id);const r=i.recovery;if(p.basis!==r.basis||p.version!==r.version||!r.availableDecisions.includes(p.decision))throw new RecoveryApiError(409);const entry={decision:p.decision,basis:p.basis,version:r.version+1,ownerNote:p.owner_note,note:p.note,recordedAt:now,failedSha:i.headSha,observedHeadSha:i.currentHeadSha??undefined};const next:RecoveryView={...r,version:r.version+1,decision:entry,history:[...r.history,entry]};i.recovery=next;return clone(next);},
 async downloadRecoveryHandoff(id,a,t){verify(a,t);const i=selected(id);return new Blob([`# Synthetic QA handoff\n${i.repositoryName} · ${i.recovery.decision?.decision??"unreviewed"}\nNo live provider or verified recovery.`],{type:"text/markdown"});}
};
function Fixture(){return <RecoveryDeskContent userId={account} ready getToken={async()=>token} transport={transport} allowSetup={false} fixture/>}
const queryClient=new QueryClient({defaultOptions:{queries:{retry:false}}});
createRoot(document.getElementById("root")!).render(<QueryClientProvider client={queryClient}><MemoryRouter initialEntries={["/incidents"]}><Routes><Route path="/incidents" element={<Fixture/>}/><Route path="/incidents/:incidentId" element={<Fixture/>}/></Routes></MemoryRouter></QueryClientProvider>);
