// Owner-bound snapshot requests. The JWT subject check is a client-side race
// guard only; server verification/tenant checks remain authoritative.
export type WorkflowScope={accountId:string;sessionOwnerId:string;slugId:string;branches:string[]};
export function assertWorkflowScope(value:unknown,scope:WorkflowScope){
 if (!value||typeof value!=="object"||
     !("accountId" in value)||value.accountId!==scope.accountId||
     !("sessionOwnerId" in value)||value.sessionOwnerId!==scope.sessionOwnerId||
     !("slugId" in value)||value.slugId!==scope.slugId||
     !("branch" in value)||typeof value.branch!=="string"||!scope.branches.includes(value.branch))
   throw Error("Repository session account or expected branch changed.");
}
export function assertWorkflowToken(token:string|null,scope:WorkflowScope):asserts token is string{
 try{
  if(!token||!scope.accountId||!scope.sessionOwnerId||!scope.slugId||scope.branches.length===0)throw Error();
  const parts=token.split(".");
  if(parts.length!==3)throw Error();
  const raw=parts[1].replace(/-/g,"+").replace(/_/g,"/");
  const payload=JSON.parse(atob(raw));
  if(payload.sub!==scope.accountId)throw Error();
 }catch{throw Error("Repository session account changed.");}
}
export async function requestWorkflowSnapshot(base:string|undefined,scope:WorkflowScope,getToken:()=>Promise<string|null>,suffix:string,params?:URLSearchParams,request:typeof fetch=fetch){
 if(!base)throw Error("Repository source unavailable.");
 const token=await getToken();
 assertWorkflowToken(token,scope);
 const response=await request(base.replace(/\/$/,"")+"/session/"+encodeURIComponent(scope.slugId)+"/code/"+suffix+(params?"?"+params:""),{
  headers:{Authorization:`Bearer ${token}`},credentials:"omit",cache:"no-store"
 });
 if(!response.ok)throw Error("Repository source unavailable.");
 const result:unknown=await response.json();
 assertWorkflowScope(result,scope);
 return result;
}

// These POSTs carry proposed assumptions only. They are read-only scoped review
// endpoints; no provider action, execution, approval or persistent write.
export async function requestWorkflowReview(base:string|undefined,scope:WorkflowScope,getToken:()=>Promise<string|null>,suffix:"workflow-simulation"|"workflow-node-proposal"|"infrastructure"|"kubernetes-infrastructure",body:unknown,signal?:AbortSignal,request:typeof fetch=fetch){
 if(!base)throw Error("Repository review unavailable.");
 const token=await getToken();assertWorkflowToken(token,scope);
 if(signal?.aborted)throw Error("Repository review superseded.");
 const response=await request(base.replace(/\/$/,"")+"/session/"+encodeURIComponent(scope.slugId)+"/code/"+suffix,{
  method:"POST",headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},credentials:"omit",cache:"no-store",signal,body:JSON.stringify(body)
 });
 if(!response.ok)throw Error("Exact-revision review unavailable. Check the ready repository index, current source evidence and supported workflow declaration; no change was made.");
 const result:unknown=await response.json();assertWorkflowScope(result,scope);return result;
}
