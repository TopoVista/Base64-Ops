import {reviewDeclaredReleaseV2 as review} from "../src/pages/release-desk/evidence-v2.mjs";
import assert from "node:assert/strict";
const A="a".repeat(40), B="b".repeat(40), at="2027-01-01T05:00:00.000Z";
const target={provider:"vercel",projectOrServiceId:"prj_demo",domain:"demo.example"};
const identity={kind:"check_run",appId:"app-ci",context:"tests"};
const c={id:"web",repoId:"repo-1",revision:A,target,requiredChecks:[identity],
deployment:{target,observedAt:at,complete:true,currentId:"dep-1",currentIdAtEnd:"dep-1",records:[{target,id:"dep-1",repoId:"repo-1",revision:A,state:"READY"}]},
ci:{repoId:"repo-1",revision:A,observedAt:at,complete:true,ordering:"declared-authoritative",records:[{repoId:"repo-1",revision:A,identity,ordinal:1,recordId:"check-1",state:"success"}]}};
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

test("latest CI pending",(_,c)=>{c.ci.records.push({...c.ci.records[0],ordinal:2,recordId:"check-2",state:"pending"});},"incomplete");
test("wrong CI app",(_,c)=>{c.ci.records[0].identity.appId="foreign";},"incomplete");
test("partial CI pagination",(_,c)=>{c.ci.complete=false;},"unknown");

test("neutral not success",(_,c)=>{c.ci.records[0].state="other";},"incomplete");
test("drift dominates missing CI",(_,c)=>{c.deployment.records[0].revision=B;c.ci=null;},"drift");
test("explicit render live join not latest failed",(_,c)=>{const t={provider:"render",projectOrServiceId:"srv_demo",domain:null};c.target=t;c.deployment.target=t;c.deployment.records=[{target:t,id:"dep-1",repoId:"repo-1",revision:A,state:"live"},{target:t,id:"failed-latest",repoId:"repo-1",revision:B,state:"other"}];},"matched");
function renderLookup(c){const t={provider:"render",projectOrServiceId:"srv_demo",domain:null};c.target=t;c.deployment.target=t;c.deployment.records=[{target:t,id:"dep-1",repoId:"repo-1",revision:A,state:"live"}];}
test("Render simultaneous in-scope live IDs refused despite matching selection",(_,c)=>{renderLookup(c);c.deployment.records.push({...c.deployment.records[0],id:"dep-2",revision:B});},"unknown");
test("Render simultaneous same-revision live IDs also contradictory",(_,c)=>{renderLookup(c);c.deployment.records.push({...c.deployment.records[0],id:"dep-2"});},"unknown");
test("Render null selected with live record contradictory",(_,c)=>{renderLookup(c);c.deployment.currentId=c.deployment.currentIdAtEnd=null;},"unknown");
test("Render selected ID not the declared live ID",(_,c)=>{renderLookup(c);c.deployment.currentId=c.deployment.currentIdAtEnd="dep-2";c.deployment.records.push({...c.deployment.records[0],id:"dep-2",state:"other"});},"unknown");
test("Render genuinely absent live record with null selection",(_,c)=>{renderLookup(c);c.deployment.currentId=c.deployment.currentIdAtEnd=null;c.deployment.records[0].state="other";},"incomplete");
test("Render foreign service live record does not contradict scoped selection",(_,c)=>{renderLookup(c);c.deployment.records.push({...c.deployment.records[0],target:{provider:"render",projectOrServiceId:"srv_foreign",domain:null},id:"dep-2",revision:B});},"matched");
test("Vercel multiple READY records preserve explicit domain alias selection",(_,c)=>{c.deployment.records.push({...c.deployment.records[0],id:"dep-2",revision:B});},"matched");
test("unproven cross-run ordering",(_,c)=>{c.ci.ordering="unknown";},"unknown");

test("distinct aliases same project, consistent shared CI record",(x,c)=>{const other=JSON.parse(JSON.stringify(c));other.id="worker";other.target.domain="worker.example";other.deployment.target.domain="worker.example";other.deployment.records[0].target.domain="worker.example";x.components.push(other);},"matched");
const raw=JSON.stringify(baseline);
function refuse(name,modify,pattern){const x=JSON.parse(raw);modify(x,x.components[0]);assert.throws(()=>review(JSON.stringify(x)),pattern,name);checks++;}
refuse("conflicting same ID",(_,c)=>{c.deployment.records.push({...c.deployment.records[0],revision:B});},/Conflicting deployment ID binding/);
refuse("ambiguous latest ordinal",(_,c)=>{c.ci.records.push({...c.ci.records[0],recordId:"check-2",state:"failure"});},/Conflicting CI ordinal binding/);
refuse("ambiguous earlier ordinal refused",(_,c)=>{c.ci.records.push({...c.ci.records[0],recordId:"check-2"},{...c.ci.records[0],recordId:"check-3",ordinal:2});},/Conflicting CI ordinal binding/);
function otherAlias(x,c){const other=JSON.parse(JSON.stringify(c));other.id="worker";other.target.domain="worker.example";other.deployment.target.domain="worker.example";other.deployment.records[0].target.domain="worker.example";x.components.push(other);return other;}
refuse("same Vercel deployment ID across aliases contradictory revision",(x,c)=>{const other=otherAlias(x,c);other.revision=B;other.deployment.records[0].revision=B;other.ci.revision=B;other.ci.records[0].revision=B;other.ci.records[0].recordId="check-2";},/Conflicting deployment ID binding/);
refuse("same Vercel deployment ID across aliases contradictory repository",(x,c)=>{const other=otherAlias(x,c);other.repoId="repo-2";other.deployment.records[0].repoId="repo-2";other.ci.repoId="repo-2";other.ci.records[0].repoId="repo-2";other.ci.records[0].recordId="check-2";},/Conflicting deployment ID binding/);
refuse("same exact CI ordinal different record at same observedAt",(x,c)=>{const other=otherAlias(x,c);other.ci.records[0].recordId="check-2";},/Conflicting CI ordinal binding/);
test("shared deployment binding permits mutable state but not false match",(x,c)=>{const other=otherAlias(x,c);other.deployment.records[0].state="other";},"unknown");
refuse("duplicate Vercel target despite distinct IDs/revisions",(x,c)=>{const other=JSON.parse(JSON.stringify(c));other.id="web2";other.revision=B;other.deployment.records[0].revision=B;other.ci.revision=B;other.ci.records[0].revision=B;other.ci.records[0].recordId="check-2";x.components.push(other);},/Duplicate target binding/);
refuse("same Vercel alias across projects",(x,c)=>{const other=JSON.parse(JSON.stringify(c));other.id="web2";other.target.projectOrServiceId="prj_other";x.components.push(other);},/Duplicate target binding/);
refuse("duplicate Render service despite distinct IDs",(x,c)=>{c.target={provider:"render",projectOrServiceId:"srv_demo",domain:null};const other=JSON.parse(JSON.stringify(c));other.id="worker";x.components.push(other);},/Duplicate target binding/);
refuse("noncanonical trailing dot alias",(_,c)=>{c.target.domain="demo.example.";},/Canonical domain/);
refuse("recordId reused across identities",(_,c)=>{c.ci.records.push({...c.ci.records[0],identity:{...identity,context:"other"}});},/CI record identity/);
refuse("recordId reused across distinct components with conflict",(x,c)=>{const other=JSON.parse(JSON.stringify(c));other.id="worker";other.target.domain="worker.example";other.ci.records[0].identity.context="different";x.components.push(other);},/CI record identity/);
function crossLookup(x,c){const other=otherAlias(x,c);const lint={...identity,context:"lint"};other.requiredChecks=[lint];other.ci.records.push({...other.ci.records[0],identity:lint,recordId:"lint-1"});other.ci.records.push({...other.ci.records[0],ordinal:2,recordId:"check-2",state:"failure"});return other;}
test("other complete lookup exposes later failed required check",crossLookup,"unknown");
{const x=JSON.parse(raw);crossLookup(x,x.components[0]);const r=review(JSON.stringify(x));assert.equal(r.components[0].ci.state,"unknown");assert.equal(r.components[1].ci.state,"matched");assert.equal(r.components[0].ci.reason.includes("newer or known ordinal"),true);checks+=3;}
test("independently scoped repository and SHA do not override", (x,c)=>{const other=crossLookup(x,c);other.repoId="repo-2";other.revision=B;other.deployment.currentId=other.deployment.currentIdAtEnd="dep-2";other.deployment.records[0].id="dep-2";other.deployment.records[0].repoId="repo-2";other.deployment.records[0].revision=B;other.ci.repoId="repo-2";other.ci.revision=B;for(const row of other.ci.records){row.repoId="repo-2";row.revision=B;row.recordId="other-"+row.recordId;}},"matched");
assert.equal(review(raw).verification,"declared-import-not-independently-verified");checks++;
assert.throws(()=>review(raw.replace('"schemaVersion":2','"schemaVersion":1,"schemaVersion":2')),/Duplicate JSON member/);checks++;
assert.throws(()=>review(JSON.stringify({...baseline,unknown:1})),/unexpected/);checks++;
assert.throws(()=>review(" ".repeat(65537)),/64 KiB/);checks++;
console.log(checks+" exact v2 synthetic declared-evidence checks passed");
