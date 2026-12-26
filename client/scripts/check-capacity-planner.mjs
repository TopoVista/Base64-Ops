import assert from 'node:assert/strict';import {parse,solve,verify,metrics,outage,JOB_HEADER,POOL_HEADER,SAMPLE_JOBS,SAMPLE_POOLS,exportSchedule,q} from '../src/pages/capacity-planner/model.ts';
let count=0;const eq=(a,b)=>{assert.deepEqual(a,b);count++};const rej=(f)=>{assert.throws(f);count++};
const p=POOL_HEADER+'\nA,A,1,0,2\nB,B,1,0,2';
const j=JOB_HEADER+'\nJ1,Flex,2,A;B,1,0,2,3,,\nJ2,Fixed,2,A,1,0,2,3,,';
const i=parse(j,p),r=solve(i);eq(r.baseline.slots.length,1);eq(r.best.slots.length,2);eq(r.best.slots.find(s=>s.id==='J1').pool,'B');eq(verify(i,r.best,null),[]);
const old=JSON.stringify(r);const disrupted=solve(i,outage(i,'B','0','2','1'),r.best);eq(disrupted.best.slots.length,1);eq(JSON.stringify(r),old);
const single=(end)=>POOL_HEADER+'\nA,A,1,0,'+end;
const chain=JOB_HEADER+'\nX,X,3,A,1,0,4,3,,\nY,Y,2,A,1,0,6,3,X,';
eq(solve(parse(chain,single(8))).best.slots.map(s=>[s.start,s.end]),[[0,3],[3,5]]);
eq(solve(parse(chain,single(4))).best.unresolved.length,1);
const gap=parse(JOB_HEADER+'\nX,X,3,A,1,0,6,3,,',single(6));eq(solve(gap,outage(gap,'A','2','4','1')).best.unresolved.length,1);
eq(solve(parse(JOB_HEADER+'\nX,X,4,A;B,1,0,4,3,,',POOL_HEADER+'\nA,A,1,0,3\nB,B,1,0,3')).best.unresolved.length,1);
rej(()=>parse(chain.replace(',3,X,',',3,Z,'),single(8)));rej(()=>parse(chain.replace('3,,','3,Y,'),single(8)));rej(()=>parse(j+'\nJ1,Dup,1,A,1,0,2,1,,',p));
const s=parse(SAMPLE_JOBS,SAMPLE_POOLS),plans=solve(s);eq(verify(s,plans.best,null),[]);assert(metrics(s,plans.best).weightedLateness<=metrics(s,plans.baseline).weightedLateness);count++;
eq(solve(s),plans);assert(exportSchedule(s,plans.best).includes('Unknown supplier'));count++;
// Independently enumerate tiny allocations and compare maximum scheduled jobs on bounded two-job cases.
for(let da=1;da<=3;da++)for(let db=1;db<=3;db++)for(let end=1;end<=4;end++){const tiny=parse(JOB_HEADER+'\nA,A,'+da+',R,1,0,4,1,,\nB,B,'+db+',R,1,0,4,1,,',POOL_HEADER+'\nR,R,1,0,'+end);let max=0;for(let a=-1;a<end;a++)for(let b=-1;b<end;b++){if(a>=0&&a+da>end||b>=0&&b+db>end||a>=0&&b>=0&&a<b+db&&b<a+da)continue;max=Math.max(max,Number(a>=0)+Number(b>=0));}eq(solve(tiny).best.slots.length,max);}
const priority=parse(JOB_HEADER+'\nL,Low,2,A,1,0,4,1,,\nH,High,3,A,1,0,3,5,,',single(4));eq(solve(priority).best.slots.map(s=>s.id),['H']);
rej(()=>parse(JOB_HEADER+'\nX,X,0,A,1,0,4,1,,',single(4)));rej(()=>parse(chain,POOL_HEADER+'\nA,A,1,4,2'));
const tied=parse(JOB_HEADER+'\nZ,Z,2,A,1,0,2,3,,\nA,A,2,A,1,0,2,3,,',single(2));eq(solve(tied).deadline.slots[0].id,'A');
let seed=17;const rand=(n)=>((seed=(seed*1664525+1013904223)>>>0)%n);
for(let i=0;i<100;i++){const p=POOL_HEADER+'\nR,R,2,0,12\nS,S,1,0,10';const list=[];for(let j=0;j<8;j++){const d=1+rand(5),pool=rand(2)?'R':'R;S',dep=j>0&&rand(3)===0?'J'+rand(j):'';list.push(['J'+j,'Task '+j,d,pool,1+rand(2),rand(3),3+rand(8),1+rand(5),dep,''].join(','));}const data=parse(JOB_HEADER+'\n'+list.join('\n'),p);const plan=solve(data);eq(verify(data,plan.best,null),[]);eq(solve(data),plan);}
const held=parse(JOB_HEADER+'\nP,Unknown,1,SUP,1,0,5,1,,\nL,Locked,2,A,1,0,5,5,P,0\nF,Flex,2,A,1,0,3,3,,',single(3));const hp=solve(held).best;eq(hp.holds,[{id:'L',pool:'A',start:0,end:2}]);eq(hp.slots.length,0);assert(exportSchedule(held,hp).includes('"L","Locked","A","0","2","5","unresolved reserved hold"'));count++;eq(verify(held,hp,null),[]);assert(hp.unresolved.find(u=>u.id==='L').reason.includes('intentionally held'));count++;
const bad={...hp,slots:[{id:'F',pool:'A',start:0,end:2}],unresolved:hp.unresolved.filter(u=>u.id!=='F')};assert(verify(held,bad,null).some(e=>e.includes('Capacity violation')));count++;
for(const f of ['=1+1','  +1','\u200B-1','\uFEFF@sum','＝1','＋1','－1','＠cmd','\u00A0=1','−1'])eq(q(f),'"\''+f+'"');
eq(q('a,b'),'"a,b"');eq(q('normal'),'"normal"');eq(q('quote"'),'"quote"""');
const maxPools=POOL_HEADER+'\n'+Array.from({length:30},(_,i)=>'P'+i+',Pool '+i+',1,0,167').join('\n'),elig=Array.from({length:30},(_,i)=>'P'+i).join(';');const ms=[];for(const d of [1,8,28,70,84,150]){const maxJobs=JOB_HEADER+'\n'+Array.from({length:100},(_,i)=>['J'+i,'Job '+i,d,elig,1,0,166,1,'',''].join(',')).join('\n');const x=parse(maxJobs,maxPools);for(let k=0;k<4;k++){const start=performance.now(),v=solve(x);ms.push(performance.now()-start);eq(verify(x,v.best,null),[]);}}
ms.sort((a,b)=>a-b);console.log('24 max-cap runs: p95 '+Math.round(ms[Math.ceil(ms.length*.95)-1])+'ms; max '+Math.round(ms.at(-1))+'ms');
console.log(count+' planner assertions passed');
