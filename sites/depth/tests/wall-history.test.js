import test from 'node:test';
import assert from 'node:assert/strict';
import {createWallHistory} from '../js/wall-history.js';

// The view depends only on DOM creation and the caller's read-only functions.
class Element {
  constructor(tag){
    this.tag=tag;this.children=[];this.style={};this.textContent='';
  }
  append(...children){this.children.push(...children)}
  replaceChildren(...children){this.children=children}
  setAttribute(name,value){this[name]=value}
  flat(){
    return [this,...this.children.flatMap(e=>typeof e==='string'?[]:e.flat())];
  }
}
function harness(t){
  const old=globalThis.document;
  globalThis.document={createElement:tag=>new Element(tag)};
  t.after(()=>{if(old)globalThis.document=old;else delete globalThis.document});
  const root=new Element('div'),picked=[];
  const mount=createWallHistory(root,{
    rankValue:(r,p,side)=>r[side]?.[p]??null,
    strength:r=>r,
    onPick:(idx,price)=>picked.push([idx,price])
  });
  const all=cls=>root.flat().filter(n=>n.className?.split(' ').includes('wh-'+cls));
  const one=cls=>all(cls)[0];
  const render=(rows,options={})=>mount({rows,idx:rows.length-1,lows:[1000],span:1,threshold:100,venue:'all',...options});
  const counters=()=>all('counter').map(x=>x.textContent);
  return {root,all,one,render,picked,counters};
}
const rows=n=>Array.from({length:n},(_,i)=>({
  t:i*3600,bo:[100,100.5,99.5,100],co:[100,100.25,99.75,100],
  score:60,buy:i%2?70:100,sell:i%2?130:100
}));

test('six historical counters use completed non-overlapping horizons, correct venue and ten-sample minimum',t=>{
  const {render,all,counters}=harness(t);
  const data=rows(30);
  render(data,{idx:18});
  assert.equal(counters()[0],'9 / 9 次 · 样本不足');
  assert.equal(all('cell')[0].children[1].textContent,'—');
  render(data,{idx:19});
  assert.deepEqual(counters(),[10,10,10,0,10,10].map(n=>n+' / 10 次'));
  assert.equal(all('cell')[0].children[1].textContent,'100%');
  render(data,{idx:19,venue:'coinbase'});
  assert.deepEqual(counters().slice(0,3),['0 / 10 次','0 / 10 次','0 / 10 次']);
  render(data,{idx:19,span:4});
  assert.equal(counters()[0],'4 / 4 次 · 样本不足');
  render(data,{idx:19,span:24});
  assert.equal(counters()[0],'0 / 0 次 · 样本不足');
  const gap=rows(2);
  gap[1].bo=[102,102,102,102];
  render(gap);
  assert.equal(counters()[2],'1 / 1 次 · 样本不足');
});

test('no future leakage, discontinuous windows, missing scores or unbounded lookback',t=>{
  const {render,counters}=harness(t);
  const data=rows(20);
  data[0].score=60.1;
  data[2].score=null;
  data[4].t++;
  Object.defineProperty(data,10,{get(){throw Error('future reference')}});
  render(data,{idx:9});
  assert.equal(counters()[0],'3 / 3 次 · 样本不足');
  // Valid windows are 1→2 (end score missing), 5→6 and 7→8 (both buy increases).
  assert.equal(counters()[4],'0 / 2 次 · 样本不足');
  const long=rows(355);
  render(long);
  assert.equal(counters()[0],'168 / 168 次');
  long[353].score=null;
  render(long,{idx:353});
  assert.equal(counters()[0],'0 / 0 次 · 样本不足');
});

test('visible quantity, price linkage, time gap, threshold loss and side filtering',t=>{
  const {render,one,all,picked}=harness(t);
  const data=rows(8);
  const amount=(value,partial=false)=>({1000:{value,partial}});
  data[0][0]=amount(101);
  data[1][0]=amount(115,true);
  data[2][0]=amount(100);
  data[3][2]=amount(300);
  data[4][2]=amount(90,true);
  data[5][2]=amount(150);
  data[6].t+=3600;
  data[7].t+=3600;
  data[6][2]=amount(200);
  data[7][2]=amount(240);
  render(data);
  assert.deepEqual(all('status').map(x=>x.textContent),['仍达标','记录中断','记录中断','不再达标']);
  assert.equal(one('duration').textContent,'至少 2 小时');
  const [status,side]=one('filters').children;
  side.value='buy';side.onchange();
  assert.equal(all('entry').length,1);
  one('entry').onclick();
  assert.deepEqual(picked,[[1,1000]]);
  status.value='gap';status.onchange();
  assert.ok(one('empty'));
  side.value='sell';side.onchange();
  assert.equal(all('entry').length,2);
});

test('ledger pagination and threshold updates preserve direction filters',t=>{
  const {render,one,all}=harness(t);
  const data=rows(20);
  data.forEach((row,i)=>{row[0]={1000:{value:i%2?100:300}}});
  render(data);
  assert.equal(all('entry').length,6);
  one('foot').children[2].onclick();
  assert.equal(all('entry').length,4);
  const side=one('filters').children[1];
  side.value='buy';side.onchange();
  render(data,{threshold:300});
  assert.equal(side.value,'buy');
  assert.ok(one('empty'));
});
