/* ---------------- live state ----------------
   Item 10: the user's data lives in one schema-2 document (js/userdata.js), saved to the server's
   data folder and mirrored in localStorage by js/sync.js. This module holds the live values the
   UI works with; main.js fills them from the document at boot (stateFromDoc). A change is saved
   with persist(part...): "view" (symbol, interval, range, type, log/% scale, total return,
   extended hours, sidebar (open, tab, width; item 44), legend folded, item 44's pane heights /
   folds and drawer height), "watchStyle" (item 44: watchlist row density and change style),
   "theme", "ind" (on/off and item 43's hidden; item 36: the instance list), "indLib" (item 36: the
   indicator templates and favourites), "watch", "timezone" (item 43), "prefs" (item 47:
   state.prefs, see prefs.js). Drawings are saved by drawings.js through sync.js directly.
   Nothing here reads storage at import time. */
import { defaultInstances, instancesOf, legacyInstance, newInstance, normInstance, templateInstances, TOGGLE_IDS, LEGACY_IDS } from "./indicator-model.js";
export const DEFAULT_WATCH = ["SPY","QQQ","DIA","IWM","AAPL","MSFT","NVDA","AMZN","GOOGL","META","TSLA","BTC-USD","ETH-USD","GC=F","CL=F","^TNX","EURUSD=X"];
/** Device-local key/value storage (localStorage, cd. prefix): for per-browser conveniences only,
    never for user data (that is the document in sync.js). */
export const store = {
  get(k, d){ try{ const v = localStorage.getItem("cd."+k); return v==null ? d : JSON.parse(v); }catch(e){ return d; } },
  set(k, v){ try{ localStorage.setItem("cd."+k, JSON.stringify(v)); }catch(e){} }
};
/* Item 39 (part 2): one chart's own fields (a chart MODEL's: the page chart's and every layout cell's). `state` reads and
   writes these on the ACTIVE chart's model (chart-instance.js setChartFocus), so everything that follows "the chart"
   (the header, the strip, the side panels, the toolbar, the watchlist's highlighted row, the saved view's code paths)
   follows the active cell without knowing about cells. Every other field of `state` is the page's (theme, watchlist,
   time zone, sidebar, settings): a chart model reads and writes those through to `state`. */
export const CHART_KEYS = Object.freeze(["symbol", "interval", "range", "type", "ind", "indicators", "indHidden", "compares", "compareBase",
  "scaleLog", "scalePct", "scaleIdx", "scaleInvert", "scaleLock", "fredLog", "fredFrom", "totalReturn", "prepost", "legendCollapsed",
  "paneHeights", "paneFolded", "candles", "meta", "loadSeq", "loadedSeq", "shownView"]);
/** A chart's own fields at their defaults (a new object every call). */
export const chartDefaults = () => ({
  symbol:   "BTC-USD",
  interval: "1d",
  range:    "1y",
  type:     "candles",
  // item 36: the fixed toggles only (volume, the event markers, relative strength, the levels); the computed
  // indicators are the instance list below
  ind:      {vol:true, events:true, earnings:true,    // item 16: earnings
             rs:false,           // item 20: the relative-strength pane (symbol / settings.benchmark)
             news:false,         // item 21: N markers at the chart symbol's headlines (off by default)
             levels:false, targets:false},   // item 23
  // item 36: the indicators on the chart, in drawing / stacking order (indicator-model.js instances; the document's
  // indicators entries of a computed kind): {id, kind, params, tone, colors?, width?, style?, tf?, hidden?}
  indicators: defaultInstances(),
  compares: [],        // item 20: compare symbols (up to 4) drawn as percent lines; saved in view.compares
  compareBase: null,   // item 20: {type, scalePct, scaleLog, scaleIdx} before compare mode began (view.compareBase)
  scaleLog: false,
  scalePct: false,
  scaleIdx: false,     // item 38: the price scale indexed to 100 at the first bar in view (view.scaleIdx; at most one of log / % / indexed)
  scaleInvert: false,  // item 38: the price scale upside down (view.scaleInvert)
  scaleLock: false,    // item 38: the price-to-bar ratio is kept while zooming (view.scaleLock; auto and log scales)
  fredLog: false,      // item 25: Log chosen on a FRED series while percent or indexed is the choice for prices (view.fredLog; read it through logOnFred())
  fredFrom: null,      // item 25: {from, to} ({interval, range} each): the user's own interval and range, put back by the next symbol, while
                       // the view is the one chosen for the FRED series on the chart (loader.js; view.fredFrom = from)
  totalReturn: false,  // item 17: total-return bars on D/W/M (one choice for every symbol, saved in view.totalReturn)
  prepost:  false,     // item 19: the EXT toggle (extended hours on intraday intervals; saved in view.prepost). Read it through extOn()
  indHidden: {},       // item 43: indicators shown in the legend but not drawn (the eye), by key (item 36: a toggle's key or an instance id); saved as indicators[].hidden
  legendCollapsed: false, // item 43: the legend's indicator rows folded away (its chevron; saved in view.legendCollapsed)
  paneHeights: { rsi: 118, macd: 118, rs: 118 }, // item 44: each sub-pane's chosen height by pane key (view.paneHeights; item 20: rs)
  paneFolded: {},      // item 44: sub-panes folded to their label, by key (view.paneFolded)
  candles: [], meta: null,
  loadSeq: 0,      // bumped by every loadChart call
  loadedSeq: 0,    // the loadSeq whose bars are in `candles` (item 3: refreshLive merges only when equal)
  shownView: null  // item 45: the view whose bars are in `candles` ({symbol, interval, range, prepost}; loader.js)
});
export const state = {
  indTemplates: [],    // item 36: the user's indicator templates (settings.indTemplates; indicator-model.js normTemplates)
  indFavs: [],         // item 36: kinds pinned at the top of the Indicators dialog (settings.indFavs)
  theme:    "dark",        // item 42: "dark" | "light" | "midnight" | "gold" (theme.js THEMES)
  scheme:   "green-red",   // item 42: up/down colours "green-red" | "blue-orange" | "mono"; saved with the theme
  watch:    [...DEFAULT_WATCH],
  timezone: "exchange", // item 43: display zone of the time axis, crosshair, legend, "as of" and clock: "exchange" | "local" | "utc" (settings.timezone)
  watchOpen: true,     // the sidebar's panel shown (item 44: false leaves only its icon rail; saved in view.sidebarOpen)
  sidebarTab: "watch", // item 44: the sidebar tab last shown (view.sidebarTab; sidebar.js shows the first tab when it is not on the rail)
  sidebarWidth: 272,   // item 44: the panel's width, 220-520 px (view.sidebarWidth; layout-model.js clampSidebarWidth)
  drawerHeight: null,  // item 44: the bottom drawer's chosen height (view.drawerHeight; null = 45% of the chart column)
  density: "comfortable", // item 44: watchlist rows "comfortable" (40 px, two lines) | "compact" (30 px, one line) (settings.density)
  changeStyle: "text", // item 44: the watchlist's change "text" (coloured) | "pill" (tinted pill) (settings.changeStyle)
  prefs: {},           // item 47: the settings with no feature of their own (prefs.js normPrefs: watermark, grid,
                       // candle wicks / borders, thousands separators, start view, right offset, crosshair,
                       // scale margins, polling); {} = every default. Saved with persist("prefs")
};
/** Item 39 part 2: the page's own fields (every key of `state` that is not a chart's), which a chart model reads and
    writes through to `state` (theme, scheme, time zone, look: what a chart's view draws with). */
export const PAGE_KEYS = Object.freeze(Object.keys(state));
/** A chart model: `fields` over the chart defaults, with the page's fields read and written through to `state` (not
    enumerable: a copy of a model is its chart's fields only). */
export function createChartModel(fields = {}){
  const m = { ...chartDefaults(), ...fields };
  for(const k of PAGE_KEYS) if(!(k in fields)) Object.defineProperty(m, k, { enumerable: false, configurable: true, get: () => state[k], set: v => { state[k] = v; } });
  return m;
}
/** The page chart's model (the first layout cell, "main"; the document's view and indicators are its). */
export const pageModel = createChartModel();
let focusOf = null;
/** chart-instance.js: fn() -> the active chart's model (or null: none yet). */
export function setChartFocus(fn){ focusOf = typeof fn === "function" ? fn : null; }
/** The model `state`'s chart fields are now: the active chart's, else the page chart's. */
export function focusModel(){
  const m = focusOf ? focusOf() : null;
  return m && m !== state && typeof m === "object" ? m : pageModel;
}
for(const k of CHART_KEYS) Object.defineProperty(state, k, { enumerable: true, configurable: true,
  get: () => focusModel()[k], set: v => { focusModel()[k] = v; } });
/** Item 45: the view the bars on screen belong to. While a load of another view is out (or after
    one failed, before the view goes back) that is state.shownView, not the state's own view: the
    legend names it and the saved view stays it (userdata.js writeStateToDoc), so a view is saved
    only once its bars are on screen and a symbol that never loaded is never saved. */
export function viewOnScreen(st = state){
  const sv = st.shownView;
  if(sv && st.loadedSeq !== st.loadSeq && typeof sv.symbol === "string" && sv.symbol) return sv;
  return st;
}
/** Item 25: the scale a FRED series is drawn on is logarithmic: percent and indexed are only hidden there (kept for the
    next symbol), so Log has a place of its own beside them; else it is the one choice for every symbol. */
export const logOnFred = (st = state) => !!(st.scalePct || st.scaleIdx ? st.fredLog : st.scaleLog);

let persistHook = null;
/** sync.js installs the function that writes the named parts of `state` into the document (item 39 part 2: the view
    and indicator parts are the page chart's, pageModel). */
export function setPersistHook(fn){ persistHook = fn; }
/* Item 39 part 2: more of the document written with the same parts (js/cells.js: the layout's other cells, in
   view.layout, follow every "view" / "ind" / "layout" save): fn(doc, parts), called by sync.js after the page's own. */
const writers = new Set();
export function addPersistWriter(fn){ if(typeof fn === "function") writers.add(fn); return () => writers.delete(fn); }
export const persistWriters = () => [...writers];
/** Save the named parts of the live state ("view", "theme" (theme and up/down scheme), "ind", "watch", "timezone", "watchStyle", "prefs"). */
export function persist(...parts){ if(persistHook) persistHook(parts); }
/** The chart view and the indicator toggles (what every view change touches). */
export function persistView(){ persist("view", "ind"); }
/** Item 43 fix round 1: indicator `key` on or off, the one way the Indicators menu and the
    legend's ✕ both go. Turned off, it forgets its legend eye (the document keeps
    indicators[].hidden only while an indicator is on), so turned on again it is drawn, whichever
    way it was turned off and with or without a reload in between. The caller saves and redraws. */
export function setIndicatorOn(key, on, m = state){     // item 39: `m` a chart's model (the page's by default)
  // item 36: an instance id (or an old toggle's id, "sma20" ...) adds / removes that instance instead
  if(!TOGGLE_IDS.includes(key) && (LEGACY_IDS.includes(key) || instancesOf(m).some(x => x.id === key))){
    const has = instancesOf(m).some(x => x.id === key);
    if(on && !has){ const n = legacyInstance(key); if(n) setInstances(m, [...instancesOf(m), n]); }
    else if(!on && has) removeInstance(m, key);
    return;
  }
  m.ind = { ...m.ind, [key]: !!on };
  if(!on && m.indHidden && m.indHidden[key]){ const h = { ...m.indHidden }; delete h[key]; m.indHidden = h; }
}
/* ---- item 36: the instance list of a model (the caller saves with persist("ind") and redraws) ---- */
/** Model `m`'s instance list replaced by `list` (a new array; a model with only the old booleans gets a list now). */
export function setInstances(m, list){ m.indicators = list.slice(); return m.indicators; }
/** A new instance of `kind` appended to model `m`'s list (over: params, colours ...); returns it (null: no such kind). */
export function addInstance(m, kind, over = {}){
  const list = instancesOf(m), taken = [...Object.keys(m.paneHeights || {}), ...Object.keys(m.paneFolded || {})];
  const n = newInstance(kind, list, over, taken);
  if(n) setInstances(m, [...list, n]);
  return n;
}
/** Instance `id` of model `m` changed to `next` (the same id; its pane, row and height stay). */
export function replaceInstance(m, id, next){
  const list = instancesOf(m), i = list.findIndex(x => x.id === id);
  if(i < 0 || !next) return null;
  const n = normInstance({ ...next, id });
  if(!n) return null;
  const out = list.slice(); out[i] = n;
  setInstances(m, out);
  return n;
}
/** Instance `id` off model `m`'s chart: its legend eye, pane height and fold are forgotten with it. */
export function removeInstance(m, id){
  const list = instancesOf(m);
  if(!list.some(x => x.id === id)) return false;
  setInstances(m, list.filter(x => x.id !== id));
  forgetKey(m, id);
  return true;
}
/** What model `m` keeps by pane / row key `id` (eye, height, fold), dropped (the old ids keep their default height). */
function forgetKey(m, id){
  if(m.indHidden && m.indHidden[id]){ const h = { ...m.indHidden }; delete h[id]; m.indHidden = h; }
  if(m.paneFolded && m.paneFolded[id]){ const f = { ...m.paneFolded }; delete f[id]; m.paneFolded = f; }
  if(m.paneHeights && id in m.paneHeights && !LEGACY_IDS.includes(id)){ const p = { ...m.paneHeights }; delete p[id]; m.paneHeights = p; }
}
/** Template `t` applied to model `m`: its instances replace the list (the removed ones' eyes, heights and folds
    forgotten) and the volume toggle takes its choice. */
export function applyTemplate(m, t){
  const old = instancesOf(m);
  for(const x of old) forgetKey(m, x.id);
  const taken = [...old.map(x => x.id), ...Object.keys(m.paneHeights || {}), ...Object.keys(m.paneFolded || {})];
  setInstances(m, templateInstances(t, taken));
  m.ind = { ...m.ind, vol: t.vol !== false };
  return m.indicators;
}

/* ---------------- intervals & ranges ---------------- */
export const INTERVALS = [["1m","1m"],["5m","5m"],["15m","15m"],["30m","30m"],["1h","60m"],["D","1d"],["W","1wk"],["M","1mo"]];
/** Item 43: the intervals the top bar's segmented control shows; the others sit behind its "…"
    overflow menu (which shows the chosen one in its place when it is one of them). */
export const IV_MAIN = ["5m", "15m", "60m", "1d", "1wk", "1mo"];
export const IV_DEFAULT_RANGE = {"1m":"1d","5m":"5d","15m":"5d","30m":"1mo","60m":"3mo","1d":"1y","1wk":"5y","1mo":"10y"};
/** [label, range, its own interval]. Item 18: a range is the VISIBLE WINDOW (history-model.js); its interval is
    chosen only when the one on screen cannot show it (history-model.js rangeInterval: 1D on D, 1Y on 5m). */
export const RANGES = [["1D","1d","1m"],["5D","5d","5m"],["1M","1mo","30m"],["3M","3mo","1d"],["6M","6mo","1d"],
                ["YTD","ytd","1d"],["1Y","1y","1d"],["2Y","2y","1d"],["3Y","3y","1d"],["5Y","5y","1wk"],["10Y","10y","1mo"],
                ["Max","max","1wk"]];    // item 18 fix round 2: W (Yahoo's M bars start in 1985 at the earliest)
export const DAILY_INTERVALS = ["1d","1wk","1mo"];
export const isIntraday = (m = state) => !DAILY_INTERVALS.includes(m.interval);       // item 39: `m` a chart's model
/** Item 19: extended hours apply to the view on screen: the EXT toggle is on and the interval is
    intraday (D/W/M keep the saved choice for the next intraday view). Every chart request (load,
    live tick, prefetch, cache key) and the poll cadence use this, never state.prepost alone. */
export const extOn = (interval = undefined, m = state) => !!m.prepost && !DAILY_INTERVALS.includes(interval ?? m.interval);   // item 39: `m` a chart's model
export const ivLabel = iv => (INTERVALS.find(x=>x[1]===iv)||[iv])[0];
