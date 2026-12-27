/** Read-only explanation of the manual CI draft's check dependencies.
 * Visual preparation/control nodes are not standalone CI jobs.
 */
import { KINDS, validate, type Kind, type Workflow } from "./model.ts";

const CHECKS = ["lint", "test", "build"] as const;
type Check = typeof CHECKS[number];
export type CheckPlan = { id: Check; needs: Check[]; layer: number };
export type DependencyPlan = {
  checks: CheckPlan[];
  layers: Check[][];
} | null;

export function dependencyPlan(workflow: Workflow): DependencyPlan {
  // Reject malformed inputs before the shared validation touches graph fields.
  if (!workflow || !Array.isArray(workflow.steps) || !Array.isArray(workflow.edges) ||
      workflow.steps.length > 8 || workflow.edges.length > 20 ||
      workflow.steps.some(s => !s || !KINDS.includes(s.id)) ||
      workflow.edges.some(e => !e || !KINDS.includes(e.from) || !KINDS.includes(e.to)) ||
      validate(workflow).length) return null;
  const present = CHECKS.filter(id => workflow.steps.some(s => s.id === id));
  const reachable = (from: Kind, to: Kind) => {
    const visited = new Set<Kind>([from]);
    const queue: Kind[] = [from];
    while (queue.length) {
      const node = queue.shift()!;
      for (const e of workflow.edges) {
        if (e.from !== node || visited.has(e.to)) continue;
        if (e.to === to) return true;
        visited.add(e.to);
        queue.push(e.to);
      }
    }
    return false;
  };
  // compileDraft includes all transitive upstream checks in 'needs'.
  const dependencies = new Map(present.map(id =>
    [id, present.filter(other => other !== id && reachable(other, id))] as const));
  const depths = new Map<Check, number>();
  const depth = (id: Check): number => {
    const known = depths.get(id);
    if (known !== undefined) return known;
    const value = 1 + Math.max(0, ...dependencies.get(id)!.map(depth));
    depths.set(id, value);
    return value;
  };
  const checks = present.map(id => ({id, needs: dependencies.get(id)!, layer: depth(id)}));
  const layers = Array.from({length: Math.max(...checks.map(c=>c.layer))},(_,i)=>
    checks.filter(c=>c.layer===i+1).map(c=>c.id));
  return {checks, layers};
}
