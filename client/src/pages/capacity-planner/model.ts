export const H=168, LIMIT=65536;
export type Pool={id:string;name:string;capacity:number;from:number;until:number};
export type Job={id:string;name:string;duration:number;eligible:string[];units:number;earliest:number;deadline:number;priority:number;depends:string[];locked:number|null};
export type Input={jobs:Job[];pools:Pool[]};
export type Outage={pool:string;from:number;until:number;loss:number};
export type Slot={id:string;pool:string;start:number;end:number};
export type Plan={method:string;slots:Slot[];holds:Slot[];unresolved:{id:string;reason:string}[]};
export const JOB_HEADER="id,name,duration,pools,units,earliest,deadline,priority,depends,locked_start";
export const POOL_HEADER="id,name,capacity,available_from,available_until";
function csv(raw:string){if(new TextEncoder().encode(raw).length>LIMIT)throw Error("CSV too large.");const rows:string[][]=[];let row:string[]=[],field="",quote=false,closed=false;const push=()=>{row.push(field.trim());field="";closed=false;};const line=()=>{push();if(row.some(Boolean))rows.push(row);row=[];};for(let i=0;i<raw.length;i++){const c=raw[i];if(quote){if(c==='"'){if(raw[i+1]==='"'){field+='"';i++;}else{quote=false;closed=true;}}else field+=c;}else if(c===',')push();else if(c==='\n')line();else if(c==='\r'&&raw[i+1]==='\n'){line();i++;}else if(c==='"'&&!field&&!closed)quote=true;else if(closed||c==='"')throw Error("Invalid CSV quoting.");else field+=c;}if(quote)throw Error("Unclosed CSV quote.");line();return rows;}
const id=(v:string)=>{if(!/^[A-Za-z0-9_-]{1,40}$/.test(v))throw Error("Invalid identifier.");return v;};
const name=(v:string)=>{if(!v||v.length>100||/[\x00-\x1f\x7f]/.test(v))throw Error("Invalid name.");return v;};
function n(v:string,min:number,max:number){if(!/^\d+$/.test(v)||!Number.isSafeInteger(+v)||+v<min||+v>max)throw Error("Invalid integer: expected "+min+"–"+max+".");return +v;}
function rows(raw:string,header:string,max:number){const out=csv(raw);if(out.shift()?.join(",")!==header||!out.length||out.length>max||out.some(r=>r.length!==header.split(",").length))throw Error("Invalid CSV header, column count or size: "+header);return out;}
const distinct=(ids:string[])=>{if(new Set(ids).size!==ids.length)throw Error("Duplicate ID or reference.");};
export function parse(jobsRaw:string,poolsRaw:string):Input{
 const pools=rows(poolsRaw,POOL_HEADER,30).map(([i,label,c,f,u])=>({id:id(i),name:name(label),capacity:n(c,1,30),from:n(f,0,H-1),until:n(u,1,H)}));distinct(pools.map(p=>p.id));if(pools.some(p=>p.from>=p.until))throw Error("Invalid resource window.");
 const jobs=rows(jobsRaw,JOB_HEADER,100).map(([i,label,d,p,u,e,t,w,dep,l])=>({id:id(i),name:name(label),duration:n(d,1,H),eligible:p.split(";").map(id),units:n(u,1,30),earliest:n(e,0,H-1),deadline:n(t,1,H),priority:n(w,1,5),depends:dep?dep.split(";").map(id):[],locked:l===""?null:n(l,0,H-1)}));distinct(jobs.map(j=>j.id));
 const map=new Map(jobs.map(j=>[j.id,j])),active=new Set<string>(),done=new Set<string>();function visit(i:string){if(active.has(i))throw Error("Dependency cycle.");if(done.has(i))return;const j=map.get(i);if(!j)throw Error("Unknown dependency.");active.add(i);j.depends.forEach(visit);active.delete(i);done.add(i);}
 for(const j of jobs){distinct(j.depends);distinct(j.eligible);if(j.locked!==null&&(j.eligible.length!==1||j.locked<j.earliest||j.locked+j.duration>H))throw Error("Locked job requires one fixed pool and valid slot.");visit(j.id);}
 return {jobs,pools};
}
export function available(p:Pool,t:number,o:Outage|null){return t<p.from||t>=p.until?0:Math.max(0,p.capacity-(o?.pool===p.id&&t>=o.from&&t<o.until?o.loss:0));}
export function outage(input:Input,pool:string,from:string,until:string,loss:string):Outage{const p=input.pools.find(p=>p.id===pool);if(!p)throw Error("Unknown pool.");const f=n(from,0,H-1),u=n(until,1,H);if(f>=u)throw Error("Invalid outage window.");return{pool,from:f,until:u,loss:n(loss,1,p.capacity)};}
function candidate(input:Input,o:Outage|null,method:string,previous:Plan|null):Plan{
 const byPool=new Map(input.pools.map(p=>[p.id,p])),byJob=new Map(input.jobs.map(j=>[j.id,j]));
 const usage=new Map(input.pools.map(p=>[p.id,Array<number>(H).fill(0)])),slots=new Map<string,Slot>(),missing=new Map<string,string>(),locks=new Set<string>();
 const fits=(j:Job,pool:string,start:number)=>{const p=byPool.get(pool),u=usage.get(pool);if(!p||!u||start<j.earliest||start+j.duration>H)return false;for(let t=start;t<start+j.duration;t++)if(u[t]+j.units>available(p,t,o))return false;return true;};
 const occupy=(j:Job,pool:string,start:number)=>{for(let t=start;t<start+j.duration;t++)usage.get(pool)![t]+=j.units;};
 for(const j of input.jobs.filter(j=>j.locked!==null).sort((a,b)=>a.id.localeCompare(b.id))){const p=j.eligible[0],s=j.locked!;if(fits(j,p,s)){occupy(j,p,s);locks.add(j.id);}else missing.set(j.id,"Locked slot cannot fit resource window/capacity.");}
 const tails=new Map<string,number>();function tail(id:string):number{if(tails.has(id))return tails.get(id)!;const v=byJob.get(id)!.duration+Math.max(0,...input.jobs.filter(j=>j.depends.includes(id)).map(j=>tail(j.id)));tails.set(id,v);return v;}input.jobs.forEach(j=>tail(j.id));
 let pending=input.jobs.filter(j=>!missing.has(j.id));while(pending.length){const ready=pending.filter(j=>j.depends.every(d=>slots.has(d)||missing.has(d)));if(!ready.length)throw Error("Invalid dependency ordering.");
 if(method==="EDD")ready.sort((a,b)=>a.deadline-b.deadline||b.priority-a.priority||a.eligible.length-b.eligible.length||a.id.localeCompare(b.id));
 if(method==="Slack")ready.sort((a,b)=>(a.deadline-tail(a.id))-(b.deadline-tail(b.id))||b.priority-a.priority||a.eligible.length-b.eligible.length||a.id.localeCompare(b.id));
 const j=ready[0];pending=pending.filter(x=>x.id!==j.id);if(j.depends.some(d=>missing.has(d))){missing.set(j.id,locks.has(j.id)?"Unresolved predecessor; locked capacity intentionally held.":"Unresolved predecessor.");continue;}
 const eligible=j.eligible.filter(p=>byPool.has(p)).sort();if(!eligible.length){missing.set(j.id,"Unknown supplier/resource pool.");continue;}
 const earliest=Math.max(j.earliest,...j.depends.map(d=>slots.get(d)!.end));if(j.locked!==null){if(locks.has(j.id)&&earliest<=j.locked)slots.set(j.id,{id:j.id,pool:j.eligible[0],start:j.locked,end:j.locked+j.duration});else missing.set(j.id,locks.has(j.id)?"Predecessor misses locked start; locked capacity intentionally held.":"Predecessor misses locked start.");continue;}
 let start=-1,pool="";const old=previous?.slots.find(s=>s.id===j.id);
 if(method==="Slack"&&old&&eligible.includes(old.pool)&&old.start>=earliest&&fits(j,old.pool,old.start)){start=old.start;pool=old.pool;}
 if(start<0)outer:for(let t=earliest;t+j.duration<=H;t++)for(const p of eligible)if(fits(j,p,t)){start=t;pool=p;break outer;}
 if(start<0){missing.set(j.id,"No feasible contiguous slot in known capacity.");continue;}occupy(j,pool,start);slots.set(j.id,{id:j.id,pool,start,end:start+j.duration});
 }
 return{method,holds:[...locks].filter(i=>missing.has(i)).map(i=>{const j=byJob.get(i)!;return{id:i,pool:j.eligible[0],start:j.locked!,end:j.locked!+j.duration};}),slots:[...slots.values()].sort((a,b)=>a.start-b.start||a.id.localeCompare(b.id)),unresolved:[...missing].map(([id,reason])=>({id,reason}))};
}
export function verify(input:Input,plan:Plan,o:Outage|null):string[]{
 const map=new Map(input.jobs.map(j=>[j.id,j])),pools=new Map(input.pools.map(p=>[p.id,p])),seen=new Set<string>(),slots=new Map<string,Slot>(),errors:string[]=[];
 for(const s of plan.slots){const j=map.get(s.id);if(!j||seen.has(s.id)){errors.push("Unknown/duplicate slot");continue;}seen.add(s.id);slots.set(s.id,s);if(!Number.isInteger(s.start)||!Number.isInteger(s.end)||s.start<j.earliest||s.start<0||s.end!==s.start+j.duration||s.end>H||j.locked!==null&&s.start!==j.locked)errors.push("Invalid interval/lock "+s.id);if(!j.eligible.includes(s.pool)||!pools.has(s.pool))errors.push("Ineligible pool "+s.id);}
 for(const u of plan.unresolved){if(!map.has(u.id)||seen.has(u.id)||!u.reason)errors.push("Invalid unresolved slot");seen.add(u.id);}if(seen.size!==input.jobs.length)errors.push("Missing job");
 for(const s of slots.values())for(const d of map.get(s.id)!.depends){const prior=slots.get(d);if(!prior||prior.end>s.start)errors.push("Precedence violation "+s.id);}
 const holdIds=new Set<string>();for(const h of plan.holds){const j=map.get(h.id);if(!j||holdIds.has(h.id)||slots.has(h.id)||!plan.unresolved.some(u=>u.id===h.id)||j.locked===null||h.start!==j.locked||h.end!==h.start+j.duration||h.pool!==j.eligible[0]||!pools.has(h.pool))errors.push("Invalid reserved hold "+h.id);holdIds.add(h.id);}
 for(const p of input.pools)for(let t=0;t<H;t++){const used=[...slots.values(),...plan.holds].filter(s=>s.pool===p.id&&s.start<=t&&t<s.end).reduce((x,s)=>x+map.get(s.id)!.units,0);if(used>available(p,t,o))errors.push("Capacity violation "+p.id);}
 return errors;
}
export function metrics(input:Input,p:Plan,previous:Plan|null=null){const jobs=new Map(input.jobs.map(j=>[j.id,j])),before=new Map(previous?.slots.map(s=>[s.id,s.pool+":"+s.start])??[]),after=new Map(p.slots.map(s=>[s.id,s.pool+":"+s.start]));const late=p.slots.filter(s=>s.end>jobs.get(s.id)!.deadline);return{scheduled:p.slots.length,unresolved:p.unresolved.length,late:late.length,weightedLateness:late.reduce((x,s)=>x+(s.end-jobs.get(s.id)!.deadline)*jobs.get(s.id)!.priority,0),makespan:Math.max(0,...p.slots.map(s=>s.end)),churn:previous?input.jobs.filter(j=>before.get(j.id)!==after.get(j.id)).length:0};}
export function solve(input:Input,o:Outage|null=null,previous:Plan|null=null){const plans=["FIFO","EDD","Slack"].map(m=>candidate(input,o,m,previous));const score=(p:Plan)=>{const m=metrics(input,p,previous);const missingPriority=p.unresolved.reduce((sum,u)=>sum+input.jobs.find(j=>j.id===u.id)!.priority,0);return[m.unresolved,missingPriority,m.weightedLateness,m.late,m.churn,m.makespan];};for(const p of plans)if(verify(input,p,o).length)throw Error("Candidate failed independent constraint verification.");const sorted=[...plans].sort((a,b)=>{const x=score(a),y=score(b);for(let i=0;i<x.length;i++)if(x[i]!==y[i])return x[i]-y[i];return 0;});return{baseline:plans[0],deadline:plans[1],best:sorted[0]};}
export const SAMPLE_POOLS=POOL_HEADER+"\nprod,Production,2,0,48\nqa,Quality,1,0,48\nship,Dispatch,1,0,48";
export const SAMPLE_JOBS=JOB_HEADER+"\nA,Standard batch,8,prod,2,0,36,1,,\nB,Rush batch,4,prod,2,0,7,5,,\nC,Rush quality,2,qa,1,0,9,5,B,\nD,Rush dispatch,1,ship,1,0,10,5,C,\nE,Standard quality,3,qa,1,0,43,2,A,\nF,Standard dispatch,2,ship,1,0,48,2,E,\nG,Reserved inspection,2,qa,1,0,20,3,,12\nH,Vendor pack,3,supplier,1,0,32,2,,";
export const q=(v:unknown)=>{const original=String(v??"");const guarded=/^[\p{White_Space}\p{Cf}\p{Cc}]*[=+\-@\u2212]/u.test(original.normalize("NFKC"))?"'"+original:original;return '"'+guarded.replace(/"/g,'""')+'"';};
export function exportSchedule(input:Input,p:Plan){const map=new Map(input.jobs.map(j=>[j.id,j]));return["id,name,pool,start,end,deadline,status,reason",...p.slots.map(s=>[s.id,map.get(s.id)!.name,s.pool,s.start,s.end,map.get(s.id)!.deadline,s.end>map.get(s.id)!.deadline?"late":"scheduled",""].map(q).join(",")),...p.unresolved.map(s=>{const hold=p.holds.find(h=>h.id===s.id);return[s.id,map.get(s.id)!.name,hold?.pool??"",hold?.start??"",hold?.end??"",map.get(s.id)!.deadline,hold?"unresolved reserved hold":"unresolved",s.reason].map(q).join(",");})].join("\n");}
