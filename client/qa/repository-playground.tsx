import {createRoot} from "react-dom/client";
import {useState} from "react";
import {RepositoryWorkflowPlayground,type RepositoryWorkflowTransport} from "../src/pages/session/repository-workflow-playground-view";
import type {ScenarioTransport} from "../src/pages/session/workflow-scenario-panel";
import publicFixture from "./repository-playground-public.json";
import nodeFixture from "./repository-playground-node.json";
import {digest} from "../src/pages/workflow-studio/source-graph";
import type {SessionRecord} from "../src/types/session.type";
import "../src/index.css";
import "../src/flight-shell.css";
const samples={
 a:"name: A\non: [workflow_dispatch]\npermissions:\n  contents: read\njobs:\n  lint:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm ci --ignore-scripts\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo test fixture\n  build:\n    needs: [test]\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo build fixture\n",
 b:"name: B\non: [push]\njobs:\n  audit:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo audit fixture\n  report:\n    needs: [audit]\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo report fixture\n",
};
const make=(kind:"a"|"b"|"c"|"d"):SessionRecord=>({_id:kind,userId:"synthetic",slugId:kind,title:kind,boxId:null,repoUrl:kind==="c"?"https://github.com/TopoVista/Base64-Ops":`https://github.com/example/repo-${kind}`,repoName:`repo-${kind}`,defaultBranch:"main",branchName:kind==="c"?publicFixture.branch:"main",indexStatus:"ready",indexedAt:"fixture-current",status:"active",createdAt:"2026-12-31",updatedAt:"2026-12-31"});
const deferred=new Map<string,()=>void>();
let scenarioRelease:(()=>void)|undefined;
Object.defineProperty(window,"releaseScenarioFixture",{value:()=>{scenarioRelease?.();scenarioRelease=undefined}});
Object.defineProperty(window,"releaseWorkflowFixture",{value:(id:string)=>{const run=deferred.get(id);if(run){deferred.delete(id);run();}}});
const path=".github/workflows/ci.yml";
const transport:RepositoryWorkflowTransport={
 inventory:async scope=>{const id=scope.slugId;const fixed=id==="c"?publicFixture:id==="d"?nodeFixture:null;return {accountId:scope.accountId,sessionOwnerId:scope.sessionOwnerId,slugId:id,repository:fixed?.repository??`example/repo-${id}`,headSha:fixed?.headSha??id.repeat(40),branch:fixed?.branch??"main",workflows:[{path:fixed?.path??path,blobSha:fixed?.blobSha??id.repeat(40)}],truncated:false}},
 snapshot:async(scope,_token,inventory,entry)=>{
  const id=scope.slugId;
  if(id==="a"&&scope.accountId==="synthetic-clerk")await new Promise<void>(resolve=>deferred.set(id,resolve));
  const fixed=id==="c"?publicFixture:id==="d"?nodeFixture:null;
  const content=fixed?.content??(scope.accountId==="synthetic-other"?samples.b:samples[id as "a"|"b"]);
  return {accountId:scope.accountId,sessionOwnerId:scope.sessionOwnerId,slugId:id,repository:inventory.repository,headSha:inventory.headSha,branch:inventory.branch,path:entry.path,blobSha:entry.blobSha,content,sha256:await digest(content)};
 }
};
const scenarioTransport:ScenarioTransport={
 simulate:async(scope,_token,body)=>{
  if(scope.slugId!=="c"||JSON.stringify(body)!==JSON.stringify({sha:publicFixture.headSha,branch:publicFixture.branch,path:publicFixture.path,blob:publicFixture.blobSha,outcomes:[{job:"backend",outcome:"failure"}],addDependency:{from:"backend",to:"frontend"}}))throw Error("Fixture scenario unavailable");
  await new Promise<void>(resolve=>{scenarioRelease=resolve});
  return {...publicFixture,accountId:scope.accountId,sessionOwnerId:scope.sessionOwnerId,slugId:scope.slugId};
 },
 nodeProposal:async(scope,_token,body)=>{
  if(scope.slugId!=="d"||scope.sessionOwnerId!=="synthetic"||JSON.stringify(body)!==JSON.stringify({sha:nodeFixture.headSha,branch:"main",path:nodeFixture.path,blob:nodeFixture.blobSha,job:"build"}))throw Error("Fixture proposal unavailable");
  return {...nodeFixture,accountId:scope.accountId,sessionOwnerId:scope.sessionOwnerId,slugId:scope.slugId};
 }
};
function Fixture(){
 const[id,setId]=useState<"a"|"b"|"c"|"d">("a"),[other,setOther]=useState(false);
 const accountId=other?"synthetic-other":"synthetic-clerk";
 const session={...make(id),userId:other?"synthetic-owner-b":"synthetic"};
 return <><p>Synthetic local fixture; no provider access.</p><button onClick={()=>setId("a")}>Repository A</button> <button onClick={()=>setId("b")}>Repository B</button> <button onClick={()=>setId("c")}>Pinned public repo</button> <button onClick={()=>setId("d")}>Node fixture</button> <button onClick={()=>setOther(!other)}>Switch account</button><RepositoryWorkflowPlayground key={accountId+id} session={session} accountId={accountId} getToken={async()=>null} transport={transport} scenarioTransport={scenarioTransport}/></>
}
createRoot(document.getElementById("root")!).render(<Fixture/>);
