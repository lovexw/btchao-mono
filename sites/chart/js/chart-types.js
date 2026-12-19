/* ---------------- item 38: the chart types and how a bar is drawn in each (pure, no DOM) ----------------
   What js/chart.js's main series, the type menu (js/toolbar.js), the saved view (js/userdata.js) and
   compare mode share: the types, which of them need open / high / low (a ratio has closes only, and
   compare mode draws a line instead), the Heikin-Ashi bars, the colour of each bar (by its own open,
   or by the previous close) and the volume-weighted body opacity.
   Heikin-Ashi is display only. haBars() makes what the main series draws; the indicators, the
   drawings, the alerts, the statistics and every export keep reading the real bars. Its first bar's
   open is the middle of its own body (there is no bar before it), so older history loaded in front
   (item 18) changes the first few bars; the series settles within about ten. */
import { withAlpha } from "./color.js";

/* id, the menu's name, the top-bar button's shorter name, whether the type draws open / high / low */
export const TYPES = Object.freeze([
  { id: "candles",  name: "Candles",           short: "Candles",     ohlc: true },
  { id: "hollow",   name: "Hollow candles",    short: "Hollow",      ohlc: true },
  { id: "ha",       name: "Heikin-Ashi",       short: "Heikin",      ohlc: true },
  { id: "bars",     name: "Bars",              short: "Bars",        ohlc: true },
  { id: "hlc",      name: "HLC bars",          short: "HLC",         ohlc: true },
  { id: "line",     name: "Line",              short: "Line",        ohlc: false },
  { id: "markers",  name: "Line with markers", short: "Markers",     ohlc: false },
  { id: "step",     name: "Step line",         short: "Step",        ohlc: false },
  { id: "area",     name: "Area",              short: "Area",        ohlc: false },
  { id: "baseline", name: "Baseline",          short: "Baseline",    ohlc: false },
  { id: "columns",  name: "Columns",           short: "Columns",     ohlc: false },
].map(Object.freeze));
export const TYPE_IDS = Object.freeze(TYPES.map(t => t.id));
export const typeById = id => TYPES.find(t => t.id === id) || TYPES[0];
/** Does this type draw open / high / low (candles and bars)? The others draw closes. */
export const isOhlc = type => !!TYPES.find(t => t.id === type)?.ohlc;
/** Candle-bodied types (a body, a wick, a border). */
export const isCandle = type => type === "candles" || type === "hollow" || type === "ha";

/* ---- Heikin-Ashi ---- */
/** The Heikin-Ashi bar of `b` after the Heikin-Ashi bar `prev` (null: the first one). */
export function haBar(b, prev){
  const close = (b.open + b.high + b.low + b.close) / 4;
  const open = prev ? (prev.open + prev.close) / 2 : (b.open + b.close) / 2;
  return { time: b.time, open, high: Math.max(b.high, open, close), low: Math.min(b.low, open, close), close };
}
/** The Heikin-Ashi bars of `bars`, one per bar. */
export function haBars(bars){
  const out = new Array(bars.length);
  for(let i = 0; i < bars.length; i++) out[i] = haBar(bars[i], i ? out[i - 1] : null);
  return out;
}

/* ---- colours ---- */
/** What an up bar is: "open" = it closed at or above its own open (the default), "prev" = at or above
    the previous bar's close (the first bar: its own open). */
export const CANDLE_BASES = Object.freeze([
  { id: "open", label: "Its open", hint: "Up when the bar closed at or above its own open" },
  { id: "prev", label: "The previous close", hint: "Up when the bar closed at or above the bar before it" },
]);
export const barUp = (b, prev, basis = "open") => basis === "prev" && prev ? b.close >= prev.close : b.close >= b.open;
/** The basis a type's colours follow: hollow candles always show the previous close by their colour
    (their body already shows the open). */
export const basisOf = (type, basis) => type === "hollow" ? "prev" : basis === "prev" ? "prev" : "open";
/** Is the bar's direction for `type` up? (drawn bars: Heikin-Ashi's own) */
export const typeUp = (type, b, prev, basis) => barUp(b, prev, basisOf(type, basis));

/** Volume-weighted bodies: the opacity of bar i's body by its volume against the average of the
    last VOL_OP_N bars (itself included): 0.2 without volume, 0.6 at the average, 1 from twice the
    average on. 1 for an instrument without volume (FX, some indices). */
export const VOL_OP_N = 20, VOL_OP_MIN = 0.2;
export function volOpacity(bars, i){
  let s = 0, n = 0;
  for(let k = Math.max(0, i - VOL_OP_N + 1); k <= i; k++){ const v = bars[k].volume; if(v > 0) s += v; n++; }
  if(!(s > 0)) return 1;
  const v = bars[i].volume > 0 ? bars[i].volume : 0;
  return Math.min(1, VOL_OP_MIN + (1 - VOL_OP_MIN) / 2 * (v / (s / n)));
}
/* the translucent colours are made once per colour and 5% step (a 2,500-bar chart asks for 40) */
const faded = new Map();
export function fade(color, op){
  if(!(op < 1)) return color;
  const k = Math.max(1, Math.round(op * 20)), key = color + "|" + k;
  let v = faded.get(key);
  if(v === undefined){ if(faded.size > 800) faded.clear(); v = withAlpha(color, k / 20) ?? color; faded.set(key, v); }
  return v;
}
/** Whether a type's bars carry a colour each under this look (else the series' own options colour
    them, as before item 38): hollow candles and columns always; candles and bars by the previous
    close; candle bodies by volume. */
export function perBar(type, look){
  if(type === "hollow" || type === "columns") return true;
  if(!isOhlc(type)) return false;
  return look?.candleBasis === "prev" || (isCandle(type) && look?.candleVolume === true);
}
/** The colour fields of one bar's point ({} when the series colours it): `b` / `prev` = the bars as
    drawn, `t` = the palette, `op` = its body's opacity (volOpacity; 1 without). */
export function barColors(type, b, prev, t, look, op = 1){
  if(!perBar(type, look)) return {};
  const up = typeUp(type, b, prev, look?.candleBasis), c = up ? t.up : t.down;
  if(type === "columns") return { color: up ? t.histUp : t.histDn };
  if(!isCandle(type)) return { color: c };
  const body = type === "hollow" ? (b.close >= b.open ? "rgba(0, 0, 0, 0)" : c) : up ? t.candleUpBody : t.candleDownBody;
  return { color: fade(body, op), borderColor: c, wickColor: c };
}
/** The colour a last-price label and line have for a chart of `type` whose last drawn bar is `last`
    (after `prev`): the bar's direction, or the line's colour. Always solid. */
export function lastColorOf(type, t, last, prev, look, baseValue = 0){
  if(isOhlc(type) || type === "columns") return !last || typeUp(type, last, prev, look?.candleBasis) ? t.up : t.down;
  if(type === "baseline") return !last || last.close >= baseValue ? t.up : t.down;
  return t.line;
}

/* ---- columns ---- */
/** The auto-scale range of a columns chart: the closes of the bars in view (a histogram's own range
    takes its base, 0, in, which would press a stock at 600 into the top of the pane; the columns
    then start at the pane's bottom edge, as a columns chart's do). `info` = the library's answer,
    whose margins are kept; `range` = the visible logical range. */
export function columnsInfo(info, bars, range){
  if(!bars.length || !range) return info;
  const from = Math.max(0, Math.floor(range.from)), to = Math.min(bars.length - 1, Math.ceil(range.to));
  let lo = Infinity, hi = -Infinity;
  for(let i = from; i <= to; i++){ const c = bars[i].close; if(c < lo) lo = c; if(c > hi) hi = c; }
  return lo <= hi ? { ...info, priceRange: { minValue: lo, maxValue: hi } } : info;
}

/* ---- line with markers ---- */
/** The markers' radius for a bar spacing (px): they stay apart on a dense chart. */
export const markerRadius = spacing => !(spacing > 0) ? 3 : Math.round(Math.min(4, Math.max(1.5, spacing * 0.4)) * 4) / 4;
