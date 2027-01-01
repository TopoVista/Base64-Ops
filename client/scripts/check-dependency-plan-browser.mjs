/* Synthetic public Workflow Studio UI check. No external services or real repositories. */
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
const modulePath=process.env.PLAYWRIGHT_MODULE;
if(!modulePath) throw Error("PLAYWRIGHT_MODULE must point to the isolated CI Playwright install.");
const {chromium}=await import(pathToFileURL(modulePath).href);
const baseUrl="http://127.0.0.1:4173";
const artifacts=process.env.BROWSER_QA_ARTIFACTS;
if(!artifacts) throw Error("BROWSER_QA_ARTIFACTS is required.");
await mkdir(artifacts,{recursive:true});
const browser=await chromium.launch({headless:true,...(process.env.CHROME_BIN?{executablePath:process.env.CHROME_BIN}:{})});
try {
 for(const width of [1440,1528,390,320]){
  const context=await browser.newContext({viewport:{width,height:width===1528?643:900},reducedMotion:"reduce",serviceWorkers:"block"});
  const unexpected=[];
  const blockedLegacyStyles=[];
  await context.route("**/*",async route=>{
   const url=new URL(route.request().url());
   if(url.origin===baseUrl){await route.continue();return}
   // Existing index.html references Inter remotely; Workflow Studio uses bundled Geist.
   // Keep the legacy stylesheet offline as well, and reject every other external request.
   if(url.href==="https://fonts.googleapis.com/css2?family=Inter:ital,opsz,wght@0,14..32,100..900;1,14..32,100..900&display=swap" &&
      route.request().resourceType()==="stylesheet") blockedLegacyStyles.push(url.href);
   else unexpected.push(url.origin);
   await route.abort();
  });
  try {
   const page=await context.newPage();
   const errors=[];
   page.on("pageerror",err=>errors.push(err.message));
   await page.goto(baseUrl,{waitUntil:"domcontentloaded",timeout:30000});
   await page.getByRole("heading",{name:"Recover failed CI with a reviewable plan."}).waitFor({state:"visible"});
   const preview=page.getByRole("region",{name:"Computed synthetic workflow comparison"});
   await preview.getByRole("heading",{name:"1 changed job"}).waitFor();
   assert.match(await preview.innerText(),/lint → test/);
   assert.match(await preview.innerText(),/build, test/);
   assert.match(await preview.innerText(),/No execution or verified remote revision/);
   const originalAndCandidate=preview.getByLabel("Normalized declared prerequisites");
   assert.match(await originalAndCandidate.innerText(),/needs: \[\]/);
   assert.match(await originalAndCandidate.innerText(),/needs: \["lint"\]/);
   const flow=page.getByRole("list",{name:"Repository investigation process"});
   assert.match(await flow.innerText(),/Investigate[\s\S]*Review[\s\S]*Decide/);
   const hero=await page.locator(".be-entry").evaluate(el=>({scroll:el.scrollWidth,width:el.clientWidth,right:el.getBoundingClientRect().right,viewport:document.documentElement.clientWidth,top:el.getBoundingClientRect().top,bottom:el.getBoundingClientRect().bottom}));
   assert.ok(hero.scroll<=hero.width+1&&hero.right<=hero.viewport+1,JSON.stringify(hero));
   if(width===1528||width===1440)assert.ok(hero.bottom<=643,JSON.stringify(hero));
   const navBounds=await page.locator(".bp-nav").evaluate(el=>({left:el.getBoundingClientRect().left,right:el.getBoundingClientRect().right,viewport:document.documentElement.clientWidth}));
   assert.ok(Math.abs(navBounds.left)<=1&&Math.abs(navBounds.right-navBounds.viewport)<=1,JSON.stringify(navBounds));
   const publicNav=page.getByRole("navigation",{name:"Public workflow tools"});
   const workspaceNav=page.getByRole("navigation",{name:"Workspace links"});
   const navLabels=async()=>[
     ...await publicNav.getByRole("link").allTextContents(),
     ...await workspaceNav.getByRole("link").allTextContents()
   ];
   const expectedNav=["Compare revisions","Source graph","Local simulator","Recurrence","Capacity planning","Private workspace","Recovery desk"];
   assert.deepEqual(await navLabels(),expectedNav);
   assert.equal(await page.getByRole("link",{name:"Base64 Ops home"}).getAttribute("aria-current"),"page");
   const sourceLink=publicNav.getByRole("link",{name:"Source graph",exact:true});
   await sourceLink.focus(); await sourceLink.press("Enter");
   await page.getByRole("heading",{name:"Make the dependency visible."}).waitFor();
   assert.deepEqual(await navLabels(),expectedNav);
   assert.equal(await sourceLink.getAttribute("aria-current"),"page");
   const compareLink=publicNav.getByRole("link",{name:"Compare revisions",exact:true});
   await compareLink.focus(); await compareLink.press("Enter");
   await page.getByRole("heading",{name:"Review what changed."}).waitFor();
   assert.deepEqual(await navLabels(),expectedNav);
   assert.equal(await compareLink.getAttribute("aria-current"),"page");
   const simulatorLink=publicNav.getByRole("link",{name:"Local simulator",exact:true});
   await simulatorLink.focus(); await simulatorLink.press("Enter");
   await page.locator("#local-simulator").waitFor();
   await page.waitForFunction(()=>document.activeElement?.id==="local-simulator");
   assert.equal(await simulatorLink.getAttribute("aria-current"),"location");
   await page.getByRole("link",{name:"Base64 Ops home"}).click();
   // The hero is already mounted at /#local-simulator, so wait for the actual router transition first.
   await page.waitForURL(url=>url.pathname==="/"&&url.hash==="");
   await page.locator('.bp-brand[aria-current="page"]').waitFor();
   await page.getByRole("heading",{name:"Recover failed CI with a reviewable plan."}).waitFor();
   assert.equal(await page.getByRole("link",{name:"Base64 Ops home"}).getAttribute("aria-current"),"page");
   assert.equal(await simulatorLink.getAttribute("aria-current"),null);
   await page.screenshot({path:join(artifacts,"editorial-entry-"+width+".png"),animations:"disabled"});
   assert.ok((await preview.locator("summary").boundingBox()).height>=44);
   await preview.locator("summary").focus();
   await preview.locator("summary").press("Enter");
   assert.equal(await preview.locator("dd code").count(),2);
   for(const code of await preview.locator("dd code").allTextContents())assert.match(code,/^[a-f0-9]{64}$/);
   await preview.locator("summary").press("Enter");
   const primary=page.getByRole("link",{name:"Open repository workspace",exact:true});
   assert.equal(await primary.getAttribute("href"),"/sign-in?redirect=%2Fnew");
   // The public root deliberately has no Clerk provider. A protected entry
   // must reload the document before the auth boundary, not throw useAuth.
   await primary.focus(); await primary.press("Enter");
   await page.waitForURL(url=>url.pathname==="/sign-in"&&url.searchParams.get("redirect")==="/new");
   await page.getByRole("heading",{name:"Authentication is not configured"}).waitFor();
   await page.goBack();
   await page.getByRole("heading",{name:"Recover failed CI with a reviewable plan."}).waitFor();
   for(const [label,target] of [["Private workspace","/new"],["Capacity planning","/planner"],["Recovery desk","/incidents"]]){
     const link=workspaceNav.getByRole("link",{name:label,exact:true});
     assert.equal(await link.getAttribute("href"),"/sign-in?redirect="+encodeURIComponent(target));
     await link.focus(); await link.press("Enter");
     await page.waitForURL(url=>url.pathname==="/sign-in"&&url.searchParams.get("redirect")===target);
     await page.getByRole("heading",{name:"Authentication is not configured"}).waitFor();
     await page.goBack();
     await page.getByRole("heading",{name:"Recover failed CI with a reviewable plan."}).waitFor();
   }
   const cta=page.getByRole("link",{name:"Compare local workflow files",exact:true});
   await cta.focus();
   assert.equal(await cta.getAttribute("href"),"/source-graph/compare");
   await cta.press("Enter");
   await page.getByRole("heading",{name:"Review what changed."}).waitFor();
   await page.goBack();
   await page.getByRole("heading",{name:"CI Flight Recorder · Local simulator"}).waitFor();
   assert.equal(await page.getByRole("link",{name:"Recovery desk",exact:true}).getAttribute("href"),"/sign-in?redirect=%2Fincidents");
   await page.screenshot({path:join(artifacts,`flight-recorder-first-screen-${width}.png`),animations:"disabled"});
   const panel=page.locator(".ws-dependency-plan");
   const summary=panel.locator("summary");
   await summary.waitFor({state:"visible",timeout:30000});
   assert.equal(await panel.getAttribute("open"),null);
   await summary.focus();
   await summary.press("Enter");
   assert.notEqual(await panel.getAttribute("open"),null);
   const font=await panel.evaluate(async el=>{
      await document.fonts.ready;
      return {family:getComputedStyle(el).fontFamily,loaded:[...document.fonts].some(face=>face.family.includes("Geist")&&face.status==="loaded")};
   });
   assert.ok(font.family.includes("Geist")&&font.loaded,`${width}: locally bundled Geist must load`);
   const words=await panel.innerText();
   for(const expected of ["2 levels","3 draft jobs","Level 1","Level 2","After Lint, Test suite","No upstream check","not a synchronized schedule"])
    assert.ok(words.includes(expected),`${width}: missing ${expected}`);
   const geometry=await panel.evaluate(el=>({panel:el.clientWidth,panelContent:el.scrollWidth,
      page:document.documentElement.clientWidth,pageContent:document.documentElement.scrollWidth}));
   assert.ok(geometry.panelContent<=geometry.panel+1,`${width}: panel horizontal overflow ${JSON.stringify(geometry)}`);
   assert.ok(geometry.pageContent<=geometry.page+1,`${width}: page horizontal overflow ${JSON.stringify(geometry)}`);
   await panel.screenshot({path:join(artifacts,`dependency-${width}.png`),animations:"disabled"});
   await page.screenshot({path:join(artifacts,`workflow-viewport-${width}.png`),animations:"disabled"});
   // Company-standard conflict must remain a draft block, not a success state.
   const max=page.locator("#ws-policy-max");
   await max.selectOption("0");
   await panel.getByText("Company standard blocks export. These are proposed dependencies only.",{exact:true}).waitFor({state:"visible"});
   await max.selectOption("2");
   assert.equal(await panel.getByText("Company standard blocks export. These are proposed dependencies only.",{exact:true}).count(),0);
   // Editing the visual graph invalidates the explanation immediately.
   await page.getByRole("button",{name:"Remove connection Install dependencies to Lint",exact:true}).click();
   await panel.getByText("Fix the graph connections to see a draft dependency plan.",{exact:true}).waitFor({state:"visible"});
   assert.equal(await panel.getByRole("list",{name:"Check dependency levels"}).count(),0);
   await page.getByRole("combobox",{name:"From",exact:true}).selectOption("setup");
   await page.getByRole("combobox",{name:"To",exact:true}).selectOption("lint");
   await page.getByRole("button",{name:"Connect",exact:true}).click();
   await panel.getByText("After Lint, Test suite",{exact:true}).waitFor({state:"visible"});
   // The new public first screen retains the actual simulator and result states.
   await page.getByRole("button",{name:"Simulate run",exact:true}).click();
   await page.getByRole("button",{name:"Event stream",exact:true}).waitFor({state:"visible"});
   assert.equal(await page.getByRole("button",{name:"Event stream",exact:true}).getAttribute("aria-pressed"),"true");
   // Collapsing by keyboard hides the result and never requires a network request.
   await summary.focus();
   await summary.press("Enter");
   assert.equal(await panel.getAttribute("open"),null);
   // Real source graph is local-only; actual graph edit, diff and import workflow.
   await publicNav.getByRole("link",{name:"Source graph",exact:true}).click();
   await page.getByRole("heading",{name:"Make the dependency visible."}).waitFor();
   await page.getByText("No source loaded",{exact:true}).waitFor();
   assert.equal(await page.getByRole("button",{name:"Preview dependency",exact:true}).count(),0);
   await page.getByText("Optional example",{exact:true}).click();
   await page.getByRole("button",{name:"Load fixture",exact:true}).click();
   const sourceConsent=page.getByRole("checkbox",{name:"Public or authorized redacted workflow only"});
   const sourceInput=page.locator('input[type="file"]');
   const sourceHelp=page.locator("#sg-import-help");
   assert.equal(await sourceInput.isEnabled(),false);
   assert.equal(await sourceInput.getAttribute("aria-describedby"),"sg-import-help");
   assert.equal(await sourceConsent.getAttribute("aria-describedby"),"sg-import-help");
   assert.match(await sourceHelp.innerText(),/Check the consent box to unlock file import.*no upload or CI execution/);
   await sourceConsent.focus();await sourceConsent.press("Space");
   assert.equal(await sourceInput.isEnabled(),true);
   assert.match(await sourceHelp.innerText(),/Choose a 1–64 KB YAML file/);
   await sourceConsent.press("Space");
   assert.equal(await sourceInput.isEnabled(),false);
   assert.match(await sourceHelp.innerText(),/Check the consent box/);
   await page.screenshot({path:join(artifacts,"source-graph-before-"+width+".png"),animations:"disabled"});
   const originalNeeds=page.getByRole("region",{name:"Original declared prerequisites"});
   assert.match(await originalNeeds.innerText(),/None/);
   assert.equal(await page.getByRole("region",{name:"Candidate prerequisites, not applied"}).count(),0);
   await page.getByRole("button",{name:"Preview dependency",exact:true}).click();
   await page.getByRole("heading",{name:"Candidate dependencies"}).waitFor();
   assert.match(await originalNeeds.innerText(),/None/);
   const candidateNeeds=page.getByRole("region",{name:"Candidate prerequisites, not applied"});
   assert.match(await candidateNeeds.innerText(),/lint Added/);
   assert.match(await candidateNeeds.innerText(),/1 prerequisite/);
   assert.equal(await page.getByRole("button",{name:/test Line.*1 prerequisite/}).count(),1);
   const patch=page.getByLabel("Exact candidate unified diff");
   assert.match(await patch.innerText(),/^\+    needs: \[lint\]/m);
   assert.match(await page.getByText("After:",{exact:false}).innerText(),/lint.*test.*build/);
   assert.equal(await page.getByRole("button",{name:"Download unified diff"}).isEnabled(),false);
   await page.getByRole("checkbox",{name:"I reviewed the candidate and will validate it separately before any use."}).check();
   assert.equal(await page.getByRole("button",{name:"Download unified diff"}).isEnabled(),true);
   const downloadPromise=page.waitForEvent("download");
   await page.getByRole("button",{name:"Download unified diff"}).click();
   const download=await downloadPromise;assert.equal(download.suggestedFilename(),"base64-source-review.patch");
   await page.screenshot({path:join(artifacts,"source-graph-after-"+width+".png"),animations:"disabled",fullPage:true});
   await page.getByRole("button",{name:"Discard candidate"}).click();
   await page.getByRole("heading",{name:"Original dependencies"}).waitFor();
   assert.equal(await page.getByLabel("Exact candidate unified diff").count(),0);
   assert.equal(await candidateNeeds.count(),0);
   assert.match(await originalNeeds.innerText(),/None/);
   // Revoking consent invalidates in-flight reads even if consent is checked again.
   const revokedFixture={name:"revoked.yml",mimeType:"text/yaml",buffer:Buffer.from("on: [push]\njobs: {revoked: {runs-on: ubuntu-latest, steps: [{run: echo fixture}]}}")};
   const rejectedFixture={...revokedFixture,name:"rejected.yml"};
   await page.evaluate(()=>{
     const descriptor=Object.getOwnPropertyDescriptor(File.prototype,"arrayBuffer");
     const original=File.prototype.arrayBuffer;
     const digestDescriptor=Object.getOwnPropertyDescriptor(SubtleCrypto.prototype,"digest");
     const originalDigest=SubtleCrypto.prototype.digest;
     window.__sourceRead={pending:null,digestCalls:0,restore:()=>{
       if(descriptor)Object.defineProperty(File.prototype,"arrayBuffer",descriptor);
       else delete File.prototype.arrayBuffer;
       Object.defineProperty(SubtleCrypto.prototype,"digest",digestDescriptor);
       delete window.__sourceRead;
     }};
     Object.defineProperty(SubtleCrypto.prototype,"digest",{...digestDescriptor,value:function(...args){
       window.__sourceRead.digestCalls++;
       return originalDigest.apply(this,args);
     }});
     Object.defineProperty(File.prototype,"arrayBuffer",{configurable:true,writable:true,value:function(){
       if(!["revoked.yml","rejected.yml"].includes(this.name))return original.call(this);
       return new Promise((resolve,reject)=>{
         window.__sourceRead.pending={name:this.name,release:async(fail)=>{
           window.__sourceRead.pending=null;
           if(fail)reject(new Error("Deferred synthetic rejection"));
           else resolve(await original.call(this));
           await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
         }};
       });
     }});
   });
   try{
     await sourceConsent.check();
     await sourceInput.setInputFiles(revokedFixture);
     await page.waitForFunction(()=>window.__sourceRead.pending?.name==="revoked.yml");
     await page.getByText("No source loaded",{exact:true}).waitFor();
     await sourceConsent.focus();await sourceConsent.press("Space");
     assert.equal(await sourceInput.isEnabled(),false);
     await sourceConsent.press("Space");
     assert.equal(await sourceInput.isEnabled(),true);
     await page.evaluate(()=>window.__sourceRead.pending.release(false));
     assert.equal(await page.evaluate(()=>window.__sourceRead.digestCalls),0,"Revoked bytes must not be parsed and hashed");
     assert.equal(await page.getByRole("button",{name:/revoked Line/}).count(),0);
     assert.equal(await page.getByText("No source loaded",{exact:true}).count(),1);
     assert.equal(await patch.count(),0);
     assert.equal(await page.getByRole("button",{name:"Download review packet"}).count(),0);
     // The same bytes may be explicitly selected again under fresh consent.
     await sourceInput.setInputFiles(revokedFixture);
     await page.waitForFunction(()=>window.__sourceRead.pending?.name==="revoked.yml");
     await page.evaluate(()=>window.__sourceRead.pending.release(false));
     await page.getByRole("button",{name:/revoked Line/}).waitFor();
     await sourceConsent.focus();await sourceConsent.press("Space");
     assert.equal(await sourceInput.isEnabled(),false);
     assert.equal(await page.getByRole("button",{name:/revoked Line/}).count(),1);
     assert.match(await sourceHelp.innerText(),/loaded data stays until Load fixture/);
     await sourceConsent.press("Space");
     await sourceInput.setInputFiles(rejectedFixture);
     await page.waitForFunction(()=>window.__sourceRead.pending?.name==="rejected.yml");
     await sourceConsent.focus();await sourceConsent.press("Space");
     await page.evaluate(()=>window.__sourceRead.pending.release(true));
     assert.equal(await page.getByText("Deferred synthetic rejection",{exact:true}).count(),0);
     assert.equal(await page.getByText("No source loaded",{exact:true}).count(),1);
     assert.equal(await patch.count(),0);
     assert.equal(await sourceInput.isEnabled(),false);
   }finally{await page.evaluate(()=>window.__sourceRead.restore());}
   await page.getByRole("checkbox",{name:"Public or authorized redacted workflow only"}).check();
   await page.locator('input[type="file"]').setInputFiles({name:"demo.yml",mimeType:"text/yaml",buffer:Buffer.from("name: Read-only\non: [push]\njobs:\n  alpha:\n    runs-on: ubuntu-latest\n    steps: [{run: echo alpha}]\n  beta:\n    needs: alpha\n    runs-on: ubuntu-latest\n    steps: [{run: echo beta}]\n")});
   await page.getByText("View only:",{exact:false}).waitFor();
   assert.equal(await page.getByRole("button",{name:"Preview dependency"}).isEnabled(),false);
   assert.equal(await page.getByRole("button",{name:/alpha Line/}).count(),1);
   // Long, real-world-shaped identifiers must never overlap their source metadata.
   await page.locator('input[type="file"]').setInputFiles({name:"long-label.yml",mimeType:"text/yaml",buffer:Buffer.from("name: Read-only long identifiers\non: [push]\njobs:\n  llvm-independent-correctness:\n    runs-on: ubuntu-latest\n    steps: [{run: echo fixture}]\n  llvm-jit-runtime-smoke:\n    needs: llvm-independent-correctness\n    runs-on: ubuntu-latest\n    steps: [{run: echo fixture}]\n")});
   const longNode=page.getByRole("button",{name:/llvm-independent-correctness Line/});
   await longNode.waitFor();
   const boxes=await longNode.evaluate(node=>{const a=node.getBoundingClientRect(),b=node.querySelector("strong").getBoundingClientRect(),c=node.querySelector("small").getBoundingClientRect();return {nodeTop:a.top,nodeBottom:a.bottom,titleTop:b.top,titleBottom:b.bottom,captionTop:c.top,captionBottom:c.bottom};});
   assert.ok(boxes.titleTop>=boxes.nodeTop && boxes.titleBottom<=boxes.captionTop+1 && boxes.captionBottom<=boxes.nodeBottom,"Long node label overlaps metadata "+JSON.stringify(boxes));
   assert.equal(await longNode.getAttribute("title"),"llvm-independent-correctness");
   await longNode.click();
   await page.getByRole("heading",{name:"llvm-independent-correctness"}).waitFor();
   await page.screenshot({path:join(artifacts,"source-graph-long-label-"+width+".png"),animations:"disabled",fullPage:true});
   assert.equal(await page.getByRole("button",{name:"Preview dependency"}).isEnabled(),false);
   const sourceGeometry=await page.evaluate(()=>({page:document.documentElement.clientWidth,content:document.documentElement.scrollWidth}));
   assert.ok(sourceGeometry.content<=sourceGeometry.page+1,"Source graph horizontal overflow "+JSON.stringify(sourceGeometry));
   // Read-only compare is a distinct route: evidence, no execution or source edits.
   await page.getByRole("link",{name:"Compare revisions",exact:true}).click();
   await page.getByRole("heading",{name:"Review what changed."}).waitFor();
   await page.reload();
   await page.getByRole("heading",{name:"Review what changed."}).waitFor();
   assert.equal(await page.getByRole("button",{name:"Compare declared changes"}).isEnabled(),false);
   assert.match(await page.locator("#sc-compare-help").innerText(),/Confirm the authorized-file checkbox/);
   assert.equal(await page.locator('input[type=file]').first().isEnabled(),false);
   await page.getByRole("button",{name:"Load synthetic example"}).click();
   assert.match(await page.locator("#sc-compare-help").innerText(),/Both files are ready/);
   await page.getByRole("button",{name:"Compare declared changes"}).click();
   const compared=page.getByRole("region",{name:"Comparison result"});
   await compared.getByRole("heading",{name:"1 changed job",exact:true}).waitFor();
   await page.waitForFunction(()=>document.activeElement?.textContent==="1 changed job");
   const needs=compared.getByLabel("Declared prerequisite change");
   assert.match(await needs.innerText(),/Base needs\s+None/);
   assert.match(await needs.innerText(),/Candidate needs\s+lint/);
   await page.getByRole("button",{name:"Change inputs"}).click();
   await page.waitForFunction(()=>document.activeElement?.tagName==="H2"&&document.activeElement?.textContent?.startsWith("Base"));
   await page.getByRole("button",{name:"Compare declared changes"}).click();
   await page.waitForFunction(()=>document.activeElement?.textContent==="1 changed job");
   assert.match(await compared.innerText(),/lint .* test/);
   assert.match(await compared.innerText(),/Trigger declarations: Unchanged/);
   const downloadReceipt=page.getByRole("button",{name:"Download JSON receipt"});
   assert.equal(await downloadReceipt.isEnabled(),false);
   await page.getByRole("checkbox",{name:/I reviewed this local comparison/}).check();
   const receiptPending=page.waitForEvent("download");
   await downloadReceipt.click();
   const receipt=await receiptPending;
   assert.equal(receipt.suggestedFilename(),"base64-workflow-comparison.json");
   const receiptText=await readFile(await receipt.path(),"utf8");
   const receiptData=JSON.parse(receiptText);
   assert.equal(receiptData.executed,false);
   assert.equal(receiptData.providerVerified,false);
   assert.deepEqual(receiptData.edgesAdded,[{from:"lint",to:"test"}]);
   assert.doesNotMatch(receiptText,/echo fixture/);
   await page.screenshot({path:join(artifacts,"source-compare-"+width+".png"),animations:"disabled",fullPage:true});
   const comparisonGeometry=await page.evaluate(()=>({page:document.documentElement.clientWidth,content:document.documentElement.scrollWidth}));
   assert.ok(comparisonGeometry.content<=comparisonGeometry.page+1,"Comparison horizontal overflow "+JSON.stringify(comparisonGeometry));
   await page.getByRole("button",{name:"Clear files"}).click();
   assert.equal(await compared.count(),0);
   await page.getByRole("checkbox",{name:"Public or authorized redacted files only"}).check();
   const inputs=page.locator(".sc-files input[type=file]");
   await inputs.nth(0).setInputFiles({name:"review.yml",mimeType:"text/yaml",buffer:Buffer.from("on: [push]\njobs: {test: {runs-on: ubuntu-latest, steps: [{run: echo fixture}]}}")});
   await inputs.nth(1).setInputFiles({name:"review.yml",mimeType:"text/yaml",buffer:Buffer.from("on: [push]\njobs: [invalid]")});
   await page.getByRole("checkbox",{name:/These represent the same workflow/}).check();
   await page.getByRole("button",{name:"Compare declared changes"}).click();
   await compared.getByRole("heading",{name:"Analysis unknown"}).waitFor();
   await page.waitForFunction(()=>document.activeElement?.textContent==="Analysis unknown");
   assert.equal(await compared.getByLabel("Declared prerequisite change").count(),0);
   assert.match(await compared.innerText(),/Static comparison withheld/);
   assert.match(await compared.innerText(),/no runtime or dependent-job impact inferred/);
   // Empty recurrence has one sample action; keyboard focus follows removed controls.
   await page.getByRole("link",{name:"Recurrence",exact:true}).click();
   await page.getByRole("heading",{name:"No history loaded"}).waitFor();
   const sampleButton=page.getByRole("button",{name:/Explore sample history|Load sample history/});
   assert.equal(await sampleButton.count(),1);
   assert.equal(await page.getByRole("navigation",{name:"Workspace links"}).getByRole("link",{name:"Recurrence"}).getAttribute("aria-current"),"page");
   assert.equal(await page.locator(".cr").evaluate(el=>getComputedStyle(el).backgroundColor),"rgb(7, 15, 34)");
   assert.equal(await page.locator(".cr").evaluate(el=>getComputedStyle(el).color),"rgb(234, 242, 255)");
   assert.ok((await sampleButton.boundingBox()).height>=44);
   assert.match(await page.locator(".cr-empty").innerText(),/No history has been imported; nothing is connected or monitored/);
   assert.equal(await page.getByRole("button",{name:"Export handoff"}).isEnabled(),false);
   await page.screenshot({path:join(artifacts,"recurrence-empty-"+width+".png"),animations:"disabled",fullPage:true});
   await sampleButton.focus();await sampleButton.press("Enter");
   await page.waitForFunction(()=>document.activeElement?.textContent==="Synthetic history");
   assert.equal(await page.getByRole("button",{name:"Export handoff"}).isEnabled(),true);
   assert.equal(await sampleButton.count(),1);
   const recurrenceFocus=await page.evaluate(()=>({outline:getComputedStyle(document.activeElement).outlineStyle,color:getComputedStyle(document.activeElement).outlineColor}));
   assert.deepEqual(recurrenceFocus,{outline:"solid",color:"rgb(156, 200, 255)"});
   const recurrenceTable=await page.locator(".cr-table").evaluate(el=>({client:el.clientWidth,scroll:el.scrollWidth,page:document.documentElement.scrollWidth,viewport:document.documentElement.clientWidth}));
   assert.ok(recurrenceTable.page<=recurrenceTable.viewport+1,`Loaded recurrence overflow ${JSON.stringify(recurrenceTable)}`);
   if(width<=390)assert.ok(recurrenceTable.scroll>recurrenceTable.client,`Expected table-only mobile scroll ${JSON.stringify(recurrenceTable)}`);
   await page.screenshot({path:join(artifacts,"recurrence-sample-"+width+".png"),animations:"disabled",fullPage:true});
   const clearHistory=page.getByRole("button",{name:"Clear",exact:true});
   await clearHistory.focus();await clearHistory.press("Enter");
   await page.waitForFunction(()=>document.activeElement?.textContent?.trim()==="Explore sample history");
   assert.equal(await sampleButton.count(),1);
   assert.equal(await page.getByRole("button",{name:"Export handoff"}).isEnabled(),false);
   const recurrenceGeometry=await page.evaluate(()=>({page:document.documentElement.clientWidth,content:document.documentElement.scrollWidth}));
   assert.ok(recurrenceGeometry.content<=recurrenceGeometry.page+1,`Recurrence horizontal overflow ${JSON.stringify(recurrenceGeometry)}`);
   assert.deepEqual(unexpected,[],`${width}: unexpected non-local browser requests blocked`);
   assert.ok(blockedLegacyStyles.length<=1,`${width}: repeated legacy stylesheet request`);
   console.log(`${width}px: legacy Inter stylesheet attempts blocked: ${blockedLegacyStyles.length}; bundled Geist loaded`);
   assert.deepEqual(errors,[],`${width}: page errors`);
   console.log(`${width}px: keyboard disclosure, graph invalidation/recovery, standard gate, overflow, no external fetches passed`);
  }finally{await context.close()}
 }
}finally{await browser.close()}
