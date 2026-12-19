/* ================================================================
   ChartDesk — TradingView-style live charting on free Yahoo data
   main.js: wiring, boot. Polling lives in feed.js since item 7
   (one heartbeat with backoff); item 49 makes its cadence market-aware.
   Item 10: the user's data is loaded from the server's data folder (sync.js) before anything is
   drawn; changes made in another tab or browser arrive through applyRemote().
   ================================================================ */
import { carryResult } from "./carry-boot.js";   // keep FIRST: runs before anything reads storage
import "./access.js";                             // security pass: trade the launcher's ticket for the access token, early
import { canRunApp } from "./boot-gate.js";
import { $ } from "./dom.js";
import { state, persist, extOn } from "./state.js";
import { startFeed } from "./feed.js";
import { paneRetry } from "./load-ui.js";
import { createPageChart, activeChart, forEachChart, chartById } from "./chart-instance.js";   // item 39: the page's chart instance
import { initCells, cellsCrosshair, cellsRangeChanged, layoutsRemote } from "./cells.js";                  // item 39 part 2: layouts
import { saveChartImage, copyChartImage } from "./screenshot.js";
import { exportCsv, copyTsv } from "./export.js";                       // item 27
import { openExplorer, toggleExplorer } from "./explorer.js";
import { onCrosshair, renderLegend, initLegend, legendRangeChanged, setCanvasValues, legendRefresh } from "./legend.js";
import { onChartClick, redrawDrawings, rebuildPriceLines, setTool, clearDrawings, observePaneSize,
         reobservePaneSize, registerOverlayLayer, requestRedraw, initDrawingEngine, deselectDrawings, clearDrawingHistory } from "./drawings.js";
import { initDrawingUI } from "./draw-ui.js";                                               // item 37
import { initDrawRail } from "./draw-rail.js";                                              // item 37 part 2
import { loadChart, setDiskTier, persistShown, askPeriods } from "./loader.js";
import { startBarCache, chartDiskTier } from "./bar-cache.js";             // item 27
import { renderWatchRows, refreshWatchlist, markActiveRow, initWatchNav, applyWatchStyle } from "./watchlist.js";
import { openSearch, closeSearch, runSearch, isSearchOpen, onSearchKey, onSearchPaste } from "./search.js";
import { initShortcuts, onShortcutKey, cancelLetter } from "./shortcuts.js";       // item 40
import { initCommands } from "./commands.js";
import { prepareWelcome, initWelcome } from "./welcome.js";   // item 52
import { initStop } from "./stop.js";                       // final audit STOP: "Stop ChartDesk"
import { isPaletteOpen, onPaletteKey } from "./palette.js";
import { isHelpOpen, closeHelp } from "./help-overlay.js";
import { topModal } from "./modal.js";
import { initWatchlists, watchlistsRemote } from "./watchlists.js";                // item 32
import { initWatchTable } from "./watch-table.js";                                  // item 32
import { renderIntervalButtons, renderRangeButtons, renderTypeBtn,
         closeMenus, isMenuOpen, applyTheme, followThemeColor, renderTrBtn, showTotalReturn,
         toggleExtended, setThemeAttrs, initThemeMenu, initIntervalMenu, initTzMenu, renderClock, renderTzBtn,
         applyTimezone, initWatchOptionsMenu, syncWatchOptionsMenu, toggleTotalReturn, applyPrefs,
         initChartMenus, initRangeMenu } from "./toolbar.js";
import { initTooltips } from "./tooltip.js";
import { initLayout, presentSidebar, isMoreOpen } from "./layout.js";
import { initTopbarFit } from "./topbar-fit.js";            // final audit A5: the top bar measured, never past the window
import { startView, changedPrefs } from "./prefs.js";
import { setGrouping } from "./format.js";
import { registerSidebarTab, initSidebar, applySidebarState, toggleSidebar } from "./sidebar.js";
import { initPanes, layoutPanes, followPanes } from "./panes.js";
import { initUserData, onRemoteChange } from "./sync.js";
import { stateFromDoc } from "./userdata.js";
import { systemTheme } from "./theme.js";
import { initSettings, isSettingsOpen, closeSettings, refreshSettings } from "./settings.js";
import { resetLastShownPrice, renderSymbolButton } from "./quote.js";
import { initKeyStats } from "./keystats.js";
import { initPerformance } from "./performance.js";
import { initFinancials } from "./financials.js";     // item 15
import { initChartEvents, refreshEventTip } from "./chart-events.js";   // item 16
import { initCompare, comparesChanged } from "./compare.js";           // item 20
import { initNews, newsMarkersChanged } from "./news.js";              // item 21
import { initInsights, levelsChanged } from "./insights.js";          // item 23
import { initOptions } from "./options.js";                           // item 24
import { initMarketStrip } from "./market-strip.js";                // item 22
import { initMarkets } from "./markets.js";                          // item 22
import { initPortfolio, portfolioRemote, isPortfolioDialogOpen } from "./portfolio.js";   // item 28
import { initAlerts, alertsRemote, alertsChartClick, isAlertDialogOpen, closeAlertDialog } from "./alerts.js";   // item 30
import { initChartMenu } from "./chart-menu.js";                                             // item 30
import { initCalendar, calendarRemote } from "./calendar.js";                               // item 33
import { initMacro } from "./macro.js";                                                       // item 25
import { initNotes, notesRemote, notesChartClick, isNoteDialogOpen, closeNoteDialog } from "./notes.js";   // item 34
import { initRisk, isRiskDialogOpen, closeRiskDialog } from "./risk.js";                     // item 35
import { initScale, scaleBeat, applyScaleMode } from "./scale.js";                           // item 38
import { initHistory, historyRangeChanged, isGotoOpen, closeGoto } from "./history.js";      // item 18
import { initIndDialog, isIndDialogOpen, closeIndDialog } from "./ind-dialog.js";              // item 36
import { initIndSettings, isIndSettingsOpen, cancelIndSettings } from "./ind-settings.js";    // item 36
import { initVolumeProfile } from "./volume-profile.js";                                       // item 36 part 2
import { initAnchorTool } from "./avwap-tool.js";                                              // item 36 part 2
import { captureInstallPrompt, initAppMode, initDesktop, isDesktopOpen, closeDesktopDialog,
         registerOfflineWorker } from "./desktop.js";
import { initStream } from "./stream.js";                                                    // item 26

const VIEW_KEYS = ["symbol", "interval", "range", "type", "scaleLog", "scalePct", "scaleIdx", "scaleInvert", "scaleLock", "fredLog", "totalReturn", "prepost", "watchOpen", "legendCollapsed",
                   "sidebarTab", "sidebarWidth", "drawerHeight"];
// item 44: the view's object fields (compared by content), applied on Import / Reset like the rest of the view
const VIEW_OBJ_KEYS = ["paneHeights", "paneFolded"];
const DATA_KEYS = ["symbol", "interval", "range"];          // the keys a load is needed for
/** Item 44: the watchlist tab's rail icon (a list). */
const WATCH_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1.3" fill="currentColor" stroke="none"/><circle cx="4.5" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="4.5" cy="18" r="1.3" fill="currentColor" stroke="none"/></svg>';
// item 19: extended hours change the data too, but only where they apply (an intraday view: extOn)
const sameJSON = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** The document was replaced by a change from elsewhere (full false: another tab or browser) or
    by Import / Reset (full true). Watchlist, drawings, theme and indicators follow live; the chart
    view only on full, so two tabs can keep showing different charts.
    Item 48: the theme is recoloured in place, a chart type swaps the main series and a scale mode
    is applied directly; only a different symbol/interval/range loads data (into the same chart).
    Item 19: so does a change of extended hours where they apply (an intraday view).
    Exported for tests/hotpath-dom.test.js, which imports this module with a file: location (so
    nothing boots) and runs it on its fake page. */
export function applyRemote(prev, next, { full }){
  const s = stateFromDoc(next, { prefers: systemTheme() });
  // item 39: the document's view and indicators are the page chart's (item 39 part 2: the layout's first cell, model
  // pageModel, whichever cell is active; the layout's other cells follow in js/cells.js layoutsRemote)
  const inst = chartById("main") || activeChart(), pm = inst ? inst.model : state;
  let dataChanged = false, typeChanged = false, trChanged = false, legendChanged = false, panesFoldChanged = false, comparesMoved = false;
  if(full){
    const extBefore = extOn(undefined, pm);
    for(const k of VIEW_KEYS) if(pm[k] !== s[k]){
      pm[k] = s[k];
      if(DATA_KEYS.includes(k)) dataChanged = true;
      if(k === "type") typeChanged = true;
      if(k === "totalReturn") trChanged = true;
      if(k === "legendCollapsed" || k === "scalePct" || k === "scaleIdx") legendChanged = true;   // item 20 fix round 1: % = overlay rows' note (item 38: indexed too)
    }
    pm.fredFrom = s.fredFrom;             // item 25: the interval and range to come back to from a FRED series
    if(extOn(undefined, pm) !== extBefore) dataChanged = true;
    for(const k of VIEW_OBJ_KEYS) if(!sameJSON(pm[k], s[k])){ pm[k] = s[k]; panesFoldChanged = true; }
    // item 20: the compare symbols and the mode they replaced (their scale and type came with the view above)
    if(!sameJSON(pm.compares, s.compares) || !sameJSON(pm.compareBase, s.compareBase)){
      pm.compares = s.compares; pm.compareBase = s.compareBase; comparesMoved = true;
    }
    renderSymbolButton();                 // item 43 fix round 1: text and badges together
    applySidebarState();                  // item 44: open / collapsed, width, tab
    if(panesFoldChanged && inst) layoutPanes(inst, { sync: true });   // item 44: pane heights and folds (the labels below)
    renderIntervalButtons(); renderRangeButtons(); renderTypeBtn();   // the interval buttons paint TR too
    applyScaleMode(inst);
    // the highlighted row (and the list's Tab stop) follows the symbol (a changed list is redrawn below with it anyway)
    markActiveRow(state.symbol);
    if(dataChanged) resetLastShownPrice();
  }
  // item 42: the theme and the up/down scheme recolour together (applyTheme)
  const themeChanged = s.theme !== state.theme || s.scheme !== state.scheme;
  // item 36: the instance list too (another tab added, removed or changed one)
  const indChanged = !sameJSON(s.ind, pm.ind) || !sameJSON(s.indicators, pm.indicators);
  const prevRs = pm.ind.rs;                                  // item 20: the RS pane wants its benchmark's bars
  // item 43: the legend eyes (indicators[].hidden) and the display time zone follow live too
  const hiddenChanged = !sameJSON(s.indHidden, pm.indHidden || {});
  const tzChanged = s.timezone !== state.timezone;
  // item 44: the watchlist's density and change style (settings) follow live, as the theme does
  const styleChanged = s.density !== state.density || s.changeStyle !== state.changeStyle;
  state.theme = s.theme;
  state.scheme = s.scheme;
  pm.ind = s.ind;
  pm.indicators = s.indicators;                              // item 36
  state.indTemplates = s.indTemplates; state.indFavs = s.indFavs;
  pm.indHidden = s.indHidden;
  state.timezone = s.timezone;
  state.density = s.density;
  state.changeStyle = s.changeStyle;
  if(styleChanged){ applyWatchStyle(); syncWatchOptionsMenu(); }
  // item 47: the Settings dialog's own settings (look, number format, polling) follow live too;
  // the start view applies at the next start
  const prefsChanged = changedPrefs(state.prefs, s.prefs);
  state.prefs = s.prefs;
  // Reset (defaults: theme never chosen) takes the system's light/dark like a first run, and saves it
  if(full && next?.settings && next.settings.theme == null && !themeChanged) persist("theme");
  // item 32: the lists themselves (sections, order, flags, sort, fourth column, names, the list
  // shown) follow live too; a change of the members also asks their quotes
  const listsMoved = !sameJSON(prev?.watchlists, next?.watchlists) || prev?.activeWatchlist !== next?.activeWatchlist;
  if(!sameJSON(s.watch, state.watch)){
    state.watch = s.watch;
    renderWatchRows();
    refreshWatchlist({ listChanged: true });
  } else if(listsMoved) renderWatchRows();
  if(listsMoved) watchlistsRemote();
  portfolioRemote(prev, next);                               // item 28: positions, the Holdings list, the chart's lines
  alertsRemote();                                            // item 30: the alerts' tab, their chart lines, their quotes
  calendarRemote();                                          // item 33: the lists, holdings and reminders it shows
  notesRemote();                                             // item 34: the Notes tab, the rows' icons, the chart's bubbles
  if(themeChanged) applyTheme();                             // recolours in place: no fetch, no rebuild
  if(typeChanged) inst?.view.setType(pm.type);               // the bars on screen, in the new type
  if(tzChanged) applyTimezone();                             // item 43: axis, crosshair, legend, "as of", clock
  if(prefsChanged.length) applyPrefs(prefsChanged);          // item 47: in place, no fetch
  refreshSettings();                                         // item 47: an open Settings dialog shows the new values
  if(comparesMoved || (indChanged && !!s.ind.rs !== !!prevRs)) comparesChanged();   // item 20 (a load also follows them)
  layoutsRemote(prev, next, { full });                       // item 39 part 2: the saved layouts; with Import / Reset the other cells
  if(dataChanged){ loadChart(true, { chart: inst || undefined }); return; }   // new data into the same chart (indicators follow, TR too)
  if(trChanged){ if(inst === activeChart()) showTotalReturn(); else inst?.view.applyTotalReturn(); }   // item 17: the bars on screen in the new mode
  if(indChanged && !!s.ind.news) newsMarkersChanged();       // item 21: the N markers' headlines (asked when missing)
  if(indChanged) levelsChanged();                            // item 23: Auto levels / Analyst targets follow too
  const series = !!inst && inst.view.hasSeries(), last = pm.candles[pm.candles.length-1];
  if(indChanged && series){ inst.view.syncIndicators(); renderLegend(inst, last); }
  else if(comparesMoved && series) renderLegend(inst, last);   // item 20: its rows
  else if((hiddenChanged || legendChanged || panesFoldChanged) && series){ inst.view.applyHidden(); renderLegend(inst, last); }
  // the drawings of any symbol may have changed: every chart's price lines and overlay
  // (item 37: Import / Reset replaced them all: the undo history is for the drawings that were)
  if(full) clearDrawingHistory();
  forEachChart(c => { if(c.view.hasSeries()) rebuildPriceLines(c); redrawDrawings(c); });
}
/** Item 39: what the page chart's view reports, wired to the layers of that chart (each handler gets the instance). */
export const pageChartHandlers = () => ({
  // item 39 part 2: with the layout's crosshair sync on, the other cells show the same moment
  crosshair: (inst, p, key) => { onCrosshair(inst, p, key); cellsCrosshair(inst, p, key); },
  // item 30: Alt+click makes an alert at that price (then it is not a drawing tool's click)
  // item 34: a click on a note's bubble opens it in the Notes tab
  click: (inst, p) => { if(!alertsChartClick(inst, p) && !notesChartClick(inst, p)) onChartClick(inst, p); },
  // item 20: a range change also moves the first bar in view the compare rows and RS count from
  // item 18: older bars when few are left of the view (an O(1) test; the chunk is asked off this path)
  // item 37: the overlay once in the next frame (the pane's own paint, which follows, usually draws it first)
  // item 39 part 2: with the layout's time sync on, the cell the user moves leads the others
  rangeChange: inst => { requestRedraw(inst); legendRangeChanged(inst); historyRangeChanged(inst); cellsRangeChanged(inst); },
  // item 44: a sub-pane shown or hidden gets its height and splitter at once; when the
  // library makes its size observers (chart made, autoSize back on) the overlay's is
  // created again after them, so its redraw comes after the chart's repaint
  panesChanged: inst => layoutPanes(inst, { sync: true }), sizeObserved: inst => reobservePaneSize(inst),
  // item 23 fix round 2: log / % (the buttons, compare mode, another tab) re-map the
  // prices: the trend lines follow once the library has re-fitted
  scaleChanged: inst => redrawDrawings(inst),
  // item 35: the library paints the main pane (a price scale dragged or re-fitted by a tick
  // moves every coordinate and fires no range event): the overlay in the same frame (item 37: a trend line
  // being placed keeps its preview: the overlay remembers the crosshair). Item 41 part 2: first the pane hosts
  // follow what the library laid out (its own separator dragged), the overlay with the main pane when it moved
  painted: inst => { if(!followPanes(inst)) redrawDrawings(inst); },
  // item 16: the event markers changed under a resting pointer: its tooltip follows
  marksChanged: inst => refreshEventTip(inst),
  // final audit A6: a level kind added (or pivots' period changed) reads the daily / monthly bars: asked when due
  periodsWanted: inst => askPeriods(inst),
});

/** Boot: the state of the document sync.js loaded (`doc` is the document it holds, so persist
    writes into it). Item 42: a first run (no theme ever saved) takes the system's light/dark
    (`prefers`) and saves it at once, so from then on the saved choice wins and a later system
    change does not move it. Exported for tests/hotpath-dom.test.js (fix round 1). */
export function adoptDoc(doc, prefers = systemTheme()){
  Object.assign(state, stateFromDoc(doc, { prefers }));
  if(doc?.settings && doc.settings.theme == null) persist("theme");
  // item 47: "On start, open the default interval" (Settings > Chart) replaces the saved interval
  // and range for this start (the last symbol stays); prices with or without thousands separators
  const sv = startView(state.prefs);
  if(sv){ state.interval = sv.interval; state.range = sv.range; }
  setGrouping(state.prefs.thousands);
}

/* Everything below runs only over http(s). Under file:// js/file-guard.js shows the notice
   and nothing is wired, polled or fetched (no hidden app behind the overlay). */
async function boot(){
  /* item 39: the page's chart instance (model `state`, the hosts of index.html), the active chart; its charts are
     made by its first setData. Every layer below reaches it through the instance. */
  createPageChart({ handlers: pageChartHandlers() });
  followThemeColor();                   // item 11: installed-app title bar follows the theme
  initTooltips();                       // item 46: the custom tooltip (data-tip), on hover and on keyboard focus

  /* ---------------- wiring ---------------- */
  $("#symBtn").addEventListener("click", ()=>openSearch("set"));
  $("#watchAdd").addEventListener("click", ()=>openSearch("add"));
  // item 46: the chart type, indicators and chart image menus open and move by keyboard too
  initChartMenus();
  initIndDialog();                      // item 36: the Indicators button opens the searchable dialog
  initRangeMenu();                      // item 46: the ranges as a dropdown on a narrow window
  // a click outside every menu closes it (a menu button's own click toggles its menu)
  document.addEventListener("click", e=>{ if(isMenuOpen() && !e.target.closest(".menu") && !e.target.closest('[aria-haspopup="menu"]')) closeMenus(); });
  // item 45: the full-pane message (nothing on screen): Retry runs the failed load again; "Change
  // symbol" opens the search
  $("#retryBtn").addEventListener("click", paneRetry);
  $("#errSearch").addEventListener("click", ()=>openSearch("set"));
  initThemeMenu();                      // item 42: theme (Dark, Light, Midnight, Gold) and up/down colours
  initIntervalMenu();                   // item 43: the intervals behind "…"
  initTzMenu();                         // item 43: Exchange / Local / UTC (status bar)
  initLegend();                         // item 43: the legend's and pane labels' controls
  initIndSettings();                    // item 36: their gear and a double click on a line open an indicator's settings
  // item 36 part 2: the volume profile on the overlay canvas, its legend row
  initVolumeProfile({ registerLayer: registerOverlayLayer, redraw: redrawDrawings, setValues: setCanvasValues, refreshLegend: legendRefresh });
  initAnchorTool();                     // item 36 part 2: anchored VWAP's click on a bar
  $("#watchBtn").addEventListener("click", toggleSidebar);   // item 44: the sidebar's panel (the rail stays)
  initWatchOptionsMenu();               // item 44: the watchlist's density and change style
  $("#fsBtn").addEventListener("click", ()=>{ document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen().catch(()=>{}); });
  document.addEventListener("fullscreenchange", ()=>{ $("#fsBtn").setAttribute("aria-pressed", document.fullscreenElement ? "true" : "false"); });
  $("#shotSave").addEventListener("click", ()=>{ closeMenus(); $("#shotBtn").focus(); saveChartImage(); });
  $("#shotCopy").addEventListener("click", ()=>{ closeMenus(); $("#shotBtn").focus(); copyChartImage(); });
  $("#dataBtn")?.addEventListener("click", toggleExplorer);
  $("#shotData")?.addEventListener("click", ()=>{ closeMenus(); $("#shotBtn").focus(); openExplorer(); });
  // item 27: the bars as a table: CSV downloaded (the image's path), TSV to the clipboard
  for(const [id, run] of [["#csvView", () => exportCsv("view")], ["#csvAll", () => exportCsv("all")],
                          ["#tsvView", () => copyTsv("view")], ["#tsvAll", () => copyTsv("all")]])
    $(id)?.addEventListener("click", ()=>{ closeMenus(); $("#shotBtn").focus(); run(); });
  // item 17: total return (dividends reinvested), D/W/M only; one choice for every symbol, no fetch (item 47: the
  // same path as Settings > Data; item 39 fix round 1: the active chart's, toolbar.js toggleTotalReturn)
  $("#trBtn").addEventListener("click", toggleTotalReturn);
  // item 19: extended hours (pre-market and after hours, shaded), intraday only; the view loads again
  $("#extBtn").addEventListener("click", toggleExtended);
  document.querySelectorAll(".tool[data-tool]").forEach(b=>b.addEventListener("click", ()=>setTool(b.dataset.tool)));
  // item 39: the rail's Clear acts on the active chart's symbol (item 37: Undo, Redo and the object list: draw-ui.js)
  $("#clearDraw").addEventListener("click", () => { const c = activeChart(); if(c) clearDrawings(c); });
  initWatchNav();                       // item 50: arrow keys on the watchlist, prefetch on hover / focus
  $("#searchInput").addEventListener("input", runSearch);
  $("#searchInput").addEventListener("paste", onSearchPaste);   // item 32: several symbols at once
  // item 46: preventDefault, so the press does not take focus to the backdrop (focus goes back to the opener)
  $("#modalWrap").addEventListener("mousedown", e=>{ if(e.target.id==="modalWrap"){ e.preventDefault(); closeSearch(); } });
  // item 40: the shortcuts (js/shortcuts.js): not while a dialog, a menu or the More panel is open; a letter
  // or a digit typed on the page is the symbol search, where an interval's code comes first
  initShortcuts({ blocked: () => !!topModal() || isMenuOpen() || isMoreOpen(),
                  search: (text, enter) => { openSearch("set", text, { typed: true }); if(enter) onSearchKey(enter); } });
  document.addEventListener("keydown", e=>{
    if(isHelpOpen()){ if(e.key==="Escape") closeHelp(); return; }           // item 40: over Settings too (opened from About)
    if(isPaletteOpen()){ onPaletteKey(e); return; }
    if(isDesktopOpen()){ if(e.key==="Escape") closeDesktopDialog(); return; } // on top of Settings when opened from About
    if(isSettingsOpen()){ if(e.key==="Escape") closeSettings(); return; }   // typing in the dialog never opens search
    if(isPortfolioDialogOpen() && !isSearchOpen()) return;   // item 28: the transaction / import dialog has its own keys
    if(isAlertDialogOpen()){ if(e.key === "Escape") closeAlertDialog(); return; }   // item 30: the alert dialog has its own keys
    if(isNoteDialogOpen()){ if(e.key === "Escape") closeNoteDialog(); return; }     // item 34: so has the note's
    if(isRiskDialogOpen()){ if(e.key === "Escape") closeRiskDialog(); return; }     // item 35: so has the position calculator
    if(isGotoOpen()){ if(e.key === "Escape") closeGoto(); return; }                 // item 18: so has "Go to a date"
    if(isIndSettingsOpen()){ if(e.key === "Escape") cancelIndSettings(); return; }  // item 36: an indicator's settings (over the dialog)
    if(isIndDialogOpen()){ if(e.key === "Escape") closeIndDialog(); return; }       // item 36: the Indicators dialog
    // item 37: Escape also puts the selected drawing down
    if(e.key==="Escape"){ if(isSearchOpen()) closeSearch(); else if(!cancelLetter()){ setTool("cross"); deselectDrawings(); closeMenus(); } return; }
    if(isSearchOpen()){ onSearchKey(e); return; }
    onShortcutKey(e);                    // item 40 (item 46's Alt+N is one of them)
  });
  forEachChart(observePaneSize);        // item 51: each overlay follows its main pane's size (ResizeObserver, debounced)
  /* visibility, wake, online and the poll cadence live in feed.js (item 7), started below */

  /* clock: item 43, in the display time zone (Exchange: the chart's exchange, New York before any
     data; Local; UTC) with the zone's abbreviation; the time-zone button's tooltip names the zone */
  setInterval(()=>{ renderClock(); renderTzBtn(); scaleBeat(); }, 1000);     // item 38: the bar countdown starts when a bar forms

  /* ---------------- boot ---------------- */
  // item 27: the local history cache (IndexedDB) opens first, while the saved data is fetched, so the first chart can
  // paint from it before the network answers; under the memory cache of item 50 (loader.js setDiskTier)
  if(startBarCache({ beforeFlush: () => forEachChart(persistShown) })) setDiskTier(chartDiskTier);
  // item 10: the saved data first (data folder, else this browser's copy, else the old cd.* keys).
  // Settings item 6 carried over from localhost are old per-key data too: sync.js says whether
  // they were applied or only kept as a backup (the data folder may already hold other data).
  const doc = await initUserData({ carried: !!carryResult?.written.length });
  await prepareWelcome(doc);            // item 52: a start with no saved data marks the welcome (a guest gets the generic seed list)
  adoptDoc(doc);
  onRemoteChange(applyRemote);
  initSettings();
  initDesktop();                        // item 53: "Get the desktop app" (hidden in the app window)
  setThemeAttrs();                      // item 42: data-theme + data-scheme on <html>
  renderSymbolButton();                 // item 43 fix round 1: text and badges together
  // item 44: the sidebar's tabs (only the ones whose feature exists; later items register theirs
  // the same way), its saved width / tab / open state, then the sub-pane splitters and heights
  registerSidebarTab({ id: "watch", label: "Watchlist", icon: WATCH_ICON, order: 0, panel: $("#watch") });
  initKeyStats();                       // item 12: the key-stats strip and the Details tab (order 10)
  initInsights();                       // item 23: the Details tab's Technical outlook; Auto levels / Analyst targets lines
  initOptions();                        // item 24: the Details tab's Options section, the implied move's band
  initPerformance();                    // item 14: the Performance tab (order 20) and its Settings > Data rows
  initFinancials();                     // item 15: the Financials tab (order 30; stocks only)
  initChartEvents();                    // item 16: the earnings markers follow the summaries and quotes
  initCompare();                        // item 20: "+ Compare", its legend rows, the RS pane's benchmark
  initNews();                           // item 21: the News tab (order 40), its Settings > Data row, the N markers
  initMarkets();                        // item 22: the Markets tab (order 45: sector heat row, movers lists)
  initMarketStrip();                    // item 22: the market strip and Settings > Market strip (its symbols join the first refresh)
  initPortfolio();                      // item 28: the Portfolio tab (order 50), Settings > Portfolio, positions on the chart, Holdings
  initChartMenu();                      // item 30: the chart's right-click menu (its entries are registered by their items)
  initScale();                          // item 38: the price scale's control and menu, the bar countdown, the optional lines
  initHistory();                        // item 18: the time axis (a click: go to a date; a double click: the range's window)
  initDrawingEngine();                  // item 37: every drawing's presses (before the alert lines' drag: theirs come after)
  initDrawingUI();                      // item 37: the drawing toolbar, the Drawings tab (order 95), the menu entries, the keys
  initDrawRail();                       // item 37 part 2: the rail's groups and fly-outs, the magnet, stay in drawing mode (Settings > Chart)
  initRisk();                           // item 35: the position calculator, the Long / Short position tool (before the alert lines' drag)
  initAlerts();                         // item 30: the Alerts tab (order 60), Settings > Alerts, alert lines, the evaluating tab
  initCalendar();                       // item 33: the Calendar tab (order 70)
  initNotes();                          // item 34: the Notes tab (order 80), the Text note tool, the rows' page icons, the chart's bubbles
  initMacro();                          // item 25: the Macro tab (order 90)
  initStream();                         // item 26: the Coinbase stream for a crypto chart (Settings > Data row; opened once its bars are shown)
  initWatchlists();                     // item 32: the list picker, a row's menu, the first-run sections
  initWatchTable();                     // item 32: the table / heatmap view (the bottom drawer)
  presentSidebar();                     // item 25 fix round 1: docked, overlay or the phone's view, before the saved tab is shown (a tab asks for its data when it is)
  initSidebar();
  initCommands();                       // item 40: every shortcut and what the palette lists (the sidebar's tabs and the settings exist)
  initPanes();
  // item 46: the layout for this window (tablet overlay, compact top bar and its More panel, the
  // phone's tab bar and views), followed on every breakpoint crossing
  initLayout();
  // item 39 part 2: the saved layout's other cells (each wired as above, loaded after the active chart's load below),
  // its active cell, the layout menu, its commands and palette entries
  initCells({ handlers: pageChartHandlers });
  initTopbarFit();                      // final audit A5: the top bar gives way a step more when a symbol's texts are longer than its breakpoints foresaw
  renderTzBtn(); renderClock();         // item 43: the saved display time zone
  renderIntervalButtons();
  renderRangeButtons();
  renderTypeBtn();
  applyScaleMode(activeChart());        // log / % buttons (the chart takes the mode when it is built)
  renderWatchRows();
  loadChart();
  refreshWatchlist();
  startFeed();                          // item 7: pill, stale banner, backoff scheduler, wake/visibility catch-up
  registerOfflineWorker();              // item 53: sw.js shows offline.html while the server is down
  initWelcome();                        // item 52: Settings > About's "Show the welcome again", and the welcome when it is due
  initStop();                           // final audit STOP: Settings > About's "Stop ChartDesk", its command, the other windows' word
}

if(canRunApp(location.protocol)){
  // item 53, before anything awaits: the browser may offer the install prompt early, and ?app=1
  // (the launcher's app window) is taken out of the address before anything else reads it
  captureInstallPrompt();
  initAppMode();
  boot();
}
