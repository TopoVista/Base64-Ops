# Dormant prepared lexical operation boundary

**Do not merge or enable.** Stacked on dormant read projection #42. No routes,
runtime imports, startup, worker, provider, workspace, legacy readers,
deployment, live data, or cleanup integration.

The live indexing path (backend 58da454c, unchanged in main 84f52920) takes a
local working-tree path and HEAD value and builds documents by reading mutable
files. Those are not proof of immutable source bytes. It also allows unknown
line offsets and has skipped-file counts separate from truncation. Do not
connect that builder by treating HEAD as source verification. Actual use
requires a separate authorized revision-pinned byte reader and explicit corpus
coverage/redaction policy.

This candidate accepts only prepared bounded lexical chunks and full revision
supplied by an already-authorized server caller. Reserve optionally pins the
requested revision at original reservation, separate from a legacy unbound
request. The marker is persisted and included in the one staging CAS. Neither
changed revisions nor legacy unbound reserve can reuse a bound request. A
duplicate cannot obtain a writer permit. The adapter validates bounds,
identity, revision and prepared proof before reserve, then calls publish once
if granted the internal permit. Completed replay must match the recorded
corpus proof and truncation; incomplete receipt is only a recorded state at
that revision, not proof of identical prepared bytes or a living worker.
No automatic retry or reclaim.

GenerationReceipt is recorded metadata, not a claim of reverified current
data or verified source bytes. Use the separate #42 exact read projection to
verify stored generation. After lost response, inspect exact receipt, never
repeat the write automatically. Prior published generations remain untouched,
incomplete bytes unavailable, explicit empty distinct from absent.

The fake tests cover binding, competing requests, corruption, interruption
and lost acknowledgement. #41 real disposable Mongo proof predates this
revision marker; repeat actual Mongo checks for the new CAS before activation.
All earlier tenant authorization/revocation, retention, fenced abandonment,
quota/deletion, Mongo epoch readiness and read-routing gates remain unresolved.
No external calls or actual Git verification.
