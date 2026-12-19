// Pure, time-bounded calculations. Never read beyond the hour selected in the chart.
const whRegime=score=>!Number.isFinite(score)?null:score<40?'低于 40':score>60?'高于 60':'40 至 60';
const whMinSamples=10;

function whFrequencies({rows,idx,span,venue},measure){
  const counts=Array.from({length:6},()=>({hits:0,n:0}));
  const count=(k,hit)=>{counts[k].n++;if(hit)counts[k].hits++};
  const bar=r=>venue==='coinbase'?r.co:r.bo;
  const regime=whRegime(measure(rows[idx],venue).score);
  const first=Math.max(0,idx-335);
  if(regime){
    for(let i=first;i+span<=idx;i++){
      const a=measure(rows[i],venue);
      if(whRegime(a.score)!==regime)continue;
      const price=bar(rows[i])?.[3];
      if(!Number.isFinite(price)||price<=0)continue;
      let high=price,low=price,ok=true;
      for(let j=1;j<=span;j++){
        const hour=rows[i+j],c=bar(hour);
        if(hour.t!==rows[i].t+j*3600||!c||!(c[2]>0&&c[1]>=c[3]&&c[3]>=c[2]&&Number.isFinite(c[1]))){
          ok=false;break;
        }
        high=Math.max(high,c[1]);
        low=Math.min(low,c[2]);
      }
      if(!ok)continue;
      count(0,high*1000>=price*1005);
      count(1,low*1000<=price*995);
      count(2,(high-low)*1000>price*5);
      count(3,bar(rows[i+span])[3]>price);
      const b=measure(rows[i+span],venue);
      if(Number.isFinite(b.score)){
        if(a.buy>0&&Number.isFinite(b.buy))count(4,b.buy*10<=a.buy*7);
        if(a.sell>0&&Number.isFinite(b.sell))count(5,b.sell*10>=a.sell*13);
      }
      // Skip the entire sampled interval, including its closing hour.
      i+=span;
    }
  }
  return {counts,regime,first};
}

// Track a visible USD band, never individual orders or inferred executions.
function whEpisodes({rows,lows,idx,venue,threshold},value){
  const items=[];
  const first=Math.max(0,idx-335);
  for(const side of [0,2])for(const price of lows){
    let e=null,knownBelow=false;
    for(let i=first;i<=idx;i++){
      if(i>first&&rows[i].t!==rows[i-1].t+3600){
        if(e)e.status='gap';
        e=null;knownBelow=false;
      }
      const v=value(rows[i],price,side,venue);
      if(v?.value>threshold){
        if(!e){
          e={price,side,start:i,initial:v,limited:!knownBelow,status:'open'};
          items.push(e);
        }
        e.last=i;
        e.final=v;
      }else{
        knownBelow=!!v&&!v.partial;
        if(e){
          e.status=knownBelow?'below':'gap';
          if(knownBelow)e.final=v;
          e=null;
        }
      }
    }
  }
  return items.sort((a,b)=>b.start-a.start||b.last-a.last||b.initial.value-a.initial.value);
}

export function createWallHistory(root,{rankValue,strength,onPick}){
  const el=(tag,cls,text)=>{
    const node=document.createElement(tag);
    if(cls)node.className=cls;
    if(text!==undefined)node.textContent=text;
    return node;
  };
  const select=(label,options)=>{
    const menu=el('select');
    menu.setAttribute('aria-label',label);
    for(const [value,title] of Object.entries(options)){
      const option=el('option','',title);
      option.value=value;
      menu.append(option);
    }
    menu.value='all';
    return menu;
  };
  const info=(title,text)=>{
    const detail=el('details','wh-help');
    detail.append(el('summary','',title),el('p','',text));
    return detail;
  };
  const money=new Intl.NumberFormat('en-US',{maximumFractionDigits:1});
  const value=v=>(v.partial?'≥ ':'')+money.format(v.value/10000);
  const at=t=>new Date((t+8*3600)*1000).toISOString().slice(5,16).replace('-','/').replace('T',' ');
  const names={all:'两所合计',binance:'Binance',coinbase:'Coinbase'};
  const statusNames={all:'全部状态',open:'仍达标',below:'不再达标',gap:'记录中断'};
  const sideNames={all:'买单和卖单',buy:'买单',sell:'卖单'};
  const frequency=el('section','wh-history');
  const heading=el('div','wh-title');
  const title=el('h3'),context=el('span','wh-secondary');
  heading.append(title,context);
  const grid=el('div','wh-grid');
  const meta=el('div','wh-meta');
  frequency.append(heading,meta,grid,info('样本怎么选？',
    '截至所选小时，在最近最多 336 个小时样本中按时间顺序取相同强弱分组的首个时点。分组为低于 40、40 至 60、高于 60。跳过该时点和整个观察期后再选下一次。只用已走完、小时连续的区间。上下触及可同时发生，振幅包含起点收盘价，取最高与最低之差除以起点收盘价。买卖金额比较两端指数各自的 ±5% 配对价阶，价格和可比范围会变化。两端须有评分，且该侧起点金额大于零。每项至少 10 次才显示比例。历史频率不代表未来概率。'));

  const ledger=el('section','wh-ledger');
  const tools=el('div','wh-title');
  const label=el('h3','', '大额挂单记录');
  const filters=el('div','wh-filters');
  const state=select('大额挂单状态',statusNames),direction=select('大额挂单方向',sideNames);
  filters.append(state,direction);
  tools.append(label,filters);
  const summary=el('div','wh-meta');
  const header=el('div','wh-line wh-head');
  for(const name of ['价档 / 美元','状态','挂单金额变化 / 万美元','持续','首次观测 · GMT+8',''])header.append(el('span','',name));
  const list=el('div','wh-list');
  const foot=el('div','wh-foot'),prev=el('button','','上一页'),next=el('button','','下一页');
  const count=el('span','wh-secondary');
  count.setAttribute('role','status');
  prev.type=next.type='button';
  foot.append(prev,count,next);
  ledger.append(tools,summary,header,list,foot,info('如何理解记录中断和金额变化？',
    '按同侧 500 美元价档统计小时均值，连续超过门槛记为一段。金额从首次达标到最近一次观测，不再达标时显示首次回落后的金额。≥ 为可见下限。缺小时、价档方向不明或覆盖不足以确认是否达标时，记录中断并保留最后可确认的金额。起点不清时持续时间标为至少。记录跟踪整个价档，无法据此区分成交、撤单或同一笔订单。点一行回看最后达标的小时。'));
  root.replaceChildren(frequency,ledger);

  const scores=new WeakMap();
  function measure(row,venue){
    let memo=scores.get(row);
    if(!memo)scores.set(row,memo={});
    return memo[venue]??=strength(row,venue);
  }
  let page=0,events=[],config;
  function renderList(){
    const visible=events.filter(e=>
      (state.value==='all'||state.value===e.status)&&
      (direction.value==='all'||direction.value===(e.side===0?'buy':'sell')));
    const pages=Math.max(1,Math.ceil(visible.length/6));
    page=Math.max(0,Math.min(pages-1,page));
    count.textContent='共 '+visible.length+' 段 · '+(page+1)+' / '+pages;
    prev.disabled=page===0;next.disabled=page===pages-1;
    foot.hidden=!visible.length;
    list.replaceChildren();
    if(!visible.length)list.append(el('div','wh-empty','当前筛选下没有达到门槛的挂单记录'));
    for(const e of visible.slice(page*6,page*6+6)){
      const button=el('button','wh-line wh-entry');
      button.type='button';
      const range=el('span','wh-range');
      range.append(el('strong',e.side===0?'wh-bid':'wh-ask',e.side===0?'买':'卖'),
        '$'+money.format(e.price)+'–'+money.format(e.price+500));
      const amount=el('span','wh-money');
      amount.append(value(e.initial),el('span','wh-arrow','→'),value(e.final),el('span','wh-unit',' 万美元'));
      const duration=(e.limited?'至少 ':'')+(e.last-e.start+1)+' 小时';
      const jump=el('span','wh-jump','›');
      jump.setAttribute('aria-hidden','true');
      button.append(range,el('span','wh-status wh-'+e.status,statusNames[e.status]),amount,
        el('span','wh-duration',duration),el('span','wh-date',at(config.rows[e.start].t)),jump);
      button.title='回看 '+at(config.rows[e.last].t)+' 最后达标小时';
      button.onclick=()=>onPick(e.last,e.price);
      list.append(button);
    }
  }
  state.onchange=direction.onchange=()=>{page=0;renderList()};
  prev.onclick=()=>{page--;renderList()};
  next.onclick=()=>{page++;renderList()};

  function renderFrequency(){
    const {counts,regime,first}=whFrequencies(config,measure);
    const {rows,idx,span,venue}=config;
    title.textContent='同类盘口之后的 '+span+' 小时';
    context.textContent=names[venue]+' · 截至 '+at(rows[idx].t+3600)+' GMT+8';
    meta.textContent=(regime?'强弱指数 '+regime:'当前指数覆盖不足')+' · 近 '+(idx-first+1)+' 个小时样本 · '+
      (venue==='coinbase'?'Coinbase':'Binance')+' 价格 · 历史发生次数 / 有效样本';
    const labels=['上探 ≥ 0.5%','下探 ≥ 0.5%','振幅 > 0.5%','期末收涨','买单减少 ≥ 30%','卖单增加 ≥ 30%'];
    const colors=['wh-bid','wh-ask','wh-neutral','wh-bid','wh-ask','wh-ask'];
    grid.replaceChildren();
    counts.forEach(({hits,n},i)=>{
      const item=el('div','wh-cell '+colors[i]);
      const eligible=n>=whMinSamples;
      const percent=eligible?Number((100*hits/n).toFixed(1))+'%':'—';
      const bar=el('div','wh-bar'),fill=el('span');
      fill.style.width=eligible?(100*hits/n)+'%':'0%';
      bar.append(fill);
      item.append(el('span','wh-label',labels[i]),el('b','',percent),bar,
        el('span','wh-counter',hits+' / '+n+' 次'+(eligible?'':' · 样本不足')));
      grid.append(item);
    });
  }

  return function update(settings){
    const {idx,rows,lows,venue,threshold}=settings;
    if(!rows?.[idx]){root.hidden=true;return}
    root.hidden=false;
    const changed=!config||config.rows!==rows||config.idx!==idx||config.lows!==lows||
      config.venue!==venue||config.threshold!==threshold;
    config={...settings};
    renderFrequency();
    if(changed){
      events=whEpisodes(config,rankValue);
      summary.textContent=names[venue]+' · 每档超过 '+money.format(threshold/10000)+' 万美元 · 近 '+
        Math.min(idx+1,336)+' 个小时样本 · 点记录回看最后达标小时';
      page=0;
      renderList();
    }
  };
}
