import {useState,useRef} from "react";
import {createRoot} from "react-dom/client";
import {useIndexOutcome} from "../src/hooks/use-index-outcome";
import {matchingRecord,type IndexTarget,type IndexRecord,type IndexIO} from "../src/lib/index-outcome";
import "../src/index.css";

const target:IndexTarget={slugId:"fixture-slug",ownerId:"owner-fixture",repoUrl:"https://github.com/example/repo.git",branch:"main",existing:false};
const record:IndexRecord={_id:"fixture-session",slugId:target.slugId,userId:target.ownerId,repoUrl:target.repoUrl,defaultBranch:"main",indexStatus:"ready",indexedAt:"2026-12-31T12:00:00Z"};
type Mode="delayed"|"mismatch"|"denied"|"stale"|"rejected";
function Case({mode}:{mode:Mode}){
 const posts=useRef(0),reads=useRef(0),[counts,setCounts]=useState({posts:0,reads:0}),[ready,setReady]=useState("");
 const current={...target,existing:mode==="stale"};
 const io:IndexIO={
  async post(){posts.current++;setCounts({posts:posts.current,reads:reads.current});if(mode==="rejected")throw Object.assign(new Error("Request denied"),{response:{status:403}});throw Object.assign(new Error("Timeout"),{code:"ECONNABORTED"});},
  async read(){reads.current++;setCounts({posts:posts.current,reads:reads.current});
   if(mode==="denied")return {kind:"denied"};
   if(mode==="mismatch")return matchingRecord(current,[{...record,userId:"other-account"}]);
   if(mode==="stale")return matchingRecord(current,[reads.current<=2?record:{...record,indexedAt:"2026-12-31T12:01:00Z"}]);
   return matchingRecord(current,[reads.current===1?{...record,indexStatus:"indexing",indexedAt:null}:record]);
  }
 };
 const outcome=useIndexOutcome("fixture-account",io,t=>setReady(t.slugId));
 return <section aria-label="Synthetic index outcome" style={{padding:20,maxWidth:680,margin:"auto"}}>
 <p>POST count: {counts.posts}</p><p>GET count: {counts.reads}</p>
 <button type="button" disabled={outcome.locked} onClick={()=>void outcome.start(current)}>Reindex (synthetic)</button>
 {outcome.state.canCheck&&<button type="button" disabled={outcome.state.phase==="checking"} onClick={()=>void outcome.check()}>Check index status</button>}
 <p role="status">{outcome.state.message}</p><p>State: {outcome.state.phase}</p><p>Ready route: {ready||"none"}</p>
 </section>;
}
function App(){const [mode,setMode]=useState<Mode>("delayed");return <main style={{padding:20}}><h1>Synthetic index outcome fixture</h1><label>Scenario<select value={mode} onChange={e=>setMode(e.target.value as Mode)}>{["delayed","mismatch","denied","stale","rejected"].map(v=><option key={v}>{v}</option>)}</select></label><Case key={mode} mode={mode}/></main>}
createRoot(document.getElementById("root")!).render(<App/>);
