import assert from "node:assert/strict";
import {mkdir,readFile} from "node:fs/promises";
import {pathToFileURL} from "node:url";
import {join} from "node:path";
const {chromium}=await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href);
const artifacts=process.env.BROWSER_QA_ARTIFACTS;
if(!artifacts)throw Error("BROWSER_QA_ARTIFACTS required");
await mkdir(artifacts,{recursive:true});
const base="http://127.0.0.1:4198";
const browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE,args:["--no-sandbox","--disable-dev-shm-usage"]}:{})});
try{
 for(const width of [320,390,1440]){
  const context=await browser.newContext({viewport:{width,height:900},acceptDownloads:true,serviceWorkers:"block"});
  const errors=[],external=[];
  await context.route("**/*",route=>{if(new URL(route.request().url()).origin===base)return route.continue();external.push(route.request().url());return route.abort()});
  try{
   const page=await context.newPage();page.on("pageerror",e=>errors.push(e.message));
   const button=name=>page.getByRole("button",{name,exact:true});
   const load=async()=>{await button("Load repository workflows").click();await button("ci.yml").click()};
   const overflow=async()=>assert.ok(await page.locator("html").evaluate(el=>el.scrollWidth)<=width+1,"page horizontal overflow");
   await page.goto(base+"/qa/repository-playground.html");
   await load();await page.getByRole("status").waitFor();
   await button("Repository B").click();await load();
   await page.getByText("Static declared graph only.",{exact:false}).waitFor();
   await page.evaluate("window.releaseWorkflowFixture('a')");
   assert.equal(await page.getByText("example/repo-a",{exact:true}).count(),0);
   await page.getByRole("button",{name:/audit/}).waitFor();
   await overflow();await page.screenshot({path:join(artifacts,`repo-b-${width}.png`),fullPage:true});
   await button("Repository A").click();await load();await page.getByRole("status").waitFor();
   await page.evaluate("window.releaseWorkflowFixture('a')");await page.getByRole("button",{name:/test/}).waitFor();
   await page.getByRole("button",{name:/test/}).click();
   const prerequisite=page.getByLabel("Additional prerequisite");
   await prerequisite.selectOption("lint");
   const selectBounds=await prerequisite.boundingBox(),previewBounds=await button("Preview prerequisite gate").boundingBox();
   assert.ok(selectBounds&&previewBounds&&selectBounds.width>=120,"prerequisite selector must remain readable");
   assert.ok(selectBounds.x+selectBounds.width<=previewBounds.x+1||previewBounds.x+previewBounds.width<=selectBounds.x+1||
     selectBounds.y+selectBounds.height<=previewBounds.y+1||previewBounds.y+previewBounds.height<=selectBounds.y+1,
     "selector and preview action must not overlap");
   assert.equal(await prerequisite.inputValue(),"lint");
   await button("Preview prerequisite gate").click();
   await page.getByText("Candidate prerequisite: lint → test",{exact:true}).waitFor();
   assert.ok(await button("Download local review receipt").isDisabled());
   await page.getByRole("checkbox").check();assert.ok(await button("Download local review receipt").isEnabled());
   await overflow();await page.screenshot({path:join(artifacts,`repo-a-dependency-${width}.png`),fullPage:true});
   await page.getByRole("button",{name:/lint/}).first().click();await button("Preview recovery for step 1").click();
   await page.getByText("Candidate recovery: lint, step 1 (one retry)",{exact:true}).waitFor();
   assert.match(await page.getByLabel("Exact proposed unified diff").innerText(),/BUDGET = 1/);
   assert.ok(await button("Download local review receipt").isDisabled());
   await page.getByRole("checkbox").check();
   const [download]=await Promise.all([page.waitForEvent("download"),button("Download local review receipt").click()]);
   assert.equal(download.suggestedFilename(),"base64-workflow-review.json");
   const receipt=JSON.parse(await readFile(await download.path(),"utf8"));
   assert.equal(receipt.repository,"example/repo-a");assert.equal(receipt.executed,false);assert.equal(receipt.budget,1);
   await overflow();await page.screenshot({path:join(artifacts,`repo-a-recovery-${width}.png`),fullPage:true});
   // Same repository and slug, different account: old source and review state disappear.
   await button("Reload workflows").click();await button("ci.yml").click();await page.getByRole("status").waitFor();
   await button("Switch account").click();
   assert.equal(await page.getByLabel("Exact proposed unified diff").count(),0);
   await load();await page.getByText("Static declared graph only.",{exact:false}).waitFor();
   await page.evaluate("window.releaseWorkflowFixture('a')");
   await page.getByRole("button",{name:/audit/}).waitFor();
   assert.equal(await page.getByRole("button",{name:/lint/}).count(),0);
   assert.equal(await button("Download local review receipt").count(),0);
   await overflow();await page.screenshot({path:join(artifacts,`same-repo-new-owner-${width}.png`),fullPage:true});
   assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
   console.log(`${width}px: cross-repo and same-repo owner race, static-only graph, dependency/recovery receipt, no overflow or external requests`);
  }finally{await context.close()}
 }
}finally{await browser.close()}
