import { createServer } from "vite";

const server = await createServer({
  appType: "custom",
  server: { middlewareMode: true },
});

try {
  const { getPostAuthRedirect } = await server.ssrLoadModule(
    "/src/lib/auth-redirect.ts",
  );
  const cases = [
    {
      name: "preserves a replay route from router state",
      input: {
        state: {
          from: {
            pathname: "/dev/runs/run-123",
            search: "?tab=spans",
            hash: "#trace",
          },
        },
        search: "",
      },
      expected: "/dev/runs/run-123?tab=spans#trace",
    },
    {
      name: "preserves a session route from the sign-up handoff query",
      input: { state: null, search: "?redirect=%2Fsession%2Frepo%2Fhistory" },
      expected: "/session/repo/history",
    },
    ...["/new", "/planner", "/incidents", "/incidents/incident-123", "/release-desk", "/billing", "/ci-review", "/source-graph", "/source-graph/compare", "/guide"].map(path => ({
      name: "preserves exact workspace start route " + path,
      input: { state: null, search: "?redirect=" + encodeURIComponent(path) },
      expected:path,
    })),
    ...["/", "/demo", "/legacy", "/sign-in", "/session/../../sign-in", "/session/%2e%2e/sign-in", "/session/%2f%2fevil.example", "/source-graph/compare/extra"].map(path=>({
      name:"rejects unsafe or retired route "+path,input:{state:null,search:"?redirect="+encodeURIComponent(path)},expected:"/new",
    })),
    {
      name: "rejects a non-allowlisted workspace sibling",
      input: { state: null, search: "?redirect=%2Fplanner-other" },
      expected: "/new",
    },
    {
      name: "rejects an external redirect",
      input: { state: null, search: "?redirect=https%3A%2F%2Fevil.example" },
      expected: "/new",
    },
    {
      name: "rejects a protocol-relative redirect",
      input: { state: null, search: "?redirect=%2F%2Fevil.example" },
      expected: "/new",
    },
    {
      name: "rejects a backslash redirect from mutable history state",
      input: { state: { from: { pathname: "\\\\evil.example" } }, search: "" },
      expected: "/new",
    },
  ];

  for (const test of cases) {
    const actual = getPostAuthRedirect(test.input);
    if (actual !== test.expected) {
      throw new Error(`${test.name}: expected ${test.expected}, received ${actual}`);
    }
  }

  const { protectedRoutesPaths } = await server.ssrLoadModule("/src/routes/route.ts");
  const paths = protectedRoutesPaths.map(route => route.path);
  for(const path of ["/","/new","/legacy","/demo","/ci-review","/source-graph","/source-graph/compare","/guide","/session/:slugid/:section","/release-desk"]) {
    if(!paths.includes(path)) throw new Error("Protected route missing: "+path);
  }
  console.log(`Auth redirect safety: ${cases.length} cases passed.`);
} finally {
  await server.close();
}
