// Isolated SSR checks for read-only source previews; no network or API calls.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");
const react = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const source = fs.readFileSync(path.join(__dirname, "../src/components/source-preview.tsx"), "utf8");
const workspace = fs.readFileSync(path.join(__dirname, "../src/components/ide-workspace.tsx"), "utf8");
const code = ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const exports_ = {};
const icon = () => null;
const imports = (name) => {
  if (name === "react" || name === "react/jsx-runtime") return require(name);
  if (name === "lucide-react") return { Copy: icon, FileCode2: icon };
  if (name === "sonner") return { toast: { success() {}, error() {} } };
  throw new Error("Unexpected dependency: " + name);
};
vm.runInNewContext(code, { exports: exports_, require: imports });
const render = (props) => renderToStaticMarkup(react.createElement(exports_.SourcePreview, {
  value: 'const example = "<example>";\nsecond line',
  path: "fixture/example.ts",
  sha: "0123456789abcdef",
  truncated: false,
  containsRedactions: false,
  ...props,
}));
let html = render({});
assert.match(html, /Read-only/);
assert.match(html, /Source preview for fixture\/example.ts/);
assert.match(html, /role="region"/);
assert.match(html, /tabindex="0"/i);
assert.match(html, /aria-describedby="/);
assert.match(html, /Copy returned source text/);
assert.match(html, /0123456789ab/);
assert.match(html, /&lt;example&gt;/);
assert.doesNotMatch(html, /<example>|<textarea|contenteditable/i);
assert.match(html, /2 displayed lines/);
assert.doesNotMatch(html, /Truncated source|Redacted source/);
html = render({ truncated: true, containsRedactions: true, ideTheme: "light" });
assert.match(html, /Truncated source: this preview and copy include only the returned excerpt/);
assert.match(html, /Redacted source: sensitive values may be omitted/);
assert.match(html, /data-ide-theme="light"/);
html = render({ value: "x".repeat(64000) });
assert.equal((html.match(/<pre\b/g) || []).length, 1);
assert.match(html, /1 displayed lines/);
assert.doesNotMatch(source, /MonacoEditor|dangerouslySetInnerHTML|<textarea|onChange=/);
assert.match(source, /navigator\.clipboard\.writeText\(value\)/);
assert.equal((workspace.match(/<SourcePreview\b/g) || []).length, 2);
assert.match(workspace, /<SourcePreview value=\{file\.content\}/);
assert.match(workspace, /<SourcePreview value=\{draft\}/);
assert.equal((workspace.match(/containsRedactions=\{file\.containsRedactions\}/g) || []).length, 2);
assert.doesNotMatch(workspace, /VSCodeEditor|Generate reviewed proposal/);
assert.match(workspace, /<DiffViewer\b/);
console.log("3 SourcePreview SSR checks plus read-only consumer checks passed");
