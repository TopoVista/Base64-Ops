/** Returned Mermaid source is shown as literal text, never parsed or rendered as a diagram. */
export function GraphSourceText({ source }: { source: string }) {
  return (
    <div className="space-y-2">
      <p className="text-xs text-current opacity-80">Graph definition (Mermaid syntax). This text is not rendered as a diagram.</p>
      <pre role="region" aria-label="Repository dependency graph source" tabIndex={0}
        className="max-h-[28rem] overflow-auto rounded border border-current/20 p-3 font-mono text-xs leading-relaxed outline-none focus-visible:ring-2"
        style={{ whiteSpace: "pre" }}>{source}</pre>
    </div>
  );
}
