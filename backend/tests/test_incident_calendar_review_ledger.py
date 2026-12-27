import asyncio
import base64
import copy
import unittest
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from types import SimpleNamespace

from cryptography.fernet import Fernet

from app.services.incident_calendar_review_ledger import CalendarReviewLedger, LedgerBlocked, Owner

OWNER = Owner("fixture-a", "clerk-a")
OTHER = Owner("fixture-b", "clerk-b")
NOW = datetime(2026, 12, 27, tzinfo=UTC)
PLAN = dict(
    incident_id="incident",
    revision="a" * 40,
    plan_hash="b" * 64,
    google_subject="synthetic-subject",
    start="2026-12-28T12:00:00+00:00",
    end="2026-12-28T12:30:00+00:00",
)


class AtomicFixture:
    """Fake asynchronous Mongo-style collection. Not actual Mongo semantics proof."""

    def __init__(self):
        self.rows = {}
        self.acknowledge = True

    async def insert_one(self, doc):
        if doc["_id"] in self.rows:
            raise ValueError("duplicate")
        self.rows[doc["_id"]] = copy.deepcopy(doc)
        return SimpleNamespace(acknowledged=self.acknowledge)

    def match(self, row, query):
        return all(
            (k in row and row[k] > v["$gt"]) if isinstance(v, dict) else row.get(k) == v for k, v in query.items()
        )

    async def find_one(self, query):
        return next((copy.deepcopy(r) for r in self.rows.values() if self.match(r, query)), None)

    async def find_one_and_update(self, query, update):
        for row in self.rows.values():
            if not self.match(row, query):
                continue
            previous = copy.deepcopy(row)
            row.update(update.get("$set", {}))
            for key, value in update.get("$inc", {}).items():
                row[key] += value
            for key in update.get("$unset", {}):
                row.pop(key, None)
            return previous


class LedgerTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.flows, self.intents = AtomicFixture(), AtomicFixture()
        self.key = Fernet.generate_key()
        self.ledger = CalendarReviewLedger(self.flows, self.intents, fernet_key=self.key)

    async def reserve(self):
        plan = self.ledger.project(OWNER, **PLAN)
        result = await self.ledger.reserve(OWNER, **PLAN, approved_review_hash=plan["reviewHash"], now=NOW)
        return dict(
            slot=result["slot"],
            attempt=result["attemptId"],
            review_hash=result["reviewHash"],
            google_subject=PLAN["google_subject"],
            now=NOW,
        )

    async def test_owner_bound_expiring_one_time_pkce(self):
        flow = await self.ledger.issue_flow(OWNER, now=NOW)
        row = next(iter(self.flows.rows.values()))
        self.assertNotIn(flow.state, str(row))
        self.assertNotIn(flow.nonce, str(row))
        with self.assertRaises(LedgerBlocked):
            await self.ledger.consume_flow(OTHER, state=flow.state, now=NOW)
        # New instance sees same fixture storage.
        restarted = CalendarReviewLedger(self.flows, self.intents, fernet_key=self.key)
        taken = await restarted.consume_flow(OWNER, state=flow.state, now=NOW)
        calc = base64.urlsafe_b64encode(sha256(taken.verifier.encode()).digest()).rstrip(b"=").decode()
        self.assertEqual(calc, flow.challenge)
        self.assertEqual(taken.nonce, flow.nonce)
        self.assertNotIn("encrypted", row)
        with self.assertRaises(LedgerBlocked):
            await self.ledger.consume_flow(OWNER, state=flow.state, now=NOW)
        expired = await self.ledger.issue_flow(OWNER, now=NOW)
        with self.assertRaises(LedgerBlocked):
            await self.ledger.consume_flow(OWNER, state=expired.state, now=NOW + timedelta(minutes=5))

    async def test_invalid_review_and_duplicate_concurrent_reservation(self):
        with self.assertRaises(LedgerBlocked):
            await self.ledger.reserve(OWNER, **PLAN, approved_review_hash="0" * 64, now=NOW)
        outcomes = await asyncio.gather(self.reserve(), self.reserve(), return_exceptions=True)
        self.assertEqual(sum(isinstance(v, dict) for v in outcomes), 1)
        self.assertEqual(sum(isinstance(v, LedgerBlocked) for v in outcomes), 1)
        later = {**PLAN, "end": "2026-12-28T13:00:00+00:00"}
        new = self.ledger.project(OWNER, **later)
        with self.assertRaises(LedgerBlocked):
            await self.ledger.reserve(OWNER, **later, approved_review_hash=new["reviewHash"], now=NOW)

    async def test_majority_acknowledgement_failure_no_retry(self):
        self.intents.acknowledge = False
        with self.assertRaises(LedgerBlocked):
            await self.reserve()
        self.intents.acknowledge = True
        with self.assertRaises(LedgerBlocked):
            await self.reserve()

    async def test_claim_form_exact_owners_subject_and_state(self):
        ref = await self.reserve()
        for owner, diff in ((OTHER, {}), (OWNER, {"google_subject": "wrong"}), (OWNER, {"review_hash": "0" * 64})):
            with self.assertRaises(LedgerBlocked):
                await self.ledger.consume_initial(owner, **{**ref, **diff})
        outcomes = await asyncio.gather(
            self.ledger.consume_initial(OWNER, **ref), self.ledger.consume_initial(OWNER, **ref), return_exceptions=True
        )
        self.assertEqual(sum(v is None for v in outcomes), 1)
        form = await self.ledger.store_form(
            OWNER,
            **ref,
            provider_state="opaque-provider-state",
            provider_message="synthetic review",
            provider_question="Allow?",
        )
        self.assertNotIn("opaque-provider-state", str(form))
        self.assertEqual(form["choices"], ["ALLOW_ONCE", "DENY_ONCE"])
        with self.assertRaises(LedgerBlocked):
            await self.ledger.decide_form(OWNER, **ref, approved_form_hash="0" * 64, choice="ALLOW_ONCE")
        with self.assertRaises(LedgerBlocked):
            await self.ledger.decide_form(OWNER, **ref, approved_form_hash=form["formHash"], choice="ALLOW_TOOL_ALWAYS")
        result = await self.ledger.decide_form(OWNER, **ref, approved_form_hash=form["formHash"], choice="DENY_ONCE")
        self.assertEqual(result, {"requestState": "opaque-provider-state", "choice": "DENY_ONCE"})
        with self.assertRaises(LedgerBlocked):
            await self.ledger.decide_form(OWNER, **ref, approved_form_hash=form["formHash"], choice="ALLOW_ONCE")
        row = next(iter(self.intents.rows.values()))
        self.assertNotIn("encryptedState", row)
        self.assertIsNone(row["providerReceipt"])

    async def test_uncertain_expired_never_recovers_by_retry(self):
        ref = await self.reserve()
        await self.ledger.consume_initial(OWNER, **ref)
        status = await self.ledger.read_status(OWNER, slot=ref["slot"], now=NOW + timedelta(minutes=5))
        self.assertEqual(status["state"], "manual_reconciliation_required")
        self.assertFalse(status["retryAvailable"])
        self.assertFalse(status["externalWrites"])
        self.assertIsNone(status["providerReceipt"])
        with self.assertRaises(LedgerBlocked):
            await self.ledger.read_status(OTHER, slot=ref["slot"], now=NOW)
        with self.assertRaises(LedgerBlocked):
            await self.reserve()


if __name__ == "__main__":
    unittest.main()
