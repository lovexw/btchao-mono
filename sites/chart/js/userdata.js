/* ---------------- user data, schema 2 (item 10), pure: no DOM, no fetch ----------------
   The one document the server keeps in <data folder>/userdata.json (plan 4.3), a copy of which
   every browser keeps in localStorage ("cd.userdata"). Shape (every section always present after
   normalizeDoc; unknown top-level sections from a later version are kept untouched):
     schema 2, updatedAt (ISO, set by the browser on every change)
     settings    {theme, scheme, timezone, upColor, downColor, polling, sound, defaultInterval,
                  defaultRange, privacy, benchmark, ...}  (defaults merged in; item 47's keys, held
                  in state.prefs: watermark, grid, candleWicks, candleBorders, thousands, openWith,
                  rightOffset, crosshair, scaleTop, scaleBottom, plus polling / defaultInterval /
                  defaultRange, see prefs.js)
                  Item 42: theme "dark" | "light" | "midnight" | "gold", or null = never chosen
                  (a first run: the operating system's light/dark preference is taken and saved);
                  scheme "green-red" | "blue-orange" | "mono" (up/down colours).
     view        {symbol, interval, range, type, scaleLog, scalePct, scaleIdx, scaleInvert, scaleLock
                  (item 38: at most one of log / % / indexed; chart-types.js TYPE_IDS), totalReturn, prepost,
                  sidebarOpen, sidebarTab, sidebarWidth, paneHeights, legendCollapsed (item 43),
                  paneFolded, drawerHeight (item 44), compares, compareBase (item 20)}
                  Item 25: or a FRED series "FRED:DGS10" (parseFred; never a compare). fredFrom = the user's own
                  {interval, range} while the saved ones were chosen for that series (else null); fredLog = Log chosen
                  on one while percent or indexed is the choice for prices.
                  Item 20: symbol may be a ratio "AAPL/SPY" (parseRatio); compares = up to 4 chart
                  symbols drawn as percent lines over the main one; compareBase = {type, scalePct,
                  scaleLog, scaleIdx} before compare mode began (null without compares).
                  Item 44: sidebarTab = a tab id (sidebar.js; one not on the rail shows the first tab),
                  sidebarWidth 220-520, paneHeights {paneKey: px} (each at least 60), paneFolded
                  {paneKey: true}, drawerHeight px or null (45% of the chart column).
                  Item 44: settings.density "comfortable" | "compact" (watchlist rows),
                  settings.changeStyle "text" | "pill" (the watchlist's change).
     indicators  [{id, kind, params, color, visible, hidden?}]   (the fixed toggles, ids = state.ind keys: vol,
                  events, earnings, rs, news, levels, targets; item 43: `hidden: true` while an indicator is on
                  but its legend eye hides it; item 16: "earnings", on by default, also in a document written
                  before it existed). Item 36: then the indicator INSTANCES, in drawing order:
                  [{id, kind, params, tone, colors?, width?, style?, tf?, hidden?, visible: true}]
                  (indicator-model.js; the old toggles sma20 ... macd became the instances of those ids)
                  Item 36: settings.indTemplates [{id, name, vol, items}], settings.indFavs [kind]
                  Item 43: settings.timezone "exchange" | "local" | "utc" (the display zone).
     watchlists  [{id, name, sections:[{id, name, symbols, collapsed}], sort, flags, column}]
     activeWatchlist "w1"
     drawings    {SYM: [drawing]}         (item 5's per-symbol shape, lifted as is)
     portfolio   {accounts:[{id,name}], transactions:[{id,date,symbol,type,qty,price,fees,account,
                  note}], importMappings:[]}          (item 28; CSV mappings for its import step)
     alerts [], alertLog []               (item 30: rules, and the last 200 firings)
     notes {SYM: [{id, ts, text, price, pin?}]}, theses {SYM: {text, target, exit, updatedAt}}
                                          (item 34: notes-model.js; one merge unit per entry, per thesis)
     layouts []                           (item 39)
   Legacy (before item 10): one localStorage key per value (cd.symbol, cd.watch, cd.drawings, ...);
   migrateLocal() turns them into a schema-2 document.

   Sync model (js/sync.js uses these): a browser remembers the server version it last agreed with
   as per-unit content hashes (unitsOf). A unit is a top-level section, or one key of a map section
   (each setting, each symbol's drawings / thesis, each alert, each journal entry). reconcile() is a three-way merge on
   those units: a unit only one side changed is taken from that side; a unit both changed
   differently is a conflict, and this browser's version wins (the server's is kept as a backup by
   the caller). A browser copy that never agreed with any server version (old per-key data, or
   data made while the server was down) cannot be merged: the server's copy wins and the browser's
   is kept as a backup file, unless it is identical or just the defaults. */
import { migrateDrawings, drawSeqOf } from "./drawing-store.js";
import { DEFAULT_WATCH, INTERVALS, IV_DEFAULT_RANGE, DAILY_INTERVALS, viewOnScreen } from "./state.js";
import { normTheme, normScheme, DEFAULT_SCHEME } from "./theme.js";
import { normTz } from "./timezone.js";
import { clampSidebarWidth, cleanPaneHeight } from "./layout-model.js";
import { normDensity, normChangeStyle } from "./watch-model.js";
import { normPrefs, PREF_KEYS } from "./prefs.js";
import { defaultInstances, docEntry, fromDocEntry, isInstanceEntry, instancesOf, normTemplates, normFavs, legacyInstance,
         LEGACY_IDS, DEFAULT_IDS } from "./indicator-model.js";   // item 36
import { STRIP_DEFAULT } from "./markets-model.js";      // item 22
import { cleanAlertList, cleanAlertLog, alertOrder, logKey, logOrder, alertParts, joinState, joinRule } from "./alerts-model.js";   // item 30
import { cleanNotes, cleanTheses, noteOrder } from "./notes-model.js";   // item 34
import { TYPE_IDS } from "./chart-types.js";             // item 38
import { cleanLayoutState, cleanSavedLayouts, cleanCellSpec, layoutOrder, CELL_VIEW_KEYS } from "./cells-model.js";   // item 39 part 2
import { GUEST_WATCH } from "./welcome-model.js";       // item 52 fix round 1: the guest edition's defaults

export const SCHEMA = 2;
export const NONE_ETAG = "none";                      // the server's ETag when there is no file
export const MAX_DOC_BYTES = 5 * 1024 * 1024;         // the server refuses larger PUTs (413)
export const LS_DOC = "cd.userdata";                  // localStorage: the document
export const LS_SYNC = "cd.sync";                     // localStorage: {etag, units, hash, tab, docHash}
export const LS_PEER = "cd.userdataPeer";             // another tab's copy kept while the server was down
/** Device-local localStorage keys: never user data, never migrated or removed. */
export const DEVICE_KEYS = [LS_DOC, LS_SYNC, LS_PEER, "cd.carryDone", "cd.carriedTo127", "cd.alertSeen", "cd.calendar", "cd.noteDrafts", "cd.drawTools"];   // alertSeen: item 30; calendar: item 33; noteDrafts: item 34; drawTools: item 37 (each rail group's last tool)
/** The per-key storage of builds before item 10 (cd.<name>). Only these are ever treated as legacy:
    a device-local cd.* key added by a later item is left alone. */
export const LEGACY_DATA_KEYS = ["symbol", "interval", "range", "type", "ind", "theme", "watch",
                                 "scaleLog", "scalePct", "watchOpen", "drawings"];
export const LEGACY_AUX_KEYS = ["drawingsV1", "carryConflicts", "proxyIdx"];

export const SYMBOL_RE = /^[A-Za-z0-9^.=&\-]{1,20}$/;      // the server's /api symbol rule
/** Item 20: a ratio chart symbol "AAPL/SPY" (numerator / denominator, two different symbols of the
    server's rule; spaces around the slash allowed when typed): {num, den, symbol: "AAPL/SPY"} in
    upper case, or null. A ratio is never sent to the server as one symbol: api.js asks for its two
    legs and divides them (compare-model.js ratioAnswer). */
export function parseRatio(s){
  if(typeof s !== "string" || s.indexOf("/") < 0) return null;
  const parts = s.split("/");
  if(parts.length !== 2) return null;
  const num = parts[0].trim().toUpperCase(), den = parts[1].trim().toUpperCase();
  if(!SYMBOL_RE.test(num) || !SYMBOL_RE.test(den) || num === den) return null;
  return { num, den, symbol: num + "/" + den };
}
export const isRatio = s => !!parseRatio(s);
/** Item 25: a FRED series on the chart, "FRED:DGS10" (typed in any case, spaces around the colon allowed; the id by
    the server's own rule for /api/fred): {id, symbol: "FRED:DGS10"} in upper case, or null. Like a ratio it is a chart
    symbol and never one for the server's quote routes: api.js asks /api/fred and makes the bars (fred-model.js). */
export function parseFred(s){
  const m = typeof s === "string" ? /^\s*FRED\s*:\s*([A-Za-z0-9_]{1,40})\s*$/i.exec(s) : null;
  return m ? { id: m[1].toUpperCase(), symbol: "FRED:" + m[1].toUpperCase() } : null;
}
export const isFred = s => !!parseFred(s);
/** Item 25: a chart symbol without a quote, a summary, news, options, alerts or a watchlist row of its own. */
export const isQuoteless = s => isRatio(s) || isFred(s);
/** Items 20 and 25: a symbol the chart can show: one the server takes, a ratio of two, a FRED series (view.symbol). */
export const isChartSymbol = s => typeof s === "string" && (SYMBOL_RE.test(s) || isQuoteless(s));
/** Item 25: a chart symbol as the app writes it ("AAPL/SPY", "FRED:DGS10"; anything else as it is). */
export const chartSymbol = s => parseRatio(s)?.symbol ?? parseFred(s)?.symbol ?? s;
/** Item 20: at most this many compare symbols (view.compares). */
export const MAX_COMPARES = 4;
/** Item 20: view.compares cleaned: chart symbols (ratios too), upper case, no repeats, at most
    MAX_COMPARES. */
export function cleanCompares(arr){
  const out = [];
  for(const s of Array.isArray(arr) ? arr : []){
    if(typeof s !== "string") continue;
    const r = parseRatio(s), v = r ? r.symbol : s.trim().toUpperCase();
    if(isChartSymbol(v) && !isFred(v) && !out.includes(v)) out.push(v);
    if(out.length >= MAX_COMPARES) break;
  }
  return out;
}
/** Item 20: view.compareBase, the chart type and scale mode in force before compare mode began
    (put back when the last compare goes), or null. */
export function cleanCompareBase(b){
  if(!isObj(b)) return null;
  const scaleLog = b.scaleLog === true;
  const scalePct = b.scalePct === true && !scaleLog;
  return { type: CHART_TYPES.includes(b.type) ? b.type : "candles", scalePct, scaleLog, scaleIdx: b.scaleIdx === true && !scaleLog && !scalePct };
}
/** Item 25: view.fredFrom, the interval and range to come back to from the FRED series `symbol`, or null. */
export function cleanFredFrom(x, symbol){
  if(!isObj(x) || !isFred(symbol) || !VIEW_INTERVALS.includes(x.interval) || !VIEW_RANGES.includes(x.range)) return null;
  return { interval: x.interval, range: x.range };
}
export const CHART_TYPES = TYPE_IDS;                  // item 38: chart-types.js
const VIEW_INTERVALS = INTERVALS.map(x => x[1]);
const VIEW_RANGES = ["1d", "5d", "1mo", "3mo", "6mo", "ytd", "1y", "2y", "3y", "5y", "10y", "max"];   // item 18: 3Y

/* [id, kind, params, color, on by default] for the fixed indicator toggles (chart.js IND_DEFS). Item 36: the computed
   indicators (SMA, EMA, Bollinger, VWAP, RSI, MACD; the document's old toggles "sma20" ... "macd") are instances now
   (indicator-model.js: an entry {id, kind, params, tone, colors?, width?, style?, tf?, hidden?, visible: true} each,
   in drawing order after the toggles); an old toggle's entry that was off is dropped, one that was on is the
   instance of its id (migrated by normIndicators, idempotent). */
export const IND_SPEC = [
  ["vol", "volume", {}, null, true],
  ["events", "events", {}, null, true],
  ["earnings", "earnings", {}, null, true],          // item 16: the earnings markers
  ["rs", "rs", { n: 50 }, null, false],              // item 20: the relative-strength pane (vs settings.benchmark)
  ["news", "news", {}, null, false],                 // item 21: N markers at the chart symbol's headlines (off)
  ["levels", "levels", {}, null, false],             // item 23: Trading Central's support / resistance / stop loss (off)
  ["targets", "targets", {}, null, false],           // item 23: the analysts' low / mean / high price targets (off)
];
/* Toggles added after documents existed that are on by default there too: a document without the
   entry was written before the toggle existed (normIndicators adds every entry it lacks), so it
   gets the default the user would have had (item 16: earnings markers). Every other missing
   entry is added off, as before. */
const ON_WHEN_ADDED = new Set(["earnings"]);
const IND_IDS = IND_SPEC.map(x => x[0]);

const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);
const PANE_DEFAULT_KEYS = ["rsi", "macd", "rs"];       // item 44 / 20: the panes whose height every document has
const clone = v => v === undefined ? undefined : JSON.parse(JSON.stringify(v));
/* types of the known sections (the server checks the same, server/storage.py SECTION_TYPES) */
const SECTION_TYPES = { settings: "object", view: "object", indicators: "array", watchlists: "array",
  drawings: "object", portfolio: "object", alerts: "array", alertLog: "array", notes: "object",
  theses: "object", layouts: "array" };
const STRIPPED = new Set(["keys", "backup"]);        // never stored in userdata.json
/* Security pass: names that reach an object's prototype instead of a property of its own. A crafted
   backup file must not get one in as a section name or as a key the merge writes through (setUnit). */
const UNSAFE_NAMES = new Set(["__proto__", "constructor", "prototype"]);
/** May `k` be kept as an unknown top-level section? Not a prototype name, and no line break (the
    separator of the merge's unit ids: such a name would be read as "section, key"). */
const safeSectionName = k => typeof k === "string" && !UNSAFE_NAMES.has(k) && !/[\r\n]/.test(k);

/** The defaults. Item 52 fix round 1: `guest` (the guest edition, /api/health's edition) starts its
    one list with the generic seed list (welcome-model.js GUEST_WATCH) instead of DEFAULT_WATCH, whose
    futures, FX and rates are the owner's own: Settings > Data & backup > Reset gives a guest the same
    list as a fresh guest start (welcome.js prepareWelcome). Everything else is the same. */
export function defaultDoc({ guest = false } = {}){
  return {
    schema: SCHEMA,
    updatedAt: null,
    settings: { theme: null, scheme: DEFAULT_SCHEME, timezone: "exchange", upColor: null, downColor: null, polling: "auto",
                sound: true, defaultInterval: "1d", defaultRange: "1y", privacy: false, benchmark: "SPY",
                density: "comfortable", changeStyle: "text",
                // item 47 (prefs.js PREF_DEFAULTS; polling, defaultInterval and defaultRange above are item 10's)
                watermark: "symbol-interval", grid: "both", candleWicks: true, candleBorders: true, thousands: true,
                openWith: "last", rightOffset: 4, crosshair: "normal", scaleTop: 20, scaleBottom: 10,
                // item 14 (prefs.js; benchmark above is item 10's): the Performance tab's risk-free source and window
                riskFree: "irx", riskWindow: "1y",
                // item 15 (prefs.js): the Financials tab's Quarterly / Annual choice
                finPeriod: "quarterly",
                // item 21 (prefs.js): the News tab's view and its thumbnails (off: no third-party image)
                newsScope: "symbol", newsThumbs: false,
                // item 22 (prefs.js): the market strip (on, its symbols) and the Markets tab's list
                stripOn: true, stripSymbols: [...STRIP_DEFAULT], moversList: "day_gainers",
                // item 28 (prefs.js; privacy above is item 10's): positions on the chart, the
                // Portfolio tab's allocation view, sort and account filter
                pfOnChart: true, pfAlloc: "position", pfSort: "value:desc", pfAccount: "all",
                // item 30 (prefs.js; sound above is item 10's): the alert beep's volume, desktop
                // notifications, the flashing tab title
                alertVolume: 60, alertNotify: true, alertFlash: true,
                // item 52 (prefs.js): also send a firing to the Telegram chat of Settings > Keys & connections
                alertTelegram: false,
                // item 33 (prefs.js): the Calendar tab's symbols and events
                calScope: "all", calEarnings: true, calDividends: true,
                // item 34 (prefs.js): the Notes tab's view
                notesScope: "symbol",
                // item 35 (prefs.js): the position calculator's account size, risk per trade, ATR multiple
                sizeFrom: "all", sizeAccount: null, sizeRiskMode: "pct", sizeRiskPct: 1, sizeRiskUsd: null, sizeAtrMult: 2,
                // item 38 (prefs.js): the candles' colours, the bar countdown, the optional price lines
                candleBasis: "open", candleVolume: false, countdown: true,
                linePrev: false, lineDay: false, linePre: false, lineYear: false, lineBidAsk: false,
                // item 40 (prefs.js): single-letter shortcuts
                letterKeys: true,
                // item 24 (prefs.js): the options' implied move on the chart
                optMove: false, macroRange: "5y",
                // item 26 (prefs.js): crypto pairs Coinbase lists move with its public trade feed
                cryptoStream: true,
                // item 37 (prefs.js): the drawing magnet, stay in drawing mode
                drawMagnet: false, drawStay: false },
    view: { symbol: "BTC-USD", interval: "1d", range: "1y", type: "candles", scaleLog: false, scalePct: false,
            scaleIdx: false, scaleInvert: false, scaleLock: false,          // item 38
            fredFrom: null, fredLog: false,                                  // item 25
            totalReturn: false, prepost: false, sidebarOpen: true, sidebarTab: "watch", sidebarWidth: 272,
            paneHeights: { rsi: 118, macd: 118, rs: 118 }, legendCollapsed: false, paneFolded: {}, drawerHeight: null,
            compares: [], compareBase: null },                   // item 20: compare symbols, the mode before them
    indicators: [...IND_SPEC.map(([id, kind, params, color, on]) => ({ id, kind, params: { ...params }, color, visible: on })),
                 ...defaultInstances().map(docEntry)],          // item 36: SMA 20 and SMA 50, as before
    watchlists: [{ id: "w1", name: "Main", sections: [{ id: "s1", name: "", symbols: [...(guest ? GUEST_WATCH : DEFAULT_WATCH)], collapsed: false }],
                   sort: null, flags: {}, column: null }],
    activeWatchlist: "w1",
    drawings: {},
    portfolio: { accounts: [], transactions: [], importMappings: [] },
    alerts: [],
    alertLog: [],
    notes: {},
    theses: {},
    layouts: [],
  };
}

const cleanSymbols = arr => {
  const out = [];
  for(const s of Array.isArray(arr) ? arr : []){
    const v = typeof s === "string" ? s.trim() : "";
    if(SYMBOL_RE.test(v) && !out.includes(v)) out.push(v);
  }
  return out;
};

/* Item 36: the toggles first (as stored, every one the app has), then the instances in their order (an old toggle
   that was on is the instance of its id, one that was off is gone), then the entries of kinds this version does not
   know (kept untouched for the version that wrote them). Idempotent. */
function normIndicators(arr){
  const toggles = [], insts = [], other = [], seen = new Set();
  for(const x of arr){
    if(!isObj(x) || typeof x.id !== "string" || !x.id || seen.has(x.id)) continue;
    seen.add(x.id);
    if(IND_IDS.includes(x.id)){ toggles.push({ ...clone(x), visible: !!x.visible }); continue; }
    if(isInstanceEntry(x)){ const n = fromDocEntry(x); if(n) insts.push(docEntry(n)); continue; }
    if(LEGACY_IDS.includes(x.id)) continue;                 // an old toggle whose kind is unreadable: nothing to keep
    other.push({ ...clone(x), visible: !!x.visible });
  }
  for(const [id, kind, params, color] of IND_SPEC){        // every toggle the app has today
    if(!seen.has(id)) toggles.push({ id, kind, params: { ...params }, color, visible: ON_WHEN_ADDED.has(id) });
  }
  toggles.sort((a, b) => IND_IDS.indexOf(a.id) - IND_IDS.indexOf(b.id));
  return [...toggles, ...insts, ...other];
}

function normWatchlists(arr){
  const out = [], ids = new Set();
  for(const w of arr){
    if(!isObj(w)) continue;
    let id = typeof w.id === "string" && w.id && !ids.has(w.id) ? w.id : null;
    for(let n = 1; !id; n++) if(!ids.has("w" + n)) id = "w" + n;
    ids.add(id);
    const secIds = new Set();
    const sections = (Array.isArray(w.sections) ? w.sections : []).filter(isObj).map(s => {
      let sid = typeof s.id === "string" && s.id && !secIds.has(s.id) ? s.id : null;
      for(let n = 1; !sid; n++) if(!secIds.has("s" + n)) sid = "s" + n;
      secIds.add(sid);
      return { ...clone(s), id: sid, name: typeof s.name === "string" ? s.name : "", symbols: cleanSymbols(s.symbols),
               collapsed: !!s.collapsed };
    });
    out.push({ ...clone(w), id, name: typeof w.name === "string" && w.name ? w.name : "Main",
               sections: sections.length ? sections : [{ id: "s1", name: "", symbols: [], collapsed: false }],
               sort: w.sort === undefined ? null : clone(w.sort), flags: isObj(w.flags) ? clone(w.flags) : {},
               column: w.column === undefined ? null : clone(w.column) });
  }
  return out;
}

/** A complete schema-2 document from anything (a stored copy, the server's, an imported file):
    every section present with the right type, defaults filled in, item 5's drawings migration
    applied, unknown top-level sections kept, `keys` / `backup` dropped. Idempotent. */
export function normalizeDoc(raw){
  const src = isObj(raw) ? raw : {};
  const d = defaultDoc();
  for(const [k, v] of Object.entries(src)) if(!(k in d) && !STRIPPED.has(k) && safeSectionName(k)) d[k] = clone(v);
  d.updatedAt = typeof src.updatedAt === "string" ? src.updatedAt : null;
  if(isObj(src.settings)){
    d.settings = { ...d.settings, ...clone(src.settings) };
    // item 38: the watermark is on by default. A document from before it (none of its settings) holds item
    // 47's default, "off", which nobody had to choose: it takes the new one
    if(!("countdown" in src.settings) && src.settings.watermark === "off") d.settings.watermark = defaultDoc().settings.watermark;
  }
  if(isObj(src.view)){
    d.view = { ...d.view, ...clone(src.view) };
    d.view.paneHeights = { ...defaultDoc().view.paneHeights, ...(isObj(src.view.paneHeights) ? clone(src.view.paneHeights) : {}) };
    if(!isObj(d.view.paneFolded)) d.view.paneFolded = {};          // item 44
    // item 39 part 2: the layout on screen (cells-model.js; absent: one chart, as before layouts)
    if("layout" in src.view){ if(isObj(src.view.layout)) d.view.layout = cleanLayoutState(src.view.layout); else delete d.view.layout; }
  }
  if(Array.isArray(src.indicators)) d.indicators = normIndicators(src.indicators);
  if(Array.isArray(src.watchlists)){ const wl = normWatchlists(src.watchlists); if(wl.length) d.watchlists = wl; }
  d.activeWatchlist = typeof src.activeWatchlist === "string" && d.watchlists.some(w => w.id === src.activeWatchlist)
    ? src.activeWatchlist : d.watchlists[0].id;
  if(isObj(src.drawings)) d.drawings = migrateDrawings(clone(src.drawings)).store;
  if("drawSeq" in d && !drawSeqOf(d)) delete d.drawSeq;   // item 37 fix round 2: the highest drawing id given out (a whole number)
  if(isObj(src.portfolio)){
    const p = { ...d.portfolio, ...clone(src.portfolio) };
    for(const k of ["accounts", "transactions", "importMappings"]) if(!Array.isArray(p[k])) p[k] = [];
    d.portfolio = p;
  }
  // item 30: each alert has a unique id and the list a canonical order (one merge unit per alert)
  if(Array.isArray(src.alerts)) d.alerts = cleanAlertList(clone(src.alerts));
  if(Array.isArray(src.alertLog)) d.alertLog = cleanAlertLog(clone(src.alertLog));
  if(Array.isArray(src.layouts)) d.layouts = cleanSavedLayouts(src.layouts);   // item 39 part 2: each clean, in the menu's order
  // item 34: each journal entry has an id of its own in a canonical order (one merge unit per entry)
  if(isObj(src.notes)) d.notes = cleanNotes(src.notes);
  if(isObj(src.theses)) d.theses = cleanTheses(src.theses);
  return d;
}

/* ---------- the app's live state <-> the document ---------- */

export const activeList = doc => doc.watchlists.find(w => w.id === doc.activeWatchlist) || doc.watchlists[0];
/** The list's symbols in display order (sections in order), without repeats. */
export function flatSymbols(list){
  const out = [];
  for(const s of list?.sections || []) for(const x of s.symbols) if(!out.includes(x)) out.push(x);
  return out;
}
/** Make the list hold exactly `symbols`: removed ones leave their section, new ones join the last
    section. A list with one section simply takes the given order. Mutates `list`. */
export function setFlatSymbols(list, symbols){
  const want = cleanSymbols(symbols);
  if(list.sections.length === 1){ list.sections[0].symbols = want; return list; }
  const keep = new Set(want);
  for(const s of list.sections) s.symbols = s.symbols.filter(x => keep.has(x));
  const have = new Set(flatSymbols(list));
  list.sections[list.sections.length - 1].symbols.push(...want.filter(x => !have.has(x)));
  return list;
}

/** The fields js/state.js holds, read from a document (values the current UI cannot show fall back
    to its defaults; the document itself keeps them). Item 42: a theme never chosen (null, the
    first run) is `prefers` (the operating system's "light" | "dark"; main.js then saves it, so the
    user's choice wins from then on); an unknown one is "dark". */
export function stateFromDoc(doc, { prefers = "dark" } = {}){
  const v = doc.view || {}, s = doc.settings || {};
  const interval = VIEW_INTERVALS.includes(v.interval) ? v.interval : "1d";
  const ind = {};
  for(const id of IND_IDS) ind[id] = false;
  for(const x of doc.indicators || []) if(x && IND_IDS.includes(x.id)) ind[x.id] = !!x.visible;
  const scaleLog = !!v.scaleLog;
  // item 43: an indicator on but hidden by its legend eye (indicators[].hidden; item 36's instance
  // list keeps the field as the instance's visibility)
  const indHidden = {};
  for(const x of doc.indicators || []) if(x && IND_IDS.includes(x.id) && x.hidden === true && x.visible) indHidden[x.id] = true;
  // item 36: the instances in their order (the eye is the instance's `hidden`, kept in indHidden by its id as well)
  const indicators = [];
  for(const x of doc.indicators || []){
    const n = fromDocEntry(x);
    if(n && !indicators.some(y => y.id === n.id)){
      if(n.hidden) indHidden[n.id] = true;
      delete n.hidden;                    // the live eye is indHidden (legend.js toggles it there)
      indicators.push(n);
    }
  }
  // item 44: the sub-panes' chosen heights (each at least 60 px) and folds, by pane key; keys of
  // panes this version does not have are kept (item 36's panes)
  const paneHeights = {};
  for(const [k, h] of Object.entries(isObj(v.paneHeights) ? v.paneHeights : {})) paneHeights[k] = cleanPaneHeight(h);
  for(const k of PANE_DEFAULT_KEYS) if(!(k in paneHeights)) paneHeights[k] = cleanPaneHeight(null);
  // item 20: the compare symbols and the mode they replaced (a base only while there are compares)
  const compares = cleanCompares(v.compares);
  const paneFolded = {};
  for(const [k, f] of Object.entries(isObj(v.paneFolded) ? v.paneFolded : {})) if(f === true) paneFolded[k] = true;
  const range = VIEW_RANGES.includes(v.range) ? v.range : (IV_DEFAULT_RANGE[interval] || "1y");
  const fredFrom = cleanFredFrom(v.fredFrom, v.symbol);
  return {
    // item 20: a ratio ("AAPL/SPY") is a chart symbol too; item 25: so is a FRED series
    symbol: isChartSymbol(v.symbol) ? chartSymbol(v.symbol) : "BTC-USD",
    fredFrom: fredFrom && { from: fredFrom, to: { interval, range } }, fredLog: v.fredLog === true,
    compares, compareBase: compares.length ? cleanCompareBase(v.compareBase) : null,
    interval, range,
    type: CHART_TYPES.includes(v.type) ? v.type : "candles",
    scaleLog, scalePct: !!v.scalePct && !scaleLog,
    scaleIdx: v.scaleIdx === true && !v.scalePct && !scaleLog, scaleInvert: v.scaleInvert === true, scaleLock: v.scaleLock === true,   // item 38
    totalReturn: v.totalReturn === true,
    prepost: v.prepost === true,          // item 19: the EXT toggle (extended hours, intraday only)
    watchOpen: v.sidebarOpen !== false,
    sidebarTab: typeof v.sidebarTab === "string" && v.sidebarTab ? v.sidebarTab : "watch",   // item 44
    sidebarWidth: clampSidebarWidth(v.sidebarWidth),
    paneHeights, paneFolded,
    drawerHeight: typeof v.drawerHeight === "number" && Number.isFinite(v.drawerHeight) && v.drawerHeight > 0 ? Math.round(v.drawerHeight) : null,
    density: normDensity(s.density), changeStyle: normChangeStyle(s.changeStyle),
    theme: s.theme == null ? normTheme(prefers) : normTheme(s.theme),
    scheme: normScheme(s.scheme),
    timezone: normTz(s.timezone),          // item 43: "exchange" | "local" | "utc"
    legendCollapsed: v.legendCollapsed === true,
    ind, indHidden, indicators,
    indTemplates: normTemplates(s.indTemplates), indFavs: normFavs(s.indFavs),     // item 36
    watch: flatSymbols(activeList(doc)),
    prefs: normPrefs(s),                   // item 47: watermark, grid, candles, number format, start view, ...
  };
}

/** Write the named parts of the live state into the document (mutates it).
    parts: "view" (symbol, interval, range, type, scales, sidebar, legend folded; item 44: sidebar
    tab and width, pane heights and folds, drawer height), "theme" (theme + scheme), "ind" (on/off;
    item 43: `hidden` only while an indicator is on and hidden, else no field), "watch",
    "timezone" (item 43), "watchStyle" (item 44: row density, change style), "prefs" (item 47:
    every prefs.js key). */
/** Item 45: the symbol, interval, range and EXT flag view.* saves: the view whose bars are on
    screen (state.js viewOnScreen). While another view is loading, or after it failed, that is the
    previous one, so a symbol (interval, ...) is saved once it has loaded and never when it did not.
    The EXT flag: an intraday view on screen saves its own; a D/W/M view on screen keeps the toggle
    the state holds (it is a choice for the next intraday view).
    Fix round 1: with nothing on screen (no bars ever, st.shownView null) while a load is out or
    after it failed (loadedSeq !== loadSeq: the first load, or every one since), `prev` (the
    document's view, i.e. what was saved last) stays: a symbol picked from the full-pane message
    during an outage is saved only once it loads, so the last good view reopens. Pure. */
export function savedView(st, prev = null){
  const sv = viewOnScreen(st);
  if(sv === st && !st.shownView && st.loadedSeq !== st.loadSeq && prev && typeof prev.symbol === "string"
     && isChartSymbol(prev.symbol) && typeof prev.interval === "string" && typeof prev.range === "string")
    return { symbol: prev.symbol, interval: prev.interval, range: prev.range, prepost: prev.prepost === true, ...withFrom(cleanFredFrom(prev.fredFrom, prev.symbol)) };
  if(sv === st || !isChartSymbol(String(sv.symbol)))
    return { symbol: st.symbol, interval: st.interval, range: st.range, prepost: !!st.prepost, ...withFrom(fredFromOf(st)) };
  const intraday = !DAILY_INTERVALS.includes(sv.interval);
  return { symbol: sv.symbol, interval: sv.interval, range: sv.range, prepost: intraday ? !!sv.prepost : !!st.prepost, ...withFrom(fredFromOf(sv)) };
}
/** Item 25: the interval and range to come back to from the view `v` (the live state, or the view on screen): its own,
    while it is the one chosen for its FRED series; null otherwise. */
const fredFromOf = v => v.fredFrom && v.fredFrom.to?.interval === v.interval && v.fredFrom.to.range === v.range ? cleanFredFrom(v.fredFrom.from, v.symbol) : null;
const withFrom = fredFrom => fredFrom ? { fredFrom } : null;
export function writeStateToDoc(doc, st, parts){
  for(const part of parts){
    if(part === "view"){
      const sv = savedView(st, doc.view);
      const v = { ...doc.view, symbol: sv.symbol, interval: sv.interval, range: sv.range, type: st.type,
                  scaleLog: !!st.scaleLog, scalePct: !!st.scalePct, totalReturn: !!st.totalReturn,
                  scaleIdx: !!st.scaleIdx, scaleInvert: !!st.scaleInvert, scaleLock: !!st.scaleLock,          // item 38
                  prepost: sv.prepost, sidebarOpen: st.watchOpen !== false, legendCollapsed: !!st.legendCollapsed };
      // item 25 (a state without the field leaves the document's as it is)
      if(st.fredFrom !== undefined) v.fredFrom = sv.fredFrom ?? null;
      if(st.fredLog !== undefined) v.fredLog = !!st.fredLog;
      // item 44 (a state without these fields, e.g. an older caller's, leaves the document's as they are)
      if(typeof st.sidebarTab === "string" && st.sidebarTab) v.sidebarTab = st.sidebarTab;
      if(st.sidebarWidth !== undefined) v.sidebarWidth = clampSidebarWidth(st.sidebarWidth);
      if(isObj(st.paneHeights)){
        // item 36 fix round 1: the state's heights as they are (as paneFolded below): a key the state forgot (its
        // instance removed, a template applied: state.js forgetKey) is not kept from the document, where it came back
        // at every reload; the old panes' defaults (rsi, macd, rs) a state without them leaves as the document has them.
        // Fix round 2: so does the height of an instance still in the state's list (forgetKey takes an instance off the
        // list with its height, so a listed one the state has no height for is one this tab never sized: another
        // tab's, which applyRemote (not full) follows the list of but not the view's heights)
        const old = isObj(doc.view?.paneHeights) ? doc.view.paneHeights : {}, h = {};
        const listed = new Set(instancesOf(st).map(x => x.id));
        for(const k of Object.keys(old)) if(k in st.paneHeights || PANE_DEFAULT_KEYS.includes(k) || listed.has(k)) h[k] = old[k];
        for(const [k, x] of Object.entries(st.paneHeights)) h[k] = cleanPaneHeight(x);
        v.paneHeights = h;
      }
      if(isObj(st.paneFolded)){ const f = {}; for(const [k, x] of Object.entries(st.paneFolded)) if(x === true) f[k] = true; v.paneFolded = f; }
      if(st.drawerHeight !== undefined) v.drawerHeight = typeof st.drawerHeight === "number" && st.drawerHeight > 0 ? Math.round(st.drawerHeight) : null;
      // item 20 (a state without the field leaves the document's as it is)
      if(Array.isArray(st.compares)){
        v.compares = cleanCompares(st.compares);
        v.compareBase = v.compares.length ? cleanCompareBase(st.compareBase) : null;
      }
      doc.view = v;
    } else if(part === "watchStyle"){     // item 44: the watchlist rows' density and change style
      doc.settings = { ...doc.settings, density: normDensity(st.density), changeStyle: normChangeStyle(st.changeStyle) };
    } else if(part === "theme"){          // item 42: the theme and the up/down scheme
      doc.settings = { ...doc.settings, theme: normTheme(st.theme), scheme: normScheme(st.scheme) };
    } else if(part === "timezone"){       // item 43: the display time zone
      doc.settings = { ...doc.settings, timezone: normTz(st.timezone) };
    } else if(part === "prefs"){          // item 47: every key of prefs.js, each its own setting (merge unit)
      const p = normPrefs(st.prefs), s = { ...doc.settings };
      for(const k of PREF_KEYS) s[k] = p[k];
      doc.settings = s;
    } else if(part === "ind"){
      for(const id of IND_IDS){
        let x = doc.indicators.find(i => i.id === id);
        if(!x){ const sp = IND_SPEC.find(s => s[0] === id); x = { id, kind: sp[1], params: { ...sp[2] }, color: sp[3], visible: false }; doc.indicators.push(x); }
        x.visible = !!(st.ind && st.ind[id]);
        if(x.visible && st.indHidden && st.indHidden[id]) x.hidden = true; else delete x.hidden;
      }
      // item 36: the instances replace the document's (in the list's order, after the toggles); the eye is
      // st.indHidden by instance id; entries of a kind this version does not know stay as they are
      const hid = st.indHidden || {};
      const insts = instancesOf(st).map(x => docEntry({ ...x, hidden: !!hid[x.id] }));
      const toggles = doc.indicators.filter(x => x && IND_IDS.includes(x.id));
      const other = doc.indicators.filter(x => x && !IND_IDS.includes(x.id) && !isInstanceEntry(x) && !LEGACY_IDS.includes(x.id));
      doc.indicators = [...toggles, ...insts, ...other];
    } else if(part === "indLib"){         // item 36: the indicator templates and the dialog's favourites (each its own setting)
      doc.settings = { ...doc.settings, indTemplates: normTemplates(st.indTemplates), indFavs: normFavs(st.indFavs) };
    } else if(part === "watch"){
      setFlatSymbols(activeList(doc), st.watch || []);
    }
  }
  return doc;
}

/* ---------- item 39 part 2: a layout cell's spec <-> its chart model ---------- */
/** The spec ({view, indicators}: cells-model.js) of chart model `m`, written as the page chart's view and indicators
    are (writeStateToDoc's "view" and "ind" parts, so a view is kept only once its bars are on screen: savedView), over
    `prev` (the spec it had: what the model does not say stays as it was). */
export function cellSpecOf(m, prev = null){
  const p = cleanCellSpec(prev), base = defaultDoc();
  const d = { view: { ...base.view, ...(p ? clone(p.view) : {}) }, indicators: p && p.indicators.length ? normIndicators(p.indicators) : base.indicators, settings: {} };
  writeStateToDoc(d, m, ["view", "ind"]);
  const view = {};
  for(const k of CELL_VIEW_KEYS) if(k in d.view) view[k] = d.view[k];
  return { view, indicators: d.indicators };
}
/** The chart fields (state.js CHART_KEYS but the bars) a model takes from `spec`, read as the document's view and
    indicators are (normalizeDoc, stateFromDoc: the same checks and defaults); null for no spec. */
export function cellFieldsOf(spec){
  const p = cleanCellSpec(spec);
  if(!p) return null;
  const s = stateFromDoc(normalizeDoc({ view: p.view, indicators: p.indicators.length ? p.indicators : undefined }));
  return { symbol: s.symbol, interval: s.interval, range: s.range, type: s.type, ind: s.ind, indicators: s.indicators, indHidden: s.indHidden,
           compares: s.compares, compareBase: s.compareBase, scaleLog: s.scaleLog, scalePct: s.scalePct, scaleIdx: s.scaleIdx,
           scaleInvert: s.scaleInvert, scaleLock: s.scaleLock, fredLog: s.fredLog, fredFrom: s.fredFrom, totalReturn: s.totalReturn,
           prepost: s.prepost, legendCollapsed: s.legendCollapsed, paneHeights: s.paneHeights, paneFolded: s.paneFolded };
}

/* ---------- legacy per-key localStorage (builds before item 10) ---------- */

const parse = s => { try{ return JSON.parse(s); }catch{ return undefined; } };

/** The old cd.* keys in `storage` ({getItem}). raw: the stored strings (kept verbatim in the
    browser backup); present: whether any user data is there (cd.proxyIdx alone is not data);
    get(name): the parsed value of cd.<name>, or undefined. */
export function readLegacy(storage){
  const raw = {};
  for(const k of [...LEGACY_DATA_KEYS, ...LEGACY_AUX_KEYS]){
    let v = null;
    try{ v = storage.getItem("cd." + k); }catch{}
    if(v !== null && v !== undefined) raw["cd." + k] = v;
  }
  const present = Object.keys(raw).some(k => k !== "cd.proxyIdx");
  return { raw, present, get: name => raw["cd." + name] === undefined ? undefined : parse(raw["cd." + name]) };
}

/** A schema-2 document from the old per-key values (get(name) -> parsed value or undefined). */
export function migrateLocal(get){
  const d = defaultDoc();
  const sym = get("symbol"), iv = get("interval"), rg = get("range"), ty = get("type");
  if(typeof sym === "string" && SYMBOL_RE.test(sym)) d.view.symbol = sym;
  if(VIEW_INTERVALS.includes(iv)) d.view.interval = iv;
  if(VIEW_RANGES.includes(rg)) d.view.range = rg;
  else if(VIEW_INTERVALS.includes(iv)) d.view.range = IV_DEFAULT_RANGE[iv];
  if(CHART_TYPES.includes(ty)) d.view.type = ty;
  if(typeof get("scaleLog") === "boolean") d.view.scaleLog = get("scaleLog");
  if(typeof get("scalePct") === "boolean") d.view.scalePct = get("scalePct") && !d.view.scaleLog;
  if(typeof get("watchOpen") === "boolean") d.view.sidebarOpen = get("watchOpen");
  // item 42: the old app was dark unless switched, so its data keeps that (never "not chosen")
  d.settings.theme = get("theme") === "light" ? "light" : "dark";
  const ind = get("ind");
  if(isObj(ind)){
    for(const x of d.indicators) if(IND_IDS.includes(x.id) && typeof ind[x.id] === "boolean") x.visible = ind[x.id];
    // item 36: the old toggles that were on become the instances of their ids (in the old order); one not stored
    // keeps the default (SMA 20 / SMA 50 on)
    const on = LEGACY_IDS.filter(id => typeof ind[id] === "boolean" ? ind[id] : DEFAULT_IDS.includes(id));
    d.indicators = [...d.indicators.filter(x => IND_IDS.includes(x.id)), ...on.map(id => docEntry(legacyInstance(id)))];
  }
  const watch = get("watch");
  if(Array.isArray(watch)) d.watchlists[0].sections[0].symbols = cleanSymbols(watch);
  const dr = get("drawings");
  if(isObj(dr)) d.drawings = dr;                  // normalizeDoc runs item 5's migrateDrawings on it
  return normalizeDoc(d);
}

/** The localhost copy item 6's carry-over could not apply (cd.carryConflicts: {at, keys:{"cd.x": raw}})
    as a whole document of its own (this browser's values with the localhost ones on top), or null. */
export function localhostVariant(legacy){
  const c = legacy.get("carryConflicts");
  const keys = isObj(c) && isObj(c.keys) ? c.keys : null;
  if(!keys || !LEGACY_DATA_KEYS.some(k => typeof keys["cd." + k] === "string")) return null;
  return migrateLocal(name => typeof keys["cd." + name] === "string" ? parse(keys["cd." + name]) : legacy.get(name));
}

/* ---------- hashing and the three-way merge ---------- */

function sortKeys(v){
  if(Array.isArray(v)) return v.map(sortKeys);
  if(isObj(v)){ const o = {}; for(const k of Object.keys(v).sort()) o[k] = sortKeys(v[k]); return o; }
  return v;
}
export const canon = v => JSON.stringify(sortKeys(v === undefined ? null : v));
/** 53-bit string hash (cyrb53) as hex: change detection only, not security. */
export function hashStr(str){
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for(let i = 0; i < str.length; i++){
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}
/** Hash of everything but updatedAt (two copies with equal content are equal here). */
export function contentHash(doc){
  const { updatedAt, ...rest } = doc || {};
  return hashStr(canon(rest));
}
export const sameContent = (a, b) => contentHash(a) === contentHash(b);

/** Sections merged per key: each setting, each symbol's drawings / thesis. */
export const MAP_SECTIONS = ["settings", "drawings", "theses"];
/** Item 34: sections of lists by symbol merged per entry (unit: section, symbol, entry id), so entries
    written for one symbol in two windows at once both stay; only one entry changed in both is a
    conflict. */
export const ENTRY_SECTIONS = ["notes"];
/** Item 30: list sections merged per entry: each alert is a unit of its own, so a firing recorded
    by one tab and an alert edited, added or deleted in another never collide; each list keeps a
    canonical order (alerts-model.js alertOrder / logOrder). Fix round 3: so is each entry of the
    alerts' history (it never changes: added on either side it is kept, cleared on one side it goes),
    and an alert's unit tells its rule from its state (alertUnit), so the same alert moved on both
    sides joins (mergeAlert): only a rule edited differently on both sides is a conflict. */
/* Item 39 part 2: each saved layout is a unit of its own too (two tabs saving two layouts both keep them; the same
   layout saved differently on both sides is a conflict), the list in the menu's order (cells-model.js layoutOrder). */
export const ID_LIST_SECTIONS = ["alerts", "alertLog", "layouts"];
const ALERT_SECTIONS = ["alerts", "alertLog"];
const LIST_KEY = { alerts: x => x.id, alertLog: logKey, layouts: x => x.id }, LIST_ORDER = { alerts: alertOrder, alertLog: logOrder, layouts: layoutOrder };
const IS_ENTRY = { alerts: x => isObj(x) && typeof x.id === "string" && !!x.id, alertLog: x => isObj(x) && Number.isFinite(x.at),
                   layouts: x => isObj(x) && typeof x.id === "string" && !!x.id };
/** An alert's content as a unit: the hash of its rule, the hash of its state, its switch. */
const alertUnit = a => { const p = alertParts(a); return `${hashStr(canon(p.rule))}.${hashStr(canon(p.state))}.${a.enabled === false ? 0 : 1}`; };
const UNIT_OF = { alerts: alertUnit, alertLog: x => hashStr(canon(x)), layouts: x => hashStr(canon(x)) };
const SEP = "\n";
/** The entry `key` of doc's list `sec`, or null. */
const listEntry = (doc, sec, key) => (Array.isArray(doc?.[sec]) ? doc[sec].find(x => IS_ENTRY[sec](x) && LIST_KEY[sec](x) === key) : null) || null;
/** Put `x` (a copy) at `key` in doc's list `sec` (null: take it out); the list keeps its order. */
function setListEntry(doc, sec, key, x){
  const list = (Array.isArray(doc[sec]) ? doc[sec] : []).filter(y => !(IS_ENTRY[sec](y) && LIST_KEY[sec](y) === key));
  if(x) list.push(clone(x));
  doc[sec] = list.sort(LIST_ORDER[sec]);
}
/** {unit id: content hash} for the three-way merge. */
export function unitsOf(doc){
  const u = {};
  for(const [k, v] of Object.entries(doc || {})){
    if(k === "updatedAt" || k === "schema") continue;
    if(MAP_SECTIONS.includes(k) && isObj(v)){ for(const [kk, vv] of Object.entries(v)) u[k + SEP + kk] = hashStr(canon(vv)); }
    else if(ENTRY_SECTIONS.includes(k) && isObj(v)){
      for(const [kk, list] of Object.entries(v)) for(const x of Array.isArray(list) ? list : []) if(isObj(x)) u[k + SEP + kk + SEP + x.id] = hashStr(canon(x));
    }
    else if(ID_LIST_SECTIONS.includes(k) && Array.isArray(v) && v.every(IS_ENTRY[k])){
      for(const x of v) u[k + SEP + LIST_KEY[k](x)] = UNIT_OF[k](x);
    }
    else u[k] = hashStr(canon(v));
  }
  return u;
}
function setUnit(doc, from, id){
  const i = id.indexOf(SEP);
  if(i < 0){
    if(UNSAFE_NAMES.has(id)) return;                    // security pass: never a prototype name
    if(Object.hasOwn(from, id)) doc[id] = clone(from[id]); else delete doc[id];
    return;
  }
  const sec = id.slice(0, i), key = id.slice(i + SEP.length);
  if(UNSAFE_NAMES.has(sec) || UNSAFE_NAMES.has(key)) return;
  // item 34: one journal entry of a symbol: replaced, added (in the journal's order) or removed
  if(ENTRY_SECTIONS.includes(sec)){
    const j = key.indexOf(SEP); if(j < 0) return;
    const sym = key.slice(0, j), eid = key.slice(j + SEP.length);
    const listOf = d => isObj(d[sec]) && Array.isArray(d[sec][sym]) ? d[sec][sym] : [];
    const x = listOf(from).find(e => isObj(e) && e.id === eid), list = listOf(doc).filter(e => !(isObj(e) && e.id === eid));
    if(x) list.push(clone(x));
    if(!isObj(doc[sec])) doc[sec] = {};
    if(list.length) doc[sec][sym] = list.sort(noteOrder); else delete doc[sec][sym];
    return;
  }
  // one entry of a keyed list: replaced, added (in the list's order) or removed
  if(ID_LIST_SECTIONS.includes(sec)){ setListEntry(doc, sec, key, listEntry(from, sec, key)); return; }
  if(!isObj(doc[sec])) doc[sec] = {};
  if(isObj(from[sec]) && key in from[sec]) doc[sec][key] = clone(from[sec][key]);
  else delete doc[sec][key];
}
/** Fix round 3: an alert changed on both sides (`l` this browser's copy, `s` the server's, null =
    deleted there; `b` the unit both started from, or null). -> {alert: the joined copy, or null =
    gone}; null when both edited its rule, differently (a conflict). One side that only moved its
    state (an evaluation, the switch) never outweighs the other's edit or deletion; a rule with no
    known start (an alert each side got by itself) is the copy's edited last. */
function mergeAlert(l, s, b){
  const bp = typeof b === "string" ? b.split(".") : [], known = bp.length === 3;
  const rule = x => hashStr(canon(alertParts(x).rule));
  if(!l || !s) return known && rule(l || s) === bp[0] ? { alert: null } : null;
  const lr = rule(l), sr = rule(s);
  if(lr === sr) return { alert: joinState(l, s, known ? bp[2] === "1" : null) };
  if(known && sr === bp[0]) return { alert: joinRule(l, s) };
  if(known && lr === bp[0]) return { alert: joinRule(s, l) };
  const lu = l.updatedAt ?? 0, su = s.updatedAt ?? 0;
  return b == null && lu !== su ? { alert: lu > su ? joinRule(l, s) : joinRule(s, l) } : null;
}
/** Fix round 3: the alerts of a tab that takes over their evaluation. `mine` ({alerts, alertLog}) is
    its document, `shared` the copy another tab of this browser keeps in localStorage, with its
    changes the data folder may not have yet (they are sent 800 ms later), `base` the units its
    writer last agreed with the data folder on (cd.sync), or null. An alert both hold takes the rule
    edited last (whole: its state belongs to it), else the two states joined; what only `shared`
    has is new there when `base` lacks it (else it was deleted here), what only `mine` has was
    deleted (or cleared) there when `base` has it. -> {alerts, alertLog}, or null: nothing differs. */
export function adoptAlerts(mine, shared, base){
  const had = (sec, key) => !!base && (sec + SEP + key) in base;
  const part = d => ({ alerts: cleanAlertList(clone(d?.alerts)), alertLog: cleanAlertLog(clone(d?.alertLog)) });
  const m = part(mine), s = part(shared), out = { alerts: [], alertLog: [] };
  for(const sec of ALERT_SECTIONS){
    for(const key of new Set([...m[sec], ...s[sec]].map(LIST_KEY[sec]))){
      const a = listEntry(m, sec, key), x = listEntry(s, sec, key);
      if(!a || !x){ if(!had(sec, key)) out[sec].push(a || x); }
      else if(sec !== "alerts" || canon(a) === canon(x)) out[sec].push(a);
      else if(canon(alertParts(a).rule) === canon(alertParts(x).rule)) out[sec].push(joinState(x, a));
      else out[sec].push((x.updatedAt ?? 0) > (a.updatedAt ?? 0) ? joinRule(x, a) : a);
    }
  }
  const got = part(out);
  return canon(got) === canon(m) ? null : got;
}

/** Decide what a browser ends up with, given its copy (`local`, normalized or null), the server's
    (`server`, normalized or null when there is no file) and `base` (unitsOf the server version
    this browser last agreed with, or null when it never agreed with one).
    -> {doc, action, keepLocal, conflicts}
      action "adopt": doc is the server's copy (nothing to send);
             "upload": doc must be sent (it has changes the server lacks);
             "none": nothing anywhere; doc is the defaults, nothing to send until a change.
      keepLocal: the browser's copy is replaced and must first be kept as a backup file.
      conflicts: unit ids both sides changed differently (this browser's version won; the caller
                 keeps the server's as a backup). */
export function reconcile({ local, server, base }){
  if(!server){
    if(!local) return { doc: defaultDoc(), action: "none", keepLocal: false, conflicts: [] };
    return { doc: clone(local), action: "upload", keepLocal: false, conflicts: [] };   // never lost: the server gets it
  }
  if(!local) return { doc: clone(server), action: "adopt", keepLocal: false, conflicts: [] };
  if(!base){
    const keep = !sameContent(local, server) && !sameContent(local, defaultDoc());
    return { doc: clone(server), action: "adopt", keepLocal: keep, conflicts: [] };
  }
  const lu = unitsOf(local), su = unitsOf(server);
  const doc = clone(local), conflicts = [];
  for(const id of new Set([...Object.keys(base), ...Object.keys(lu), ...Object.keys(su)])){
    const b = base[id] ?? null, l = lu[id] ?? null, s = su[id] ?? null;
    if(l === s) continue;                         // already the same
    if(l === b) setUnit(doc, server, id);         // only the server changed it
    else if(s === b) continue;                    // only this browser changed it
    // item 37 fix round 2: the highest drawing id given out: the higher of the two (both windows drew), never a conflict
    else if(id === "drawSeq"){ const n = Math.max(drawSeqOf(local), drawSeqOf(server)); if(n) doc.drawSeq = n; else delete doc.drawSeq; }
    else{                                         // both, differently
      const key = id.startsWith("alerts" + SEP) ? id.slice(("alerts" + SEP).length) : null;
      const m = key != null ? mergeAlert(listEntry(local, "alerts", key), listEntry(server, "alerts", key), b) : null;
      if(m) setListEntry(doc, "alerts", key, m.alert);   // item 30: the two join
      else conflicts.push(id);                    // this browser's version wins
    }
  }
  if(sameContent(doc, server)) return { doc: clone(server), action: "adopt", keepLocal: false, conflicts: [] };
  const merged = normalizeDoc(doc);
  merged.updatedAt = local.updatedAt;
  return { doc: merged, action: "upload", keepLocal: false, conflicts };
}

/* ---------- backups: import validation and a summary for the confirm step ---------- */

export function summaryOf(doc){
  const lists = doc.watchlists.length;
  const symbols = doc.watchlists.reduce((n, w) => n + flatSymbols(w).length, 0);
  const drawingSymbols = Object.keys(doc.drawings).length;
  const drawings = Object.values(doc.drawings).reduce((n, l) => n + (Array.isArray(l) ? l.length : 0), 0);
  const notes = Object.values(doc.notes).reduce((n, l) => n + (Array.isArray(l) ? l.length : 0), 0);
  return { updatedAt: doc.updatedAt, lists, symbols, drawingSymbols, drawings,
           transactions: doc.portfolio.transactions.length, alerts: doc.alerts.length, notes,
           theses: Object.keys(doc.theses).length,                                              // item 34
           layouts: doc.layouts.length };
}

/** Check a parsed backup file before anything is replaced.
    -> {ok: false, error} | {ok: true, doc (normalized), keys ({provider: {field: value}} | null), summary} */
export function checkBackup(obj){
  if(!isObj(obj)) return { ok: false, error: "This file is not a ChartDesk backup (it is not a JSON object)." };
  if(obj.schema === undefined) return { ok: false, error: "This file is not a ChartDesk backup (it has no schema number)." };
  if(typeof obj.schema !== "number" || !Number.isInteger(obj.schema))
    return { ok: false, error: "This file is not a ChartDesk backup (its schema is not a number)." };
  if(obj.schema > SCHEMA) return { ok: false, error: `This backup was made by a newer ChartDesk (schema ${obj.schema}); this version reads schema ${SCHEMA}.` };
  if(obj.schema !== SCHEMA) return { ok: false, error: `Schema ${obj.schema} backups cannot be imported (this version reads schema ${SCHEMA}).` };
  for(const [name, type] of Object.entries(SECTION_TYPES)){
    if(!(name in obj)) continue;
    const ok = type === "array" ? Array.isArray(obj[name]) : isObj(obj[name]);
    if(!ok) return { ok: false, error: `The file is damaged: "${name}" should be ${type === "array" ? "a list" : "an object"}.` };
  }
  if(obj.updatedAt != null && typeof obj.updatedAt !== "string") return { ok: false, error: 'The file is damaged: "updatedAt" should be text.' };
  for(const [sym, l] of Object.entries(obj.drawings || {})) if(!Array.isArray(l)) return { ok: false, error: `The file is damaged: the drawings of ${String(sym).slice(0, 20)} should be a list.` };
  for(const [sym, l] of Object.entries(obj.notes || {})) if(!Array.isArray(l)) return { ok: false, error: `The file is damaged: the notes of ${String(sym).slice(0, 20)} should be a list.` };   // item 34
  for(const w of obj.watchlists || []) if(!isObj(w) || (w.sections !== undefined && !Array.isArray(w.sections)))
    return { ok: false, error: "The file is damaged: a watchlist is not in the expected form." };
  let keys = null;
  if(obj.keys !== undefined){
    if(!isObj(obj.keys)) return { ok: false, error: 'The file is damaged: "keys" should be an object.' };
    keys = {};
    for(const [pid, fields] of Object.entries(obj.keys)){
      if(!isObj(fields)) continue;
      const f = {};
      for(const [k, v] of Object.entries(fields)) if(typeof v === "string" && v) f[k] = v;
      if(Object.keys(f).length) keys[pid] = f;
    }
    if(!Object.keys(keys).length) keys = null;
  }
  const doc = normalizeDoc(obj);
  return { ok: true, doc, keys, summary: summaryOf(doc) };
}

/** "chartdesk-backup-2026-11-14.json" (local date). */
export function backupFileName(date = new Date(), withKeys = false){
  const p = n => String(n).padStart(2, "0");
  return `chartdesk-backup-${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}${withKeys ? "-with-keys" : ""}.json`;
}
