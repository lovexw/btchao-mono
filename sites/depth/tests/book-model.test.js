import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {bookModel} from '../js/book-model.js';
import * as metrics from '../js/metrics.js';
import {snapshot} from '../js/data.js';

const {parts, generated}=JSON.parse(readFileSync(new URL('../data/manifest.json',import.meta.url)));
const raw=[];
for(const {start,count,sha256} of parts){
  raw.push(...JSON.parse(readFileSync(new URL('../data/hours/'+start+'-'+count+'-'+sha256.slice(0,16)+'.json',import.meta.url))));
  if(raw.length>=301)break;
}
const {rows,lows}=snapshot(raw.slice(0,301),generated);
const lens=bookModel(metrics);
const near=(v,e)=>assert.ok(Math.abs(v-e)<1e-6,[v,e].join(' vs '));

test('each score matches the original paired index and contributions add to the change',()=>{
  for(const venue of ['all','binance','coinbase']){
    for(let i=0;i<rows.length;i++){
      const a=lens.levels(rows[i],venue), orig=metrics.strength(rows[i],venue);
      assert.deepEqual([a.buy,a.sell,a.matched,a.eligible,a.score],[orig.buy,orig.sell,orig.pairs,orig.total,orig.score]);
      const prior=rows[i-4], result=lens.compare(rows[i],prior,venue);
      if(orig.score==null||metrics.strength(prior,venue).score==null)assert.equal(result,null);
      else{
        const [b,s]=result.changes;
        near(b.points+s.points,result.diff);
        for(const side of [b,s])if(side.count)near(side.common+side.window,side.delta);
      }
    }
  }
  const obs=lens.compare(rows[300],rows[296],'all');
  assert.deepEqual(obs.changes.map(c=>c.count),[331,370]);
  assert.equal(obs.diff.toFixed(1),'37.5');
});

test('cumulative bands use paired levels within each venue and gaps never become zeros',()=>{
  const r=rows[300];
  const bands=[1,2,3,5].map(p=>lens.levels(r,'all',p));
  for(const [i,b] of bands.entries()){
    if(i)assert.ok(b.buy>=bands[i-1].buy&&b.sell>=bands[i-1].sell);
    assert.equal(b.sides[0].size,b.matched);
    for(const key of b.sides[0].keys()){
      const [k,p]=key.split(':').map(Number);
      const close=(k?r.co:r.bo)[3], center=Math.round(close/10)*10;
      assert.ok(center-p<=b.pct*close/100);
      assert.ok(b.sides[1].has(k+':'+(2*center-p)));
    }
  }
  const half={...r,depth:[r.depth[0],null]};
  assert.equal(lens.levels(half,'all'),null);
  assert.ok(lens.levels(half,'binance').score>0);
  assert.equal(lens.compare(r,half,'all'),null);
});

test('replay respects selected timestamp, missing reference hour and side',()=>{
  const venue='coinbase', cfg={rows,lows,idx:298,venue,span:4,paired:true};
  const obs=lens.timeline(cfg,24);
  assert.equal(obs.columns.length,24);
  assert.equal(obs.latest.row,rows[298]);
  assert.equal(obs.latest.close,rows[298].co[3]);
  for(const {p,side,value} of obs.latest.peaks){
    assert.equal(value,Math.max(...lows.map(low=>metrics.rankValue(rows[298],low,side,venue)?.value??0)));
  }
  for(const [p,{side,delta}] of obs.columns.at(-1).cells){
    near(delta,metrics.samePriceChange(rows[298],rows[294],p,side,venue,true).delta);
  }
  const gap=lens.timeline({...cfg,rows:rows.filter((_,i)=>i!==294),idx:297},168);
  assert.equal(gap.columns.length,168);
  assert.equal(gap.base,null);
  assert.equal(gap.columns.at(-5).entry,null);
  assert.equal(gap.columns.at(-1).cells.size,0);
  assert.equal(gap.latest.row,rows[298]);
  const reduced=lens.timeline({...cfg,lows:[obs.latest.peaks[1].p]},24);
  assert.equal(reduced.latest.peaks[0],null);
  assert.deepEqual(reduced.latest.peaks[1],obs.latest.peaks[1]);
  const full=lens.timeline(cfg,24);
  assert.deepEqual(full.latest.peaks,obs.latest.peaks);
  for(const p of lows){
    const v=metrics.rankValue(rows[298],p,0,venue);
    if(v)assert.equal(metrics.rankValue(rows[298],p,2,venue),null);
  }
});
