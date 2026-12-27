import assert from "node:assert/strict";
import {createDictation,browserRecognition} from "../src/components/chat/local-dictation.ts";
let count=0;const check=(fn)=>{fn();count++};
function fixture({availability="available",deferred=false,local=true,sticky=false}={}){
 let instance=null,resolve=null,timer=null,activeScope=true;const drafts=[],states=[],calls=[];
 class Mock {
  static available(options){calls.push(options);return deferred?new Promise(r=>resolve=r):Promise.resolve(availability)}
  constructor(){instance=this;if(local)Object.defineProperty(this,"processLocally",{get:()=>sticky?false:this.local,set:v=>{this.local=v}})}
  start(){calls.push("start")}
  stop(){calls.push("stop")}
  abort(){calls.push("abort")}
 }
 const controller=createDictation({onDraft:text=>drafts.push(text),onState:state=>states.push(state),clock:{set:(cb,ms)=>{check(()=>assert.equal(ms,30000));timer=cb;return 1},clear:()=>{timer=null}}});
 return {controller,Mock,drafts,states,calls,get instance(){return instance},start:()=>controller.start(Mock,()=>activeScope),resolve:status=>resolve(status),timeout:()=>timer?.(),scopeLost:()=>activeScope=false};
}
const result=(text,isFinal=true,index=0)=>({resultIndex:index,results:Array.from({length:index+1},(_,i)=>i===index?{0:{transcript:text},isFinal}:{isFinal:false})});
{
 const f=fixture();await f.start();
 check(()=>assert.deepEqual(f.calls[0],{langs:["en-US"],processLocally:true}));
 check(()=>assert.equal(f.instance.processLocally,true));
 check(()=>assert.equal(f.instance.lang,"en-US"));
 check(()=>assert.equal(f.instance.interimResults,false));
 check(()=>assert.equal(f.states.at(-1).phase,"listening"));
 f.instance.onresult(result("ignore interim",false));f.instance.onresult(result("review tests"));f.instance.onresult(result("in this repo",true,1));
 check(()=>assert.deepEqual(f.drafts,[]));
 f.controller.stop();check(()=>assert.equal(f.calls.at(-1),"stop"));f.instance.onend();
 check(()=>assert.deepEqual(f.drafts,["review tests in this repo"]));
 check(()=>assert.equal(f.states.at(-1).phase,"idle"));
 check(()=>assert.equal(f.instance.onresult,null));
}
for(const availability of ["unavailable","downloadable","downloading","unknown"]){
 const f=fixture({availability});await f.start();
 check(()=>assert.equal(f.states.at(-1).phase,"unavailable"));
 check(()=>assert.equal(f.instance,null));
 check(()=>assert.deepEqual(f.drafts,[]));
}
for(const cfg of [{local:false},{sticky:true}]){
 const f=fixture(cfg);await f.start();check(()=>assert.equal(f.states.at(-1).phase,"unavailable"));
 check(()=>assert.ok(!f.calls.includes("start")));check(()=>assert.deepEqual(f.drafts,[]));
}
{
 const f=fixture();await f.start();const staleEnd=f.instance.onend;const staleResult=f.instance.onresult;
 f.controller.cancel();staleResult(result("do not append"));staleEnd();
 check(()=>assert.deepEqual(f.drafts,[]));check(()=>assert.equal(f.calls.at(-1),"abort"));
}
{
 const f=fixture({deferred:true}),p=f.start();f.controller.dispose();f.resolve("available");await p;
 check(()=>assert.equal(f.instance,null));check(()=>assert.deepEqual(f.drafts,[]));
}
{
 const f=fixture();await f.start();f.instance.onresult(result("discard timeout"));const stale=f.instance.onend;f.timeout();stale();
 check(()=>assert.equal(f.states.at(-1).phase,"error"));check(()=>assert.deepEqual(f.drafts,[]));check(()=>assert.equal(f.calls.at(-1),"abort"));
}
{
 const f=fixture();await f.start();f.scopeLost();f.instance.onresult(result("stale repo"));f.instance.onend();f.controller.dispose();
 check(()=>assert.deepEqual(f.drafts,[]));check(()=>assert.equal(f.calls.at(-1),"abort"));
}
{
 const f=fixture();await f.start();f.instance.onresult(result("discard error"));f.instance.onerror({});
 check(()=>assert.deepEqual(f.drafts,[]));check(()=>assert.equal(f.states.at(-1).phase,"error"));
}
{
 const f=fixture();await f.start();f.instance.onresult(result("x".repeat(5000)));f.instance.onend();
 check(()=>assert.equal(f.drafts[0].length,4000));
}
check(()=>assert.equal(browserRecognition(),null)); // SSR/insecure Node environment
console.log(`Local dictation: ${count} mocked browser/clock checks passed. No microphone or provider used.`);
