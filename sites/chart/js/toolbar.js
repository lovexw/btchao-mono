/* ---------------- top-bar and range-bar controls, menus, theme ---------------- */
import { $, toast } from "./dom.js";
import { state, persist, persistView, setIndicatorOn, INTERVALS, IV_MAIN, IV_DEFAULT_RANGE, RANGES, DAILY_INTERVALS, isIntraday, viewOnScreen } from "./state.js";
import { EXT_DAILY_TIP, EXT_DAILY_TOAST, EXT_OFF_TIP, EXT_ON_TIP } from "./extended.js";
import { IND_DEFS, drawnType } from "./chart.js";
import { instancesOf, isKind, fredWhy, allTemplates, templateOf, saveTemplate, removeTemplate, normTemplates, toggleFav,
         BUILT_IN_TEMPLATES, TOGGLE_IDS, LEGACY, instName, kindOf } from "./indicator-model.js";   // item 36
import { addInstance, removeInstance, applyTemplate } from "./state.js";
import { startAnchoring } from "./avwap-tool.js";                                                           // item 36 part 2
import { activeChart, forEachChart, spreadTo } from "./chart-instance.js";   // item 39: the toolbar acts on the active chart
import { isFred } from "./userdata.js";                 // item 25
import { fredRange, FRED_INTERVAL_WHY, FRED_TYPE_TIP, FRED_TR_WHY, FRED_OFF } from "./fred-model.js";
import { applyMacroTheme, macroPrefsChanged } from "./macro.js";
import { streamPrefsChanged } from "./stream.js";       // item 26
import { drawPrefsChanged } from "./draw-rail.js";      // item 37
import { compareFollow, comparePrefsChanged } from "./compare.js";   // item 20
import { TZ_MODES, TZ_DATE_NOTE, normTz, zoneFor, browserZone, clockText, convertsBars } from "./timezone.js";
import { sourceNow } from "./clock.js";                    // final audit A3: the status bar's clock
import { refreshQuoteTimes, renderQuote } from "./quote.js";
import { setGrouping } from "./format.js";
import { normPrefs, changedPrefs } from "./prefs.js";
import { pollingChanged } from "./feed.js";
import { renderLegend } from "./legend.js";
import { loadChart, viewShown, noteRangeShown } from "./loader.js";
import { canShow, rangeInterval as ivForRange, shownWindow, keepableWindow } from "./history-model.js";   // item 18
import { showRange } from "./history.js";
import { dateStr } from "./time.js";
import { announceSoon } from "./announce.js";
import { redrawDrawings } from "./drawings.js";
import { repaintWatchRows, setDensity, setChangeStyle, watchView, watchSections, setWatchColumn, setFlagFilter, toggleSection,
         newSection } from "./watchlist.js";
import { FOURTH, FLAGS } from "./watchlists-model.js";   // item 32
import { renderKeyStats } from "./keystats.js";
import { performancePrefsChanged, applyPerformanceTheme, performanceTick } from "./performance.js";   // item 14
import { financialsPrefsChanged, financialsTick } from "./financials.js";                               // item 15
import { newsPrefsChanged, newsMarkersChanged } from "./news.js";                                         // item 21
import { levelsChanged } from "./insights.js";                                                            // item 23
import { optionsPrefsChanged } from "./options.js";                                                       // item 24
import { LEVEL_TIPS } from "./insights-model.js";                                                         // item 23
import { stripPrefsChanged, renderStrip } from "./market-strip.js";                                       // item 22
import { marketsPrefsChanged } from "./markets.js";                                                       // item 22
import { portfolioPrefsChanged, applyPortfolioTheme } from "./portfolio.js";                              // item 28
import { alertsPrefsChanged } from "./alerts.js";                                                         // item 30
import { calendarPrefsChanged } from "./calendar.js";                                                     // item 33
import { notesPrefsChanged } from "./notes.js";                                                           // item 34
import { sizingPrefsChanged } from "./sizing.js";                                                          // item 35
import { riskPrefsChanged } from "./risk.js";                                                              // item 35
import { DENSITIES, CHANGE_STYLES, normDensity, normChangeStyle } from "./watch-model.js";
import { TR_INTRADAY_TIP, TR_INTRADAY_TOAST } from "./total-return.js";
import { THEMES, SCHEMES, normTheme, normScheme } from "./theme.js";
import { menuMove, menuTypeahead, isTypeaheadKey } from "./menu-nav.js";
import { setTip } from "./tooltip.js";
import { MENU_TIPS } from "./events.js";             // item 16: the marker toggles' tooltips
import { MEDIA } from "./responsive.js";
import { TYPES, typeById } from "./chart-types.js";     // item 38
import { scalePrefsChanged } from "./scale.js";         // item 38
import { shortcutPrefsChanged } from "./shortcuts.js";  // item 40

/** Item 46: the compact top bar is on (below 900 px, a finger below 1,240 px: the interval is a
    dropdown) / the ranges are a dropdown (a phone, or a finger below 900 px). Read from the same
    media queries as app.css (responsive.js layoutMode). */
const matches = q => { try{ return typeof matchMedia === "function" && matchMedia(q).matches === true; }catch{ return false; } };
export const compactBar = () => matches(MEDIA.compact) || (matches(MEDIA.coarse) && matches(MEDIA.touchCompact));
// item 18: twelve ranges (2Y, 3Y, Max) fit the status bar from 1,024 px with a mouse, from 1,240 px with a finger's 40 px
// targets (responsive.js rangeMenu)
export const rangeDropdown = () => matches(MEDIA.phone) || matches(MEDIA.rangeMenu) || (matches(MEDIA.coarse) && matches(MEDIA.touchCompact));

/* Item 39: the chart the toolbar acts on (the active one) and its model (the page's state before main.js made the
   page chart). The theme, the time zone and the look (Settings) apply to every chart on the page. */
const chart = () => activeChart();
const cm = () => chart()?.model ?? state;
/** The active chart's legend at its last bar. */
const legendNow = () => { const c = chart(); if(c) renderLegend(c, c.model.candles[c.model.candles.length - 1]); };
/** The active chart's overlay, once the library has re-scaled (two frames). */
const redrawSoon = () => requestAnimationFrame(() => requestAnimationFrame(() => { const c = chart(); if(c) redrawDrawings(c); }));
/** Every chart's overlay, once the library has re-scaled (two frames). */
const redrawAllSoon = () => requestAnimationFrame(() => requestAnimationFrame(() => forEachChart(c => redrawDrawings(c))));

/* ---------------- item 17: the TR toggle beside log and % ---------------- */
/** Paint the TR button for the interval chosen: on/off from cm().totalReturn on D/W/M; on an
    intraday interval it reads as unavailable (aria-disabled, not `disabled`, so the tooltip still
    shows and a tap on a phone can explain it with a toast) and the saved choice is kept for the
    next D/W/M view. Called by the interval and range buttons, which every view change repaints. */
export function renderTrBtn(){
  const b = $("#trBtn"); if(!b) return;
  const intraday = isIntraday(cm()), fred = isFred(cm().symbol), dis = intraday || fred, on = !!cm().totalReturn && !dis;
  b.classList.toggle("on", on);
  b.classList.toggle("dis", dis);
  b.setAttribute("aria-disabled", dis ? "true" : "false");
  b.setAttribute("aria-pressed", on ? "true" : "false");
  setTip(b, fred ? FRED_TR_WHY : intraday ? TR_INTRADAY_TIP
          : on ? "Total return on: prices include reinvested dividends (click for prices as traded)"
               : "Total return: show prices with dividends reinvested (D, W, M)");
}
/* ---------------- item 19: the EXT toggle (extended hours) beside TR ---------------- */
/** Paint the EXT button for the interval chosen: on/off from cm().prepost on intraday intervals;
    on D/W/M it reads as unavailable (aria-disabled, like TR on intraday) and the saved choice is
    kept for the next intraday view. Called with the interval and range buttons. */
export function renderExtBtn(){
  const b = $("#extBtn"); if(!b) return;
  const daily = !isIntraday(cm()), on = !!cm().prepost && !daily;
  b.classList.toggle("on", on);
  b.classList.toggle("dis", daily);
  b.setAttribute("aria-disabled", daily ? "true" : "false");
  b.setAttribute("aria-pressed", on ? "true" : "false");
  setTip(b, daily ? EXT_DAILY_TIP : on ? EXT_ON_TIP : EXT_OFF_TIP);
}
/** The EXT button was pressed: on an intraday interval the toggle flips, is saved, and the view
    loads again with or without the extended-hours bars (a view seen before is painted from the
    memory cache at once, item 50: the key carries the flag); on D/W/M it only explains itself.
    Fix round 1: the zoom and pan are kept, as TR, log and % keep them: the window on screen is
    carried by time onto the new bars (loader.js opts.carry, extended.js extToggleRange); a view
    that showed every bar shows every new bar. */
export function toggleExtended(){
  if(!isIntraday(cm())) return toast(EXT_DAILY_TOAST);
  setExtended(!cm().prepost);
}
/** Item 47: extended hours on or off (the EXT button, or Settings > Data, where it can also be
    chosen on D/W/M for the next intraday view): saved, the button repainted, and an intraday view
    on screen loaded again with the zoom kept (toggleExtended's path). */
export function setExtended(on){
  const v = !!on;
  if(v === !!cm().prepost) return;
  cm().prepost = v;
  renderExtBtn();
  if(isIntraday(cm())) loadChart(false, { carry: true });
  // item 45: saved after the load started: a cached paint is on screen now and saved; a network
  // load is saved by the loader once its bars are on screen (until then the saved view is the one
  // shown, userdata.js savedView), and a failed one puts the toggle back
  persist("view");
}
/** Item 47: total return on or off (the TR button, or Settings > Data, where it can also be
    chosen on an intraday interval for the next D/W/M view): saved, the button repainted, and
    daily or longer bars on screen shown in the new mode (no fetch, range kept). */
export function setTotalReturn(on){
  const v = !!on;
  if(v === !!cm().totalReturn) return;
  cm().totalReturn = v; persist("view"); renderTrBtn();
  if(!isIntraday(cm())) showTotalReturn();
}
/** The TR button was pressed (main.js; the palette's "Total return" clicks it): on D/W/M of a Yahoo symbol the
    active chart's total return flips (setTotalReturn's path, as Settings > Data); on an intraday interval or a
    FRED series it only explains itself. Item 39 fix round 1: all of it read from the active chart's model, as
    toggleExtended does. */
export function toggleTotalReturn(){
  if(isFred(cm().symbol)) return toast(FRED_TR_WHY);      // item 25
  if(isIntraday(cm())) return toast(TR_INTRADAY_TOAST);
  setTotalReturn(!cm().totalReturn);
}
/** Item 39 fix round 1: the active chart's model (Settings > Data's EXT and TR rows read their value from it). */
export const activeChartModel = () => cm();

/* ---------------- item 47: the settings of prefs.js (watermark, grid, candles, number format,
   start view, right offset, crosshair, scale margins, polling) ---------------- */
/** Set one of them (normalised: a new default interval brings a range it can open with), save it
    (settings.<key>) and apply it now. Returns true when something changed. */
export function setPref(key, value){ return setPrefs({ [key]: value }); }
/** Several of them at once (one save), e.g. a default interval with its default range. */
export function setPrefs(patch){
  const prev = normPrefs(state.prefs), next = normPrefs({ ...prev, ...patch });
  const changed = changedPrefs(prev, next);
  if(!changed.length) return false;
  state.prefs = next;
  persist("prefs");
  applyPrefs(changed);
  return true;
}
const LOOK_KEYS = ["watermark", "grid", "candleWicks", "candleBorders", "rightOffset", "crosshair", "scaleTop", "scaleBottom", "candleBasis", "candleVolume"];   // item 38: the last two
/** Apply the prefs keys that changed (a choice here, or another tab's: main.js applyRemote): the
    chart's look in place, the number format everywhere a price is written, the polling cadence.
    The start view (openWith, defaultInterval, defaultRange) applies at the next start. */
export function applyPrefs(changed){
  if(changed.some(k => LOOK_KEYS.includes(k))){
    forEachChart(c => c.view.applyLook());
    // a new right offset or scale margin moves every coordinate: the trend lines follow once drawn
    redrawAllSoon();
  }
  if(changed.includes("thousands")) applyNumberFormat();
  if(changed.includes("polling")) pollingChanged();
  performancePrefsChanged(changed);          // item 14: benchmark, risk-free source, risk window
  financialsPrefsChanged(changed);           // item 15: Quarterly / Annual
  comparePrefsChanged(changed);              // item 20: the benchmark of the relative-strength pane
  newsPrefsChanged(changed);                 // item 21: the News tab's view and thumbnails, the polling cadence
  stripPrefsChanged(changed);                // item 22: the market strip shown or hidden, its symbols
  marketsPrefsChanged(changed);              // item 22: the Markets tab's list, the polling cadence
  portfolioPrefsChanged(changed);            // item 28: the eye, positions on the chart, the tab's view choices
  alertsPrefsChanged(changed);               // item 30: polling (the hidden page's check), notifications, the flash
  calendarPrefsChanged(changed);             // item 33: the Calendar tab's filter chips
  notesPrefsChanged(changed);                // item 34: the Notes tab's view, the number format
  sizingPrefsChanged(changed);               // item 35: the account size and risk (the position drawings follow)
  riskPrefsChanged(changed);                 // item 35: an open position calculator
  scalePrefsChanged(changed);                // item 38: the bar countdown, the optional price lines
  shortcutPrefsChanged(changed);             // item 40: single-letter shortcuts
  optionsPrefsChanged(changed);              // item 24: the implied move's band on the chart
  macroPrefsChanged(changed);                // item 25: the Macro tab's range
  streamPrefsChanged(changed);               // item 26: the Coinbase stream on / off, manual polling
  drawPrefsChanged(changed);                 // item 37: the drawing magnet, stay in drawing mode
}
/** Item 47: prices with or without thousands separators (settings.thousands): the quote block,
    the extended-hours line, the watchlist rows, the legend, the key-stats strip and the Details
    tab (item 12 fix round 1) are written again. */
export function applyNumberFormat(){
  if(!setGrouping(normPrefs(state.prefs).thousands)) return;
  renderQuote(); refreshQuoteTimes(); repaintWatchRows();
  forEachChart(c => { if(c.model.candles.length) renderLegend(c, c.model.candles[c.model.candles.length - 1]); });
  renderKeyStats();
  performanceTick();                         // item 14: its percentages group their digits too
  financialsTick();                          // item 15: its full figures and prices too
  renderStrip();                             // item 22: the market strip's prices (the Markets tab follows applyPrefs)
}

/** Put the bars on screen in the mode cm().totalReturn asks for (no fetch, range kept), then the
    legend (its label and values) and the trend lines once the price scale has re-fitted. */
export function showTotalReturn(){
  if(!chart()?.view.applyTotalReturn()) return;
  legendNow();
  redrawSoon();
}

/** Item 25: "" = interval `iv` can be chosen for the symbol, else why not. */
export const intervalWhy = iv => isFred(cm().symbol) && !DAILY_INTERVALS.includes(iv) ? FRED_INTERVAL_WHY : "";
/** A button of the bar that cannot be chosen for this symbol: shown, focusable, its tooltip says why. */
function dimmed(b, why){
  b.classList.toggle("dis", !!why);
  if(why){ b.setAttribute("aria-disabled", "true"); setTip(b, why); }
}
const todayNow = () => dateStr(Date.now() / 1000);
/** Bar size `iv` chosen (an interval button or the overflow menu): saved, loaded. Item 18: the interval sets the bar
    size only. The dates in view stay in view where the new bars have them (history-model.js keepableWindow: no
    longer than the longest range the interval shows, at least MIN_BARS of its bars; an intraday interval's start is
    its data's limit); else the range's window, the range kept when the interval can show it, else the interval's
    own default range (1Y on 5m: 5D). */
export function chooseInterval(iv, inst = null){
  const c = inst || chart(), m = c?.model ?? state;
  // item 25: a FRED series has no intraday bars (the active chart's says why; a synced cell's keeps its interval)
  if(isFred(m.symbol) && !DAILY_INTERVALS.includes(iv)){ if(!inst) toast(FRED_INTERVAL_WHY, 4000, { id: "fred" }); return; }
  // item 39 part 2: with the layout's interval sync on, the active chart's choice is every cell's (each keeps its dates)
  // (final audit A4: spreadTo tells js/cells.js first: this choice supersedes the last one's failures)
  const linked = inst ? [] : spreadTo("interval", c);
  if(iv !== m.interval){
    const shown = c ? viewShown(c) : null, today = todayNow();
    const win = shown && shown.symbol === m.symbol
      ? keepableWindow(shownWindow(m.candles, c.view.visibleLogicalRange(), shown.interval), iv, Date.now() / 1000, today) : null;
    m.interval = iv;
    if(!canShow(iv, m.range, today)) m.range = IV_DEFAULT_RANGE[iv];
    if(!c || c === chart()){ renderIntervalButtons(); renderRangeButtons(); }
    loadChart(true, { keep: win, chart: c || undefined });
    persistView();                       // item 45: after the load started (as toggleExtended)
  }
  for(const o of linked) chooseInterval(iv, o);
}
export const IV_WORDS = { "1m": "1 minute", "5m": "5 minutes", "15m": "15 minutes", "30m": "30 minutes", "60m": "1 hour",
                   "1d": "1 day", "1wk": "1 week", "1mo": "1 month" };
/** Item 43: the interval segmented control: the usual intervals as buttons (state.js IV_MAIN),
    the rest behind the "…" overflow menu (#ivMore), whose button shows the chosen interval in
    its place when it is one of those (highlighted like a button). */
export function renderIntervalButtons(){
  renderTrBtn(); renderExtBtn();
  const w = $("#ivWrap");
  // item 46: the buttons are made again; keyboard focus on one stays on its new twin
  const had = w.contains?.(document.activeElement) ? document.activeElement.textContent : null;
  w.innerHTML="";
  for(const [label, iv] of INTERVALS){
    if(!IV_MAIN.includes(iv)) continue;
    const b = document.createElement("button"); b.type = "button";
    const on = cm().interval === iv;
    b.className = "iv-btn" + (on ? " on" : ""); b.textContent = label;
    b.setAttribute("aria-pressed", on ? "true" : "false");
    b.dataset.cmd = "interval." + iv;                        // item 40: its code, in the tooltip ("5 then Enter")
    setTip(b, `${IV_WORDS[iv] || label} bars`);
    dimmed(b, intervalWhy(iv));                               // item 25
    b.addEventListener("click", () => chooseInterval(iv));
    w.appendChild(b);
    if(had === label) b.focus();
  }
  const more = $("#ivMore");
  if(more){
    // item 46: on the compact top bar (below 900 px) the button is the interval dropdown itself
    // (every interval in its menu), showing the interval chosen
    const compact = compactBar();
    const cur = INTERVALS.find(x => x[1] === cm().interval && (compact || !IV_MAIN.includes(x[1])));
    more.classList.toggle("on", !!cur && !compact);
    const txt = $("#ivMoreTxt"); if(txt) txt.textContent = cur ? cur[0] : "…";
    const tip = compact ? `Interval: ${cur ? (IV_WORDS[cur[1]] || cur[0]) + " bars" : "choose"}`
              : cur ? `${IV_WORDS[cur[1]] || cur[0]} bars: more intervals` : "More intervals";
    more.setAttribute("aria-label", tip); setTip(more, tip);
  }
}
export function renderRangeButtons(){
  renderTrBtn(); renderExtBtn();
  const w = $("#rgWrap");
  const had = w.contains?.(document.activeElement) ? document.activeElement.textContent : null;   // item 46 (as above)
  w.innerHTML="";
  for(const [label, range, own] of RANGES){
    const b = document.createElement("button"); b.type = "button";
    const iv = rangeInterval(range, own), on = isRange(range, own);
    b.className = "rg-btn" + (on ? " on" : ""); b.textContent = label;
    b.setAttribute("aria-pressed", on ? "true" : "false");
    // item 18: the window in view at the bars on screen, or the bar size it switches to when they cannot show it
    setTip(b, iv === cm().interval ? `Show ${RANGE_WORDS[range] || label}` : `${RANGE_WORDS[range] || label} of ${IV_WORDS[iv] || iv} bars`);
    dimmed(b, intervalWhy(iv));                               // item 25
    b.addEventListener("click", () => chooseRange(range, iv));
    w.appendChild(b);
    if(had === label) b.focus();
  }
  // item 46: the same choices as a dropdown where the buttons do not fit (a phone; a finger below
  // 900 px, with 40 px targets): it names the range on screen
  const more = $("#rgMore");
  if(more){
    const cur = RANGES.find(([, r, iv]) => isRange(r, iv));
    const txt = $("#rgMoreTxt"); if(txt && txt.textContent !== (cur ? cur[0] : "Range")) txt.textContent = cur ? cur[0] : "Range";
    const tip = `Range: ${cur ? RANGE_WORDS[cur[1]] || cur[0] : "choose"}`;
    more.setAttribute("aria-label", tip); setTip(more, tip);
  }
}
export const RANGE_WORDS = { "1d": "1 day", "5d": "5 days", "1mo": "1 month", "3mo": "3 months", "6mo": "6 months", ytd: "year to date",
                      "1y": "1 year", "2y": "2 years", "3y": "3 years", "5y": "5 years", "10y": "10 years", max: "all the history" };
/** The bar size a range button shows. Item 18: the interval on screen when it can show the range (the range is the
    window in view), else the range's own (history-model.js rangeInterval); item 25: a FRED series keeps D / W / M
    (its intraday ranges are a month of daily bars). */
const rangeInterval = (range, iv, m = cm()) => isFred(m.symbol)
  ? (DAILY_INTERVALS.includes(m.interval) && range !== "1d" && range !== "5d" ? m.interval : fredRange(range, iv)?.interval ?? iv)
  : ivForRange(range, m.interval, todayNow());
/** Is `range` the window chosen (item 18: whatever the interval)? */
export const isRange = range => cm().range === range;
/** A range button (or the range dropdown) chose `range`: shown, saved. Item 18: on the bars on screen when their
    interval can show it (its window placed, older bars asked first where needed: history.js showRange; no reload),
    else at the range's own interval (loaded). `ivFor` (final audit A4 fix round 1): a synced cell's interval, the
    active chart's for that range. */
export function chooseRange(range, own, inst = null, ivFor = null){
  const c = inst || chart(), m = c?.model ?? state, act = !c || c === chart();
  // item 39 part 2: with the layout's interval sync on, a range chosen for the active chart is every cell's (the range is
  // a view choice, as the interval: each cell shows it at the bars it chooses for it). Final audit A4 fix round 1: at
  // the active chart's interval for it (the one every cell shows, the interval being synced; a cell left on another
  // interval by a synced interval it could not take chose its own, kept it, and the spread took its note away)
  const iv = ivFor && !isFred(m.symbol) ? ivFor : rangeInterval(range, own, m);
  const why = isFred(m.symbol) && !DAILY_INTERVALS.includes(iv) ? FRED_INTERVAL_WHY : "";
  if(why){ if(!inst) toast(why, 4000, { id: "fred" }); return; }
  const linked = inst ? [] : spreadTo("interval", c);      // (final audit A4: as chooseInterval's)
  const shown = c ? viewShown(c) : null;
  if(iv === m.interval && shown && shown.symbol === m.symbol && shown.interval === iv){
    m.range = range;
    noteRangeShown(c, range);
    if(act) renderRangeButtons();
    persistView();
    showRange(c, range).then(ok => { if(ok && act) announceSoon("view", `${RANGE_WORDS[range] || range} in view.`, 300); });   // item 46's live region
  } else {
    m.range = range; m.interval = iv;
    if(act){ renderIntervalButtons(); renderRangeButtons(); }
    loadChart(true, { chart: c || undefined }); persistView();   // item 45: saved after the load started
  }
  for(const o of linked) chooseRange(range, own, o, isFred(m.symbol) ? null : iv);
}
/* Item 38: every type of chart-types.js has its icon */
const svgFill = d => `<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor">${d}</svg>`;
const svgLine = (d, w = 1.8) => `<svg width="13" height="13" viewBox="0 0 24 24" stroke="currentColor" stroke-width="${w}" fill="none">${d}</svg>`;
const TYPE_ICONS = {
  candles: svgFill('<rect x="4" y="8" width="4" height="9" rx="1"/><rect x="5.5" y="5" width="1" height="15"/><rect x="14" y="4" width="4" height="8" rx="1"/><rect x="15.5" y="2" width="1" height="14"/>'),
  hollow: svgLine('<rect x="4" y="8" width="5" height="9" rx="1"/><path d="M6.5 4v4M6.5 17v4"/><rect x="15" y="5" width="5" height="9" rx="1"/><path d="M17.5 2v3M17.5 14v4"/>'),
  ha: svgFill('<rect x="2" y="12" width="4" height="8" rx="1"/><rect x="3.5" y="11" width="1" height="11"/><rect x="8" y="9" width="4" height="8" rx="1"/><rect x="9.5" y="7" width="1" height="11"/><rect x="14" y="6" width="4" height="8" rx="1"/><rect x="15.5" y="3" width="1" height="11"/><rect x="20" y="3" width="3" height="8" rx="1"/>'),
  bars: svgLine('<path d="M6 4v14M3 8h3m0 6h3M16 6v14m-3-4h3m0-6h3"/>'),
  hlc: svgLine('<path d="M6 4v14m0-4h4M16 6v14m0-10h4"/>'),
  line: svgLine('<path d="M3 16l5-6 4 3 6-8"/>', 2),
  markers: svgLine('<path d="M3 17l5-6 5 3 7-8"/><circle cx="3.5" cy="16.5" r="1.8" fill="currentColor"/><circle cx="8" cy="11" r="1.8" fill="currentColor"/><circle cx="13" cy="14" r="1.8" fill="currentColor"/><circle cx="20" cy="6" r="1.8" fill="currentColor"/>', 1.4),
  step: svgLine('<path d="M2 18h5v-6h5v-4h5V4h5"/>', 2),
  area: '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" opacity=".85"><path d="M3 18l5-7 4 3 7-9v13H3z"/></svg>',
  baseline: svgLine('<path d="M3 12h18M5 12l3-5 4 4 3-6M6 12l3 5 4-3 5 4" opacity=".7"/>'),
  columns: svgFill('<rect x="3" y="13" width="3.5" height="8"/><rect x="8" y="8" width="3.5" height="13"/><rect x="13" y="11" width="3.5" height="10"/><rect x="18" y="4" width="3.5" height="17"/>'),
};
/** Item 20: a ratio on screen has closes only: its candles / bars are drawn (and named) as a line. */
const RATIO_TYPE_TIP = "A ratio has closes only: candles and bars are drawn as a line";
let typeShown = null;
export function renderTypeBtn(){
  const t = drawnType(cm().type, viewOnScreen(cm()).symbol), ratioLine = t !== cm().type;
  const tip = isFred(viewOnScreen(cm()).symbol) ? FRED_TYPE_TIP : RATIO_TYPE_TIP;       // item 25
  const key = t + (ratioLine ? "|" + tip : "");
  if(key === typeShown) return;                     // item 20: written only when it changes (every load calls it)
  typeShown = key;
  $("#typeIco").innerHTML = TYPE_ICONS[t]; $("#typeTxt").textContent = typeById(t).short;
  const b = $("#typeBtn"); if(b) setTip(b, ratioLine ? `Chart type: ${tip}` : "Chart type");
}
/** A menu item button: role, -1 tab index (the menu's arrow keys move between items), a label
    span (type-ahead reads it) and a tick hidden from screen readers (aria-checked says it). */
export function menuItem(role, label, { checked = null, lead = "" } = {}){
  const b = document.createElement("button");
  b.type = "button"; b.className = "mi"; b.tabIndex = -1;
  b.setAttribute("role", role);
  if(checked != null) b.setAttribute("aria-checked", checked ? "true" : "false");
  b.innerHTML = `${lead}<span class="lbl"></span><span class="tick" aria-hidden="true">✓</span>`;
  b.querySelector(".lbl").textContent = label;
  return b;
}
/** A heading and a role="group" labelled by it, the items going into the group (item 46: the
    heading inside the group, so the menu owns only groups and items). */
export function menuGroup(menu, id, title){
  const g = document.createElement("div"); g.setAttribute("role", "group"); g.setAttribute("aria-labelledby", id);
  const h = document.createElement("div"); h.className = "mh"; h.id = id; h.textContent = title;
  g.append(h); menu.append(g);
  return g;
}
export function buildTypeMenu(){
  const m = $("#typeMenu"); m.innerHTML = "";
  for(const { id: k, name } of TYPES){
    // item 46: a radio menu item (aria-checked), the icon hidden from screen readers
    const b = menuItem("menuitemradio", name, { checked: cm().type === k, lead: `<span class="mi-ic" aria-hidden="true">${TYPE_ICONS[k]}</span>` });
    if(cm().type === k) b.classList.add("on");
    if(drawnType(k, viewOnScreen(cm()).symbol) !== k) setTip(b, isFred(viewOnScreen(cm()).symbol) ? FRED_TYPE_TIP : RATIO_TYPE_TIP);     // items 20, 25
    // item 48: swap the main series from the bars on screen (no fetch, zoom and scroll kept)
    b.addEventListener("click", ()=>{ closeMenus(); $("#typeBtn")?.focus(); chooseType(k); });
    m.appendChild(b);
  }
}
/** Chart type `k` chosen (the menu; item 40: the palette): shown from the bars on screen, saved. */
export function chooseType(k){
  cm().type = k; persistView(); renderTypeBtn();
  // trend lines follow once the library has re-scaled the price axis for the new type
  const c = chart(); if(c) c.view.setType(c.model.type);
  redrawSoon();
}
/** Item 25: "" = indicator `key` can be drawn for the symbol on screen, else why not (a FRED series has no volume,
    no OHLC, no events). Its switch is kept for the next symbol. Item 36: `key` may be an indicator kind ("vwap"). */
export const indicatorWhy = key => isFred(viewOnScreen(cm()).symbol) ? FRED_OFF[key] || (isKind(key) ? fredWhy(key, FRED_OFF) : "") : "";
/** Item 36: the fixed toggles (volume, the event markers, relative strength, the levels) for the Indicators dialog's
    "Chart extras": [{key, name, tip}] in IND_DEFS order. */
export const toggleDefs = () => IND_DEFS.filter(d => TOGGLE_IDS.includes(d.key))
  .map(d => ({ key: d.key, name: d.name, tip: MENU_TIPS[d.key] || LEVEL_TIPS[d.key] || "" }));
/** Indicator `key` on or off (the menu; item 40: the palette), drawn and saved. Returns what it is now.
    Item 36: a toggle's key, an instance id (off: the instance is taken off the chart) or an old toggle id ("sma20":
    that instance on or off). */
export function toggleIndicator(key){
  const d = IND_DEFS.find(x => x.key === key), inst = instancesOf(cm()).some(x => x.id === key);
  if(!d && !inst) return false;
  const isOn = () => TOGGLE_IDS.includes(key) ? !!cm().ind[key] : instancesOf(cm()).some(x => x.id === key);
  const why = indicatorWhy(LEGACY[key]?.kind || key);
  if(why && !isOn()){ toast(why, 4000, { id: "fred" }); return false; }
  if(why && TOGGLE_IDS.includes(key)){ toast(why, 4000, { id: "fred" }); return isOn(); }
  // item 43 fix round 1: setIndicatorOn, as the legend's ✕ (off also forgets the legend eye)
  setIndicatorOn(key, !isOn(), cm()); persistView();
  chart()?.view.syncIndicators();
  if(key === "rs" && chart()) compareFollow(chart());   // item 20: the RS pane's benchmark bars (asked when missing)
  if(key === "news") newsMarkersChanged();       // item 21: the N markers' headlines (asked when missing)
  if(d && d.kind === "levels") levelsChanged();  // item 23: Auto levels / Analyst targets (insights asked when missing)
  legendNow();
  return isOn();
}
/* ---- item 36: the instances of the active chart (the Indicators dialog, the palette, the templates menu) ---- */
/** A new instance of `kind` on the active chart (its default parameters; `over` its own), drawn and saved; the
    instance, or null (no such kind, or not for this symbol: a toast says why). */
export function addIndicator(kind, over = {}){
  const why = indicatorWhy(kind);
  if(why){ toast(why, 4000, { id: "fred" }); return null; }
  // item 36 part 2: an anchored VWAP is anchored first: the next click on a bar adds it there (js/avwap-tool.js)
  if(kindOf(kind)?.anchored && !Number.isFinite(over?.params?.t)){ startAnchoring(chart()); return null; }
  const n = addInstance(cm(), kind, over);
  if(!n) return null;
  persistView();
  chart()?.view.syncIndicators();
  legendNow();
  return n;
}
/** Instance `id` of the active chart taken off it (the dialog's ✕). */
export function removeIndicatorById(id){
  if(!removeInstance(cm(), id)) return false;
  persistView();
  chart()?.view.syncIndicators();
  legendNow();
  return true;
}
/** Template `id` (a shipped one or the user's) applied to the active chart: its instances replace the chart's, the
    volume toggle takes its choice. -> the template, or null. */
export function applyIndicatorTemplate(id){
  const t = allTemplates(state.indTemplates).find(x => x.id === id);
  if(!t) return null;
  applyTemplate(cm(), t);
  persistView();
  chart()?.view.syncIndicators();
  legendNow();
  return t;
}
/** The active chart's indicators (and its volume toggle) saved as template `name` (one of that name is replaced). ->
    {ok, replaced, template, why}. */
export function saveIndicatorTemplate(name){
  const t = templateOf(name, instancesOf(cm()), !!cm().ind.vol);
  if(!t) return { ok: false, why: "Give the template a name" };
  if(BUILT_IN_TEMPLATES.some(b => b.name.toLowerCase() === t.name.toLowerCase())) return { ok: false, why: `"${t.name}" is a template that comes with ChartDesk: choose another name` };
  const replaced = normTemplates(state.indTemplates).some(x => x.name.toLowerCase() === t.name.toLowerCase());
  state.indTemplates = saveTemplate(state.indTemplates, t);
  persist("indLib");
  return { ok: true, replaced, template: state.indTemplates.find(x => x.name.toLowerCase() === t.name.toLowerCase()) };
}
export function deleteIndicatorTemplate(id){
  const before = normTemplates(state.indTemplates).length;
  state.indTemplates = removeTemplate(state.indTemplates, id);
  if(state.indTemplates.length === before) return false;
  persist("indLib");
  return true;
}
/** Kind `kind` pinned to the Indicators dialog's Favourites, or unpinned; -> pinned now. */
export function toggleFavourite(kind){
  state.indFavs = toggleFav(state.indFavs, kind);
  persist("indLib");
  return state.indFavs.includes(kind);
}
let openMenu = null;
export const isMenuOpen = () => !!openMenu;
export function toggleMenu(id, anchor){
  const m = $(id);
  if(openMenu === m){ closeMenus(); return; }
  closeMenus(); openMenu = m;
  const r = anchor.getBoundingClientRect();
  m.style.left = Math.max(4, Math.min(r.left, innerWidth - 230)) + "px";
  m.style.top = (r.bottom + 6) + "px";
  m.classList.add("open");
  // item 46: the button says its menu is open (aria-expanded; closeMenus resets every one)
  if(anchor.getAttribute && anchor.getAttribute("aria-haspopup") === "menu") anchor.setAttribute("aria-expanded", "true");
  // item 43: a menu that would run off the bottom (the status bar's) opens upward instead
  const h = m.offsetHeight, H = globalThis.innerHeight;
  if(h > 0 && H > 0 && r.bottom + 6 + h > H - 4) m.style.top = Math.max(4, r.top - 6 - h) + "px";
}
export function closeMenus(){
  document.querySelectorAll(".menu").forEach(x=>x.classList.remove("open")); openMenu=null;
  tplNaming = false;                       // item 36: the templates menu opens on its list again
  for(const fn of closeHooks){ try{ fn(); }catch(e){ /* a hook must not stop the others */ } }
  // item 43: every menu button says it is closed (theme, interval overflow, time zone, ...)
  for(const id of MENU_BUTTONS){ const b = $(id); if(b) b.setAttribute("aria-expanded", "false"); }
  // item 37: the drawing toolbar's pickers (made per chart: marked, not listed by id)
  document.querySelectorAll("[data-menubtn]").forEach(b => { if(b.getAttribute("aria-expanded") === "true") b.setAttribute("aria-expanded", "false"); });
}
/** The buttons that open a keyboard-operable menu (their aria-expanded is reset by closeMenus). */
const MENU_BUTTONS = ["#themeBtn", "#ivMore", "#tzBtn", "#wlOptBtn", "#typeBtn", "#tplBtn", "#shotBtn", "#rgMore", "#cmpBtn", "#wlListBtn", "#scaleBtn",
                      "#layoutBtn"];   // item 39 part 2
/** Item 39 part 2: a hook run when the menus close (js/cells.js: the layout menu opens on its list again). */
const closeHooks = new Set();
export function onMenusClosed(fn){ closeHooks.add(fn); return () => closeHooks.delete(fn); }

/* ---------------- item 36: the indicator templates menu (#tplBtn -> #tplMenu) ----------------
   The shipped templates (Trend, Momentum, Clean) and the user's own; choosing one replaces the active chart's
   indicators with its set (and its volume choice). "Save the indicators as a template…" asks a name in the
   menu itself (an input row: Enter saves, Escape leaves it); a user template has a ✕ that deletes it. */
let tplNaming = false;
export function buildTemplateMenu(){
  const m = $("#tplMenu"); if(!m) return;
  m.textContent = "";
  const g = menuGroup(m, "tplShippedH", "Apply a template");
  const list = allTemplates(state.indTemplates);
  for(const t of list){
    const words = t.items.length ? t.items.map(it => instName(it)).join(", ") : "no indicators";
    const b = menuItem("menuitem", t.name);
    setTip(b, `${t.name}: ${words}${t.vol ? ", volume" : ""}. Replaces the chart's indicators`);
    b.dataset.tpl = t.id;
    b.addEventListener("click", () => {
      closeMenus(); $("#tplBtn")?.focus();
      const done = applyIndicatorTemplate(t.id);
      if(done) announceSoon("tpl", `Template ${done.name} applied.`, 50);
    });
    if(!t.builtIn){
      const row = document.createElement("div"); row.className = "mi-row";
      const x = document.createElement("button"); x.type = "button"; x.className = "mi-x"; x.tabIndex = -1;
      x.setAttribute("aria-label", `Delete the template ${t.name}`); setTip(x, `Delete the template ${t.name}`); x.textContent = "✕";
      const del = () => { deleteIndicatorTemplate(t.id); buildTemplateMenu(); toast(`Deleted the template ${t.name}.`, 3000, { id: "tpl" }); itemsOf(m)[0]?.focus(); };
      x.addEventListener("click", e => { e.stopPropagation(); del(); });
      // the keyboard's way to the ✕: Delete on the template's item
      b.addEventListener("keydown", e => { if(e.key === "Delete"){ e.preventDefault(); e.stopPropagation(); del(); } });
      b.setAttribute("aria-description", "Delete removes it");
      row.append(b, x); g.append(row);
    } else g.append(b);
  }
  const g2 = menuGroup(m, "tplSaveH", "Your indicators");
  if(tplNaming){
    const row = document.createElement("div"); row.className = "mi-name";
    const inp = document.createElement("input"); inp.type = "text"; inp.className = "pfo-in tpl-name"; inp.maxLength = 40;
    inp.placeholder = "Template name"; inp.setAttribute("aria-label", "Template name");
    const err = document.createElement("p"); err.className = "pfo-err"; err.hidden = true; err.id = "tplErr";
    inp.addEventListener("keydown", e => {
      e.stopPropagation();
      if(e.key === "Enter"){ e.preventDefault();
        const r = saveIndicatorTemplate(inp.value);
        if(!r.ok){ err.textContent = r.why; err.hidden = false; inp.setAttribute("aria-invalid", "true"); inp.setAttribute("aria-describedby", "tplErr"); return; }
        tplNaming = false; closeMenus(); $("#tplBtn")?.focus();
        toast(`${r.replaced ? "Replaced" : "Saved"} the template ${r.template.name}.`, 3000, { id: "tpl" });
      } else if(e.key === "Escape"){ e.preventDefault(); tplNaming = false; buildTemplateMenu(); itemsOf(m).pop()?.focus(); }
    });
    row.append(inp, err); g2.append(row);
    inp.focus();                                  // the menu is open and on the page: the name is typed at once
  } else {
    const s = menuItem("menuitem", "Save the indicators as a template…");
    s.addEventListener("click", e => { e.stopPropagation(); tplNaming = true; buildTemplateMenu(); });
    g2.append(s);
  }
}

/* ---------------- item 46: the chart type, indicators and chart image menus ----------------
   The menu pattern of the theme menu (item 42) for the other top-bar menus: Enter, Space (the
   button's click) or ArrowDown on the button opens the menu with focus on the checked item (or
   the first); ArrowUp / ArrowDown (wrapping), Home / End, first-letter type-ahead (stopped at the
   menu, so the page's type-to-search never opens over it); Enter / Space chooses (chart type and
   image close the menu and go back to the button; the indicator toggles keep it open); Escape
   closes it onto the button; Tab closes it and moves on from the button. */
const itemsOf = menu => [...menu.querySelectorAll(".mi")].filter(b => b.offsetParent !== null || !("offsetParent" in b));
const miLabel = b => (b.querySelector(".lbl")?.firstChild?.textContent ?? b.textContent ?? "").trim();
/** The keys inside `menu` (opened from `btn`). */
export function menuKeys(menu, btn){
  if(!menu || !btn) return;
  menu.addEventListener("keydown", e => {
    const all = itemsOf(menu), i = all.indexOf(document.activeElement);
    if(e.key === "Escape"){ e.preventDefault(); e.stopPropagation(); closeMenus(); btn.focus(); return; }
    if(e.key === "Tab"){ closeMenus(); btn.focus(); return; }
    if(isTypeaheadKey(e)){
      e.preventDefault(); e.stopPropagation();
      const k = menuTypeahead(all.map(miLabel), i, e.key);
      if(k != null) all[k].focus();
      return;
    }
    const j = menuMove(i, all.length, e.key);
    if(j != null){ e.preventDefault(); all[j].focus(); }
  });
}
/** Open (or close) `menu` from `btn`, building it first; focus on its checked item or the first. */
export function openListMenu(menu, btn, build){
  if(openMenu === menu){ closeMenus(); return; }
  build?.();
  toggleMenu("#" + menu.id, btn);
  const all = itemsOf(menu);
  (all.find(b => b.getAttribute("aria-checked") === "true" && b.getAttribute("role") === "menuitemradio") || all[0])?.focus();
}
/** Wire the chart type, indicators and chart image buttons and their menus (main.js boot). */
export function initChartMenus(){
  const wire = (btnSel, menuSel, build) => {
    const btn = $(btnSel), menu = $(menuSel);
    if(!btn || !menu) return;
    btn.setAttribute("aria-expanded", "false"); btn.setAttribute("aria-controls", menu.id);
    btn.addEventListener("click", () => openListMenu(menu, btn, build));
    btn.addEventListener("keydown", e => { if(e.key === "ArrowDown"){ e.preventDefault(); if(openMenu !== menu) openListMenu(menu, btn, build); } });
    menuKeys(menu, btn);
  };
  wire("#typeBtn", "#typeMenu", buildTypeMenu);
  // item 36: #indBtn opens the Indicators dialog (js/ind-dialog.js wires it); #tplBtn the templates menu
  wire("#tplBtn", "#tplMenu", buildTemplateMenu);
  wire("#shotBtn", "#shotMenu", null);
}
/** Item 46: the range dropdown (#rgMore -> #rgMenu) for a narrow window or a finger. */
export function initRangeMenu(){
  radioMenu({ btn: $("#rgMore"), menu: $("#rgMenu"),
    list: () => RANGES.map(([label, range, iv]) => ({ id: `${range}|${iv}`, label, hint: RANGE_WORDS[range], why: intervalWhy(rangeInterval(range, iv)) })),
    checked: () => { const r = RANGES.find(([, range, iv]) => isRange(range, iv)); return r ? `${r[1]}|${r[2]}` : ""; },
    choose: id => { const [range, iv] = id.split("|"); chooseRange(range, iv); } });
}

/* ---------------- item 43: radio menus (interval overflow, time zone) ----------------
   The theme menu's keyboard model for a single list of choices: Enter / Space / ArrowDown on the
   button opens it on the checked item; ArrowUp / ArrowDown (wrapping), Home / End, first-letter
   type-ahead (never reaching the page's type-to-search); Enter / Space chooses and closes, back on
   the button; Escape closes onto the button; Tab closes and moves on. `list()` -> [{id, label,
   hint?, why? (item 25: cannot be chosen, its tooltip)}], `checked()` -> the id ticked, `choose(id)`. */
function radioMenu({ btn, menu, list, checked, choose }){
  if(!btn || !menu) return;
  const items = () => [...menu.querySelectorAll('[role="menuitemradio"]')];
  const label = b => b.querySelector(".lbl")?.firstChild?.textContent ?? "";
  function build(){
    menu.textContent = "";
    const cur = checked();
    for(const x of list()){
      const b = document.createElement("button");
      b.type = "button"; b.className = "mi"; b.tabIndex = -1;
      b.setAttribute("role", "menuitemradio"); b.dataset.id = x.id;
      b.setAttribute("aria-checked", x.id === cur ? "true" : "false");
      if(x.why){ b.setAttribute("aria-disabled", "true"); setTip(b, x.why); }
      const lbl = document.createElement("span"); lbl.className = "lbl"; lbl.textContent = x.label;
      if(x.hint){ const hn = document.createElement("span"); hn.className = "hint"; hn.textContent = x.hint; lbl.append(hn); }
      const tick = document.createElement("span"); tick.className = "tick"; tick.textContent = "✓"; tick.setAttribute("aria-hidden", "true");
      b.append(lbl, tick);
      b.addEventListener("click", () => { closeMenus(); btn.focus(); choose(x.id); });
      menu.append(b);
    }
  }
  function open(){
    if(openMenu !== menu){ build(); toggleMenu("#" + menu.id, btn); }
    btn.setAttribute("aria-expanded", "true");
    const all = items();
    (all.find(b => b.getAttribute("aria-checked") === "true") || all[0])?.focus();
  }
  btn.addEventListener("click", () => { if(openMenu === menu) closeMenus(); else open(); });
  btn.addEventListener("keydown", e => { if(e.key === "ArrowDown"){ e.preventDefault(); open(); } });
  menu.addEventListener("keydown", e => {
    const all = items(), i = all.indexOf(document.activeElement);
    if(e.key === "Escape"){ e.preventDefault(); e.stopPropagation(); closeMenus(); btn.focus(); return; }
    if(e.key === "Tab"){ closeMenus(); btn.focus(); return; }
    if(isTypeaheadKey(e)){
      e.preventDefault(); e.stopPropagation();
      const k = menuTypeahead(all.map(label), i, e.key);
      if(k != null) all[k].focus();
      return;
    }
    const j = menuMove(i, all.length, e.key);
    if(j != null){ e.preventDefault(); all[j].focus(); }
  });
}
/** Item 43: the interval overflow menu (#ivMore -> #ivMenu): the intervals not on the bar. */
export function initIntervalMenu(){
  // item 46: on the compact top bar it is the interval dropdown: every interval
  radioMenu({ btn: $("#ivMore"), menu: $("#ivMenu"),
    list: () => INTERVALS.filter(x => compactBar() || !IV_MAIN.includes(x[1])).map(([label, iv]) => ({ id: iv, label, hint: IV_WORDS[iv], why: intervalWhy(iv) })),
    checked: () => cm().interval, choose: chooseInterval });
}

/* ---------------- item 43: the display time zone (status bar) ---------------- */
/** Paint the time-zone button: the mode's name, and the zone it means in the tooltip. */
export function renderTzBtn(){
  const b = $("#tzBtn"); if(!b) return;
  const mode = normTz(state.timezone), m = TZ_MODES.find(x => x.id === mode);
  const txt = $("#tzTxt"); if(txt && txt.textContent !== m.label) txt.textContent = m.label;
  const zone = zoneFor(mode, cm().meta) || browserZone() || "";
  // fix round 1: in Local / UTC the axis's dates sit where the exchange's day starts; say so
  const tip = `Time zone of the time axis, crosshair and legend: ${m.label}${zone && mode !== "utc" ? ` (${zone})` : ""}`
            + (convertsBars(mode) ? `. ${TZ_DATE_NOTE}` : "");
  if(b.dataset.tip !== tip){ setTip(b, tip); b.setAttribute("aria-label", tip); }
}
/** The status-bar clock in the display zone (main.js ticks it every second). */
export function renderClock(now = Date.now()){
  const el = $("#clock"); if(!el) return;
  const zone = zoneFor(state.timezone, cm().meta);
  const t = clockText(sourceNow(now), zone);              // final audit A3: the data source's time, not this PC's
  if(el.textContent !== t) el.textContent = t;
  setTip(el, zone || browserZone() || "");
}
/** Choose the display time zone: saved (settings.timezone), and every time shown follows it:
    the time axis and crosshair label (chart.js), the legend's bar time, the quote's "as of",
    the clock. No data is reloaded. */
export function setTimezone(id){
  const tz = normTz(id);
  if(tz === state.timezone) return;
  state.timezone = tz;
  persist("timezone");
  applyTimezone();
}
/** Show state.timezone everywhere (a choice here, or another tab's: main.js applyRemote). */
export function applyTimezone(){
  forEachChart(c => { c.view.applyTimeDisplay(); if(c.model.candles.length) renderLegend(c, c.model.candles[c.model.candles.length - 1]); });
  refreshQuoteTimes();
  renderTzBtn(); renderClock();
  notesPrefsChanged(["timezone"]);           // item 34: the times of intraday pins in the Notes tab
  optionsPrefsChanged(["timezone"]);         // item 24: when the option chain was fetched
}
export function initTzMenu(){
  radioMenu({ btn: $("#tzBtn"), menu: $("#tzMenu"),
    list: () => TZ_MODES.map(m => ({ id: m.id, label: m.label,
      hint: m.id === "exchange" ? `${(cm().meta && cm().meta.exchangeTimezoneName) || "the exchange's clock"}`
          : m.id === "local" ? (browserZone() || m.hint) : m.hint })),
    checked: () => normTz(state.timezone), choose: setTimezone });
  renderTzBtn();
}

/* ---------------- theme ---------------- */
/* Item 11: an installed-app window (and Chromium's tab strip) colours its title bar from
   <meta name="theme-color">. Keep it on the top bar's colour (--surface-1) for whichever theme the
   page shows; the observer also covers themes set elsewhere (boot, other tabs, item 42 presets). */
export function followThemeColor(){
  const meta = document.querySelector('meta[name="theme-color"]');
  if(!meta) return;
  const sync = () => {
    const c = getComputedStyle(document.documentElement).getPropertyValue("--surface-1").trim();
    if(c && meta.content !== c) meta.content = c;
  };
  sync();
  new MutationObserver(sync).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-scheme"] });
}
/** Item 42: put state.theme / state.scheme on <html> (the tokens of css/tokens.css follow). */
export function setThemeAttrs(el = document.documentElement){
  el.dataset.theme = normTheme(state.theme);
  el.dataset.scheme = normScheme(state.scheme);
}
/** Item 48: the new palette is applied in place (applyOptions on every chart and series), then
    the watchlist sparklines and the drawing overlay are repainted. No fetch, no rebuild, and the
    visible range is untouched. Item 42: the theme and the up/down scheme together; the UI follows
    through the CSS tokens, the charts read the same tokens (theme.js chartPalette). */
export function applyTheme(){
  setThemeAttrs();
  persist("theme");          // a no-op when the theme came from the saved data (sync.js commit)
  forEachChart(c => c.view.applyTheme());
  applyPerformanceTheme();                   // item 14: the drawdown chart, in place
  applyPortfolioTheme();                     // item 28 fix round 1: the Portfolio tab's value chart, in place
  applyMacroTheme();                         // item 25: the Macro tab's charts, in place
  repaintWatchRows();
  forEachChart(c => redrawDrawings(c));
  // item 36: a colour the user picked for an indicator is made readable as text on the new theme's background
  // (its legend row and pane label are built again; the tones' rows follow the CSS tokens with no write)
  forEachChart(c => { const cs = c.model.candles; if(cs && cs.length && c.view.hasSeries()) renderLegend(c, cs[cs.length - 1]); });
  if(openMenu === $("#themeMenu")) syncThemeMenu();
}

/* ---------------- item 42: the theme menu ----------------
   A menu button (#themeBtn, aria-haspopup="menu") over a menu of two radio groups: the theme
   (Dark, Light, Midnight, Gold) and the up/down colours (Green / red, Blue / orange, Monochrome).
   A choice applies at once and the menu stays open (like the Indicators menu), so the next one
   can be tried. Keyboard: Enter, Space (a click) or ArrowDown on the button opens it on the checked theme;
   ArrowDown / ArrowUp move (wrapping), Home / End go to the first / last item, a letter goes to the
   next item whose label starts with it (fix round 1; it never reaches the page's type-to-search),
   Enter or Space chooses, Escape closes and returns to the button, Tab closes and moves on from the button.
   Item 47 puts the same choices in the settings dialog (setTheme / setScheme). */
/** Choose a theme (no-op for the one shown). */
export function setTheme(id){
  const t = normTheme(id, null);
  if(!t || t === state.theme) return;
  state.theme = t; applyTheme();
}
/** Item 40 (T): the next theme, round and round. Returns it ({id, label}). */
export function nextTheme(){
  const i = THEMES.findIndex(t => t.id === normTheme(state.theme)), t = THEMES[(i + 1) % THEMES.length];
  setTheme(t.id);
  return t;
}
/** Choose an up/down scheme (no-op for the one shown). */
export function setScheme(id){
  const s = normScheme(id);
  if(s === state.scheme) return;
  state.scheme = s; applyTheme();
}
const themeItems = () => [...$("#themeMenu").querySelectorAll('[role="menuitemradio"]')];
function buildThemeMenu(){
  const m = $("#themeMenu"); m.textContent = "";
  const group = (id, title, list, kind) => {
    const h = document.createElement("div"); h.className = "mh"; h.id = id; h.textContent = title;
    const g = document.createElement("div"); g.setAttribute("role", "group"); g.setAttribute("aria-labelledby", id);
    g.append(h);                       // item 46: the heading inside its group (the menu owns groups only)
    for(const x of list){
      const b = document.createElement("button");
      b.type = "button"; b.className = "mi"; b.tabIndex = -1;
      b.setAttribute("role", "menuitemradio");
      b.dataset[kind] = x.id;
      // the swatch carries the theme (and scheme) it shows: css/tokens.css paints it with that
      // theme's own tokens (no colour here)
      const sw = document.createElement("span");
      if(kind === "themeId"){ sw.className = "theme-sw"; sw.dataset.theme = x.id; sw.dataset.scheme = normScheme(state.scheme); }
      else{ sw.className = "scheme-sw"; sw.dataset.scheme = x.id; sw.innerHTML = '<i class="u"></i><i class="d"></i>'; }
      sw.setAttribute("aria-hidden", "true");
      const lbl = document.createElement("span"); lbl.className = "lbl"; lbl.textContent = x.label;
      if(x.hint){ const hn = document.createElement("span"); hn.className = "hint"; hn.textContent = x.hint; lbl.append(hn); }
      const tick = document.createElement("span"); tick.className = "tick"; tick.textContent = "✓"; tick.setAttribute("aria-hidden", "true");
      b.append(sw, lbl, tick);
      b.addEventListener("click", () => { kind === "themeId" ? setTheme(x.id) : setScheme(x.id); b.focus(); });
      g.append(b);
    }
    m.append(g);
  };
  group("thmThemeH", "Theme", THEMES, "themeId");
  group("thmSchemeH", "Up / down colours", SCHEMES, "schemeId");
  syncThemeMenu();
}
/** Tick the theme and scheme shown; the scheme swatches take the theme (light needs its own colours). */
function syncThemeMenu(){
  const t = normTheme(state.theme), s = normScheme(state.scheme);
  for(const b of themeItems()){
    const on = b.dataset.themeId ? b.dataset.themeId === t : b.dataset.schemeId === s;
    b.setAttribute("aria-checked", on ? "true" : "false");
    const sw = b.firstElementChild;
    if(b.dataset.themeId) sw.dataset.scheme = s; else sw.dataset.theme = t;
  }
}
/** Open the theme menu under its button; focus goes to the checked theme (keyboard and mouse). */
export function openThemeMenu(){
  const btn = $("#themeBtn"), m = $("#themeMenu");
  if(openMenu !== m){ buildThemeMenu(); toggleMenu("#themeMenu", btn); }
  btn.setAttribute("aria-expanded", "true");
  const items = themeItems();
  (items.find(b => b.dataset.themeId && b.getAttribute("aria-checked") === "true") || items[0])?.focus();
}
export const isThemeMenuOpen = () => openMenu === $("#themeMenu");
/** Wire the button and the menu's keys (main.js boot). */
export function initThemeMenu(){
  const btn = $("#themeBtn"), m = $("#themeMenu");
  // Enter and Space reach the button as a click (the browser's own activation)
  btn.addEventListener("click", () => { if(isThemeMenuOpen()) closeMenus(); else openThemeMenu(); });
  btn.addEventListener("keydown", e => { if(e.key === "ArrowDown"){ e.preventDefault(); openThemeMenu(); } });
  m.addEventListener("keydown", e => {
    const items = themeItems(), i = items.indexOf(document.activeElement);
    if(e.key === "Escape"){ e.preventDefault(); e.stopPropagation(); closeMenus(); btn.focus(); return; }
    if(e.key === "Tab"){ closeMenus(); btn.focus(); return; }      // the browser's Tab then moves on from the button
    // fix round 1: a letter is type-ahead here ("m" -> Midnight, then Monochrome), and stops at the
    // menu: on the page it would open the symbol search over the open menu (main.js)
    if(isTypeaheadKey(e)){
      e.preventDefault(); e.stopPropagation();
      const k = menuTypeahead(items.map(itemLabel), i, e.key);
      if(k != null) items[k].focus();
      return;
    }
    const j = menuMove(i, items.length, e.key);
    if(j != null){ e.preventDefault(); items[j].focus(); }
  });
}
/** A theme-menu item's label without its hint ("Blue / orange", not "Blue / orangecolour-blind safe"). */
const itemLabel = b => b.querySelector(".lbl")?.firstChild?.textContent ?? "";

/* ---------------- item 44: the watchlist's list options (density, change style) ----------------
   A menu button in the watchlist's header (#wlOptBtn -> #wlOptMenu) with two radio groups, the
   rows' density (Comfortable 40 px / Compact 30 px) and how the change is shown (coloured text /
   tinted pill). A choice applies at once and the menu stays open (as the theme menu); the same
   keyboard model: Enter / Space / ArrowDown opens it on the checked density, arrows wrap, Home /
   End, type-ahead, Escape back to the button, Tab closes and moves on. Item 47 can list the same
   choices (watch-model.js DENSITIES / CHANGE_STYLES, watchlist.js setDensity / setChangeStyle).
   Item 32: two more radio groups for the active list (its fourth column: none, volume, relative
   volume, extended-hours %, 52-week position, market cap; which flags are shown: all, or one
   colour) and, for a list with sections, one checkbox per section (shown = unfolded) plus "New
   section…". Every group's choice is saved with the list (watchlist.js setWatchColumn,
   setFlagFilter, toggleSection, newSection). */
const WL_GROUPS = () => {
  const v = watchView();
  return [
    { id: "wlDensityH", title: "Rows", list: DENSITIES, checked: normDensity(state.density), choose: setDensity, kind: "density" },
    { id: "wlChangeH", title: "Change", list: CHANGE_STYLES, checked: normChangeStyle(state.changeStyle), choose: setChangeStyle, kind: "change" },
    { id: "wlColH", title: "Fourth column", list: [{ id: "none", label: "None" }, ...FOURTH.map(c => ({ id: c.id, label: c.long }))],
      checked: v.column || "none", choose: id => setWatchColumn(id === "none" ? null : id), kind: "column" },
    { id: "wlFlagH", title: "Show", list: [{ id: "all", label: "All symbols" }, ...FLAGS.map(f => ({ id: f.id, label: `Flagged ${f.label.toLowerCase()}`, swatch: f.id }))],
      checked: v.filter || "all", choose: id => setFlagFilter(id === "all" ? null : id), kind: "filter" },
  ];
};
const wlItems = () => [...($("#wlOptMenu")?.querySelectorAll(".mi") || [])];
function buildWatchOptions(){
  const m = $("#wlOptMenu"); m.textContent = "";
  const groupBox = (id, title) => {
    const h = document.createElement("div"); h.className = "mh"; h.id = id; h.textContent = title;
    const box = document.createElement("div"); box.setAttribute("role", "group"); box.setAttribute("aria-labelledby", id);
    box.append(h);                     // item 46: the heading inside its group
    m.append(box);
    return box;
  };
  const optItem = (role, label, hint, swatch) => {
    const b = document.createElement("button");
    b.type = "button"; b.className = "mi"; b.tabIndex = -1;
    b.setAttribute("role", role);
    const lbl = document.createElement("span"); lbl.className = "lbl"; lbl.textContent = label;
    if(hint){ const hn = document.createElement("span"); hn.className = "hint"; hn.textContent = hint; lbl.append(hn); }
    if(swatch){ const s = document.createElement("span"); s.className = "wl-swatch"; s.dataset.flag = swatch; s.setAttribute("aria-hidden", "true"); b.append(s); }
    const tick = document.createElement("span"); tick.className = "tick"; tick.textContent = "✓"; tick.setAttribute("aria-hidden", "true");
    b.append(lbl, tick);
    return b;
  };
  for(const g of WL_GROUPS()){
    const box = groupBox(g.id, g.title);
    for(const x of g.list){
      const b = optItem("menuitemradio", x.label, x.hint, x.swatch);
      b.dataset.kind = g.kind; b.dataset.id = x.id;
      b.addEventListener("click", () => { g.choose(x.id); syncWatchOptions(); b.focus(); });
      box.append(b);
    }
  }
  // item 32: the sections (a checkbox each: unfolded), and a new one
  const secs = watchSections().filter(s => s.name);
  const box = groupBox("wlSecH", "Sections");
  for(const s of secs){
    const b = optItem("menuitemcheckbox", s.name, `${s.syms.length} symbol${s.syms.length === 1 ? "" : "s"}`);
    b.dataset.kind = "section"; b.dataset.id = s.id;
    b.addEventListener("click", () => { toggleSection(s.id); syncWatchOptions(); b.focus(); });
    box.append(b);
  }
  const add = optItem("menuitem", "New section…", secs.length ? "" : "groups the list under headers");
  add.addEventListener("click", () => { closeMenus(); newSection(); });
  box.append(add);
  syncWatchOptions();
}
function syncWatchOptions(){
  const v = watchView();
  const cur = { density: normDensity(state.density), change: normChangeStyle(state.changeStyle), column: v.column || "none", filter: v.filter || "all" };
  const folded = new Set(watchSections().filter(s => s.collapsed).map(s => s.id));
  for(const b of wlItems()){
    if(b.dataset.kind === "section") b.setAttribute("aria-checked", folded.has(b.dataset.id) ? "false" : "true");
    else if(b.dataset.kind) b.setAttribute("aria-checked", cur[b.dataset.kind] === b.dataset.id ? "true" : "false");
  }
}
function openWatchOptions(){
  const btn = $("#wlOptBtn"), m = $("#wlOptMenu");
  if(openMenu !== m){ buildWatchOptions(); toggleMenu("#wlOptMenu", btn); }
  btn.setAttribute("aria-expanded", "true");
  const items = wlItems();
  (items.find(b => b.dataset.kind === "density" && b.getAttribute("aria-checked") === "true") || items[0])?.focus();
}
/** Wire the list-options button and menu (main.js boot). */
export function initWatchOptionsMenu(){
  const btn = $("#wlOptBtn"), m = $("#wlOptMenu");
  if(!btn || !m) return;
  btn.addEventListener("click", () => { if(openMenu === m) closeMenus(); else openWatchOptions(); });
  btn.addEventListener("keydown", e => { if(e.key === "ArrowDown"){ e.preventDefault(); openWatchOptions(); } });
  m.addEventListener("keydown", e => {
    const items = wlItems(), i = items.indexOf(document.activeElement);
    if(e.key === "Escape"){ e.preventDefault(); e.stopPropagation(); closeMenus(); btn.focus(); return; }
    if(e.key === "Tab"){ closeMenus(); btn.focus(); return; }
    if(isTypeaheadKey(e)){
      e.preventDefault(); e.stopPropagation();
      const k = menuTypeahead(items.map(itemLabel), i, e.key);
      if(k != null) items[k].focus();
      return;
    }
    const j = menuMove(i, items.length, e.key);
    if(j != null){ e.preventDefault(); items[j].focus(); }
  });
}
/** Another tab's density / change style arrived (main.js applyRemote): tick them if the menu is open. */
export function syncWatchOptionsMenu(){ if(openMenu === $("#wlOptMenu")) syncWatchOptions(); }
