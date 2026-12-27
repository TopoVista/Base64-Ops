# Calendar MCP protocol rehearsal — not a live connector

Base64's draft #20 contains review-only incident reminder projection and an inert callback. This additional module is an offline conformance rehearsal. It intentionally has no HTTP client, OAuth session, real token input, production route or external effect. Browser UI continues to display review-only and export ICS.

## Official documentation verified December 27, 2026

- [Calendar create_event reference](https://developers.google.com/workspace/calendar/api/v3/reference/mcp/tools_list/create_event)
- [Workspace form elicitation](https://developers.google.com/workspace/guides/mcp-elicitation)
- [Calendar MCP configuration](https://developers.google.com/workspace/calendar/api/guides/configure-mcp-server)

The official remote endpoint is `https://calendarmcp.googleapis.com/mcp/v1`. It uses stateless HTTP, protocol version 2026-07-28, per-request capabilities and one-time elicitation. A live transport would require bounded POST, JSON and SSE support, verified OAuth grants and server-side token isolation. This fixture parses only one bounded terminal JSON/SSE frame and refuses any extra rounds. It never sends a frame.

The MCP create_event reference specifies calendar.events or calendar scopes, not calendar.app.created. The minimum MCP scope for this tool is `https://www.googleapis.com/auth/calendar.events`; the previously planned dedicated app-calendar scope is insufficient. The broader scope cannot be silently substituted. The tool cannot set an explicit event ID or tentative status and its idempotent hint is false. This fixture projects a private, nonblocking event on the primary calendar, with no attendees, conference, default alarms or email notifications. That is a **different** intent from the existing tentative ICS and must be separately reviewed before any actual call.

## Current release blockers

1. An explicitly approved separate Calendar events grant on an AI-powered-agent OAuth client, with actual owner and Google subject binding (not the synthetic strings used here).
2. Authenticated callback handling plus verified access-log handling. Future candidate `https://base64-ops.vercel.app/incident-calendar-callback.html` exists only as inert preview code in draft #20, not a verified active callback. Do not configure an active OAuth flow against it.
3. A separate local consent preview showing exact Calendar target, times, nonblocking/free status, scope and no-attendees policy. The existing review-only preview hash is not authorization.
4. Durable, owner-scoped reservation before the first tool call, which can execute immediately even if Google does not prompt. No inferred successful response, automatic retry after unknown result, or replay. Because the API cannot supply a deterministic event ID, uncertain outcomes must require manual reconciliation; state in this fixture is process-local only.
5. Real provider-approved transport and UI displaying server elicitation as untrusted content and only offering one-time consent/denial. State must remain opaque on the server; stale owner/incident/account and expired challenge must be rejected. A separately observed, matched provider receipt is required before showing "created".

Potential future env names only: BASE64_GOOGLE_CALENDAR_ENABLED, BASE64_GOOGLE_CALENDAR_CLIENT_ID, BASE64_GOOGLE_CALENDAR_CLIENT_SECRET, BASE64_GOOGLE_CALENDAR_REDIRECT_URI. None are read by this module. No Gmail support, automated write, persistent approval, direct REST fallback or production activation.

Synthetic tests use no credentials and verify missing/broader exact consent, immutable frame, no recipients, one round of one-time elicitation, deny/always-allow rejection, stale owner/subject/hash and expired challenge, duplicate attempts, malformed response, second prompt, uncertain outage, and no invented delivery receipt.
