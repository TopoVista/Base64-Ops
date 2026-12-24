import { useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import EditorImport from "react-simple-code-editor";
import { Bot, Copy, FileCode2, LoaderCircle, Play, ShieldCheck, Sparkles, WandSparkles } from "lucide-react";
import { toast } from "sonner";
import { DiffViewer } from "@/components/diff-viewer";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { applyApprovedPatch, streamDiagnostic } from "@/lib/api";
import { approvalOutcome } from "@/lib/delivery-contract";

// `react-simple-code-editor` is published as CommonJS with a `default` export.
// Vite's development pre-bundle can expose that module wrapper directly, while
// production resolves it to the component. Normalize both shapes before JSX so
// the dashboard never attempts to render the module object.
const Editor = (
  EditorImport as unknown as { default?: typeof EditorImport }
).default ?? EditorImport;

type Props = {
  slugId: string;
  initialLog?: string;
  initialPatch?: string;
  initialOriginalContent?: string;
  approvalId?: string;
};

type DiagnosticStatus = "idle" | "streaming" | "complete" | "error";

const newDiagnosticRequestId = () =>
  globalThis.crypto?.randomUUID?.() ?? `diagnostic-${Date.now()}-${Math.random().toString(36).slice(2)}`;

export default function DiagnosticDashboard({ slugId, initialLog = "", initialPatch = "", initialOriginalContent = "", approvalId }: Props) {
  const [failedLog, setFailedLog] = useState(initialLog);
  const [gitDiff, setGitDiff] = useState(initialPatch);
  const [originalContent, setOriginalContent] = useState(initialOriginalContent);
  const [analysis, setAnalysis] = useState("");
  const [proposalPatch, setProposalPatch] = useState<string | null>(initialPatch || null);
  const [status, setStatus] = useState<DiagnosticStatus>("idle");
  const [stateLabel, setStateLabel] = useState("Ready to inspect CI output");
  const [deploying, setDeploying] = useState(false);
  // Retain the identifier after a broken browser/SSE connection. A retry then
  // reaches the server's idempotency boundary rather than starting another
  // paid proposal run. It is cleared only after a complete response.
  const proposalRequestId = useRef<string | null>(null);
  const activePatch = proposalPatch || initialPatch;
  const canDiagnose = failedLog.trim().length > 0 && status !== "streaming";
  const logLines = useMemo(() => failedLog.split("\n").slice(-80).join("\n"), [failedLog]);

  const runDiagnostic = async (generateFix = false) => {
    const requestId = generateFix
      ? (proposalRequestId.current ??= newDiagnosticRequestId())
      : undefined;
    let completed = false;
    setStatus("streaming");
    setAnalysis("");
    setProposalPatch(null);
    setStateLabel("Opening secure diagnostic stream...");
    try {
      await streamDiagnostic(
        {
          sessionSlugId: slugId,
          failedLog,
          gitDiff,
          originalContent,
          generateFix,
          ...(requestId ? { clientRequestId: requestId } : {}),
        },
        (event, data) => {
          if (event === "state") setStateLabel(String(data.label ?? "Working..."));
          if (event === "log_analysis") setAnalysis((current) => current + String(data.delta ?? ""));
          if (event === "code_fix") {
            setProposalPatch(typeof data.patch === "string" && data.patch.trim() ? data.patch : null);
            if (data.message) setAnalysis((current) => `${current}\n\n> ${String(data.message)}`);
          }
          if (event === "complete") {
            completed = true;
            setStatus("complete");
            setStateLabel(data.mutation_performed ? "Completed" : "Diagnosis complete — no mutation performed");
          }
          if (event === "error") throw new Error(String(data.message ?? "Diagnostic stream failed"));
        },
      );
      if (generateFix && completed) proposalRequestId.current = null;
      setStatus((current) => (current === "streaming" ? "complete" : current));
    } catch (error) {
      setStatus("error");
      setStateLabel(error instanceof Error ? error.message : "Unable to analyze this log");
    }
  };

  const deployApprovedPatch = async () => {
    if (!approvalId) return;
    setDeploying(true);
    try {
      const result = await applyApprovedPatch(slugId, approvalId);
      const outcome=approvalOutcome(result.approval,result.result,"approve",approvalId);
      if (outcome.kind === "delivery") toast[outcome.tone](outcome.message);
      else toast.error("Delivery was not confirmed. Inspect the outcome before retrying.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Approved patch could not be delivered.");
    } finally {
      setDeploying(false);
    }
  };

  const copyProposal = async () => {
    if (!activePatch) return;
    try {
      await navigator.clipboard?.writeText(activePatch);
      toast.success("Exact proposal diff copied.");
    } catch {
      toast.error("Clipboard access is unavailable in this browser.");
    }
  };

  return (
    <section className="overflow-hidden rounded-2xl border border-cyan-400/20 bg-slate-950 text-slate-100 shadow-2xl shadow-cyan-950/30">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 bg-slate-900/80 px-4 py-3">
        <div className="flex items-center gap-2"><Sparkles className="size-4 text-cyan-300" /><div><h2 className="text-sm font-semibold">Live CI diagnostic</h2><p className="text-xs text-slate-400">Redacted, untrusted evidence · no mutation during analysis</p></div></div>
        <span className="rounded-full border border-cyan-300/20 bg-cyan-300/10 px-2.5 py-1 text-xs text-cyan-100">{stateLabel}</span>
      </header>
      <div className="grid gap-px bg-white/10 xl:grid-cols-2">
        <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="bg-slate-950 p-4">
          <label className="mb-2 block text-xs font-medium text-slate-300">Failed CI log</label>
          <Textarea value={failedLog} onChange={(event) => setFailedLog(event.target.value)} placeholder="Paste bounded CI output here…" className="min-h-52 border-white/10 bg-slate-900 font-mono text-xs leading-5 text-slate-100 placeholder:text-slate-600" />
          <p className="mt-2 text-xs text-slate-500">Preview: {logLines ? `${logLines.split("\n").length} lines` : "no log supplied"}. Secrets are redacted server-side before processing.</p>
          <Button className="mt-4 bg-cyan-500 text-slate-950 hover:bg-cyan-300" onClick={() => void runDiagnostic()} disabled={!canDiagnose}>
            {status === "streaming" ? <LoaderCircle className="size-4 animate-spin" /> : <Play className="size-4" />} Analyze failure
          </Button>
        </motion.div>
        <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.08 }} className="bg-slate-950 p-4">
          <div className="mb-2 flex items-center gap-2 text-xs font-medium text-slate-300"><Bot className="size-4 text-violet-300" /> Agent breakdown</div>
          <div aria-live="polite" className="min-h-52 whitespace-pre-wrap rounded-lg border border-white/10 bg-slate-900 p-3 font-mono text-xs leading-6 text-slate-200">{analysis || "Run a diagnostic to receive a streamed, evidence-bounded explanation."}{status === "streaming" ? <span className="ml-1 inline-block size-1.5 animate-pulse rounded-full bg-cyan-300" /> : null}</div>
        </motion.div>
      </div>
      <div className="grid gap-px border-t border-white/10 bg-white/10 xl:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
        <div className="bg-slate-950 p-4"><label className="mb-2 block text-xs font-medium text-slate-300">Workspace diff context</label><Textarea value={gitDiff} onChange={(event) => setGitDiff(event.target.value)} placeholder="Optional current git diff…" className="min-h-48 border-white/10 bg-slate-900 font-mono text-xs leading-5 text-slate-100 placeholder:text-slate-600" /><p className="mt-2 text-xs text-slate-500">Context is treated as untrusted data and never executed as a command.</p></div>
        <div className="bg-slate-950 p-4">
          <div className="mb-2 flex items-center justify-between gap-3">
            <p className="text-xs font-medium text-slate-300">Exact proposal diff</p>
            <div className="flex flex-wrap gap-2"><Button type="button" size="sm" variant="outline" onClick={() => void copyProposal()} disabled={!activePatch} className="border-white/20 bg-slate-900 text-slate-100 hover:bg-slate-800"><Copy className="size-4" />Copy diff</Button><Button type="button" size="sm" onClick={deployApprovedPatch} disabled={!approvalId || deploying} className="animate-pulse bg-violet-500 text-white hover:bg-violet-400 disabled:animate-none disabled:opacity-50">
              <ShieldCheck className={deploying ? "size-4 animate-pulse" : "size-4"} />
              {deploying ? "Delivering…" : "Deploy Autonomous Patch"}
            </Button></div>
          </div>
          {activePatch ? <DiffViewer patch={activePatch} viewMode="split" className="max-h-80 border-white/10 bg-slate-900 text-xs" /> : <div className="flex min-h-48 items-center rounded-lg border border-dashed border-white/15 bg-slate-900/70 p-4 text-sm leading-6 text-slate-400">No executable proposal yet. Ask the repository-backed assistant to create a validated DeliveryPlan; its exact diff will appear here for review.</div>}
          <p className="mt-2 text-xs text-slate-500">Copy a suggested exact diff into the reviewable code draft if you want to adapt it. Delivery is enabled only for a pre-existing exact approval; it never commits an arbitrary pasted patch.</p>
        </div>
      </div>
      <div className="grid gap-px border-t border-white/10 bg-white/10 xl:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
        <div className="bg-slate-950 p-4">
          <div className="mb-2 flex items-center gap-2 text-xs font-medium text-slate-300"><FileCode2 className="size-4 text-cyan-300" /> Original workspace file</div>
          <div className="min-h-48 overflow-auto rounded-lg border border-white/10 bg-slate-900 font-mono text-xs leading-5 text-slate-100">
            <Editor
              value={originalContent}
              onValueChange={setOriginalContent}
              highlight={(value) => value}
              padding={12}
              placeholder="Paste the affected source file for editable side-by-side review…"
              textareaClassName="min-h-48 outline-none placeholder:text-slate-600"
              style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" }}
            />
          </div>
          <p className="mt-2 text-xs text-slate-500">This editor is local review context. It is never written directly to your repository.</p>
        </div>
        <div className="flex flex-col justify-center bg-slate-950 p-4">
          <WandSparkles className="size-5 text-cyan-300" />
          <h3 className="mt-3 text-sm font-semibold">Generate a reviewed proposal</h3>
          <p className="mt-2 text-sm leading-6 text-slate-400">Run the existing evidence, validation, risk, and exact-approval pipeline against this session. CI text and editor content remain untrusted evidence.</p>
          <Button type="button" className="mt-4 w-fit border border-cyan-300/30 bg-cyan-300/10 text-cyan-100 hover:bg-cyan-300/20" onClick={() => void runDiagnostic(true)} disabled={!canDiagnose}>
            {status === "streaming" ? <LoaderCircle className="size-4 animate-spin" /> : <WandSparkles className="size-4" />} Generate reviewed proposal
          </Button>
        </div>
      </div>
    </section>
  );
}
