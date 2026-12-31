import asyncio
from dataclasses import asdict, replace
from datetime import UTC, datetime
from typing import cast
from uuid import uuid4

import pytest

from app.intelligence.lexical_generation.models import (
    CorpusProof,
    GenerationReceipt,
    GenerationScope,
    LexicalChunk,
    corpus_proof,
)
from app.intelligence.lexical_generation.read_projection import (
    MAX_DISPLAY_SOURCES,
    project_generation,
)

SCOPE = GenerationScope("fixture-owner", "fixture-session", "fixture-repo", "main")
REQUEST = str(uuid4())
GENERATION = str(uuid4())
REVISION = "a" * 40
NOW = datetime.now(UTC)
CHUNKS = (LexicalChunk("src/main.py", "private text should never leave", 1, 2),
          LexicalChunk("private/roadmap.py", "another private text", 4, 5),
          LexicalChunk("src/main.py", "last private text", 8, 8))


def receipt(chunks=CHUNKS, **kwargs):
    item = GenerationReceipt(REQUEST, GENERATION, "ready" if chunks else "empty", NOW, NOW, REVISION,
                             corpus_proof(chunks), False)
    return replace(item, **kwargs)


class Reader:
    def __init__(self, records, chunks=CHUNKS):
        self.records = list(records)
        self.chunks = chunks
        self.calls = []

    async def get_receipt(self, scope, request_id):
        self.calls.append(("receipt", scope, request_id))
        item = self.records.pop(0)
        if isinstance(item, Exception):
            raise item
        return item

    async def read_complete(self, scope, request_id):
        self.calls.append(("complete", scope, request_id))
        if isinstance(self.chunks, Exception):
            raise self.chunks
        return self.chunks


def project(reader, **kwargs):
    return asyncio.run(project_generation(reader, SCOPE, REQUEST, REVISION, **kwargs))


def test_exact_scope_and_generation_with_metadata_only_manifest():
    recorded = receipt()
    reader = Reader([recorded, recorded])
    view = project(reader, approved_source_names=frozenset({"src/main.py"}))
    assert view.status == "verified"
    assert view.recorded_receipt.recorded_state == "ready"
    manifest = view.verified_manifest
    assert manifest.stored_revision == REVISION and manifest.generation_id == GENERATION
    assert manifest.chunk_count == 3 and manifest.distinct_sources_in_generation == 2
    assert manifest.canonical_corpus_bytes == corpus_proof(CHUNKS).byte_count
    assert manifest.corpus_digest == corpus_proof(CHUNKS).digest
    assert manifest.coverage == "no_truncation_recorded"
    assert [source.display_name for source in manifest.sources] == [None, "src/main.py"]
    assert [source.chunk_count for source in manifest.sources] == [1, 2]
    payload = str(asdict(view))
    for hidden in ("private/roadmap.py", "private text", SCOPE.user_id, SCOPE.session_id, SCOPE.repository_id):
        assert hidden not in payload
    assert reader.calls == [("receipt", SCOPE, REQUEST), ("complete", SCOPE, REQUEST), ("receipt", SCOPE, REQUEST)]
    assert view == project(Reader([recorded, recorded]), approved_source_names=frozenset({"src/main.py"}))


@pytest.mark.parametrize("truncated", [False, True])
def test_verified_empty_is_exact_zero_only_with_matching_receipt_and_proof(truncated):
    item = receipt((), truncated=truncated)
    view = project(Reader([item, item], ()))
    assert view.status == "verified_empty_generation"
    assert view.verified_manifest.chunk_count == 0
    assert view.verified_manifest.distinct_sources_in_generation == 0
    assert view.verified_manifest.coverage == ("truncated" if truncated else "no_truncation_recorded")
    assert view.verified_manifest.sources == ()


@pytest.mark.parametrize("state", ["reserved", "staging"])
def test_partial_receipt_has_no_counts_and_no_complete_read(state):
    item = receipt(state=state, proof=None, truncated=None)
    reader = Reader([item])
    view = project(reader)
    assert view.status == "not_complete" and view.verified_manifest is None
    assert view.recorded_receipt.recorded_state == state
    assert reader.calls == [("receipt", SCOPE, REQUEST)]


def test_missing_and_revision_mismatch_do_not_read_corpus():
    missing = Reader([None])
    assert project(missing).status == "not_found"
    mismatch = Reader([receipt(revision="b"*40)])
    view = project(mismatch)
    assert view.status == "revision_mismatch" and view.verified_manifest is None
    assert len(missing.calls) == len(mismatch.calls) == 1


@pytest.mark.parametrize("chunks", [None, (), RuntimeError("private transport error"),
                                    (LexicalChunk("src/main.py", "changed bytes", 1, 2),)])
def test_missing_corrupt_or_interrupted_chunks_never_render_empty(chunks):
    item = receipt()
    view = project(Reader([item], chunks))
    assert view.status == "unavailable" and view.verified_manifest is None
    assert view.recorded_receipt.recorded_state == "ready"
    assert "private transport error" not in str(asdict(view))


@pytest.mark.parametrize("after", [None, receipt(generation_id=str(uuid4())), receipt(revision="b"*40),
                                  receipt(truncated=True), RuntimeError("private transport error")])
def test_stale_or_changed_receipt_withholds_current_manifest(after):
    item = receipt()
    view = project(Reader([item, after]))
    assert view.status == "unavailable" and view.verified_manifest is None
    assert view.recorded_receipt.recorded_revision == REVISION


@pytest.mark.parametrize("record", [receipt(request_id=str(uuid4())), receipt(generation_id="invalid"),
                                     receipt(state="empty"), receipt(proof=None), receipt(truncated=None),
                                     RuntimeError("private token")])
def test_corrupt_or_failed_receipt_has_no_verified_or_recorded_metadata(record):
    view = project(Reader([record]))
    assert view.status == "unavailable" and view.verified_manifest is None and view.recorded_receipt is None
    assert "private token" not in str(asdict(view))


def test_empty_receipt_with_corrupt_digest_does_not_render_zero():
    item = receipt((), proof=CorpusProof(0, 0, "0"*64))
    assert project(Reader([item], ())).status == "unavailable"


def test_bounded_source_summaries_and_default_path_withholding():
    chunks = tuple(LexicalChunk(f"src/file-{n:03}.py", "fixture", 1, 1) for n in range(MAX_DISPLAY_SOURCES+2))
    item = receipt(chunks)
    view = project(Reader([item, item], chunks))
    assert view.verified_manifest.distinct_sources_in_generation == MAX_DISPLAY_SOURCES+2
    assert view.verified_manifest.omitted_source_summaries == 2
    assert len(view.verified_manifest.sources) == MAX_DISPLAY_SOURCES
    assert all(source.display_name is None for source in view.verified_manifest.sources)
    assert "src/file-" not in str(asdict(view))


def test_even_approved_confidential_or_unsafe_names_are_withheld():
    chunks = (LexicalChunk(".env", "fixture", 1, 1), LexicalChunk("tokens/secret.py", "fixture", 1, 1),
              LexicalChunk("source/with space.py", "fixture", 1, 1))
    item = receipt(chunks)
    view = project(Reader([item, item], chunks), approved_source_names=frozenset(c.source for c in chunks))
    assert all(source.display_name is None for source in view.verified_manifest.sources)


def test_invalid_request_scope_or_revision_does_not_call_store():
    reader = Reader([])
    with pytest.raises(ValueError):
        asyncio.run(project_generation(reader, SCOPE, REQUEST, "short"))
    with pytest.raises(ValueError):
        asyncio.run(project_generation(reader, SCOPE, "invalid", REVISION))
    with pytest.raises(ValueError):
        asyncio.run(project_generation(reader, cast(GenerationScope, None), REQUEST, REVISION))
    assert reader.calls == []
