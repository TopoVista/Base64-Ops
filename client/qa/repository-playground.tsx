import {createRoot} from "react-dom/client";
import {useState} from "react";
import {RepositoryWorkflowPlayground,type RepositoryWorkflowTransport} from "../src/pages/session/repository-workflow-playground-view";
import {digest} from "../src/pages/workflow-studio/source-graph";
import type {SessionRecord} from "../src/types/session.type";
import "../src/index.css";
import "../src/flight-shell.css";
const samples={
 a:"name: A\non: [workflow_dispatch]\npermissions:\n  contents: read\njobs:\n  lint:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm ci --ignore-scripts\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo test fixture\n  build:\n    needs: [test]\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo build fixture\n",
 b:"name: B\non: [push]\njobs:\n  audit:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo audit fixture\n  report:\n    needs: [audit]\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo report fixture\n",
};
const make=(kind:"a"|"b"):SessionRecord=>({_id:kind,userId:"synthetic",slugId:kind,title:kind,boxId:null,repoUrl:`https://github.com/example/repo-${kind}`,repoName:`repo-${kind}`,defaultBranch:"main",branchName:"main",status:"active",createdAt:"2026-12-31",updatedAt:"2026-12-31"});
const deferred=new Map<string,()=>void>();
Object.defineProperty(window,"releaseWorkflowFixture",{value:(id:string)=>{const run=deferred.get(id);if(run){deferred.delete(id);run();}}});
const path=".github/workflows/ci.yml";
const transport:RepositoryWorkflowTransport={
 inventory:async id=>({repository:`example/repo-${id}`,headSha:id.repeat(40),branch:"main",workflows:[{path,blobSha:id.repeat(40)}],truncated:false}),
 snapshot:async(id,inventory,entry)=>{
  if(id==="a")await new Promise<void>(resolve=>deferred.set(id,resolve));
  const content=samples[id as "a"|"b"];
  return {repository:inventory.repository,headSha:inventory.headSha,branch:inventory.branch,path:entry.path,blobSha:entry.blobSha,content,sha256:await digest(content)};
 }
};
function Fixture(){const[id,setId]=useState<"a"|"b">("a");return <><p>Synthetic local fixture; no provider access.</p><button onClick={()=>setId("a")}>Repository A</button> <button onClick={()=>setId("b")}>Repository B</button><RepositoryWorkflowPlayground key={id} session={make(id)} transport={transport}/></>}
createRoot(document.getElementById("root")!).render(<Fixture/>);
