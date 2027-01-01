"""Server only. Authenticated principal supplied by the caller, never a request field."""
import asyncio
import hashlib
import logging
import re
from pathlib import Path

import yaml
from fastapi import HTTPException
from pymongo.errors import PyMongoError
from yaml.nodes import MappingNode, ScalarNode, SequenceNode

from app.db.mongo import MongoUnavailableError
from app.services import workflow_snapshot_service as snapshot
from app.services.redaction_service import RedactionService
from app.services.session_workflow_review import indexed_checkout

logger = logging.getLogger(__name__)

NAMES = frozenset({"compose.yaml", "compose.yml", "docker-compose.yaml", "docker-compose.yml"})
FIELDS = frozenset("""image build ports volumes environment env_file depends_on command restart
container_name networks healthcheck expose read_only tmpfs mem_limit pids_limit security_opt
working_dir entrypoint stdin_open tty platform""".split())


class _Refusal(ValueError):
    """Expected declaration or identity mismatch."""


def _require(ok):
    if not ok:
        raise _Refusal()


def _pairs(node):
    _require(isinstance(node, MappingNode))
    result = {}
    for key, value in node.value:
        _require(isinstance(key, ScalarNode) and key.value not in result and key.value != "<<")
        result[key.value] = (key, value)
    return result


def _label(node):
    _require(isinstance(node, ScalarNode) and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,62}", node.value))
    _require(RedactionService().redact(node.value) == node.value)
    return node.value


def _declare(raw: bytes) -> dict:
    text = raw.decode("utf-8")
    _require(not re.search(r"[\x00\ufeff\x85\u2028\u2029]|\r(?!\n)", text))
    for event in yaml.parse(text, Loader=yaml.BaseLoader):
        _require(not getattr(event, "anchor", None) and not getattr(event, "tag", None))
    root = yaml.compose(text, Loader=yaml.BaseLoader)
    for node in _walk(root):
        if isinstance(node, MappingNode):
            _pairs(node)
    top = _pairs(root)
    _require(top.keys() <= {"services", "version", "volumes", "networks", "configs", "secrets"})
    jobs = _pairs(top["services"][1])
    _require(0 < len(jobs) <= 100)
    services, edges, pending = [], [], {}
    for key, body in jobs.values():
        name = _label(key)
        fields = _pairs(body)
        _require(fields and fields.keys() <= FIELDS)
        services.append(dict(name=name, line=key.start_mark.line + 1, dependsOn="depends_on" in fields))
        pending[name] = set()
        if "depends_on" not in fields:
            continue
        deps = fields["depends_on"][1]
        entries = ([(item, None) for item in deps.value] if isinstance(deps, SequenceNode)
                   else list(_pairs(deps).values()))
        _require(entries)
        for item, options in entries:
            target = _label(item)
            _require(target in jobs and target not in pending[name])
            pending[name].add(target)
            condition = "implicit"
            if options is not None:
                opts = _pairs(options)
                _require(opts.keys() == {"condition"})
                condition = opts["condition"][1].value
                _require(condition in ("service_started", "service_healthy", "service_completed_successfully"))
            edges.append(dict(prerequisite=target, consumer=name, condition=condition, line=item.start_mark.line + 1))
    while pending:
        ready = [k for k, deps in pending.items() if not deps.intersection(pending)]
        _require(ready)
        for k in ready:
            del pending[k]
    return dict(status="declared", runtime="unknown", services=services, dependencies=edges)


def _walk(node):
    yield node
    if isinstance(node, MappingNode):
        for _, value in node.value:
            yield from _walk(value)
    elif isinstance(node, SequenceNode):
        for value in node.value:
            yield from _walk(value)


def _verify(path: Path, sha: str, branch: str):
    _require(snapshot._identity(path) == (sha, branch))
    head = snapshot._git(path, "rev-parse", "--verify", "HEAD^{commit}", max_bytes=128)
    _require(head.strip() == sha.encode("ascii"))


def _discover(path: Path, sha: str, branch: str):
    _require(snapshot._identity(path) == (sha, branch))
    rows = snapshot._git(path, "ls-tree", "-z", sha, "--", *sorted(NAMES), max_bytes=2048)
    files = []
    for row in rows.split(b"\0"):
        if not row:
            continue
        meta, name = row.decode("ascii").split("\t")
        mode, kind, oid = meta.split()
        _require(name in NAMES and snapshot.SHA.fullmatch(oid))
        _require(all(f["path"] != name for f in files))
        if mode not in ("100644", "100755") or kind != "blob":
            files.append(dict(path=name, status="unsupported"))
            continue
        size = int(snapshot._git(path, "cat-file", "-s", oid, max_bytes=64))
        if not 0 < size <= snapshot.MAX_BYTES:
            files.append(dict(path=name, status="unsupported"))
            continue
        raw = snapshot._git(path, "cat-file", "blob", oid)
        _require(len(raw) == size and hashlib.sha1(f"blob {size}\0".encode() + raw).hexdigest() == oid)
        try:
            graph = _declare(raw)
        except (ValueError, KeyError, yaml.YAMLError, RecursionError):
            files.append(dict(path=name, status="unsupported"))
            continue
        files.append(dict(path=name, blobSha=oid, sha256=hashlib.sha256(raw).hexdigest(), **graph))
    return files


async def infrastructure(
    user_id: str, slug: str, session_id: str, repository: str, sha: str | None, branch: str | None,
):
    try:
        discover = sha is None and branch is None
        if discover:
            root, repo, branches = await snapshot._owned_workspace(user_id, slug)
            sha, branch = await asyncio.to_thread(snapshot._identity, root)
            _require(repo == repository and branch in branches)
        _require(sha and branch and snapshot.SHA.fullmatch(sha))
        async with indexed_checkout(user_id, slug, sha) as admitted:
            session, _, _, _, path, canonical = admitted
            _require(session["_id"] == session_id and canonical == repository)
            _require(branch in (session.get("defaultBranch"), session.get("branchName")))
            if discover:
                _require(root == path)
            else:
                files = await asyncio.to_thread(_discover, path, sha, branch)
        receipt = dict(sessionOwnerId=user_id, slugId=slug, sessionId=session_id, repository=canonical,
                       headSha=sha, branch=branch, runtime="unknown")
        if not discover:
            # Re-admit even empty inventories. Immutable tree/blob IDs bind the files to this commit.
            async with indexed_checkout(user_id, slug, sha) as current:
                _require(current[1:] == admitted[1:])
            receipt["files"] = files
        await asyncio.to_thread(_verify, path, sha, branch)
        return receipt
    except _Refusal:
        pass
    except HTTPException as exc:
        if exc.status_code >= 500:
            logger.warning("Compose projection failed (snapshot)")
    except (MongoUnavailableError, PyMongoError):
        logger.warning("Compose projection failed (database)")
    except Exception:
        # Never pass exception details, identifiers or source text to diagnostics.
        logger.warning("Compose projection failed (unexpected)")
    raise HTTPException(409, "Infrastructure declaration unavailable", headers={"Cache-Control": "no-store"}) from None
