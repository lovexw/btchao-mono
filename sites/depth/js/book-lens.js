import {bookModel} from './book-model.js?v=55';
import {breadth} from './metrics.js?v=55';
import {local,VENUES,NAMES,spanLabel} from './format.js?v=55';

// All displayed values come from the selected period or earlier, even during replay.
export function createLens(root,tools){
  const model=bookModel(tools);
  const green='#00836c', red='#bd2452', blue='#2867db', ink='#193450';
  const ids=id=>root.querySelector('#'+id);
  const fmt=(v,n=1)=>v.toLocaleString('en-US',{minimumFractionDigits:n,maximumFractionDigits:n});
  const sign=(v,n=1)=>(v>0?'+':v<0?'−':'')+fmt(Math.abs(v),n);
  const usd=p=>'$'+fmt(p,0);
  const value=n=>n==null?'—':fmt(n/1e4,1);
  const amount=n=>n==null?'—':sign(n/1e4);
  const band=p=>usd(p)+'–'+fmt(p+500,0);
  const clock=t=>local(t).slice(5).replace('-','/');
  const names={all:'六所合计',...Object.fromEntries(VENUES.map((v,i)=>[v,NAMES[i]]))};
  const paints=['#bb6505','#2867db','#22324d','#008679','#934ece','#d03372'];
  const hidden=new Set();
  const radius=span=>Number.isFinite(span)?'±'+fmt(span*100,2)+'%':'—';
  const sideName=k=>k?'卖':'买';
  const score=v=>v==null?'—':fmt(v);
  const color=v=>v==null||v===0?'':v>0?'ob-pos':'ob-neg';
  const text=(x,y,s,anchor='middle',fill='#607387',size=12)=>'<text x="'+x+'" y="'+y+'" fill="'+fill+'" text-anchor="'+anchor+'" font-size="'+size+'">'+s+'</text>';
  const line=(x,y,X,Y,c='#e4ebf1',dash='')=>'<path d="M'+x+','+y+' L'+X+','+Y+'" stroke="'+c+'" stroke-dasharray="'+dash+'" fill="none"/>';
  const dot=(x,y,r,fill,opacity=1)=>'<circle cx="'+x+'" cy="'+y+'" r="'+r+'" fill="'+fill+'" opacity="'+opacity+'"/>';
  let settings,hours=24,timeSeries,wide=false,drawKey='';
  const head='<b>买卖盘变化</b><small>金额单位 · 万美元</small>';
  root.innerHTML=`
    <div class="ob-title"><h3>盘口拆解</h3><span id="obAsOf"></span>
    <div class="ob-switch" aria-label="分析窗口"><button data-hours="24">24 小时</button><button data-hours="72">3 天</button><button data-hours="168">7 天</button></div></div>
    <div id="obInsight"></div>
    <div class="ob-grid">
      <section class="ob-at"><div class="ob-sub">${head}</div>
        <div id="obScoreline"></div><div id="obAttribution"></div>
        <details><summary>买卖两侧分别贡献了多少？</summary>
        只在两端统计半径相同时拆分指数变化。买单增加或卖单减少会推高指数，四舍五入可能产生尾差。中间价也可能变化。相同价档的增减见下方热力图。</details>
      </section>
      <section class="ob-depth"><div class="ob-sub"><b>中间价附近的挂单</b><small>累计 · 万美元</small></div><div id="obBands"></div>
        <small>按各所中间价向两侧累计。覆盖不足时列出六所实际共同半径，各行可能相同，不能相加。</small>
      </section>
    </div>
    <section class="ob-section"><div class="ob-sub"><b>六所强弱走势</b><span id="obSpread"></span></div>
      <div id="obKey"></div>
      <svg id="obDivergence" tabindex="0" role="img" aria-label="六所强弱指数，左右键每次移动 10 分钟"></svg>
      <output id="obDivRead"></output></section>
    <section class="ob-section"><div class="ob-sub"><b>价格与最大挂单价档</b><span id="obClose"></span></div>
      <div class="ob-key"><i></i>中间价 <i></i>最大买单档 <i></i>最大卖单档 <small>圆点越大，挂单越多</small></div>
      <div class="ob-walls" id="obWalls"></div>
      <svg id="obFlow" tabindex="0" role="img" aria-label="价格与最大买卖档的移动轨迹，左右键查时刻，点圆点或回车定位"></svg>
      <output id="obFlowRead"></output>
      <small>每个时段分别找出买卖两侧金额最大的 500 美元档，六所合计时优先取六所都完整覆盖的价档，没有才取可见最大档。圆点标在价档中间，空心点为覆盖不全。价档移动不能证明同一笔订单改价。</small></section>
    <section class="ob-section"><div class="ob-sub"><b>挂单增减热力图</b><button id="obWide" type="button">展开所有价档</button></div>
      <div class="ob-key ob-heat-key"><i></i>增加 <i></i>减少 <i></i>持平 <i></i>不可比 <span id="obPolicy"></span></div>
      <svg id="obHeat" tabindex="0" role="img" aria-label="每 10 分钟挂单金额增减，上下键查价格，左右键查时间，回车定位"></svg>
      <output id="obHeatRead"></output>
      <small>每列 10 分钟。买卖两侧都有变化时，上半格显示卖单，下半格显示买单。色深按金额差的平方根缩放，斜线为部分覆盖。点选查看同方向、相同可见范围的变化。</small>
    </section>
    <div class="ob-tail"><button id="obLocate" type="button">在主图定位</button><span id="obLocation"></span><a href="#obRecords">大额记录与历史频率 ↓</a></div>`;
  let target=null;
  function aim(i,p){
    target=i==null?null:{i,p};
    ids('obLocate').disabled=!target;
    ids('obLocation').textContent=target?clock(settings.rows[i].t)+' '+(p==null?'':band(p)):'该时段缺测';
  }
  ids('obLocate').onclick=()=>{if(target)tools.onPick(target.i,target.p)};
  function attribution(){
    const {latest,base}=timeSeries,{venue,span}=settings;
    const d=model.compare(latest.row,base?.row,venue);
    const curr=tools.strength(latest.row,venue);
    ids('obScoreline').innerHTML='<strong class="'+color(curr.score==null?0:curr.score-50)+'">'+score(curr.score)+'</strong> / 100　'+
      (d?'较 '+spanLabel(span)+'前 <b class="'+color(d.diff)+'">'+sign(d.diff)+' 分</b>':'对比数据不足');
    const {bid:bulls,ask:bears,spread:gap,thin}=breadth(latest.row);
    const spread=(gap==null?'':' · 最大分差 '+fmt(gap,1))+(thin.length?' · '+thin.join('、')+' 深度太小未计入':'');
    ids('obSpread').textContent='买单占优 '+bulls+' 所 · 卖单占优 '+bears+' 所'+spread;
    ids('obKey').innerHTML=VENUES.map((v,i)=>'<button type="button" data-series="'+i+'" class="ob-series ob-'+v+'" aria-pressed="'+!hidden.has(i)+'">'+NAMES[i]+'　'+score(latest.scores[i])+'</button>').join('')+'<small>50 分为均衡 · 点名称显隐曲线</small>';
    const out=ids('obAttribution');
    if(!d){
      const prior=model.levels(base?.row,venue);
      ids('obInsight').textContent=prior&&curr.score!=null?
        '统计半径从 '+radius(prior.span)+' 变为 '+radius(curr.span)+'，两个时段覆盖的价格范围不同，暂不拆分指数变化。':
        '当前或对比时段可见挂单不足，无法拆分指数变化。';
      out.textContent='缺少可比数据，保留可见时段。';return;
    }
    const [b,s]=d.changes;
    const why=(c,k)=>sideName(k)+'单'+(Math.abs(c.points)<0.05?'贡献不足 0.1 分':(c.delta>0?'增加':'减少')+'，'+(c.points>0?'推高':'拉低')+' '+fmt(Math.abs(c.points),2)+' 分');
    ids('obInsight').textContent=names[venue]+'指数从 '+score(d.prev)+' 到 '+score(d.score)+'。'+why(b,0)+'。'+why(s,1)+'。';
    const items=[
      ['对比时金额',value(b.prev),value(s.prev)],['当前金额',value(b.now),value(s.now)],
      ['总变化',amount(b.delta),amount(s.delta)],['贡献分数',sign(b.points,2),sign(s.points,2)]];
    out.innerHTML='<div class="ob-tr ob-thead"><span>上限 ±1%</span><b class="ob-pos">买单</b><b class="ob-neg">卖单</b></div>'+
      items.map(([k,v,w],j)=>'<div class="ob-tr'+(j>=2?' ob-em':'')+'"><span>'+k+'</span><span>'+v+'</span><span>'+w+'</span></div>').join('')+
      '<small>实际共同半径　'+radius(d.priorSpan)+' → '+radius(d.span)+'</small>';
  }
  function depth(){
    const row=timeSeries.latest.row;
    ids('obBands').innerHTML='<div class="ob-step ob-thead"><span>上限 / 实际</span><span>买单</span><span>买单占比</span><span>卖单</span></div>'+
    [.5,1,2,5].map(pct=>{
      const z=model.levels(row,settings.venue,pct);
      return '<div class="ob-step"><b>±'+pct+'%<small>'+radius(z?.span)+'</small></b>'+(z?
        '<span class="ob-pos">'+value(z.buy)+'</span><div>'+fmt(z.score)+'%<svg viewBox="0 0 100 4" preserveAspectRatio="none"><rect width="100" height="4" fill="'+red+'"/><rect width="'+z.score+'" height="4" fill="'+green+'"/></svg></div><span class="ob-neg">'+value(z.sell)+'</span>':
        '<span class="ob-thin">可见范围不足</span>')+'</div>';
    }).join('');
  }
  function walls(){
    const {latest,base}=timeSeries;
    ids('obClose').textContent=(settings.venue==='all'?'六所中间价中位数':names[settings.venue]+' 中间价')+'　'+usd(latest.price);
    ids('obWalls').innerHTML=latest.peaks.map((peak,k)=>{
      const prev=base?.peaks[k];
      // 六所合计里，本期的完整覆盖档与上期的部分覆盖档不是同一种量法，不比较移动。
      const mixed=settings.venue==='all'&&prev&&peak&&prev.partial!==peak.partial;
      const shift=prev&&peak&&!mixed?peak.p-prev.p:null;
      return '<div><b class="'+(k?'ob-neg':'ob-pos')+'">'+sideName(k)+'单　'+(peak?band(peak.p):'无覆盖')+'</b>'+
        (peak?'　'+(peak.partial?'≥ ':'')+value(peak.value)+' 万美元':'')+
        '<small>'+(shift==null?(mixed?'两期覆盖不同，不比较移动':'无可比档'):spanLabel(settings.span)+'前 '+band(prev.p)+(prev.partial?' *':'')+'　'+
         (shift?'向'+(shift>0?'上':'下')+'移动 '+usd(Math.abs(shift)):'位置不变'))+'</small></div>';
    }).join('');
  }
  // All three plots use the same chronological columns, including explicit gaps.
  function plots(){
    const {columns,latest}=timeSeries,n=columns.length;
    const width=Math.max(280,Math.round(ids('obHeat').getBoundingClientRect().width)||800);
    const phone=width<560,L=phone?48:65,R=width-10,dx=(R-L)/n;
    const x=i=>L+(i+.5)*dx;
    const tickCount=Math.min(n,Math.max(2,Math.floor((R-L)/125)));
    const tick=(i)=>clock(columns[i].t);
    const axis=y=>Array.from({length:tickCount},(_,j)=>{
      const i=Math.round((n-1)*j/Math.max(1,tickCount-1));
      return text(j===0?L:j===tickCount-1?R:x(i),y,tick(i),j===0?'start':j===tickCount-1?'end':'middle','#607387',11);
    }).join('');
    const path=(v,paint,weight,dash='')=>{
      let d='',gap=true;
      for(let i=0;i<n;i++){
        const py=columns[i].entry?v(columns[i].entry):null;
        if(py==null){gap=true;continue}
        d+=(gap?'M':'L')+x(i).toFixed(2)+' '+py.toFixed(2)+' ';gap=false;
      }
      return '<path d="'+d+'" stroke="'+paint+'" stroke-width="'+weight+'" stroke-dasharray="'+dash+'" stroke-linecap="round" stroke-linejoin="round" fill="none"/>';
    };
    function mount(id,height,markup,read,initialY=height/2){
      const svg=ids(id),label=ids(id==='obDivergence'?'obDivRead':id+'Read');
      svg.setAttribute('viewBox','0 0 '+width+' '+height);
      svg.setAttribute('height',height);
      svg.innerHTML=markup+'<path stroke="'+ink+'" stroke-dasharray="3 3" opacity=".55" pointer-events="none"/>';
      const cursor=svg.lastElementChild;
      let i=n-1,py=initialY;
      function inspect(pos,y,active=true){
        i=Math.max(0,Math.min(n-1,pos));py=Math.max(1,Math.min(height-26,y));
        const col=columns[i],detail=col.entry?read(col,py):{s:'该时段缺测'};
        label.textContent=clock(col.t)+'　'+detail.s;
        cursor.setAttribute('d','M'+x(i)+' 5V'+(height-24));
        if(active)aim(col.i,detail.p);
      }
      function hit(e){
        const rect=svg.getBoundingClientRect();
        inspect(Math.floor(((e.clientX-rect.left)*width/rect.width-L)/dx),(e.clientY-rect.top)*height/rect.height);
      }
      svg.onpointermove=e=>{if(e.pointerType==='mouse')hit(e)};
      svg.onclick=e=>{hit(e);if(e.detail===2&&target)tools.onPick(target.i,target.p)};
      svg.onkeydown=e=>{
        if(e.key==='Enter'){inspect(i,py);if(target)tools.onPick(target.i,target.p);return}
        const d={ArrowRight:[1,0],ArrowLeft:[-1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
        if(d){e.preventDefault();inspect(i+d[0],py+d[1]*18)}
      };
      inspect(i,py,false);
    }
    let plot='';
    const sY=v=>12+(100-v)*1.39;
    for(const s of [0,25,50,75,100]){
      const y=sY(s);
      plot+=line(L,y,R,y,s===50?'#99a6b8':'#e9eef3',s===50?'4 4':'')+text(L-8,y+4,s,'end');
    }
    for(const [j,col] of paints.entries()){
      if(hidden.has(j))continue;
      plot+=path(c=>c.scores[j]==null?null:sY(c.scores[j]),col,hidden.size>2?2:1.35);
      if(latest.scores[j]!=null)plot+=dot(x(n-1),sY(latest.scores[j]),3,col);
    }
    mount('obDivergence',180,plot+axis(174),({entry:e})=>({s:NAMES.map((name,j)=>hidden.has(j)?null:name+' '+score(e.scores[j])).filter(Boolean).join('　')}));
    const points=columns.flatMap(c=>c.entry?[c.entry.price,...c.entry.peaks.filter(Boolean).map(a=>a.p+250)]:[]);
    const min=Math.floor((Math.min(...points)-250)/500)*500;
    const max=Math.ceil((Math.max(...points)+250)/500)*500;
    const Y=p=>16+(max-p)*213/(max-min);
    plot='';
    for(let j=0;j<=5;j++){
      const price=Math.round((min+(max-min)*j/5)/100)*100;
      plot+=line(L,Y(price),R,Y(price))+text(L-6,Y(price)+4,fmt(price,0),'end');
    }
    const maxWall=Math.max(1,...columns.flatMap(c=>c.entry?.peaks.map(o=>o?.value||0)||[]));
    for(let j=0;j<2;j++){
      const c=j?red:green;
      plot+=path(e=>e.peaks[j]?Y(e.peaks[j].p+250):null,c,1.4,'3 4');
      columns.forEach(({entry:e},i)=>{
        const a=e?.peaks[j];if(!a)return;
        const size=1.6+Math.min(8,Math.max(dx*.38,2))*Math.sqrt(a.value/maxWall);
        plot+='<circle cx="'+x(i)+'" cy="'+Y(a.p+250)+'" r="'+size+'" fill="'+(a.partial?'#fff':c)+'" stroke="'+c+'" opacity=".86"/>';
      });
    }
    plot+=path(e=>Y(e.price),'#fff',4)+path(e=>Y(e.price),blue,2.3)+dot(x(n-1),Y(latest.price),4,blue);
    mount('obFlow',260,plot+axis(251),({entry:e},y)=>{
      const options=e.peaks.filter(Boolean).sort((a,b)=>Math.abs(Y(a.p+250)-y)-Math.abs(Y(b.p+250)-y));
      return {s:'中间价 '+usd(e.price)+'　'+e.peaks.map((a,k)=>sideName(k)+' '+(a?band(a.p)+' '+(a.partial?'≥ ':'')+value(a.value)+' 万':'—')).join('　'),p:options[0]?.p};
    });
    const visible=new Set(), changes=[];
    for(const c of columns)for(const [p,pair] of c.cells){
      visible.add(p);
      for(const v of pair)if(v)changes.push(Math.abs(v.delta));
    }
    const sorted=[...visible].sort((a,b)=>a-b);
    const nearest=Math.floor(latest.price/500)*500;
    let bottom=sorted[0]??nearest,top=sorted.at(-1)??nearest;
    if(!wide){bottom=Math.max(bottom,nearest-9*500);top=Math.min(top,nearest+9*500)}
    if(top<bottom)bottom=top=nearest;
    const count=1+(top-bottom)/500, height=count*18+32;
    const priceAt=y=>top-500*Math.max(0,Math.min(count-1,Math.floor((y-5)/18)));
    const scale=changes.reduce((s,v)=>Math.max(s,v),1);
    ids('obPolicy').textContent='较 '+spanLabel(settings.span)+'前 · '+(settings.paired?'共同可见档':'仅完整档')+
      (changes.length?' · 最大变化 '+value(scale)+' 万美元':' · 无可比价档');
    plot='<defs><pattern id="obStripe" width="5" height="5" patternUnits="userSpaceOnUse"><path d="M0 5L5 0" stroke="#20364a" opacity=".22"/></pattern></defs>';
    // Group similar colors into paths. Even a 7-day chart only needs dozens of SVG nodes.
    const paths=new Map();
    const add=(key,cmd)=>paths.set(key,(paths.get(key)||'')+cmd);
    let peak=top,peakSize=-1;
    for(let j=0;j<count;j++){
      const p=top-j*500,y=5+j*18;
      if(!phone||j%2===0)plot+=text(L-6,y+12,fmt(p,0),'end',p===nearest?ink:'#607387',11);
      plot+='<rect x="'+L+'" y="'+y+'" width="'+(R-L)+'" height="17" fill="#e6ecf2"/>';
      for(let i=0;i<n;i++){
        const pair=columns[i].cells.get(p);if(!pair)continue;
        const split=pair[0]&&pair[1];
        for(const [side,v] of pair.entries()){
          if(!v)continue;
          if(i===n-1&&Math.abs(v.delta)>peakSize){peak=p;peakSize=Math.abs(v.delta)}
          const h=split?8.5:17,offset=split&&!side?h:0;
          const cmd='M'+(L+i*dx).toFixed(2)+' '+(y+offset)+'h'+(dx+.02).toFixed(2)+'v'+h+'h-'+(dx+.02).toFixed(2)+'Z';
          const bucket=Math.sign(v.delta)*Math.max(1,Math.round(32*Math.sqrt(Math.abs(v.delta)/scale)));
          add(bucket,cmd);
          if(v.partial)add('stripe',cmd);
        }
      }
    }
    for(const [key,d] of paths){
      if(key==='stripe')continue;
      const rgb=key>0?[0,131,108]:[189,36,82];
      const alpha=key===0?0:.12+.88*Math.abs(key)/32;
      const paint=rgb.map(c=>Math.round(255-(255-c)*alpha)).join(',');
      plot+='<path d="'+d+'" fill="rgb('+paint+')"/>';
    }
    if(paths.has('stripe'))plot+='<path d="'+paths.get('stripe')+'" fill="url(#obStripe)"/>';
    mount('obHeat',height,plot+axis(height-5),(c,y)=>{
      const p=priceAt(y),pair=c.cells.get(p);
      const detail=pair?.map((v,i)=>v?sideName(i)+'单 '+value(v.prev)+' → '+value(v.now)+' 万美元　'+amount(v.delta)+' 万'+(v.partial?' · 部分覆盖':''):null).filter(Boolean).join('　');
      return {p,s:band(p)+'　'+(detail||'不可比')};
    },14+(top-peak)/500*18);
    aim(settings.idx,columns.at(-1).cells.has(peak)?peak:null);
  }
  function render(){
    if(!settings)return;
    const {idx,rows,venue,span}=settings;
    ids('obAsOf').textContent=names[venue]+' · '+clock(rows[idx].t)+'起 · GMT+8 · 较 '+spanLabel(span)+'前';
    timeSeries=model.timeline(settings,hours);
    for(const b of root.querySelectorAll('[data-hours]'))b.setAttribute('aria-pressed',String(+b.dataset.hours===hours));
    attribution(); depth(); walls(); plots();
  }
  ids('obKey').onclick=e=>{
    const target=e.target.closest('[data-series]');
    if(!target)return;
    const j=+target.dataset.series;
    if(hidden.has(j))hidden.delete(j);
    else if(hidden.size<VENUES.length-1)hidden.add(j);
    else return;
    target.setAttribute('aria-pressed',String(!hidden.has(j)));
    plots();
  };
  ids('obWide').onclick=()=>{
    wide=!wide;
    ids('obWide').textContent=wide?'只看中间价附近':'展开所有价档';
    plots();
  };
  for(const b of root.querySelectorAll('[data-hours]'))b.onclick=()=>{hours=+b.dataset.hours;render()};
  let lastWidth=0;
  if(typeof ResizeObserver==='function')new ResizeObserver(entries=>{
    const w=Math.round(entries[0].contentRect.width);
    if(w&&w!==lastWidth&&timeSeries)plots();
    lastWidth=w;
  }).observe(root);
  return opts=>{
    const next=[opts.idx,opts.venue,opts.span,opts.paired,opts.rows.length,opts.rows[opts.idx]?.t].join('/');
    if(next===drawKey&&settings?.rows===opts.rows&&settings?.lows===opts.lows)return;
    settings=opts;drawKey=next;render();
  };
}
