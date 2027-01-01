import {reviewDeclaredReleaseV2 as review} from "../src/pages/release-desk/evidence-v2.mjs";
import assert from "node:assert/strict";
const A="a".repeat(40), B="b".repeat(40), at="2027-01-01T05:00:00.000Z";
const target={provider:"vercel",projectOrServiceId:"prj_demo",domain:"demo.example"};
const identity={kind:"check_run",appId:"app-ci",context:"tests"};
const c={id:"web",repoId:"repo-1",revision:A,target,requiredChecks:[identity],
deployment:{target,observedAt:at,complete:true,currentId:"dep-1",currentIdAtEnd:"dep-1",records:[{target,id:"dep-1",repoId:"repo-1",revision:A,state:"READY"}]},
ci:{repoId:"repo-1",revision:A,observedAt:at,complete:true,records:[{repoId:"repo-1",revision:A,identity,attempt:1,recordId:"check-1",state:"success"}]}};
const baseline={schemaVersion:2,releaseId:"rel-1",asOf:"2027-01-01T05:01:00.000Z",maxAgeSeconds:900,maxSkewSeconds:120,components:[c]};
let checks=0;
function test(name,modify,status){
  const x=JSON.parse(JSON.stringify(baseline));modify(x,x.components[0]);
  assert.equal(review(JSON.stringify(x)).status,status,name);checks++;
}
test("current alias exact + latest CI",()=>{},"matched");
test("latest READY not current alias",(_,c)=>{c.deployment.records.push({...c.deployment.records[0],id:"dep-2",revision:A});c.deployment.records[0].revision=B;},"drift");
test("alias missing",(_,c)=>{c.deployment=null;},"unknown");
test("complete no live",(_,c)=>{c.deployment.currentId=c.deployment.currentIdAtEnd=null;c.deployment.records=[];},"incomplete");
test("missing current record",(_,c)=>{c.deployment.records=[];},"unknown");
test("current target lookup incomplete",(_,c)=>{c.deployment.complete=false;},"unknown");
test("wrong target record",(_,c)=>{c.deployment.records[0].target.projectOrServiceId="foreign";},"unknown");
test("same SHA wrong repo on exact target",(_,c)=>{c.deployment.records[0].repoId="repo-2";},"drift");
test("image without source binding",(_,c)=>{c.deployment.records[0].repoId=null;c.deployment.records[0].revision=null;},"unknown");
test("stale",(_,c)=>{c.deployment.observedAt="2027-01-01T04:30:00.000Z";},"unknown");
test("future",(_,c)=>{c.deployment.observedAt="2027-01-01T05:02:00.000Z";},"unknown");
test("skew",(_,c)=>{c.deployment.observedAt="2027-01-01T04:55:00.000Z";},"unknown");
test("alias moved",(_,c)=>{c.deployment.currentIdAtEnd="dep-2";},"unknown");
test("conflicting same ID",(_,c)=>{c.deployment.records.push({...c.deployment.records[0],revision:B});},"unknown");
test("latest CI pending",(_,c)=>{c.ci.records.push({...c.ci.records[0],attempt:2,recordId:"check-2",state:"pending"});},"incomplete");
test("wrong CI app",(_,c)=>{c.ci.records[0].identity.appId="foreign";},"incomplete");
test("partial CI pagination",(_,c)=>{c.ci.complete=false;},"unknown");
test("ambiguous latest attempt",(_,c)=>{c.ci.records.push({...c.ci.records[0],recordId:"check-2",state:"failure"});},"unknown");
test("neutral not success",(_,c)=>{c.ci.records[0].state="other";},"incomplete");
test("drift dominates missing CI",(_,c)=>{c.deployment.records[0].revision=B;c.ci=null;},"drift");
test("explicit render live join not latest failed",(_,c)=>{const t={provider:"render",projectOrServiceId:"srv_demo",domain:null};c.target=t;c.deployment.target=t;c.deployment.records=[{target:t,id:"dep-1",repoId:"repo-1",revision:A,state:"live"},{target:t,id:"failed-latest",repoId:"repo-1",revision:B,state:"other"}];},"matched");
const raw=JSON.stringify(baseline);
assert.equal(review(raw).verification,"declared-import-not-independently-verified");checks++;
assert.throws(()=>review(raw.replace('"schemaVersion":2','"schemaVersion":1,"schemaVersion":2')),/Duplicate JSON member/);checks++;
assert.throws(()=>review(JSON.stringify({...baseline,unknown:1})),/unexpected/);checks++;
assert.throws(()=>review(" ".repeat(65537)),/64 KiB/);checks++;
console.log(checks+" exact v2 synthetic declared-evidence checks passed");
