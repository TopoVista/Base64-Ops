"""Local generator probes. Arguments are two existing public Git object directories."""
import contextlib
import hashlib
import io
import json
import subprocess
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import fastapi
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routes import workflow_review as route
from app.services import compose_projection as cp
from app.services import session_workflow_review as review
from app.services import workspace_service as ws


class Rows:
    def __init__(self, row):
        self.row = row

    async def find_one(self, query, projection=None):
        if all(self.row.get(k) == v or (v == {"$gt": 0} and self.row.get(k, 0) > 0) for k, v in query.items()):
            return self.row.copy()


def git(*args, data=None):
    return subprocess.run(["git", *args], cwd=repo, input=data, capture_output=True, check=True).stdout


def setup(name, objects=None):
    global repo
    repo = root / "U" / "S" / name.split("/")[1]
    repo.mkdir(parents=True)
    git("init", "-q", "-b", "main")
    if objects:
        (repo/".git/objects/info/alternates").write_text(str(Path(objects).resolve()/"objects")+"\n")
    url = "https://github.com/" + name
    git("config", "remote.origin.url", url)
    db.sessions = Rows(dict(userId="U", slugId="S", _id="sid", repoUrl=url, repositoryId="rid", defaultBranch="main"))


def select(commit, path):
    git("update-ref", "refs/heads/main", commit)
    db.rag_snapshots = Rows(dict(_id="idx", userId="U", sessionId="sid", repositoryId="rid", commitSha=commit,
                                 validAt=commit, status="ready", chunkCount=1))
    blob = git("rev-parse", commit+":"+path).decode().strip()
    digest = hashlib.sha256(git("cat-file", "blob", blob)).hexdigest()
    return SimpleNamespace(repository=db.sessions.row["repoUrl"][19:],commit=commit,branch="main",
                           path=path,blob=blob,sha256=digest)


def fixture(raw, path="compose.yml", mode="100644", second=False):
    oid = git("hash-object", "-w", "--stdin", data=raw).strip()
    rows = mode.encode()+b" blob "+oid+b"\t"+path.encode()+b"\n"
    if second:
        rows += b"100644 blob "+oid+b"\tdocker-compose.yaml\n"
    tree = git("mktree", data=rows).decode().strip()
    commit = git("-c", "user.name=Fixture", "-c", "user.email=test@example.invalid",
                 "commit-tree", tree, "-m", "synthetic").decode().strip()
    return select(commit, path)


def probe(label, p, status=409, *, slug="S", **updates):
    body=dict(sessionId="sid",repository=p.repository,sha=p.commit,branch="main")
    body.update(updates)
    capture=io.StringIO()
    with contextlib.redirect_stderr(capture), contextlib.redirect_stdout(capture):
        r=client.post(f"/api/session/{slug}/code/infrastructure",json=body)
    assert r.status_code==status, (label,r.status_code)
    assert "CANARY" not in r.text+capture.getvalue()
    assert "Traceback" not in capture.getvalue()
    if status==200:
        assert r.headers["cache-control"]=="no-store"
        data=r.json()
        assert data["accountId"]=="local" and data["sessionId"]=="sid" and data["sessionOwnerId"]=="U"
        assert data["slugId"]==slug and data["headSha"]==p.commit and data["repository"]==p.repository
        assert data["branch"]=="main" and data["runtime"]=="unknown"
        assert "content" not in r.text and "environment" not in r.text
    elif status==409:
        assert r.json()=={"detail":"Infrastructure declaration unavailable"}
    print("PASS",label,status)
    return r.json()


def late_admission():
    """Mutate only after the previous final origin and index checks, with Git HEAD unchanged."""
    app.dependency_overrides[route.get_current_user] = lambda: user
    setup("Examples/Atlas")
    failures = []
    for mode in ("index", "origin"):
        for path in ("compose.yml", "other.yml"):
            pin = fixture(b"services: {demo: {image: sample}}", path=path)
            git("config", "remote.origin.url", "https://github.com/Examples/Atlas")
            body = dict(sessionId="sid", repository=pin.repository, branch="main", sha=pin.commit)
            original = db.sessions.find_one
            count = 0

            async def swap(*args, mode=mode, original=original, **kwargs):
                nonlocal count
                count += 1
                if count == 6:
                    if mode == "index":
                        db.rag_snapshots.row["status"] = "stale"
                    else:
                        git("config", "remote.origin.url", "https://github.com/Examples/Elsewhere")
                return await original(*args, **kwargs)

            def request(body=body):
                return client.post("/api/session/S/code/infrastructure", json=body)

            control = request()
            assert control.status_code == 200
            files = control.json()["files"]
            assert len(files) == int(path == "compose.yml")
            if files:
                assert files[0]["status"] == "declared"
            with patch.object(db.sessions, "find_one", swap):
                first = request()
            assert count == 6 and git("rev-parse", "HEAD").decode().strip() == pin.commit
            retry = request()
            print(mode, path, "control", control.status_code, "lookup", count,
                  "first", first.status_code, "retry", retry.status_code, "files", len(first.json().get("files", [])))
            if any(r.status_code != 409 or r.json() != {"detail": "Infrastructure declaration unavailable"}
                   for r in (first, retry)):
                failures.append((mode, path))
    assert not failures, failures
    print("PASS all four late mutations refused immediately and on retry")


def main():
    print("FastAPI",fastapi.__version__)
    assert fastapi.__version__=="0.124.0"
    for name, objects, commit, digest, lines, edges in [
        ("TopoVista/Base64-Ops",sys.argv[1],"ebd688c4cee6ef09e8111b9e30edc00f7b722f95",
         "669c93e715bb74d713d7494c414e1eb3a2ebf0d4bd9e452bb0a13a93ff9d2861",
         {"api":2,"client":15,"mongo":25},[("mongo","api",13,"implicit"),("api","client",23,"implicit")]),
        ("TopoVista/nano-pass-compiler",sys.argv[2],"76907a95588c090bc1ca16b3e885078e8ddabb39",
         "888ccc3902b441b78445e796e441732bfbc600d7a5909487a3b7469f2d833ae8",
         {"compiler":2,"web":18},[("compiler","web",27,"service_healthy")])]:
        setup(name,objects)
        p=select(commit,"docker-compose.yml")
        assert p.sha256==digest
        if not app.dependency_overrides:
            probe("anonymous",p,401)
            app.dependency_overrides[route.get_current_user]=lambda:user
        head=probe(name+" head",p,200,sha=None,branch=None)
        response=probe(name,p,200)
        assert head=={k:v for k,v in response.items() if k!="files"}
        graph,=response["files"]
        assert graph["sha256"]==digest and graph["blobSha"]==p.blob and graph["path"]==p.path
        assert {s["name"]:s["line"] for s in graph["services"]}==lines
        assert [(e["prerequisite"],e["consumer"],e["line"],e["condition"]) for e in graph["dependencies"]]==edges
        print(json.dumps({"status":200,"cache-control":"no-store","head":head,"body":response},sort_keys=True))
    setup("OtherOrg/Widget")
    raw=b"""services:
  'db': {image: x}
  api:
    environment: {X: CANARY1}
    env_file: CANARY2
    command: CANARY3
    depends_on:
      - db # CANARY4
  ui:
    depends_on: [db]
""".replace(b"\n",b"\r\n")
    for path in sorted(cp.NAMES):
        p=fixture(raw,path)
        r=probe(path,p,200)
        assert [e["line"] for e in r["files"][0]["dependencies"]]==[8,10]
    (repo/p.path).write_text("CANARY5")
    assert probe("dirty",p,200)==r
    with patch.dict(user,_id="other"):
        probe("foreign owner",p)
    for k,v in dict(slug="X",sessionId="replacement",repository="OtherOrg/Wrong",sha="1"*40,branch="wrong").items():
        probe(k,p,**{k:v})
    for key in ("path","blob","sha256","owner","source"):
        probe("reject "+key,p,422,**{key:"CANARY7" if key=="source" else "../compose.yml"})
    for k,v in dict(userId="x",sessionId="x",repositoryId="x",commitSha="x",validAt="x",
                    chunkCount=0,status="pending").items():
        with patch.dict(db.rag_snapshots.row,{k:v}):
            probe("index "+k,p)
    with patch.object(db.rag_snapshots,"row",{}):
        probe("missing index",p)
    git("config","remote.origin.url","https://github.com/OtherOrg/Wrong")
    probe("wrong origin",p)
    git("config","remote.origin.url","https://github.com/OtherOrg/Widget")
    other=fixture(raw+b"# changed")
    p=select(p.commit,p.path)
    original=cp.snapshot._git
    git("update-ref","refs/heads/other",p.commit)
    for case in ("corrupt","branch","HEAD","index","session","final split"):
        count=0
        def change(*args, case=case, **kw):
            nonlocal count
            value=original(*args,**kw)
            if args[1]=="rev-parse":
                count+=1
                if count==2 and case=="final split":
                    git("update-ref","refs/heads/main",other.commit)
            if args[1:3]==("cat-file","blob"):
                if case=="corrupt":
                    return b"x"+value[1:]
                if case=="branch":
                    git("symbolic-ref","HEAD","refs/heads/other")
                if case=="HEAD":
                    git("update-ref","refs/heads/main",other.commit)
                if case=="index":
                    db.rag_snapshots.row["status"]="pending"
                if case=="session":
                    db.sessions.row["_id"]="replacement"
            return value
        with patch.object(cp.snapshot,"_git",change):
            probe("race "+case,p)
        if case=="final split":
            assert count>=3
        git("symbolic-ref","HEAD","refs/heads/main")
        db.sessions.row["_id"]="sid"
        p=select(p.commit,p.path)
    for case in ("session","checkout","index"):
        calls=0
        lookup=ws.WorkspaceService.read_existing_workspace
        async def last(*args, case=case, lookup=lookup):
            nonlocal calls
            result=await lookup(*args)
            calls+=1
            if calls==4:
                if case=="session":
                    db.sessions.row["_id"]="replacement"
                if case=="checkout":
                    return root,"different"
                if case=="index":
                    db.rag_snapshots.row["status"]="pending"
            return result
        with patch.object(ws.WorkspaceService,"read_existing_workspace",last):
            probe("final workspace "+case,p)
        assert calls==4
        db.sessions.row["_id"]="sid"
        p=select(p.commit,p.path)
    assert len(probe("multiple",fixture(raw,second=True),200)["files"])==2
    assert not probe("lookalike + untracked",fixture(raw,"compose-test.yml"),200)["files"]
    fixture(raw)
    sub=git("rev-parse","HEAD^{tree}").strip()
    tree=git("mktree",data=b"040000 tree "+sub+b"\tnested\n").decode().strip()
    commit=git("-c","user.name=Fixture","-c","user.email=test@example.invalid",
               "commit-tree",tree,"-m","nested").decode().strip()
    nested=select(commit,"nested/compose.yml")
    assert not probe("nested tree",nested,200)["files"]
    for label,data in {
        "symlink":b"elsewhere","duplicate":b"services: {a: {image: x}, a: {image: y}}",
        "alias":b"services: {a: &a {image: x}, b: *a}",
        "merge":b"services: {a: {<<: {image: x}}}",
        "include":b"include: [other]\nservices: {a: {image: x}}",
        "multi":b"services: {}\n---\nservices: {}",
        "malformed":b"services: [CANARY6","oversize":b"x"*65537,
        "cycle":b"services: {a: {depends_on: [a]}}",
    }.items():
        result=probe(label,fixture(data,mode="120000" if label=="symlink" else "100644"),200)
        assert result["files"]==[{"path":"compose.yml","status":"unsupported"}]


app=FastAPI()
app.include_router(route.router,prefix="/api/session")
user=dict(_id="U",clerkId="local")
db=SimpleNamespace()
with tempfile.TemporaryDirectory() as tmp, TestClient(app) as client:
    root=Path(tmp)
    with patch.object(review,"get_db",lambda:db), patch.object(cp.snapshot,"get_db",lambda:db), \
            patch.object(ws,"get_settings",lambda:SimpleNamespace(workspace_root=root)):
        if sys.argv[1:] == ["--late-only"]:
            late_admission()
        else:
            main()
            late_admission()
