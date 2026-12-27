"""Offline protocol fixtures: no external connections, OAuth, credentials or writes."""

import json
import unittest
from datetime import UTC, datetime, timedelta

from app.services.incident_calendar_mcp_protocol import (
    SCOPE,
    VERSION,
    ProtocolBlocked,
    SyntheticCalendarSession,
    SyntheticIntent,
)

NOW = datetime(2026, 12, 27, tzinfo=UTC)
BIND = dict(owner="fixture_owner", google_subject="fixture_subject", current_hash="a" * 64, now=NOW)
GRANT = dict(synthetic_granted_scopes={SCOPE}, broad_scope_reviewed=True, exact_intent_reviewed=True)


def session():
    return SyntheticCalendarSession(
        SyntheticIntent(
            BIND["owner"],
            BIND["current_hash"],
            "2026-12-28T12:00:00+00:00",
            "2026-12-28T12:30:00+00:00",
            BIND["google_subject"],
        )
    )


def prompt():
    return {
        "jsonrpc": "2.0",
        "id": 1,
        "result": {
            "resultType": "input_required",
            "requestState": "synthetic opaque state",
            "inputRequests": {
                "approval_choice": {
                    "method": "elicitation/create",
                    "params": {
                        "mode": "form",
                        "message": "Synthetic preview text",
                        "requestedSchema": {
                            "type": "object",
                            "required": ["approval_choice"],
                            "properties": {
                                "approval_choice": {
                                    "type": "string",
                                    "title": "Allow?",
                                    "enum": ["ALLOW_ONCE", "ALLOW_TOOL_ALWAYS", "DENY_ONCE"],
                                }
                            },
                        },
                    },
                }
            },
        },
    }


def receive(s, response, now=NOW, media="application/json"):
    body = json.dumps(response)
    if media == "text/event-stream":
        body = f"event: message\ndata: {body}\n\n"
    return s.receive(body=body, media_type=media, now=now)


class ProtocolTests(unittest.TestCase):
    def test_narrow_scope_insufficient_and_explicit_separate_review(self):
        for change in (
            {"synthetic_granted_scopes": {"https://www.googleapis.com/auth/calendar.app.created"}},
            {"synthetic_granted_scopes": {SCOPE, "https://www.googleapis.com/auth/calendar"}},
            {"broad_scope_reviewed": False},
            {"exact_intent_reviewed": False},
        ):
            with self.assertRaises(ProtocolBlocked):
                session().initial_frame(**BIND, **{**GRANT, **change})

    def test_exact_frame_no_notifications_or_private_incident_fields(self):
        s = session()
        f = s.initial_frame(**BIND, **GRANT)
        args = f["params"]["arguments"]
        self.assertEqual(args["calendarId"], "primary")
        self.assertEqual(args["attendees"], [])
        self.assertEqual(args["visibility"], "private")
        self.assertEqual(args["notificationLevel"], "NONE")
        self.assertFalse(args["useDefaultReminders"])
        self.assertEqual(f["params"]["_meta"]["io.modelcontextprotocol/protocolVersion"], VERSION)
        self.assertNotIn("fixture_owner", json.dumps(f))
        self.assertNotIn("fixture_subject", json.dumps(f))
        self.assertNotIn("status", args)
        with self.assertRaises(ProtocolBlocked):
            s.initial_frame(**BIND, **GRANT)

    def test_one_time_response_bound_and_sse(self):
        s = session()
        first = s.initial_frame(**BIND, **GRANT)
        view = receive(s, prompt(), media="text/event-stream")
        self.assertEqual(view["choices"], ["ALLOW_ONCE", "DENY_ONCE"])
        self.assertNotIn("synthetic opaque state", str(view))
        retry = s.decide(choice="ALLOW_ONCE", **BIND)
        self.assertEqual(retry["params"]["arguments"], first["params"]["arguments"])
        self.assertEqual(retry["params"]["requestState"], "synthetic opaque state")
        self.assertEqual(
            retry["params"]["inputResponses"]["approval_choice"]["content"]["approval_choice"], "ALLOW_ONCE"
        )
        with self.assertRaises(ProtocolBlocked):
            s.decide(choice="ALLOW_ONCE", **BIND)
        result = receive(s, {"jsonrpc": "2.0", "id": 2, "result": {"resultType": "complete"}})
        self.assertEqual(result, {"state": "completed_unverified", "receipt": None})

    def test_denial_frame_is_explicit(self):
        s = session()
        s.initial_frame(**BIND, **GRANT)
        receive(s, prompt())
        retry = s.decide(choice="DENY_ONCE", **BIND)
        self.assertEqual(
            retry["params"]["inputResponses"]["approval_choice"]["content"]["approval_choice"], "DENY_ONCE"
        )

    def test_no_persistent_approval_or_stale_owner_grant(self):
        for choice, changes in (
            ("ALLOW_TOOL_ALWAYS", {}),
            ("ALLOW_ONCE", {"owner": "wrong"}),
            ("ALLOW_ONCE", {"google_subject": "other"}),
            ("ALLOW_ONCE", {"current_hash": "b" * 64}),
            ("ALLOW_ONCE", {"now": NOW + timedelta(minutes=5)}),
        ):
            s = session()
            s.initial_frame(**BIND, **GRANT)
            receive(s, prompt())
            with self.assertRaises(ProtocolBlocked):
                s.decide(choice=choice, **{**BIND, **changes})
            with self.assertRaises(ProtocolBlocked):
                s.decide(choice="ALLOW_ONCE", **BIND)

    def test_wrong_rpc_id_or_schema_and_second_challenge_stop(self):
        for mutate in (
            lambda x: x.update(id=999),
            lambda x: x["result"]["inputRequests"].update(other={}),
            lambda x: x["result"].update(requestState=""),
        ):
            s = session()
            s.initial_frame(**BIND, **GRANT)
            pr = prompt()
            mutate(pr)
            try:
                result = receive(s, pr)
                self.assertEqual(result["state"], "uncertain")
            except ProtocolBlocked:
                pass
            with self.assertRaises(ProtocolBlocked):
                s.decide(choice="ALLOW_ONCE", **BIND)
        s = session()
        s.initial_frame(**BIND, **GRANT)
        receive(s, prompt())
        s.decide(choice="ALLOW_ONCE", **BIND)
        second = prompt()
        second["id"] = 2
        self.assertEqual(receive(s, second)["state"], "uncertain")

    def test_provider_outage_never_retries_and_no_receipt_claim(self):
        s = session()
        s.initial_frame(**BIND, **GRANT)
        result = receive(s, {"jsonrpc": "2.0", "id": 1, "error": {"code": -32021}})
        self.assertEqual(result, {"state": "uncertain", "receipt": None})
        with self.assertRaises(ProtocolBlocked):
            s.initial_frame(**BIND, **GRANT)
        with self.assertRaises(ProtocolBlocked):
            s.decide(choice="ALLOW_ONCE", **BIND)


if __name__ == "__main__":
    unittest.main()
