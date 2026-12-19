const HOUR=3600, WEEK50=1797328800;
const local=t=>new Date((t+8*HOUR)*1000).toISOString().slice(0,16).replace('T',' ');
const date=t=>local(t).slice(5,10).replace('-','/'),hour=t=>local(t).slice(-5);
const rangeLabel=t=>hour(t)+'–'+(hour(t+HOUR)==='00:00'?'次日 ':'')+hour(t+HOUR);
const mark=t=>local(t).slice(0,10)+'  '+rangeLabel(t);
const fmt=new Intl.NumberFormat('en-US',{maximumFractionDigits:2,minimumFractionDigits:2});
const intFmt=new Intl.NumberFormat('en-US',{maximumFractionDigits:0});
const num=x=>fmt.format(x),usd=x=>intFmt.format(x);
const level=p=>'$'+usd(p)+'–'+usd(p+500),amount=x=>num(x/1e4)+' 万';
const total=v=>v?v[3]+v[4]:null,full=v=>!!v&&v[5]===50&&v[6]===50;

export { HOUR, WEEK50, local, date, hour, rangeLabel, mark, num, usd, level, amount, total, full };
