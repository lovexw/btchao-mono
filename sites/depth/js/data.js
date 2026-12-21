import {SLOT,VENUES} from './format.js?v=54';
// 同源数据：甲骨文 btchao-depth-collect 每分钟直采六所订单簿，每 10 分钟写一次 /ten/*.json
export const ENDPOINT='/ten/latest.json';
export const RECENT='/ten/recent.json';
const MS=SLOT*1000;
const price=x=>Number.isFinite(x)&&x>0&&x<1e7;
const amount=x=>Number.isFinite(x)&&x>=0&&x<=1e14;
const time=x=>Number.isSafeInteger(x)&&x>0&&x%MS===0;
const check=ok=>{if(!ok)throw Error('Invalid ten-minute depth')};

function market(entry,i){
 check(Array.isArray(entry)&&entry.length===5);
 const [mid,lo,hi,levels,extra]=entry;
 check(price(mid)&&price(lo)&&price(hi)&&lo<mid&&hi>mid&&lo%10===0&&hi%10===0&&hi-lo<=160000);
 check(Array.isArray(levels)&&levels.length<=322&&Array.isArray(extra)&&extra.length===4);
 const bins=new Map();
 for(const cell of levels){
  check(Array.isArray(cell)&&cell.length===3);
  const [p,b,a]=cell;
  check(price(p)&&p%500===0&&p<hi&&p+500>lo&&!bins.has(p)&&amount(b)&&amount(a));
  bins.set(p,[b,a]);
 }
 for(const [k,item] of extra.entries()){
  if(item===null)continue;
  check(Array.isArray(item)&&item.length===3&&item[0]>0&&item[0]<=[.005,.01,.02,.05][k]+1e-8&&amount(item[1])&&amount(item[2]));
 }
 return {id:VENUES[i],mid,lo,hi,bins,extra};
}
export function parseBatch(q){
 check(q?.version===1&&q.interval===MS&&q.step===500&&Array.isArray(q.venues)&&q.venues.join()===VENUES.join()&&q.venues.length===6);
 check(time(q.start)&&time(q.end)&&q.end<=Date.now()+30000&&Array.isArray(q.rows)&&q.rows.length<=1008&&q.rows.length*MS===q.end-q.start);
 const rows=[];
 for(const [i,r] of q.rows.entries()){
  check(Array.isArray(r)&&r.length===4);
  const [t,n,depth,entries]=r;
  check(t===q.start+i*MS&&Number.isInteger(n)&&n>=0&&n<=10);
  if(!entries){check(entries===null&&depth===null);continue}
  check(n>=8&&Array.isArray(entries)&&entries.length===6);
  const markets=entries.map(market);
  if(depth!==null){
   check(Array.isArray(depth)&&depth.length===2&&depth[0]>0&&depth[0]<=.01000001&&Array.isArray(depth[1])&&depth[1].length===6);
   for(const a of depth[1])check(a===null||Array.isArray(a)&&a.length===2&&a.every(amount));
  }
  const mids=markets.map(m=>m.mid).sort((a,b)=>a-b);
  rows.push({t:t/1000,n,markets,mid:(mids[2]+mids[3])/2,depth});
 }
 return {rows,start:q.start/1000,end:q.end/1000};
}
// Keep a missing source distinct from a zero inside an observed book.
function grid(r,p){
 let b=0,s=0,complete=0,seen=0;
 for(const m of r.markets){
  if(m.hi<=p||m.lo>=p+500)continue;
  seen++;
  if(m.lo<=p&&m.hi>=p+500)complete++;
  const a=m.bins.get(p);
  if(a){b+=Math.round(100*a[0]);s+=Math.round(100*a[1])}
 }
 return seen?[b/100,0,s/100,complete,seen]:null;
}
export function mergeBatch(prev,batch){
 if(prev&&batch.end<prev.end)return null;
 const oldest=batch.end-1008*SLOT;
 const rows=[...(prev?.rows||[]).filter(r=>r.t>=oldest&&r.t<batch.start),...batch.rows];
 check(rows.length&&rows.length<=1008);
 let lo=Infinity,hi=0;
 for(const r of rows)for(const m of r.markets){
  lo=Math.min(lo,Math.floor(m.lo/500)*500);hi=Math.max(hi,Math.ceil(m.hi/500)*500);
 }
 check(hi>lo&&hi-lo<=500000);
 const lows=Array.from({length:(hi-lo)/500},(_,i)=>lo+500*i);
 for(const r of rows)if(!r.grid||r.base!==lo||r.grid.length!==lows.length){
  r.grid=lows.map(p=>grid(r,p));r.base=lo;
 }
 return {rows,lows,end:batch.end,target:batch.end-SLOT,generated:batch.end,
  status:'六所直采 · 10 分钟均值',budget:''};
}
async function fetchBatch(url){
 const res=await fetch(url,{credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(35000)});
 check(res.ok);
 return parseBatch(await res.json());
}
export async function loadSnapshot(){
 return mergeBatch(null,await fetchBatch(ENDPOINT));
}
export async function nextTen(state){
 // 静态文件不能按 ?after 过滤，增量改读只含最近 4 段的 recent.json（约 10KB）
 const batch=await fetchBatch(RECENT);
 if(batch.end<=state.end)return null;
 if(batch.start>state.end)return loadSnapshot();
 return mergeBatch(state,batch);
}
