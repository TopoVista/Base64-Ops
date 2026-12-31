"""Pure lexical-generation identity and bounded corpus rules."""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import datetime
from typing import Literal
from uuid import UUID

MAX_GENERATIONS = 4
MAX_CHUNKS = 2_000
MAX_CORPUS_BYTES = 4 * 1024 * 1024
MAX_CHUNK_BYTES = 16 * 1024
State = Literal["reserved", "staging", "ready", "empty"]


class GenerationConflict(RuntimeError):
    """The operation cannot safely be started or transitioned."""


class GenerationIntegrityError(RuntimeError):
    """A complete generation cannot be proven."""


@dataclass(frozen=True, slots=True)
class GenerationScope:
    # All values must be obtained from an already-authorized, server-owned session.
    user_id: str
    session_id: str
    repository_id: str
    branch: str

    def __post_init__(self) -> None:
        for value in (self.user_id, self.session_id, self.repository_id, self.branch):
            if not isinstance(value, str) or not value or len(value) > 256 or any(ord(c) < 32 for c in value):
                raise ValueError("Invalid generation scope")

    def fields(self) -> dict[str, str]:
        return {
            "userId": self.user_id,
            "sessionId": self.session_id,
            "repositoryId": self.repository_id,
            "branch": self.branch,
            "mode": "lexical",
        }


def validate_request_id(value: str) -> None:
    try:
        parsed = UUID(value)
    except (ValueError, TypeError, AttributeError) as exc:
        raise ValueError("Expected a canonical UUID4 request ID") from exc
    if parsed.version != 4 or str(parsed) != value:
        raise ValueError("Expected a canonical UUID4 request ID")


def validate_revision(value: str) -> None:
    if not isinstance(value, str) or not re.fullmatch(r"(?:[0-9a-f]{40}|[0-9a-f]{64})", value):
        raise ValueError("Expected a full lowercase immutable revision")


@dataclass(frozen=True, slots=True)
class LexicalChunk:
    source: str
    text: str
    line_start: int
    line_end: int

    def __post_init__(self) -> None:
        if (
            not isinstance(self.source, str)
            or not self.source
            or len(self.source) > 512
            or "\\" in self.source
            or ":" in self.source
            or any(part in {"", ".", ".."} for part in self.source.split("/"))
            or any(ord(c) < 32 for c in self.source)
        ):
            raise ValueError("Expected a bounded repository-relative source label")
        if not isinstance(self.text, str) or len(self.text.encode("utf-8")) > MAX_CHUNK_BYTES:
            raise ValueError("Chunk exceeds UTF-8 byte limit")
        if (
            type(self.line_start) is not int
            or type(self.line_end) is not int
            or not 1 <= self.line_start <= self.line_end <= 10_000_000
        ):
            raise ValueError("Invalid source line range")

    def fields(self) -> dict[str, str | int]:
        return {
            "source": self.source,
            "text": self.text,
            "lineStart": self.line_start,
            "lineEnd": self.line_end,
        }


@dataclass(frozen=True, slots=True)
class CorpusProof:
    chunk_count: int
    byte_count: int
    digest: str

    def __post_init__(self) -> None:
        if (
            type(self.chunk_count) is not int
            or not 0 <= self.chunk_count <= MAX_CHUNKS
            or type(self.byte_count) is not int
            or not 0 <= self.byte_count <= MAX_CORPUS_BYTES
            or not isinstance(self.digest, str)
            or not re.fullmatch(r"[0-9a-f]{64}", self.digest)
        ):
            raise ValueError("Invalid bounded corpus proof")


def corpus_proof(chunks: Sequence[LexicalChunk]) -> CorpusProof:
    """Hash exact ordered canonical chunk content, including source and line range."""
    if len(chunks) > MAX_CHUNKS:
        raise ValueError("Generation chunk cap exceeded")
    digest = hashlib.sha256()
    size = 0
    for ordinal, chunk in enumerate(chunks):
        if not isinstance(chunk, LexicalChunk):
            raise ValueError("Expected validated lexical chunk")
        encoded = json.dumps(
            {"ordinal": ordinal, **chunk.fields()},
            ensure_ascii=False,
            separators=(",", ":"),
            sort_keys=True,
        ).encode("utf-8")
        size += len(encoded) + 1
        if size > MAX_CORPUS_BYTES:
            raise ValueError("Generation corpus byte cap exceeded")
        digest.update(encoded + b"\n")
    return CorpusProof(len(chunks), size, digest.hexdigest())


@dataclass(frozen=True, slots=True)
class GenerationReceipt:
    request_id: str
    generation_id: str
    state: State
    created_at: datetime
    updated_at: datetime
    revision: str | None = None
    proof: CorpusProof | None = None
    truncated: bool | None = None


@dataclass(frozen=True, slots=True)
class WriterPermit:
    scope: GenerationScope
    request_id: str
    generation_id: str
    token: str = field(repr=False)
    requested_revision: str | None = None


@dataclass(frozen=True, slots=True)
class Reservation:
    receipt: GenerationReceipt
    permit: WriterPermit | None = field(repr=False)
