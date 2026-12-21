const HOUR=3600, SLOT=600;
const VENUES=['binance','coinbase','okx','bybit','kraken','upbit'];
const NAMES=['Binance','Coinbase','OKX','Bybit','Kraken','Upbit'];
const spanLabel=h=>h<1?'10 分钟':h+' 小时';
const local=t=>new Date((t+8*HOUR)*1000).toISOString().slice(0,16).replace('T',' ');
const date=t=>local(t).slice(5,10).replace('-','/'),hour=t=>local(t).slice(-5);
const rangeLabel=t=>hour(t)+'–'+(hour(t+SLOT)==='00:00'?'次日 ':'')+hour(t+SLOT);
const mark=t=>local(t).slice(0,10)+'  '+rangeLabel(t);
const fmt=new Intl.NumberFormat('en-US',{maximumFractionDigits:2,minimumFractionDigits:2});
const intFmt=new Intl.NumberFormat('en-US',{maximumFractionDigits:0});
const num=x=>fmt.format(x),usd=x=>intFmt.format(x);
const level=p=>'$'+usd(p)+'–'+usd(p+500),amount=x=>num(x/1e4)+' 万';
const total=v=>v?v[0]+v[2]:null,full=v=>!!v&&v[3]===6;

export { HOUR, SLOT, VENUES, NAMES, spanLabel, local, date, hour, rangeLabel, mark, num, usd, level, amount, total, full };
