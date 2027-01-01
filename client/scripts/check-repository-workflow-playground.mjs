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
