# Workspace publication review note

The checkout is local evidence, not a claim about the current remote revision.

## What changes

- Preserve an incomplete legacy checkout byte-for-byte. If its identity is not contradictory, prepare a new checkout in a separate recovery slot; if the identity conflicts or the recovery slot is invalid, fail closed. Existing verified local checkouts remain reusable and are never updated automatically.
- Every new clone is created in a worker-owned unique staging directory. Verify local Git root, canonical repository origin, a full commit SHA, and the selected branch before publication. Managed scope components are checked without lossy sanitization. Git invocations use argument arrays, not shell command strings; no repository commands are executed or copied from file contents.
- A filesystem-backed atomic directory lock serializes cooperating publishers sharing the same volume. The wait is limited to 15 seconds before a controlled busy response. The worker owns the entire clone/publish/cleanup lifecycle, so cancellation of a requester cannot remove a stage while a Git worker is writing it. Failures remove only the worker-created stage, not legacy evidence. Raw clone error strings are not returned.
- No changes to account grants, token retrieval, provider authorization, approvals, snapshots, or remote revision checks. No automatic reconnect. The local clone still does not prove remote freshness.

## Release safety (not a production operation)

This lock does **not** coordinate with an older version of the workspace service. POSIX directory rename is not an atomic no-replace operation against non-cooperating writers; the check and rename are protected only among publishers using this lock. Do not roll this out alongside older API/worker writers on a shared workspace. Review and schedule a controlled maintenance window; pause new workspace-producing work, allow existing workers to finish, confirm no old writers are active, preserve existing files and snapshot records, deploy compatible API and worker versions together, then verify one disposable owner-scoped fixture before admitting new work. The release must not wipe a volume or remove legacy data. Do not assume process-local storage is shared across replicas. Where replicas have separate filesystems, each keeps its own checkout; persistent index/revision records remain authoritative.

If a process dies while holding a lock, the bounded busy state is deliberate. Operator review must verify that no worker is active and that staging/legacy paths belong to the exact managed scope before considering cleanup. The service does not automatically steal a lock or discard a checkout. No migration or destructive cleanup is included. Mixed-version rollout and cross-volume deployment behavior must be validated in deployment review, not inferred from local tests. Simultaneous tests use independent service instances/threads sharing one temporary directory; they do not establish actual cross-process or shared-volume behavior. The reference Render Blueprint defines separate API, indexer and CI observer services plus a maintenance cron; it declares no workspace root override or disk/mount for these services. This is repository configuration, not a verified inventory of the live service storage. Review live configuration separately before rollout.

## Evidence

The new tests use real Git only against a disposable local synthetic repository. Provider calls are mocked. They cover simultaneous independent service instances, prior partial-byte preservation, failed stage cleanup, canonical-origin mismatch, owner/session isolation, cancellation, an existing lock that cannot be stolen, unavailable credentials, and direct valid/invalid scope and parent containment. Existing lexical RAG regressions also run with fake persistence. No deployment, live OAuth, network scans, or remote source execution are part of this review.
