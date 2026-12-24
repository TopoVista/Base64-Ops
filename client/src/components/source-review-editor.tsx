import { Braces, Check, Copy, FileCode2 } from "lucide-react";
import { type CSSProperties, useCallback, useId, useMemo } from "react";
import { draftInput, inspectDraft, normalizeForTextarea } from "./source-review-eol.ts";
import { toast } from "sonner";

type Props = {
  originalValue: string;
  value: string;
  onChange: (value: string) => void;
  path: string;
  sha?: string;
  editable: boolean;
  truncated?: boolean;
  /** Existing workspace dark or light palette; defaults to dark. */
  ideTheme?: "dark" | "light";
};

const EXTENSION_LANGUAGES: Record<string, string> = {
  py: "python", pyw: "python", ts: "typescript", tsx: "typescript",
  js: "javascript", jsx: "javascript", json: "json", yml: "yaml",
  yaml: "yaml", md: "markdown", html: "html", css: "css", scss: "scss",
  go: "go", sh: "shell", bash: "shell", toml: "ini", dockerfile: "dockerfile",
};

function languageFor(path: string) {
  const filename = path.split("/").at(-1)?.toLowerCase() ?? "";
  if (filename === "dockerfile") return "dockerfile";
  return EXTENSION_LANGUAGES[filename.split(".").at(-1) ?? ""] ?? "plaintext";
}

function languageLabel(path: string) {
  const language = languageFor(path);
  if (language === "plaintext") return "Text";
  if (language === "typescript" && path.endsWith(".tsx")) return "TypeScript React";
  return language[0].toUpperCase() + language.slice(1);
}

/** Browser drafts are proposal-only. The native control does not load external editor scripts. */
export function SourceReviewEditor({ originalValue, value, onChange, path, sha, editable, truncated, ideTheme = "dark" }: Props) {
  const lineCount = useMemo(() => value.split(/\r\n|\r|\n/).length, [value]);
  const state = useMemo(() => inspectDraft(originalValue, value, editable && !truncated), [originalValue, value, editable, truncated]);
  const descriptionId = useId();
  const copy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success("File contents copied.");
    } catch {
      toast.error("Clipboard access is unavailable in this browser.");
    }
  }, [value]);


  return <section
    data-ide-theme={ideTheme}
    className="flex h-full flex-col overflow-hidden rounded-lg border shadow-[0_20px_60px_-30px_rgba(0,0,0,0.35)]"
    style={{ borderColor: "var(--ide-border2)", background: "var(--ide-bg)" }}
  >
    <header className="flex min-h-10 items-center gap-2 border-b px-3 text-xs" style={{ borderColor: "var(--ide-border2)", background: "var(--ide-bg2)", color: "var(--ide-fg)" }}>
      <FileCode2 className="size-3.5" style={{ color: "var(--ide-blue)" }} />
      <span title={path} className="min-w-0 flex-1 truncate font-mono">{path}</span>
      <span className="hidden rounded px-2 py-0.5 text-[10px] sm:inline" style={{ background: "var(--ide-bg3)", color: "var(--ide-blue)" }}>{languageLabel(path)}</span>
      {sha ? <span className="hidden font-mono text-[10px] md:inline" style={{ color: "var(--ide-fg-dim)" }}>{sha.slice(0, 12)}</span> : null}
      {state.editable ? <span className="inline-flex items-center gap-1 text-[10px]" style={{ color: "var(--ide-green)" }}><Check className="size-3" />Proposal draft</span> : <span className="text-[10px]" style={{ color: "var(--ide-yellow)" }}>Read-only</span>}
      <button type="button" onClick={() => void copy()} className="rounded p-1" style={{ color: "var(--ide-blue)" }} aria-label="Copy code"><Copy className="size-3.5" /></button>
    </header>
    <p id={descriptionId} className="border-b px-3 py-2 text-[11px]" style={{ borderColor: "var(--ide-border2)", color: "var(--ide-fg-dim)" }}>
      {state.editable ? "Edit a local draft only. Use the existing Diff and Review controls to inspect and approve changes." :
        truncated ? "Large file preview only. Copy includes only the returned excerpt." :
        state.reason === "line-endings" ? "Mixed or changed line endings: editing is disabled to avoid changing source bytes." :
        "Read-only source excerpt. No repository changes can be made here."}
    </p>
    <div className="flex min-h-0 flex-1 overflow-hidden" style={{ background: "var(--ide-bg)" }}>
      {state.editable ? <textarea
        key={path + ":" + (sha ?? "")}
        aria-label={`Proposal draft for ${path}`}
        aria-describedby={descriptionId}
        value={normalizeForTextarea(value)}
        onChange={(event) => {
          const next = draftInput(originalValue, value, event.currentTarget.value, editable && !truncated);
          if (next !== null) onChange(next);
        }}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        wrap="off"
        className="h-full min-h-32 w-full resize-none overflow-auto bg-transparent px-4 py-3 font-mono text-[13px] leading-[21px] outline-none focus-visible:ring-2 focus-visible:ring-inset"
        style={{ color: "var(--ide-fg)", tabSize: 4, whiteSpace: "pre", "--tw-ring-color": "var(--ide-blue)" } as CSSProperties}
      /> : <pre tabIndex={0}
        aria-label={`Read-only source for ${path}`}
        aria-describedby={descriptionId}
        className="min-h-32 w-full overflow-auto px-4 py-3 font-mono text-[13px] leading-[21px] outline-none focus-visible:ring-2 focus-visible:ring-inset"
        style={{ color: "var(--ide-fg)", tabSize: 4, whiteSpace: "pre", "--tw-ring-color": "var(--ide-blue)" } as CSSProperties}
      >{value}</pre>}
    </div>
    <footer className="flex items-center justify-between border-t px-3 py-1 text-[10px] text-white" style={{ borderColor: "var(--ide-border2)", background: "var(--ide-accent)" }}>
      <span className="inline-flex items-center gap-1"><Braces className="size-3" />{languageLabel(path)}</span>
      <span>{lineCount} lines · {state.label} · UTF-8</span>
    </footer>
  </section>;
}
