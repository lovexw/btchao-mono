import {HOUR,SLOT,VENUES} from './format.js?v=53';

// Every amount is an average for a closed ten-minute window. All times are UTC seconds.
export function bookModel({rankValue,strength,samePriceChange}){
  let cache=new WeakMap(),cachedLows,cachedLimits;

  function levels(row,venue,pct=1){
    if(!row)return null;
    const s=strength(row,venue,pct);
    return s?.score==null?null:{...s,pct};
  }

  function compare(current,prior,venue){
    const a=levels(current,venue),b=levels(prior,venue);
    if(!a||!b)return null;
    const basis=(a.buy+a.sell)*(b.buy+b.sell);
    // Exact symmetric decomposition of 100*B/(B+S), including changes in scope.
    const factors=[50*(a.sell+b.sell)/basis,-50*(a.buy+b.buy)/basis];
    const changes=['buy','sell'].map((key,k)=>{
      const delta=a[key]-b[key];
      return {key,now:a[key],prev:b[key],delta,points:delta*factors[k]};
    });
    return {score:a.score,prev:b.score,diff:a.score-b.score,changes,span:a.span,priorSpan:b.span};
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
    const price=venue==='all'?row.mid:row.markets.find(m=>m.id===venue)?.mid;
    if(!Number.isFinite(price))return null;
    const result={row,peaks,price,scores:VENUES.map(v=>strength(row,v)?.score??null)};
    hit.set(venue,result);
    return result;
  }

  function timeline({rows,lows,idx,venue,span,paired},hours){
    const limits=[lows.length,lows[0],lows.at(-1)].join('/');
    if(lows!==cachedLows||limits!==cachedLimits){
      cachedLows=lows;cachedLimits=limits;cache=new WeakMap();
    }
    const end=rows[idx].t,first=Math.max(rows[0].t,end-hours*HOUR+SLOT);
    const lag=Math.round(span*HOUR),times=new Map();
    for(let i=idx;i>=0&&rows[i].t>=first-lag;i--)times.set(rows[i].t,i);
    const columns=[];
    for(let t=first;t<=end;t+=SLOT){
      const i=times.get(t),entry=frame(rows[i],lows,venue);
      const prior=rows[times.get(t-lag)],cells=new Map();
      if(entry&&prior){
        for(const p of lows){
          // A 500-dollar band can contain both bids and asks. Preserve both.
          const bid=samePriceChange(entry.row,prior,p,0,venue,paired);
          const ask=samePriceChange(entry.row,prior,p,2,venue,paired);
          if(bid||ask)cells.set(p,[bid,ask]);
        }
      }
      columns.push({i,t,entry,cells});
    }
    return {columns,latest:columns.at(-1).entry,base:frame(rows[times.get(end-lag)],lows,venue)};
  }
  return {levels,compare,timeline};
}
