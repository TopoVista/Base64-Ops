import test from 'node:test';
import assert from 'node:assert/strict';
import {filterHistory,summarizeHistory,selectComparableRuns,evidenceCount} from '../src/lib/run-history-view.ts';

const base = { title:'Compile', kind:'ci', status:'failed', evidence_count:2, has_trace:true, has_change_impact:false };
const rows = [{...base,run_id:'a',ci_run_id:101},{...base,run_id:'b',kind:'delivery',title:'Review',status:'recorded',evidence_count:0},{...base,run_id:'c',kind:'investigation',title:'Check',evidence_count:undefined}];
const defaults={query:'',kind:'all',evidence:'all'};
test('filters loaded history by record kind and text without changing source order',()=>{assert.deepEqual(filterHistory(rows,{...defaults,kind:'ci',query:'101'}).map(x=>x.run_id),['a']); assert.deepEqual(filterHistory(rows,{...defaults,query:' review '}).map(x=>x.run_id),['b']);assert.deepEqual(rows.map(x=>x.run_id),['a','b','c']);});
test('zero and unknown evidence remain distinct',()=>{assert.deepEqual(summarizeHistory(rows),{loaded:3,withEvidence:1,noEvidence:1,unknownEvidence:1});assert.deepEqual(filterHistory(rows,{...defaults,evidence:'no-evidence'}).map(x=>x.run_id),['b']);assert.deepEqual(filterHistory(rows,{...defaults,evidence:'unknown'}).map(x=>x.run_id),['c']);assert.equal(evidenceCount({...base,evidence_count:-1}),null);});
test('comparison uses current records, refuses absent or ambiguous selections',()=>{assert.deepEqual(selectComparableRuns(rows,['a','b']).map(x=>x.run_id),['a','b']);assert.equal(selectComparableRuns(rows,['a','a']),null);assert.equal(selectComparableRuns(rows.slice(1),['a','b']),null);assert.equal(selectComparableRuns([...rows,rows[0]],['a','b']),null);});
