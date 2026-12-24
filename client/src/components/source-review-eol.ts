// Native textareas normalize CRLF/CR to LF. Preserve the original uniform
// file convention on every edit; never silently convert mixed source bytes.
type Convention = "none" | "LF" | "CRLF" | "mixed";
export function lineConvention(value: string): Convention {
  const crlf = value.includes("\r\n");
  const rest = value.replaceAll("\r\n", "");
  if (rest.includes("\r") || (crlf && rest.includes("\n"))) return "mixed";
  return crlf ? "CRLF" : rest.includes("\n") ? "LF" : "none";
}
export function normalizeForTextarea(value: string): string {
  return value.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
}
export function inspectDraft(original: string, value: string, permitted: boolean) {
  const source = lineConvention(original);
  const current = lineConvention(value);
  const eol = source === "CRLF" ? "CRLF" : "LF";
  const incompatible = source === "mixed" || current === "mixed" ||
    (current !== "none" && current !== eol);
  return {
    editable: permitted && !incompatible,
    reason: incompatible ? "line-endings" : !permitted ? "read-only" : null,
    eol,
    label: current === "mixed" ? "mixed/CR" : current === "none" ? "no line breaks" : current,
  } as const;
}
export function draftInput(original: string, current: string, browserValue: string, permitted: boolean): string | null {
  const state = inspectDraft(original, current, permitted);
  if (!state.editable) return null;
  const normalized = normalizeForTextarea(browserValue);
  return state.eol === "CRLF" ? normalized.replaceAll("\n", "\r\n") : normalized;
}
