/* A snapshot uses the exporter's exchange-local stamps and numeric strings. Dates are
   compared as calendar keys, never converted through the computer's timezone. */
import { exportTable, cellNum, exportFileName } from "./export-model.js";
import { pricePrec } from "./format.js";
import { isQuoteless } from "./userdata.js";

export const PAGE_SIZE = 50;
const number = s => s == null || s === "" || !Number.isFinite(Number(s)) ? null : Number(s);
export const dayKey = row => row?.[0]?.slice(0, 10) || "";

/** The same exchange day can contain many bars. The view uses exact row offsets,
    whereas user-entered start and end dates include their entire days. */
export function selectRows(table, { scope = "all", visible = null, from = "", to = "" } = {}){
  let rows = table.rows, error = "";
  if(scope === "view"){
    rows = visible ? rows.slice(visible.from, visible.to + 1) : [];
    if(!rows.length) error = "No bars in view. Choose All to see loaded history.";
  }else if(scope === "dates"){
    if(from && to && from > to) error = "Choose an end date on or after the start date.";
    rows = error ? [] : rows.filter(row => (!from || dayKey(row) >= from) && (!to || dayKey(row) <= to));
    if(!rows.length && !error) error = "No rows in these dates. Choose All to reset.";
  }
  return { header: table.header, primary:table.primary, rows, error };
}

export function pageOf(rows, page = 0, newest = true, size = PAGE_SIZE){
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const index = Math.max(0, Math.min(pages - 1, Math.floor(page) || 0));
  const first = index * size, end = Math.min(first + size, rows.length);
  const items = newest ? rows.slice(rows.length - end, rows.length - first).reverse() : rows.slice(first, end);
  return { index, pages, items, first: rows.length ? first + 1 : 0, end };
}

/** Last minus first close (or observation) with no interpolation over missing values.
    Multi-column OHLC tables use the actual intrabar extremes, not the range of closes. */
export function primaryColumn(table){
  const close = table.header.indexOf("close");
  return table.primary ?? (close > 0 ? close : 1);
}
export function rangeSummary(table, value = primaryColumn(table)){
  const single = table.header[value] !== "close";
  const high = !single && table.header.includes("high") ? table.header.indexOf("high") : value;
  const low = !single && table.header.includes("low") ? table.header.indexOf("low") : value;
  let first = null, last = null, min = null, max = null, missing = 0;
  for(const r of table.rows){
    const v = number(r[value]), h = number(r[high]), l = number(r[low]);
    if(v == null){ missing++; continue; }
    if(first == null) first = v;
    last = v;
    if(h != null && (max == null || h > max)) max = h;
    if(l != null && (min == null || l < min)) min = l;
  }
  const delta = first != null && table.rows.length - missing > 1 ? last - first : null;
  return { first, last, min, max, missing, delta,
    percent: !single && delta != null && first > 0 ? 100 * delta / first : null };
}

export function savedTable(entry, record){
  if(entry.observations){
    if(!record?.rows?.length) return null;
    return { header: ["date", "value"], rows: record.rows.map(r => [r.date, cellNum(r.value, 12)]) };
  }
  if(!record?.bars?.length || record.key !== entry.key) return null;
  const last = record.bars.at(-1);
  return exportTable({ bars: record.bars, interval: entry.interval, scope: "all",
    oneValue: isQuoteless(entry.sym), prec: pricePrec(last.close, record.meta?.priceHint) });
}

export function dataName(meta, table, ext){
  const { symbol, interval, extended } = meta;
  const first = dayKey(table.rows[0]), last = dayKey(table.rows.at(-1));
  const safe = exportFileName(symbol, interval + (extended ? "_ext" : ""), ext);
  return safe.replace(/\d{4}-\d{2}-\d{2}\./, first + (last !== first ? "_" + last : "") + ".");
}

/** Ordered like the CSV, oldest first. No chart state, annotations, keys or local paths. */
export function jsonData(meta, table){
  const { symbol, interval, zone, extended, origin, captured, status } = meta;
  return JSON.stringify({ symbol, interval, zone, extended: !!extended, origin, captured, status,
    columns: table.header, rows: table.rows.map(r => r.map((s,i) => i ? number(s) : s)) });
}
