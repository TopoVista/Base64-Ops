import assert from "node:assert/strict";
import { createServer } from "vite";
const server = await createServer({appType:"custom",server:{middlewareMode:true}});
try {
  const m=await server.ssrLoadModule("/src/lib/delivery-contract.ts");
  const ok={delivery_contract:{version:m.DELIVERY_CONTRACT_VERSION,partial_is_success:false},patch_delivery:{scope:"approved_patch_delivery_and_candidate_verification",mode:"enabled",enabled:true}};
  assert.equal(m.deliveryAvailability(ok),"enabled");
  for(const x of [null,{}, {patch_delivery:ok.patch_delivery},{...ok,delivery_contract:{version:"v2",partial_is_success:false}},{...ok,delivery_contract:{...ok.delivery_contract,partial_is_success:true}},{...ok,patch_delivery:{...ok.patch_delivery,enabled:false}},{...ok,patch_delivery:{...ok.patch_delivery,mode:"read-only"}}]){
    assert.equal(m.deliveryAvailability(x),"incompatible");
    await assert.rejects(()=>m.requireCompatibleDelivery(async()=>x));
  }
  const paused={...ok,patch_delivery:{...ok.patch_delivery,mode:"read-only",enabled:false}};
  assert.equal(m.deliveryAvailability(paused),"paused");
  await assert.rejects(()=>m.requireCompatibleDelivery(async()=>paused));
  await assert.rejects(()=>m.requireCompatibleDelivery(async()=>{throw Error("network")}));
  assert.deepEqual(await m.requireCompatibleDelivery(async()=>ok),{[m.DELIVERY_CONTRACT_HEADER]:m.DELIVERY_CONTRACT_VERSION});
  const ordinary={id:"ordinary",action:"unrelated"};
  const exact={id:"a",deliveryPlanId:"p",action_type:"create_draft_pull_request"};
  const verification={id:"v",deliveryPlanId:"p",action_type:"dispatch_candidate_verification"};
  const legacy={id:"legacy",deliveryPlanId:"p",action:"Create reviewable fix"};
  let calls=0; const pausedRead=async()=>{calls++;return paused};
  assert.equal(await m.approvalDecisionHeaders(ordinary,"approve",pausedRead),undefined);
  assert.equal(await m.approvalDecisionHeaders(exact,"reject",pausedRead),undefined);
  assert.equal(calls,0);
  await assert.rejects(()=>m.approvalDecisionHeaders(exact,"approve",pausedRead));
  await assert.rejects(()=>m.approvalDecisionHeaders(verification,"edit",pausedRead));
  await assert.rejects(()=>m.approvalDecisionHeaders(legacy,"approve",pausedRead));
  await assert.rejects(()=>m.approvalDecisionHeaders({action_type:"future",deliveryPlanId:"p"},"approve",pausedRead));
  assert.equal(calls,4);
  assert.deepEqual(await m.approvalDecisionHeaders(exact,"approve",async()=>ok),{[m.DELIVERY_CONTRACT_HEADER]:m.DELIVERY_CONTRACT_VERSION});
  const successful={status:"success",result:{status:"success",approval_id:"a",delivery_plan_id:"p",ledgerReceiptId:"receipt",ledgerManifestHash:"a".repeat(64),pull_request_url:"https://github.com/fixture/repo/pull/1"}};
  const dispatched={status:"dispatched",verificationRunId:"synthetic-run",verificationLevel:"dispatched_not_completed"};
  for (const result of [successful,dispatched,{status:"success"}]) {
    const n=m.approvalOutcome(ordinary,result,"approve");assert.equal(n.tone,"info");assert.equal(n.recordDelivery,false);
  }
  assert.equal(m.approvalOutcome(exact,successful,"approve").tone,"success");
  for (const result of [{status:"success"},{...successful,status:"partial"},{...successful,result:{...successful.result,ledgerReceiptId:null}},
      {...successful,result:{...successful.result,approval_id:"other"}},dispatched]) assert.equal(m.approvalOutcome(exact,result,"approve").tone,"error");
  assert.equal(m.approvalOutcome(verification,dispatched,"approve").tone,"success");
  assert.equal(m.approvalOutcome(verification,successful,"approve").tone,"error");
  assert.equal(m.approvalOutcome(legacy,successful,"approve").tone,"error");
  assert.equal(m.approvalOutcome(legacy,successful,"approve").recordDelivery,false);
  const good=m.approvalOutcome(exact,successful,"approve","a");
  assert.equal(good.deliveryResult.status,"success");assert.equal(good.deliveryResult.receipt_metadata_bound,true);
  const malformed=[{status:"success"},{...successful,result:{...successful.result,ledgerManifestHash:"wrong"}},
    {...successful,result:{...successful.result,delivery_plan_id:"other"}},
    {...successful,result:{...successful.result,pull_request_url:"javascript:alert(1)"}},
    {...successful.result,result:{}}, {...successful,result:{...successful.result,approval_id:"bad"}}];
  for(const result of malformed){const n=m.approvalOutcome(exact,result,"approve","a");
    assert.equal(n.tone,"error");assert.equal(n.deliveryResult.status,"unconfirmed");assert.equal(n.deliveryResult.receipt_metadata_bound,false);}
  assert.equal(m.approvalOutcome(exact,successful,"approve","other").recordDelivery,false);
  assert.equal(m.approvalOutcome(exact,successful,"approve","other").deliveryResult,null);
  assert.equal(m.normalizeDeliverySnapshot(successful.result,"p").status,"success");
  assert.equal(m.normalizeDeliverySnapshot(successful.result,"other").status,"unconfirmed");
  assert.equal(m.normalizeDeliverySnapshot(successful.result,"other").pull_request_url,undefined);
  assert.equal(m.normalizeDeliverySnapshot({status:"success",ciVerification:{status:"passed"}},"p").status,"unconfirmed");
  assert.equal(m.normalizeDeliverySnapshot({status:"success",ciVerification:{status:"passed"}},"p").ciVerification,undefined);
  assert.equal(m.historicalDeliveryStatus("success",undefined),"unconfirmed");
  assert.equal(m.historicalDeliveryStatus("success",true),"success");
  assert.equal(m.historicalDeliveryStatus("partial",true),"partial");
  assert.equal(m.approvalKind({action:"Create draft PR"}),"unknown");
  assert.equal(m.approvalKind({action:"dispatch_candidate_verification"}),"unknown");
  const {readFileSync}=await import("node:fs");
  const src=(path)=>readFileSync(new URL(path, import.meta.url),"utf8");
  assert.match(src("../src/components/diagnostic-dashboard.tsx"),/approvalOutcome\(result.approval,result.result,"approve",approvalId\)/);
  assert.doesNotMatch(src("../src/components/diagnostic-dashboard.tsx"),/result\.result\?\.status === "success"/);
  assert.match(src("../src/hooks/use-agent-session.ts"),/setDeliveryResult\(outcome.deliveryResult\)/);
  assert.doesNotMatch(src("../src/hooks/use-agent-session.ts"),/setDeliveryResult\(result.result/);
  assert.match(src("../src/lib/api.ts"),/normalizeDeliverySnapshot\(snapshot.deliveryResult,snapshot.deliveryPlan\?\.id\)/);
  assert.match(src("../src/pages/dev/DevRunInspector.tsx"),/historicalDeliveryStatus\(delivery_result\?\.status,delivery_result\?\.receipt_metadata_bound\)/);
  assert.match(src("../src/components/ide-workspace.tsx"),/normalizeDeliverySnapshot\(deliveryResult,deliveryPlan.id\)/);
  assert.match(src("../src/components/ide-workspace.tsx"),/confirmedDelivery\?\.receipt_metadata_bound === true && confirmedDelivery.status === "success"/);
  assert.match(src("../src/components/chat/index.tsx"),/normalizeDeliverySnapshot\(rawResult,plan\?\.id\)/);
  for(const nested of [{},null,[],[successful.result],"bad",1,false,{status:"partial"}]){
    const result=m.normalizeDeliverySnapshot({...successful.result,result:nested},"p");
    assert.equal(result.status,"unconfirmed");assert.equal(result.receipt_metadata_bound,false);
  }
  for(const url of ["https://github.com/../repo/pull/1","https://github.com/org/../pull/1","https://github.com/org/./pull/1","https://github.com/org/repo\\/pull/1","https://github.com/org/%2e%2e/pull/1","https://github.com/org/repo/pull/01"]){
    const result=m.normalizeDeliverySnapshot({...successful.result,pull_request_url:url},"p");
    assert.equal(result.status,"unconfirmed");assert.equal(result.pull_request_url,undefined);
  }
  console.log("Delivery contract: version/scope/partial policy mismatch, absent backend, paused and network fail closed; matched header passes.");
}finally{await server.close()}
