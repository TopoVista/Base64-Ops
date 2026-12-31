/** Original local-only synthetic workflow pair. Never fetch user data. */
export const FIXTURE_BASE="name: Synthetic review\non: [workflow_dispatch]\npermissions:\n  contents: read\njobs:\n  lint:\n    runs-on: ubuntu-latest\n    steps: [{run: echo fixture}]\n  test:\n    runs-on: ubuntu-latest\n    steps: [{run: echo fixture}]\n  build:\n    needs: [test]\n    runs-on: ubuntu-latest\n    steps: [{run: echo fixture}]\n";
export const FIXTURE_HEAD=FIXTURE_BASE.replace("  test:\n","  test:\n    needs: [lint]\n");
export const SYNTHETIC_BASE={name:"review.yml",source:FIXTURE_BASE};
export const SYNTHETIC_HEAD={name:"review.yml",source:FIXTURE_HEAD};
