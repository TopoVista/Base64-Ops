"""Provider-disabled durable Calendar intent and OAuth-state preparation.

The caller must supply an authenticated, server-resolved owner identity. These
helpers do not start consent, exchange codes, issue Google requests or expose
API routes. OAuth and calendar receipts remain separate collections.
"""

import base64
import json
import re
import secrets
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from hashlib import sha256

from cryptography.fernet import Fernet, InvalidToken

from app.services.incident_calendar_mcp_protocol import SCOPE, SyntheticIntent

CALLBACK = "https://base64-ops.vercel.app/incident-calendar-callback.html"
TOKEN_RE = re.compile(r"^[A-Za-z0-9_-]{43}$")
SHA_RE = re.compile(r"^[0-9a-f]{64}$")
REVISION_RE = re.compile(r"^[0-9a-f]{40}$")
TTL = timedelta(minutes=5)


class LedgerBlocked(ValueError):
    pass


def _digest(value):
    return sha256(json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode()).hexdigest()


def _identity(value):
    if not isinstance(value, str) or not value or len(value) > 255 or not value.isprintable():
        raise LedgerBlocked("Missing trusted identity.")
    return value


def _now(value):
    if not isinstance(value, datetime) or value.tzinfo is None or value.utcoffset() != timedelta(0):
        raise LedgerBlocked("Invalid server clock.")
    return value.astimezone(UTC)


def _hash(value, pattern=SHA_RE):
    if not isinstance(value, str) or not pattern.fullmatch(value):
        raise LedgerBlocked("Invalid exact review binding.")
    return value


@dataclass(frozen=True)
class Owner:
    internal_id: str
    clerk_id: str

    def fields(self):
        return {"ownerId": _identity(self.internal_id), "clerkId": _identity(self.clerk_id)}


@dataclass(frozen=True)
class FlowPreview:
    state: str = field(repr=False)
    challenge: str
    nonce: str = field(repr=False)
    redirect_uri: str = CALLBACK


@dataclass(frozen=True)
class ConsumedFlow:
    verifier: str = field(repr=False)
    nonce: str = field(repr=False)
    redirect_uri: str = CALLBACK


class CalendarReviewLedger:
    """Storage adapter over asynchronous Mongo-style collections.

    Production construction must use majority-acknowledged writes and majority
    reads. Tests use an in-memory atomic collection; no real database or Google.
    """

    def __init__(self, flows, intents, *, fernet_key: bytes):
        self.flows = flows
        self.intents = intents
        self.cipher = Fernet(fernet_key)

    @classmethod
    def from_mongo(cls, db, *, fernet_key: bytes):
        # Lazy import allows standalone contract testing without Mongo.
        from bson.codec_options import CodecOptions
        from pymongo.read_concern import ReadConcern
        from pymongo.write_concern import WriteConcern

        opts = {
            "write_concern": WriteConcern(w="majority", j=True, wtimeout=5000),
            "read_concern": ReadConcern("majority"),
            "codec_options": CodecOptions(tz_aware=True, tzinfo=UTC),
        }
        return cls(
            db.get_collection("google_calendar_pending_oauth", **opts),
            db.get_collection("google_calendar_intent_ledger", **opts),
            fernet_key=fernet_key,
        )

    async def issue_flow(self, owner: Owner, *, now: datetime):
        now = _now(now)
        state, verifier, nonce = (secrets.token_urlsafe(32) for _ in range(3))
        challenge = base64.urlsafe_b64encode(sha256(verifier.encode()).digest()).rstrip(b"=").decode()
        doc = {
            "_id": sha256(state.encode()).hexdigest(),
            **owner.fields(),
            "state": "pending",
            "expiresAt": now + TTL,
            "encrypted": self.cipher.encrypt(json.dumps({"verifier": verifier, "nonce": nonce}).encode()),
        }
        result = await self.flows.insert_one(doc)
        if not result.acknowledged:
            raise LedgerBlocked("OAuth state was not durably reserved.")
        return FlowPreview(state, challenge, nonce)

    async def consume_flow(self, owner: Owner, *, state: str, now: datetime):
        now = _now(now)
        if not isinstance(state, str) or not TOKEN_RE.fullmatch(state):
            raise LedgerBlocked("Invalid or expired OAuth callback state.")
        row = await self.flows.find_one_and_update(
            {
                "_id": sha256(state.encode()).hexdigest(),
                **owner.fields(),
                "state": "pending",
                "expiresAt": {"$gt": now},
            },
            {"$set": {"state": "consumed", "consumedAt": now}, "$unset": {"encrypted": ""}},
        )
        if row is None:
            raise LedgerBlocked("Invalid or expired OAuth callback state.")
        try:
            secret = json.loads(self.cipher.decrypt(row["encrypted"]).decode())
            if not TOKEN_RE.fullmatch(secret["verifier"]) or not TOKEN_RE.fullmatch(secret["nonce"]):
                raise ValueError
        except (InvalidToken, ValueError, TypeError, KeyError):
            raise LedgerBlocked("OAuth callback state unavailable.") from None
        return ConsumedFlow(secret["verifier"], secret["nonce"])

    def project(self, owner, *, incident_id, revision, plan_hash, google_subject, start, end):
        """Separately reviewed exact future MCP intent, not the tentative ICS."""
        owner_fields = owner.fields()
        incident_id, google_subject = _identity(incident_id), _identity(google_subject)
        revision, plan_hash = _hash(revision, REVISION_RE), _hash(plan_hash)
        intent = SyntheticIntent(owner_fields["ownerId"], plan_hash, start, end, google_subject)
        args = intent.arguments()
        data = {
            "schema": 1,
            **owner_fields,
            "incidentId": incident_id,
            "revision": revision,
            "planHash": plan_hash,
            "googleSubject": google_subject,
            "scope": SCOPE,
            "arguments": args,
        }
        return {**data, "reviewHash": _digest(data)}

    async def reserve(
        self, owner, *, incident_id, revision, plan_hash, google_subject, start, end, approved_review_hash, now
    ):
        """Only trusted exact reviewed inputs; a single slot per incident/revision, forever."""
        now = _now(now)
        plan = self.project(
            owner,
            incident_id=incident_id,
            revision=revision,
            plan_hash=plan_hash,
            google_subject=google_subject,
            start=start,
            end=end,
        )
        if not secrets.compare_digest(_hash(approved_review_hash), plan["reviewHash"]):
            raise LedgerBlocked("Exact Calendar intent changed.")
        if datetime.fromisoformat(plan["arguments"]["startTime"]) <= now:
            raise LedgerBlocked("Reminder time expired.")
        slot = _digest({"ownerId": owner.internal_id, "incidentId": incident_id, "revision": revision})
        record = {
            **plan,
            "_id": slot,
            "attemptId": secrets.token_urlsafe(32),
            "state": "reserved",
            "version": 1,
            "createdAt": now,
            "expiresAt": now + TTL,
            "providerReceipt": None,
        }
        # Mongo _id uniqueness ensures multiple replicas cannot reserve two
        # attempts. Do not read or reinterpret an uncertain insert as permission.
        try:
            result = await self.intents.insert_one(record)
        except Exception:
            raise LedgerBlocked("Reservation unavailable or already exists; do not retry.") from None
        if not result.acknowledged:
            raise LedgerBlocked("Reservation acknowledgement unavailable; do not retry.")
        return {"slot": slot, "attemptId": record["attemptId"], "reviewHash": plan["reviewHash"]}

    async def _transition(
        self,
        owner,
        *,
        slot,
        attempt,
        review_hash,
        google_subject,
        expected_state,
        next_state,
        now,
        version,
        fields=None,
        unset=None,
    ):
        now = _now(now)
        query = {
            "_id": _hash(slot),
            **owner.fields(),
            "attemptId": _identity(attempt),
            "reviewHash": _hash(review_hash),
            "googleSubject": _identity(google_subject),
            "state": expected_state,
            "version": version,
            "expiresAt": {"$gt": now},
        }
        update = {"$set": {"state": next_state, "updatedAt": now, **(fields or {})}, "$inc": {"version": 1}}
        if unset:
            update["$unset"] = {key: "" for key in unset}
        row = await self.intents.find_one_and_update(query, update)
        if row is None:
            raise LedgerBlocked("Intent stale, expired, wrong account or already consumed.")
        return row

    async def consume_initial(self, owner, *, slot, attempt, review_hash, google_subject, now):
        """Durable one-time fence before an initial call; no call actually occurs."""
        await self._transition(
            owner,
            slot=slot,
            attempt=attempt,
            review_hash=review_hash,
            google_subject=google_subject,
            expected_state="reserved",
            next_state="initial_claimed",
            version=1,
            now=now,
        )

    async def store_form(
        self,
        owner,
        *,
        slot,
        attempt,
        review_hash,
        google_subject,
        now,
        provider_state,
        provider_message,
        provider_question,
    ):
        # Opaque continuation server-side only. Exact provider wording is
        # separately bound so UI may display it as text, never follow it.
        values = (provider_state, provider_message, provider_question)
        if any(not isinstance(v, str) or not 0 < len(v) <= 8192 for v in values):
            raise LedgerBlocked("Invalid bounded provider form.")
        form_hash = _digest(
            {"state": provider_state, "message": provider_message, "question": provider_question, "review": review_hash}
        )
        encrypted = self.cipher.encrypt(json.dumps({"state": provider_state}).encode())
        await self._transition(
            owner,
            slot=slot,
            attempt=attempt,
            review_hash=review_hash,
            google_subject=google_subject,
            expected_state="initial_claimed",
            next_state="form_pending",
            version=2,
            now=now,
            fields={"formHash": form_hash, "encryptedState": encrypted},
        )
        return {
            "formHash": form_hash,
            "message": provider_message,
            "question": provider_question,
            "choices": ["ALLOW_ONCE", "DENY_ONCE"],
        }

    async def decide_form(self, owner, *, slot, attempt, review_hash, google_subject, now, approved_form_hash, choice):
        # Production callers must fresh-check incident provenance and verified
        # subject before invoking. A local deny deliberately consumes the slot.
        if choice not in ("ALLOW_ONCE", "DENY_ONCE"):
            raise LedgerBlocked("Only one-time choices are permitted.")
        if not isinstance(approved_form_hash, str) or not SHA_RE.fullmatch(approved_form_hash):
            raise LedgerBlocked("Invalid form review.")
        query = {
            "_id": _hash(slot),
            **owner.fields(),
            "attemptId": _identity(attempt),
            "reviewHash": _hash(review_hash),
            "googleSubject": _identity(google_subject),
            "state": "form_pending",
            "version": 3,
            "expiresAt": {"$gt": _now(now)},
            "formHash": approved_form_hash,
        }
        row = await self.intents.find_one_and_update(
            query,
            {
                "$set": {"state": "form_consumed", "choice": choice, "updatedAt": now},
                "$inc": {"version": 1},
                "$unset": {"encryptedState": ""},
            },
        )
        if row is None:
            raise LedgerBlocked("Form stale, expired or already consumed.")
        try:
            state = json.loads(self.cipher.decrypt(row["encryptedState"]).decode())["state"]
        except (InvalidToken, ValueError, TypeError, KeyError):
            raise LedgerBlocked("Form continuation unavailable; do not retry.") from None
        return {"requestState": state, "choice": choice}  # server-only; never sent to browser

    async def read_status(self, owner, *, slot, now):
        """Read-only observation. Never recovers by reissuing a provider call."""
        now = _now(now)
        row = await self.intents.find_one({"_id": _hash(slot), **owner.fields()})
        if row is None:
            raise LedgerBlocked("Intent not found.")
        expired = now >= row["expiresAt"]
        return {
            "state": ("manual_reconciliation_required" if expired else row["state"]),
            "providerReceipt": None,
            "externalWrites": False,
            "retryAvailable": False,
        }
