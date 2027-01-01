// Release Desk v2 pilot: normalized DECLARED evidence, not a provider API adapter.
// Kept separate from model.ts; v1 contracts and UI are unchanged.
const MAX_BYTES=65536;
const LEVELS=["matched","incomplete","unknown","drift"];
const worst=(...states)=>LEVELS[Math.max(...states.map(s=>LEVELS.indexOf(s)))];
const obj=(x,keys,label)=>{
  if(!x||typeof x!=="object"||Array.isArray(x)||Object.keys(x).length!==keys.length||keys.some(k=>!Object.hasOwn(x,k)))throw Error(label+": unexpected or missing fields");
  return x;
};
const token=(x,label)=>{if(typeof x!=="string"||!/^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,119}$/.test(x))throw Error(label+": invalid identity");return x;};
const sha=(x)=>{if(typeof x!=="string"||!/^([a-f0-9]{40}|[a-f0-9]{64})$/.test(x))throw Error("Full lowercase SHA required");return x;};
const date=(x)=>{if(typeof x!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(x)||!Number.isFinite(Date.parse(x))||new Date(x).toISOString()!==x)throw Error("Canonical UTC timestamp required");return x;};
const bool=(x)=>{if(typeof x!=="boolean")throw Error("Boolean required");return x;};
const count=(x,min,max)=>{if(!Number.isSafeInteger(x)||x<min||x>max)throw Error("Integer out of range");return x;};
const arr=(x,min,max)=>{if(!Array.isArray(x)||x.length<min||x.length>max)throw Error("Array count out of range");return x;};
const target=(x)=>{
  obj(x,["provider","projectOrServiceId","domain"],"target");
  if(!["vercel","render"].includes(x.provider))throw Error("Unsupported target");
  if(typeof x.projectOrServiceId!=="string"||!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,119}$/.test(x.projectOrServiceId))throw Error("Canonical opaque target ID required");
  if(x.provider==="vercel"){if(typeof x.domain!=="string"||x.domain.length>253||!x.domain.includes(".")||!x.domain.split(".").every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))throw Error("Canonical domain required");}
  else if(x.domain!==null)throw Error("Render uses service ID only");
  return x;
};
const identity=(x)=>{
  obj(x,["kind","appId","context"],"check identity");
  if(!["check_run","commit_status"].includes(x.kind))throw Error("Unknown check kind");
  token(x.appId,"check app/context owner");token(x.context,"check context");
  return JSON.stringify([x.kind,x.appId,x.context]);
};
const sameTarget=(a,b)=>a.provider===b.provider&&a.projectOrServiceId===b.projectOrServiceId&&a.domain===b.domain;
const nullableToken=x=>x===null?null:token(x,"record ID");
const deployment=(x)=>{
  if(x===null)return;
  obj(x,["target","observedAt","complete","currentId","currentIdAtEnd","records"],"current-target lookup");
  target(x.target);date(x.observedAt);bool(x.complete);nullableToken(x.currentId);nullableToken(x.currentIdAtEnd);
  for(const r of arr(x.records,0,50)){
    obj(r,["target","id","repoId","revision","state"],"deployment record");
    target(r.target);token(r.id,"deployment ID");nullableToken(r.repoId);if(r.revision!==null)sha(r.revision);
    if(!["READY","live","other"].includes(r.state))throw Error("Unknown deployment state");
  }
};
const ci=(x)=>{
  if(x===null)return;
  obj(x,["repoId","revision","observedAt","complete","ordering","records"],"check lookup");
  token(x.repoId,"repository ID");sha(x.revision);date(x.observedAt);bool(x.complete);
  if(!["declared-authoritative","unknown"].includes(x.ordering))throw Error("Unknown CI ordering policy");
  for(const r of arr(x.records,0,100)){
    obj(r,["repoId","revision","identity","ordinal","recordId","state"],"check record");
    token(r.repoId,"repository ID");sha(r.revision);identity(r.identity);count(r.ordinal,1,1000000);token(r.recordId,"record ID");
    if(!["success","pending","failure","other"].includes(r.state))throw Error("Unknown check state");
  }
};
// JSON.parse silently overwrites duplicate members. Refuse them in valid JSON.
function rejectDuplicateMembers(raw){
  const tokens=raw.match(/"(?:\\[\s\S]|[^"\\])*"|[{}\[\]:,]|[^\s{}\[\]:,"]+/g)||[], stack=[];
  for(let i=0;i<tokens.length;i++){
    const t=tokens[i];
    if(t==="{"||t==="["){if(stack.length>=16)throw Error("JSON nesting too deep");stack.push(t==="{"?new Set():null);}
    else if(t==="}"||t==="]")stack.pop();
    else if(t.startsWith('"')&&tokens[i+1]===":"&&stack.at(-1) instanceof Set){
      const key=JSON.parse(t), keys=stack.at(-1);
      if(keys.has(key))throw Error("Duplicate JSON member");
      keys.add(key);
    }
  }
}
export function parseDeclaredReleaseV2(raw){
  if(typeof raw!=="string"||raw.length>MAX_BYTES||new TextEncoder().encode(raw).length>MAX_BYTES)throw Error("Packet exceeds 64 KiB");
  const p=obj(JSON.parse(raw),["schemaVersion","releaseId","asOf","maxAgeSeconds","maxSkewSeconds","components"],"packet");
  rejectDuplicateMembers(raw);
  if(p.schemaVersion!==2)throw Error("Only v2 pilot packets accepted");
  token(p.releaseId,"release ID");date(p.asOf);count(p.maxAgeSeconds,1,86400);count(p.maxSkewSeconds,0,p.maxAgeSeconds);
  const names=new Set(), targets=new Set(), domains=new Set(), checkIds=new Map(), deploymentIds=new Map(), checkOrdinals=new Map();
  for(const c of arr(p.components,1,20)){
    obj(c,["id","repoId","revision","target","requiredChecks","deployment","ci"],"component");
    token(c.id,"component ID");if(names.has(c.id))throw Error("Duplicate component");names.add(c.id);
    token(c.repoId,"repository ID");sha(c.revision);target(c.target);
    const binding=JSON.stringify([c.target.provider,c.target.projectOrServiceId,c.target.domain]);
    if(targets.has(binding)||c.target.provider==="vercel"&&domains.has(c.target.domain))throw Error("Duplicate target binding");
    targets.add(binding);if(c.target.provider==="vercel")domains.add(c.target.domain);
    const keys=arr(c.requiredChecks,1,20).map(identity);
    if(new Set(keys).size!==keys.length)throw Error("Duplicate required check");
    deployment(c.deployment);ci(c.ci);
    // Bind deployment identity across the entire packet, allowing independent aliases and mutable state.
    for(const r of c.deployment?.records??[]){
      const key=JSON.stringify([r.target.provider,r.id]);
      const binding=JSON.stringify([r.target.projectOrServiceId,r.repoId,r.revision]);
      if(deploymentIds.has(key)&&deploymentIds.get(key)!==binding)throw Error("Conflicting deployment ID binding");
      deploymentIds.set(key,binding);
    }
    const localIds=new Set();
    for(const r of c.ci?.records??[]){
      const fingerprint=JSON.stringify([r.repoId,r.revision,identity(r.identity),r.ordinal,r.state]);
      if(localIds.has(r.recordId)||checkIds.has(r.recordId)&&checkIds.get(r.recordId)!==fingerprint)throw Error("Conflicting or duplicate CI record identity");
      // Compare only declared normalized ordinals. Same repo/revision/identity/ordinal must name one record.
      const ordinalKey=JSON.stringify([r.repoId,r.revision,identity(r.identity),r.ordinal]);
      if(checkOrdinals.has(ordinalKey)&&checkOrdinals.get(ordinalKey)!==r.recordId)throw Error("Conflicting CI ordinal binding");
      checkOrdinals.set(ordinalKey,r.recordId);
      localIds.add(r.recordId);checkIds.set(r.recordId,fingerprint);
    }
  }
  return p;
}
const fresh=(p,t)=>{const age=Date.parse(p.asOf)-Date.parse(t);return age>=0&&age<=p.maxAgeSeconds*1000;};
const finding=(state,reason)=>({state,reason});
function assessDeploy(p,c){
  const d=c.deployment;
  if(!d||!fresh(p,d.observedAt)||!sameTarget(d.target,c.target)||!d.complete)return finding("unknown","Missing, stale, future, incomplete or foreign target lookup");
  if(d.currentId!==d.currentIdAtEnd)return finding("unknown","Target changed during lookup");
  // Render's live state is service-scoped; unlike Vercel READY, it denotes the current deployment.
  // Refuse contradictory selection instead of treating a selected matching record as sufficient.
  if(c.target.provider==="render"){
    const liveIds=new Set(d.records.filter(r=>r.state==="live"&&sameTarget(r.target,c.target)).map(r=>r.id));
    if(liveIds.size>1||liveIds.size===1&&!liveIds.has(d.currentId))
      return finding("unknown","Contradictory declared Render current selection and service live records");
  }
  if(d.currentId===null)return finding("incomplete","Complete declared lookup reports no current deployment");
  const rows=d.records.filter(r=>r.id===d.currentId);
  if(rows.length!==1||!sameTarget(rows[0].target,c.target))return finding("unknown","Current deployment record missing, conflicting or outside target");
  const r=rows[0];
  if(r.state!==(c.target.provider==="vercel"?"READY":"live")||r.repoId===null||r.revision===null)return finding("unknown","Current record lacks usable repository/revision binding");
  return (r.repoId!==c.repoId||r.revision!==c.revision)?finding("drift","Declared current target differs from repo/revision"):finding("matched","Declared current target matches repo/revision");
}
const checkScope=(repoId,revision,check)=>JSON.stringify([repoId,revision,identity(check)]);
function packetLatestCi(p){
  const latest=new Map();
  for(const c of p.components){
    const d=c.ci;
    if(!d||!fresh(p,d.observedAt)||!d.complete||d.ordering!=="declared-authoritative"||d.repoId!==c.repoId||d.revision!==c.revision)continue;
    for(const r of d.records){
      if(r.repoId!==d.repoId||r.revision!==d.revision)continue;
      const key=checkScope(r.repoId,r.revision,r.identity);
      latest.set(key,Math.max(latest.get(key)??0,r.ordinal));
    }
  }
  return latest;
}
function assessCi(p,c,packetLatest){
  const d=c.ci;
  if(!d||!fresh(p,d.observedAt)||d.repoId!==c.repoId||d.revision!==c.revision||!d.complete)return finding("unknown","Missing, stale, future, incomplete or foreign CI lookup");
  if(d.ordering!=="declared-authoritative")return finding("unknown","No uniquely comparable ordering declared for required check records");
  const result=[];
  let missingLaterObservation=false;
  for(const req of c.requiredChecks){
    const rows=d.records.filter(r=>r.repoId===c.repoId&&r.revision===c.revision&&identity(r.identity)===identity(req));
    const knownLatest=packetLatest.get(checkScope(c.repoId,c.revision,req))??0;
    if(!rows.length){if(knownLatest){missingLaterObservation=true;result.push("unknown");}else result.push("incomplete");continue;}
    // Ordinals must be externally normalized across all relevant runs for this exact identity.
    // Provider run_attempt is not comparable across independent run IDs.
    if(new Set(rows.map(r=>r.ordinal)).size!==rows.length){result.push("unknown");continue;}
    const max=Math.max(...rows.map(r=>r.ordinal)), latest=rows.filter(r=>r.ordinal===max);
    if(latest.length!==1){result.push("unknown");continue;}
    if(max<knownLatest){missingLaterObservation=true;result.push("unknown");continue;}
    result.push(latest[0].state==="success"?"matched":"incomplete");
  }
  return finding(worst(...result),missingLaterObservation?"Local required-check lookup omits a newer or known ordinal declared elsewhere in the packet":"Latest declared ordinal across comparable required checks; success-only policy");
}
// Accept serialized packet only, so callers cannot accidentally bypass validation.
// All timestamps/lookup completeness and cross-run ordering authority are IMPORTER declarations.
export function reviewDeclaredReleaseV2(raw){
  const p=parseDeclaredReleaseV2(raw), observations=[], packetLatest=packetLatestCi(p);
  const components=p.components.map(c=>{
    const deployment=assessDeploy(p,c),ci=assessCi(p,c,packetLatest);
    for(const d of [c.deployment,c.ci])if(d&&fresh(p,d.observedAt))observations.push(Date.parse(d.observedAt));
    return {id:c.id,deployment,ci,status:worst(deployment.state,ci.state)};
  });
  const skew=observations.length>1&&Math.max(...observations)-Math.min(...observations)>p.maxSkewSeconds*1000;
  return {schemaVersion:2,verification:"declared-import-not-independently-verified",asOf:p.asOf,releaseId:p.releaseId,status:worst(...components.map(c=>c.status),skew?"unknown":"matched"),skewExceeded:skew,components,limitations:["No provider authentication, runtime health, artifact parity, or approval inferred.","No deployment or CI actions."]};
}
