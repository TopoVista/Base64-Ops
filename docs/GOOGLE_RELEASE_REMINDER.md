# Private incident follow-up reminder (no Google integration)

The user can prepare a reminder from an existing authenticated incident at
`/incidents/:incidentId`. The server queries MongoDB by both incident ID and the
authenticated owner, verifies the displayed revision and update timestamp,
then hashes the full safe incident representation plus the complete plan:
owner/account, scheduling start/end UTC, exact run and commit, fixed title,
description, empty recipients and tentative status. A second, explicit export
request repeats the owner lookup and complete plan computation, rejecting any
changed source, expired schedule, changed plan, or missing access. The output
is a local .ics file, not a provider action, a successful CI verdict, or
release approval. Replaying identical exports creates equivalent files with the
same UID (the importer's own duplicate-handling is outside our control).

The public Workflow Studio intentionally has no Clerk context and calls no
private reminder API. The private screen scopes its incident cache to the
active Clerk user, includes the account in the response check, aborts stale
requests on unmount/input edits, and uses the existing sign-in token. Files
do not include repository name, owner name, raw logs, credentials, attendees
or sender/recipient data; they disclose the displayed numeric run and SHA,
so review confidentiality manually before importing a calendar file.

Future Google integration belongs behind the existing authenticated incident
route: a separately configured consent flow, exact app-created calendar scope,
owner-bound encrypted token vault, verified approved plan and durable unique
reservation keyed by owner + plan hash before any external write, reconciliation
after ambiguous provider timeouts, explicit revocation and recipient checks.
No provider client, OAuth consent, Gmail scope, credentials, calendar creation,
durable reservation implementation, or external write is included in this
candidate. Calendar status is not claimed connected; manual import remains
optional.
