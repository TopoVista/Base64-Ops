import assert from "node:assert/strict";
import { template, compileDraft, validate } from "../src/pages/workflow-studio/model.ts";
import { dependencyPlan } from "../src/pages/workflow-studio/dependency-plan.ts";

const base=template();
const expected={checks:[{id:"lint",needs:[],layer:1},{id:"test",needs:[],layer:1},{id:"build",needs:["lint","test"],layer:2}],layers:[["lint","test"],["build"]]};
assert.deepEqual(dependencyPlan(base),expected);
assert.deepEqual(dependencyPlan({...base,steps:[...base.steps].reverse(),edges:[...base.edges].reverse()}),expected);
assert.equal(dependencyPlan({...base,edges:base.edges.filter(e=>e.to!=="checkout")}),null);
assert.equal(dependencyPlan({...base,edges:[...base.edges,{from:"build",to:"lint"}]}),null);
assert.equal(dependencyPlan({...base,steps:[...base.steps,base.steps[0]]}),null);
assert.equal(dependencyPlan({...base,edges:[null]}),null);
assert.equal(dependencyPlan({...base,steps:[null]}),null);
assert.equal(dependencyPlan({...base,stack:"ruby"}),null);
const names=["lint","test","build"], pairs=names.flatMap(a=>names.filter(b=>a!==b).map(b=>({from:a,to:b})));
let graphs=0;
for(const stack of ["node","python"]){
 for(let subset=1;subset<8;subset++){
  const checks=names.filter((_,i)=>subset&(1<<i));
  for(let mask=0;mask<64;mask++){
   const relations=pairs.filter((p,i)=>(mask&(1<<i))&&checks.includes(p.from)&&checks.includes(p.to));
   // Include a shared preparation and report/review boundary; cycles must be rejected.
   const workflow={stack,steps:base.steps.filter(s=>!names.includes(s.id)||checks.includes(s.id)),edges:[
      {from:"trigger",to:"checkout"},{from:"checkout",to:"setup"},
      ...checks.map(to=>({from:"setup",to})),...relations,
      ...checks.map(from=>({from,to:"review"})),{from:"review",to:"report"}]};
   const plan=dependencyPlan(workflow);
   if(validate(workflow).length){assert.equal(plan,null);continue}
   assert.ok(plan);
   const yaml=compileDraft(workflow);
   const actual={};
   let job;
   for(const line of yaml.split("\n")){
    const found=line.match(/^  (lint|test|build):$/);
    if(found){job=found[1];actual[job]=[]}
    const needs=line.match(/^    needs: \[(.*)\]$/);
    if(needs&&job)actual[job]=needs[1].split(", ");
   }
   assert.deepEqual(plan.checks.map(c=>c.id),checks);
   assert.deepEqual(Object.fromEntries(plan.checks.map(c=>[c.id,c.needs])),actual);
   assert.equal(plan.layers.flat().length,checks.length);
   assert.equal(new Set(plan.layers.flat()).size,checks.length);
   for(const c of plan.checks)for(const upstream of c.needs)
      assert.ok(plan.checks.find(v=>v.id===upstream).layer<c.layer);
   assert.deepEqual(dependencyPlan({...workflow,steps:[...workflow.steps].reverse(),edges:[...workflow.edges].reverse()}),plan);
   graphs++;
  }
 }
}
console.log("Dependency planner checks passed:",graphs,"valid synthetic graphs; invalid graphs rejected.");
