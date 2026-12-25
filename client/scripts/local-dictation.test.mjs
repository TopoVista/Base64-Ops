import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const source = readFileSync(new URL("../src/components/local-dictation.tsx", import.meta.url), "utf8");
const js = ts.transpileModule(source, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
}}).outputText;
const exports = {};
let timers = new Map();
let nextTimer = 0;
runInNewContext(js, {
  exports,
  require: () => ({}),
  setTimeout: (fn, ms) => { assert.equal(ms, 30000); const id = ++nextTimer; timers.set(id, fn); return id; },
  clearTimeout: (id) => timers.delete(id),
  Set,
});
const { startLocalDictation } = exports;
const tick = () => new Promise(resolve => setImmediate(resolve));
const events = () => {
  const status = [], text = [];
  return {status, text, callbacks: {status: s => status.push(s), text: t => text.push(t)}};
};
function mock(availability) {
  let instance;
  class Mock {
    static async available(options) {
      assert.equal(options.langs[0], "en-US");
      assert.equal(options.processLocally, true);
      return availability;
    }
    processLocally = false;
    starts = 0;
    aborts = 0;
    constructor() { instance = this; }
    start() { assert.equal(this.processLocally, true); this.starts++; }
    abort() { this.aborts++; }
  }
  return {Mock, get: () => instance};
}
const final = text => ({isFinal: true, 0: {transcript:text}});
let e = events();
startLocalDictation(undefined, e.callbacks);
await tick(); assert.equal(e.status.at(-1),"unavailable"); assert.equal(timers.size,0);
console.log("1 unsupported browser fallback");

for (const availability of ["unavailable", "downloadable", "downloading", undefined]) {
  e = events(); const m = mock(availability);
  startLocalDictation(m.Mock, e.callbacks);
  await tick(); assert.equal(m.get().starts,0); assert.equal(e.status.at(-1),"unavailable");
}
console.log("2 no remote fallback or language installation");

{
  e=events(); class MissingLocalProperty {
    static async available(){return "available";}
    start(){throw new Error("must not start");}
  }
  startLocalDictation(MissingLocalProperty,e.callbacks);
  await tick(); assert.equal(e.status.at(-1),"unavailable");
}
console.log("3 local property mandatory");

{
  e=events(); const m=mock("available");
  const session=startLocalDictation(m.Mock,e.callbacks);
  await tick(); const r=m.get(); assert.equal(r.starts,1);
  r.onresult({resultIndex:0,results:[{isFinal:false,0:{transcript:"interim"}},final("hello")]});
  r.onresult({resultIndex:0,results:[final("one"),final("hello"),final("world")]});
  assert.deepEqual(e.text,["hello","one","world"]);
  const stale=r.onresult; session.cancel();
  stale({resultIndex:3,results:[final(""),final(""),final(""),final("late")]});
  assert.equal(e.text.length,3); assert.equal(r.aborts,1); assert.equal(timers.size,0);
}
console.log("4 exact local start, final-only deduplicated output, cancellation");

{
  e=events(); let settle; const m=mock(new Promise(resolve=>settle=resolve));
  const s=startLocalDictation(m.Mock,e.callbacks); s.cancel(); settle("available");
  await tick(); assert.equal(m.get().starts,0); assert.equal(timers.size,0);
}
console.log("5 cancel during availability cannot start");

{
  e=events(); const m=mock("available"); startLocalDictation(m.Mock,e.callbacks);
  await tick(); const r=m.get(); const callbacks=[...timers.values()]; callbacks.forEach(cb=>cb());
  assert.equal(r.aborts,1); assert.equal(e.status.at(-1),"ended"); assert.equal(timers.size,0);
}
console.log("6 hard session deadline abort");

{
 e=events(); const m=mock("available"); startLocalDictation(m.Mock,e.callbacks);
 await tick(); m.get().onerror(); assert.equal(e.status.at(-1),"unavailable"); assert.equal(timers.size,0);
}
console.log("7 generic browser error; no retries");

{
 e=events(); const m=mock("available"); startLocalDictation(m.Mock,e.callbacks);
 await tick(); m.get().onend(); assert.equal(e.status.at(-1),"ended"); assert.equal(timers.size,0);
}
console.log("8 normal end");
