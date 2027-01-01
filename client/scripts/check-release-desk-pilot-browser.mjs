import assert from "node:assert/strict";
import {mkdir} from "node:fs/promises";
import {pathToFileURL} from "node:url";
import {join} from "node:path";
const {chromium}=await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href);
const artifacts=process.env.BROWSER_QA_ARTIFACTS;
await mkdir(artifacts,{recursive:true});
const browser=await chromium.launch({headless:true});
try{
 for(const width of [320,390,1440]){
  const context=await browser.newContext({viewport:{width,height:900},reducedMotion:"reduce",serviceWorkers:"block"});
  const external=[];
  await context.route("**/*",async route=>{if(new URL(route.request().url()).origin==="http://127.0.0.1:4174")return route.continue();external.push(route.request().url());await route.abort();});
  try{
   const page=await context.newPage(),errors=[];page.on("pageerror",e=>errors.push(e.message));
   await page.goto("http://127.0.0.1:4174/qa/release-desk.html");
   await page.getByRole("heading",{name:"Release reconciliation",exact:true}).waitFor();
   await page.getByRole("button",{name:"Open synthetic sample",exact:true}).click();
   await page.getByRole("heading",{name:"Service register"}).waitFor();
   await page.getByRole("button",{name:"Open declared evidence v2 (clears v1)"}).click();
   const sample=page.getByRole("button",{name:"Open synthetic v2 sample"});await sample.focus();await sample.press("Enter");
   const result=page.getByRole("region",{name:"Declared release evidence results"});
   await result.waitFor();
   assert.match(await result.innerText(),/SYNTHETIC SAMPLE/);
   assert.match(await result.getByRole("article",{name:"Component web"}).innerText(),/Declared match/);
   assert.match(await result.getByRole("article",{name:"Component api"}).innerText(),/Declared drift/);
   assert.match(await result.getByRole("article",{name:"Component worker"}).innerText(),/Unknown/);
   assert.match(await page.getByRole("status").innerText(),/No provider authentication, runtime health/);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1));
   const field=page.getByLabel("Declared packet JSON"),raw=await field.inputValue();
   const fieldMetrics=await field.evaluate(el=>({height:el.getBoundingClientRect().height,scrollHeight:el.scrollHeight,clientHeight:el.clientHeight,fieldSizing:getComputedStyle(el).fieldSizing}));
   assert.ok(fieldMetrics.height>=160&&fieldMetrics.height<=224,JSON.stringify(fieldMetrics));
   assert.ok(fieldMetrics.scrollHeight>fieldMetrics.clientHeight,JSON.stringify(fieldMetrics));
   assert.equal(fieldMetrics.fieldSizing,"fixed");
   const evaluateButton=page.getByRole("button",{name:"Evaluate declared packet"});
   assert.ok((await evaluateButton.boundingBox()).y<(await field.boundingBox()).y);
   await page.screenshot({path:join(artifacts,"release-v2-"+width+".png")});
   await result.locator("header").scrollIntoViewIfNeeded();
   await page.screenshot({path:join(artifacts,"release-v2-results-"+width+".png")});
   for(const id of ["web","api","worker"]){
    const card=result.getByRole("article",{name:"Component "+id});
    await card.screenshot({path:join(artifacts,"release-v2-"+id+"-"+width+".png")});
   }
   await field.fill(raw+" ");assert.equal(await result.count(),0);
   await page.getByRole("button",{name:"Evaluate declared packet"}).click();await result.waitFor();assert.match(await result.innerText(),/DECLARED IMPORT/);
   const contradictory=JSON.parse(raw), api=contradictory.components.find(c=>c.id==="api");
   api.deployment.records.push({...api.deployment.records[0],id:"synthetic-conflicting-live"});
   await field.fill(JSON.stringify(contradictory));
   await evaluateButton.click();await result.waitFor();
   const apiCard=result.getByRole("article",{name:"Component api"});
   assert.match(await apiCard.innerText(),/Contradictory declared Render current selection/);
   assert.match(await apiCard.innerText(),/Workflow\/run attempt provenance is not independently verified/);
   assert.match(await apiCard.innerText(),/Unknown/);
   await field.fill("{}");await page.getByRole("button",{name:"Evaluate declared packet"}).click();await page.getByRole("alert").waitFor();assert.equal(await result.count(),0);
   await page.getByRole("button",{name:"Return to v1 (clears v2)"}).click();await page.getByRole("heading",{name:"Release reconciliation",exact:true}).waitFor();
   assert.equal(await page.getByRole("heading",{name:"Service register"}).count(),0);
   assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
   console.log(width+"px release v2 synthetic interaction passed");
  }finally{await context.close();}
 }
}finally{await browser.close();}
