import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { createServer } from "vite";
import { renderToStaticMarkup } from "react-dom/server";
import React from "react";

const server = await createServer({ appType: "custom", server: {middlewareMode:true} });
try {
  const { demoReducer, INITIAL, fixtures, DIFF, DIFF_SHA256, FAILED_SHA, FIXED_SHA, CANDIDATE_SHA } =
    await server.ssrLoadModule("/src/pages/demo/fixture.ts");
  const { verificationPlan } = await server.ssrLoadModule("/src/pages/demo/verification-plan-data.ts");
  const { default: Demo } = await server.ssrLoadModule("/src/pages/demo/index.tsx");
  assert.equal(createHash("sha256").update(DIFF).digest("hex"), DIFF_SHA256);
  for (const sha of [FAILED_SHA, FIXED_SHA, CANDIDATE_SHA]) assert.match(sha, /^[a-f0-9]{40}$/);
  const actions = [
    {type:"review"}, {type:"acknowledge",value:true}, {type:"acknowledge",value:false},
    {type:"approve"}, {type:"outcome",outcome:"stale"}, {type:"outcome",outcome:"unconfirmed"},
    {type:"reset"}, ...Object.keys(fixtures).map(scenario=>({type:"scenario",scenario})),
  ];
  let reached = [INITIAL];
  let transitions = 0;
  for (let depth=0;depth<5;depth++) {
    const next = new Map();
    for (const prior of reached) for (const action of actions) {
      const state = demoReducer(prior, action);
      transitions++;
      if(state.scenario !== "current") {
        assert.equal(state.stage,"evidence");
        assert.equal(state.acknowledged,false);
      }
      if(state.stage === "outcome" && prior.stage !== "outcome") {
        assert.equal(prior.stage,"review");
        assert.equal(prior.acknowledged,true);
        assert.equal(action.type,"approve");
      }
      if(action.type === "scenario" || action.type === "reset") {
        assert.equal(state.stage,"evidence");
        assert.equal(state.acknowledged,false);
      }
      const plan=verificationPlan(state);
      assert.equal(plan.tests.length,5);
      assert.equal(plan.testsExecuted,0);
      assert.equal(plan.externalActionsExecuted,0);
      assert.equal(plan.approvalEffect,"none");
      assert.equal(new Set(plan.tests.map(t=>t.id)).size,5);
      assert.ok(plan.tests.every(t=>t.status==="NOT_RUN" && t.precondition && t.expected));
      assert.equal(plan.coverage.length,5);
      assert.equal(plan.fixture.illustrativeApproval,state.scenario==="current" && state.stage==="outcome" && state.acknowledged);
      if(state.scenario!=="current") {
        assert.equal(plan.fixture.reviewedDiffSha256,null);
        assert.equal(plan.fixture.illustrativeCandidateSha,null);
      }
      assert.equal(plan.source.version,"1.0.0");
      assert.match(plan.source.url,/^https:\/\/agensi\.io\/skills\//);
      next.set(JSON.stringify(state),state);
    }
    reached = [...next.values()];
  }
  const html=renderToStaticMarkup(React.createElement(Demo));
  assert.match(html,/Synthetic fixture/);
  assert.match(html,/5 proposed checks · none executed/);
  assert.match(html,/Download synthetic plan JSON/);
  assert.match(html,/Generate Test Cases From Requirements/);
  assert.match(html,/never connects GitHub/);
  assert.match(html,/Review the one-line diff/);
  assert.doesNotMatch(html,/Approve fixture and inspect outcomes/);
  assert.match(html,/aria-pressed="true"/);
  assert.match(html,/aria-current="step"/);
  console.log(`Safe Repair fixture: ${transitions} explored transitions; digest and synthetic revision shape match; SSR initial view has safe-gated controls.`);
} finally { await server.close(); }
