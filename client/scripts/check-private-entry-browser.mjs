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
   if(req.method()==="POST"&&url.origin===base&&url.pathname==="/api/auth/me")return route.fulfill({status:200,json:{message:"synthetic auth bootstrap",user:{_id:"qa-user",name:"Synthetic QA",email:"qa@example.invalid",githubConnected:false}}});
   if(req.method()!=="GET") {writes.push(req.method()+" "+url.pathname);return route.abort();}
   if(url.origin===base&&!url.pathname.startsWith("/api/")&&req.resourceType()!=="xhr"&&req.resourceType()!=="fetch")return route.continue();
   if(url.hostname==="fonts.googleapis.com")return route.abort();
   if(req.resourceType()==="xhr"||req.resourceType()==="fetch")return route.fulfill({status:200,headers:{"access-control-allow-origin":"*"},json:url.pathname.endsWith("/health")?{status:"ok",database:"ok"}:url.pathname.includes("session")?{sessions:[]}:[]});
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
   await page.getByText("No source loaded",{exact:true}).waitFor();
   assert.equal(await page.getByRole("button",{name:"Preview dependency",exact:true}).count(),0);
   assert.equal(await page.getByRole("region",{name:"Repository workspace"}).getByRole("link",{name:"Open repositories"}).getAttribute("href"),"/new");
   await page.getByText("Optional example",{exact:true}).click();
   await page.getByRole("button",{name:"Load fixture",exact:true}).click();
   await page.getByText("Synthetic check workflow",{exact:true}).waitFor();
   await page.getByRole("button",{name:"Clear source",exact:true}).click();
   await page.getByText("No source loaded",{exact:true}).waitFor();
   assert.equal(await page.getByRole("button",{name:"Preview dependency",exact:true}).count(),0);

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
 // Real app routes, real browser, test-only identity and API responses.
 // Switch identities without navigation or explicit sign-out. A previous request
 // remains in-flight when B's delayed denial arrives; replay same-owner session C too.
 const context=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:"block"});
 const slug="same-bookmarked-slug",secret="A PRIVATE SESSION MARKER";
 let aRequests=0,bRequests=0,cRequests=0,releaseA,releaseB,releaseC;
 const holdA=new Promise(resolve=>{releaseA=resolve}),holdB=new Promise(resolve=>{releaseB=resolve}),holdC=new Promise(resolve=>{releaseC=resolve});
 let staleRequests=0;
 const session=(title)=>({session:{_id:"fixture-id",userId:"qa-owner-A",slugId:slug,title,boxId:null,repoUrl:"",repoName:title,defaultBranch:"main",branchName:"main",status:"active",createdAt:"2026-01-01",updatedAt:"2026-01-01"},messages:[],commandCenter:null});
 await context.route("**/*",async route=>{
  const request=route.request(),url=new URL(request.url());
  if(request.method()==="POST"&&url.origin===base&&url.pathname==="/api/auth/me")return route.fulfill({status:200,json:{message:"synthetic auth bootstrap",user:{_id:"qa-user",name:"Synthetic QA",email:"qa@example.invalid",githubConnected:false}}});
  if(request.method()!=="GET")return route.abort();
  if(url.origin!==base)return route.abort();
  if(!url.pathname.startsWith("/api/"))return route.continue();
  if(url.pathname.endsWith(`/session/${slug}`)){
   const token=request.headers().authorization;
   if(token==="Bearer synthetic-A"){
    aRequests++;if(aRequests===2)await holdA;
    return route.fulfill({status:200,json:session(secret)}).catch(()=>{});
   }
   if(token==="Bearer synthetic-B"){bRequests++;await holdB;return route.fulfill({status:403,json:{detail:"Not authorized"}}).catch(()=>{});}
   if(token==="Bearer synthetic-C"){cRequests++;await holdC;return route.fulfill({status:403,json:{detail:"Not authorized"}}).catch(()=>{});}
   staleRequests++;return route.fulfill({status:401,json:{detail:"Missing synthetic token"}});
  }
  return route.fulfill({status:200,json:url.pathname.endsWith("/health")?{status:"ok",database:"ok"}:url.pathname.includes("session")?{sessions:[]}:[]});
 });
 const waitFor=async(predicate)=>{for(let attempt=0;attempt<100;attempt++){if(predicate())return;await new Promise(resolve=>setTimeout(resolve,50));}assert.fail("Expected synthetic request was not observed");};
 const switchAccount=async(page,account)=>{await page.evaluate(({account,secret})=>{window.__privacyObserver?.disconnect();window.__privacyLeaks=[];if(account!=="A"){window.__privacyObserver=new MutationObserver(()=>{if(document.body.innerText.includes(secret))window.__privacyLeaks.push("private marker visible after identity change");});window.__privacyObserver.observe(document.body,{subtree:true,childList:true,characterData:true});}sessionStorage.setItem("base64-private-entry-qa",account);window.dispatchEvent(new Event("base64-private-entry-qa"));},{account,secret});};
 const assertPrivateAbsent=async(page)=>{assert.equal(await page.getByText(secret,{exact:true}).count(),0);assert.deepEqual(await page.evaluate(()=>window.__privacyLeaks),[]);};
 try{
  const page=await context.newPage();
  await page.addInitScript(()=>sessionStorage.setItem("base64-private-entry-qa","A"));
  await page.goto(base+`/session/${slug}/overview`);
  await page.getByText(secret,{exact:true}).first().waitFor({state:"visible"});
  await page.getByRole("link",{name:"New operation"}).click();
  await page.getByRole("heading",{name:"Begin an investigation."}).waitFor({state:"visible"});
  await page.goBack();
  await waitFor(()=>aRequests===2);
  await switchAccount(page,"B");
  await waitFor(()=>bRequests===1);
  await assertPrivateAbsent(page);
  // A late completion must not repopulate B's visible cache while its request waits.
  releaseA();await page.waitForTimeout(300);await assertPrivateAbsent(page);
  releaseB();await page.getByRole("heading",{name:"Session data is temporarily unavailable"}).waitFor({state:"visible"});await assertPrivateAbsent(page);
  await switchAccount(page,"A");
  await page.getByText(secret,{exact:true}).first().waitFor({state:"visible"});
  await switchAccount(page,"C");
  await waitFor(()=>cRequests===1);await assertPrivateAbsent(page);
  releaseC();await page.getByRole("heading",{name:"Session data is temporarily unavailable"}).waitFor({state:"visible"});await assertPrivateAbsent(page);
  assert.equal(staleRequests,0);
  console.log("Private cache: same-tab A→B denied, late A response hidden, same-owner new session C denied; no prior session content visible.");
 }finally{releaseA();releaseB();releaseC();await context.close();}
 console.log("Private entry: 3 responsive viewports, guest redirects, signed-in landing, retired links and private navigation passed.");
}finally{await browser.close();}
