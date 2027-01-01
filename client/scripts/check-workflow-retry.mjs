import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {template, compileDraft} from "../src/pages/workflow-studio/model.ts";
import {retryInstallScript} from "../src/pages/workflow-studio/retry-policy.ts";

const pythonTests=String.raw`
import io
import contextlib
import pathlib
import subprocess
import tempfile
import os
ns = {}
exec(source, ns)
classify = ns["classify"]
assert classify("node", b"npm error code EAI_AGAIN\n") == "transient_network"
assert classify("node", b"npm ERR! code ECONNRESET\n") == "transient_network"
# Recognized network-only diagnostic blocks from contemporary and legacy npm
# formats; URLs below are inert synthetic examples, never contacted.
dns_npm = b"npm error code EAI_AGAIN\nnpm error syscall getaddrinfo\nnpm error errno EAI_AGAIN\nnpm error request to https://registry.npmjs.org/example failed, reason: getaddrinfo EAI_AGAIN registry.npmjs.org\nnpm error A complete log of this run can be found in: /home/runner/.npm/_logs/example-debug-0.log"
reset_npm = b"npm ERR! code ECONNRESET\nnpm ERR! network read ECONNRESET\nnpm ERR! network This is a problem related to network connectivity.\nnpm ERR! network In most cases you are behind a proxy or have bad network settings.\nnpm ERR! network\nnpm ERR! network If you are behind a proxy, please make sure that the\nnpm ERR! network 'proxy' config is set properly.  See: 'npm help config'\nnpm ERR! A complete log of this run can be found in:\nnpm ERR!     /home/runner/.npm/_logs/example-debug-0.log"
assert classify("node", dns_npm) == "transient_network"
assert classify("node", reset_npm) == "transient_network"
for mixed in [
    b"npm error 404 Not Found",
    b"npm error notarget No matching version found",
    b"npm error package lock is invalid",
    b"npm error Missing script: build",
    b"npm error network unknown fatal package failure",
    b"npm error syscall open",
    b"npm error errno ECONNRESET",
    b"npm error request to https://registry.npmjs.org/example failed, reason: unknown",
    b"npm error A complete log of this run can be found in: package lock is invalid",
    b"unexpected unknown stderr",
    b"npm warn unknown state",
]:
    assert classify("node", dns_npm+b"\n"+mixed) == "unknown_failure"
    assert classify("node", b"npm error code EAI_AGAIN\n"+mixed) == "unknown_failure"

for text in [
    b"npm error code E401\n",
    b"npm error code ERESOLVE\n",
    b"npm error code CERT_HAS_EXPIRED\n",
    b"npm error code EAI_AGAIN\nnpm error code E401\n",
    b"npm error code EAI_AGAIN\nnpm error 401 Unauthorized",
    b"npm error code ECONNRESET\nnpm error certificate verification failed",
    b"npm error code EAI_AGAIN\nnpm error integrity check failed",
    b"npm error code EAI_AGAIN\nnpm error ERESOLVE dependency conflict",
    b"some warning: EAI_AGAIN",
    b"npm error code ENOTFOUND\n",
    b"npm error code ETIMEDOUT\n",
]:
    assert classify("node", text) == "unknown_failure"
dns = b"ERROR: Could not install packages due to an OSError: HTTPSConnectionPool(host='example.invalid'): Max retries exceeded (Caused by NewConnectionError('[Errno -3] Temporary failure in name resolution'))"
assert classify("python", dns) == "transient_network"
for text in [dns+b"\nERROR: No matching distribution", b"WARNING: Temporary failure in name resolution", b"ERROR: SSL certificate error", b"ERROR: Could not find a version"]:
    assert classify("python",text) == "unknown_failure"
for stack in ["node","python"]:
    for budget in range(3):
        for sequence, expected_code, expected_attempts in [
            (["verified_success"],0,1),
            (["transient_network","verified_success"],0 if budget else 1,2 if budget else 1),
            (["transient_network"]*3,1,budget+1),
            (["unknown_failure","verified_success"],1,1),
            (["timeout","verified_success"],1,1),
            (["output_limit","verified_success"],1,1),
        ]:
            calls=[]; sleeps=[]
            def attempt(s):
                assert s == stack
                calls.append(s)
                return sequence[len(calls)-1]
            with contextlib.redirect_stdout(io.StringIO()) as log:
                status=ns["run_policy"](stack,budget,attempt,sleeps.append)
            assert status==expected_code and len(calls)==expected_attempts
            assert len(sleeps)==len(calls)-1
            assert (("verified exit 0" in log.getvalue()) == (expected_code==0))
            assert "example.invalid" not in log.getvalue()

# Run the emitted capture implementation against harmless local child fixtures,
# never npm/pip, never network. Exercise real process exit, stderr, overflow,
# timeout, and raw-output suppression.
with tempfile.TemporaryDirectory() as tmp:
    ns["DEADLINE_SECONDS"]=0.3
    ns["MAX_STDERR_BYTES"]=1024
    fixtures=[
        ("print('fake-secret',file=__import__('sys').stderr)", "verified_success"),
        ("import sys; print('npm error code EAI_AGAIN',file=sys.stderr); sys.exit(1)", "transient_network"),
        ("import sys; print('fake-secret',file=sys.stderr); sys.exit(1)", "unknown_failure"),
        ("import sys; print('x'*3000,file=sys.stderr); sys.exit(1)", "output_limit"),
        ("import time; time.sleep(4)", "timeout"),
    ]
    for code, expected in fixtures:
        ns["COMMANDS"]["node"]=["python3","-c",code]
        with contextlib.redirect_stdout(io.StringIO()) as log:
            status=ns["capture_attempt"]("node")
        assert status==expected,(status,expected)
        assert log.getvalue()==""
print("Retry policy: classifier, budget, stop/verification and real local child capture passed.")
`;

for(const stack of ["node","python"]){
 for(const budget of [0,1,2]){
  const graph=template(stack);graph.steps.find(s=>s.id==="setup").retry=budget;
  const draft=compileDraft(graph);
  assert.match(draft,/workflow_dispatch:/);assert.match(draft,/contents: read/);
  assert.match(draft,/timeout-minutes: 6/);assert.doesNotMatch(draft,/pull_request_target|secrets\.|write-all|actions: write/);
  assert.equal((draft.match(new RegExp(`BUDGET = ${budget}`,"g"))??[]).length,3);
  const script=retryInstallScript(stack,budget);
  assert.equal(spawnSync("bash",["-n"],{input:script}).status,0);
  const code=script.split("\n").slice(1,-1).join("\n");
  const run=spawnSync("python3",["-c",`source = ${JSON.stringify(code)}\n${pythonTests}`],{encoding:"utf8"});
  assert.equal(run.status,0,run.stderr);
 }
}
assert.throws(()=>retryInstallScript("node",-1));
assert.throws(()=>retryInstallScript("python",3));
assert.throws(()=>retryInstallScript("unknown",1));
console.log("All six exported stack/budget combinations verified (synthetic/local only).");
