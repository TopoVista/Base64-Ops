import test from "node:test";
import assert from "node:assert/strict";
import {evidenceRetentionLabel,investigationLimitLabel,recordedProposalLabel} from "../src/lib/incident-display-status.ts";
test("missing retention differs from recorded empty evidence",()=>{
 assert.equal(evidenceRetentionLabel(undefined),"Evidence retention status unavailable.");
 assert.equal(evidenceRetentionLabel(null),"Evidence retention status unavailable.");
 assert.match(evidenceRetentionLabel([]),/No evidence retained in recorded snapshot/);
 assert.match(evidenceRetentionLabel([{}]),/Evidence retained in recorded snapshot/);
});
test("missing investigation is distinct from recorded empty limitations",()=>{
 assert.match(investigationLimitLabel(undefined),/unavailable/);
 assert.match(investigationLimitLabel({}),/unavailable/);
 assert.match(investigationLimitLabel({limitations:[]}),/Completeness is not established/);
 assert.match(investigationLimitLabel({limitations:["Source missing"]}),/1 limitation/);
});
test("a recorded proposal never implies readiness or observed verification",()=>{
 assert.match(recordedProposalLabel("Recorded evidence incomplete"),/repair unavailable/);
 assert.match(recordedProposalLabel(),/verification separate/);
});
