"""Read-only declaration projection for an already authenticated indexed session.

Only regular committed YAML under the explicit root directories below is within
scope. No caller-provided source, paths, blob IDs, namespace or revision.
"""
from __future__ import annotations

import asyncio
import hashlib
from dataclasses import dataclass
from pathlib import Path

import yaml
from fastapi import HTTPException

from app.services import session_workflow_review as admission
from app.services import workflow_snapshot_service as snapshot
from app.services.kubernetes_declarations import check_path, parse, relations, require
from app.services.redaction_service import RedactionService

ROOTS = ("k8s", "kubernetes", "manifests")
MAX_FILES = 32


@dataclass(frozen=True)
class Context:
    session: tuple
    index: tuple
    checkout: tuple
    path: Path
    repo: str
    sha: str
    branch: str


def _verify(path, sha, branch):
    require(snapshot._identity(path) == (sha, branch))
    require(snapshot._git(path, "rev-parse", "--verify", "HEAD^{commit}", max_bytes=128).strip() == sha.encode("ascii"))


async def _admit(user_id, slug):
    db = admission.get_db()
    query = {"userId": user_id, "slugId": slug}
    fields = dict.fromkeys(admission._SESSION_FIELDS, 1)
    session = await db.sessions.find_one(query, fields)
    require(session and session.get("userId") == user_id and session.get("slugId") == slug)
    require(isinstance(session.get("_id"), str) and session["_id"])
    owner, repo, canonical = admission.normalize_github_repository_url(session["repoUrl"])
    path, _ = await admission.WorkspaceService().read_existing_workspace(user_id, slug, canonical)
    checkout = await asyncio.to_thread(admission._checkout_receipt, path)
    sha, branch = await asyncio.to_thread(snapshot._identity, path)
    require(branch in (session.get("defaultBranch"), session.get("branchName")))
    index_query = dict(userId=user_id, sessionId=session["_id"],
                       repositoryId=str(session.get("repositoryId") or session["repoUrl"]),
                       commitSha=sha, validAt=sha, status="ready", chunkCount={"$gt": 0})
    index_fields = dict.fromkeys(admission._INDEX_FIELDS, 1)
    index = await db.rag_snapshots.find_one(index_query, index_fields)
    require(index and index.get("_id") and type(index.get("chunkCount")) is int and index["chunkCount"] > 0)
    receipt = Context(admission._fields(session, admission._SESSION_FIELDS),
                      admission._fields(index, admission._INDEX_FIELDS), checkout, path,
                      f"{owner}/{repo}", sha, branch)
    current = await db.sessions.find_one(query, fields)
    require(current and admission._fields(current, admission._SESSION_FIELDS) == receipt.session)
    # The session reread can yield to another task. Re-resolve trusted checkout
    # ownership and re-read the exact index after it, before the final Git pin.
    current_path, _ = await admission.WorkspaceService().read_existing_workspace(user_id, slug, canonical)
    require(current_path == path)
    require(await asyncio.to_thread(admission._checkout_receipt, current_path) == receipt.checkout)
    current_index = await db.rag_snapshots.find_one(index_query, index_fields)
    require(current_index and admission._fields(current_index, admission._INDEX_FIELDS) == receipt.index)
    await asyncio.to_thread(_verify, current_path, sha, branch)
    return receipt


def _project(context):
    path, sha, branch = context.path, context.sha, context.branch
    _verify(path, sha, branch)
    root_rows = snapshot._git(path, "ls-tree", "-z", sha, "--", *ROOTS, max_bytes=4096)
    roots = set()
    rows = []
    for row in root_rows.split(b"\0"):
        if not row:
            continue
        meta, name = row.decode("ascii").split("\t")
        mode, kind, oid = meta.split()
        require(
            name in ROOTS and name not in roots and mode == "040000" and kind == "tree" and snapshot.SHA.fullmatch(oid)
        )
        roots.add(name)
    require(roots)
    tree = snapshot._git(path, "ls-tree", "-r", "-z", sha, "--", *sorted(roots), max_bytes=262144)
    seen = set()
    for row in tree.split(b"\0"):
        if not row:
            continue
        meta, name = row.decode("ascii").split("\t")
        mode, kind, oid = meta.split()
        require(name.split("/")[0] in roots and name not in seen)
        seen.add(name)
        # A symlink or submodule within selected roots makes enumeration uncertain.
        require(mode in {"100644", "100755"} and kind == "blob")
        if not name.lower().endswith((".yaml", ".yml")):
            continue
        check_path(name)
        require(snapshot.SHA.fullmatch(oid))
        rows.append((name, oid))
        require(len(rows) <= MAX_FILES)
    require(rows)
    records = []
    files = []
    for name, oid in sorted(rows):
        size = int(snapshot._git(path, "cat-file", "-s", oid, max_bytes=64))
        require(0 < size <= snapshot.MAX_BYTES)
        raw = snapshot._git(path, "cat-file", "blob", oid)
        require(len(raw) == size and hashlib.sha1(f"blob {size}\0".encode() + raw).hexdigest() == oid)
        info, labels = parse(raw, name)
        # Only declaration names, provenance and line spans leave the parser.
        for value in (name, info["name"], info["namespace"]):
            require(RedactionService().redact(value) == value)
        info.update(blobSha=oid, sha256=hashlib.sha256(raw).hexdigest())
        files.append(dict(path=name, blobSha=oid, sha256=info["sha256"]))
        records.append((info, labels))
    matches = relations(records)
    _verify(path, sha, branch)
    return {"selectedFiles": files, "declaredMatchesInSelection": matches}


async def project_indexed_kubernetes(*, user_id: str, slug_id: str,
                                     expected: tuple[str, str, str, str] | None = None) -> dict:
    """Server-only helper; user_id must come from authenticated context."""
    try:
        initial = await _admit(user_id, slug_id)
        if expected is not None:
            session_id = initial.session[admission._SESSION_FIELDS.index("_id")]
            require(expected == (session_id, initial.repo, initial.sha, initial.branch))
        result = await asyncio.to_thread(_project, initial)
        current = await _admit(user_id, slug_id)
        require(current == initial)
        # Git committed tree is immutable; recheck head after asynchronous projection.
        await asyncio.to_thread(_verify, current.path, current.sha, current.branch)
        # Checkout and index checks can yield after the session reread. Check the
        # original binding once more, with no further await before returning.
        latest = await admission.get_db().sessions.find_one(
            {"userId": user_id, "slugId": slug_id}, dict.fromkeys(admission._SESSION_FIELDS, 1)
        )
        require(latest and admission._fields(latest, admission._SESSION_FIELDS) == initial.session)
        return dict(status="declared", runtime="unknown", scope="selected-committed-roots",
                    selectionRoots=list(ROOTS), repository=initial.repo,
                    commit=initial.sha, branch=initial.branch, **result)
    except (ValueError, KeyError, TypeError, OSError, RuntimeError, UnicodeError,
            yaml.YAMLError, HTTPException, RecursionError):
        raise HTTPException(409, "Kubernetes declaration unavailable") from None
