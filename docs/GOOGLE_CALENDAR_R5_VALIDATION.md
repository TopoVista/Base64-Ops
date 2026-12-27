# Calendar R5: precise disconnected preview and disposable Mongo validation

Layered on disabled Calendar draft #22. The public preview now matches the
future official MCP create_event inputs: primary calendar, private, free,
no guests, conference, default reminders or notifications; event status is
provider-assigned, not the existing tentative ICS status. Scope is declared
as calendar.events but explicitly not granted; no reservation, authorization,
provider receipt or external write exists. Strict frontend contract validation
rejects a stale owner, incident, exact plan/time, malformed preview hash,
or contradictory provider/notification claims. ICS remains the manual path.

## Database verification

The Mongo adapter now explicitly requests a UTC-aware BSON codec along with
majority read and journaled majority write concern. This fixes comparison
of Mongo-decoded date fields with aware UTC server clocks.

The opt-in fixture test requires an explicit local executable:
```sh
cd backend
BASE64_TEST_MONGOD=/path/to/mongod PYTHONPATH=. python tests/test_incident_calendar_disposable_mongo.py
```
It starts and tears down its own single-node replica in a temporary directory,
listens only on localhost, uses a dynamically selected port and unique database
and replica names, and checks its launched process PID before initiating any
writes. It never reads an existing service URL or app credentials. No provider
calls occur. Normal CI skips this test unless the binary is supplied.

Observed locally: verified vendor SHA256 for MongoDB community 7.0.50 (Debian
12 x64 artifact on the disposable cloud environment), started local fixture,
one real integration test passed (7.596 s). Verified two independent adapter
instances consume one owner-bound flow, one majority-acknowledged reservation,
one initial claim, one exact form decision, reject stale/mismatched identity,
recover only by observing state, and never invent a receipt. A verified 8.0.40
binary aborted at startup on cloud CPU-topology compatibility, so no claim of
MongoDB 8 test coverage. Real multi-node outage/failover remains untested.

Pinned backend Ruff 0.14.8 passes all changed Calendar-related files, including
the previous stacked CI import and line-length failures. Seven protocol and
five fake-store tests passed, backend pure preview test passed, and local
TypeScript preview guard script and transpilation passed. Full exact build,
route integration suite and repo-wide CI remain required.

Live auth/credential scope, actual provider transport, user elicitation
presentation and receipt reconciliation remain disabled. This is validation
of preparation, not a connected app or permission grant.
