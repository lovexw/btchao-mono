/* ---------------- loading, empty and error states on the page (item 45) ----------------
   Paints what js/load-model.js decides, in #chartCol:
   - #loadBar   the 2 px indeterminate bar under the top bar while a load of new bars is out;
   - #loadBox   a transparent layer over the chart meanwhile (the previous view's bars stay
                visible, undimmed; no crosshair, pan or drawing on them), with the spinner only
                once the load has run past 400 ms;
   - #chartSkel the skeleton (grey candles and axis lines) until the first bars ever;
   - #errBox    the full-pane message, only when there is nothing to show at all. For "the local
                server is not answering" it is offline.html's message (same words, same Retry, and
                it checks /api/health every 5 s while the page is visible, as that page does);
                which of the two appears when is in docs/IMPLEMENTATION_LOG.md (#45).
   js/loader.js drives it: loadIndicator.start/stop around a load, showLoadPane / hideLoadPane. The
   elements are optional (the test pages have only some of them); each is written only on a change. */
import { $ } from "./dom.js";
import { state, pageModel } from "./state.js";
import { serverAnswers } from "./api.js";
import { chartAreaState, createLoadIndicator, SERVER_DOWN, stillDownText, HEALTH_PROBE_MS } from "./load-model.js";
import { announce } from "./announce.js";
import { paneAnnouncement } from "./a11y-model.js";
import { activeColumn, activeChart } from "./chart-instance.js";   // item 39 part 2: focus goes back to the active chart's column

let pane = null;              // the full-pane message up: {model, view, onRetry}
let pageFailed = false;       // item 39 part 2 fix round 2: the page chart's last load failed (js/cells.js setPageFailed)
/** Measurement hook: how often each part was painted, and the probe's checks. */
export const loadUiStats = { paints: 0, probes: 0 };
/** Item 39 part 2 fix round 2 (js/cells.js): the page chart's last load failed (`on`), or it is being tried again /
    has bars now. While another cell is the active one, the page chart's failure is its note (js/cells.js), shown
    without the skeleton: grey "loading" candles under "Couldn't load X" read as a load still out (for a symbol Yahoo
    has nothing for, for ever). Repaints. */
export function setPageFailed(on){
  const v = !!on;
  if(v === pageFailed) return;
  pageFailed = v;
  paintChartArea();
}

/** The load in flight (loader.js starts and stops it; it repaints the chart area itself). */
export const loadIndicator = createLoadIndicator({ paint: () => paintChartArea() });

const setHidden = (el, h) => { if(el && el.hidden !== h) el.hidden = h; };
const setText = (el, t) => { if(el && el.textContent !== t) el.textContent = t; };
const setClass = (el, c) => { if(el && el.className !== c) el.className = c; };
/** Show the bar, the blocker / spinner, the skeleton and the pane as they are now. */
export function paintChartArea(){
  loadUiStats.paints++;
  const s = chartAreaState({ busy: loadIndicator.busy(), slow: loadIndicator.slow(),
                             hasBars: state.candles.length > 0, pane: !!pane });
  setHidden($("#loadBar"), !s.bar);
  const box = $("#loadBox");
  if(box){ box.classList.toggle("show", s.blocker); box.classList.toggle("slow", s.spinner); }
  // item 39 part 2 fix round 1: the skeleton is in the page chart's pane (#paneMain): it is that chart's, until ITS
  // first bars, whichever cell is the active one (the bar, the layer and the pane above are the active chart's);
  // fix round 2: not while its load has failed (its note says so, as the full pane does when it is the active one)
  const act = activeChart();
  setHidden($("#chartSkel"), !(act && act.model !== pageModel ? pageModel.candles.length === 0 && !pageFailed : s.skeleton));
  const err = $("#errBox");
  if(err) err.classList.toggle("show", s.pane);
  return s;
}

/* ---- the full-pane message ---- */
/** Show `model` (load-model.js failPane) as the full-pane message about `view`; `onRetry` is what
    its Retry button and a successful health check run. */
export function showLoadPane(model, { view = null, onRetry = null } = {}){
  const fresh = !pane || pane.model.kind !== model.kind || pane.model.title !== model.title;
  pane = { model, view, onRetry };
  setText($("#errTitle"), model.title);
  setText($("#errWhy"), (model.lines || []).join(" "));
  const how = $("#errHow");
  if(how){
    // fixed text from load-model.js (offline.html's markup: <b>, <code>), never data
    if(model.how){ if(how.innerHTML !== model.how) how.innerHTML = model.how; setHidden(how, false); }
    else { setText(how, ""); setHidden(how, true); }
  }
  const note = $("#errNote");
  setText(note, model.note || ""); setHidden(note, !model.note);
  setText($("#errState"), model.status || "");
  const search = $("#errSearch");
  setHidden(search, !(model.actions || []).includes("search"));
  setClass(search, model.primary === "search" ? "btn primary" : "btn");
  setClass($("#retryBtn"), model.primary === "retry" ? "btn primary" : "btn");
  if(model.kind === "server") startProbe(); else stopProbe();
  paintChartArea();
  // item 46: a pane that newly appears is spoken (its title and first line), and keyboard focus
  // that was nowhere in particular (the page, or the chart under the pane) goes to its main button
  if(fresh){
    announce(paneAnnouncement(model));
    const a = typeof document !== "undefined" ? document.activeElement : null;
    const col = activeColumn(), err = $("#errBox");
    const main = model.primary === "search" ? $("#errSearch") : $("#retryBtn");
    if(main && (!a || a === document.body || (col && col.contains(a) && !(err && err.contains(a))))) main.focus?.();
  }
}
/** The pane goes (bars came, or another view is being loaded). */
export function hideLoadPane(){
  if(!pane) return;
  pane = null;
  stopProbe();
  // item 46: focus on the pane's button (its Retry worked) stays in the chart, not on a hidden button
  const err = $("#errBox"), a = typeof document !== "undefined" ? document.activeElement : null;
  const inPane = !!(err && a && err.contains(a));
  paintChartArea();
  if(inPane) activeColumn()?.focus?.();
}
/** The full-pane message's view (null when none is up). */
export const loadPaneView = () => pane ? pane.view : null;
export const loadPaneShown = () => !!pane;
/** The pane's status line (a retry is being checked, the last check failed). */
export function setPaneStatus(text){ if(pane) setText($("#errState"), text); }
/** Its Retry button (main.js wires #retryBtn to this). */
export function paneRetry(){ if(pane && typeof pane.onRetry === "function") pane.onRetry(); }

/* ---- server-down health check (as offline.html's) ---- */
/** Test hook: the probe's period (tests/hotpath-dom.test.js shortens it). */
export const probeConfig = { delay: HEALTH_PROBE_MS };
let probeTimer = null, probing = false, visHooked = false;
const visible = () => typeof document !== "undefined" && document.visibilityState === "visible";
const serverPane = () => !!pane && pane.model.kind === "server";
/** offline.html's clock: the local time with seconds. */
const clock = () => new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
function startProbe(){
  if(!visHooked && typeof document !== "undefined" && typeof document.addEventListener === "function"){
    visHooked = true;
    document.addEventListener("visibilitychange", () => {
      if(!serverPane()) return;
      if(visible()){ stopProbe(); probe(); } else stopProbe();
    });
  }
  if(probeTimer == null && !probing) scheduleProbe();
}
function scheduleProbe(){
  stopProbe();
  if(serverPane() && visible()) probeTimer = setTimeout(probe, probeConfig.delay);
}
function stopProbe(){ if(probeTimer != null){ clearTimeout(probeTimer); probeTimer = null; } }
async function probe(){
  probeTimer = null;
  if(probing || !serverPane()) return;
  probing = true; loadUiStats.probes++;
  setPaneStatus(SERVER_DOWN.checking);
  let ok = false;
  try{ ok = await serverAnswers(); }finally{ probing = false; }
  if(!serverPane()) return;
  // fix round 1: the retry first, then the status: the retry's own synchronous start (loader.js
  // loadChart, a manual retry) writes "Checking…", which would replace "The server is back…" before
  // a frame showed it. The retry's end then hides the pane (bars) or rewrites the status (failed again).
  if(ok){ paneRetry(); setPaneStatus(SERVER_DOWN.back); }
  else { setPaneStatus(stillDownText(clock())); scheduleProbe(); }
}
/** The clock text a failed retry's status line names (loader.js). */
export const checkedClock = clock;
