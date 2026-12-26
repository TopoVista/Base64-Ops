import { Copy, FileCode2 } from "lucide-react";
import { useCallback, useId, useMemo } from "react";
import { toast } from "sonner";

type Props = {
  value: string;
  path: string;
  sha?: string;
  truncated: boolean;
  containsRedactions: boolean;
  ideTheme?: "dark" | "light";
};

/** Read-only preview of returned text; no editor, external loader, or write callback. */
export function SourcePreview({ value, path, sha, truncated, containsRedactions, ideTheme = "dark" }: Props) {
  const descriptionId = useId();
  const lineCount = useMemo(() => value.split(/\r\n|\r|\n/).length, [value]);
  const copy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success("Returned text copied.");
    } catch {
      toast.error("Clipboard access is unavailable in this browser.");
    }
  }, [value]);
  return (
    <section data-ide-theme={ideTheme} className="flex h-full min-h-0 flex-col overflow-hidden rounded-lg border"
      style={{ borderColor: "var(--ide-border2)", background: "var(--ide-bg)" }}>
      <header className="flex min-h-10 shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2 text-xs"
        style={{ borderColor: "var(--ide-border2)", background: "var(--ide-bg2)", color: "var(--ide-fg)" }}>
        <FileCode2 aria-hidden="true" className="size-4 shrink-0" style={{ color: "var(--ide-blue)" }} />
        <span title={path} className="min-w-0 flex-1 break-all font-mono">{path}</span>
        {sha ? <span className="font-mono text-[10px]" style={{ color: "var(--ide-fg-dim)" }} title={sha}>{sha.slice(0, 12)}</span> : null}
        <span className="shrink-0 rounded px-1.5 py-1 font-medium" style={{ color: "var(--ide-yellow)" }}>Read-only</span>
        <button type="button" aria-label="Copy returned source text" onClick={() => void copy()}
          className="rounded p-2 outline-none focus-visible:ring-2 focus-visible:ring-inset"
          style={{ color: "var(--ide-blue)" }}><Copy aria-hidden="true" className="size-4" /></button>
      </header>
      <div id={descriptionId} className="shrink-0 space-y-1 border-b px-3 py-2 text-[11px]"
        style={{ borderColor: "var(--ide-border2)", color: "var(--ide-fg-dim)" }}>
        <p>This is a source-text preview, not an editor or a byte-verified copy. Make manual edits in your IDE.</p>
        {containsRedactions ? <p style={{ color: "var(--ide-yellow)" }}>Redacted source: sensitive values may be omitted from the returned text.</p> : null}
        {truncated ? <p style={{ color: "var(--ide-yellow)" }}>Truncated source: this preview and copy include only the returned excerpt.</p> : null}
      </div>
      <pre role="region" tabIndex={0} aria-label={`Source preview for ${path}`} aria-describedby={descriptionId}
        className="min-h-0 flex-1 overflow-auto px-4 py-3 font-mono text-[13px] leading-[21px] outline-none focus-visible:ring-2 focus-visible:ring-inset"
        style={{ color: "var(--ide-fg)", tabSize: 4, whiteSpace: "pre" }}>{value}</pre>
      <footer className="shrink-0 border-t px-3 py-2 text-right text-[10px]"
        style={{ borderColor: "var(--ide-border2)", color: "var(--ide-fg-dim)" }}>
        {lineCount} displayed lines
      </footer>
    </section>
  );
}
