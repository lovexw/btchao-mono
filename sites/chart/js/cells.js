/* ---------------- item 39 (part 2 of 2): multi-chart layouts ----------------
   The chart area (#cells, index.html) holds 1 to 4 charts in one of five arrangements (cells-model.js LAYOUT_KINDS:
   1, 2 side by side, 2 stacked, 3 with one large, 4 in a grid). Each cell is a chart instance of part 1
   (js/chart-instance.js) with a model of its own (state.js createChartModel): its own symbol, interval, range, type,
   scale, compares and indicators, and every per-chart layer (drawings, markers, alerts, positions, pins, levels, the
   options band, the countdown, panes, backfill, the disk cache, the stream's ticks) wired to it as for the page's chart
   (wire()). The page's chart (#chartCol, model state.js pageModel) is always the first cell.
   - ONE cell is active (an accent frame while there are several): a press, a wheel turn's chart or the focus in a
     cell makes it so (or the layout menu's "Active chart" list, Alt+. / Alt+,). The toolbar, the keys, the palette,
     the watchlist's clicks, the search, the side panels and the header act on it and show it, because `state`'s
     chart fields ARE the active chart's model (state.js focusModel); loader.js chartActivated repaints the page's own
     UI for it, and the load bar, the loading layer and the full-pane message move into its column (placeOverlays).
   - Sync switches (cells-model.js SYNC_KEYS): symbol (loader.js setSymbol), interval (toolbar.js chooseInterval /
     chooseRange), crosshair (cellsCrosshair: the same moment in every cell, the bar that holds it on another
     interval, the same price on the same symbol), time range (cellsRangeChanged: the cell the user moves leads, the
     others follow by date; cells-model.js syncedRange) and drawings (drawings.js: off, a drawing made in one cell of
     several shows in that cell only).
   - Saved layouts: doc.layouts (named; the menu is their quick switch; Save / replace / delete) and the shipped
     Multi-timeframe (the active symbol on W, D, 1h and 5m, symbol sync on).
   - What is on screen is saved in the view (doc.view.layout: the arrangement, the switches, the active cell, the
     other cells' specs; cells-model.js), written by the persist writer below with every "view" / "ind" save, so a
     reload brings it back; another tab's arrangement is applied by Import / Reset only (as the rest of the view),
     its saved layouts at once.
   - Polling stays one request per distinct view (feed.js groups the cells); the phone shows the active cell only
     (app.css), and the layout menu's list switches it.
   - The image: the chart image menu's Save / Copy take the active chart; "Save image of the whole layout" every
     cell in the layout's arrangement (layoutImagePlan). */
import { $, toast } from "./dom.js";
import { pageModel, createChartModel, persist, persistView, addPersistWriter, IV_DEFAULT_RANGE, ivLabel } from "./state.js";
import { createChartInstance, columnPanes, addChart, removeChart, charts, activeChart, setActiveChart, onActiveChart, forEachChart,
         setSyncRule, setSpreadListener, chartById, channelOf } from "./chart-instance.js";
import { LAYOUT_KINDS, CELL_IDS, normKind, kindOf, cellCount, SYNC_KEYS, SYNC_LABELS, SYNC_TIPS, SYNC_DEFAULTS, normSync, cleanLayoutState,
         cleanSavedLayouts, saveLayout, removeLayout, MULTI_TF, BUILT_IN_LAYOUTS, reshape, barSeconds, barIndexAt, syncedRange, ivSeconds,
         syncBasis, dayAt, layoutImagePlan, cellLabel, LAYOUT_NAME_MAX } from "./cells-model.js";
import { tzOffsetAt } from "./time.js";
import { periodEnds } from "./extended.js";
import { cellSpecOf, cellFieldsOf } from "./userdata.js";
import { getDoc, commit } from "./sync.js";
import { loadChart, setSymbol, chartActivated, retryChart, retrySynced, setCellHooks } from "./loader.js";
import { setPageFailed } from "./load-ui.js";
import { failLabel } from "./load-model.js";
import { abortChannel } from "./api.js";
import { attachLegend, onCrosshair, renderLegend } from "./legend.js";
import { observePaneSize, attachDrawings, redrawDrawings, rebuildPriceLines, resizeAllNow } from "./drawings.js";
import { attachCompare, comparesChanged } from "./compare.js";
import { attachChartMenu } from "./chart-menu.js";
import { attachScale, applyScaleMode } from "./scale.js";
import { attachHistory } from "./history.js";
import { attachPositionTool } from "./position-tool.js";
import { attachAlertDrag } from "./alerts.js";
import { attachPanes, layoutPanes } from "./panes.js";
import { attachIndicatorClicks } from "./ind-settings.js";
import { toggleMenu, closeMenus, menuKeys, menuItem, menuGroup, openListMenu, onMenusClosed, chooseInterval, isMenuOpen, IV_WORDS } from "./toolbar.js";
import { setTip } from "./tooltip.js";
import { announceSoon } from "./announce.js";
import { composeChartImage, shotBlockedReason, downloadBlob } from "./screenshot.js";
import { shotFileName } from "./shot-layout.js";
import { showChartView } from "./layout.js";
import { keyStatsTick } from "./keystats.js";

let started = false, handlersOf = null;
let kind = "1", sync = { ...SYNC_DEFAULTS }, from = null;
const els = new WeakMap();                  // instance -> its cell element (the page chart's: #chartCol)
// fix round 1: the charts whose last load failed -> {text (their note), retry (that view again; null: retryChart)}; the
// note shows while the chart is not the active one (the active one has the full-pane message or the toast). Fix round 2:
// also `view` (the view that failed) and `by` ("symbol" | "interval": the layout's sync spread that choice; null).
// Final audit A4: `place` (that load's placement, loader.js retrySynced); a synced choice a cell could not take is kept
// until the cell shows it or a newer choice of that sync is spread (`unmet`), and noted on the active cell too.
// Fix round 2: `why` (each synced kind's reason: the note is made from it, noteOf), `saved` (read back with the layout:
// tried once the cell's bars are on screen, cellShown); a synced choice is saved with the layout (writeLayout `unmet`)
// Final audit A4b: `own` ({text, view}) a load of its own that failed with nothing on screen while the record kept a
// synced choice (cellFailed): it is the cell's failure once that choice is dropped (dropChoice); fix round 1: a load
// the user asked for ends it (cellLoading), as it ends a plain failure with nothing on screen
const failed = new Map();
// final audit A7 fix round 1: the charts showing a cached copy whose refresh failed -> its note (loader.js noteCopy)
const copies = new WeakMap();
/** Chart `inst`'s failure `rec` kept (fix round 2: the page chart's skeleton follows, load-ui.js setPageFailed). Final
    audit A4b: `now` false for a record no load of this session made (a choice read back with the layout, one carried or
    copied from another cell): the page chart's skeleton goes only once its own load has failed (`now`, rec.own). */
function keepFailed(inst, rec, now = true){
  failed.set(inst, rec);
  if(inst.id === "main") setPageFailed(now || !!rec.own);
}
/** Chart `inst`'s failure forgotten (new bars, a retry, another view given). -> whether there was one. */
function forget(inst){
  if(!failed.delete(inst)) return false;
  if(inst.id === "main") setPageFailed(false);
  return true;
}
/** Test / checker hook: what the layout is now. */
export const layoutInfo = () => ({ kind, sync: { ...sync }, from, cells: charts().map(c => ({ id: c.id, symbol: c.model.symbol, interval: c.model.interval,
                                   range: c.model.range, active: c === activeChart(), bars: c.model.candles.length })) });
const K = s => String(s ?? "").toUpperCase();
const savedList = () => cleanSavedLayouts(getDoc()?.layouts);
const sameSync = s => SYNC_KEYS.every(k => !!s[k] === SYNC_DEFAULTS[k]);

/* ---------------- a cell's DOM and instance ---------------- */
/** A cell's column: the same parts as the page chart's (index.html), found by class (ids are the page chart's; a
    cell's few ids, the ones aria-controls needs, end in its own suffix). `id` is one of CELL_IDS. */
function cellDom(id){
  const el = document.createElement("div");
  el.className = "cell cell-x"; el.dataset.cell = id; el.tabIndex = -1;
  el.setAttribute("role", "region");
  // each part is marked data-h="<the page chart's id of it>" (app.css styles both: :is(#indLegend,[data-h="indLegend"]));
  // not a class: the legend rewrites the classes of its parts
  el.innerHTML = `<div class="pane" data-h="paneMain">
      <div data-h="legend">
        <div class="lg-line" data-h="legendTop"></div>
        <div class="lg-line" data-h="legendOHLC"></div>
        <div class="lg-line off" data-h="legendPos"></div>
        <div data-h="cmpLegend"></div>
        <div data-h="indLegend" id="indLegend-${id}"></div>
        <button class="lg-line lg-more off" type="button" data-act="more" data-h="legendMore" aria-controls="indLegend-${id}"></button>
      </div>
      <canvas data-h="drawCanvas"></canvas>
      <div class="hist-note" data-h="histNote" hidden></div>
      <div class="cell-msg" data-h="cellMsg" hidden></div>
    </div>
    <div class="pane sub" data-pane="rs" data-h="paneRS" id="paneRS-${id}" hidden><div class="pane-label" data-h="rsLabel" id="rsLabel-${id}"></div></div>`;
  return el;
}
/** The host names of chart-instance.js PAGE_HOSTS in cell element `el` (and "msg", the cell's note). */
function hostsOf(el){
  const q = h => el.querySelector(`[data-h="${h}"]`);
  return { col: el, main: q("paneMain"), rs: q("paneRS"), overlay: q("drawCanvas"), legend: q("legend"), legendTop: q("legendTop"),
           ohlc: q("legendOHLC"), indLegend: q("indLegend"), legendMore: q("legendMore"), legendPos: q("legendPos"), rsLabel: q("rsLabel"),
           histNote: q("histNote"), cmpLegend: q("cmpLegend"), msg: q("cellMsg"), banner: null };
}
/** Every layer's wiring for chart `inst`, in boot's order (main.js: the page chart's was done by each module's init). */
function wire(inst){
  for(const f of [attachLegend, attachIndicatorClicks, observePaneSize, attachCompare, attachChartMenu, attachScale, attachHistory,
                  attachDrawings, attachPositionTool, attachAlertDrag, attachPanes]){
    try{ f(inst); }catch(e){ console.error(e); }
  }
  watchInput(inst);
}
/** A new cell `id` showing `fields` (state.js chart fields; its bars come with its load), on the page after the others.
    `spec`: what it is saved as until its bars are on screen (final audit A5 fix round 1: savedSpec). */
function makeCell(id, fields, spec = null){
  const host = $("#cells"); if(!host) return null;
  const el = cellDom(id);
  host.append(el);
  const hosts = hostsOf(el);
  const model = createChartModel(fields || {});
  const inst = createChartInstance({ id, model, host: n => hosts[n] || null, handlers: handlersOf ? handlersOf() : {},
                                     panes: columnPanes(() => el, () => hosts.rs, "-" + id) });
  els.set(inst, el);
  if(spec) savedSpec.set(inst, spec);
  addChart(inst, { activate: false });
  wire(inst);
  return inst;
}
/** Cell `inst` goes: its loads superseded, its requests aborted, its layers and charts disposed, its element removed. */
function dropCell(inst){
  if(!inst || inst.id === "main") return;
  inst.model.loadSeq++;
  for(const ch of ["chart", "live", "fill", "history"]) abortChannel(channelOf(inst, ch));
  if(activeChart() === inst) setActiveChart(charts()[0] || null);
  removeChart(inst);
  forget(inst);
  if(lead && lead.inst === inst) lead = null;
  if(pointerCell === inst) pointerCell = null;
  try{ inst.dispose(); }catch(e){ console.error(e); }
  els.get(inst)?.remove();
  els.delete(inst);
}
const elOf = inst => els.get(inst) || inst.host("col") || null;
/** Final audit A5: model `m`'s own choice as a spec to fall back on: with nothing on screen (its first load still out,
    or failed) cellSpecOf keeps the spec it is given, and with none it took the default document's view (SPY), so a new
    cell copying a blank page chart showed SPY, not the chart's choice. */
const ownSpec = m => ({ view: { symbol: m.symbol, interval: m.interval, range: m.range, prepost: !!m.prepost }, indicators: [] });
/** The chart fields of model `m` as a new cell takes them (its view as on screen, read back as a document's; with
    nothing on screen, its own choice: ownSpec). */
const fieldsOf = m => cellFieldsOf(cellSpecOf(m, ownSpec(m)));
/** Final audit A5 fix round 1: the spec a cell (not the page chart) is saved over (cellSpecOf's `prev`): the spec it was
    made from or a layout gave it, then the one it was last saved with. With nothing on screen in it, that is what it is
    saved as (savedView keeps `prev`, as it keeps the page chart's document view); was: a new cell had no spec saved yet,
    so writeLayout and "Save the layout as…" fell back on the default document's view, and a reload showed SPY. */
const savedSpec = new WeakMap();
/** What chart `c` is saved as now (its view on screen; with nothing on screen, what it was saved as or made from): the
    page chart over its document view, a cell over its savedSpec (set wherever a cell is made or given a layout's spec:
    makeCell's callers, applyLayout, chooseKind's move). */
function specNow(c, doc = getDoc()){
  if(c.id === "main") return cellSpecOf(c.model, { view: doc?.view, indicators: doc?.indicators });
  return cellSpecOf(c.model, savedSpec.get(c) || null);
}

/* ---------------- the active cell ---------------- */
let driver = null;            // the cell the user moved last (time-range sync follows it)
const driverNow = () => driver && charts().includes(driver) ? driver : activeChart();
// fix round 2: the cell the pointer is over (its crosshair events are the user's, never an echo of the sync's), and
// the crosshair sync's lead {inst, time, price} (the moment every other cell shows; null: none)
let pointerCell = null, lead = null;
/** A press, a wheel turn, the pointer or the focus in chart `inst`'s column (capture phase, before its chart sees it). */
function watchInput(inst){
  const col = elOf(inst); if(!col) return;
  const sig = inst.signal;
  col.addEventListener("pointerdown", () => { driver = inst; pointerCell = inst; if(activeChart() !== inst) setActiveChart(inst); }, { capture: true, signal: sig });
  col.addEventListener("wheel", () => { driver = inst; }, { capture: true, passive: true, signal: sig });
  col.addEventListener("pointermove", () => { pointerCell = inst; }, { capture: true, passive: true, signal: sig });
  col.addEventListener("pointerleave", () => { if(pointerCell === inst) pointerCell = null; }, { signal: sig });
  col.addEventListener("focusin", () => { if(activeChart() !== inst && charts().includes(inst)) setActiveChart(inst); }, { signal: sig });
}
/** Make `inst` the active cell (`focus`: and put the keyboard focus in it). */
export function activateCell(inst, { focus = false } = {}){
  if(!inst || !charts().includes(inst)) return;
  driver = inst;
  if(activeChart() !== inst) setActiveChart(inst);
  if(focus) elOf(inst)?.focus?.({ preventScroll: true });
}
/** Alt+. / Alt+,: the next (or previous) cell becomes the active one. */
export function stepCell(dir){
  const list = charts(); if(list.length < 2) return false;
  const i = Math.max(0, list.indexOf(activeChart()));
  const c = list[(i + dir + list.length) % list.length];
  activateCell(c, { focus: true });
  announceSoon("cell", cellLabel(list.indexOf(c), list.length, c.model.symbol, IV_WORDS[c.model.interval]) + ".", 150);
  return true;
}
/** The page's load bar, loading layer and full-pane message are the active chart's: they go into its column. */
function placeOverlays(inst){
  const col = elOf(inst); if(!col) return;
  const bar = $("#loadBar"), box = $("#loadBox"), err = $("#errBox");
  if(bar && bar.parentNode !== col) col.insertBefore(bar, col.firstChild);
  if(box && box.parentNode !== col) col.append(box);
  if(err && err.parentNode !== col) col.append(err);
}
function activeChanged(inst){
  if(!inst) return;
  for(const c of charts()) elOf(c)?.classList.toggle("is-active", c === inst);
  placeOverlays(inst);
  chartActivated(inst);
  // a cell whose last load failed: tried again now (the full-pane message or the toast says why if it fails again).
  // Fix round 2: a choice the layout's sync spread (a symbol typed with symbol sync on, an interval with interval sync
  // on) is tried again in every cell that failed it, the chart that toasted it too, each its own view: that one cell
  // alone took the new symbol while the others stayed on the old one, with the sync on
  const rec = failed.get(inst);
  if(rec){
    const on = kindsOf(rec).filter(k => sync[k]);
    if(on.length){ for(const [c, r] of [...failed]) if(kindsOf(r).some(k => on.includes(k))) retryCell(c); }
    else retryCell(inst);
  }
  // fix round 1: a cell whose last load failed and that is not the active one (the one just left: its full-pane
  // message or its toast went with the activation) says why in its note (final audit A4: paintNotes)
  paintNotes();
  labelCells();
  if(started) persist("layout");
  if(isMenuOpen() && $("#layoutMenu")?.classList.contains("open")) buildMenu();
}

/* ---------------- what each cell is called, and its note ---------------- */
/* Final audit A4: a failure's synced choices: `by` (the sync that spread the view that failed) and `also` (an earlier
   choice of the other sync it had not taken either: with symbol and interval sync on, a cell left on the old symbol, then
   failing the next interval; rec.view holds both). */
const kindsOf = rec => rec ? [rec.by, rec.also].filter(Boolean) : [];
/** Model `m` shows view `v`'s choice of sync `k`: its symbol, or its interval and range. */
const takes = (m, v, k) => k === "symbol" ? K(m.symbol) === K(v.symbol) : m.interval === v.interval && m.range === v.range;
/** Final audit A4: chart `inst` still does not show failure `rec`'s choice of sync `k`, while that sync is on with
    several charts: the layout's cells disagree, so its note says why. New bars of the view it went back to (the
    scheduler's poll, a live rebuild), a change of its own since or its toast running out never take that away: it goes
    when the cell shows the choice, when a newer choice of that sync is spread (supersede), when the cell is given
    another view (a layout), or with one chart. */
const unmetKind = (inst, rec, k) => !!rec?.view && charts().length > 1 && !!sync[k] && !takes(inst.model, rec.view, k);
const unmet = (inst, rec) => kindsOf(rec).some(k => unmetKind(inst, rec, k));
/** Fix round 2: the synced kinds of failure `rec` chart `inst` still does not show (in the record's order). */
const unmetKinds = (inst, rec) => kindsOf(rec).filter(k => unmetKind(inst, rec, k));
/** Fix round 2: chart `c`'s note for failure `rec`'s choice of sync `k`: what the cell is missing NOW (the layout's
    symbol; the layout's interval and range on the symbol it shows: with symbol and interval sync on, one load that failed
    both said only the symbol, which a newer symbol then superseded) and why its last try failed. */
function noteOf(c, rec, k){
  const why = rec.why?.[k];
  if(!rec.view || (!why && rec.text)) return rec.text;
  const m = c.model, v = rec.view;
  const label = k === "symbol" ? v.symbol
    : failLabel({ symbol: m.symbol, interval: v.interval, range: v.range }, { symbol: m.symbol, interval: m.interval, range: m.range });
  return `${label}: ${why || "it could not be loaded here"}`;
}
/** Chart `o`'s view holds what chart `c` could not take of failure `rec`'s choice of sync `k`: its symbol; its interval
    (fix round 1: not the range, each cell keeps its own dates with interval sync: SPY D 1Y beside BTC-USD D 3M, given
    1h, shows 1h 1Y beside 1h 3M), or, when `c` is on that interval and only the range was not taken, both. */
const holds = (o, c, rec, k) => k === "symbol" ? takes(o.model, rec.view, k)
  : o.model.interval === rec.view.interval && (c.model.interval !== rec.view.interval || o.model.range === rec.view.range);
/** ... and its bars on screen are of that view: it shows it. */
const shows = (o, c, rec, k) => o.model.candles.length > 0 && o.model.loadedSeq === o.model.loadSeq && holds(o, c, rec, k);
/** Final audit A4b: the synced kinds of failure `rec` chart `c` does not show while another chart does: the layout's
    cells disagree (a choice read back with the layout and not tried yet, `saved`: another chart's view holds it, as
    when it was saved). Only these are saved (writeLayout, choiceSpec): a choice no cell took (a typo, a symbol Yahoo
    refuses everywhere) is this session's toast and notes alone, forgotten at a reload (was: every reload tried it in
    every cell, and a layout saved by name put it in every cell). */
const splitKinds = (c, rec) => unmetKinds(c, rec).filter(k => charts().some(o => o !== c && (rec.saved ? holds : shows)(o, c, rec, k)));
/** Every cell's note from its failure: shown while it is not the active cell (fix round 1), and (final audit A4) on the
    active one too while a synced choice it could not take is unmet and another cell shows it: the cells disagree (its
    toast says it for 8 s, the note stays; with every cell back on the old view, the toast alone, as with one chart);
    none with one chart. Final audit A7 fix round 1: else, on any cell (the active one too), the note of a cached copy
    on screen whose refresh failed (the pill reads every cell's answers, so it stayed LIVE) until an answer refreshes it. */
function paintNotes(){
  const list = charts(), act = activeChart(), many = list.length > 1;
  for(const c of list){
    const r = failed.get(c);
    const on = many && !!r && (c !== act || kindsOf(r).some(k => unmetKind(c, r, k) && list.some(o => o !== c && shows(o, c, r, k))));
    // fix round 1: the text of the choice still unmet (with both kept, the other one taken since: its text named a load
    // that no longer matters); fix round 2: made from that kind's reason and what the cell shows now (noteOf)
    const k = on ? unmetKinds(c, r)[0] : null;
    showMsg(c, on ? (k ? noteOf(c, r, k) : r.text) : many ? copies.get(c) || null : null);
  }
}
/** Final audit A7 fix round 1: chart `inst` shows a cached copy whose refresh failed (`text`, its note), or no longer
    (null) (loader.js setCellHooks copy). */
function cellCopy(inst, text){
  if(text) copies.set(inst, text); else copies.delete(inst);
  if(charts().includes(inst)) paintNotes();
}
/** Final audit A4: a newer choice of sync `kind` is being spread (chart-instance.js spreadTo, setSync turned on), or
    (fix round 2) that sync is turned off: the failures of the last one are over (each cell takes the new one, or fails it
    and says so again; with the sync off the layout asks nothing of the cells); a failure that also holds a choice of the
    other sync keeps that one (fix round 1: and says that one's failure: `why`, each kind's). */
function supersede(kind){
  let any = false;
  for(const [c, r] of [...failed]){
    if(r.also === kind){ r.also = null; any = true; }
    else if(r.by === kind){
      any = true;
      if(!r.also){ dropChoice(c, r); continue; }
      r.by = r.also; r.also = null;
    }
  }
  if(any) paintNotes();
}
/** Final audit A4b: the load of its own that failed with nothing on screen which failure `r` of chart `c` holds
    ({text, view}: a synced record's `own`; a record of no sync with no retry is one itself), or null. */
const ownOf = (c, r) => !r || c.model.candles.length ? null : kindsOf(r).length ? r.own || null : r.retry ? null : { text: r.text, view: r.view };
/** Final audit A4b: chart `c`'s synced choice (failure `r`) is over (a newer choice, its sync off, one chart, a layout
    read in): the record goes, but a load of its own that failed with nothing on screen stays its failure: the cell says
    why it is empty and a press tries it again, the full pane if it fails again (item 39 part 2 fix round 1's rule; was:
    a blank cell, no note, a press tried nothing; a 'no data' one stayed so until a reload). */
function dropChoice(c, r){
  const own = ownOf(c, r);
  if(own) keepFailed(c, { text: own.text, why: {}, retry: null, view: own.view, by: null, also: null, place: null });
  else forget(c);
}
/** Final audit A4b fix round 1: chart `inst` starts a load the user asked for (loader.js setCellHooks loading: another
    symbol, interval or range, its own or a sync's): a failure of its own with nothing on screen (ownOf) is over. Was:
    a choice spread is superseded before the cells take it (spreadTo), so dropChoice had just made that failure the
    cell's, and it named the view being left while the new one loaded, with the page chart's skeleton hidden until that
    load landed (a plain one, given the symbol or interval by a sync, did the same). A synced choice it could not take
    stays (its note; a press tries it); a new failure says so again. */
function cellLoading(inst){
  const r = failed.get(inst);
  if(!ownOf(inst, r)) return;
  if(kindsOf(r).length){ r.own = null; if(inst.id === "main") setPageFailed(false); }
  else forget(inst);
  paintNotes();
}
/** Final audit A4: one chart left: no sync, so no synced failure (its note would come back over a cell made later). */
function dropSyncedIfAlone(){
  if(charts().length > 1) return;
  for(const [c, r] of [...failed]) if(r.by) dropChoice(c, r);
  paintNotes();
}
function labelCells(){
  const list = charts(), n = list.length;
  list.forEach((c, i) => {
    const el = elOf(c); if(!el) return;
    const t = n > 1 ? cellLabel(i, n, c.model.symbol, IV_WORDS[c.model.interval]) : "Chart";
    if(el.getAttribute("aria-label") !== t) el.setAttribute("aria-label", t);
  });
}
function showMsg(inst, text){
  const el = inst.host("msg"); if(!el) return;
  if(text){ el.textContent = text; el.hidden = false; } else if(!el.hidden){ el.hidden = true; el.textContent = ""; }
}
/* New bars on a cell: its note goes, its name follows; a cell that is not the active one is saved now (the loader saves
   the active chart's view once its bars are on screen; a cell's view is saved the same way: cellSpecOf keeps what is
   on screen) */
function cellShown(inst){
  // fix round 2: a synced choice read back with the layout (a reload, a restart, an Import: the cell shows the view it
  // went back to) is tried once its bars are on screen (after the loader's own steps for them): taken, or noted again
  const rec = failed.get(inst);
  if(rec?.saved){
    rec.saved = false;
    Promise.resolve().then(() => { if(failed.get(inst) === rec && charts().includes(inst) && unmet(inst, rec)) retryCell(inst); });
  }
  // final audit A4: new bars of the view it went back to keep a synced choice it could not take (and its note): the
  // scheduler's poll of that view took the note away, and the layout's cells then disagreed with nothing said
  if(!unmet(inst, failed.get(inst))) forget(inst);
  paintNotes();
  labelCells();
  // (the page chart's own view is the document's view: saved as the loader saves the active chart's)
  if(started && inst !== activeChart()){
    if(inst.id === "main") persistView(); else persist("layout");
    keyStatsTick();                     // its stock's summary (the earnings markers), asked as the active chart's is
  }
}
/** Fix round 2: the syncs that made chart `inst`'s failed `view` a choice of the layout's, read once its model is back
    on the view on screen (loader.js reverts it first): "symbol" with symbol sync on and another symbol asked for,
    "interval" with interval sync on and another interval or range (final audit A4: both, in that order, for a view that
    differs in both: a retry of both); none with one chart, or a choice of its own. */
function syncedKinds(inst, view){
  if(!view || charts().length < 2) return [];
  const m = inst.model, out = [];
  if(sync.symbol && K(view.symbol) !== K(m.symbol)) out.push("symbol");
  if(sync.interval && (view.interval !== m.interval || view.range !== m.range)) out.push("interval");
  return out;
}
/** Chart `inst`'s load failed (loader.js setCellHooks failed): `text` its note (shown while it is not the active
    cell), `retry` that view again (null: retryChart, its model's view; given when its bars stayed on screen), `view`
    the view that failed. Fix round 2: the active chart's failure with its bars on screen (its toast says it) is kept
    only when the layout's sync spread that choice (`by`): it is noted once another cell is active and tried again with
    the other cells that failed it; a choice of its own is the toast's alone, as with one chart (an earlier failure it
    kept is superseded). Final audit A4: `place` that load's placement; fix round 2: `reason` the words after the label
    (a synced kind's note is made from it, noteOf). */
function cellFailed(inst, text, retry = null, view = null, place = null, reason = null){
  if(!charts().includes(inst)) return;
  const fn = typeof retry === "function" ? retry : null, kinds = fn ? syncedKinds(inst, view) : [], by = kinds[0] || null;
  const prev = failed.get(inst);
  // final audit A4: a load of its own that failed (its toast says it) leaves a synced choice it could not take in place;
  // fix round 2: so does a failed load with nothing on screen (the first bars of a cell read back with the layout, or of
  // a new cell copying the active chart): a press tries that choice, never the old view alone. Final audit A4b: that
  // failure is kept beside the choice (`own`): once the choice is dropped the cell still says why it is empty and a
  // press tries it again (dropChoice); the page chart's skeleton goes now (this session's load failed)
  if((fn ? !by : true) && unmet(inst, prev)){
    if(!fn){ prev.own = { text, view }; if(inst.id === "main") setPageFailed(true); }
    paintNotes(); return;
  }
  if(inst === activeChart() && fn && !by){ forget(inst); paintNotes(); return; }
  // final audit A4: a choice of the other sync it had not taken either stays (`also`: the view's own, or the earlier
  // failure's, merged into the view to try)
  const earlier = by && !kinds[1] ? kindsOf(prev).find(k => k !== by && unmetKind(inst, prev, k)) || null : null;
  const also = kinds[1] || earlier;
  const v = earlier && view ? (earlier === "symbol" ? { ...view, symbol: prev.view.symbol } : { ...view, interval: prev.view.interval, range: prev.view.range }) : view;
  // fix round 1: each kind's own words (the note says the one still unmet once the other is superseded); fix round 2:
  // its reason, the note made from it and what the cell shows (noteOf: one load that failed both said only the symbol)
  const why = {};
  if(by && reason) why[by] = reason;
  if(also){ const w = earlier ? prev.why?.[earlier] : reason; if(w) why[also] = w; }
  keepFailed(inst, { text, why, retry: fn, view: v || null, by, also, place: place || null });
  paintNotes();
  // fix round 2: the view it went back to and the choice it could not take are saved with the layout (writeLayout)
  if(started && by){ if(inst.id === "main") persistView(); else persist("layout"); }
}
/** Failed chart `inst` tried again (its note goes; a new failure brings it back). */
function retryCell(inst){
  const f = failed.get(inst); if(!f) return;
  forget(inst); showMsg(inst, null);
  // final audit A4: a synced choice is tried on the view the cell shows now (only the symbol, or the interval and range,
  // is the choice's: a change of its own since, or the other sync's newer choice, stays). Fix round 2: never the loader's
  // retry of the whole view that failed (it holds the symbol or interval the cell showed then); a record's syncs are on
  // (turned off, setSync supersedes them)
  const kinds = kindsOf(f);
  if(kinds.length){ const on = kinds.filter(k => sync[k]); if(on.length) retrySynced(inst, f.view, on, f.place); return; }
  if(f.retry) f.retry(); else retryChart(inst);
}
/** Chart `inst`'s Retry (its toast, its full-pane message; it retries itself, its model already on the view it tries):
    every other cell whose load failed tries again too (fix round 2: `inst`'s own failure is forgotten meanwhile: a new
    failure brings it back). Final audit A4 fix round 1: a synced choice it could not take that this retry does not try
    (the toast of a load of its own that failed since) stays, and its note. */
function retryFailedCells(inst = activeChart()){
  if(inst && !unmet(inst, failed.get(inst))) forget(inst);
  for(const c of [...failed.keys()]) if(c !== inst) retryCell(c);
  paintNotes();
}

/* ---------------- a cell takes a spec ---------------- */
const viewSig = m => `${K(m.symbol)}|${m.interval}|${m.range}|${!!m.prepost}`;
/** Chart `inst` shows `f` (cellFieldsOf: a saved layout's cell, a copy of another cell): new data is loaded; the
    same data is shown in the new type, scale and indicators in place. */
function applyFields(inst, f){
  if(!inst || !f) return;
  // fix round 1: a failure it noted was about the view it showed before (a new one that fails says so again)
  if(forget(inst)) showMsg(inst, null);
  const m = inst.model;
  const data0 = viewSig(m), type0 = m.type, tr0 = m.totalReturn;
  const ind0 = JSON.stringify([m.ind, m.indicators]), cmp0 = JSON.stringify([m.compares, m.compareBase]);
  Object.assign(m, f);
  layoutPanes(inst, { sync: true });
  applyScaleMode(inst);
  if(m.type !== type0 && inst.view.hasSeries()) inst.view.setType(m.type);
  if(JSON.stringify([m.compares, m.compareBase]) !== cmp0) comparesChanged();
  if(viewSig(m) !== data0 || !m.candles.length){ loadChart(true, { chart: inst }); return; }
  if(!inst.view.hasSeries()) return;
  if(m.totalReturn !== tr0) inst.view.applyTotalReturn();
  if(JSON.stringify([m.ind, m.indicators]) !== ind0) inst.view.syncIndicators(); else inst.view.applyHidden();
  renderLegend(inst, m.candles[m.candles.length - 1]);
  rebuildPriceLines(inst);
  requestAnimationFrame(() => redrawDrawings(inst));
}

/* ---------------- the arrangement ---------------- */
const KIND_PATHS = { "1": "", "2h": "M12 4v16", "2v": "M3 12h18", "3": "M15 4v16M15 12h6", "4": "M12 4v16M3 12h18" };
const kindIcon = (k, size = 14) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/>${KIND_PATHS[k] ? `<path d="${KIND_PATHS[k]}"/>` : ""}</svg>`;
/** The page shows the arrangement: the grid, the layout button's icon and words, the chart image menu's entries. */
function paintKind(){
  const host = $("#cells"); if(host && host.dataset.layout !== kind) host.dataset.layout = kind;
  const n = charts().length, k = kindOf(kind);
  const ico = $("#layoutIco"); if(ico){ const html = kindIcon(kind).replace(/^<svg[^>]*>|<\/svg>$/g, ""); if(ico.innerHTML !== html) ico.innerHTML = html; }
  const btn = $("#layoutBtn"); if(btn){ const tip = `Chart layout: ${k.label}${n > 1 ? "; sync, saved layouts" : ", or 2 to 4 charts, saved layouts"}`; setTip(btn, tip); }
  // the image menu: with several charts, Save / Copy take the active one; the layout's own entry is shown
  const save = $("#shotSave .lbl"), copy = $("#shotCopy .lbl"), all = $("#shotLayout");
  if(save) save.textContent = n > 1 ? "Save image of the active chart (PNG)" : "Save image (PNG)";
  if(copy) copy.textContent = n > 1 ? "Copy image of the active chart" : "Copy image";
  if(all) all.hidden = n < 2;
  labelCells();
}
/** Layout `k` chosen (the menu, the palette): the first cells stay (the active one never goes: its chart takes the
    last kept cell's place), new cells show the active chart (each then takes its own symbol or interval). */
export function chooseKind(k){
  const nk = normKind(k);
  if(!started || nk === kind) return;
  const list = charts(), n = cellCount(nk), act = activeChart();
  const r = reshape(list.length, n, Math.max(0, list.indexOf(act)));
  // final audit A4: the active chart's synced choice it could not take goes with it (applyFields forgets the cell's)
  const carried = r.move ? failed.get(list[r.move.from]) : null;
  if(r.move){
    // (final audit A5 fix round 1: the cell it moves into is saved as the moved chart is, until it shows its bars)
    const to = list[r.move.to], keep = specNow(list[r.move.from]);
    applyFields(to, fieldsOf(list[r.move.from].model));
    if(to.id !== "main") savedSpec.set(to, keep);
  }
  if(list[r.active] && list[r.active] !== activeChart()) setActiveChart(list[r.active]);
  for(const c of list.slice(n)) dropCell(c);
  // (final audit A4b: the cell it moves into loads that view itself: no failure of its own yet, `now` false)
  if(carried && carried.by){ const to = list[r.move.to]; keepFailed(to, { ...carried, own: null, retry: () => retrySynced(to, carried.view, kindsOf(carried), carried.place) }, false); }
  dropSyncedIfAlone();
  paintNotes();
  // final audit A5 fix round 1: a new cell shows the active chart's choice (seed) and, until its bars are on screen, is
  // saved as that chart is (keep: with nothing on screen, what it was saved as, the page chart's document view), so a
  // reload brings the layout back on one view (was: the default document's SPY)
  const seed = fieldsOf(activeChart().model), keep = specNow(activeChart());
  // fix round 2: a new cell copies the active chart's view, and so the synced choice it could not take (noted, and tried
  // with the others when one of them is pressed; was: the new cells stayed on the old symbol once it was taken, unsaid)
  const ar = failed.get(activeChart()), copy = unmet(activeChart(), ar) ? ar : null;
  const made = [];
  for(let i = charts().length; i < n; i++){
    const c = makeCell(CELL_IDS[i], seed, keep); if(!c) continue;
    made.push(c);
    if(copy) keepFailed(c, { ...copy, why: { ...copy.why }, retry: null, saved: false, own: null }, false);
  }
  kind = nk; from = null;
  paintKind();
  paintNotes();
  for(const c of made) loadChart(true, { chart: c });
  persist("layout");
  requestAnimationFrame(() => resizeAllNow());
  announceSoon("layout", `Layout: ${kindOf(nk).label}.`, 100);
}
/** A layout applied as a whole (a saved one, Multi-timeframe, an imported document): `specs` the cells' specs (the
    first one null: the page chart keeps what it shows, already applied), `active` the cell made active. Final audit A5
    fix round 1: `keep` what each cell is saved as until its bars are on screen (default: its spec). */
function applyLayout({ kind: k, sync: s, specs = [], keep = null, active = 0, from: f = null, unmet: missed = [] }){
  const nk = normKind(k), n = cellCount(nk);
  kind = nk; sync = normSync(s); from = f;
  // final audit A4 fix round 1: every cell is given a view (its spec; the page chart's null spec: the document's, main.js
  // applyRemote applied it), so what failed on the one it showed is over, before the first chart is made active (its
  // activation tried that old choice again over the new view: an imported symbol replaced by the symbol it could not
  // take). A page chart with no bars keeps its record (its view is the model's: tried as it is now); a synced choice
  // (fix round 2) never: the document read in says what is still unmet (`missed`, restored below); final audit A4b: but
  // its own failure with nothing on screen stays (dropChoice)
  const specAt = i => specs[i] === undefined ? specs[0] : specs[i];
  for(const [c, r] of [...failed]){
    const i = charts().indexOf(c);
    if(r.retry || i >= n || specAt(i) !== null) forget(c);
    else if(kindsOf(r).length) dropChoice(c, r);
  }
  paintNotes();
  const first = charts()[0];
  if(first && activeChart() !== first) setActiveChart(first);
  for(const c of charts().slice(n)) dropCell(c);
  dropSyncedIfAlone();                                       // (final audit A4)
  const list = charts(), made = [];
  const keepAt = i => !keep ? specAt(i) : keep[i] === undefined ? keep[0] : keep[i];
  for(let i = 0; i < n; i++){
    const spec = specAt(i);
    if(spec === null) continue;
    const own = cellFieldsOf(spec), fields = own || fieldsOf(charts()[0].model);
    // (final audit A5 fix round 1: a cell is saved as the layout's spec until its bars are on screen; was: as the spec
    // it had before, or, new, the default document's SPY)
    const base = own ? keepAt(i) : specNow(charts()[0]);
    if(i < list.length){ applyFields(list[i], fields); if(list[i].id !== "main") savedSpec.set(list[i], base); }
    else { const c = makeCell(CELL_IDS[i], fields, base); if(c) made.push(c); }
  }
  paintKind();
  for(const c of made) loadChart(true, { chart: c });
  const a = charts()[active] || charts()[0];
  if(a && a !== activeChart()) setActiveChart(a); else if(a) chartActivated(a);
  restoreUnmet(missed);                                      // (fix round 2: after the activation, which tries failures)
  persistView();
  requestAnimationFrame(() => resizeAllNow());
}
/** Fix round 2: the synced choices a layout read in says its cells could not take (doc.view.layout.unmet: a reload, a
    restart, an Import; cells-model.js cleanLayoutState) are kept again while that sync is on and the cell still does
    not show them: noted (the saved reason), and tried once the cell's bars are on screen (cellShown; now, when they
    are): it takes the choice or says why again. Without this the layout came back on two symbols with nothing said.
    Final audit A4b: only a choice another cell's view holds (the cells disagreed when it was saved; one no cell took,
    in a document written before that rule, is forgotten); not this session's failure (the page chart's skeleton stays
    until its own load fails); a failure of its own with nothing on screen it replaces stays beside it (`own`). */
function restoreUnmet(list){
  if(charts().length < 2 || !Array.isArray(list)) return;
  let any = false;
  for(const u of list){
    const c = charts()[u?.cell]; if(!c || !Array.isArray(u.by) || !u.view) continue;
    const view = { symbol: u.view.symbol, interval: u.view.interval, range: u.view.range, prepost: !!u.view.prepost, fredFrom: null };
    const kinds = u.by.filter(k => (k === "symbol" || k === "interval") && sync[k] && charts().some(o => o !== c && holds(o, c, { view }, k)));
    const rec = { text: "", why: { ...(u.why || {}) }, retry: null, view, by: kinds[0] || null, also: kinds[1] || null, place: null, saved: true,
                  own: ownOf(c, failed.get(c)) };
    if(!rec.by || !unmet(c, rec)) continue;
    const m = c.model, onScreen = m.candles.length > 0 && m.loadedSeq === m.loadSeq;
    if(onScreen){
      rec.saved = false;
      Promise.resolve().then(() => { if(failed.get(c) === rec && charts().includes(c) && unmet(c, rec)) retryCell(c); });
    }
    keepFailed(c, rec, false); any = true;
  }
  paintNotes();
  if(any && started) persist("layout");                    // (the activation's save before it left them out)
}
/** Saved layout `id` (or the shipped Multi-timeframe) opened. */
export function applySaved(id){
  if(!started) return false;
  if(id === MULTI_TF.id){
    const act = activeChart(), spec = cellSpecOf(act.model, ownSpec(act.model));     // (final audit A5: a blank chart's own choice)
    const on = (s, iv) => ({ view: { ...s.view, interval: iv, range: IV_DEFAULT_RANGE[iv], fredFrom: null }, indicators: s.indicators });
    // (final audit A5 fix round 1: each cell saved, until its bars are on screen, as the active chart is on its interval:
    // with nothing on screen, what that chart was saved as, so a reload brings all four back on one symbol)
    const saved = specNow(act), specs = MULTI_TF.intervals.map(iv => on(spec, iv)), keep = MULTI_TF.intervals.map(iv => on(saved, iv));
    applyLayout({ kind: MULTI_TF.kind, sync: MULTI_TF.sync, specs, keep, active: 0, from: MULTI_TF.id });
    announceSoon("layout", `Layout ${MULTI_TF.name}: ${act.model.symbol} on weekly, daily, 1-hour and 5-minute bars.`, 100);
    return true;
  }
  const l = savedList().find(x => x.id === id);
  if(!l){ toast("That layout is no longer saved", 3000, { id: "layout" }); return false; }
  applyLayout({ kind: l.kind, sync: l.sync, specs: l.cells, active: 0, from: l.id });
  announceSoon("layout", `Layout ${l.name}.`, 100);
  return true;
}
/** Fix round 2: chart `c`'s spec `spec` as a layout saved by name keeps it: with a synced choice it could not take, on
    that choice (the layout's symbol; its interval and range), so the layout opened later gives every cell the layout's
    choice (was: it came back on two symbols with the sync on, nothing said). Final audit A4b: only a choice another
    cell shows (splitKinds: one no cell took was written into every cell). */
function choiceSpec(c, spec){
  const r = failed.get(c), ks = splitKinds(c, r);
  if(!spec || !ks.length) return spec;
  const view = { ...spec.view };
  if(ks.includes("symbol")){ view.symbol = r.view.symbol; if("fredFrom" in view) view.fredFrom = null; }
  if(ks.includes("interval")){ view.interval = r.view.interval; view.range = r.view.range; }
  return { ...spec, view };
}
/** What would be saved now: the arrangement, the switches, every cell's spec. */
function currentRecord(){
  // (final audit A5 fix round 1: each cell as it is saved, specNow: a new one with nothing on screen was the default SPY)
  return { kind, sync: { ...sync }, cells: charts().map(c => choiceSpec(c, specNow(c))) };
}
/** Save the layout on screen as `name` (a name already saved is replaced). -> cells-model.js saveLayout's answer. */
export function saveCurrentAs(name){
  const d = getDoc();
  if(!d) return { ok: false, why: "Your data is not loaded yet" };
  const r = saveLayout(d.layouts, name, currentRecord());
  if(!r.ok) return r;
  d.layouts = r.list; from = r.layout.id;
  commit(); persist("layout");
  return r;
}
/** Saved layout `id` deleted. */
export function deleteSaved(id){
  const d = getDoc(); if(!d) return;
  d.layouts = removeLayout(d.layouts, id);
  if(from === id) from = null;
  commit(); persist("layout");
}

/* ---------------- the sync switches ---------------- */
/** Sync `k` on or off. Turned on, the other cells take the active chart's symbol / interval / dates at once. */
export function setSync(k, on){
  if(!SYNC_KEYS.includes(k)) return;
  sync = { ...sync, [k]: !!on };
  if(started) persist("layout");
  const act = activeChart(), others = charts().filter(c => c !== act);
  // final audit A4: turned on, the active chart's symbol / interval is a new choice of that sync (the last one's failures
  // are over). Fix round 2: off, they are over too (the layout asks nothing of the cells: no note; a press tried the
  // loader's retry of the whole view that failed, the symbol or interval the cell showed then, beside the other sync's
  // newer choice)
  if((k === "symbol" || k === "interval") && (!on || others.length)) supersede(k);
  paintNotes();
  if(on && act && others.length){
    if(k === "symbol") for(const c of others) if(K(c.model.symbol) !== K(act.model.symbol)) setSymbol(act.model.symbol, { chart: c });
    if(k === "interval") for(const c of others) if(c.model.interval !== act.model.interval) chooseInterval(act.model.interval, c);
    if(k === "time"){ driver = act; pushRange(act); }
  }
  if(k === "crosshair" && !on){ lead = null; for(const c of charts()) clearCross(c); }
  if(k === "drawings") forEachChart(c => { rebuildPriceLines(c); redrawDrawings(c); });
  announceSoon("sync", `${SYNC_LABELS[k]} sync ${on ? "on" : "off"}.`, 100);
}

/* ---------------- crosshair sync ---------------- */
const TIMES = Symbol("cells-times");
/** A bar's real instant (epoch seconds): its `ts` (an intraday bar's `time` is that exchange's wall clock). */
const instantOf = bar => Number.isFinite(bar?.ts) ? bar.ts : barSeconds(bar?.time);
/** Chart `inst`'s bar times in `basis` (cells-model.js syncBasis): "local" barSeconds of each bar's `time` (the date
    of a daily bar, the exchange's wall clock of an intraday one), "instant" each bar's real instant. Kept until its
    bars change. */
function timesOf(inst, basis = "local"){
  const v = inst.view, n = v.barCount(), m = inst.model;
  const rec = inst.layer(TIMES, () => ({ n: -1, a: null, b: null, sig: null, local: [], instant: null }));
  const a = n ? v.barAt(0)?.time : null, b = n ? v.barAt(n - 1)?.time : null, sig = `${K(m.symbol)}|${m.interval}|${!!m.prepost}`;
  if(rec.n !== n || rec.a !== a || rec.b !== b || rec.sig !== sig){
    rec.n = n; rec.a = a; rec.b = b; rec.sig = sig; rec.local = new Array(n); rec.instant = null;
    for(let i = 0; i < n; i++) rec.local[i] = barSeconds(v.barAt(i).time);
  }
  if(basis !== "instant") return rec.local;
  if(!rec.instant){ rec.instant = new Array(n); for(let i = 0; i < n; i++) rec.instant[i] = instantOf(v.barAt(i)); }
  return rec.instant;
}
/** Chart `inst`'s exchange offset (seconds) at instant `s`: its zone's (DST-aware), else the meta's fixed one. */
function offsetIn(inst){
  const meta = inst.model.meta || {}, tz = meta.exchangeTimezoneName, fixed = Number.isFinite(meta.gmtoffset) ? meta.gmtoffset : 0;
  return s => { const o = tz ? tzOffsetAt(s, tz) : null; return o == null ? fixed : o; };
}
/** What the sync compares between source chart `src` and target `dst` (cells-model.js syncBasis): the source's and
    the target's time lists and the map from one to the other (an intraday instant onto a daily target's date). */
function pairTimes(src, dst){
  const b = syncBasis(src.model.interval, dst.model.interval);
  const off = b.toDate ? offsetIn(dst) : null;
  // final audit A4: `ends`, an intraday source's trading periods (its bar at a session's last hour ends at the close)
  return { src: timesOf(src, b.src), dst: timesOf(dst, b.dst), map: off ? s => dayAt(s, off(s)) : null,
           ends: b.src === "instant" ? periodEnds(src.model.meta) : null };
}
const ready = inst => !!inst && !inst.disposed && inst.view.hasSeries() && inst.model.loadedSeq === inst.model.loadSeq && inst.view.barCount() > 0;
const crossed = new WeakSet();
function clearCross(c){
  if(!crossed.has(c)) return;
  crossed.delete(c);
  if(c.disposed || !c.view.hasChart()) return;
  c.view.clearCrosshairs();
  onCrosshair(c, undefined, "main");
}
/** The page chart handlers' crosshair (main.js): with crosshair sync on, every other cell shows the bar that holds the
    same moment (on another interval: the bar containing it; on a finer one: the first bar inside the source's), at
    the same price when it shows the same symbol (else its close); the pointer gone, theirs go. Fix round 1: "the same
    moment" is the real instant between intraday charts (SPY 5m's 10:00 New York bar is BTC-USD 5m's 15:00 UTC bar),
    the date between daily ones, an intraday instant's date in a daily target's zone (pairTimes).
    Fix round 2: the library fires the crosshair this sync put on a cell (crossTo) again, from its saved pixel, whenever
    that cell's window moves under it (the time sync's follow, a new bar), by then over another bar: such an echo of a
    cell the pointer is not over never leads (it was synced back to every cell, the one under the pointer too, whose
    crosshair and legend then showed a bar the pointer was not on); that cell shows the lead's moment again instead. */
export function cellsCrosshair(inst, p, key){
  if(!sync.crosshair || charts().length < 2) return;
  if(crossed.has(inst) && pointerCell !== inst){ recross(inst); return; }
  crossed.delete(inst);                                   // (the pointer is on it: its crosshair is the user's now)
  const others = charts().filter(c => c !== inst);
  const t = p && p.point ? p.time : null;
  const i = t == null || !ready(inst) ? -1 : inst.view.indexOfTime(t);
  if(i < 0){
    // (a chart that does not lead lost the pointer: the lead's crosshair stays on the others)
    if(!(p && p.point) && lead && lead.inst !== inst && charts().includes(lead.inst)) return;
    lead = null; for(const c of others) clearCross(c); return;
  }
  let price = null;
  if(key === "main" && p.point && Number.isFinite(p.point.y)){ try{ price = inst.view.yToPrice(p.point.y); }catch(e){ price = null; } }
  lead = { inst, time: t, price };
  for(const c of others) crossOne(inst, i, price, c);
}
/** Cell `c` shows source chart `src`'s bar `i` (cellsCrosshair), at `price` on the same symbol; else its crosshair goes. */
function crossOne(src, i, price, c){
  if(!ready(c)){ clearCross(c); return; }
  // fix round 1: by the bar's real instant between intraday charts (each bar's `time` is its exchange's wall clock)
  const span = ivSeconds(src.model.interval), pt = pairTimes(src, c), s = pt.src[i];
  const j = barIndexAt(pt.dst, pt.map ? pt.map(s) : s, { finer: ivSeconds(c.model.interval) < span, span });
  if(j < 0){ clearCross(c); return; }
  const bt = c.view.barAt(j).time;
  const same = K(c.model.meta?.symbol || c.model.symbol) === K(src.model.meta?.symbol || src.model.symbol) && Number.isFinite(price);
  // (fix round 2: crossTo answers false for a bar outside the cell's window: its legend goes back to its last bar)
  if(c.view.crossTo(bt, same ? price : null)){ crossed.add(c); onCrosshair(c, { time: bt }, "main"); }
  else clearCross(c);
}
/** Fix round 2: cell `c` shows the lead's moment again (its window moved under the crosshair this sync put on it). */
function recross(c){
  const L = lead;
  const i = L && L.inst !== c && ready(L.inst) && charts().includes(L.inst) ? L.inst.view.indexOfTime(L.time) : -1;
  if(i < 0){ clearCross(c); return; }
  crossOne(L.inst, i, L.price, c);
}

/* ---------------- time-range sync ---------------- */
const EXPECT = Symbol("cells-expect");
const near = (a, b) => !!a && !!b && Math.abs(a.from - b.from) < 0.5 && Math.abs(a.to - b.to) < 0.5;
const rangeOf = inst => inst.view.visibleLogicalRange();
/** Every other cell follows chart `src`'s dates in view (cells-model.js syncedRange). */
function pushRange(src){
  if(!ready(src)) return;
  const r = rangeOf(src); if(!r) return;
  for(const c of charts()) if(c !== src) follow(c, src, r);
}
function follow(c, src, r = rangeOf(src)){
  if(!ready(c) || !ready(src) || !r) return;
  const pt = pairTimes(src, c);
  const to = syncedRange({ secs: pt.src, range: r, iv: src.model.interval }, { secs: pt.dst, range: rangeOf(c), iv: c.model.interval }, { map: pt.map, endAt: pt.ends });
  if(!to || near(to, rangeOf(c))) return;
  c.layer(EXPECT, () => ({ r: null })).r = to;
  c.view.placeWindow(to);
  // fix round 2: with the crosshair sync's lead up (a wheel zoom under the pointer), the cell shows the lead's moment in
  // its new window (once the library has it), not the bar its crosshair's old pixel is now over, nor none
  if(lead && lead.inst !== c && sync.crosshair) requestAnimationFrame(() => { if(lead && lead.inst !== c && !c.disposed && charts().includes(c)) recross(c); });
}
/** The page chart handlers' range change (main.js): with time sync on, the cell the user moves leads (its range goes to
    the others); another cell that moved by itself (its new bars placed a window, older bars came in front) takes the
    leader's dates again; a range this module gave a cell is not sent on. */
export function cellsRangeChanged(inst){
  if(!sync.time || charts().length < 2 || !ready(inst)) return;
  const e = inst.layer(EXPECT, () => ({ r: null })), r = rangeOf(inst);
  if(e.r && near(r, e.r)){ e.r = null; return; }
  e.r = null;
  const lead = driverNow();
  if(inst === lead) pushRange(inst);
  else if(lead) follow(inst, lead);
}

/* ---------------- the layout menu (#layoutBtn -> #layoutMenu) ---------------- */
let naming = false;
function buildMenu(){
  const m = $("#layoutMenu"); if(!m) return;
  m.textContent = "";
  const g1 = menuGroup(m, "lyKindH", "Layout");
  for(const k of LAYOUT_KINDS){
    const b = menuItem("menuitemradio", k.label, { checked: kind === k.id, lead: `<span class="mi-ic" aria-hidden="true">${kindIcon(k.id)}</span>` });
    if(kind === k.id) b.classList.add("on");
    b.dataset.kind = k.id;
    b.addEventListener("click", () => { closeMenus(); $("#layoutBtn")?.focus(); chooseKind(k.id); });
    g1.append(b);
  }
  const list = charts();
  if(list.length > 1){
    const g2 = menuGroup(m, "lyCellH", "Active chart");
    list.forEach((c, i) => {
      const b = menuItem("menuitemradio", `${i + 1}: ${c.model.symbol} · ${ivLabel(c.model.interval)}`, { checked: c === activeChart() });
      b.dataset.cell = c.id;
      setTip(b, cellLabel(i, list.length, c.model.symbol, IV_WORDS[c.model.interval]));
      b.addEventListener("click", () => { closeMenus(); showChartView(); activateCell(c, { focus: true }); });
      g2.append(b);
    });
  }
  const g3 = menuGroup(m, "lySyncH", "Sync between charts");
  for(const k of SYNC_KEYS){
    const b = menuItem("menuitemcheckbox", SYNC_LABELS[k], { checked: !!sync[k] });
    b.dataset.sync = k;
    setTip(b, SYNC_TIPS[k] + (list.length < 2 ? " (with 2 or more charts)" : ""));
    b.addEventListener("click", e => { e.stopPropagation(); setSync(k, !sync[k]); buildMenu(); m.querySelector(`[data-sync="${k}"]`)?.focus(); });
    g3.append(b);
  }
  const g4 = menuGroup(m, "lySavedH", "Saved layouts");
  for(const l of [...BUILT_IN_LAYOUTS, ...savedList()]){
    const b = menuItem("menuitemradio", l.name, { checked: from === l.id });
    b.dataset.layout = l.id;
    const words = l.builtIn ? l.hint : `${kindOf(l.kind).label}: ${l.cells.map(c => `${c.view.symbol} ${ivLabel(c.view.interval || "1d")}`).join(", ")}`;
    setTip(b, words);
    b.addEventListener("click", () => { closeMenus(); $("#layoutBtn")?.focus(); applySaved(l.id); });
    if(!l.builtIn){
      const row = document.createElement("div"); row.className = "mi-row";
      const x = document.createElement("button"); x.type = "button"; x.className = "mi-x"; x.tabIndex = -1;
      x.setAttribute("aria-label", `Delete the layout ${l.name}`); setTip(x, `Delete the layout ${l.name}`); x.textContent = "✕";
      const del = () => { deleteSaved(l.id); buildMenu(); toast(`Deleted the layout ${l.name}.`, 3000, { id: "layout" }); m.querySelector(".mi")?.focus(); };
      x.addEventListener("click", e => { e.stopPropagation(); del(); });
      b.addEventListener("keydown", e => { if(e.key === "Delete"){ e.preventDefault(); e.stopPropagation(); del(); } });
      b.setAttribute("aria-description", "Delete removes it");
      row.append(b, x); g4.append(row);
    } else g4.append(b);
  }
  if(naming){
    const row = document.createElement("div"); row.className = "mi-name";
    const inp = document.createElement("input"); inp.type = "text"; inp.className = "pfo-in tpl-name"; inp.maxLength = LAYOUT_NAME_MAX;
    inp.placeholder = "Layout name"; inp.setAttribute("aria-label", "Layout name");
    const cur = savedList().find(x => x.id === from); if(cur) inp.value = cur.name;
    const err = document.createElement("p"); err.className = "pfo-err"; err.hidden = true; err.id = "lyErr";
    inp.addEventListener("keydown", e => {
      e.stopPropagation();
      if(e.key === "Enter"){ e.preventDefault();
        const r = saveCurrentAs(inp.value);
        if(!r.ok){ err.textContent = r.why; err.hidden = false; inp.setAttribute("aria-invalid", "true"); inp.setAttribute("aria-describedby", "lyErr"); return; }
        naming = false; closeMenus(); $("#layoutBtn")?.focus();
        toast(`${r.replaced ? "Replaced" : "Saved"} the layout ${r.layout.name}.`, 3000, { id: "layout" });
      } else if(e.key === "Escape"){ e.preventDefault(); naming = false; buildMenu(); [...m.querySelectorAll(".mi")].pop()?.focus(); }
    });
    row.append(inp, err); g4.append(row);
    inp.focus(); inp.select?.();
  } else {
    const s = menuItem("menuitem", "Save the layout as…");
    s.dataset.act = "save";
    s.addEventListener("click", e => { e.stopPropagation(); naming = true; buildMenu(); });
    g4.append(s);
  }
}
/** Open the layout menu (`naming`: on its name box, to save the layout). */
export function openLayoutMenu({ naming: nm = false } = {}){
  const btn = $("#layoutBtn"), menu = $("#layoutMenu"); if(!btn || !menu) return;
  if(menu.classList.contains("open")){ if(!nm) { closeMenus(); return; } naming = true; buildMenu(); return; }
  naming = nm;
  // the button is in the More panel (a narrow window): the menu opens over the chart area's top left corner instead
  const anchor = btn.offsetParent !== null || !$("#chartArea") ? btn : $("#chartArea");
  if(anchor === btn) openListMenu(menu, btn, buildMenu);
  else { buildMenu(); toggleMenu("#layoutMenu", anchor); btn.setAttribute("aria-expanded", "true"); (menu.querySelector('[aria-checked="true"]') || menu.querySelector(".mi"))?.focus(); }
  if(nm) menu.querySelector("input")?.focus();        // (the palette's "Save the layout as…": straight to the name)
}

/* ---------------- the layout image ---------------- */
const cssVar = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
/** Every cell's chart image (as the chart image menu makes one: screenshot.js composeChartImage), in the layout's
    arrangement, on one canvas (`shotPlan` its plan), or null with the reason toasted (a cell mid-load, a maximised pane). */
export function composeLayoutImage({ now = new Date() } = {}){
  const list = charts();
  for(const [i, c] of list.entries()){ const why = shotBlockedReason(c); if(why){ toast(list.length > 1 ? `Chart ${i + 1}: ${why}` : why); return null; } }
  const imgs = [];
  for(const c of list){ const cv = composeChartImage({ chart: c, now }); if(!cv){ toast("No chart to capture"); return null; } imgs.push(cv); }
  const dpr = window.devicePixelRatio || 1, gap = Math.max(1, Math.round(dpr));
  const plan = layoutImagePlan(kind, imgs.map(cv => ({ w: cv.width, h: cv.height })), gap);
  const out = document.createElement("canvas"); out.width = plan.width; out.height = plan.height;
  const ctx = out.getContext("2d");
  ctx.fillStyle = cssVar("--border") || "#333"; ctx.fillRect(0, 0, out.width, out.height);
  imgs.forEach((cv, i) => { const r = plan.rects[i]; if(r) ctx.drawImage(cv, r.x, r.y); });
  out.shotPlan = plan;
  return out;
}
/** The chart image menu's "Save image of the whole layout": composeLayoutImage downloaded as a PNG. */
export async function saveLayoutImage(){
  const now = new Date(), out = composeLayoutImage({ now });
  if(!out) return null;
  const syms = [...new Set(charts().map(c => K(c.model.symbol)))].join("-");
  try{
    const blob = await new Promise((res, rej) => out.toBlob(b => b ? res(b) : rej(new Error("toBlob failed")), "image/png"));
    downloadBlob(blob, shotFileName(syms, `layout-${kind}`, now));
  }catch(e){ toast("Couldn't create the image"); }
  return out;
}

/* ---------------- what is saved ---------------- */
/** The persist writer (state.js addPersistWriter): with every "view", "ind" or "layout" save, doc.view.layout is the
    layout on screen (absent for one chart with the switches as they start). */
function writeLayout(doc, parts){
  if(!started || !parts.some(p => p === "view" || p === "ind" || p === "layout")) return;
  const list = charts();
  // (final audit A5 fix round 1: each cell over its savedSpec, which then holds what it was saved as)
  const rec = { kind, sync: { ...sync }, active: Math.max(0, list.indexOf(activeChart())),
                cells: list.slice(1).map(c => { const s = specNow(c, doc); savedSpec.set(c, s); return s; }), from };
  // fix round 2: the synced choices a cell could not take (each cell's spec is the view it went back to): read back by
  // initCells / applyLayout (restoreUnmet), so a reload or a restart never brings the layout back silently split;
  // final audit A4b: only while another cell shows the choice (splitKinds): one no cell took is forgotten at a reload
  const missed = [];
  list.forEach((c, i) => {
    const r = failed.get(c), ks = splitKinds(c, r);
    if(!ks.length) return;
    const why = {};
    for(const k of ks) if(r.why?.[k]) why[k] = r.why[k];
    missed.push({ cell: i, by: ks, view: { symbol: r.view.symbol, interval: r.view.interval, range: r.view.range, prepost: !!r.view.prepost }, why });
  });
  if(missed.length) rec.unmet = missed;
  const v = { ...doc.view };
  if(rec.kind === "1" && sameSync(rec.sync) && !rec.from) delete v.layout; else v.layout = rec;
  doc.view = v;
}
/** Another tab or Import / Reset changed the document (main.js applyRemote): the saved layouts follow at once; with
    `full` (Import / Reset) the arrangement too (the page chart's own view was applied by main.js). */
export function layoutsRemote(prev, next, { full = false } = {}){
  if(!started) return;
  if(full){
    const L = cleanLayoutState(next?.view?.layout);
    applyLayout({ kind: L.kind, sync: L.sync, specs: [null, ...L.cells], active: L.active, from: L.from, unmet: L.unmet });
  }
  if(JSON.stringify(prev?.layouts ?? null) !== JSON.stringify(next?.layouts ?? null)){
    if(from && !savedList().some(x => x.id === from) && from !== MULTI_TF.id) from = null;
    if($("#layoutMenu")?.classList.contains("open") && !naming) buildMenu();
  }
}

/* ---------------- boot ---------------- */
/** main.js boot, once every module's init wired the page chart and the saved document is adopted: the saved layout's
    other cells are made and wired, its active cell made active, and every cell but the active one is loaded (main.js
    loads the active one right after). `handlers`: main.js pageChartHandlers (each cell's view reports to them). */
export function initCells({ handlers } = {}){
  if(started) return;
  handlersOf = typeof handlers === "function" ? handlers : () => handlers || {};
  const main = chartById("main") || charts()[0];
  if(!main || !$("#cells")) return;
  els.set(main, $("#chartCol"));
  setSyncRule(k => !!sync[k]);
  offs.push(addPersistWriter(writeLayout));
  setCellHooks({ shown: cellShown, failed: cellFailed, retry: retryFailedCells, loading: cellLoading,     // (loading: final audit A4b fix round 1)
                 copy: cellCopy });                                                                     // (final audit A7 fix round 1)
  setSpreadListener(kind => supersede(kind));               // final audit A4
  offs.push(onActiveChart(activeChanged));
  offs.push(onMenusClosed(() => { naming = false; }));
  watchInput(main);
  // a key or a press outside the cells leads from the active chart (the toolbar's range buttons, the keys)
  document.addEventListener("pointerdown", () => { driver = activeChart(); }, { capture: true });
  document.addEventListener("keydown", () => { driver = activeChart(); }, { capture: true });
  wireMenu();
  const L = cleanLayoutState(getDoc()?.view?.layout);
  kind = L.kind; sync = L.sync; from = L.from;
  const n = cellCount(kind);
  for(let i = 1; i < n; i++){
    const f = cellFieldsOf(L.cells[i - 1]);
    makeCell(CELL_IDS[i], f || fieldsOf(pageModel), f ? L.cells[i - 1] : specNow(main));      // (final audit A5 fix round 1)
  }
  started = true;
  paintKind();
  const act = charts()[L.active] || main;
  if(act !== activeChart()) setActiveChart(act); else activeChanged(act);
  restoreUnmet(L.unmet);                                     // fix round 2: what a cell could not take, read back with it
  // (a microtask: after main.js's load of the active chart, so its request goes first)
  Promise.resolve().then(() => { for(const c of charts()) if(c !== activeChart() && !c.model.candles.length) loadChart(true, { chart: c }); });
}
function wireMenu(){
  const btn = $("#layoutBtn"), menu = $("#layoutMenu");
  if(!btn || !menu) return;
  btn.addEventListener("click", () => openLayoutMenu());
  btn.addEventListener("keydown", e => { if(e.key === "ArrowDown"){ e.preventDefault(); if(!menu.classList.contains("open")) openLayoutMenu(); } });
  menuKeys(menu, btn);
  $("#shotLayout")?.addEventListener("click", () => { closeMenus(); $("#shotBtn")?.focus(); saveLayoutImage(); });
}
/** Item 40's palette: the arrangements, the switches, the saved layouts (commands.js registers this as its "layouts"
    source: item 39 part 1's Deferred piece; the keys Alt+L, Alt+. and Alt+, are its commands too). */
export function layoutPaletteItems(){
  return [
    ...LAYOUT_KINDS.map(k => ({ id: "layout." + k.id, label: `Layout: ${k.label}`, group: "Layouts", keywords: "layout grid charts multi split",
                                checked: kind === k.id, run: () => chooseKind(k.id) })),
    ...SYNC_KEYS.map(k => ({ id: "sync." + k, label: `Sync ${SYNC_LABELS[k].toLowerCase()} between charts`, group: "Layouts", keywords: "layout sync link",
                             checked: !!sync[k], run: () => setSync(k, !sync[k]) })),
    ...[...BUILT_IN_LAYOUTS, ...savedList()].map(l => ({ id: "saved." + l.id, label: `Layout: ${l.name}`, group: "Layouts",
                             keywords: `saved layout open switch${l.builtIn ? " timeframes weekly daily hourly" : ""}`, checked: from === l.id, run: () => { applySaved(l.id); } })),
    { id: "layout.save", label: "Save the layout as…", group: "Layouts", keywords: "layout save name", run: () => openLayoutMenu({ naming: true }) },
  ];
}
/** How many charts the layout shows (commands.js: the commands that need two or more). */
export const cellsShown = () => charts().length;
/* fix round 1, tests (tests/hotpath-dom.test.js runs initCells on a fake page): what initCells registered page-wide is
   taken back, the cells it made dropped and the page chart made active again, so the next case starts from one chart */
const offs = [];
export function resetCellsForTests(){
  started = false;                                       // (first: nothing below is saved)
  for(const f of offs.splice(0)) try{ f(); }catch(e){ /* gone */ }
  setCellHooks(null); setSyncRule(null); setSpreadListener(null);
  const main = chartById("main"); if(main && activeChart() !== main) setActiveChart(main);
  for(const c of charts().slice(1)) dropCell(c);
  kind = "1"; sync = { ...SYNC_DEFAULTS }; from = null; driver = null; failed.clear(); setPageFailed(false);
  lead = null; pointerCell = null;
}
