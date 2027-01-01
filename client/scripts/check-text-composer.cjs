// Verify the actual text-only composer without browser APIs, network or credentials.
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const vm=require("node:vm");
const ts=require("typescript");
const react=require("react");
const {renderToStaticMarkup}=require("react-dom/server");
const source=fs.readFileSync(path.join(__dirname,"../src/components/chat/chat-input.tsx"),"utf8");
const code=ts.transpileModule(source,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const exports_={};
const Inert=({children})=>react.createElement("div",null,children);
const Button=({children,disabled,"aria-label":label})=>react.createElement("button",{disabled,"aria-label":label},children);
const Textarea=({value,placeholder})=>react.createElement("textarea",{defaultValue:value,placeholder});
const icon=()=>null;
function imports(name){
 if(name==="react"||name==="react/jsx-runtime")return require(name);
 if(name==="../ui/button")return {Button};
 if(name==="../ui/textarea")return {Textarea};
 if(name==="../ui/spinner")return {Spinner:icon};
 if(name==="../ai-elements/prompt-input")return Object.fromEntries(["PromptInputSelect","PromptInputSelectContent","PromptInputSelectItem","PromptInputSelectTrigger","PromptInputSelectValue"].map(k=>[k,Inert]));
 if(name==="lucide-react")return {GitBranch:icon,ShieldCheck:icon,Square:icon,Terminal:icon,Zap:icon};
 if(name==="sonner")return {toast:{message(){},error(){}}};
 if(name==="@/lib/api")return {connectGithub(){throw Error("No external call expected")}};
 if(name==="@/assets/github.svg")return {default:"fixture.svg"};
 if(name==="@/components/clerk-token-provider")return {useClerkApiToken:()=>({isReady:true,hasToken:true})};
 throw Error("Unexpected dependency "+name);
}
vm.runInNewContext(code,{exports:exports_,require:imports});
const props={status:"ready",repo:{value:"fixture/repository",defaultBranch:"main"},branchName:"main",approvals:[],isGithubConnected:true,isFetchingRepos:false,repoOptions:[{value:"fixture/repository",label:"Fixture",defaultBranch:"main"}],onRefreshRepos(){},onSubmit(){},onStop(){},onRepoChange(){},onApprovalDecision(){},onReindex(){},isReindexing:false,isSessionReady:true};
const render=(overrides={})=>renderToStaticMarkup(react.createElement(exports_.default,{...props,...overrides}));
let count=0;const check=f=>{f();count++};
let html=render();
check(()=>assert.match(html,/<textarea[^>]+placeholder="Ask for a repo diagnosis/));
check(()=>assert.match(html,/aria-label="Run repository investigation"/));
check(()=>assert.match(html,/Reindex RAG \(lexical\)/));
check(()=>assert.match(html,/Recorded branch: main/));
check(()=>assert.match(html,/Remote freshness not verified/));
const first=render({branchName:null,isSessionReady:false});
check(()=>assert.match(first,/Prepare repository \(lexical\)/));
check(()=>assert.match(first,/Listed default branch: main/));
const unknown=render({branchName:null,isSessionReady:false,repoOptions:[]});
check(()=>assert.match(unknown,/Default branch unverified \(request uses main\)/));
check(()=>assert.doesNotMatch(html,/Dictate|voice input|speech recognition|microphone/i));
html=render({status:"streaming"});
check(()=>assert.match(html,/Stop/));
check(()=>assert.match(html,/<button disabled="" aria-label="Run repository investigation"/));
html=render({approvals:[{status:"pending",action:"review",summary:"Fixture review"}]});
check(()=>assert.match(html,/Approval required: review/));
check(()=>assert.match(html,/aria-label="Approve this action"/));
check(()=>assert.match(html,/aria-label="Reject this proposed action"/));
check(()=>assert.match(html,/<button disabled="" aria-label="Run repository investigation"/));
html=render({isDemo:true});
check(()=>assert.match(html,/<button disabled="" aria-label="Run repository investigation"/));
html=render({repo:null,isGithubConnected:false});
check(()=>assert.match(html,/Connect GitHub/));
check(()=>assert.match(html,/<button disabled="" aria-label="Run repository investigation"/));
html=render({indexLocked:true,canCheckIndex:true,indexStatusMessage:"Index outcome is not confirmed"});
check(()=>assert.match(html,/Check index status/));
check(()=>assert.match(html,/<button disabled="" aria-label="Run repository investigation"/));
check(()=>assert.match(source,/event\.metaKey \|\| event\.ctrlKey/));
check(()=>assert.match(source,/onSubmit\(trimmed\)/));
check(()=>assert.match(source,/if \(isDemo \|\| !repo \|\| isWorking \|\| pendingApproval \|\| indexLocked\) return/));
function scan(dir){
 for(const d of fs.readdirSync(dir,{withFileTypes:true})){
  const file=path.join(dir,d.name);
  if(d.isDirectory())scan(file);
  else if(/\.(tsx?|jsx?)$/.test(file)){
   const text=fs.readFileSync(file,"utf8");
   assert.doesNotMatch(text,/SpeechRecognition|webkitSpeechRecognition|LocalDictationButton|Dictate locally|Optional English voice input/i,file);
  }
 }
}
scan(path.join(__dirname,"../src"));count++;
const apiText=fs.readFileSync(path.join(__dirname,"../src/lib/api.ts"),"utf8");
const start=apiText.indexOf("export const reindexSessionRag"),end=apiText.indexOf("export const getSessionRagSources",start);
assert.ok(start>=0&&end>start);
const lexicalCode=ts.transpileModule(apiText.slice(start,end),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const lexicalExports={},requests=[];
let response={data:{success:true,lexicalOnly:true,vectorIndexed:false,indexed:1,status:"ready"}};
const backend={post:async (url,payload)=>{requests.push({url,payload});if(response instanceof Error)throw response;return response;}};
vm.runInNewContext(lexicalCode,{exports:lexicalExports,API:backend,isAxiosError:e=>!!e.response});
(async()=>{
 const reindex=lexicalExports.reindexSessionRag;
 assert.equal((await reindex("fixture")).lexicalOnly,true);
 assert.equal(requests[0].url,"/session/fixture/rag/reindex-lexical");
 assert.equal(requests[0].payload.lexicalOnly,true);
 response=Object.assign(new Error("Not Found"),{response:{status:404}});
 await assert.rejects(reindex("fixture"),/No legacy reindex was attempted/);
 assert.equal(requests.length,2);
 response={data:{success:true,indexed:1,vectorIndexed:true}};
 await assert.rejects(reindex("fixture"),/did not confirm lexical-only/);
 assert.equal(requests.length,3);
 assert.ok(requests.every(r=>r.url.endsWith("/rag/reindex-lexical")));
 const statusSource=fs.readFileSync(path.join(__dirname,"../src/lib/index-outcome.ts"),"utf8");
 const statusExports={};vm.runInNewContext(ts.transpileModule(statusSource,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports:statusExports,URL});
 const {matchingRecord,classifyRecord,definitePostRejection}=statusExports;
 const target={slugId:"slug",ownerId:"owner",repoUrl:"https://github.com/example/repo.git",branch:"main",existing:false};
 const row={_id:"session",slugId:"slug",userId:"owner",repoUrl:"https://github.com/example/repo.git",defaultBranch:"main",indexStatus:"ready",indexedAt:"2026-12-31T12:00:00Z"};
 assert.equal(matchingRecord(target,[row]).kind,"found");
 assert.equal(matchingRecord(target,[]).kind,"missing");
 for(const mismatch of [{userId:"other"},{repoUrl:"https://github.com/example/another.git"},{defaultBranch:"other"},{_id:""},{repoUrl:"https://other.example/example/repo.git"}]){
  assert.equal(matchingRecord(target,[{...row,...mismatch}]).kind,"mismatch");
 }
 assert.equal(matchingRecord(target,[row,row]).kind,"mismatch");
 assert.equal(classifyRecord(target,{kind:"found",record:row},null).phase,"ready");
 assert.equal(classifyRecord(target,{kind:"found",record:{...row,indexedAt:null}},null).phase,"unknown");
 assert.equal(classifyRecord({...target,existing:true},{kind:"found",record:row},row).phase,"unknown");
 assert.equal(classifyRecord({...target,existing:true},{kind:"found",record:{...row,indexedAt:"2026-12-31T12:01:00Z"}},row).phase,"ready");
 assert.equal(classifyRecord({...target,existing:true},{kind:"found",record:{...row,_id:"new",indexedAt:"2026-12-31T12:01:00Z"}},row).phase,"blocked");
 assert.equal(classifyRecord(target,{kind:"denied"},null).phase,"blocked");
 assert.equal(classifyRecord(target,{kind:"unavailable"},null).phase,"unknown");
 assert.equal(definitePostRejection({response:{status:403}}),true);
 assert.equal(definitePostRejection({cause:{response:{status:404}}}),true);
 for(const uncertain of [{code:"ECONNABORTED"},{response:{status:408}},{response:{status:503}}])assert.equal(definitePostRejection(uncertain),false);
 console.log("Pure status policy checks: owner/repo/branch/slug, stale and unknown, explicit refusal or timeout.");
 console.log("Text-only composer: "+count+" SSR and source checks passed; lexical endpoint explicitly confirmed or failed closed without fallback.");
})().catch(e=>{console.error(e);process.exitCode=1;});
