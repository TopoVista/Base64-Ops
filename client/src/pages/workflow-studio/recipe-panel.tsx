import {useRef,useState} from "react";
import {ArrowDownToLine,FileUp,FolderOpen,GitCompareArrows} from "lucide-react";
import {applyRecipe,exportRecipe,importRecipe,MAX_RECIPE_BYTES,type Recipe} from "./recipe.ts";
import {inspectStandard,type CompanyStandard} from "./standards.ts";
import {LABELS,type Workflow} from "./model.ts";
import {compareRecipes,recipeReviewBinding} from "./recipe-compare.ts";

export function RecipePanel({workflow,standard,blocked,onApply,onDownload}:{workflow:Workflow;standard:CompanyStandard;blocked:boolean;onApply:(workflow:Workflow)=>void;onDownload:(data:string)=>void}){
 const [open,setOpen]=useState(false),[name,setName]=useState("Team CI recipe"),[candidate,setCandidate]=useState<Recipe|null>(null),[error,setError]=useState(""),[notice,setNotice]=useState(""),[review,setReview]=useState<{binding:string|null;accepted:boolean}>({binding:null,accepted:false});
 const generation=useRef(0);
 const findings=candidate?inspectStandard(candidate.workflow,standard):[];
 const comparison=candidate?compareRecipes(workflow,candidate.workflow,standard,blocked):null;
 const binding=recipeReviewBinding(workflow,candidate,standard,blocked);
 // Clear stale acceptance as part of render reconciliation, not after paint.
 // Even restoring an earlier reviewed graph requires another confirmation.
 if(review.binding!==binding)setReview({binding,accepted:false});
 const permitted=binding!==null,confirmed=permitted&&review.binding===binding&&review.accepted;
 const runtimeLabel=(stack:Workflow["stack"])=>stack==="node"?"Node.js / npm":"Python / pytest";
 return <section className="ws-recipe" aria-label="Reusable workflow recipes">
  <div className="ws-guided-title"><div><strong><FolderOpen size={16}/> Reusable workflow recipes</strong><p>Share a graph across repositories without carrying source, credentials, approvals or review evidence.</p></div><button type="button" className="ws-button" aria-expanded={open} onClick={()=>setOpen(x=>!x)}>{open?"Close recipes":"Reuse or save a recipe"}</button></div>
  {open&&<div className="ws-recipe-content">
   <div className="ws-recipe-controls">
    <label className="ws-recipe-name">Recipe name<input value={name} maxLength={60} onChange={e=>setName(e.target.value)} /></label>
    <button type="button" className="ws-button" onClick={()=>{setError("");setNotice("");try{onDownload(exportRecipe(name,workflow));setNotice("Local graph recipe downloaded.")}catch(err){setError(err instanceof Error?err.message:"Could not export this recipe.")}}}><ArrowDownToLine size={15}/> Save current graph</button>
    <label className="ws-button ws-import"><FileUp size={15}/> Read recipe<input type="file" aria-label="Read a workflow recipe JSON" accept=".json,application/json" onChange={async e=>{const f=e.currentTarget.files?.[0];e.currentTarget.value="";if(!f)return;const stamp=++generation.current;setReview({binding:null,accepted:false});setCandidate(null);setError("");setNotice("");try{if(f.size>MAX_RECIPE_BYTES)throw Error("Recipe must be at most 8 KB.");const next=importRecipe(await f.text());if(stamp===generation.current)setCandidate(next)}catch(err){if(stamp===generation.current)setError(err instanceof Error?err.message:"Could not read this recipe.")}}}/></label>
   </div>
   {candidate&&<div className="ws-recipe-preview">
    <h3>{candidate.name}</h3>
    <p>{candidate.workflow.stack==="node"?"Node.js / npm":"Python / pytest"} · {candidate.workflow.steps.length} steps · {candidate.workflow.edges.length} connections · {candidate.workflow.steps.find(s=>s.id==="setup")!.retry} setup retries</p>
    {comparison&&<section className="ws-recipe-diff" aria-label="Recipe change comparison">
     <h4><GitCompareArrows size={15}/> Local change review</h4>
     <p>Read-only comparison against the current graph. No CI is executed.</p>
     {comparison.detail?<div className="ws-recipe-diff-grid">
      <div><strong>Runtime</strong><span>{comparison.detail.runtime.changed?`${runtimeLabel(comparison.detail.runtime.before)} → ${runtimeLabel(comparison.detail.runtime.after)}`:`Unchanged (${runtimeLabel(comparison.detail.runtime.before)})`}</span></div>
      <div><strong>Graph steps</strong><span>Added: {comparison.detail.steps.added.join(", ")||"None"}</span><span>Removed: {comparison.detail.steps.removed.join(", ")||"None"}</span></div>
      <div><strong>Connections</strong><span>Added: {comparison.detail.edges.added.join(" · ")||"None"}</span><span>Removed: {comparison.detail.edges.removed.join(" · ")||"None"}</span></div>
      <div><strong>Setup retry budget</strong><span>{comparison.detail.retry.changed?`${comparison.detail.retry.before} → ${comparison.detail.retry.after}`:`Unchanged (${comparison.detail.retry.before})`}</span></div>
     </div>:<p className="ws-error" role="status">Comparison unavailable: {comparison.validity.current?"the candidate graph is invalid":"the current graph is invalid"}. Fix or reset the invalid graph first.</p>}
     <div className="ws-recipe-standard"><strong>Company standard</strong><span>Current: {comparison.compatibility.current?"compatible":"blocked"}</span><span>Candidate: {comparison.compatibility.candidate?"compatible":"blocked"}</span></div>
    </section>}
    <ul aria-label="Recipe steps">{candidate.workflow.steps.map(s=><li key={s.id}>{LABELS[s.id].name}</li>)}</ul>
    <p role="status" className={permitted?"ws-valid":"ws-invalid"}>{permitted?"Matches the current company standard.":blocked?"Resolve the company-standard import error first.":comparison&&!comparison.detail?"Fix the invalid graph before replacement.":"Blocked by the current company standard."}</p>
    {findings.filter(f=>f.status==="blocked").map(f=><p key={f.id}>{f.label}: {f.detail}</p>)}
    <p>Replacing the graph clears the current simulation, pinned repository, preflight and draft review. The current company standard stays in force.</p>
    <label className="ws-confirm"><input type="checkbox" checked={confirmed} disabled={!permitted} onChange={e=>setReview({binding,accepted:permitted&&e.target.checked})}/> I reviewed this local diff and understand that replacing the graph clears simulation, target, preflight, and draft review.</label>
    <div className="ws-recipe-actions"><button type="button" className="ws-button ws-primary" disabled={!permitted||!confirmed} onClick={()=>{if(!permitted||!candidate||!confirmed||review.binding!==recipeReviewBinding(workflow,candidate,standard,blocked))return;try{onApply(applyRecipe(candidate,standard));setName(candidate.name);setCandidate(null);setReview({binding:null,accepted:false});setNotice("Recipe loaded. Pin a fresh target before repository-specific review.")}catch(err){setError(err instanceof Error?err.message:"Could not apply the recipe.")}}}>Replace graph with recipe</button><button type="button" className="ws-button" onClick={()=>{generation.current++;setCandidate(null);setReview({binding:null,accepted:false})}}>Discard preview</button></div>
   </div>}
   {error&&<p className="ws-error" role="alert">{error}</p>}
   {notice&&<p className="ws-valid" role="status">{notice}</p>}
   {!candidate&&!notice&&<p className="ws-muted-text">Read a recipe to preview its steps and policy compatibility. Importing never executes or publishes a workflow.</p>}
  </div>}
 </section>;
}
