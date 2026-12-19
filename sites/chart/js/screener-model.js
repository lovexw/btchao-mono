/* Screen just the active list. This module only reads the same tableRow objects as the
   table and heatmap. Missing numbers never count as declines, zeroes or matches. */
import { TABLE_COLUMNS, tableOrder } from "./watch-table-model.js";
import { cellNum, cellPrice } from "./export-model.js";

const ratios = new Set(["w1", "m1", "ytd", "y1", "vs50", "vs200", "high", "yield"]);
const percentage = key => key === "day" || ratios.has(key);
export const SCREEN_METRICS = TABLE_COLUMNS.filter(c => c.num && c.id !== "earn")
  .map(c => ({ id: c.id, label: c.label + (percentage(c.id) ? " %" : c.id === "mcap" ? " (billions)" : "") }));
export const PRESETS = [
  ["all", "All symbols"], ["up", "Gainers today"], ["down", "Losers today"],
  ["positive", "Up this week & month"], ["above", "Above 50D & 200D"],
  ["near", "Within 5% of 52W high"], ["low", "RSI below 30"], ["high", "RSI above 70"],
  ["missing", "Missing price"],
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
  if([lo,hi].some(v => v != null && !Number.isFinite(v))) error = "Enter numbers for the range.";
  else if(lo != null && hi != null && lo > hi) error = "Minimum exceeds maximum.";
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
  const header = ["Symbol", "Name", "Price", "Day %", "1W %", "1M %", "YTD %", "1Y %", "RSI 14",
    "vs 50D %", "vs 200D %", "vs 52W high %", "P/E", "Yield %", "Market cap", "Earnings"];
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
