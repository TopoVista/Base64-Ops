# CI recurrence and ownership review

Open **CI recurrence review** from the workflow studio. An engineering lead can load a synthetic multi-service sample or import their own authorized, redacted run summaries. The page is a local, read-only planner for weekly CI maintenance: repeated issue groups, supplied team owners, observed same-run successful retries, missing recovery evidence and a machine-readable handoff.

## Input contract (schema v1)

JSON is an object containing only `schemaVersion: 1` and `records`. CSV uses this exact header (one row per observed job attempt):

```
schemaVersion,service,owner,workflow,job,runId,attempt,eventId,status,category,timestamp
```

Use bounded redacted aliases/IDs, no personal identifiers, no raw logs, credentials, URLs, or additional fields. Status is `failed` or `success`. Failed categories must be explicitly supplied: network, dependency, test, lint, build, configuration or unknown. A successful attempt uses an empty category. UTC timestamps must be valid ISO strings ending in Z, with optional milliseconds. Owner is a team alias, or blank. The page accepts up to 500 rows and 64 KB, then rejects invalid records and conflicting immutable identities. It does not infer categories from logs.

The immutable scope is service + workflow + job + run ID; a single attempt/event pair describes one observation in that scope. Exact duplicate summaries are ignored. Different payloads reusing a scoped attempt or event identity reject the import. Ordering of imported rows does not determine results. Conflicting owner aliases across observations for the same service are shown as conflicting, not silently chosen.

## Interpretation

- Groups are service/workflow/job/supplied category, ranked by number of failed attempts.
- Recurrence means failures in more than one distinct run in a group; it is not a causal attribution.
- A failure is matched only to a later successful attempt in the same scoped run with a strictly later UTC timestamp. The earliest eligible attempt is selected; another run's success is not recovery.
- Observed duration is the timestamp difference per failed attempt; ranges exclude missing matches. Multiple failed attempts may share one observed successful attempt. These are not DORA metrics or estimates of root cause.
- A handoff packet contains the local input scope, source (synthetic or manually imported), duplicate count, groups, owners and exact failed/successful evidence summaries. Filtering the display does not change the export. The file has no provider approval or action effect.

No API credentials, GitHub connection, external CI execution, provider policies, automated remediation, remote uploads or durable storage are configured. User-provided files are processed in browser memory; use only authorized and genuinely redacted data. The schema rejects extra fields and limits aliases, but is not a secret detector. Clear removes the loaded local view. Refresh discards it.

## Verification

`cd client && node --experimental-strip-types scripts/check-ci-recurrence.mjs` verifies schema, duplicate and conflict behavior, chronological matching, distinct scopes, ownership conflicts, unknown outcomes and synthetic expected counts. The check is included in the existing frontend CI step.
