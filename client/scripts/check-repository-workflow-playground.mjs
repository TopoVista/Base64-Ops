import assert from "node:assert/strict";
import { digest,SAMPLE } from "../src/pages/workflow-studio/source-graph.ts";
import { repositorySlug,verifyInventory,loadSnapshot,previewDependency,eligibleRetrySteps,previewRetry } from "../src/pages/session/repository-workflow-playground.ts";
const repo="example/repository",path=".github/workflows/ci.yml",headSha="a".repeat(40),blobSha="b".repeat(40);
const entry={path,blobSha};
const good={repository:repo,headSha,branch:"main",workflows:[entry],truncated:false};
const inventory=verifyInventory(good,repo);
assert.equal(repositorySlug("https://github.com/example/repository.git"),repo);
assert.throws(()=>repositorySlug("https://user:secret@github.com/example/repository"));
assert.throws(()=>verifyInventory({...good,repository:"other/repo"},repo));
assert.throws(()=>verifyInventory({...good,workflows:[entry,entry]},repo));
assert.throws(()=>verifyInventory({...good,workflows:[{...entry,path:"../secret.yml"}]},repo));
const snapshot={repository:repo,headSha,blobSha,branch:"main",path,content:SAMPLE,sha256:await digest(SAMPLE)};
const loaded=await loadSnapshot(snapshot,inventory,entry);
assert.equal(loaded.graph.jobs.length,3);
assert.equal(loaded.graph.edges.length,1);
const proposal=previewDependency(loaded,"lint","test");
assert.equal(proposal.source,"committed-workspace-snapshot");
assert.equal(proposal.headSha,headSha);
assert.equal(proposal.branch,"main");
assert.equal(proposal.repository,repo);
assert.equal(proposal.sha256,snapshot.sha256);
assert.match(proposal.patch,/\+    needs: \[lint\]/);
assert.deepEqual(proposal.affected,["build","test"]);
assert.equal(proposal.executed,false);
assert.equal(proposal.repositoryModified,false);
assert.equal(proposal.providerVerified,false);
assert.ok(!("content" in proposal));
for(const change of [{headSha:"c".repeat(40)},{branch:"other"},{repository:"other/repo"},{blobSha:"c".repeat(40)},{path:".github/workflows/other.yml"},{sha256:"c".repeat(64)},{content:SAMPLE+"\n"}]){
 await assert.rejects(loadSnapshot({...snapshot,...change},inventory,entry),/do not match/);
}
const complex=SAMPLE.replace("on: [workflow_dispatch]","on: [push]");
const readOnly=await loadSnapshot({...snapshot,content:complex,sha256:await digest(complex)},inventory,entry);
assert.ok(readOnly.graph.editBlocked);
assert.throws(()=>previewDependency(readOnly,"lint","test"),/View only/);
assert.throws(()=>previewDependency(loaded,"build","test"),/cycle/);
console.log("Repository workflow playground exact identity, bytes, unsupported edit and local proposal checks passed.");

const retrySource=SAMPLE.replace("echo lint fixture","npm ci --ignore-scripts");
const recoveryLoaded=await loadSnapshot({...snapshot,content:retrySource,sha256:await digest(retrySource)},inventory,entry);
assert.deepEqual(eligibleRetrySteps(recoveryLoaded),[{job:"lint",step:0}]);
const recovery=previewRetry(recoveryLoaded,{job:"lint",step:0},1);
assert.match(recovery.patch,/BASE64_INSTALL_POLICY/);
assert.match(recovery.patch,/BUDGET = 1/);
assert.deepEqual(recovery.affected,["lint"]);
assert.equal(recoveryLoaded.snapshot.content,retrySource);
assert.throws(()=>previewRetry(loaded,{job:"lint",step:0},1),/not eligible/);
assert.deepEqual(eligibleRetrySteps(readOnly),[]);
console.log("Bounded install recovery exact patch, one retry, unsupported and original source preservation passed.");

const {requestWorkflowSnapshot}=await import("../src/pages/session/workflow-snapshot-auth.ts");
const scope={accountId:"clerk-a",sessionOwnerId:"owner-a",slugId:"same-slug",branches:["main","agent/work"]};
const jwt=subject=>"header."+Buffer.from(JSON.stringify({sub:subject})).toString("base64url")+".signature";
const bound={...snapshot,...scope,branch:"main"};
let calls=0;
const respond=async(_url,opts)=>{
 calls++;assert.equal(opts.credentials,"omit");assert.equal(opts.cache,"no-store");
 assert.equal(opts.headers.Authorization,"Bearer "+jwt("clerk-a"));
 return new Response(JSON.stringify(bound));
};
assert.equal((await requestWorkflowSnapshot("https://api.invalid",scope,async()=>jwt("clerk-a"),"workflow-snapshots",undefined,respond)).sessionOwnerId,"owner-a");
let release;
const delayed=requestWorkflowSnapshot("https://api.invalid",scope,()=>new Promise(resolve=>{release=resolve}),"workflow-snapshots",undefined,respond);
release(jwt("clerk-b"));
await assert.rejects(delayed,/account changed/);
assert.equal(calls,1);
for(const change of [{accountId:"clerk-b"},{sessionOwnerId:"owner-b"},{slugId:"another"},{branch:"unrelated"}]){
 await assert.rejects(requestWorkflowSnapshot("https://api.invalid",scope,async()=>jwt("clerk-a"),"workflow-snapshot",undefined,async()=>new Response(JSON.stringify({...bound,...change}))),/account or expected branch changed/);
}
console.log("Owner/token race, same-slug tenant mismatch and expected branch validation passed.");

const {readFile}=await import("node:fs/promises");
const {verifyScenario,verifyNodeReview}=await import("../src/pages/session/workflow-scenario-model.ts");
const {requestWorkflowReview}=await import("../src/pages/session/workflow-snapshot-auth.ts");
const real=JSON.parse(await readFile(new URL("../qa/repository-playground-public.json",import.meta.url),"utf8"));
const realScope={accountId:"synthetic-clerk",sessionOwnerId:"synthetic",slugId:"c",branches:[real.branch]};
const realEntry={path:real.path,blobSha:real.blobSha};
const realInventory=verifyInventory({...real,workflows:[realEntry],truncated:false},real.repository);
const realLoaded=await loadSnapshot(real,realInventory,realEntry);
const realEnvelope={...real,accountId:realScope.accountId,sessionOwnerId:realScope.sessionOwnerId,slugId:realScope.slugId};
const realInput={outcomes:[{job:"backend",outcome:"failure"}],addDependency:{from:"backend",to:"frontend"}};
const decision=verifyScenario(realEnvelope,realScope,realLoaded,realInput);
assert.equal(decision.after.find(x=>x.id==="frontend").state,"blocked_by_prerequisite");
for(const change of [{executed:true},{commit_sha:"f".repeat(40)},{assumed_outcomes:[["backend","success"]]},{proposed_dependency:["frontend","backend"]},{mode:"runtime"},{before:real.simulation.before.map(x=>({...x,needs:["frontend"]}))}]){
 assert.throws(()=>verifyScenario({...realEnvelope,simulation:{...real.simulation,...change}},realScope,realLoaded,realInput),/did not match/);
}
for(const change of [{affected_jobs:[]},{affected_jobs:["backend","frontend"]},{before:real.simulation.before.map((x,i)=>i===0?{...x,declared_stage:0}:x)},{before:real.simulation.before.map((x,i)=>i===0?{...x,blocked_by:["frontend"]}:x)},{after:real.simulation.after.map(x=>x.id==="frontend"?{...x,awaiting:["backend"]}:x)}]){
 assert.throws(()=>verifyScenario({...realEnvelope,simulation:{...real.simulation,...change}},realScope,realLoaded,realInput),/did not match/);
}
for(const change of [{accountId:"other"},{sessionOwnerId:"other"},{slugId:"other"},{sha256:"a".repeat(64)}]){
 assert.throws(()=>verifyScenario({...realEnvelope,...change},realScope,realLoaded,realInput));
}
const fixtureNode=JSON.parse(await readFile(new URL("../qa/repository-playground-node.json",import.meta.url),"utf8"));
const nodeScope={...realScope,slugId:"d",branches:["main"]};const nodeEntry={path:fixtureNode.path,blobSha:fixtureNode.blobSha};
const nodeLoaded=await loadSnapshot(fixtureNode,verifyInventory({...fixtureNode,workflows:[nodeEntry],truncated:false},fixtureNode.repository),nodeEntry);
const nodeEnvelope={...fixtureNode,accountId:nodeScope.accountId,sessionOwnerId:nodeScope.sessionOwnerId,slugId:"d"};
const nodeResult=await verifyNodeReview(nodeEnvelope,nodeScope,nodeLoaded,"build","d","https://github.com/example/repo-d");
assert.equal(nodeResult.status,"proposed_not_executed");
assert.deepEqual(nodeResult.evidence_ids,["fixture-evidence"]);
assert.deepEqual(nodeResult.edit,{path:".github/workflows/base64-candidate-verify.yml",operation:"create",expected_original_hash:null,evidence_ids:["fixture-evidence"]});
const originalProposal=fixtureNode.proposal.proposal,originalEdit=originalProposal.edits[0];
for(const patch of [
 {evidence_ids:undefined},{evidence_ids:[]},{evidence_ids:["fixture-evidence","fixture-evidence"]},{evidence_ids:["wrong"]},{evidence_ids:["bad\nvalue"]},
 {edits:[{...originalEdit,evidence_ids:undefined}]},{edits:[{...originalEdit,evidence_ids:[]}]},{edits:[{...originalEdit,evidence_ids:["wrong"]}]},
 {edits:[{...originalEdit,evidence_ids:["fixture-evidence","fixture-evidence"]}]},{edits:[{...originalEdit,expected_original_hash:undefined}]},
 {edits:[{...originalEdit,expected_original_hash:"a".repeat(64)}]},
]){
 await assert.rejects(verifyNodeReview({...nodeEnvelope,proposal:{...fixtureNode.proposal,proposal:{...originalProposal,...patch}}},nodeScope,nodeLoaded,"build","d","https://github.com/example/repo-d"));
}
for(const badPath of ["../package.json","/package.json","a//package.json","a/./package.json","a/../package.json",".git/package.json","a\\package.json","a".repeat(513)+"/package.json"]){
 const receipts=fixtureNode.proposal.source_receipts.map((r,i)=>i===1?{...r,path:badPath}:i===2?{...r,path:badPath.replace(/package\.json$/,"package-lock.json")}:r);
 await assert.rejects(verifyNodeReview({...nodeEnvelope,proposal:{...fixtureNode.proposal,source_receipts:receipts}},nodeScope,nodeLoaded,"build","d","https://github.com/example/repo-d"));
}
await assert.rejects(verifyNodeReview({...nodeEnvelope,proposal:{...fixtureNode.proposal,unified_diff:fixtureNode.proposal.unified_diff.replace(/@@ -0,0 \+1,\d+ @@/,"@@ -0,0 +1,999 @@")}},nodeScope,nodeLoaded,"build","d","https://github.com/example/repo-d"));

for(const change of [{owner_id:"wrong"},{session_id:"wrong"},{source_job:"lint"},{status:"verified"},{coverage:"all_ci"},{unified_diff:fixtureNode.proposal.unified_diff.replace("npm ci","npm install")},{proposed_content_sha256:"d".repeat(64)}]){
 await assert.rejects(verifyNodeReview({...nodeEnvelope,proposal:{...fixtureNode.proposal,...change}},nodeScope,nodeLoaded,"build","d","https://github.com/example/repo-d"));
}
let tokenRelease;let postCalled=false;
const stalePost=requestWorkflowReview("https://api.invalid",realScope,()=>new Promise(resolve=>{tokenRelease=resolve}),"workflow-simulation",realInput,undefined,async()=>{postCalled=true;return new Response(JSON.stringify(realEnvelope))});
tokenRelease(jwt("other-clerk"));await assert.rejects(stalePost,/account changed/);assert.equal(postCalled,false);
const controller=new AbortController();controller.abort();
await assert.rejects(requestWorkflowReview("https://api.invalid",realScope,async()=>jwt(realScope.accountId),"workflow-simulation",realInput,controller.signal,async()=>{postCalled=true;return new Response(JSON.stringify(realEnvelope))}),/superseded/);
assert.equal(postCalled,false);
console.log("Actual pinned public simulation, local compiler receipt, malformed response and owner-bound POST checks passed.");
