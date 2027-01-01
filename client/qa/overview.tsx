import { useState } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { Overview } from "../src/pages/session";
import type { SingleSessionResponse } from "../src/types/session.type";
import type { ApprovalRequest } from "../src/types/agent.type";
import "../src/index.css";
const pending: ApprovalRequest = {id:"qa-pending",action:"review",summary:"Review proposed workflow correction",args:{},risk:"approval_required",riskLevel:"medium",status:"pending"};
const data: SingleSessionResponse = {
  session:{_id:"qa",userId:"qa",slugId:"fixture",title:"Synthetic repository",boxId:null,repoUrl:"https://example.invalid/sample",repoName:"example/sample",defaultBranch:"main",branchName:"main",indexStatus:"ready",status:"active",createdAt:"",updatedAt:""},
  messages:[],
  commandCenter:{
    repository:{name:"example/sample",commit_sha:"94c99a6e08db1234567890123456789012345678"},
    ci:{run_id:1001,workflow_name:"CI Regression Gate",head_sha:"e85baba724e21234567890123456789012345678",current_head_sha:"74a22222ab331234567890123456789012345678",applicability:"current",failed_jobs:[{name:"Frontend TypeScript & Production Build",failed_step:"Run tests"}],limitations:[]},
    investigation:{run_id:"qa-run",status:"awaiting_approval",summary:"The recorded investigation proposed a workflow correction. No active approval can be inferred from the saved snapshot.",evidence_ids:[],hypotheses:[],limitations:[]},
    approvals:[pending],
  },
};
function App() {
  const [scenario,setScenario]=useState("pending");
  const [theme,setTheme]=useState("dark");
  const approvals=scenario==="pending" ? [pending] : scenario==="terminal" ? [{...pending,status:"approved" as const}] : scenario==="absent" ? undefined : [{...pending,status:undefined}];
  return <div className={theme+" min-h-screen bg-background text-foreground"}><MemoryRouter>
    <div className="flex flex-wrap items-center gap-2 p-4">
      <label>Scenario<select value={scenario} onChange={e=>setScenario(e.target.value)}>{["pending","terminal","absent","legacy"].map(v=><option key={v}>{v}</option>)}</select></label>
      <label>Theme<select value={theme} onChange={e=>setTheme(e.target.value)}>{["dark","light"].map(v=><option key={v}>{v}</option>)}</select></label>
    </div>
    <main className="flex h-full min-h-0 w-full flex-col overflow-hidden" aria-label="Synthetic Overview">
      <div className="min-h-0 flex-1 overflow-y-auto"><Overview data={{...data,commandCenter:{...data.commandCenter,approvals}}}/></div>
    </main>
  </MemoryRouter></div>;
}
createRoot(document.getElementById("root")!).render(<App />);
