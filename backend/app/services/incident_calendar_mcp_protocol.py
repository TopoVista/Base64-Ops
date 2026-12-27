"""Offline Calendar MCP conformance helpers; no network transport or OAuth wiring.

Do not import into a live execution route until the scoped consent, durable
at-most-once reservation, and authenticated approval UI are implemented.
"""

import json
import re
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta

ENDPOINT = "https://calendarmcp.googleapis.com/mcp/v1"
SCOPE = "https://www.googleapis.com/auth/calendar.events"
VERSION = "2026-07-28"
SUMMARY = "Base64 Ops incident follow-up"


class ProtocolBlocked(ValueError):
    """Bounded local refusal; deliberately excludes remote content."""


def _utc(value):
    try:
        parsed = datetime.fromisoformat(value)
        if parsed.tzinfo is None or parsed.utcoffset() != timedelta(0) or parsed.second or parsed.microsecond:
            raise ValueError
        return parsed.astimezone(UTC)
    except (TypeError, ValueError, OverflowError):
        raise ProtocolBlocked("Expected exact UTC minute.") from None


def _require(condition):
    if not condition:
        raise ProtocolBlocked("Unexpected elicitation schema.")


def _bound_hash(value):
    if not isinstance(value, str) or not re.fullmatch(r"[0-9a-f]{64}", value):
        raise ProtocolBlocked("Invalid exact plan binding.")
    return value


@dataclass(frozen=True)
class SyntheticIntent:
    """Immutable synthetic review fixture; no credentials accepted."""

    owner: str
    plan_hash: str
    start: str
    end: str
    google_subject: str

    def arguments(self):
        start, end = _utc(self.start), _utc(self.end)
        if end - start not in (timedelta(minutes=15), timedelta(minutes=30), timedelta(minutes=60)):
            raise ProtocolBlocked("Invalid reminder duration.")
        return {
            "calendarId": "primary",
            "summary": SUMMARY,
            "startTime": start.isoformat(),
            "endTime": end.isoformat(),
            "attendees": [],
            "visibility": "private",
            "availability": "AVAILABILITY_FREE",
            "notificationLevel": "NONE",
            "addGoogleMeetUrl": False,
            "useDefaultReminders": False,
        }


def _call(args, rpc_id, state=None, choice=None):
    params = {
        "name": "create_event",
        "arguments": json.loads(json.dumps(args)),
        "_meta": {
            "io.modelcontextprotocol/protocolVersion": VERSION,
            "io.modelcontextprotocol/clientInfo": {"name": "Base64 Ops", "version": "1.0.0"},
            "io.modelcontextprotocol/clientCapabilities": {"elicitation": {"form": {}}},
        },
    }
    if state is not None:
        params.update(
            {
                "requestState": state,
                "inputResponses": {"approval_choice": {"action": "accept", "content": {"approval_choice": choice}}},
            }
        )
    return {"jsonrpc": "2.0", "id": rpc_id, "method": "tools/call", "params": params}


def parse_synthetic_response(body: str, media_type: str, expected_id: int):
    """Bounded JSON or SSE response decoding. Never logs remote text."""
    if not isinstance(body, str) or len(body.encode()) > 65536:
        raise ProtocolBlocked("Response exceeds bounded fixture.")
    kind = media_type.split(";", 1)[0].strip().lower()
    try:
        if kind == "application/json":
            response = json.loads(body)
        elif kind == "text/event-stream":
            # Only a single terminal data frame is supported; otherwise stop.
            chunks = []
            for frame in body.replace("\r\n", "\n").split("\n\n"):
                data = [line[5:].lstrip() for line in frame.splitlines() if line.startswith("data:")]
                if data:
                    chunks.append(json.loads("\n".join(data)))
            if len(chunks) != 1:
                raise ValueError
            response = chunks[0]
        else:
            raise ValueError
        if not isinstance(response, dict) or response.get("jsonrpc") != "2.0" or response.get("id") != expected_id:
            raise ValueError
        if type(response.get("id")) is not int:
            raise ValueError
        return response
    except (ValueError, TypeError, UnicodeError):
        raise ProtocolBlocked("Unrecognized provider response.") from None


@dataclass
class SyntheticCalendarSession:
    """One reviewed call and at most one elicitation response in a fake harness.

    Frames are serialized but never transmitted. State is process-local and is
    NOT a durable reservation or a production receipt.
    """

    intent: SyntheticIntent
    phase: str = field(init=False, default="new")
    _state: str | None = field(init=False, default=None, repr=False)
    _choices: tuple[str, ...] = field(init=False, default=(), repr=False)
    _expires: datetime | None = field(init=False, default=None, repr=False)
    _args: str | None = field(init=False, default=None, repr=False)

    def _check(self, owner, google_subject, current_hash, now):
        if (
            owner != self.intent.owner
            or not owner
            or google_subject != self.intent.google_subject
            or not google_subject
            or _bound_hash(current_hash) != _bound_hash(self.intent.plan_hash)
            or _utc(self.intent.start) <= now
        ):
            raise ProtocolBlocked("Account or reminder changed.")

    def initial_frame(
        self,
        *,
        owner,
        google_subject,
        current_hash,
        now,
        synthetic_granted_scopes,
        broad_scope_reviewed,
        exact_intent_reviewed,
    ):
        self._check(owner, google_subject, current_hash, now)
        if self.phase != "new":
            raise ProtocolBlocked("Duplicate attempt blocked.")
        if synthetic_granted_scopes != {SCOPE} or broad_scope_reviewed is not True or exact_intent_reviewed is not True:
            raise ProtocolBlocked("Required exact consent and preview are unavailable.")
        self._args = json.dumps(self.intent.arguments(), sort_keys=True)
        self._expires = now + timedelta(minutes=5)
        self.phase = "awaiting_initial"
        return _call(json.loads(self._args), 1)

    def receive(self, *, body, media_type, now):
        if self.phase not in ("awaiting_initial", "awaiting_retry"):
            raise ProtocolBlocked("No pending provider response.")
        attempt_id = 1 if self.phase == "awaiting_initial" else 2
        self.phase = "uncertain"  # fail closed before parsing and never automatically retry
        if now >= self._expires:
            raise ProtocolBlocked("Attempt expired.")
        response = parse_synthetic_response(body, media_type, attempt_id)
        result = response.get("result")
        if "error" in response or not isinstance(result, dict):
            return {"state": "uncertain", "receipt": None}
        if result.get("resultType") == "complete":
            self.phase = "completed_unverified"
            return {"state": self.phase, "receipt": None}
        if attempt_id != 1 or result.get("resultType") != "input_required":
            return {"state": "uncertain", "receipt": None}
        try:
            request_state = result["requestState"]
            requests = result["inputRequests"]
            _require(set(requests) == {"approval_choice"})
            req = requests["approval_choice"]
            _require(req["method"] == "elicitation/create")
            p = req["params"]
            _require(p["mode"] == "form")
            schema = p["requestedSchema"]
            _require(schema["type"] == "object" and schema["required"] == ["approval_choice"])
            _require(set(schema["properties"]) == {"approval_choice"})
            choice = schema["properties"]["approval_choice"]
            _require(choice["type"] == "string" and isinstance(choice["enum"], list))
            choices = tuple(item for item in ("ALLOW_ONCE", "DENY_ONCE") if item in choice["enum"])
            _require(choices == ("ALLOW_ONCE", "DENY_ONCE"))
            _require(isinstance(request_state, str) and 0 < len(request_state) <= 8192)
            _require(isinstance(p["message"], str) and 0 < len(p["message"]) <= 8192)
            _require(isinstance(choice["title"], str) and 0 < len(choice["title"]) <= 1024)
        except (KeyError, TypeError, ValueError):
            return {"state": "uncertain", "receipt": None}
        self._state, self._choices = request_state, choices
        self.phase = "approval_required"
        # Display provider text as untrusted plain text, never as instructions.
        return {
            "state": self.phase,
            "message": p["message"],
            "question": choice["title"],
            "choices": list(choices),
            "receipt": None,
        }

    def decide(self, *, choice, owner, google_subject, current_hash, now):
        if self.phase != "approval_required":
            raise ProtocolBlocked("No one-time challenge pending.")
        self.phase = "uncertain"  # consume challenge even if validation fails
        self._check(owner, google_subject, current_hash, now)
        if now >= self._expires or choice not in self._choices:
            raise ProtocolBlocked("Challenge expired or choice unavailable.")
        frame = _call(json.loads(self._args), 2, self._state, choice)
        self._state = None
        self.phase = "awaiting_retry"
        return frame
