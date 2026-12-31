/* Synthetic Recovery Brief browser regression; no backend/provider/network outside localhost. */
import assert from "node:assert/strict";
import {mkdir} from "node:fs/promises";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
if(!process.env.PLAYWRIGHT_MODULE||!process.env.BROWSER_QA_ARTIFACTS)throw Error("Use isolated CI browser tooling");
const {chromium}=await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href);
const dir=process.env.BROWSER_QA_ARTIFACTS;
const origin="http://127.0.0.1:4174";
await mkdir(dir,{recursive:true});
const browser=await chromium.launch({headless:true});
try {
 for(const width of [1440,390]){
  const context=await browser.newContext({viewport:{width,height:900},reducedMotion:"reduce",serviceWorkers:"block"});
  const external=[];
  await context.route("**/*",route=>{if(new URL(route.request().url()).origin===origin)return route.continue();external.push(route.request().url());return route.abort()});
  try{
   const page=await context.newPage();const errors=[];page.on("pageerror",e=>errors.push(e.message));
   await page.goto(origin+"/qa/recovery.html");
   const panel=page.getByRole("region",{name:"Recovery brief"});await panel.waitFor({state:"visible"});
   assert.match(await panel.innerText(),/Deterministic · no model invoked/);
   await page.getByText("Review the exact read-only question",{exact:true}).click();
   const question=await page.getByLabel("Prepared read-only assistant question").inputValue();
   assert.match(question,/run 824, attempt 2, jobs 17/);assert.match(question,/qa-e01, qa-e02/);assert.doesNotMatch(question,/ENOENT|working-directory/);
   await panel.getByRole("button",{name:"Inspect retained evidence qa-e01"}).first().click();
   assert.equal(await page.evaluate(()=>document.activeElement?.id),"rd-evidence-0");
   await page.getByRole("link",{name:/Historical workflow failure/}).click();
   await panel.getByText("Monitor the historical correction",{exact:true}).waitFor({state:"visible"});
   assert.equal(await panel.getByRole("button",{name:"Copy question"}).count(),0);
   assert.match(await panel.innerText(),/Question withheld/);
   const geometry=await page.evaluate(()=>({w:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth}));assert.ok(geometry.scroll<=geometry.w+1);
   await panel.screenshot({path:join(dir,`recovery-brief-${width}.png`),animations:"disabled"});
   // Actual shared indexing hook, injected synthetic transport only.
   await page.goto(origin+"/qa/index-outcome.html");
   const index=page.getByRole("region",{name:"Synthetic index outcome"});
   await index.getByRole("button",{name:"Reindex (synthetic)"}).click();
   await index.getByText("State: unknown",{exact:true}).waitFor();
   assert.match(await index.innerText(),/POST count: 1/);
   assert.match(await index.innerText(),/GET count: 1/);
   assert.match(await index.innerText(),/still pending/);
   assert.equal(await index.getByRole("button",{name:"Reindex (synthetic)"}).isEnabled(),false);
   await index.getByRole("button",{name:"Check index status"}).click();
   await index.getByText("State: ready",{exact:true}).waitFor();
   assert.match(await index.innerText(),/POST count: 1/);
   assert.match(await index.innerText(),/GET count: 2/);
   assert.match(await index.innerText(),/Ready route: fixture-slug/);
   await index.screenshot({path:join(dir,"index-outcome-ready-"+width+".png"),animations:"disabled"});
   for(const scenario of ["mismatch","denied"]){
     await page.getByLabel("Scenario").selectOption(scenario);
     await index.getByRole("button",{name:"Reindex (synthetic)"}).click();
     await index.getByText("State: blocked",{exact:true}).waitFor();
     assert.match(await index.innerText(),/POST count: 1/);
     assert.match(await index.innerText(),/Ready route: none/);
     assert.equal(await index.getByRole("button",{name:"Reindex (synthetic)"}).isEnabled(),false);
   }
   await page.getByLabel("Scenario").selectOption("stale");
   await index.getByRole("button",{name:"Reindex (synthetic)"}).click();
   await index.getByText("State: unknown",{exact:true}).waitFor();
   assert.match(await index.innerText(),/Ready route: none/);
   assert.match(await index.innerText(),/POST count: 1/);
   await index.getByRole("button",{name:"Check index status"}).click();
   await index.getByText("State: ready",{exact:true}).waitFor();
   assert.match(await index.innerText(),/POST count: 1/);
   await page.getByLabel("Scenario").selectOption("rejected");
   await index.getByRole("button",{name:"Reindex (synthetic)"}).click();
   await index.getByText("State: failed",{exact:true}).waitFor();
   assert.match(await index.innerText(),/GET count: 0/);
   assert.match(await index.innerText(),/Ready route: none/);
   assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
   console.log(`${width}: exact question, evidence navigation, historical withholding and layout passed`);
  }finally{await context.close()}
 }
}finally{await browser.close()}
