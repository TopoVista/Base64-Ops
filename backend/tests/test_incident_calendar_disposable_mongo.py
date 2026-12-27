"""Opt-in one-shot real Mongo test; starts its own disposable loopback replica."""

import asyncio
import os
import secrets
import socket
import subprocess
import tempfile
import time
import unittest
from datetime import UTC, datetime, timedelta
from pathlib import Path

from cryptography.fernet import Fernet

from app.services.incident_calendar_review_ledger import CalendarReviewLedger, LedgerBlocked, Owner


@unittest.skipUnless(os.environ.get("BASE64_TEST_MONGOD"), "Requires a local disposable mongod executable")
class DisposableMongoCalendarTest(unittest.TestCase):
    def test_local_replica_owner_scope_and_majority_fence(self):
        from motor.motor_asyncio import AsyncIOMotorClient
        from pymongo import MongoClient
        from pymongo.errors import PyMongoError

        binary = Path(os.environ["BASE64_TEST_MONGOD"]).resolve(strict=True)
        if not binary.is_file() or not os.access(binary, os.X_OK):
            self.fail("Explicit mongod executable unavailable.")
        with socket.socket() as reserved:
            reserved.bind(("127.0.0.1", 0))
            port = reserved.getsockname()[1]
        replica = "base64_fixture_" + secrets.token_hex(6)
        db_name = "base64_calendar_fixture_" + secrets.token_hex(8)
        with tempfile.TemporaryDirectory(prefix="base64-calendar-fixture-") as storage:
            proc = subprocess.Popen(
                [
                    str(binary),
                    "--dbpath",
                    storage,
                    "--bind_ip",
                    "127.0.0.1",
                    "--port",
                    str(port),
                    "--replSet",
                    replica,
                    "--nounixsocket",
                ],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            uri = f"mongodb://127.0.0.1:{port}/?directConnection=true"
            sync = MongoClient(uri, serverSelectionTimeoutMS=500, connectTimeoutMS=500, socketTimeoutMS=2000)
            try:
                deadline = time.monotonic() + 20
                while time.monotonic() < deadline:
                    if proc.poll() is not None:
                        self.fail("Fixture mongod exited.")
                    try:
                        observed = sync.admin.command("serverStatus")
                        if observed.get("pid") != proc.pid:
                            self.fail("Refusing a Mongo process not started by this test.")
                        break
                    except PyMongoError:
                        time.sleep(0.2)
                else:
                    self.fail("Fixture mongod startup timeout.")
                sync.admin.command(
                    "replSetInitiate",
                    {
                        "_id": replica,
                        "members": [{"_id": 0, "host": f"127.0.0.1:{port}"}],
                    },
                )
                deadline = time.monotonic() + 30
                while time.monotonic() < deadline:
                    if sync.admin.command("hello").get("isWritablePrimary"):
                        break
                    time.sleep(0.25)
                else:
                    self.fail("Fixture replica failed to elect its sole primary.")
                if sync.admin.command("hello").get("setName") != replica:
                    self.fail("Unexpected replica identity.")

                async def verify():
                    client = AsyncIOMotorClient(uri, serverSelectionTimeoutMS=2000)
                    try:
                        db = client[db_name]
                        key = Fernet.generate_key()
                        a = CalendarReviewLedger.from_mongo(db, fernet_key=key)
                        b = CalendarReviewLedger.from_mongo(db, fernet_key=key)
                        owner = Owner("synthetic-owner", "synthetic-clerk")
                        other = Owner("synthetic-other", "synthetic-clerk-other")
                        now = datetime.now(UTC).replace(microsecond=0)
                        flow = await a.issue_flow(owner, now=now)
                        with self.assertRaises(LedgerBlocked):
                            await b.consume_flow(other, state=flow.state, now=now)
                        results = await asyncio.gather(
                            a.consume_flow(owner, state=flow.state, now=now),
                            b.consume_flow(owner, state=flow.state, now=now),
                            return_exceptions=True,
                        )
                        self.assertEqual(sum(isinstance(v, LedgerBlocked) for v in results), 1)
                        start = (now + timedelta(days=1)).replace(second=0)
                        plan = dict(
                            incident_id="synthetic-incident",
                            revision="a" * 40,
                            plan_hash="b" * 64,
                            google_subject="synthetic-subject",
                            start=start.isoformat(),
                            end=(start + timedelta(minutes=30)).isoformat(),
                        )
                        review = a.project(owner, **plan)
                        bindings = dict(**plan, approved_review_hash=review["reviewHash"], now=now)
                        results = await asyncio.gather(
                            a.reserve(owner, **bindings),
                            b.reserve(owner, **bindings),
                            return_exceptions=True,
                        )
                        won = [v for v in results if isinstance(v, dict)]
                        self.assertEqual(len(won), 1)
                        self.assertEqual(sum(isinstance(v, LedgerBlocked) for v in results), 1)
                        ref = dict(
                            slot=won[0]["slot"],
                            attempt=won[0]["attemptId"],
                            review_hash=won[0]["reviewHash"],
                            google_subject=plan["google_subject"],
                            now=now,
                        )
                        with self.assertRaises(LedgerBlocked):
                            await b.consume_initial(other, **ref)
                        await a.consume_initial(owner, **ref)
                        with self.assertRaises(LedgerBlocked):
                            await b.consume_initial(owner, **ref)
                        form = await b.store_form(
                            owner,
                            **ref,
                            provider_state="synthetic-opaque",
                            provider_message="synthetic preview",
                            provider_question="Allow?",
                        )
                        with self.assertRaises(LedgerBlocked):
                            await a.decide_form(owner, **ref, approved_form_hash="0" * 64, choice="ALLOW_ONCE")
                        decisions = await asyncio.gather(
                            a.decide_form(owner, **ref, approved_form_hash=form["formHash"], choice="DENY_ONCE"),
                            b.decide_form(owner, **ref, approved_form_hash=form["formHash"], choice="DENY_ONCE"),
                            return_exceptions=True,
                        )
                        self.assertEqual(sum(isinstance(v, dict) for v in decisions), 1)
                        status = await b.read_status(owner, slot=ref["slot"], now=now + timedelta(minutes=5))
                        self.assertEqual(status["state"], "manual_reconciliation_required")
                        self.assertIsNone(status["providerReceipt"])
                        self.assertFalse(status["retryAvailable"])
                        with self.assertRaises(LedgerBlocked):
                            await a.reserve(owner, **bindings)
                        # Collection uses UTC codec despite PyMongo's naive default.
                        row = await b.intents.find_one({"_id": ref["slot"]})
                        self.assertIsNotNone(row["expiresAt"].tzinfo)
                        self.assertNotIn("encryptedState", row)
                    finally:
                        client.close()

                asyncio.run(verify())
            finally:
                sync.close()
                proc.terminate()
                try:
                    proc.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=5)


if __name__ == "__main__":
    unittest.main()
