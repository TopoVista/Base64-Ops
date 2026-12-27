export const CATEGORIES=["network","dependency","test","lint","build","configuration","unknown"] as const;
export type Category=typeof CATEGORIES[number];
export type Summary={service:string;owner:string;workflow:string;job:string;runId:string;attempt:number;eventId:string;status:"failed"|"success";category:Category|"";timestamp:string};
export type DataSet={schemaVersion:1;records:Summary[]};
export type Evidence={failed:Summary;success:Summary|null;observedMinutes:number|null};
export type ReviewGroup={key:string;service:string;owner:string;workflow:string;job:string;category:Category;failures:number;affectedRuns:number;matched:number;unknown:number;evidence:Evidence[]};
export const MAX_ROWS=500,MAX_BYTES=65536;
const FIELDS=["service","owner","workflow","job","runId","attempt","eventId","status","category","timestamp"] as const;
const CSV_HEADER=["schemaVersion",...FIELDS];
const alias=/^[A-Za-z0-9][A-Za-z0-9 ._/-]{0,63}$/;
const id=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/;
function rowError(index:number,message:string):never{throw Error(`Row ${index+1}: ${message}`)}
const exactKeys=(value:object,keys:readonly string[])=>Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));
const cmp=(a:string,b:string)=>a<b?-1:a>b?1:0;
function normalizeTime(value:unknown):string|null{
 if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value))return null;
 const time=Date.parse(value);if(!Number.isFinite(time))return null;
 const normalized=new Date(time).toISOString();
 return normalized===(value.length===20?value.replace("Z",".000Z"):value)?normalized:null;
}
function parseRow(value:unknown,index:number):Summary{
 if(!value||typeof value!=="object"||Array.isArray(value)||!exactKeys(value,FIELDS))return rowError(index,"Unexpected summary fields. Raw logs and extra fields are not accepted.");
 const v=value as Record<string,unknown>;
 for(const k of ["service","workflow","job"] as const)if(typeof v[k]!=="string"||!alias.test(v[k]))return rowError(index,`Invalid ${k} alias.`);
 if(typeof v.owner!=="string"||(v.owner!==""&&!alias.test(v.owner)))return rowError(index,"Invalid owner alias. Use a team name or leave blank.");
 for(const k of ["runId","eventId"] as const)if(typeof v[k]!=="string"||!id.test(v[k]))return rowError(index,`Invalid ${k}.`);
 if(typeof v.attempt!=="number"||!Number.isInteger(v.attempt)||v.attempt<1||v.attempt>1000)return rowError(index,"Invalid attempt number.");
 if(v.status!=="failed"&&v.status!=="success")return rowError(index,"Status must be failed or success.");
 if(v.status==="failed"?!CATEGORIES.includes(v.category as Category):v.category!=="")return rowError(index,"Use a supported failure category, or blank category for success.");
 const timestamp=normalizeTime(v.timestamp);if(!timestamp)return rowError(index,"Timestamp must be a valid UTC ISO timestamp ending Z.");
 return {service:v.service,owner:v.owner,workflow:v.workflow,job:v.job,runId:v.runId,attempt:v.attempt,eventId:v.eventId,status:v.status,category:v.category,timestamp} as Summary;
}
const attemptKey=(r:Summary)=>JSON.stringify([r.service,r.workflow,r.job,r.runId,r.attempt]);
const eventKey=(r:Summary)=>JSON.stringify([r.service,r.workflow,r.job,r.runId,r.eventId]);
const seriesKey=(r:Summary)=>JSON.stringify([r.service,r.workflow,r.job,r.runId]);
export function parseDataset(value:unknown):{dataset:DataSet;duplicates:number}{
 if(!value||typeof value!=="object"||Array.isArray(value)||!exactKeys(value,["schemaVersion","records"]))throw Error("Expected schemaVersion and records only.");
 const v=value as Record<string,unknown>;
 if(v.schemaVersion!==1||!Array.isArray(v.records)||v.records.length<1||v.records.length>MAX_ROWS)throw Error("Use schemaVersion 1 with 1–500 summary rows.");
 const byAttempt=new Map<string,Summary>(),byEvent=new Map<string,Summary>();let duplicates=0;
 v.records.forEach((raw,index)=>{
  const r=parseRow(raw,index);
  const existing=byAttempt.get(attemptKey(r)),event=byEvent.get(eventKey(r));
  if(existing||event){if(existing&&event&&JSON.stringify(existing)===JSON.stringify(r)&&JSON.stringify(event)===JSON.stringify(r)){duplicates++;return}return rowError(index,"Conflicting immutable run/attempt/event identity.");}
  byAttempt.set(attemptKey(r),r);byEvent.set(eventKey(r),r);
 });
 return {dataset:{schemaVersion:1,records:[...byAttempt.values()].sort((a,b)=>cmp(attemptKey(a),attemptKey(b)))},duplicates};
}
function splitLine(line:string):string[]{
 const fields:string[]=[];let value="",quoted=false,closed=false;
 for(let i=0;i<line.length;i++){
  const c=line[i];
  if(quoted){if(c==='"'){if(line[i+1]==='"'){value+='"';i++}else {quoted=false;closed=true}}else value+=c;continue}
  if(c===","){fields.push(value);value="";closed=false;continue}
  if(closed)throw Error("Invalid CSV quoting.");
  if(c==='"'){if(value)throw Error("Invalid CSV quoting.");quoted=true;continue}
  value+=c;
 }
 if(quoted)throw Error("Invalid CSV quoting.");
 fields.push(value);return fields;
}
export function readDataset(text:string,format:"json"|"csv"){
 if(new TextEncoder().encode(text).length>MAX_BYTES)throw Error("File must be at most 64 KB.");
 if(format==="json"){let value:unknown;try{value=JSON.parse(text)}catch{throw Error("Invalid JSON. Use the downloaded schema v1 example.")}return parseDataset(value)}
 if(format!=="csv")throw Error("Unsupported file type.");
 const lines=text.replace(/^\uFEFF/,"").split(/\r?\n/);if(lines.at(-1)==="")lines.pop();
 if(lines.length<2||lines.length>MAX_ROWS+1||JSON.stringify(splitLine(lines[0]))!==JSON.stringify(CSV_HEADER))throw Error("Invalid CSV header or row count. Use the downloaded example.");
 const records=lines.slice(1).map((line,index)=>{
  const fields=splitLine(line);if(fields.length!==CSV_HEADER.length||fields[0]!=="1"||!/^\d+$/.test(fields[6]))return rowError(index,"Invalid CSV summary or version.");
  const row=Object.fromEntries(FIELDS.map((key,i)=>[key,key==="attempt"?Number(fields[i+1]):fields[i+1]]));return row;
 });
 return parseDataset({schemaVersion:1,records});
}
export function toCSV(data:DataSet):string{
 const {dataset}=parseDataset(data);
 const esc=(value:unknown)=>'"'+String(value).replaceAll('"','""')+'"';
 return CSV_HEADER.join(",")+"\n"+dataset.records.map(row=>["1",...FIELDS.map(f=>esc(row[f]))].join(",")).join("\n")+"\n";
}
export function review(dataset:DataSet):ReviewGroup[]{
 const {dataset:clean}=parseDataset(dataset);
 const owners=new Map<string,Set<string>>(),series=new Map<string,Summary[]>();
 for(const r of clean.records){
  if(!owners.has(r.service))owners.set(r.service,new Set());
  if(r.owner)owners.get(r.service)!.add(r.owner);
  const key=seriesKey(r);series.set(key,[...(series.get(key)??[]),r]);
 }
 const groups=new Map<string,ReviewGroup>();
 for(const f of clean.records.filter(r=>r.status==="failed")){
  const key=JSON.stringify([f.service,f.workflow,f.job,f.category]);
  const o=owners.get(f.service)!;
  const owner=o.size===1?[...o][0]:o.size>1?"Conflicting owner aliases":"Unassigned";
  if(!groups.has(key))groups.set(key,{key,service:f.service,owner,workflow:f.workflow,job:f.job,category:f.category as Category,failures:0,affectedRuns:0,matched:0,unknown:0,evidence:[]});
  const candidate=(series.get(seriesKey(f))??[]).filter(r=>r.status==="success"&&r.attempt>f.attempt&&Date.parse(r.timestamp)>Date.parse(f.timestamp)).sort((a,b)=>a.attempt-b.attempt||cmp(a.timestamp,b.timestamp))[0]??null;
  const minutes=candidate?(Date.parse(candidate.timestamp)-Date.parse(f.timestamp))/60000:null;
  const group=groups.get(key)!;group.evidence.push({failed:f,success:candidate,observedMinutes:minutes});
 }
 for(const group of groups.values()){
  group.evidence.sort((a,b)=>cmp(a.failed.timestamp,b.failed.timestamp)||cmp(attemptKey(a.failed),attemptKey(b.failed)));
  group.failures=group.evidence.length;group.affectedRuns=new Set(group.evidence.map(e=>e.failed.runId)).size;group.matched=group.evidence.filter(e=>e.success).length;group.unknown=group.failures-group.matched;
 }
 return [...groups.values()].sort((a,b)=>b.failures-a.failures||cmp(a.key,b.key));
}
export function handoff(dataset:DataSet,source:"synthetic"|"manual-import",duplicates:number){
 return {schemaVersion:1,source,scope:"local-ci-recurrence-review",rows:dataset.records.length,duplicates,method:"Explicit supplied category only. Recovery means observed later successful attempt in the same scoped run with later UTC timestamp. Durations are per failed attempt, not DORA or root-cause metrics.",groups:review(dataset)};
}
const row=(service:string,owner:string,runId:string,attempt:number,status:Summary["status"],category:Summary["category"],timestamp:string,job="test"):Summary=>({workflow:"CI",service,owner,runId,attempt,eventId:`${runId}-a${attempt}`,status,category,timestamp,job});
export const SYNTHETIC:DataSet={schemaVersion:1,records:[
 row("checkout","Commerce Platform","C100",2,"success","","2026-01-08T08:09:00Z"),
 row("checkout","Commerce Platform","C100",1,"failed","dependency","2026-01-08T08:00:00Z"),
 row("checkout","Commerce Platform","C101",1,"failed","dependency","2026-01-09T12:00:00Z"),
 row("checkout","Commerce Platform","C101",2,"success","","2026-01-09T12:12:00Z"),
 row("checkout","Commerce Platform","C102",1,"failed","dependency","2026-01-10T08:00:00Z"),
 row("checkout","Commerce Platform","C103",1,"success","","2026-01-10T08:10:00Z"),
 row("payments","Payment Engineering","P200",1,"failed","test","2026-01-08T10:00:00Z"),
 row("payments","Payment Engineering","P201",1,"failed","test","2026-01-09T10:00:00Z"),
 row("payments","Payment Engineering","P201",2,"success","","2026-01-09T10:23:00Z"),
 row("payments","Payment Engineering","P202",1,"failed","configuration","2026-01-10T10:00:00Z","build"),
 row("catalog","","K300",1,"failed","dependency","2026-01-08T09:00:00Z"),
 row("catalog","","K300",2,"success","","2026-01-08T09:05:00Z"),
 row("catalog","","K301",1,"failed","network","2026-01-09T14:00:00Z","build")
]};

/** Local evaluation of an explicit maintenance rule against the imported data.
 * Missing evidence does not establish that a service is currently failing. */
export function alertReview(dataset:DataSet,threshold:number,source:"synthetic"|"manual-import"){
 if(!Number.isInteger(threshold)||threshold<1||threshold>100)throw Error("Use an unmatched-failure threshold from 1–100.");
 const matches=review(dataset).filter(g=>g.unknown>=threshold).map(g=>({service:g.service,owner:g.owner,workflow:g.workflow,job:g.job,category:g.category,unknown:g.unknown,affectedRuns:g.affectedRuns}));
 const subject="CI review: failure attempts missing a matched success";
 const body=["Local CI review ("+source+")",`Rule: at least ${threshold} failed attempt(s) without a matched success in an imported group.`,`${matches.length} group(s) match. No live provider monitoring or ongoing alarm is configured.`,"",...matches.map(g=>`${g.service} / ${g.workflow} / ${g.job} / ${g.category}: ${g.unknown} unmatched failed attempts; owner ${g.owner}.`),"","Please verify these source summaries and investigate where appropriate. Missing evidence is not proof a service is still failing."].join("\n");
 return {schemaVersion:1,threshold,source,matches,subject,body,liveMonitoring:false,emailSent:false};
}
