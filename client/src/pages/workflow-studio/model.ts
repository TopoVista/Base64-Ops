import {retryInstallScript} from "./retry-policy.ts";
/** Local, declarative CI studio. No network, shell, repository or credential access. */
export const KINDS = ["trigger","checkout","setup","lint","test","build","review","report"] as const;
export type Kind = typeof KINDS[number];
export type Stack = "node" | "python";
export type Scenario = "clean" | "transient" | "persistent" | "assertion" | "unknown";
export type Phase = "queued" | "passed" | "recovered" | "blocked" | "skipped" | "review" | "reported";
export type Step = { id: Kind; retry: number };
export type Edge = { from: Kind; to: Kind };
export type Workflow = { stack: Stack; steps: Step[]; edges: Edge[] };
export type RecordEntry = { step: Kind; attempt: number; event: string; detail: string; ordinal: number };
export type Run = { scenario: Scenario; states: Partial<Record<Kind, Phase>>; records: RecordEntry[]; result: "passed"|"recovered"|"blocked"|"review"; retries: number };
export const SCENARIOS = [
  { id: "transient", label: "Transient dependency outage", detail: "Setup returns a simulated temporary failure, then succeeds." },
  { id: "clean", label: "Healthy run", detail: "All configured checks succeed in the fixture." },
  { id: "persistent", label: "Persistent dependency outage", detail: "Setup continues failing and exhausts the retry limit." },
  { id: "assertion", label: "Assertion failure", detail: "A deterministic test fails; there is no automatic retry." },
  { id: "unknown", label: "Unclassified build failure", detail: "An unknown failure stops rather than guessing." },
] as const;
export const LABELS: Record<Kind, {name:string; subtitle:string; group:string}> = {
 trigger:{name:"Pull request",subtitle:"CI trigger",group:"Trigger"},
 checkout:{name:"Checkout source",subtitle:"Read-only source",group:"Preparation"},
 setup:{name:"Install dependencies",subtitle:"Runtime + lockfile",group:"Preparation"},
 lint:{name:"Lint",subtitle:"Static checks",group:"Checks"},
 test:{name:"Test suite",subtitle:"Regression checks",group:"Checks"},
 build:{name:"Build",subtitle:"Compilation check",group:"Checks"},
 review:{name:"Human review",subtitle:"Decision boundary",group:"Control"},
 report:{name:"Run report",subtitle:"Evidence and outcome",group:"Control"},
};
const checks: Kind[] = ["lint","test","build"];
const allowed: Record<Kind,Kind[]> = {
 trigger: ["checkout"], checkout:["setup"], setup:["lint","test","build","review","report"],
 lint:["test","build","review","report"], test:["lint","build","review","report"],
 build:["lint","test","review","report"], review:["report"], report:[],
};
export function template(stack: Stack = "node"): Workflow {
 const steps:Step[] = KINDS.map(id=>({id,retry:id==="setup"?1:0}));
 return {stack,steps,edges:[
  {from:"trigger",to:"checkout"},{from:"checkout",to:"setup"},{from:"setup",to:"lint"},{from:"setup",to:"test"},
  {from:"lint",to:"build"},{from:"test",to:"build"},{from:"build",to:"review"},{from:"review",to:"report"}
 ]};
}
export function order(workflow:Workflow):Kind[] | null {
 const ids=workflow.steps.map(s=>s.id),seen=new Set<Kind>(),out:Kind[]=[];
 while(out.length<ids.length){const next=ids.find(id=>!seen.has(id)&&workflow.edges.filter(e=>e.to===id).every(e=>seen.has(e.from)));
  if(!next)return null; seen.add(next);out.push(next);
 } return out;
}
function reachable(workflow:Workflow, from:Kind, to:Kind):boolean{
 const seen=new Set<Kind>([from]),q=[from];while(q.length){const x=q.shift()!;for(const e of workflow.edges.filter(e=>e.from===x)){if(e.to===to)return true;if(!seen.has(e.to)){seen.add(e.to);q.push(e.to)}}}return false;
}
export function validate(workflow:Workflow):string[]{
 if(!workflow||!["node","python"].includes(workflow.stack)||!Array.isArray(workflow.steps)||!Array.isArray(workflow.edges))return ["Unsupported workflow format."];
 if(workflow.steps.length>8||workflow.edges.length>20)return ["Workflow exceeds studio limits."];
 const errors:string[]=[],ids=new Set(workflow.steps.map(s=>s.id)),edgeIds=new Set<string>();
 if(ids.size!==workflow.steps.length||workflow.steps.some(s=>!KINDS.includes(s.id)))return ["Each step must be a unique supported kind."];
 if(workflow.steps.some(s=>!Number.isInteger(s.retry)||s.retry<0||s.retry>2||(s.id!=="setup"&&s.retry!==0)))errors.push("Only setup supports up to two bounded transient retries.");
 const required:Kind[]=["trigger","checkout","setup","report"];
 for(const kind of required)if(!ids.has(kind))errors.push(`Add ${LABELS[kind].name}.`);
 if(!checks.some(k=>ids.has(k)))errors.push("Add at least one CI check.");
 for(const e of workflow.edges){const key=`${e.from}:${e.to}`;if(!ids.has(e.from)||!ids.has(e.to)||!allowed[e.from]?.includes(e.to)||edgeIds.has(key))errors.push("Remove an invalid or repeated connection.");edgeIds.add(key)}
 const has=(from:Kind,to:Kind)=>workflow.edges.some(e=>e.from===from&&e.to===to);
 if(!has("trigger","checkout")||!has("checkout","setup"))errors.push("Connect trigger → checkout → setup.");
 if(!order(workflow))errors.push("Remove circular dependencies.");
 for(const step of workflow.steps){
  if(checks.includes(step.id)&&!reachable(workflow,"setup",step.id))errors.push(`Connect setup to ${LABELS[step.id].name}.`);
  if(step.id!=="report"&&!reachable(workflow,step.id,"report"))errors.push(`Connect ${LABELS[step.id].name} to the run report.`);
  if(ids.has("review")&&checks.includes(step.id)&&!reachable(workflow,step.id,"review"))errors.push(`Connect ${LABELS[step.id].name} to human review.`);
 }
 return [...new Set(errors)];
}
export function connect(workflow:Workflow, from:Kind,to:Kind):Workflow{
 if(!workflow.steps.some(s=>s.id===from)||!workflow.steps.some(s=>s.id===to)||!allowed[from]?.includes(to))throw Error("That connection is not supported.");
 if(workflow.edges.some(e=>e.from===from&&e.to===to))throw Error("That connection already exists.");
 const next={...workflow,edges:[...workflow.edges,{from,to}]};if(next.edges.length>20||!order(next))throw Error("The connection would create a cycle or exceed limits.");return next;
}
export function removeStep(workflow:Workflow,id:Kind):Workflow{
 if(["trigger","checkout","setup","report"].includes(id))throw Error("Core steps cannot be removed.");
 return {...workflow,steps:workflow.steps.filter(s=>s.id!==id),edges:workflow.edges.filter(e=>e.from!==id&&e.to!==id)};
}
export function addStep(workflow:Workflow,id:Kind):Workflow{
 if(!checks.includes(id)&&id!=="review")throw Error("This step is not optional.");
 if(workflow.steps.some(s=>s.id===id))throw Error("Step already exists.");
 return {...workflow,steps:[...workflow.steps,{id,retry:0}]};
}
export function simulate(workflow:Workflow, scenario:Scenario):Run{
 const errs=validate(workflow);if(errs.length)throw Error(errs.join(" "));
 if(!SCENARIOS.some(s=>s.id===scenario))throw Error("Unknown fixture.");
 const fault = scenario==="assertion"?"test":scenario==="unknown"?"build":scenario==="clean"?null:"setup";
 if(fault&&!workflow.steps.some(s=>s.id===fault))throw Error("The selected fixture requires the corresponding step.");
 const states:Run["states"]={},records:RecordEntry[]=[];let retries=0,blocked=false,review=false,recovered=false;
 const add=(step:Kind,attempt:number,event:string,detail:string)=>records.push({step,attempt,event,detail,ordinal:records.length+1});
 for(const id of order(workflow)!){
  const deps=workflow.edges.filter(e=>e.to===id).map(e=>states[e.from]);
  if(id==="report"){states[id]="reported";add(id,0,"Report compiled","Captured local fixture outcomes, including blocked and skipped steps. No command ran.");continue}
  if(deps.some(s=>s==="blocked"||s==="skipped"||s==="review")){states[id]="skipped";add(id,0,"Skipped","Upstream checks were not complete.");continue}
  if(id==="review"){states[id]="review";review=true;add(id,0,"Human review required","Local check evidence only. No code change or deployment approval is implied.");continue}
  const step=workflow.steps.find(s=>s.id===id)!;
  for(let attempt=1;attempt<=3;attempt++){
   add(id,attempt,"Observe",`Read synthetic fixture outcome for ${LABELS[id].name}.`);
   const fails=id===fault&&(scenario!=="transient"||attempt===1);
   if(!fails){states[id]=attempt>1?"recovered":"passed";recovered ||= attempt>1;add(id,attempt,"Verify",attempt>1?"Fresh fixture observation passed after bounded retry.":"Fixture observation passed.");break}
   const transient=id==="setup"&&(scenario==="transient"||scenario==="persistent");add(id,attempt,"Diagnose",transient?"Known temporary dependency service failure.":scenario==="assertion"?"Assertion failure. No automatic retry.":"Unknown failure. No automatic retry.");
   if(transient&&attempt<=step.retry){retries++;add(id,attempt,"Retry scheduled","Retry the idempotent synthetic setup check; no network or shell action.");continue}
   states[id]="blocked";blocked=true;add(id,attempt,"Stop",transient?"Retry budget exhausted; request operator review.":"Stop and send evidence for operator review.");break;
  }
 }
 return {scenario,states,records,result:blocked?"blocked":review?"review":recovered?"recovered":"passed",retries};
}
export function compileDraft(workflow:Workflow):string {
 const errors=validate(workflow);if(errors.length)throw Error(errors.join(" "));
 // Deliberately manual-only and read-only. No model-derived text, shell/URL inputs,
 // repository data, secrets, deployments or approval bypass are emitted.
 const stack=workflow.stack;
 const retryBudget=workflow.steps.find(step=>step.id==="setup")!.retry;
 const checksPresent=checks.filter(k=>workflow.steps.some(s=>s.id===k));
 const commands:Record<Stack,Record<string,string>>={node:{lint:"npm run lint",test:"npm test",build:"npm run build"},python:{lint:"python -m ruff check .",test:"python -m pytest",build:"python -m compileall -q ."}};
 const lines=["# DRAFT: review package scripts and dependencies before adoption.","# Manual trigger only; each check job independently installs dependencies and applies its retry budget.","# Node install scripts disabled; Python wheel-only. Incompatible dependencies may fail; review before adoption.","# Install logs suppressed; no credential injection.","name: Base64 review CI","on:","  workflow_dispatch:","permissions:","  contents: read","jobs:"];
 for(const id of checksPresent){
  const upstream=checksPresent.filter(x=>x!==id&&reachable(workflow,x,id));
  lines.push(`  ${id}:`,"    runs-on: ubuntu-latest","    timeout-minutes: 15");
  if(upstream.length)lines.push(`    needs: [${upstream.join(", ")}]`);
  lines.push("    steps:","      - uses: actions/checkout@v4","        with:","          persist-credentials: false");
  if(stack==="node")lines.push("      - uses: actions/setup-node@v4","        with:","          node-version: '22'");
  else lines.push("      - uses: actions/setup-python@v5","        with:","          python-version: '3.12'");
  lines.push("      - name: Install dependencies with bounded recovery", "        timeout-minutes: 6", "        shell: bash", "        run: |", ...retryInstallScript(stack,retryBudget).split("\n").map(line=>"          "+line));
  lines.push(`      - run: ${commands[stack][id]}`);
 }
 return lines.join("\n")+"\n";
}
