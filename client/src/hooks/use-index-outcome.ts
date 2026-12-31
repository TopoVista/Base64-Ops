import {useLayoutEffect,useRef,useState} from "react";
import {classifyRecord,definitePostRejection,repoIdentity,type IndexIO,type IndexRecord,type IndexTarget} from "../lib/index-outcome";
type Phase="idle"|"sending"|"checking"|"unknown"|"blocked"|"ready"|"empty"|"failed";
type State={scope:string;phase:Phase;message:string;record?:IndexRecord;target?:IndexTarget;canCheck:boolean};
type Pending={target:IndexTarget;baseline:IndexRecord|null;scope:string};
const initial=(scope:string):State=>({scope,phase:"idle",message:"",canCheck:false});
export function useIndexOutcome(scope:string,io:IndexIO,onReady:(target:IndexTarget,record:IndexRecord)=>void){
 const [stored,setStored]=useState<State>(()=>initial(scope));
 const pending=useRef<Pending|null>(null),controller=useRef<AbortController|null>(null),busy=useRef(false);
 useLayoutEffect(()=>()=>{controller.current?.abort();pending.current=null;busy.current=false;},[scope]);
 const state=stored.scope===scope?stored:initial(scope);
 const show=(phase:Phase,message:string,target?:IndexTarget,record?:IndexRecord,canCheck=false)=>{
  setStored({scope,phase,message,target,record,canCheck});
 };
 async function verify(operation:Pending,signal:AbortSignal,context:string){
  show("checking",context+" Checking the same session (read-only).",operation.target,undefined,true);
  let read;
  try{read=await io.read(operation.target,signal);}catch{read={kind:"unavailable"} as const;}
  if(signal.aborted||pending.current!==operation)return;
  const outcome=classifyRecord(operation.target,read,operation.baseline);
  if(outcome.phase==="ready"&&outcome.record){
   pending.current=null;show("ready","Matching session index is ready. The remote checkout freshness remains unverified.",operation.target,outcome.record);onReady(operation.target,outcome.record);return;
  }
  if(outcome.phase==="empty"||outcome.phase==="failed"){
   pending.current=null;show(outcome.phase,outcome.phase==="empty"?"The server confirmed no supported indexable files.":"The server confirmed the index failed.",operation.target,outcome.record);return;
  }
  if(outcome.phase==="blocked"){
   show("blocked","Session identity or authorization could not be verified. No additional indexing request was sent.",operation.target,undefined,true);return;
  }
  show("unknown",read.kind==="found"&&(read.record.indexStatus==="queued"||read.record.indexStatus==="indexing")?"Server reports indexing is still pending. Check status again; no second reindex was sent.":"Index outcome is not yet confirmed. The request may still finish; check status instead of submitting another reindex.",operation.target,undefined,true);
 }
 async function start(target:IndexTarget){
  if(!scope||!target.ownerId||busy.current||pending.current)return;
  if(!repoIdentity(target.repoUrl)||!target.slugId||!target.branch){show("blocked","Repository identity is invalid. No new reindex was sent.",target);return;}
  busy.current=true;const abort=new AbortController();controller.current=abort;
  let baseline:IndexRecord|null=null;
  try{
   if(target.existing){
    show("checking","Checking existing index state before starting.",target);
    const read=await io.read(target,abort.signal);
    if(abort.signal.aborted)return;
    if(read.kind!=="found"||classifyRecord(target,read,null).phase==="blocked"){
     show("blocked","Existing session identity could not be verified. No new reindex was sent.",target);return;
    }
    if(read.record.indexStatus==="queued"||read.record.indexStatus==="indexing"){
     show("blocked","An index is already in progress. No new reindex was sent.",target);return;
    }
    baseline=read.record;
   }
   const operation={target,baseline,scope};pending.current=operation;
   show("sending","Indexing repository files (lexical-only, no external embeddings).",target);
   try{
    const result=await io.post(target,abort.signal);
    if(abort.signal.aborted||pending.current!==operation)return;
    if(!result.success){
     pending.current=null;show(result.status==="empty"?"empty":"failed",result.reason??"The server confirmed indexing did not complete.",target);return;
    }
    await verify(operation,abort.signal,result.status==="queued"?"Lexical-only indexing was queued.":"Server accepted lexical-only indexing.");
   }catch(error){
    if(abort.signal.aborted||pending.current!==operation)return;
    if(definitePostRejection(error)){
     pending.current=null;show("failed",error instanceof Error?error.message:"The server rejected this reindex request.",target);return;
    }
    await verify(operation,abort.signal,"No conclusive response from the reindex request. It may still complete.");
   }
  }catch{
   if(!abort.signal.aborted)show("blocked","Existing index status could not be checked. No new reindex was sent.",target);
  }finally{if(controller.current===abort){busy.current=false;controller.current=null;}}
 }
 async function check(){
  const operation=pending.current;if(!operation||operation.scope!==scope||busy.current)return;
  busy.current=true;const abort=new AbortController();controller.current=abort;
  try{await verify(operation,abort.signal,"Checking the recorded indexing outcome.");}
  finally{if(controller.current===abort){busy.current=false;controller.current=null;}}
 }
 return {state,start,check,locked:state.phase==="sending"||state.phase==="checking"||state.canCheck};
}
