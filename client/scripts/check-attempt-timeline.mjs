/** Mounted fixture, mocked transport. No network. Widths model responsive DOM, not geometry. */
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { createServer } from "vite";
import { createElement, act } from "react";
const path=process.env.BASE64_TEST_JSDOM;
if(!path) throw new Error("Provide test-only jsdom API path.");
const {JSDOM}=await import(pathToFileURL(path).href);
const dom=new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>",{url:"http://127.0.0.1/session/case/overview",pretendToBeVisual:true});
for(const key of ["window","document","navigator","HTMLElement","MutationObserver","Event","MouseEvent","KeyboardEvent"]){
  Object.defineProperty(globalThis,key,{value:key==='window'?dom.window:dom.window[key],configurable:true});
}
globalThis.IS_REACT_ACT_ENVIRONMENT=true;
const {createRoot}=await import("react-dom/client");
const server=await createServer({appType:"custom",server:{middlewareMode:true}});
const scope={authKey:"alice",ownerId:"owner",sessionId:"session",slug:"case",incidentId:"run-local",repositoryId:"55",runId:42,sha:"c".repeat(40)};
const envelope={repository_id:"55",run_id:42,head_sha:scope.sha,latest_attempt:4,omitted_job_presence:"unknown",log_retention:"not_checked",
  mixed_observed_success_failure:true,attempts:[
    {attempt:2,coverage:"reported_page_set_complete",jobs:[{job_id:20,name:"Fixture build",conclusion:"failure"}],incomplete_jobs:0,unknown_records:0,reported_total:1,reason:null},
    {attempt:3,coverage:"partial",jobs:[{job_id:30,name:"Fixture build",conclusion:"success"}],incomplete_jobs:0,unknown_records:1,reported_total:2,reason:"access_or_rate_limit"},
    {attempt:4,coverage:"unqueried",jobs:[],incomplete_jobs:0,unknown_records:0,reported_total:null,reason:"not_queried_after_access_or_rate_limit"}]};
const pending=[];
const load=(s,ids,signal)=>new Promise((resolve,reject)=>pending.push({s,ids,signal,resolve,reject}));
const button=(label)=>[...document.querySelectorAll("button")].find(b=>b.textContent===label);
const write=async(value)=>await act(async()=>{
  const input=document.querySelector("input");
  Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype,"value").set.call(input,value);
  input.dispatchEvent(new dom.window.Event("input",{bubbles:true}));
});
const text=()=>document.body.textContent;
try{
  const {AttemptTimeline,fetchAttempts}=await server.ssrLoadModule("/src/components/attempt-timeline.tsx");
  const savedFetch=globalThis.fetch;
  const requests=[];
  globalThis.fetch=async(url,options)=>{requests.push({url,options});return {ok:true,json:async()=>envelope};};
  try{
    const controller=new AbortController();
    let tokenReady;
    const lateToken=new Promise(resolve=>{tokenReady=resolve;});
    const waiting=fetchAttempts(scope,[2,3,4],controller.signal,()=>lateToken,"https://fixture.invalid/api");
    controller.abort();tokenReady("synthetic-only");
    await assert.rejects(waiting,/cancelled/);assert.equal(requests.length,0);
    await fetchAttempts(scope,[2,3,4],new AbortController().signal,async()=>"synthetic-only","https://fixture.invalid/api");
    assert.equal(requests.length,1);
    const sent=new URL(requests[0].url);
    assert.equal(sent.pathname,"/api/session/case/ci/attempt-history");
    assert.deepEqual(sent.searchParams.getAll("attempt"),["2","3","4"]);
    assert.equal(sent.searchParams.get("expected_owner_id"),scope.ownerId);
    assert.equal(sent.searchParams.get("expected_session_id"),scope.sessionId);
    assert.equal(sent.searchParams.get("expected_incident_id"),scope.incidentId);
    assert.equal(requests[0].options.method,undefined);assert.equal(requests[0].options.cache,"no-store");
    assert.equal(requests[0].options.headers.Authorization,"Bearer synthetic-only");
    console.log("Transport fixture: aborted token wait prevented dispatch; one exact scoped GET, no-store, no retry PASS.");
  }finally{globalThis.fetch=savedFetch;}
  const root=createRoot(document.getElementById("root"));
  const render=(s=scope)=>act(async()=>root.render(createElement(AttemptTimeline,{scope:s,load})));
  const submit=()=>act(async()=>document.querySelector("form").dispatchEvent(new dom.window.Event("submit",{bubbles:true,cancelable:true})));
  for(const width of [390,1440]){
    Object.defineProperty(dom.window,"innerWidth",{value:width,configurable:true});
    await render({...scope,authKey:`alice-${width}`});
    assert.equal(pending.length,0);
    const input=document.querySelector("input");
    input.focus();assert.equal(document.activeElement,input);
    assert.match(input.parentElement.textContent,/Attempt numbers/);
    await write("1,1");await submit();assert.match(document.querySelector('[role=alert]').textContent,/distinct/);assert.equal(pending.length,0);
    await write("4,2,3");
    button("Read attempts").focus();assert.equal(document.activeElement,button("Read attempts"));
    await submit();assert.equal(pending.length,1);assert.deepEqual(pending[0].ids,[2,3,4]);assert.ok(button("Reading…").disabled);
    await submit();assert.equal(pending.length,1);
    await act(async()=>pending.shift().resolve(envelope));
    assert.match(text(),/Mixed observed success and failure; this does not establish flaky tests/);
    assert.match(text(),/Omitted job presence is unknown. Log retention not checked/);
    assert.match(document.querySelector('[data-attempt="3"]').textContent,/Partial coverage/);
    assert.match(document.querySelector('[data-attempt="4"]').textContent,/Unqueried/);
    assert.equal(document.querySelectorAll('[data-attempt]').length,3);
    // Reject impossible stop chronology, never display partial stale evidence.
    for (const bad of [
      {...envelope,attempts:[...envelope.attempts.slice(0,2),{attempt:4,coverage:"reported_page_set_complete",jobs:[{job_id:40,name:"Unexpected post-limit result",conclusion:"success"}],incomplete_jobs:0,unknown_records:0,reported_total:1,reason:null}]},
      {...envelope,attempts:[envelope.attempts[0],{...envelope.attempts[2],attempt:3},envelope.attempts[2]],mixed_observed_success_failure:false},
      {...envelope,attempts:[envelope.attempts[0],{...envelope.attempts[1],reason:"not_queried_after_access_or_rate_limit"},envelope.attempts[2]]},
    ]) {
      await submit();await act(async()=>pending.shift().resolve(bad));
      assert.match(document.querySelector('[role=alert]').textContent,/verified/);
      assert.equal(document.querySelectorAll('[data-attempt]').length,0);
    }
    // Unsupported cache/provenance flags must invalidate the whole result.
    // Known native limitations are accepted and are not provider status evidence.
    const native = {...envelope, limitations:[
      "Only completed jobs returned by selected endpoints are shown; missing or omitted jobs remain unknown.",
      "Partial reruns need not include every prior job. Names are labels, not stable job identity.",
      "Conflicting job identities are excluded; attempts after an access or rate limit are not queried.",
      "Log availability and retention were not checked. Mixed success and failure is not evidence of flakiness.",
    ]};
    await submit(); await act(async()=>pending.shift().resolve(native));
    assert.equal(document.querySelectorAll('[data-attempt]').length,3);
    for (const bad of [
      {...native, provenance:"cached", cached:true},
      {...native, from_cache:false},
      {...native, limitations:[{cached:true}]},
      {...native, attempts:[{...native.attempts[0],provenance:"unknown"},...native.attempts.slice(1)]},
      {...native, attempts:[{...native.attempts[0],cached:false},...native.attempts.slice(1)]},
      {...native, attempts:[{...native.attempts[0],jobs:[{...native.attempts[0].jobs[0],cache_status:"HIT"}]},...native.attempts.slice(1)]},
    ]) {
      await submit(); await act(async()=>pending.shift().resolve(bad));
      assert.match(document.querySelector('[role=alert]').textContent,/verified/);
      assert.equal(document.querySelectorAll('[data-attempt]').length,0);
    }
    // The valid stop/unqueried chain still renders after rejected malformed inputs.
    await submit();await act(async()=>pending.shift().resolve(envelope));
    assert.match(document.querySelector('[data-attempt="4"]').textContent,/Unqueried/);
    await write("2");assert.equal(document.querySelectorAll('[data-attempt]').length,0);
    await submit();const old=pending.shift();
    await render({...scope,authKey:`bob-${width}`,ownerId:"bob",sessionId:"new"});
    assert.equal(old.signal.aborted,true);
    await act(async()=>old.resolve(envelope));
    assert.equal(document.querySelectorAll('[data-attempt]').length,0);assert.equal(document.querySelector("input").value,"");
    await write("2,3,4");await submit();const stale=pending.shift();
    await act(async()=>stale.resolve({...envelope,run_id:43}));
    assert.match(document.querySelector('[role=alert]').textContent,/verified/);
    await submit();const cancelled=pending.shift();await act(async()=>button("Cancel read").click());assert.equal(cancelled.signal.aborted,true);
    await act(async()=>cancelled.reject(new Error("stale rejection")));assert.match(text(),/Read cancelled/);assert.doesNotMatch(text(),/stale rejection/);
    await submit();const failed=pending.shift();await act(async()=>failed.reject(new Error("Fixture unavailable")));
    assert.match(document.querySelector('[role=alert]').textContent,/Fixture unavailable/);assert.equal(document.querySelectorAll('[data-attempt]').length,0);
    await submit();const staleRun=pending.shift();await render({...scope,runId:43});assert.equal(staleRun.signal.aborted,true);
    await act(async()=>staleRun.resolve(envelope));assert.equal(document.querySelectorAll('[data-attempt]').length,0);
    console.log(`Mounted React ${width}px: explicit submit/no auto-read, keyboard focus, validation, limit/unknown/mixed labels, account/run switch cancellation, malformed response, cancel/error PASS.`);
  }
  await act(async()=>root.unmount());
}finally{await server.close();dom.window.close();}
