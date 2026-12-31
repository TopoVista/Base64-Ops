# Source Graph — research and verification scope

The old Workflow Studio models eight synthetic pipeline steps only. Its repository
draft exports a new separately named workflow, not a transformation of existing
source. Connect a diagram to real declared dependency text without making it a
second remote execution system.

## Source research and design decision
- GitHub Actions already shows jobs, dependency edges, and recorded logs:
  https://docs.github.com/en/actions/how-tos/monitor-workflows/use-the-visualization-graph
- GitHub defines needs and failure/skip propagation: https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-jobs
- Job outputs and runtime dependencies differ from mere scheduling edges:
  https://docs.github.com/en/actions/reference/workflows-and-actions/contexts
- n8n's workflow nodes and connections are execution-engine concepts:
  https://github.com/n8n-io/n8n-docs/blob/main/docs/build/understand-workflows/workflow-components/connect-nodes-together.md
- Argo Workflows already executes dependency DAGs:
  https://argo-workflows.readthedocs.io/en/latest/walk-through/dag/
- Backstage declares component/API/resource relations:
  https://backstage.io/docs/features/software-catalog/system-model/
- Kubernetes desired Service selectors are not runtime network evidence:
  https://kubernetes.io/docs/concepts/services-networking/service/
- Kafka has separate broker/topic/partition/consumer semantics:
  https://kafka.apache.org/documentation/
- Grafana supports declared provisioning including sensitive data-source settings:
  https://grafana.com/docs/grafana/latest/administration/provisioning/
- Codex can edit/test repositories. This is a narrower repeatable visual review
  workflow, not a claim that other tools cannot do it.

## Workflow and guardrails
Open Source Graph from the public Studio; try the synthetic fixture or explicitly
import a public/authorized redacted workflow text (<=64KB UTF-8). Existing
authorized IDE offers a bounded, hash-checked workspace text snapshot download
when the selected workflow is nontruncated, unredacted, editable, and unmodified.
Only existing snapshot metadata enters route navigation, never source content.
Select the local file; verify it matches the workspace hash/path when supplied.
Manual provenance and freshness remain unverified; this is not a Git blob proof.

Inspect declared job IDs, source lines, dependency edges, and topological layers.
Add one nonredundant dependency using the selected job and prerequisite.
Only a narrowly supported manual-dispatch read-only-check workflow is editable;
other static DAGs may be inspected. Dynamic dependencies, duplicate mapping keys,
aliases, unsupported structures, dangling dependencies, and cycles are refused.
No job, condition, secret, privilege, command, trigger, or existing dependency
is changed. Additive dependencies can delay or skip downstream jobs; this is
shown explicitly and is not a recommendation to modify a required check.
Use a source-range edit and reparse/compare to verify only the intended semantic
field changed. Preserve exact source outside the edited string, including comments
and line endings. No full provider schema or runtime verification is performed.
Explicit review checkbox before local patch or hashed receipt export. It has no
approval or deployment effect. No external commands, network calls, model calls,
credential use or remote mutations are part of this feature.

This vertical slice is static CI scheduling, not Kubernetes/Kafka/Grafana runtime
topology. Future typed adapters require explicit configuration evidence and
separate validation. Never infer dataflow, health, actual runtime traffic or
authorization from a static diagram.

## Tests
Run from client: node --experimental-strip-types scripts/check-source-graph.mjs.
The existing public Chromium suite also exercises original/candidate diagram,
exact patch export, import view-only gate and responsive 1440/390/320 screenshots.
