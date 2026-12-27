import assert from "node:assert/strict";
import {template,removeStep,connect,addStep} from "../src/pages/workflow-studio/model.ts";
import {DEFAULT_STANDARD,parseStandard,importStandard,inspectStandard,allowedByStandard,compileStandardDraft,reviewPacket} from "../src/pages/workflow-studio/standards.ts";
let count=0;const check=(fn)=>{fn();count++};
for(const stack of ["node","python"]){
 const graph=template(stack);
 check(()=>assert.equal(allowedByStandard(graph,DEFAULT_STANDARD),true));
 check(()=>assert.throws(()=>compileStandardDraft(graph,DEFAULT_STANDARD,false),/Acknowledge/));
 check(()=>assert.match(compileStandardDraft(graph,DEFAULT_STANDARD,true),/external review still required/));
 check(()=>assert.deepEqual(reviewPacket(graph,DEFAULT_STANDARD).findings,inspectStandard(graph,DEFAULT_STANDARD)));
 check(()=>assert.equal(reviewPacket(graph,DEFAULT_STANDARD).providerPolicyApplied,false));
 check(()=>assert.equal(reviewPacket(graph,DEFAULT_STANDARD).ciExecuted,false));
 const missingLint=connect(removeStep(graph,"lint"),"setup","build");
 check(()=>assert.equal(allowedByStandard(missingLint,DEFAULT_STANDARD),false));
 check(()=>assert.throws(()=>compileStandardDraft(missingLint,DEFAULT_STANDARD,true),/blocked/));
 check(()=>assert.equal(allowedByStandard(missingLint,{...DEFAULT_STANDARD,requiredChecks:["test","build"]}),true));
 check(()=>assert.equal(reviewPacket(missingLint,DEFAULT_STANDARD).status,"blocked"));
 const missingReview=connect(removeStep(graph,"review"),"build","report");
 check(()=>assert.equal(allowedByStandard(missingReview,DEFAULT_STANDARD),false));
 check(()=>assert.equal(inspectStandard(missingReview,DEFAULT_STANDARD).find(x=>x.id==="review").status,"blocked"));
 const badRetry={...graph,steps:graph.steps.map(x=>x.id==="setup"?{...x,retry:2}:x)};
 check(()=>assert.equal(allowedByStandard(badRetry,DEFAULT_STANDARD),false));
 check(()=>assert.equal(allowedByStandard(badRetry,{...DEFAULT_STANDARD,maxSetupRetries:2}),true));
 const invalid=removeStep(graph,"build");
 check(()=>assert.equal(allowedByStandard(invalid,DEFAULT_STANDARD),false));
 check(()=>assert.equal(inspectStandard(invalid,DEFAULT_STANDARD).length,2));
 const fixed=connect(connect(addStep(invalid,"build"),"test","build"),"build","review");
 check(()=>assert.equal(allowedByStandard(connect(fixed,"lint","build"),DEFAULT_STANDARD),true));
}
for (const value of [null,[],{}, {...DEFAULT_STANDARD,version:2},{...DEFAULT_STANDARD,unknown:true},{...DEFAULT_STANDARD,requiredChecks:["lint"]},{...DEFAULT_STANDARD,requiredChecks:["test","test"]},{...DEFAULT_STANDARD,requiredChecks:["test","deploy"]},{...DEFAULT_STANDARD,maxSetupRetries:"1"},{...DEFAULT_STANDARD,maxSetupRetries:3},{...DEFAULT_STANDARD,requireHumanReview:false},{...DEFAULT_STANDARD,name:"<script>bad</script>"}]){
 check(()=>assert.throws(()=>parseStandard(value)));
 check(()=>assert.equal(allowedByStandard(template(),value),false));
}
check(()=>assert.throws(()=>importStandard(" ".repeat(4097))));
check(()=>assert.throws(()=>importStandard("invalid")));
check(()=>assert.deepEqual(importStandard(JSON.stringify(DEFAULT_STANDARD)),DEFAULT_STANDARD));
console.log(`Company standard: ${count} checks passed.`);
