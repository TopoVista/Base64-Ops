"""Real Mongo fixture guard. No configured URI, credential, or external server."""

from __future__ import annotations

import os
import re
from typing import Any

from motor.motor_asyncio import AsyncIOMotorClient

from app.intelligence.lexical_generation.models import GenerationScope, LexicalChunk

FIXTURE_SENTINEL = "isolated-lexgen-replica-v1"
FIXTURE_URI = "mongodb://127.0.0.1:27027/?replicaSet=base64lexgen&directConnection=true"
SCOPE = GenerationScope("fixture-owner", "fixture-session", "fixture-repository", "main")
REVISION = "a" * 40
CHUNKS = (
    LexicalChunk("src/fixture_a.py", "answer = 42", 1, 1),
    LexicalChunk("src/fixture_b.py", "print(answer)", 2, 2),
)


def fixture_enabled() -> bool:
    return os.environ.get("GITHUB_ACTIONS") == "true" and os.environ.get("BASE64_LEXGEN_FIXTURE") == FIXTURE_SENTINEL


async def fixture_database(name: str) -> tuple[Any, Any]:
    # Hard-coded loopback and isolated replica set; never consume MONGO_URI.
    if not fixture_enabled() or not re.fullmatch(r"lexgen_ci_[0-9a-f]{32}", name):
        raise RuntimeError("Refusing non-disposable Mongo fixture")
    client = AsyncIOMotorClient(
        FIXTURE_URI,
        serverSelectionTimeoutMS=5_000,
        connectTimeoutMS=3_000,
        socketTimeoutMS=5_000,
    )
    try:
        hello = await client.admin.command("hello")
        if (
            hello.get("setName") != "base64lexgen"
            or hello.get("hosts") != ["localhost:27017"]
            or hello.get("isWritablePrimary") is not True
        ):
            raise RuntimeError("Mongo fixture topology is not the expected disposable singleton")
        return client, client[name]
    except BaseException:
        client.close()
        raise
