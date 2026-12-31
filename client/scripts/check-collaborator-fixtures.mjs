/* Original collaborator fixtures are JSON strings. Parse/compare only; never run workflows,
   evaluate expressions, resolve reusable references, or contact GitHub. */
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {createHash} from "node:crypto";
import {compareWorkflows,reviewText} from "../src/pages/workflow-studio/source-compare.ts";
import {inspect} from "../src/pages/workflow-studio/source-graph.ts";

const bank=JSON.parse(await readFile(new URL("../tests/fixtures/workflow-compare-collaborator-bank.json",import.meta.url),"utf8"));
const sortIds=items=>[...items].sort();
const pairKeys=pairs=>pairs.map(pair=>pair.join("\u0000")).sort();
const edgePairs=edges=>edges.map(edge=>[edge.from,edge.to]);
const directDelta=(from,to)=>{const fromSet=new Set(pairKeys(from));return to.filter(pair=>!fromSet.has(pair.join("\u0000")));};
const equalPairs=(actual,expected,label)=>assert.deepEqual(pairKeys(actual),pairKeys(expected),label);
const snap=source=>({name:"collaborator-fixture.yml",source});
const digest=source=>createHash("sha256").update(source,"utf8").digest("hex");
const fullyWithheld=new Set(["F14","F20"]); // schedule array unsupported; dangling graph invalid
const impactWithheld=new Set(["F15","F16","F17","F18","F19"]); // conditional/matrix/reusable
let checks=0;
function check(fn){fn();checks++;}
function pairs(jobs,edges){
 const outgoing=new Map(jobs.map(id=>[id,[]]));
 for(const [from,to] of edges)outgoing.get(from).push(to);
 const result=[];
 for(const from of jobs){
  const seen=new Set(),queue=[...outgoing.get(from)];
  while(queue.length){const current=queue.shift();if(seen.has(current))continue;seen.add(current);queue.push(...outgoing.get(current));}
  for(const to of seen)if(to!==from)result.push([from,to]);
 }
 return result;
}
function compareGraph(actual,expected){
 check(()=>assert.deepEqual(sortIds(actual.jobs.map(j=>j.id)),sortIds(expected.declared_job_ids)));
 check(()=>equalPairs(edgePairs(actual.edges),expected.declared_edges,"declared edges"));
 check(()=>assert.deepEqual(Object.fromEntries(actual.jobs.map(j=>[j.id,sortIds(j.needs)])),Object.fromEntries(Object.entries(expected.normalized_needs_by_job).map(([id,needs])=>[id,sortIds(needs)]))));
 check(()=>equalPairs(pairs(actual.jobs.map(j=>j.id),edgePairs(actual.edges)),expected.known_declared_downstream_pairs,"static nonreflexive downstream pairs"));
}
function expectedModified(expected){
 const rows=[];
 for(const id of expected.before.declared_job_ids.filter(id=>expected.after.declared_job_ids.includes(id))){
  const keys=[...(expected.changed_job_top_level_keys[id]??[])];
  if(JSON.stringify(sortIds(expected.before.normalized_needs_by_job[id]))!==JSON.stringify(sortIds(expected.after.normalized_needs_by_job[id])))keys.push("needs");
  if(keys.length)rows.push([id,sortIds(keys)]);
 }
 return rows.sort((a,b)=>a[0].localeCompare(b[0]));
}
function expectedImpact(side,changed){
 const found=new Set(changed.filter(id=>side.declared_job_ids.includes(id)));
 for(const [from,to] of side.known_declared_downstream_pairs)if(changed.includes(from))found.add(to);
 return sortIds(found);
}
function checkSummary(actual,expected){
 check(()=>assert.equal(actual.error,null));
 check(()=>assert.deepEqual(sortIds(actual.events),sortIds(Object.keys(expected.triggers))));
 compareGraph(actual,expected);
}
function withheld(review){
 for(const key of ["changes","edgesAdded","edgesRemoved","triggerChanged","triggerChanges","otherWorkflowFieldsChanged","workflowFieldsChanged","impact"]){
  check(()=>assert.equal(review[key],null,key+" must remain unknown"));
 }
 check(()=>assert.match(review.limitations.join(" "),/withheld/i));
}
function triggerChanges(review,expected){
 for(const [kind,ids] of [["added",expected.trigger_delta.added],["removed",expected.trigger_delta.removed],["modified",expected.trigger_delta.changed]]){
  check(()=>assert.deepEqual(sortIds(review.triggerChanges.filter(change=>change.kind===kind).map(change=>change.event)),sortIds(ids),kind+" trigger events"));
 }
 check(()=>assert.equal(review.triggerChanged,Boolean(expected.trigger_delta.added.length+expected.trigger_delta.removed.length+expected.trigger_delta.changed.length)));
 for(const changed of review.triggerChanges){
  const old=expected.before.triggers[changed.event],next=expected.after.triggers[changed.event];
  const expectedFields=changed.kind==="added"?Object.keys(next??{}):changed.kind==="removed"?Object.keys(old??{}):
    [...new Set([...Object.keys(old??{}),...Object.keys(next??{})])].filter(key=>JSON.stringify(old?.[key])!==JSON.stringify(next?.[key]));
  check(()=>assert.deepEqual(sortIds(changed.fields),sortIds(expectedFields.length||changed.kind!=="modified"?expectedFields:["configuration"])));
 }
}

assert.equal(bank.fixtures.length,20);
assert.equal(new Set(bank.fixtures.map(f=>f.id)).size,20);
const failures=[];
const counts={complete:0,declaredOnly:0,withheld:0};
for(const fixture of bank.fixtures){
 try{
  const expected=fixture.expected,review=await compareWorkflows(snap(fixture.before_yaml),snap(fixture.after_yaml));
  check(()=>assert.equal(review.scope,"local-declarations-only"));
  check(()=>assert.equal(review.executed,false));
  check(()=>assert.equal(review.providerVerified,false));
  check(()=>assert.equal(review.base.sha256,digest(fixture.before_yaml)));
  check(()=>assert.equal(review.head.sha256,digest(fixture.after_yaml)));
  check(()=>assert.equal(review.bytesChanged,fixture.before_yaml!==fixture.after_yaml));
  check(()=>assert.equal(expected.runtime_execution_impact,"unknown_not_executed"));
  check(()=>assert.doesNotMatch(JSON.stringify(review),/echo fixture|fromJSON\(|example-fixture-org|alpha\.yml|beta\.yml/));
  check(()=>assert.doesNotMatch(reviewText(review),/echo fixture|fromJSON\(|example-fixture-org|alpha\.yml|beta\.yml/));
  // The graph-only parser may know declarations without the comparator supporting their trigger/config.
  for(const [source,side] of [[fixture.before_yaml,expected.before],[fixture.after_yaml,expected.after]]){
   if(side.local_graph_status==="invalid_unresolved_needs")check(()=>assert.throws(()=>inspect(source),/missing job/));
   else compareGraph(inspect(source),side);
  }
  if(fullyWithheld.has(fixture.id)){
   withheld(review);
   if(fixture.id==="F20"){
    checkSummary(review.base,expected.before);
    check(()=>assert.ok(review.head.error&&review.head.jobs===null&&review.head.edges===null));
   }else{
    for(const side of [review.base,review.head])check(()=>assert.ok(side.error&&side.jobs===null&&side.events===null&&side.edges===null));
   }
   counts.withheld++;
   console.log(fixture.id+": safely withheld");
   continue;
  }
  checkSummary(review.base,expected.before);
  checkSummary(review.head,expected.after);
  check(()=>assert.deepEqual(sortIds(review.changes.filter(c=>c.kind==="added").map(c=>c.id)),sortIds(expected.job_id_delta.added)));
  check(()=>assert.deepEqual(sortIds(review.changes.filter(c=>c.kind==="removed").map(c=>c.id)),sortIds(expected.job_id_delta.removed)));
  check(()=>assert.deepEqual(review.changes.filter(c=>c.kind==="modified").map(c=>[c.id,sortIds(c.fields)]).sort((a,b)=>a[0].localeCompare(b[0])),expectedModified(expected),"retained semantic top-level fields"));
  check(()=>equalPairs(edgePairs(review.edgesAdded),expected.needs_edge_delta.added,"added edges"));
  check(()=>equalPairs(edgePairs(review.edgesRemoved),expected.needs_edge_delta.removed,"removed edges"));
  const beforePairs=pairs(review.base.jobs.map(j=>j.id),edgePairs(review.base.edges));
  const afterPairs=pairs(review.head.jobs.map(j=>j.id),edgePairs(review.head.edges));
  check(()=>equalPairs(directDelta(beforePairs,afterPairs),expected.declared_reachability_delta.added,"added static downstream pairs"));
  check(()=>equalPairs(directDelta(afterPairs,beforePairs),expected.declared_reachability_delta.removed,"removed static downstream pairs"));
  triggerChanges(review,expected);
  if(impactWithheld.has(fixture.id)){
   check(()=>assert.equal(review.impact,null));
   check(()=>assert.match(review.limitations.join(" "),/Dependency impact unknown/));
   counts.declaredOnly++;
   console.log(fixture.id+": declarations verified; dependency impact withheld");
  }else{
   const changed=[...expected.job_id_delta.added,...expected.job_id_delta.removed,...expectedModified(expected).map(row=>row[0])];
   check(()=>assert.deepEqual(review.impact,{base:expectedImpact(expected.before,changed),head:expectedImpact(expected.after,changed)}));
   counts.complete++;
   console.log(fixture.id+": supported declaration deltas verified");
  }
 }catch(err){failures.push(fixture.id+": "+(err instanceof Error?err.message:String(err)));}
}
for(const failure of failures)console.error(failure);
assert.equal(failures.length,0,failures.join("\n"));
assert.deepEqual(counts,{complete:13,declaredOnly:5,withheld:2});
console.log("Collaborator bank: 20 pairs, 40 YAML texts, "+checks+" assertions passed; 13 static comparisons, 5 impact withheld, 2 full comparison withheld. No execution.");
