import { SLOT,HOUR,spanLabel, local, date, hour, rangeLabel, mark, num, usd, level, amount, total, full } from './format.js?v=53';
import { strength } from './metrics.js?v=53';

// The desktop view, mobile view and PNG share the same canvas drawing functions.
export function createCharts({
 $, rows, lows, byTime, canvas, phone, W, H, L, R, A, Z, T, B, pLeft, pRight,
 ink, muted, line, buy, sell, mixed, gap, nearColor, farColor, trendTop, trendBottom, panelStep,
 colorsT, labelsT, modes, compact, signedWan, askTitle, bandTitle, limits, stats, trendData, selection
}) {
function axis(top){
 const m=Math.max(0.001,top/4),f=10**Math.floor(Math.log10(m));
 return [1,1.5,2,2.5,3,4,5,6,7.5,8,10].find(u=>f*u>=m)*f*4;
}
function brush(g){
 const txt=(x,y,s,size,col=ink,weight=400,align='left',max=W)=>{
  g.font=weight+' '+size+'px Arial,"Microsoft YaHei","PingFang SC","Noto Sans CJK SC",sans-serif';
  g.textAlign=align;g.textBaseline='middle';g.fillStyle=col;g.fillText(String(s),x,y,max);
 };
 const rect=(x,y,w,h,c)=>{g.fillStyle=c;g.fillRect(x,y,w,h)};
 const stroke=(x,y,a,b,c=line,width=2,dash=[])=>{
  g.strokeStyle=c;g.lineWidth=width;g.setLineDash(dash);g.beginPath();g.moveTo(x,y);g.lineTo(a,b);g.stroke();g.setLineDash([]);
 };
 const dot=(x,y,c)=>{g.fillStyle=c;g.beginPath();g.arc(x,y,10,0,Math.PI*2);g.fill()};
 return {g,txt,rect,stroke,dot};
}
function drawTrend(isSale,pen,combined=false){
 const {view, trend, idx}=selection();
 const {g,txt,rect,stroke,dot}=pen;
 const topY=combined?1368:trendTop,baseY=combined?1271+combined.height-179:trendBottom;
 const {start,X,ticks}=view;
 const mode=isSale?'ask':trend.mode;
 const hours=isSale?trend.hours.map(h=>({t:h.t,z:h.ref,values:h.sales})):trend.hours;
 const enabled=isSale?trend.enabled.slice(0,7):trend.enabled;
 g.save();g.translate(0,combined?combined.top-1271:(isSale?panelStep:0));
 const selected=(rows[idx].t-start)/SLOT,now=hours[selected];
 let peak=0,available=false;
 for(const h of hours)h.values.forEach((v,k)=>{
  if(enabled[k]&&v!=null){peak=Math.max(peak,v);available=true}
 });
 const unit=peak>=1e6?1e6:peak>=1e4?1e4:1;
 const cap=axis(Math.max(1,peak)/unit);
 const y=v=>baseY-v/unit/cap*(baseY-topY);
 stroke(60,1271,combined?R:g.canvas.width-60,1271);
 txt(L,1324,isSale?'卖单区间走势':mode==='bid'?'买单区间走势':'主区间走势',37,isSale?sell:mode==='bid'?buy:ink,700);
 txt(L+269,1325,(isSale?askTitle():bandTitle())+'   ·   '+modes[mode],31,ink,600,'left',660);
 const partialHours=hours.filter(h=>h.z.partial).length;
 if(partialHours)txt(L+940,1325,partialHours+' 段部分可见',25,'#994c0c',600,'left',220);
 txt(R,1325,'10 分钟均值   /   '+(unit===1e6?'百万美元':unit===1e4?'万美元':'美元'),26,muted,400,'right');
 rect(L,topY,R-L,baseY-topY,'#f8fafd');
 hours.forEach(({z,ref},n)=>{
  const x=Math.round(X(n)),dx=Math.round(X(n+1))-x;
  if(z.reason||z.partial)rect(x,topY,dx,baseY-topY,z.reason?gap:'#ffead1');
  if(enabled[7]&&ref&&(ref.reason||ref.partial))rect(x,topY-10,dx,8,ref.reason?'#acb5c9':'#dd8931');
 });
 for(let n=0;n<=4;n++){
  const v=n*cap/4,yy=y(v*unit);
  stroke(L,yy,R,yy,'#cdd6e3',1.6);
  txt(L-16,yy,Number(v.toFixed(5)),25,muted,400,'right',146);
 }
 for(const [x,tag] of ticks){
  stroke(x,topY,x,baseY,line,1.5);
  txt(x,baseY+38,tag,26,muted,400,'center',150);
 }
 const xx=X(selected+.5);
 stroke(xx,topY,xx,baseY,'#4c506c',2,[8,6]);
 if(!combined){
  stroke(A-8,1306,A-8,1756,line,2);
  txt(A+30,1325,date(now.t)+'   '+rangeLabel(now.t)+'   GMT+8',30,ink,600);
 }
 let row=0;
 for(let k=0;k<enabled.length;k++){
  if(!enabled[k])continue;
  const col=colorsT[k],dash=k===7?[15,8]:[],width=k===6?6:4.5;
  // Keep partial segments separate. A change in coverage is not a measured price-level outflow.
  g.save();g.strokeStyle=col;g.lineWidth=width;g.lineJoin='round';g.lineCap='round';
  for(const partial of [false,true]){
   g.setLineDash(partial?(k===7?[9,7]:[4,8]):dash);g.beginPath();
   let live=false;
   hours.forEach((h,n)=>{
    const v=h.values[k],z=k===7?h.ref:h.z;
    if(v==null||!!z.partial!==partial){live=false;return}
    const x=X(n+.5);
    if(live)g.lineTo(x,y(v));
    else{g.moveTo(x,y(v));g.lineTo(x+.1,y(v))}
    live=true;
   });
   g.stroke();
  }
  g.restore();
  const val=now.values[k],z=k===7?now.ref:now.z;
  if(val!=null){dot(xx,y(val),'#fff');g.fillStyle=col;g.beginPath();g.arc(xx,y(val),7,0,Math.PI*2);g.fill()}
  if(combined){
   const x=L+(row%4)*370,baseline=baseY+72+Math.floor(row/4)*60;
   stroke(x,baseline,x+38,baseline,col,width,dash);
   txt(x+48,baseline,labelsT[k],24,col,600,'left',304);
   txt(x+48,baseline+28,val==null?(z.reason||'未覆盖'):(z.partial?'可见  ':'')+'$'+num(val),25,val==null?muted:ink,600,'left',316);
  }else{
   const baseline=1380+row*39;
   stroke(A+30,baseline,A+92,baseline,col,width,dash);
   txt(A+114,baseline,labelsT[k],26,col,600);
   txt(W-60,baseline,val==null?(z.reason||'未覆盖'):(z.partial?'部分  ':'')+'$'+num(val),26,val==null?muted:ink,600,'right',452);
  }
  row++;
 }
 if(!available)txt((L+R)/2,(topY+baseY)/2,'该时间段内没有可统计的六所数据',30,muted,600,'center');
 if(!combined){
 txt(A+30,1689,enabled[7]?'红色虚线   '+askTitle()+'   卖单':'区间含下限，不含上限',26,enabled[7]?sell:muted,500,'left',730);
 txt(A+30,1740,enabled[7]?'底色为主区间，顶线为对比区间':isSale?'卖单区间覆盖':'底色为主区间',24,muted,400);
 rect(2146,1728,22,22,'#b9c3d2');txt(2178,1740,'缺数据',24,muted);
 rect(2282,1728,22,22,'#efab60');txt(2316,1740,'可见下限',24,muted);
 }
 g.restore();
 return {peak:cap*unit,available};
}
const mustLabel=v=>v&&total(v)>15000000;
function layout(){
 const {anchor, idx, lower, upper, askLower, askUpper}=selection();
 const end=rows[anchor].t,start=Math.max(rows[0].t,end-(Number($('span').value)*6-1)*SLOT);
 const count=(end-start)/SLOT+1,points=[],vals=[];
 let lo=Infinity,hi=-Infinity;
 for(let n=0;n<count;n++){
  const i=byTime.get(start+n*SLOT);
  if(i==null)continue;
  const r=rows[i];points.push([n,r]);
  lo=Math.min(lo,r.mid);hi=Math.max(hi,r.mid);
  r.grid.forEach((v,j)=>{if(v){lo=Math.min(lo,lows[j]);hi=Math.max(hi,lows[j]+500);vals.push(total(v)/1e6)}});
 }
 if(!$('wide').checked){
  const ref=rows[anchor].mid;
  lo=Math.max(lo,Math.min(ref*.80,...points.map(([,r])=>r.mid-500)));
  hi=Math.min(hi,Math.max(ref*1.2,...points.map(([,r])=>r.mid+500)));
 }
 const [min,max]=limits(rows[idx]);
 for(const [a,b] of [[lower,upper],[askLower,askUpper]]){
  if(a==null||b==null||b<=min||a>=max)continue;
  lo=Math.min(lo,Math.max(a,min));hi=Math.max(hi,Math.min(b,max));
 }
 rows[idx].grid.forEach((v,j)=>{if(mustLabel(v)){lo=Math.min(lo,lows[j]);hi=Math.max(hi,lows[j]+500)}});
 const low=Math.max(0,Math.floor(lo/500)*500),high=Math.max(low+1000,Math.ceil(hi/500)*500);
 const j0=(low-lows[0])/500,j1=(high-lows[0])/500,step=(B-T)*500/(high-low);
 const X=n=>L+n*(R-L)/count,Y=p=>B-(p-low)*step/500;
 const maxHeat=axis(vals.reduce((a,b)=>Math.max(a,b),1));
 const maxBar=axis(Math.max(1,...rows[idx].grid.filter(Boolean).map(v=>total(v)/1e6)));
 return {start,end,count,points,low,high,j0,j1,step,X,Y,maxHeat,maxBar};
}
const modeName={bid:'买单',ask:'主区卖单',all:'全部'};
function placeLabels(marks){
 const top=T+72,bottom=B-72,margin=155;
 marks.sort((a,b)=>a.at-b.at);
 // Order-preserving displacement. Never let overlapping ranges hide a value.
 marks.forEach((m,i)=>m.y=Math.max(top,i?marks[i-1].y+margin:top,Math.min(bottom,m.at)));
 for(let i=marks.length-1;i>=0;i--)marks[i].y=Math.min(marks[i].y,i+1<marks.length?marks[i+1].y-margin:bottom);
 return marks;
}
function depthBands(x,y,w,h,v,scale,{g,rect}){
 const all=total(v);
 if(all>0){
  const size=Math.sqrt(Math.min(1,all/(scale*1e6)));
  const height=Math.max(1,h-1);
  let top=y;
  g.globalAlpha=Math.min(1,.025+1.02*size);
  for(const k of [2,1,0]){
   if(!v[k])continue;
   const dy=height*v[k]/all;
   rect(x,top,w,dy,[buy,mixed,sell][k]);top+=dy;
  }
  g.globalAlpha=1;
 }
 if(!full(v))rect(x,y+h-2,Math.max(1,w*.5),1.5,'#d39236');
}
function draw(target=canvas,combined=null){
 const {view, idx, focus, lower, upper, askLower, askUpper}=selection();
 const pen=brush(target.getContext('2d')), {g,txt,rect,stroke,dot}=pen;
 const chart=combined?{...view}:view;
 if(combined){
  // Expanded reports also include changed price levels just outside the screen crop.
  const bins=combined.sides.flatMap(side=>side.items.map(a=>lows[a.j]));
  chart.low=Math.min(chart.low,...bins);chart.high=Math.max(chart.high,...bins.map(p=>p+500));
  chart.j0=(chart.low-lows[0])/500;chart.j1=(chart.high-lows[0])/500;
  chart.step=(B-T)*500/(chart.high-chart.low);
  chart.Y=p=>B-(p-chart.low)*chart.step/500;
 }
 const r=rows[idx],t=r.t,price=r.mid,z=stats(r);
 const {start,end,count,points,low,high,j0,j1,step,X,Y,maxHeat,maxBar}=chart;
 const gapHours=count-points.length;
 rect(0,0,target.width,target.height,'#fff');
 txt(56,79,combined?'BTC 现货挂单分布与买卖盘强弱':'BTC 现货买卖挂单分布',66,ink,700);
 txt(60,153,'六所现货盘口    ·    每 10 分钟均值    ·    每档 500 美元    ·    深色线为各所中间价均值的中位数',32,muted,400,'left',1590);
 txt(target.width-60,74,local(t).slice(0,10).replaceAll('-',' / '),43,ink,700,'right');
 txt(target.width-60,154,'GMT+8    '+rangeLabel(t),32,muted,400,'right');
 stroke(60,190,target.width-60,190);
 {
  for(const [x,col,text] of [[L,buy,'买单'],[395,sell,'卖单']]){
   for(let n=0;n<4;n++){
    g.globalAlpha=.2+.26*n;rect(x+n*20,221,18,22,col);
   }
   g.globalAlpha=1;txt(x+91,232,text,26,ink,600);
  }
  txt(590,232,'同步 '+r.n+'/10',25,ink,600);txt(770,232,'越深金额越大',25,muted);
  rect(965,221,22,22,gap);txt(998,232,'缺数据',25,muted);
  rect(1104,230,22,4,'#d39236');txt(1136,232,'部分可见',25,muted);
 }
 if(!combined)$('phoneLegend').textContent='绿为买单，红为卖单，灰为缺测或无覆盖。颜色越深金额越大，橙线表示部分可见。';
 txt(R,232,'中间价  $'+num(price),29,ink,600,'right',389);
 txt(A,232,'分价挂单',29,ink,700);
 for(let [x,c,s] of [[1926,buy,'买单'],[2124,sell,'卖单'],[2322,muted,'可见下限 *']]){
  dot(x,232,c);txt(x+20,232,s,26,muted);
 }
 rect(L,T,R-L,B-T,gap);
 for(const [n,h] of points){
  const x=Math.round(X(n)),dx=Math.round(X(n+1))-x;
  for(let j=j0;j<j1;j++){
   const v=h.grid[j];if(!v)continue;
   const y=Math.round(Y(lows[j]+500)),dy=Math.round(Y(lows[j]))-y;
   rect(x,y,dx,dy,'#ffffff');
   depthBands(x,y,dx,dy,v,maxHeat,pen);
  }
 }
 const tick=[500,1000,1500,2000,2500,3000,4000,5000,10000,15000,20000,25000,50000,100000,200000].find(n=>n>=(high-low)/9)||Math.ceil((high-low)/4500)*500;
 for(let p=Math.ceil(low/tick)*tick;p<=high;p+=tick){
  const y=Y(p);txt(L-18,y,'$'+usd(p),29,muted,400,'right',150);stroke(L-10,y,L,y,muted,2);
 }
 if(!combined){g.save();g.globalAlpha=.075;txt(W*.478,1000,'@PhyrexNi',147,ink,700,'center',W*.3);g.restore()}
 const pos=(t-start)/SLOT;
 g.save();g.beginPath();g.rect(L,T,R-L,B-T);g.clip();
 {
  for(const [color,width] of [['#ffffff',10],[ink,5.8]]){
   g.strokeStyle=color;g.lineWidth=width;g.lineCap='round';g.lineJoin='round';g.beginPath();
   let prev=-2;
   for(const [n,h] of points){
    const x=X(n+.5),y=Y(h.mid);
    if(n===prev+1)g.lineTo(x,y);else{g.moveTo(x,y);g.lineTo(x+.2,y)}
    prev=n;
   }
   g.stroke();
  }
 }
 if(combined||t!==end)stroke(X(pos+.5),T,X(pos+.5),B,'#24324d',2,[9,6]);
 {dot(X(pos+.5),Y(price),'white');g.fillStyle=ink;g.beginPath();g.arc(X(pos+.5),Y(price),7,0,Math.PI*2);g.fill()}
 g.restore();
 const every=[1,2,3,6,12,18,24,36,72,144].find(n=>count<=9*n)||144;
 let last=-250;
 chart.ticks=[];
 for(let n=0;n<count;n++){
  const x=X(n),s=start+n*SLOT;
  if(n&&((s+28800)/SLOT)%every!==0||x-last<160||x>R-69)continue;
  last=x;stroke(x,B,x,B+8,muted,1.6);
  const tag=every>=144&&n?date(s):hour(s)==='00:00'||n===0?date(s)+' '+hour(s):hour(s);
  chart.ticks.push([x,tag]);
  txt(x,B+39,tag,26,muted,400,'center',150);
 }
 const bx=v=>A+(Z-A)*v/maxBar;
 for(let k=0;k<=4;k++){
  const m=k*maxBar/4,x=bx(m);stroke(x,T,x,B,line,1.6);
  txt(x,B+39,Number(m.toFixed(3)),27,muted,400,'center',95);
 }
 txt(W-60,B+39,'百万美元',26,muted,400,'right',112);
 if(!combined)trendData();
 const {trend}=selection();
 const now=trend.hours[pos],asks=now.ref,yy=Y(price);
 const accent=trend.mode==='bid'?buy:trend.mode==='ask'?'#9a3683':'#5143ac';
 const areas=[
  {id:'primary',data:z,lo:lower,hi:upper,color:accent,value:now.values[6],title:modeName[trend.mode]+'合计',band:bandTitle(),rail:2331},
  {id:'sell',data:asks,lo:askLower,hi:askUpper,color:sell,value:now.sales[6],title:'卖单合计',band:askTitle(),rail:2350}
 ];
 for(const area of areas){
  if(area.data.reason)continue;
  const top=Y(Math.min(high,area.hi)),bottom=Y(Math.max(low,area.lo)),col=area.color;
  if(top>=bottom)continue;
  rect(A-4,top,area.rail-A+4,Math.max(1,bottom-top),col+'12');
  const border=col;
  rect(L-5,top,5,bottom-top,col);
  for(const p of [area.lo,area.hi])if(p>=low&&p<=high)stroke(L,Y(p),R,Y(p),border,2.2,area.id==='sell'?[13,7]:[6,6]);
 }
 stroke(A-5,yy,2362,yy,ink,2,[8,7]);
 stroke(Z+11,T,Z+11,B,line,1.4);
 if(focus>=j0&&focus<j1&&r.grid[focus]){
  const top=Y(lows[focus]+500);
  rect(A,top,Z+96-A,step,'#162d560c');
  const cx=X(pos+.5),cy=top+step/2;
  if(!combined){
   const x0=Math.max(L,cx-9),x1=Math.min(R,cx+9);
   for(const y of [cy-step*.42,cy+step*.42]){
    stroke(x0,y,x1,y,'#fff',5);stroke(x0,y,x1,y,ink,2);
   }
  }
 }
 const barHeight=Math.min(36,Math.max(1,step*.65)),font=Math.min(25,step*.82);
 chart.barLabels=[];
 for(let j=j0;j<j1;j++){
  const v=r.grid[j],y=Y(lows[0]+j*500+250);
  if(!v){rect(A,y-1.3,15,2.6,'#b1bccd');continue}
  let x=A;
  [buy,mixed,sell].forEach((col,k)=>{
   const dx=(Z-A)*(v[k]/1e6)/maxBar;
   if(dx>0)rect(x,y-barHeight/2,dx,barHeight,col);
   x+=dx;
  });
  if(!full(v))txt(A-11,y,'*',Math.min(23,step),muted,700,'right');
  const color=v[1]>0?muted:v[0]>0?buy:sell;
  if(j!==focus&&!mustLabel(v))continue;
  const value=total(v),m=value/1e6;
  const tag=m>0&&m<.05?'<0.1':m>15&&m<15.05?'>15':m.toFixed(1);
  chart.barLabels.push({j,value,x,y,font,color});
  rect(Z+13,y-font*.5,79,font,'#ffffffed');
  txt(Z+91,y,tag,font,color,700,'right',76);
 }
 const marks=[{id:'price',at:yy,value:price,partial:false,missing:false,color:ink,title:'中间价'}];
 for(const a of areas){
  const {lo,hi,color,rail,data}=a;
  const at=lo==null||hi==null?(a.id==='sell'?T:B):Math.min(B,Math.max(T,Y((Math.max(low,lo)+Math.min(high,hi))/2)));
  marks.push({...a,at,partial:!!data.partial,missing:!!data.reason,reason:data.reason});
  if(data.reason)continue;
  const top=Y(Math.min(high,hi)),bottom=Y(Math.max(low,lo));
  if(top>=bottom)continue;
  stroke(rail,top,rail,bottom,color,4);
  for(const y of [top,bottom])stroke(rail-12,y,rail,y,color,4);
 }
 chart.callouts=placeLabels(marks);
 for(const a of chart.callouts){
  const priceLabel=a.id==='price',col=a.missing?muted:a.color;
  const x=priceLabel?2362:a.rail;
  if(!a.missing){
   stroke(x,a.at,2364,a.at,col,2.5);
   stroke(2364,a.at,2382,a.y,col,2.5);
  }
  const title=a.partial?a.title.replace('合计','可见'):a.title;
  const value=a.missing?'缺数据':priceLabel?'$'+usd(a.value):compact(a.value);
  const extra=!priceLabel&&!a.missing&&Math.abs(a.data.all-a.value)>.005;
  const hasBand=!priceLabel&&!a.missing;
  const offset=hasBand?(extra?27:14):0;
  rect(2385,a.y-40-offset,169,80+2*offset,col+'0d');
  txt(2469,a.y-18-offset,title,24,col,600,'center',158);
  txt(2469,a.y+17-offset,value,31,col,700,'center',162);
  if(hasBand)txt(2469,a.y+49-offset,a.band,21,muted,500,'center',159);
  if(extra)txt(2469,a.y+75-offset,(a.partial?'可见共 ':'共 ')+compact(a.data.all),21,muted,500,'center',159);
 }
 if(combined){
  drawFullReport(pen,combined,chart);
  return;
 }
 view.scales=[drawTrend(false,pen),drawTrend(true,pen)];
 g.save();g.translate(0,1040);
 stroke(60,1271,W-60,1271);
 txt(60,1320,bandTitle(),34,ink,700,'left',340);
 txt(426,1320,modes[trend.mode]+' '+(z.reason?z.reason:(z.partial?'部分 ':'')+compact(now.values[6])+' 美元'),30,accent,600,'left',650);
 txt(1120,1320,askTitle()+'  卖单 '+(asks.reason?'—':(asks.partial?'部分 ':'')+compact(now.sales[6])+' 美元'),30,sell,600,'left',735);
 txt(W-60,1320,'六所直采  /  @PhyrexNi',29,muted,400,'right');
 txt(62,1384,'每 10 分钟至少 8 次六所同步观测。1 USDT 按 1 美元计。橙线或星号为部分覆盖，未覆盖的金额不计入。',26,muted,400,'left',2250);
 txt(62,1435,'直接按订单簿买卖两侧分档。挂单金额不代表成交额。',26,muted,400,'left',1975);
 txt(W-60,1435,gapHours?'缺 '+gapHours+' 段':date(start)+' – '+date(end),26,muted,500,'right');
 g.restore();
}
function drawPhone(){
 const {idx, view, focus, trend}=selection();
 const c=phone.getContext('2d'),ref=rows[idx],p=(ref.t-view.start)/SLOT;
 const x=n=>pLeft+n*(pRight-pLeft)/view.count;
 const label=(a,b,s,size=32,color=muted,align='left',max=850,bold=false)=>{
  c.font=(bold?'700 ':'500 ')+size+'px Arial,"Microsoft YaHei","PingFang SC",sans-serif';
  c.fillStyle=color;c.textAlign=align;c.textBaseline='middle';c.fillText(String(s),a,b,max);
 };
 const fill=(a,b,w,h,col)=>{c.fillStyle=col;c.fillRect(a,b,w,h)};
 const d=t=>date(t)+' '+hour(t),start=d(view.start),end=d(view.end+SLOT);
 function axisTime(y){
  label(pLeft,y,start,29);label(pRight,y,end,29,muted,'right');
 }
 fill(0,0,900,1550,'#fff');
 label(12,36,'BTC 现货挂单',40,ink,'left',350,true);
 label(pRight,36,'中间价 $'+num(ref.mid),34,ink,'right',490,true);
 label(12,94,mark(ref.t)+'  GMT+8',33,muted);
 c.drawImage(canvas,L,T,R-L,B-T,pLeft,140,pRight-pLeft,524);
 for(let k=0;k<=5;k++){
  const v=view.high-(view.high-view.low)*k/5;
  label(pLeft-10,140+k*524/5,usd(v),31,muted,'right',119);
 }
 axisTime(697);
 for(let i=0;i<2;i++){
  const y=843+390*i,base=trendTop+i*panelStep;
  const h=trend.hours[p],m=i?h.ref:h.z,price=i?askTitle():bandTitle(),total=i?h.sales[6]:h.values[6];
  label(12,y-90,(i?'卖单合计':modeName[trend.mode]+'合计')+'  '+price,36,i?sell:trend.mode==='bid'?buy:ink,'left',548,true);
  label(pRight,y-90,total==null?'缺数据':(m.partial?'部分 ':'')+'$'+compact(total),35,ink,'right',290,true);
  label(12,y-39,'美元',28);
  const cap=view.scales[i].peak;
  for(let j=0;j<=2;j++)label(pLeft-10,y+115*j,j===2?'0':compact(cap*(2-j)/2).replace('.00 ', ' '),28,muted,'right',121);
  c.drawImage(canvas,L,base-12,R-L,trendBottom-trendTop+24,pLeft,y-9,pRight-pLeft,248);
  axisTime(y+266);
 }
 const selectedBand=ref.grid[focus];
 const selectedText=level(lows[focus])+'   '+(!selectedBand?'缺少六所覆盖':
  (full(selectedBand)?'合计 ':'可见 ')+compact(total(selectedBand))+' 美元');
 $('phoneValues').textContent=selectedText+'\n所选时段  '+date(ref.t)+' '+rangeLabel(ref.t)+'\n'+
  [0,1].map(i=>{
   const h=trend.hours[p],m=i?h.ref:h.z,v=i?h.sales:h.values;
   return (i?'卖单 ':modes[trend.mode]+' ')+(m.reason||(m.partial?'部分可见  ':'')+'合计 $'+compact(v[6]));
  }).join('\n');
}
function changeLayout(state,mobile,print=false){
 const width=mobile?850:2000,pad=mobile?30:54,inner=width-2*pad;
 const counts=state.sides.map(x=>Math.max(1,x.items.length));
 const rowsN=Math.max(print?8:1,...counts);
 const top=mobile?680:460,step=mobile?75:print?Math.min(67,Math.floor(1540/rowsN)):67;
 const head=mobile?116:125,footer=mobile?190:136;
 const col=mobile?inner:(inner-72)/2;
 const height=top+(mobile?head*2+step*(counts[0]+counts[1])+50:head+step*rowsN)+footer;
 return {width,pad,inner,top,step,head,footer,col,counts,height,mobile,print};
}
function drawChanges(target,mobile){
 const {pressureView}=selection();
 const layout=changeLayout(pressureView,mobile);
 target.width=layout.width;target.height=layout.height;
 const hit=paintChanges(target.getContext('2d'),pressureView,layout);
 return hit;
}
function paintChanges(c,state,layout){
 const {rkCache}=selection();
 const {t,now,history,score,change,label,cfg,sides,paired,venue}=state;
 const {width,pad,inner,top,step,head,footer,col,counts,height,mobile,print}=layout;
 const box=(x,y,w,h,fill)=>{c.fillStyle=fill;c.fillRect(x,y,w,h)};
 const drawText=(x,y,text,size,color=ink,weight=500,align='left',bound=width)=>{
  c.font=weight+' '+size+'px Arial,"Microsoft YaHei","PingFang SC","Noto Sans CJK SC",sans-serif';
  c.textBaseline='middle';c.textAlign=align;c.fillStyle=color;c.fillText(text,x,y,bound);
 };
 const path=(x,y,x1,y1,color,lw,dashed=false)=>{
  c.beginPath();c.lineWidth=lw;c.strokeStyle=color;c.setLineDash(dashed?[9,7]:[]);c.moveTo(x,y);c.lineTo(x1,y1);c.stroke();c.setLineDash([]);
 };
 if(!print)box(0,0,width,height,'white');
 const tone=score==null||label==='买卖均衡'?ink:score>50?nearColor:farColor;
 drawText(pad,53,'BTC  买卖盘强弱指数',mobile?43:52,ink,700);
 drawText(width-pad,53,venue,mobile?31:34,muted,600,'right',mobile?260:570);
 drawText(pad,116,mark(t)+'  GMT+8',mobile?28:32,muted,500,'left',mobile?inner:900);
 drawText(pad,218,score==null?'—':score.toFixed(1),98,tone,700,'left',240);
 drawText(pad+260,194,label,39,tone,700);
 drawText(pad+260,248,'较 '+spanLabel(cfg.span)+'前  '+change,30,muted,600,'left',mobile?500:553);
 const sw=mobile?inner:818;
 if(score!=null){
  box(pad,299,sw,20,farColor);box(pad,299,sw*score/100,20,nearColor);box(pad+sw/2-2,293,4,32,'white');
  drawText(pad,356,'买单  '+compact(now.buy)+' 美元',30,nearColor,700,'left',sw*.49);
  drawText(pad+sw,356,'卖单  '+compact(now.sell)+' 美元',30,farColor,700,'right',sw*.49);
 }else drawText(pad,330,print?'覆盖不足，所选时段不评分':'配对价阶或有效金额不足，暂停评分',30,muted);
 const sx=mobile?pad+60:1030,sy=mobile?450:171,ex=width-pad-12,ey=mobile?577:341;
 drawText(sx,sy-47,'近 24 小时  ·  50 分为均衡',mobile?29:32,ink,600);
 const scores=history.map(u=>u.score).filter(x=>x!=null);
 const span=Math.min(50,Math.max(10,Math.ceil(Math.max(0,...scores.map(x=>Math.abs(x-50)))/5)*5));
 const X=i=>sx+(ex-sx)*i/144,Y=v=>sy+(ey-sy)*(50+span-v)/(span*2);
 for(const v of [50+span,50,50-span]){
  const py=Y(v);path(sx,py,ex,py,v===50?'#98a6bc':line,2,v===50);
  drawText(sx-15,py,String(v),25,muted,500,'right');
 }
 history.forEach(({score:v},i)=>{
  if(v==null)return;
  const prior=history[i-1]?.score;
  if(prior!=null)path(X(i-1),Y(prior),X(i),Y(v),'#5144a6',5);
  c.beginPath();c.arc(X(i),Y(v),i===144?10:2,0,2*Math.PI);c.fillStyle=i===144?tone:'#5144a6';c.fill();
 });
 for(const i of [0,72,144])drawText(X(i),ey+36,date(t+(i-144)*SLOT)+' '+hour(t+(i-144)*SLOT),mobile?25:26,muted,500,i===0?'left':i===144?'right':'center');
 const max=Math.max(.01,...sides.flatMap(s=>s.items.map(v=>Math.abs(v.delta))));
 const hit=[];
 let start=top;
 sides.forEach(({items,count},k)=>{
  const x0=pad+(!mobile&&k?col+72:0),x1=x0+col,color=k?farColor:nearColor;
  const priceW=mobile?246:283,numberW=mobile?156:175;
  const mid=x0+priceW+(col-priceW-numberW)/2,extent=mid-x0-priceW-12;
  path(x0,start,x1,start,color,4);
  drawText(x0,start+39,k?'卖单变化':'买单变化',mobile?37:40,color,700);
  drawText(x1,start+39,'较 '+spanLabel(cfg.span)+'前  ·  '+items.length+' / '+count+' 档',29,muted,500,'right');
  drawText(x0,start+92,'价格区间  /  美元',27,muted);
  drawText(mid,start+92,'← 减少       增加 →',28,ink,600,'center',extent*2);
  drawText(x1,start+92,'万美元',27,muted,600,'right');
  if(!items.length)drawText(x0,start+head+step/2,rkCache.results[k].hasBase?'没有同侧可比价档':'对比时段缺失，未计算变化',30,muted);
  items.forEach((row,i)=>{
   const y=start+head+i*step,cy=y+step/2,len=extent*Math.sqrt(Math.abs(row.delta)/max);
   if(i%2===0)box(x0,y,col,step,'#f5f7fb');
   path(mid,y,mid,y+step,'#9daabd',2);
   if(Math.abs(row.delta)>=.01){
    const w=Math.max(2,len),h=Math.min(28,step*.6);box(row.delta>0?mid:mid-w,cy-h/2,w,h,color);
   }
   drawText(x0+5,cy,level(lows[row.j])+(row.partial?' *':''),mobile?29:Math.min(32,step*.79),ink,600,'left',priceW-10);
   drawText(x1-4,cy,signedWan(row.delta),mobile?31:Math.min(34,step*.8),color,700,'right',numberW-8);
   hit.push({...row,x0,x1,y,h:step});
  });
  if(!mobile&&items.length>0&&(Math.max(...counts)-counts[k])*step>=170){
   const ty=start+head+items.length*step+22;
   box(x0,ty,col,143,'#f5f7fb');
   drawText(x0+24,ty+43,'仅 '+count+' 档可比  /  当期 '+rkCache.results[k].observed+' 档可见',30,ink,600);
   drawText(x0+24,ty+100,'仅比较两个时段都可见、覆盖相同的价位。',28,muted);
  }
  if(mobile)start+=head+step*counts[k]+50;
 });
 const f=height-footer+31;
 drawText(pad,f,'买单金额占比  ·  '+(now.span?'中间价 ±'+(now.span*100).toFixed(3)+'%':'暂无共同范围')+'  ·  '+now.pairs+'/'+now.total+' 所',mobile?27:29,muted,500,'left',inner);
 drawText(pad,f+47,'每档 500 美元  ·  条长按金额开平方  ·  '+(paired?'* 仅比两端覆盖一致的交易所':'仅比同侧完整档'),mobile?26:28,muted,500,'left',inner);
 if(!print)drawText(width-pad,mobile?f+106:f+47,'六所直采   /   @PhyrexNi',mobile?28:32,ink,700,'right');
 return hit;
}
// The lower right is the same full, two-column chart as on screen.
// Fit the time-aligned series on its left, including when all levels are selected.
const reportWidth=3706,detailLeft=1706,detailTop=1272;
function drawFullReport(pen,state,chart){
 const {g,txt,rect,stroke,dot}=pen;
 const {t,score,change,label,cfg,sides,venue}=state;
 const {X,Y,start,count,step,ticks}=chart, selected=(t-start)/SLOT;
 const end=reportWidth-60,margin=2610;
 const tone=score==null||label==='买卖均衡'?ink:score>50?nearColor:farColor;
 const items=sides.flatMap(s=>s.items);
 const scale=Math.max(.01,...items.map(a=>Math.abs(a.delta)));
 const height=Math.min(32,step*.62),font=Math.min(27,step*.84);
 txt(1710,75,'买卖盘强弱指数',36,ink,700);
 txt(2020,73,score==null?'—':score.toFixed(1),72,tone,700);
 txt(2260,75,label,38,tone,700);
 txt(1710,150,venue+'    /    较 '+spanLabel(cfg.span)+'前  '+change,31,muted,500,'left',800);
 stroke(margin-24,214,margin-24,B+53,line,2);
 txt(margin,232,'挂单增减 / 万美元',30,ink,700);
 txt(end,232,venue+'  ·  较 '+spanLabel(cfg.span)+'前',27,muted,500,'right');
 rect(margin,T,end-margin,B-T,'#f8fafd');
 const lanes=[{x:3032,c:nearColor,title:'买单'},{x:3454,c:farColor,title:'卖单'}];
 for(const {x,c,title} of lanes){
  stroke(x,T,x,B,'#acb8cc',1.5);
  txt(x+30,B+39,title+'   ← 减少   增加 →',23,c,600,'center');
 }
 const levels=new Map();
 for(const item of items){
  const y=Y(lows[item.j]+250),d=item.delta,{x,c}=lanes[item.side/2];
  levels.set(item.j,item.partial||levels.get(item.j));
  const size=89*Math.sqrt(Math.abs(d)/scale);
  if(Math.abs(d)>=.01)rect(d>0?x:x-Math.max(2,size),y-height/2,Math.max(2,size),height,c);
  txt(x+(x===3032?245:192),y,signedWan(d),font,c,700,'right',x===3032?94:100);
 }
 for(const [j,partial] of levels)txt(margin+7,Y(lows[j]+250),level(lows[j])+(partial?' *':''),font,muted,600,'left',245);
 if(!items.length)txt((margin+end)/2,(T+B)/2,byTime.has(t-cfg.span*HOUR)?'没有同侧可比价档':'对比时段缺失',31,muted,600,'center');
 txt(margin,B+39,'价格区间 / 美元',24,muted);
 const layout=changeLayout(state,false,true),foot=detailTop+layout.height;
 const rowH=layout.height/3,sy=detailTop+92,ey=detailTop+rowH-70,center=(sy+ey)/2;
 stroke(60,detailTop,end,detailTop);
 stroke(detailLeft,detailTop+26,detailLeft,foot-25,line,2);
 txt(L,detailTop+49,'买卖盘强弱指数',37,ink,700);
 txt(L+328,detailTop+49,venue+'   ·   所选时段',29,muted);
 txt(R,detailTop+49,'50 分为均衡',27,muted,500,'right');
 const seriesScores=Array.from({length:count},(_,i)=>strength(rows[byTime.get(start+i*SLOT)],cfg.venue).score);
 const span=Math.min(50,Math.max(10,Math.ceil(Math.max(0,...seriesScores.filter(v=>v!=null).map(v=>Math.abs(v-50)))/5)*5));
 const py=v=>center+(50-v)*(ey-sy)/(2*span);
 rect(L,sy,R-L,center-sy,'#edf8f5');rect(L,center,R-L,ey-center,'#fff2f6');
 seriesScores.forEach((v,i)=>{if(v==null)rect(X(i),sy,X(i+1)-X(i),ey-sy,gap)});
 for(const [x,tag] of ticks){
  stroke(x,sy,x,ey,line,1.5);txt(x,ey+34,tag,26,muted,400,'center',150);
 }
 for(const v of [50+span,50,50-span]){
  stroke(L,py(v),R,py(v),v===50?'#8e9cb4':line,2,v===50?[10,7]:[]);
  txt(L-18,py(v),v,26,muted,500,'right');
 }
 stroke(X(selected+.5),sy,X(selected+.5),ey,'#4c506c',2,[8,6]);
 g.save();g.lineCap='round';g.lineJoin='round';
 seriesScores.forEach((v,i)=>{
  if(v==null)return;
  const x=X(i+.5),y=py(v),prev=seriesScores[i-1];
  if(prev!=null)stroke(X(i-.5),py(prev),x,y,'#5144a6',5);
  else if(seriesScores[i+1]==null)dot(x,y,'#5144a6');
 });
 if(score!=null){g.beginPath();g.arc(X(selected+.5),py(score),14,0,Math.PI*2);g.fillStyle='white';g.fill();dot(X(selected+.5),py(score),tone)}
 g.restore();
 drawTrend(false,pen,{top:detailTop+rowH,height:rowH});
 drawTrend(true,pen,{top:detailTop+2*rowH,height:rowH});
 g.save();g.translate(detailLeft,detailTop);
 paintChanges(g,state,layout);
 g.restore();
 stroke(60,foot,end,foot);
 txt(60,foot+45,'Binance、Coinbase、OKX、Bybit、Kraken、Upbit 现货盘口。10 分钟均值，1 USDT 按 1 美元计。挂单不代表成交。',27,muted);
 txt(60,foot+92,'灰底为缺失，橙色为部分可见。主图及区间走势为六所合计和分所数据。强弱指数及挂单增减按所选交易所计算。',27,muted);
 txt(end,foot+45,'六所直采    /    @PhyrexNi',32,ink,700,'right');
 txt(end,foot+92,local(start)+'  –  '+local(chart.end+SLOT)+'  GMT+8',27,muted,500,'right');
}
function watermark(ctx){
 const w=ctx.canvas.width,h=ctx.canvas.height;
 ctx.save();
 const tag='@PhyrexNi';
 ctx.font='bold 100px Arial,sans-serif';
 const size=100*w*.88/ctx.measureText(tag).width;
 ctx.font='bold '+size+'px Arial,sans-serif';
 ctx.textAlign='center';ctx.textBaseline='middle';
 ctx.fillStyle='rgba(22,47,87,.043)';
 ctx.translate(w/2,detailTop-4);ctx.rotate(-.078);
 ctx.fillText(tag,0,0);
 ctx.restore();
}
function picture(){
 const {pressureView}=selection();
 const sheet=document.createElement('canvas');
 const height=detailTop+changeLayout(pressureView,false,true).height+136;
 sheet.width=reportWidth;sheet.height=height;
 draw(sheet,pressureView);
 watermark(sheet.getContext('2d'));
 return sheet;
}
// BEGIN PNG
function savePicture(){
 const {idx}=selection();
 const buttons=[$('saveBook'),$('saveChange')],messages=[$('bookMsg'),$('changeMsg')];
 if(buttons.some(b=>b.disabled))return;
 const name='BTC-depth-'+local(rows[idx].t).replace(/[-: ]/g,'')+'-GMT+8.png';
 const status=(busy,text)=>{for(const b of buttons)b.disabled=busy;for(const m of messages)m.textContent=text};
 status(true,'正在生成完整图…');
 const fail=()=>status(false,'图片生成失败，请重试。');
 try{
  picture().toBlob(blob=>{
   if(!blob||blob.type!=='image/png')return fail();
   try{
    const link=document.createElement('a');
    const url=URL.createObjectURL(blob);
    setTimeout(()=>URL.revokeObjectURL(url),60000);
    link.href=url;link.download=name;
    document.body.appendChild(link);link.click();link.remove();
    status(false,'已生成带水印的完整 PNG');
   }catch{fail()}
  },'image/png');
 }catch{fail()}
}
// END PNG

 return { layout, draw, drawPhone, drawChanges, savePicture };
}
