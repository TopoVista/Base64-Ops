# Google Calendar reminder: review-only handoff

The authenticated incident reminder's existing exact-plan approval is freshly checked before producing a generic, private, tentative event preview. The preview is not an approval to execute and is not a provider receipt. The existing .ics export remains the actual manual import path.

The planned first-party callback route is `/incident-calendar-callback.html`. This static page is deliberately a dead end: it discards unsolicited query/fragment parameters without parsing them, makes no requests, does not store tokens, and reports unavailable. Hosting access-log handling has not been verified; do **not** configure active OAuth redirects or initiate consent until it is.

Future environment variable names (not read by this implementation): `BASE64_GOOGLE_CALENDAR_ENABLED`, `BASE64_GOOGLE_CALENDAR_CLIENT_ID`, `BASE64_GOOGLE_CALENDAR_CLIENT_SECRET`, `BASE64_GOOGLE_CALENDAR_REDIRECT_URI`. Even supplying these variables cannot enable authorization or writes. A future reviewed provider implementation must use the official Workspace MCP transport and verified granted scope with explicit user elicitation, a secure callback and owner binding, fresh exact intent approval, durable idempotency, and observed receipts. No direct REST fallback, provider calls, broad Gmail/Calendar access, or unattended writes are implemented.

No production credentials, provider data or Google requests were used; no Gmail functionality is introduced.
