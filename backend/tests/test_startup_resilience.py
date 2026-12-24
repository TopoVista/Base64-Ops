import asyncio

import pytest

from app import main


async def test_mongo_recovery_reinstalls_indexes_before_reporting_success(monkeypatch) -> None:
    events: list[str] = []
    state = {"connected": False, "attempts": 0}

    async def no_sleep(seconds: int) -> None:
        events.append(f"sleep:{seconds}")
        if state["connected"]:
            raise asyncio.CancelledError()

    async def reconnect() -> None:
        events.append("connect")

    async def ensure_indexes() -> None:
        events.append("indexes")
        state["attempts"] += 1
        if state["attempts"] == 1:
            raise RuntimeError("synthetic index failure")
        state["connected"] = True

    async def close() -> None:
        events.append("close")
        state["connected"] = False

    interval = max(5, main.get_settings().mongo_reconnect_interval_seconds)
    monkeypatch.setattr(main, "mongo_is_connected", lambda: state["connected"])
    monkeypatch.setattr(main.asyncio, "sleep", no_sleep)
    monkeypatch.setattr(main, "connect_mongo", reconnect)
    monkeypatch.setattr(main, "_ensure_database_indexes", ensure_indexes)
    monkeypatch.setattr(main, "close_mongo", close)

    with pytest.raises(asyncio.CancelledError):
        await main._maintain_mongo_connection()

    assert events == [
        f"sleep:{interval}",
        "connect",
        "indexes",
        "close",
        f"sleep:{min(300, interval * 2)}",
        "connect",
        "indexes",
        f"sleep:{interval}",
    ]
