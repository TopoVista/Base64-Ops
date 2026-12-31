# Dormant lexical generation storage (design review)

**Not an application feature, not a deployed migration.** This module has no
runtime import, route, UI, worker or startup index registration. Do not point it
at live Mongo or enable it without a separately approved rollout. Existing
`rag_chunks`, `rag_snapshots`, vector and incident paths are unchanged.

## Verified current behavior

At backend revision `58da454c9042323ba1f19dae2e7e8cf6a15d3b29` and
main `2fb094b860f8c7dd38b7ac14698316fce414c077` (GitHub comparison shows
client-only changes between them):

- `app/services/session_service.py:1572` direct operation stores a mutable
  session-wide status and timestamp, rather than an exact invocation.
- `app/services/rag_service.py:106` deletes a commit's old chunk rows before
  inserting replacements and publishing the snapshot. A process interruption can
  leave a partially populated corpus while a prior snapshot row survives.
- `app/services/rag_service.py:383` retrieves legacy chunks by session and
  optional revision; globally configured vector search can run before lexical
  fallback. `snapshot_freshness` at line 165 uses a commit-scoped metadata row.
- `app/services/session_service.py:1700` lists sources via legacy collection
  aggregation, and `app/agent/graph.py:471` considers any matching legacy chunk
  sufficient to have an index; neither can be switched to staged rows safely.
- `BackgroundJobService.enqueue_reindex` and worker use durable queued jobs, but
  current expired claims and failures can be reprocessed (server queue policy,
  not an exact client request receipt). No change to those semantics here.
- `app/main.py:52` installs required Mongo indexes for the current connection
  epoch and closes failed initializations. Dormant generation indexes are not
  added to this startup path.

## Reviewable internal contract

An authorized server caller eventually supplies exact owner, session, canonical
repository ID, branch, and a UUID4 idempotency key. It must resolve authorization
and repository binding before the store; the store does not authenticate a
browser or accept a repository URL. Mode is always lexical. A unique
owner/request index deduplicates the exact intent; changed binding conflicts.
Only the first reservation receives an internal random writer permit. Retrying
the same key only reads a receipt and supplies **no permit**. The writer freezes
bounded chunks, pins the exact full immutable revision, atomically changes
reserved to staging, writes immutable ordinal rows once, rereads the exact
bounded set and verifies count, byte count, contiguous ordinal and digest over
canonical source/line/text data, then publishes one ready/empty manifest with
a scoped compare-and-set. Staging and existing generations are isolated from
all legacy collections.

The internal reader requests the exact generation's manifest by scoped key. It
does not query a latest generation, run a model, read a workspace, infer remote
HEAD, or trigger a retry. It verifies the full exact bounded set again before
returning it; corruption fails closed. Missing, reserved, and staging return
unavailable. Empty is a real terminal result, distinct from missing. Receipt
proof is recorded only upon publication and is not current-health proof by
itself. Truncation means only the declared bounded corpus is verified.

The store explicitly requests majority writes, primary majority reads, and
requires its four new indexes to succeed before any access. Unique active and
slot indexes arbitrate simultaneous reservations; no app-level retries. Driver
retryable writes are a separate Mongo transport behavior. Per-session cap:
four retained attempts (incomplete included), 2,000 chunks and 4 MiB canonical
bytes each, at most 16 KiB UTF-8 text per chunk. These are conservative prototype
limits, not measured Atlas capacity or an overall account quota; storage/index
overhead and other sessions remain extra. No automatic cleanup, overwrites,
reclaim, release-by-timer or new infrastructure. A failed or interrupted stage
deliberately remains unavailable and holds its active slot; do not interpret
this as evidence a process is still running. A later explicit, fenced
abandon/recovery operation needs separate design and review.

## Failure semantics

- Response lost before reserve ack: exact read may show existing reserved
  receipt; if absent or storage unavailable, outcome is not known. No replay.
- Interrupted staging or verification: partial chunks invisible, old complete
  generations remain untouched. Process restart supplies no new permit.
- Manifest publish CAS refused: stage stays unavailable; never return ready.
- Lost response after successful publication: exact receipt and generation
  remain readable after restart; no second indexing action.
- A corrupt or missing previously published chunk prevents a successful
  internal read, rather than falling back to another generation.
- Real DB downtime can make a read unavailable; cannot be relabeled as failure
  or evidence of deletion. No promise that free-tier services remain awake.

## SOLID / activation gates

Pure immutable model/proof rules are separate from injected storage operations.
No new direct DB singleton, network or provider integration, no code/execution
or workspace mutation. The existing generic session status and legacy reader
remain untouched. Before adding routes:

1. Verify same owner/session/repository/branch from the existing authorized
   server session even after concurrent creation, not browser input. Exact
   key status endpoint must be authenticated and rate/bounds appropriate.
   Wire existing Mongo epoch readiness and allowlisted expensive route limit;
   do not accept operation work until all correctness-critical indexes are
   installed. Validate scope changes and repository permission revocation.
2. Define global tenant/storage budget, bounded per-chunk/source redaction and
   retention/explicit abandon policy. Existing tenant cleanup/deletion must
   account for new collections before activation; no cleanup is provided.
3. Initially permit only explicit inline lexical writes; queued deployments
   must hard-refuse this new mode until worker receipt fencing, exact generation
   identity and retry policy are reviewed. No automatic retry/replay or new
   service required. The UI may retain only an opaque actor-scoped key and
   session reference across reload, then perform exact status GET, no POST.
4. Integrate an explicit generation-aware Knowledge source/count view and
   lexical-only retrieval (no vector invocation). Keep legacy current/historical,
   incident freshness, graph, and runbook behavior isolated; change every
   affected reader deliberately before claiming generation-backed investigations.
   No silent current/older fallback or use of staged chunks.
5. Re-run full regression and an actual disposable local replica-set Mongo
   test: unique constraints under concurrent writers, majority visibility,
   interrupted process after partial insert/before/after CAS, prior known-good
   manifested corpus, exact reads under retention cap; verify no
   real data touched. Unit tests below use a fake and cannot certify real
   Mongo durability, failover, or storage latency. Do not deploy automatically.

## Evidence

23 focused synthetic model/store tests and Ruff pass on a standalone local
Python environment; tests simulate duplicate/active reservation, scoped replay,
publication CAS, interruption, lost result, concurrent reader, corruption,
explicit empty, retained-generation cap and index readiness. The fake models
Mongo uniqueness and CAS, not a Mongo server. No mongod installed and Docker
engine unavailable on the connected machine; real Mongo integration **not run**.
Do not start Docker, connect live Atlas, change credentials, or provision any
resource as a workaround. Draft only.
