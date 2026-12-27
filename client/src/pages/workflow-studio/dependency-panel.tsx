import { dependencyPlan } from "./dependency-plan.ts";
import { LABELS, type Workflow } from "./model.ts";

export function DependencyPlanPanel({workflow, standardPass}: {workflow: Workflow; standardPass: boolean}) {
  const plan=dependencyPlan(workflow);
  return <details className="ws-dependency-plan">
    <summary>
      <span>Check dependencies</span>
      <small>{plan ? `${plan.layers.length} ${plan.layers.length===1?"level":"levels"} · ${plan.checks.length} draft ${plan.checks.length===1?"job":"jobs"}` : "Graph needs attention"}</small>
    </summary>
    {!plan ? <p role="status">Fix the graph connections to see a draft dependency plan.</p> : <>
      {!standardPass && <p role="status" className="ws-dependency-blocked">Company standard blocks export. These are proposed dependencies only.</p>}
      <p>The local CI draft runs each check as its own job. Checks with no upstream dependencies may start together, if runners are available.</p>
      <ol className="ws-dependency-levels" aria-label="Check dependency levels">
        {plan.layers.map((ids,i)=><li key={i}>
          <span className="ws-dependency-level">Level {i+1}</span>
          <ul>{ids.map(id=>{
            const check=plan.checks.find(c=>c.id===id)!;
            return <li key={id}>
              <strong>{LABELS[id].name}</strong>
              <small>{check.needs.length ? "After "+check.needs.map(k=>LABELS[k].name).join(", ") : "No upstream check"}</small>
            </li>;
          })}</ul>
        </li>)}
      </ol>
      <p>Levels show dependency depth, not a synchronized schedule or a time estimate. Each job installs its own dependencies; human review remains external. This panel does not execute or inspect a connected repository.</p>
    </>}
  </details>;
}
