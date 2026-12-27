# Calendar durable preparation — draft only

This isolated candidate adds server-side helpers for a future authenticated
Google Calendar integration. It does not add an API route, exchange an
authorization code, retrieve a token, call Google, dispatch a tool, or create
a provider receipt. Existing UI remains review-only; no feature flag can
activate these helpers.

## Owner-bound consent preparation

Use the existing authenticated application's internal owner ID and Clerk ID,
not browser-provided identities. The helper generates random state, nonce and
PKCE verifier, returns the S256 challenge, and saves a hashed state plus a
Fernet-encrypted short-lived verifier/nonce to a distinct Mongo collection.
Atomic consumption checks owner, Clerk ID, pending state and five-minute
expiry and removes the encrypted secret. No callback code or provider token is
accepted. Future callback `https://base64-ops.vercel.app/incident-calendar-callback.html`
is still inert. Before actual OAuth, verify the actual Google subject via a
trusted OIDC ID token issuer/audience/nonce check, verify the exact scope
receipt, and verify hosting log/referrer behavior. The current Clerk account
is not evidence of same Google account ownership.

## Durable intent fence

A separate collection reserves one exact reviewed intent per owner, incident
and revision with unique Mongo _id, majority write/read concern, no TTL on
the intent ledger, and no automatic retry on uncertain insertion or
completion. Distinct projection includes the real prospective MCP scope,
primary calendar, nonblocking private event and no attendees or alerts;
approval is not inherited from the base tentative ICS. Reservation precedes
initial claim, then one separately bound encrypted opaque provider form
continuation may be consumed by exact local one-time allow or deny. Owner,
Google subject, plan hash, attempt and version are checked against each
transition. The opaque continuation never belongs in the browser. A fresh
server-side incident lookup/scope check must be added before every transition
when actual routes are wired. Uncertain outcomes are held for manual review
and cannot be retried or treated as provider-confirmed success. The receipt
is always null, by design; no real provider receipt verifier exists yet.

## Remaining release gates

- Dedicated encryption key `BASE64_GOOGLE_CALENDAR_STATE_ENCRYPTION_KEY`,
  supplied server-side, no default/development secret in production.
- Mongo 5-minute OAuth TTL cleanup index (expiry is checked even if cleanup
  hasn't happened), real Mongo concurrency/majority and outage tests, quotas
  and collection retention governance. The synthetic collection is not Mongo.
- Durable reservation/claim integrated with fresh exact local approval,
  genuine owner/subject-bound OAuth and the official MCP transport; never
  substitute direct REST or bypass provider elicitation.
- Actual callback route and no token/code logging, OIDC verifier; Calendar
  MCP needs exact calendar.events scope, not calendar.app.created. Approved
  scope declaration is not a verified live grant or action consent.
- Secure owner-only form UI (server text displayed safely) and exact local
  review, no persistent choices, confirmed result verification/reconciliation.
  The create_event operation is not idempotent and has no client-side event ID,
  so a crash or lost response must stay held until manually investigated.
- Full CI and synthetic real-Mongo verification. No provider tests or live
  writes have been performed.

Official docs:
https://developers.google.com/workspace/calendar/api/v3/reference/mcp/tools_list/create_event
https://developers.google.com/workspace/guides/mcp-elicitation
