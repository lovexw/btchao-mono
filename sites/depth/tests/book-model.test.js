import test from 'node:test';
import assert from 'node:assert/strict';
import {bookModel} from '../js/book-model.js';
import {createLens} from '../js/book-lens.js';
import {VENUES,NAMES,SLOT} from '../js/format.js';
import * as metrics from '../js/metrics.js';

function frame(i){
  const mid=42250+(i%4)*10;
  const markets=VENUES.map((id,j)=>{
    const buy=(j+1)*(i%5+2)*50000,sell=(6-j)*(i%9+5)*30000;
    const extra=[.005,.01,.02,.05].map(span=>[span,buy*span*40,sell*span*40]);
    return {id,mid:mid+j-2.5,lo:41500,hi:43000,extra,
      bins:new Map([[41500,[2*buy,0]],[42000,[buy,sell]],[42500,[0,sell*2]]])};
  });
  return {t:i*SLOT,mid,markets,n:9};
}
const rows=Array.from({length:301},(_,i)=>frame(i)),lows=[41500,42000,42500];
const lens=bookModel(metrics);
const near=(v,e)=>assert.ok(Math.abs(v-e)<1e-6,[v,e].join(' vs '));

test('shared ten-minute pressure, all six and each venue, components sum to score difference',()=>{
  for(const venue of ['all',...VENUES]){
    for(let i=1;i<rows.length;i++){
      const a=lens.levels(rows[i],venue),ref=metrics.strength(rows[i],venue,1);
      assert.equal(a.score,ref.score);
      assert.equal(a.span,.01);
      assert.equal(a.pairs,venue==='all'?6:1);
      const result=lens.compare(rows[i],rows[i-1],venue);
      const [b,s]=result.changes;
      near(b.points+s.points,result.diff);
      near(b.delta,a.buy-metrics.strength(rows[i-1],venue,1).buy);
    }
  }
  assert.equal(lens.compare(rows[0],undefined,'all'),null);
});

test('cumulative depth uses the actual common radius, missing tiers stay missing',()=>{
  const r=frame(50);
  const bands=[.5,1,2,5].map(pct=>lens.levels(r,'all',pct));
  for(const [i,b] of bands.entries()){
    if(i)assert.ok(b.buy>bands[i-1].buy&&b.sell>bands[i-1].sell);
    assert.equal(b.span,b.pct/100);
  }
  for(const m of r.markets)m.extra[3]=m.extra[2];
  assert.equal(lens.levels(r,'all',5).span,.02);
  r.markets[2].extra[1]=null;
  assert.equal(lens.levels(r,'all'),null);
  assert.equal(lens.levels(r,'okx'),null);
  assert.ok(lens.levels(r,'upbit').score>0);
});

test('exact timestamp lag across missing windows and concurrent bids and asks in one band',()=>{
  const venue='kraken',cfg={rows,lows,idx:298,venue,span:4,paired:true};
  const obs=lens.timeline(cfg,24);
  assert.equal(obs.columns.length,144);
  assert.equal(obs.latest.row,rows[298]);
  assert.equal(obs.latest.price,rows[298].markets[4].mid);
  assert.equal(obs.latest.scores.length,6);
  assert.equal(obs.base.row,rows[274]);
  for(const {p,side,value} of obs.latest.peaks){
    assert.equal(value,Math.max(...lows.map(low=>metrics.rankValue(rows[298],low,side,venue)?.value??0)));
    assert.equal(p,side===0?41500:42500);
  }
  const pair=obs.columns.at(-1).cells.get(42000);
  for(const [k,change] of pair.entries()){
    near(change.delta,metrics.samePriceChange(rows[298],rows[274],42000,k*2,venue,true).delta);
  }
  const gap=lens.timeline({...cfg,rows:rows.filter((_,i)=>i!==274),idx:297},168);
  assert.equal(gap.columns.length,299);
  assert.equal(gap.base,null);
  assert.equal(gap.columns.at(-25).entry,null);
  assert.equal(gap.columns.at(-1).cells.size,0);
  assert.equal(gap.latest.row,rows[298]);
  const ten=lens.timeline({...cfg,span:1/6,venue:'all'},24);
  assert.equal(ten.base.row,rows[297]);
  assert.equal(ten.latest.price,rows[298].mid);
  const reduced=lens.timeline({...cfg,lows:[42500]},24);
  assert.equal(reduced.latest.peaks[0],null);
  assert.deepEqual(reduced.latest.peaks[1],obs.latest.peaks[1]);
  assert.deepEqual(lens.timeline(cfg,24).latest.peaks,obs.latest.peaks);
});

test('six series, time-linked price bands and mixed cells are usable in the public lens',()=>{
  const nodes=new Map();
  function node(id){
    if(!nodes.has(id))nodes.set(id,{
      setAttribute(){},lastElementChild:{setAttribute(){}},getBoundingClientRect(){return {width:360,height:180,left:0,top:0}}
    });
    return nodes.get(id);
  }
  const root={querySelector:node,querySelectorAll:()=>[]};
  const selections=[],render=createLens(root,{...metrics,onPick:(...args)=>selections.push(args)});
  render({rows,lows,idx:300,venue:'all',span:1/6,paired:true});
  for(const name of NAMES)assert.ok(node('#obKey').innerHTML.includes(name));
  assert.match(node('#obAsOf').textContent,/10 分钟前/);
  assert.match(node('#obDivRead').textContent,/Upbit/);
  assert.match(node('#obHeat').innerHTML,/v8\.5/);
  assert.doesNotMatch(node('#obHeat').innerHTML,/NaN|undefined/);
  node('#obDivergence').onkeydown({key:'ArrowLeft',preventDefault(){}});
  node('#obDivergence').onkeydown({key:'Enter'});
  assert.equal(selections[0][0],299);
});
