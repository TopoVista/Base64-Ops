import assert from "node:assert/strict";
import {simulate,template,SCENARIOS} from "../src/pages/workflow-studio/model.ts";
import {makeRunEvents,appendEvent,toNDJSON,validEvent,REPLAY_INTERVAL_MS} from "../src/pages/workflow-studio/events.ts";
let count=0;const check=(f)=>{f();count++};
for(const stack of ["node","python"])for(const scenario of SCENARIOS){
 const run=simulate(template(stack),scenario.id);
 const events=makeRunEvents(run,"synthetic-run-1");
 check(()=>assert.equal(events.length,run.records.length));
 check(()=>assert.ok(Object.isFrozen(events)&&events.every(e=>Object.isFrozen(e)&&Object.isFrozen(e.payload))));
 check(()=>assert.ok(events.every((e,i)=>validEvent(e)&&e.sequence===i+1&&e.logicalOffsetMs===i*REPLAY_INTERVAL_MS)));
 check(()=>assert.deepEqual(events,makeRunEvents(run,"synthetic-run-1")));
 let received=[];
 check(()=>assert.equal(appendEvent(received,events[1],"synthetic-run-1").status,"gap"));
 check(()=>assert.equal(appendEvent(received,events[0],"other-stream").status,"wrong_stream"));
 for(const event of events){
  const result=appendEvent(received,event,"synthetic-run-1");
  assert.equal(result.status,"appended");received=result.events;
 }
 check(()=>assert.deepEqual(received,events));
 check(()=>assert.equal(appendEvent(received,events[0],"synthetic-run-1").status,"duplicate"));
 check(()=>assert.strictEqual(appendEvent(received,events[0],"synthetic-run-1").events,received));
 check(()=>assert.equal(appendEvent(received,{...events[0],payload:{...events[0].payload,detail:"conflicting fixture detail"}},"synthetic-run-1").status,"conflict"));
 check(()=>assert.equal(appendEvent(received,{...events[0],logicalOffsetMs:1},"synthetic-run-1").status,"invalid"));
 check(()=>assert.equal(appendEvent(received,{...events[0],schemaVersion:2},"synthetic-run-1").status,"invalid"));
 check(()=>assert.equal(appendEvent(received,{...events[0],source:"provider"},"synthetic-run-1").status,"invalid"));
 check(()=>assert.equal(appendEvent(received,{...events[0],extra:"bad"},"synthetic-run-1").status,"invalid"));
 check(()=>assert.deepEqual(toNDJSON(received).trim().split("\n").map(x=>JSON.parse(x)),events));
 check(()=>assert.equal(toNDJSON([]),""));
 check(()=>assert.equal(appendEvent(received,{...events[0],payload:{...events[0].payload,attempt:4}},"synthetic-run-1").status,"invalid"));
 check(()=>assert.equal(appendEvent(received,{...events[0],payload:{...events[0].payload,detail:"x".repeat(513)}},"synthetic-run-1").status,"invalid"));
 // Restart/replay: same stream and events produce identical materialization.
 let replay=[];for(const event of events)replay=appendEvent(replay,event,"synthetic-run-1").events;
 check(()=>assert.equal(toNDJSON(replay),toNDJSON(received)));
}
check(()=>assert.throws(()=>makeRunEvents({...simulate(template(),"clean"),records:[]},"valid")));
check(()=>assert.throws(()=>makeRunEvents(simulate(template(),"clean"),"bad id")));
console.log(`Event replay: ${count} deterministic checks passed.`);
