import assert from "node:assert/strict";
import {applyPatch} from "diff";
import {SAMPLE,SAMPLE_ID,inspect,addDependency,digest} from "../src/pages/workflow-studio/source-graph.ts";
let count=0;const check=(fn)=>{fn();count++};
const baseline=inspect(SAMPLE);
check(()=>assert.equal(baseline.jobs.length,3));
check(()=>assert.deepEqual(baseline.layers,[["lint","test"],["build"]]));
check(()=>assert.equal(baseline.editBlocked,null));
const diff=addDependency(SAMPLE,"lint","build",SAMPLE_ID);
check(()=>assert.deepEqual(diff.after.jobs.find(j=>j.id==="build").needs,["test","lint"]));
check(()=>assert.deepEqual(diff.affected,["build"]));
check(()=>assert.equal(diff.candidate.replace(", lint]"," ]").replace("test ]","test]"),SAMPLE));
check(()=>assert.equal(diff.executed,false));
check(()=>assert.throws(()=>addDependency(SAMPLE,"build","test",SAMPLE_ID),/cycle/));
check(()=>assert.throws(()=>addDependency(SAMPLE,"test","build",SAMPLE_ID),/already/));
check(()=>assert.throws(()=>addDependency(SAMPLE,"lint","lint",SAMPLE_ID),/different/));
check(()=>assert.throws(()=>addDependency(SAMPLE,"lint","build",{...SAMPLE_ID,sha:"bad"}),/SHA/));
const inserted=addDependency(SAMPLE,"lint","test",SAMPLE_ID);
check(()=>assert.deepEqual(inserted.after.layers,[["lint"],["test"],["build"]]));
check(()=>assert.deepEqual(inserted.affected,["build","test"]));
check(()=>assert.equal(inserted.candidate.replace("    needs: [lint]\n",""),SAMPLE));
const comment=SAMPLE.replace("needs: [test]","needs: test # preserve this").replace("\n  lint:","\n  # keep comment\n  lint:");
const commentEdit=addDependency(comment,"lint","build",SAMPLE_ID);
check(()=>assert.equal(commentEdit.candidate,comment.replace("needs: test # preserve","needs: [test, lint] # preserve")));
const crlf=SAMPLE.replaceAll("\n","\r\n");
check(()=>assert.equal(addDependency(crlf,"lint","test",SAMPLE_ID).candidate.replace("    needs: [lint]\r\n",""),crlf));
for(const source of [SAMPLE.replace("needs: [test]","needs: [missing]"),SAMPLE.replace("needs: [test]","needs: [build]"),SAMPLE.replace("needs: [test]","needs: [test, test]"),SAMPLE.replace("needs: [test]","needs: [42]"),SAMPLE+"---\nfoo: bar\n",SAMPLE.replace("  lint:","  lint: &x"),SAMPLE.replace("needs: [test]","needs: *x"),SAMPLE.replace("needs: [test]","needs: [test]\n    needs: lint"),SAMPLE.replace("needs: [test]","needs: \u0024{{ matrix.name }}")]){
 check(()=>assert.throws(()=>inspect(source)));
}
for(const source of [SAMPLE.replace("    needs: [test]","    needs: [test]\n    if: always()"),SAMPLE.replace("contents: read","contents: write"),SAMPLE.replace("echo build fixture","echo deploy fixture"),SAMPLE.replace("    needs: [test]","    needs: [test]\n    strategy: {matrix: {version: [1, 2]}}"),SAMPLE.replace("    needs: [test]\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo build fixture","    needs: [test]\n    uses: ./.github/workflows/other.yml")]){
 check(()=>assert.ok(inspect(source).editBlocked));
 check(()=>assert.throws(()=>addDependency(source,"lint","build",SAMPLE_ID),/View only/));
}
const multiline=SAMPLE.replace("needs: [test]","needs:\n      - test # don't rewrite");
check(()=>assert.equal(inspect(multiline).jobs.length,3));
check(()=>assert.throws(()=>addDependency(multiline,"lint","build",SAMPLE_ID),/Only plain/));
check(()=>assert.throws(()=>inspect("x".repeat(65537))));
check(()=>assert.notEqual(diff.candidate,SAMPLE));
assert.notEqual(await digest(SAMPLE),await digest(diff.candidate));count++;
for(const original of [SAMPLE,crlf]){const result=addDependency(original,"lint","test",SAMPLE_ID);check(()=>assert.equal(applyPatch(original,result.patch),result.candidate));}
console.log("Source graph: "+count+" assertions passed.");
