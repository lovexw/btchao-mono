import { HOUR, WEEK50, local, date, hour, rangeLabel, mark, num, usd, level, amount, total, full } from './format.js';
import { series, rankValue, depthRanks, pressureZone, strength, samePriceChange } from './metrics.js';
import { createCharts } from './charts.js';
import { createLens } from './book-lens.js';
import { createWallHistory } from './wall-history.js';

// Mount once, after every referenced data part has been checked.
export function mount(DATA) {
const {rows,lows}=DATA, $=id=>document.getElementById(id);
const byTime=new Map(rows.map((r,i)=>[r.t,i])),report=byTime.get(WEEK50);
const canvas=$('chart'),tip=$('tip');
const W=canvas.width,H=canvas.height,L=181,R=1660,A=1706,Z=2224,T=267,B=1183;
const ink='#121f39',muted='#50617b',line='#dce3ed',buy='#00775e',sell='#bf1b55',mixed='#7987a2',gap='#e7ebf2';
let lower,upper;
const bandTitle=()=>lower==null?"暂无买档":'$'+usd(lower)+'–'+usd(upper);
const compact=x=>x>=1e8?num(x/1e8)+' 亿':x>=1e4?amount(x):num(x);
function limits(r){
 const [a,b]=r.depth;
 return [Math.max(a[0],b[0]),Math.min(...r.depth.map(d=>d[0]+series(d).byteLength/8*10))];
}
function stats(r,lo=lower,hi=upper){
 const [min,max]=limits(r);
 if(lo==null||hi==null)return {reason:'无可用区间',min,max};
 const n=(hi-lo)/10;
 if(hi<=min||lo>=max)return {reason:'超出双所共同范围',min,max};
 const sums=[0,0],side=[0,0,0],counts=[0,0],perVenue=[[0,0,0],[0,0,0]];
 r.depth.forEach((entry,i)=>{
  const book=series(entry),c=i?r.co:r.bo;
  const stop=Math.min(hi,entry[0]+book.byteLength/8*10);
  for(let p=Math.max(lo,entry[0]);p<stop;p+=10){
   const v=book.getFloat64((p-entry[0])/10*8,true);
   if(!Number.isFinite(v))continue;
   counts[i]++;sums[i]+=v;
   const k=p+10<c[2]?0:p-10>c[1]?2:1;
   side[k]+=v;perVenue[i][k]+=v;
  }
 });
 if(counts.includes(0))return {reason:'有交易所缺少所选价阶',min,max,n,counts};
 return {min,max,n,counts,sums,side,perVenue,all:sums[0]+sums[1],partial:counts.some(x=>x!==n)};
}
function zone(r){
 const z=stats(r);
 return z.reason||z.partial?null:z.sums;
}
function parsePrice(raw){
 const s=String(raw).normalize('NFKC').trim().replace(/^\$\s*/,'');
 if(!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,3})?[kK]?$/.test(s))return NaN;
 const k=/[kK]$/.test(s),[a,b='']=s.replace(/[,kK]/g,'').split('.');
 return k?Number(a+b.padEnd(3,'0')):Number(a+'.'+b);
}
function priceError(lo,hi){
 let error='';
 if(![lo,hi].every(v=>Number.isSafeInteger(v)&&v>0&&v%10===0))error='请填写 10 美元的正整数倍，例如 41,200 或 41.2k。';
 else if(lo>=hi)error='上限需要高于下限。';
 else if(hi>10000010)error='价格超出可用范围。';
 return error;
}
function choose(lo,hi){
 const message=$('rangeMessage'),error=priceError(lo,hi);
 if(error){message.textContent=error+' 当前仍显示 '+bandTitle()+'。';return false}
 zoneAuto[0]=zoneDirty[0]=false;
 lower=lo;upper=hi;
 $('fromPrice').value=usd(lo);$('toPrice').value=usd(hi);
 message.textContent='';
 show(idx,focus);
 return true;
}
function summary(r){
 const z=stats(r);
 const mode=$('trendMode').value;
 $('primaryTitle').textContent=mode==='bid'?'买单区间':mode==='all'?'全部挂单区间':'主区间 · 卖单';
 for(const [prefix,d,title,kind] of [['bid',z,bandTitle(),mode],['sell',stats(r,askLower,askUpper),askTitle(),'ask']]){
  const pair=direction(d,kind);
  $(prefix+'Label').textContent=title+' · '+(d.reason|| (d.partial?'部分可见':'两家合计'));
  $(prefix+'Total').textContent=d.reason?'—':'$'+num(pair[0]+pair[1]);
  $(prefix+'B').textContent='Binance '+(d.reason?'—':'$'+num(pair[0]));
  $(prefix+'C').textContent='Coinbase '+(d.reason?'—':'$'+num(pair[1]));
 }
 const state=z.reason?'不合计':z.partial?'部分可见':'合计';
 $('spanread').textContent='主区间全部挂单　'+state+(z.reason?'':' $'+num(z.all));
 $('split').textContent=z.reason?z.reason:'Binance $'+num(z.sums[0])+'　Coinbase $'+num(z.sums[1]);
 $('rangeSides').textContent=z.reason?'':'估买 $'+num(z.side[0])+'　估卖 $'+num(z.side[2])+'　方向不明 $'+num(z.side[1]);
 $('coverage').textContent=(z.counts?'Binance '+z.counts[0]+'/'+z.n+' 阶 · Coinbase '+z.counts[1]+'/'+z.n+' 阶　':'')+
  '双所共同范围 $'+usd(z.min)+' 至 $'+usd(z.max)+'（不含）';
 $('coverage').className=z.reason||z.partial?'partial':'';
 const a=stats(r,askLower,askUpper);
 $('sellRead').textContent='卖单区间全部挂单　'+(a.reason?'不合计':(a.partial?'部分可见 ':'合计 ')+'$'+num(a.all));
 $('sellDetails').textContent=a.reason||('估卖 $'+num(a.side[2])+'　估买 $'+num(a.side[0])+'　方向不明 $'+num(a.side[1]));
 $('sellCoverage').textContent=a.counts?'Binance '+a.counts[0]+'/'+a.n+' 阶 · Coinbase '+a.counts[1]+'/'+a.n+' 阶':'';
 $('sellCoverage').className=a.reason||a.partial?'partial':'';
 $('closes').textContent='Binance 收盘 $'+num(r.bo[3])+'　Coinbase 收盘 $'+num(r.co[3]);
}
let idx=rows.length-1,anchor=idx,focus=-1,view;
const trendTop=1398,trendBottom=1706;
const controls=['lineB','lineC','lineT','compare'];
const colorsT=['#bf6700','#1260ce','#5537a8',sell];
const labelsT=['Binance','Coinbase','两家合计','对比卖单合计'];
const modes={all:'全部挂单',bid:'估计买单',ask:'估计卖单'};
let askLower,askUpper,trend;
const askTitle=()=>askLower==null?"暂无卖档":'$'+usd(askLower)+'–'+usd(askUpper);
function selectAsks(lo,hi){
 const error=priceError(lo,hi);
 if(error){$('askMessage').textContent=error+' 仍使用 '+askTitle();return}
 zoneAuto[1]=zoneDirty[1]=false;
 askLower=lo;askUpper=hi;
 $('askLo').value=usd(lo);$('askHi').value=usd(hi);
 $('askMessage').textContent='';
 show();
}
function direction(z,mode){
 if(z.reason)return [null,null];
 return mode==='all'?z.sums:z.perVenue.map(v=>v[mode==='bid'?0:2]);
}
// Find an unchanged price interval with finite values on both venues in every hour.
function comparable(hours){
 let lo=lower,hi=upper;
 const books=[];
 for(const h of hours){
  if(h.z.reason)return null;
  lo=Math.max(lo,h.z.min);hi=Math.min(hi,h.z.max);
  if(hi<=lo)return null;
  for(const d of rows[byTime.get(h.t)].depth)books.push([d[0],series(d)]);
 }
 let best=null,from=lo;
 for(let p=lo;p<hi;p+=10){
  if(books.some(([start,b])=>!Number.isFinite(b.getFloat64((p-start)/10*8,true)))){from=p+10;continue}
  if(!best||p+10-from>best.hi-best.lo)best={lo:from,hi:p+10};
 }
 return best;
}
function coverageSummary(hours){
 const missing=hours.filter(h=>h.z.reason).length,part=hours.filter(h=>h.z.partial).length;
 const range=part&&!missing?comparable(hours):null;
 $('coverageNote').textContent='主区间 '+hours.length+' 小时 · '+(hours.length-part-missing)+' 小时价阶齐全'+(part?' · '+part+' 小时部分可见':'')+(missing?' · '+missing+' 小时无双所数据':'');
 const button=$('commonRange');
 button.hidden=!range;
 button.textContent=range?'只看全时段可比区间 $'+usd(range.lo)+'–'+usd(range.hi):'';
 button.onclick=()=>{if(range)choose(range.lo,range.hi)};
}
function trendData(){
 const mode=$('trendMode').value,enabled=controls.map(id=>$(id).checked);
 const key=[view.start,view.end,lower,upper,mode,enabled[3],askLower,askUpper].join('|');
 if(!trend||trend.key!==key){
  const hours=[];
  for(let t=view.start;t<=view.end;t+=HOUR){
   const i=byTime.get(t),r=rows[i],missing={reason:'缺小时'};
   const z=r?stats(r):missing;
   const ref=r?stats(r,askLower,askUpper):missing;
   const pair=direction(z,mode),asks=direction(ref,'ask');
   const sales=[...asks,ref.reason?null:asks[0]+asks[1]];
   const values=[...pair,z.reason?null:pair[0]+pair[1],enabled[3]?sales[2]:null];
   hours.push({t,z,ref,values,sales});
  }
  trend={key,mode,hours};
  coverageSummary(hours);
 }
 trend.enabled=enabled;
 return trend;
}
const condition=z=>z.reason||(z.partial?'可见下限\nBinance '+z.counts[0]+'/'+z.n+' 阶 · Coinbase '+z.counts[1]+'/'+z.n+' 阶':'价阶齐全');
function describeTrend(h,isSale){
 if(isSale){
  const info=[askTitle()+' · 估计卖单 · '+condition(h.ref)];
  if(!h.ref.reason){
   h.sales.forEach((v,k)=>{if(trend.enabled[k])info.push(labelsT[k]+'  $'+num(v))});
   info.push('方向不明（已排除） $'+num(h.ref.side[1]));
  }
  return info.join('\n');
 }
 const parts=[bandTitle()+' · '+modes[trend.mode]+' · '+condition(h.z)];
 for(let k=0;k<4;k++){
  if(!trend.enabled[k])continue;
  if(k===3)parts.push(askTitle()+' · '+condition(h.ref));
  if(h.values[k]!=null)parts.push(labelsT[k]+'  $'+num(h.values[k]));
 }
 if(!h.z.reason&&trend.mode!=='all')parts.push('主区间方向不明（已排除） $'+num(h.z.side[1]));
 return parts.join('\n');
}
const panelStep=520;
function describe(r,j){
 const v=r.grid[j];
 if(!v)return level(lows[j])+'   覆盖不足';
 return level(lows[j])+'   '+(full(v)?'合计':'部分')+' $'+num(total(v))+
 '\nBinance $'+num(v[3])+'  ('+v[5]+'/50)'+
 '\nCoinbase $'+num(v[4])+'  ('+v[6]+'/50)'+
 '\n估计买单 '+amount(v[0])+'    估计卖单 '+amount(v[2])+
 '\n方向不明 '+amount(v[1])+' 美元';
}
function show(i=idx,j=focus,reset=false){
 idx=Math.max(0,Math.min(rows.length-1,i));
 const r=rows[idx];
 if(reset||!view||r.t<view.start||r.t>view.end)anchor=idx;
 syncZones(r);
 view=layout();
 if(j<view.j0||j>=view.j1||j<0||j>=lows.length){
  j=r.grid.reduce((best,v,k)=>v&&(best<0||total(v)>total(r.grid[best]))?k:best,-1);
  if(j<0)j=Math.max(0,Math.min(lows.length-1,Math.floor((r.bo[3]-lows[0])/500)));
 }
 focus=j;
 const v=r.grid[focus];
 tip.hidden=$('guide').hidden=true;
 $('time').value=idx;
 $('tier').value=focus;
 syncHourTools();
 $('stamp').textContent=mark(r.t)+'  GMT+8';
 $('prev').disabled=idx===0;
 $('next').disabled=idx===rows.length-1;
 $('report').className=idx===report?'active':'';
 $('end').className=idx===rows.length-1?'active':'';
 $('read').textContent=v?(full(v)?'合计 $':'可见部分 $')+num(total(v))+'　Binance '+amount(v[3])+' ('+v[5]+'/50)　Coinbase '+amount(v[4])+' ('+v[6]+'/50)':'此档缺少双所覆盖';
 $('sides').textContent=v?'估买 '+amount(v[0])+'　估卖 '+amount(v[2])+'　方向不明 '+amount(v[1])+' 美元':'';
 summary(r);
 draw();
 renderRanks();
 if($('phoneBlock').clientWidth)drawPhone();
 document.dispatchEvent(new CustomEvent('depth:hour',{detail:{t:r.t}}));
}
const phone=$('phoneChart'),pLeft=134,pRight=866;
phone.onclick=e=>{
 const box=phone.getBoundingClientRect(),x=(e.clientX-box.left)*900/box.width,y=(e.clientY-box.top)*1550/box.height;
 if(x<pLeft||x>=pRight||![[140,664],[843,1073],[1233,1463]].some(([a,b])=>y>=a&&y<=b))return;
 const h=trend.hours[Math.floor((x-pLeft)/(pRight-pLeft)*view.count)],i=byTime.get(h.t);
 if(i==null){$('phoneValues').textContent=mark(h.t)+' 缺小时，当前选择未变';return}
 if(y>=140&&y<664){
  const j=view.j1-1-Math.floor((y-140)*(view.j1-view.j0)/524);
  show(i,j);
 }else show(i);
};
$('fullView').onclick=()=>{
 const opened=$('frame').classList.toggle('expanded');
 $('fullView').setAttribute('aria-expanded',String(opened));
 $('fullView').textContent=opened?'收起完整图':'展开完整图与右侧分布';
};
if(typeof window!=='undefined')window.addEventListener('resize',()=>{if(view&&$('phoneBlock').clientWidth)drawPhone()});
function point(e){
 const q=canvas.getBoundingClientRect(),sx=e.clientX-q.left,sy=e.clientY-q.top,x=sx*W/q.width,y=sy*H/q.height;
 const isSale=y>=trendTop+panelStep&&y<=trendBottom+panelStep;
 if(x>=L&&x<R&&(y>=trendTop&&y<=trendBottom||isSale)){
  const n=Math.floor((x-L)/(R-L)*view.count),h=trend.hours[n];
  return {i:byTime.get(h.t),t:h.t,j:focus,h,isSale,x:sx,y:sy,q};
 }
 if(x<L||x>W-45||y<T||y>=B||x>=R&&x<A)return null;
 if(x>2360){
  const a=view.callouts.find(d=>Math.abs(d.y-y)<42);
  if(a)return {i:idx,t:rows[idx].t,j:focus,hint:a.id==='price'?'Binance 收盘 $'+num(a.value):a.title+'  '+a.band+'\n'+(a.missing?a.reason:(a.partial?'可见部分 ':'')+'$'+num(a.value)+'\n区间全部挂单 $'+num(a.data.all)),x:sx,y:sy,q};
 }
 const j=view.j1-1-Math.floor((y-T)/view.step);
 if(j<0||j>=lows.length)return null;
 const t=x>=A?rows[idx].t:view.start+HOUR*Math.floor((x-L)/(R-L)*view.count);
 return {i:byTime.get(t),t,j,x:sx,y:sy,q};
}
canvas.onpointermove=e=>{
 const u=point(e),guide=$('guide');guide.hidden=true;
 if(!u){tip.hidden=true;return}
 if(u.x*W/u.q.width<R){
  guide.hidden=false;guide.style.left=view.X((u.t-view.start)/HOUR+.5)*100/W+'%';
  guide.style.top=T*100/H+'%';guide.style.height=(trendBottom+panelStep-T)*100/H+'%';
 }
 tip.textContent=mark(u.t)+'   GMT+8\n'+(u.hint?u.hint:u.h?describeTrend(u.h,u.isSale):u.i==null?'此小时数据不全':describe(rows[u.i],u.j));
 tip.hidden=false;
 const frame=$('frame'),left=frame.scrollLeft,right=left+frame.clientWidth;
 const profile=u.x*W/u.q.width>=A;
 const preferred=profile?A*u.q.width/W-tip.offsetWidth-14:u.x>(left+right)/2?u.x-tip.offsetWidth-12:u.x+12;
 tip.style.left=Math.max(left+3,Math.min(right-tip.offsetWidth-3,preferred))+'px';
 tip.style.top=Math.max(3,Math.min(u.q.height-tip.offsetHeight-3,u.y+12))+'px';
};
canvas.onpointerleave=()=>{tip.hidden=$('guide').hidden=true};
canvas.onclick=e=>{const u=point(e);if(u&&u.i!=null)show(u.i,u.j)};
const zoneAuto=[true,true],zoneDirty=[false,false];
function syncZones(r){
 for(const k of [0,1]){
  const side=k?2:0,name=k?'sell':'bid',note=$(name+'Peak'),active=zoneAuto[k];
  const field=$(name+'Width'),n=Number(field.value);
  const best=pressureZone(r,side,n,lows);
  const action=$(name+'Auto');
  action.setAttribute('aria-pressed',String(active));
  action.className=active?'active':'';
  action.textContent=active?'跟随最大档':'恢复自动';
  if(!active){note.textContent='手动固定区间 · 切换小时不变';continue}
  const lo=best?.lo??null,hi=best?.hi??null;
  if(k){askLower=lo;askUpper=hi}else{lower=lo;upper=hi}
  const feedback=$(k?'askMessage':'rangeMessage');
  if(zoneDirty[k]&&feedback.textContent.includes('仍显示 ')){
   feedback.textContent=feedback.textContent.split('仍显示 ')[0]+'仍显示 '+(k?askTitle():bandTitle());
  }
  if(!zoneDirty[k]){
   $(k?'askLo':'fromPrice').value=best?usd(lo):'';
   $(k?'askHi':'toPrice').value=best?usd(hi):'';
  }
  note.textContent=best?'最大档 '+level(best.peak)+'  ·  '+(best.partial?'可见下限 ':'')+compact(best.amount)+' 美元'+((hi-lo)/500<n?' · 仅连续 '+(hi-lo)/500+' 档':''):'双所没有可合计的单侧价档';
 }
 $('match').disabled=lower==null;
}
function initZones(){
 for(const k of [0,1]){
  const name=k?'sell':'bid',width=$(name+'Width');
  width.value='3';
  const follow=()=>{
   zoneAuto[k]=true;zoneDirty[k]=false;
   if(!k)$('trendMode').value='bid';
   $(k?'askMessage':'rangeMessage').textContent='';
   show();
  };
  $(name+'Auto').onclick=follow;width.onchange=follow;
 }
}
let rkOpen=false,rkPicked=null,rkCache=null;
function rkConfig(){
 return {span:Number($('rkSpan').value),venue:$('rkVenue').value,min:Number($('rkMin').value)};
}
const rkNames={all:'两家合计',binance:'Binance',coinbase:'Coinbase'};
const rkShort=x=>Math.abs(x)<10000?'$'+num(Math.abs(x)):compact(Math.abs(x));
const rkDelta=x=>(x>0?'+':x<0?'−':'')+rkShort(x);
const rkDuration=a=>(a.limited?'至少 ':'')+a.hours+' 小时';
const rkText=(tag,text)=>{const el=document.createElement(tag);el.textContent=text;return el};
const rkDate=t=>date(t)+' '+rangeLabel(t);
function rkPanel(target,summary,side,result,cfg){
 const host=$(target);
 host.replaceChildren();
 $(summary).textContent='可比 '+result.pairs+' 档 · 当前部分可见 '+result.partialCount+' 档';
 const group=(name,key,empty)=>{
  const duration=key==='walls',items=result[key],biggest=duration?items[0]?.hours:Math.abs(items[0]?.delta);
  const heading=document.createElement('div');
  heading.className='rkHeading';
  heading.append(rkText('b',name),rkText('span','当前金额'),rkText('span',duration?'连续达标':'变化金额'));
  host.appendChild(heading);
  if(!items.length){
   const message=rkText('p',!duration&&!result.hasBase?'该对比小时没有记录':!duration&&!result.pairs?'没有两端齐全的同侧价档':empty);
   message.className='rkEmpty';host.appendChild(message);return;
  }
  for(const a of items.slice(0,rkOpen?items.length:3)){
   const button=document.createElement('button');
   button.type='button';button.className='rkRow';
   button.setAttribute('aria-pressed',String(rkPicked?.side===side&&rkPicked.j===a.j));
   button.setAttribute('aria-controls','rkInspect');
   const label=level(lows[a.j]),right=duration?rkDuration(a):rkDelta(a.delta);
   const money=rkShort(a.now)+(a.partial?' *':'');
   button.append(rkText('span',label),rkText('span',money),rkText('span',right));
   button.style.setProperty('--fill',Math.max(1,100*(duration?a.hours:Math.abs(a.delta))/biggest)+'%');
   button.title=label+' · '+(a.partial?'可见下限 ':'')+'$'+num(a.now)+(a.prev===null?'':' · '+cfg.span+' 小时前 $'+num(a.prev));
   button.onclick=()=>{
    rkPicked={side,j:a.j};rkDetail();
    host.parentElement?.parentElement?.querySelectorAll('.rkRow').forEach(b=>b.setAttribute('aria-pressed',String(b===button)));
    $('rkInspect').scrollIntoView({block:'nearest'});
   };
   host.appendChild(button);
  }
 };
 group('增加最多','up','没有可比档位增加');
 group('减少最多','down','没有可比档位减少');
 group('持续最久','walls','暂无可确认超过门槛的价档');
}
function rkDetail(){
 const detail=$('rkInspect');
 detail.hidden=!rkPicked;
 if(!rkPicked)return;
 const {side,j}=rkPicked,p=lows[j],cfg=rkConfig(),t=rows[idx].t;
 const check=s=>rankValue(rows[byTime.get(s)],p,side,cfg.venue);
 const current=check(t),prior=check(t-cfg.span*HOUR);
 const wall=rkCache.results[side===0?0:1].walls.find(a=>a.j===j);
 detail.style.setProperty('--trace',side===0?buy:sell);
 $('rkDetailTitle').textContent=rkNames[cfg.venue]+' · '+(side===0?'估计买单':'估计卖单')+' '+level(p);
 const metric=q=>!q?'无同侧可用数据':(q.partial?'可见下限 ':'')+'$'+num(q.value);
 const delta=current&&prior&&!current.partial&&!prior.partial?' · 变化 '+rkDelta(current.value-prior.value):' · 不计算增减';
 $('rkDetailText').textContent='当前 '+metric(current)+' · '+cfg.span+' 小时前 '+metric(prior)+delta+(wall?' · 已连续 '+rkDuration(wall)+' 超过 '+compact(cfg.min)+'美元':'');
 const paired=samePriceChange(rows[idx],rows[byTime.get(t-cfg.span*HOUR)],p,side,cfg.venue,$('deltaPolicy').value==='paired');
 if(paired?.partial)$('rkDetailText').textContent+='（整档） · 共同价阶 '+paired.coverage+'，从 $'+num(paired.prev)+' 到 $'+num(paired.now)+'，变化 '+rkDelta(paired.delta)+' 美元';
 const trace=$('rkTrace');trace.replaceChildren();
 const values=Array.from({length:24},(_,i)=>check(t-(23-i)*HOUR));
 const top=Math.max(1,...values.map(v=>v?.value||0));
 const descriptions=[];
 values.forEach((z,i)=>{
  const column=document.createElement('i');
  column.title=rkDate(t-(23-i)*HOUR)+' · '+metric(z);descriptions.push(column.title);
  if(!z)column.className='rkGap';
  else{
   column.style.height=100*z.value/top+'%';
   if(z.partial)column.className='rkPart';
  }
  trace.appendChild(column);
 });
 trace.setAttribute('aria-label',descriptions.join('；'));
 $('rkEnds').replaceChildren(rkText('span',date(t-23*HOUR)+' '+hour(t-23*HOUR)),rkText('span','每柱 1 小时 · 斜纹无同侧数据 · 橙边部分可见'),rkText('span',date(t+HOUR)+' '+hour(t+HOUR)));
 $('rkApply').textContent='上图查看双所'+(side===0?'买单':'卖单');
}
const changes=$('deltaPlot'),nearColor='#00765f',farColor='#b21850';
let pressureView,changeRows=[];
function pressureViewFor(cfg){
 const t=rows[idx].t,at=h=>strength(rows[byTime.get(t-h*HOUR)],cfg.venue);
 const history=Array.from({length:25},(_,k)=>at(24-k));
 const now=history[24],base=history[24-cfg.span];
 const score=now.score,delta=score==null||base.score==null?null:score-base.score;
 const limit=Number($('deltaScope').value),paired=$('deltaPolicy').value==='paired';
 const sides=[0,2].map(side=>{
  const list=[];
  for(let j=0;j<lows.length;j++){
   const point=samePriceChange(rows[idx],rows[byTime.get(t-cfg.span*HOUR)],lows[j],side,cfg.venue,paired);
   if(point)list.push({j,side,...point});
  }
  const sorted=list.slice().sort((a,b)=>Math.abs(b.delta)-Math.abs(a.delta)||a.j-b.j);
  return {count:list.length,items:(limit?sorted.slice(0,limit):sorted).sort((a,b)=>b.j-a.j)};
 });
 const change=delta==null?'无可比分数':Math.abs(delta)<.05?'基本持平':(delta>0?'+':'−')+Math.abs(delta).toFixed(1)+' 分';
 const label=score==null?'覆盖不足':Number(score.toFixed(1))===50?'买卖均衡':score>50?'买单较多':'卖单较多';
 return {t,now,base,history,cfg,score,change,label,sides,limit,paired,venue:rkNames[cfg.venue]};
}
const signedWan=v=>Math.abs(v)<.01?'0':(v>0?'+':'−')+(Math.abs(v)<100?'＜0.01':num(Math.abs(v)/1e4));
function renderPressure(){
 const cfg=rkConfig();
 pressureView=pressureViewFor(cfg);
 const {score,venue,label,change,sides}=pressureView;
 $('topSpan').value=String(cfg.span);
 $('topMove').textContent=change;
 const top=$('strengthTop');
 top.textContent='买卖盘强弱  '+(score==null?'—':score.toFixed(1))+'  ·  '+label+'  /  '+venue+'  ↓';
 top.style.color=score==null||label==='买卖均衡'?ink:score>50?nearColor:farColor;
 changeRows=drawChanges(changes,$('deltaBox').clientWidth>0&&$('deltaBox').clientWidth<820);
 const menu=$('deltaPick');
 menu.replaceChildren(rkText('option','选择价档看明细'));
 changeRows.forEach((a,i)=>{
  const el=rkText('option',(a.side===0?'买 ':'卖 ')+level(lows[a.j])+(a.partial?' * ':'   ')+signedWan(a.delta)+' 万');
  el.value=i;menu.appendChild(el);
 });
 menu.disabled=!changeRows.length;menu.selectedIndex=0;
 changes.setAttribute('aria-label',top.textContent+'，较 '+cfg.span+' 小时前 '+change+'。下方列表可按价档查看增减金额。');
}
function selectChange(a){
 if(!a)return;
 rkPicked={j:a.j,side:a.side};rkCache=null;renderRanks();
 $('rkInspect').scrollIntoView({block:'nearest'});
 $('rkApply').focus?.({preventScroll:true});
}
function initPressure(){
 $('deltaPolicy').value='paired';$('deltaPolicy').onchange=()=>{renderPressure();rkDetail();refreshAnalysis()};
 $('deltaScope').value='8';$('deltaScope').onchange=renderPressure;
 $('deltaPick').onchange=()=>selectChange(changeRows[$('deltaPick').selectedIndex-1]);
 changes.onclick=e=>{
  const box=changes.getBoundingClientRect(),x=(e.clientX-box.left)*changes.width/box.width,y=(e.clientY-box.top)*changes.height/box.height;
  selectChange(changeRows.find(a=>x>=a.x0&&x<=a.x1&&y>=a.y&&y<a.y+a.h));
 };
 if(typeof window!=='undefined')window.addEventListener('resize',()=>{
  const width=$('deltaBox').clientWidth;
  if(pressureView&&(width>0&&width<820)!==(changes.width===850))renderPressure();
 });
 $('saveBook').onclick=$('saveChange').onclick=savePicture;
}
function jumpToHour(index,price){
 const j=price==null?-1:lows.indexOf(price);
 if(j>=0)$('wide').checked=true;
 show(index,j,true);
 $('stamp').scrollIntoView({block:'start'});
}
const renderLens=createLens($('obLens'),{series,rankValue,strength,samePriceChange,onPick:jumpToHour});
const renderWallLog=createWallHistory($('obRecords'),{rankValue,strength,onPick:jumpToHour});
function refreshAnalysis(){
 const cfg=rkConfig();
 const selection={rows,lows,idx,span:cfg.span,venue:cfg.venue,threshold:cfg.min,paired:$('deltaPolicy').value==='paired'};
 renderLens(selection);
 renderWallLog(selection);
}
function renderRanks(){
 const cfg=rkConfig(),t=rows[idx].t,key=[idx,cfg.span,cfg.venue,cfg.min,rkOpen].join('/');
 if(rkCache?.key===key)return;
 const results=[0,2].map(side=>depthRanks(rows,lows,idx,cfg.span,side,cfg.venue,cfg.min));
 rkCache={key,results};
 renderPressure();
 refreshAnalysis();
 $('rkTime').textContent=rkDate(t);
 $('rkBase').textContent='对比 '+rkDate(t-cfg.span*HOUR)+' · GMT+8 · 金额单位为美元';
 $('rkPrev').disabled=idx===0;$('rkLatest').disabled=$('rkNext').disabled=idx===rows.length-1;
 rkPanel('rkBid','rkBInfo',0,results[0],cfg);
 rkPanel('rkAsk','rkSInfo',2,results[1],cfg);
 $('rkMore').hidden=!results.some(z=>[z.up,z.down,z.walls].some(a=>a.length>3));
 $('rkMore').setAttribute('aria-expanded',String(rkOpen));
 $('rkMore').textContent=rkOpen?'只看各项前三':'展开全部价档';
 rkDetail();
}
function initRanks(){
 $('rkSpan').value='4';$('rkVenue').value='all';$('rkMin').value='15000000';
 for(const id of ['rkSpan','rkVenue','rkMin'])$(id).onchange=()=>renderRanks();
 $('rkPrev').onclick=()=>show(idx-1);
 $('rkNext').onclick=()=>show(idx+1);
 $('rkLatest').onclick=()=>show(rows.length-1,-1,true);
 $('rkMore').onclick=()=>{rkOpen=!rkOpen;renderRanks()};
 $('rkClose').onclick=()=>{rkPicked=null;rkCache=null;renderRanks()};
 $('rkApply').onclick=()=>{
  if(!rkPicked)return;
  const {side,j}=rkPicked,p=lows[j];
  focus=j;
  if(side===0){$('trendMode').value='bid';choose(p,p+500)}
  else selectAsks(p,p+500);
  $('jump').onclick();
 };
}
// All times refer to the start of an observed hour in GMT+8.
function syncHourTools(){
 const r=rows[idx],t=r.t;
 $('pickHour').value=String(idx);
 $('backDay').disabled=!byTime.has(t-24*HOUR);
 $('nextDay').disabled=!byTime.has(t+24*HOUR);
 $('time').setAttribute('aria-valuetext',mark(t)+' GMT+8');
 const box=$('hourBands');
 if(!box.open)return;
 $('hourLabel').textContent=mark(t)+' GMT+8';
 const body=$('hourBody'),pos=$('hourScroll').scrollTop;
 const items=[];
 for(let j=Math.min(view.j1,lows.length)-1;j>=Math.max(0,view.j0);j--){
  const v=r.grid[j],tr=document.createElement('tr');
  tr.setAttribute('aria-selected',String(j===focus));
  const td=document.createElement('td'),a=document.createElement('button');
  a.type='button';a.textContent=level(lows[j])+(v&&!full(v)?' *':'');
  td.appendChild(a);tr.appendChild(td);
  for(const value of v?[v[0],v[2],v[1],total(v)]:[null,null,null,null]){
   const cell=document.createElement('td');
   cell.textContent=value==null?'—':value>0&&value<100?'＜0.01':num(value/10000);
   tr.appendChild(cell);
  }
  tr.onclick=()=>{show(idx,j);const b=body.querySelector('[aria-selected="true"] button');if(b)b.focus({preventScroll:true})};
  items.push(tr);
 }
 body.replaceChildren(...items);
 $('hourScroll').scrollTop=pos;
}
function initHourTools(){
 const pick=$('pickHour');
 for(let i=rows.length-1;i>=0;i--){
  const opt=document.createElement('option');opt.value=String(i);
  opt.textContent=mark(rows[i].t).slice(5);pick.appendChild(opt);
 }
 pick.onchange=()=>show(+pick.value,focus,true);
 for(const [id,sign] of [['backDay',-1],['nextDay',1]])$(id).onclick=()=>{
  const i=byTime.get(rows[idx].t+sign*24*HOUR);
  if(i!=null)show(i,focus,true);
 };
 $('hourBands').ontoggle=syncHourTools;
}


function init(){
 initHourTools();
 $('status').textContent=DATA.status;
 $('budget').textContent=DATA.budget;
 $('generated').textContent='快照生成于 '+local(DATA.generated)+'（GMT+8）　·　所选小时与数据截至时间请分别查看。';
 const last=rows[rows.length-1];
 if(!last||!lows.length){
  $('dataTime').textContent='尚无双所完整数据';
  $('dataTime').className='stale';document.querySelector('main').hidden=true;return;
 }
 $('dataTime').textContent='数据截至 '+local(last.t+HOUR)+' GMT+8';
 if(last.t<DATA.target){
  $('dataTime').className='stale';
  $('dataTime').textContent+='（未更新至 '+date(DATA.target+HOUR)+' '+hour(DATA.target+HOUR)+'）';
 }
 lows.forEach((p,j)=>{const el=document.createElement('option');el.value=j;el.textContent=level(p);$('tier').appendChild(el)});
 $('report').disabled=report==null;
 $('trendMode').value='bid';
 initZones();initPressure();
 for(const id of controls){
  const el=$(id);el.checked=true;
  el.onchange=()=>{
   const none=!controls.slice(0,3).some(k=>$(k).checked);
   if(none)el.checked=true;
   $('curveMessage').textContent=none?'主区间至少保留一条曲线。':'';
   show();
  };
 }
 $('trendMode').onchange=()=>{if($('trendMode').value!=='bid')zoneAuto[0]=false;show()};
 $('askForm').onsubmit=e=>{e.preventDefault();selectAsks(parsePrice($('askLo').value),parsePrice($('askHi').value))};
 $('askLo').oninput=$('askHi').oninput=()=>{zoneDirty[1]=true;$('askMessage').textContent='点「统计」或按回车，当前仍显示 '+askTitle()};
 $('match').onclick=()=>selectAsks(lower,upper);
 $('jump').onclick=()=>{
  if($('phoneBlock').clientWidth){$('phoneBlock').scrollIntoView({behavior:'smooth'});return}
  const box=canvas.getBoundingClientRect();
  window.scrollBy({top:box.top+box.height*(trendTop-145)/H-16,behavior:'smooth'});
 };
 $('rangeForm').onsubmit=e=>{e.preventDefault();choose(parsePrice($('fromPrice').value),parsePrice($('toPrice').value))};
 $('fromPrice').oninput=$('toPrice').oninput=()=>{zoneDirty[0]=true;
  $('rangeMessage').textContent='按回车或点「统计」应用新价格。当前仍显示 '+bandTitle()+'。';
 };
 $('resetRange').onclick=()=>choose(38000,41000);
 $('report').onclick=()=>{$('trendMode').value='bid';choose(38000,41000);show(report,lows.indexOf(40000),true)};
 $('end').onclick=()=>show(rows.length-1,-1,true);
 $('time').max=rows.length-1;
 $('time').oninput=()=>show(+$('time').value,focus);
 $('prev').onclick=()=>show(idx-1);
 $('next').onclick=()=>show(idx+1);
 $('span').onchange=()=>show(idx,focus,true);
 $('topSpan').onchange=()=>{$('rkSpan').value=$('topSpan').value;renderRanks()};
 $('wide').onchange=()=>show(idx,focus);
 $('tier').onchange=()=>{const j=+$('tier').value;if(j<view.j0||j>=view.j1)$('wide').checked=true;show(idx,j)};
 initRanks();
 show();
}
const { layout, draw, drawPhone, drawChanges, savePicture } = createCharts({
 $, rows, lows, byTime, canvas, phone, W, H, L, R, A, Z, T, B, pLeft, pRight,
 ink, muted, line, buy, sell, mixed, gap, nearColor, farColor, trendTop, trendBottom, panelStep,
 colorsT, labelsT, modes, compact, signedWan, askTitle, bandTitle, limits, stats, trendData,
 selection: () => ({idx, anchor, focus, view, trend, lower, upper, askLower, askUpper, pressureView, rkCache})
});
init();
// Keep chart closures and selections. Verify the complete prefix before changing any state.
return next=>{
 if(next.rows.at(-1).t<=rows.at(-1).t)return;
 const following=idx===rows.length-1,chosen=rows[idx].t,price=lows[focus];
 const pos=new Map(next.rows.map((r,i)=>[r.t,i]));
 if(!rows.every(r=>pos.has(r.t)))throw Error('Archive mismatch');
 rows.splice(0,rows.length,...next.rows);
 lows.splice(0,lows.length,...next.lows);
 byTime.clear();rows.forEach((r,i)=>byTime.set(r.t,i));
 DATA.generated=next.generated;DATA.target=rows.at(-1).t;
 $('pickHour').replaceChildren();initHourTools();
 $('tier').replaceChildren();
 lows.forEach((p,j)=>{const opt=document.createElement('option');opt.value=j;opt.textContent=level(p);$('tier').appendChild(opt)});
 $('time').max=rows.length-1;
 $('dataTime').textContent='数据截至 '+local(DATA.target+HOUR)+' GMT+8';
 const gap=rows.some((r,i)=>i>0&&r.t!==rows[i-1].t+HOUR);
 $('generated').textContent='已同步双所小时数据 · 所选小时与数据截至时间请分别查看。'+(gap?' 部分历史缺失，空档未补零。':'');
 rkCache=rkPicked=null;
 show(following?rows.length-1:byTime.get(chosen),lows.indexOf(price),true);
};
}
