import type {Stack} from "./model";

// Fixed runner template. Only the validated stack and integer retry budget
// become literals. No repository text, model output, URLs, or secrets enter it.
export function retryInstallScript(stack: Stack, retryBudget: number): string {
 if (!["node","python"].includes(stack) || !Number.isInteger(retryBudget) || retryBudget < 0 || retryBudget > 2) throw Error("Invalid recovery policy.");
 return String.raw`python3 - <<'BASE64_INSTALL_POLICY'
import os
import re
import selectors
import signal
import subprocess
import time

STACK = "${stack}"
BUDGET = ${retryBudget}
DEADLINE_SECONDS = 90
MAX_STDERR_BYTES = 65536

# Install-only commands; no model-generated shell, flags, or credentials.
COMMANDS = {
    "node": ["npm", "ci", "--ignore-scripts", "--fetch-retries=0", "--fetch-timeout=30000", "--no-audit", "--no-fund", "--color=false"],
    "python": ["python3", "-m", "pip", "--disable-pip-version-check", "--no-input", "--retries", "0", "--timeout", "30", "install", "--only-binary=:all:", "-r", "requirements.txt"],
}

def classify(stack, stderr):
    # Never expose raw stderr (even in GitHub workflow annotations).
    # Unknown, mixed, application, auth and certificate failures fail closed.
    text = stderr.decode("utf-8", errors="replace")
    # Retry only when no explicit non-network fatal outcome is present.
    # Error banners may carry HTTP/auth/cert/integrity failures without a second code line.
    if re.search(r"\b(?:401|403|unauthorized|forbidden|auth(?:entication|orization)? failed|invalid credentials|certificate|SSL|TLS|integrity|EINTEGRITY|ERESOLVE|ELIFECYCLE|EACCES|EPERM|E401|E403|ENOSPC)\b", text, re.IGNORECASE):
        return "unknown_failure"
    if stack == "node":
        # Positive grammar, not a denylist: every nonempty stderr line must
        # be one recognized network diagnostic. A single unfamiliar line
        # (including another npm error without a code) forbids retry.
        lines = []
        for line in text.splitlines():
            if not line.strip():
                continue
            match = re.fullmatch(r"npm (?:ERR!|error)(?: (.*))?", line)
            if not match:
                return "unknown_failure"
            lines.append((match.group(1) or "").strip())
        codes = [line[5:] for line in lines if line.startswith("code ")]
        if len(codes) != 1 or codes[0] not in {"EAI_AGAIN", "ECONNRESET"}:
            return "unknown_failure"
        code = codes[0]
        common = {
            "code " + code,
            "errno " + code,
            "network",
            "network This is a problem related to network connectivity.",
            "network In most cases you are behind a proxy or have bad network settings.",
            "network If you are behind a proxy, please make sure that the",
            "network 'proxy' config is set properly.  See: 'npm help config'",
        }
        details = ({"syscall getaddrinfo", "errno -3001"} if code == "EAI_AGAIN" else
                   {"syscall read", "syscall write", "syscall connect", "errno -104",
                    "network aborted", "network read ECONNRESET", "network socket hang up"})
        host = r"[A-Za-z0-9.-]+"
        url = r"https?://" + host + r"(?::[0-9]{1,5})?(?:/[^\s,]*)?"
        reason = (r"getaddrinfo EAI_AGAIN " + host if code == "EAI_AGAIN" else
                  r"(?:read ECONNRESET|socket hang up|connect ECONNRESET " + host + r":[0-9]{1,5})")
        request = r"(?:network )?request to " + url + r" failed, reason: " + reason
        log = r"A complete log of this run can be found in: [A-Za-z0-9_./:-]+"
        legacy_log = r"A complete log of this run can be found in:"
        legacy_path = r"[A-Za-z0-9_./:-]+/_logs/[A-Za-z0-9_./:-]+-debug-0\.log"
        for index, line in enumerate(lines):
            if line in common or line in details or re.fullmatch(request, line) or re.fullmatch(log, line):
                continue
            if line == legacy_log and index + 1 < len(lines) and re.fullmatch(legacy_path, lines[index + 1]):
                continue
            if index > 0 and lines[index - 1] == legacy_log and re.fullmatch(legacy_path, line):
                continue
            return "unknown_failure"
        return "transient_network"
    elif stack == "python":
        errors = re.findall(r"^ERROR: (.+)$", text, re.MULTILINE)
        if len(errors) == 1 and errors[0].startswith("Could not install packages due to an OSError: HTTPSConnectionPool("):
            if "Max retries exceeded" in errors[0] and "Caused by NewConnectionError" in errors[0] and "[Errno -3] Temporary failure in name resolution" in errors[0]:
                return "transient_network"
    return "unknown_failure"

def stop_process(proc):
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    proc.wait()

def capture_attempt(stack):
    # Suppress stdout and retain only a bounded stderr prefix in memory.
    # On timeout or overflow abort the process group rather than retrying.
    try:
        proc = subprocess.Popen(COMMANDS[stack], stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, start_new_session=True)
    except OSError:
        return "unknown_failure"
    deadline = time.monotonic() + DEADLINE_SECONDS
    captured = bytearray()
    try:
        with selectors.DefaultSelector() as sel:
            sel.register(proc.stderr, selectors.EVENT_READ)
            while sel.get_map():
                remaining = deadline - time.monotonic()
                if remaining <= 0 or not sel.select(remaining):
                    stop_process(proc)
                    return "timeout"
                data = os.read(proc.stderr.fileno(), 4096)
                if not data:
                    sel.unregister(proc.stderr)
                else:
                    captured.extend(data)
                    if len(captured) > MAX_STDERR_BYTES:
                        stop_process(proc)
                        return "output_limit"
        try:
            code = proc.wait(timeout=max(0, deadline-time.monotonic()))
        except subprocess.TimeoutExpired:
            stop_process(proc)
            return "timeout"
        if code == 0:
            return "verified_success"
        if code < 0:
            return "unknown_failure"
        return classify(stack, captured)
    finally:
        proc.stderr.close()
        if proc.poll() is None:
            stop_process(proc)

def run_policy(stack, budget, attempt=capture_attempt, sleep=time.sleep):
    for ordinal in range(1, budget + 2):
        result = attempt(stack)
        # These are fixed labels; never print command output or URLs.
        if result == "verified_success":
            print(f"Dependency install attempt {ordinal}: verified exit 0.", flush=True)
            return 0
        if result == "transient_network" and ordinal <= budget:
            print(f"Dependency install attempt {ordinal}: classified temporary network failure; retry scheduled.", flush=True)
            sleep(min(2 ** ordinal, 4))
            continue
        # Generic outcome only: raw package-manager output is deliberately suppressed.
        reason = {"transient_network": "retry budget exhausted", "timeout": "time limit", "output_limit": "output limit"}.get(result, "unclassified failure")
        print(f"Dependency install attempt {ordinal}: stopped ({reason}); review runner configuration and dependencies.", flush=True)
        return 1
    return 1

if __name__ == "__main__":
    raise SystemExit(run_policy(STACK, BUDGET))
BASE64_INSTALL_POLICY`;
}
