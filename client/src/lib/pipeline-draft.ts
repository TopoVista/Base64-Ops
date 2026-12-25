export type Preset = "node" | "python";
export type AppLocation = "root" | "client" | "backend";

export type PipelineDraft = {
  filename: string;
  yaml: string;
  requirements: string[];
  stages: string[];
};

export function createPipelineDraft(preset: Preset, location: AppLocation, includeBuild: boolean): PipelineDraft {
  if (preset !== "node" && preset !== "python") throw new Error("Select a supported stack.");
  if (!["root","client","backend"].includes(location)) throw new Error("Select a supported application directory.");
  const steps = preset === "node"
    ? ["      - uses: actions/setup-node@v4", "        with:", "          node-version: '22'", "      - run: npm ci", "      - run: npm test", ...(includeBuild ? ["      - run: npm run build"] : [])]
    : ["      - uses: actions/setup-python@v5", "        with:", "          python-version: '3.12'", "      - run: python -m pip install -r requirements.txt", "      - run: python -m pytest"];
  const lines = [
    "# Review this proposed configuration before adding it to an existing repository.",
    "name: Base64 build and test draft", "on:", "  pull_request:",
    "permissions:", "  contents: read", "jobs:", "  validate:",
    "    runs-on: ubuntu-latest", "    timeout-minutes: 10",
    ...(location === "root" ? [] : ["    defaults:", "      run:", "        working-directory: " + location]),
    "    steps:", "      - uses: actions/checkout@v4", "        with:", "          persist-credentials: false", ...steps,
  ];
  return {
    filename: "base64-ci-draft.yml",
    yaml: lines.join("\n") + "\n",
    requirements: preset === "node" ? ["package.json and package-lock.json in selected directory", "Existing npm test script", ...(includeBuild ? ["Existing npm run build script"] : [])] :
      ["requirements.txt in selected directory", "pytest available in requirements", "Existing test suite"],
    stages: ["Checkout reviewed source", "Set up runtime", "Install declared dependencies", "Run tests", ...(preset === "node" && includeBuild ? ["Build application"] : [])],
  };
}
