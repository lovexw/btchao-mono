/* ---------------- item 38: the price scale's controls, the bar countdown, the optional price lines ----------------
   - The scale's mode is one segmented control in the status bar (#scaleSeg: Auto, Log, %, 100 = indexed
     to 100 at the first bar in view); pressing Auto while it is on fits the scale again. Beside it a
     Fit button (the price scale to the bars in view, as a double click on the axis does) and the
     scale's menu, which a right click on the price axis opens too (js/chart-menu.js hands it over;
     everywhere else on the pane the chart's own menu opens). The menu: the mode, invert, lock price to
     bar ratio, fit; the optional lines; the countdown; its settings. Mode, invert and lock are saved
     with the view (view.scaleLog / scalePct / scaleIdx / scaleInvert / scaleLock), lines and countdown
     as settings. The menu's keys are the app's menu pattern (item 46); a choice keeps it open.
   - The optional lines (price-lines.js chartLines) are redrawn when the bars, a tick or a quote of the
     chart symbol arrive, from data that is held anyway: no request of their own.
   - The bar countdown (bar-clock.js): one timer, which runs only while the countdown can be seen: the
     setting on, the tab visible, the last bar in view and a bar forming (a closed market has none). It
     counts in the time the bars have come to (barsNow): the data source's clock (clock.js), not the PC's
     alone, less the delay of the symbol's feed (declared by its quote, and by the trades seen: market.js
     sessions.late).
     It is set anew at each second of the countdown; while it is not running the status bar's own
     one-second clock (main.js) asks whether it should (scaleBeat). Nothing here touches the crosshair's
     path, and an unchanged text draws nothing (chart.js setCountdown).
   Item 39 (part 1): every chart is reached through its instance (js/chart-instance.js). The status bar's control,
   the menu, the Fit button and the settings rows act on the ACTIVE chart (its model's scale fields); the optional
   lines are each chart's own (syncLines(inst): its symbol's lines on its bars); the one countdown timer serves every
   chart on the page (each gets its own text, the timer runs while any can be seen). */
import { $, toast } from "./dom.js";
import { state, persist, viewOnScreen, logOnFred } from "./state.js";
import { activeColumn, activeChart, forEachChart, charts } from "./chart-instance.js";
import { isFred, isQuoteless } from "./userdata.js";                 // item 25
import { FRED_SCALE_WHY } from "./fred-model.js";

import { normPrefs, PREF_DEFAULTS } from "./prefs.js";
import { chartLines, lineWhy, LINE_SETS, LINE_PREFS } from "./price-lines.js";
import { barCloseAt, countdownText, nextTick, barsMoment } from "./bar-clock.js";
import { sourceNow } from "./clock.js";
import { CANDLE_BASES } from "./chart-types.js";
import { sessions, classifySession } from "./market.js";
import { heldQuote, onQuotes, quoteSpeaks, QUOTE_RECENT_MS } from "./quote-store.js";
import { renderLegend } from "./legend.js";
import { setPref, setPrefs, closeMenus, toggleMenu } from "./toolbar.js";
import { registerSetting, openSettings } from "./settings.js";
import { setAxisMenu } from "./chart-menu.js";
import { menuMove, menuTypeahead, isTypeaheadKey } from "./menu-nav.js";
import { setTip } from "./tooltip.js";

const K = s => String(s ?? "").toUpperCase();
const pref = k => normPrefs(state.prefs)[k];
/* Item 39: what this module keeps for one chart (its instance's record): whether its optional lines were drawn. */
const LAYER = Symbol("scale");
const my = inst => inst.layer(LAYER, () => ({ linesHeld: false }));
/** The active chart's model (the page's `state` before main.js made the page chart: tests, boot). */
const activeModel = () => activeChart()?.model ?? state;
const DAILY = ["1d", "1wk", "1mo"];
/** Measurement hook: countdown timers set, texts handed to the chart, line lists handed to the chart. */
export const scaleStats = { ticks: 0, lines: 0 };

/* ---------------- mode, invert, lock ---------------- */
export const SCALE_MODES = Object.freeze([
  { id: "auto", label: "Auto", name: "Auto", hint: "Prices, evenly spaced" },
  { id: "log", label: "Log", name: "Logarithmic", hint: "Equal percentages are equally tall" },
  { id: "pct", label: "%", name: "Percent", hint: "From the first bar in view" },
  { id: "idx", label: "100", name: "Indexed to 100", hint: "The first bar in view is 100" },
].map(Object.freeze));
/** Item 25: the symbol a chart's legend names is a FRED series (moved here from chart.js with the buttons, item 39):
    percent and indexed cannot be chosen on it, it is drawn on the auto (or log) scale while one of them is the choice
    for the other symbols. `m`: the chart's model (default: the active chart's). */
export const fredScale = (m = activeModel()) => isFred(viewOnScreen(m).symbol);
/** The scale's mode of the chart with model `st` (default: the active chart's). */
export const scaleModeNow = (st = activeModel()) => fredScale(st) ? (logOnFred(st) ? "log" : "auto") : st.scalePct ? "pct" : st.scaleIdx ? "idx" : st.scaleLog ? "log" : "auto";
/** Item 25: "" = the mode can be chosen for the symbol on the active chart, else why not. */
export const scaleModeWhy = id => (id === "pct" || id === "idx") && fredScale() ? FRED_SCALE_WHY : "";
/** The price scale of chart `inst` takes its model's mode, invert and lock (item 38: auto, log, percent, indexed to 100,
    one segmented control); the status bar's buttons follow the active chart. */
export function applyScaleMode(inst){
  inst?.view.applyScaleMode();
  renderScaleButtons();
}
/** The status bar's scale buttons, for the active chart (item 25: no percent or indexed on a FRED series). */
export function renderScaleButtons(){
  const m = activeModel();
  const fred = fredScale(m), pct = !fred && !!m.scalePct, idx = !fred && !!m.scaleIdx && !pct, log = fred ? logOnFred(m) : !!m.scaleLog && !pct && !idx;
  for(const [id, on, off] of [["#autoBtn", !pct && !idx && !log], ["#logBtn", log], ["#pctBtn", pct, fred], ["#idxBtn", idx, fred]]){
    const b = $(id); if(!b) continue;
    b.classList.toggle("on", on);
    b.classList.toggle("dis", !!off);
    b.setAttribute?.("aria-pressed", on ? "true" : "false");   // item 43
    if(off) b.setAttribute?.("aria-disabled", "true"); else b.removeAttribute?.("aria-disabled");
  }
}
/** Fit chart `inst`'s price scale to the bars in view (the Fit button, Auto pressed again, a double click on the axis). */
export function fitPriceScale(inst){ inst?.view.fitPrice(); }
const legendAgain = inst => { if(inst?.view.hasSeries()) renderLegend(inst, inst.model.candles[inst.model.candles.length - 1]); };
/** Choose the active chart's scale mode (compare mode chooses percent by itself; a choice made meanwhile stays). */
export function setScaleMode(id){
  if(!SCALE_MODES.some(m => m.id === id)) return;
  const why = scaleModeWhy(id);
  if(why){ toast(why, 4000, { id: "fred" }); return; }
  const inst = activeChart(), m = activeModel();
  if(id === scaleModeNow(m)){ if(id === "auto") fitPriceScale(inst); return; }
  // item 25 fix round 1: on a FRED series Auto and Log leave percent or indexed, hidden there, as they are for the next symbol
  if(fredScale(m) && (m.scalePct || m.scaleIdx)) m.fredLog = id === "log";
  else { m.scaleLog = id === "log"; m.scalePct = id === "pct"; m.scaleIdx = id === "idx"; m.fredLog = false; }
  persist("view"); applyScaleMode(inst); legendAgain(inst); syncScaleMenu();
}
export function setScaleInvert(on){
  const inst = activeChart(), m = activeModel();
  if(!!on === !!m.scaleInvert) return;
  m.scaleInvert = !!on;
  persist("view"); applyScaleMode(inst); syncScaleMenu();
}
export function setScaleLock(on){
  const inst = activeChart(), m = activeModel();
  if(!!on === !!m.scaleLock) return;
  m.scaleLock = !!on;
  persist("view"); applyScaleMode(inst); syncScaleMenu();
}
const LOCK_HINT = () => ["pct", "idx"].includes(scaleModeNow()) ? "On Auto and Log scales" : "Zooming keeps every line's angle";

/* ---------------- the optional price lines ---------------- */
/** The symbol whose bars chart model `m` shows (their meta's; mid-load the previous one's). */
const shownSymbol = m => K(m.meta?.symbol || viewOnScreen(m).symbol);
/** Chart `inst`'s lines of the bars on screen from what is held now (nothing asked, nothing drawn when unchanged). */
export function syncLines(inst, now = Date.now()){
  const L = my(inst), m = inst.model;
  const p = normPrefs(state.prefs), on = Object.fromEntries(LINE_SETS.map(s => [s.id, p[s.pref]]));
  const any = LINE_SETS.some(s => on[s.id]);
  if(!any && !L.linesHeld) return [];
  const sym = shownSymbol(m);
  const list = any && m.candles.length ? chartLines({ on, ...lineSource(m, sym, now) }) : [];
  L.linesHeld = any;
  if(inst.view.setRefLines(sym, list)) scaleStats.lines++;
  return list;
}
function lineSource(m, sym, now){
  const held = heldQuote(sym), ms = String(held?.q?.marketState || "").toUpperCase();
  return { sym, meta: m.meta, quote: held?.q || null, bars: m.candles, interval: viewOnScreen(m).interval, now,
           live: !!held && quoteSpeaks(held, now) && now - held.at < QUOTE_RECENT_MS && ["PRE", "REGULAR", "POST"].includes(ms) };
}
/** What each set says in the menu (the active chart): "" = it draws something now, else why not. */
function lineHints(){
  const m = activeModel();
  const all = Object.fromEntries(LINE_SETS.map(s => [s.id, true])), sym = shownSymbol(m), src = lineSource(m, sym, Date.now());
  const have = new Set((m.candles.length ? chartLines({ on: all, ...src }) : []).map(l => l.set));
  const at = { intraday: !DAILY.includes(src.interval), ext: !!m.shownView?.prepost, extends: m.meta?.hasPrePostMarketData !== false, live: src.live, isRatio: isQuoteless(sym), isFred: isFred(sym) };
  return Object.fromEntries(LINE_SETS.map(s => [s.id, have.has(s.id) ? "" : lineWhy(s.id, at)]));
}

/* ---------------- the bar countdown ---------------- */
let timer = null;
const stopTimer = () => { if(timer != null){ clearTimeout(timer); timer = null; } };
/** When this PC's clock reads `now`: the data source's clock (`real`), the moment the bars of `sym` on screen
    have come to (`t`) and the symbol's session then (final audit A3: bar-clock.js barsMoment), and since when
    trades of its feed have been seen (`since`; null: none); all ms. Null: nothing the chart shows is forming. */
function barsNow(sym, now){
  const real = sourceNow(now), late = sessions.late(sym);
  // (the session of another moment than the pollers': asked past the book's cache, which holds theirs)
  const at = barsMoment({ real, declared: sessions.delayMs(sym), late, sessionAt: t => classifySession(sessions.info(sym), t, sym) });
  return at && { real, t: at.t, session: at.session, since: late?.since ?? null };
}
/** When the bar forming on chart `inst` (default: the active one) closes (ms, as this PC's clock will read), or null:
    not to be shown. */
export function countdownTarget(now = Date.now(), inst = activeChart()){
  const m = inst?.model;
  if(!m || !pref("countdown") || document.hidden || !m.candles.length) return null;
  const v = m.shownView || viewOnScreen(m);
  if(!v || isQuoteless(v.symbol) || !inst.view.lastInView()) return null;
  const b = barsNow(v.symbol, now);
  if(!b) return null;
  const { t, real, since, session } = b;
  const at = barCloseAt({ interval: v.interval, ext: !!v.prepost && !DAILY.includes(v.interval), session, meta: m.meta, now: t, real, since });
  return at == null ? null : at + (now - t);
}
/** The countdown of every chart now, and the one timer for the next second of the soonest while any can be seen.
    -> the active chart's target (ms) or null. */
export function updateCountdown(now = Date.now()){
  stopTimer();
  let next = null, shown = null;
  for(const inst of charts()){
    const at = countdownTarget(now, inst);
    inst.view.setCountdown(at == null ? null : countdownText(at - now));
    if(at == null) continue;
    if(inst === activeChart()) shown = at;
    const wait = nextTick(at, now);
    if(next == null || wait < next) next = wait;
  }
  if(next == null) return null;
  scaleStats.ticks++;
  timer = setTimeout(() => { timer = null; updateCountdown(); }, next);
  return shown;
}
/** The status bar's one-second clock (main.js): starts the countdown when it is not running and there is
    something to count (the market opened, the last bar is back in view). */
export function scaleBeat(now = Date.now()){ if(timer == null && charts().some(inst => countdownTarget(now, inst) != null)) updateCountdown(now); }
/** Test hook: the countdown's timer is set. */
export const countdownRunning = () => timer != null;

/** New bars on chart `inst`, or a live tick (loader.js): its lines and the countdown follow. */
export function scaleTick(inst){
  if(!started || !inst) return;
  syncLines(inst);
  updateCountdown();
}
/** Settings changed (toolbar.js applyPrefs: here, the Settings dialog, another tab). */
export function scalePrefsChanged(changed){
  if(!started || !changed) return;
  if(changed.includes("countdown")) updateCountdown();
  if(changed.some(k => LINE_PREFS.includes(k))) forEachChart(inst => syncLines(inst));
  if(changed.some(k => k === "countdown" || LINE_PREFS.includes(k))) syncScaleMenu();
}

/* ---------------- the menu ---------------- */
const menuEl = () => $("#scaleMenu");
let back = null;                                   // where focus goes when the menu closes
const items = m => [...m.querySelectorAll(".mi")];
const itemLabel = b => (b.querySelector(".lbl")?.firstChild?.textContent ?? "").trim();
function item(role, id, label, hint, run){
  const b = document.createElement("button");
  b.type = "button"; b.className = "mi"; b.tabIndex = -1; b.setAttribute("role", role); b.dataset.id = id;
  const l = document.createElement("span"); l.className = "lbl"; l.append(document.createTextNode(label));
  const h = document.createElement("span"); h.className = "hint"; h.textContent = hint || ""; h.hidden = !hint; l.append(h);
  const tick = document.createElement("span"); tick.className = "tick"; tick.textContent = "✓"; tick.setAttribute("aria-hidden", "true");
  b.append(l, tick);
  b.addEventListener("click", run);
  return b;
}
function group(m, id, title){
  const g = document.createElement("div"); g.setAttribute("role", "group"); g.setAttribute("aria-labelledby", id);
  const h = document.createElement("div"); h.className = "mh"; h.id = id; h.textContent = title;
  g.append(h); m.append(g);
  return g;
}
/* id -> {checked, hint?} of the menu's items now */
function menuState(){
  const am = activeModel(), p = normPrefs(state.prefs), hints = lineHints(), iv = viewOnScreen(am).interval;
  const out = {};
  for(const m of SCALE_MODES) out["mode:" + m.id] = { checked: scaleModeNow() === m.id, hint: scaleModeWhy(m.id), dis: !!scaleModeWhy(m.id) };
  out.invert = { checked: !!am.scaleInvert };
  out.lock = { checked: !!am.scaleLock, hint: LOCK_HINT() };
  for(const s of LINE_SETS) out["line:" + s.id] = { checked: p[s.pref], hint: hints[s.id] };
  out.countdown = { checked: p.countdown, hint: fredScale() ? "Not for a FRED series" : iv === "1wk" || iv === "1mo" ? "On intraday and daily charts" : "" };
  return out;
}
function buildScaleMenu(){
  const m = menuEl();
  m.textContent = "";
  const g1 = group(m, "scModeH", "Price scale");
  for(const x of SCALE_MODES) g1.append(item("menuitemradio", "mode:" + x.id, x.name, "", () => setScaleMode(x.id)));
  const g2 = group(m, "scAxisH", "Axis");
  g2.append(item("menuitemcheckbox", "invert", "Invert scale", "", () => setScaleInvert(!activeModel().scaleInvert)),
            item("menuitemcheckbox", "lock", "Lock price to bar ratio", "", () => setScaleLock(!activeModel().scaleLock)),
            item("menuitem", "fit", "Fit visible data", "Or double-click the scale", () => { closeScaleMenu(); fitPriceScale(activeChart()); }));
  const g3 = group(m, "scLinesH", "Lines");
  for(const s of LINE_SETS) g3.append(item("menuitemcheckbox", "line:" + s.id, s.label, "", () => setPref(s.pref, !pref(s.pref))));
  const g4 = group(m, "scLabelsH", "Labels");
  g4.append(item("menuitemcheckbox", "countdown", "Countdown to bar close", "", () => setPref("countdown", !pref("countdown"))));
  g4.append(item("menuitem", "settings", "Scale settings…", "", () => { closeScaleMenu(); openSettings("chart"); }));
  syncScaleMenu(true);
}
/** Tick what is on now (the menu is open, or being built). */
function syncScaleMenu(force = false){
  const m = menuEl();
  if(!m || !(force || m.classList.contains("open"))) return;
  const st = menuState();
  for(const b of items(m)){
    const s = st[b.dataset.id];
    if(!s) continue;
    if(b.getAttribute("role") !== "menuitem") b.setAttribute("aria-checked", s.checked ? "true" : "false");
    if(s.dis) b.setAttribute("aria-disabled", "true"); else if(b.getAttribute("aria-disabled") != null) b.removeAttribute("aria-disabled");
    if(s.hint !== undefined){ const h = b.querySelector(".hint"); if(h && h.textContent !== s.hint){ h.textContent = s.hint; h.hidden = !s.hint; } }
  }
}
export const isScaleMenuOpen = () => !!menuEl()?.classList.contains("open");
function closeScaleMenu(){
  closeMenus();
  const to = back && back.isConnected ? back : activeColumn();
  back = null;
  to?.focus?.({ preventScroll: true });
}
/** Open the menu from `anchor` (its button), or at client (x, y) (a right click on the axis). */
export function openScaleMenu(anchor, x, y){
  const m = menuEl();
  if(!m) return false;
  if(m.classList.contains("open") && anchor){ closeScaleMenu(); return true; }
  closeMenus();
  buildScaleMenu();
  const a = document.activeElement;
  back = anchor || (a && a !== document.body && !m.contains(a) ? a : null);
  toggleMenu("#scaleMenu", anchor || { getBoundingClientRect: () => ({ left: x, right: x, top: y - 6, bottom: y - 6, width: 0, height: 0 }), getAttribute: () => null });
  const all = items(m);
  (all.find(b => b.getAttribute("role") === "menuitemradio" && b.getAttribute("aria-checked") === "true") || all[0])?.focus({ preventScroll: true });
  return true;
}
/** Whether a pointer event is on chart `inst`'s (default: the active chart's) main pane price axis (right of the
    plot, above the time axis). */
export function onPriceAxis(e, inst = activeChart()){
  const pane = inst?.host("main"), p = inst?.view.plotSize();
  if(!pane || !p || !inst.view.hasSeries()) return false;
  const r = pane.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
  return x > p.width && x <= r.width && y >= 0 && y <= p.height;
}

/* ---------------- settings rows ---------------- */
function registerScaleSettings(){
  const A = (id, order, spec) => registerSetting({ section: "appearance", id, order, ...spec });
  A("candleBasis", 84, { label: "Candles and bars are up against", kind: "choice",
    hint: () => CANDLE_BASES.find(b => b.id === pref("candleBasis"))?.hint || "", options: CANDLE_BASES,
    get: () => pref("candleBasis"), set: v => setPref("candleBasis", v), defaultValue: PREF_DEFAULTS.candleBasis });
  A("candleVolume", 86, { label: "Volume-weighted bodies", kind: "toggle", hint: "A candle's body fades with less volume than its last 20 bars' average",
    get: () => pref("candleVolume"), set: v => setPref("candleVolume", v), defaultValue: PREF_DEFAULTS.candleVolume });
  const C = (id, order, spec) => registerSetting({ section: "chart", id, order, ...spec });
  C("scaleMode", 64, { label: "Price scale", kind: "choice", hint: () => SCALE_MODES.find(m => m.id === scaleModeNow())?.hint || "",
    options: SCALE_MODES.map(m => ({ id: m.id, label: m.name })), get: () => scaleModeNow(), set: setScaleMode, defaultValue: "auto" });
  C("scaleInvert", 66, { label: "Invert scale", kind: "toggle", hint: "High prices at the bottom", get: () => !!activeModel().scaleInvert, set: setScaleInvert, defaultValue: false });
  C("scaleLock", 68, { label: "Lock price to bar ratio", kind: "toggle", hint: LOCK_HINT, get: () => !!activeModel().scaleLock, set: setScaleLock, defaultValue: false });
  C("countdown", 90, { label: "Countdown to bar close", kind: "toggle", hint: "Under the last price, on intraday charts and during the session on daily ones",
    get: () => pref("countdown"), set: v => setPref("countdown", v), defaultValue: PREF_DEFAULTS.countdown });
  LINE_SETS.forEach((s, i) => C(s.pref, 100 + i, { label: `${s.label}: line`, kind: "toggle", get: () => pref(s.pref), set: v => setPref(s.pref, v), defaultValue: PREF_DEFAULTS[s.pref] }));
}

/* ---------------- boot ---------------- */
let started = false;
/** Wire it all (main.js boot, after initSettings and initChartMenu). */
export function initScale(){
  if(started) return;
  started = true;
  registerScaleSettings();
  for(const [id, mode] of [["#autoBtn", "auto"], ["#logBtn", "log"], ["#pctBtn", "pct"], ["#idxBtn", "idx"]]) $(id)?.addEventListener("click", () => setScaleMode(mode));
  $("#fitBtn")?.addEventListener("click", () => fitPriceScale(activeChart()));
  const btn = $("#scaleBtn"), m = menuEl();
  if(btn && m){
    btn.addEventListener("click", () => openScaleMenu(btn));
    btn.addEventListener("keydown", e => { if(e.key === "ArrowDown" || e.key === "ArrowUp"){ e.preventDefault(); if(!isScaleMenuOpen()) openScaleMenu(btn); } });
    m.addEventListener("keydown", e => {
      const all = items(m), i = all.indexOf(document.activeElement);
      if(e.key === "Escape" || e.key === "Tab"){ e.preventDefault(); e.stopPropagation(); closeScaleMenu(); return; }
      if(isTypeaheadKey(e)){
        e.preventDefault(); e.stopPropagation();
        const k = menuTypeahead(all.map(itemLabel), i, e.key);
        if(k != null) all[k].focus();
        return;
      }
      const j = menuMove(i, all.length, e.key);
      if(j != null){ e.preventDefault(); all[j].focus(); }
    });
  }
  // a right click (or a long press) on a chart's price axis: this menu (chart-menu.js hands over the press's chart)
  setAxisMenu((e, inst) => onPriceAxis(e, inst) && openScaleMenu(null, e.clientX, e.clientY));
  forEachChart(attachScale);
  // a drag of the axis ended: with the ratio locked, the scale it left is the new ratio (after the library's own handler)
  for(const type of ["pointerup", "mouseup", "touchend"]) document.addEventListener(type, () => {
    for(const inst of charts()) if(inst.model.scaleLock) requestAnimationFrame(() => inst.view.relock());
  }, true);
  onQuotes(keys => { forEachChart(inst => { if(keys.includes(shownSymbol(inst.model))) syncLines(inst); }); }, "scale");
  document.addEventListener("visibilitychange", () => { if(document.hidden) stopTimer(); else updateCountdown(); });
}
/** Chart `inst`'s pane: a double click on its price axis fits it again (the library turns its own auto-scaling on;
    a locked ratio is taken from that fit). initScale attaches the charts on the page; item 39 part 2, a new cell
    (fix round 1: the listener goes with the chart, inst.signal). */
export function attachScale(inst){
  inst.host("main")?.addEventListener("dblclick", e => { if(onPriceAxis(e, inst)) fitPriceScale(inst); }, { signal: inst.signal });
}
/** Test / checker hook (the active chart). */
export const scaleState = () => ({ mode: scaleModeNow(), invert: !!activeModel().scaleInvert, lock: !!activeModel().scaleLock, running: countdownRunning(),
                                   chart: activeChart()?.view.scaleInfo() ?? null, ...scaleStats });
/** Tests: forget the wiring (a fresh page; every chart's lines start again unheld). */
export function resetScaleForTests(){ stopTimer(); started = false; back = null; forEachChart(inst => { my(inst).linesHeld = false; }); }
