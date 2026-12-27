import {useEffect,useState} from "react";
import {ArrowDownToLine,Play,Pause,RotateCcw,Radio} from "lucide-react";
import {LABELS} from "./model.ts";
import {appendEvent,EVENT_TYPES,REPLAY_INTERVAL_MS,toNDJSON,type EventType,type StreamEvent} from "./events.ts";
export function EventPanel({events,onDownload}:{events:readonly StreamEvent[];onDownload:(file:string)=>void}){
 const [received,setReceived]=useState<readonly StreamEvent[]>([]);
 const [paused,setPaused]=useState(false),[filter,setFilter]=useState<"all"|EventType>("all"),[fault,setFault]=useState("");
 const complete=received.length===events.length&&events.length>0;
 useEffect(()=>{
  if(paused||fault||received.length>=events.length)return;
  const timer=window.setTimeout(()=>{
   const result=appendEvent(received,events[received.length],events[0].streamId);
   if(result.status==="appended")setReceived(result.events);
   else setFault("Replay stopped: "+result.status);
  },REPLAY_INTERVAL_MS);
  return ()=>window.clearTimeout(timer);
 },[events,received,paused,fault]);
 const visible=received.filter(e=>filter==="all"||e.type===filter);
 return <section className="ws-events" aria-label="Local event replay">
 <div className="ws-events-head"><div><h3><Radio size={16}/> Local event replay</h3><p>Incremental fixture playback, not live CI or a connected Kafka broker. Logical offsets are replay positions, not timestamps.</p></div><span className="ws-stream-status" role="status">{fault?"Stopped":events.length===0?"No run":complete?"Complete":paused?"Paused":"Replaying"}</span></div>
 {!events.length?<div className="ws-empty"><strong>Simulate a run to emit events.</strong><p>Inspect the sequence and export the event stream for downstream review.</p></div>:<>
 <div className="ws-event-tools"><span className="ws-stream-progress"><strong>{received.length}</strong> / {events.length} events</span><button className="ws-button" disabled={complete||!!fault} onClick={()=>setPaused(p=>!p)}>{paused?<Play size={15}/>:<Pause size={15}/>} {paused?"Resume replay":"Pause replay"}</button><button className="ws-button" onClick={()=>{setReceived([]);setPaused(false);setFault("")}}><RotateCcw size={15}/> Restart</button><label>Event type <select aria-label="Event type" value={filter} onChange={e=>setFilter(e.target.value as "all"|EventType)}><option value="all">All events</option>{EVENT_TYPES.map(type=><option key={type} value={type}>{type.replaceAll("_"," ")}</option>)}</select></label></div>
 {fault&&<p className="ws-error" role="alert">{fault}</p>}
 <div className="ws-event-table"><div className="ws-event-row ws-event-header"><span>Sequence</span><span>Offset</span><span>Step / attempt</span><span>Event</span><span>Detail</span></div>{visible.map(e=><div className="ws-event-row" key={e.eventId}><span>{String(e.sequence).padStart(2,"0")}</span><span>{(e.logicalOffsetMs/1000).toFixed(2)}s</span><strong>{LABELS[e.payload.step].name}{e.payload.attempt>0?" · "+e.payload.attempt:""}</strong><strong>{e.payload.event}</strong><p>{e.payload.detail}</p></div>)}{visible.length===0&&<p className="ws-empty-note">{received.length?"No emitted events match this filter.":"Waiting for first event."}</p>}</div>
 <div className="ws-event-footer"><button className="ws-button" disabled={!received.length} onClick={()=>onDownload(toNDJSON(received))}><ArrowDownToLine size={15}/> Download emitted NDJSON</button><span>Exports all {received.length} emitted events, regardless of filter. No credentials or provider logs.</span></div>
 </>}
 </section>;
}
