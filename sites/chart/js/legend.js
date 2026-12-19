/* ---------------- legend & crosshair ----------------
   Item 51 (hot path): the legend's elements are built once (the title and OHLC cells, the pane
   labels) or once per indicator set (the indicator rows, rebuilt only when legendLayout's
   signature changes). A render then only writes textContent and a class, and only where the text
   or class differs from what is shown. Every value comes from one index: chart.js keeps the bar
   time -> index map and each indicator's values aligned to the bars (legend-model.js reads them).
   Crosshair moves are coalesced: the library may report several per frame, the legend is
   rendered once per animation frame with the latest position (frames.js). Item 41 part 2: the panes
   are one lightweight-charts chart's, whose one crosshair the library draws through every pane
   itself; the event names the pane the pointer is in (chart.js keyAtIndex).
   Item 43 (polish): every legend line sits on a translucent, blurred backing of its own (app.css
   .lg-line: --legend-bg), so it reads over dense candles; the title line has a chevron that folds
   the indicator rows away (saved: view.legendCollapsed); each indicator row and each RSI/MACD pane
   label shows, on hover or keyboard focus, an eye (hide: the series stays, undrawn; saved as
   indicators[].hidden), a gear when a settings handler is registered (item 36:
   setIndicatorSettings; until then there is none, so no dead control) and a ✕ (remove = the
   indicator off); a pane label also has a maximise button. More than six rows fold behind
   "+N more". Values are coloured like their series (--ind-<key>-text tokens: the series colours
   lightened or darkened to 4.5:1 on the backing). The bar's time is shown in the display time
   zone (timezone.js). None of this writes to the DOM for an unchanged bar.
   Item 44: a pane label also has a fold button (the pane shrinks to its label, js/panes.js) before
   the maximise button; maximising a folded pane unfolds it first.
   Item 39 (part 1): a legend is its chart's (js/chart-instance.js): its elements are the instance's hosts
   (legendTop, ohlc, indLegend, legendMore, legendPos, rsiLabel, macdLabel, rsLabel inside its column), what it
   built and last rendered is the instance's record, its values come from that chart's view and model, and a
   press on one of its controls acts on that chart. */
import { persist, persistView, setIndicatorOn, removeInstance, viewOnScreen, ivLabel } from "./state.js";
import { instancesOf } from "./indicator-model.js";                  // item 36
import { chartPalette } from "./theme.js";
import { readableOn } from "./color.js";
import { charts, forEachChart } from "./chart-instance.js";
import { wantsCross, redrawDrawings, requestRedraw } from "./drawings.js";
import { togglePaneFolded, setPaneFolded, isPaneFolded } from "./panes.js";
import { legendLayout, legendReadout, legendTitle, legendFold } from "./legend-model.js";
import { setTip } from "./tooltip.js";
import { frameCoalescer } from "./frames.js";
import { barTimeText } from "./timezone.js";
import { renderEventTip } from "./chart-events.js";      // item 16: the event markers' tooltip
import { openListMenu } from "./chart-menu.js";              // final audit A5: a pane label's "more" on a phone
import { closeMenus, isMenuOpen } from "./toolbar.js";

/** Measurement hook (item 51 Accept): crosshair events received, frames rendered, the scripting
    time of each frame's legend work in ms (last, max, sum, the last 600), and of the event
    handler itself (eventMax, eventSum). */
export const crossStats = { events: 0, frames: 0, last: null, max: 0, sum: 0, recent: [], eventMax: 0, eventSum: 0 };

/* A text or class slot remembers what it last wrote, so an unchanged value costs no DOM write. */
const slot = el => ({ el, t: null, c: null, a: {} });
const put = (s, text) => { if(s.t !== text){ s.el.textContent = text; s.t = text; } };
const putClass = (s, cls) => { if(s.c !== cls){ s.el.className = cls; s.c = cls; } };
const putAttr = (s, k, v) => { if(s.a[k] !== v){ s.el.setAttribute(k, v); s.a[k] = v; } };
// item 46: the tooltip is the custom one (data-tip, js/tooltip.js), not a title attribute
const putTitle = (s, v) => { if(s.tt !== v){ setTip(s.el, v); s.tt = v; } };
const make = (tag, cls) => { const e = document.createElement(tag); if(cls) e.className = cls; return e; };
/** Item 20 fix round 1: what a price-scale overlay's row adds while the scale is in percent mode; item 38:
    while it is indexed to 100. */
export const PCT_NOTE = "not drawn in %", IDX_NOTE = "not drawn when indexed";

/* ---- item 43: the row controls ---- */
const ICONS = {
  // the eye; its slash is shown by CSS while the row is hidden (.hid), so a toggle swaps no markup
  eye: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"></path><circle cx="12" cy="12" r="2.6"></circle><path class="slash" d="M4 4l16 16"></path></svg>',
  gear: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="3"></circle><path d="M12 2v3m0 14v3M2 12h3m14 0h3M4.9 4.9l2.1 2.1m10 10 2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1"></path></svg>',
  remove: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"></path></svg>',
  // maximise corners; restore (two inward corners) shown by CSS while the pane is maximised (.max)
  max: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path class="i-max" d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"></path><path class="i-restore" d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"></path></svg>',
  // item 44: fold the pane to its label (a chevron down); unfold (a chevron up) shown by CSS while folded
  fold: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path class="i-fold" d="m6 9 6 6 6-6"></path><path class="i-unfold" d="m6 15 6-6 6 6"></path></svg>',
  chev: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="m6 15 6-6 6 6"></path></svg>',
  // final audit A5: a pane label's "more" on a phone (its settings and fold)
  plmore: '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.9"></circle><circle cx="12" cy="12" r="1.9"></circle><circle cx="19" cy="12" r="1.9"></circle></svg>',
};
let settingsHandler = null;
/** Item 36: register the indicator settings dialog, fn(key, anchorElement, inst); the legend rows and
    pane labels of every chart then show a gear that calls it (rebuilt at the next render). null removes it. */
export function setIndicatorSettings(fn){ settingsHandler = typeof fn === "function" ? fn : null; forEachChart(inst => { const L = my(inst); L.rows = null; L.labels = null; }); }

function button(act, key, label){
  const b = make("button", "lg-btn");
  b.type = "button";
  b.dataset.act = act; b.dataset.key = key;
  b.setAttribute("aria-label", label); setTip(b, label);
  b.innerHTML = ICONS[act === "remove" ? "remove" : act];
  return b;
}
/** The hover controls of an indicator row / a pane label (`pane`: with the maximise button; item 36: `gear`, the
    settings, for an instance: not the relative strength's pane, which has no settings of its own).
    Final audit A5: a pane label with a gear also has a "more" button (.lg-acts.has-more): on a phone (app.css) it stands
    for the gear and the fold, which give way, so the five 40 px controls (eye, gear, fold, maximise, ✕) do not leave
    MACD's name as "MA…" at 375 px; elsewhere it is not shown. */
function actions(key, name, pane, gear = true){
  const box = make("span", "lg-acts");          // fix round 1: not "acts" (the dialogs' button rows)
  const eye = button("eye", key, `Hide ${name}`);
  box.append(eye);
  if(pane && settingsHandler && gear){
    const more = button("plmore", key, `${name}: settings and fold`);
    more.setAttribute("aria-haspopup", "menu"); more.setAttribute("aria-expanded", "false"); more.setAttribute("aria-controls", "chartMenu");
    more.dataset.menubtn = "";                  // (closeMenus says it is closed)
    box.classList.add("has-more"); box.append(more);
  }
  if(settingsHandler && gear) box.append(button("gear", key, `${name} settings`));
  let mx = null, fd = null;
  if(pane){
    fd = button("fold", key, `Fold the ${name} pane`); box.append(fd);          // item 44
    mx = button("max", key, `Maximise the ${name} pane`); box.append(mx);
  }
  box.append(button("remove", key, `Remove ${name}`));
  return { box, eye: slot(eye), max: mx && slot(mx), fold: fd && slot(fd) };
}
/** The eye's label and pressed state for a hidden / shown indicator (written only on a change). */
function paintEye(s, name, hidden){
  const tip = hidden ? `Show ${name}` : `Hide ${name}`;
  putAttr(s, "aria-pressed", hidden ? "true" : "false");
  putAttr(s, "aria-label", tip); putTitle(s, tip);
}

/* Item 39: what a legend keeps for its chart (the instance's record). */
const LAYER = Symbol("legend");
const my = inst => inst.layer(LAYER, () => ({
  title: null,      // {sym, name, detail, tr, chev}
  ohlc: null,       // {box, o, h, l, c, cLabel, oneCells, ha, haCell, chg, vol, volCell, time}
  rows: null,       // {sig, list: [{key, name, row, b, eye}], host, more}
  labels: null,     // {rsi, macdLine, macdSig, rsiBox, macdBox, rsiEye, macdEye, rsiMax, macdMax}
  expanded: false,  // item 43: "+N more" opened (not saved)
  lastAt: -1,       // item 20: the bar the legend was last rendered for (-1: none on screen / the given bar)
  posEls: null,     // item 28: the position line's elements
  crossSrc: null,   // the pane of the latest crosshair event
  crossFrame: null, // one frame's crosshair work (made with the record: crossWork)
}));

function buildTitle(inst){
  const L = my(inst), host = inst.host("legendTop"); host.textContent = "";
  const sym = make("span", "sym"), name = make("span", "mut"), detail = make("span", "mut");
  const tr = make("span", "tr off");          // item 17: "Total return (dividends reinvested)" while shown
  // item 43: the chevron that folds the indicator rows away (shown while there are rows)
  const chev = make("button", "lg-btn lg-chev off");
  chev.type = "button"; chev.dataset.act = "collapse"; chev.dataset.key = "";
  chev.setAttribute("aria-controls", "indLegend");
  chev.innerHTML = ICONS.chev;
  host.append(sym, name, detail, tr, chev);
  L.title = { sym: slot(sym), name: slot(name), detail: slot(detail), tr: slot(tr), chev: slot(chev) };
}
/* the markup the pre-item-51 innerHTML produced: <span>O <b class="num up">…</b></span> … */
function buildOhlc(inst){
  const box = inst.host("ohlc"); box.textContent = "";
  const cell = label => { const s = make("span"), b = make("b", "num"); s.append(label + " ", b); box.append(s); return { s, b }; };
  const o = cell("O"), h = cell("H"), l = cell("L"), c = cell("C"), ha = cell("HA");   // item 38: the Heikin-Ashi close beside the real one
  const chgCell = make("span", "num"), chg = make("b"); chgCell.append(chg); box.append(chgCell);
  const vol = cell("Vol");
  const time = make("span", "num time"); box.append(time);     // item 42: --text-3 (app.css)
  my(inst).ohlc = { box: slot(box), o: slot(o.b), h: slot(h.b), l: slot(l.b), c: slot(c.b),
           cLabel: { ...slot(c.s.firstChild), t: "C " }, oneCells: [o, h, l].map(x => ({ ...slot(x.s), c: "" })), ha: slot(ha.b), haCell: slot(ha.s), chgCell: slot(chgCell), chg: slot(chg),
           volCell: slot(vol.s), vol: slot(vol.b), time: slot(time) };
}
/** Item 36: an element coloured like its series: the tone's theme token (app.css [data-ind], so a theme change
    recolours it with no DOM write), or the colour the user picked, with a text colour made readable on this theme's
    chart background (color.js readableOn). */
function paintInd(el, tone, color, bg){
  if(color){ el.style.setProperty("--ind", color); el.style.setProperty("--ind-text", readableOn(color, bg, 4.5)); }
  else el.dataset.ind = tone;
}
const chartBg = inst => chartPalette(inst.model.theme, inst.model.scheme).bg;
function buildRows(inst, layout, sig){
  const host = inst.host("indLegend"); host.textContent = "";
  const list = [], notes = [], bg = chartBg(inst);
  // item 42: the dot's colour is the theme token of its indicator (app.css [data-ind]), so a theme
  // change recolours it with no DOM write here; item 43: the value is the indicator's text token
  // (--ind-<key>-text on the row, by the same [data-ind] rule). Item 36: an instance's tone, or its picked colour
  const add = r => {
    const row = make("div", "row"), dot = make("span", "dot"), b = make("b", "num");
    paintInd(row, r.tone, r.color, bg); paintInd(dot, r.tone, r.color, bg);
    row.dataset.key = r.key;
    const nm = r.name;
    const acts = actions(r.key, nm, false);
    // item 20 fix round 1: shown (app.css .row.pct) while the main scale is in percent mode, where
    // the price-scale overlays are not drawn (chart.js overlayDrawn); the value stays readable
    const note = make("span", "lg-note"); note.textContent = PCT_NOTE;
    if(!r.canvas) notes.push(slot(note));              // item 36 part 2: the volume profile is drawn in % too
    // item 36 part 2: several values (Ichimoku, pivots ...), each in its own line's colour, apart by a space
    let vals = null;
    if(r.multi){
      vals = r.values.map(v => { const e = make("b", "num"); paintInd(e, v.tone, v.color, bg); return e; });
      row.append(dot, nm + " ");
      vals.forEach((e, k) => { if(k) row.append(" "); row.append(e); });
      row.append(" ", note, acts.box);
    } else row.append(dot, nm + " ", b, " ", note, acts.box);   // the space: read as words, not drawn (flex)
    host.append(row);
    list.push({ key: r.key, name: nm, row: slot(row), b: slot(b), vals: vals && vals.map(e => ({ ...slot(e), c: "num" })), canvas: !!r.canvas, eye: acts.eye });
  };
  for(const r of layout.lines) add(r);
  const more = inst.host("legendMore");
  my(inst).rows = { sig, list, notes, host: slot(host), more: more && slot(more) };
}
/** Item 36: every sub-pane's label (one per instance pane, in stacking order, and the relative strength's). */
function buildLabels(inst, layout, sig){
  // item 42: the pane labels like the indicator rows: a dot in the series colour; item 43: the
  // values in the series' text colours, the same hover controls plus maximise
  const bg = chartBg(inst);
  const value = (tone, color) => { const d = make("span", "dot"), b = make("b", "num"); paintInd(d, tone, color, bg); paintInd(b, tone, color, bg); return [d, b]; };
  // item 46 fix round 1: the name is a box of its own that stays on one line (app.css .pl-name; its
  // parameters give way on a phone, .pl-args), so a narrow pane squeezes the name, never the values
  const name = (n, args) => { const s = make("span", "pl-name"), p = make("span", "pl-args"); p.textContent = args ? " " + args : ""; s.append(n, p, " "); return s; };
  const panes = new Map();
  for(const p of layout.panes){
    const host = inst.paneLabel?.(p.key); if(!host) continue;
    host.textContent = "";
    const acts = actions(p.key, p.name, true), vals = [];
    host.append(name(p.short, p.args));
    p.values.forEach((v, i) => { const [d, b] = value(v.tone, v.color); if(i) host.append(" "); host.append(d, b); vals.push(slot(b)); });   // the spaces keep the text readable as text
    host.append(acts.box);
    panes.set(p.key, { key: p.key, name: p.name, box: slot(host), vals, eye: acts.eye, max: acts.max, fold: acts.fold, el: host });
  }
  // item 20: relative strength (rebased to 100 at the first bar in view) and its 50-bar average;
  // its parameters name the benchmark ("vs SPY · 50"), written by renderAt when it changes
  const rsHost = inst.host("rsLabel");
  let rs = null;
  if(rsHost){
    rsHost.textContent = "";
    const [rld, rl] = value("rs", null), [rad, ra] = value("rsAvg", null);
    const acts = actions("rs", "Relative strength", true, false);
    const nm = make("span", "pl-name"), args = make("span", "pl-args");
    nm.append("RS", args, " ");
    rsHost.append(nm, rld, rl, " ", rad, ra, acts.box);
    rs = { line: slot(rl), avg: slot(ra), box: slot(rsHost), args: slot(args), eye: acts.eye, max: acts.max, fold: acts.fold, el: rsHost };
  }
  my(inst).labels = { sig, panes, rs };
}
/** Item 36: the labels on screen are the ones built (a pane host made again has a new label element). */
const labelsCurrent = (inst, labels, layout) => layout.panes.every(p => { const l = labels.panes.get(p.key), h = inst.paneLabel?.(p.key); return !h || (l && l.el === h); })
  && (!labels.rs || labels.rs.el === inst.host("rsLabel"));
/* Item 20: compare mode's legend rows (js/compare.js registers its painter: fn(inst, i) for bar i on
   chart inst's screen, called with every render of its legend, so its rows follow the crosshair in the same frame). */
let compareRows = null;
export function setCompareRows(fn){ compareRows = typeof fn === "function" ? fn : null; }
/* Item 20: the relative-strength label's parameters ("vs SPY · 50"; js/compare.js; fn(inst)). */
let rsArgsText = () => "";
export function setRsArgs(fn){ rsArgsText = typeof fn === "function" ? fn : () => ""; }
/* Item 28: a chart symbol's position line (its legendPos host; js/portfolio.js registers fn(inst) ->
   {lead, pl, cls} | null: none held, the eye on, or positions off the chart). It follows the live
   price, not the crosshair, and is written compare-first like every legend slot. */
let positionReadout = null;
export function setPositionReadout(fn){ positionReadout = typeof fn === "function" ? fn : null; }
function renderPosition(inst){
  const L = my(inst), box = inst.host("legendPos");
  if(!box) return;
  if(!L.posEls || L.posEls.box.el !== box){
    box.textContent = "";
    const lead = make("span"), pl = make("b");
    box.append(lead, " ", pl);
    L.posEls = { box: slot(box), lead: slot(lead), pl: slot(pl) };
  }
  const posEls = L.posEls;
  let r = null;
  try{ r = positionReadout ? positionReadout(inst) : null; }catch(e){ r = null; }
  if(!r){ putClass(posEls.box, "lg-line off"); return; }
  putClass(posEls.box, "lg-line");
  put(posEls.lead, r.lead || ""); put(posEls.pl, r.pl || ""); putClass(posEls.pl, r.cls || "");
}
/** Item 28: chart `inst`'s position line alone (the portfolio changed, the eye, a live price). */
export function renderPositionLine(inst){ renderPosition(inst); }

function renderTitle(inst, nRows){
  const L = my(inst), m = inst.model, view = inst.view;
  if(!L.title) buildTitle(inst);
  const title = L.title;
  // item 45: the view whose bars are on screen (while another one loads, the previous one's bars stay)
  const v = viewOnScreen(m);
  const t = legendTitle(v.symbol, m.meta, ivLabel(v.interval), view.totalReturnInfo(), view.extInfo());
  put(title.sym, t.sym); put(title.name, t.name); put(title.detail, t.detail);
  putClass(title.tr, t.tr ? "tr" : "tr off"); put(title.tr, t.tr);
  // item 43: the chevron, while there are rows: pointing up = rows shown (click folds them)
  const folded = legendFolded(inst);
  putClass(title.chev, nRows ? (folded ? "lg-btn lg-chev folded" : "lg-btn lg-chev") : "lg-btn lg-chev off");
  putAttr(title.chev, "aria-expanded", folded ? "false" : "true");
  const tip = folded ? `Show the indicator values (${nRows})` : "Hide the indicator values";
  putAttr(title.chev, "aria-label", tip); putTitle(title.chev, tip);
}
/** Item 43: the legend's rows folded or hidden. `n` = the rows shown at this bar (fix round 1: a
    row whose indicator has no value there is not shown, so it does not count towards the fold). */
function renderRowState(inst, n){
  const L = my(inst), rows = L.rows;
  const folded = legendFolded(inst);
  putClass(rows.host, folded ? "collapsed" : "");
  const f = legendFold(n, L.expanded);
  if(rows.more){
    putClass(rows.more, !folded && f.more ? "lg-line lg-more" : "lg-line lg-more off");
    put(rows.more, f.fold ? `+${f.more} more` : "Show less");
    putAttr(rows.more, "aria-expanded", f.fold ? "false" : "true");
  }
  return f.limit;
}
/** Item 20: a pan or zoom moved the first bar in view of chart `inst`, which the compare rows' percent and the
    relative strength (rebased there) count from: its legend again at the same bar (compare-first
    writes: nothing for an unchanged text). Only while either is shown (main.js rangeChange). */
export function legendRangeChanged(inst){
  const m = inst.model, view = inst.view;
  if(!((m.compares || []).length || m.ind.rs) || !view.barCount()) return;
  const lastAt = my(inst).lastAt;
  const n = view.barCount(), i = lastAt >= 0 && lastAt < n ? lastAt : n - 1;
  renderAt(inst, i, view.barAt(i));
}
/* Item 36 part 2: the readout of an indicator drawn by a module of its own (js/volume-profile.js registers fn(inst, key)
   -> {poc, vaLo, vaHi} | null for the bars in view of chart inst). */
let canvasValues = null;
export function setCanvasValues(fn){ canvasValues = typeof fn === "function" ? fn : null; }
/** Item 36 part 2: chart `inst`'s legend again at the bar it last showed (the volume profile of the bars in view was
    computed again: its row follows). */
export function legendRefresh(inst){
  const view = inst.view, n = view.barCount(); if(!n) return;
  const lastAt = my(inst).lastAt, i = lastAt >= 0 && lastAt < n ? lastAt : n - 1;
  renderAt(inst, i, view.barAt(i));
}
/** Chart `inst`'s legend for bar i of the bars on screen (bar: that bar, or a bar not on screen with i = -1). */
function renderAt(inst, i, bar){
  const L = my(inst), m = inst.model, view = inst.view;
  L.lastAt = i;
  const layout = legendLayout(view.shownIndicators());
  // item 36: a colour the user picked is made readable on the theme's background: another theme builds the rows again
  const picked = layout.lines.some(r => r.color) || layout.panes.some(p => p.values.some(v => v.color));
  const sig = layout.sig + (picked ? "|" + m.theme : "");
  if(!L.rows || L.rows.sig !== sig) buildRows(inst, layout, sig);
  const rows = L.rows;
  renderTitle(inst, rows.list.length);
  renderPosition(inst);                                 // item 28
  if(!L.ohlc) buildOhlc(inst);
  if(!L.labels || L.labels.sig !== sig || !labelsCurrent(inst, L.labels, layout)) buildLabels(inst, layout, sig);
  const ohlc = L.ohlc, labels = L.labels;
  const hidden = m.indHidden || {};
  if(layout.panes.length || layout.rs){
    const mx = view.maximised(), fo = m.paneFolded || {};
    const maxes = [], folds = [];
    for(const p of labels.panes.values()){
      putClass(p.box, "pane-label" + (hidden[p.key] ? " hid" : "") + (mx === p.key ? " max" : "") + (fo[p.key] ? " folded" : ""));
      paintEye(p.eye, p.name, !!hidden[p.key]);
      maxes.push([p.max, p.key, p.name]); folds.push([p.fold, p.key, p.name]);
    }
    if(labels.rs){                                      // item 20
      putClass(labels.rs.box, "pane-label" + (hidden.rs ? " hid" : "") + (mx === "rs" ? " max" : "") + (fo.rs ? " folded" : ""));
      paintEye(labels.rs.eye, "Relative strength", !!hidden.rs);
      put(labels.rs.args, " " + rsArgsText(inst));
      maxes.push([labels.rs.max, "rs", "relative strength"]); folds.push([labels.rs.fold, "rs", "relative strength"]);
    }
    for(const [s, key, nm] of maxes){
      const on = mx === key, tip = on ? `Restore the ${nm} pane` : `Maximise the ${nm} pane`;
      putAttr(s, "aria-pressed", on ? "true" : "false"); putAttr(s, "aria-label", tip); putTitle(s, tip);
    }
    // item 44: the fold button (pressed while the pane is folded to its label)
    for(const [s, key, nm] of folds){
      const on = !!fo[key], tip = on ? `Unfold the ${nm} pane` : `Fold the ${nm} pane`;
      putAttr(s, "aria-pressed", on ? "true" : "false"); putAttr(s, "aria-label", tip); putTitle(s, tip);
    }
  }
  // item 17: the first bar's change is against the range's previous close on the drawn basis
  // item 36 part 2: an indicator with no tracker (the volume profile) gives its readout through canvasValues
  const r = legendReadout(bar, i > 0 ? view.barAt(i - 1) : null, i, m.meta, layout, key => view.values(key) ?? (canvasValues ? canvasValues(inst, key) : null),
                          i === 0 && bar ? view.factorAt(bar.time) : 1, b => barTimeText(b, m.timezone), i >= 0 ? view.drawnBar(i) : null);
  if(compareRows) compareRows(inst, i);                 // item 20: the compare rows at the same bar
  if(!r){ renderRowState(inst, rows.list.length); putClass(ohlc.box, "lg-line off"); return; }
  putClass(ohlc.box, "lg-line");                       // item 43: the line's backing
  const num = "num " + r.cls;
  put(ohlc.o, r.o); put(ohlc.h, r.h); put(ohlc.l, r.l); put(ohlc.c, r.c); put(ohlc.chg, r.chg);
  for(const k of ["o", "h", "l", "c", "chgCell"]) putClass(ohlc[k], num);
  for(const s of ohlc.oneCells) putClass(s, r.one ? "off" : "");                 // item 25: a FRED series has one value per date
  put(ohlc.cLabel, r.one ? "Value " : "C ");
  putClass(ohlc.haCell, r.ha ? "ha" : "off"); if(r.ha){ put(ohlc.ha, r.ha); putClass(ohlc.ha, "num " + r.haCls); }   // item 38
  putClass(ohlc.volCell, layout.vol ? "" : "off"); if(layout.vol) put(ohlc.vol, r.vol);
  put(ohlc.time, r.time);
  // fix round 1: only the rows with a value at this bar are shown, so only they count towards
  // the six before "+N more" (and fold in their order)
  const texts = rows.list.map(x => r.lines[x.key] ?? null);
  const limit = renderRowState(inst, texts.filter(x => x != null).length);
  let shown = 0;
  const pct = !!(m.scalePct || m.scaleIdx) && !r.one;      // item 20 fix round 1: the overlays are not drawn (item 25: a FRED series' are)
  if(pct) for(const s of rows.notes) put(s, m.scalePct ? PCT_NOTE : IDX_NOTE);      // item 38
  rows.list.forEach((x, k) => {
    const text = texts[k];
    const hid = !!hidden[x.key];
    const fold = text != null && shown++ >= limit;
    // "row" / "row off" exactly as before item 43 when nothing else applies
    putClass(x.row, "row" + (x.vals ? " multi" : "") + (text == null ? " off" : "") + (hid ? " hid" : "") + (fold ? " fold" : "") + (pct && !x.canvas ? " pct" : ""));
    if(text != null && x.vals){ x.vals.forEach((s, k) => { const v = text[k]; putClass(s, v == null ? "num off" : "num"); if(v != null) put(s, v); }); }
    else if(text != null) put(x.b, text);
    paintEye(x.eye, x.name, hid);
  });
  // item 36: every pane label's values
  for(const p of labels.panes.values()){ const v = r.panes[p.key]; if(v) p.vals.forEach((s, k) => put(s, v[k] ?? "—")); }
  if(layout.rs && labels.rs){ put(labels.rs.line, r.rsLine); put(labels.rs.avg, r.rsAvg); }   // item 20
}

/** Render chart `inst`'s legend for `bar` (callers pass the last bar after a load or a tick). It is found
    on screen by its time (one map lookup); a bar that is not on screen is shown without values. */
export function renderLegend(inst, bar){
  const view = inst.view, n = view.barCount();
  let i = -1;
  if(bar){ i = n && view.barAt(n - 1) === bar ? n - 1 : view.indexOfTime(bar.time); }
  renderAt(inst, i, i >= 0 ? view.barAt(i) : bar);
}
/** The bar at a crosshair time on chart `inst`'s screen (O(1)), or null. */
export function barAt(inst, time){
  const view = inst.view, n = view.barCount();
  if(time == null) return n ? view.barAt(n - 1) : undefined;
  const i = view.indexOfTime(time);
  return i >= 0 ? view.barAt(i) : null;
}
const renderLast = inst => renderLegend(inst, inst.model.candles[inst.model.candles.length - 1]);

/* ---- item 43: what a legend's controls do (on its own chart) ---- */
/** The eye: indicator `key` of chart `inst` drawn or not (it stays on, with its legend row and values). */
export function toggleHidden(inst, key){
  const m = inst.model, h = { ...(m.indHidden || {}) };
  if(h[key]) delete h[key]; else h[key] = true;
  m.indHidden = h;
  persist("ind");
  inst.view.applyHidden();
  if(inst.view.canvasIndicators?.().some(x => x.id === key)) redrawDrawings(inst);     // item 36 part 2: the volume profile is the overlay's
  renderLast(inst);
}
/** The ✕: indicator `key` of chart `inst` off, exactly as unticking it in the Indicators menu (state.js
    setIndicatorOn: its eye is forgotten too). Item 36: an instance id takes that instance off the chart
    (state.js removeInstance: its eye, pane height and fold forgotten with it). */
export function removeIndicator(inst, key){
  const m = inst.model;
  if(instancesOf(m).some(x => x.id === key)) removeInstance(m, key);
  else if(m.ind[key]) setIndicatorOn(key, false, m);
  else return;
  persistView();
  inst.view.syncIndicators();
  renderLast(inst);
  removedListeners.forEach(fn => { try{ fn(inst, key); }catch(e){ /* a listener must not stop the others */ } });
}
/* Item 36: told when an indicator was taken off a chart by its ✕ (the Indicators dialog's counts). */
const removedListeners = new Set();
export function onIndicatorRemoved(fn){ removedListeners.add(fn); return () => removedListeners.delete(fn); }
/** The chevron: chart `inst`'s indicator rows folded away or shown (saved with the view). Item 46: on a phone
    the chevron folds or shows them for this visit only (compactFold, the page's), not saved. */
export function toggleLegendCollapsed(inst){
  if(compactFold != null){ compactFold = !compactFold; forEachChart(renderLast); return; }
  inst.model.legendCollapsed = !inst.model.legendCollapsed;
  persist("view");
  renderLast(inst);
}
/* Item 46: on a phone the indicator rows (40 px tall each under a finger) would cover a third of
   the chart, so they start folded under the chevron there, whatever the saved choice is; the saved
   choice is untouched and applies again on a wider window. null: no override. */
let compactFold = null;
/** js/layout.js: the phone layout began (true) or ended (false). */
export function setLegendCompact(on){
  const next = on ? true : null;
  if((compactFold != null) === !!on) return;
  compactFold = next;
  forEachChart(inst => { if(inst.model.candles.length) renderLast(inst); });
}
const legendFolded = inst => compactFold ?? !!inst.model.legendCollapsed;
function act(inst, btn){
  const { act: a, key } = btn.dataset, view = inst.view;
  if(a === "eye") toggleHidden(inst, key);
  else if(a === "remove") removeIndicator(inst, key);
  else if(a === "gear"){ if(settingsHandler) settingsHandler(key, btn, inst); }
  else if(a === "max"){
    if(view.maximised() !== key && isPaneFolded(inst, key)) setPaneFolded(inst, key, false);      // item 44: a folded pane unfolds to be maximised
    view.setMaximised(view.maximised() === key ? null : key); renderLast(inst);
  }
  else if(a === "fold"){ togglePaneFolded(inst, key); renderLast(inst); }      // item 44
  else if(a === "plmore") paneMore(inst, btn, key);                             // final audit A5
  else if(a === "collapse") toggleLegendCollapsed(inst);
  else if(a === "more"){ const L = my(inst); L.expanded = !L.expanded; renderLast(inst); }
}
/** Final audit A5: a pane label's "more" (a phone's): its settings, and fold / unfold (not while it is maximised, as its
    fold button), in the chart's menu under the button; a second press closes it. */
function paneMore(inst, btn, key){
  if(isMenuOpen() && btn.getAttribute("aria-expanded") === "true"){ closeMenus(); return; }
  const name = my(inst).labels?.panes?.get(key)?.name || key, folded = isPaneFolded(inst, key);
  const list = [{ label: `${name} settings`, run: () => { if(settingsHandler) settingsHandler(key, btn, inst); } }];
  if(inst.view.maximised() !== key)
    list.push({ label: folded ? `Unfold the ${name} pane` : `Fold the ${name} pane`, run: () => { togglePaneFolded(inst, key); renderLast(inst); } });
  openListMenu(list, btn);
}
/** Wire chart `inst`'s legend and pane labels' controls (one delegated listener on its column). initLegend attaches
    the charts on the page; item 39 part 2, a new cell (fix round 1: the listener goes with the chart, inst.signal). */
export function attachLegend(inst){
  const col = inst.host("col");
  if(!col) return;
  col.addEventListener("click", e => {
    const b = e.target.closest?.("[data-act]");          // the row / label buttons, the chevron, "+N more"
    if(!b) return;
    e.preventDefault();
    act(inst, b);
  }, { signal: inst.signal });
}
/** Wire every chart's legend (main.js boot). */
export function initLegend(){ forEachChart(attachLegend); }

/* one frame's crosshair work on chart `inst`: its legend at the latest position, a trend line being placed, and
   (item 16) the event tooltip of a marker under the pointer on its main pane */
const crossWork = inst => frameCoalescer(p => {
  const t0 = performance.now(), L = my(inst), view = inst.view;
  const time = p && p.time;
  const i = time != null ? view.indexOfTime(time) : -1, n = view.barCount();
  const at = i >= 0 ? i : n - 1;                       // off the bars: the last bar, as before
  renderAt(inst, at, at >= 0 ? view.barAt(at) : undefined);
  if(wantsCross(inst)) requestRedraw(inst, p);             // item 37: once in the next frame, the preview at the crosshair (part 2: or the magnet's ring)
  renderEventTip(inst, p, L.crossSrc);
  const ms = performance.now() - t0;
  crossStats.frames++; crossStats.last = ms; crossStats.sum += ms; if(ms > crossStats.max) crossStats.max = ms;
  crossStats.recent.push(Math.round(ms * 1000) / 1000); if(crossStats.recent.length > 600) crossStats.recent.shift();
});
/** A crosshair event of chart `inst` from its pane `src` (chart.js handlers.crosshair, through main.js): its legend
    rendered once a frame. Item 41 part 2: the panes are one chart's, whose crosshair the library draws through every
    pane itself (nothing to carry into the other panes). */
export function onCrosshair(inst, p, src){
  const t0 = performance.now();
  crossStats.events++;
  const L = my(inst);
  L.crossSrc = src;
  (L.crossFrame || (L.crossFrame = crossWork(inst))).push(p);
  const ms = performance.now() - t0;
  crossStats.eventSum += ms; if(ms > crossStats.eventMax) crossStats.eventMax = ms;
}
