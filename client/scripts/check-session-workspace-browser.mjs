/* Actual private session routes with synthetic auth, repository and evidence only. No external requests or mutation operations. */
import assert from "node:assert/strict";
import {mkdir} from "node:fs/promises";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
const {chromium}=await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href);
const origin=process.env.SESSION_QA_ORIGIN??"http://127.0.0.1:4197";
const artifacts=process.env.BROWSER_QA_ARTIFACTS;
await mkdir(artifacts,{recursive:true});
const browser=await chromium.launch({headless:true,...(process.env.CHROME_BIN?{executablePath:process.env.CHROME_BIN}:{})});
const slug="qa-source-a";
const sources=[{source:"backend/api.py",kind:"repo",count:8},{source:".github/workflows/long-workflow-name-for-320px.yml",kind:"repo",count:3},{source:"docs/runbook.md",kind:"repo",count:1},{source:"notes.txt",kind:"upload",count:2}];
const snapshot={repository:{name:"fixtures/repo-a",commit_sha:"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",branch:"main",ci_files:[".github/workflows/long-workflow-name-for-320px.yml"]},
 investigation:{run_id:"run-a",status:"incomplete",summary:"Recorded diagnostic summary",hypotheses:[{id:"h-a",title:"Dependency failure",explanation:"Dependency evidence",status:"candidate",evidence_ids:["e-a","missing-id"],confidence:0.4},{id:"h-b",title:"Other evidence",explanation:"Separate evidence",status:"weakened",evidence_ids:["e-b"],confidence:0.3}],evidence_ids:["e-a","e-b"],limitations:["Network result unavailable"]},
 evidence:[{id:"e-a",title:"Recorded build step",sourceType:"ci_log",excerpt:"Build step excerpt",path:"backend/api.py",commitSha:"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},{id:"e-b",title:"Other file evidence",sourceType:"repo",excerpt:"Other source excerpt"}],
 approvals:[],timeline:[{id:"t-a",label:"Evidence collected",status:"completed"}]};
const session=(id)=>({session:{_id:id,userId:"qa-user",slugId:id,title:id===slug?"Repository A":"Repository B",boxId:null,repoUrl:"https://github.com/fixtures/repo-"+(id===slug?"a":"b"),repoName:id===slug?"fixtures/repo-a":"fixtures/repo-b",defaultBranch:"main",branchName:"main",status:"active",indexStatus:"ready",indexedAt:"2026-12-31T00:00:00Z",createdAt:"2026-12-31T00:00:00Z",updatedAt:"2026-12-31T00:00:00Z"},messages:[],commandCenter:id===slug?snapshot:null});
const runs=[{run_id:"run-a",title:"Build evidence",kind:"ci",status:"failed",evidence_count:2,has_trace:true,ci_run_id:42,has_change_impact:false},{run_id:"run-b",title:"Review evidence",kind:"investigation",status:"complete",evidence_count:1,has_trace:false,has_change_impact:false}];
try{
 for(const width of [320,768,1440]){
 const context=await browser.newContext({viewport:{width,height:900},serviceWorkers:"block",reducedMotion:"reduce"});const writes=[],external=[],codeReads=[],unhandledCode=[]; let staleKube=false; const kubeReads=[];
 await context.route("**/*",async route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin!==origin){external.push(url.origin);return route.abort();}
  if(req.method()==="POST"&&url.pathname==="/api/auth/me")return route.fulfill({status:200,json:{message:"synthetic auth bootstrap",user:{_id:"qa-user",name:"QA",email:"qa@example.invalid",githubConnected:true}}});
  if(req.method()==="POST" && /\/code\/(infrastructure|kubernetes-infrastructure)$/.test(url.pathname)){
    const id=url.pathname.split("/")[3],p=req.postDataJSON(),a=id===slug,repo="fixtures/repo-"+(a?"a":"b"),head=(a?"a":"b").repeat(40);
    assert.equal(p.sessionId,id);assert.equal(p.repository,repo);
    const binding={accountId:"qa-owner-K",sessionOwnerId:"qa-user",slugId:id,sessionId:id,repository:repo,branch:"main",runtime:"unknown"};
    if(url.pathname.endsWith("/code/infrastructure"))return route.fulfill({status:200,json:{...binding,headSha:head,...(p.sha?{files:[]}:{})}});
    assert.equal(p.sha,head);assert.equal(p.branch,"main");kubeReads.push(id);
    const service={path:"k8s/service.yml",blobSha:"1".repeat(40),sha256:"1".repeat(64),namespace:"fixture",kind:"Service",name:a?"alpha-service":"beta-service",lines:{apiVersion:1,kind:2,name:4,namespace:5,selector:[7,8]}};
    const workload={path:"k8s/deploy.yml",blobSha:"2".repeat(40),sha256:"2".repeat(64),namespace:"fixture",kind:a?"Deployment":"StatefulSet",name:a?"alpha-app":"beta-app",lines:{apiVersion:1,kind:2,name:4,namespace:5,matchLabels:[8,9],podLabels:[13,14]}};
    const files=[service,workload].map(({path,blobSha,sha256})=>({path,blobSha,sha256}));
    return route.fulfill({status:200,json:{...binding,commit:staleKube?"0".repeat(40):head,status:"declared",scope:"selected-committed-roots",selectionRoots:["k8s","kubernetes","manifests"],selectedFiles:files,declaredMatchesInSelection:[{service,workload}]}});
  }
  if(req.method()!=="GET"){writes.push(req.method()+" "+url.pathname);return route.abort();}
  if(!url.pathname.startsWith("/api/"))return route.continue();
  if(url.pathname===`/api/session/${slug}`)return route.fulfill({status:200,json:session(slug)});
  if(url.pathname==="/api/session/qa-source-b")return route.fulfill({status:200,json:session("qa-source-b")});
  if(url.pathname.endsWith("/code/files"))return route.fulfill({status:200,json:{headSha:"a".repeat(40),files:[{path:"docs/runbook.md",bytes:10},{path:"backend/api.py",bytes:16}]}});
  if(url.pathname.endsWith("/code/file")){const path=url.searchParams.get("path");codeReads.push(path);return route.fulfill({status:200,json:{path,headSha:"a".repeat(40),contentHash:"b".repeat(64),content:"fixture read-only file",truncated:false,containsRedactions:false,editable:false}});}
  if(url.pathname.endsWith("/code/dependency-graph"))return route.fulfill({status:200,json:{headSha:"a".repeat(40),nodes:["docs/runbook.md","backend/api.py"],edges:[],mermaid:"graph TD",truncated:false}});
  if(url.pathname.endsWith("/code/commits"))return route.fulfill({status:200,json:{headSha:"a".repeat(40),commits:[]}});
  if(url.pathname.endsWith("/intelligence/graph/status"))return route.fulfill({status:200,json:{available:false,node_count:0,edge_count:0}});
  if(url.pathname.endsWith("/candidate-verification")||url.pathname.endsWith("/candidate-verification/latest-run"))return route.fulfill({status:200,json:null});
  if(url.pathname.includes("/code/")){unhandledCode.push(url.pathname);return route.fulfill({status:404,json:{detail:"Unhandled code fixture route"}});}
  if(url.pathname.endsWith("/rag/sources"))return route.fulfill({status:200,json:{sources:url.pathname.includes(slug)?sources:[]}});
  if(url.pathname.endsWith("/runs"))return route.fulfill({status:200,json:{runs:url.pathname.includes(slug)?runs:[],limit:50}});
  return route.fulfill({status:200,json:url.pathname.endsWith("/health")?{status:"healthy",database:"connected"}:url.pathname.includes("session")?{sessions:[]}:[]});
 });
 try{
  const page=await context.newPage(); await page.addInitScript(()=>{if(!sessionStorage.getItem("base64-private-entry-qa"))sessionStorage.setItem("base64-private-entry-qa","A")});
  const errors=[];page.on("pageerror",e=>errors.push(e.message));
  const go=async(id,route,heading)=>{await page.goto(origin+`/session/${id}/${route}`);await page.getByRole("heading",{name:heading,exact:true}).waitFor();};
  const capture=async(name)=>{const g=await page.evaluate(()=>({w:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth}));assert.ok(g.scroll<=g.w+1,JSON.stringify(g));await page.screenshot({path:join(artifacts,`${name}-${width}.png`)});};
  await go(slug,"overview","Overview");await page.getByRole("heading",{name:"fixtures/repo-a",exact:true}).waitFor();await capture("overview");
  await go(slug,"knowledge","Knowledge");await page.getByText("4 of 4 indexed sources").waitFor();await page.getByLabel("Search indexed paths").fill("api.py");await page.getByText("1 of 4 indexed sources").waitFor();await page.locator("summary").filter({hasText:"backend/api.py"}).click();
  assert.equal(await page.getByRole("link",{name:"Inspect repository code"}).getAttribute("href"),`/session/${slug}/code?path=backend%2Fapi.py`);
  await page.getByLabel("Search indexed paths").fill("");await page.getByLabel("Source type").selectOption("upload");await page.getByText("1 of 4 indexed sources").waitFor();await page.getByLabel("Source type").selectOption("all");await capture("knowledge");
  await page.getByLabel("Search indexed paths").fill("api.py");await page.getByText("1 of 4 indexed sources").waitFor();const exactLink=page.getByRole("link",{name:"Inspect repository code"});if(!await exactLink.isVisible())await page.locator("summary").filter({hasText:"backend/api.py"}).click();await Promise.all([page.waitForResponse(res=>res.url().includes("/code/file?")&&new URL(res.url()).searchParams.get("path")==="backend/api.py"),exactLink.click()]);assert.deepEqual(codeReads,["backend/api.py"]);
  await page.goto(origin+`/session/${slug}/code?path=missing.py`);await page.getByText("The requested indexed path is unavailable in this code snapshot.",{exact:false}).waitFor();assert.deepEqual(codeReads,["backend/api.py"]);
  await go(slug,"investigation","Investigation");await page.getByText("2 of 2 retained items in this snapshot").waitFor();await page.getByRole("button",{name:"Filter evidence (2)"}).click();await page.getByText("Some referenced evidence is not retained: missing-id").waitFor();assert.equal(await page.getByText("Other file evidence").count(),0);await page.getByRole("button",{name:"Show all evidence"}).click();await page.getByText("Other file evidence").waitFor();await capture("investigation");
  await go(slug,"changes","Changes");await page.getByText("No candidate change exists",{exact:true}).waitFor();await capture("changes");
  await go(slug,"history","History");await page.getByText("2 of 2 returned runs",{exact:false}).waitFor();await page.getByLabel("Run type").selectOption("ci");await page.getByText("1 of 2 returned runs",{exact:false}).waitFor();assert.equal(await page.getByRole("link",{name:"Open replay"}).getAttribute("href"),"/dev/runs/run-a");await page.getByLabel("Search recorded runs").fill("missing");await page.getByText("No runs match the selected filters.").waitFor();await page.getByLabel("Search recorded runs").fill("");await capture("history");
  await go("qa-source-b","overview","Overview");await page.getByRole("heading",{name:"fixtures/repo-b",exact:true}).waitFor();await page.getByText("No recorded failed-run evidence",{exact:true}).waitFor();
  await go("qa-source-b","knowledge","Knowledge");await page.getByText("No indexed sources returned",{exact:true}).waitFor();assert.equal(await page.getByText("backend/api.py",{exact:true}).count(),0);
  await go("qa-source-b","history","History");await page.getByText("No replayable runs have been persisted",{exact:true}).waitFor();assert.equal(await page.getByRole("link",{name:"Open replay"}).count(),0);
  // Use test-only JWT subject for the exact pinned read endpoints.
  await page.evaluate(()=>sessionStorage.setItem("base64-private-entry-qa","K"));
  for(const id of [slug,"qa-source-b"]){
   await go(id,"pipelines","Repository workflow playground");
   await page.getByRole("button",{name:"Infrastructure",exact:true}).click();
   const kube=page.getByRole("region",{name:"Kubernetes declarations"});
   await kube.getByRole("button",{name:"Load Kubernetes declarations"}).click();
   const name=id===slug?"alpha-service":"beta-service";
   await kube.getByRole("button",{name:new RegExp(name)}).click();
   const selected=kube.getByRole("complementary",{name:"Selected Kubernetes resource"});
   assert.match(await selected.innerText(),new RegExp(name));
   assert.match(await selected.getByRole("link",{name:"Inspect committed definition"}).getAttribute("href"),new RegExp("/blob/"+(id===slug?"a":"b").repeat(40)+"/k8s/service.yml#L4"));
   assert.equal(await kube.getByText(id===slug?"beta-service":"alpha-service",{exact:false}).count(),0);
   await capture("kubernetes-"+id);
   staleKube=true;
   await kube.getByRole("button",{name:"Reload Kubernetes declarations"}).click();
   await kube.getByRole("alert").waitFor();
   assert.equal(await kube.getByRole("complementary").count(),0);
   staleKube=false;
  }
  assert.deepEqual(kubeReads,[slug,slug,"qa-source-b","qa-source-b"]);
  assert.deepEqual(writes,[]);assert.deepEqual(external,[]);assert.deepEqual(errors,[]);assert.deepEqual(unhandledCode,[]);
  console.log(width+": repository-scoped overview, knowledge filters, source path, hypothesis references, empty changes, history filters and second repository emptiness passed");
 }finally{await context.close();}
 }
}finally{await browser.close();}
