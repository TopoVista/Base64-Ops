import test from 'node:test';
import assert from 'node:assert/strict';
import { createPipelineDraft } from '../src/lib/pipeline-draft.ts';
test('node draft has fixed PR test stages and optional build',()=>{
  const noBuild=createPipelineDraft('node','client',false), build=createPipelineDraft('node','client',true);
  assert.match(noBuild.yaml,/pull_request:/);assert.match(noBuild.yaml,/contents: read/);assert.match(noBuild.yaml,/working-directory: client/);
  assert.match(noBuild.yaml,/npm ci/);assert.match(noBuild.yaml,/npm test/);assert.doesNotMatch(noBuild.yaml,/npm run build/);
  assert.match(build.yaml,/npm run build/);assert.equal(build.stages.length,noBuild.stages.length+1);
});
test('python draft selects Python and current location, never node steps',()=>{
  const d=createPipelineDraft('python','root',true);
  assert.match(d.yaml,/setup-python/);assert.match(d.yaml,/python -m pytest/);assert.doesNotMatch(d.yaml,/working-directory|npm|setup-node/);
  assert.equal(d.stages.length,4);
});
test('all supported choices have bounded review-only configuration',()=>{
  for (const p of ['node','python']) for (const d of ['root','client','backend']){
    const plan=createPipelineDraft(p,d,false);assert.match(plan.yaml,/timeout-minutes: 10/);assert.match(plan.yaml,/persist-credentials: false/);assert.doesNotMatch(plan.yaml,/pull_request_target|contents: write|secrets\.|workflow_dispatch|deploy:/);
  }
  assert.throws(()=>createPipelineDraft('other','root',false));assert.throws(()=>createPipelineDraft('node','../other',false));
});
