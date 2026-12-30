import {SLOT,HOUR,VENUES,NAMES} from './format.js?v=55';

const chosen=(r,v)=>!r?[]:v==='all'?r.markets:r.markets.filter(m=>m.id===v);
export function band(m,p){
 const lo=Math.max(p,m.lo),hi=Math.min(p+500,m.hi);
 if(hi<=lo)return null;
 const [buy,sell]=m.bins.get(p)??[0,0];
 return {lo,hi,buy,sell,full:hi-lo===500};
}
export function rankValue(r,p,side,venue){
 let value=0,partial=false,seen=0;
 for(const m of chosen(r,venue)){
  const v=band(m,p);
  if(!v){partial=true;continue}
  value+=side===0?v.buy:v.sell;partial||=!v.full;seen++;
 }
 return seen?{value,partial}:null;
}
// Both windows must expose the same part of a venue's price band.
// A change in coverage must never be counted as a change in resting size.
export function samePriceChange(row,prior,p,side,venue,allowPartial){
 if(!row||!prior)return null;
 let now=0,prev=0,partial=false;
 const counts=[];
 for(const m of chosen(row,venue)){
  const k=VENUES.indexOf(m.id),a=band(m,p),b=band(prior.markets[k],p);
  if(!a||!b||a.lo!==b.lo||a.hi!==b.hi){partial=true;continue}
  partial||=!a.full;
  now+=side===0?a.buy:a.sell;prev+=side===0?b.buy:b.sell;
  counts.push(NAMES[k]);
 }
 if(!counts.length||(!now&&!prev)||partial&&!allowPartial)return null;
 return {now,prev,delta:now-prev,partial,coverage:counts.join(' · ')};
}
export function strength(row,venue='all',cap=1){
 const list=chosen(row,venue),key=[.5,1,2,5].indexOf(cap);
 let buy=0,sell=0,span=null,pairs=0;
 for(const m of list){
  const v=m.extra[key];if(!v)continue;
  if(span!==null&&Math.abs(span-v[0])>1e-8)continue;
  span=v[0];buy+=v[1];sell+=v[2];pairs++;
 }
 const total=venue==='all'?6:1;
 return {score:pairs===total&&buy+sell>0?100*buy/(buy+sell):null,buy,sell,pairs,total,span};
}
// 挂单占比极小的交易所会被小单带出极端分数：照常列出分数，但不参与分差和多空家数。
export const MIN_SHARE=.005;
export function breadth(row){
 const near=strength(row),list=VENUES.map((id,i)=>({...strength(row,id),name:NAMES[i]}));
 const pool=list.reduce((sum,v)=>sum+v.buy+v.sell,0);
 for(const v of list)v.thin=v.score!=null&&v.buy+v.sell<pool*MIN_SHARE;
 const counted=list.filter(v=>v.score!=null&&!v.thin),scores=counted.map(v=>v.score);
 return {near,list,counted,thin:list.filter(v=>v.thin).map(v=>v.name),
  bid:scores.filter(v=>v>50).length,ask:scores.filter(v=>v<50).length,
  spread:scores.length>1?Math.max(...scores)-Math.min(...scores):null};
}
export function stats(r,lo,hi){
 const min=Math.min(...r.markets.map(m=>m.lo)),max=Math.max(...r.markets.map(m=>m.hi));
 if(lo==null||hi==null)return {reason:'无可用区间',min,max};
 if(hi<=min||lo>=max)return {reason:'超出盘口覆盖',min,max};
 const side=[0,0,0],counts=[],sums=[],perVenue=[];
 for(const m of r.markets){
  const low=Math.max(lo,m.lo),high=Math.min(hi,m.hi);
  counts.push(Math.max(0,high-low));
  if(high<=low){perVenue.push(null);sums.push(null);continue}
  let b=0,a=0;
  for(let p=Math.floor(low/500)*500;p<high;p+=500){
   const data=m.bins.get(p);if(!data)continue;
   b+=Math.round(100*data[0]);a+=Math.round(100*data[1]);
  }
  perVenue.push([b/100,0,a/100]);sums.push((a+b)/100);side[0]+=b/100;side[2]+=a/100;
 }
 const fullCount=counts.filter(v=>v===hi-lo).length,seen=counts.filter(Boolean).length;
 if(!seen)return {reason:'所选区间无数据',min,max};
 return {min,max,side,counts,sums,perVenue,all:side[0]+side[2],partial:fullCount<6,fullCount,seen};
}
export function depthRanks(rows,lows,idx,lookback,side,venue,threshold=15000000){
 const here=rows[idx],then=rows.find(r=>r.t===here.t-lookback*HOUR);
 const up=[],down=[],walls=[];
 let observed=0,pairs=0,partialCount=0;
 for(let j=0;j<lows.length;j++){
  const p=lows[j],curr=rankValue(here,p,side,venue);
  if(!curr||!curr.value&&!then)continue;
  observed++;if(curr.partial)partialCount++;
  const before=rankValue(then,p,side,venue);
  const now=curr.value,prev=before&&!curr.partial&&!before.partial?before.value:null;
  const delta=prev===null?null:now-prev;
  const item={j,now,prev,delta,hours:0,limited:false,partial:curr.partial};
  if(prev!==null){
   pairs++;
   if(Math.abs(delta)>=.01)(delta>0?up:down).push(item);
  }
  if(now<=threshold)continue;
  item.hours=1;
  for(let i=idx-1;;i--){
   if(i<0||rows[i].t!==here.t-item.hours*SLOT){item.limited=true;break}
   const z=rankValue(rows[i],p,side,venue);
   if(!z||z.value<=threshold){item.limited=!z||z.partial;break}
   item.hours++;
  }
  walls.push(item);
 }
 up.sort((a,b)=>b.delta-a.delta||a.j-b.j);
 down.sort((a,b)=>a.delta-b.delta||a.j-b.j);
 walls.sort((a,b)=>b.hours-a.hours||b.now-a.now||a.j-b.j);
 return {up,down,walls,observed,pairs,partialCount,hasBase:!!then};
}
// 六所合计选最大墙时，优先取六所都完整覆盖的价档：远处只有某一所看得到的档位
// 金额再大，也不能让它当一分钟的「最大墙」，否则看上去像墙突然跳了几千美元。
export function outranks(v,best,pooled){
 if(!(v?.value>0))return false;
 if(!best)return true;
 if(pooled&&v.partial!==best.partial)return !v.partial;
 return v.value>best.value||v.value===best.value&&best.partial&&!v.partial;
}
export function pressureZone(row,side,n,lows){
 const values=lows.map(p=>rankValue(row,p,side,'all'));
 let peak=-1;
 for(let j=0;j<values.length;j++){
  if(outranks(values[j],values[peak],true))peak=j;
 }
 if(peak<0)return null;
 let a=peak,b=peak;
 while(b-a+1<n){
  const left=lows[a-1]===lows[a]-500?values[a-1]?.value:0;
  const right=lows[b+1]===lows[b]+500?values[b+1]?.value:0;
  if(!(left>0||right>0))break;
  if((left||0)>=(right||0))a--;else b++;
 }
 return {lo:lows[a],hi:lows[b]+500,peak:lows[peak],amount:values[peak].value,partial:values[peak].partial};
}
