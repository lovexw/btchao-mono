/* Screen just the active list. This module only reads the same tableRow objects as the
   table and heatmap. Missing numbers never count as declines, zeroes or matches. */
import { TABLE_COLUMNS, tableOrder } from "./watch-table-model.js";
import { cellNum, cellPrice } from "./export-model.js";

const ratios = new Set(["w1", "m1", "ytd", "y1", "vs50", "vs200", "high", "yield"]);
const percentage = key => key === "day" || ratios.has(key);
export const SCREEN_METRICS = TABLE_COLUMNS.filter(c => c.num && c.id !== "earn")
  .map(c => ({ id: c.id, label: c.label + (percentage(c.id) ? " %" : c.id === "mcap" ? "（十亿）" : "") }));
export const PRESETS = [
  ["all", "全部标的"], ["up", "今日上涨"], ["down", "今日下跌"],
  ["positive", "本周与本月均上涨"], ["above", "站上 50 日与 200 日均线"],
  ["near", "距 52 周高点 5% 以内"], ["low", "RSI 低于 30"], ["high", "RSI 高于 70"],
  ["missing", "无价格"],
];

// Day already uses percentage points. The other percentage columns are fractions.
export function metricValue(row, key){
  const value = row?.cells?.[key]?.v;
  if(!Number.isFinite(value)) return null;
  if(key === "price") return value;
  if(key === "mcap") return value / 1e9;
  const v = ratios.has(key) ? value * 100 : value;
  return Number(Math.abs(v).toFixed(key === "rsi" ? 1 : 2)) * Math.sign(v);
}
function matchesPreset(row, preset){
  const v = key => metricValue(row, key);
  switch(preset){
    case "up": return v("day") > 0;
    case "down": return v("day") < 0;
    case "positive": return v("w1") > 0 && v("m1") > 0;
    case "above": return v("vs50") > 0 && v("vs200") > 0;
    case "near": return v("high") != null && v("high") >= -5 && v("high") <= 0;
    case "low": return v("rsi") != null && v("rsi") < 30;
    case "high": return v("rsi") > 70;
    case "missing": return v("price") == null;
    default: return true;
  }
}
const bound = v => v == null || String(v).trim() === "" ? null : Number(v);
export function screenSymbols(symbols, rows, { query = "", preset = "all", metric = "day", min, max } = {}){
  const lo = bound(min), hi = bound(max);
  const text = query.trim().toLowerCase();
  const active = !!text || preset !== "all" || lo != null || hi != null;
  let error = "";
  if([lo,hi].some(v => v != null && !Number.isFinite(v))) error = "请输入数值范围。";
  else if(lo != null && hi != null && lo > hi) error = "最小值大于最大值。";
  const matches = error ? [] : !active ? symbols : symbols.filter(sym => {
    const r = rows.get(sym);
    if(text && ![sym, r?.name || ""].some(n => n.toLowerCase().includes(text))) return false;
    if(!matchesPreset(r, preset)) return false;
    if(lo == null && hi == null) return true;
    const v = metricValue(r, metric);
    return v != null && (lo == null || v >= lo) && (hi == null || v <= hi);
  });
  return { matches, error, active };
}

export function breadth(symbols, change){
  let up = 0, flat = 0, down = 0, missing = 0;
  for(const sym of symbols){
    const n = change(sym);
    if(!Number.isFinite(n)) missing++;
    else if(Number(Math.abs(n).toFixed(2)) === 0) flat++;
    else if(n > 0) up++;
    else down++;
  }
  return { up, flat, down, missing, total: symbols.length };
}

/** Export the filtered rows in table sort order. Use numeric percentage points,
    unabridged market caps and the provider's earnings date with year. */
export function screenTable(symbols, rows, sort){
  const header = ["标的", "名称", "价格", "当日 %", "1周 %", "1月 %", "年初至今 %", "1年 %", "RSI 14",
    "相对 50 日 %", "相对 200 日 %", "相对 52 周高点 %", "P/E", "股息率 %", "市值", "财报"];
  const data = tableOrder(symbols, rows, sort).map(sym => {
    const row = rows.get(sym);
    const cells = TABLE_COLUMNS.slice(1).map(({id}) => {
      const c = row.cells[id];
      if(!Number.isFinite(c.v)) return "";
      if(id === "earn") return (c.tip || c.text).replace(/^Next earnings /, "");
      if(id === "price") return cellPrice(c.v, row.prec ?? 2);
      if(id === "mcap") return cellNum(c.v, 0);
      return cellNum(metricValue(row, id), 2);
    });
    return [sym, row.name, ...cells];
  });
  return { header, rows: data };
}
