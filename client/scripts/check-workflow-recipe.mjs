import assert from "node:assert/strict";
import {assemblePlan,PURPOSES} from "../src/pages/workflow-studio/guided-plan.ts";
import {template,simulate} from "../src/pages/workflow-studio/model.ts";
import {DEFAULT_STANDARD,compileStandardDraft} from "../src/pages/workflow-studio/standards.ts";
import {exportRecipe,importRecipe,applyRecipe,parseRecipe,MAX_RECIPE_BYTES} from "../src/pages/workflow-studio/recipe.ts";
let tests=0;
const check=fn=>{fn();tests++};
for(const stack of ["node","python"])for(const p of PURPOSES)for(const retry of [0,1]){
 const workflow=assemblePlan({stack,purpose:p.id,retry},DEFAULT_STANDARD).workflow;
 const raw=exportRecipe("Shared CI",workflow),recipe=importRecipe(raw);
 check(()=>assert.deepEqual(recipe.workflow,workflow));
 check(()=>assert.equal(exportRecipe(recipe.name,recipe.workflow),raw));
 check(()=>assert.deepEqual(applyRecipe(recipe,DEFAULT_STANDARD),workflow));
 check(()=>assert.equal(compileStandardDraft(recipe.workflow,DEFAULT_STANDARD,true),compileStandardDraft(workflow,DEFAULT_STANDARD,true)));
 check(()=>assert.deepEqual(simulate(recipe.workflow,"transient"),simulate(workflow,"transient")));
 check(()=>assert.equal(Object.keys(recipe).join(","),"schemaVersion,scope,name,workflow"));
}
const recipe=importRecipe(exportRecipe("Shared CI",template()));
const bad=[null,[],{}, {...recipe,scope:"remote"}, {...recipe,schemaVersion:2}, {...recipe,name:"\n"}, {...recipe,token:"redacted"},
 {...recipe,approval:true},{...recipe,repo:"team/service"},{...recipe,standard:DEFAULT_STANDARD},
 {...recipe,workflow:{...recipe.workflow,stack:"shell"}},{...recipe,workflow:{...recipe.workflow,steps:[null]}},
 {...recipe,workflow:{...recipe.workflow,steps:[...recipe.workflow.steps,{id:"test",retry:0}]}},
 {...recipe,workflow:{...recipe.workflow,steps:recipe.workflow.steps.map(s=>s.id==="setup"?{...s,retry:3}:s)}},
 {...recipe,workflow:{...recipe.workflow,steps:recipe.workflow.steps.map(s=>s.id==="setup"?{...s,command:"echo hello"}:s)}},
 {...recipe,workflow:{...recipe.workflow,edges:[null]}},{...recipe,workflow:{...recipe.workflow,edges:[...recipe.workflow.edges,{from:"test",to:"lint"} ,{from:"lint",to:"test"}]}},
 {...recipe,workflow:{...recipe.workflow,edges:recipe.workflow.edges.slice(1)}},{...recipe,workflow:{...recipe.workflow,edges:[...recipe.workflow.edges,recipe.workflow.edges[0]]}},
];
for(const v of bad)check(()=>assert.throws(()=>parseRecipe(v)));
check(()=>assert.throws(()=>importRecipe(" ".repeat(MAX_RECIPE_BYTES+1)),/8 KB/));
check(()=>assert.throws(()=>importRecipe("not json")));
check(()=>assert.throws(()=>applyRecipe(recipe,{...DEFAULT_STANDARD,maxSetupRetries:0}),/current company standard/));
const weak=assemblePlan({stack:"node",purpose:"quality",retry:0},{...DEFAULT_STANDARD,requiredChecks:["test"]}).workflow;
check(()=>assert.throws(()=>applyRecipe(importRecipe(exportRecipe("Partial CI",weak)),DEFAULT_STANDARD),/current company standard/));
check(()=>assert.throws(()=>compileStandardDraft(recipe.workflow,DEFAULT_STANDARD,false),/Acknowledge/));
const fresh=applyRecipe(recipe,DEFAULT_STANDARD);fresh.steps[0].retry=99;check(()=>assert.equal(recipe.workflow.steps[0].retry,0));
console.log(`Workflow recipes: ${tests} deterministic checks passed.`);
