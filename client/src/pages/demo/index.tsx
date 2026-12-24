import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  FileCode2,
  Folder,
  GitBranch,
  GitPullRequest,
  Pause,
  Play,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Workflow,
} from "lucide-react";
import { useEffect, useState } from "react";

const steps = [
  {
    title: "Failure captured",
    caption:
      "Base64 pins the failing workflow, job, log window, and commit before suggesting anything.",
  },
  {
    title: "Evidence checked",
    caption:
      "It compares the failed workflow with the repository layout at that exact SHA.",
  },
  {
    title: "Exact repair reviewed",
    caption:
      "Only the smallest supported workflow change is proposed in a green/red diff.",
  },
  {
    title: "Change staged",
    caption:
      "Applying changes updates only this local review draft. GitHub is untouched.",
  },
  {
    title: "Delivery simulated",
    caption:
      "The fixture previews what approval-bound delivery would look like. No branch, PR or CI run is created.",
  },
] as const;

const sourceBefore = [
  "name: Frontend CI",
  "on: [push, pull_request]",
  "",
  "defaults:",
  "  run:",
  "    working-directory: ./server",
  "",
  "jobs:",
  "  frontend-build:",
  "    runs-on: ubuntu-latest",
  "    steps:",
  "      - uses: actions/checkout@v4",
  "      - run: npm ci",
  "      - run: npm run build",
];

function Stepper({
  active,
  onSelect,
}: {
  active: number;
  onSelect: (index: number) => void;
}) {
  return (
    <ol
      className="grid gap-2 md:grid-cols-5"
      aria-label="Safe Repair demo steps"
    >
      {steps.map((step, index) => (
        <li key={step.title}>
          <button
            type="button"
            onClick={() => onSelect(index)}
            aria-current={active === index ? "step" : undefined}
            className={`group w-full rounded-lg border px-3 py-2 text-left transition-all ${active === index ? "border-cyan-300/70 bg-cyan-400/15 shadow-[0_0_22px_rgba(34,211,238,0.14)]" : index < active ? "border-emerald-400/30 bg-emerald-400/5 hover:border-emerald-400/60" : "border-slate-700 bg-slate-900/50 hover:border-slate-500"}`}
          >
            <span
              className={`mr-1.5 inline-flex size-4 items-center justify-center rounded-full text-[9px] font-bold ${index < active ? "bg-emerald-400 text-slate-950" : active === index ? "bg-cyan-300 text-slate-950" : "bg-slate-700 text-slate-300"}`}
            >
              {index < active ? "✓" : index + 1}
            </span>
            <span className="text-[11px] font-semibold text-slate-100">
              {step.title}
            </span>
          </button>
        </li>
      ))}
    </ol>
  );
}

function SourceView({ active }: { active: number }) {
  return (
    <div className="min-h-0 overflow-auto bg-[#1e1e1e] font-mono text-[12px] leading-6 text-[#d4d4d4]">
      <div className="sticky top-0 flex items-center gap-2 border-b border-white/10 bg-[#252526] px-4 py-2 text-[10px] text-[#cccccc]">
        <FileCode2 className="size-3.5 text-[#519aba]" />{" "}
        .github/workflows/ci.yml{" "}
        <span className="ml-auto text-[#858585]">abc1234</span>
      </div>
      <pre className="p-4">
        {sourceBefore.map((line, index) => {
          const changed = index === 5;
          const value =
            active >= 3 && changed ? "    working-directory: ./client" : line;
          return (
            <div
              key={`${line}-${index}`}
              className={`grid grid-cols-[2rem_1fr] px-2 ${changed ? (active >= 3 ? "bg-[#144620] text-[#d7f0d7]" : "bg-[#4b1818] text-[#ffd7d7]") : ""}`}
            >
              <span className="select-none pr-3 text-right text-[#858585]">
                {index + 1}
              </span>
              <code>{value || " "}</code>
            </div>
          );
        })}
      </pre>
    </div>
  );
}

function ExactDiff() {
  return (
    <div className="overflow-hidden rounded-md border border-slate-700 bg-[#0d1117] font-mono text-[12px] leading-6">
      <div className="border-b border-slate-700 bg-slate-900 px-3 py-2 text-[10px] text-slate-300">
        .github/workflows/ci.yml · 1 file · +1 −1
      </div>
      <div className="px-3 py-3 text-slate-300">@@ -3,7 +3,7 @@</div>
      <div className="bg-rose-500/20 px-3 text-rose-100">
        − working-directory: ./server
      </div>
      <div className="bg-emerald-500/20 px-3 text-emerald-100">
        + working-directory: ./client
      </div>
    </div>
  );
}

export default function DemoPage() {
  const [scenario, setScenario] = useState<"current" | "fixed" | "unknown">("current");
  const [active, setActive] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [commitMessage, setCommitMessage] = useState(
    "fix(ci): run frontend workflow from client",
  );
  useEffect(() => {
    if (!playing || scenario !== "current") return;
    const timer = window.setInterval(
      () => setActive((current) => (current + 1) % steps.length),
      4_600,
    );
    return () => window.clearInterval(timer);
  }, [playing, scenario]);
  const select = (index: number) => {
    setPlaying(false);
    setActive(index);
  };
  const current = steps[active];
  const switchScenario = (next: typeof scenario) => {
    setScenario(next);
    setPlaying(false);
    setActive(0);
  };

  return (
    <main className="min-h-dvh bg-[#090d16] px-3 py-4 text-slate-100 sm:px-6 sm:py-7">
      <section className="mx-auto max-w-[1440px]">
        <header className="mb-5 flex flex-wrap items-center gap-3">
          <div className="mr-auto">
            <p className="flex items-center gap-2 text-sm font-semibold">
              <ShieldCheck className="size-4 text-cyan-300" /> Safe Repair
              Playground
            </p>
            <p className="mt-1 text-xs text-slate-400">
              Click through a evidence → diff → approval → simulated delivery
              loop. This is a deterministic fixture: it never reads GitHub or
              changes a repository.
            </p>
          </div>
          <button
            type="button"
            disabled={scenario !== "current"}
            onClick={() => setPlaying((value) => !value)}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium hover:border-cyan-300/70"
          >
            {playing ? (
              <Pause className="size-3.5" />
            ) : (
              <Play className="size-3.5" />
            )}
            {playing ? "Pause" : "Play tour"}
          </button>
          <button
            type="button"
            onClick={() => {
              setScenario("current");
              setActive(0);
              setPlaying(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium hover:border-cyan-300/70"
          >
            <RotateCcw className="size-3.5" /> Replay
          </button>
        </header>
        <div className="mb-4 rounded-xl border border-slate-700 bg-slate-900/70 p-3">
          <p className="mb-2 text-xs font-semibold text-slate-200">Choose an incident fixture</p>
          <div className="grid gap-2 sm:grid-cols-3" aria-label="Incident scenario">
            {([
              ["current", "Still failing", "Current HEAD still uses ./server."],
              ["fixed", "Historical path fixed", "Current HEAD uses ./client and has package.json."],
              ["unknown", "Not enough evidence", "Current workflow or manifest proof is unavailable."],
            ] as const).map(([key, title, description]) => (
              <button key={key} type="button" aria-pressed={scenario === key}
                onClick={() => switchScenario(key)}
                className={`rounded-lg border p-3 text-left focus-visible:outline focus-visible:outline-cyan-300 ${scenario === key ? "border-cyan-400 bg-cyan-400/10" : "border-slate-700 bg-slate-950/60 hover:border-slate-500"}`}>
                <span className="block text-sm font-semibold">{title}</span>
                <span className="mt-1 block text-xs text-slate-300">{description}</span>
              </button>
            ))}
          </div>
        </div>
        {scenario !== "current" ? (
          <section className="rounded-xl border border-slate-700 bg-slate-900 p-5 sm:p-8" aria-live="polite">
            <p className={`text-xs font-bold tracking-wider ${scenario === "fixed" ? "text-emerald-300" : "text-amber-200"}`}>
              {scenario === "fixed" ? "HISTORICAL_FIXED · PATH CONDITION ONLY" : "HISTORICAL_NEEDS_VERIFICATION"}
            </p>
            <h1 className="mt-2 text-2xl font-semibold">{scenario === "fixed" ? "Stop: the historical path is already repaired" : "Stop: current applicability is unknown"}</h1>
            <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-300">
              The old failed revision points to ./server. {scenario === "fixed" ? "The current fixture points to ./client and contains a tracked package.json. This resolves the path condition, not proof the whole CI workflow passes." : "Without a verified current workflow and manifest, the system cannot know whether the incident remains applicable."}
            </p>
            <div className="mt-6 grid gap-3 sm:grid-cols-2">
              <article className="rounded border border-slate-700 bg-slate-950 p-4">
                <h2 className="text-sm font-semibold text-slate-200">Failed revision · abc1234</h2>
                <p className="mt-2 font-mono text-xs">working-directory: ./server</p>
                <p className="mt-1 text-xs text-rose-300">ENOENT: server/package.json</p>
              </article>
              <article className="rounded border border-slate-700 bg-slate-950 p-4">
                <h2 className="text-sm font-semibold text-slate-200">Current revision · {scenario === "fixed" ? "def5678" : "unavailable"}</h2>
                <p className="mt-2 font-mono text-xs">{scenario === "fixed" ? "working-directory: ./client" : "working-directory: unknown"}</p>
                <p className={`mt-1 text-xs ${scenario === "fixed" ? "text-emerald-300" : "text-amber-200"}`}>{scenario === "fixed" ? "Tracked client/package.json present" : "Current manifest proof: not available"}</p>
              </article>
            </div>
            <p className="mt-5 rounded-lg border border-slate-600 bg-slate-950 p-4 text-sm font-semibold">
              No patch prepared · no approval created · no draft PR · no CI run.
            </p>
            <p className="mt-3 text-xs text-slate-400">Illustrative local fixture only; no GitHub or model calls were made.</p>
            <button type="button" onClick={() => switchScenario("current")} className="mt-5 rounded-lg bg-cyan-400 px-4 py-2 text-sm font-semibold text-slate-950">Compare still-failing scenario</button>
          </section>
        ) : <>
        <Stepper active={active} onSelect={select} />
        <div
          className="mt-4 rounded-xl border border-cyan-400/20 bg-cyan-400/[0.06] px-4 py-3 text-sm text-slate-200"
          aria-live="polite"
        >
          <span className="font-semibold text-cyan-200">
            {active + 1}. {current.title}:
          </span>{" "}
          {current.caption}
        </div>
        <section className="mt-4 overflow-hidden rounded-xl border border-slate-700/80 bg-[#111827] shadow-2xl shadow-black/30">
          <div className="flex h-9 items-center gap-3 border-b border-slate-700 bg-[#181818] px-4 text-[11px] text-slate-400">
            <span className="font-semibold text-slate-100">
              fixture/actions-path — Base64 Code
            </span>
            <span className="ml-auto inline-flex items-center gap-1 font-mono">
              <GitBranch className="size-3" /> main
            </span>
            <span className="font-mono">abc1234</span>
          </div>
          <div className="grid min-h-[640px] grid-cols-1 lg:grid-cols-[220px_minmax(0,1fr)_300px]">
            <aside className="border-b border-slate-700 bg-[#181818] p-3 lg:border-b-0 lg:border-r">
              <p className="mb-3 text-[10px] font-bold tracking-[0.14em] text-slate-400">
                EXPLORER
              </p>
              <div className="space-y-1 text-xs text-slate-300">
                <p className="flex items-center gap-1.5">
                  <Folder className="size-3.5 text-[#dcb67a]" /> .github
                </p>
                <p className="ml-4 flex items-center gap-1.5">
                  <Folder className="size-3.5 text-[#dcb67a]" /> workflows
                </p>
                <p className="ml-8 rounded bg-[#37373d] px-2 py-1 text-white">
                  <FileCode2 className="mr-1 inline size-3.5 text-[#519aba]" />{" "}
                  ci.yml
                </p>
                <p className="mt-2 flex items-center gap-1.5">
                  <Folder className="size-3.5 text-[#dcb67a]" /> client
                </p>
                <p className="ml-4">
                  <FileCode2 className="mr-1 inline size-3.5 text-[#cbcb41]" />{" "}
                  package.json
                </p>
                <p className="mt-2 flex items-center gap-1.5">
                  <Folder className="size-3.5 text-[#dcb67a]" /> backend
                </p>
              </div>
              <div className="mt-7 border-t border-slate-700 pt-3">
                <p className="text-[10px] font-bold tracking-[0.14em] text-slate-400">
                  COMMIT
                </p>
                <p className="mt-2 font-mono text-[10px] text-slate-400">
                  abc1234 · move client app
                </p>
                <p className="mt-1 text-[11px] text-rose-300">
                  ● Frontend CI failed
                </p>
              </div>
            </aside>
            <div className="flex min-w-0 flex-col bg-[#1e1e1e]">
              {active === 0 ? (
                <div className="flex min-h-[640px] flex-col items-center justify-center p-8 text-center">
                  <AlertTriangle className="size-10 text-rose-300" />
                  <h1 className="mt-4 text-xl font-semibold">
                    Frontend CI failed on abc1234
                  </h1>
                  <p className="mt-2 max-w-md text-sm leading-6 text-slate-400">
                    Base64 has not guessed a change. Start with the exact failed
                    run and prove whether the defect is still present.
                  </p>
                  <button
                    type="button"
                    onClick={() => select(1)}
                    className="mt-6 inline-flex items-center gap-2 rounded bg-cyan-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-cyan-300"
                  >
                    <Workflow className="size-4" /> Inspect failed CI
                  </button>
                </div>
              ) : active === 1 ? (
                <div className="p-5">
                  <p className="text-[10px] font-bold tracking-[0.14em] text-cyan-300">
                    EVIDENCE LOCKED TO FAILED RUN #842
                  </p>
                  <h2 className="mt-2 text-lg font-semibold">
                    The job cannot find package.json under{" "}
                    <code className="rounded bg-slate-800 px-1.5 py-0.5 text-cyan-200">
                      ./server
                    </code>
                    .
                  </h2>
                  <div className="mt-5 grid gap-3 md:grid-cols-3">
                    {[
                      [
                        "CI log",
                        "npm ERR! ENOENT /repo/server/package.json",
                        "failed step: npm run build",
                      ],
                      [
                        "Workflow at abc1234",
                        "working-directory: ./server",
                        ".github/workflows/ci.yml",
                      ],
                      [
                        "Repository layout",
                        "client/package.json exists",
                        "current source at the failed SHA",
                      ],
                    ].map(([label, value, detail]) => (
                      <article
                        key={label}
                        className="rounded-lg border border-slate-700 bg-slate-900/60 p-3"
                      >
                        <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                          {label}
                        </p>
                        <p className="mt-2 font-mono text-[11px] text-slate-100">
                          {value}
                        </p>
                        <p className="mt-2 text-[10px] text-slate-400">
                          {detail}
                        </p>
                      </article>
                    ))}
                  </div>
                  <div className="mt-6 rounded border border-amber-400/30 bg-amber-400/10 p-3 text-xs text-amber-100">
                    <ShieldCheck className="mr-1.5 inline size-3.5" /> Observed
                    evidence, not a model instruction. The workflow command is
                    never executed locally.
                  </div>
                  <button
                    type="button"
                    onClick={() => select(2)}
                    className="mt-5 inline-flex items-center gap-2 rounded bg-cyan-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-cyan-300"
                  >
                    Review smallest safe diff{" "}
                    <ChevronRight className="size-4" />
                  </button>
                </div>
              ) : active === 2 ? (
                <div className="p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="text-[10px] font-bold tracking-[0.14em] text-emerald-300">
                        CHANGE PROOF
                      </p>
                      <h2 className="mt-1 text-lg font-semibold">
                        Update the stale workflow directory
                      </h2>
                      <p className="mt-1 text-sm text-slate-400">
                        One evidenced CI file changes. No source refactor, no
                        unrelated formatting.
                      </p>
                    </div>
                    <span className="rounded border border-amber-400/40 bg-amber-400/10 px-2 py-1 text-[10px] font-bold text-amber-200">
                      HIGH · CI/CD CHANGE
                    </span>
                  </div>
                  <div className="mt-5">
                    <ExactDiff />
                  </div>
                  <div className="mt-4 grid gap-3 text-xs md:grid-cols-2">
                    <div className="rounded border border-rose-400/25 bg-rose-400/5 p-3">
                      <p className="font-semibold text-rose-200">
                        Why it failed
                      </p>
                      <p className="mt-1 leading-5 text-slate-300">
                        The workflow still enters <code>./server</code> after
                        the frontend moved to <code>./client</code>.
                      </p>
                    </div>
                    <div className="rounded border border-emerald-400/25 bg-emerald-400/5 p-3">
                      <p className="font-semibold text-emerald-200">
                        Why this addresses the path condition
                      </p>
                      <p className="mt-1 leading-5 text-slate-300">
                        The replacement matches the package path verified at the
                        failed commit. Actions remains the final verifier.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => select(3)}
                    className="mt-5 inline-flex items-center gap-2 rounded bg-cyan-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-cyan-300"
                  >
                    <CheckCircle2 className="size-4" /> Stage fixture change
                  </button>
                </div>
              ) : (
                <div className="flex min-h-0 flex-1 flex-col">
                  <SourceView active={active} />
                  <div className="border-t border-slate-700 bg-[#252526] p-4">
                    <div className="flex flex-wrap items-center gap-3">
                      <div className="min-w-[240px] flex-1">
                        <label
                          htmlFor="demo-commit-message"
                          className="text-[10px] font-bold uppercase tracking-wider text-slate-400"
                        >
                          <Sparkles className="mr-1 inline size-3.5 text-cyan-300" />{" "}
                          AI-suggested commit message
                        </label>
                        <input
                          id="demo-commit-message"
                          value={commitMessage}
                          onChange={(event) =>
                            setCommitMessage(event.target.value)
                          }
                          className="mt-1.5 h-9 w-full rounded border border-slate-600 bg-[#1e1e1e] px-3 font-mono text-xs text-slate-100 outline-none focus:border-cyan-300"
                        />
                      </div>
                      {active === 3 ? (
                        <button
                          type="button"
                          onClick={() => select(4)}
                          className="mt-5 inline-flex items-center gap-2 rounded bg-emerald-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-emerald-300"
                        >
                          <GitPullRequest className="size-4" /> Simulate approved
                          delivery
                        </button>
                      ) : (
                        <span className="mt-5 inline-flex items-center gap-2 rounded border border-emerald-400/30 bg-emerald-400/10 px-3 py-2 text-xs font-semibold text-emerald-200">
                          <CheckCircle2 className="size-4" /> Simulation complete ·
                          no PR or CI created
                        </span>
                      )}
                    </div>
                    <p className="mt-2 text-[10px] text-slate-500">
                      In the real workspace this button requires approval of
                      this exact diff, base SHA, and commit message before a
                      branch is pushed.
                    </p>
                  </div>
                </div>
              )}
            </div>
            <aside className="border-t border-slate-700 bg-[#111827] p-4 lg:border-l lg:border-t-0">
              <p className="text-[10px] font-bold tracking-[0.14em] text-slate-400">
                SAFE REPAIR
              </p>
              <div className="mt-4 space-y-4 text-xs">
                <div>
                  <p className="font-semibold text-slate-100">
                    Current incident
                  </p>
                  <p className="mt-1 text-slate-400">
                    Frontend CI · run #842
                    <br />
                    frontend-build / npm run build
                  </p>
                </div>
                <div>
                  <p className="font-semibold text-slate-100">Applicability</p>
                  <p className="mt-1 text-emerald-300">
                    Still present on current HEAD
                  </p>
                </div>
                <div>
                  <p className="font-semibold text-slate-100">Proof chain</p>
                  <ol className="mt-2 space-y-2 text-slate-400">
                    <li>✓ Failed CI excerpt</li>
                    <li>✓ Workflow at abc1234</li>
                    <li>✓ Repository file at abc1234</li>
                    <li className={active >= 2 ? "text-emerald-300" : ""}>
                      {active >= 2 ? "✓" : "○"} Exact one-file diff
                    </li>
                    <li className={active >= 3 ? "text-emerald-300" : ""}>
                      {active >= 3 ? "✓" : "○"} Approval-bound delivery
                    </li>
                  </ol>
                </div>
                <div className="rounded border border-slate-700 bg-slate-900/70 p-3 text-[11px] leading-5 text-slate-400">
                  <strong className="text-slate-200">
                    Why Base64 is different:
                  </strong>{" "}
                  it connects a failure to one exact, validated change and
                  records what happens after delivery.
                </div>
              </div>
            </aside>
          </div>
        </section>
        </>}
      </section>
    </main>
  );
}
