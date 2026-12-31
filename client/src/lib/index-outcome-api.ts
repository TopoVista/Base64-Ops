import API from "./axios-client";
import {reindexSessionRag} from "./api";
import {matchingRecord,repoIdentity,type IndexIO} from "./index-outcome";

export function makeIndexIO(getToken:()=>Promise<string|null>):IndexIO {
 return {
  async post(target,signal){
   const token=await getToken();
   if(!token||signal.aborted)throw Object.assign(new Error("Sign-in unavailable. No reindex request was sent."),{response:{status:401}});
   return reindexSessionRag(target.slugId,{repoUrl:target.repoUrl,defaultBranch:target.branch},{token,signal});
  },
  async read(target,signal){
   const identity=repoIdentity(target.repoUrl);
   if(!identity)return {kind:"mismatch"};
   try{
    const token=await getToken();if(!token||signal.aborted)return {kind:"denied"};
    // List metadata only. Exact session detail can optionally refresh GitHub CI.
    // This bounded tenant-scoped GET never starts an index, clone, or agent.
    const config={params:{search:identity.split("/").at(-1),pageSize:100,pageNumber:1},signal,_base64FreshToken:token,_base64AuthRetried:true};
    const response=await API.get("/session/all",config);
    return matchingRecord(target,response.data?.sessions);
   }catch(error){
    const status=(error as {response?:{status?:number}})?.response?.status;
    return {kind:status===401||status===403?"denied":"unavailable"};
   }
  }
 };
}
