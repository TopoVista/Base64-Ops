import {useEffect,useRef,useState} from "react";
import {Mic,Square,X} from "lucide-react";
import {Button} from "../ui/button";
import {browserRecognition,createDictation,IDLE_DICTATION} from "./local-dictation.ts";
export function LocalDictationButton({scope,disabled,onDraft}:{scope:string|null;disabled:boolean;onDraft:(text:string)=>void}){
 const [state,setState]=useState(IDLE_DICTATION);
 const latest=useRef({scope,disabled,onDraft});latest.current={scope,disabled,onDraft};
 const controller=useRef<ReturnType<typeof createDictation>|null>(null);
 if(!controller.current)controller.current=createDictation({onState:setState,onDraft:text=>latest.current.onDraft(text)});
 useEffect(()=>{const c=controller.current!;return ()=>c.dispose()},[scope,disabled]);
 useEffect(()=>{setState(IDLE_DICTATION)},[scope,disabled]);
 const busy=state.phase==="checking"||state.phase==="listening"||state.phase==="finishing";
 const start=()=>{const chosen=scope;void controller.current!.start(browserRecognition(),()=>!!chosen&&latest.current.scope===chosen&&!latest.current.disabled)};
 return <div className="flex flex-col gap-1 text-xs text-muted-foreground">
 <div className="flex flex-wrap items-center gap-2">{busy?<><Button type="button" variant="outline" size="sm" disabled={state.phase!=="listening"} onClick={()=>controller.current!.stop()}><Square className="size-3.5" aria-hidden="true"/> Finish dictation</Button><Button type="button" variant="ghost" size="sm" onClick={()=>controller.current!.cancel()}><X className="size-3.5" aria-hidden="true"/> Cancel</Button></>:<Button type="button" size="sm" variant="outline" disabled={disabled||!scope} onClick={start}><Mic className="size-3.5" aria-hidden="true"/> Dictate locally</Button>}</div>
 <p>Optional English voice input · on-device only · editable draft</p>
 {state.message&&<p role={state.phase==="error"||state.phase==="unavailable"?"alert":"status"}>{state.message}</p>}
 </div>;
}
