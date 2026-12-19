/* Read-only series input. Inputs are converted to dates and numeric strings here.
   The file and its name never become a symbol lookup, chart cache entry or portfolio edit. */
import { parseCsv } from "./csv.js";

export const MAX_BYTES = 8 * 1024 * 1024;
const limits = { rows:100001, cols:64, cells:1000000, length:256 };
const datetime = /^(\d{4}-\d\d-\d\d)(?:[ T]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?(Z)?)?$/;
const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?$/;
const alias = { datetime:"date", timestamp:"date", observation_date:"date", adjusted_close:"adj_close", adjclose:"adj_close" };
function column(label){
  const name = label.toLowerCase().replace(/\s+/g, "_");
  if(!/^[a-z0-9][a-z0-9_.-]{0,79}$/.test(name)) throw Error("列名应简短且互不相同，只能包含字母、数字、点、下划线或连字符。");
  return Object.hasOwn(alias,name) ? alias[name] : name;
}
function cell(s, row, name){
  if(/^(?:|\.|null|n\/a|na)$/i.test(s)) return "";
  const n = Number(s);
  if(!numeric.test(s) || !Number.isFinite(n) || Math.abs(n) > 1e100 || (n === 0 && /[1-9]/.test(s.split(/[Ee]/)[0]))){
    throw Error("记录 " + row + "需为有限数值，位于 " + name + "。请使用小数点，不要加千分位分隔符。");
  }
  if(name === "volume" && n < 0) throw Error("记录 " + row + "的成交量为负数。");
  return String(n);
}

export function localTable(text){
  if(typeof text !== "string" || text.length > MAX_BYTES) throw Error("请选择不超过 8 MB 的 CSV 或 TSV 文件。");
  const rows = parseCsv(text, limits);
  if(rows.length < 2) throw Error("需包含列名和至少一行数据。");
  const names = rows.shift().map(column);
  if(names[0] !== "date" || names.length < 2) throw Error("第一列须为日期，后接一列或多列数值。");
  if(new Set(names).size !== names.length) throw Error("每列名称必须不同。");
  const idx = names.indexOf("close");
  const values = names.indexOf("value");
  const primary = idx > 0 ? idx : values > 0 ? values : 1;
  const ohlc = ["open","high","low","close"].map(k => names.indexOf(k));
  const bars = ohlc.every(i => i > 0);
  let kind, data = false, seconds = false;
  const seen = new Set();
  for(let i = 0; i < rows.length; i++){
    const row = rows[i], line = i+2;
    if(row.length !== names.length) throw Error("记录 " + line + " has " + row.length + " fields. Expected " + names.length + ".");
    const m = datetime.exec(row[0]);
    const d = m && new Date(m[1]+"T00:00:00Z").toJSON();
    if(!d || !d.startsWith(m[1]) || m[1].startsWith("0000")) throw Error("记录 " + line + "需为有效的 YYYY-MM-DD 日期，可带 HH:MM 或 HH:MM:SS 时间。");
    const type = !m[2] ? "dates" : m[5] ? "UTC" : "file time";
    if(kind && kind !== type) throw Error("请统一使用日期，或统一使用同一时区的时间。");
    kind = type;
    seconds ||= m[4] != null;
    const stamp = m[2] ? m[1]+" "+m[2]+":"+m[3]+":"+(m[4] || "00") : m[1];
    if(seen.has(stamp)) throw Error("重复的日期或时间出现在记录 " + line + "。每条观测占一行。");
    seen.add(stamp); row[0] = stamp;
    for(let j = 1; j < row.length; j++){
      row[j] = cell(row[j],line,names[j]);
      if(row[j] !== "") data = true;
    }
    if(bars){
      const fields = ohlc.map(k => row[k]);
      if(fields.some(Boolean)){
        const [o,h,l,c] = fields.map(Number);
        if(!fields.every(Boolean) || h < Math.max(o,c,l) || l > Math.min(o,c,h)) throw Error("请检查以下记录的开、高、低、收：" + line + ".");
      }
    }
  }
  if(!data) throw Error("文件中没有数值观测。");
  if(kind !== "dates" && !seconds) for(const row of rows) row[0] = row[0].slice(0,16);
  if(kind === "UTC") for(const row of rows) row[0] = row[0].replace(" ","T")+"Z";
  rows.sort((a,b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  return { header:names, rows, primary, zone:kind === "dates" ? "观测日期" : kind };
}
