/* Synthetic Overview only: no live user, remote API, or approval execution. */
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
 for(const width of [320,390,1440]){
  const context=await browser.newContext({viewport:{width,height:900},reducedMotion:"reduce",serviceWorkers:"block"});
  const external=[];
  await context.route("**/*",route=>{if(new URL(route.request().url()).origin===origin)return route.continue();external.push(route.request().url());return route.abort()});
  try {
   const page=await context.newPage();
   const errors=[];page.on("pageerror",e=>errors.push(e.message));
   await page.goto(origin+"/qa/overview.html");
   const overview=page.getByRole("main",{name:"Synthetic Overview"});
   await overview.getByText("Recorded applicability:",{exact:true}).waitFor();
   for(const theme of ["dark","light"]){
    await page.getByLabel("Theme").selectOption(theme);
    for(const scenario of ["pending","terminal","absent","legacy"]){
     await page.getByLabel("Scenario").selectOption(scenario);
     const body=await overview.innerText();
     assert.match(body,/Unknown — remote HEAD not verified/);
     assert.match(body,/Failure condition present at recorded checkout/);
     assert.match(body,/recorded comparison checkout differs/);
     assert.match(body,/Active approval status is not verified/);
     assert.equal(await overview.getByRole("link",{name:"Review exact change"}).count(),0);
     assert.equal(await overview.getByRole("link").filter({hasText:"View recorded run history"}).count(),scenario==="pending"?1:0);
     if(scenario==="pending"){
      assert.match(body,/Recorded request marked pending/);
      assert.match(body,/Review proposed workflow correction/);
      const historyLink=overview.getByRole("link",{name:"View recorded run history"});
      assert.equal(await historyLink.getAttribute("href"),"/session/fixture/history");
     }else if(scenario==="terminal"){
      assert.match(body,/No pending approval request recorded/);
     }else{
      assert.match(body,/Approval request status is incomplete or unavailable/);
     }
     const geometry=await overview.evaluate(n=>({document:document.documentElement.scrollWidth-document.documentElement.clientWidth, panels:[...n.querySelectorAll("section")].map(x=>x.scrollWidth-x.clientWidth)}));
     assert.ok(geometry.document<=1 && geometry.panels.every(x=>x<=1),JSON.stringify(geometry));
     if(scenario==="pending"||scenario==="terminal"){
      await overview.screenshot({path:join(dir,`overview-${theme}-${width}-${scenario}.png`),animations:"disabled"});
     }
    }
   }
   assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
   console.log(`${width}: recorded/unknown approval states, no active review link, CI provenance, dark/light layout and screenshots passed`);
  } finally {await context.close();}
 }
} finally {await browser.close();}
