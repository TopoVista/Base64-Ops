/** Actual React DOM fixture; JSDOM tests semantics and focus, not CSS geometry. */
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { createServer } from "vite";
import { createElement, act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
const path=process.env.BASE64_TEST_JSDOM;
if(!path) throw new Error("Provide test-only jsdom API path; not a production dependency.");
const {JSDOM}=await import(pathToFileURL(path).href);
const dom=new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>",{url:"http://127.0.0.1/session/case/overview",pretendToBeVisual:true});
for(const key of ["window","document","navigator","HTMLElement","MutationObserver","Event","MouseEvent","KeyboardEvent"]){
  Object.defineProperty(globalThis,key,{value:key==='window'?dom.window:dom.window[key],configurable:true});
}
globalThis.IS_REACT_ACT_ENVIRONMENT=true;
const {createRoot}=await import("react-dom/client");
const server=await createServer({appType:"custom",server:{middlewareMode:true}});
const approval={id:"ordinary",action:"Ordinary review",summary:"Check a separate tool action",args:{mode:"inspect"},risk:"approval_required",status:"pending"};
const exact={id:"delivery",deliveryPlanId:"plan",action_type:"create_draft_pull_request",status:"pending"};
const verify={id:"verify",deliveryPlanId:"plan",action_type:"dispatch_candidate_verification",status:"pending"};
const unknown={id:"unknown",action:"Create draft PR",status:"pending"};
const evidence=(id,run,excerpt)=>({id,sourceType:"ci_log",title:`Log ${id}`,excerpt,commitSha:"abc",path:"fixture.py",metadata:{workflow_run_id:run,state:"failed_run"}});
const fixture={session:{slugId:"case",repoName:"synthetic/repo",title:"Incident"},messages:[],commandCenter:{repository:{name:"synthetic/repo",commit_sha:"b".repeat(40)},ci:{run_id:7,workflow_name:"Build",head_sha:"a".repeat(40),current_head_sha:"b".repeat(40),applicability:"historical_needs_verification",incomplete:true,failed_jobs:[{name:"test",failed_step:"check"}],limitations:["Bounded source"]},evidence:[evidence("correct",7,"Selected exact failed log"),evidence("other",8,"UNRELATED RUN DATA")],deliveryPlan:{id:"plan",title:"Fix fixture",rationale:"Review source",base_branch:"main",base_sha:"b".repeat(40),files:[{path:"fixture.py",change_type:"modify",unified_diff:"diff"}],risk_level:"medium",risk_reasons:[],evidence_ids:["correct"]},approvals:[approval,exact,verify,unknown],deliveryResult:{status:"success",result:null}}};
const delivered={status:"success",approval_id:"delivery",delivery_plan_id:"plan",ledgerReceiptId:"receipt",ledgerManifestHash:"a".repeat(64),pull_request_url:"https://github.com/fixture/repo/pull/1"};
const calls=[];
try{
  const {IncidentWorkspaceView}=await server.ssrLoadModule("/src/components/incident-workspace.tsx");
  const view=(data=fixture)=>createElement(MemoryRouter,null,createElement(IncidentWorkspaceView,{data,onDecision:(request)=>calls.push(request)}));
  const markup=renderToStaticMarkup(view());
  assert.match(markup,/Incident workspace/);assert.match(markup,/Selected exact failed log/);assert.doesNotMatch(markup,/UNRELATED RUN DATA/);
  assert.match(markup,/data-delivery-status="unconfirmed"/);assert.doesNotMatch(markup,/Open confirmed draft PR/);
  assert.match(markup,/Separate exact verification approval pending/);assert.match(markup,/Other pending approvals/);
  assert.match(markup,/1 unclassified approval/);assert.match(markup,/href="#other-approvals"/);assert.match(markup,/Review approval/);assert.match(markup,/Review rejection/);
  for(const path of ["pipelines","investigation","code","changes","history","knowledge","assistant"])assert.match(markup,new RegExp(`href="/session/case/${path}"`));
  const stale=renderToStaticMarkup(view({...fixture,commandCenter:{...fixture.commandCenter,deliveryPlan:{...fixture.commandCenter.deliveryPlan,base_sha:"c".repeat(40)}}}));
  assert.match(stale,/Recorded plan base differs/);
  const confirmed=renderToStaticMarkup(view({...fixture,commandCenter:{...fixture.commandCenter,deliveryResult:delivered}}));
  assert.match(confirmed,/data-delivery-status="success"/);assert.match(confirmed,/Open confirmed draft PR/);
  const root=createRoot(document.getElementById("root"));
  for(const width of [390,1440]){
    Object.defineProperty(dom.window,"innerWidth",{value:width,configurable:true});
    await act(async()=>root.render(view()));
    const stageLinks=[...document.querySelectorAll('nav[aria-label="Incident stages"] a')];assert.equal(stageLinks.length,3);
    for(const a of stageLinks){const target=document.querySelector(a.getAttribute("href"));assert.ok(target);assert.equal(target.tabIndex,-1);}
    assert.ok(document.querySelector('[data-evidence-id="correct"]'));assert.equal(document.querySelector('[data-evidence-id="other"]'),null);
    assert.equal(document.querySelectorAll('[data-ordinary-approval]').length,1);
    const rail=document.querySelector('[data-ordinary-approval="ordinary"]');
    const review=[...rail.querySelectorAll("button")].find(b=>b.textContent==="Review approval");
    review.focus();assert.equal(document.activeElement,review);
    await act(async()=>review.click());assert.equal(calls.length,0);
    let confirm=[...rail.querySelectorAll("button")].find(b=>b.textContent==="Confirm approve");assert.ok(confirm);assert.equal(document.activeElement,confirm);
    let cancel=[...rail.querySelectorAll("button")].find(b=>b.textContent==="Cancel");await act(async()=>cancel.click());assert.equal(calls.length,0);assert.equal(document.activeElement,review);
    await act(async()=>review.click());confirm=[...rail.querySelectorAll("button")].find(b=>b.textContent==="Confirm approve");await act(async()=>confirm.click());
    assert.equal(calls.at(-1).approval.id,"ordinary");assert.equal(calls.at(-1).decision,"approve");
    const reject=[...rail.querySelectorAll("button")].find(b=>b.textContent==="Review rejection");await act(async()=>reject.click());
    const confirmReject=[...rail.querySelectorAll("button")].find(b=>b.textContent==="Confirm reject");await act(async()=>confirmReject.click());assert.equal(calls.at(-1).decision,"reject");
    calls.length=0;
    // Fresh authoritative snapshot after rejecting an ordinary action.
    await act(async()=>root.render(view({...fixture,commandCenter:{...fixture.commandCenter,approvals:[exact,verify,unknown],deliveryResult:delivered}})));
    assert.equal(document.querySelectorAll('[data-ordinary-approval]').length,0);
    assert.equal(document.querySelector('[data-delivery-status]').dataset.deliveryStatus,"success");
    assert.ok([...document.querySelectorAll('a')].some(a=>a.textContent==="Open confirmed draft PR"));
    await act(async()=>root.render(view({...fixture,commandCenter:{...fixture.commandCenter,approvals:[exact,verify,unknown],deliveryResult:null}})));
    assert.equal(document.querySelector('[data-delivery-status]').dataset.deliveryStatus,"absent");
    assert.doesNotMatch(document.body.textContent,/Delivery rejected/);
    console.log(`React DOM ${width}px modeled viewport: stage targets, owner-provided ordinary rail, explicit approve/reject confirmation, cancel focus restoration, unconfirmed receipt and selected-run evidence PASS (no layout measurement).`);
  }
  await act(async()=>root.unmount());
}finally{await server.close();dom.window.close();}
