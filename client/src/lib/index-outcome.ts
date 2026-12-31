export type IndexTarget={slugId:string;ownerId:string;repoUrl:string;branch:string;existing:boolean};
export type IndexRecord={_id:string;userId:string;slugId:string;repoUrl:string;defaultBranch:string|null;indexStatus?:string|null;indexedAt?:string|null;indexTruncated?:boolean;indexError?:string|null};
export type IndexRead={kind:"found";record:IndexRecord}|{kind:"missing"|"denied"|"mismatch"|"unavailable"};
export type IndexPost={success:boolean;status?:string;indexed:number;reason?:string;lexicalOnly?:boolean;vectorIndexed?:boolean;truncated?:boolean};
export type IndexIO={post:(target:IndexTarget,signal:AbortSignal)=>Promise<IndexPost>;read:(target:IndexTarget,signal:AbortSignal)=>Promise<IndexRead>};
export function repoIdentity(url:string):string|null {
 try{const u=new URL(url);if(u.protocol!=="https:"||u.hostname.toLowerCase()!=="github.com"||u.username||u.password||u.port||u.search||u.hash)return null;const path=u.pathname.replace(/\/$/,"").replace(/\.git$/i,"").toLowerCase();return /^\/[a-z0-9_.-]+\/[a-z0-9_.-]+$/.test(path)?path:null;}catch{return null;}
}
export function matchingRecord(target:IndexTarget,rows:unknown):IndexRead{
 if(!Array.isArray(rows))return {kind:"unavailable"};
 const candidates=rows.filter((r):r is IndexRecord=>!!r&&typeof r==="object"&&r.slugId===target.slugId);
 if(!candidates.length)return {kind:"missing"};
 if(candidates.length!==1)return {kind:"mismatch"};
 const r=candidates[0],identity=repoIdentity(target.repoUrl);
 if(!identity||typeof r.repoUrl!=="string"||typeof r._id!=="string"||!r._id||r.userId!==target.ownerId||repoIdentity(r.repoUrl)!==identity||r.defaultBranch!==target.branch)return {kind:"mismatch"};
 return {kind:"found",record:r};
}
const time=(value:unknown)=>typeof value==="string"&&Number.isFinite(Date.parse(value))?Date.parse(value):null;
export function classifyRecord(target:IndexTarget,read:IndexRead,baseline:IndexRecord|null){
 if(read.kind!=="found")return {phase:read.kind==="denied"||read.kind==="mismatch"?"blocked":"unknown"} as const;
 const r=read.record;
 if(matchingRecord(target,[r]).kind!=="found"||(baseline&&r._id!==baseline._id))return {phase:"blocked"} as const;
 if(r.indexStatus==="queued"||r.indexStatus==="indexing")return {phase:"unknown",record:r} as const;
 if(!["ready","empty","failed"].includes(r.indexStatus??""))return {phase:"unknown",record:r} as const;
 const indexed=time(r.indexedAt),previous=time(baseline?.indexedAt);
 if(indexed===null||(target.existing&&(!baseline||(previous!==null&&indexed<=previous))))return {phase:"unknown",record:r} as const;
 return {phase:r.indexStatus as "ready"|"empty"|"failed",record:r};
}
export function definitePostRejection(error:unknown):boolean {
 if(!error||typeof error!=="object")return false;
 const e=error as {response?:{status?:number};cause?:unknown};
 const status=e.response?.status;
 if(typeof status==="number")return [400,401,403,404,409,422,429].includes(status);
 return !!e.cause&&e.cause!==error&&definitePostRejection(e.cause);
}
