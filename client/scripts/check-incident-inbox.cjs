// Run with node scripts/check-incident-inbox.cjs after npm ci.
// Mocked server-render checks for the real IncidentInbox component. No API calls.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");
const react = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const code = ts.transpileModule(
  fs.readFileSync(path.join(__dirname, "../src/pages/incidents/index.tsx"), "utf8"),
  { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText;
let scenario, stateIndex, stateWrites, buttons;
const inert = ({ children }) => react.createElement("div", {}, children);
const inertButton = ({ children, onClick, ...props }) => {
  if (children === "Clear filters") buttons.push(onClick);
  return react.createElement("button", { "aria-pressed": props["aria-pressed"] }, children);
};
const icon = () => null;
const mockedReact = {
  ...react,
  useState: (initial) => {
    const index = stateIndex++;
    return [scenario.filters?.[index] ?? initial, (value) => stateWrites.push([index, value])];
  },
};
const imports = (name) => {
  switch (name) {
    case "react": return mockedReact;
    case "react/jsx-runtime": return require(name);
    case "@tanstack/react-query": return {
      useQuery: ({ queryKey }) => queryKey[0] === "incidents" ? { ...scenario, refetch() {} } : { isPending: true },
      useMutation: () => ({}),
    };
    case "react-router-dom": return { Link: inert };
    case "@/lib/utils": return { cn: (...values) => values.join(" ") };
    case "@/lib/api": return new Proxy({}, { get: () => () => {} });
    case "lucide-react": return new Proxy({}, { get: () => icon });
    case "@/components/ui/button": return { Button: inertButton };
    default: return new Proxy({}, { get: () => inert });
  }
};
const exports_ = {};
vm.runInNewContext(code, { exports: exports_, require: imports });
const record = {
  id: "fixture-1", repositoryName: "fixture-repo", workflowRunId: 1,
  headSha: "abc", failureCategories: [], status: "failed",
};
function render(state) {
  scenario = state;
  stateIndex = 0;
  stateWrites = [];
  buttons = [];
  return renderToStaticMarkup(react.createElement(exports_.IncidentInbox));
}
const success = { isPending: false, isError: false };
let html = render({ ...success, data: { incidents: [] } });
assert.match(html, /No incidents yet/);
assert.doesNotMatch(html, /Clear filters/);

html = render({ ...success, data: { incidents: [record] }, filters: ["nonmatch", "failed", "all", true] });
assert.match(html, /No matching incidents/);
assert.match(html, /0 of 1 loaded incidents/);
assert.match(html, /Clear filters/);
assert.equal(buttons.length, 2);
buttons[0]();
assert.deepEqual(stateWrites, [[0, ""], [1, "all"], [2, "all"], [3, false]]);

html = render({ data: { incidents: [record] }, isPending: false, isError: true });
assert.match(html, /Previously loaded incidents are shown below and may be outdated/);
assert.match(html, /fixture-repo/);

html = render({ isPending: false, isError: true });
assert.match(html, /No current incident data is available/);
assert.doesNotMatch(html, /No incidents yet/);

html = render({ ...success, data: { incidents: [record] } });
assert.match(html, /1 of 1 loaded incidents/);
assert.match(html, /aria-label="Incident status"/);
assert.match(html, /aria-label="Incident category"/);
assert.match(html, /aria-pressed="false"/);

html = render({ data: { incidents: [record] }, isPending: false, isError: true, filters: ["nonmatch", "all", "all", false] });
assert.match(html, /None match the current filters/);
assert.match(html, /0 of 1 cached incidents/);
assert.match(html, /Clear filters/);
assert.equal(buttons.length, 1);
buttons[0]();
assert.deepEqual(stateWrites, [[0, ""], [1, "all"], [2, "all"], [3, false]]);

const second = { ...record, id: "fixture-2", repositoryName: "other-repo", status: "other" };
html = render({ data: { incidents: [record, second] }, isPending: false, isError: true, filters: ["fixture", "all", "all", false] });
assert.match(html, /Previously loaded incidents are shown below and may be outdated/);
assert.match(html, /1 of 2 cached incidents/);
assert.match(html, /fixture-repo/);
assert.doesNotMatch(html, /other-repo/);
assert.match(html, /Clear filters/);
html = render({ ...success, data: { incidents: [{ ...record, workflowName: "Build and test", branch: "main", diagnosisSummary: "Fixture evidence requires review." }] } });
assert.ok(html.indexOf("Failed runs") < html.indexOf("Repository configuration"));
assert.match(html, /<details class="review-config">/);
assert.match(html, /Revision/);
assert.match(html, /Review status/);
assert.match(html, /Fixture evidence requires review/);
assert.match(html, /Build and test/);
assert.match(html, /run #1/);
assert.match(html, /human review/i);
console.log("8 mocked IncidentInbox SSR scenarios, queue hierarchy and filter-reset callbacks passed");
