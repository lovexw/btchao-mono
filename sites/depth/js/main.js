import { loadSnapshot } from './data.js?v=40';
import { mount } from './dashboard.js?v=40';
import { initSummary } from './summary.js?v=41';
import { initMulti } from './multi.js?v=41';

const main = document.querySelector('main');
const loading = document.getElementById('loading');
const label = document.getElementById('loadingText');
const retry = document.getElementById('retry');

retry.onclick = () => location.reload();
try {
  const snapshot = await loadSnapshot((done, count) => {
    if (!retry.hidden) return;
    label.textContent = '正在载入小时挂单… ' + done + ' / ' + count;
  },true);
  loading.hidden = true;
  main.hidden = false;
  const apply=mount(snapshot);
  initSummary(snapshot);
  initMulti();
  const button=document.getElementById('checkHour'),status=document.getElementById('status');
  let latest=snapshot.rows.at(-1).t,due=0,busy=false;
  async function sync(manual=false){
    if(busy||document.hidden||(!manual&&Date.now()<due))return;
    busy=true;button.disabled=true;
    due=Date.now()+55000;
    try{
      // Only the published archive (data/manifest.json) is read; no live market or third-party endpoint.
      const archived=await loadSnapshot(undefined,true);
      if(archived.rows.at(-1).t>latest){latest=archived.rows.at(-1).t;apply(archived);}
      status.textContent='已核对存档 · '+new Date().toLocaleTimeString('zh-CN',{timeZone:'Asia/Singapore',hour12:false})+' GMT+8';
    }catch{
      status.textContent='存档暂不可用 · 保留已保存小时';
    }finally{
      button.disabled=false;busy=false;
    }
  }
  button.onclick=()=>sync(true);
  document.getElementById('end').addEventListener('click',()=>sync());
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)sync()});
  window.addEventListener('pageshow',()=>sync());
  window.addEventListener('online',()=>sync(true));
  window.setInterval(()=>sync(),60000);
  sync();
} catch (error) {
  main.hidden = true;
  loading.hidden = false;
  label.textContent = '小时数据暂未加载完整，请稍后重试。';
  retry.hidden = false;
  console.error('Hourly snapshot unavailable', error);
}
