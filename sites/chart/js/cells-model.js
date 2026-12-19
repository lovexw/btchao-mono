/* ---------------- item 39 (part 2 of 2): multi-chart layouts, pure: no DOM, no fetch ----------------
   A LAYOUT is 1 to 4 chart cells in one of five arrangements (LAYOUT_KINDS), one of them active, and five sync
   switches (SYNC_KEYS). Each cell is a chart instance of its own (js/chart-instance.js) with its own model: symbol,
   interval, range, type, scale, indicators ... What is kept of a cell is its SPEC, the document's shape of a chart:
   {view: {symbol, interval, range, type, scale..., compares ...}, indicators: [the document's indicator entries]} (the
   same fields doc.view and doc.indicators hold for the page's chart, which is the first cell: userdata.js cellSpecOf /
   cellFieldsOf turn a model into a spec and back).
   - The layout on screen is doc.view.layout = {kind, sync, active, cells: [spec of cells 2..n], from}: in the view,
     like the rest of what is on screen (saved with it, applied from another tab only by Import / Reset).
   - Saved layouts are doc.layouts = [{id, name, kind, sync, cells: [spec of every cell, the first too]}] (one merge
     unit per layout: userdata.js ID_LIST_SECTIONS), plus the shipped "Multi-timeframe" (MULTI_TF: never stored).
   Also here: the time mapping the crosshair and time-range sync use between cells of other intervals (barSeconds,
   barIndexAt, syncedRange) and the arrangement of the layout image (layoutImagePlan). Tests: tests/cells.test.js. */

/** The arrangements: id, number of cells, menu label and its words for a screen reader. The CSS grid of each is
    app.css #cells[data-layout=...]. */
export const LAYOUT_KINDS = Object.freeze([
  { id: "1",  cells: 1, label: "1 chart",                        short: "1 chart" },
  { id: "2h", cells: 2, label: "2 charts side by side",          short: "2 side by side" },
  { id: "2v", cells: 2, label: "2 charts stacked",               short: "2 stacked" },
  { id: "3",  cells: 3, label: "3 charts: one large, two small", short: "3: one large" },
  { id: "4",  cells: 4, label: "4 charts in a grid",             short: "4 grid" },
]);
export const MAX_CELLS = 4;
/** The cells' instance ids, in order: the page's own chart first (chart-instance.js "main"). */
export const CELL_IDS = Object.freeze(["main", "c2", "c3", "c4"]);
export const normKind = k => LAYOUT_KINDS.some(x => x.id === k) ? k : "1";
export const kindOf = k => LAYOUT_KINDS.find(x => x.id === normKind(k));
export const cellCount = k => kindOf(k).cells;

/** The sync switches: what a change in one cell does to the others. symbol / interval: the same symbol / interval in
    every cell (a watchlist click, the search, the keys, the toolbar); crosshair: the crosshair at the same time in
    every cell; time: the same dates in view (a pan or zoom of one moves the others); drawings: a drawing is seen in
    every cell of its symbol (off: only in the cell it was drawn in, while the layout has more than one cell). */
export const SYNC_KEYS = Object.freeze(["symbol", "interval", "crosshair", "time", "drawings"]);
export const SYNC_LABELS = Object.freeze({ symbol: "Symbol", interval: "Interval", crosshair: "Crosshair", time: "Time range", drawings: "Drawings" });
export const SYNC_TIPS = Object.freeze({
  symbol: "A symbol chosen in one chart (watchlist, search, keys) shows in every chart",
  interval: "An interval chosen in one chart shows in every chart",
  crosshair: "The crosshair moves in every chart, at the same time",
  time: "A pan or zoom in one chart shows the same dates in the others",
  drawings: "A drawing shows in every chart of its symbol (off: only in the chart it was drawn on)",
});
/* A new layout syncs the crosshair and shares the drawings (as one chart always has: drawings belong to the symbol) */
export const SYNC_DEFAULTS = Object.freeze({ symbol: false, interval: false, crosshair: true, time: false, drawings: true });
const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);
const clone = v => v === undefined ? undefined : JSON.parse(JSON.stringify(v));
/** Five booleans from anything (a missing one takes its default). */
export function normSync(s){
  const out = {};
  for(const k of SYNC_KEYS) out[k] = isObj(s) && typeof s[k] === "boolean" ? s[k] : SYNC_DEFAULTS[k];
  return out;
}

/* ---------------- a cell's spec ---------------- */
/** The view fields a cell keeps (doc.view's chart fields; the sidebar's, the drawer's and the layout's are the page's). */
export const CELL_VIEW_KEYS = Object.freeze(["symbol", "interval", "range", "type", "scaleLog", "scalePct", "scaleIdx", "scaleInvert", "scaleLock",
  "fredFrom", "fredLog", "totalReturn", "prepost", "legendCollapsed", "paneHeights", "paneFolded", "compares", "compareBase"]);
/** A spec {view, indicators} from anything, or null (no view object, or no symbol in it). Values are checked when the
    spec is read into a model (userdata.js cellFieldsOf, which goes through the document's own normalisation). */
export function cleanCellSpec(x){
  if(!isObj(x) || !isObj(x.view) || typeof x.view.symbol !== "string" || !x.view.symbol.trim()) return null;
  const view = {};
  for(const k of CELL_VIEW_KEYS) if(k in x.view) view[k] = clone(x.view[k]);
  return { view, indicators: Array.isArray(x.indicators) ? clone(x.indicators).filter(isObj) : [] };
}

/* ---------------- the layout on screen (doc.view.layout) ---------------- */
/** {kind, sync, active, cells, from} from anything: `cells` the specs of the cells after the first (at most the kind's
    count less one, each a clean spec), `active` an index of a cell that exists (0: the page's chart), `from` the id of
    the saved layout it was opened from (a name in the menu; null: none). */
export function cleanLayoutState(x){
  const kind = normKind(isObj(x) ? x.kind : null), n = cellCount(kind);
  const cells = (isObj(x) && Array.isArray(x.cells) ? x.cells : []).map(cleanCellSpec).filter(Boolean).slice(0, n - 1);
  const shown = cells.length + 1;
  const a = isObj(x) && Number.isInteger(x.active) ? x.active : 0;
  const out = { kind, sync: normSync(isObj(x) ? x.sync : null), active: a >= 0 && a < shown ? a : 0, cells,
                from: isObj(x) && typeof x.from === "string" && x.from ? x.from : null };
  const unmet = cleanUnmet(isObj(x) ? x.unmet : null, shown);
  if(unmet.length) out.unmet = unmet;                        // (absent when none: a document without one is unchanged)
  return out;
}
/** Final audit A4 fix round 2: the layout's `unmet` from anything: the synced choices cells could not take, each
    {cell (an index of a cell shown), by (["symbol"] / ["interval"] / both, in the record's order), view ({symbol,
    interval, range, prepost}: the choice, merged), why ({kind: the reason its last try failed})}; one per cell. */
export function cleanUnmet(x, shown){
  const out = [], seen = new Set();
  for(const u of Array.isArray(x) ? x : []){
    if(!isObj(u) || !Number.isInteger(u.cell) || u.cell < 0 || u.cell >= shown || seen.has(u.cell)) continue;
    const by = [...new Set((Array.isArray(u.by) ? u.by : []).filter(k => k === "symbol" || k === "interval"))];
    const v = isObj(u.view) ? u.view : null, sym = typeof v?.symbol === "string" ? v.symbol.trim() : "";
    if(!by.length || !sym || sym.length > 40 || !(typeof v.interval === "string" && Object.prototype.hasOwnProperty.call(IV_SECONDS, v.interval))
       || !(typeof v.range === "string" && /^[0-9a-z]{1,6}$/.test(v.range))) continue;
    const why = {};
    for(const k of by) if(isObj(u.why) && typeof u.why[k] === "string" && u.why[k].trim()) why[k] = u.why[k].trim().slice(0, 300);
    seen.add(u.cell);
    out.push({ cell: u.cell, by, view: { symbol: sym, interval: v.interval, range: v.range, prepost: v.prepost === true }, why });
  }
  return out;
}

/* ---------------- saved layouts (doc.layouts) ---------------- */
export const LAYOUT_NAME_MAX = 40;
export const SAVED_MAX = 30;
/** The shipped layout: the same symbol on weekly, daily, 1-hour and 5-minute bars, symbol sync on. Its cells are the
    active chart's symbol and indicators at each interval (the range each interval opens with). */
export const MULTI_TF = Object.freeze({ id: "builtin:mtf", name: "Multi-timeframe", builtIn: true, kind: "4",
  sync: Object.freeze({ symbol: true, interval: false, crosshair: true, time: false, drawings: true }),
  intervals: Object.freeze(["1wk", "1d", "60m", "5m"]),
  hint: "The same symbol on W, D, 1h and 5m" });
export const BUILT_IN_LAYOUTS = Object.freeze([MULTI_TF]);
/** A layout's name: trimmed, inner spaces collapsed, at most LAYOUT_NAME_MAX characters ("" when there is none). */
export const cleanName = s => typeof s === "string" ? s.replace(/\s+/g, " ").trim().slice(0, LAYOUT_NAME_MAX) : "";
const nameKey = s => cleanName(s).toLowerCase();
/** The menu's order (and the merge's: userdata.js LIST_ORDER): by name, then id. */
export const layoutOrder = (a, b) => nameKey(a.name) < nameKey(b.name) ? -1 : nameKey(a.name) > nameKey(b.name) ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
/** One saved layout from anything, or null (no id, no name, no cell). */
export function cleanSavedLayout(x){
  if(!isObj(x) || typeof x.id !== "string" || !x.id || x.id.startsWith("builtin:")) return null;
  const name = cleanName(x.name); if(!name) return null;
  const kind = normKind(x.kind), n = cellCount(kind);
  const cells = (Array.isArray(x.cells) ? x.cells : []).map(cleanCellSpec).filter(Boolean).slice(0, n);
  if(!cells.length) return null;
  return { id: x.id, name, kind, sync: normSync(x.sync), cells };
}
/** The saved layouts from anything: each clean, ids unique (a repeated one dropped), at most SAVED_MAX, in menu order. */
export function cleanSavedLayouts(arr){
  const out = [], ids = new Set();
  for(const x of Array.isArray(arr) ? arr : []){
    const l = cleanSavedLayout(x);
    if(!l || ids.has(l.id)) continue;
    ids.add(l.id); out.push(l);
  }
  return out.sort(layoutOrder).slice(0, SAVED_MAX);
}
/** A free id for a new saved layout ("l1", "l2" ...). */
export function nextLayoutId(list){
  const taken = new Set((list || []).map(x => x && x.id));
  for(let n = 1; ; n++) if(!taken.has("l" + n)) return "l" + n;
}
/** Save `rec` ({kind, sync, cells: every cell's spec}) as `name` in `list`. A name already there (any case) is
    replaced, keeping its id. -> {ok: false, why} | {ok: true, list (new, in menu order), layout, replaced}. */
export function saveLayout(list, name, rec){
  const nm = cleanName(name);
  if(!nm) return { ok: false, why: "Give the layout a name" };
  if(BUILT_IN_LAYOUTS.some(b => nameKey(b.name) === nameKey(nm))) return { ok: false, why: `"${nm}" is the name of a built-in layout` };
  const cur = cleanSavedLayouts(list), old = cur.find(x => nameKey(x.name) === nameKey(nm));
  if(!old && cur.length >= SAVED_MAX) return { ok: false, why: `Up to ${SAVED_MAX} layouts can be saved: delete one first` };
  const layout = cleanSavedLayout({ id: old ? old.id : nextLayoutId(cur), name: nm, kind: rec?.kind, sync: rec?.sync, cells: rec?.cells });
  if(!layout) return { ok: false, why: "There is no chart to save" };
  const next = cur.filter(x => x !== old);
  next.push(layout);
  return { ok: true, list: next.sort(layoutOrder), layout, replaced: !!old };
}
/** `list` without saved layout `id` (a new array). */
export const removeLayout = (list, id) => cleanSavedLayouts(list).filter(x => x.id !== id);

/* ---------------- changing the number of cells ---------------- */
/** Going from `from` cells to `to` with cell `active` active: the first `to` cells stay; the active cell is never the
    one that goes: when it is beyond the new count its chart takes the last kept cell's place (`move`: {from, to}
    indexes, or null). -> {keep, move, active}. */
export function reshape(from, to, active){
  const a = Number.isInteger(active) && active >= 0 && active < from ? active : 0;
  if(to >= from || a < to) return { keep: Math.min(from, to), move: null, active: a };
  return { keep: to, move: { from: a, to: to - 1 }, active: to - 1 };
}

/* ---------------- time across intervals (crosshair and time-range sync) ---------------- */
/** Seconds of each interval's bar (a month as 31 days: a span, never a calendar). */
export const IV_SECONDS = Object.freeze({ "1m": 60, "5m": 300, "15m": 900, "30m": 1800, "60m": 3600, "1d": 86400, "1wk": 7 * 86400, "1mo": 31 * 86400 });
export const ivSeconds = iv => IV_SECONDS[iv] || 0;
/** A bar's time on one line for every interval (seconds): an intraday bar's own number (exchange-local, as the chart
    draws it), a daily bar's "YYYY-MM-DD" (or {year, month, day}) its midnight; NaN for anything else. */
export function barSeconds(t){
  if(typeof t === "number") return Number.isFinite(t) ? t : NaN;
  if(typeof t === "string"){ const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / 1000 : NaN; }
  if(isObj(t) && Number.isInteger(t.year)) return Date.UTC(t.year, (t.month || 1) - 1, t.day || 1) / 1000;
  return NaN;
}
/** An interval shorter than a day (its bars' `time` is the exchange's wall clock: ts + that exchange's offset). */
export const isIntradayIv = iv => ivSeconds(iv) > 0 && ivSeconds(iv) < 86400;
/** Fix round 1: which of each chart's bar times the crosshair and time-range sync compare between a source chart of
    interval `srcIv` and a target of `dstIv`. An intraday bar's `time` is its exchange's wall clock, so two exchanges'
    intraday bars (New York's SPY, UTC's BTC-USD, London's EURUSD=X) are compared by their real instant (`bar.ts`):
    {src: "instant", dst: "instant"}. Daily and longer bars by their date: {src: "local", dst: "local"} (barSeconds of
    the date). From an intraday source to a daily target, the instant's date in the TARGET's zone (`toDate`: dayAt with
    the target exchange's offset at that instant). From a daily source to an intraday target, the date against the
    target's own wall clock (its first bar of that day). */
export function syncBasis(srcIv, dstIv){
  const si = isIntradayIv(srcIv), di = isIntradayIv(dstIv);
  if(si && di) return { src: "instant", dst: "instant", toDate: false };
  if(si) return { src: "instant", dst: "local", toDate: true };
  return { src: "local", dst: "local", toDate: false };
}
/** Moment `s` (epoch seconds) as the midnight (barSeconds) of its date at UTC offset `off` seconds. */
export const dayAt = (s, off = 0) => Number.isFinite(s) ? Math.floor((s + (Number.isFinite(off) ? off : 0)) / 86400) * 86400 : NaN;
/** The index in ascending bar times `secs` of the bar that shows moment `s` (seconds) of a bar `span` seconds long:
    the last bar at or before it; when the bars are FINER than that source bar (`finer`), the first bar inside it
    [s, s + span) instead (a daily bar's crosshair is that day's first 5-minute bar). -1: none. */
export function barIndexAt(secs, s, { finer = false, span = 0 } = {}){
  const n = Array.isArray(secs) ? secs.length : 0;
  if(!n || !Number.isFinite(s)) return -1;
  let lo = 0, hi = n - 1, i = -1;
  while(lo <= hi){ const mid = (lo + hi) >> 1; if(secs[mid] <= s){ i = mid; lo = mid + 1; } else hi = mid - 1; }
  if(!finer) return i;
  const j = i >= 0 && secs[i] === s ? i : i + 1;
  return j < n && (!(span > 0) || secs[j] < s + span) ? j : -1;
}
/** Final audit A4: when bar `k` of bar times `secs` (seconds) ends: its own span `span` later, or the next bar's start
    when that comes first (a month of 30 days; an extended session's part, item 38: a bar never runs over one), or the
    end of the trading period holding it (`endAt(s)`: an hourly stock bar at 15:30 ends at the 16:00 close); never the
    next bar's start after a gap (the weekend, a holiday, the night). */
export function srcEnd(secs, k, span, endAt = null){
  const s = secs[k];
  let e = s + span;
  if(k + 1 < secs.length && secs[k + 1] < e) e = secs[k + 1];
  const cap = typeof endAt === "function" ? endAt(s) : NaN;
  return Number.isFinite(cap) && cap > s && cap < e ? cap : e;
}
/** The logical range to show in a target cell so that it follows the source's ({secs, range: {from, to}, iv} each;
    `range` the visible logical range, `secs` the bar times as barSeconds). The right edge is the same moment (the
    source showing its last bar with space after it: so does the target, with as many bars of space); with the same
    interval the left edge too (the same dates in view), with another interval the target keeps its width in bars (a
    daily chart never shrinks to the five bars of a 5-minute chart's window). null: nothing to follow (no bars, or the
    source's right edge before the target's first bar). Fix round 1: `map` turns a source time into the target's
    basis (syncBasis: an intraday source's instant into a daily target's date); both lists are in the basis syncBasis
    names for the pair. Fix round 2: on a FINER target the right edge is the target's last bar before the source's
    edge bar ends (the next source bar's start; after the last one, its span), with the source's fraction past that
    bar's centre: a daily chart showing a day shows its whole session on a 5-minute chart (it ended at that day's 09:30
    bar, the session off screen); a gap in the target's bars there: its last bar before. The crosshair keeps the first
    bar inside (barIndexAt `finer`). Final audit A4: the source's bar ends at its own end (`srcEnd`), never at the next
    bar's start across a gap the target trades in (a stock's Wednesday put a crypto, futures or FX chart, or the same
    stock with extended hours, at Thursday's last bar; an hourly bar at 15:30 at the next morning's 09:25); `endAt`
    (instant basis): s -> the end of the trading period holding the source's bar at s, or NaN (the 15:30 bar ends at
    the 16:00 close, not at 16:30). */
export function syncedRange(src, dst, { map = null, endAt = null } = {}){
  const n = src?.secs?.length || 0, m = dst?.secs?.length || 0;
  if(!n || !m || !src.range || !Number.isFinite(src.range.from) || !Number.isFinite(src.range.to)) return null;
  const sSpan = ivSeconds(src.iv), dSpan = ivSeconds(dst.iv), finer = dSpan > 0 && sSpan > 0 && dSpan < sSpan;
  const to1 = typeof map === "function" ? map : s => s;
  const at = r => {                                    // logical position r of the source on the target's bars
    const k = Math.max(0, Math.min(n - 1, Math.floor(r)));
    const past = r - (n - 1);
    if(past > 0) return (m - 1) + past;                // the space right of the last bar
    // (whole seconds: "before `end`" is "at or before end - 0.5")
    const j = finer ? barIndexAt(dst.secs, to1(srcEnd(src.secs, k, sSpan, endAt)) - 0.5)
                    : barIndexAt(dst.secs, to1(src.secs[k]));
    if(j < 0) return null;
    return j + (src.iv === dst.iv || finer ? r - k : 0);
  };
  const to = at(src.range.to);
  if(to == null) return null;
  const width = dst.range && Number.isFinite(dst.range.from) && Number.isFinite(dst.range.to) && dst.range.to > dst.range.from
    ? dst.range.to - dst.range.from : src.range.to - src.range.from;
  let from = src.iv === dst.iv ? at(src.range.from) : null;
  if(from == null || !(from < to)) from = to - width;
  return { from, to };
}

/* ---------------- the layout image ---------------- */
/** Where each cell's image goes in the layout's image: `sizes` [{w, h}] in cell order (device px), `gap` px between
    them. The kind's arrangement: side by side, stacked, the large one left of the two small ones, a 2 x 2 grid; each
    column as wide as its widest image, each row as tall as its tallest. -> {width, height, rects: [{x, y, w, h}]}. */
export function layoutImagePlan(kind, sizes, gap = 0){
  const s = (sizes || []).map(z => ({ w: Math.max(0, Math.round(z?.w || 0)), h: Math.max(0, Math.round(z?.h || 0)) }));
  const k = normKind(kind), g = Math.max(0, Math.round(gap));
  const rect = (x, y, z) => ({ x, y, w: z.w, h: z.h });
  if(!s.length) return { width: 0, height: 0, rects: [] };
  if(s.length === 1 || k === "1") return { width: s[0].w, height: s[0].h, rects: [rect(0, 0, s[0])] };
  if(k === "2h"){ const [a, b] = s; return { width: a.w + g + (b?.w || 0), height: Math.max(a.h, b?.h || 0), rects: [rect(0, 0, a), ...(b ? [rect(a.w + g, 0, b)] : [])] }; }
  if(k === "2v"){ const [a, b] = s; return { width: Math.max(a.w, b?.w || 0), height: a.h + g + (b?.h || 0), rects: [rect(0, 0, a), ...(b ? [rect(0, a.h + g, b)] : [])] }; }
  if(k === "3"){
    const [a, b, c] = s, rw = Math.max(b?.w || 0, c?.w || 0), x2 = a.w + g;
    const rects = [rect(0, 0, a)];
    if(b) rects.push(rect(x2, 0, b));
    if(c) rects.push(rect(x2, (b ? b.h + g : 0), c));
    return { width: a.w + (rw ? g + rw : 0), height: Math.max(a.h, (b?.h || 0) + (b && c ? g : 0) + (c?.h || 0)), rects };
  }
  // "4": a 2 x 2 grid
  const [a, b, c, d] = s;
  const c0 = Math.max(a.w, c?.w || 0), c1 = Math.max(b?.w || 0, d?.w || 0), r0 = Math.max(a.h, b?.h || 0), r1 = Math.max(c?.h || 0, d?.h || 0);
  const rects = [rect(0, 0, a)];
  if(b) rects.push(rect(c0 + g, 0, b));
  if(c) rects.push(rect(0, r0 + g, c));
  if(d) rects.push(rect(c0 + g, r0 + g, d));
  return { width: c0 + (c1 ? g + c1 : 0), height: r0 + (r1 ? g + r1 : 0), rects };
}
/** A cell's name for a screen reader and its tooltip: "Chart 2 of 4: AAPL, 1 hour". */
export function cellLabel(index, count, symbol, intervalWords){
  const what = [symbol, intervalWords].filter(Boolean).join(", ");
  return `Chart ${index + 1} of ${count}${what ? ": " + what : ""}`;
}
