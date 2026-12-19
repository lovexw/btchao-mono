// Depth arrays use $10 steps. Non-finite samples denote missing levels.
const decoded=new WeakMap();
function series(entry){
 if(!decoded.has(entry)){
  const bytes=Uint8Array.from(atob(entry[1]),s=>s.charCodeAt(0));
  decoded.set(entry,new DataView(bytes.buffer));
 }
 return decoded.get(entry);
}
// BEGIN DEPTH RANKS
// Cache immutable source books only. Each bucket keeps its own venue's visible level count.
const rankBookCache=new WeakMap();
function rankBucket(d,p){
 let book=rankBookCache.get(d);
 if(!book||book.base!==d[0]||book.raw!==d[1]){
  const bytes=Uint8Array.from(atob(d[1]),s=>s.charCodeAt(0));
  book={base:d[0],raw:d[1],values:new DataView(bytes.buffer),bands:new Map()};
  rankBookCache.set(d,book);
 }
 if(!book.bands.has(p)){
  const stop=Math.min(p+500,book.base+book.values.byteLength/8*10);
  let amount=0,count=0;
  for(let q=Math.max(p,book.base);q<stop;q+=10){
   const v=book.values.getFloat64((q-book.base)/10*8,true);
   if(Number.isFinite(v)){amount+=v;count++}
  }
  book.bands.set(p,{amount,count});
 }
 return book.bands.get(p);
}
function rankValue(r,p,side,venue){
 if(!r)return null;
 let value=0,partial=false;
 for(const k of (venue==='all'?[0,1]:venue==='binance'?[0]:[1])){
  const candle=k?r.co:r.bo;
  // The most extreme $10 level must pass the same side test as the chart.
  if(!candle||!r.depth[k]||!(side===0?p+500<candle[2]:p-10>candle[1]))return null;
  const part=rankBucket(r.depth[k],p);
  if(!part.count)return null;
  value+=part.amount;partial=partial||part.count<50;
 }
 return {value,partial};
}
function depthRanks(rows,lows,idx,lookback,side,venue,threshold=15000000){
 const here=rows[idx],then=rows.find(r=>r.t===here.t-lookback*3600);
 const up=[],down=[],walls=[];
 let observed=0,pairs=0,partialCount=0;
 for(let j=0;j<lows.length;j++){
  const p=lows[j],curr=rankValue(here,p,side,venue);
  if(!curr)continue;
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
   if(i<0||rows[i].t!==here.t-item.hours*3600){item.limited=true;break}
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
// END DEPTH RANKS
// BEGIN PRESSURE
function pressureZone(row,side,n,lows){
 const values=lows.map(p=>rankValue(row,p,side,'all'));
 let peak=-1;
 for(let j=0;j<values.length;j++){
  const v=values[j],best=values[peak];
  if(v?.value>0&&(!best||v.value>best.value||(v.value===best.value&&best.partial&&!v.partial)))peak=j;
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
// Match both sides at the same distance from each venue's rounded close.
function strength(row,venue){
 let buy=0,sell=0,pairs=0,total=0,ok=!!row;
 for(const k of (venue==='all'?[0,1]:venue==='binance'?[0]:[1])){
  const candle=k?row?.co:row?.bo,d=row?.depth?.[k];
  if(!candle||!d){ok=false;continue}
  const center=Math.round(candle[3]/10)*10,width=Math.floor(candle[3]*.05/10);
  const book=series(d);
  let eligible=0,matched=0;
  for(let j=1;j<=width;j++){
   const lo=center-j*10,hi=center+j*10;
   if(!(lo+10<candle[2]&&hi-10>candle[1]))continue;
   eligible++;
   const a=(lo-d[0])/10*8,b=(hi-d[0])/10*8;
   if(a<0||b+8>book.byteLength)continue;
   const bid=book.getFloat64(a,true),ask=book.getFloat64(b,true);
   if(!Number.isFinite(bid)||!Number.isFinite(ask))continue;
   buy+=bid;sell+=ask;matched++;
  }
  if(!eligible||eligible*2<width||matched*5<eligible*4)ok=false;
  pairs+=matched;total+=eligible;
 }
 return {score:ok&&buy+sell>0?100*buy/(buy+sell):null,buy,sell,pairs,total};
}
// END PRESSURE
// BEGIN COMMON LEVELS
function samePriceChange(row,prior,p,side,venue,allowPartial){
 const first=rankValue(row,p,side,venue),second=rankValue(prior,p,side,venue);
 if(!first||!second)return null;
 if(!first.partial&&!second.partial)return {now:first.value,prev:second.value,delta:first.value-second.value,partial:false};
 if(!allowPartial)return null;
 const counts=[];
 let now=0,prev=0;
 for(const k of (venue==='all'?[0,1]:venue==='binance'?[0]:[1])){
  const a=row.depth[k],b=prior.depth[k],x=series(a),y=series(b);
  let count=0;
  for(let q=p;q<p+500;q+=10){
   const i=(q-a[0])/10*8,j=(q-b[0])/10*8;
   if(i<0||j<0||i+8>x.byteLength||j+8>y.byteLength)continue;
   const u=x.getFloat64(i,true),v=y.getFloat64(j,true);
   if(Number.isFinite(u)&&Number.isFinite(v)){now+=u;prev+=v;count++}
  }
  if(count<45)return null;
  counts.push((k?'Coinbase ':'Binance ')+count+'/50');
 }
 return {now,prev,delta:now-prev,partial:true,coverage:counts.join(' · ')};
}
// END COMMON LEVELS

export { series, rankValue, depthRanks, pressureZone, strength, samePriceChange };
