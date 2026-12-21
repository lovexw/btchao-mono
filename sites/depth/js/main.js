import { loadSnapshot,nextTen } from './data.js?v=54';
import { mount } from './dashboard.js?v=54';
import { local,SLOT } from './format.js?v=54';
import { initSummary } from './summary.js?v=54';

const el=id=>document.getElementById(id),main=document.querySelector('main');
const status=el('status'),loading=el('loading'),button=el('checkHour'),retry=el('retry');
let data,apply,busy=false,due=0;
function freshness(){
 const last=data.rows.at(-1),behind=Math.max(data.target,Math.floor(Date.now()/1000/SLOT)*SLOT-SLOT)-last.t;
 const stamp=el('dataTime');
 stamp.classList.toggle('stale',behind>0);
 stamp.textContent='数据截至 '+local(last.t+SLOT)+' GMT+8'+(behind>0?' · 待更新 '+behind/SLOT+' 段':'');
}
async function sync(manual=false){
 if(busy||(!manual&&(document.hidden||Date.now()<due)))return;
 busy=true;button.disabled=true;retry.disabled=true;
 try{
  if(!data){
   const first=await loadSnapshot();
   main.hidden=false;loading.hidden=true;
   apply=mount(first);data=first;initSummary(first);
  }else{
   const delta=await nextTen(data);
   if(delta)apply(delta);
  }
  freshness();
  status.textContent='六所 10 分钟均值 · 已核对 '+local(Date.now()/1000).slice(-5);
  due=Math.max(Date.now()+30000,(data.end+SLOT)*1000+4000);
 }catch{
  due=Date.now()+30000;
  if(data){
   freshness();status.textContent='暂时无法同步 · 保留上次数据，稍后自动重试';
  }else{
   main.hidden=true;loading.hidden=false;retry.hidden=false;
   el('loadingText').textContent='暂未收到完整的六所 10 分钟数据，稍后自动重试。';
  }
 }finally{busy=false;button.disabled=false;retry.disabled=false}
}
button.onclick=retry.onclick=()=>sync(true);
el('end').addEventListener('click',()=>sync());
document.addEventListener('visibilitychange',()=>{if(!document.hidden)sync()});
window.addEventListener('pageshow',()=>sync());
window.addEventListener('online',()=>sync(true));
window.setInterval(()=>sync(),15000);
sync();
