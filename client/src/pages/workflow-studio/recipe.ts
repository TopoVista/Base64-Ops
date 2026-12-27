import {KINDS,validate,type Kind,type Workflow} from "./model.ts";
import {inspectStandard,type CompanyStandard} from "./standards.ts";

export const MAX_RECIPE_BYTES=8192;
export type Recipe={schemaVersion:1;scope:"local-workflow-recipe";name:string;workflow:Workflow};

function exact(value:unknown,keys:string[]):Record<string,unknown>{
 if(!value||typeof value!=="object"||Array.isArray(value))throw Error("Expected a recipe object.");
 const row=value as Record<string,unknown>;
 if(Object.keys(row).length!==keys.length||keys.some(key=>!Object.hasOwn(row,key)))throw Error("Unsupported recipe fields. Only local graph configuration is accepted.");
 return row;
}
export function parseRecipe(value:unknown):Recipe{
 const v=exact(value,["schemaVersion","scope","name","workflow"]);
 if(v.schemaVersion!==1||v.scope!=="local-workflow-recipe")throw Error("Unsupported workflow recipe version.");
 if(typeof v.name!=="string"||!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,59}$/.test(v.name))throw Error("Name must be 1–60 letters, numbers, spaces or ._-.");
 const w=exact(v.workflow,["stack","steps","edges"]);
 if((w.stack!=="node"&&w.stack!=="python")||!Array.isArray(w.steps)||w.steps.length>8||!Array.isArray(w.edges)||w.edges.length>20)throw Error("Unsupported runtime or graph size.");
 const steps=w.steps.map(raw=>{
  const s=exact(raw,["id","retry"]);
  if(!KINDS.includes(s.id as Kind)||typeof s.retry!=="number"||!Number.isInteger(s.retry)||s.retry<0||s.retry>2)throw Error("Invalid recipe step or retry budget.");
  return {id:s.id as Kind,retry:s.retry};
 });
 const edges=w.edges.map(raw=>{
  const e=exact(raw,["from","to"]);
  if(!KINDS.includes(e.from as Kind)||!KINDS.includes(e.to as Kind))throw Error("Invalid recipe connection.");
  return {from:e.from as Kind,to:e.to as Kind};
 });
 const workflow:Workflow={stack:w.stack,steps,edges};
 const errors=validate(workflow);
 if(errors.length)throw Error(errors.join(" "));
 return {schemaVersion:1,scope:"local-workflow-recipe",name:v.name,workflow};
}
export function importRecipe(text:string):Recipe{
 if(new TextEncoder().encode(text).length>MAX_RECIPE_BYTES)throw Error("Recipe must be at most 8 KB.");
 return parseRecipe(JSON.parse(text));
}
export function exportRecipe(name:string,workflow:Workflow):string{
 return JSON.stringify(parseRecipe({schemaVersion:1,scope:"local-workflow-recipe",name,workflow}),null,2);
}
export function applyRecipe(recipe:Recipe,standard:CompanyStandard):Workflow{
 const r=parseRecipe(recipe);
 if(inspectStandard(r.workflow,standard).some(f=>f.status!=="pass"))throw Error("Recipe does not satisfy the current company standard.");
 return r.workflow;
}
