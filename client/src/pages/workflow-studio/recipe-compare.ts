import {KINDS,LABELS,type Edge,type Stack,type Workflow} from "./model.ts";
import {parseRecipe,type Recipe} from "./recipe.ts";
import {inspectStandard,type CompanyStandard} from "./standards.ts";

type Changes={added:string[];removed:string[]};
type ComparisonStatus={current:boolean;candidate:boolean};
type ComparisonDetail={
 runtime:{before:Stack;after:Stack;changed:boolean};
 steps:Changes;edges:Changes;
 retry:{before:number;after:number;changed:boolean};
};
export type RecipeComparison={
 validity:ComparisonStatus;compatibility:ComparisonStatus;detail:ComparisonDetail|null;
};
const rank=(kind:Edge["from"])=>KINDS.indexOf(kind);
const edgeLabel=(edge:Edge)=>`${LABELS[edge.from].name} → ${LABELS[edge.to].name}`;
const edgeKey=(edge:Edge)=>`${edge.from}:${edge.to}`;
function changed(before:readonly string[],after:readonly string[]):Changes{
 return {added:after.filter(value=>!before.includes(value)),removed:before.filter(value=>!after.includes(value))};
}
function checkedGraph(raw:unknown):Workflow|null{
 try{return parseRecipe({schemaVersion:1,scope:"local-workflow-recipe",name:"Comparison",workflow:raw}).workflow}
 catch{return null}
}
function orderedEdges(workflow:Workflow){
 return [...workflow.edges].sort((a,b)=>rank(a.from)-rank(b.from)||rank(a.to)-rank(b.to));
}
function passes(workflow:Workflow|null,standard:unknown,blocked:boolean):boolean{
 return !!workflow&&!blocked&&inspectStandard(workflow,standard).every(finding=>finding.status==="pass");
}

/** Pure local comparison of allowlisted, structurally valid graphs. */
export function compareRecipes(current:unknown,candidate:unknown,standard:unknown,blocked=false):RecipeComparison{
 const left=checkedGraph(current),right=checkedGraph(candidate);
 const validity={current:!!left,candidate:!!right};
 const compatibility={current:passes(left,standard,blocked),candidate:passes(right,standard,blocked)};
 if(!left||!right)return {validity,compatibility,detail:null};
 const leftSteps=KINDS.filter(kind=>left.steps.some(step=>step.id===kind)).map(kind=>LABELS[kind].name);
 const rightSteps=KINDS.filter(kind=>right.steps.some(step=>step.id===kind)).map(kind=>LABELS[kind].name);
 const leftEdges=orderedEdges(left),rightEdges=orderedEdges(right);
 const leftKeys=leftEdges.map(edgeKey),rightKeys=rightEdges.map(edgeKey),edgeChange=changed(leftKeys,rightKeys);
 const before=left.steps.find(step=>step.id==="setup")!.retry,after=right.steps.find(step=>step.id==="setup")!.retry;
 return {validity,compatibility,detail:{
  runtime:{before:left.stack,after:right.stack,changed:left.stack!==right.stack},
  steps:changed(leftSteps,rightSteps),
  edges:{added:edgeChange.added.map(key=>edgeLabel(rightEdges[rightKeys.indexOf(key)])),removed:edgeChange.removed.map(key=>edgeLabel(leftEdges[leftKeys.indexOf(key)]))},
  retry:{before,after,changed:before!==after},
 }};
}

/** Confirmation is tied to the exact review inputs, never a generic boolean. */
export function recipeReviewBinding(current:Workflow,candidate:Recipe|null,standard:CompanyStandard,blocked:boolean):string|null{
 if(!candidate||blocked)return null;
 const result=compareRecipes(current,candidate.workflow,standard,blocked);
 if(!result.detail||!result.compatibility.candidate)return null;
 try{parseRecipe(candidate)}catch{return null}
 return JSON.stringify({current,candidate,standard,blocked});
}
