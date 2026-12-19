/* ---------------- the Long / Short position drawing (item 35) ----------------
   A drawing type of its own on the existing overlay (drawings.js registerDrawingType), stored with the
   symbol's other drawings (risk-model.js says the form): a click places the entry, with a stop and a
   target already there (the calculator's ATR multiple; kept inside the pane), and the stop, the target
   or the entry line is then dragged (the entry takes the other two with it). It shows the reward and
   the risk zone (tokens --up / --down), the reward-to-risk ratio, the distances in percent, and the
   share count and amounts from the calculator's settings (sizing.js), which follow every move of the
   drag. A click on one of its lines opens the calculator on it (setPositionOpener: js/risk.js), where
   the levels can be typed and the drawing deleted.
   - Prices are as traded: in total-return mode (item 17) everything is drawn times the dividend factor
     of the entry's bar, as a trend line's anchors are; the labels name the prices as traded.
   - The box's edges are bars (exchange-local seconds), projected on any interval like a trend line's
     anchors; an edge before the loaded bars is cut there, and a box wholly outside them is not drawn.
   - The privacy eye (item 28) leaves the share count and the amounts out (they tell the account).
   - A press on a line (6 px; 20 under a finger, which must then move up or down) is taken before the
     chart sees it, as an alert line's is; an alert line or a note's bubble lying on one of its lines
     wins there, its end handles (8 px) win over them.
   Item 37 (drawing tools, part 1): it is one kind of the drawing engine (js/drawings.js), which takes the presses and
   the drags (the hooks below say what a press on it means and what a drag makes of it), selects it, keeps every
   change in the undo / redo history and gives it the object list's eye / lock / delete and its own right-click menu:
   - its lines and their handles as before (a click on a line: the calculator; a drag: that level);
   - a handle at its RIGHT edge, dragged sideways, moves the right edge, also past the last bar (its time then is the
     one that bar index stands for: drawing-model.js indexTime);
   - a press inside the box (between the lines) moves the whole box in time (whole bars) and in price.
   Item 39 (part 1): every function takes the chart instance it works on (js/chart-instance.js): the box is drawn
   with that chart's coordinates over its bars, a press is that chart's pane's, a drag in progress is that chart's
   (its instance's record). */
import { toast } from "./dom.js";
import { state } from "./state.js";
import { activeChart, charts, forEachChart } from "./chart-instance.js";
import { normPrefs } from "./prefs.js";
import { fmtPrice, pricePrec } from "./format.js";
import { toLocalEpoch } from "./time.js";
import { track } from "./indicators.js";

import { registerDrawingType, setToolHandler, addDrawing, drawingById, redrawDrawings,
         projectBar, viewTimes, isViewReady, shownOfType, liveDrawing, anchorLogical, timeAtX, shiftAnchor, barSpacing,
         attachDrawings, initDrawingEngine, resetDrawingsForTests } from "./drawings.js";
import { dropSecondPress } from "./plot-drag.js";
import { figuresFor, chartUnit, accountNow, wantAccount, onSizing } from "./sizing.js";
import { ATR_N, sideWord, levelsOk, moveLevel, defaultLevels, boxSpan, boxWidth, positionLabels, stackLabels, hitLevel, roundTo } from "./risk-model.js";

export const POSITION = "position";
const FONT = '-apple-system,"Segoe UI",system-ui,Roboto,sans-serif';
const fin = v => typeof v === "number" && Number.isFinite(v);
const pref = k => normPrefs(state.prefs)[k];
/** A box narrower than this (px: the bars of a higher timeframe) is widened to the left. */
const MIN_W = 30;
const LABEL_H = 17, EDGE = 10, MIN_GAP = 12;
/** How near (px) a press must be to a level's line / to a handle at its ends. */
export const TOL = 6, DOT_TOL = 8, TOUCH_TOL = 20;
/** Measurement hook (tests, the checker). */
export const positionStats = { paints: 0, drags: 0, placed: 0 };

/* Item 39: what this tool keeps for one chart: how many boxes it shows (item 37: the drag is the engine's). */
const LAYER = Symbol("position-tool");
const my = inst => inst.layer(LAYER, () => ({ shownCount: 0 }));

/** The decimals a price of chart `inst`'s symbol has. */
export const priceDec = (inst, price) => pricePrec(price, inst?.model.meta?.priceHint);
/** ATR 14 of chart `inst`'s bars on screen (as traded), or null while there are fewer than 14. */
export function atrNow(inst){
  const cs = inst?.model.candles;
  if(!cs || cs.length < ATR_N) return null;
  const v = track("atr", cs, { n: ATR_N }).vals[cs.length - 1];
  return fin(v) && v > 0 ? v : null;
}

/* ---------------- geometry ---------------- */
/** The bar a stored time falls on: {time, off} (off -1 / 1: before / after the loaded bars, whose
    first / last bar it is then), or null without bars. */
function barOf(inst, t){
  const times = viewTimes(inst);
  if(!times.length) return null;
  const p = projectBar(inst, t);
  if(p != null) return { time: p, off: 0 };
  return t < toLocalEpoch(times[0]) ? { time: times[0], off: -1 } : { time: times[times.length - 1], off: 1 };
}
/** The dividend factor its prices are drawn with on chart `inst` (1 unless total-return bars are shown). */
function factorOf(inst, d){
  const b = barOf(inst, d.t);
  return b ? inst.view.factorAt(b.time) || 1 : 1;
}
/** What a price on chart `inst`'s axis is divided by to be a level of the position drawing `id` (as traded at its
    entry's bar), or of one drawn now (at the last bar: no id). 1 unless total-return bars are shown. */
export function levelFactor(inst, id = null){
  if(!inst) return 1;
  const d = id ? drawingById(inst, id) : null, times = viewTimes(inst);
  if(d && d.type === POSITION) return factorOf(inst, d);
  return times.length ? inst.view.factorAt(times[times.length - 1]) || 1 : 1;
}
/** Where `d` is on chart `inst`'s pane: {x1, x2, entry, stop, target (their y), f (its factor)}, or null when no
    part of it is on the loaded bars. An edge before them is cut at the first bar; item 37: an edge after the last bar
    is where its time is on the time axis past the bars (drawings.js anchorLogical, view.indexToX). */
export function positionBox(inst, d){
  const a = barOf(inst, d.t1), b = barOf(inst, d.t2), view = inst.view;
  if(!a || !b || (a.off === -1 && b.off === -1)) return null;
  const xOf = (e, t) => {
    if(e.off === 1 && typeof view.indexToX === "function"){ const i = anchorLogical(inst, t), x = i == null ? null : view.indexToX(i); if(x != null && fin(x)) return x; }
    return view.timeToX(e.time);
  };
  let x1 = xOf(a, d.t1), x2 = xOf(b, d.t2);
  if(x1 == null || x2 == null) return null;
  if(x1 > x2) [x1, x2] = [x2, x1];
  if(x2 - x1 < MIN_W) x1 = x2 - MIN_W;
  const f = factorOf(inst, d);
  const entry = view.priceToY(d.entry * f), stop = view.priceToY(d.stop * f), target = view.priceToY(d.target * f);
  return entry == null || stop == null || target == null ? null : { x1, x2, entry, stop, target, f };
}
const plotOf = (inst, env) => inst.view.plotSize() || { width: env.w, height: env.h };

/* ---------------- painting ---------------- */
/** The drawing as shown on chart `inst` now (a drag in progress there moves it: item 37, the engine's). */
const live = (inst, d) => liveDrawing(inst, d);
/** What `d` says on chart `inst` now: {figures, labels}. */
export function positionWords(inst, d){
  const figures = figuresFor(d, inst.model.symbol);
  return { figures, labels: positionLabels(d, figures, { unit: chartUnit(inst.model.symbol, d.entry), dec: priceDec(inst, d.entry), fmt: fmtPrice, priv: !!pref("privacy") }) };
}
function paint(ctx, d0, env){
  const inst = env.chart, d = live(inst, d0), box = positionBox(inst, d);
  if(!box) return;
  const plot = plotOf(inst, env), W = plot.width, H = plot.height, pal = env.pal;
  if(box.x2 < 0 || box.x1 > W) return;
  const top = Math.min(box.stop, box.target), bottom = Math.max(box.stop, box.target);
  if(bottom < 0 || top > H) return;                          // far above or below the prices in view
  positionStats.paints++;
  const x = Math.max(-EDGE, box.x1), w = Math.min(W + EDGE, box.x2) - x;
  ctx.save();
  ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.clip();         // never over the price or the time axis
  const zone = (y, fill) => { ctx.fillStyle = fill; ctx.fillRect(x, Math.min(box.entry, y), w, Math.abs(y - box.entry)); };
  zone(box.target, pal.rewardZone);
  zone(box.stop, pal.riskZone);
  const line = (y, ink) => {
    ctx.strokeStyle = ink; ctx.lineWidth = 1.4; ctx.setLineDash([]);
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + w, y); ctx.stroke();
  };
  line(box.target, pal.up); line(box.stop, pal.down); line(box.entry, pal.draw);
  const sel = !!env.selected;                                // item 37: selected, its handles stand out
  for(const [y, ink] of [[box.target, pal.up], [box.stop, pal.down], [box.entry, pal.draw]])
    for(const dx of [box.x1, box.x2]){
      ctx.fillStyle = sel ? ink : pal.bg; ctx.strokeStyle = sel ? pal.bg : ink; ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.arc(dx, y, sel ? 4.6 : 3.4, 0, 7); ctx.fill(); ctx.stroke();
    }
  // the labels: the target's and the stop's on the outside of their lines, the entry's beside its line
  // in the taller zone (on the line when neither has the room); never over one another, never off the plot
  const { labels } = positionWords(inst, d);
  ctx.font = `600 11px ${FONT}`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  const mid = (Math.max(0, box.x1) + Math.min(W, box.x2)) / 2;
  const outside = y => y < box.entry ? y - LABEL_H - 4 : y + 4;
  const tall = Math.abs(box.target - box.entry) >= Math.abs(box.stop - box.entry) ? box.target : box.stop;
  const inside = Math.abs(tall - box.entry) < LABEL_H + 8 ? box.entry - LABEL_H / 2 : tall < box.entry ? box.entry - LABEL_H - 4 : box.entry + 4;
  const rows = [[labels.target, outside(box.target), pal.buyMark], [labels.entry, inside, pal.text], [labels.stop, outside(box.stop), pal.sellMark]];
  const tops = stackLabels(rows.map(r => r[1]), LABEL_H, 2, H - 2);
  rows.forEach(([text, , ink], i) => {
    const lw = Math.min(W - 4, ctx.measureText(text).width + 12);
    const cx = Math.min(Math.max(mid, lw / 2 + 2), Math.max(lw / 2 + 2, W - lw / 2 - 2));
    ctx.fillStyle = pal.zoneLabel; ctx.fillRect(cx - lw / 2, tops[i], lw, LABEL_H);
    ctx.fillStyle = ink; ctx.fillText(text, cx, tops[i] + LABEL_H / 2 + 0.5, W - 8);
  });
  ctx.restore();
}

/* ---------------- placing ---------------- */
let opener = null;
/** fn(drawing): open the calculator on it (js/risk.js); null: just open it. */
export function setPositionOpener(fn){ opener = typeof fn === "function" ? fn : null; }
/** The times a box `w` bars wide starts and ends at on chart `inst` for an entry on bar `bar`. */
function spanAt(inst, bar){
  const times = viewTimes(inst), r = inst.view.visibleLogicalRange();
  const i = times.indexOf(bar), s = boxSpan(i < 0 ? times.length - 1 : i, times.length, boxWidth(r ? r.to - r.from : null));
  return s ? { t1: toLocalEpoch(times[s.from]), t2: toLocalEpoch(times[s.to]) } : null;
}
/** A default level moved inside chart `inst`'s pane (so it can be grabbed) and off the entry's own line. */
function fitLevel(inst, price, entry, f, H, dec){
  const view = inst.view, yE = view.priceToY(entry * f), y = view.priceToY(price * f);
  if(yE == null || y == null || !(H > 4 * EDGE)) return price;
  const dir = y < yE ? -1 : 1;
  let want = Math.min(H - EDGE, Math.max(EDGE, y));
  if((want - yE) * dir < MIN_GAP) want = yE + dir * MIN_GAP;
  if(want === y) return price;
  const p = roundTo(view.yToPrice(want) / f, dec);
  return fin(p) && p > 0 && (p - entry) * (price - entry) > 0 ? p : price;
}
/** The Long / Short tool's click (on chart ctx.chart): the entry at that price, on that bar (the last one for a
    click beside them). */
function place(side, ctx){
  const inst = ctx.chart, times = viewTimes(inst);
  if(!times.length) return;
  const bar = times.includes(ctx.barTime) ? ctx.barTime : times[times.length - 1], f = inst.view.factorAt(bar) || 1;
  const dec = priceDec(inst, ctx.price), entry = roundTo(ctx.price / f, dec);
  if(!(entry > 0)){ toast("Click at a price above zero"); return; }
  const H = inst.view.plotSize()?.height ?? 0;
  const at = defaultLevels({ side, entry, atr: atrNow(inst), mult: pref("sizeAtrMult"), dec });
  const stop = fitLevel(inst, at.stop, entry, f, H, dec), target = fitLevel(inst, at.target, entry, f, H, dec);
  const lv = levelsOk(side, entry, stop, target) ? { stop, target } : at;
  if(!addPosition(inst, { side, entry, ...lv, bar })) return;
  dropSecondPress(document);                               // placed by a double click: its second press is no click on the new entry line
  const word = `${sideWord(side)} position`;
  if(accountNow().size == null && riskNeedsAccount()) toast(`${word}: set your account size to see the share count`, 8000, { id: "pos", action: { label: "Set it", run: () => opener?.(null) } });
  else toast(`${word}: drag its stop, target or entry line; click one for the calculator`, 5000, { id: "pos" });
}
const riskNeedsAccount = () => pref("sizeRiskMode") !== "usd" && !pref("privacy");
/** Add a position drawing to chart `inst`'s symbol (an entry on bar `bar`, default the last): its id, or
    null when the levels make no position or the bars are not this view's. */
export function addPosition(inst, { side, entry, stop, target, bar = null }){
  if(!inst || !isViewReady(inst) || !levelsOk(side, entry, stop, target)) return null;
  const times = viewTimes(inst);
  if(!times.length) return null;
  const at = bar ?? times[times.length - 1], span = spanAt(inst, at);
  if(!span) return null;
  const id = addDrawing(inst, { type: POSITION, side, t: toLocalEpoch(at), ...span, entry, stop, target });
  positionStats.placed++;
  redrawDrawings(inst);
  return id;
}
/** How much of drawing `id` the prices in view on chart `inst` show: "all" (its three lines), "part" or "none". */
export function positionInView(inst, id){
  const d = drawingById(inst, id), box = d ? positionBox(inst, d) : null, p = inst.view.plotSize();
  if(!box) return "none";
  if(!p) return "all";
  const inside = y => y >= 0 && y <= p.height;
  if(inside(box.entry) && inside(box.stop) && inside(box.target)) return "all";
  return Math.max(box.stop, box.target) >= 0 && Math.min(box.stop, box.target) <= p.height ? "part" : "none";
}

/* ---------------- the engine's hooks (item 37; the presses themselves are js/drawings.js's) ---------------- */
/** The position line at (x, y) of chart `inst`'s pane: {d, part, dot, d: distance} of the topmost (last drawn) nearest, or null. */
export function positionAt(inst, x, y, tol = TOL, dotTol = DOT_TOL){
  let best = null;
  for(const d of shownOfType(inst, POSITION)){
    const box = positionBox(inst, d), h = box ? hitLevel(box, x, y, tol, dotTol) : null;
    if(h && (!best || h.d <= best.dist)) best = { drawing: d, part: h.part, dot: h.dot, dist: h.d, box };
  }
  return best;
}
/** Item 37: what a press at (x, y) on position `d` of chart `inst` is: one of its lines (a level to drag; its handles
    win over an alert line), the handle at its right edge (that level and the right edge), or the zone between the
    lines (the whole box), or null. */
function hit(inst, d, x, y, { touch = false } = {}){
  const box = positionBox(inst, d);
  if(!box) return null;
  const tol = touch ? TOUCH_TOL : TOL, dotTol = touch ? TOUCH_TOL : DOT_TOL;
  const h = hitLevel(box, x, y, tol, dotTol);
  if(h){
    const ly = box[h.part], right = h.dot && Math.hypot(box.x2 - x, ly - y) <= dotTol && Math.abs(box.x2 - x) <= Math.abs(box.x1 - x);
    return { part: h.part, dist: h.d, handle: h.dot, axis: right ? "xy" : "y", grab: right, edge: right ? "right" : null, cls: "pos", box };
  }
  const top = Math.min(box.stop, box.target), bottom = Math.max(box.stop, box.target);
  if(x >= box.x1 && x <= box.x2 && y > top && y < bottom) return { part: "body", dist: tol + 1, handle: false, axis: "xy", cls: "move", box };
  return null;
}
/** Item 37: a copy of position `d` (Ctrl+D, Duplicate) with id `id`, its three levels a little lower on chart `inst`
    (14 px), unlocked; null when no position fits there. */
function duplicateOf(inst, d, id){
  const box = positionBox(inst, d), { locked, ...rest } = d; void locked;
  let lv = null;
  if(box){
    const p0 = inst.view.yToPrice(box.entry), p1 = inst.view.yToPrice(box.entry + 14);
    if(fin(p0) && fin(p1)) lv = moveLevel(d, "entry", d.entry + (p1 - p0) / box.f, priceDec(inst, d.entry));
  }
  const c = { ...rest, ...(lv || {}), id };
  return levelsOk(c.side, c.entry, c.stop, c.target) ? c : { ...rest, id };
}
/** The bars a drag of `dx` px is on chart `inst` (whole bars). */
const barsOf = (inst, dx) => { const s = barSpacing(inst); return s ? Math.round(dx / s) : 0; };
/** Item 37: what a drag by (dx, dy) px from the press makes of position `base`: the level pressed (the entry takes the
    other two along), plus its right edge for the handle there; the zone moves the whole box (whole bars, and price). */
function drag(inst, { base, part, hit: h, dx, dy }){
  const view = inst.view, f = h.box.f, dec = priceDec(inst, base.entry), patch = {};
  const level = part === "body" ? "entry" : part;
  const p = view.yToPrice(h.box[level] + dy);
  const lv = fin(p) ? moveLevel(base, level, p / f, dec) : null;
  if(lv) Object.assign(patch, lv);
  if(part === "body"){
    const k = barsOf(inst, dx);
    if(k){
      const t = shiftAnchor(inst, base.t, k), t1 = shiftAnchor(inst, base.t1, k), t2 = shiftAnchor(inst, base.t2, k);
      if(t != null && t1 != null && t2 != null) Object.assign(patch, { t, t1, t2 });
    }
  } else if(h.edge === "right"){
    const at = timeAtX(inst, h.box.x2 + dx), i1 = anchorLogical(inst, base.t1);
    if(at && i1 != null){
      const i2 = anchorLogical(inst, at.t);
      patch.t2 = i2 != null && i2 <= i1 ? shiftAnchor(inst, base.t1, 1) ?? base.t2 : at.t;   // never left of its own start
    }
  }
  return Object.keys(patch).length ? patch : null;
}
/** Chart `inst`'s pane: its presses on a position are the drawing engine's (item 37: js/drawings.js attachDrawings,
    one listener for every kind; kept under this name for the wiring of a new chart: item 39 part 2). */
export function attachPositionTool(inst){ attachDrawings(inst); }
let started = false;
/** Wired before the alert lines' own drag (main.js): see attachPositionTool. */
export function initPositionTool(){
  if(started) return;
  started = true;
  registerDrawingType(POSITION, {
    paint, name: (d, inst) => `${sideWord(d.side).toLowerCase()} position at ${fmtPrice(d.entry, priceDec(inst, d.entry))}`,
    offScreen: (inst, d) => isViewReady(inst) && !positionBox(inst, d),
    // the portfolio's value is followed while one is on a chart (not in privacy: no share count then)
    shown: (n, inst) => { my(inst).shownCount = n; queueMicrotask(syncWant); },
    // item 37: the engine's hooks
    hit, drag, valid: n => levelsOk(n.side, n.entry, n.stop, n.target),
    click: (inst, d, part) => { if(part !== "body") opener?.(d, inst); },   // a click on a line: the calculator on it
    dragged: () => { positionStats.drags++; },
    edit: (inst, d) => opener?.(d, inst),
    duplicate: duplicateOf,
    styles: false,
  });
  for(const side of ["long", "short"]) setToolHandler(side, ctx => place(side, ctx), { needsBar: false });
  onSizing(() => { syncWant(); forEachChart(inst => redrawDrawings(inst)); }, "position");
  initDrawingEngine();                                       // item 37: every chart's presses, Escape during a drag
  forEachChart(attachPositionTool);
}
const syncWant = () => wantAccount("chart", charts().some(inst => my(inst).shownCount > 0) && !pref("privacy"));
export function resetPositionToolForTests(){
  started = false; opener = null;
  forEachChart(inst => { my(inst).shownCount = 0; });
  resetDrawingsForTests();                                   // item 37: the engine's history, selection and drag
  registerDrawingType(POSITION, null); setToolHandler("long", null); setToolHandler("short", null);
  for(const k of Object.keys(positionStats)) positionStats[k] = 0;
}
/** What is on chart `inst` (default: the active chart) now (tests, the checker). */
export const positionInfo = (inst = activeChart()) => !inst ? [] : shownOfType(inst, POSITION).map(d0 => { const d = live(inst, d0), w = positionWords(inst, d); return { id: d.id, side: d.side, entry: d.entry, stop: d.stop, target: d.target, box: positionBox(inst, d), ...w }; });
