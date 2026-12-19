/* ---------------- item 27: the chart's bars as a table: CSV export and TSV copy (pure, no DOM) ----------------
   Columns: date, open, high, low, close, adj_close, volume, then one per indicator shown (in drawing order: overlays,
   then RSI, MACD, relative strength). A FRED series (item 25) and a ratio chart (item 20) have one value a bar: date,
   value, then the indicators.
   - date: ISO, in the exchange's time zone (item 2: a bar's `time` is exchange-local already): "2026-11-25" for D / W
     / M (a W bar is dated its Monday, an M bar the 1st), "2026-11-25 09:30" intraday (a space, not "T": Excel reads it
     as a date and time).
   - prices as traded (raw: Yahoo's split-adjusted OHLC), adj_close the close with dividends reinvested (item 17's
     factor; D / W / M only, empty intraday, as Yahoo has none there); volume a whole number.
   - indicators as drawn: with total return on, computed on the total-return prices (their names end in "_tr").
   - numbers with a "." decimal point, no thousands separators, trailing zeros dropped; prices to the digits they have
     (cellPrice: seven significant ones, at least the chart's decimals; fix round 1: rounding to the decimals plus two
     printed Yahoo's float32 noise, 7060.3301 for ^GSPC's 7,060.33), indicators to the price's decimals plus two; an
     empty cell where a value is missing (an indicator warming up).
   - CSV: comma-separated, CRLF line ends, a UTF-8 byte order mark (Excel opens it as UTF-8), RFC 4180 quoting; TSV
     (the clipboard): tab-separated, no mark. A text cell that would start a formula (= + - @) gets a leading quote. */
import { dateStr } from "./time.js";
import { DAILY_INTERVALS } from "./state.js";
import { kindOf, defaultParams } from "./indicator-model.js";          // item 36 part 2: the kinds' default parameters

export const OHLC_COLS = ["date", "open", "high", "low", "close", "adj_close", "volume"];
export const VALUE_COLS = ["date", "value"];
const ONE = { sma20: "sma_20", sma50: "sma_50", sma200: "sma_200", ema9: "ema_9", ema21: "ema_21", vwap: "vwap", rsi: "rsi_14" };
const PARTS = { bb: { up: "bb_upper", mid: "bb_middle", lo: "bb_lower" }, macd: { line: "macd", signal: "macd_signal", hist: "macd_hist" } };
const fin = v => typeof v === "number" && Number.isFinite(v);
const pad = n => String(n).padStart(2, "0");

/* Item 36: an instance's columns are named by its kind and parameters: the old names for the old defaults (sma_20,
   rsi_14, bb_upper, macd_signal ...), the parameters after the kind otherwise (sma_10, bb_upper_10_1.5, macd_5_35_5). */
const KIND_ONE = { sma: p => `sma_${p.n}`, ema: p => `ema_${p.n}`, vwap: () => "vwap", rsi: p => `rsi_${p.n}` };
const KIND_PARTS = {
  bb: (p, part) => `${{ up: "bb_upper", mid: "bb_middle", lo: "bb_lower" }[part] || "bb_" + part}${p.n === 20 && p.mult === 2 ? "" : `_${p.n}_${p.mult}`}`,
  macd: (p, part) => `${{ line: "macd", signal: "macd_signal", hist: "macd_hist" }[part] || "macd_" + part}${p.f === 12 && p.s === 26 && p.sig === 9 ? "" : `_${p.f}_${p.s}_${p.sig}`}`,
};
const safe = s => String(s || "indicator").replace(/[^A-Za-z0-9_.]+/g, "_");
/* Item 36 part 2: the rest of the library's columns: a name per kind and part ("" = the kind's one line), with the
   parameters after it when they are not the kind's defaults ("kc_upper", "kc_upper_10_1.5_10"); an anchor is never in a
   name (two anchored VWAPs: avwap, avwap_2). */
const PART_NAMES = {
  vwap: { mid: "vwap", up1: "vwap_upper_1", lo1: "vwap_lower_1", up2: "vwap_upper_2", lo2: "vwap_lower_2" },
  wma: { "": "wma" }, kc: { up: "kc_upper", mid: "kc_basis", lo: "kc_lower" }, dc: { up: "dc_upper", mid: "dc_basis", lo: "dc_lower" },
  ichimoku: { conv: "ichimoku_conversion", base: "ichimoku_base", lag: "ichimoku_lagging", a: "ichimoku_span_a", b: "ichimoku_span_b" },
  psar: { "": "sar" }, supertrend: { up: "supertrend_up", dn: "supertrend_down" }, avwap: { "": "avwap" },
  pdl: { h: "prev_day_high", l: "prev_day_low", c: "prev_day_close" }, hl52: { h: "high_52w", l: "low_52w" },
  pivots: { p: "pivot", r1: "pivot_r1", r2: "pivot_r2", r3: "pivot_r3", s1: "pivot_s1", s2: "pivot_s2", s3: "pivot_s3" },
  stoch: { k: "stoch_k", d: "stoch_d" }, srsi: { k: "stoch_rsi_k", d: "stoch_rsi_d" }, atr: { "": "atr" },
  adx: { adx: "adx", plus: "plus_di", minus: "minus_di" }, obv: { "": "obv" }, cci: { "": "cci" }, wpr: { "": "williams_r" },
  mfi: { "": "mfi" }, roc: { "": "roc" }, volma: { vol: "volume_pane", ma: "volume_avg" }, hv: { "": "volatility" }, dd: { "": "drawdown_pct" },
};
function partColumn(ind, p){
  const names = PART_NAMES[ind.kind], base = names?.[ind.part ?? ""]; if(!base) return null;
  const k = kindOf(ind.kind), def = defaultParams(ind.kind), specs = k ? k.params.filter(s => s.type !== "anchor") : [];
  const own = specs.some(s => p[s.key] !== undefined && p[s.key] !== def[s.key]);
  return own ? `${base}_${specs.map(s => p[s.key] ?? def[s.key]).join("_")}` : base;
}
/** The column name of an indicator's points ({key, part, bench, kind?, params?}); `tr`: computed on total-return prices. */
export function indicatorColumn(ind, tr = false){
  let name;
  const p = ind.params || {};
  if(ind.key === "rs") name = `rs_${String(ind.bench || "benchmark").replace(/[^A-Za-z0-9.]+/g, "")}` + (ind.part === "avg" ? "_avg_50" : "");
  else if(ind.kind && KIND_PARTS[ind.kind] && ind.part) name = KIND_PARTS[ind.kind](p, ind.part);
  else if(ind.kind && ind.kind !== "vwap" && PART_NAMES[ind.kind] && partColumn(ind, p)) name = safe(partColumn(ind, p));
  else if(ind.kind === "vwap" && ind.part && PART_NAMES.vwap[ind.part]) name = PART_NAMES.vwap[ind.part];
  else if(ind.kind && KIND_ONE[ind.kind]) name = KIND_ONE[ind.kind](p);
  else if(ind.kind) name = safe([ind.kind, ...Object.values(p), ind.part].filter(x => x !== "" && x != null).join("_"));
  else name = PARTS[ind.key]?.[ind.part] || ONE[ind.key] || safe(ind.key).replace(/\./g, "_");
  return tr ? name + "_tr" : name;
}
/** Item 36: column names made unique in order (two SMA 50 instances: sma_50, sma_50_2). */
export function uniqueColumns(names){
  const seen = new Map();
  return names.map(n => { const k = (seen.get(n) || 0) + 1; seen.set(n, k); return k === 1 ? n : `${n}_${k}`; });
}
/** A bar's date cell: exchange-local "YYYY-MM-DD" (D / W / M) or "YYYY-MM-DD HH:MM" (intraday). */
export function barStamp(bar, interval){
  if(DAILY_INTERVALS.includes(interval) || typeof bar.time === "string") return String(bar.time);
  const d = new Date(bar.time * 1000);
  return `${dateStr(bar.time)} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}
/** A number cell: rounded to `decimals`, trailing zeros dropped, never in exponent form; "" when not a number. */
export function cellNum(v, decimals = 6){
  if(!fin(v)) return "";
  const d = Math.max(0, Math.min(12, decimals | 0));
  let s = v.toFixed(d);
  if(s.includes(".")) s = s.replace(/0+$/, "").replace(/\.$/, "");
  return s === "-0" ? "0" : s;
}
/** Significant digits a price cell keeps (fix round 1): Yahoo's prices are float32 values widened to double (^GSPC's
    7,182.78 arrives as 7182.77978515625, BTC-USD's 60,463.89 as 60463.890625), exact to about seven digits. */
export const PRICE_DIGITS = 7;
/** A price cell (open, high, low, close, adj_close; a FRED or ratio value): the digits the price really has, without
    the float32 noise after them: PRICE_DIGITS significant digits, never fewer decimals than the chart shows for the
    price (`prec`: format.js pricePrec, so BTC above 100,000 keeps its cents), trailing zeros dropped. An old
    split-adjusted price keeps its digits (AAPL 1980: 0.099528). */
export function cellPrice(v, prec = 2){
  if(!fin(v)) return "";
  const a = Math.abs(v), whole = a > 0 ? Math.floor(Math.log10(a)) + 1 : 1;    // digits before the point (0.05: -1)
  return cellNum(v, Math.max(prec | 0, PRICE_DIGITS - whole));
}
/** Bar indexes [from, to] of `n` bars to export: every bar ("all"), or the ones in the visible logical range `r`
    ("view": a bar partly in view counts). Null when nothing is in view. */
export function exportSpan(n, scope, r){
  if(!(n > 0)) return null;
  if(scope !== "view") return { from: 0, to: n - 1 };
  if(!r || !fin(r.from) || !fin(r.to)) return { from: 0, to: n - 1 };
  const from = Math.max(0, Math.ceil(r.from - 0.5)), to = Math.min(n - 1, Math.floor(r.to + 0.5));
  return to >= from ? { from, to } : null;
}
/** The table: {header, rows (arrays of cells, as strings), from, to}.
      bars        the raw bars on screen (state.candles: prices as traded, `af` their dividend factor)
      interval    the view's interval
      scope       "view" | "all"; range: the visible logical range (scope "view")
      oneValue    a FRED series or a ratio: one value column
      indicators  [{key, part, bench, points: [{time, value}]}] (chart.js exportData), on the drawn bars' times
      tr          the indicators were computed on total-return prices
      prec        the price's decimals on the chart (format.js pricePrec): the price cells (cellPrice)
      decimals    of the indicator cells (prec + 2) */
export function exportTable({ bars, interval, scope = "all", range = null, oneValue = false, indicators = [], tr = false, prec = 2, decimals = prec + 2 }){
  const list = bars || [], span = exportSpan(list.length, scope, range);
  const cols = (indicators || []).map(ind => ({ name: indicatorColumn(ind, tr), at: new Map((ind.points || []).filter(p => p && fin(p.value)).map(p => [p.time, p.value])) }));
  const header = [...(oneValue ? VALUE_COLS : OHLC_COLS), ...uniqueColumns(cols.map(c => c.name))];      // item 36: two of one kind
  const rows = [];
  if(span){
    const daily = DAILY_INTERVALS.includes(interval);
    for(let i = span.from; i <= span.to; i++){
      const b = list[i];
      const row = [barStamp(b, interval)];
      if(oneValue) row.push(cellPrice(b.close, prec));
      else row.push(cellPrice(b.open, prec), cellPrice(b.high, prec), cellPrice(b.low, prec), cellPrice(b.close, prec),
                    daily ? cellPrice(b.close * (fin(b.af) ? b.af : 1), prec) : "", fin(b.volume) ? String(Math.round(b.volume)) : "");
      for(const c of cols) row.push(cellNum(c.at.get(b.time), decimals));
      rows.push(row);
    }
  }
  return { header, rows, from: span ? span.from : 0, to: span ? span.to : -1 };
}
/** A text cell made safe: no formula start (Excel, Sheets), and for CSV quoted when it holds the separator, a quote or
    a line end (RFC 4180); for TSV tabs and line ends become spaces. Number cells are written as they are.
    Final audit NEWS fix round 1: only a cell that is a whole plain number ("-12.5", what cellNum / cellPrice write) is
    exempt from the guard. It exempted any cell starting with "-" and a digit, harmless while only numbers and
    indicator names came here; the watchlist export sends free text (section names, Yahoo's company names), and
    "-5% losers" or "-2+3+cmd|' /C calc'!A0" opened in Excel as a formula. */
const PLAIN_NUMBER = /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i;
function cell(v, sep){
  let s = String(v ?? "");
  if(/^[=+\-@]/.test(s) && !PLAIN_NUMBER.test(s)) s = "'" + s;
  if(sep === "\t") return s.replace(/[\t\r\n]+/g, " ");
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
/** The table as text: `sep` between cells, `eol` after every line, `bom` the UTF-8 byte order mark first. */
export function delimited(table, { sep = ",", eol = "\r\n", bom = false } = {}){
  const lines = [table.header, ...table.rows].map(r => r.map(c => cell(c, sep)).join(sep));
  return (bom ? "﻿" : "") + lines.join(eol) + eol;
}
export const csvText = t => delimited(t, { sep: ",", eol: "\r\n", bom: true });
export const tsvText = t => delimited(t, { sep: "\t", eol: "\r\n", bom: false });
/** "AAPL_D_2026-11-26.csv" (the chart image's pattern: shot-layout.js shotFileName), the day in the local time zone. */
export function exportFileName(symbol, intervalLabel, ext, date = new Date()){
  const safe = s => String(s || "").replace(/[^A-Za-z0-9.-]+/g, "_").replace(/^_+|_+$/g, "") || "chart";
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${safe(symbol)}_${safe(intervalLabel)}_${day}.${ext}`;
}
