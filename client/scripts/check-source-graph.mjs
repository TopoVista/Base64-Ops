import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {applyPatch} from "diff";
import {compareWorkflows,reviewText} from "../src/pages/workflow-studio/source-compare.ts";
import {SAMPLE,SAMPLE_ID,inspect,addDependency,digest} from "../src/pages/workflow-studio/source-graph.ts";
let count=0;const check=(fn)=>{fn();count++};
const baseline=inspect(SAMPLE);
check(()=>assert.equal(baseline.jobs.length,3));
check(()=>assert.deepEqual(baseline.layers,[["lint","test"],["build"]]));
check(()=>assert.equal(baseline.editBlocked,null));
const diff=addDependency(SAMPLE,"lint","build",SAMPLE_ID);
check(()=>assert.deepEqual(diff.after.jobs.find(j=>j.id==="build").needs,["test","lint"]));
check(()=>assert.deepEqual(diff.affected,["build"]));
check(()=>assert.equal(diff.candidate.replace(", lint]"," ]").replace("test ]","test]"),SAMPLE));
check(()=>assert.equal(diff.executed,false));
check(()=>assert.throws(()=>addDependency(SAMPLE,"build","test",SAMPLE_ID),/cycle/));
check(()=>assert.throws(()=>addDependency(SAMPLE,"test","build",SAMPLE_ID),/already/));
check(()=>assert.throws(()=>addDependency(SAMPLE,"lint","lint",SAMPLE_ID),/different/));
check(()=>assert.throws(()=>addDependency(SAMPLE,"lint","build",{...SAMPLE_ID,sha:"bad"}),/SHA/));
const inserted=addDependency(SAMPLE,"lint","test",SAMPLE_ID);
check(()=>assert.deepEqual(inserted.after.layers,[["lint"],["test"],["build"]]));
check(()=>assert.deepEqual(inserted.affected,["build","test"]));
check(()=>assert.equal(inserted.candidate.replace("    needs: [lint]\n",""),SAMPLE));
const comment=SAMPLE.replace("needs: [test]","needs: test # preserve this").replace("\n  lint:","\n  # keep comment\n  lint:");
const commentEdit=addDependency(comment,"lint","build",SAMPLE_ID);
check(()=>assert.equal(commentEdit.candidate,comment.replace("needs: test # preserve","needs: [test, lint] # preserve")));
const crlf=SAMPLE.replaceAll("\n","\r\n");
check(()=>assert.equal(addDependency(crlf,"lint","test",SAMPLE_ID).candidate.replace("    needs: [lint]\r\n",""),crlf));
for(const source of [SAMPLE.replace("needs: [test]","needs: [missing]"),SAMPLE.replace("needs: [test]","needs: [build]"),SAMPLE.replace("needs: [test]","needs: [test, test]"),SAMPLE.replace("needs: [test]","needs: [42]"),SAMPLE+"---\nfoo: bar\n",SAMPLE.replace("  lint:","  lint: &x"),SAMPLE.replace("needs: [test]","needs: *x"),SAMPLE.replace("needs: [test]","needs: [test]\n    needs: lint"),SAMPLE.replace("needs: [test]","needs: \u0024{{ matrix.name }}")]){
 check(()=>assert.throws(()=>inspect(source)));
}
for(const source of [SAMPLE.replace("    needs: [test]","    needs: [test]\n    if: always()"),SAMPLE.replace("contents: read","contents: write"),SAMPLE.replace("echo build fixture","echo deploy fixture"),SAMPLE.replace("    needs: [test]","    needs: [test]\n    strategy: {matrix: {version: [1, 2]}}"),SAMPLE.replace("    needs: [test]\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo build fixture","    needs: [test]\n    uses: ./.github/workflows/other.yml")]){
 check(()=>assert.ok(inspect(source).editBlocked));
 check(()=>assert.throws(()=>addDependency(source,"lint","build",SAMPLE_ID),/View only/));
}
const multiline=SAMPLE.replace("needs: [test]","needs:\n      - test # don't rewrite");
check(()=>assert.equal(inspect(multiline).jobs.length,3));
check(()=>assert.throws(()=>addDependency(multiline,"lint","build",SAMPLE_ID),/Only plain/));
check(()=>assert.throws(()=>inspect("x".repeat(65537))));
check(()=>assert.notEqual(diff.candidate,SAMPLE));
assert.notEqual(await digest(SAMPLE),await digest(diff.candidate));count++;
for(const original of [SAMPLE,crlf]){const result=addDependency(original,"lint","test",SAMPLE_ID);check(()=>assert.equal(applyPatch(original,result.patch),result.candidate));}
console.log("Source graph: "+count+" assertions passed.");

const snap=source=>({name:"review.yml",source});
const next=SAMPLE.replace("  test:\n","  test:\n    needs: [lint]\n");
const review=await compareWorkflows(snap(SAMPLE),snap(next));
check(()=>assert.equal(review.bytesChanged,true));
check(()=>assert.equal(review.providerVerified,false));
check(()=>assert.equal(review.executed,false));
check(()=>assert.equal(review.base.sha256.length,64));
check(()=>assert.equal(review.base.sha256,createHash("sha256").update(SAMPLE).digest("hex")));
check(()=>assert.deepEqual(review.changes.map(c=>[c.id,c.kind,c.fields]),[["test","modified",["needs"]]]));
check(()=>assert.deepEqual(review.edgesAdded,[{from:"lint",to:"test"}]));
check(()=>assert.deepEqual(review.edgesRemoved,[]));
check(()=>assert.deepEqual(review.impact,{base:["build","test"],head:["build","test"]}));
check(()=>assert.equal(review.triggerChanged,false));
check(()=>assert.doesNotMatch(JSON.stringify(review),/echo test fixture/));
check(()=>assert.doesNotMatch(reviewText(review),/echo test fixture/));
const comments=await compareWorkflows(snap(SAMPLE),snap(SAMPLE+"# comment only\n"));
check(()=>assert.equal(comments.bytesChanged,true));
check(()=>assert.deepEqual(comments.changes,[]));
const eventChange=await compareWorkflows(snap(SAMPLE),snap(SAMPLE.replace("workflow_dispatch","pull_request")));
check(()=>assert.equal(eventChange.triggerChanged,true));
check(()=>assert.deepEqual(eventChange.changes,[]));
for(const source of [
 SAMPLE.replace("  test:\n","  test:\n    if: always()\n"),
 SAMPLE.replace("  test:\n","  test:\n    strategy: {matrix: {node: [18,20]}}\n"),
 SAMPLE.replace("  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo test fixture","  test:\n    uses: ./.github/workflows/test.yml"),
]){
 const value=await compareWorkflows(snap(SAMPLE),snap(source));
 check(()=>assert.equal(value.impact,null));
 check(()=>assert.equal(value.changes.length,1));
}
for(const source of [SAMPLE.replace("needs: [test]","needs: [missing]"),SAMPLE.replace("  test:","  test: &alias"),SAMPLE.replace("  build:","  build:\n    needs: lint"),"name: malformed\njobs: [oops]"]){
 const value=await compareWorkflows(snap(SAMPLE),snap(source));
 check(()=>assert.equal(value.changes,null));
 check(()=>assert.equal(value.edgesAdded,null));
 check(()=>assert.equal(value.impact,null));
 check(()=>assert.equal(value.head.sha256.length,64));
}
const remove=await compareWorkflows(snap(next),snap(SAMPLE));
check(()=>assert.deepEqual(remove.edgesRemoved,[{from:"lint",to:"test"}]));
const inert=await compareWorkflows(snap(SAMPLE),snap(SAMPLE.replace("echo test fixture","echo UNIQUE_PRIVATE_RAW_VALUE")));
check(()=>assert.deepEqual(inert.changes.map(c=>c.fields),[["steps"]]));
check(()=>assert.doesNotMatch(JSON.stringify(inert),/UNIQUE_PRIVATE_RAW_VALUE/));
check(()=>assert.doesNotMatch(reviewText(inert),/UNIQUE_PRIVATE_RAW_VALUE/));
const pathFilterBase=SAMPLE.replace("on: [workflow_dispatch]","on:\n  pull_request:\n    paths: [src/**]");
const pathFilterHead=pathFilterBase.replace("src/**","src/**, docs/**");
const filterReview=await compareWorkflows(snap(pathFilterBase),snap(pathFilterHead));
check(()=>assert.deepEqual(filterReview.triggerChanges,[{event:"pull_request",kind:"modified",fields:["paths"]}]));
check(()=>assert.doesNotMatch(reviewText(filterReview),/docs\/\*\*/));
const sameTrigger=await compareWorkflows(snap(SAMPLE),snap(SAMPLE.replace("on: [workflow_dispatch]","on: workflow_dispatch")));
check(()=>assert.equal(sameTrigger.triggerChanged,false));
const changedPerm=await compareWorkflows(snap(SAMPLE),snap(SAMPLE.replace("contents: read","contents: write")));
check(()=>assert.deepEqual(changedPerm.workflowFieldsChanged,["permissions"]));
const extra=SAMPLE+"  docs:\n    runs-on: ubuntu-latest\n    steps: [{run: echo fixture}]\n";
const addJob=await compareWorkflows(snap(SAMPLE),snap(extra));
check(()=>assert.deepEqual(addJob.changes.map(c=>[c.id,c.kind]),[["docs","added"]]));
const removedJob=await compareWorkflows(snap(extra),snap(SAMPLE));
check(()=>assert.deepEqual(removedJob.changes.map(c=>[c.id,c.kind]),[["docs","removed"]]));
console.log("Source graph and read-only comparison: "+count+" assertions passed.");

// Original collaborator bank: static strings only, no workflow execution.
await import("./check-collaborator-fixtures.mjs");
