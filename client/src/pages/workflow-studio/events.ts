import {KINDS, type Kind, type Run, type Scenario} from "./model.ts";
export const EVENT_TYPES=["observe","diagnose","retry_scheduled","verified","stopped","skipped","review_required","report_compiled"] as const;
export type EventType=typeof EVENT_TYPES[number];
const TYPES:Readonly<Record<string,EventType>>={"Observe":"observe","Diagnose":"diagnose","Retry scheduled":"retry_scheduled","Verify":"verified","Stop":"stopped","Skipped":"skipped","Human review required":"review_required","Report compiled":"report_compiled"};
export const REPLAY_INTERVAL_MS=250;
const MAX_EVENTS=80;
const SCENARIO_IDS:Scenario[]=["clean","transient","persistent","assertion","unknown"];
export type StreamEvent=Readonly<{
 schemaVersion:1;streamId:string;eventId:string;sequence:number;logicalOffsetMs:number;
 source:"local-simulator";type:EventType;scenario:Scenario;
 payload:Readonly<{step:Kind;attempt:number;event:string;detail:string}>;
}>;
export type AppendStatus="appended"|"duplicate"|"conflict"|"gap"|"wrong_stream"|"invalid";
export type AppendResult=Readonly<{status:AppendStatus;events:readonly StreamEvent[]}>;
const validId=(id:unknown):id is string=>typeof id==="string"&&/^[a-zA-Z0-9_-]{1,64}$/.test(id);
export function validEvent(value:unknown):value is StreamEvent {
 if(!value||typeof value!=="object"||Array.isArray(value))return false;
 const v=value as StreamEvent;
 if(Object.keys(v).sort().join(",")!=="eventId,logicalOffsetMs,payload,scenario,schemaVersion,sequence,source,streamId,type")return false;
 if(v.schemaVersion!==1||v.source!=="local-simulator"||!validId(v.streamId)||!Number.isInteger(v.sequence)||v.sequence<1||v.sequence>MAX_EVENTS||v.eventId!==`${v.streamId}:${v.sequence}`||v.logicalOffsetMs!==(v.sequence-1)*REPLAY_INTERVAL_MS||!EVENT_TYPES.includes(v.type)||!SCENARIO_IDS.includes(v.scenario))return false;
 const p=v.payload;
 return !!p&&typeof p==="object"&&Object.keys(p).sort().join(",")==="attempt,detail,event,step"&&KINDS.includes(p.step)&&Number.isInteger(p.attempt)&&p.attempt>=0&&p.attempt<=3&&typeof p.event==="string"&&TYPES[p.event]===v.type&&typeof p.detail==="string"&&p.detail.length<=512;
}
function canonical(value:StreamEvent):StreamEvent{
 const {schemaVersion,streamId,eventId,sequence,logicalOffsetMs,source,type,scenario,payload:p}=value;
 return Object.freeze({schemaVersion,streamId,eventId,sequence,logicalOffsetMs,source,type,scenario,payload:Object.freeze({step:p.step,attempt:p.attempt,event:p.event,detail:p.detail})});
}
export function makeRunEvents(run:Run,streamId:string):readonly StreamEvent[]{
 if(!validId(streamId)||!run.records.length||run.records.length>MAX_EVENTS)throw Error("Invalid local replay stream.");
 return Object.freeze(run.records.map((r,i)=>{
  const value={schemaVersion:1,streamId,eventId:`${streamId}:${i+1}`,sequence:i+1,logicalOffsetMs:i*REPLAY_INTERVAL_MS,source:"local-simulator",type:TYPES[r.event],scenario:run.scenario,payload:{step:r.step,attempt:r.attempt,event:r.event,detail:r.detail}};
  if(r.ordinal!==i+1||!validEvent(value))throw Error("Invalid fixture record.");
  return canonical(value);
 }));
}
export function appendEvent(events:readonly StreamEvent[],incoming:unknown,streamId:string):AppendResult{
 if(!validId(streamId)||!validEvent(incoming))return {status:"invalid",events};
 if(incoming.streamId!==streamId)return {status:"wrong_stream",events};
 const next=canonical(incoming);
 if(next.sequence<=events.length){
  const existing=events[next.sequence-1];
  return {status:JSON.stringify(existing)===JSON.stringify(next)?"duplicate":"conflict",events};
 }
 if(next.sequence!==events.length+1)return {status:"gap",events};
 if(events.length>=MAX_EVENTS)return {status:"invalid",events};
 if(events.length&&next.scenario!==events[0].scenario)return {status:"conflict",events};
 return {status:"appended",events:Object.freeze([...events,next])};
}
export function toNDJSON(events:readonly StreamEvent[]):string{
 return events.length?events.map(e=>JSON.stringify(e)).join("\n")+"\n":"";
}
