/* ---------------- drawings ----------------
   Item 5: drawings belong to the SYMBOL, not to one interval. Horizontal lines are timeframe-
   independent; trend-line anchors are exchange-local epoch seconds re-projected onto whatever
   interval is on screen (projectAnchor in time.js). Storage shape and the one-time migration
   from the old "SYM|interval" keys live in the pure drawing-store.js.
   Item 10: the store is the `drawings` section of the user-data document (js/sync.js), which
   normalizeDoc already ran through migrateDrawings; it is read through drawStore() every time,
   because a change from another tab or browser replaces the document. The pre-item-5 raw value
   (cd.drawingsV1) is kept verbatim in the browser's backup file in the data folder.
   Item 17 (total-return mode moves old bars down): drawings are stored in prices AS TRADED.
   - A point anchored to a bar (both ends of a trend line, the line being placed) is drawn at its
     price times that bar's dividend factor (chart.js priceFactorAt; 1 unless total-return bars are
     shown), and a click in total-return mode stores the clicked price divided by it. So a trend
     line drawn on lows stays on those lows in either mode.
   - A horizontal line has no bar: it stays at its price in both modes. The factor of the latest
     bars is 1, so a level near today's price sits where it was drawn; an hline at an old level
     does not follow the old bars down.
   Item 35: a drawing type of another module (the Long / Short position, js/position-tool.js) is
   registered with registerDrawingType: it is stored, undone, cleared and shown per symbol and
   timeframe here, and painted by its own function on this overlay.
   Item 44: a splitter or sidebar drag resizes the charts synchronously and then redraws this
   overlay in the same frame (syncOverlaySize), so it never shows a frame out of step.
   Item 39 (part 1): every function that draws or reads a chart takes its instance (js/chart-instance.js): the
   overlay is that chart's (inst.host("overlay") over inst.host("main")), its coordinates are that chart's view's, the
   bars and symbol its model's, and what the overlay keeps (its size, the trend line being placed, the bar times) is
   the instance's record. The armed tool is the page's (the toolbar's): the next click on any chart is its. A
   drawing belongs to its symbol, so a change redraws every chart showing that symbol.

   Item 37 (part 1): the drawing ENGINE. Every drawing kind (trend line, horizontal line, and the registered types:
   the position) is drawn, hit-tested, selected and edited here:
   - A press within 6 px of a drawing (20 under a finger; a handle 8 px, 20 under a finger: a 40 px target) is the
     drawing's, taken in the capture phase on the chart's main pane before the chart sees it (item 35's pattern,
     plot-drag.js): a click selects it (its handles show; the floating toolbar of js/draw-ui.js appears), a drag moves
     it or one handle (one line on the price axis: a price line, a position's level; a finger moves those when it
     goes up or down, anything else only once it is selected, otherwise the chart pans: giveBack). An alert line
     (item 30) or a note's bubble (item 34) lying there keeps its press, except at a drawing's handles. A locked
     drawing is selected by a click and never moved (the chart pans under it).
   - Every change is one entry of the undo / redo history (drawing-model.js createHistory: 50 per symbol): drawn,
     moved, restyled, locked, hidden, shown on one timeframe, duplicated, deleted, all removed; Ctrl+Z / Ctrl+Y
     (js/commands.js) and the rail's Undo / Redo walk it. With nothing left to undo (a reload empties it), Undo does
     nothing (fix round 1: it no longer takes the newest drawing of an earlier session away). An id is never given out
     twice (freshId), so an action undone out of order (a Delete toast's Undo) puts its drawing back beside the newer ones;
     fix round 2: nor by another window or after a reload (the document keeps the highest id given out: doc.drawSeq).
   - Horizontal lines are drawn here too (no longer price lines of the library): selected and dragged like the rest;
     each keeps its price on the axis in its own colour (chart.js setPriceLines -> the axis primitive of item 38).
   - Off-screen anchors: an anchor off the loaded bars is placed by its LOGICAL index, extrapolated along the time
     axis (drawing-model.js anchorIndex; view.indexToX), so the part of the line in view is still drawn; a point
     dragged past the last bar is stored as the time that index stands for (indexTime).
   - Redraws are coalesced: requestRedraw(inst) draws once in the next frame, and not at all when the pane's own
     paint (main.js handler `painted`) drew it first in that frame.
   - Never in the store, never hit-tested here: the alert lines, Auto levels / Analyst targets (item 23), the
     implied-move band (item 24), the overlay layers (the volume profile, item 36).

   Item 37 (part 2): the new tools are KINDS of this engine (drawing-model.js KINDS: their words, clicks and stored form;
   js/draw-kinds.js: their geometry, pixels, handles and drags): ray, extended line, horizontal ray, vertical line,
   parallel channel (three clicks: the line, then its width), rectangle, Fibonacci retracement, price range, date range,
   measure, text label, arrow; trend and horizontal lines go the same way. Every kind is selected, dragged (a handle:
   that anchor; the drawing: all of them), undone, styled, listed and deleted like part 1's.
   - The MAGNET (setDrawOptions({magnet})): a point placed or a handle dragged snaps to the nearest open, high, low or
     close of the bar under the pointer (the real bar: view.barAt, never the Heikin-Ashi bar drawn); Ctrl held inverts it
     for that press (drawing-model.js magnetFor). A moved drawing keeps its shape (no snap).
   - STAY IN TOOL (setDrawOptions({stay})): the tool stays armed after a drawing is made (also the click tools: the note,
     the positions, anchored VWAP), and the drawing is not selected; Escape or the cursor puts it down.
   - SHIFT+DRAG anywhere on the plot with no tool armed measures (price change, %, bars, calendar time) without storing
     anything: shown until the next press on the chart, Escape or another tool (L.measure).
   - A text label is written in the text editor of js/draw-ui.js (setTextEditor): after its click, on a double click,
     from its toolbar or its menu.
   - The notes' bubbles (item 34): a press on one is still the note's (a click opens it); with a mouse it can now be
     dragged to another bar (setNoteHooks: js/notes.js stores the new pin). */
import { toast, onDprChange } from "./dom.js";
import { frameCoalescer, trailing } from "./frames.js";
import { fmtPrice, pricePrec } from "./format.js";
import { toLocalEpoch, projectAnchor, rollsWeekend, dateStr, tzOffsetAt, IV_SECONDS } from "./time.js";
import { fixLegacyDrawings, visibleOn, nextId, idNum, drawSeqOf, highestIdNum, DRAW_COLOR, cleanDrawnOn } from "./drawing-store.js";
import { inkOf, widthOf, dashOf, anchorIndex, indexTime, createHistory, diffLists, applyOps,
         drawingWords, duplicateOf, sessionHours, KINDS, isKind, pointsOf, fieldsOf, channelDp, snapToBar, magnetFor, dayShapeOf, shapeDays } from "./drawing-model.js";
import { lineCalendar } from "./alerts-model.js";          // final audit A1: the projection counts on the alert's calendar
import { sameFactor } from "./total-return.js";
import { KIND_IMPL } from "./draw-kinds.js";
import { T } from "./chart.js";
import { charts, chartsShowing, syncOn } from "./chart-instance.js";
import { getDoc, commit } from "./sync.js";
import { onPlot, giveBack, TOUCH_SLOP } from "./plot-drag.js";

let tool = "cross";
/* Item 35: type -> {paint(ctx, d, {w, h, pal, chart}) (the overlay's size in CSS px; the context is in CSS
   px; item 39: `chart` the instance drawn on), name(d) (for the undo toast), offScreen?(inst, d) (nothing of it can
   show on that chart's bars), shown?(n, inst) (the number of them on that chart changed)}.
   Item 37: and the engine's hooks:
     hit?(inst, d, x, y, {touch}) -> {part, dist, handle, axis ("y": it moves up and down only | "xy"), cls ("pos":
            item 35's ns-resize cursor | "move")} | null       a press or the pointer at pane (x, y) is on it
     drag?(inst, {base, part, hit, dx, dy}) -> patch | null    what a drag by (dx, dy) px from the press makes of it
     valid?(next) -> bool                                       the result can be stored (else the drag is dropped)
     click?(inst, d, part)                                      a press on it let go without moving (after it is selected)
     dragged?(inst, d)                                          a drag of it was stored
     edit?(inst, d)                                             "Edit…" (its menu, the toolbar)
     styles: false                                              no colour / width / style of its own (the toolbar's) */
const types = new Map();
/* Item 39: what the overlay keeps for one chart. */
const LAYER = Symbol("drawings");
const my = inst => inst.layer(LAYER, () => {
  const L = {
    pending: null,                            // item 37 part 2: a drawing being placed ({tool, pts: [{t, p}]}: the points clicked)
    cross: null,                              // item 37: the last crosshair event while one is placed (its preview)
    measure: null,                            // item 37 part 2: Shift+drag's measure ({sym, a, b, live, pointerId}), never stored
    notePress: null,                          // item 37 part 2: a press on a note's bubble ({id, sym, x0, y0, pointerId, moved, t})
    boxes: new Map(),                         // item 37 part 2: a text label's measured width (draw-kinds.js text)
    ctrl: false, px: null,                    // item 37 part 2: Ctrl held at the last pointer event; its pane x
    typeShown: new Map(),                     // item 35: type -> how many of them show on this chart
    timesFor: null, timesLen: -1, times: [],  // the bar times of the loaded candles (rebuilt when the array changes)
    paneW: null, paneH: null,                 // the main pane's size (ResizeObserver), null until observed
    cssW: -1, cssH: -1, bitDpr: -1,           // what the canvas is sized for
    painted: false,                           // the canvas holds something
    paneRO: null, paneROCallback: null,
    // item 37: the selected drawing's id, the one under the pointer ({id, part}), the drag in progress, a press on a
    // locked drawing (a click on it selects it), the pane the presses are wired on, a redraw asked for (requestRedraw)
    selected: null, hover: null, drag: null, press: null, wired: null, dirty: false, redraw: null,
    forImage: false,                          // the chart image is being taken: no handles, no line being placed
    hoursFor: null, hoursBars: null, hours: null,   // fix round 1: the day's hours of this meta / these bars (dayHours)
    dispose(){ this.paneRO?.disconnect(); this.paneRO = null; this.drag = null; },
  };
  L.redraw = frameCoalescer(() => { if(L.dirty && !inst.disposed) redrawDrawings(inst); });
  return L;
});
export function registerDrawingType(type, spec){ for(const inst of charts()) my(inst).typeShown.delete(type); if(spec) types.set(type, spec); else types.delete(type); }
/** Item 37: the hooks a drawing type registered (null for the engine's own: trend, hline). */
export const drawingType = type => types.get(type) || null;
/* Item 36 part 2: layers another module paints on this overlay, UNDER the drawings, that are no drawings (nothing stored,
   undone or hit-tested here): the volume profile (js/volume-profile.js). id -> {active(inst) (anything to paint on that
   chart now), paint(ctx, {w, h, pal, chart}) (CSS px), flush?(inst) (bring what it paints up to date at once: before the
   chart image is taken)}. So it is in the chart image (item 4) as the drawings are. */
const layers = new Map();
export function registerOverlayLayer(id, spec){ if(spec) layers.set(id, spec); else layers.delete(id); }
/** { "SYM": [ drawing, ... ] } (plan 4.3 `drawings`), the live document's section. */
const drawStore = () => { const d = getDoc(); if(!d.drawings || typeof d.drawings !== "object") d.drawings = {}; return d.drawings; };
/** Item 37 fix round 1: what chart `inst` holds half made (a drawing's points clicked so far, Shift+drag's measure)
    belongs to the symbol it was started on. Another symbol on that chart (the watchlist, the keys, the search, an
    Import: every path, so it is checked where it is read) drops it: the next click never makes a drawing whose first
    point is the old symbol's bar and price, and the old measure never comes back with its symbol. */
function dropStale(inst){
  const L = my(inst), sym = inst.model.symbol;
  if(L.pending && L.pending.sym !== sym){ L.pending = null; L.cross = null; }
  if(L.measure && L.measure.sym !== sym) L.measure = null;
  return L;
}
/** Item 37 fix round 1: chart `inst` is loading a view (loader.js loadChart, every symbol change): what it holds half made
    for another symbol goes now, not when it is next read, so a switch away and straight back (before a frame is drawn,
    or in a hidden tab) does not bring it back. */
export function dropHalfMade(inst){
  if(!inst || inst.disposed) return;
  const L = my(inst), had = !!(L.pending || L.measure);
  dropStale(inst);
  if(had && !(L.pending || L.measure)) requestRedraw(inst);
}
/** A drawing's first point is placed on chart `inst` (its preview follows the crosshair). Item 37 part 2: any kind's. */
export const hasPendingTrend = inst => !!inst && !!dropStale(inst).pending;
/** Item 37 part 2: does chart `inst`'s overlay follow the crosshair now (legend.js asks it on each crosshair frame): a
    drawing being placed, or a kind's tool armed with the magnet on (its ring shows where a click would land)? */
export const wantsCross = inst => !!inst && (!!dropStale(inst).pending || (isKind(tool) && magnetNow(inst, null)));

/* Item 37 part 2: the rail's two switches (js/draw-rail.js, from the settings drawMagnet / drawStay). */
const drawOpts = { magnet: false, stay: false };
export function setDrawOptions(patch = {}){
  for(const k of ["magnet", "stay"]) if(k in patch) drawOpts[k] = !!patch[k];
  for(const inst of charts()) requestRedraw(inst);
}
export const drawOptions = () => ({ ...drawOpts });
/* Item 37 part 2: the text editor (js/draw-ui.js): fn(inst, {id (null: a new label), t, price, x, y, text}). Without one
   (a test page) a new label says "Text". */
let textEditor = null;
export function setTextEditor(fn){ textEditor = typeof fn === "function" ? fn : null; }
/* Item 37 part 2: the notes' bubbles (js/notes.js): {at(inst, x, y) -> note id | null, preview(inst, id, t | null), drop(inst,
   id, t) (stored), click(inst, id)}. */
let noteHooks = null;
export function setNoteHooks(h){ noteHooks = h && typeof h.at === "function" ? h : null; }
/** Item 30: a drawing tool is armed (the next click on the chart is its). */
export const isToolArmed = () => tool !== "cross";
/** Item 37: the tool armed now ("cross": none). */
export const armedTool = () => tool;
/* Item 34: tools whose click another module takes (the text note: js/notes.js; it is no drawing of
   this store): id -> fn({time (exchange-local s of the clicked bar), barTime, symbol}).
   Item 35: the click's pane position {x, y} and its price as drawn (`price`) too. opts.needsBar false:
   a click beside the bars counts (time and barTime are null then); opts.cancel(next): the tool was
   put down without a click (Escape, another tool: its id). */
const clickTools = new Map();
export function setToolHandler(id, fn, opts = {}){ if(typeof fn === "function") clickTools.set(id, { needsBar: true, cancel: null, ...opts, fn }); else clickTools.delete(id); }

/* Item 37: who wants to hear that the drawings or the selection changed (the floating toolbar, the object list). */
const listeners = new Set();
export function onDrawingsChange(fn){ listeners.add(fn); return () => listeners.delete(fn); }
let telling = false;
function tell(){
  if(telling || !listeners.size) return;
  telling = true;
  queueMicrotask(() => { telling = false; for(const fn of [...listeners]){ try{ fn(); }catch(e){ console.error(e); } } });
}

/** Chart `inst`'s symbol's drawings (all timeframes). Read-only: an empty result is a fresh array,
    so looking never adds an empty list to the saved document. */
export const symbolDrawings = inst => drawStore()[inst.model.symbol] || [];
const listFor = sym => { const s = drawStore(); return s[sym] || (s[sym] = []); };
function saveDrawings(){
  const s = drawStore();
  for(const k of Object.keys(s)) if(!Array.isArray(s[k]) || !s[k].length) delete s[k];
  commit();
  tell();
}
/** Item 37: does drawing `d` show on chart `inst` now (its timeframe's, not hidden)? Item 39 part 2: a drawing made in a
    layout cell while the layout's drawing sync was off (`d.cell`) shows only in that cell while there are several and
    the sync is still off (one chart, or the sync on: everywhere, as every other drawing of its symbol). */
export const showsOn = (inst, d) => !!d && !d.hidden && visibleOn(d, inst.model.interval) && cellShows(inst, d);
const cellShows = (inst, d) => !d.cell || d.cell === inst.id || charts().length < 2 || syncOn("drawings");
/** Item 39 part 2: the cell a new drawing on chart `inst` belongs to (only while several charts are on the page and the
    layout's drawing sync is off), or null. */
const cellOf = inst => charts().length > 1 && !syncOn("drawings") ? inst.id : null;
const shown = inst => symbolDrawings(inst).filter(d => showsOn(inst, d));

/** After a load on chart `inst`: correct migrated legacy anchors (intraday lines with a certain save offset on
    any interval; the rest against the bars of their own interval, see fixLegacyTrend). */
export function fixLegacyForView(inst){
  const m = inst.model;
  const list = drawStore()[m.symbol]; if(!list || !list.some(d => d.legacyIv)) return;
  const { list: fixed, changed } = fixLegacyDrawings(list, { interval: m.interval, bars: m.candles,
    tz: m.meta?.exchangeTimezoneName, gmtoffset: m.meta?.gmtoffset, now: Date.now() / 1000 });
  if(changed){ drawStore()[m.symbol] = fixed; saveDrawings(); }
}

/** Chart `inst`'s horizontal lines' prices on its price axis, each in its colour (item 37: the lines are this overlay's;
    one being dragged is labelled where it is now). Also after a load: the object list hears it. */
export function rebuildPriceLines(inst){
  inst.view.setPriceLines(shown(inst).filter(d => d.type === "hline").map(d => {
    const l = liveDrawing(inst, d);
    return { price: l.price, color: inkOf(l, null) };
  }));
  tell();
}

/* bar times of the loaded candles, for projecting anchors (rebuilt when the array changes) */
function barTimes(inst){
  const L = my(inst), cs = inst.model.candles;
  if(cs !== L.timesFor || cs.length !== L.timesLen){ L.timesFor = cs; L.timesLen = cs.length; L.times = cs.map(c => c.time); }
  return L.times;
}
// a model's candles belong to its interval/symbol only once the load finished (loadedSeq); while a
// load is in flight, or after one failed, they are the previous view's bars: project nothing.
const viewReady = inst => inst.model.loadedSeq === inst.model.loadSeq;
/** Item 37 fix round 1: the hours of chart `inst`'s trading day (drawing-model.js sessionHours; the extended hours' when
    its bars show them), kept until its meta or bars change. */
function dayHours(inst){
  const L = my(inst), m = inst.model.meta, cs = inst.model.candles;
  if(L.hoursFor !== m || L.hoursBars !== cs || L.hoursIv !== inst.model.interval){
    L.hoursFor = m; L.hoursBars = cs; L.hoursIv = inst.model.interval;
    L.hours = sessionHours(m, Array.isArray(cs) && cs.some(c => c && c.ext), inst.model.interval);   // fix round 2: 1m / 2m to the meta's end
  }
  return L.hours;
}
/** Final audit A1: the trading calendar of chart `inst`'s symbol, the one a line's alert counts on (alerts-model.js
    lineCalendar from its meta: crypto every day, a future's trade dates from 18:00 New York the evening before with the
    US holidays out, FX every weekday, a US stock, ETF or index without the US exchanges' holidays and with their early
    closes), kept until its meta changes. */
function calendarOf(inst){
  const L = my(inst), m = inst.model.meta;
  if(L.calFor !== m || L.calSym !== inst.model.symbol){
    L.calFor = m; L.calSym = inst.model.symbol;
    L.cal = lineCalendar({ symbol: inst.model.symbol, type: m?.instrumentType || null, tz: m?.exchangeTimezoneName || null, hours: sessionHours(m) });
  }
  return L.cal;
}
/** How anchors off chart `inst`'s loaded bars are extrapolated (drawing-model.js anchorIndex): its calendar (final audit
    A1: the alert's, calendarOf; it says which days have bars, the early closes and a future's trade dates) and its
    day's hours. */
const projOpts = inst => ({ rollWeekend: rollsWeekend(inst.model.meta), cal: calendarOf(inst), session: dayHours(inst) });
const project = (inst, t) => viewReady(inst)
  ? projectAnchor(t, barTimes(inst), inst.model.interval, { rollWeekend: rollsWeekend(inst.model.meta) })
  : null;
/** Item 35: the bar (chart time) a stored anchor falls on in chart `inst`'s view on screen, or null; the bars'
    times (ascending; empty while the bars are not this view's). */
export const projectBar = (inst, t) => project(inst, t);
export const viewTimes = inst => viewReady(inst) ? barTimes(inst) : [];
export const isViewReady = inst => viewReady(inst);
/** Item 35: chart `inst`'s symbol's drawings of `type` that show on its timeframe (item 37: and are not hidden). */
export const shownOfType = (inst, type) => shown(inst).filter(d => d && d.type === type);
/** Item 17: the y on chart `inst` of a stored (as traded) price anchored to the bar at chart time `barTime`. */
export const anchorY = (inst, barTime, price) => inst.view.priceToY(price * inst.view.factorAt(barTime));
/** Item 17: the price to store for a point clicked on chart `inst` at price `shown` on the bar at chart time `barTime`. */
export const storedPrice = (inst, barTime, shown) => shown / (barTime == null ? 1 : inst.view.factorAt(barTime));

/* ---------------- item 37: anchors on and off the loaded bars ---------------- */
/** The logical index of stored anchor `t` on chart `inst` (a bar's index, or extrapolated off the loaded bars), or null
    (no bars of this view). */
export function anchorLogical(inst, t){
  if(!viewReady(inst)) return null;
  return anchorIndex(t, barTimes(inst), inst.model.interval, projOpts(inst));
}
/** The dividend factor an anchor off the loaded bars is drawn with: the nearest end bar's. */
function edgeFactor(inst, t){
  const times = barTimes(inst); if(!times.length) return 1;
  const first = toLocalEpoch(times[0]);
  return (t < first ? inst.view.factorAt(times[0]) : inst.view.factorAt(times[times.length - 1])) || 1;
}
/** Where stored anchor (t, price as traded) is on chart `inst`'s pane: {x, y, bar (chart time, null off the bars), f
    (its dividend factor)}, or null. A bar of the data is placed by the library (timeToX); an anchor off the loaded
    bars, or one the library has no coordinate for, by its logical index (view.indexToX: extrapolated). */
export function anchorPoint(inst, t, price){
  const view = inst.view, bar = project(inst, t);
  let x = bar != null ? view.timeToX(bar) : null, f = bar != null ? view.factorAt(bar) || 1 : null;
  if(x == null){
    const i = anchorLogical(inst, t);
    x = i == null || typeof view.indexToX !== "function" ? null : view.indexToX(i);
    if(x != null && !Number.isFinite(x)) x = null;
    if(f == null) f = edgeFactor(inst, t);
  }
  if(x == null) return null;
  const y = view.priceToY(price * f);
  return y == null ? null : { x, y, bar, f };
}
/** The dividend factor stored anchor `t` is drawn with on chart `inst` (anchorPoint's). */
function factorOf(inst, t){
  const bar = project(inst, t);
  return bar != null ? inst.view.factorAt(bar) || 1 : edgeFactor(inst, t);
}
/* Item 37 fix round 2: what a line an alert can follow was placed or last moved on (drawing-store.js drawnOn), so the
   alert follows the line this chart draws (alerts-model.js linePriceAt): its interval and, intraday, how the bars fill
   a day (the extended hours' when shown, ^TNX's own hours), a log scale, the anchors' dividend factors. */
const ON_KINDS = new Set(["trend", "ray", "extended", "hray"]);
/** Drawing `d`'s drawnOn on chart `inst` now, or undefined (not such a line, an interval it cannot name). */
export function drawnOnFor(inst, d){
  if(!d || !ON_KINDS.has(d.type) || !viewReady(inst)) return undefined;
  const iv = inst.model.interval, on = { iv }, sh = dayShapeOf(barTimes(inst), iv, dayHours(inst), calendarOf(inst));   // final audit A3 fix round 1: one season's day
  if(sh){ on.open = sh.open; on.slots = sh.slots; if(sh.len) on.len = sh.len; if(sh.grid) on.grid = sh.grid; }
  if(inst.view.scaleInfo?.()?.mode === "log") on.log = true;
  Object.assign(on, factorsFor(inst, d));
  const n = barsBetweenAnchors(inst, d);
  if(n != null) on.n = n;
  return cleanDrawnOn(on) || undefined;
}
/** Final audit A1 fix round 2: two-point line `d`'s bars from its first anchor to its second on chart `inst`, as it
    draws them (their logical indexes: anchorLogical; drawnOn.n), or null (not such a line, no bars, one bar). So its
    alert climbs by this chart's bars between the anchors where Yahoo left bars out on some days only (AAPL's scattered
    pre-market: the clock alone counted 12 bars where the chart had 10, a slope 20% off). */
function barsBetweenAnchors(inst, d){
  if(!d || d.type === "hray" || !Number.isFinite(d.t1) || !Number.isFinite(d.t2)) return null;
  const i1 = anchorLogical(inst, d.t1), i2 = anchorLogical(inst, d.t2);
  if(!Number.isFinite(i1) || !Number.isFinite(i2)) return null;
  const n = Math.round((i2 - i1) * 1e4) / 1e4;
  return n === 0 ? null : n;
}
/** Final audit A1: line `d`'s dividend factors on chart `inst` now ({f1, f2} where not 1) and, when total-return bars
    are drawn, `fd`: the day of the latest data they are relative to (the meta's last trade, else the last bar's day). */
function factorsFor(inst, d){
  const out = {}, ts = d.type === "hray" ? [d.t] : [d.t1, d.t2];
  ts.forEach((t, k) => { const f = Number.isFinite(t) ? factorOf(inst, t) : 1; if(f !== 1) out["f" + (k + 1)] = f; });
  if(inst.view.totalReturnInfo?.()?.shown){ const fd = factorDay(inst); if(fd) out.fd = fd; }
  return out;
}
/** Fix round 1 (refreshDrawnOn): total-return line `d`'s factors relative to chart `inst`'s latest day now, from what
    it stores (`on`): an anchor on the loaded bars the factor the chart draws it with; one off them (before a D chart's
    2 years at 1Y) its stored factor times the chart's factor on the day it was relative to (drawnOn.fd), when that day
    is on the loaded bars; null when it cannot be told (such an anchor without that day: the line is left as it is). */
function factorsNow(inst, d, on){
  const out = {}, ts = d.type === "hray" ? [d.t] : [d.t1, d.t2], times = barTimes(inst);
  const last = times.length ? toLocalEpoch(times[times.length - 1]) : null;
  let g;
  for(let k = 0; k < ts.length; k++){
    const t = ts[k];
    let f = 1;
    // fix round 2: an anchor past the last bar the factor the chart draws it with (the last bar's), not its stored one
    // carried to today: no dividend has gone ex after its day yet
    if(Number.isFinite(t) && (project(inst, t) != null || (last != null && t > last))) f = factorOf(inst, t);
    else if(Number.isFinite(t)){
      if(g === undefined) g = factorOnDay(inst, on.fd);
      if(g == null) return null;
      f = (on["f" + (k + 1)] || 1) * g;
    }
    if(f !== 1) out["f" + (k + 1)] = f;
  }
  const fd = factorDay(inst);
  if(fd) out.fd = fd;
  return out;
}
/** Fix round 2: stored anchor `t` lies within loaded bars `times` (from the first bar's time to the last one's). */
function onLoaded(times, t){
  if(!Number.isFinite(t) || !times.length) return false;
  const a = toLocalEpoch(times[0]), b = toLocalEpoch(times[times.length - 1]);
  return a != null && b != null && t >= a && t <= b;
}
/** The dividend factor chart `inst` draws day `fd` ("YYYY-MM-DD") with now (its bar on or before that day's), or null
    when that day is not on its loaded D / W / M bars. */
function factorOnDay(inst, fd){
  const times = barTimes(inst);
  if(typeof fd !== "string" || !times.length || typeof times[0] !== "string" || fd < times[0]) return null;
  let i = 0, j = times.length - 1, at = 0;
  while(i <= j){ const m = (i + j) >> 1; if(times[m] <= fd){ at = m; i = m + 1; } else j = m - 1; }
  return inst.view.factorAt(times[at]) || 1;
}
function factorDay(inst){
  const m = inst.model.meta || {}, rmt = m.regularMarketTime, cs = inst.model.candles || [];
  if(Number.isFinite(rmt)){ const off = tzOffsetAt(rmt, m.exchangeTimezoneName); return dateStr(rmt + (off ?? (Number.isFinite(m.gmtoffset) ? m.gmtoffset : 0))); }
  const last = cs[cs.length - 1];
  return typeof last?.time === "string" ? last.time : null;
}
/** Final audit A1: after a load (or new dividend factors) on chart `inst`, the lines of its symbol drawn on its interval
    take what this chart now shows, so their alerts follow the line it draws: (a) intraday, a day of bars measured on
    two or more full days, when the stored one (the same first bar of the day) differs by more than a bar a day or by
    a bar's length (lines saved with the old 04:00-20:00 extended day, 192 5m bars, take Yahoo's 177-180; fix round 1:
    or where in the day its bars are, drawnOn.grid; that old day from one full day too); (b) D / W / M with total return
    drawn, a line drawn with it (factors or `fd`) whose factors the chart now draws otherwise (a dividend gone ex since;
    a line saved before `fd` existed takes one; fix round 1: an anchor off the loaded bars keeps its own factor, carried
    to the chart's day by the chart's factor on `fd`, and without that day the line is left as it is: factorsNow; fix
    round 2: one past the last bar the last bar's factor, as drawn); (c) fix round 2: a two-point line with both anchors
    on these bars, the bars between them as this chart counts them (drawnOn.n). Not an action: no history entry. */
export function refreshDrawnOn(inst){
  if(!inst || !viewReady(inst)) return false;
  const list = drawStore()[inst.model.symbol];
  if(!Array.isArray(list) || !list.length) return false;
  const iv = inst.model.interval, times = barTimes(inst), step = IV_SECONDS[iv];
  const cal = calendarOf(inst);
  const sh = step ? dayShapeOf(times, iv, dayHours(inst), cal) : null, days = sh ? shapeDays(times, iv, dayHours(inst), cal) : 0;
  // fix round 1: the old day widened to the meta's extended hours (to 20:00: 960 1m bars) is replaced from one full day
  // too (a 1m chart's 2 days hold one at most)
  // fix round 2: or any day so stored (no len, no grid: never measured on a full day) that ends half an hour or more
  // from the one this chart measures (the 1m day fix round 1 widened to 19:00: 900 bars, where Yahoo's run to 19:59)
  const ext = cal.ext, shEnd = sh ? sh.open + (sh.len || sh.slots * step) : null;
  const wide = on => !on.len && !on.grid && ((!!ext && on.open + on.slots * step >= ext.open + ext.len) || Math.abs(on.open + on.slots * step - shEnd) >= 1800);
  const tr = !step && !!inst.view.totalReturnInfo?.()?.shown;
  let changed = false;
  for(const d of list){
    const on = d && ON_KINDS.has(d.type) ? cleanDrawnOn(d.drawnOn) : null;
    if(!on || on.iv !== iv) continue;
    let next = null;
    if(sh && on.slots && on.open === sh.open && (days >= 2 || (days >= 1 && wide(on)))){
      const len = on.len || on.slots * step, curLen = sh.len || sh.slots * step;
      if(Math.abs(sh.slots - on.slots) > 1 || Math.abs(curLen - len) >= step || JSON.stringify(on.grid || null) !== JSON.stringify(sh.grid || null)){
        next = { ...on, slots: sh.slots }; delete next.len; delete next.grid;
        if(sh.len) next.len = sh.len;
        if(sh.grid) next.grid = sh.grid;
      }
    }
    if(tr && (on.fd || on.f1 || on.f2)){
      const now = factorsNow(inst, d, on), moved = !!now && ["f1", "f2"].some(k => !sameFactor(now[k] || 1, on[k] || 1));
      if(now && (moved || !on.fd)){ next = { ...(next || on) }; delete next.f1; delete next.f2; delete next.fd; Object.assign(next, now); }
    }
    // (c) fix round 2: a two-point line's bars between its anchors (drawnOn.n), when both are on these bars and this
    // chart counts the same kind of day (a line saved before n existed takes one; one drawn past the last bar then,
    // across bars Yahoo left out, the bars it has now)
    if(d.type !== "hray" && (sh ? sh.open === on.open : on.slots == null) && onLoaded(times, d.t1) && onLoaded(times, d.t2)){
      const n = barsBetweenAnchors(inst, d);
      if(n != null && !(Number.isFinite(on.n) && Math.abs(n - on.n) < 0.5)) next = { ...(next || on), n };
    }
    const clean = next ? cleanDrawnOn(next) : null;
    if(clean && JSON.stringify(clean) !== JSON.stringify(on)){ d.drawnOn = clean; changed = true; }
  }
  if(changed) saveDrawings();
  return changed;
}
/** Item 37 fix round 2: line `d` of symbol `sym` on a chart showing the bars it was drawn on (that symbol, drawnOn's
    interval, a day of bars from the same time, its bars loaded): {i1, i2 (its anchors' logical indexes, as that chart draws them), iLast,
    tLast (the last bar's index and exchange-local time)}, or null. alerts-model.js linePriceAt then follows the line on
    screen bar for bar (Yahoo has no bar where nothing traded: a thin stock's extended hours, a future's holidays). */
export function lineOnBars(sym, d){
  const on = cleanDrawnOn(d?.drawnOn);
  if(!on || !Number.isFinite(d.t1) || !Number.isFinite(d.t2)) return null;
  for(const inst of chartsShowing(sym)){
    if(inst.model.interval !== on.iv || !viewReady(inst)) continue;
    const times = barTimes(inst), sh = dayShapeOf(times, on.iv, dayHours(inst), calendarOf(inst));
    // the same kind of day (its first bar's time: the extended hours' 04:00 or the session's open); how many bars a day
    // it holds may differ with the days loaded, which only the clock past the last bar reads
    if(!times.length || (sh ? sh.open !== on.open : on.slots != null)) continue;
    const i1 = anchorLogical(inst, d.t1), i2 = anchorLogical(inst, d.t2), tLast = toLocalEpoch(times[times.length - 1]);
    if(i1 != null && i2 != null && tLast != null) return { i1, i2, iLast: times.length - 1, tLast };
  }
  return null;
}
/** What a pane point stands for on chart `inst`: {t (the anchor to store: a bar's exchange-local time, or beyond the
    bars the time its logical index stands for), bar (chart time | null), f (the factor a price there is drawn with)},
    or null. */
export function timeAtX(inst, x){
  if(!viewReady(inst)) return null;
  const view = inst.view, bar = view.xToTime(x);
  if(bar != null){ const t = toLocalEpoch(bar); if(t != null) return { t, bar, f: view.factorAt(bar) || 1 }; }
  const i = typeof view.xToIndex === "function" ? view.xToIndex(x) : null;
  const times = barTimes(inst);
  if(i == null || !times.length) return null;
  const k = Math.round(i);
  if(k >= 0 && k < times.length) return { t: toLocalEpoch(times[k]), bar: times[k], f: view.factorAt(times[k]) || 1 };
  const t = indexTime(k, times, inst.model.interval, projOpts(inst));
  return t == null ? null : { t, bar: null, f: edgeFactor(inst, t) };
}
/** The stored time `k` bars after anchor `t` on chart `inst` (k < 0: before), or null. */
export function shiftAnchor(inst, t, k){
  const i = anchorLogical(inst, t);
  if(i == null) return null;
  return k ? indexTime(Math.round(i) + k, barTimes(inst), inst.model.interval, projOpts(inst)) : t;
}
/** px between two bars on chart `inst`, or null. */
export function barSpacing(inst){
  const v = inst.view;
  if(typeof v.indexToX !== "function") return null;
  const a = v.indexToX(0), b = v.indexToX(1);
  return a != null && b != null && b > a ? b - a : null;
}
/** Item 37 part 2: the x of stored time `t` on chart `inst` (a vertical line: no price), as anchorPoint places it. */
function anchorX(inst, t){
  const view = inst.view, bar = project(inst, t);
  let x = bar != null ? view.timeToX(bar) : null;
  if(x == null){ const i = anchorLogical(inst, t); x = i == null || typeof view.indexToX !== "function" ? null : view.indexToX(i); }
  return x != null && Number.isFinite(x) ? x : null;
}
/** A stored time in words on chart `inst`: its day, with the clock for an intraday time ("2026-11-20 14:30"). Fix round
    1: the clock in the display time zone (item 43: Local / UTC read 11:30 for New York's 14:30 in Seattle), as the time
    axis under it; a day stays its date (the axis's dates are the exchange's days). */
function whenWords(inst, t){
  if(!Number.isFinite(t)) return "";
  if(t % 86400 === 0) return dateStr(t);
  const w = typeof inst.view.wallOf === "function" ? inst.view.wallOf(t) : t, s = Number.isFinite(w) ? w : t;
  return `${dateStr(Math.floor(s / 86400) * 86400)} ${new Date(s * 1000).toISOString().slice(11, 16)}`;
}
/** Item 37 part 2: the environment the kinds of js/draw-kinds.js are drawn and pressed in on chart `inst` (plot W x H). */
function envOf(inst, W, H, pal = null){
  const view = inst.view, L = my(inst), hint = inst.model.meta?.priceHint;
  const y = p => { const v = Number.isFinite(p) ? view.priceToY(p) : null; return v == null || !Number.isFinite(v) ? null : v; };
  return { W, H, pal: pal || T(), boxes: L.boxes,
    pt: (t, p) => Number.isFinite(t) && Number.isFinite(p) ? anchorPoint(inst, t, p) : null,
    tx: t => Number.isFinite(t) ? anchorX(inst, t) : null,
    py: y, toY: y,
    toP: v => { const p = Number.isFinite(v) ? view.yToPrice(v) : null; return p == null || !Number.isFinite(p) ? null : p; },
    idx: t => anchorLogical(inst, t),
    fmt: P => fmtPrice(P, pricePrec(P, hint)),
    when: t => whenWords(inst, t) };
}
/** Item 37 part 2: the real bar (O / H / L / C as drawn: total-return bars when shown, never Heikin-Ashi) at chart time
    `bar` on chart `inst`, or null. */
function realBar(inst, bar){
  const v = inst.view, i = bar == null || typeof v.indexOfTime !== "function" ? -1 : v.indexOfTime(bar);
  return i >= 0 && typeof v.barAt === "function" ? v.barAt(i) || null : null;
}
/** Item 37 part 2: what pane point (x, y) of chart `inst` stands for as an anchor: {t (null for x null), p (as traded),
    P (as drawn), bar, f} or null. `snap`: the magnet (the bar's nearest O / H / L / C). x null: the pointer's last x
    picks the bar the magnet reads (a price line dragged), and no time is given. */
function atPoint(inst, x, y, snap){
  const view = inst.view, px = x ?? my(inst).px;
  const a = Number.isFinite(px) ? timeAtX(inst, px) : null;
  if(x != null && !a) return null;
  let P = y == null ? null : view.yToPrice(y);
  if(y != null && (P == null || !Number.isFinite(P))) return null;
  if(snap && P != null && a && a.bar != null){ const b = realBar(inst, a.bar); if(b) P = snapToBar(P, b); }
  const f = a?.f || 1;
  return { t: x == null ? null : a.t, p: P == null ? null : P / f, P, bar: a?.bar ?? null, f };
}
/** Is the magnet on for an event (its Ctrl key; the last pointer event's for none)? */
const magnetNow = (inst, e) => magnetFor(drawOpts.magnet, e ? !!e.ctrlKey : !!my(inst).ctrl);

/* Item 51: the overlay canvas.
   - Its size is the main pane's, as the ResizeObserver last reported it (observePaneSize), so a
     redraw never reads layout; the canvas is resized only when that size or the pixel ratio
     really changed (assigning canvas.width clears and reallocates it).
   - With no drawing on this view and none being placed there is nothing to draw: the canvas is
     cleared once if it held something, and later calls return at once. */
/** Measurement hook: redraw calls, real draws, calls that had nothing to draw, canvas resizes (every chart's). */
export const drawStats = { calls: 0, draws: 0, skipped: 0, resizes: 0 };

/** Item 37: drawing `d` as it is shown on chart `inst` now (a drag in progress there moves it). */
export function liveDrawing(inst, d){
  const drag = inst ? my(inst).drag : null;
  return drag && drag.patch && d && d.id === drag.id ? { ...d, ...drag.patch } : d;
}
/** Item 37: is drawing `id` the selected one on chart `inst`? */
export const isSelected = (inst, id) => !!inst && my(inst).selected === id;
const coarse = () => { try{ return typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches; }catch{ return false; } };
/** The plot's width and height on chart `inst` (CSS px; the axes left out), else the overlay's. */
const plotOf = (inst, w, h) => inst.view.plotSize?.() || { width: w, height: h };
/** A trend line's two points on chart `inst` now: {x1, y1, x2, y2}, or null. */
function trendGeom(inst, d){
  const a = anchorPoint(inst, d.t1, d.p1), b = anchorPoint(inst, d.t2, d.p2);
  return a && b ? { x1: a.x, y1: a.y, x2: b.x, y2: b.y } : null;
}
/** A horizontal line's y on chart `inst` now (no factor: it has no bar), or null. */
function hlineY(inst, d){
  const y = inst.view.priceToY(d.price);
  return y == null || !Number.isFinite(y) ? null : y;
}
/** A handle at (x, y): filled with the chart's background under the pointer, with the drawing's colour when selected
    (bigger under a finger, whose 40 px target is the hit test's). */
function handle(ctx, x, y, pal, ink, sel, big){
  ctx.fillStyle = sel ? ink : pal.bg; ctx.strokeStyle = sel ? pal.bg : ink; ctx.lineWidth = sel ? 1.6 : 1.4; ctx.setLineDash([]);
  ctx.beginPath(); ctx.arc(x, y, big ? 6 : sel ? 4.6 : 3.6, 0, 7); ctx.fill(); ctx.stroke();
}
/** Item 37 part 2: kind drawing `d` (as shown now) painted with `look`. */
function paintKind(ctx, E, d, g, look){
  ctx.strokeStyle = look.ink; ctx.lineWidth = look.lw; ctx.setLineDash(look.dash);
  KIND_IMPL[d.type].paint(ctx, E, d, g, look);
}
/** Item 37 part 2: the anchor the crosshair event `cp` stands for on chart `inst` ({t, p, P, bar, f, x, y}: the magnet's
    price when it is on), or null. */
function crossPoint(inst, cp){
  if(!cp || !cp.point) return null;
  const view = inst.view, snap = magnetNow(inst, null);
  let a = null;
  if(cp.time != null){ const t = toLocalEpoch(cp.time); if(t != null) a = { t, bar: cp.time, f: view.factorAt(cp.time) || 1 }; }
  if(!a) a = timeAtX(inst, cp.point.x);
  if(!a) return null;
  let P = view.yToPrice(cp.point.y);
  if(P == null || !Number.isFinite(P)) return null;
  if(snap && a.bar != null){ const b = realBar(inst, a.bar); if(b) P = snapToBar(P, b); }
  return { t: a.t, p: P / (a.f || 1), P, bar: a.bar, f: a.f || 1 };
}
/** Item 37 part 2: the drawing being placed on chart `inst` with its next point at `cur` (its preview), or null. */
function placingDrawing(inst, pending, cur){
  const k = KINDS[pending.tool]; if(!k || !cur) return null;
  const pts = [...pending.pts, { t: cur.t, p: cur.p }];
  if(pending.tool === "channel"){
    if(pts.length < 3) return { type: "channel", ...fieldsOf("channel", pts, { dp: 0 }) };
    const i = q => anchorLogical(inst, q.t);
    return { type: "channel", ...fieldsOf("channel", pts, { dp: channelDp(pts[0].p, i(pts[0]), pts[1].p, i(pts[1]), pts[2].p, i(pts[2])) }) };
  }
  if(pts.length < k.clicks) return null;
  return { type: pending.tool, ...fieldsOf(pending.tool, pts), ...(pending.tool === "text" ? { text: "Text" } : {}) };
}

/** Redraw chart `inst`'s overlay (`cross`: the crosshair event while a trend line is being placed). Item 36 part 2:
    `opts.flush`: the layers bring what they paint up to date first (the chart image: item 37, then no selection
    handles and no line being placed are drawn). Item 37 part 2: every kind of js/draw-kinds.js; the drawing being placed
    (any kind) follows the crosshair; with the magnet on, a ring where a click would land; Shift+drag's measure. */
export function redrawDrawings(inst, cross, opts = null){
  drawStats.calls++;
  const L = dropStale(inst), view = inst.view;
  L.dirty = false;
  if(cross !== undefined) L.cross = cross;
  if(opts?.flush) L.forImage = true;                    // until imageTaken(): the library's own paint for the image redraws it too
  const image = !!L.forImage;
  const cv = inst.host("overlay");
  const ready = view.hasSeries();
  const list = ready ? shown(inst) : [];
  if(L.selected && !list.some(d => d.id === L.selected) && (ready || !symbolDrawings(inst).some(d => d.id === L.selected))){ L.selected = null; tell(); }
  const lines = list.filter(d => KIND_IMPL[d.type]);
  const others = types.size ? list.filter(d => types.has(d.type)) : [];            // item 35
  for(const [type, s] of types){
    const n = others.reduce((k, d) => k + (d.type === type ? 1 : 0), 0);
    if((L.typeShown.get(type) || 0) !== n){ L.typeShown.set(type, n); s.shown?.(n, inst); }
  }
  if(opts?.flush && ready) for(const l of layers.values()) l.flush?.(inst);
  const under = ready && layers.size ? [...layers.values()].filter(l => l.active(inst)) : [];     // item 36 part 2
  const pending = L.pending, cp = L.cross;
  const preview = ready && !image && !!pending && !!(cp && cp.point);
  // item 37 part 2: where a click of a kind's tool lands, with the magnet on; Shift+drag's measure (this symbol's)
  const ring = ready && !image && isKind(tool) && magnetNow(inst, null) && !!(cp && cp.point);
  const meas = ready && !image && L.measure && L.measure.sym === inst.model.symbol ? L.measure : null;
  if(!lines.length && !others.length && !preview && !under.length && !ring && !meas){
    if(L.painted){ const ctx = cv.getContext("2d"); ctx.setTransform(1,0,0,1,0,0); ctx.clearRect(0,0,cv.width,cv.height); L.painted = false; }
    drawStats.skipped++;
    return;
  }
  const dpr = window.devicePixelRatio||1;
  let w = L.paneW, h = L.paneH;
  if(w == null){ const host = inst.host("main"); w = host.clientWidth; h = host.clientHeight; }   // before the first observation
  if(w !== L.cssW || h !== L.cssH || dpr !== L.bitDpr){
    cv.width = w*dpr; cv.height = h*dpr; cv.style.width = w+"px"; cv.style.height = h+"px";
    L.cssW = w; L.cssH = h; L.bitDpr = dpr; drawStats.resizes++;
  }
  const ctx = cv.getContext("2d"); ctx.setTransform(dpr,0,0,dpr,0,0); ctx.clearRect(0,0,w,h);
  drawStats.draws++; L.painted = true;
  // item 42: drawings in the theme's drawing colour (--draw) unless they have their own (item 37), handles filled
  // with the chart background
  const pal = T(), theme = pal.draw;
  for(const l of under){ ctx.save(); try{ l.paint(ctx, { w, h, pal, chart: inst }); }finally{ ctx.restore(); } }   // item 36 part 2: under every drawing
  for(const d of others) types.get(d.type).paint(ctx, d, { w, h, pal, chart: inst, selected: !image && L.selected === d.id });   // item 35: zones under the lines
  const plot = plotOf(inst, w, h), W = plot.width, H = plot.height;
  const E = lines.length || preview || ring || meas ? envOf(inst, W, H, pal) : null;
  if(lines.length){
    const big = coarse();
    const marks = [];                                  // the handles, over every drawing
    ctx.save();
    ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.clip();   // never over the price or the time axis
    for(const d0 of lines){
      const d = liveDrawing(inst, d0), ink = inkOf(d, theme), lw = widthOf(d);
      const sel = !image && L.selected === d.id, hov = !image && !sel && L.hover?.id === d.id;
      const K = KIND_IMPL[d.type], g = K.geom(E, d);
      if(!g) continue;                                 // an anchor that cannot be placed at all (no bars): kept, not drawn
      // fix round 1: wholly off the plot, nothing of it is drawn (a vertical line's date chip and a range's figures are
      // kept inside the plot while some of it shows; scrolled away they floated at its edge, in the chart image too)
      if(Number.isFinite(W) && Number.isFinite(H) && !K.visible(E, d, g)) continue;
      paintKind(ctx, E, d, g, { ink, lw, dash: KINDS[d.type]?.dash ? dashOf(d.style, lw) : [], own: ink !== theme, sel, hov, preview: false });
      if(sel || hov) for(const [x, y] of K.marks(E, d, g)) if(x >= -8 && x <= W + 8 && y >= -8 && y <= H + 8) marks.push([x, y, ink, sel]);
    }
    ctx.setLineDash([]);
    for(const [x, y, ink, sel] of marks) handle(ctx, x, y, pal, ink, sel, big);
    ctx.restore();
  }
  if(meas){                                            // item 37 part 2: Shift+drag's measure, in the up / down colour
    const d = { type: "measure", t1: meas.a.t, p1: meas.a.p, t2: meas.b.t, p2: meas.b.p }, g = KIND_IMPL.measure.geom(E, d);
    if(g){ ctx.save(); if(Number.isFinite(W) && Number.isFinite(H)){ ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.clip(); }
      paintKind(ctx, E, d, g, { ink: theme, lw: 1, dash: [], own: false, sel: false, hov: false, preview: true }); ctx.restore(); }
  }
  const cur = preview || ring ? crossPoint(inst, cp) : null;
  if(preview){
    const d = placingDrawing(inst, pending, cur), g = d ? KIND_IMPL[d.type].geom(E, d) : null;
    // (the line being placed: dashed in the theme's colour, as part 1 drew a trend line's)
    if(g) paintKind(ctx, E, d, g, { ink: theme, lw: 1.4, dash: [5, 4], own: false, sel: false, hov: false, preview: true });
    ctx.setLineDash([]);
  }
  if(ring && cur){                                     // item 37 part 2: the magnet's point
    const a = anchorPoint(inst, cur.t, cur.p);
    if(a){ ctx.strokeStyle = theme; ctx.lineWidth = 1.4; ctx.setLineDash([]); ctx.beginPath(); ctx.arc(a.x, a.y, 5, 0, 7); ctx.stroke(); }
  }
}
/** Item 37: the chart image of `inst` is taken (screenshot.js, after redrawDrawings(inst, undefined, {flush: true})): the
    overlay shows the selection handles and a line being placed again. */
export function imageTaken(inst){
  if(!inst) return;
  my(inst).forImage = false;
  requestRedraw(inst);
}
/** Item 37: chart `inst`'s overlay drawn once in the next frame (a burst of calls costs one draw; none when the pane's
    own paint drew it first). `cross`: the crosshair event while a trend line is placed (its preview). */
export function requestRedraw(inst, cross){
  if(!inst || inst.disposed) return;
  const L = my(inst);
  if(cross !== undefined) L.cross = cross;
  L.dirty = true;
  L.redraw.push();
}
/** Item 51: follow the main pane's size with a ResizeObserver instead of the window's resize
    event. It also sees what the window event never did: the watchlist shown or hidden, a sub-pane
    opened or closed, the stale banner, fullscreen. Bursts (a window being dragged) are debounced:
    at most one redraw per frame while it lasts, and one more RESIZE_SETTLE_MS after the last
    change, once the library has laid its price scale out for the new size. A pixel-ratio change
    redraws the same way (the canvas is resized for it). */
export const RESIZE_SETTLE_MS = 150;
/** Chart `inst`'s overlay follows its main pane's size (main.js, for each chart on the page). Item 39 fix round 1:
    what it listens to goes with the chart (its observer with its record, the window's resize with inst.signal, the
    pixel-ratio query through inst.onDispose). */
export function observePaneSize(inst){
  if(inst.disposed) return;                  // fix round 1: no observer for a chart that is gone
  const L = my(inst), host = inst.host("main");
  const soon = frameCoalescer(() => redrawDrawings(inst));
  const settle = trailing(() => redrawDrawings(inst), RESIZE_SETTLE_MS);
  const changed = () => { if(!inst.disposed){ soon.push(); settle(); } };
  if(typeof ResizeObserver === "function"){
    L.paneROCallback = entries => {
      const r = entries[entries.length - 1].contentRect;
      const w = Math.round(r.width), h = Math.round(r.height);
      if(w === L.paneW && h === L.paneH) return;
      L.paneW = w; L.paneH = h;
      changed();
    };
    L.paneRO = new ResizeObserver(L.paneROCallback);
    L.paneRO.observe(host);
  } else window.addEventListener("resize", () => { L.paneW = L.paneH = null; changed(); }, { signal: inst.signal });
  inst.onDispose(onDprChange(changed));
}
/** Item 44: observe the main pane again with a new observer, whenever the library has just made
    its own (chart.js handlers.sizeObserved: the chart created, autoSize turned back on). Resize
    observers are told in the order they were created, and the library's (autoSize) asks for its
    repaint frame from its callback; an observer created after it asks for the overlay's redraw
    frame after that one, so on a window resize the overlay is redrawn once the chart has its new
    size, not a frame before (then again at the settle). */
export function reobservePaneSize(inst){
  const L = my(inst);
  if(!L.paneRO || typeof ResizeObserver !== "function") return;
  L.paneRO.disconnect();
  L.paneRO = new ResizeObserver(L.paneROCallback);
  L.paneRO.observe(inst.host("main"));
}
/** Item 44: chart `inst`'s main pane is now w x h (a splitter / sidebar drag measured it after resizing and
    painting the charts synchronously): redraw the overlay at that size in this frame. The pane's
    own observer then reports the same size and does nothing. */
export function syncOverlaySize(inst, w, h){
  if(!(w > 0 && h > 0)) return;
  const L = my(inst);
  L.paneW = Math.round(w); L.paneH = Math.round(h);
  redrawDrawings(inst);
}
/** Item 44 / 39: every chart on the page resized to its host and painted now, then its overlay at its main pane's size
    (a splitter, the sidebar's edge, the layout, the market strip): no frame at a stale size. */
export function resizeAllNow(){
  for(const inst of charts()){
    inst.view.resizeNow();
    const m = inst.host("main"); if(m) syncOverlaySize(inst, m.clientWidth, m.clientHeight);
  }
}
/** A drag that resizes every chart (the sidebar's edge) starts / ends: autoSize off meanwhile on every chart. */
export function beginLiveResizeAll(){ for(const inst of charts()) inst.view.beginLiveResize(); }
export function endLiveResizeAll(){ for(const inst of charts()) inst.view.endLiveResize(); }

/* ---------------- item 37: the history ---------------- */
const history = createHistory();
const clone = d => JSON.parse(JSON.stringify(d));
/* Fix round 1: an id is never given out twice. The history puts a drawing back by its id, so a new drawing never takes
   one the history (this tab's) still names; nor one an alert follows (item 30's "near a drawn line": its line deleted,
   it must not start following another), nor one given out here before. Another window does not know this one's
   history: a drawing put back whose id it gave away meanwhile comes back under a new id (applyOps' freshId).
   Fix round 2: nor one any window gave out before (the document's doc.drawSeq, drawing-store.js drawSeqOf: raised here
   and by every change, keepSeq), so another window, or this one after a reload, never gives a new drawing the id of
   one deleted here (whose Undo would then act on the new one). */
let lastIssued = null;
function freshId(){
  const doc = getDoc(), taken = [...history.ids()], alerts = doc.alerts, seq = drawSeqOf(doc);
  if(Array.isArray(alerts)) for(const a of alerts){ const id = a?.params?.drawing; if(typeof id === "string") taken.push(id); }
  if(lastIssued) taken.push(lastIssued);
  if(seq) taken.push("d" + seq);
  lastIssued = nextId(drawStore(), taken);
  doc.drawSeq = Math.max(seq, idNum(lastIssued));          // saved with the change that uses it
  return lastIssued;
}
/** Fix round 2: the document's highest id given out (doc.drawSeq) is at least the highest id of `list` (a symbol's
    drawings before a change: a drawing deleted now, also one drawn before this was kept, keeps its number). */
function keepSeq(list){ const doc = getDoc(), n = highestIdNum(list); if(n > drawSeqOf(doc)) doc.drawSeq = n; }
/** Drawing `d`'s words ("trend line", "price line at 174.12", "long position at 140.00"). */
export function drawingName(d, inst = null){
  const own = d ? types.get(d.type) : null;
  return drawingWords(d, { fmt: p => fmtPrice(p), own: own ? x => own.name(x, inst || charts()[0] || null) : null });
}
/** Change `sym`'s drawings with fn(list) (edit it in place, or return a new list) as ONE action of the history,
    named `label` ("moved trend line"): saved, every chart showing `sym` redrawn. Returns the entry, or null when
    nothing changed. */
function change(sym, label, fn){
  const s = drawStore(), before = clone(s[sym] || []);
  const list = s[sym] ? s[sym] : (s[sym] = []);
  const out = fn(list);
  if(Array.isArray(out)) s[sym] = out;
  const ops = diffLists(before, s[sym]);
  if(!ops.length){ if(!s[sym].length) delete s[sym]; return null; }
  keepSeq(before);
  const entry = { sym, label, ops, at: Date.now() };
  history.push(sym, entry);
  saveDrawings(); redrawSymbol(sym);
  return entry;
}
/** Every chart showing `sym`: its axis labels and its overlay drawn again (its drawings changed). */
function redrawSymbol(sym){ for(const c of chartsShowing(sym)){ rebuildPriceLines(c); redrawDrawings(c); } }
/** The history entry `e` undone (dir -1) or done again (dir 1) on its symbol's list. False when nothing of it applied.
    Fix round 1: a drawing put back under a new id (its own was given away by another window) is that id in every entry
    of its symbol from then on, `e` too (also when an Undo toast took it out of the stacks).
    Fix round 2: only in the entries about IT (history.rename's `about`: those made before `e` when `e`, its deletion,
    is undone; those made after `e` when `e`, its drawing, is done again). An entry of this window about the other
    window's drawing that holds the old id now (a recolour of it after the deletion) keeps naming that one, so its Undo
    never overwrites ours. */
function replay(e, dir){
  const s = drawStore(), prev = s[e.sym] || [], before = JSON.stringify(prev);
  s[e.sym] = applyOps(prev, e.ops, dir, { freshId, renamed: (from, to) => history.rename(e.sym, from, to, { about: e, dir }) });
  if(JSON.stringify(s[e.sym]) === before){ if(!s[e.sym].length) delete s[e.sym]; return false; }
  keepSeq(prev);
  saveDrawings(); redrawSymbol(e.sym);
  return true;
}
/** What an undone / redone entry was, in words for its toast. */
function entryWords(e, dir, inst){
  const adds = e.ops.every(o => !o.before), dels = e.ops.every(o => !o.after);
  const one = e.ops.length === 1 ? (e.ops[0].after || e.ops[0].before) : null;
  const name = one ? drawingName(one, inst) : `${e.ops.length} drawings`;
  if((adds && dir < 0) || (dels && dir > 0)){
    const off = one && inst && dir < 0 ? offView(inst, one) : false;
    return `Removed ${name}` + (off ? " (not visible on this view)" : "");
  }
  if((dels && dir < 0) || (adds && dir > 0)) return `Put back ${name}`;
  return `${dir < 0 ? "Undone" : "Redone"}: ${e.label}`;
}
/** Can drawing `d` not be seen on chart `inst`'s view (another timeframe's, hidden, wholly off the loaded bars)? */
function offView(inst, d){
  const own = types.get(d.type);
  if(!visibleOn(d, inst.model.interval) || !!d.hidden) return true;
  if(KIND_IMPL[d.type]){                               // item 37: drawn while a part of it is on the bars in view (part 2: any kind)
    const p = inst.view.plotSize?.(), E = viewReady(inst) ? envOf(inst, p?.width, p?.height) : null;
    const g = E ? KIND_IMPL[d.type].geom(E, d) : null;
    return !g || (!!p && !KIND_IMPL[d.type].visible(E, d, g));
  }
  return !!own?.offScreen?.(inst, d);
}
/** Item 37: chart `inst`'s symbol's last drawing action undone (Ctrl+Z, the rail's Undo). Fix round 1: with none in the
    history (after a reload, or every action undone) nothing happens ("Nothing to undo"): the drawings of an earlier
    session are no action of this one (before, the symbol's newest drawing was taken away, also by a reflex Ctrl+Z). */
export function undoDrawing(inst){
  const sym = inst.model.symbol, e = history.undo(sym);
  if(!e){ toast("Nothing to undo", 2600, NOTHING); return; }
  dropActionToast(e);
  if(!replay(e, -1)){ toast("Nothing to undo: changed in another window", 2600, NOTHING); return; }
  toast(entryWords(e, -1, inst), 4000, RESULT);
}
/** Item 37: the last undone action of chart `inst`'s symbol done again (Ctrl+Y, Ctrl+Shift+Z, the rail's Redo). */
export function redoDrawing(inst){
  const sym = inst.model.symbol, e = history.redo(sym);
  if(!e) return toast("Nothing to redo", 2600, NOTHING);
  if(!replay(e, 1)){ toast("Nothing to redo: changed in another window", 2600, NOTHING); return; }
  toast(entryWords(e, 1, inst), 4000, RESULT);
}
/* Fix round 2: the history's toasts. Its results ("Put back trend line", "Undone: …", "Duplicated …") take each other's
   place (RESULT); a press that does nothing says so in one of its own (NOTHING). A toast whose button is about one
   action (Delete's Undo, Remove all's, Hide's Show: actionToast) has an id no other drawing toast has, so none takes
   its place (an empty history's "Nothing to undo", an Undo on another symbol, Ctrl+D used to close a Delete toast and
   its Undo); it goes when that action is undone (Ctrl+Z, the rail's Undo), its button then having nothing to do. */
const RESULT = { id: "draw-undo" }, NOTHING = { id: "draw-nothing" };
const actionToasts = new WeakMap();                     // history entry -> the toast whose button is about it
function actionToast(e, msg, ms, opts){ const t = toast(msg, ms, opts); if(e && t) actionToasts.set(e, t); return t; }
function dropActionToast(e){ const t = actionToasts.get(e); if(t){ actionToasts.delete(e); t.remove(); } }
/** Fix round 2: toast `msg` with a button (`opts.action`, its own `opts.id`) about the action just made on chart `inst`'s
    symbol (draw-ui.js: Hide's Show): gone when that action is undone. */
export const toastLastAction = (inst, msg, ms, opts) => actionToast(history.peek(inst.model.symbol), msg, ms, opts);
/** Item 37: the history of `sym` (tests, the checker, the rail's buttons): {undo, redo} counts and the labels on top. */
export const historyInfo = sym => ({ ...history.sizes(sym), next: history.peek(sym)?.label ?? null, nextRedo: history.peekRedo(sym)?.label ?? null });
/** Item 37: forget every symbol's history (Import / Reset replaced the document; tests). */
export function clearDrawingHistory(){ history.clear(); }
/** Undo one entry wherever it is in its symbol's history (an Undo toast of an action that is no longer the last): false
    when it was undone already. */
function undoEntry(e){
  if(history.peek(e.sym) === e){ history.undo(e.sym); return replay(e, -1); }
  if(!history.take(e.sym, e)) return false;
  return replay(e, -1);
}

/* ---------------- changes (each one action of the history) ---------------- */
/** Add a drawing to chart `inst`'s symbol: saved, not redrawn. -> its id. */
export function addDrawing(inst, d){
  const id = freshId(), cell = cellOf(inst);
  const n = cell ? { id, ...d, cell } : { id, ...d };
  change(inst.model.symbol, `drew ${drawingName(n, inst)}`, l => { l.push(n); });
  return id;
}
/** Item 35: chart `inst`'s symbol's drawing `id`, or null; change some of its fields / take it out (saved
    and redrawn on every chart showing that symbol). False when it is not there (deleted in another window).
    Item 37: one action of the history (`opts.label`, default "changed <its name>"). */
export const drawingById = (inst, id) => symbolDrawings(inst).find(d => d && d.id === id) || null;
export function updateDrawing(inst, id, patch, opts = {}){
  const list = symbolDrawings(inst), i = list.findIndex(d => d && d.id === id);
  if(i < 0) return false;
  const label = opts.label || `changed ${drawingName(list[i], inst)}`;
  change(inst.model.symbol, label, l => { const k = l.findIndex(d => d && d.id === id); if(k >= 0) l[k] = cleanPatch({ ...l[k], ...patch }); });
  return true;
}
/** A patch's `undefined` fields are taken away (a style back to its default). */
const cleanPatch = d => { for(const k of Object.keys(d)) if(d[k] === undefined) delete d[k]; return d; };
export function removeDrawing(inst, id){ return !!removeOne(inst, id); }
/** Drawing `id` of chart `inst`'s symbol taken out as one action: its history entry, or null when it is not there. */
function removeOne(inst, id){
  const list = symbolDrawings(inst), i = list.findIndex(d => d && d.id === id);
  if(i < 0) return null;
  return change(inst.model.symbol, `deleted ${drawingName(list[i], inst)}`, l => { const k = l.findIndex(d => d && d.id === id); if(k >= 0) l.splice(k, 1); });
}
/** Put a removed drawing of `sym` back (an Undo toast), with its id unless that is taken by now. Item 37: nothing when it
    is back already (Ctrl+Z brought it). */
export function restoreDrawing(sym, d){
  const s = drawStore();
  if((s[sym] || []).some(x => x && x.id === d.id && JSON.stringify(x) === JSON.stringify(d))) return;
  const taken = Object.values(s).some(l => Array.isArray(l) && l.some(x => x && x.id === d.id));
  change(sym, `put back ${drawingName(d)}`, l => { l.push(taken ? { ...d, id: freshId() } : d); });
}
/** Item 37: drawing `id` of chart `inst`'s symbol restyled / locked / hidden / put on one timeframe (`patch`; a field
    `undefined`: back to its default), one action named `label`. */
export function styleDrawing(inst, id, patch, label){
  const d = drawingById(inst, id); if(!d) return false;
  return updateDrawing(inst, id, patch, { label: `${label} ${drawingName(d, inst)}` });
}
/** Item 37: a copy of drawing `id` of chart `inst`'s symbol, a little below it (Ctrl+D, Duplicate), selected. -> its id. */
export function duplicateDrawing(inst, id){
  const d = drawingById(inst, id); if(!d) return null;
  const nid = freshId();
  // item 37 part 2: any kind 14 px lower by its first anchor (a vertical line one bar later: it has no price)
  const first = pointsOf(d)[0];
  const y = d.type === "hline" ? hlineY(inst, d) : first && first.t != null && first.p != null ? anchorPoint(inst, first.t, first.p)?.y : null;
  const p0 = y != null ? inst.view.yToPrice(y) : null, p1 = y != null ? inst.view.yToPrice(y + 14) : null;
  const own = types.get(d.type);
  const f = first && first.t != null && first.p != null ? (anchorPoint(inst, first.t, first.p)?.f || 1) : 1;
  const copy = own?.duplicate ? own.duplicate(inst, d, nid) : duplicateOf(d, nid, p0 != null && p1 != null ? (p1 - p0) / (d.type === "hline" ? 1 : f) : 0);
  if(copy && d.type === "vline"){ const t = shiftAnchor(inst, d.t, 1); if(t != null) copy.t = t; }
  if(!copy) return null;
  change(inst.model.symbol, `duplicated ${drawingName(d, inst)}`, l => { l.push(copy); });
  selectDrawing(inst, nid);
  toast(`Duplicated ${drawingName(d, inst)}`, 2600, RESULT);
  return nid;
}
/** Item 37: drawing `id` of chart `inst`'s symbol deleted (Delete, the toolbar, its menu, the object list), one action. */
export function deleteDrawing(inst, id){
  const d = drawingById(inst, id); if(!d) return false;
  if(my(inst).selected === id){ my(inst).selected = null; tell(); }
  const e = removeOne(inst, id);
  // item 46: a deletion says how to take it back (its own action: Ctrl+Z may have undone it meanwhile)
  // (fix round 1: under its new id when another window gave its own away meanwhile)
  // (fix round 2: a toast of its own, gone when Ctrl+Z undid the deletion: actionToast)
  actionToast(e, `Deleted ${drawingName(d, inst)}`, 8000, { id: "draw-del", action: { label: "Undo", run: () => { if(e && undoEntry(e)) selectDrawing(inst, e.ops[0]?.id ?? id); } } });
  return true;
}
/** Every drawing of chart `inst`'s symbol taken away (with an Undo toast). Item 37: one action of the history; the
    toast's Undo is that action's (nothing when Ctrl+Z undid it already). */
export function clearDrawings(inst){
  const sym = inst.model.symbol, gone = symbolDrawings(inst);
  if(!gone.length) return toast(`No drawings on ${sym}`);
  const n = gone.length;
  const e = change(sym, `removed ${n === 1 ? "1 drawing" : n + " drawings"}`, () => []);
  for(const c of charts()) if(c.model.symbol === sym) my(c).selected = null;
  // item 40 fix round 1: the palette runs this with one Enter: a way back (its own: another symbol's outlives it)
  actionToast(e, `Drawings cleared for ${sym}`, 10000, { id: "draw-clear-" + sym, action: { label: "Undo", run: () => { if(e) undoEntry(e); } } });
}

/* ---------------- item 37: selection ---------------- */
/** Select drawing `id` on chart `inst` (null: none there); every other chart's selection is dropped (one on the page). */
export function selectDrawing(inst, id){
  for(const c of charts()) if(c !== inst && my(c).selected){ my(c).selected = null; requestRedraw(c); }
  const L = my(inst);
  const next = id && drawingById(inst, id) ? id : null;
  if(L.selected === next) return;
  L.selected = next;
  requestRedraw(inst); tell();
}
/** The selected drawing on the page: {chart, id, d}, or null. */
export function selectedDrawing(){
  for(const c of charts()){
    const id = my(c).selected; if(!id) continue;
    const d = drawingById(c, id);
    if(d && showsOn(c, d)) return { chart: c, id, d };
  }
  return null;
}
/** Nothing selected on any chart. True when something was. */
export function deselectDrawings(){
  let was = false;
  for(const c of charts()){ const L = my(c); if(L.selected){ L.selected = null; was = true; requestRedraw(c); } }
  if(was) tell();
  return was;
}

/* ---------------- item 37: hit tests and presses ---------------- */
export const TOL = 6, HANDLE_TOL = 8, TOUCH_TOL = 20;
/** The drawing at pane point (x, y) of chart `inst`: {d, part ("p1" | "p2" | "body" | a type's own), dist, handle, axis,
    cls, ...} of the nearest (a handle before a line, a line before a zone; the topmost of equals), or null. Only the
    drawings shown now (not hidden, on this timeframe); never the alert lines, the levels or the notes' bubbles. */
export function drawingAt(inst, x, y, { touch = false } = {}){
  if(!viewReady(inst) || !inst.view.hasSeries()) return null;
  const list = shown(inst);
  if(!list.length) return null;
  const tol = touch ? TOUCH_TOL : TOL, htol = touch ? TOUCH_TOL : HANDLE_TOL;
  const plot = inst.view.plotSize?.() || null, W = plot ? plot.width : Infinity, H = plot ? plot.height : Infinity;
  let best = null, score = Infinity;
  // a handle before a line, a line before a zone; of two lines as near, the topmost, except that a price line yields to
  // a position's level lying on it (a level snapped onto the line is pressed for the position's calculator)
  const take = (d, h) => { const s = (h.handle ? 0 : 1000) + h.dist + (d.type === "hline" ? 0.25 : 0); if(s < score){ score = s; best = { d, ...h }; } };
  let E = null;
  for(let k = list.length - 1; k >= 0; k--){                         // the topmost (drawn last) first
    const d = list[k], K = KIND_IMPL[d.type];
    if(K){                                                           // item 37 part 2: every kind the same way
      E = E || envOf(inst, W, H);
      const g = K.geom(E, d); if(!g) continue;
      const onPlotPt = (px, py) => px >= -htol && px <= W + htol && py >= -htol && py <= H + htol;
      let hb = null;                                                 // its nearest handle within reach
      for(const [hx, hy, part, press = true, axis = "xy"] of K.marks(E, d, g)){
        if(!press) continue;
        const dd = Math.hypot(hx - x, hy - y);
        if(dd <= htol && onPlotPt(hx, hy) && (!hb || dd < hb.dist)) hb = { part, dist: dd, handle: true, axis, cls: axis === "y" ? "ns" : "pt", g };
      }
      if(hb){ take(d, hb); continue; }
      const b = K.body(E, d, g, x, y, tol);
      if(b) take(d, { part: "body", handle: false, axis: "xy", cls: "move", ...b, g });
    } else {
      const own = types.get(d.type), h = own?.hit?.(inst, d, x, y, { touch });
      if(h) take(d, h);
    }
  }
  return best;
}
/** An alert line (item 30) or a note's bubble (item 34) lying here keeps its press; a drawing's handles win over it. */
const notOurs = (inst, hit, x, y, touch) => !hit.handle && (!!inst.view.alertLineAt?.(y, touch ? 14 : 6) || !!inst.view.notesAt?.(x, y, touch ? 12 : 2));
const CLS = { pos: ["pos-hover", "pos-drag"], ns: ["draw-ns", "draw-ns"], ew: ["draw-ew", "draw-ew"], move: ["draw-move", "draw-moving"], pt: ["draw-pt", "draw-moving"] };
const ALL_CLS = [...new Set(Object.values(CLS).flat())];
function setPaneClass(inst, on){
  const p = inst.host("main"); if(!p) return;
  for(const c of ALL_CLS) if(c !== on && p.classList.contains(c)) p.classList.remove(c);
  if(on && !p.classList.contains(on)) p.classList.add(on);
}
/** What a drag by (dx, dy) px from the press makes of drawing `base` (the engine's own kinds; a registered type's hook).
    Item 37 part 2: every kind through js/draw-kinds.js: a handle moves that anchor (`snap`: the magnet), the drawing
    itself every anchor (a price line up and down: its price, the magnet's when on; a vertical line sideways). */
function dragPatch(inst, drag, dx, dy, snap = false){
  const { base, part, hit } = drag, own = types.get(base.type), K = KIND_IMPL[base.type];
  if(own) return own.drag ? own.drag(inst, { base, part, hit, dx, dy }) : null;
  if(!K || !hit.g) return null;
  const plot = inst.view.plotSize?.(), E = envOf(inst, plot?.width, plot?.height);
  const at = (x, y, s) => atPoint(inst, x, y, s && snap);
  const patch = part === "body" ? K.move(E, base, hit.g, dx, dy, at, snap) : K.drag(E, base, hit.g, part, dx, dy, at);
  return patch && Object.values(patch).every(v => Number.isFinite(v)) ? patch : null;
}
/** Chart `inst`'s drag is over: the pane as before (the stored drawing is shown again). */
function dropDrag(inst){
  const L = my(inst), d = L.drag; L.drag = null;
  if(!d) return null;
  setPaneClass(inst, null);
  try{ inst.host("main").releasePointerCapture(d.pointerId); }catch{}
  if(d.base.type === "hline") rebuildPriceLines(inst);
  redrawDrawings(inst);
  return d;
}
function setHover(inst, hit){
  const L = my(inst), next = hit ? { id: hit.d.id, part: hit.part } : null;
  setPaneClass(inst, hit ? CLS[hit.cls]?.[0] || "draw-move" : null);
  if((L.hover?.id ?? null) === (next?.id ?? null)){ L.hover = next; return; }
  L.hover = next;
  requestRedraw(inst);
}
/** Fix round 2: a press the engine takes is cancelled, so no mousedown follows and the focus would stay where it was (a
    watchlist row clicked before: Delete then removed that symbol instead of the drawing just selected). It goes to the
    chart (#chartCol, the pane's focusable host), as any other click on the chart takes it. */
function focusChart(pane){
  const host = pane.closest?.("[tabindex]"), a = typeof document !== "undefined" ? document.activeElement : null;
  if(host && a !== host && typeof host.focus === "function") host.focus({ preventScroll: true });
}
/** Chart `inst`'s pane: a press on a drawing is the drawing's (capture phase, before the chart, the alert lines and the
    notes; item 39 part 2, a new cell). Once per pane. Item 37 part 2: Shift+drag measures; a mouse on a note's bubble
    can drag it to another bar; a double click on a text label edits it. */
export function attachDrawings(inst){
  const pane = inst.host("main"); if(!pane) return;
  const L = my(inst);
  if(L.wired === pane) return;
  L.wired = pane;
  const at = e => { const r = pane.getBoundingClientRect?.() || { left: 0, top: 0 }; return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const take = e => { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation?.(); focusChart(pane); try{ pane.setPointerCapture(e.pointerId); }catch{} };
  const onDown = e => {
    if(L.drag){
      if(e.pointerId === L.drag.pointerId || e.isPrimary) dropDrag(inst);        // its end was lost: a new press
      else { if(L.drag.undecided) giveBack(dropDrag(inst)); return; }            // a second finger
    }
    L.press = null;
    if(L.measure && !L.measure.live){ L.measure = null; requestRedraw(inst); }  // item 37 part 2: the measure left showing goes
    // (item 37 part 2: Ctrl pressed during a drag inverts the magnet; a press with it stays the chart's, as before)
    if(e.defaultPrevented || e.button !== 0 || e.altKey || e.ctrlKey || e.metaKey || !inst.view.hasSeries()) return;
    if(!viewReady(inst) || e.target?.closest?.(".draw-bar, .dt-edit")) return;
    const { x, y } = at(e), touch = e.pointerType === "touch";
    L.ctrl = !!e.ctrlKey; L.px = x;
    if(e.shiftKey){
      // item 37 part 2: Shift+drag anywhere measures (no tool armed); nothing is stored
      if(tool !== "cross" || !onPlot(inst, e, x, y)) return;
      const a = atPoint(inst, x, y, magnetNow(inst, e)); if(!a || a.t == null) return;
      take(e);
      L.measure = { sym: inst.model.symbol, a, b: a, live: true, pointerId: e.pointerId, x0: e.clientX, y0: e.clientY, moved: false };
      requestRedraw(inst);
      return;
    }
    if(tool !== "cross" || !onPlot(inst, e, x, y)) return;
    const hit = drawingAt(inst, x, y, { touch });
    if(!hit || notOurs(inst, hit, x, y, touch)){
      if(L.selected) selectDrawing(inst, null);
      // item 37 part 2: a note's bubble under a mouse: a click opens it (as the chart's click did), a drag moves its pin
      if(!touch && noteHooks && !inst.view.alertLineAt?.(y, 6)){
        const id = noteHooks.at(inst, x, y);
        if(id){ take(e); L.notePress = { id, sym: inst.model.symbol, x0: e.clientX, y0: e.clientY, pointerId: e.pointerId, moved: false, t: null }; }
      }
      return;
    }
    if(hit.d.locked){ L.press = { id: hit.d.id, part: hit.part, pointerId: e.pointerId, x0: e.clientX, y0: e.clientY }; return; }   // the chart pans under it
    e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation?.();   // neither the chart nor an alert line sees it
    focusChart(pane);
    L.drag = { id: hit.d.id, sym: inst.model.symbol, part: hit.part, hit, base: hit.d, patch: null, axis: hit.axis || "xy",
               wasSelected: L.selected === hit.d.id, pointerId: e.pointerId, x0: e.clientX, y0: e.clientY, moved: false, undecided: touch, touch: null };
    try{ pane.setPointerCapture(e.pointerId); }catch{}
    setPaneClass(inst, CLS[hit.cls]?.[1] || "draw-moving");
  };
  const onMove = e => {
    L.ctrl = !!e.ctrlKey;
    const drag = L.drag;
    if(drag && e.pointerId === drag.pointerId){
      const dx = Math.abs(e.clientX - drag.x0), dy = Math.abs(e.clientY - drag.y0);
      if(drag.undecided && Math.max(dx, dy) >= TOUCH_SLOP){
        // a finger: a line that moves up and down goes with it when it goes that way; anything else only once it is
        // selected (a tap selects it); otherwise the chart pans from where the finger went down
        if(drag.axis === "y" ? dx > dy : !drag.wasSelected){ giveBack(dropDrag(inst)); return; }
        drag.undecided = false;
      }
      e.stopPropagation(); e.stopImmediatePropagation?.();
      if(drag.undecided || (!drag.moved && (drag.axis === "y" ? dy : drag.axis === "x" ? dx : Math.max(dx, dy)) < 3)) return;
      drag.moved = true;
      L.px = at(e).x;
      const patch = dragPatch(inst, drag, e.clientX - drag.x0, e.clientY - drag.y0, magnetNow(inst, e));
      if(patch) drag.patch = patch;
      if(drag.base.type === "hline") rebuildPriceLines(inst);                 // its axis label follows
      requestRedraw(inst);
      return;
    }
    if(drag) return;                                                     // another pointer's moves during a drag: not its
    if(L.measure?.live && e.pointerId === L.measure.pointerId){        // item 37 part 2: Shift+drag's other end
      e.stopPropagation(); e.stopImmediatePropagation?.();
      if(Math.max(Math.abs(e.clientX - L.measure.x0), Math.abs(e.clientY - L.measure.y0)) >= 3) L.measure.moved = true;
      const { x, y } = at(e), b = atPoint(inst, x, y, magnetNow(inst, e));
      if(b && b.t != null){ L.measure.b = b; requestRedraw(inst); }
      return;
    }
    const np = L.notePress;
    if(np && e.pointerId === np.pointerId){                              // item 37 part 2: a note's bubble dragged
      e.stopPropagation(); e.stopImmediatePropagation?.();
      if(!np.moved && Math.max(Math.abs(e.clientX - np.x0), Math.abs(e.clientY - np.y0)) < 3) return;
      np.moved = true;
      const a = timeAtX(inst, at(e).x);
      if(a && a.bar != null && a.t !== np.t){ np.t = a.t; noteHooks?.preview?.(inst, np.id, a.t); }
      setPaneClass(inst, "draw-moving");
      return;
    }
    if(e.buttons || e.pointerType !== "mouse" || tool !== "cross" || !viewReady(inst) || !shown(inst).length){ if(L.hover || pane.classList.contains("pos-hover")) setHover(inst, null); return; }
    const { x, y } = at(e);
    const hit = onPlot(inst, e, x, y) && !e.target?.closest?.(".draw-bar, .dt-edit") ? drawingAt(inst, x, y) : null;
    setHover(inst, hit && !notOurs(inst, hit, x, y, false) ? hit : null);
  };
  const onEnd = ok => e => {
    if(L.press && e && e.pointerId === L.press.pointerId){            // a locked drawing: a click (not a pan) selects it
      const p = L.press; L.press = null;
      if(ok && Math.max(Math.abs(e.clientX - p.x0), Math.abs(e.clientY - p.y0)) < 4){
        selectDrawing(inst, p.id);
        const d = drawingById(inst, p.id); if(d) types.get(d.type)?.click?.(inst, d, p.part);
      }
    }
    if(L.measure?.live && e && e.pointerId === L.measure.pointerId){   // item 37 part 2: it stays until the next press
      e.stopPropagation?.(); e.stopImmediatePropagation?.();
      try{ pane.releasePointerCapture(e.pointerId); }catch{}
      if(ok && L.measure.moved) L.measure.live = false; else L.measure = null;   // (a Shift+click alone measures nothing)
      requestRedraw(inst);
      return;
    }
    const np = L.notePress;
    if(np && e && e.pointerId === np.pointerId){                         // item 37 part 2: a note's bubble let go
      L.notePress = null;
      e.stopPropagation?.(); e.stopImmediatePropagation?.();
      try{ pane.releasePointerCapture(e.pointerId); }catch{}
      setPaneClass(inst, null);
      if(!noteHooks) return;
      if(!ok || np.sym !== inst.model.symbol){ if(np.moved) noteHooks.preview?.(inst, np.id, null); return; }
      if(!np.moved) noteHooks.click?.(inst, np.id);
      else if(np.t != null) noteHooks.drop?.(inst, np.id, np.t);
      else noteHooks.preview?.(inst, np.id, null);
      return;
    }
    if(!L.drag || (e && e.pointerId !== L.drag.pointerId)) return;
    e?.stopPropagation?.(); e?.stopImmediatePropagation?.();
    const d = dropDrag(inst);
    if(!ok) return;
    if(d.sym !== inst.model.symbol) return;
    const now = drawingById(inst, d.id);
    if(!now) return;
    selectDrawing(inst, d.id);
    const own = types.get(now.type);
    if(!d.moved){ own?.click?.(inst, now, d.part); return; }
    if(!d.patch) return;
    const next = { ...now, ...d.patch };
    if(own?.valid && !own.valid(next)) return;                       // changed in another window meanwhile
    own?.dragged?.(inst, now);
    // fix round 2: a line moved on this chart is now the line this chart draws (undefined: none, taken away)
    const patch = ON_KINDS.has(now.type) ? { ...d.patch, drawnOn: drawnOnFor(inst, next) } : d.patch;
    updateDrawing(inst, d.id, patch, { label: `moved ${drawingName(now, inst)}` });
  };
  // item 37 part 2: a double click on a text label writes it again (the text editor of js/draw-ui.js)
  const onDbl = e => {
    if(tool !== "cross" || !textEditor || !viewReady(inst) || e.target?.closest?.(".draw-bar, .dt-edit")) return;
    const { x, y } = at(e), hit = drawingAt(inst, x, y);
    if(!hit || hit.d.type !== "text" || hit.d.locked) return;
    e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation?.();
    editText(inst, hit.d.id);
  };
  // item 39 fix round 1: every listener goes with the chart (inst.signal)
  const cap = { capture: true, signal: inst.signal }, touchCap = { capture: true, passive: false, signal: inst.signal };
  pane.addEventListener("pointerdown", onDown, cap);
  const stopTouch = e => {
    if(!L.drag) return;
    if(e.type === "touchstart" && !L.drag.touch) L.drag.touch = e.changedTouches?.[0] || null;
    e.stopPropagation(); if(e.cancelable) e.preventDefault();
  };
  pane.addEventListener("touchstart", stopTouch, touchCap);
  pane.addEventListener("touchmove", stopTouch, touchCap);
  pane.addEventListener("pointermove", onMove, cap);
  pane.addEventListener("pointerup", onEnd(true), cap);
  pane.addEventListener("pointercancel", onEnd(false), cap);
  pane.addEventListener("dblclick", onDbl, cap);
  pane.addEventListener("pointerleave", () => { if(!L.drag && L.hover) setHover(inst, null); }, { signal: inst.signal });
}
/** Item 37 part 2: text label `id` of chart `inst` written again in the text editor (its double click, its toolbar's Edit,
    its menu's "Edit text…"). False when there is no editor or no such label. */
export function editText(inst, id){
  const d = drawingById(inst, id);
  if(!d || d.type !== "text" || !textEditor) return false;
  const a = anchorPoint(inst, d.t, d.price);
  selectDrawing(inst, id);
  textEditor(inst, { id, t: d.t, price: d.price, x: a?.x ?? 40, y: a?.y ?? 40, text: d.text || "" });
  return true;
}
/** Is a drawing being dragged on any chart? */
export const isDrawingDragged = () => charts().some(inst => !!my(inst).drag);
/** Item 37: Escape while a drawing is dragged gives the drag up (the drawing goes back). True when one was. */
export function dropDrawingDrags(){
  const held = charts().filter(inst => my(inst).drag);
  for(const inst of held) dropDrag(inst);
  return held.length > 0;
}
/** Item 37 part 2: Shift+drag's measure (being dragged or left showing) on chart `inst` ({a, b, live} | null; tests). */
export const measureShown = inst => { const m = inst ? my(inst).measure : null; return m ? { a: { t: m.a.t, p: m.a.p }, b: { t: m.b.t, p: m.b.p }, live: m.live, sym: m.sym } : null; };
/** Item 37 part 2: every chart's Shift+drag measure taken away. True when one was shown. (Fix round 1: Escape takes it
    away through setTool("cross"), the next press on its chart in attachDrawings, another symbol on its chart in
    dropStale; this is for a caller that needs all of them gone at once.) */
export function dropMeasures(){
  let was = false;
  for(const inst of charts()){ const L = my(inst); if(L.measure){ L.measure = null; was = true; requestRedraw(inst); } }
  return was;
}
let escDoc = null;
/** Wire the presses of every chart on the page (main.js boot, before the alert lines' own: their capture listeners
    come after these; item 35's js/position-tool.js asks for it too) and Escape during a drag. Item 37 part 2: Ctrl
    pressed or let go turns the magnet's ring on or off while a tool is armed. */
export function initDrawingEngine(){
  for(const inst of charts()) attachDrawings(inst);
  if(typeof document === "undefined" || escDoc === document) return;
  escDoc = document;
  document.addEventListener("keydown", e => {
    if(e.key !== "Escape" || !isDrawingDragged()) return;
    e.preventDefault(); e.stopPropagation();
    dropDrawingDrags();
  }, true);
  const ctrl = e => {
    if(e.key !== "Control") return;
    for(const inst of charts()){ const L = my(inst); if(L.ctrl !== (e.type === "keydown")){ L.ctrl = e.type === "keydown"; if(tool !== "cross") requestRedraw(inst); } }
  };
  document.addEventListener("keydown", ctrl, true);
  document.addEventListener("keyup", ctrl, true);
}
/** Tests: a fresh history (and no id given out yet), no selection, no drag (the shared module between two cases). */
export function resetDrawingsForTests(){
  history.clear(); tool = "cross"; lastIssued = null; drawOpts.magnet = drawOpts.stay = false;
  for(const inst of charts()){ const L = my(inst); L.selected = null; L.hover = null; L.drag = null; L.press = null; L.pending = null; L.cross = null; L.measure = null; L.notePress = null; L.ctrl = false; }
}

/** Item 37 part 2: drawing `id` was just made on chart `inst`: selected and the tool put down, or (stay in tool) the
    tool kept armed for the next one and nothing selected. */
function placed(inst, id){
  if(drawOpts.stay){ requestRedraw(inst); tell(); return; }
  setTool("cross"); selectDrawing(inst, id);
}
/** Item 37 part 2: a text label written in the editor: a new one at (t, price) of chart `inst`, or label `id`'s text
    changed. An empty text: nothing (a label being edited keeps its text). -> its id, or null. */
export function saveText(inst, { id = null, t = null, price = null, text = "" }){
  const s = String(text ?? "").trim();
  if(!s) return null;
  if(id){ const d = drawingById(inst, id); if(!d) return null; if(d.text !== text) updateDrawing(inst, id, { text }, { label: `edited ${drawingName(d, inst)}` }); selectDrawing(inst, id); return id; }
  if(!Number.isFinite(t) || !Number.isFinite(price)) return null;
  const nid = addDrawing(inst, { type: "text", t, price, text });
  if(drawOpts.stay) requestRedraw(inst); else selectDrawing(inst, nid);
  return nid;
}
const PLACE_WORDS = { 1: "Now click the second point", 2: "Now click to set the channel's width" };
/** A click on chart `inst`'s main pane (chart.js handlers.click, through main.js): the armed tool's. Item 37 part 2: every
    kind: its points one click each (a point beyond the bars is the time its logical index stands for), the magnet's
    price when it is on (Ctrl inverts it); the drawing is made at its last click. */
export function onChartClick(inst, p){
  if(tool==="cross" || !p.point) return;
  if(!viewReady(inst)) return toast("Chart is still loading");   // the clicked bars are the previous view's
  const L = dropStale(inst), view = inst.view;
  const price = view.yToPrice(p.point.y);
  const barTime = p.time ?? view.xToTime(p.point.x);
  const time = toLocalEpoch(barTime);
  if(price==null) return;
  if(clickTools.has(tool)){                           // item 34: one click on a bar, then the tool is put down
    const spec = clickTools.get(tool), id = tool;
    if(time==null && spec.needsBar){ toast("Click on a bar of the chart"); return; }
    if(!drawOpts.stay){ tool = "cross"; setTool("cross"); }      // taken: no cancel (item 37 part 2: kept in "stay in tool")
    spec.fn({ time, barTime: time==null ? null : barTime, symbol: inst.model.symbol, price, x: p.point.x, y: p.point.y, tool: id, chart: inst });
    return;
  }
  const k = KINDS[tool]; if(!k) return;
  L.px = p.point.x;
  const snap = magnetFor(drawOpts.magnet, p.sourceEvent ? !!p.sourceEvent.ctrlKey : L.ctrl);
  // the point: the library's bar (beside the bars: the time its logical index stands for), the price as traded there
  const a = time != null ? { t: time, bar: barTime, f: view.factorAt(barTime) || 1 } : timeAtX(inst, p.point.x);
  let P = price;
  if(snap && a && a.bar != null){ const b = realBar(inst, a.bar); if(b) P = snapToBar(P, b); }
  if(tool==="hline"){
    // DRAW_COLOR is the stored default (data): the theme's --draw (item 42) until another colour is chosen (item 37)
    const id = addDrawing(inst, {type:"hline", price: P, color:DRAW_COLOR}); rebuildPriceLines(inst);
    placed(inst, id); toast(`Price line at ${fmtPrice(P)}`);
    return;
  }
  if(!a){ toast("Click on the data area of the chart"); return; }
  const pt = { t: a.t, p: tool === "vline" ? null : storedPrice(inst, a.bar, P) };   // item 17: as traded at that bar
  if(a.bar == null && pt.p != null) pt.p = P / (a.f || 1);
  if(tool === "text"){
    if(!textEditor){ placed(inst, addDrawing(inst, { type: "text", t: pt.t, price: pt.p, text: "Text" })); return; }
    if(!drawOpts.stay) setTool("cross");
    textEditor(inst, { id: null, t: pt.t, price: pt.p, x: p.point.x, y: p.point.y, text: "" });
    return;
  }
  const pts = [...(L.pending && L.pending.tool === tool ? L.pending.pts : []), pt];
  if(pts.length < k.clicks){
    L.pending = { tool, pts, sym: inst.model.symbol };
    toast(PLACE_WORDS[pts.length] || PLACE_WORDS[1], 2600, { id: "draw-place" });     // (one at a time)
    requestRedraw(inst);
    return;
  }
  let fields;
  if(tool === "channel"){ const i = q => anchorLogical(inst, q.t); fields = fieldsOf("channel", pts, { dp: channelDp(pts[0].p, i(pts[0]), pts[1].p, i(pts[1]), pts[2].p, i(pts[2])) }); }
  else fields = fieldsOf(tool, pts);
  L.pending = null; L.cross = null;
  const on = drawnOnFor(inst, { type: tool, ...fields });     // fix round 2: what an alert on it follows
  const id = addDrawing(inst, { type: tool, ...fields, ...(on ? { drawnOn: on } : {}) });
  placed(inst, id);
  redrawDrawings(inst);
}
/* Item 37 part 2: who wants to hear that the armed tool changed (the rail's groups: js/draw-rail.js). */
const toolListeners = new Set();
export function onToolChange(fn){ toolListeners.add(fn); return () => toolListeners.delete(fn); }
/** Arm drawing tool `t` ("cross": none) for the page: every chart's placing is dropped and its cursor follows. */
export function setTool(t){ const was = tool; tool=t;
  for(const inst of charts()){ const L = my(inst); L.pending = null; L.cross = null; L.measure = null; }
  for(const fn of [...toolListeners]){ try{ fn(t, was); }catch(e){ console.error(e); } }
  // item 46: the tools are toggles of one choice: aria-pressed says which one is on
  document.querySelectorAll(".tool[data-tool]").forEach(b=>{ b.classList.toggle("on", b.dataset.tool===t); b.setAttribute("aria-pressed", b.dataset.tool===t ? "true" : "false"); });
  for(const inst of charts()){ const pane = inst.host("main"); if(pane) pane.style.cursor = t==="cross" ? "" : "crosshair"; }
  if(t !== "cross") deselectDrawings();
  for(const inst of charts()) redrawDrawings(inst);
  if(was !== t) clickTools.get(was)?.cancel?.(t);     // item 35: put down without a click
}
