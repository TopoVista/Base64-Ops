import {solve} from "./model";
import type {Input,Outage,Plan} from "./model";
self.onmessage=(e:MessageEvent<{input:Input;outage:Outage|null;previous:Plan|null}>)=>{
 try{self.postMessage({ok:true,result:solve(e.data.input,e.data.outage,e.data.previous)});}
 catch(error){self.postMessage({ok:false,error:error instanceof Error?error.message:"Planning failed."});}
};
