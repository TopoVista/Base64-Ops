import {createRoot} from "react-dom/client";
import {RepositoryWorkflowPlayground} from "../src/pages/session/repository-workflow-playground-view";
import type {SessionRecord} from "../src/types/session.type";
import "../src/index.css";
import "../src/flight-shell.css";

const root=createRoot(document.getElementById("root")!);
type Scope={repository:string;accountId:string;sessionId:string;sessionOwnerId:string;slugId:string;branch:string};
Object.assign(window,{mountLocal:(s:Scope,subject=s.accountId)=>{
  const session={_id:s.sessionId,userId:s.sessionOwnerId,slugId:s.slugId,repoUrl:"https://github.com/"+s.repository,
    defaultBranch:s.branch,branchName:s.branch} as SessionRecord;
  const getToken=async()=>"fixture."+btoa(JSON.stringify({sub:subject}))+".fixture";
  root.render(<main className="mx-auto max-w-6xl py-4">
    <p className="mx-6 text-xs text-muted-foreground">Local review · synthetic session · public Git evidence</p>
    <RepositoryWorkflowPlayground key={JSON.stringify([s,subject])} session={session} accountId={s.accountId} getToken={getToken}/>
  </main>);
}});
