import assert from "node:assert/strict";
import {template, validate, connect, removeStep, addStep, simulate, compileDraft, SCENARIOS} from "../src/pages/workflow-studio/model.ts";
let count=0;const check=(f)=>{f();count++};
for(const stack of ["node","python"]){
 const graph=template(stack);
 check(()=>assert.deepEqual(validate(graph),[]));
 check(()=>assert.equal(graph.steps.length,8));
 check(()=>assert.equal(graph.edges.length,8));
 check(()=>assert.match(compileDraft(graph),/workflow_dispatch:/));
 check(()=>assert.match(compileDraft(graph),/contents: read/));
 check(()=>assert.match(compileDraft(graph),/persist-credentials: false/));
 check(()=>assert.doesNotMatch(compileDraft(graph),/pull_request_target|secrets\.|write-all|deploy|actions: write/));
 check(()=>assert.match(compileDraft(graph),/needs: \[lint, test\]/));
 check(()=>assert.equal(compileDraft(graph),compileDraft(graph)));
 for(const scenario of SCENARIOS){
  const before=JSON.stringify(graph), run=simulate(graph,scenario.id);
  check(()=>assert.equal(JSON.stringify(graph),before));
  check(()=>assert.deepEqual(run,simulate(graph,scenario.id)));
  check(()=>assert.equal(run.states.report,"reported"));
  check(()=>assert.ok(run.records.length<80));
  check(()=>assert.ok(run.records.every((e,i)=>e.ordinal===i+1)));
 }
 const happy=simulate(graph,"clean"), recovered=simulate(graph,"transient"), stopped=simulate(graph,"persistent"), assertion=simulate(graph,"assertion"), unknown=simulate(graph,"unknown");
 check(()=>assert.equal(happy.result,"review"));
 check(()=>assert.equal(recovered.states.setup,"recovered"));
 check(()=>assert.equal(recovered.retries,1));
 check(()=>assert.ok(recovered.records.some(e=>e.step==="setup"&&e.event==="Verify"&&e.attempt===2)));
 check(()=>assert.equal(stopped.states.setup,"blocked"));
 check(()=>assert.equal(stopped.states.test,"skipped"));
 check(()=>assert.equal(stopped.result,"blocked"));
 check(()=>assert.equal(assertion.retries,0));
 check(()=>assert.equal(assertion.states.test,"blocked"));
 check(()=>assert.equal(assertion.states.build,"skipped"));
 check(()=>assert.equal(unknown.states.build,"blocked"));
 check(()=>assert.equal(unknown.retries,0));
 for(const budget of [0,1,2]){
  const g={...graph,steps:graph.steps.map(s=>s.id==="setup"?{...s,retry:budget}:s)};
  check(()=>assert.equal(simulate(g,"persistent").retries,budget));
  check(()=>assert.equal(simulate(g,"persistent").records.filter(e=>e.step==="setup"&&e.event==="Observe").length,budget+1));
 }
 check(()=>assert.throws(()=>connect(graph,"review","build")));
 check(()=>assert.throws(()=>connect(graph,"setup","lint")));
 const cyclic=connect(graph,"lint","test");
 check(()=>assert.throws(()=>connect(cyclic,"test","lint"),/cycle/));
 check(()=>assert.throws(()=>removeStep(graph,"setup")));
 const removed=removeStep(graph,"build");
 check(()=>assert.ok(validate(removed).length));
 check(()=>assert.throws(()=>simulate(removed,"clean")));
 check(()=>assert.throws(()=>compileDraft(removed)));
 const readded=connect(connect(addStep(removed,"build"),"test","build"),"build","review");
 const ready=connect(readded,"lint","build");
 check(()=>assert.deepEqual(validate(ready),[]));
 check(()=>assert.throws(()=>addStep(ready,"review")));
 check(()=>assert.throws(()=>simulate(graph,"arbitrary")));
 const withBadRetries={...graph,steps:graph.steps.map(s=>s.id==="test"?{...s,retry:1}:s)};
 check(()=>assert.ok(validate(withBadRetries).some(x=>x.includes("retry")||x.includes("retries"))));
}
console.log(`Workflow studio: ${count} assertions passed.`);
