// The same $10 price-level model is used on both hourly sites. All times are UTC seconds.
export function bookModel({series, rankValue, strength, samePriceChange}){
  let cache = new WeakMap(), cachedLows;
  const markets = v => v==='all' ? [0,1] : v==='binance' ? [0] : [1];

  function levels(row, venue, pct=5){
    if(!row) return null;
    const sides=[new Map(),new Map()];
    let eligible=0, matched=0, buy=0, sell=0, valid=true;
    for(const k of markets(venue)){
      const bar=k ? row.co : row.bo, raw=row.depth?.[k];
      if(!bar||!raw)return null;
      const center=Math.round(bar[3]/10)*10;
      const width=Math.floor(bar[3]*(pct/100)/10), book=series(raw);
      let possible=0, used=0;
      for(let d=10;d<=width*10;d+=10){
        const low=center-d, high=center+d;
        if(low+10>=bar[2]||high-10<=bar[1])continue;
        possible++;
        const i=(low-raw[0])/10*8, j=(high-raw[0])/10*8;
        if(i<0||j+8>book.byteLength)continue;
        const b=book.getFloat64(i,true), s=book.getFloat64(j,true);
        if(!Number.isFinite(b)||!Number.isFinite(s))continue;
        // A price on one venue never matches the same price on the other.
        sides[0].set(k+':'+low,b); sides[1].set(k+':'+high,s);
        used++;buy+=b;sell+=s;
      }
      if(!possible||2*possible<width||used*5<possible*4)valid=false;
      eligible+=possible;matched+=used;
    }
    const score=valid&&buy+sell>0 ? 100*buy/(buy+sell) : null;
    return {sides,matched,eligible,score,buy,sell,pct};
  }

  function compare(current,prior,venue){
    const a=levels(current,venue), b=levels(prior,venue);
    if(a?.score==null||b?.score==null)return null;
    const basis=(a.buy+a.sell)*(b.buy+b.sell);
    // Exact midpoint decomposition of 100*B/(B+S). The two terms sum to the index change.
    const factors=[50*(a.sell+b.sell)/basis,-50*(a.buy+b.buy)/basis];
    const changes=['buy','sell'].map((key,k)=>{
      let count=0,before=0,after=0;
      for(const [id,v] of a.sides[k])if(b.sides[k].has(id)){
        after+=v;before+=b.sides[k].get(id);count++;
      }
      const delta=a[key]-b[key],common=count?after-before:null;
      return {key,now:a[key],prev:b[key],delta,count,common,
        window:count?delta-common:null,points:delta*factors[k]};
    });
    return {score:a.score,prev:b.score,diff:a.score-b.score,changes};
  }

  function frame(row,lows,venue){
    if(!row)return null;
    let hit=cache.get(row);
    if(!hit)cache.set(row,hit=new Map());
    if(hit.has(venue))return hit.get(venue);
    const peaks=[0,2].map(side=>{
      let best=null;
      for(const p of lows){
        const r=rankValue(row,p,side,venue);
        if(r?.value>0&&(!best||r.value>best.value||
          (r.value===best.value&&best.partial&&!r.partial)))best={...r,p,side};
      }
      return best;
    });
    const result={row,peaks,close:(venue==='coinbase'?row.co:row.bo)[3],
      scores:['binance','coinbase'].map(v=>strength(row,v).score)};
    hit.set(venue,result);
    return result;
  }

  function timeline({rows,lows,idx,venue,span,paired},hours){
    if(lows!==cachedLows){
      cachedLows=lows;
      cache=new WeakMap();
    }
    const end=rows[idx].t, first=Math.max(rows[0].t,end-(hours-1)*3600);
    const times=new Map();
    for(let i=idx;i>=0&&rows[i].t>=first-span*3600;i--)times.set(rows[i].t,i);
    const columns=[];
    for(let t=first;t<=end;t+=3600){
      const i=times.get(t), entry=frame(rows[i],lows,venue);
      const prior=rows[times.get(t-span*3600)], cells=new Map();
      if(entry&&prior){
        for(const p of lows){
          // rankValue requires the entire band below every low or above every high.
          // Both sides cannot qualify on the same hourly band.
          for(const side of [0,2]){
            const v=samePriceChange(entry.row,prior,p,side,venue,paired);
            if(v){cells.set(p,{...v,side});break}
          }
        }
      }
      columns.push({i,t,entry,cells});
    }
    return {columns,latest:columns.at(-1).entry,
      base:frame(rows[times.get(end-span*3600)],lows,venue)};
  }
  return {levels,compare,timeline};
}
