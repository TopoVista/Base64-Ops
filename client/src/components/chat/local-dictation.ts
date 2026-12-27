/** On-device Web Speech only. No fallback service, microphone stream capture,
 * uploads, provider keys, or automatic submission. */
export type DictationState={phase:"idle"|"checking"|"listening"|"finishing"|"unavailable"|"error";message:string};
type RecognitionResult={isFinal:boolean;[index:number]:{transcript:string}|undefined};
type RecognitionEvent={resultIndex:number;results:ArrayLike<RecognitionResult>};
export interface LocalRecognition{
 processLocally:boolean;lang:string;continuous:boolean;interimResults:boolean;maxAlternatives:number;
 onresult:((event:RecognitionEvent)=>void)|null;onerror:((event:unknown)=>void)|null;onend:(()=>void)|null;
 start():void;stop():void;abort():void;
}
export interface LocalRecognitionConstructor{
 new():LocalRecognition;
 available(options:{langs:string[];processLocally:true}):Promise<string>;
}
type Clock={set(callback:()=>void,ms:number):ReturnType<typeof setTimeout>;clear(timer:ReturnType<typeof setTimeout>):void};
const defaultClock:Clock={set:(fn,ms)=>setTimeout(fn,ms),clear:timer=>clearTimeout(timer)};
const LIMIT_MS=30000,MAX_TEXT=4000;
export const IDLE_DICTATION:DictationState={phase:"idle",message:""};
export function browserRecognition():LocalRecognitionConstructor|null{
 if(typeof window==="undefined"||!window.isSecureContext)return null;
 const ctor=(window as unknown as {SpeechRecognition?:LocalRecognitionConstructor}).SpeechRecognition;
 return typeof ctor==="function"&&typeof ctor.available==="function"?ctor:null;
}
export function createDictation({
 onState,onDraft,clock=defaultClock,
}:{onState:(state:DictationState)=>void;onDraft:(text:string)=>void;clock?:Clock}){
 let generation=0,active:LocalRecognition|null=null,timer:ReturnType<typeof setTimeout>|null=null,phase:DictationState["phase"]="idle";
 const clearTimer=()=>{if(timer!==null){clock.clear(timer);timer=null}};
 const state=(next:DictationState)=>{phase=next.phase;onState(next)};
 const discard=(next?:DictationState)=>{
  generation++;clearTimer();
  const recognition=active;active=null;
  if(recognition){recognition.onresult=null;recognition.onerror=null;recognition.onend=null;try{recognition.abort()}catch{/* already inactive */}}
  if(next)state(next);else phase="idle";
 };
 async function start(ctor:LocalRecognitionConstructor|null,isCurrent:()=>boolean){
  if(phase==="checking"||phase==="listening"||phase==="finishing")return;
  if(!ctor||!isCurrent()){state({phase:"unavailable",message:"On-device English dictation unavailable. You can still type."});return}
  const run=++generation;const current=()=>run===generation&&isCurrent();
  const finalParts=new Map<number,string>();
  state({phase:"checking",message:"Checking local English recognition…"});
  timer=clock.set(()=>{if(run===generation)discard({phase:"error",message:"30-second voice limit reached. Unfinished speech was discarded."})},LIMIT_MS);
  try{
   const available=await ctor.available({langs:["en-US"],processLocally:true});
   if(!current())return;
   if(available!=="available"){discard({phase:"unavailable",message:"The browser has not made the local English language pack available. Type instead; there is no cloud fallback."});return}
   const r=new ctor();
   if(!("processLocally" in r)){discard({phase:"unavailable",message:"This browser cannot enforce local speech recognition."});return}
   r.processLocally=true;
   if(r.processLocally!==true){discard({phase:"unavailable",message:"Local recognition could not be enforced."});return}
   r.lang="en-US";r.continuous=true;r.interimResults=false;r.maxAlternatives=1;active=r;
   r.onresult=(event)=>{
    if(!current()||active!==r)return;
    for(let i=Math.max(0,event.resultIndex);i<Math.min(event.results.length,128);i++){
     const result=event.results[i];
     if(result?.isFinal&&typeof result[0]?.transcript==="string")finalParts.set(i,result[0].transcript.slice(0,MAX_TEXT));
    }
   };
   r.onerror=()=>{if(current())discard({phase:"error",message:"Local dictation stopped. No speech was added; type instead."})};
   r.onend=()=>{
    if(!current()||active!==r)return;
    generation++;clearTimer();active=null;r.onresult=null;r.onerror=null;r.onend=null;
    const text=[...finalParts.entries()].sort((a,b)=>a[0]-b[0]).map(([,value])=>value).join(" ").trim().slice(0,MAX_TEXT);
    if(text&&isCurrent())onDraft(text);
    state({phase:"idle",message:text?"Dictation added to the editable draft. Review before sending.":"No final speech detected."});
   };
   state({phase:"listening",message:"Listening on this device only. Maximum 30 seconds."});r.start();
  }catch{if(current())discard({phase:"error",message:"Unable to start local dictation. Type instead."})}
 }
 return {
  start,
  stop(){if(active&&phase==="listening"){state({phase:"finishing",message:"Finishing local dictation…"});try{active.stop()}catch{discard({phase:"error",message:"Unable to finish dictation; speech was discarded."})}}},
  cancel(){discard({phase:"idle",message:"Dictation cancelled; no speech added."})},
  dispose(){discard()},
 };
}
