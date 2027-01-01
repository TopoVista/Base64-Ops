import assert from "node:assert/strict";
import {mkdir} from "node:fs/promises";
import {pathToFileURL} from "node:url";
import {join} from "node:path";
const {chromium}=await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href);
const base="http://127.0.0.1:4175",artifacts=process.env.BROWSER_QA_ARTIFACTS;
await mkdir(artifacts,{recursive:true});
const browser=await chromium.launch({headless:true,...(process.env.CHROME_BIN?{executablePath:process.env.CHROME_BIN}:{})});
try{
 for(const width of [320,390,1440]){
  const context=await browser.newContext({viewport:{width,height:900},serviceWorkers:"block",reducedMotion:"reduce"});
  const unexpected=[],writes=[];
  await context.route("**/*",async route=>{
   const req=route.request(),url=new URL(req.url());
   if(req.method()!=="GET") {writes.push(req.method());return route.abort();}
   if(url.origin===base&&!url.pathname.startsWith("/api/"))return route.continue();
   if(url.hostname==="fonts.googleapis.com")return route.abort();
   if(req.resourceType()==="xhr"||req.resourceType()==="fetch")return route.fulfill({status:200,headers:{"access-control-allow-origin":"*"},json:url.pathname.endsWith("/health")?{status:"ok",database:"ok"}:[]});
   unexpected.push(url.origin);return route.abort();
  });
  try{
   const page=await context.newPage();
   await page.goto(base,{waitUntil:"domcontentloaded"});
   await page.waitForURL(url=>url.pathname==="/sign-in"&&url.searchParams.get("redirect")==="/new");
   await page.getByRole("heading",{name:"QA sign in"}).waitFor({state:"visible"});
   assert.equal(await page.getByText("CI Flight Recorder · Local simulator",{exact:true}).count(),0);
   await page.screenshot({path:join(artifacts,"private-entry-guest-"+width+".png")});
   for(const target of ["/new","/release-desk?mode=review#evidence","/incidents/incident-1","/source-graph","/source-graph/compare","/ci-review","/guide","/session/repo/overview"]){
    await page.goto(base+target,{waitUntil:"domcontentloaded"});
    await page.waitForURL(url=>url.pathname==="/sign-in"&&url.searchParams.get("redirect")===target);
    await page.getByRole("heading",{name:"QA sign in"}).waitFor({state:"visible"});
    assert.equal(await page.getByText("CI Flight Recorder · Local simulator",{exact:true}).count(),0);
   }
   for(const retired of ["/legacy","/demo","/#local-simulator"]){
    await page.goto(base+retired,{waitUntil:"domcontentloaded"});
    await page.waitForURL(url=>url.pathname==="/sign-in"&&url.searchParams.get("redirect")==="/new");
   }
   await page.goto(base+"/sign-in?redirect="+encodeURIComponent("/new"));
   await page.getByRole("button",{name:"QA authenticate"}).click();
   await page.waitForURL(url=>url.pathname==="/new");
   await page.getByRole("heading",{name:"Begin an investigation."}).waitFor({state:"visible"});
   assert.equal(await page.getByRole("link",{name:"Local studio",exact:false}).count(),0);
   const geometry=await page.evaluate(()=>({scroll:document.documentElement.scrollWidth,width:innerWidth}));
   assert.ok(geometry.scroll<=geometry.width+1,JSON.stringify(geometry));
   await page.screenshot({path:join(artifacts,"private-entry-workspace-"+width+".png")});
   await page.goto(base);
   await page.waitForURL(url=>url.pathname==="/new");
   await page.getByRole("heading",{name:"Begin an investigation."}).waitFor({state:"visible"});
   await page.goto(base+"/source-graph");
   await page.getByRole("heading",{name:"Make the dependency visible."}).waitFor({state:"visible"});
   assert.equal(await page.getByRole("navigation",{name:"Public workflow tools"}).count(),0);
   assert.equal(await page.getByRole("link",{name:"Local simulator",exact:true}).count(),0);
   if(width===1440){
    await page.getByRole("button",{name:"Sign out",exact:true}).click();
    await page.waitForURL(url=>url.pathname==="/sign-in");
    await page.getByRole("heading",{name:"QA sign in"}).waitFor({state:"visible"});
    const deep="/source-graph/compare?review=fixture#evidence";
    await page.goto(base+deep);
    await page.waitForURL(url=>url.pathname==="/sign-in"&&url.searchParams.get("redirect")===deep);
    await page.getByRole("button",{name:"QA authenticate"}).click();
    await page.waitForURL(url=>url.pathname+url.search+url.hash===deep);
    await page.getByRole("heading",{name:"Review what changed."}).waitFor({state:"visible"});
    assert.equal(await page.getByRole("navigation",{name:"Public workflow tools"}).count(),0);
   }
   assert.equal(writes.length,0,JSON.stringify(writes));
   assert.equal(unexpected.length,0,JSON.stringify(unexpected));
  }finally{await context.close();}
 }
 console.log("Private entry: 3 responsive viewports, guest redirects, signed-in landing, retired links and private navigation passed.");
}finally{await browser.close();}
