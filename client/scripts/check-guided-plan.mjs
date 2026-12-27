import assert from "node:assert/strict";
import {assemblePlan,PURPOSES} from "../src/pages/workflow-studio/guided-plan.ts";
import {validate,simulate} from "../src/pages/workflow-studio/model.ts";
import {DEFAULT_STANDARD,allowedByStandard,compileStandardDraft} from "../src/pages/workflow-studio/standards.ts";
let checks=0;const check=(f)=>{f();checks++};
for(const stack of ["node","python"])for(const p of PURPOSES)for(const requiredChecks of [["test"],["test","lint"],["test","build"],["test","lint","build"]])for(const maxSetupRetries of [0,1,2]){
 const standard={...DEFAULT_STANDARD,requiredChecks,maxSetupRetries};
 for(const retry of [0,1,2]){
  const answers={stack,purpose:p.id,retry};
  if(retry>maxSetupRetries){check(()=>assert.throws(()=>assemblePlan(answers,standard),/standard/));continue;}
  const plan=assemblePlan(answers,standard),g=plan.workflow;
  check(()=>assert.deepEqual(validate(g),[]));
  check(()=>assert.equal(allowedByStandard(g,standard),true));
  check(()=>assert.equal(g.stack,stack));
  check(()=>assert.ok([...new Set([...p.checks,...requiredChecks,"review","report"])].every(k=>g.steps.some(s=>s.id===k))));
  check(()=>assert.equal(g.steps.find(s=>s.id==="setup").retry,retry));
  check(()=>assert.equal(plan.reasons.length,g.steps.length));
  check(()=>assert.deepEqual(assemblePlan(answers,standard),plan));
  check(()=>assert.throws(()=>compileStandardDraft(g,standard,false)));
  check(()=>assert.match(compileStandardDraft(g,standard,true),/workflow_dispatch:/));
  check(()=>assert.equal(simulate(g,"clean").states.review,"review"));
 }
}
const plans=PURPOSES.map(p=>assemblePlan({stack:"node",purpose:p.id,retry:0},DEFAULT_STANDARD));
check(()=>assert.equal(new Set(plans.map(p=>JSON.stringify(p.workflow.edges))).size,3));
check(()=>assert.throws(()=>assemblePlan({stack:"other",purpose:"quality",retry:0},DEFAULT_STANDARD)));
check(()=>assert.throws(()=>assemblePlan({stack:"node",purpose:"deploy",retry:0},DEFAULT_STANDARD)));
check(()=>assert.throws(()=>assemblePlan({stack:"node",purpose:"quality",retry:-1},DEFAULT_STANDARD)));
check(()=>assert.throws(()=>assemblePlan({stack:"node",purpose:"quality",retry:0},{...DEFAULT_STANDARD,requireHumanReview:false})));
console.log(`Guided setup: ${checks} deterministic checks passed.`);
