import {useRef,useState} from "react";
import {ArrowDownToLine,FileUp,FolderOpen} from "lucide-react";
import {applyRecipe,exportRecipe,importRecipe,MAX_RECIPE_BYTES,type Recipe} from "./recipe.ts";
import {inspectStandard,type CompanyStandard} from "./standards.ts";
import {LABELS,type Workflow} from "./model.ts";

export function RecipePanel({workflow,standard,blocked,onApply,onDownload}:{workflow:Workflow;standard:CompanyStandard;blocked:boolean;onApply:(workflow:Workflow)=>void;onDownload:(data:string)=>void}){
 const [open,setOpen]=useState(false),[name,setName]=useState("Team CI recipe"),[candidate,setCandidate]=useState<Recipe|null>(null),[error,setError]=useState(""),[notice,setNotice]=useState("");
 const generation=useRef(0);
 const findings=candidate?inspectStandard(candidate.workflow,standard):[];
 const permitted=!!candidate&&!blocked&&findings.every(f=>f.status==="pass");
 return <section className="ws-recipe" aria-label="Reusable workflow recipes">
  <div className="ws-guided-title"><div><strong><FolderOpen size={16}/> Reusable workflow recipes</strong><p>Share a graph across repositories without carrying source, credentials, approvals or review evidence.</p></div><button type="button" className="ws-button" aria-expanded={open} onClick={()=>setOpen(x=>!x)}>{open?"Close recipes":"Reuse or save a recipe"}</button></div>
  {open&&<div className="ws-recipe-content">
   <div className="ws-recipe-controls">
    <label className="ws-recipe-name">Recipe name<input value={name} maxLength={60} onChange={e=>setName(e.target.value)} /></label>
    <button type="button" className="ws-button" onClick={()=>{setError("");setNotice("");try{onDownload(exportRecipe(name,workflow));setNotice("Local graph recipe downloaded.")}catch(err){setError(err instanceof Error?err.message:"Could not export this recipe.")}}}><ArrowDownToLine size={15}/> Save current graph</button>
    <label className="ws-button ws-import"><FileUp size={15}/> Read recipe<input type="file" aria-label="Read a workflow recipe JSON" accept=".json,application/json" onChange={async e=>{const f=e.currentTarget.files?.[0];e.currentTarget.value="";if(!f)return;const stamp=++generation.current;setCandidate(null);setError("");setNotice("");try{if(f.size>MAX_RECIPE_BYTES)throw Error("Recipe must be at most 8 KB.");const next=importRecipe(await f.text());if(stamp===generation.current)setCandidate(next)}catch(err){if(stamp===generation.current)setError(err instanceof Error?err.message:"Could not read this recipe.")}}}/></label>
   </div>
   {candidate&&<div className="ws-recipe-preview">
    <h3>{candidate.name}</h3>
    <p>{candidate.workflow.stack==="node"?"Node.js / npm":"Python / pytest"} · {candidate.workflow.steps.length} steps · {candidate.workflow.edges.length} connections · {candidate.workflow.steps.find(s=>s.id==="setup")!.retry} setup retries</p>
    <ul aria-label="Recipe steps">{candidate.workflow.steps.map(s=><li key={s.id}>{LABELS[s.id].name}</li>)}</ul>
    <p role="status" className={permitted?"ws-valid":"ws-invalid"}>{permitted?"Matches the current company standard.":blocked?"Resolve the company-standard import error first.":"Blocked by the current company standard."}</p>
    {findings.filter(f=>f.status==="blocked").map(f=><p key={f.id}>{f.label}: {f.detail}</p>)}
    <p>Replacing the graph clears the current simulation, pinned repository, preflight and draft review. The current company standard stays in force.</p>
    <div className="ws-recipe-actions"><button type="button" className="ws-button ws-primary" disabled={!permitted} onClick={()=>{if(!permitted||!candidate)return;try{onApply(applyRecipe(candidate,standard));setName(candidate.name);setCandidate(null);setNotice("Recipe loaded. Pin a fresh target before repository-specific review.")}catch(err){setError(err instanceof Error?err.message:"Could not apply the recipe.")}}}>Replace graph with recipe</button><button type="button" className="ws-button" onClick={()=>{generation.current++;setCandidate(null)}}>Discard preview</button></div>
   </div>}
   {error&&<p className="ws-error" role="alert">{error}</p>}
   {notice&&<p className="ws-valid" role="status">{notice}</p>}
   {!candidate&&!notice&&<p className="ws-muted-text">Read a recipe to preview its steps and policy compatibility. Importing never executes or publishes a workflow.</p>}
  </div>}
 </section>;
}
