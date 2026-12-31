# Static workflow comparator — collaborator fixture review

The collaborator-provided, owner-reviewed bank is data at
`client/tests/fixtures/workflow-compare-collaborator-bank.json`, not an Actions
workflow. All 20 pairs (40 YAML strings) are consumed by the existing frontend
parser/comparator, never executed, dispatched, loaded as dynamic code, expanded
into matrix instances, or resolved through provider/reusable-workflow calls.

## Reproduced defect

F09 was the sole failing pair in the baseline run at
`4cbe800768a15c5bf1640d39f97ad3e76b3f759f`: reordering two prerequisites and
changing a single prerequisite from scalar to list yielded two false
`modified: needs` job records. The validated edge set was identical.
[GitHub workflow syntax](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#jobsjob_idneeds)
defines needs as prerequisite job identifiers, accepted as string or string
array. Compare only the normalized, validated dependency set for retained jobs.
Exact source hashes still differ; source order remains intact; every other
field retains the existing canonical comparison (including order-sensitive
steps, matrix declarations and path/branch filters). No editing, input
validation, approval, or unknown-impact gate changed.

## Result

- F01–13: static job IDs, modified fields, normalized needs, exact edges, trigger
  deltas, local hashes, and seeded downstream review sets verified. F07 adds a
  redundant declared edge without adding a transitive pair; distinct concepts.
- F14: schedule array is valid GitHub syntax, but the existing comparator accepts
  only map/null event configuration. The graph-only parser sees static job
  declarations; the comparator explicitly withholds both pair results. This
  distinction is expected and remains unchanged; no claim scheduler behavior
  or silently infer trigger equivalence.
  [GitHub schedule syntax](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#onschedule)
- F15–19: known declared IDs/edges and changed field names verified. Because
  they contain conditional, literal/dynamic matrix or unresolved reusable calls,
  dependency impact remains unknown under current safety policy. No runtime
  expression/remote or local callee evaluation.
- F20: dangling needs after job deletion is intentionally invalid. Valid base
  summary retained, candidate and all comparative/impact fields withheld.

The fixture oracle's **nonreflexive all-pair declared reachability** is checked
by the test's transitive walk of actual returned edges, separately from the
product's **changed-job-seeded downstream set**, which includes the changed jobs
themselves. They are not interchangeable, and neither predicts actual execution.
The test also checks exact source hashes and absence of raw step/conditional/
reusable text in read-only receipts.

Run from `client`:
`node --experimental-strip-types scripts/check-collaborator-fixtures.mjs`
or existing `node --experimental-strip-types scripts/check-source-graph.mjs`.
Baseline: one F09 failure, 19 expected results. After targeted fix:
805 collaborator assertions and 90 existing source graph/comparison assertions pass.
No workflow execution, owner source write, provider call, or deployment.
