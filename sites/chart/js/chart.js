/* ---------------- chart lifecycle, series, panes, theme ----------------
   Every lightweight-charts call lives in this module. Item 41 (part 1, the separate copy ChartDesk-v5): the module
   runs on lightweight-charts 5.3.0 (vendor/lightweight-charts-5.3.0.standalone.production.js; the API is the
   package's typings, vendor/lightweight-charts-5.3.0.d.ts, and the official migration guide,
   docs/lightweight-charts-v4-to-v5.md), behind the same function names as on 4.2.0: every series is made with
   `chart.addSeries(<Kind>Series, options)` (seriesDef), the markers are one `createSeriesMarkers` plugin per series
   that carries them (markersOf; handed in when a data change is done: sendMarkers), the watermark is
   `createTextWatermark` on the main pane (applyWatermark), every chart is made with `hoveredSeriesOnTop: false` (5.x
   draws a hovered series over the others; 4.2 never did), and the library's own container is given back to its host
   whenever autoSize comes back on (setAutoSize).
   Item 41 part 2 (native panes): a view is ONE lightweight-charts chart. Its main pane is the library's pane 0 and every
   sub-pane (each indicator pane instance, the volume pane, the relative strength) is a pane of that same chart (its series
   made with `addSeries(<Kind>Series, options, paneIndex)`; panes[key].pane is the library's IPaneApi, whose paneIndex()
   follows the panes removed above it). One chart has one time scale and one crosshair, so nothing keeps panes in step any
   more (no range mirroring, no crosshair mirroring). The chart lives in a `.cd-stack` element made inside the main pane's
   host (hosts.main), as tall as the whole column of panes (app.css; js/panes.js sets --stack-h); the main host and the
   sub-pane hosts (hosts.pane(key)) are boxes laid over the library's panes (their heights mirror the library's: js/panes.js
   from paneLayout()), which carry the legend, the pane labels, the drawing overlay and the corner mark. The panes' heights
   are the library's stretch factors (setPaneHeights: one px each, so they sum to the panes' room); the library's own
   separators resize them (separatorKey names the pane under one; js/panes.js keeps the result in model.paneHeights).
   Item 48: the chart is a factory, createChartView(), whose object owns its charts (main, RSI,
   MACD), every series, price line and subscription, and is reused for the life of the page:
   - a new view (symbol, interval, range) is setData on the existing series (setData());
   - a chart-type change swaps only the main series (setType());
   - a theme change is applyOptions on every chart, series and guide line (applyTheme());
   none of them fetch, and theme/type keep the visible range exactly. dispose() unsubscribes
   every handler and removes the charts (item 39 builds multi-chart layouts from several views).
   Item 49: a live tick is tickBars(): update() on every series and an O(1) tail update of each
   indicator through its indicators.js tracker; setData and the full recompute are for loads,
   toggles and ticks the trackers cannot take (prepend, item 18, goes through setData). Item 26 fix
   round 1: Yahoo's rows of bars the Coinbase stream closed revise bars before the last one, which
   4.2's update() could not take (it set every series again); item 41 part 3: reviseBars(from) replaces
   just the points that changed with 5.x's historical update(point, true) (at most once a poll).
   Item 51 (crosshair hot path): the view keeps a bar time -> index map of the bars on screen
   (candles.js timeIndex, rebuilt by every setData, extended by tickBars for appended bars), and
   each indicator's tracker keeps its values aligned to those indexes (indicators.js vals). So
   the crosshair finds its bar with indexOfTime(t) and every value with vals[i]; nothing scans.
   Item 17 (total-return mode): the view keeps the bars it was given (`raw`, model.candles at the
   last setData: prices as traded, each with its dividend factor) apart from the bars it draws
   (`bars`). With model.totalReturn on and daily or longer bars, `bars` is total-return.js
   trBars(raw); otherwise it IS raw. Everything drawn and computed (main series, indicators,
   legend values, crosshair) reads `bars`; the loader, the view cache and live merges only ever
   touch raw bars. applyTotalReturn() switches the mode on the bars on screen (range kept).
   Item 19 (extended hours): bars an extended-hours answer marked `ext` (candles.js) are shaded by
   a band primitive the library draws behind every series (createBandPrimitive, attached to the
   main series and moved with it on a type swap), and their volume is drawn at half opacity. The
   bands follow the bars on screen: every setData (deriveBars) and every live tick (tickBars).
   Item 42 (colour tokens): the view holds no colour. Its palette is theme.js chartPalette(model.theme,
   model.scheme): the css/tokens.css values of that theme and up/down scheme, read with
   getComputedStyle and cached per pair (the same object for the same pair). applyTheme() recolours
   everything from it in place (item 48's path: applyOptions, no rebuild); volume bars and MACD
   histogram bars, which carry a colour per bar, are re-set only when their colours differ.
   Item 43: one corner mark per chart, the main pane's (a maximised sub-pane takes it). Final audit A9 (the
   owner's request): it is the ChartDesk mark (makeMark, updateMark), not the library's TradingView logo, which
   is off on every chart (layout.attributionLogo: false); the attribution is text with its link (the sidebar
   footer, Settings > About, the chart image's footer); the display time zone through the library's formatter
   hooks (applyTimeDisplay: the bars are never re-timed); indicators hidden by their legend eye
   keep their series, undrawn (applyHidden); a sub-pane can be maximised (setMaximised).
   Item 44: a sub-pane can be folded to its label (model.paneFolded: no time axis, not in the image);
   resizeNow() / beginLiveResize() / endLiveResize() resize and paint every chart in the frame its
   host changed size (splitter and sidebar drags: no stale frame, the overlay aligned).
   Item 47: the Settings dialog's look (model.prefs through prefs.js normLook): grid lines,
   crosshair mode, right offset, the main scale's margins, candle wicks / borders and the
   watermark, set at creation and changed in place by applyLook() (the right offset only when it
   changed: setting it scrolls to the last bar).
   Item 16 (event markers): dividends and splits (the chart answer's events, setEvents) and
   earnings (the summary's reports, setEarnings(symbol, model), only for the bars of that symbol)
   are lightweight-charts markers on the main series, one per bar and kind ("D", "S", "E"; pure
   model in js/events.js), on every interval (intraday too when the event's date is in range),
   thinned to every k-th dividend marker above THIN_MAX in the visible range (re-checked on each
   range change, set again only when k changes); their colours are the palette's (item 42 tokens).
   The next earnings date after the last bar is a dashed line with "E in 12d" drawn by a series
   primitive (createEarningsPrimitive), pinned at the right edge when its bar is out of view.
   Item 34: the notes pinned to bars (setNotes) go through the same markers (kind "note": a transparent
   one keeps their room) and are drawn as speech bubbles by a primitive (createNotePrimitive).
   eventHit(p) answers the hover tooltip from a crosshair event: the marker under it (the
   library's hoveredObjectId, or the bar at its time via the time -> index map with the pointer
   below that bar) or the next date's line and label. Markers never read the model's events at
   call time: like the bars, they are the ones the last setData took.
   Item 20 (compare mode): setCompares([{sym, ci, bars, interval, asOf, last}]) draws up to four
   compare lines (line series on the main price scale, over the main series: a type swap re-adds
   them) aligned on the bars on screen (compare-model.js alignIndex: forward-filled, whitespace
   before a compare's first bar, so every series shares the main series' logical indexes); in
   percent mode lightweight-charts rebases each series to its own value at the first bar in view
   (measured: the bar the left edge cuts). Live ticks update() the touched points (tickCmp); a
   newer quote moves only the last point. A ratio symbol ("AAPL/SPY", closes only) draws candles
   and bars as a line (drawnType). The relative-strength pane ("rs", PANE_KEYS) is the bars on
   screen over the benchmark's (setRsBenchmark), rebased to 100 at the first bar in view on every
   range frame where that bar changed (rebaseRs), with its RS_AVG-bar average.
   Item 38 (chart types, the price scale): the types live in chart-types.js. `drawn` is what the main
   series draws: the bars on screen, or their Heikin-Ashi form (display only: indicators, drawings,
   markers' dates, the legend's O H L C and every export read `bars`); hollow candles, columns, colours
   by the previous close and volume-weighted bodies carry their colours per bar (pointAt). On
   Heikin-Ashi the last-price label and line are a price line at the REAL close (lastLine). The scale has
   four modes (model.scaleLog / scalePct / scaleIdx, none = auto), can be inverted (model.scaleInvert:
   on 4.2 the event markers sat on a hidden series with the bars' highs and lows swapped, because 4.2
   placed them by price; item 41: 5.3.0's markers plugin places them by the screen, so they stay on the
   main series) and can keep the price-to-bar ratio
   (model.scaleLock: the main series' auto-scale answers a range of the locked height, centred on the
   bars in view; fitPrice() and a drag of the axis set the ratio again). setRefLines draws the optional
   price lines (previous close, ...); their labels, item 23's and the bar countdown's (setCountdown) are
   the app's own (createAxisPrimitive; laid out by price-lines.js), clear of the library's.
   Item 24: setMove draws the options' implied move as a hatched band after the last bar
   (createMovePrimitive), in the auto-scale and labelled on the price axis while it is in view.
   Item 39 (part 1): this module keeps NO chart at module level. A chart on the page is an instance
   (js/chart-instance.js: its model, its hosts, its view made here, its layers' records) and every
   layer reaches lightweight-charts only through `inst.view`, the object createChartView returns; the
   wrappers that acted on one page-wide view (mainView, showChart, setChartAlerts, timeToX ...) are
   gone. Pure helpers (themeOptions, mainSeriesSpec, overlayKeys, pointFor, volumeData, histData,
   lastPriceColor) are exported for tests/chart.test.js. */
import { state, DAILY_INTERVALS, logOnFred } from "./state.js";
import { offsetFnFor, dateStr, rollsWeekend } from "./time.js";
import { chartEventList, placeOnBars, dividendYields, groupMarks, thinStride, thinned, markColorKey, tipLine, tipLines,
         barsAhead, daysUntil, earnLabel, KIND_TEXT, THIN_MAX, markSide, markShape, newsPlace, notePlace } from "./events.js";
import { track, updateLast, periodLookup, periodKey } from "./indicators.js";
import { refUnit, refInterval, refServes, refReach, refBasis, PER_RANK } from "./period-ref.js";     // final audit A6 (fix round 1: refBasis)
import { timeIndex } from "./candles.js";
import { trApplies, trBar, trBars, trFactor, hasAdjustment, alignLiveFactors } from "./total-return.js";
import { extBands, updateBands, sameBands, bandRects } from "./extended.js";
import { chartPalette } from "./theme.js";
import { withAlpha } from "./color.js";
import { convertsBars, wallAt, instantOf, crossLabel, tickLabel, dayTimeTick, sameWallDay } from "./timezone.js";
import { normLook, gridLines, watermarkText, scaleMargins, candleLook } from "./prefs.js";
import { ivLabel } from "./state.js";
import { alignIndex, indexAtOrBefore, quoteApplies, rsModel, rsBaseIdx, rsRebased, RS_AVG } from "./compare-model.js";   // item 20
import { isFred, isQuoteless } from "./userdata.js";                  // item 25
import { FRED_OFF } from "./fred-model.js";
import { isOhlc, isCandle, haBar, haBars, perBar, barColors, volOpacity, lastColorOf, columnsInfo, markerRadius } from "./chart-types.js";   // item 38
import { libAligned, layoutLabels, countdownAt, axisText, LABEL_H } from "./price-lines.js";
import { libLabelText, parseColor, formatColor } from "./color.js";
import { barsToExpiry, daySession } from "./options-model.js";       // item 24
import { panRange, endRange, zoomRange, MIN_SPACING } from "./chart-keys.js";      // item 40; item 18: MIN_SPACING
import { instancesOf, kindOf, plotColor, plotStyle, plotWidth, shownOn, dataSig, lookSig, instName, argsText, fredWhy,
         slotTone, pickedColor, plotsOf, calcOf, fillsOf, plotSig, calcParamsOf, legendPlots } from "./indicator-model.js";   // item 36
import { projectAnchor, tradeDateRule, isUsMarketHoliday } from "./time.js";  // item 36 part 2: anchored VWAP's bar; fix round 1: trade dates

/* ---------------- theme ----------------
   Item 42: the palette of the page's theme and scheme (css/tokens.css through theme.js). Fields:
   bg, text, grid, border, cross, label (crosshair label), up, down, candleUpBody / candleDownBody
   (monochrome: a transparent up body = hollow), volUp/volDn (and *Ext at half opacity, item 19),
   extPre / extPost (item 19's bands), line / area / areaLo, baseUpStrong / baseUpWeak /
   baseDnStrong / baseDnWeak (Baseline fills), histUp / histDn, draw (drawings), divMark / splitMark (event markers), sparkBase, ind[key]. */
export const T = () => chartPalette(state.theme, state.scheme);

/* ---------------- indicator definitions ----------------
   Item 36: the computed indicators are INSTANCES (js/indicator-model.js: model.indicators, any number, several of
   one kind; each with its own parameters, colours, width, style and intervals). This table is what the toggles were
   before: the fixed ones still are (kind vol, events, levels, and the "rs" pane), and the line / bb / pane rows name
   the old toggle ids (sma20 ... macd), which a model without an instance list (a test's) still reads
   (indicator-model.js instancesOf) and the Indicators dialog's "Chart extras" do not list.
   `calc` = the indicators.js tracker (kind + params) that computes the indicator; item 49 keeps
   one tracker per shown indicator so a live tick updates only the tail (tickBars). Item 42: an
   indicator's colour is the theme token --ind-<key> (palette.ind[key]; CSS [data-ind] for the
   legend dots and menu swatches); item 36: its instance's tone, or the colour the user picked. */
export const IND_DEFS = [
  {key:"vol",   name:"Volume",            kind:"vol"},
  {key:"sma20", name:"SMA 20",            kind:"line", calc:{kind:"sma", p:{n:20}}},
  {key:"sma50", name:"SMA 50",            kind:"line", calc:{kind:"sma", p:{n:50}}},
  {key:"sma200",name:"SMA 200",           kind:"line", calc:{kind:"sma", p:{n:200}}},
  {key:"ema9",  name:"EMA 9",             kind:"line", calc:{kind:"ema", p:{n:9}}},
  {key:"ema21", name:"EMA 21",            kind:"line", calc:{kind:"ema", p:{n:21}}},
  {key:"bb",    name:"Bollinger (20, 2)", kind:"bb",   calc:{kind:"bb", p:{n:20, mult:2}}},
  {key:"vwap",  name:"VWAP (intraday)",   kind:"line", calc:{kind:"vwap", p:{}}, intradayOnly:true},
  {key:"rsi",   name:"RSI (14)",          kind:"pane", calc:{kind:"rsi", p:{n:14}}},
  {key:"macd",  name:"MACD (12, 26, 9)",  kind:"pane", calc:{kind:"macd", p:{f:12, s:26, sig:9}}},
  {key:"events",name:"Dividends & splits",kind:"events"},
  {key:"earnings",name:"Earnings",kind:"events"},                  // item 16
  // item 21: "N" over the bar of each of the chart symbol's headlines (js/news.js hands them in
  // with setNews; off by default)
  {key:"news",  name:"News",              kind:"events"},
  // item 20: the chart symbol / the benchmark (settings.benchmark), rebased to 100 at the first bar in
  // view, with its 50-bar average; its data is the benchmark's bars handed in by js/compare.js
  {key:"rs",    name:"Relative strength", kind:"pane"},
  // item 23: third-party price levels as dashed grey price lines on the main series (setLevels;
  // js/insights.js hands them in; off by default, never drawings)
  {key:"levels",  name:"Auto levels",     kind:"levels"},
  {key:"targets", name:"Analyst targets", kind:"levels"},
];
/** The old fixed sub-panes in their stacking order (item 36: the panes are the instances' now, in their list's order,
    then the relative strength's; kept for the old ids). */
export const PANE_KEYS = ["rsi", "macd", "rs"];
/** Item 41: the library's series definition for a series kind ("Line" | "Candlestick" | "Bar" | "Area" | "Baseline" |
    "Histogram"): lightweight-charts 5 makes every series with `chart.addSeries(LightweightCharts.<Kind>Series, options)`
    (4.2: `chart.add<Kind>Series(options)`). Throws on a kind the library has not. */
export function seriesDef(lw, kind){
  const d = lw && lw[kind + "Series"];
  if(!d) throw new Error(`lightweight-charts has no ${kind}Series`);
  return d;
}
/** Item 41: a series of `kind` made on `chart` (any chart of this module: a view's, the sidebar's). Item 41 part 2: in pane
    `paneIndex` of that chart (0, the main pane, by default; the index of a pane that does not exist yet makes it). */
export const addSeriesTo = (chart, lw, kind, options, paneIndex = 0) =>
  paneIndex ? chart.addSeries(seriesDef(lw, kind), options, paneIndex) : chart.addSeries(seriesDef(lw, kind), options);
/** Item 36: the library's LineStyle for an instance's style ("solid" | "dashed" | "dotted"). */
export const lineStyleOf = (lw, style) => style === "dashed" ? lw.LineStyle.Dashed : style === "dotted" ? lw.LineStyle.Dotted : lw.LineStyle.Solid;
/** Item 36: a line plot's series options for instance `inst` (palette `t`): an overlay's (on the main price scale, no
    label or marker of its own) or a pane's (its axis label when the kind says so: RSI). */
export function plotLineOptions(inst, plot, t, lw, pane = false){
  const o = { color: plotColor(inst, plot, t.ind) || t.line, lineWidth: plotWidth(inst), lineStyle: lineStyleOf(lw, plotStyle(inst, plot)),
              lastValueVisible: pane ? !!plot.last : false, priceLineVisible: false };
  if(!pane) o.crosshairMarkerVisible = false;
  // item 36 part 2: dots only (Parabolic SAR: a marker per bar, its size from the width), a step line (levels that hold
  // for a period: no slope between one day's level and the next), a volume pane's own axis labels (1.2M)
  if(plot.dots){ o.lineVisible = false; o.pointMarkersVisible = true; o.pointMarkersRadius = dotRadius(plotWidth(inst)); }
  // final audit A6: a level line's series draws nothing itself (the instance's primitive draws each period's segment
  // apart, drawSteps); it stays for the price scale's fit, the legend's values and the double click's hit test
  if(plot.step) o.lineVisible = false;
  if(pane && plot.fmt === "vol") o.priceFormat = { type: "volume" };
  return o;
}
/** Final audit A6: a level line's segment gets its words at its left end only from this width on (px). */
export const STEP_LABEL_MIN_PX = 40;
/** Item 36 part 2: Parabolic SAR's dot radius (px) for a line width. */
export const dotRadius = w => Math.max(1.5, Math.min(4, 0.75 + w * 0.75));
/** Final audit DOCS fix round 1: 4.2's line series joins its points ACROSS whitespace ({time} without a value; measured
    on the vendored 4.2.0), so a line with a hole in it (Supertrend's up and down lines: one of them is empty at each
    bar) drew a straight segment over the hole, from one trend's end to its next start. 4.2 draws the segment from point
    k to point k + 1 in point k's own `color` (measured: a colour on the point after the hole styled the segment after
    it, not the one over the hole), so each valued point followed by whitespace gets GAP_COLOR: the segment over the hole
    is not seen. The points are copied, never changed (they are the tracker's output: the legend, the export); a line
    with no hole comes back as the same array. For lines only (a dotted plot's marker takes its point's colour).
    #41 merge: the vendored 5.3.0 does the same (measured by #41 part 3 on a bare chart, and in the browser self-test's
    revision case: a line joined across a hole, not drawn there with GAP_COLOR on the point before it). */
export const GAP_COLOR = "rgba(0,0,0,0)";
export function breakGaps(pts){
  if(!pts || pts.length < 2) return pts;
  let out = null;
  for(let i = 0; i < pts.length - 1; i++){
    const p = pts[i];
    if(p && p.value != null && pts[i + 1]?.value == null) (out || (out = pts.slice()))[i] = { ...p, color: GAP_COLOR };
  }
  return out || pts;
}
/** Final audit DOCS fix round 2: the time of the point before the last when breakGaps marks it (it has a value and the
    last point is whitespace: the line ended at the last bar), else null. overlayData keeps it per line as drawn. */
export const tailGap = pts => { const n = pts?.length || 0;
  return n > 1 && pts[n - 2]?.value != null && pts[n - 1]?.value == null ? pts[n - 2].time : null; };
/** Final audit DOCS fix round 2: does the drawn copy of `pts` need setting again? A live tick moves only the last point
    (tickBars' update() of the last bar; 4.2's update() cannot recolour an earlier one, 5.x's historical update(point,
    true) can and reviseBars uses it, but a tick keeps 4.2's way: the instance's lines set again on a turn), so the one
    mark it can change is the point before the last: wanted when
    that point has a value and the last is whitespace (the trend turned at this bar), drawn when `mark` (tailGap at the
    last setData, or at the last revision: reviseFrom keeps it) is that point's time. True when the two differ, in either direction: a turn (a mark is missing: the
    join over the hole would show once the line goes on) or a turn back on the same bar (a mark too many: a false break
    in a line that never broke). Round 1 set the line again only when a line started again after a hole, once per bar. */
export function gapMoved(pts, mark){
  const n = pts?.length || 0; if(n < 2) return false;
  const want = pts[n - 2]?.value != null && pts[n - 1]?.value == null;
  return want !== (mark != null && pts[n - 2]?.time === mark);
}
/** Final audit DOCS fix round 1: a plot drawn as a line series (not dots, not a level line its primitive draws). */
const joinsLine = p => !p.dots && !p.step;
/** Item 36: the overlay instances to draw on bars of `interval` (`intraday`), in list order (= drawing order). */
export function overlayInstances(list, interval, intraday){
  return (list || []).filter(x => kindOf(x.kind)?.place === "overlay" && shownOn(x, interval, intraday));
}
/** Item 36: the pane instances to draw on bars of `interval`, in list order (= stacking order, top to bottom). */
export function paneInstances(list, interval, intraday){
  return (list || []).filter(x => kindOf(x.kind)?.place === "pane" && shownOn(x, interval, intraday));
}
/** Item 36 part 2: the instances drawn on the overlay canvas by a module of their own (the volume profile). */
export function canvasInstances(list, interval, intraday){
  return (list || []).filter(x => kindOf(x.kind)?.place === "canvas" && shownOn(x, interval, intraday));
}
const partOf = (out, part) => part ? (out ? out[part] : null) : out;
/** Item 41 part 3: two data points the library draws the same (the same fields with the same values). */
export function samePoint(a, b){
  if(a === b) return true;
  if(!a || !b) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  if(ka.length !== kb.length) return false;
  for(const k of ka) if(!Object.is(a[k], b[k])) return false;
  return true;
}
/** Item 41 part 3 fix: what a series' update() is handed for a point the app keeps (the indicators' output in indCache,
    the volume's volData): a copy. 5.3.0 writes a field of its own (`th`, the time as first given) onto the object it is
    given, so a kept point would carry it, and samePoint would find it unequal to the next revision's fresh point: every
    point that came through update() was handed over again at every revision, one bar more a minute on a 1m stream.
    (The main build's DOCS fix round 2 found the same on 4.2.0, whose update() rewrites a "YYYY-MM-DD" time in place,
    and added `own`, the same copy: merged into this one.) */
export const libPoint = p => (p && typeof p === "object") ? { ...p } : p;
/** Item 36 part 2: an instance's plots drawn as line series (a dotted or stepped line too; not a histogram, not the ones
    its primitive draws). */
const linePlots = inst => plotsOf(inst).filter(p => (p.type || "line") === "line");
const primPlots = inst => plotsOf(inst).filter(p => p.type === "prim");
/** Final audit A6: an overlay's level lines (`step`: drawn period by period by its primitive over their own series). */
const stepPlots = inst => linePlots(inst).filter(p => p.step);
/** Item 36 part 2: the price format of a pane plot shown in the symbol's decimals (ATR). */
const priceFmt = prec => ({ type: "price", precision: prec, minMove: Math.pow(10, -prec) });
/** Item 20: the chart type a main series is drawn with: a ratio ("AAPL/SPY") has closes only (item 25: a
    FRED series one value per date), so candles and bars are drawn as a line (the chosen type is kept for the next symbol). */
export const drawnType = (type, symbol) => isQuoteless(symbol) && isOhlc(type) ? "line" : type;      // item 38: every type that needs open / high / low
/** Item 20: a compare line's series options (its colour: the palette's cmp[ci], item 42 tokens). */
export function compareSeriesOptions(t, ci, sym){
  const color = (t.cmp && t.cmp[ci % t.cmp.length]) || t.line;
  return { color, lineWidth: 2, priceScaleId: "right", lastValueVisible: true, priceLineVisible: false,
           crosshairMarkerVisible: true, title: sym };
}
/** Item 23: the price-line options of a third-party level `l` ({key, price, title, group: "levels" |
    "targets"}; insights-model.js chartLevels): dashed in the grey --level-line (Auto levels: Dashed,
    Analyst targets: LargeDashed), its axis label and title in the grey label colours, so it never
    looks like the user's own horizontal line (solid, --draw, the library's own label colours).
    Item 38: the label and title are drawn by the axis primitive, stacked clear of the others (the
    library's own would pile up around the middle of the axis); the title stays in the options, which
    the library does not draw without a label. */
export function levelLineOptions(l, t, lw){
  return { price: l.price, color: t.level, lineWidth: 1,
           lineStyle: l.group === "targets" ? lw.LineStyle.LargeDashed : lw.LineStyle.Dashed,
           lineVisible: true, axisLabelVisible: false, axisLabelColor: t.levelLabel, axisLabelTextColor: t.levelText,
           title: l.title };
}
/** Item 38: an optional price line {key, set, price, title} (price-lines.js chartLines): dotted, so it
    is neither the user's own line (solid) nor a third-party level (dashed); bid and ask in their own
    colours. Its label is the axis primitive's. */
export function refLineOptions(l, t, lw){
  return { price: l.price, color: l.key === "bid" ? t.bidLine : l.key === "ask" ? t.askLine : t.refLine, lineWidth: 1,
           lineStyle: lw.LineStyle.Dotted, lineVisible: true, axisLabelVisible: false, title: "" };
}
/** Item 28: the average-cost line of a held symbol ({price, title: "Avg cost 310.25 · +14.8%"};
    portfolio-model.js avgCostLine): dashed in --pos-line, its axis label in the same colour (the
    library picks the label's text colour), the title beside it. Not in the auto-scale: a cost far
    from today's price stays off screen like any price line outside the bars. */
export function posLineOptions(spec, t, lw){
  return { price: spec.price, color: t.posLine, lineWidth: 1, lineStyle: lw.LineStyle.Dashed, lineVisible: true,
           axisLabelVisible: true, axisLabelColor: t.posLine, title: spec.title || "" };
}
/** Item 30: an alert's level ({id, price, title: "🔔 above"}; alerts-model.js alertLines): a dashed
    line in --alert-line with its axis label in the same colour and the bell title, so it reads as
    neither the user's own horizontal line (solid, --draw), nor the grey third-party levels, nor
    the amber average cost. Never a drawing: kept in its own list, never saved by the chart. Fix
    round 1: the label's digits in --alert-label-text (4.5:1 on --alert-line), not the library's
    own pick (white on the dark themes' purple, 3.6:1). */
export function alertLineOptions(spec, t, lw){
  return { price: spec.price, color: t.alertLine, lineWidth: 1, lineStyle: lw.LineStyle.Dashed, lineVisible: true,
           axisLabelVisible: true, axisLabelColor: t.alertLine, axisLabelTextColor: t.alertText, title: spec.title || "" };
}
/** Item 23: the library's auto-scale answer `info` ({priceRange: {minValue, maxValue}, margins} |
    null) widened to take in those of `prices` (the levels drawn) that lie near the bars in view.
    Fix round 1: the levels outside the bars are taken nearest first, each only while the bars
    still fill at least LEVEL_BARS_SHARE of the widened range (a flat range counts as at least
    LEVEL_FLAT_MIN of its price), so the candles are never squeezed into a thin band: AAPL's Target
    high 425 comes into view over 1Y daily bars of 243-361, but its support 255.65 and targets 250 /
    425 stay off screen over 1h bars of 305-367 or 5m bars around 345, as any price line outside
    the range is (the Details rows give their values). null (no bars in view) stays null. */
export const LEVEL_BARS_SHARE = 0.6, LEVEL_FLAT_MIN = 0.002;
export function withLevels(info, prices){
  if(!info || !info.priceRange || !prices || !prices.length) return info;
  const lo0 = info.priceRange.minValue, hi0 = info.priceRange.maxValue;
  if(!Number.isFinite(lo0) || !Number.isFinite(hi0)) return info;
  const h = Math.max(hi0 - lo0, LEVEL_FLAT_MIN * Math.max(Math.abs(lo0), Math.abs(hi0)));
  const room = h * (1 / LEVEL_BARS_SHARE - 1);             // how much the range may grow, below and above together
  const out = [];
  for(const p of prices) if(Number.isFinite(p) && (p < lo0 || p > hi0)) out.push(p);
  if(!out.length) return info;
  const dist = p => p < lo0 ? lo0 - p : p - hi0;
  out.sort((a, b) => dist(a) - dist(b));
  let lo = lo0, hi = hi0;
  for(const p of out){
    const nlo = Math.min(lo, p), nhi = Math.max(hi, p);
    if((lo0 - nlo) + (nhi - hi0) <= room * (1 + 1e-9)){ lo = nlo; hi = nhi; }
  }
  if(lo === lo0 && hi === hi0) return info;
  return { ...info, priceRange: { minValue: lo, maxValue: hi } };
}
const FONT = '-apple-system,"Segoe UI",system-ui,Roboto,sans-serif';

/* ---------------- pure option and data builders (tested in Node) ---------------- */
/** The chart-wide options that follow the theme. Deliberately nothing of the time scale but its
    border colour: applyOptions({timeScale:{rightOffset}}) would move the user's view. */
export const SPLIT_HOVER_ALPHA = 0.5;
export function themeOptions(t){
  return {
    // item 41 part 2: the library's pane separators (1 px in the border colour; the accent, translucent, under the pointer)
    layout:{ background:{type:"solid", color:t.bg}, textColor:t.text,
             panes:{ separatorColor:t.border, separatorHoverColor:withAlpha(t.splitHover || t.border, SPLIT_HOVER_ALPHA) } },
    grid:{ vertLines:{color:t.grid}, horzLines:{color:t.grid} },
    crosshair:{ vertLine:{color:t.cross, labelBackgroundColor:t.label}, horzLine:{color:t.cross, labelBackgroundColor:t.label} },
    rightPriceScale:{ borderColor:t.border },
    timeScale:{ borderColor:t.border },
  };
}
/** Item 47: the chart-wide options the Settings dialog's look chooses (prefs.js normLook): which
    grid lines are drawn and the crosshair mode (magnet snaps to the close). Nothing of the time
    scale: the right offset moves the view and is applied only when it changes (applyLook). */
export function lookOptions(lw, look){
  const g = gridLines(look.grid);
  const mode = look.crosshair === "magnet" && lw.CrosshairMode.Magnet != null ? lw.CrosshairMode.Magnet : lw.CrosshairMode.Normal;
  return { grid:{ vertLines:{ visible:g.vert }, horzLines:{ visible:g.horz } }, crosshair:{ mode } };
}
/** Item 47: the main pane's watermark (drawn on the pane's canvas, so the chart image has it too): the symbol (and the
    interval) in the chart text colour at --watermark-alpha, centred. Hidden when the look says "off". Item 41: the
    options of lightweight-charts 5's text watermark plugin (createTextWatermark on the main pane: one line, 64 px,
    whose line height is 1.2 x the font size as 4.2's own watermark had it), no longer the chart option `watermark`. */
export function watermarkOptions(look, t, symbol, interval){
  const text = watermarkText(look.watermark, symbol, interval ? ivLabel(interval) : "");
  return { visible: !!text, horzAlign: "center", vertAlign: "center",
           lines: [{ text, color: t.watermark, fontSize: 64, fontFamily: FONT, fontStyle: "600" }] };     // item 38: large, at 6%
}
/** Options for createChart: the fixed parts plus themeOptions(t). Final audit A9: no chart shows the library's
    TradingView logo (`attributionLogo: false`; 4.2's default is true): the view draws the ChartDesk mark in its
    corner (updateMark) and the attribution is text with its link (#sideFoot, Settings > About, the image's
    footer). `fmt` = the view's time formatters {cross, tick} (the display time zone, timezone.js). Item 47:
    `look` = the Settings dialog's grid lines, crosshair mode and right offset (prefs.js normLook; the defaults
    without it). */
export function createOptions(lw, t, intraday, { fmt = null, look = normLook(null) } = {}){
  const o = themeOptions(t), l = lookOptions(lw, look);
  return {
    autoSize:true,
    layout:{ ...o.layout, fontSize:11, fontFamily:FONT, attributionLogo:false },
    grid:{ vertLines:{ ...o.grid.vertLines, ...l.grid.vertLines }, horzLines:{ ...o.grid.horzLines, ...l.grid.horzLines } },
    crosshair:{ mode:l.crosshair.mode,
      vertLine:{ ...o.crosshair.vertLine, width:1, style:lw.LineStyle.LargeDashed },
      horzLine:{ ...o.crosshair.horzLine, width:1, style:lw.LineStyle.LargeDashed } },
    rightPriceScale:{ ...o.rightPriceScale, minimumWidth:72 },
    // item 18: bars may be drawn closer than the library's 0.5 px, so Max on D (11,000+ bars) fits a plot
    timeScale:{ ...o.timeScale, timeVisible:intraday, secondsVisible:false, rightOffset:look.rightOffset, minBarSpacing:MIN_SPACING,
                ...(fmt ? { tickMarkFormatter: fmt.tick } : {}) },
    ...(fmt ? { localization:{ timeFormatter: fmt.cross } } : {}),
    // item 18: a double click on the time axis is the app's (history.js: the range's window again), not the
    // library's reset to its default bar spacing; the price axis keeps the library's (item 38 fits it too)
    handleScale:{ axisDoubleClickReset:{ time:false, price:true } },
    // item 41: 5.x draws the series under the pointer over the others by default; 4.2 kept the creation order
    // (the candles under the overlays and the compare lines, the labels' primitive on the top series)
    hoveredSeriesOnTop:false,
  };
}

/* Final audit A9 (the owner's request, 2026-11-30): the ChartDesk mark in a chart's bottom left corner, where
   lightweight-charts drew its TradingView logo. Final audit LOGO (2026-12-01): the mark is the owner's logo,
   icons/chartdesk.svg (the dark rounded tile with its silver rim, the faceted silver "C", three white candles),
   shown through an <img>: the drawing's gradient ids stay inside the image's own document, so any number of charts
   on a page (a 4-chart layout has 4 marks) never repeat an id, and every logo of the app is that one file. Its dark
   tile is the same in every theme. MARK_SRC is resolved from this module's own URL (../icons/), so it holds on any
   page that loads chart.js (the self-test page's frames too); the app's Content-Security-Policy allows it (img-src
   'self'). Decorative: aria-hidden with an empty alt, no Tab stop, no pointer (app.css .cd-mark: a press there is
   the chart's), class-based with no id. app.css places it 10 px from the plot's corner as the library placed its
   logo, above the time axis when that pane shows it (.on-axis). One per chart view, in the pane that owns it
   (updateMark). */
export const MARK_SRC = new URL("../icons/chartdesk.svg", import.meta.url).href;
export const MARK_SIZE = 22;
/** The mark's element, made in `doc`: <span class="cd-mark" aria-hidden="true"><img src=MARK_SRC alt=""></span>. */
export function makeMark(doc){
  const m = doc.createElement("span");
  m.className = "cd-mark";
  m.setAttribute("aria-hidden", "true");
  const img = doc.createElement("img");
  img.setAttribute("src", MARK_SRC);
  img.setAttribute("alt", "");
  img.setAttribute("width", String(MARK_SIZE));
  img.setAttribute("height", String(MARK_SIZE));
  m.appendChild(img);
  return m;
}
/** The main series for a chart type: which add*Series to call and its (theme-dependent)
    options. The same options object recolours an existing series through applyOptions.
    Item 42: candle bodies are candleUpBody / candleDownBody (the monochrome scheme's up body is
    transparent: hollow up, filled down; border and wick always carry the colour). Item 47: `look`
    turns candle wicks and borders off (prefs.js candleLook: a hollow body keeps its border). */
export function mainSeriesSpec(type, t, baseValue = 0, look = null){
  switch(type){
    case "bars":     return { kind:"Bar", options:{upColor:t.up, downColor:t.down, thinBars:false} };
    // item 38: HLC bars (no open tick), line with markers, step line, columns; hollow candles and
    // Heikin-Ashi are candles whose bars say more (pointAt)
    case "hlc":      return { kind:"Bar", options:{upColor:t.up, downColor:t.down, thinBars:false, openVisible:false} };
    case "line":     return { kind:"Line", options:{color:t.line, lineWidth:2} };
    case "markers":  return { kind:"Line", options:{color:t.line, lineWidth:1, pointMarkersVisible:true} };
    case "step":     return { kind:"Line", options:{color:t.line, lineWidth:2, lineType:1} };
    case "columns":  return { kind:"Histogram", options:{color:t.histUp, base:0} };
    case "area":     return { kind:"Area", options:{lineColor:t.line, lineWidth:2, topColor:t.area, bottomColor:t.areaLo} };
    case "baseline": return { kind:"Baseline", options:{
        baseValue:{type:"price", price: baseValue},
        topLineColor:t.up, topFillColor1:t.baseUpStrong, topFillColor2:t.baseUpWeak,
        bottomLineColor:t.down, bottomFillColor1:t.baseDnWeak, bottomFillColor2:t.baseDnStrong, lineWidth:2} };
    default:         return { kind:"Candlestick", options:{upColor:t.candleUpBody, downColor:t.candleDownBody,
        borderUpColor:t.up, borderDownColor:t.down, wickUpColor:t.up, wickDownColor:t.down, ...candleLook(look, t),
        // item 38: a hollow body is only its border; Heikin-Ashi's last close is no price anyone traded
        // at: its label and line are a price line at the real one (lastLine)
        ...(type === "hollow" ? { borderVisible: true } : {}),
        ...(type === "ha" ? { lastValueVisible:false, priceLineVisible:false } : {})} };
  }
}
/** Item 42 fix round 1: the main series' `priceLineColor` (the last-price label on the price axis
    and the dashed last-price line). lightweight-charts 4.2 colours both with the last bar's BODY
    colour unless this option is set, and the monochrome scheme's hollow up body is transparent:
    the label came out as a black box and the line vanished whenever the last bar was up. Candles
    whose bodies do not carry their up/down colours therefore get the colour of the last bar's
    outline: `t.up` for an up bar (open <= close, the library's own rule), `t.down` otherwise.
    "" = the library's own choice (every other chart type and scheme: unchanged).
    Item 38: so do candles whose bars carry their own body colours (hollow, by the previous close,
    faded by volume) and columns (translucent): the colour of the last drawn bar's direction, with
    `prev` the bar before it. */
export function lastPriceColor(type, t, last, prev = null, look = null){
  if(type === "columns" || (isCandle(type) && (perBar(type, look) || t.candleUpBody !== t.up || t.candleDownBody !== t.down)))
    return lastColorOf(type, t, last, prev, look);
  return "";
}
/** Item 42: MACD histogram points coloured by sign from the palette (whitespace points stay as
    they are); indicators.js computes values only. */
export const histPoint = (p, t) => p.value == null ? p : { time: p.time, value: p.value, color: p.value >= 0 ? t.histUp : t.histDn };
export const histData = (pts, t) => pts.map(p => histPoint(p, t));
/** Item 36 part 2: a volume pane's bar colour: by the bar's direction, solid where its volume is `hi` times its average
    or more (relative volume `rv`), else the volume bars' translucent colours. */
export const volPaneColor = (b, rv, hi, t) => { const up = b.close >= b.open; return rv != null && rv >= hi ? (up ? t.up : t.down) : (up ? t.volUp : t.volDn); };
const histKey = t => `${t.histUp}|${t.histDn}`;
/** Item 42: the event marker colours of a palette (item 16: earnings too). */
const markKey = t => `${t.divMark}|${t.splitMark}|${t.earnUp}|${t.earnDown}|${t.earnMark}|${t.newsMark}`;
/** Item 34: a pinned note's marker is only the room of its bubble: nothing is drawn of it, and it is this
    many times the library's marker size (15 px at least, NOTE_BUBBLE's height). */
const NO_COLOR = "rgba(0,0,0,0)", NOTE_ROOM = 1.25;
/** One bar as the main series of `type` wants it. Item 38: `colors` = its own colours
    (chart-types.js barColors), when the type and the look give it any. */
export const pointFor = (type, c, colors = null) => isOhlc(type)
  ? {time:c.time, open:c.open, high:c.high, low:c.low, close:c.close, ...colors}
  : {time:c.time, value:c.close, ...colors};
/** The overlay indicator keys to show on the main pane, in IND_DEFS order (= drawing order). Item 36: of a model
    with the old booleans only (the instances of those ids: overlayInstances is the view's own). */
export function overlayKeys(ind, intraday){
  return IND_DEFS.filter(d => ind[d.key] && (d.kind === "bb" || (d.kind === "line" && (!d.intradayOnly || intraday))))
                 .map(d => d.key);
}
/** A volume bar's colour: by direction; item 19: at half opacity for an extended-hours bar. */
export const volColor = (c, t) => c.ext ? (c.close >= c.open ? t.volUpExt : t.volDnExt) : (c.close >= c.open ? t.volUp : t.volDn);
/** Volume histogram data: one bar per candle coloured by its direction, or none when hidden. */
export function volumeData(cs, show, t){
  return show ? cs.map(c => ({time:c.time, value:c.volume||0, color:volColor(c, t)})) : [];
}
/* the theme colours the volume data was built with (a theme change rebuilds it only when they differ) */
const volKey = t => `${t.volUp}|${t.volDn}|${t.volUpExt}|${t.volDnExt}`;

/** Item 19: the extended-hours bands as a series primitive (lightweight-charts 4.1+ plugin API,
    series.attachPrimitive), drawn by the library itself in the pane's "bottom" layer: behind every
    series (candles, volume, overlays) and so behind the trend-line overlay too, in step with every
    pan and zoom, and inside takeScreenshot() (item 4's image). Each band spans its first bar's left
    edge to its last bar's right edge (extended.js bandRects over the logical indexes), full pane
    height. `bands` are bar-index runs of the bars on screen (extended.js extBands); `colors()`
    gives the palette at draw time, so a theme change needs nothing here. Item 41: 5.3.0 takes it
    as it is (attachPrimitive, a "bottom" pane view).
    Item 35: `painted()` is called on every paint of the pane itself (not of the crosshair's layer):
    the price scale was dragged or re-fitted, the bars moved. */
export function createBandPrimitive(colors, painted = null){
  let chart = null, request = null, bands = [];
  const renderer = {
    draw(target){
      painted?.();
      if(!chart || !bands.length) return;
      const ts = chart.timeScale();
      const rects = bandRects(bands, ts.getVisibleLogicalRange(), l => ts.logicalToCoordinate(l));
      if(!rects.length) return;
      const c = colors();
      target.useBitmapCoordinateSpace(({ context: ctx, bitmapSize: size, horizontalPixelRatio: r }) => {
        for(const b of rects){
          const x1 = Math.max(0, Math.round(b.x1 * r)), x2 = Math.min(size.width, Math.round(b.x2 * r));
          if(x2 <= x1) continue;
          ctx.fillStyle = b.kind === "pre" ? c.extPre : c.extPost;
          ctx.fillRect(x1, 0, x2 - x1, size.height);
        }
      });
    },
  };
  const views = [{ zOrder: () => "bottom", renderer: () => renderer }];
  return {
    attached(p){ chart = p.chart; request = p.requestUpdate; },
    detached(){ chart = null; request = null; },
    updateAllViews(){},
    paneViews: () => views,
    /** New bands (asks the library for a redraw). */
    set(b){ bands = b || []; if(request) request(); },
    bands: () => bands,
    /** Test hook: the renderer the library would call. */
    renderer: () => renderer,
  };
}
/** Item 36 part 2: the line dash (CSS px) of an instance's line style, as the library draws its own (4.2 LineStyle). */
export const dashOf = (style, w) => style === "dashed" ? [4 * w, 3 * w] : style === "dotted" ? [w, 2 * w] : [];
/** Item 36 part 2: a band shaded between two series of values over runs of whole logical indexes, as one polygon per run
    (no seams), split where the two cross when `sign` colours it by which is above ({x, a, b, ya, yb} points, a null point
    breaks a run). up / dn: the fill where a ≥ b / a < b (dn null: nothing there). */
export function fillRuns(ctx, pts, up, dn, sign){
  let run = null, prev = null;
  const flush = () => {
    if(run && run.top.length > 1 && run.color){
      ctx.fillStyle = run.color; ctx.beginPath(); ctx.moveTo(run.top[0][0], run.top[0][1]);
      for(let k = 1; k < run.top.length; k++) ctx.lineTo(run.top[k][0], run.top[k][1]);
      for(let k = run.bot.length - 1; k >= 0; k--) ctx.lineTo(run.bot[k][0], run.bot[k][1]);
      ctx.closePath(); ctx.fill();
    }
    run = null;
  };
  let runs = 0;
  for(const p of pts){
    if(!p || p.a == null || p.b == null || p.ya == null || p.yb == null){ flush(); prev = null; continue; }
    const isUp = !sign || p.a >= p.b, d = p.a - p.b;
    if(!run || !prev){ flush(); run = { color: isUp ? up : dn, up: isUp, top: [[p.x, p.ya]], bot: [[p.x, p.yb]] }; runs++; }
    else if(isUp !== run.up){
      const t = prev.d / (prev.d - d), cx = prev.x + t * (p.x - prev.x), cy = prev.ya + t * (p.ya - prev.ya);
      run.top.push([cx, cy]); run.bot.push([cx, cy]); flush();
      run = { color: isUp ? up : dn, up: isUp, top: [[cx, cy], [p.x, p.ya]], bot: [[cx, cy], [p.x, p.yb]] }; runs++;
    } else { run.top.push([p.x, p.ya]); run.bot.push([p.x, p.yb]); }
    prev = { x: p.x, ya: p.ya, d };
  }
  flush();
  return runs;
}
/** Item 36 part 2: what an indicator draws itself beside its series, as a series primitive on its first series (so on the
    pane's own canvas: in takeScreenshot's image, under the trend-line overlay, in step with every pan and zoom):
    - `fills`: bands shaded between two of its values (Bollinger, Keltner, Donchian, VWAP's ±1σ; Ichimoku's cloud in the
      up colour where span A is over span B, else the down colour), in the "bottom" layer, behind the candles;
    - `lines`: lines that are no series of their own (Ichimoku's leading spans, drawn into the future past the last bar,
      and its lagging span, drawn back), in the "normal" layer, with the instance's colour, width and style;
    - `levels` (a pane): the band between two guides shaded, and the line where it is beyond them (RSI's 70 / 30 ...);
    - `steps` (final audit A6): the level lines drawn period by period with their words (drawSteps), over their own
      series, which stay for the price scale, the legend and the hit test but draw no line of their own.
    `spec()` gives what to draw at draw time ({n: bars, fills: [{at(j) -> [a, b], up, dn, sign}], lines: [{at(j), color,
    width, style, ahead}], levels: {hi, lo, band, over, under, at(j)}} | null: nothing); `locked()`: the price scale keeps
    its ratio (no say in its range). autoscaleInfo takes in the lines drawn past the last bar (`ahead`) while they are in
    view. Item 41: 5.3.0 takes it as it is (attachPrimitive, paneViews, zOrder, renderer.draw: the same shape; parity checked). */
export function createIndicatorPrimitive(spec, locked = () => false){
  let chart = null, series = null, request = null;
  const range = () => {
    const ts = chart.timeScale(), r = ts.getVisibleLogicalRange();
    return r ? { from: Math.floor(r.from) - 1, to: Math.ceil(r.to) + 1 } : null;
  };
  /* Final audit A8: what a draw converted is kept for the next one. 4.2 repaints a pane on every pointer move while a
     price line or a marker is under the pointer (it marks the hovered source changed on each move, changed or not), so a
     crosshair along the last price repainted a Max daily chart at every move, and each repaint converted every value in
     view of every band and line again: two API calls a point, each a search of the series' bars (about 6 ms of a 33 ms
     frame at 11,600 bars, the largest part of that repaint's script). The x of each logical index and the y of each
     value are now kept while the time and price mappings are the ones the last draw used (`mapper`: the visible range,
     the scale's mode and two probe conversions on each axis, so a pan, zoom, fit, resize or new range starts over), and
     a value is converted again only where it changed (a live tick: the last bar). The same numbers, so the same pixels. */
  /* A8 fix round 1: what is kept is indexed from the window's first bar (`j0`, fixed while the visible range is: it is
     in `kx`) and sized to the window, in typed arrays kept from draw to draw. A pan or zoom frame (a new range) starts
     over by marking the window's span empty, not by making arrays as long as the bar index (they were indexed by it
     and grown by doubling from it, for every slot: on a pan at Max D that allocation cost more than the conversions
     it saved). A buffer far larger than the window (zoomed in from the whole range) is made again at its size. */
  let memo = null;
  const convStats = { x: 0, y: 0, draws: 0, allocs: 0 };   // test hook: the library conversions made, the arrays made
  // typed arrays, NaN where nothing is kept (a NaN never equals a value, so it is converted; 0 would)
  const sized = (a, n) => { if(a && a.length >= n && a.length <= 4 * n + 1024) return a; convStats.allocs++; return new Float64Array(n); };
  const cleared = (a, n) => { const b = sized(a, n); b.fill(NaN, 0, n); return b; };
  function mapper(){
    const ts = chart.timeScale(), lr = ts.getVisibleLogicalRange();
    const kx = `${lr ? lr.from : "-"}|${lr ? lr.to : "-"}|${ts.logicalToCoordinate(0)}|${ts.logicalToCoordinate(1)}|${typeof ts.width === "function" ? ts.width() : ""}`;
    let po = null;
    try{ const ps = typeof series.priceScale === "function" ? series.priceScale() : null; po = ps ? (typeof ps.options === "function" ? ps.options() : ps.options) : null; }catch(err){ po = null; }
    const ky = `${kx}|${series.priceToCoordinate(100)}|${series.priceToCoordinate(1000)}|${po ? `${po.mode}|${po.invertScale}` : ""}`;
    if(!memo || memo.kx !== kx){
      // the draws' indices: range() above, from floor(from) - 1 (not below 0) to ceil(to) + 1
      const j0 = lr ? Math.max(0, Math.floor(lr.from) - 1) : 0, n = lr ? Math.max(0, Math.ceil(lr.to) + 2 - j0) : 0;
      const ys = memo ? memo.ys : new Map();
      for(const c of ys.values()){ c.v = cleared(c.v, n); c.y = sized(c.y, n); }
      memo = { kx, ky, j0, n, xs: cleared(memo && memo.xs, n), ys };
    }
    else if(memo.ky !== ky){ memo.ky = ky; for(const c of memo.ys.values()) c.v.fill(NaN, 0, memo.n); }
    const m = memo;
    convStats.draws++;
    return {
      /** The x of logical index j (CSS px; null when the library has none). */
      x(j){
        const k = j - m.j0, kept = k >= 0 && k < m.n;
        if(kept){ const x = m.xs[k]; if(x === x) return x; }
        const x = ts.logicalToCoordinate(j); convStats.x++;
        if(kept && typeof x === "number") m.xs[k] = x;
        return x;
      },
      /** The cache of one series of values (a band's edge, a line): take it once per series, then y(c, j, v). */
      slot(name){ let c = m.ys.get(name); if(!c){ c = { v: cleared(null, m.n), y: sized(null, m.n) }; m.ys.set(name, c); } return c; },
      /** The y of value v at index j of slot c (CSS px; null when the library has none). */
      y(c, j, v){
        const k = j - m.j0, kept = k >= 0 && k < m.n;
        if(kept && c.v[k] === v) return c.y[k];
        const y = series.priceToCoordinate(v); convStats.y++;
        if(kept){ if(typeof y === "number"){ c.v[k] = v; c.y[k] = y; } else c.v[k] = NaN; }
        return y;
      },
    };
  }
  const bottom = { draw(target){
    const s = chart && series ? spec() : null; if(!s) return;
    const r = range(); if(!r) return;
    const M = mapper();
    target.useBitmapCoordinateSpace(({ context: ctx, bitmapSize: size, horizontalPixelRatio: hr, verticalPixelRatio: vr }) => {
      (s.fills || []).forEach((f, k) => {
        const pts = [], last = Math.min(r.to, f.last ?? s.n - 1), ca = M.slot("a" + k), cb = M.slot("b" + k);
        for(let j = Math.max(0, r.from); j <= last; j++){
          const [a, b] = f.at(j) || [];
          if(a == null || b == null){ pts.push(null); continue; }
          const x = M.x(j), ya = M.y(ca, j, a), yb = M.y(cb, j, b);
          pts.push(x == null || ya == null || yb == null ? null : { x: x * hr, a, b, ya: ya * vr, yb: yb * vr });
        }
        fillRuns(ctx, pts, f.up, f.dn ?? f.up, !!f.sign);
      });
      const L = s.levels;
      if(L){
        const yh = series.priceToCoordinate(L.hi), yl = series.priceToCoordinate(L.lo);
        if(L.band && yh != null && yl != null){ ctx.fillStyle = L.band; ctx.fillRect(0, Math.min(yh, yl) * vr, size.width, Math.abs(yl - yh) * vr); }
        const over = [], under = [], cl = M.slot("lv");
        for(let j = Math.max(0, r.from); j <= Math.min(r.to, s.n - 1); j++){
          const v = L.at(j), x = M.x(j), y = v == null ? null : M.y(cl, j, v);
          if(v == null || x == null || y == null || yh == null || yl == null){ over.push(null); under.push(null); continue; }
          over.push({ x: x * hr, a: v, b: L.hi, ya: y * vr, yb: yh * vr });
          under.push({ x: x * hr, a: L.lo, b: v, ya: yl * vr, yb: y * vr });
        }
        if(L.over) fillRuns(ctx, over, L.over, null, true);
        if(L.under) fillRuns(ctx, under, L.under, null, true);
      }
    });
  } };
  const normal = { draw(target){
    const s = chart && series ? spec() : null; if(!s || (!s.lines?.length && !s.steps?.length)) return;
    const r = range(); if(!r) return;
    const M = mapper();
    target.useBitmapCoordinateSpace(({ context: ctx, horizontalPixelRatio: hr, verticalPixelRatio: vr }) => {
      (s.lines || []).forEach((l, k) => {
        const last = Math.min(r.to, s.n - 1 + (l.ahead || 0));
        ctx.strokeStyle = l.color; ctx.lineWidth = Math.max(1, Math.round(l.width * hr)); ctx.setLineDash(dashOf(l.style, l.width).map(d => d * hr));
        ctx.lineJoin = "round";
        let open = false;
        const cl = M.slot("l" + k);
        ctx.beginPath();
        for(let j = Math.max(0, r.from); j <= last; j++){
          const v = l.at(j);
          const x = v == null ? null : M.x(j), y = v == null ? null : M.y(cl, j, v);
          if(x == null || y == null){ open = false; continue; }
          if(open) ctx.lineTo(x * hr, y * vr); else { ctx.moveTo(x * hr, y * vr); open = true; }
        }
        ctx.stroke();
      });
      ctx.setLineDash([]);
      if(s.steps && s.steps.length) drawSteps(ctx, s, r, hr, vr);
    });
  } };
  /* Final audit A6: the level lines (previous period's, 52-week, pivots) period by period, as TradingView draws them: each
     run of one value is a horizontal segment over its own bars (half a bar before its first to half a bar after its
     last), with no vertical stroke to the next period's level (4.2's WithSteps joined them: there is no bar between two
     periods for a whitespace point to break the line at); the run's words ("PDH", "R1") at its left end, right-aligned
     before it in the line's colour (TradingView's pivots: "Labels position: Left"), when the segment is wide enough
     (STEP_LABEL_MIN_PX: not on the 52-week lines' steps of a bar or two, nor on squeezed periods). */
  function drawSteps(ctx, s, r, hr, vr){
    const ts = chart.timeScale(), from = Math.max(0, r.from), to = Math.min(r.to, s.n - 1);
    if(to < from) return;
    const xa0 = ts.logicalToCoordinate(from), xa1 = ts.logicalToCoordinate(from + 1);
    const half = xa0 != null && xa1 != null ? (xa1 - xa0) / 2 : 0;
    for(const l of s.steps){
      const segs = [];
      let start = -1, val = null;
      const close = end => {
        if(start < 0) return;
        const xa = ts.logicalToCoordinate(start), xb = ts.logicalToCoordinate(end), y = series.priceToCoordinate(val);
        if(xa != null && xb != null && y != null) segs.push({ xa: xa - half, xb: xb + half, y, cont: start > 0 && l.at(start - 1) === val });
        start = -1;
      };
      for(let j = from; j <= to; j++){
        const v = l.at(j);
        if(v == null){ close(j - 1); continue; }
        if(start >= 0 && v === val) continue;
        close(j - 1); start = j; val = v;
      }
      close(to);
      if(!segs.length) continue;
      const lw = Math.max(1, Math.round(l.width * hr)), crisp = y => Math.round(y * vr) + (lw % 2 ? 0.5 : 0);   // a flat line on whole pixels
      for(const g of segs) g.yb = crisp(g.y);
      ctx.strokeStyle = l.color; ctx.lineWidth = lw; ctx.setLineDash(dashOf(l.style, l.width).map(d => d * hr));
      ctx.beginPath();
      for(const g of segs){ ctx.moveTo(g.xa * hr, g.yb); ctx.lineTo(g.xb * hr, g.yb); }
      ctx.stroke();
      ctx.setLineDash([]);
      if(!l.tag) continue;
      ctx.fillStyle = l.color; ctx.font = `${Math.round(10 * vr)}px ${FONT}`; ctx.textAlign = "right"; ctx.textBaseline = "middle";
      for(const g of segs) if(!g.cont && g.xb - g.xa >= STEP_LABEL_MIN_PX) ctx.fillText(l.tag, (g.xa - 3) * hr, g.yb);
    }
  }
  const views = [{ zOrder: () => "bottom", renderer: () => bottom }, { zOrder: () => "normal", renderer: () => normal }];
  return {
    attached(p){ chart = p.chart; series = p.series; request = p.requestUpdate; },
    detached(){ chart = null; series = null; request = null; },
    updateAllViews(){},
    paneViews: () => views,
    autoscaleInfo(from, to){
      const s = chart && !locked() ? spec() : null; if(!s || !s.lines) return null;
      let lo = Infinity, hi = -Infinity;
      for(const l of s.lines){
        if(!l.ahead) continue;
        for(let j = Math.max(s.n, Math.floor(from)); j <= Math.min(Math.ceil(to), s.n - 1 + l.ahead); j++){
          const v = l.at(j); if(v == null) continue; if(v < lo) lo = v; if(v > hi) hi = v;
        }
      }
      return hi >= lo ? { priceRange: { minValue: lo, maxValue: hi } } : null;
    },
    /** Asks the library for a redraw (new values, colours, visibility). */
    update(){ if(request) request(); },
    /** Test hooks: the renderers the library would call, and what it would draw now. */
    renderers: () => ({ bottom, normal }),
    spec: () => spec(),
    /** Final audit A8 (test hook): the library conversions the draws made ({x, y, draws}); fix round 1: the typed arrays
        made (allocs) and the length of the x buffer now (kept). */
    convStats: () => ({ ...convStats, kept: memo ? memo.xs.length : 0 }),
  };
}
/* #41 fix round 1 (a checker's finding: "Same visual output as before" was not met). 4.2.0 had a chart per pane and put
   each pane's crosshair at that pane's value of the hovered bar (its crosshair mirroring: the main pane at the bar's close, the
   relative strength at its line, an indicator's pane at its first line; none while it warms up), so every pane showed a
   horizontal line and a price label. 5.3.0 draws one crosshair: the vertical line through every pane, the horizontal
   line and its label only in the pane under the pointer. createCrossMirror draws the rest: a series primitive on a pane's
   first series whose pane view and price-axis pane view are in the "top" layer, the one the library repaints with its
   crosshair on every pointer move (its top canvases; read in the vendored build: the pane's and the price axis' top
   canvas are cleared, the crosshair drawn, then the "top" views of the pane's sources). They are drawn as the library
   draws its own crosshair (read in the vendored build; tools/v5-parity/cross-parity.mjs compares the pixels):
   - the line: lineCap butt, width floor(width x vertical ratio), the style's dashes in that width (LargeDashed: 6w 6w),
     at round(y x ratio), half a pixel down for an odd width, across the pane; nothing above the pane (y < 0);
   - the label: the font `${fontSize}px ${fontFamily}`; its height fontSize + 2 x (2.5 + 2) / 12 x fontSize in bitmap
     pixels of the same parity as the tick's (max(1, floor(ratio))), centred on the line; its width 1 + 2 x 5/12 x
     fontSize + the text's (digits 2-9 measured as 0) + the 5 px tick, its right corners rounded (2 px); the background
     the crosshair's label colour without its alpha, the text black or white by the library's rule (libLabelText), at
     5 + 5/12 x fontSize, vertically on the box's middle plus half the text's ascent less its descent; the tick only on a
     price scale with ticksVisible.
   `spec()` gives what to draw at draw time ({y: CSS px in the pane, text, ...crossLook} | null: nothing). */
/** The crosshair's look from chart options `o` ({color, width, style, label, back, fore, fontSize, fontFamily}; null:
    no horizontal line, the crosshair hidden or its horizontal line off). */
export function crossLook(o){
  const ch = o?.crosshair || {}, hl = ch.horzLine || {}, lay = o?.layout || {};
  if(ch.mode === 2 || hl.visible === false) return null;           // CrosshairMode.Hidden
  const c = parseColor(hl.labelBackgroundColor || "#131722"), back = formatColor({ ...(c || { r: 19, g: 23, b: 34 }), a: 1 });
  return { color: hl.color || "#9598A1", width: hl.width ?? 1, style: hl.style ?? 3, label: hl.labelVisible !== false,
           back, fore: libLabelText(back), fontSize: lay.fontSize || 12, fontFamily: lay.fontFamily || FONT };
}
/** The library's dashes for line style `style` (0 solid ... 4 sparse dotted) in width `w`. */
export const crossDash = (style, w) => [[], [w, w], [2 * w, 2 * w], [6 * w, 6 * w], [w, 4 * w]][style] || [];
export function createCrossMirror(spec){
  const TICK = 5;
  const line = { draw(target){
    const s = spec(); if(!s) return;
    target.useBitmapCoordinateSpace(({ context: ctx, bitmapSize: size, verticalPixelRatio: vr }) => {
      const y = Math.round(s.y * vr);
      if(y < 0) return;
      ctx.save();
      ctx.lineCap = "butt"; ctx.lineWidth = Math.floor(s.width * vr); ctx.strokeStyle = s.color; ctx.fillStyle = s.color;
      ctx.setLineDash(crossDash(s.style, ctx.lineWidth));
      const c = ctx.lineWidth % 2 ? 0.5 : 0;
      ctx.beginPath(); ctx.moveTo(0, y + c); ctx.lineTo(size.width, y + c); ctx.stroke();
      ctx.restore();
    });
  } };
  const label = { draw(target){
    const s = spec(); if(!s || !s.label || !s.text) return;
    const fs = s.fontSize, font = `${fs}px ${s.fontFamily}`, padV = 4.5 / 12 * fs, padH = 5 / 12 * fs;
    let box = null;
    target.useBitmapCoordinateSpace(({ context: ctx, horizontalPixelRatio: hr, verticalPixelRatio: vr }) => {
      ctx.save();
      ctx.font = font; ctx.textBaseline = "middle";
      const m = ctx.measureText(String(s.text).replace(/[2-9]/g, "0"));
      const w = Math.ceil(m.width), tb = Math.max(1, Math.floor(vr));
      let h = Math.round((fs + 2 * padV) * vr); if(h % 2 !== tb % 2) h += 1;
      const W = Math.round((1 + 2 * padH + w + TICK) * hr), T = Math.round(s.y * vr) - Math.floor(0.5 * vr), top = Math.floor(T + tb / 2 - h / 2);
      ctx.fillStyle = s.back; ctx.beginPath();
      if(typeof ctx.roundRect === "function") ctx.roundRect(0, top, W, h, [0, 2 * hr, 2 * hr, 0]); else ctx.rect(0, top, W, h);
      ctx.fill();
      if(s.tick){ ctx.fillStyle = s.fore; ctx.fillRect(0, T, Math.round(TICK * hr), tb); }
      ctx.restore();
      box = { top: top / vr, bottom: (top + h) / vr, mid: ((m.actualBoundingBoxAscent || 0) - (m.actualBoundingBoxDescent || 0)) / 2 };
    });
    if(!box) return;
    target.useMediaCoordinateSpace(({ context: ctx }) => {
      ctx.save();
      ctx.font = font; ctx.textAlign = "left"; ctx.textBaseline = "middle"; ctx.fillStyle = s.fore;
      ctx.fillText(s.text, TICK + padH, (box.top + box.bottom) / 2 + box.mid);
      ctx.restore();
    });
  } };
  const paneViews = [{ zOrder: () => "top", renderer: () => line }], axisViews = [{ zOrder: () => "top", renderer: () => label }];
  return {
    crossMirror: true,
    attached(){}, detached(){}, updateAllViews(){},
    paneViews: () => paneViews,
    priceAxisPaneViews: () => axisViews,
    /** Test hooks: the renderers the library would call, and what they would draw now. */
    renderers: () => ({ line, label }),
    spec: () => spec(),
  };
}
/** Item 24: the options' implied move as a shaded band after the last bar, from the price less the move to
    the price plus it, out to the expiry's close (js/options.js), as a series primitive on the main series:
    the band in the "bottom" layer (as the extended-hours bands: behind every series), its label in the
    "normal" one (over the candles); both on the pane's own canvas, so in takeScreenshot's image. It never
    reads as a position drawing (item 35: solid green and red zones with solid lines): the neutral tertiary
    text colour, hatched, with dashed edges, and one label, "Implied ±1.30% by Nov 27", outside its upper
    edge (its lower one when there is no room; inside, over a band that fills the pane), clear of the lines'
    titles beside the price axis, which are painted over it (placeMoveLabel). `spec()` gives what to draw at
    draw time ({lastIdx, ahead (bars), yHi, yLo (px; null: off the scale), text, titles: () => [{at, title}],
    t: palette} or null).
    geometry() = what was drawn last ({x1, x2, y1, y2, box} | null). Item 41: 5.3.0 takes it as it is; its
    logicalToCoordinate still takes whole indexes only (a fractional one answers 0, as on 4.2; measured). */
export const MOVE_MIN_W = 10, MOVE_LABEL_H = 17, MOVE_HATCH = 7, MOVE_REVEAL = 0.2;
/** The room a line's title takes beside the price axis, in a context whose font is the axis' (11 px): px. */
const titleWidth = (ctx, title) => Math.ceil(ctx.measureText(title).width) + 8;
/** Where the label (w x h) of a band {y1, y2, L, R} goes on a pane W x H whose `chips` ({x, y, h}: each reaches
    from x to the pane's right edge) it must not touch: {x, y}. Over the band, else under it, else inside it; its
    right end at the band's, or left of the chips in its way; with no room left of them, at the nearest height
    clear of them all. */
export function placeMoveLabel({ W, H, w, h, y1, y2, L, R, chips = [] }){
  const right = Math.min(W - 2, Math.max(R, L + w));
  const xAt = y => Math.round(chips.reduce((x, c) => c.y < y + h + 2 && c.y + c.h > y - 2 ? Math.min(x, c.x - 4) : x, right) - w);
  const ys = [];
  if(y1 - h - 4 >= 2) ys.push(y1 - h - 4);
  if(y2 + 4 + h <= H - 2) ys.push(y2 + 4);
  ys.push(Math.max(4, y1 + 4));
  const places = ys.map(Math.round), first = places[0];
  const clear = chips.flatMap(c => [Math.round(c.y - h - 3), Math.round(c.y + c.h + 3)]).filter(y => y >= 2 && y + h <= H - 2).sort((a, b) => Math.abs(a - first) - Math.abs(b - first));
  const y = [...places, ...clear].find(v => xAt(v) >= 2);
  return y == null ? { x: Math.max(2, Math.round(right - w)), y: first } : { x: xAt(y), y };
}
export function createMovePrimitive(spec){
  let chart = null, request = null, geo = null;
  /** Where the band is on a pane of that size: {s, x1, x2, y1, y2} and the part in view {L, R, T, B}, or null. */
  function place(W, H){
    const s = chart ? spec() : null;
    if(!s || !(W > 0 && H > 0)) return null;
    const ts = chart.timeScale(), x1 = ts.logicalToCoordinate(s.lastIdx), prev = ts.logicalToCoordinate(s.lastIdx - 1), end = ts.logicalToCoordinate(s.lastIdx + s.ahead);
    if(x1 == null || prev == null || end == null) return null;
    const x2 = Math.max(end + (x1 - prev) / 2, x1 + MOVE_MIN_W);
    // an edge the scale cannot show (zero on a log scale) is past the pane's edge on its own side
    const hi = s.yHi, lo = s.yLo ?? (hi < H / 2 ? 2 * H : -H), y1 = Math.min(hi, lo), y2 = Math.max(hi, lo);
    if(x1 > W || x2 < 0 || y2 < 0 || y1 > H) return null;
    return { s, x1, x2, y1, y2, L: Math.max(0, x1), R: Math.min(W, x2), T: Math.max(-2, y1), B: Math.min(H + 2, y2) };
  }
  const band = {
    draw(target){
      geo = null;
      target.useMediaCoordinateSpace(({ context: ctx, mediaSize: { width: W, height: H } }) => {
        const p = place(W, H);
        if(!p) return;
        const { s, x1, x2, y1, y2, L, R, T, B } = p, h = B - T;
        ctx.save();
        ctx.beginPath(); ctx.rect(L, T, R - L, h); ctx.clip();
        ctx.fillStyle = s.t.moveFill; ctx.fillRect(L, T, R - L, h);
        ctx.strokeStyle = s.t.moveHatch; ctx.lineWidth = 1; ctx.setLineDash([]);
        ctx.beginPath();
        // the hatch moves with the band (its phase is the band's own left edge)
        const from = x1 - h + Math.max(0, Math.floor((L - x1) / MOVE_HATCH)) * MOVE_HATCH;
        for(let x = from; x < R; x += MOVE_HATCH){ ctx.moveTo(x, B); ctx.lineTo(x + h, T); }
        ctx.stroke();
        ctx.restore();
        ctx.save();
        ctx.strokeStyle = s.t.moveLine; ctx.lineWidth = 1; ctx.setLineDash([4, 3]);
        ctx.beginPath();
        for(const y of [y1, y2]) if(y >= 0 && y <= H){ const py = Math.round(y) + 0.5; ctx.moveTo(L, py); ctx.lineTo(R, py); }
        if(x2 <= W){ const px = Math.round(x2) - 0.5; ctx.moveTo(px, T); ctx.lineTo(px, B); }       // the expiry's close
        ctx.stroke();
        ctx.restore();
        geo = { x1, x2, y1, y2, box: null };
      });
    },
  };
  const label = {
    draw(target){
      target.useMediaCoordinateSpace(({ context: ctx, mediaSize: { width: W, height: H } }) => {
        const p = place(W, H);
        if(!p) return;
        const { s, y1, y2, L, R } = p, h = MOVE_LABEL_H;
        ctx.save();
        ctx.font = `11px ${FONT}`;
        const chips = (s.titles?.() || []).map(l => ({ x: W - titleWidth(ctx, l.title), y: l.at - LABEL_H / 2, h: LABEL_H }));
        ctx.font = `600 11px ${FONT}`;
        const w = Math.ceil(ctx.measureText(s.text).width) + 12;
        const { x, y } = placeMoveLabel({ W, H, w, h, y1, y2, L, R, chips });
        ctx.fillStyle = withAlpha(s.t.bg, 0.9); ctx.strokeStyle = s.t.moveLine; ctx.lineWidth = 1; ctx.setLineDash([]);
        ctx.beginPath();
        if(ctx.roundRect) ctx.roundRect(x + 0.5, y + 0.5, w - 1, h - 1, 4); else ctx.rect(x + 0.5, y + 0.5, w - 1, h - 1);
        ctx.fill(); ctx.stroke();
        ctx.fillStyle = s.t.text; ctx.textBaseline = "middle"; ctx.textAlign = "left";
        ctx.fillText(s.text, x + 6, y + h / 2 + 0.5);
        ctx.restore();
        if(geo) geo.box = { x, y, w, h };
      });
    },
  };
  const views = [{ zOrder: () => "bottom", renderer: () => band }, { zOrder: () => "normal", renderer: () => label }];
  return {
    attached(p){ chart = p.chart; request = p.requestUpdate; },
    detached(){ chart = null; request = null; geo = null; },
    updateAllViews(){},
    paneViews: () => views,
    /** What it shows changed: ask the library for a redraw. */
    update(){ if(request) request(); },
    geometry: () => geo,
    /** Test hook: both renderers, in the order the library calls them. */
    renderer: () => ({ draw(t){ band.draw(t); label.draw(t); } }),
  };
}
/** Item 16: the next earnings date after the last bar, as a series primitive drawn by the library
    with the volume series it is attached to (zOrder "normal": over the candles and the volume bars
    its label sits on, under the overlay lines; on the pane's own canvas, so in takeScreenshot's
    image too, which a "top" primitive is not: 4.2 draws those on the crosshair canvas, left out of
    the image), and kept there through a type swap. It draws a dashed vertical line where that
    date's bar would be (D/W/M: `ahead` bars after the last one, events.js barsAhead) and a small
    label "E in 12d" beside it at the bottom of the pane; when that place is past the right edge
    (or on intraday bars, where `ahead` is null) the label alone, pinned at the right edge with a
    "›". `spec()` gives what to draw at draw time ({ahead, lastIdx, text, t: palette} or null), so
    a theme change or the passing days need nothing here. geometry() is what was drawn last, in
    the pane's CSS pixels ({lineX | null, box: {x, y, w, h}} | null), for the hover hit test.
    Item 41: 5.3.0 takes it as it is (attachPrimitive, paneViews, zOrder, renderer.draw: the same shape; parity checked). */
export const EARN_LABEL_H = 17;
export function createEarningsPrimitive(spec){
  let chart = null, request = null, geo = null;
  const renderer = {
    draw(target){
      geo = null;
      const s = chart ? spec() : null;
      if(!s) return;
      const ts = chart.timeScale();
      target.useMediaCoordinateSpace(({ context: ctx, mediaSize: size }) => {
        const W = size.width, H = size.height;
        if(!(W > 0 && H > 0)) return;
        let x = s.ahead == null ? null : ts.logicalToCoordinate(s.lastIdx + s.ahead);
        const pinned = x == null || x > W - 1;
        if(!pinned && x < 0) return;                     // left of the view: nothing of it is seen
        const text = pinned ? s.text + " ›" : s.text;
        ctx.font = `600 11px ${FONT}`;
        const w = Math.ceil(ctx.measureText(text).width) + 12, h = EARN_LABEL_H, y = H - h - 6;
        let bx;
        if(pinned) bx = W - w - 4;
        else {
          ctx.save();
          ctx.strokeStyle = s.t.earnMark; ctx.lineWidth = 1; ctx.setLineDash([4, 4]);
          const px = Math.round(x) + 0.5;
          ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, H); ctx.stroke();
          ctx.restore();
          bx = x + 4 + w <= W - 2 ? x + 4 : x - 4 - w;
        }
        bx = Math.max(2, Math.round(bx));
        ctx.save();
        ctx.fillStyle = withAlpha(s.t.bg, 0.9); ctx.strokeStyle = s.t.earnMark; ctx.lineWidth = 1;
        ctx.beginPath();
        if(ctx.roundRect) ctx.roundRect(bx + 0.5, y + 0.5, w - 1, h - 1, 4); else ctx.rect(bx + 0.5, y + 0.5, w - 1, h - 1);
        ctx.fill(); ctx.stroke();
        ctx.fillStyle = s.t.text; ctx.textBaseline = "middle"; ctx.textAlign = "left";
        ctx.fillText(text, bx + 6, y + h / 2 + 0.5);
        ctx.restore();
        geo = { lineX: pinned ? null : x, box: { x: bx, y, w, h } };
      });
    },
  };
  const views = [{ zOrder: () => "normal", renderer: () => renderer }];
  return {
    attached(p){ chart = p.chart; request = p.requestUpdate; },
    detached(){ chart = null; request = null; geo = null; },
    updateAllViews(){},
    paneViews: () => views,
    /** What it shows changed: ask the library for a redraw. */
    update(){ if(!spec()) geo = null; if(request) request(); },
    geometry: () => geo,
    /** Test hook: the renderer the library would call. */
    renderer: () => renderer,
  };
}
/** Item 34: the speech bubbles of the notes pinned to bars, as a series primitive on the volume series
    (as the next earnings date's: drawn over the candles, on the pane's own canvas, so in the chart image
    too). Each bubble sits over its bar's high with its tail pointing at the bar, two lines of text drawn
    in it, or the count when the bar has several notes. The library has a transparent square marker there
    (applyMarkers), which keeps its place in the stack (news and sells go above it) and in the
    auto-scale's margin. `spec()` gives what to draw at draw time: {marks: [{i, n}], yOf(i), t: palette}
    or null. boxes() = where they were drawn last (the pane's CSS px, `i` = the bar), for the hover
    and click hit tests. Item 41: 5.3.0 takes it as it is (attachPrimitive, paneViews, zOrder, renderer.draw: the same shape; parity checked). */
export const NOTE_BUBBLE = Object.freeze({ w: 17, h: 12, tail: 4, gap: 4, r: 3 });
export function createNotePrimitive(spec){
  let chart = null, request = null, boxes = [];
  const { w, h, tail, gap, r } = NOTE_BUBBLE;
  const renderer = {
    draw(target){
      boxes = [];
      const s = chart ? spec() : null;
      if(!s || !s.marks.length) return;
      const ts = chart.timeScale();
      target.useMediaCoordinateSpace(({ context: ctx, mediaSize: size }) => {
        const W = size.width, H = size.height;
        if(!(W > 0 && H > 0)) return;
        ctx.save();
        for(const m of s.marks){
          const x = ts.logicalToCoordinate(m.i), y = s.yOf(m.i);
          if(x == null || y == null || x < -w || x > W + w || y < 0 || y > H + h) continue;     // off the pane
          const cx = Math.round(x), left = cx - (w - 1) / 2, top = Math.max(2, Math.round(y) - gap - tail - h);
          ctx.fillStyle = s.t.noteMark;
          ctx.beginPath();
          ctx.moveTo(left + r, top);
          ctx.lineTo(left + w - r, top); ctx.quadraticCurveTo(left + w, top, left + w, top + r);
          ctx.lineTo(left + w, top + h - r); ctx.quadraticCurveTo(left + w, top + h, left + w - r, top + h);
          ctx.lineTo(cx + 4, top + h); ctx.lineTo(cx, top + h + tail); ctx.lineTo(cx - 2, top + h);
          ctx.lineTo(left + r, top + h); ctx.quadraticCurveTo(left, top + h, left, top + h - r);
          ctx.lineTo(left, top + r); ctx.quadraticCurveTo(left, top, left + r, top);
          ctx.closePath(); ctx.fill();
          ctx.fillStyle = s.t.bg;
          if(m.n > 1){
            ctx.font = `700 9px ${FONT}`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
            ctx.fillText(m.n > 9 ? "9+" : String(m.n), cx + 0.5, top + h / 2 + 0.5);
          } else { ctx.fillRect(left + 4, top + 4, w - 8, 1); ctx.fillRect(left + 4, top + 7, w - 11, 1); }
          boxes.push({ i: m.i, x: left, y: top, w, h: h + tail });
        }
        ctx.restore();
      });
    },
  };
  const views = [{ zOrder: () => "normal", renderer: () => renderer }];
  return {
    attached(p){ chart = p.chart; request = p.requestUpdate; },
    detached(){ chart = null; request = null; boxes = []; },
    updateAllViews(){},
    paneViews: () => views,
    /** What it shows changed: ask the library for a redraw. */
    update(){ if(!spec()) boxes = []; if(request) request(); },
    boxes: () => boxes,
    /** Test hook: the renderer the library would call. */
    renderer: () => renderer,
  };
}
/** Item 38: the app's own price-axis labels, as a series primitive on the main pane's topmost series (its
    axis labels go to the main price scale; fix round 2: 4.2 paints the pane views series by series in the
    order they were made, so only there are the titles over every line, as the library's own are: hostAxis
    below): the bar countdown under the last price's label, and the label of every price line (the user's
    own lines, alerts, the average cost, the third-party levels, the optional lines), with its title beside
    it in the pane. `spec()` gives what to draw at call time: {list: [{at, text, title, back, ink}], countdown: {at,
    text, back, ink} | null}. A label is at a fixed coordinate (4.2 takes one without it for 0 when it
    aligns its neighbours) clear of the library's own. The views are made again only when what they say
    changed: the library reads them twice a paint (to align, to draw) and knows them by the array's
    identity. Item 41: 5.3.0 takes them as they are, and leaves a label with a fixed coordinate out of its own
    alignment pass (drawn where it says; 4.2 aligned every label), see price-lines.js libAligned. */
export function createAxisPrimitive(spec){
  let chart = null, request = null, views = [], sig = "", titles = [];
  const viewOf = l => ({ coordinate: () => l.at, fixedCoordinate: () => l.at, text: () => l.text, textColor: () => l.ink,
                         backColor: () => l.back, visible: () => true, tickVisible: () => false });
  function read(){
    const s = chart ? spec() : null;
    const all = s ? [...s.list, ...(s.countdown ? [s.countdown] : [])] : [];
    titles = s ? s.list.filter(l => l.title) : [];
    const k = all.map(l => `${l.at}|${l.text}|${l.back}|${l.ink}`).join(";");
    if(k !== sig){ sig = k; views = all.map(viewOf); }
    return views;
  }
  const renderer = {
    draw(target){
      read();
      if(!titles.length) return;
      target.useMediaCoordinateSpace(({ context: ctx, mediaSize: size }) => {
        const W = size.width, h = LABEL_H;
        ctx.save();
        ctx.font = `11px ${FONT}`; ctx.textBaseline = "middle"; ctx.textAlign = "left";
        for(const l of titles){
          const w = titleWidth(ctx, l.title), x = W - w, y = Math.round(l.at - h / 2);
          ctx.fillStyle = l.back;
          ctx.beginPath();
          if(ctx.roundRect) ctx.roundRect(x, y, w, h, [2, 0, 0, 2]); else ctx.rect(x, y, w, h);
          ctx.fill();
          ctx.fillStyle = l.ink;
          ctx.fillText(l.title, x + 4, y + h / 2 + 0.5);
        }
        ctx.restore();
      });
    },
  };
  const paneViews = [{ zOrder: () => "normal", renderer: () => renderer }];
  return {
    attached(p){ chart = p.chart; request = p.requestUpdate; },
    detached(){ chart = null; request = null; },
    updateAllViews(){},
    paneViews: () => paneViews,
    priceAxisViews: () => read(),
    /** What it shows changed: ask the library for a redraw. */
    update(){ if(request) request(); },
    /** Test hooks: the renderer, and the labels the library would read now. */
    renderer: () => renderer,
    labels: () => { read(); return views.map(v => ({ at: v.coordinate(), text: v.text(), back: v.backColor(), ink: v.textColor() })); },
    titles: () => { read(); return titles.map(l => l.title); },
  };
}
/** A sub-pane series over the bars `cs`: the indicator's points `pts` (ascending, each at a bar
    time) plus a whitespace point {time} for every bar without one (the warm-up: RSI 14 bars,
    MACD 25): every series of the chart holds every bar's time, one point per bar index. (Item 41
    part 2: the panes share the chart's one time scale now; the points stay one per bar, which is
    what the trackers' values, the legend and the CSV export are aligned to.) */
export function paneData(cs, pts){
  const out = new Array(cs.length);
  let j = 0;
  for(let i = 0; i < cs.length; i++){
    const t = cs[i].time;
    while(j < pts.length && pts[j].time < t) j++;           // never expected: a point off the bars
    out[i] = j < pts.length && pts[j].time === t ? pts[j++] : { time: t };
  }
  return out;
}
const baseValueOf = meta => meta?.chartPreviousClose ?? meta?.previousClose ?? 0;
const sameList = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const timeKind = cs => cs.length ? typeof cs[0].time : null;

/* ---------------- the chart object ---------------- */
/** A chart view: the main pane and its sub-panes over one model.
    opts.hosts    {main, rsi, macd, col} host elements (a pane host may be missing: no such pane;
                  item 43: `col`, optional, the column holding them: it carries data-max="<pane>"
                  while a sub-pane is maximised, and app.css lays the column out from it).
                  Item 36: a sub-pane is made for each pane instance of model.indicators (any number, in the
                  list's order, then the relative strength's): its host is hosts[key] when there is one (a
                  test's fixed hosts), else hosts.pane(key) makes it (js/chart-instance.js: a .pane.sub
                  [data-pane=key] in the column, with its label); hosts.order(keys) puts the hosts in
                  stacking order, hosts.release(key) takes one away when its pane goes.
    opts.model    an object shaped like state: candles, meta, interval, type, ind, theme, scaleLog, scalePct,
                  scaleIdx, scaleInvert, scaleLock (item 38), totalReturn, timezone, indHidden, paneFolded. The data fields (candles, meta, interval) are read only by setData; the
                  display choices (type, ind, theme, scaleLog, scalePct, totalReturn; item 43: timezone,
                  indHidden; item 44: paneFolded) whenever the view redraws.
    opts.handlers {crosshair(p, paneKey), click(p), rangeChange(); item 44: panesChanged() (a sub-pane
                  host was shown or hidden), sizeObserved() (the main chart was created, or autoSize
                  was turned back on: the library made new size observers); item 23 fix round 2:
                  scaleChanged() (two frames after the main price scale took another mode: log, %);
                  item 35: painted() (the library is painting the main pane: the coordinates are this
                  frame's)} (read at call time, so they can be set later)
    opts.lwc      the lightweight-charts namespace (default: window.LightweightCharts, read when a chart is made)
    opts.raf      requestAnimationFrame replacement (tests)
    opts.palette  (theme, scheme) -> palette (default theme.js chartPalette: css/tokens.css); it must
                  return the same object for the same pair (palettes are compared by identity).
    opts.now      () -> ms, the clock (default Date.now; item 16: the next earnings date vs now).
    Item 16: handlers.marksChanged() is called when the markers drawn (or the next earnings date's
    line) change, so a tooltip over them can follow. */
export function createChartView({ hosts, model, handlers = {}, lwc = null, raf = null, palette: paletteOf = chartPalette, now: clock = null } = {}){
  if(!model || typeof model !== "object") throw new Error("createChartView: a model is required (item 39: no page-wide default)");
  const lib = () => lwc || globalThis.LightweightCharts;
  const frame = fn => (raf || globalThis.requestAnimationFrame)(fn);
  const palette = () => paletteOf(model.theme, model.scheme);
  const nowMs = () => (clock || Date.now)();

  // {chart, el (the .cd-stack the chart lives in), host (hosts.main: the main pane's box), key, subs} — created by the
  // first setData. Item 41 part 2: the ONE chart of this view; every pane below is one of its panes
  let main = null;
  // item 36: pane key (an instance id, or "rs") -> {el (its host: the box over its pane), key, kind: "ind" | "rs", inst,
  // plots, series (part -> series), lines (its line plots), guides, dsig, lsig, made (its host was made by hosts.pane);
  // item 41 part 2: pane (the library's IPaneApi of the chart's pane it is drawn in)}; paneOrder = the keys in stacking
  // order (top to bottom), which is the library's pane order (pane i + 1)
  const panes = {};
  let paneOrder = [];
  let mainSeries = null, mainType = null, volSeries = null;
  // item 36: instance id -> {inst, plots (its line plots), series (one each), dsig, lsig}; ids in drawing order
  // (item 36 part 2: psig, what its series are; prim, its primitive: bands, Ichimoku's spans)
  let overlays = {}, overlayOrder = [];
  // item 36 part 2: the instances drawn on the overlay canvas by a module of their own (the volume profile), by id
  let canvasOrder = [], canvasInsts = {};
  // horizontal drawings' axis labels ([{price, color}]: color null = the theme's --draw). Item 37: the lines themselves
  // are drawn on the drawing overlay by the drawing engine (js/drawings.js), selectable and draggable like every
  // drawing; the axis primitive below still writes each one's price on the axis, in the line's own colour.
  let linePrices = [];
  // item 23: third-party levels handed in by setLevels ({sym, list, sig}; drawn only on that
  // symbol's bars) and their price lines on the main series (kept apart from the drawings' lines)
  let levels = { sym: null, list: [], sig: "" }, levelLines = [], levelScaleSig = "";
  // item 28: a held symbol's average-cost line ({sym, spec: {price, title} | null, sig}; drawn only
  // on that symbol's bars) and its price line on the main series; the user's trades ({sym, items})
  // as buy / sell arrows among the event markers
  let position = { sym: null, spec: null, sig: "" }, posLine = null;
  let trades = { sym: null, items: null };
  // item 30: the alert levels of a symbol ({sym, list: [{id, price, title}], sig}; drawn only on that
  // symbol's bars) and their price lines by alert id (apart from the drawings' and the levels')
  let alertSpec = { sym: null, list: [], sig: "" }, alertPLs = new Map();
  // item 24: the options' implied move of a symbol ({sym, spec: {spot, lo, hi, day, text} | null, sig}), drawn
  // on that symbol's bars only by movePrim; moveAhead: the bars to its expiry, kept per last bar
  let move = { sym: null, spec: null, sig: "" }, moveAhead = { key: "", n: null };
  const movePrim = createMovePrimitive(() => moveSpec());
  // item 38: the optional price lines of a symbol ({sym, list: [{key, set, price, title}], sig}) and
  // their price lines; the real last close on a Heikin-Ashi chart; the bar countdown's text; the
  // labels the app draws itself
  let refSpec = { sym: null, list: [], sig: "" }, refPLs = [], lastLine = null, countdown = null;
  const axisPrim = createAxisPrimitive(() => axisSpec());
  // item 38 fix round 2: the main pane's series in the order they were made (the order they are painted in),
  // and the one the labels ride on (the last: hostAxis)
  let paneSeries = [], axisHost = null;
  // item 38: what the main series draws, by bar index: `bars` itself, or their Heikin-Ashi form
  let drawn = [];
  // item 38: the locked price-to-bar ratio (price units per px times px per bar; null: taken from the next auto-fit)
  // (item 41: no hidden "ghost" series for the markers on an inverted scale any more: see "an inverted scale" below)
  let lockK = null, lockHold = 0, markerR = null;
  // item 38: an invisible price line whose only use is that changing a price line repaints the pane and its
  // axis without a new layout (a primitive's requestUpdate lays everything out again): the countdown's
  // second costs about half that way
  let nudge = null;
  let indCache = {};                             // computed indicator data, rebuilt when candles change
  let trackers = {};                             // item 49: key -> indicators.js tracker behind indCache[key]
  // Item 36 fix round 1: what the last refreshIndicators computed from. `indStale`: bars were derived since
  // (deriveBars: a setData, total return, revised bars), so the indicators, the volume and the markers are another
  // bars' until the next refresh; `indToggles`: the fixed toggles it drew (volume, events, earnings, news). A look
  // change alone skips the refresh only while both still hold (syncIndicators).
  let indStale = true, indToggles = null;
  // Final audit A6: the higher-timeframe bars the loader handed in for the prior-period levels ({symbol, interval
  // ("1d" | "1mo"), bars, asOf} | null: setPeriodRef) and the lookups made of them (per period and rule). Fix round 1:
  // held per interval ("1d" -> rows, "1mo" -> rows), so the monthly rows a W cell of the symbol asked for never take
  // the place of the daily rows this chart's intraday bars read (the loader hands every chart of a symbol each answer)
  const periodRefs = new Map();
  let refLookups = { src: null, map: new Map() }, wantQueued = false, wantSig = null;
  const toggleSig = () => `${indOn("vol") ? 1 : 0}${model.ind?.events ? 1 : 0}${model.ind?.earnings ? 1 : 0}${model.ind?.news ? 1 : 0}`;
  let prec = 2, volData = [], volColors = null, dataKind = null;
  // Everything that describes the data on screen is taken by setData at one moment, never read
  // from the model later: a load that fails after the toolbar or the loader changed the model (no
  // bars, no answer) leaves the chart as it was, and a type swap, a theme change or an indicator
  // toggle keeps drawing that chart (fix rounds 1 and 2).
  // - bars: model.candles as the last setData took them (a live tick merges into that same array);
  // - shownIntraday: whether they are intraday bars (model.interval at that setData), which decides
  //   VWAP, the dividend/split markers and the time axis;
  // - shownEvents: their dividend/split days. setEvents() hands in the events of the bars the next
  //   setData puts on screen (nextEvents); until then the markers keep those of the bars on screen.
  // - raw / bars (item 17): the bars as the loader gave them, and the bars drawn (raw itself, or
  //   their total-return form while trShown); shownInterval: model.interval at that setData.
  let raw = [], bars = [], shownIntraday = false, shownInterval = null;
  let trShown = false, trAdjusted = false;       // item 17: total-return bars drawn; some differ from raw
  // item 19: runs of extended-hours bars in `bars` (extended.js extBands), drawn by bandPrim
  // behind every series; set by every data load (deriveBars) and kept in step by tickBars
  let bands = [];
  // item 35: the overlay (drawings.js) follows every paint of the pane in the same frame: a dragged
  // or re-fitted price scale too, which moves every coordinate and fires no range event
  const bandPrim = createBandPrimitive(() => palette(), () => { if(!disposed) handlers.painted?.(); });
  // #41 fix round 1: the crosshair's horizontal line and label in the main pane while the pointer is on a sub-pane
  const mainMirror = createCrossMirror(() => mirrorSpec("main"));
  let tailTime = null;                          // item 49: the time of the last bar drawn (setData, tickBars)
  // item 51: bar time -> index in `bars` (reindex() on every data load; tickBars adds the bars it
  // appends), and the index of the last bar it covers
  let tIndex = new Map(), tailIdx = -1;
  function reindex(){ tIndex = timeIndex(bars); tailIdx = bars.length - 1; stats.reindexes++; }
  let shownEvents = null, nextEvents = null;     // {events, list (events.js chartEventList)} | null
  /** Item 2: each event's exchange-local day computed once (DST-aware resolver over the event dates, using the meta
      of the same response); item 16: one list in time order, each event with its exchange-local time (events.js). */
  function eventsEntry(ev, meta){
    const ts = [];
    for(const kind of ["dividends", "splits"]) for(const e of Object.values(ev?.[kind] || {})) if(e && Number.isFinite(e.date)) ts.push(e.date);
    return { events: ev, list: chartEventList(ev, offsetFnFor(meta, ts)) };
  }
  // item 16: the symbol of the bars on screen (their meta's, taken by setData), the earnings handed
  // in by setEarnings (drawn only on that symbol's bars), and what applyMarkers last drew:
  // groups (all, unthinned), k (the thinning stride), sig (what setMarkers got), series (on which),
  // byIndex (bar index -> the groups drawn there), byId (marker id -> bar index), and `future`,
  // the next earnings date after the last bar ({item, ahead} | null: the primitive's line and label)
  let shownSym = "", earnings = { sym: null, model: null }, earnCache = { src: null, off: null, val: null };
  // item 25: the bars on screen are a FRED series': its own units are the scale (never percent or indexed, so a value of
  // zero or below never is a base), and the indicators of FRED_OFF, the compare lines and total return are not drawn
  // (their choices are kept for the next symbol)
  let fredShown = false, oneValue = false;       // oneValue: a ratio's bars too: open = close
  const indOn = key => !!model.ind[key] && !(fredShown && FRED_OFF[key]);
  const trWanted = () => !fredShown && trApplies(model.totalReturn, shownInterval);
  // item 21: the headlines handed in by setNews (news-model.js newsMarkItems), drawn only on that
  // symbol's bars, and their exchange-local times for the offset on screen
  let news = { sym: null, items: null }, newsCache = { src: null, off: null, val: null };
  // item 34: the notes pinned to bars, handed in by setNotes (notes-model.js pinItems), drawn only on
  // that symbol's bars; noteSig = the bubbles the primitive shows
  let notes = { sym: null, items: null }, noteSig = "";
  const notePrim = createNotePrimitive(() => noteSpec());
  // item 41 fix round 1: `list` = the markers last handed to the main series' markers plugin (sendMarkers)
  let marks = { groups: [], k: 1, sig: null, series: null, byIndex: new Map(), byId: new Map(), list: [] };
  let future = null, futureSig = "", rangeHint = null;
  const earnPrim = createEarningsPrimitive(() => earnSpec());
  // item 20: compare lines (setCompares), one line series each on the main price scale, drawn over
  // the main series. Each: {sym, ci (colour index), raw (its bars as loaded), interval (theirs: only
  // bars of the interval on screen are drawn), asOf (that answer's regularMarketTime), last (a newer
  // quote {price, ts} for the last point), series, src (raw on the drawn basis: total-return bars
  // while they are shown), vals (its close at each bar on screen, forward-filled; null: none yet)}.
  let cmps = [];
  // item 20: the relative-strength pane: the benchmark's bars ({sym, raw, interval} | null), the
  // ratio and its average over the bars on screen (rsModel), and the bar index they are rebased at
  let rsBench = null, rsData = null, rsBase = -1;
  // The Baseline base level, taken from the meta of the load on screen. A live tick merges its own
  // shorter range's meta into that same object (loader refreshLive), which must not move the base.
  // Item 17: baseRaw is the meta's close before the range; baseValue is it as drawn (in total-return
  // mode scaled by the first bar's factor, so the base sits where the first bars do).
  let baseMeta, baseRaw = 0, baseValue = 0;
  let themeShown = null;                         // the palette the charts were last painted with
  // item 47: the look (prefs.js normLook of model.prefs) the charts were last given, and the
  // watermark options last set on the main chart (JSON: set again only when they differ)
  const lookNow = () => normLook(model.prefs);
  let lookShown = null, wmShown = null, wmVisible = false;
  let wmApi = null;                              // item 41: the main pane's text watermark plugin (createTextWatermark)
  let marksShown = null;                         // item 42: the marker colours the markers were last set with
  let lastColorShown = "";                       // item 42 fix round 1: the main series' priceLineColor ("" = the library's)
  let rangeToken = 0, disposed = false;
  let placed = null;                             // item 27 fix round 2: the last placeRange ({token, range, at, waiting})
  let rangeFrame = false;                        // item 51: a range-change call is already waiting for its frame
  // #17 fix round 2 (pre-existing since the original app): lightweight-charts fires crosshairMove
  // SYNCHRONOUSLY from inside setData/update of a chart whose crosshair is up (the mouse is on it,
  // or a position set by code), i.e. while a data change is half done: the main series already holds
  // the new bars, the panes are emptied (daily <-> intraday) or still hold the old values, and the
  // trackers are the old bars'. The legend and the layout's sync read those values. While a data change
  // is under way (`changing` > 0: inChange below) the events are held, the latest per pane; when the change
  // is done, with every series, the time -> index map and the trackers on the same bars, one is handed on:
  // the one of the pane the pointer is on (`pointerKey`: the pane of the last event outside a change,
  // where only the user moves the crosshair), else the last one held. Item 41 part 2: one chart, so one
  // crosshair; an event names its pane by the library's paneIndex (keyAtIndex).
  let changing = 0, pointerKey = null;
  // item 41 fix round 1: the markers wait for the end of the data change under way (sendMarkers / flushMarkers)
  let markDue = false;
  // final audit A8 fix round 1: the main chart's crosshair is the layout's crosshair sync's (crossTo), not cleared since
  let syncCross = false;
  const held = new Map();                        // paneKey -> the latest event that chart fired during the change
  // #41 fix round 1: where the library's crosshair is ({key: the pane it draws its horizontal line in, time: the bar's};
  // null: none), for the mirrors in the other panes (mirrorSpec): from each event handed on (noteCross) and the sync's crossTo
  let crossAt = null;
  const noteCross = (p, key) => { crossAt = p && p.time != null ? { key, time: p.time } : null; };
  function inChange(fn){
    return (...args) => {
      changing++;
      try{ return fn(...args); }
      finally{
        if(--changing === 0 && markDue) flushMarkers();     // item 41 fix round 1: every series holds the new bars now
        if(changing === 0 && held.size){
          const key = held.has(pointerKey) ? pointerKey : [...held.keys()].pop(), p = held.get(key);
          held.clear();
          if(key === pointerKey && p && p.point) lastCross = { key, p };          // item 41 part 2: the bar under the pointer now
          noteCross(p, key);
          if(!disposed) handlers.crosshair?.(p, key);
        }
      }
    };
  }
  // item 50 measurement hook: when the main series last got its data (performance.now());
  // item 51: how often the time -> index map was rebuilt in full (loads; never a live tick)
  // item 44: synchronous resizes (resizeNow: every frame of a splitter / sidebar drag, a fold, a reset)
  // crossDowns: item 41 part 2, the ticks that took the crosshair down for their batch (crossDown)
  // revisions: item 26 fix round 1; item 41 part 3: revisedPoints (points replaced in place by update(point, true)),
  // revisedSets (a series set again inside a revision), reviseFull (revisions that set every series again)
  const stats = { mainSetDataAt: null, mainSetDataCount: 0, reindexes: 0, syncResizes: 0, revisions: 0, crossDowns: 0,
                  revisedPoints: 0, revisedSets: 0, reviseFull: 0 };

  const paneEntries = () => paneOrder.map(k => panes[k]).filter(Boolean);
  const entries = () => [main, ...paneEntries()].filter(Boolean);
  /* Item 41 part 2: the library's pane of key `key` ("main": pane 0) and its index now (-1: none; a pane's index moves
     when a pane above it goes), and the key of the pane at index `i` (null: none). */
  const paneApi = key => key === "main" ? (main ? main.chart.panes()[0] || null : null) : panes[key]?.pane || null;
  const paneIndexOf = key => { if(key === "main") return main ? 0 : -1; const p = panes[key]?.pane; const i = p ? p.paneIndex() : -1; return Number.isInteger(i) ? i : -1; };
  function keyAtIndex(i){
    if(!Number.isInteger(i) || i < 0 || !main) return null;
    if(i === 0) return "main";
    const k = paneOrder[i - 1];
    if(k && paneIndexOf(k) === i) return k;
    return paneOrder.find(x => paneIndexOf(x) === i) || null;
  }
  /** A row of the library's table that is a separator: its rows are pane, separator, pane ... time axis, a separator a
      single cell over the three columns (separatorKey, separators). */
  const isSepRow = tr => !!tr && tr.children?.length === 1 && Number(tr.firstElementChild?.colSpan) === 3;
  /** Item 41 fix round 1: the library's separators now, top to bottom: [{key: the pane under it, el: its cell}] (the view's
      separators(); [] before the chart, or without a page: a test's fake). The library makes a separator when a pane is
      added and keeps it. */
  function libSeparators(){
    if(!main || disposed) return [];
    const row = main.chart.chartElement?.()?.querySelector?.("tr"), body = row?.parentElement;
    if(!body) return [];
    const out = [];
    Array.prototype.forEach.call(body.children, (tr, i) => {
      if(i % 2 !== 1 || !isSepRow(tr)) return;
      const key = keyAtIndex((i + 1) / 2);
      if(key) out.push({ key, el: tr.firstElementChild });
    });
    return out;
  }
  /* #41 fix round 2 (a checker's finding): the panes js/panes.js lays out at the library's least (2 px) under the pane that
     holds the time axis (the folded panes under the last open one; the panes under a maximised one) and the separator above
     each are collapsed rows of the library's table (data-cd-collapsed, app.css visibility: collapse): they take no room on
     the page, so the axis lies right under that pane's plot as 4.2.0 drew it (they were a covered strip of 3 px each,
     where the price axis' border, the grid's vertical lines and the crosshair's stopped short). A collapsed row keeps its
     cells' sizes (its canvases keep their bitmaps: the library's screenshot and its own layout are unchanged); only the
     page skips it. The library makes a pane's rows in its own frame and keeps a row while it shows another pane after a
     pane above went, so the marks are written at every call (js/panes.js: each layout and each paint followed), an
     attribute only when it changes. */
  let collapsedKeys = [];
  function markCollapsed(){
    if(!main || disposed) return;
    const row = main.chart.chartElement?.()?.querySelector?.("tr"), body = row?.parentElement;
    if(!body) return;
    const on = new Set(collapsedKeys);
    Array.prototype.forEach.call(body.children, (tr, i) => {
      // a pane's row (even index: pane i / 2) or a separator's (the pane under it); the time axis' row names no pane
      const key = i % 2 === 0 ? keyAtIndex(i / 2) : isSepRow(tr) ? keyAtIndex((i + 1) / 2) : null;
      const want = key != null && key !== "main" && on.has(key);
      if(typeof tr.hasAttribute === "function" && tr.hasAttribute("data-cd-collapsed") !== want){
        if(want) tr.setAttribute("data-cd-collapsed", ""); else tr.removeAttribute("data-cd-collapsed");
      }
    });
  }
  function setCollapsed(keys){
    const next = Array.isArray(keys) ? keys.filter(k => k !== "main" && panes[k]) : [];
    if(next.length !== collapsedKeys.length || next.some((k, i) => k !== collapsedKeys[i])) collapsedKeys = next;
    markCollapsed();
  }
  /** The room the collapsed rows leave on the page (each pane's height in the library and its separator's): the time
      axis is that much above the chart's foot. */
  function collapsedHeight(lay){
    if(!lay || !collapsedKeys.length) return 0;
    return collapsedKeys.reduce((s, k) => s + (lay.keys.includes(k) ? (lay.heights[k] || 0) + lay.sep : 0), 0);
  }
  /** Item 41 fix round 2: the library's drag zone in separator cell `td`: its absolutely placed child (the other one, placed
      `fixed`, is the full-page layer the library shows during a drag; app.css finds the zone the same way). */
  const sepZone = td => Array.prototype.find.call(td?.children || [], c => c.style?.position === "absolute") || null;
  /** Every pane's index, top to bottom (the price scales of each: resetScale, the A8 hold). */
  const paneIndexes = () => main ? main.chart.panes().map((p, i) => i) : [];

  /* --- item 43: the display time zone (timezone.js) ---
     Intraday bar times stay exchange-local; the library's formatter hooks show each bar's instant
     (bar.ts) in the chosen zone instead. Exchange mode prints exactly the library's own labels.
     The library caches tick labels by bar time (cleared only by a localization change), so the
     formatters are re-applied whenever what a time means can change: a new mode, and any new bars
     while a converting mode is on (the same shifted time is another instant for another symbol). */
  let shownOffset = null;                        // the exchange offset of the bars on screen (offsetFnFor of their meta)
  const locale = () => globalThis.navigator?.language || "en-US";
  function wallOfTime(t){
    const mode = model.timezone;
    if(!convertsBars(mode)) return t;
    const i = tIndex.get(t), b = i === undefined ? null : bars[i];
    return wallAt(b && Number.isFinite(b.ts) ? b.ts : instantOf(t, shownOffset), mode);
  }
  /** The display-zone wall clock of bar `b` (converting modes). */
  const wallOfBar = b => wallAt(Number.isFinite(b.ts) ? b.ts : instantOf(b.time, shownOffset), model.timezone);
  const DAY = 86400;
  /** Fix rounds 1-2: the library puts a date tick (types 0-2) where the exchange-local date
      changes, so at bar time `t` (display wall clock `wall`) an exchange day starts. The date
      alone is right only where that display date's bars begin AND run on to the next tick; else
      the tick says its time too (dayTimeTick). So: is the bar before it on the same display date
      (the exchange day before ran over the midnight: every whole day of a 24-hour market, and the
      day still forming, whose own bars may not have crossed yet: round 2), or does this exchange
      day have bars on two display dates (round 1; its last bar by binary search, bars are in time
      order)? A time that is not a bar: assume a 24-hour day, i.e. any start but a midnight. */
  function dateTickNeedsTime(t, wall){
    const i = tIndex.get(t);
    if(i === undefined) return wall % DAY !== 0;
    if(i > 0 && sameWallDay(wallOfBar(bars[i - 1]), wall)) return true;
    const end = (Math.floor(t / DAY) + 1) * DAY;
    let lo = i, hi = bars.length - 1;
    while(lo < hi){ const mid = (lo + hi + 1) >> 1; if(bars[mid].time < end) lo = mid; else hi = mid - 1; }
    return !sameWallDay(wall, wallOfBar(bars[lo]));
  }
  const makeFormatters = () => ({
    cross: t => crossLabel(typeof t === "number" ? wallOfTime(t) : t, typeof t === "number", locale()),
    tick: (t, type, loc) => {
      if(typeof t !== "number" || !convertsBars(model.timezone)) return null;   // Exchange, and dates: the library's own
      const wall = wallOfTime(t), lc = loc || locale();
      // fix rounds 1-2: a date tick that is not where its display date's bars begin says its time
      // too; a month / year tick keeps its month's name ("Nov 30 16:00")
      return type <= 2 && dateTickNeedsTime(t, wall) ? dayTimeTick(wall, lc, type) : tickLabel(wall, type, lc);
    },
  });
  /** Fix round 1: live bars that carry the exchange day on screen over a display-zone midnight
      change its date tick's label (the date alone -> "16 16:00"); the library caches tick labels,
      so the formatters are applied again (about once a day, for a 24-hour market in Local / UTC). */
  function noteLiveDayCrossing(from){                 // from: the first new bar's index
    if(!convertsBars(model.timezone)) return;
    for(let k = Math.max(1, from); k < bars.length; k++){
      const a = bars[k - 1], b = bars[k];
      if(Math.floor(a.time / DAY) === Math.floor(b.time / DAY) && !sameWallDay(wallOfBar(a), wallOfBar(b))){ applyTimeDisplay(true); return; }
    }
  }
  let fmt = makeFormatters();
  let tzShown = model.timezone;
  function applyTimeDisplay(force = false){
    if(!force && tzShown === model.timezone) return;
    tzShown = model.timezone;
    fmt = makeFormatters();
    main?.chart.applyOptions({ timeScale:{ tickMarkFormatter: fmt.tick }, localization:{ timeFormatter: fmt.cross } });
  }

  /* --- item 43: a maximised sub-pane (its label's maximise button) ---
     The column carries data-max. Item 41 part 2: the panes are one chart's, so js/panes.js gives the maximised pane the
     panes' whole room through the stretch factors and every other pane the library's least (2 px), which app.css covers
     with the chart's background (#41 fix round 2: the rows of those under it collapsed, setCollapsed, so the time axis
     lies right under it); the library's separators cannot be dragged meanwhile (layout.panes.enableResize). The
     time scale, fitContent and the drawing overlay keep working: one chart. The maximised pane carries the corner mark. */
  let maxKey = null;
  // Item 36 fix round 1: the host that carries .maxed now (not looked up in panes: a pane removed while maximised
  // is gone from panes before setMaximised(null) runs, and the relative strength's fixed #paneRS kept the class)
  let maxEl = null, resizeOn = true;
  /* Item 44: a sub-pane folded to its label (model.paneFolded, js/panes.js lays the column out). Item 41 part 2: its
     library pane is as tall as its label, which covers it (app.css: the folded host's background). */
  const isFolded = key => !!(model.paneFolded && model.paneFolded[key]);
  /* Final audit A9: the corner mark (makeMark) of this chart: one element, in the host of the pane that owns it (the
     main pane, or the maximised sub-pane; item 43's logo ownership), with .on-axis while that host holds the time axis
     (item 41 part 2: the library draws it under its last pane, and js/panes.js makes the last host that much taller), so
     app.css puts it above the axis. Made with the chart when its host is an element of a page (a test's plain host gets
     none), moved only when its owner changes, its class written only when it changes, taken away by dispose. */
  let mark = null, markOwner = null;
  function updateMark(){
    const owner = maxKey && panes[maxKey] ? panes[maxKey] : main;
    markOwner = owner ? owner.key : null;
    const el = owner ? (owner === main ? main.host : owner.el) : null;
    if(!el || typeof el.appendChild !== "function") return;
    if(!mark){ const doc = el.ownerDocument || globalThis.document; if(!doc?.createElement) return; mark = makeMark(doc); }
    if(mark.parentNode !== el) el.appendChild(mark);
    // #41 fix round 1: the time axis is under the last pane that is not folded (js/panes.js axisPlan, 4.2.0's place);
    // #41 fix round 2: while one is maximised, under it (the panes under it collapsed, setCollapsed): it owns the mark
    const keys = paneOrder.filter(k => paneIndexOf(k) > 0);
    let last;
    if(maxKey && owner !== main) last = owner.key;
    else { const open = keys.filter(k => !isFolded(k)); last = open.length ? open[open.length - 1] : "main"; }
    const axis = owner.key === last;
    if(mark.classList.contains("on-axis") !== axis) mark.classList.toggle("on-axis", axis);
  }
  function setMaximised(key){
    const k = key && panes[key] ? key : null, el = k ? panes[k].el || null : null;
    if(k === maxKey && el === maxEl) return;
    const was = maxKey;
    maxKey = k;
    if(hosts.col){ if(k) hosts.col.dataset.max = k; else delete hosts.col.dataset.max; }
    // item 36: the maximised host carries .maxed (app.css: any pane, not only the ones named by id)
    if(el !== maxEl){ maxEl?.classList?.remove("maxed"); el?.classList?.add("maxed"); maxEl = el; }
    // item 41 part 2: no separator drag while a pane is maximised (item 44 hid the splitters then)
    if(main && resizeOn !== !k){ resizeOn = !k; main.chart.applyOptions({ layout:{ panes:{ enableResize: resizeOn } } }); }
    updateTimeAxes();                                      // and the corner mark (final audit A9)
    if(was !== k) handlers.panesChanged?.();               // item 41 part 2: js/panes.js gives the panes their new heights
  }
  /* --- item 41 part 2: the panes' heights ---
     The library shares the panes' room (the chart's height without its separators, 1 px each, and the time axis) among
     the panes by their stretch factors. js/panes.js decides the heights (item 44's rules: model.paneHeights, folds,
     maximise) and hands them in as px (setPaneHeights), each pane's stretch factor its height, so they sum to the room
     and the library lays out exactly those px; paneLayout() says what the library laid out (the hosts follow it). */
  const PANE_DEF_H = 118, PANE_MIN_H = 2;
  function setPaneHeights(map){
    if(!main || disposed || !map) return false;
    let moved = false;
    for(const key of ["main", ...paneOrder]){
      const h = map[key], p = paneApi(key);
      if(!p || !Number.isFinite(h) || h <= 0) continue;
      const f = Math.max(PANE_MIN_H, Math.round(h));
      if(typeof p.getStretchFactor === "function" && p.getStretchFactor() === f) continue;
      p.setStretchFactor(f); moved = true;
    }
    return moved;
  }
  /** A pane just made, before js/panes.js lays the column out (or in a page without it): the default height (118 px)
      out of the main pane's (the library would give a new pane the main pane's stretch factor, half the room). */
  function defaultHeight(p){
    const m = paneApi("main"); if(!m || !p) return;
    const room = typeof m.getHeight === "function" ? m.getHeight() : 0;
    const mf = m.getStretchFactor?.() ?? 1, mainH = room > 0 ? room : 0;
    if(mainH > PANE_DEF_H * 2){ m.setStretchFactor(Math.max(PANE_MIN_H, mainH - PANE_DEF_H)); p.setStretchFactor(PANE_DEF_H); }
    else p.setStretchFactor(Math.max(0.01, mf * 0.35));
  }
  /** What the library laid out: {keys (top to bottom), heights {key: px} (pane plots, as laid out at its last frame),
      axis (the time axis' height), chart {width, height}} or null before the chart. */
  function paneLayout(){
    if(!main || disposed) return null;
    const keys = ["main", ...paneOrder.filter(k => paneIndexOf(k) > 0)], heights = {};
    for(const k of keys){ const p = paneApi(k); heights[k] = p && typeof p.getHeight === "function" ? p.getHeight() : 0; }
    const ts = main.chart.timeScale(), a = typeof ts.height === "function" ? ts.height() : 0, axis = Number.isFinite(a) ? a : 0;
    const height = keys.reduce((s, k) => s + heights[k], 0) + (keys.length - 1) + axis;
    return { keys, heights, axis, sep: 1, height,
             stretch: Object.fromEntries(keys.map(k => [k, paneApi(k)?.getStretchFactor?.() ?? null])) };
  }

  /* --- item 44: resizing without a stale frame ---
     With autoSize the library learns a new host size from its own ResizeObserver and repaints in
     its NEXT animation frame, so for the frame in which a host changed size the old canvases sit
     in the new box (a strip of background, the time axis off its edge) and the drawing overlay,
     redrawn from coordinates the library has not updated yet, is a frame off. While the user drags
     a splitter or the sidebar's edge (js/panes.js, js/sidebar.js) autoSize is turned off and every
     chart is resized and painted synchronously (resize(w, h, true)) in the same frame the layout
     changed, right before the overlay is redrawn; at the end of the drag autoSize is back on (its
     observer then sees the size it already has: nothing to do). A one-off change (a fold, a reset,
     the sidebar collapsed) does the same in one call (resizeNow outside a live resize). */
  let live = false;
  // Turning autoSize on makes the library create its size observers again: tell the host
  // (handlers.sizeObserved), whose overlay observer must come after them (drawings.js reobservePaneSize).
  // Item 41 fix round 1: a resize the app applies (autoSize off) writes the size in px on the library's own container
  // (chartElement(), div.tv-lightweight-charts, overflow hidden), and 5.3.0 never writes it again while autoSize observes
  // the host (its resize skips the container then; 4.2.0 wrote it every time). Left in px, the container kept the last
  // size the app gave it while the canvases followed the host: a window made larger, a pane removed or a 4 -> 1 layout cut
  // off the price axis and the bottom of the chart. With autoSize back on, the container is put back as 5.3.0 makes it
  // for an autoSize chart (100% of its host), so it follows the host as the canvases do.
  // Item 41 part 2: one chart (in the .cd-stack, as tall as the column of panes).
  const setAutoSize = on => {
    if(!main) return;
    const c = main.chart;
    c.applyOptions({ autoSize: on });
    const box = on ? c.chartElement?.() : null;
    if(box && box.style){ box.style.width = "100%"; box.style.height = "100%"; }
    if(on) handlers.sizeObserved?.();
  };
  function resizeNow(){
    if(disposed || !main) return;
    const was = live;
    if(!was) setAutoSize(false);
    const w = main.el.clientWidth, h = main.el.clientHeight;
    if(w > 0 && h > 0) main.chart.resize(w, h, true);
    if(!was) setAutoSize(true);
    stats.syncResizes++;
  }

  /* --- item 43: indicators hidden by their legend eye (model.indHidden): the series stay, not drawn --- */
  const isHidden = key => !!(model.indHidden && model.indHidden[key]);
  /* Item 20 fix round 1: in percent mode lightweight-charts 4.2 rebases EVERY series on the main
     scale to its own first value in view, so an SMA / EMA / BB / VWAP line would start at 0% on the
     price line (or at its first warm-up value) instead of where it is relative to the price, and
     move against the price as the view pans. They cannot be given the main series' base, so the
     price-scale overlays are not drawn while the scale is in percent (compare mode turns it on);
     their legend rows say so (legend.js .lg-note). The panes keep their own scales. */
  const overlayDrawn = key => !isHidden(key) && !rebased();   // item 38: an indexed scale rebases each series too
  const visShown = new WeakMap();                // series -> the `visible` it was last given
  function seriesOf(key){
    if(overlays[key]) return overlays[key].series;
    const p = panes[key]; if(!p) return [];
    return key === "rs" ? [p.series, p.avg] : Object.values(p.series);
  }
  /** Every shown indicator's series drawn or not by model.indHidden (applyOptions only on a change);
      item 20 fix round 1: the overlays not in percent mode either (overlayDrawn), the relative
      strength not while it waits for its benchmark (its placeholder points, rebaseRs). */
  function applyHidden(){
    for(const key of [...overlayOrder, ...paneOrder.filter(k => panes[k])]){
      const vis = overlays[key] ? overlayDrawn(key) : !isHidden(key) && (key !== "rs" || !!rsData) && !cold[key];
      let moved = false;
      for(const s of seriesOf(key)) if((visShown.get(s) ?? true) !== vis){ visShown.set(s, vis); s.applyOptions({ visible: vis }); moved = true; }
      // item 36 part 2: what its primitive draws goes and comes with it (the primitive asks overlayDrawn at draw time)
      if(moved){ overlays[key]?.prim?.update(); panes[key]?.shade?.update(); }
    }
  }

  /* Item 41 part 2: the view's one chart, made in `el` (the .cd-stack in the main pane's host, stackOf), and its two
     subscriptions: the visible range (one time scale for every pane) and the crosshair (one for every pane; an event
     names its pane by the library's paneIndex). Its pane 0 (the main pane) is kept even when it holds no series for a
     moment (a type swap takes the old main series away after the new one is made, but never leaves it to chance). */
  function makeChart(el, host){
    const lw = lib();
    const chart = lw.createChart(el, createOptions(lw, palette(), shownIntraday, { fmt, look: lookShown || lookNow() }));
    try{ chart.panes?.()[0]?.setPreserveEmptyPane?.(true); }catch(err){ /* an older fake */ }
    const e = { chart, el, host, key: "main", subs: [] };
    const onRange = r => {
      if(!r || disposed) return;
      // item 51: one range-change call per frame however many range events came (a pan or zoom fires several)
      if(rangeFrame) return;
      rangeFrame = true;
      // item 20: the relative strength is rebased at the new left edge (only when that bar changed)
      frame(() => { rangeFrame = false; if(disposed) return; rethin(); rebaseRs(false); syncMarkerRadius(); syncLastColor(); handlers.rangeChange?.(); });
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange(onRange);
    e.subs.push(() => chart.timeScale().unsubscribeVisibleLogicalRangeChange(onRange));
    const onCross = p => {
      const key = keyAtIndex(p?.paneIndex ?? 0) || "main";
      if(changing){ held.delete(key); held.set(key, p); return; }     // re-set: the Map's last entry is the latest
      pointerKey = p && p.point ? key : null;
      lastCross = p && p.point ? { key, p } : null;           // item 41 part 2: a tick puts it back there (crossUp)
      noteCross(p, key);                                      // #41 fix round 1: the other panes' mirrors
      handlers.crosshair?.(p, key);
    };
    chart.subscribeCrosshairMove(onCross);
    e.subs.push(() => chart.unsubscribeCrosshairMove(onCross));
    return e;
  }
  /** Item 41 part 2: the element the chart is made in: a `.cd-stack` inside the main pane's host (made once; app.css
      makes it as tall as the column of panes), or the host itself where it is no page element (a test's plain host). */
  function stackOf(host){
    if(!host || typeof host.appendChild !== "function") return host;
    const doc = host.ownerDocument || globalThis.document;
    if(!doc?.createElement) return host;
    let s = [...(host.children || [])].find(c => c.classList?.contains("cd-stack"));
    if(!s){ s = doc.createElement("div"); s.className = "cd-stack"; host.insertBefore(s, host.firstChild || null); }
    return s;
  }
  function drop(e){
    for(const off of e.subs){ try{ off(); }catch(err){} }
    e.subs = [];
    e.chart.remove();
  }

  /* --- main pane --- */
  /** Item 38 fix round 2: every series of the main pane is made and taken away here, so that the labels
      stay on the topmost one (an overlay turned on, a compare added: all made later than the volume bars,
      would be drawn over the titles). */
  function addSeries(kind, options){
    const s = addSeriesTo(main.chart, lib(), kind, options);           // item 41: v5's addSeries(<Kind>Series, options)
    paneSeries.push(s);
    hostAxis();
    return s;
  }
  function dropSeries(s){
    paneSeries = paneSeries.filter(x => x !== s);
    hostAxis();                                            // off the series before it goes
    dropMarkers(s);                                        // item 41: its markers plugin too
    main.chart.removeSeries(s);
  }
  /* Item 41: lightweight-charts 5 draws a series' markers through a plugin (createSeriesMarkers: a primitive on that
     series; 4.2 had series.setMarkers). One per series that carries markers (the main series), made on its first
     markers and detached before its series goes (a type swap makes the next main series its own). The plugin's
     defaults are 4.2's behaviour: the markers take their room in the auto-scale's margins (autoScale) and are drawn
     with the series ("normal"). */
  const markApis = new Map();                              // series -> its markers plugin
  function markersOf(s){
    let api = markApis.get(s);
    if(!api){ api = lib().createSeriesMarkers(s, [], { autoScale: true, zOrder: "normal" }); markApis.set(s, api); }
    return api;
  }
  function dropMarkers(s){
    const api = markApis.get(s);
    if(!api) return;
    markApis.delete(s);
    try{ api.detach(); }catch(err){}
  }
  /* Item 41 fix round 1: 5.3.0's markers plugin turns each marker's time into a bar index when it is handed the markers
     (setMarkers, at once) and again only when ITS OWN series' data changes (at its next paint). When another series of
     the main pane changes the time points (a compare line or an overlay still holding the old bars' times, set after the
     main series in setData: D -> W, BTC-USD -> SPY, an older start), the library re-indexes the series but never tells
     the plugin, whose markers then stay on the old indexes (bars to the right of their own, or past the data) until the
     main series' next update(); 4.2 recalculated every series' markers on each change of the time points. So inside a
     data change (inChange) the markers are handed in only when the change is done, when every series holds the new
     bars (flushMarkers), and a change that gave the main series new bars hands the list in again then, unchanged too
     (setData), so a re-index made in between (a paint) never stays. Outside a change they go at once, as before. */
  function sendMarkers(){
    if(changing > 0){ markDue = true; return; }
    markDue = false;
    const host = marks.series, list = marks.list || [];
    if(disposed || !host || host !== markHost() || (!list.length && !markApis.has(host))) return;
    markersOf(host).setMarkers(list);
  }
  function flushMarkers(){
    markDue = false;
    if(disposed || !mainSeries) return;
    if(marks.series !== markHost()) applyMarkers(true);  // the main series was swapped after the markers were placed
    else sendMarkers();
  }
  function hostAxis(){
    const top = paneSeries[paneSeries.length - 1] || null;
    if(top === axisHost) return;
    axisHost?.detachPrimitive?.(axisPrim);
    axisHost = top;
    top?.attachPrimitive?.(axisPrim);
  }
  function addMainSeries(type){
    const spec = mainSeriesSpec(type, palette(), baseValue, lookShown || lookNow());
    mainSeries = addSeries(spec.kind, spec.options);
    mainType = type;
    lastColorShown = "";                                   // a new series starts with the library's own
    mainSeries.applyOptions({priceFormat:{type:"price", precision:prec, minMove: Math.pow(10,-prec)},
                             autoscaleInfoProvider: levelAutoscale});   // item 23: the levels drawn stay in view
    mainSeries.attachPrimitive?.(bandPrim);                // item 19: the bands ride on the main series
    mainSeries.attachPrimitive?.(movePrim);                // item 24: the implied move's band too
    mainSeries.attachPrimitive?.(mainMirror);              // #41 fix round 1: the crosshair mirrored into the main pane
    lastLine = null; markerR = null;                       // item 38: they belonged to the old series
    deriveDrawn();
    syncLastColor();
    syncMarkerRadius();
  }
  /* --- item 38: what the main series draws --- */
  /** Item 25 fix round 1: a bar with one value (open = close) has no direction of its own: up or down is against the
      value before it, whatever the candles' basis (the Columns of a FRED series or a ratio). */
  let prevLook = null, prevLookOf = null;
  const lookDrawn = () => {
    const look = lookShown || lookNow();
    if(!oneValue || look.candleBasis === "prev") return look;
    if(prevLookOf !== look){ prevLookOf = look; prevLook = { ...look, candleBasis: "prev" }; }
    return prevLook;
  };
  /** The drawn bars of the type on screen (Heikin-Ashi: their own; else the bars themselves). */
  function deriveDrawn(){ drawn = mainType === "ha" ? haBars(bars) : bars; }
  /** Bar i as the main series takes it, with its own colours when its type and the look give any. */
  function pointAt(i, t = palette(), look = lookDrawn(), b = drawn[i]){
    if(!perBar(mainType, look)) return pointFor(mainType, b);
    const op = isCandle(mainType) && look.candleVolume ? volOpacity(bars, i) : 1;
    return pointFor(mainType, b, barColors(mainType, b, i ? drawn[i - 1] : null, t, look, op));
  }
  function mainPoints(){ const t = palette(), look = lookDrawn(); return drawn.map((b, i) => pointAt(i, t, look)); }
  /** The main series' data set again in place (another palette or look for bars that carry their
      colours): the same times, so the view does not move. */
  let loading = false;                                    // inside setData: the series get their (other) bars next
  function recolourBars(){ if(!loading && perBar(mainType, lookDrawn())) mainSeries.setData(mainPoints()); }
  /** Line with markers: the markers' size follows the bar spacing (applied only when it changes). */
  function syncMarkerRadius(){
    if(mainType !== "markers" || !main) return;
    const r = markerRadius(barSpacing());
    if(r !== markerR){ markerR = r; mainSeries.applyOptions({ pointMarkersRadius: r }); }
  }
  /** px between two bars, or null (no bars yet). */
  function barSpacing(){
    const ts = main.chart.timeScale(), a = ts.logicalToCoordinate(0), b = ts.logicalToCoordinate(1);
    return a != null && b != null && b > a ? b - a : null;
  }
  /** The scale counts from the first bar in view (percent, indexed): 4.2 rebases every series on it. */
  const rebased = () => !fredShown && !!(model.scalePct || model.scaleIdx);
  const scaleMode = () => fredShown ? (logOnFred(model) ? "log" : "normal") : model.scalePct ? "pct" : model.scaleIdx ? "idx" : model.scaleLog ? "log" : "normal";
  /** The value the main scale's percent and indexed labels count from (the first bar in view of visible range `r`; null:
      neither mode): axisText's `base`. */
  const axisBase = (r = main.chart.timeScale().getVisibleLogicalRange()) =>
    rebased() && drawn.length ? drawn[Math.min(drawn.length - 1, Math.max(0, Math.floor(r ? r.from : 0)))].close : null;
  /** Item 23: the main series' auto-scale takes in the third-party levels drawn near the bars
      (withLevels), so a toggled-on Target high just above them is on screen, not cut off. */
  /** Item 28: and the average-cost line by the same rule (a cost near the bars comes into view; one
      far below them, e.g. a stock that doubled, stays off screen as any price line would). */
  /** Item 30: and the alert levels drawn (one just above the bars, the usual case, is on screen). */
  /** Item 38: and the optional price lines by the same rule (a 52-week high far over an intraday chart
      stays off screen). */
  const scalePrices = () => [...(levelLines.length ? levels.list.map(l => l.price) : []), ...(posLine && position.spec ? [position.spec.price] : []),
                             ...[...alertPLs.values()].map(pl => pl._cdPrice), ...(refPLs.length ? refSpec.list.map(l => l.price) : []),
                             ...(moveInView() ? [move.spec.lo, move.spec.hi].filter(p => p > 0) : [])];       // item 24: the band, while it is in view
  const levelAutoscale = original => {
    let info = original();
    if(mainType === "columns") info = columnsInfo(info, drawn, main.chart.timeScale().getVisibleLogicalRange());   // item 38
    return lockOn() ? lockedInfo(info) : withLevels(info, scalePrices());
  };
  /* --- item 38: lock price to bar ratio ---
     While it is on (auto and log scales; in percent and indexed the library scales nothing by hand) the
     library keeps auto-scaling, but the main series answers a range of the locked height around the
     middle of the bars in view: a zoom in time zooms the price with it and a trend line keeps its angle.
     Nothing else has a say in the range (freeScale). The ratio is taken from the first auto-fit after it
     was turned on, after a load that fits (another symbol, interval or range), or after a fit; a drag of
     the axis (which turns the library's auto-scaling off) sets it again when it is let go (relock). */
  const lockOn = () => !!model.scaleLock && !rebased();
  const paneH = () => { const h = typeof main.chart.paneSize === "function" ? main.chart.paneSize().height : 0; return h > 0 ? h : 0; };
  const innerH = info => { const m = scaleMargins(lookDrawn()); return paneH() * (1 - m.top - m.bottom) - (info?.margins?.above || 0) - (info?.margins?.below || 0) - 1; };   // 4.2 maps the range onto one px less
  const toScale = p => model.scaleLog ? (p > 0 ? Math.log(p) : NaN) : p;
  const fromScale = v => model.scaleLog ? Math.exp(v) : v;
  function lockedInfo(info){
    const r = info?.priceRange, sp = barSpacing(), H = innerH(info);
    if(!r || !sp || !(H > 0) || lockHold) return info;
    const lo = toScale(r.minValue), hi = toScale(r.maxValue);
    if(!Number.isFinite(lo) || !Number.isFinite(hi)) return info;
    if(lockK == null && hi > lo) lockK = (hi - lo) / H * sp;
    if(lockK == null) return info;
    const c = (lo + hi) / 2, half = lockK * H / sp / 2;
    return { ...info, priceRange: { minValue: fromScale(c - half), maxValue: fromScale(c + half) } };
  }
  /** Other bars are coming: the ratio is taken from their auto-fit once their range is in place (the
      library asks for the auto-scale meanwhile, over the old bars or at the old bar spacing). */
  function holdLock(){
    lockK = null;
    if(!lockOn()) return;
    const token = ++lockSeq;
    lockHold = token;
    frame(() => frame(() => frame(() => { if(!disposed && lockHold === token){ lockHold = 0; lockK = null; refit(); } })));
  }
  let lockSeq = 0;
  /** Every other series on the main price scale: no part in the range while the ratio is locked. */
  const freeScale = original => lockOn() ? null : original();
  /** Item 36 fix round 1: an overlay plot with `scale: false` (pivots' R2, R3, S2, S3) has no say in the range at all. */
  const noScale = () => null;
  const scaleOf = p => p?.scale === false ? noScale : freeScale;
  /** The library reads the auto-scale again at its next paint. */
  function refit(){ if(mainSeries) mainSeries.applyOptions({ autoscaleInfoProvider: levelAutoscale }); }
  /** Fit the price scale to the bars in view (the Fit button, a double click on the axis). */
  function fitPrice(){
    if(!main || disposed) return;
    lockK = null;
    main.chart.priceScale("right").applyOptions({ autoScale: true });
    refit();
    frame(() => frame(() => { if(!disposed) handlers.scaleChanged?.(); }));
  }
  const autoScaled = () => { const o = main.chart.priceScale("right").options; return (typeof o === "function" ? main.chart.priceScale("right").options() : o || {}).autoScale !== false; };
  /** The ratio of the scale as it is on the screen (dragged by hand). */
  function relockFrom(){
    const H = paneH(), sp = barSpacing();
    const a = H > 0 ? mainSeries.coordinateToPrice(0) : null, b = H > 0 ? mainSeries.coordinateToPrice(H - 1) : null;
    if(a != null && b != null && sp){ const d = Math.abs(toScale(a) - toScale(b)); if(d > 0 && Number.isFinite(d)) lockK = d / (H - 1) * sp; }
  }
  /** A drag of the axis ended: with the lock on, its scale becomes the locked ratio. */
  function relock(){
    if(!main || disposed || !lockOn() || autoScaled()) return false;
    relockFrom();
    main.chart.priceScale("right").applyOptions({ autoScale: true });
    refit();
    return true;
  }
  /** The library is told again when the prices taken in change. */
  function syncScalePrices(){
    const ps = scalePrices().join();
    if(mainSeries && ps !== levelScaleSig){ levelScaleSig = ps; mainSeries.applyOptions({ autoscaleInfoProvider: levelAutoscale }); }
  }
  /** Item 38 fix round 1: the bar whose value 4.2 puts on the price axis: the last one of the view's whole
      indexes, which end at ceil(to) (a bar the right edge cuts counts). */
  function labelIdx(){
    const r = main ? main.chart.timeScale().getVisibleLogicalRange() : null, n = bars.length;
    return r ? Math.min(n - 1, Math.max(0, Math.ceil(r.to))) : n - 1;
  }
  /** Item 42 fix round 1: the last-price label in its bar's colour (lastPriceColor); applyOptions only
      when it changes (a live tick that keeps the direction writes nothing). Item 38 fix round 1: the
      bar the label is of, which is not the last one while the chart is scrolled back; 4.2 has one option
      for the label and the last price's line, so where the app names the colour the line is ours. */
  function syncLastColor(){
    if(!mainSeries) return;
    const i = labelIdx();
    const c = lastPriceColor(mainType, palette(), drawn[i], drawn[i - 1] || null, lookDrawn());
    if(c !== lastColorShown){
      const own = mainType !== "ha" && !c !== !lastColorShown ? { priceLineVisible: !c } : {};      // (Heikin-Ashi's never is)
      lastColorShown = c;
      mainSeries.applyOptions({ priceLineColor: c, ...own });
    }
    syncLastLine();
  }
  /** Item 38: the colour of the last price's label and line, whichever way the library comes to it. */
  const lastColor = () => { const n = drawn.length; return lastColorOf(mainType, palette(), drawn[n - 1], drawn[n - 2] || null, lookDrawn(), baseValue); };
  /** Item 38: the last price's dashed line where it is ours, in the last bar's colour: on a Heikin-Ashi
      chart (with the label: the last price is the REAL last close), and where the app names the label's
      colour (syncLastColor). Written only when it changes. */
  function syncLastLine(){
    const ha = mainType === "ha", want = bars.length > 0 && (ha || lastColorShown !== "");
    if(!want){ if(lastLine){ try{ mainSeries.removePriceLine(lastLine.pl); }catch(e){} lastLine = null; } return; }
    const price = bars[bars.length - 1].close, color = lastColor();
    if(!lastLine) lastLine = { price, color, pl: mainSeries.createPriceLine({ price, color, lineWidth: 1, lineStyle: lib().LineStyle.Dashed, axisLabelVisible: ha, title: "" }) };
    else if(lastLine.price !== price || lastLine.color !== color){ lastLine.price = price; lastLine.color = color; lastLine.pl.applyOptions({ price, color }); }
  }
  /* --- item 24: the options' implied move --- */
  const moveShown = () => !!main && !!move.spec && !!shownSym && move.sym === shownSym && bars.length > 1;
  /** How many bars after the last one the expiry's close is (options-model.js barsToExpiry), worked out once
      per last bar, session and (intraday) minute. */
  function moveBars(){
    const n = bars.length, now = shownIntraday ? nowLocal() : 0, r = baseMeta?.currentTradingPeriod?.regular;
    const key = [n, bars[n - 1].time, shownInterval, move.spec.day, r?.start, r?.end, Math.floor(now / 60)].join("|");
    if(moveAhead.key !== key) moveAhead = { key, n: barsToExpiry(bars, shownInterval, move.spec.day, daySession(baseMeta, shownInterval), now) };
    return moveAhead.n;
  }
  /** Some of the band is inside the time range in view. */
  function moveInView(){
    if(!moveShown()) return false;
    const r = main.chart.timeScale().getVisibleLogicalRange(), n = bars.length, ahead = moveBars();
    return !!r && ahead != null && r.to > n - 1 && r.from < n - 1 + ahead + 0.5;
  }
  function moveSpec(){
    if(disposed || !mainSeries || !moveShown()) return null;
    const ahead = moveBars(), y = p => { const v = p > 0 ? mainSeries.priceToCoordinate(p) : null; return v != null && Number.isFinite(v) ? v : null; };
    if(ahead == null) return null;
    const yHi = y(move.spec.hi), yLo = y(move.spec.lo);
    return yHi == null ? null : { lastIdx: bars.length - 1, ahead, yHi, yLo, text: move.spec.text, titles: axisTitles, t: palette() };
  }
  /** What is written in the pane beside the price axis: the lines' titles (the axis primitive's) and the
      compares' names (the library's): [{at, title}]. */
  function axisTitles(){
    const s = axisSpec();
    return s ? [...s.list.filter(l => l.title), ...s.names] : [];
  }
  /* --- item 38: the labels the app draws on the price axis --- */
  /** The last bar is in view, a half of it at least (the label is then its own: labelIdx). */
  function lastInView(){
    const r = main ? main.chart.timeScale().getVisibleLogicalRange() : null;
    return !!r && bars.length > 0 && r.to >= bars.length - 1 - 0.5 && r.from <= bars.length - 1;
  }
  /** What the axis primitive draws now: every price line's label, laid out clear of the library's own (the
      last price, the compares) and of one another, and the bar countdown under the last price's. */
  function axisSpec(){
    if(!main || !mainSeries || !bars.length || disposed) return null;
    const H = paneH();
    if(!(H > 0)) return null;
    const y = p => { const v = mainSeries.priceToCoordinate(p); return v != null && Number.isFinite(v) ? v : null; };
    const t = palette(), n = bars.length, inView = lastInView();
    const r = main.chart.timeScale().getVisibleLogicalRange();
    // the library's own labels: the last price's first (the last bar in view: labelIdx), then the compares'
    const lastIdx = labelIdx();
    const ys = [mainType === "ha" ? y(bars[n - 1].close) : y(drawn[lastIdx].close),
                ...cmps.map(c => { const v = c.series && c.vals ? c.vals[lastIdx] : null; return v == null ? null : c.series.priceToCoordinate(v); })];
    const on = ys[0] != null && ys[0] >= 0 && ys[0] <= H, lib = ys.filter((v, i) => v != null && (i || on));
    // item 41: 5.3.0 splits its labels at the main series' own last value (as drawn: Heikin-Ashi's close on that chart)
    const at = libAligned(lib, H, undefined, y(drawn[lastIdx].close)), lastAt = on ? at[0] : null;
    const names = cmps.filter((c, i) => ys[i + 1] != null).map((c, i) => ({ at: at[i + (on ? 1 : 0)], title: c.sym }));   // item 24: the library writes them in the pane
    const color = lastColor(), cdAt = countdown && inView && on ? countdownAt(at, H) : null;
    const cd = cdAt != null ? { at: cdAt, text: countdown, back: color, ink: libLabelText(color) } : null;
    // ours: the user's own lines, alerts and average cost (always shown), then the levels and optional lines
    const tones = { draw: [t.draw, libLabelText(t.draw)], alert: [t.alertLine, t.alertText], pos: [t.posLine, libLabelText(t.posLine)], ref: [t.levelLabel, t.levelText] };
    // item 37: a line of its own colour has a tone of its own ("draw:#rrggbb"), so only labels of one colour are merged
    const lines = [...linePrices.map((l, i) => ({ key: "line" + i, price: l.price, title: "", tone: l.color ? "draw:" + l.color : "draw", keep: true })),
                   ...[...alertPLs].map(([id, pl]) => ({ key: "alert" + id, price: pl._cdPrice, title: pl._cdTitle || "", tone: "alert", keep: true })),
                   ...(posLine && position.spec ? [{ key: "pos", price: position.spec.price, title: position.spec.title || "", tone: "pos", keep: true }] : []),
                   ...(levelLines.length ? levels.list.map(l => ({ key: l.key, price: l.price, title: l.title, tone: "ref" })) : []),
                   ...(refPLs.length ? refSpec.list.map(l => ({ key: l.key, price: l.price, title: l.title, tone: "ref" })) : []),
                   // item 24: the prices at the band's edges (its words are beside it)
                   ...(moveInView() ? [["moveHi", move.spec.hi], ["moveLo", move.spec.lo]].filter(([, p]) => p > 0).map(([key, price]) => ({ key, price, title: "", tone: "ref" })) : [])];
    if(!lines.length) return { list: [], countdown: cd, names };
    const mode = scaleMode(), base = axisBase(r);
    const list = layoutLabels(lines.map(l => ({ ...l, y: y(l.price) ?? NaN, text: axisText(l.price, mode, base, prec) })),
                              [lastAt ?? NaN, ...(cd ? [cd.at] : []), ...(lastAt == null ? at : at.slice(1))], H)
      .map(l => { const own = l.tone.startsWith("draw:") ? l.tone.slice(5) : null;
                  return own ? { ...l, back: own, ink: libLabelText(own) } : { ...l, back: tones[l.tone][0], ink: tones[l.tone][1] }; });
    return { list, countdown: cd, names };
  }
  /** The optional lines' price lines, for the symbol whose bars are on screen only. */
  function setRefPLs(){
    refPLs.forEach(h => { try{ mainSeries.removePriceLine(h); }catch(e){} });
    refPLs = [];
    if(mainSeries && refSpec.list.length && shownSym && refSpec.sym === shownSym){
      const t = palette(), lw = lib();
      refPLs = refSpec.list.map(l => mainSeries.createPriceLine(refLineOptions(l, t, lw)));
    }
  }
  /* --- item 38: an inverted scale ---
     4.2 put an "aboveBar" marker over the bar's HIGH, which an inverted scale draws at the bottom, so it
     covered the candle; on 4.2 the markers went to a hidden candle series whose highs and lows were swapped.
     Item 41: lightweight-charts 5's markers plugin places them by the screen itself (on an inverted scale
     "aboveBar" takes the bar's low, which is drawn on top), so the markers stay on the main series and there is
     no hidden series any more (on 5.x the swapped one would put them over the candles again). */
  const inverted = () => !!model.scaleInvert;
  const markHost = () => mainSeries;
  /** The y of bar i's upper ("top") or lower edge as drawn on the screen. */
  function edgeY(i, side){
    const b = drawn[i];
    if(!b || !mainSeries) return null;
    if(!isOhlc(mainType)) return mainSeries.priceToCoordinate(b.close);
    return mainSeries.priceToCoordinate((side === "top") !== inverted() ? b.high : b.low);
  }
  function addVolume(){
    volSeries = addSeries("Histogram", { priceScaleId:"vol", priceFormat:{type:"volume"}, lastValueVisible:false, priceLineVisible:false });
    main.chart.priceScale("vol").applyOptions({ scaleMargins:{top:0.82, bottom:0}, visible:false });
    volSeries.setData(volData);
    volSeries.attachPrimitive?.(earnPrim);                 // item 16: the next earnings date, drawn over the volume bars
    volSeries.attachPrimitive?.(notePrim);                 // item 34: the pinned notes' bubbles
    nudge = volSeries.createPriceLine?.({ price: 0, color: NO_COLOR, lineVisible: false, axisLabelVisible: false, title: "" }) || null;
  }
  /** Item 36: instance `inst` as lines on the main price scale (one series per line plot; Bollinger's three). Item 36
      part 2: and its primitive on the first of them when it shades a band or draws lines that are no series
      (Ichimoku's spans and lagging span). */
  function addOverlay(inst){
    const lw = lib(), t = palette();
    const visible = overlayDrawn(inst.id);                 // item 43: the legend eye; item 20: not in percent mode
    const plots = linePlots(inst);
    const series = plots.map(p => { const s = addSeries("Line", { ...plotLineOptions(inst, p, t, lw), visible, autoscaleInfoProvider: scaleOf(p) });
                                    visShown.set(s, visible); return s; });
    const o = overlays[inst.id] = { inst, plots, series, dsig: dataSig(inst), lsig: lookSig(inst), psig: plotSig(inst), prim: null };
    if(series.length && (fillsOf(inst).length || primPlots(inst).length || stepPlots(inst).length)){   // final audit A6: level lines
      const id = inst.id;
      o.prim = createIndicatorPrimitive(() => overlayPrimSpec(id), () => lockOn());
      series[0].attachPrimitive?.(o.prim);
    }
  }
  function removeOverlays(){
    for(const o of Object.values(overlays)){
      if(o.prim){ try{ o.series[0]?.detachPrimitive?.(o.prim); }catch(e){} }     // off the series before it goes
      o.series.forEach(s => { try{ dropSeries(s); }catch(e){} });
    }
    overlays = {}; overlayOrder = [];
  }
  function overlayData(key){
    const o = overlays[key], out = indCache[key];
    if(!o || !out) return;
    // final audit DOCS fix round 1: a line's holes stay holes (breakGaps); round 2: the mark before its last point, as
    // drawn (gapMoved, a live tick)
    o.gaps = o.plots.map((p, i) => { const pts = partOf(out, p.part); if(!pts) return null;
      o.series[i].setData(joinsLine(p) ? breakGaps(pts) : pts); return joinsLine(p) ? tailGap(pts) : null; });
    o.prim?.update();
  }
  /** Item 36 part 2: the values of part `part` of tracker `tr` at logical index j: the aligned values, or for a part the
      tracker draws shifted (Ichimoku) its own array at j - shift (past the last bar too). {at, ahead}. */
  function partAt(tr, part){
    const s = tr.shiftedOf?.(part);
    if(s){ const { arr, shift } = s; return { at: j => { const i = j - shift; return i >= 0 && i < arr.length ? arr[i] ?? null : null; }, ahead: Math.max(0, shift) }; }
    const v = partOf(tr.vals, part);
    return { at: j => v?.[j] ?? null, ahead: 0 };
  }
  /** Item 36 part 2: what overlay `key`'s primitive draws now (null: nothing: hidden, the scale rebased, no values for
      the bars on screen). */
  function overlayPrimSpec(key){
    const o = overlays[key], tr = trackers[key];
    if(!o || !tr || !covers(tr) || !overlayDrawn(key)) return null;
    const t = palette(), inst = o.inst, n = bars.length, a = t.alpha || {};
    const colorOf = slot => plotColor(inst, { slot }, t.ind) || t.line;
    const plots = plotsOf(inst);
    const fills = fillsOf(inst).map(f => {
      const A = partAt(tr, f.a), B = partAt(tr, f.b), alpha = f.sign ? a.indCloud ?? 0.16 : a.indBand ?? 0.08;
      const bSlot = plots.find(p => p.part === f.b)?.slot || f.slot;
      return { at: j => [A.at(j), B.at(j)], last: n - 1 + Math.max(A.ahead, B.ahead), up: withAlpha(colorOf(f.slot), alpha),
               dn: f.sign ? withAlpha(colorOf(bSlot), alpha) : null, sign: !!f.sign };
    });
    const lines = primPlots(inst).map(p => { const P = partAt(tr, p.part);
      return { at: P.at, ahead: P.ahead, color: colorOf(p.slot), width: plotWidth(inst), style: plotStyle(inst, p) }; });
    // final audit A6: the level lines period by period, with their words
    const steps = stepPlots(inst).map(p => ({ at: partAt(tr, p.part).at, color: colorOf(p.slot), width: plotWidth(inst), style: plotStyle(inst, p),
                                              tag: p.tag || p.label || "" }));
    return { n, fills, lines, steps };
  }
  /** Item 36 part 2: what pane `key`'s primitive draws now: its band between two guides shaded, and its line where it is
      beyond them (RSI over 70 in the up colour, under 30 in the down colour), or null. */
  function paneShadeSpec(key){
    const p = panes[key], tr = trackers[key];
    if(!p || p.kind !== "ind" || !tr || !covers(tr) || isHidden(key) || cold[key]) return null;
    const sh = kindOf(p.inst.kind)?.shade; if(!sh) return null;
    const t = palette(), a = t.alpha || {}, first = p.lines[0], v = partOf(tr.vals, first.part);
    const col = plotColor(p.inst, first, t.ind) || t.line;
    return { n: bars.length, levels: { hi: sh.hi, lo: sh.lo, band: withAlpha(col, a.indShade ?? 0.07),
             over: withAlpha(t.up, a.indExtreme ?? 0.22), under: withAlpha(t.down, a.indExtreme ?? 0.22), at: j => v?.[j] ?? null } };
  }
  /** Item 36: an instance's new look (colours, width, style) onto its series in place (no data, no rebuild). */
  function restyle(entry, inst, pane){
    const t = palette(), lw = lib();
    entry.inst = inst; entry.lsig = lookSig(inst);
    if(pane){ for(const p of entry.lines) entry.series[p.part]?.applyOptions(plotLineOptions(inst, p, t, lw, true)); entry.shade?.update(); }
    else { entry.plots.forEach((p, i) => entry.series[i].applyOptions(plotLineOptions(inst, p, t, lw))); entry.prim?.update(); }
  }
  function setLines(){
    // item 37: no price line for a horizontal drawing any more (the overlay draws it); its label stays the axis primitive's
    setAlertLines();
    setRefPLs();                                   // item 38
    setLevelLines();
  }
  /** Item 30: the alert levels' price lines, for the symbol whose bars are on screen only (the
      auto-scale takes them in: syncScalePrices, run by setPosLine after this). */
  function setAlertLines(){
    for(const pl of alertPLs.values()){ try{ mainSeries?.removePriceLine(pl); }catch(e){} }
    alertPLs = new Map();
    if(mainSeries && alertSpec.list.length && shownSym && alertSpec.sym === shownSym){
      const t = palette(), lw = lib();
      for(const a of alertSpec.list){
        const pl = mainSeries.createPriceLine({ ...alertLineOptions(a, t, lw), axisLabelVisible: false });     // item 38: as above
        pl._cdPrice = a.price; pl._cdTitle = a.title;
        alertPLs.set(a.id, pl);
      }
    }
  }
  /** Item 23: the third-party levels' price lines, for the symbol whose bars are on screen only
      (mid-load the previous symbol's bars keep none of the new symbol's levels, and the reverse). */
  function setLevelLines(){
    levelLines.forEach(h => { try{ mainSeries.removePriceLine(h); }catch(e){} });
    levelLines = [];
    if(mainSeries && levels.list.length && shownSym && levels.sym === shownSym){
      const t = palette(), lw = lib();
      levelLines = levels.list.map(l => mainSeries.createPriceLine(levelLineOptions(l, t, lw)));
    }
    // the auto-scale takes them in (levelAutoscale; item 28: with the average cost, setPosLine)
    setPosLine();
  }
  /** Item 28: the average-cost line of the symbol whose bars are on screen (none mid-load for the
      other symbol's bars). A new title (the live % moved) is applied to the same line. */
  function setPosLine(){
    const want = mainSeries && position.spec && shownSym && position.sym === shownSym ? position.spec : null;
    if(!want){ if(posLine){ try{ mainSeries?.removePriceLine(posLine); }catch(e){} posLine = null; } }
    else {
      const o = { ...posLineOptions(want, palette(), lib()), axisLabelVisible: false };                         // item 38: as above
      if(posLine) posLine.applyOptions(o); else posLine = mainSeries.createPriceLine(o);
    }
    syncScalePrices();
  }
  /** Create the main chart on first use; true when it was created by this call. */
  function ensureMain(){
    if(main || disposed) return false;
    themeShown = palette();
    lookShown = lookNow();                 // item 47: the charts and the main series are made with it
    main = makeChart(stackOf(hosts.main), hosts.main);
    resizeOn = true;
    updateMark();                          // final audit A9: the ChartDesk mark in its corner (the axis is its own)
    // item 41 part 2: a click is the main pane's only (a sub-pane's click was no chart's click before: its own chart had none)
    const onClick = p => { if((p?.paneIndex ?? 0) === 0) handlers.click?.(p); };
    const chart = main.chart;
    chart.subscribeClick(onClick);
    main.subs.push(() => chart.unsubscribeClick(onClick));
    addMainSeries(effType());              // item 20: a ratio's candles are a line
    addVolume();
    applyScaleMode();
    applyMargins();                        // item 47: the main price scale's margins
    handlers.sizeObserved?.();             // item 44: drawings.js observes the pane again, after the library's own observer
    return true;
  }
  /** Item 47: the main price scale's top / bottom margins from the look shown. */
  function applyMargins(){ main.chart.priceScale("right").applyOptions({ scaleMargins: scaleMargins(lookShown) }); }
  /** Item 47: the watermark for the bars on screen (symbol, interval) in the palette's colour; the
      library is told only when that changes (a load of another symbol, a theme, the setting). */
  function applyWatermark(){
    if(!main) return;
    const w = watermarkOptions(lookShown || lookNow(), palette(), shownSym || model.symbol, shownInterval);   // item 38: the symbol of the bars on screen
    const key = JSON.stringify(w);
    if(key === wmShown) return;
    const was = wmVisible;
    wmShown = key; wmVisible = w.visible;
    if(!w.visible && !was) return;           // off, and it was not drawn: nothing to tell the library
    // item 41: lightweight-charts 5's text watermark plugin on the main pane, made on the first watermark shown and
    // given new options after that (4.2: the chart option `watermark`)
    if(wmApi) wmApi.applyOptions(w);
    else wmApi = lib().createTextWatermark(main.chart.panes()[0], w);
  }
  /** Item 47: the Settings dialog's look (model.prefs) onto every chart, in place: grid lines and
      crosshair mode, the main scale's margins, candle wicks and borders, the watermark; the right
      offset only when it changed (setting it scrolls the view to the last bar plus the offset).
      No rebuild, no fetch. Returns the look's keys that changed. */
  function applyLook(){
    if(!main || disposed) return [];
    const look = lookNow(), prev = lookShown || look;
    const changed = Object.keys(look).filter(k => look[k] !== prev[k]);
    lookShown = look;
    if(!changed.length) return changed;
    const has = (...ks) => ks.some(k => changed.includes(k));
    const lw = lib();
    if(has("grid", "crosshair")) main.chart.applyOptions(lookOptions(lw, look));
    if(has("rightOffset")){
      const ts = main.chart.timeScale(), r = ts.getVisibleLogicalRange();
      // a view that showed every bar keeps showing every bar (fitted again with the new offset);
      // otherwise the library scrolls to the last bar plus the offset at the same bar spacing
      const fitted = !!r && bars.length > 0 && r.from <= 0.5 && r.to >= bars.length - 1;
      main.chart.applyOptions({ timeScale:{ rightOffset: look.rightOffset } });
      // the library applies the offset at its next frame; a fit asked for now would run before it, so it waits two
      // frames (placeRange)
      if(fitted) placeRange("fit", true);
    }
    if(has("scaleTop", "scaleBottom")) applyMargins();
    // item 38: every candle type; colours by the previous close, volume-weighted bodies
    if(has("candleWicks", "candleBorders", "candleVolume", "candleBasis") && isCandle(mainType)) mainSeries.applyOptions(mainSeriesSpec(mainType, palette(), baseValue, look).options);
    if(has("candleBasis", "candleVolume") && mainSeries){
      const ts = main.chart.timeScale(), r = ts.getVisibleLogicalRange();
      mainSeries.setData(mainPoints());
      syncLastColor();
      if(r) ts.setVisibleLogicalRange(r);
    }
    if(has("watermark")) applyWatermark();
    return changed;
  }

  /* --- sub-panes --- */
  /** Item 36: the host of pane `key`: a fixed one (hosts[key]: a test's, the relative strength's), else one
      hosts.pane(key) makes (js/chart-instance.js); null: no such pane. */
  function hostFor(key){
    if(hosts[key]) return { el: hosts[key], made: false };
    const el = typeof hosts.pane === "function" ? hosts.pane(key) : null;
    return el ? { el, made: true } : null;
  }
  /* Item 41 part 2: a sub-pane is a pane of the view's one chart. Its first series is made at the index after the last
     pane (the library makes that pane), the others in the pane it made (its IPaneApi: `pane`); syncStructure then moves
     it to its place in the stacking order. Its host (`el`) is only the box over it (the label). */
  const newPaneIndex = () => main.chart.panes().length;
  function paneSeries1(e, kind, options){
    const s = addSeriesTo(main.chart, lib(), kind, options, e.pane ? e.pane.paneIndex() : newPaneIndex());
    if(!e.pane){ e.pane = s.getPane(); defaultHeight(e.pane); }
    return s;
  }
  /** The price scale of pane `e` now (a pane's index moves when a pane above it goes: never kept). */
  const paneScale = (e, id = "right") => main.chart.priceScale(id, e === main ? 0 : e.pane.paneIndex());
  /** Item 20: the relative-strength pane (rebased to 100 at the first bar in view: a guide at 100) and its average. */
  function makeRsPane(el){
    const e = { el, key: "rs", kind: "rs", pane: null }, t = palette(), lw = lib();
    e.series = paneSeries1(e, "Line", {color:t.ind.rs, lineWidth:1.6, lastValueVisible:true, priceLineVisible:false});
    e.avg = paneSeries1(e, "Line", {color:t.ind.rsAvg, lineWidth:1.2, lineStyle:lw.LineStyle.Dashed, lastValueVisible:false,
                             priceLineVisible:false, crosshairMarkerVisible:false});
    e.guides = [e.series.createPriceLine({price:100, color:t.cross, lineWidth:1, lineStyle:lw.LineStyle.Dashed, axisLabelVisible:false})];
    paneScale(e).applyOptions({scaleMargins:{top:0.12, bottom:0.08}});
    e.mirror = createCrossMirror(() => mirrorSpec("rs")); e.series.attachPrimitive?.(e.mirror);     // #41 fix round 1
    return e;
  }
  /** Item 36: instance `inst`'s own sub-pane: a series per plot in the kind's order (a histogram: MACD's), its
      guides (RSI's 70 / 30) on the first line, its scale margins. Generic: a new pane kind needs only its kind. */
  function makeIndPane(el, inst){
    const k = kindOf(inst.kind), e = { el, key: inst.id, pane: null }, t = palette(), lw = lib();
    const plots = plotsOf(inst).filter(p => p.type !== "prim");
    e.kind = "ind"; e.inst = inst; e.plots = plots; e.lines = linePlots(inst); e.series = {};
    e.dsig = dataSig(inst); e.lsig = lookSig(inst); e.psig = plotSig(inst); e.fmtPrec = null;
    for(const p of plots){
      e.series[p.part] = (p.type || "line") === "hist" ? paneSeries1(e, "Histogram", {lastValueVisible:false, priceLineVisible:false, ...(p.fmt === "vol" ? { priceFormat: { type: "volume" } } : {})})
                                                      : paneSeries1(e, "Line", plotLineOptions(inst, p, t, lw, true));
    }
    const first = e.series[e.lines[0].part];
    // item 36 part 2: a guide is a level, or {price, style} (RSI's 50 dotted)
    e.guides = (k.guides || []).map(g => first.createPriceLine({price: typeof g === "number" ? g : g.price, color:t.cross, lineWidth:1,
      lineStyle: lineStyleOf(lw, typeof g === "number" ? "dashed" : g.style || "dashed"), axisLabelVisible:false}));
    if(k.margins) paneScale(e).applyOptions({scaleMargins:{top:k.margins.top, bottom:k.margins.bottom}});
    // item 36 part 2: the band between two guides shaded, and the line beyond them (RSI, Stochastic, MFI ...): a primitive
    // on the pane's first series, so it draws in that pane (item 41 part 2: the library's pane of that series)
    if(k.shade){ const id = inst.id; e.shade = createIndicatorPrimitive(() => paneShadeSpec(id)); first.attachPrimitive?.(e.shade); }
    // #41 fix round 1: the crosshair mirrored into this pane at its first line's value, on that line (crossSeries)
    const key = inst.id; e.mirror = createCrossMirror(() => mirrorSpec(key)); first.attachPrimitive?.(e.mirror);
    return e;
  }
  /** Item 36: pane `key` gone: its series taken off the chart (item 41 part 2: the library removes a pane left with no
      series, and the panes under it move up one index), a host made for it taken away. */
  function dropPane(key){
    const p = panes[key]; if(!p) return;
    const list = seriesOf(key);
    if(p.shade){ try{ p.series[p.lines[0].part]?.detachPrimitive?.(p.shade); }catch(err){} }      // off its series before it goes
    if(p.mirror){ try{ crossSeries(key)?.detachPrimitive?.(p.mirror); }catch(err){} }              // #41 fix round 1: so does this
    if(main) for(const s of list){ try{ main.chart.removeSeries(s); }catch(err){} }
    delete panes[key]; delete cold[key];
    if(p.made) hosts.release?.(key); else if(p.el) p.el.hidden = true;
  }
  /** A pane's points while it has no value to show (the relative strength waiting for its benchmark; item 25 fix round 1:
      RSI or MACD with fewer bars than it needs, a yearly series over ten years): whitespace at every bar but for a
      placeholder value at the last one. `cold`: the keys such a pane has now, not drawn meanwhile (applyHidden; the
      relative strength's is rsData). (4.2: never whitespace alone, a whitespace-only pane chart clamped the range it was
      given. Item 41 part 2: the pane is the one chart's; the placeholder stays, the pane's price scale has a value to
      show and its axis label stays off with the line.) */
  const PANE_HOLD = 100, cold = {};
  const paneHold = () => bars.map((b, i) => i === bars.length - 1 ? { time: b.time, value: PANE_HOLD } : { time: b.time });
  /** Item 42: the MACD histogram over the bars on screen, coloured from the palette `t` (item 36: any pane's hist plot;
      item 36 part 2: a volume pane's bars by their direction and relative volume, volPaneColor). */
  function setHist(p, pl, cs, t){
    p.series[pl.part].setData(histPoints(p, pl, cs, t, indCache[p.key], trackers[p.key]));
    p.histColors = histKey(t);
  }
  /** Item 41 part 3: what a pane's hist plot `pl` hands the library over bars `cs` from tracker output `out` / tracker `tr`
      (setHist; reviseBars compares the old output's with the new one's). A volume pane's bar i reads bar i itself (its
      direction) and the tracker's vals at i. */
  function histPoints(p, pl, cs, t, out, tr){
    if(pl.paint === "volume"){
      const v = tr?.vals || {}, hi = p.inst.params?.hi ?? 2;
      return cs.map((b, i) => volPanePoint(b, i, v, hi, t));
    }
    return histData(paneData(cs, partOf(out, pl.part) || []), t);
  }
  const volPanePoint = (b, i, v, hi, t) => ({ time: b.time, value: v.vol?.[i] ?? (b.volume || 0), color: volPaneColor(b, v.rv?.[i], hi, t) });
  /** Item 41 part 3: whether pane `p` has no value to show in tracker output `out` (its first line then holds paneHold). */
  const coldOf = (p, out) => !p.lines.some(pl => (partOf(out, pl.part) || []).some(pt => pt.value !== undefined));
  /** Item 36: pane `key`'s series from its tracker's output over the bars on screen (a whitespace point per bar
      while warming up: paneData; the first line holds paneHold while there is no value at all: item 36 part 2, at no
      bar in any of its lines: a line may have whitespace points of its own, ADX before its smoothing). */
  function paneSetData(key, cs, t){
    const p = panes[key], out = indCache[key];
    if(!p || p.kind !== "ind") return;
    const first = p.lines[0];
    cold[key] = coldOf(p, out);
    for(const pl of p.plots){
      const pts = partOf(out, pl.part) || [];
      if((pl.type || "line") === "hist") setHist(p, pl, cs, t);
      else p.series[pl.part].setData(pl === first && cold[key] ? paneHold() : paneData(cs, pts));
      // item 36 part 2: a value in the symbol's decimals (ATR), told again when the decimals change
      if(pl.fmt === "price" && p.fmtPrec !== prec){ p.series[pl.part].applyOptions({ priceFormat: priceFmt(prec) }); p.fmtPrec = prec; }
    }
    p.shade?.update();
  }
  /** The time axis: times on intraday bars. Item 41 part 2: one chart, whose one time axis the library draws under its
      last pane (the last host holds it: js/panes.js); written only when it changes. */
  let axisShown = null;
  function updateTimeAxes(){
    const sig = String(shownIntraday);
    if(sig !== axisShown){ axisShown = sig; main.chart.applyOptions({timeScale:{visible: true, timeVisible:shownIntraday, secondsVisible:false}}); }
    updateMark();                                          // final audit A9: its owner, above the axis or not
  }

  /* --- data --- */
  /** Full recompute of every shown indicator over the bars on screen (a load, a toggle, or a
      live tick the trackers cannot take). Each indicator's tracker is kept for the next ticks. */
  function refreshIndicators(){
    if(!main) return;
    const cs = bars, t = palette();
    indCache = {}; trackers = {};
    volData = volumeData(cs, indOn("vol"), t); volColors = volKey(t);
    volSeries.setData(volData);
    // item 36: each shown instance's tracker over the bars on screen (indicators.js; its parameters). Item 36 part 2: the
    // tracker and its parameters are the instance's for these bars (VWAP with or without bands; anchored VWAP's bar
    // projected onto them as a drawing's anchor is; pivots' "Auto" period and the volatility's year by the interval;
    // fix round 1: the previous day's levels and the pivots by trade date: a future's day from 18:00 the evening before)
    const ctx = indCtx(cs);
    const run = (key, inst) => runInd(key, inst, cs, ctx);
    for(const key of overlayOrder){ run(key, overlays[key].inst); overlayData(key); }
    // the panes get a point for every bar (whitespace while warming up): see paneData
    for(const key of paneOrder){
      const p = panes[key]; if(!p) continue;
      if(p.kind === "rs") computeRs();                   // item 20
      else { run(key, p.inst); paneSetData(key, cs, t); }
    }
    applyHidden();                                       // item 25 fix round 1: a pane without a value yet, or with its first one
    applyMarkers();
    indStale = false; indToggles = toggleSig();          // fix round 1: what syncIndicators' look-only path checks
  }
  /** The trackers' context for bars `cs` (calcParams' ctx): the interval, the meta, the trade-date rule, the anchor
      projection (item 36 part 2) and (final audit A6) ref(per), the lookup of the higher-timeframe bars handed in. */
  function indCtx(cs){
    let times = null;
    const trade = tradeDateRule(baseMeta);
    return { interval: shownInterval, intraday: shownIntraday, meta: baseMeta, trade, ref: per => refLookup(per, trade),
             project: at => projectAnchor(at, times || (times = cs.map(b => b.time)), shownInterval, { rollWeekend: rollsWeekend(baseMeta) }) };
  }
  function runInd(key, inst, cs, ctx){ const tr = trackers[key] = track(calcOf(inst), cs, calcParamsOf(inst, ctx)); return indCache[key] = tr.out; }
  /* --- final audit A6: the prior-period levels from the daily / monthly bars --- */
  /** The unit of the rows these bars read their prior periods from ("day" intraday, "month" on W, else null). */
  const shownRefUnit = () => fredShown || oneValue ? null : refUnit(shownInterval);
  /** The lookup of the bars handed in for period `per` under trade-date rule `rule` (null: none for these bars: another
      symbol's, another interval's, none handed in, or a period those rows cannot give). A future's US holiday is a day
      CME folds into the next trade date (the lookup trusts the daily rows over the chart's own holiday stub). */
  function refLookup(per, rule){
    const unit = shownRefUnit(), pr = unit ? periodRefs.get(refInterval(unit)) : null;
    if(!unit || !pr || K(pr.symbol) !== shownSym || pr.interval !== refInterval(unit) || !refServes(per, unit)) return null;
    if(refLookups.src !== pr){ refLookups = { src: pr, map: new Map() }; }
    // fix round 1: in total-return mode (item 17: D / W / M, so the monthly rows of a W chart) the rows on the same
    // basis as the bars drawn: each row times its own dividend factor, as the M chart draws its bars (the rows' basis is
    // the chart's while its factors are those they were asked with: periodRefNeed's `basis`, period-ref.js refBasis)
    const tr = trShown && unit === "month";
    const sig = `${per}|${rule ? `${rule.open}|${rule.roll ? 1 : 0}` : "-"}|${tr ? "tr" : "raw"}`;
    if(!refLookups.map.has(sig)){
      const folds = rule && rule.open != null ? n => isUsMarketHoliday(n * 86400) : null;
      refLookups.map.set(sig, periodLookup(tr ? trBars(pr.bars) : pr.bars, { per, unit, rule, asOf: pr.asOf ?? null, folds }));
    }
    return refLookups.map.get(sig);
  }
  /** The overlays whose tracker reads the prior periods (indicator-model.js `periodRef`: the previous day's lines, the
      pivots) shown now, with the period each reads. */
  const refOverlays = () => overlayOrder.map(key => overlays[key]).filter(o => kindOf(o.inst.kind)?.periodRef)
    .map(o => ({ key: o.inst.id, inst: o.inst, per: calcParamsOf(o.inst, { interval: shownInterval }).per }));
  /** What the loader should ask for these bars: null (no level kind that rows can serve here, no bars), or {interval
      ("1d" | "1mo"), unit, per (the longest period), last (the newest bar's unit key under the trade-date rule), from (UTC
      seconds the rows must reach back to), lack (a level's last bar fell back to the chart's own bars because the rows
      lack a period they hold), basis (fix round 1, W only: period-ref.js refBasis of the raw bars: the rows are asked
      again when a dividend went ex since, so total-return mode reads them on the bars' basis)}. */
  function periodRefNeed(){
    const unit = shownRefUnit();
    if(!main || disposed || !unit || !bars.length) return null;
    let per = null;
    for(const o of refOverlays()) if(refServes(o.per, unit) && (per == null || PER_RANK[o.per] > PER_RANK[per])) per = o.per;
    if(!per) return null;
    const rule = tradeDateRule(baseMeta), lack = refOverlays().some(o => trackers[o.key]?.lacking?.());
    const need = { interval: refInterval(unit), unit, per, last: periodKey(bars[bars.length - 1].time, unit, rule), from: refReach(bars[0].time, per), lack };
    if(unit === "month") need.basis = refBasis(raw);
    return need;
  }
  /** Hand in the higher-timeframe bars (`pr` = {symbol, interval, bars, asOf}); the level kinds are computed again when
      they read them. -> true when something drawn changed (the caller renders the legend). Fix round 1: kept per
      interval; rows of an interval these bars do not read (a W cell's monthly rows on an intraday chart) are kept for
      later and change nothing now. */
  function setPeriodRef(pr){
    if(disposed || !pr || !pr.interval || periodRefs.get(pr.interval) === pr) return false;
    periodRefs.set(pr.interval, pr);
    const unit = shownRefUnit();
    if(!main || !bars.length || !unit || refInterval(unit) !== pr.interval) return false;
    let changed = false;
    const ctx = indCtx(bars);
    for(const o of refOverlays()){
      if(!overlays[o.key]) continue;
      runInd(o.key, o.inst, bars, ctx); overlayData(o.key); changed = true;
    }
    return changed;
  }
  /** Tell the app the level kinds on screen want rows (after the instances changed: one added, pivots' period), once,
      after this call stack (never inside a setData). Fix round 1: only when the level kinds' instances changed (their
      ids and parameters, whatever the interval): new bars (a load, a cached paint, a symbol or an interval) are the
      loader's to ask for, after the load or after a cached paint's revalidation (item 50's settle), never here. */
  function wantPeriods(){
    const sig = instancesOf(model).filter(x => kindOf(x.kind)?.periodRef).map(x => `${x.id}:${JSON.stringify(x.params || {})}`).join("|");
    const was = wantSig; wantSig = sig;
    if(was === null || sig === was) return;
    if(wantQueued || !handlers.periodsWanted || !periodRefNeed()) return;
    wantQueued = true;
    Promise.resolve().then(() => { wantQueued = false; if(!disposed) handlers.periodsWanted?.(); });
  }

  /* --- item 20: compare lines --- */
  const sameSym = (a, b) => K(a) === K(b);
  const sameLast = (a, b) => (a?.price ?? null) === (b?.price ?? null) && (a?.ts ?? null) === (b?.ts ?? null);
  /** A compare's bars on the drawn basis, or null when they are not of the interval on screen. */
  const cmpSource = c => fredShown || !c.raw || !c.raw.length || c.interval !== shownInterval ? null : (trShown ? trBars(c.raw) : c.raw);
  /** Its value at the last bar from a newer quote (compare-model.js quoteApplies; the latest bar's
      total-return factor is 1, so the quote is on the drawn basis too). */
  function cmpLastOverride(c){
    const n = bars.length;
    if(n && c.vals && c.last && quoteApplies(c.last, bars[n - 1], c.asOf, shownInterval)) c.vals[n - 1] = c.last.price;
  }
  /** Align a compare on the bars on screen (forward-filled; none for the chart's own symbol). */
  function alignCmp(c){
    c.src = cmpSource(c);
    if(!c.src || !bars.length || sameSym(c.sym, shownSym)){ c.vals = null; return; }
    const idx = alignIndex(bars, c.src, shownIntraday);
    c.vals = new Array(bars.length);
    for(let i = 0; i < bars.length; i++) c.vals[i] = idx[i] >= 0 ? c.src[idx[i]].close : null;
    cmpLastOverride(c);
  }
  const cmpPoint = (c, i) => c.vals && c.vals[i] != null ? { time: bars[i].time, value: c.vals[i] } : { time: bars[i].time };
  /** A compare series gets one point per bar on screen (whitespace before its first bar), so its
      logical indexes are the main series' own. */
  function drawCmp(c){ if(c.series) c.series.setData(c.vals ? bars.map((b, i) => cmpPoint(c, i)) : []); }
  function addCmpSeries(c){ c.series = addSeries("Line", { ...compareSeriesOptions(palette(), c.ci, c.sym), autoscaleInfoProvider: freeScale }); }
  function removeCmpSeries(c){ if(c.series && main){ try{ dropSeries(c.series); }catch(e){} } c.series = null; }
  /** Every compare aligned and drawn again (new bars on screen, another drawn basis). */
  function syncCompares(){
    if(!main) return;
    for(const c of cmps){ if(!c.series) addCmpSeries(c); alignCmp(c); drawCmp(c); }
  }
  /** The compare lines the chart shows: `list` = [{sym, ci, bars, interval, asOf, last}] in order
      (js/compare.js, at each change of its data). Series are added and removed to match; a line is
      aligned and drawn again only when its bars (by identity), interval or answer time changed,
      and only its last point is updated when only its quote did. */
  function setCompares(list){
    if(disposed) return;
    const next = [];
    for(const w of (list || []).filter(x => x && x.sym)){
      let c = cmps.find(x => x.sym === w.sym), fresh = false;
      if(!c){ c = { sym: w.sym, ci: w.ci, raw: null, interval: null, asOf: null, last: null, series: null, src: null, vals: null }; fresh = true; }
      const changed = fresh || c.raw !== (w.bars || null) || c.interval !== (w.interval ?? null) || c.asOf !== (w.asOf ?? null);
      const lastChanged = !sameLast(c.last, w.last), recolor = c.ci !== w.ci;
      c.ci = w.ci; c.raw = w.bars || null; c.interval = w.interval ?? null; c.asOf = w.asOf ?? null; c.last = w.last || null;
      if(main){
        if(!c.series){ addCmpSeries(c); alignCmp(c); drawCmp(c); }
        else {
          if(recolor) c.series.applyOptions(compareSeriesOptions(palette(), c.ci, c.sym));
          if(changed){ alignCmp(c); drawCmp(c); }
          else if(lastChanged) tickCmp(c, bars.length - 1);
        }
      }
      next.push(c);
    }
    for(const c of cmps) if(!next.includes(c)) removeCmpSeries(c);
    cmps = next;
  }
  /** A live tick: the bars from index `from` on take the compare's latest bar at or before each
      (an appended bar is forward-filled), the last one a newer quote; update() only. */
  function tickCmp(c, from){
    const n = bars.length;
    if(!c.series || !c.vals || !c.src || from >= n) return;
    if(c.vals.length > n) c.vals.length = n;
    for(let k = Math.max(0, from); k < n; k++){
      const j = indexAtOrBefore(c.src, bars[k], shownIntraday);
      c.vals[k] = j >= 0 ? c.src[j].close : null;
    }
    cmpLastOverride(c);
    for(let k = Math.max(0, from); k < n; k++) c.series.update(cmpPoint(c, k));
  }

  /* --- item 20: the relative-strength pane --- */
  const rsSource = () => { const b = rsBench; return b && b.raw && b.raw.length && b.interval === shownInterval ? (trShown ? trBars(b.raw) : b.raw) : null; };
  /** The ratio and its average over the bars on screen (none without the benchmark's bars of this interval). */
  function computeRs(){
    const src = rsSource();
    rsData = src && bars.length ? rsModel(bars, src, shownIntraday, RS_AVG) : null;
    rebaseRs(true);
  }
  const rsPoints = vals => bars.map((b, i) => vals[i] == null ? { time: b.time } : { time: b.time, value: vals[i] });
  /** Fix round 1: what the pane holds while it waits for the benchmark's bars (paneHold; the line is
      not drawn meanwhile: applyHidden), a point per bar as every pane. (4.2's own pane chart needed it: an empty one placed
      its own range on its first data, a whitespace-only one clamped the range it was given. Item 41 part 2: the pane is
      the one chart's and shares its time scale; the placeholder stays, the benchmark's values later replace the points at
      the same times without moving the view.) */
  const rsBlank = () => bars.map(b => ({ time: b.time }));
  /** Rebase the pane at the first bar in view with a ratio (setData only when that bar changed, or
      `force`); without one, the placeholder points (paneHold). */
  function rebaseRs(force){
    const p = panes.rs;
    if(!p || !main || disposed) return;
    if(!rsData){
      if(force || rsBase !== -2){ rsBase = -2; trackers.rs = { count: bars.length, vals: { line: [], avg: [] } }; p.series.setData(paneHold()); p.avg.setData(rsBlank()); }
      applyHidden();                                     // fix round 1: the placeholder is not drawn
      return;
    }
    const r = main.chart.timeScale().getVisibleLogicalRange();
    const base = rsBaseIdx(rsData.ratio, r ? r.from : 0);
    if(!force && base === rsBase) return;
    rsBase = base;
    const line = rsRebased(rsData.ratio, rsData.ratio, base), avg = rsRebased(rsData.avg, rsData.ratio, base);
    trackers.rs = { count: bars.length, vals: { line, avg } };
    p.series.setData(rsPoints(line)); p.avg.setData(rsPoints(avg));
    applyHidden();                                       // fix round 1: drawn (again) once it has its values
  }
  /** A live tick on the pane: the ratio again (O(n), no DOM), update() of the touched points while
      the base bar stays (else the whole pane is rebased). */
  function tickRs(from){
    const p = panes.rs;
    if(!p) return;
    const src = rsSource();
    if(!src){
      if(rsData){ computeRs(); return; }
      // fix round 1: still waiting for the benchmark: the touched bars get their points too (the
      // placeholder value, never a whitespace one replacing it at the last bar: the pane's base
      // index moves on with the main chart's, see paneHold)
      const n = bars.length;
      for(let k = Math.max(0, from); k < n; k++){ p.series.update({ time: bars[k].time, value: PANE_HOLD }); p.avg.update({ time: bars[k].time }); }
      if(trackers.rs) trackers.rs.count = n;
      return;
    }
    rsData = rsModel(bars, src, shownIntraday, RS_AVG);
    const r = main.chart.timeScale().getVisibleLogicalRange();
    const base = rsBaseIdx(rsData.ratio, r ? r.from : 0);
    const tr = trackers.rs;
    if(base !== rsBase || base < 0 || base >= from || !tr || !tr.vals.line){ rebaseRs(true); return; }
    const b = rsData.ratio[base], n = bars.length;
    for(let k = Math.max(0, from); k < n; k++){
      const lv = rsData.ratio[k] == null ? null : rsData.ratio[k] / b * 100, av = rsData.avg[k] == null ? null : rsData.avg[k] / b * 100;
      tr.vals.line[k] = lv; tr.vals.avg[k] = av;
      const t = bars[k].time;
      p.series.update(lv == null ? { time: t } : { time: t, value: lv });
      p.avg.update(av == null ? { time: t } : { time: t, value: av });
    }
    tr.count = n;
  }
  /** The benchmark's bars for the pane ({sym, raw, interval} | null; js/compare.js); computed again
      when they changed. Fix round 2: true when the pane's values were computed again (the caller
      repaints the label: nothing else does while the range stays put). */
  function setRsBenchmark(b){
    const next = b && b.raw ? { sym: b.sym, raw: b.raw, interval: b.interval } : null;
    if(next?.raw === rsBench?.raw && next?.interval === rsBench?.interval && next?.sym === rsBench?.sym) return false;
    rsBench = next;
    if(!(panes.rs && main && !disposed)) return false;
    computeRs();
    return true;
  }
  /** Item 20 fix round 2: the index of the first bar on screen at or after time `t` (the first bar
      a tick placed: mergeLive's applied bars are in time order and each replaced the last bar or
      was appended, a repeated time replacing it again), so bars.length when none is. */
  function firstPlaced(t){
    let i = bars.length;
    while(i > 0 && bars[i - 1].time >= t) i--;
    return i;
  }
  /* Final audit A8 / item 41 part 2: a tick's update() calls with the crosshair down. With a crosshair up (the pointer's,
     or one the layout's crosshair sync put there: crossTo) the library runs the crosshair again after every update() of
     a series. On 4.2 that fitted the price scale again each time (A8 held the auto-scale for the batch, 10.5 -> 2.7 ms a
     tick). On 5.3.0 the re-run also hit-tests the crosshair's pane for the hovered object, and that rebuilds each updated
     series' items over ALL its bars and converts the ones in view (measured on AAPL Max D, 11,585 bars, ten indicators:
     a tick's handler 61-68 ms with the pointer on the chart, 3-4 ms off it; 4.2.0: 6.6 ms; the hold changed nothing of
     it). So for the batch the crosshair is taken down (clearCrosshairPosition: nothing to re-run) and put back after it
     at the same bar and the same pixel (setCrosshairPosition, which runs no hit test and fires no event; the price of the
     pixel read on the new bars' scale), and the event the batch's last update() would have handed on is the pointer's
     last one (its bar's values are read by the legend after the change: inChange). 7-8 ms a tick with the pointer on.
     Nothing is held any more: with the crosshair down nothing fits per update(). Taken down only when it can be put back
     (its bar is one of the bars on screen); a crosshair beside the bars (the right offset) keeps its re-runs. */
  let lastCross = null, syncAt = null;           // the pointer's last crosshair event ({key, p}); the sync's crossTo ({time, price})
  function crossDown(){
    if(!main || !mainSeries) return null;
    let c = null;
    if(pointerKey != null && lastCross && lastCross.key === pointerKey && lastCross.p?.point && tIndex.has(lastCross.p.time))
      c = { key: pointerKey, time: lastCross.p.time, y: lastCross.p.point.y, p: lastCross.p };
    else if(syncCross && syncAt && tIndex.has(syncAt.time)) c = { key: "main", time: syncAt.time, price: syncAt.price, sync: true };
    if(!c) return null;
    try{ main.chart.clearCrosshairPosition(); }catch(err){ return null; }
    stats.crossDowns++;
    return c;
  }
  /** The series the crosshair of pane `key` is put back on (the main series; a sub-pane's first line). */
  function crossSeries(key){
    if(key === "main") return mainSeries;
    const p = panes[key];
    return !p ? null : p.kind === "rs" ? p.series : p.series[p.lines?.[0]?.part] || Object.values(p.series || {})[0] || null;
  }
  /* #41 fix round 1: the crosshair mirrored into the panes it is not in (createCrossMirror), as 4.2.0's mirroring put
     each pane's own crosshair: pane `key`'s value at bar i (the main pane: the bar's close; the relative strength: its line;
     an instance pane: its first line; null while it warms up or while its tracker holds other bars' values: covers). */
  function crossValue(key, i){
    if(key === "main") return bars[i]?.close ?? null;
    const p = panes[key];
    if(!p) return null;
    if(p.kind === "rs") return covers(trackers.rs) ? trackers.rs.vals.line[i] ?? null : null;
    const tr = trackers[key];
    return covers(tr) ? partOf(tr.vals, p.lines?.[0]?.part)?.[i] ?? null : null;
  }
  const optsOf = x => (typeof x?.options === "function" ? x.options() : x?.options) || {};
  /** The text of pane `key`'s price-axis label at value v, as its scale writes it: the main pane's (axisText: the price, or
      the percent / indexed value from the first bar in view), a sub-pane's in the format of its first series (the scale's). */
  function crossText(key, v){
    if(key === "main") return axisText(v, scaleMode(), axisBase(), prec);
    const s = paneApi(key)?.getSeries?.()?.[0] || crossSeries(key);
    try{ return typeof s?.priceFormatter === "function" ? s.priceFormatter().format(v) : String(v); }catch(err){ return String(v); }
  }
  /** What pane `key`'s mirror draws now (null: nothing): not in the pane the library draws its crosshair in, not in a pane
      that is not shown (folded, or under a maximised one), not at a bar the pane has no value for. */
  function mirrorSpec(key){
    const at = crossAt;
    if(!at || at.key === key || !main || disposed) return null;
    if(maxKey ? key !== maxKey : key !== "main" && isFolded(key)) return null;
    const i = tIndex.get(at.time), s = crossSeries(key);
    if(i === undefined || !s) return null;
    const v = crossValue(key, i);
    if(v == null || !Number.isFinite(v)) return null;
    const y = s.priceToCoordinate(v);
    if(y == null || !Number.isFinite(y)) return null;
    const look = crossLook(optsOf(main.chart));
    if(!look) return null;
    let tick = false;
    try{ tick = !!optsOf(main.chart.priceScale("right", paneIndexOf(key))).ticksVisible; }catch(err){ tick = false; }
    return { ...look, y, v, tick, text: look.label ? crossText(key, v) : "" };
  }
  function crossUp(c){
    if(!c || disposed || !main) return;
    const s = crossSeries(c.key), i = tIndex.get(c.time);
    let price = c.price ?? null;
    if(price == null && c.sync) price = bars[i]?.close ?? null;
    if(price == null && s && Number.isFinite(c.y)){ try{ price = s.coordinateToPrice(c.y); }catch(err){ price = null; } }
    if(!s || i === undefined || price == null || !Number.isFinite(price)) return;      // left down (its clear event is handed on)
    try{ main.chart.setCrosshairPosition(price, c.time, s); }catch(err){ return; }
    // what is handed on after the change: the pointer's last event (its bar), or for the sync's crosshair nothing (cells.js
    // renders the legend of a cell it crosses itself)
    held.clear();
    if(c.p) held.set(c.key, c.p);
  }
  /** Item 49, a live tick: `applied` = the bars mergeLive put into the bars on screen, in order
      (each replaced the last bar or was appended). The main and volume series get update(); each
      indicator's tracker recomputes only its tail (O(1)) and its last point goes to update()
      too; indCache is updated in place (legend, crosshair). A bar a tracker cannot take (older,
      another time kind) falls back to the full recompute. Markers follow a new daily bar.
      Item 17: `applied` are raw bars (mergeLive put them into raw); in total-return mode each is
      drawn as trBar(b) and placed into the drawn bars the same way (the latest bars' factor is 1,
      so that is normally the same object). */
  function tickBars(applied){
    if(!main || disposed || !applied || !applied.length) return;
    if(model.candles !== raw){ refreshIndicators(); return; }      // not the bars on screen: start over
    const t = palette();
    let appended = false, full = false;
    // item 19: the first bar index this tick touched (mergeLive replaced the last bar or appended)
    const firstTouched = Math.max(0, bars.length - applied.length - 1);
    const tail0 = tailIdx;                                         // item 43 fix round 1: bars after it are new
    // final audit A8 / item 41 part 2: the batch of update() calls with the crosshair down, put back after it (crossDown)
    const down = crossDown();
    try{
    for(const rb of applied){
      const b = trShown ? trBar(rb) : rb;
      if(bars !== raw){                                            // item 17: mirror mergeLive's placement
        const n = bars.length;
        if(n && bars[n - 1].time === b.time) bars[n - 1] = b;
        else if(!n || b.time > bars[n - 1].time) bars.push(b);
      }
      const last = tailTime;
      // item 38: the bar's index (an appended one comes after those this tick placed before it) and,
      // on a Heikin-Ashi chart, its own form from the one before it
      const at = last == null || b.time > last ? tailIdx + 1 : tailIdx;
      if(drawn !== bars) drawn[at] = haBar(b, at ? drawn[at - 1] : null);
      const mp = pointAt(at, t, lookDrawn(), drawn !== bars ? drawn[at] : b);
      mainSeries.update(mp);
      if(indOn("vol")){
        const vp = {time:b.time, value:b.volume||0, color:volColor(b, t)};   // item 19: half opacity in extended hours
        volSeries.update(libPoint(vp));                          // item 41 part 3 fix: vp stays in volData (the main build's DOCS fix round 2: own)
        if(volData.length && volData[volData.length-1].time === b.time) volData[volData.length-1] = vp; else volData.push(vp);
      }
      const isNew = last == null || b.time > last;
      if(isNew){ appended = true; tIndex.set(b.time, ++tailIdx); }   // item 51
      tailTime = b.time;
      if(full) continue;
      for(const key of overlayOrder){
        const r = updateLast(trackers[key], b);
        if(!r){ full = true; break; }
        if(!r.point) continue;
        const o = overlays[key];
        // final audit DOCS fix round 1, round 2: when the trend turns at this bar, or turns back on it, the instance's
        // lines are set again (one setData per turn), so the point before the last carries breakGaps' mark exactly when
        // the tracker has a hole after it; update() cannot recolour an earlier point (gapMoved)
        if(o.plots.some((p, i) => joinsLine(p) && gapMoved(partOf(indCache[key], p.part), o.gaps?.[i]))){ overlayData(key); continue; }
        o.plots.forEach((p, i) => o.series[i].update(libPoint(partOf(r.point, p.part))));      // item 36: each line of the instance (item 41 part 3 fix: a copy)
      }
      if(full) continue;
      // a pane takes every bar: an appended bar still in the warm-up is a whitespace point (paneData)
      const gap = { time: b.time };
      // item 25 fix round 1: one without a value yet keeps its placeholder at the last bar; its first value draws it anew
      const hold = { time: b.time, value: PANE_HOLD };
      // item 36: every instance pane, generically (the last bar only: its tracker's tail, item 51's budget)
      for(const key of paneOrder){
        const p = panes[key]; if(!p || p.kind !== "ind") continue;
        const r = updateLast(trackers[key], b);
        if(!r || (r.point && cold[key])){ full = true; break; }
        const first = p.lines[0];
        for(const pl of p.plots){
          const s = p.series[pl.part], hist = (pl.type || "line") === "hist";
          // item 36 part 2: a volume pane's bar in its direction's colour, solid at a high relative volume
          const pt = r.point && hist && pl.paint === "volume" ? { time: b.time, value: r.point.vol.value ?? (b.volume || 0), color: volPaneColor(b, r.point.rv.value, p.inst.params?.hi ?? 2, t) }
                   : r.point ? (hist ? histPoint(partOf(r.point, pl.part), t) : partOf(r.point, pl.part))
                   : isNew ? (pl === first && cold[key] ? hold : gap) : null;
          if(pt) s.update(libPoint(pt));                         // item 41 part 3 fix: the tracker's point stays in indCache
        }
      }
    }
    // item 36 part 2: what the indicators draw themselves (bands, Ichimoku's spans past the last bar, a pane's shaded
    // levels) follows the new values at the next paint
    if(!full){ for(const key of overlayOrder) overlays[key].prim?.update(); for(const key of paneOrder) panes[key]?.shade?.update(); }
    // item 51: mergeLive only replaces the last bar or appends, so the map now covers every bar; if
    // anything else changed the array, start the map over rather than point at the wrong bar
    if(tailIdx !== bars.length - 1 || (bars.length && bars[tailIdx].time !== tailTime)){ reindex(); deriveDrawn(); }
    if(appended) noteLiveDayCrossing(tail0 + 1);                   // item 43 fix round 1: a date tick may need its time
    syncLastColor();                                               // item 42 fix round 1: the last bar may have turned
    // item 19: a pre-market / after-hours bar extends its band (or starts the next one)
    const nb = updateBands(bands, bars, firstTouched);
    if(!sameBands(nb, bands)){ bands = nb; bandPrim.set(bands); }
    // item 20: the compare lines and the relative strength follow the touched bars (update() only).
    // Fix round 2: from the first bar this tick PLACED, not firstTouched (one bar earlier, right for
    // the bands only): 4.2's update() of a time older than a series' last point throws "Cannot
    // update oldest data", and a real tick re-sends the last bar, so every tick threw out of here
    // while comparing or with RS on (refreshLive swallowed it with the legend and strip renders)
    const firstApplied = firstPlaced(applied[0].time);
    for(const c of cmps) tickCmp(c, firstApplied);
    if(panes.rs && !full) tickRs(firstApplied);
    }finally{ crossUp(down); }
    if(full){ refreshIndicators(); return; }
    // item 16: a new bar can hold an event that was after the last one (the next earnings date
    // now today's bar) and moves the next date's line; set again only when something changed
    if(appended) applyMarkers();
  }
  /** Item 36: the instances drawn on the bars on screen: those of model.indicators shown on their interval (a
      FRED series: not the kinds that need more than a close). */
  const fredOk = x => !(fredShown && fredWhy(x.kind, FRED_OFF));
  const drawnOverlays = () => overlayInstances(instancesOf(model), shownInterval, shownIntraday).filter(fredOk);
  const drawnPanes = () => paneInstances(instancesOf(model), shownInterval, shownIntraday).filter(fredOk);
  const drawnCanvas = () => canvasInstances(instancesOf(model), shownInterval, shownIntraday).filter(fredOk);
  /** Item 36: the overlay series and sub-panes made to match the instance list (and the relative strength's toggle).
      Returns {structure, data, look}: whether series or panes came or went, an instance's values changed (kind,
      parameters), only its look did (applied here in place). Item 36 part 2: an instance whose series change with a
      parameter (VWAP's bands) is made again (plotSig); the canvas instances (the volume profile) are listed. */
  function syncStructure(){
    let structure = false, data = false, look = false;
    const wantC = drawnCanvas(), cids = wantC.map(x => x.id);
    if(!sameList(cids, canvasOrder) || wantC.some(x => canvasInsts[x.id] && dataSig(canvasInsts[x.id]) !== dataSig(x))) structure = true;
    if(wantC.some(x => canvasInsts[x.id] && lookSig(canvasInsts[x.id]) !== lookSig(x))) look = true;
    canvasOrder = cids; canvasInsts = Object.fromEntries(wantC.map(x => [x.id, x]));
    const want = drawnOverlays();
    const ids = want.map(x => x.id), same = sameList(ids, overlayOrder) && want.every(x => overlays[x.id]?.inst.kind === x.kind && overlays[x.id]?.psig === plotSig(x));
    if(!same){ removeOverlays(); want.forEach(addOverlay); overlayOrder = ids; structure = true; }
    else for(const x of want){
      const o = overlays[x.id];
      if(o.dsig !== dataSig(x)){ o.inst = x; o.dsig = dataSig(x); data = true; }
      if(o.lsig !== lookSig(x)){ restyle(o, x, false); look = true; }
      o.inst = x;
    }
    // the panes: the instances' in list order, then the relative strength's
    const wantPanes = drawnPanes(), keys = wantPanes.map(x => x.id);
    if(indOn("rs") && (hosts.rs || typeof hosts.pane === "function")) keys.push("rs");
    let panesChanged = false;
    for(const key of Object.keys(panes)) if(!keys.includes(key) || (key !== "rs" && (panes[key].inst.kind !== wantPanes.find(x => x.id === key).kind
                                                                                     || panes[key].psig !== plotSig(wantPanes.find(x => x.id === key))))){
      dropPane(key); panesChanged = true;
    }
    const order = [];
    for(const key of keys){
      // a made host that is no longer the one the column has (the page was replaced: a test's) is the pane's box from
      // now on (item 41 part 2: the pane itself is the chart's, whatever box is laid over it)
      if(panes[key]?.made && typeof hosts.pane === "function"){ const el = hosts.pane(key); if(el && el !== panes[key].el){ panes[key].el = el; panesChanged = true; } }
      if(!panes[key]){
        const h = hostFor(key); if(!h) continue;
        const inst = key === "rs" ? null : wantPanes.find(x => x.id === key);
        panes[key] = key === "rs" ? makeRsPane(h.el) : makeIndPane(h.el, inst);
        panes[key].made = h.made;
        panesChanged = true;
      } else if(key !== "rs"){
        const p = panes[key], x = wantPanes.find(y => y.id === key);
        if(p.dsig !== dataSig(x)){ p.inst = x; p.dsig = dataSig(x); data = true; }
        if(p.lsig !== lookSig(x)){ restyle(p, x, true); look = true; }
        p.inst = x;
      }
      order.push(key);
    }
    if(!sameList(order, paneOrder)){ paneOrder = order; panesChanged = true; }
    // item 41 part 2: the library's panes in the stacking order (pane i + 1 is paneOrder[i]; a pane made now went last)
    paneOrder.forEach((key, i) => { const p = panes[key].pane; if(p && p.paneIndex() !== i + 1){ p.moveTo(i + 1); panesChanged = true; } });
    for(const key of paneOrder){ const el = panes[key].el; if(el && el.hidden){ el.hidden = false; panesChanged = true; } }
    // the fixed hosts of panes that are not shown (a test's rsi / macd, the relative strength's) stay hidden
    for(const key of ["rsi", "macd", "rs"]) if(hosts[key] && !panes[key] && !hosts[key].hidden){ hosts[key].hidden = true; panesChanged = true; }
    if(panesChanged){ hosts.order?.(paneOrder); structure = true; }
    // item 44: a pane opened or closed: js/panes.js gives it its height (and its splitter) before the
    // library's next frame
    if(panesChanged) handlers.panesChanged?.();
    if(maxKey && !panes[maxKey]) setMaximised(null);      // item 43: the maximised pane was removed
    else if(maxKey) setMaximised(maxKey);                 // item 36 fix round 1: drawn again on another host: .maxed moves to it
    return { structure, data, look };
  }
  /** Bring the overlay series and sub-panes in line with the model's instances and toggles, then refresh their data.
      Item 36: a change of look alone (the settings dialog's colour, width, style) is applied in place, nothing
      recomputed; anything else (and a call with nothing changed, as before) recomputes every indicator.
      Fix round 1: "alone" means nothing else waits for a recompute either: not new bars (setData relies on this call
      for the indicators, the volume and the markers of the bars it just drew: a Reset or an Import that only took a
      picked colour away, with another symbol's bars, kept the old bars' values) and not a fixed toggle changed in the
      same sync (another tab's document turning volume off and recolouring a line). */
  function syncIndicators(){
    if(!main) return;
    const c = syncStructure();
    if(c.look && !c.structure && !c.data && !indStale && indToggles === toggleSig()){ applyHidden(); return; }
    updateTimeAxes();
    applyHidden();                                         // item 43: hidden indicators stay undrawn
    refreshIndicators();
    wantPeriods();                                         // final audit A6: a level kind added may want the daily bars
    // Item 41 part 2: section 2's pitfall 3 is gone with the separate pane charts: a new pane is a pane of this chart,
    // whose one time scale its first setData leaves where it is (it holds the bars' times already), so there is no range
    // to put back (measured on 5.3.0: the visible range is the same before and after a pane is added and filled).
  }
  /* --- item 16: event markers --- */
  const K = s => String(s ?? "").toUpperCase();
  /** The earnings handed in for the symbol on screen, each with its exchange-local time (`local`,
      through the offset of the bars on screen), or null (none, or another symbol's). */
  function earningsShown(){
    const m = earnings.model;
    if(!m || earnings.sym !== shownSym || !shownSym) return null;
    if(earnCache.src === m && earnCache.off === shownOffset) return earnCache.val;
    const off = shownOffset || (() => 0);
    const loc = x => ({ ...x, local: x.ts + (off(x.ts) || 0) });
    const val = { past: (m.past || []).map(loc), next: m.next ? loc(m.next) : null, divRate: m.divRate ?? null };
    earnCache = { src: m, off: shownOffset, val };
    return val;
  }
  /** Item 21: the headlines handed in for the symbol on screen, each with its exchange-local time,
      or null (none, or another symbol's). */
  function newsShown(){
    const list = news.items;
    if(!list || news.sym !== shownSym || !shownSym) return null;
    if(newsCache.src === list && newsCache.off === shownOffset) return newsCache.val;
    const off = shownOffset || (() => 0);
    const val = list.map(x => ({ ...x, local: x.ts + (off(x.ts) || 0) }));
    newsCache = { src: list, off: shownOffset, val };
    return val;
  }
  /** Exchange-local seconds now (the next earnings date's days), through the offset of the bars on screen. */
  function nowLocal(){
    const s = Math.floor(nowMs() / 1000), off = shownOffset || (() => 0);
    return s + (off(s) || 0);
  }
  /** The regular session's open and close (seconds after exchange-local midnight) from the meta on
      screen, for "before the open" / "after the close" (events.js sessionWord). */
  function sessionOfMeta(){
    const r = baseMeta?.currentTradingPeriod?.regular;
    if(!r || !Number.isFinite(r.start) || !Number.isFinite(r.end)) return null;
    const o = Number.isFinite(r.gmtoffset) ? r.gmtoffset : 0, d = 86400;
    return { open: (((r.start + o) % d) + d) % d, close: (((r.end + o) % d) + d) % d };
  }
  const tipCtx = () => ({ currency: baseMeta?.currency || "USD", session: sessionOfMeta(), nowLocal: nowLocal(),
                          wall: wallOfTime });                                                     // item 34: an intraday pin's time
  /** The visible bar indexes [from, to] the thinning counts in: the range a load just asked for
      (rangeHint, until the library has applied it), else the range on screen, else every bar. */
  function visibleIdx(){
    const r = rangeHint || (main ? main.chart.timeScale().getVisibleLogicalRange() : null);
    return r ? [Math.floor(r.from), Math.ceil(r.to)] : [0, bars.length - 1];
  }
  /** Draw the markers of the bars on screen: their dividends / splits (model.ind.events) and the
      symbol's earnings (model.ind.earnings): placed on their bars (events.js placeOnBars: every
      interval), one per bar and kind, thinned for the visible range, in the palette's colours;
      the dividends' yield at the time from the RAW closes. setMarkers only when what is drawn
      changed (`force`, or another main series). The next earnings date after now becomes the
      primitive's line (future); one that has passed without results is an "E" on its bar. */
  function applyMarkers(force = false){
    if(!mainSeries) return;
    const t = palette(), n = bars.length;
    marksShown = markKey(t);
    let groups = [], fut = null;
    if(n){
      const items = [];
      if(model.ind.events && shownEvents?.list) items.push(...shownEvents.list);
      const er = model.ind.earnings ? earningsShown() : null;
      if(er){
        items.push(...er.past);
        if(er.next){ if(er.next.local > nowLocal()) fut = er.next; else items.push(er.next); }
      }
      // item 21: the chart symbol's headlines; those after the last bar (a weekend's) on the last bar
      const nw = model.ind.news ? newsShown() : null;
      if(nw) items.push(...newsPlace(nw, bars[n - 1].time));
      // item 28: the user's buys and sells of the symbol on screen (never thinned: events.js thinned)
      if(trades.items && trades.sym === shownSym && shownSym) items.push(...trades.items);
      // item 34: the notes pinned to bars of the symbol on screen
      if(notes.items && notes.sym === shownSym && shownSym) items.push(...notePlace(notes.items, bars, shownIntraday, shownInterval, rollsWeekend(baseMeta)));
      const placed = placeOnBars(items, bars, shownIntraday, shownInterval);
      const divs = placed.filter(x => x.kind === "div");
      if(divs.length){
        const ys = dividendYields(divs, raw, earningsShown()?.divRate ?? null, Math.floor(nowMs() / 1000));
        divs.forEach((d, k) => { d.yield = ys[k]; });
      }
      groups = groupMarks(placed);
    }
    const [from, to] = visibleIdx();
    const k = groups.length ? thinStride(groups, from, to, THIN_MAX, marks.k) : 1;
    const drawn = thinned(groups, k);
    const byIndex = new Map(), byId = new Map();
    const list = drawn.map(g => {
      const time = bars[g.i].time, id = `ev:${g.kind}:${time}`;
      let at = byIndex.get(g.i); if(!at) byIndex.set(g.i, at = []);
      at.push(g); byId.set(id, g.i);
      // item 21: news over the bar (markSide), the rest under it as before; item 28: trade arrows
      // item 34: a note's marker is only the room of its bubble (notePrim draws it)
      const shape = markShape(g.kind), note = g.kind === "note";
      return { time, position: markSide(g.kind) === "above" ? "aboveBar" : "belowBar", color: note ? NO_COLOR : t[markColorKey(g)], shape,
               text: KIND_TEXT[g.kind], size: shape === "circle" ? 0.9 : note ? NOTE_ROOM : 1, id };
    });
    const sig = list.map(m => `${m.time}|${m.text}|${m.color}|${m.shape}`).join(",");
    const host = markHost(), was = marks.series;           // item 41: always the main series (a swap makes another)
    const changed = force || sig !== marks.sig || host !== was;
    marks = { groups, k, sig, series: host, byIndex, byId, list: changed ? list : marks.list };
    // the next earnings date: its bar's place after the last bar (D/W/M), or the right edge (intraday)
    future = fut ? { item: fut, ahead: shownIntraday ? null : barsAhead(bars[n - 1].time, dateStr(fut.local), shownInterval) } : null;
    const fs = future ? `${future.item.ts}|${future.ahead}|${n}` : "";
    const futChanged = fs !== futureSig;
    if(futChanged){ futureSig = fs; earnPrim.update(); }
    if(changed){
      // item 41: through the series' markers plugin (createSeriesMarkers); a series that is no longer the host had its
      // plugin detached when it went (dropSeries)
      if(was && was !== host && markApis.has(was)) markersOf(was).setMarkers([]);
      sendMarkers();                                     // fix round 1: inside a data change, when it is done
    }
    const bs = groups.filter(g => g.kind === "note").map(g => `${g.i}:${g.items.length}`).join();   // item 34
    if(bs !== noteSig){ noteSig = bs; notePrim.update(); }
    if(changed || futChanged) handlers.marksChanged?.();
  }
  /** Item 34: what the notes' primitive draws now, or null. */
  function noteSpec(){
    if(!main || !mainSeries || !bars.length || !noteSig) return null;
    const list = marks.groups.filter(g => g.kind === "note").map(g => ({ i: g.i, n: g.items.length }));
    return { marks: list, t: palette(), yOf: i => edgeY(i, "top") };          // item 38: the bar's upper edge as drawn
  }
  /** Item 34: the bar whose bubble is at pane (x, y), within `tol` px, or -1 (the last drawn wins). */
  function noteBar(x, y, tol = 1){
    if(!noteSig) return -1;
    const bs = notePrim.boxes();
    for(let k = bs.length - 1; k >= 0; k--){
      const b = bs[k];
      if(x >= b.x - tol && x <= b.x + b.w + tol && y >= b.y - tol && y <= b.y + b.h + tol) return b.i;
    }
    return -1;
  }
  /** A range change: the dividend markers thinned again only when the stride changes. */
  function rethin(){
    rangeHint = null;
    if(!main || !mainSeries || !marks.groups.length) return;
    const [from, to] = visibleIdx();
    if(thinStride(marks.groups, from, to, THIN_MAX, marks.k) !== marks.k) applyMarkers();
  }
  /** What the earnings primitive draws now: the next date's place and words, or null. */
  function earnSpec(){
    if(!future || !main || !bars.length || !model.ind.earnings) return null;
    return { ahead: future.ahead, lastIdx: bars.length - 1, text: earnLabel(daysUntil(future.item.local, nowLocal())), t: palette() };
  }
  /** The tooltip for a crosshair event `p` on the main pane ({time, point, hoveredObjectId}):
      {key, x, y, lines: [{main, sub}]} or null. The next earnings date's label or line (within
      4 px); else the markers of one bar: the one the library reports under the pointer
      (hoveredObjectId = a marker's id), or the bar at the crosshair's time (one map lookup) when it
      has markers and the pointer is at or below that bar (where its markers are drawn). */
  function eventHit(p){
    if(!main || disposed || !p || !p.point || !bars.length) return null;
    const pt = p.point, geo = future && model.ind.earnings ? earnPrim.geometry() : null;
    if(geo){
      const b = geo.box;
      const inBox = pt.x >= b.x - 3 && pt.x <= b.x + b.w + 3 && pt.y >= b.y - 3 && pt.y <= b.y + b.h + 3;
      if(inBox || (geo.lineX != null && Math.abs(pt.x - geo.lineX) <= 4))
        return { key: "next|" + futureSig, x: pt.x, y: pt.y, lines: [tipLine(future.item, tipCtx())] };
    }
    if(!marks.byIndex.size) return null;
    const ts = main.chart.timeScale();
    // item 34: on a note's bubble, whichever bar the crosshair snapped to (a bubble is wider than a dense bar)
    const nb = noteBar(pt.x, pt.y);
    if(nb >= 0 && marks.byIndex.has(nb)){
      const gs = marks.byIndex.get(nb).filter(g => markSide(g.kind) === "above");
      if(gs.length) return { key: `bar|${nb}|above|${marks.sig}`, x: ts.timeToCoordinate(bars[nb].time) ?? pt.x, y: pt.y, lines: tipLines(gs, tipCtx()), note: true };
    }
    // the D / S / E markers are drawn under their bar: the pointer counts at or below the bar's low
    // (the close for line / area types), never over the candle or the empty chart above it. Item 21:
    // the N markers are drawn over it: at or above the bar's high (the close for line types). `hit`
    // = the groups of bar j on the pointer's side, or null
    // item 38: the bar as drawn (Heikin-Ashi's own, an inverted scale's upside down)
    const yAt = (j, edge) => edgeY(j, edge === "low" ? "bottom" : "top");
    let side = "below";
    const groupsAt = j => {
      const gs = marks.byIndex.get(j);
      if(!gs) return null;
      const below = gs.filter(g => markSide(g.kind) !== "above"), above = gs.filter(g => markSide(g.kind) === "above");
      if(below.length){ const y = yAt(j, "low"); if(y == null || pt.y >= y - 4){ side = "below"; return below; } }
      if(above.length){ const y = yAt(j, "high"); if(y == null || pt.y <= y + 4){ side = "above"; return above; } }
      return null;
    };
    const underBar = j => !!groupsAt(j);
    let i = -1, hit = null;
    if(p.time != null){
      const j = tIndex.get(p.time);
      if(j !== undefined && marks.byIndex.has(j) && (hit = groupsAt(j))) i = j;
    }
    // the library's own hit on a marker's shape or letter: on dense bars a marker is wider than its
    // bar, so the crosshair can snap to the bar beside it. Measured in 4.2: hoveredObjectId is the
    // object under the PREVIOUS mouse position (one event late), so it counts only when that
    // marker is still under the pointer now: its bar within 12 px of the pointer across, and (fix
    // round 1) the pointer at or below that bar as on the time path, so one move straight up off
    // a marker hides its tooltip at once. Item 41: 5.3.0's markers plugin answers the hit test for
    // the position of the event itself (measured: onto the marker its id, one move straight up off
    // it null, back on its id); the check stays, as a cross-check that costs nothing
    if(i < 0 && p.hoveredObjectId != null && marks.byId.has(p.hoveredObjectId)){
      const j = marks.byId.get(p.hoveredObjectId), x = ts.timeToCoordinate(bars[j].time);
      if(x != null && Math.abs(x - pt.x) <= 12 && underBar(j)){ i = j; hit = groupsAt(j); }
    }
    if(i < 0 || !hit) return null;
    return { key: `bar|${i}|${side}|${marks.sig}`, x: ts.timeToCoordinate(bars[i].time) ?? pt.x, y: pt.y,
             lines: tipLines(hit, tipCtx()) };
  }
  /** Lay out the visible range after new data. "fit" = fitContent, {from,to} = exactly that
      logical range, null = leave it. A chart that already has its size gets it at once (no frame
      at the old zoom); every chart gets it again after two frames, because a chart or pane made
      just now learns its size from autoSize a frame later (section 2, pitfall 1). A later call
      cancels a pending one.
      Item 27 fix round 2: the placement is kept (`placed`, read by placement()) with the visible range the library
      shows for it, read in the frame after each apply: 4.2 takes a range at the chart's next frame, whose callback the
      call asks for (so it runs before the read asked after it). A chart made by this setData gets its range only two
      frames later, so a range read in the next frame is the library's own first range, not the one placed. */
  function placeRange(range, created, once = false){
    const token = ++rangeToken;
    if(!range) return;
    const rec = placed = { token, range, at: null, waiting: false };
    const apply = () => {
      if(disposed || token !== rangeToken || !main) return;
      const ts = main.chart.timeScale();
      if(range === "fit") ts.fitContent(); else ts.setVisibleLogicalRange(range);
      rec.at = null;
      frame(() => { if(!disposed && main && token === rangeToken) rec.at = main.chart.timeScale().getVisibleLogicalRange(); });
    };
    if(!created) apply();
    // item 18: a prepend's range is placed once: again two frames later it would take back what a drag in
    // progress moved meanwhile (the chart exists and has its size: pitfall 1 does not apply)
    if(!once || created){ rec.waiting = true; frame(() => frame(() => { rec.waiting = false; apply(); })); }
  }

  /* --- item 40: moving by keys --- */
  /* The library takes a range at its next frame and answers with the old one until then, so several keys inside one
     frame go on from what was asked last. Item 41 part 2: one chart, one time scale: the range is given once (no pane
     to give it to, none to echo it back). */
  let keyRange = null;                                    // asked for and not drawn yet
  function moveBy(fn){
    if(!main || disposed || !bars.length) return false;
    const ts = main.chart.timeScale(), r = keyRange || ts.getVisibleLogicalRange();
    if(!r) return false;
    const to = fn(r);
    if(!to || (to.from === r.from && to.to === r.to)) return false;
    keyRange = to;
    ts.setVisibleLogicalRange(to);
    frame(() => { if(keyRange === to) keyRange = null; });
    return true;
  }

  /* --- scale --- */
  let scaleModeShown = null, invertShown = false, lockShown = false;
  function applyScaleMode(){
    if(!main) return;
    const m = lib().PriceScaleMode;
    // item 38: indexed to 100; inverted
    const mode = { pct: m.Percentage, idx: m.IndexedTo100, log: m.Logarithmic, normal: m.Normal }[scaleMode()];
    const inv = inverted(), lock = lockOn();
    main.chart.priceScale("right").applyOptions(inv !== invertShown ? { mode, invertScale: inv } : { mode });
    if(inv !== invertShown){
      invertShown = inv;
      applyMarkers(true);                                // the markers' place on the screen turns over
      if(noteSig) notePrim.update();
      frame(() => frame(() => { if(!disposed) handlers.scaleChanged?.(); }));
    }
    if(lock !== lockShown || (lock && scaleModeShown !== null && mode !== scaleModeShown)){
      lockShown = lock; lockK = null;                    // the ratio is taken from the next auto-fit of this scale
      if(lock){
        if(!autoScaled()) relockFrom();
        main.chart.priceScale("right").applyOptions({ autoScale: true });
      }
      refit();
      for(const key of overlayOrder){ const o = overlays[key]; o.series.forEach((s, i) => s.applyOptions({ autoscaleInfoProvider: scaleOf(o.plots[i]) })); }
      for(const c of cmps) c.series?.applyOptions({ autoscaleInfoProvider: freeScale });
    }
    applyHidden();                                       // item 20 fix round 1: no overlays in percent mode
    // item 23 fix round 2: another mode re-maps every price, and the library re-fits on its next
    // frame; whatever is drawn from priceToY (the trend-line overlay) is told two frames later, as
    // after a chart-type swap. The time range does not move, so rangeChange is not fired for it.
    if(scaleModeShown !== null && mode !== scaleModeShown)
      frame(() => frame(() => { if(!disposed) handlers.scaleChanged?.(); }));
    scaleModeShown = mode;
  }

  /* --- chart type --- */
  /** Replace the main series by one of `type`. With `withData` the new series gets the bars on
      screen before the old one goes, so the time scale never empties. Volume and overlays are
      re-added after it because series draw in creation order: they stay on top of the candles,
      exactly as in a freshly built chart. Price lines move to the new series. */
  function swapMain(type, withData){
    const old = mainSeries;
    old.detachPrimitive?.(bandPrim);                       // item 19: it moves to the new main series
    old.detachPrimitive?.(movePrim);                       // item 24
    old.detachPrimitive?.(mainMirror);                     // #41 fix round 1
    addMainSeries(type);
    if(withData) mainSeries.setData(mainPoints());
    levelLines = []; posLine = null;                    // they belonged to the old series (item 23: the levels; item 28's)
    refPLs = [];                                          // item 38: the optional lines' too
    alertPLs = new Map();                                 // item 30: the alert levels' too
    dropSeries(old);
    volSeries.detachPrimitive?.(earnPrim);                 // item 16: it moves to the new volume series
    volSeries.detachPrimitive?.(notePrim);                 // item 34: so does this
    dropSeries(volSeries); addVolume();
    const keys = overlayOrder, insts = keys.map(k => overlays[k].inst); removeOverlays(); insts.forEach(addOverlay); overlayOrder = keys;
    if(withData){ keys.forEach(overlayData); applyMarkers(true); }   // item 16: the new series has none yet
    // item 20: the compare lines stay over the main series (series draw in creation order)
    for(const c of cmps){ removeCmpSeries(c); addCmpSeries(c); if(withData) drawCmp(c); }
    setLines();
  }
  /** Item 20: the type the main series is drawn with for the bars on screen (a ratio: no candles). */
  const effType = () => drawnType(model.type, shownSym || model.symbol);
  /** Chart-type change: swap the main series from the bars on screen; the visible range is kept
      (re-imposed at once and after two frames: the only place a series swap needs it). */
  function setType(type = model.type){
    type = drawnType(type, shownSym || model.symbol);        // item 20
    if(!main || disposed || type === mainType) return;
    const ts = main.chart.timeScale(), r = ts.getVisibleLogicalRange();
    swapMain(type, true);
    if(r){ ts.setVisibleLogicalRange(r); placeRange(r, false); }
  }

  /* --- total-return mode (item 17) --- */
  /** The bars to draw from raw: as traded, or (`tr`) total-return.js trBars(raw); the base value
      as drawn; the time -> index map over them. */
  function deriveBars(tr){
    trShown = tr;
    bars = tr ? trBars(raw) : raw;
    indStale = true;                                      // item 36 fix round 1: the indicators are the old bars' until refreshed
    trAdjusted = tr && hasAdjustment(raw);
    baseValue = baseRaw * (tr && raw.length ? trFactor(raw[0]) : 1);
    reindex();
    deriveDrawn();                                        // item 38
    tailTime = bars.length ? bars[bars.length - 1].time : null;
    // item 19: the extended-hours bands of these bars (none on regular-only bars: nothing is left over)
    bands = extBands(bars);
    bandPrim.set(bands);
  }
  /** Show the bars on screen in the mode model.totalReturn asks for (it changes daily and longer
      bars only). They are derived again from raw, the bars the last setData took: a load still in
      flight has not put its bars on screen, and its own setData applies the mode. Every series
      and indicator gets the new prices; the visible range is kept exactly (re-imposed at once and
      after two frames, as setType does). `force`: derive again although the mode is unchanged
      (raw's dividend factors changed: loader.js refreshLive after a dividend went ex).
      `resetScale`: the price scales auto-fit the new prices (a toggle; a factor fix keeps a scale
      the user dragged). Returns true when the bars drawn changed. */
  function applyTotalReturn({ force = false, resetScale = true } = {}){
    if(!main || disposed) return false;
    const want = trWanted();
    if(want === trShown && !(force && want)) return false;
    const ts = main.chart.timeScale(), r = ts.getVisibleLogicalRange();
    deriveBars(want);
    if(mainType === "baseline") mainSeries.applyOptions({baseValue:{type:"price", price: baseValue}});
    if(resetScale){ lockK = null; autoScaleAll(); }
    mainSeries.setData(mainPoints());
    syncLastColor();
    refreshIndicators();
    syncCompares();                                      // item 20: the compare lines on the same basis
    if(r){ ts.setVisibleLogicalRange(r); placeRange(r, false); }
    return true;
  }
  /** Every pane's right price scale back to auto-scale (item 41 part 2: one chart, each pane's own scale by its index). */
  function autoScaleAll(){ for(const i of paneIndexes()){ try{ main.chart.priceScale("right", i).applyOptions({autoScale:true}); }catch(err){ /* a pane without one */ } } }
  /** Item 17, a live answer on the bars on screen (loader.js refreshLive, before its "nothing new"
      check; fix round 2 moved it here so it is tested with the drawing): `fresh` = the live range's
      bars, parsed. When a dividend went ex since these bars were loaded, fresh carries the new
      factors: the raw bars take them (total-return.js alignLiveFactors, in place in model.candles,
      as mergeLive works) and, while total-return bars are drawn, those are derived again with the
      range and a dragged price scale kept (forced: the mode itself is unchanged). Without that every
      bar before the last one stays on the old basis, and the last loaded bar (which mergeLive then
      replaces with its new factor) shows a fake drop of the dividend's size. Daily and longer bars
      only; nothing when the model's bars are not the ones on screen. Returns the raw bars changed. */
  function takeLiveFactors(fresh){
    if(!main || disposed || shownIntraday || !raw.length || model.candles !== raw) return 0;
    const n = alignLiveFactors(raw, fresh);
    if(n) applyTotalReturn({ force: true, resetScale: false });
    return n;
  }
  /** Item 26 fix round 1: bars before the last one changed in place in model.candles (Yahoo's own rows of bars the
      Coinbase stream closed: loader.js refreshLive, stream-model.js settleClosed; at most once a poll: every 30 s while
      the stream delivers). The bars' number and times are those on screen, so the library keeps the same logical range
      in view and a dragged price scale as it is; the compare lines are aligned by time and stay. Nothing when the
      model's bars are not the ones on screen. -> true when drawn again. (4.2's update() took the last bar only, so every
      series was set again from the bars; on 5.x see below.) */
  /* Item 41 part 3 (the item 26 fix round 1 Deferred piece): on 5.x the bars from `from` on (the first one settleClosed
     changed; loader.js hands it in) are replaced where they are drawn, with `series.update(point, true)` (5.x's
     historical update: the point of that time replaced in place, no time point added, the series' other points and the
     time scale untouched), instead of setData of every series (4.2's update() took the last bar only):
     - the main series and the volume: every point from `from` to the last bar (a bar's point reads that bar and the ones
       before it: its colour by the bar before (item 38), its volume opacity over the bars before, Heikin-Ashi's
       recursion), recomputed from the bars on screen;
     - each indicator: its tracker recomputed over the bars on screen (the maths; the trackers carry on for the next
       ticks), and only the points that differ from the ones drawn (the old tracker output, which tickBars kept equal to
       the series; for an overlay's lines breakGaps of it, as they are drawn: #41 merge, so a revision that opens or
       closes a hole hands over the point before it with or without GAP_COLOR) handed over: an average's few points at
       and after `from`, a shifted part's (Ichimoku's lagging line)
       26 bars before too; a volume pane's bars from `from` on (they read the bars' direction);
     - the relative strength: the ratio again, the points from `from` on, while its base bar (the first in view) stays.
     A series whose points differ in more than REVISE_MAX places, or whose points no longer line up (another number of
     points, another time), is set again (setData) as before; so is everything when there is no `from` (an older caller),
     when the library merges bars on this chart now (5.1+'s data conflation, zoomed far out: it refuses a historical
     update, see conflating) or when an update throws. The batch runs with the crosshair down (tickBars' crossDown: 5.x
     hit-tests a standing crosshair after each update). stats.revisions counts the revisions (one per settled poll, as
     before), stats.revisedPoints the points replaced in place, stats.revisedSets the series set again. */
  const REVISE_MAX = 64;
  function reviseBars(from){
    if(!main || disposed || !raw.length || model.candles !== raw) return false;
    const n = raw.length;
    if(!(Number.isInteger(from) && from >= 0 && from < n) || bars.length !== n || conflating()) return reviseAll();
    const down = crossDown();
    let ok = false;
    try{ reviseFrom(from); ok = true; }
    catch(err){ /* an update the library refused: everything set again below */ }
    finally{ crossUp(down); }
    if(!ok) return reviseAll();
    stats.revisions++;
    return true;
  }
  /** Every series set again from the bars (4.2's way; the fallback). */
  function reviseAll(){
    deriveBars(trShown);
    mainSeries.setData(mainPoints());
    syncLastColor();
    refreshIndicators();                                  // the volume, the overlays, the panes and the markers
    stats.revisions++; stats.reviseFull++;
    return true;
  }
  /** Whether the library conflates (merges) bars on this chart now: 5.1+'s `timeScale.enableConflation`, below one bar per
      physical pixel (times `conflationThresholdFactor`), where 5.3.0 throws on a historical update. */
  function conflating(){
    let o = null;
    try{ const op = main.chart.options; o = (typeof op === "function" ? op.call(main.chart) : op)?.timeScale; }catch(err){ return false; }
    if(!o || !o.enableConflation) return false;
    const sp = barSpacing(), dpr = globalThis.devicePixelRatio || 1;
    return sp == null || sp < (o.conflationThresholdFactor ?? 1) / dpr;
  }
  /** Points of series `s` revised in place where `nw` differs from `old` (both one array per series, as set); setData
      when they do not line up or too many differ. */
  function revisePoints(s, old, nw){
    if(!s || !nw) return;
    if(!old || old.length !== nw.length){ s.setData(nw); stats.revisedSets++; return; }
    const at = [];
    for(let i = 0; i < nw.length; i++){
      const a = old[i], b = nw[i];
      if(a === b) continue;
      if(!a || !b || a.time !== b.time){ s.setData(nw); stats.revisedSets++; return; }
      if(!samePoint(a, b)) at.push(i);
    }
    if(at.length > REVISE_MAX){ s.setData(nw); stats.revisedSets++; return; }
    for(const i of at) s.update(libPoint(nw[i]), true);   // item 41 part 3 fix: nw's points stay in indCache
    stats.revisedPoints += at.length;
  }
  function reviseFrom(from){
    const n = bars.length, t = palette(), look = lookDrawn();
    deriveBars(trShown);                                  // the drawn bars (Heikin-Ashi, total return), the bands
    for(let i = from; i < n; i++) mainSeries.update(pointAt(i, t, look), true);
    stats.revisedPoints += n - from;
    if(indOn("vol") && volData.length === n){
      for(let i = from; i < n; i++){ const b = bars[i], vp = { time: b.time, value: b.volume || 0, color: volColor(b, t) }; volData[i] = vp; volSeries.update(libPoint(vp), true); }
      stats.revisedPoints += n - from;
    } else if(indOn("vol")){ volData = volumeData(bars, true, t); volColors = volKey(t); volSeries.setData(volData); stats.revisedSets++; }
    syncLastColor();
    // the indicators: the trackers again over the bars on screen; the series take the points that changed
    const wasCache = indCache, wasTrackers = trackers;
    indCache = {}; trackers = {};
    const ctx = indCtx(bars);
    for(const key of overlayOrder){
      const o = overlays[key], out = runInd(key, o.inst, bars, ctx), old = wasCache[key];
      // the main build's DOCS fix: a line's holes stay holes in a revision too (breakGaps on both sides, so a point
      // that gains or loses its hole is handed over again with the right colour), and o.gaps is the mark as drawn
      o.gaps = o.plots.map((p, i) => { const pts = partOf(out, p.part), was = partOf(old, p.part); if(!pts) return o.gaps?.[i] ?? null;
        revisePoints(o.series[i], joinsLine(p) ? breakGaps(was) : was, joinsLine(p) ? breakGaps(pts) : pts); return joinsLine(p) ? tailGap(pts) : null; });
      o.prim?.update();
    }
    for(const key of paneOrder){
      const p = panes[key]; if(!p) continue;
      if(p.kind === "rs"){ trackers.rs = wasTrackers.rs; reviseRs(from); continue; }
      const out = runInd(key, p.inst, bars, ctx), old = wasCache[key], wasCold = !!cold[key];
      if(coldOf(p, out) !== wasCold || !old){ paneSetData(key, bars, t); continue; }   // a pane with its first value (or none left)
      for(const pl of p.plots){
        const s = p.series[pl.part];
        if((pl.type || "line") === "hist"){
          if(pl.paint === "volume"){
            const v = trackers[key]?.vals || {}, hi = p.inst.params?.hi ?? 2;
            for(let i = from; i < n; i++) s.update(volPanePoint(bars[i], i, v, hi, t), true);
            stats.revisedPoints += n - from;
          } else revisePoints(s, histData(paneData(bars, partOf(old, pl.part) || []), t), histPoints(p, pl, bars, t, out, trackers[key]));
        } else if(!(pl === p.lines[0] && wasCold)) revisePoints(s, paneData(bars, partOf(old, pl.part) || []), paneData(bars, partOf(out, pl.part) || []));
      }
      p.shade?.update();
    }
    applyHidden();
    applyMarkers();                                       // the same bars: set again only when the list changed
    indStale = false; indToggles = toggleSig();
  }
  /** The relative strength from bar `from` on (its ratio again; the base bar, the first in view, kept), else rebased. */
  function reviseRs(from){
    const p = panes.rs, src = rsSource(), tr = trackers.rs, n = bars.length;
    if(!p || !src || !rsData){ if(src && !rsData) computeRs(); return; }
    rsData = rsModel(bars, src, shownIntraday, RS_AVG);
    const r = main.chart.timeScale().getVisibleLogicalRange();
    const base = rsBaseIdx(rsData.ratio, r ? r.from : 0);
    if(base !== rsBase || base < 0 || base >= from || !tr || !tr.vals?.line){ rebaseRs(true); return; }
    const b = rsData.ratio[base];
    for(let k = from; k < n; k++){
      const lv = rsData.ratio[k] == null ? null : rsData.ratio[k] / b * 100, av = rsData.avg[k] == null ? null : rsData.avg[k] / b * 100;
      const T = bars[k].time;
      if(lv !== tr.vals.line[k]){ tr.vals.line[k] = lv; p.series.update(lv == null ? { time: T } : { time: T, value: lv }, true); stats.revisedPoints++; }
      if(av !== tr.vals.avg[k]){ tr.vals.avg[k] = av; p.avg.update(av == null ? { time: T } : { time: T, value: av }, true); stats.revisedPoints++; }
    }
    tr.count = n;
  }

  /* --- theme --- */
  /** Recolour every chart, series and guide line in place from the model's theme and scheme.
      No rebuild, no fetch, and nothing that moves the visible range. Item 42: the overlays, the
      pane series, the price lines (applyOptions) and the markers follow too; the bars that carry a
      colour each (volume, MACD histogram) are re-set only when their colours differ. */
  function applyTheme(){
    if(disposed) return;
    const t = palette();
    themeShown = t;
    if(!main) return;
    const o = themeOptions(t);
    applyWatermark();                                    // item 47: its colour (before: the theme's options stay the last applied)
    main.chart.applyOptions(o);                          // item 41 part 2: one chart (its pane separators too)
    mainSeries.applyOptions(mainSeriesSpec(mainType, t, baseValue, lookShown).options);
    recolourBars();                                      // item 38: bars that carry their own colours
    syncLastColor();                                     // item 42 fix round 1: e.g. into or out of monochrome
    if(volColors !== volKey(t)){
      volData = volumeData(bars, indOn("vol"), t); volColors = volKey(t);
      volSeries.setData(volData);
    }
    // item 36: each instance's lines in its tone's colour of this palette (a colour the user picked stays)
    for(const key of overlayOrder){ const o = overlays[key]; o.plots.forEach((p, i) => o.series[i].applyOptions({ color: plotColor(o.inst, p, t.ind) || t.line })); o.prim?.update(); }
    // item 23: the levels' grey line and label colours
    for(const pl of levelLines) pl.applyOptions({color: t.level, axisLabelColor: t.levelLabel, axisLabelTextColor: t.levelText});
    refPLs.forEach((pl, i) => pl.applyOptions({ color: refLineOptions(refSpec.list[i], t, lib()).color }));   // item 38
    axisPrim.update();                                                                                     // the labels read the palette when drawn
    if(posLine) posLine.applyOptions({ color: t.posLine, axisLabelColor: t.posLine });   // item 28
    for(const pl of alertPLs.values()) pl.applyOptions({ color: t.alertLine, axisLabelColor: t.alertLine, axisLabelTextColor: t.alertText });   // item 30
    if(marksShown !== markKey(t)) applyMarkers();
    if(future) earnPrim.update();                        // item 16: the next date's line and label (palette read at draw)
    if(noteSig) notePrim.update();                       // item 34: so are the bubbles'
    for(const p of paneEntries()) for(const g of p.guides || []) g.applyOptions({color:t.cross});
    if(panes.rs){ panes.rs.series.applyOptions({color: t.ind.rs}); panes.rs.avg.applyOptions({color: t.ind.rsAvg}); }   // item 20
    for(const c of cmps) c.series?.applyOptions({ color: compareSeriesOptions(t, c.ci, c.sym).color });               // item 20
    // item 36: every instance pane: its lines' colours, its histogram re-set only when its colours differ
    for(const p of paneEntries()){
      if(p.kind !== "ind") continue;
      for(const pl of p.lines) p.series[pl.part].applyOptions({ color: plotColor(p.inst, pl, t.ind) || t.line });
      const h = p.plots.find(pl => pl.type === "hist");
      if(h && p.histColors !== histKey(t) && indCache[p.key]) setHist(p, h, bars, t);
      p.shade?.update();                                 // item 36 part 2: its shaded levels read the palette when drawn
    }
  }

  /* --- the view's data --- */
  /** Put model.candles (and model.meta) on screen. The charts are created on first use and
      reused after that: a new view is setData on the existing series. `prec` is the price
      precision; `range` see placeRange; `resetScale` turns the price scales back to auto-scale
      (a new view; a quiet catch-up of the same view keeps a scale the user dragged). */
  function setData({ prec: p = prec, range = "fit", resetScale = true, fresh = false, shift = 0 } = {}){
    if(disposed) return;
    raw = model.candles;
    // a load puts a new meta object on screen; the same object again (a Retry redrawing the bars
    // on screen, after live ticks merged into it) keeps the base it was drawn with
    if(model.meta !== baseMeta){ baseMeta = model.meta; baseRaw = baseValueOf(model.meta); }
    const prevSym = shownSym, prevInterval = shownInterval;
    shownInterval = model.interval;                                    // the interval these bars were loaded at
    shownIntraday = !DAILY_INTERVALS.includes(shownInterval);
    // item 43: new bars may mean other instants for the same bar times (another exchange zone);
    // item 16: taken before the markers are placed (the earnings' exchange-local times), with the
    // symbol these bars are of (setEarnings draws only that symbol's)
    shownOffset = offsetFnFor(model.meta);
    shownSym = K(model.meta?.symbol ?? model.symbol ?? "");
    fredShown = isFred(shownSym); oneValue = isQuoteless(shownSym);    // item 25
    // item 16: the thinning counts markers in the range this load asks for, until it is applied
    rangeHint = range === "fit" ? { from: 0, to: (model.candles || []).length } : range && typeof range === "object" ? range : null;
    // item 16 fix round 1: the thinning's hysteresis (keep the stride while zooming in) is for the
    // bars on screen; another symbol's or interval's bars, or a fresh fit, start from the stride
    // their own range needs (a 55-marker view after a k = 4 one drew every 2nd); a quiet catch-up
    // or a revalidation of the same view (its range carried) keeps the stride on screen
    // item 18: `fresh` = a new view placed at its range's window (an object range now, no longer only "fit")
    const fitted = range === "fit" || fresh;
    if(fitted || shownSym !== prevSym || shownInterval !== prevInterval) marks.k = 1;
    if(fitted || shownSym !== prevSym || shownInterval !== prevInterval) holdLock();       // item 38: other prices (or a range to fit), another ratio
    // item 17: the bars to draw (raw, or total-return) and the base value; item 51: the crosshair's
    // time -> index map (item 18's prepend comes here too)
    deriveBars(trWanted());
    if(nextEvents){ shownEvents = nextEvents; nextEvents = null; }   // the events handed in with these bars
    const created = ensureMain();
    // e.g. Import changed the type with the view; item 20: a ratio's candles are a line, the next
    // symbol's are candles again
    if(mainType !== effType()) swapMain(effType(), false);
    if(themeShown !== palette()){ loading = true; applyTheme(); loading = false; }
    const kind = timeKind(bars);
    if(!created && dataKind && kind !== dataKind){
      // daily bars use "YYYY-MM-DD", intraday epoch seconds: empty every series first so no chart
      // ever holds both kinds at once (the charts stay; only their data is cleared)
      mainSeries.setData([]); volSeries.setData([]);
      for(const o of Object.values(overlays)) o.series.forEach(s => s.setData([]));
      for(const key of paneOrder) for(const s of seriesOf(key)) s.setData([]);      // item 36: every pane (item 20: rs too)
      for(const c of cmps) c.series?.setData([]);
    }
    dataKind = kind;
    prec = p;
    mainSeries.applyOptions({priceFormat:{type:"price", precision:prec, minMove: Math.pow(10,-prec)}});
    if(mainType === "baseline") mainSeries.applyOptions({baseValue:{type:"price", price: baseValue}});
    if(resetScale && !created) autoScaleAll();
    mainSeries.setData(mainPoints());
    // item 41 fix round 1: the markers go to the plugin again once every series of the main pane holds these bars (the
    // end of this change: flushMarkers), so their bar indexes are those of the time points then (sendMarkers)
    if(marks.list.length) markDue = true;
    syncLastColor();
    stats.mainSetDataAt = globalThis.performance ? performance.now() : Date.now(); stats.mainSetDataCount++;
    tailTime = bars.length ? bars[bars.length - 1].time : null;
    syncIndicators();
    syncCompares();                        // item 20: the compare lines aligned on these bars
    setLines();
    applyScaleMode();
    // item 43 (shownOffset is taken above): in Local / UTC the label cache is cleared; in Exchange
    // mode a label depends on the time alone
    applyTimeDisplay(convertsBars(model.timezone));
    applyWatermark();                      // item 47: the symbol and interval of these bars
    if(shift > 0){
      // item 18: `shift` older bars went in front of the bars on screen (a prepend: same bars in view, every index
      // `shift` later). A range asked by a key and not drawn yet moves with them (item 40's moveBy goes on from
      // it). The library keeps its right offset over new data, so the same bars stay in view by themselves; the
      // range is placed only when it did not (once: never again two frames later, over a drag in progress).
      // Fix round 1: a window placed in this same frame (a range, a date) is the one to keep, not the library's
      // range before it
      // Fix round 2: the moved key range is a new object, so it gets its own clear at the next frame (moveBy's
      // clears only the range it asked): kept, it would be placed again by every later prepend and be the start
      // of the next key, over a drag made since, and on the next symbol too (the view is reused, item 48)
      if(keyRange){
        const k = keyRange = { from: keyRange.from + shift, to: keyRange.to + shift };
        range = k;
        frame(() => { if(keyRange === k) keyRange = null; });
      }
      const now = !created && main ? main.chart.timeScale().getVisibleLogicalRange() : null;
      const same = now && range && range !== "fit" && Math.abs(now.from - range.from) < 1e-6 && Math.abs(now.to - range.to) < 1e-6;
      if(same) ++rangeToken; else placeRange(range, created, true);
    } else {
      if(range) keyRange = null;           // fix round 2: a range placed with new bars is the window now, not a key's before it
      placeRange(range, created);
    }
  }

  // a tracker whose values are those of the bars on screen (one per bar): the legend reads vals[i]
  const covers = tr => !!tr && tr.count === bars.length;

  /* --- item 4 / item 41 part 2: the image's charts, cut from the chart's one screenshot ---
     The library's screenshot stacks the panes (each with its price axis) with a 1 px separator between two, then the time
     axis. The main pane and each sub-pane shown (not a folded one: item 44) are cut out of it by the rows paneLayout()
     says (CSS px, times the screenshot's own px per CSS px), the time axis under the last of them, as each pane's own
     chart drew it under the bottom pane before. Without a page to cut on (a test's fake), the screenshot itself. */
  function paneShots(){
    if(!main || disposed) return null;
    const full = main.chart.takeScreenshot();
    if(!full) return null;
    const lay = paneLayout(), keys = lay.keys;
    const subs = keys.slice(1).filter(k => panes[k]?.el && !panes[k].el.hidden && !isFolded(k));
    const doc = globalThis.document;
    if(!(doc?.createElement && typeof full.getContext === "function" && full.height > 0 && lay.height > 0))
      return { main: full, subs: subs.map(key => ({ key, el: panes[key].el, canvas: full })) };
    const k = full.height / lay.height, rows = {};
    let y = 0;
    keys.forEach((key, i) => { rows[key] = [y, y + lay.heights[key]]; y += lay.heights[key] + (i < keys.length - 1 ? lay.sep : 0); });
    const shown = ["main", ...subs], last = shown[shown.length - 1], axis = [lay.height - lay.axis, lay.height];
    const cut = key => {
      const parts = [rows[key], ...(key === last && lay.axis > 0 ? [axis] : [])].map(([a, b]) => [Math.round(a * k), Math.min(full.height, Math.round(b * k))]);
      const H = parts.reduce((s, [a, b]) => s + Math.max(0, b - a), 0);
      const c = doc.createElement("canvas");
      c.width = full.width; c.height = Math.max(1, H);
      const ctx = c.getContext("2d");
      let at = 0;
      for(const [a, b] of parts) if(b > a){ ctx.drawImage(full, 0, a, full.width, b - a, 0, at, full.width, b - a); at += b - a; }
      return c;
    };
    return { main: cut("main"), subs: subs.map(key => ({ key, el: panes[key].el, canvas: cut(key) })) };
  }

  // every method that puts data into series runs as one data change (crosshair events held, inChange)
  return {
    setData: inChange(setData), setType: inChange(setType), applyTheme: inChange(applyTheme), applyScaleMode: inChange(applyScaleMode),
    syncIndicators: inChange(syncIndicators), refreshIndicators: inChange(refreshIndicators),
    tickBars: inChange(tickBars), applyTotalReturn: inChange(applyTotalReturn),
    /** Item 26 fix round 1: bars from index `from` on changed in the model (item 41 part 3: their points replaced in
        place; without `from`, everything drawn again: see reviseBars). */
    reviseBars: inChange(reviseBars),
    /** Item 17: a live answer's dividend factors onto the bars on screen (see takeLiveFactors). */
    takeLiveFactors: inChange(takeLiveFactors),
    /** Item 17: {shown: total-return bars are drawn, adjusted: at least one differs from its raw bar}. */
    totalReturnInfo: () => ({ shown: trShown, adjusted: trAdjusted }),
    /** Item 17: the factor that turns a raw price at bar time `t` (a time on screen) into the price
        drawn there: the bar's dividend factor in total-return mode, else (or for a time not on
        screen) 1. Drawings anchored to a bar use it (drawings.js). */
    factorAt(t){
      if(!trShown) return 1;
      const i = tIndex.get(t);
      return i === undefined ? 1 : trFactor(raw[i]);
    },
    /** One raw bar on the main and volume series only (the indicators are not touched: use tickBars;
        item 17: drawn in the mode on screen). */
    updateBar(b){
      if(!main) return;
      const d = trShown ? trBar(b) : b, n = bars.length, at = n && bars[n - 1].time === d.time ? n - 1 : n;
      mainSeries.update(mainType === "ha" ? pointFor("ha", haBar(d, at ? drawn[at - 1] : null)) : pointFor(mainType, d));
      if(indOn("vol")){ const t = palette(); volSeries.update({time:b.time, value:b.volume||0, color:volColor(b, t)}); }
    },
    /** Item 19: {shown: extended-hours bars are on screen (bands drawn), bands: how many}. */
    extInfo: () => ({ shown: bands.length > 0, bands: bands.length }),
    /** Item 43: model.timezone changed: the time axis and the crosshair label follow (no data change). */
    applyTimeDisplay: () => applyTimeDisplay(),
    /** Item 47: model.prefs changed: the look (grid, crosshair, right offset, scale margins, candle
        wicks / borders, watermark) applied in place; returns the look keys that changed. */
    applyLook: inChange(applyLook),
    /** Item 47 test hook: the look the charts were last given (prefs.js normLook). */
    lookShown: () => lookShown,
    /** Item 43: model.indHidden changed: each indicator's series drawn or not (nothing recomputed). */
    applyHidden: () => { if(main && !disposed) applyHidden(); },
    /** Item 43: maximise sub-pane `key` (item 36: any pane key), or restore with null / an unknown key. */
    setMaximised: key => { if(!disposed) setMaximised(key); },
    /** Item 43: the maximised sub-pane's key, or null. */
    maximised: () => maxKey,
    /** Item 44: model.paneFolded changed (js/panes.js): the corner mark's place (item 41 part 2: the time axis is the
        library's, under its last pane, whatever is folded). */
    applyPaneLayout: () => { if(main && !disposed) updateTimeAxes(); },
    /** Item 41 part 2: the panes' heights in px ({main, <pane key>: px}), as the library's stretch factors (js/panes.js:
        they sum to the panes' room, so the library lays out exactly these). True when one changed. */
    setPaneHeights: map => setPaneHeights(map),
    /** Item 41 part 2: what the library laid out ({keys, heights, axis, sep, height, stretch}) or null before the chart. */
    paneLayout: () => paneLayout(),
    /** Item 41 part 2: the key of the pane under the library's separator that element `el` is part of (its drag zone), or
        null: the library's rows are pane, separator, pane ... time axis, a separator a single cell over its three columns. */
    separatorKey(el){
      if(!main || disposed || !el || typeof el.closest !== "function") return null;
      const box = main.chart.chartElement?.();
      if(!box || typeof box.contains !== "function" || !box.contains(el)) return null;
      const tr = el.closest("tr"), body = tr?.parentElement;
      if(!tr || !body || !isSepRow(tr)) return null;
      const i = Array.prototype.indexOf.call(body.children, tr);
      return i > 0 && i % 2 === 1 ? keyAtIndex((i + 1) / 2) : null;
    },
    /** Item 41 fix round 1: the library's separators now, top to bottom: [{key: the pane under it, el: its cell}] (js/panes.js
        marks the ones next to a folded pane, which cannot be dragged; app.css then shows no drag zone there). [] before the
        chart, or without a page (a test's fake). The library makes a separator when a pane is added and keeps it. */
    separators: () => libSeparators(),
    /** #41 fix round 2: the sub-panes `keys` (js/panes.js: those under the pane that holds the time axis, at the library's
        least) collapsed on the page with the separator above each, every other row shown (see markCollapsed); the keys
        now collapsed (collapsed()). */
    setCollapsed: keys => { if(!disposed) setCollapsed(keys); },
    collapsed: () => [...collapsedKeys],
    /** Item 41 fix round 2: the library's hover band (its accent, the drag zone's inline background) taken off every
        separator zone the pointer is not over, at the end of a drag of the library's separator (js/panes.js, at the
        window's pointerup). 5.3.0 paints the band at the zone's mouseenter and takes it off at its mouseleave only while
        no drag is on, and its mouseup ends the drag without taking it off: a drag let go of with the pointer off the zone
        (the library stopped the separator at its 30 px floor and the pointer went on) left the band on, until the pointer
        entered and left that zone again. `target`: the element the pointer was let go over (the pointerup's target); none
        (a blur): the zone under the pointer (:hover) keeps its band. The number of zones whose band was taken off. */
    clearSeparatorHover(target = null){
      const isEl = !!target && typeof target === "object" && target.nodeType === 1;
      let n = 0;
      for(const { el } of libSeparators()){
        const z = sepZone(el);
        if(!z || !z.style.backgroundColor) continue;
        let over = false;
        if(isEl) over = z === target || z.contains(target);
        else { try{ over = z.matches(":hover"); }catch{ over = false; } }
        if(!over){ z.style.backgroundColor = ""; n++; }
      }
      return n;
    },
    /** Item 41 part 2: the pane ("main" or a sub-pane's key) at page point (x, y): the hosts are laid over the library's
        panes (js/panes.js), so their boxes say; null outside every pane. */
    paneAt(x, y){
      if(!main || disposed || !Number.isFinite(y)) return null;
      const inBox = el => { const r = el && typeof el.getBoundingClientRect === "function" ? el.getBoundingClientRect() : null;
                            return !!r && r.height > 0 && y >= r.top && y < r.bottom && (!Number.isFinite(x) || (x >= r.left && x <= r.right)); };
      for(const key of paneOrder){ const el = panes[key]?.el; if(el && !el.hidden && inBox(el)) return key; }
      return inBox(main.host) ? "main" : null;
    },
    /** Item 44: every chart resized to its host and painted now (no frame at a stale size). */
    resizeNow: () => resizeNow(),
    /** Item 44: a drag of a splitter or the sidebar's edge starts / ends: autoSize off meanwhile,
        each frame of the drag calls resizeNow(). */
    beginLiveResize(){ if(disposed || live) return; live = true; setAutoSize(false); },
    endLiveResize(){ if(!live) return; if(!disposed) resizeNow(); live = false; if(!disposed) setAutoSize(true); },
    liveResizing: () => live,
    /** Item 43 test hooks: the crosshair time label / a tick label the library would show for bar
        time `t`, and which chart carries the corner mark ("main" | pane key; final audit A9: the ChartDesk
        mark, was the library's logo), and the mark's element (null on a test's plain hosts). */
    timeLabel: t => fmt.cross(t),
    tickLabel: (t, type, loc) => fmt.tick(t, type, loc),
    markOwner: () => markOwner,
    markElement: () => mark,
    /** Item 19 test hook: the bands handed to the primitive ([{from, to, kind}], bar indexes). */
    extBands: () => bands,
    /** Item 19 test hook: the band primitive (attached to the main series). */
    bandPrimitive: () => bandPrim,
    /** Item 49 test hook: the indicator trackers behind indCache (key -> tracker). */
    trackers: () => trackers,
    /** Item 50 measurement hook: {mainSetDataAt (performance.now() of the main series' last setData), mainSetDataCount}. */
    stats,
    /** The dividend/split events of the bars the NEXT setData puts on screen (the loader passes
        them with the load's bars). They are drawn from that setData on; a load that fails before
        it (no bars) never puts its events on the bars still on screen.
        Item 2: each event's exchange-local day is computed once here (DST-aware resolver over the
        event dates, using the meta of the same response), not on every live tick. */
    setEvents(ev, meta = model.meta){ nextEvents = eventsEntry(ev, meta); },
    /** Final audit A3: the dividends / splits of the bars ON screen now (a live answer brought one that went ex since
        they were loaded: loader.js refreshLive), drawn at once with no setData. Nothing when the model's bars are not
        the ones on screen (a load in flight brings its own events). -> true when drawn. */
    showEvents: inChange((ev, meta = model.meta) => {
      if(!main || disposed || !raw.length || model.candles !== raw) return false;
      shownEvents = eventsEntry(ev, meta);
      applyMarkers();
      return true;
    }),
    /** Item 16: the earnings of `sym` (events.js earningsModel: {past, next, divRate} | null), drawn
        on the bars of that symbol only (the meta's symbol at the last setData), now and on every
        later setData of it; another symbol's bars keep theirs undrawn. */
    setEarnings: inChange((sym, m) => {
      earnings = { sym: K(sym), model: m || null };
      if(main && !disposed) applyMarkers();
    }),
    /** Item 21: the headlines of `sym` for the N markers (news-model.js newsMarkItems: [{kind:
        "news", ts, title, publisher, uuid}] | null), drawn while model.ind.news is on, on that
        symbol's bars only, as setEarnings. */
    setNews: inChange((sym, items) => {
      news = { sym: K(sym), items: Array.isArray(items) ? items : null };
      if(main && !disposed && model.ind.news) applyMarkers();
    }),
    /** Item 34: the notes of `sym` pinned to bars (notes-model.js pinItems: [{kind: "note", id, ts,
        local, text}] | null), drawn as speech bubbles over that symbol's bars, as setEarnings. */
    setNotes: inChange((sym, items) => {
      notes = { sym: K(sym), items: Array.isArray(items) && items.length ? items : null };
      if(main && !disposed){ applyMarkers(); handlers.marksChanged?.(); }          // (a text that changed under a resting pointer)
    }),
    /** Item 34: the ids of the notes whose bubble is at pane (x, y) within `tol` px, newest first, or null. */
    notesAt(x, y, tol){
      if(!main || disposed) return null;
      const i = noteBar(x, y, tol), g = i >= 0 ? (marks.byIndex.get(i) || []).find(q => q.kind === "note") : null;
      return g ? [...g.items].sort((a, b) => b.ts - a.ts).map(q => q.id) : null;
    },
    notePrimitive: () => notePrim,
    /** Item 16: the hover tooltip for a crosshair event on the main pane (see eventHit), or null. */
    eventHit: p => eventHit(p),
    /** Item 16 test hooks: what the markers show now ({k, groups, drawn (count), future}). */
    markInfo: () => ({ k: marks.k, groups: marks.groups.length, drawn: [...marks.byIndex.values()].reduce((a, g) => a + g.length, 0),
                       future: future ? { ts: future.item.ts, ahead: future.ahead } : null, symbol: shownSym,
                       // item 21: the N markers drawn (one per bar) and the headlines on them
                       news: [...marks.byIndex.values()].flat().filter(g => g.kind === "news").length,
                       newsItems: [...marks.byIndex.values()].flat().filter(g => g.kind === "news").reduce((a, g) => a + g.items.length, 0),
                       newsSym: news.sym,
                       // item 34: the bubbles drawn (one per bar), their notes and bars
                       notes: marks.groups.filter(g => g.kind === "note").map(g => ({ time: bars[g.i]?.time, n: g.items.length })), notesSym: notes.sym }),
    earningsPrimitive: () => earnPrim,
    /** Horizontal drawings: the price of each ([{price, color}], or plain prices) written on the price axis in its colour
        (null: the theme's --draw). Item 37: the lines are the drawing overlay's (js/drawings.js), not price lines of the
        library; a drag sets this on every frame, which repaints only the axis labels. */
    setPriceLines(list){
      linePrices = (Array.isArray(list) ? list : []).map(x => typeof x === "number" ? { price: x, color: null } : { price: x?.price, color: x?.color || null })
        .filter(l => Number.isFinite(l.price));
      if(main && !disposed) axisPrim.update();
    },
    /** Item 37: the price-axis labels of the horizontal drawings ([{price, color}]) (tests, the checker). */
    linePriceInfo: () => linePrices.map(l => ({ ...l })),
    /** Item 37: pane x of logical index `i` (a bar's index; fractional, or outside the bars: extrapolated along the
        time axis, whose spacing is even), or null without bars. 4.2's logicalToCoordinate takes whole indexes only. */
    indexToX(i){
      if(!main || disposed || !Number.isFinite(i)) return null;
      const ts = main.chart.timeScale();
      if(typeof ts.logicalToCoordinate !== "function") return null;
      const a = ts.logicalToCoordinate(0), b = ts.logicalToCoordinate(1);
      return a != null && b != null && Number.isFinite(a) && Number.isFinite(b) ? a + i * (b - a) : null;
    },
    /** Item 37 fix round 1: exchange-local time `t` (a bar's or not) as the display time zone's wall clock (item 43: what
        the time axis and the crosshair read; `t` itself in Exchange mode), or null. */
    wallOf: t => Number.isFinite(t) ? wallOfTime(t) : null,
    /** Item 37: the logical index (fractional) at pane x, or null without bars. */
    xToIndex(x){
      if(!main || disposed || !Number.isFinite(x)) return null;
      const ts = main.chart.timeScale();
      if(typeof ts.logicalToCoordinate !== "function") return null;
      const a = ts.logicalToCoordinate(0), b = ts.logicalToCoordinate(1);
      return a != null && b != null && b !== a ? (x - a) / (b - a) : null;
    },
    /** Item 23: the third-party levels of `sym` ([{key, price, title, group}], insights-model.js
        chartLevels; [] or null: none), drawn as dashed grey price lines on that symbol's bars only,
        apart from the drawings (never in setPriceLines' list, never saved). Kept across type swaps
        and new bars; set again only when the list differs. */
    setLevels(sym, list){
      const l = Array.isArray(list) ? list.filter(x => x && Number.isFinite(x.price)) : [];
      const s = K(sym || ""), sig = s + "|" + JSON.stringify(l);
      if(sig === levels.sig) return;
      levels = { sym: s, list: l, sig };
      if(main && !disposed) setLevelLines();
    },
    /** Item 24: the options' implied move of `sym` ({spot, lo, hi, day, text}: options-model.js moveBand | null:
        none), a shaded band after that symbol's last bar, never a drawing. Set again only when it differs. */
    setMove(sym, spec){
      const ok = spec && Number.isFinite(spec.lo) && Number.isFinite(spec.hi) && spec.hi > 0 && spec.hi > spec.lo && spec.day
        ? { spot: spec.spot, lo: spec.lo, hi: spec.hi, day: String(spec.day), text: String(spec.text || "") } : null;
      const s = K(sym || ""), sig = s + "|" + JSON.stringify(ok);
      if(sig === move.sig) return false;
      move = { sym: s, spec: ok, sig };
      if(main && !disposed){ syncScalePrices(); movePrim.update(); }
      return true;
    },
    /** The band's end brought into view (its switch was just turned on, or another expiration chosen): the view
        moves on by the bars that are missing, up to MOVE_REVEAL of its width (an intraday expiry days away stays
        past the edge). */
    revealMove(){
      if(!moveInView()) return false;
      const need = bars.length + moveBars();
      return moveBy(r => need <= r.to || need - r.to > (r.to - r.from) * MOVE_REVEAL ? null : { from: r.from + need - r.to, to: need });
    },
    movePrimitive: () => movePrim,
    /** Item 24 test hook: the band drawn now ({sym, spec, ahead, inView}) or null. */
    moveInfo: () => moveShown() ? { sym: move.sym, spec: move.spec, ahead: moveBars(), inView: moveInView() } : null,
    /** Item 28: the average-cost line of `sym` ({price, title} | null: none), drawn on that symbol's
        bars only; set again only when it differs (a new title applies to the same line). */
    setPosition(sym, spec){
      const ok = spec && Number.isFinite(spec.price) ? { price: spec.price, title: String(spec.title || "") } : null;
      const s = K(sym || ""), sig = s + "|" + JSON.stringify(ok);
      if(sig === position.sig) return;
      position = { sym: s, spec: ok, sig };
      if(main && !disposed) setPosLine();
    },
    /** Item 30: the alert levels of `sym` ([{id, price, title}], alerts-model.js alertLines; [] or
        null: none), dashed price lines on that symbol's bars only, never drawings. Set again only
        when the list differs. */
    setAlerts(sym, list){
      const l = Array.isArray(list) ? list.filter(x => x && x.id && Number.isFinite(x.price) && x.price > 0)
        .map(x => ({ id: String(x.id), price: x.price, title: String(x.title || "") })) : [];
      const s = K(sym || ""), sig = s + "|" + JSON.stringify(l);
      if(sig === alertSpec.sig) return;
      alertSpec = { sym: s, list: l, sig };
      if(main && !disposed){ setAlertLines(); syncScalePrices(); }
    },
    /** Item 30: move alert `id`'s line to `price` (a drag in progress: the label follows the
        pointer; the stored level is the caller's to change). False when it is not drawn. */
    moveAlertLine(id, price, title = null){
      const pl = alertPLs.get(String(id));
      if(!pl || !Number.isFinite(price)) return false;
      pl._cdPrice = price; if(title != null) pl._cdTitle = title;
      pl.applyOptions(title == null ? { price } : { price, title });
      alertSpec.sig = "";                    // the next setAlerts draws the stored levels again (a drag given up)
      return true;
    },
    /** Item 30: the alert line nearest to pane y `y` within `tol` px ({id, price, y}) or null. */
    alertLineAt(y, tol = 6){
      if(!mainSeries || !Number.isFinite(y)) return null;
      let best = null;
      for(const [id, pl] of alertPLs){
        const ly = mainSeries.priceToCoordinate(pl._cdPrice);
        if(ly == null || !Number.isFinite(ly)) continue;
        const d = Math.abs(ly - y);
        if(d <= tol && (!best || d < best.d)) best = { id, price: pl._cdPrice, y: ly, d };
      }
      return best ? { id: best.id, price: best.price, y: best.y } : null;
    },
    /** Item 30 (fix round 2): the main pane's plot in CSS px, its price and time axes left out, or null. */
    plotSize(){
      const s = main && typeof main.chart.paneSize === "function" ? main.chart.paneSize() : null;
      return s && s.width > 0 && s.height > 0 ? { width: s.width, height: s.height } : null;
    },
    /** Item 30 test hook: the alert lines drawn now ([{id, price, title, color, style, labelText}]). */
    alertInfo: () => [...alertPLs.entries()].map(([id, pl]) => {
      const o = pl.options ? (typeof pl.options === "function" ? pl.options() : pl.options) : {};
      return { id, price: o.price, title: o.title, color: o.color, style: o.lineStyle, labelText: o.axisLabelTextColor };
    }),
    /** Item 28: the user's buys and sells of `sym` (events.js items of kind "buy" | "sell", each
        with its tooltip words `main` / `sub`; null or []: none) as arrows on that symbol's bars. */
    setTrades: inChange((sym, items) => {
      trades = { sym: K(sym || ""), items: Array.isArray(items) && items.length ? items : null };
      if(main && !disposed) applyMarkers();
    }),
    /** Item 28 test hook: the average-cost line drawn now ({price, title, color, style} | null) and
        the trade arrows drawn ([{time, shape, position, color}]). */
    positionInfo(){
      const o = posLine ? (typeof posLine.options === "function" ? posLine.options() : posLine.options || {}) : null;
      const arrows = [];
      for(const [i, gs] of marks.byIndex) for(const g of gs) if(g.kind === "buy" || g.kind === "sell")
        arrows.push({ time: bars[i]?.time, kind: g.kind, n: g.items.length });
      return { line: o ? { price: o.price, title: o.title, color: o.color, style: o.lineStyle } : null, arrows, sym: position.sym, trades: trades.sym };
    },
    /** Item 38: the optional price lines of `sym` ([{key, set, price, title}], price-lines.js chartLines;
        [] or null: none), drawn on that symbol's bars only. Set again only when the list differs; a list
        whose keys are the same moves its lines (a live tick: the day's high, bid and ask). */
    setRefLines(sym, list){
      const l = Array.isArray(list) ? list.filter(x => x && x.key && Number.isFinite(x.price)) : [];
      const k = K(sym || ""), sig = k + "|" + JSON.stringify(l);
      if(sig === refSpec.sig) return false;
      const same = refSpec.sym === k && refPLs.length === l.length && l.length > 0 && l.every((x, i) => x.key === refSpec.list[i].key);
      refSpec = { sym: k, list: l, sig };
      if(main && !disposed){
        if(same) l.forEach((x, i) => refPLs[i].applyOptions({ price: x.price }));
        else { setRefPLs(); axisPrim.update(); }
        syncScalePrices();
      }
      return true;
    },
    /** Item 38: the bar countdown under the last price's label (null: none). True while it can be seen
        (the last bar is in view): the caller's timer runs only then. */
    setCountdown(text){
      const v = text || null;
      if(v !== countdown){
        const sameWidth = v != null && countdown != null && v.length === countdown.length;
        countdown = v;
        if(main && !disposed){ if(sameWidth && nudge) nudge.applyOptions({}); else axisPrim.update(); }
      }
      return v != null && !!main && !disposed && lastInView();
    },
    lastInView: () => !!main && !disposed && lastInView(),
    /** Item 38: fit the price scale to the bars in view; after a drag of the axis: the locked ratio. */
    fitPrice: () => fitPrice(),
    relock: inChange(() => relock()),
    /** Item 38: the bar i the main series draws when it is not the bar itself (Heikin-Ashi), or null. */
    drawnBar: i => drawn !== bars && drawn[i] ? drawn[i] : null,
    /** Item 38 test hooks: the optional lines drawn now, the axis labels (and the countdown), the scale. */
    refInfo: () => refPLs.map((pl, i) => { const o = typeof pl.options === "function" ? pl.options() : pl.options || {};
      return { key: refSpec.list[i].key, price: o.price, style: o.lineStyle, color: o.color }; }),
    axisInfo: () => axisSpec(),
    axisPrimitive: () => axisPrim,
    axisHost: () => axisHost,
    scaleInfo: () => ({ mode: scaleMode(), inverted: inverted(), lock: lockOn(), ratio: lockK, auto: main ? autoScaled() : null, ghost: false,
                        lastLine: lastLine ? { price: lastLine.price, color: lastLine.color } : null }),
    /** Item 23 test hook: the levels drawn now ([{price, title, style}]). */
    levelInfo: () => levelLines.map(pl => {
      const o = pl.options ? (typeof pl.options === "function" ? pl.options() : pl.options) : {};
      return { price: o.price, title: o.title, style: o.lineStyle, color: o.color };
    }),
    /** Item 20: the compare lines ([{sym, ci, bars, interval, asOf, last}], see setCompares). */
    setCompares: inChange(setCompares),
    /** Item 20: compare `sym`'s close at each bar on screen (forward-filled, null before its first
        bar), or null when it is not drawn; info: what each line shows now (tests, the checker). */
    compareValues: sym => (cmps.find(c => c.sym === sym) || {}).vals || null,
    compareInfo: () => cmps.map(c => ({ sym: c.sym, ci: c.ci, drawn: !!c.vals, points: c.series ? (c.vals ? bars.length : 0) : null,
                                        last: c.vals ? c.vals[c.vals.length - 1] ?? null : null, interval: c.interval })),
    /** Item 20: the relative-strength pane's benchmark bars ({sym, raw, interval} | null). */
    setRsBenchmark: inChange(setRsBenchmark),
    rsInfo: () => ({ bench: rsBench ? rsBench.sym : null, base: rsBase, drawn: !!rsData,
                     last: trackers.rs?.vals?.line?.length ? trackers.rs.vals.line[trackers.rs.vals.line.length - 1] : null }),
    /** Item 27: what the CSV export takes from the chart: the bars as drawn (`drawn`: total-return when `tr`), and each
        indicator shown as its points [{time, value}] in drawing order ({key, part, points}: part "" for one line, up / mid
        / lo of the Bollinger bands, line / signal / hist of MACD, ratio / avg of the RS pane, rebased as drawn, with
        `bench`), as computed for the bars on screen (indCache; item 41 must keep this shape). */
    exportData(){
      // item 36: each entry also names its instance's kind and parameters (export-model.js names the column by them)
      const out = [], add = (key, part, points, inst) => { if(Array.isArray(points)) out.push({ key, part, points, kind: inst?.kind, params: inst?.params }); };
      for(const key of overlayOrder){
        const c = indCache[key], o = overlays[key], tr = trackers[key];
        if(!c) continue;
        for(const p of o.plots) add(key, p.part, partOf(c, p.part), o.inst);
        // item 36 part 2: the lines its primitive draws (Ichimoku's spans and lagging span), as drawn at each bar
        for(const p of primPlots(o.inst)){ const v = partOf(tr?.vals, p.part); if(v) add(key, p.part, bars.map((b, i) => ({ time: b.time, value: v[i] ?? null })), o.inst); }
      }
      // the panes' lines first, then a histogram (MACD: line, signal, hist, as before)
      for(const key of paneOrder){
        const p = panes[key], c = indCache[key];
        if(!p || p.kind !== "ind" || !c) continue;
        for(const pl of [...p.lines, ...p.plots.filter(x => !p.lines.includes(x))]) add(key, pl.part, partOf(c, pl.part), p.inst);
      }
      const rv = panes.rs && rsData ? trackers.rs?.vals : null;
      if(rv){
        const pts = vals => bars.map((b, i) => ({ time: b.time, value: vals[i] ?? null }));
        out.push({ key: "rs", part: "ratio", bench: rsBench?.sym ?? null, points: pts(rv.line) });
        out.push({ key: "rs", part: "avg", bench: rsBench?.sym ?? null, points: pts(rv.avg) });
      }
      return { drawn: bars, tr: trShown, interval: shownInterval, fred: fredShown, oneValue, indicators: out };
    },
    /** Item 20: the type the main series is drawn with now. */
    drawnType: () => mainType,
    /** Item 20 test hook: the y of bar i's value on the main series (sym null) or compare `sym`'s
        line, as the library places it (in percent mode each line from its own first value in view). */
    seriesY(sym, i){
      if(!main) return null;
      if(sym == null) return bars[i] ? mainSeries.priceToCoordinate(bars[i].close) : null;
      const c = cmps.find(x => x.sym === sym);
      return c && c.series && c.vals && c.vals[i] != null ? c.series.priceToCoordinate(c.vals[i]) : null;
    },
    hasChart: () => !!main,
    hasSeries: () => !!(main && mainSeries),
    hasPane: key => !!panes[key],
    indCache: () => indCache,
    /* item 51: the crosshair's O(1) lookups over the bars on screen */
    /** Index of the bar with time `t` in the bars on screen, or -1. */
    indexOfTime(t){ const i = tIndex.get(t); return i === undefined ? -1 : i; },
    /** Bar i of the bars on screen (the ones the last setData drew, live ticks included). */
    barAt: i => bars[i],
    barCount: () => bars.length,
    /** The values of indicator `key` aligned to the bars on screen (indicators.js vals: an array,
        or {up, mid, lo} / {line, signal, hist} of arrays; null while warming up), or null when
        that indicator is not shown. */
    values: key => trackers[key] ? trackers[key].vals : null,
    /** What the legend shows rows for: the overlay keys in drawing order, the open panes in
        stacking order, and whether volume is on. Item 36: `items` = each shown instance's legend
        facts by id ({kind, name, short, args, band, tone, color, values: [{part, tone, color, dec}]}). */
    shownIndicators: () => {
      const items = {};
      // item 36 part 2: each value with its label ("R1"), its format ("price", "vol") and its slot's colour; the row's
      // own colour is its "main" slot's (else its first value's)
      const fact = inst => { const k = kindOf(inst.kind), vals = legendPlots(inst);
        const s0 = k.slots.some(s => s.id === "main") ? "main" : vals[0]?.slot || k.slots[0]?.id;
        return { kind: inst.kind, name: instName(inst), short: k.short, args: argsText(inst), band: !!k.band, pane: k.place === "pane", canvas: k.place === "canvas",
                 tone: slotTone(inst, s0), color: pickedColor(inst, s0),
                 values: vals.map(p => ({ part: p.part, tone: slotTone(inst, p.slot), color: pickedColor(inst, p.slot), dec: p.dec ?? null,
                                          ...(p.fmt ? { fmt: p.fmt } : {}), ...(p.label ? { label: p.label } : {}) })) }; };
      for(const key of overlayOrder) items[key] = fact(overlays[key].inst);
      for(const key of canvasOrder) items[key] = fact(canvasInsts[key]);
      for(const key of paneOrder) if(panes[key]?.kind === "ind") items[key] = fact(panes[key].inst);
      return { overlays: overlayOrder.slice(), panes: paneOrder.filter(k => panes[k]), vol: indOn("vol"), items, canvas: canvasOrder.slice() };
    },
    /** Item 36 part 2: the instances drawn on the overlay canvas for the bars on screen (the volume profile), in list
        order: the ones of model.indicators shown on their interval (not for a FRED series). */
    canvasIndicators: () => canvasOrder.map(id => canvasInsts[id]).filter(Boolean),
    /** Item 36 part 2: the primitive of overlay `key` / the shading primitive of pane `key` (tests: what they draw). */
    indicatorPrimitive: key => overlays[key]?.prim || panes[key]?.shade || null,
    /** Final audit A6: what the loader should ask for the prior-period levels on screen (null: nothing), see periodRefNeed. */
    periodRefNeed: () => periodRefNeed(),
    /** Final audit A6: hand in the higher-timeframe bars ({symbol, interval, bars, asOf}); true when the levels changed. */
    setPeriodRef: pr => setPeriodRef(pr),
    /** Final audit A6 test hook: the bars handed in (or null). */
    periodRefShown: () => { const u = shownRefUnit(); return (u && periodRefs.get(refInterval(u))) || null; },
    /** Item 36: the instance (overlay or pane) whose line is at pane point (x, y) of pane `paneKey` ("main" or a pane
        key) within `tol` px, or null: the overlay drawn last first (it is on top). A pane is its own instance's. */
    indicatorAt(paneKey, x, y, tol = 6){
      if(!main || disposed) return null;
      if(paneKey && paneKey !== "main") return panes[paneKey]?.kind === "ind" ? paneKey : null;
      const ts = main.chart.timeScale(), l = typeof ts.coordinateToLogical === "function" ? ts.coordinateToLogical(x) : null;
      if(l == null) return null;
      const i = Math.round(l);
      if(i < 0 || i >= bars.length) return null;
      for(const key of overlayOrder.slice().reverse()){
        const o = overlays[key], tr = trackers[key];
        if(!tr || !covers(tr) || !overlayDrawn(key)) continue;
        for(let j = 0; j < o.plots.length; j++){
          const v = partOf(tr.vals, o.plots[j].part)?.[i];
          if(v == null) continue;
          const yy = o.series[j].priceToCoordinate(v);
          if(yy != null && Math.abs(yy - y) <= tol) return key;
        }
      }
      return null;
    },
    /** Item 36: the pane key whose host contains element `el` (a pane of this view), or null. */
    paneOfElement(el){
      for(const key of paneOrder){ const h = panes[key]?.el; if(h && el && (h === el || h.contains?.(el))) return key; }
      return null;
    },
    /** Item 36: sub-pane `key`'s host element, or null. */
    paneHostOf: key => panes[key]?.el || null,
    /** Item 36: sub-pane `key`'s plot in CSS px (its price and time axes left out), or null. Item 41 part 2: the library's
        pane of that index in the one chart. */
    plotSizeOf(key){
      const i = panes[key] ? paneIndexOf(key) : -1, c = main?.chart;
      const s = i > 0 && c && typeof c.paneSize === "function" ? c.paneSize(i) : null;
      return s && s.width > 0 && s.height > 0 ? { width: s.width, height: s.height } : null;
    },
    /** Item 36: the keys of the sub-panes in stacking order (instance ids, "rs"). */
    paneKeys: () => paneOrder.slice(),
    visibleLogicalRange: () => main ? main.chart.timeScale().getVisibleLogicalRange() : null,
    /** Item 18: show logical range `r` ("fit": every bar) on every chart now (a range button, a date gone to, the
        time axis' double click), as the keys move it: a key range waiting for its frame is dropped. */
    placeWindow(r){
      if(!main || disposed || !bars.length || !r) return false;
      if(r === "fit"){ keyRange = null; placeRange("fit", false); return true; }
      // item 27 fix round 2: a placement still waiting for its late apply (new bars placed, two frames) is replaced,
      // so that apply never takes this window back (a tail's window just after a boot paint, a button pressed then)
      if(placed && placed.waiting && placed.token === rangeToken){ keyRange = null; placeRange({ from: r.from, to: r.to }, false); return true; }
      return moveBy(() => ({ from: r.from, to: r.to }));
    },
    /** Item 27 fix round 2: the last range placed with new bars or by a fit ({id, range, at, current, waiting}) or
        null: `at` the visible range the library shows for it (null until a frame after it was applied), `current` no
        other placement since, `waiting` its late apply (two frames after new bars) still to come. */
    placement: () => placed && { id: placed.token, range: placed.range, at: placed.at && { from: placed.at.from, to: placed.at.to },
                                 current: placed.token === rangeToken, waiting: placed.waiting },
    /** Item 18: is the page point (clientX, clientY) on the time axis? Its width leaves the price axis' corner out.
        Item 41 part 2: the one chart's, under its last pane (the bottom of the library's own element); #41 fix round 2:
        less the rows collapsed above it (setCollapsed). */
    timeAxisAt(x, y){
      if(!main || disposed) return false;
      const ts = main.chart.timeScale(), box = main.chart.chartElement?.(), el = box && typeof box.getBoundingClientRect === "function" ? box : main.el;
      if(!ts || !el || typeof el.getBoundingClientRect !== "function" || typeof ts.height !== "function") return false;
      const r = el.getBoundingClientRect(), lay = paneLayout(), h = ts.height(), w = typeof ts.width === "function" ? ts.width() : r.width;
      // the chart's own height (the library keeps it even, its element may be a pixel taller)
      const bottom = (lay && lay.height > 0 && lay.height <= r.height ? r.top + lay.height : r.bottom) - collapsedHeight(lay);
      return h > 0 && x >= r.left && x <= r.left + w && y >= bottom - h && y <= bottom;
    },
    /* Item 40, the keys. Each false with no bars on screen. */
    /** Pan by `n` bars (below 0: towards the past), or with `page` by n screens. */
    panBars: (n, opts) => moveBy(r => panRange(r, n, bars.length, { ...opts, offset: (lookShown || lookNow()).rightOffset })),
    /** The first bar at the left edge, or (last) the latest bar with the usual space right of it. */
    jumpTo: end => moveBy(r => endRange(r, end, bars.length, (lookShown || lookNow()).rightOffset)),
    /** One step in (1) or out (-1); the right edge stays. */
    zoomBars: dir => moveBy(r => zoomRange(r, dir, bars.length, typeof main.chart.paneSize === "function" ? main.chart.paneSize().width : 0)),
    timeToX: t => main.chart.timeScale().timeToCoordinate(t),
    xToTime: x => main.chart.timeScale().coordinateToTime(x),
    priceToY: p => mainSeries.priceToCoordinate(p),
    yToPrice: y => mainSeries.coordinateToPrice(y),
    /** The crosshair taken down (item 41 part 2: the one chart's, in every pane). */
    clearCrosshairs(){ syncCross = false; syncAt = null; crossAt = null; if(main) main.chart.clearCrosshairPosition(); },
    /** Item 39 part 2 (the layout's crosshair sync): the main pane's crosshair at bar time `time` of the bars on screen,
        at `price` (another cell's pointer on the same symbol) or the bar's close; the library fires no crosshair event
        for it (the caller renders this view's legend; item 41 part 2: the library draws the vertical line through every
        pane of the chart itself). False (and cleared) when the bar is not on screen: not in the bars, or (fix round 2)
        its centre outside the window in view (the library drew the time axis' label at the window's edge, another time
        than the legend's bar). */
    crossTo(time, price = null){
      if(!main || disposed || !mainSeries) return false;
      syncCross = false; syncAt = null; crossAt = null;
      const i = time == null ? -1 : this.indexOfTime(time);
      const r = i < 0 ? null : main.chart.timeScale().getVisibleLogicalRange();
      if(i < 0 || !r || i < r.from || i > r.to){ main.chart.clearCrosshairPosition(); return false; }
      const v = Number.isFinite(price) ? price : bars[i]?.close;
      if(!Number.isFinite(v)){ main.chart.clearCrosshairPosition(); return false; }
      try{ main.chart.setCrosshairPosition(v, time, mainSeries); }catch(err){ main.chart.clearCrosshairPosition(); return false; }
      syncCross = true; syncAt = { time, price: Number.isFinite(price) ? price : null };     // item 41 part 2: crossUp
      crossAt = { key: "main", time };              // #41 fix round 1: mirrored into the sub-panes, as 4.2.0's cells.js had it
      return true;
    },
    /** Item 4: the image's charts: {main: the main pane's canvas, subs: [{key, el, canvas}] (each sub-pane shown, top to
        bottom; item 44: a folded pane, its label only, is not in the image)}, the time axis under the last pane of them.
        Item 41 part 2: cut from ONE screenshot of the chart (the library's: its panes stacked with their 1 px separators,
        then the time axis), so the image is laid out as it was with a chart per pane (js/screenshot.js puts its own
        separators between them). */
    takePaneScreenshots: () => paneShots(),
    takeMainScreenshot(){ return paneShots()?.main || null; },
    /** Item 4: screenshots of the visible sub-panes, top to bottom, as [{key, el, canvas}]. */
    takeSubPaneScreenshots(){ return paneShots()?.subs || []; },
    /** Real teardown: unsubscribe every handler, remove every chart. The object is dead after. */
    dispose(){
      if(disposed) return;
      disposed = true; rangeToken++;
      // item 36: the hosts it made go too (item 41 part 2: the panes go with the chart below)
      for(const k of Object.keys(panes)){ const p = panes[k]; p.el?.classList?.remove("maxed"); if(p.made) hosts.release?.(k); else if(p.el) p.el.hidden = true; }
      for(const k of Object.keys(panes)) delete panes[k];
      for(const k of Object.keys(cold)) delete cold[k];
      paneOrder = [];
      if(maxKey){ maxKey = null; if(hosts.col) delete hosts.col.dataset.max; }
      maxEl?.classList?.remove("maxed"); maxEl = null;
      try{ mainSeries?.detachPrimitive?.(bandPrim); }catch(err){}
      try{ mainSeries?.detachPrimitive?.(movePrim); }catch(err){}
      try{ mainSeries?.detachPrimitive?.(mainMirror); }catch(err){}
      try{ volSeries?.detachPrimitive?.(earnPrim); }catch(err){}
      try{ volSeries?.detachPrimitive?.(notePrim); }catch(err){}
      try{ axisHost?.detachPrimitive?.(axisPrim); }catch(err){}
      for(const s of [...markApis.keys()]) dropMarkers(s);          // item 41: the markers plugins
      try{ wmApi?.detach(); }catch(err){} wmApi = null;              // item 41: the watermark plugin
      paneSeries = []; axisHost = null;
      if(main){ drop(main); main = null; }
      axisShown = null; resizeOn = true;
      mark?.remove?.(); mark = null; markOwner = null;   // final audit A9: the corner mark goes with its charts
      bands = [];
      for(const c of cmps) c.series = null;              // item 20: removed with the chart
      cmps = []; rsBench = null; rsData = null; rsBase = -1;
      future = null; marks = { groups: [], k: 1, sig: null, series: null, byIndex: new Map(), byId: new Map(), list: [] }; markDue = false;
      lastLine = null; nudge = null; refPLs = []; drawn = []; countdown = null;                 // item 38
      mainSeries = volSeries = null; overlays = {}; overlayOrder = []; indCache = {}; trackers = {}; bars = []; raw = [];
      canvasOrder = []; canvasInsts = {};                                               // item 36 part 2
      trShown = trAdjusted = false;
      shownEvents = nextEvents = null; tIndex = new Map(); tailIdx = -1; held.clear(); pointerKey = null; syncCross = false; lastCross = null; syncAt = null;
      crossAt = null;
    },
    get disposed(){ return disposed; },
  };
}

/* ---------------- item 14: the Performance tab's drawdown chart ----------------
   A second, small lightweight-charts instance (90 px, in the sidebar) made here so every library
   call stays in this module (item 41 ports it with the rest). One Baseline series at 0: the
   drawdown in percent lies below it, filled with the palette's down colours (item 42 tokens:
   --down and the Baseline alphas), so it follows the theme and the up/down scheme. No pan or zoom
   (a finger scrolls the sidebar through it), no library logo and no corner mark (final audit A9: no chart shows
   the library's logo; the sidebar footer carries the text credit), daily dates on the time axis. */
export function drawdownOptions(lw, t){
  const o = themeOptions(t);
  return {
    autoSize: true,
    layout: { ...o.layout, fontSize: 10, fontFamily: FONT, attributionLogo: false },
    grid: { vertLines: { visible: false }, horzLines: { ...o.grid.horzLines } },
    crosshair: { mode: lw.CrosshairMode.Normal,
      vertLine: { ...o.crosshair.vertLine, width: 1, style: lw.LineStyle.LargeDashed },
      horzLine: { ...o.crosshair.horzLine, width: 1, style: lw.LineStyle.LargeDashed } },
    rightPriceScale: { ...o.rightPriceScale, scaleMargins: { top: 0.08, bottom: 0.04 } },
    timeScale: { ...o.timeScale, timeVisible: false, fixLeftEdge: true, fixRightEdge: true, lockVisibleTimeRangeOnResize: true },
    handleScroll: false, handleScale: false,
    hoveredSeriesOnTop: false,                     // item 41: as createOptions (4.2 kept the creation order)
  };
}
/** The drawdown series: a Baseline at 0, its line and fill in the down colours (theme-dependent;
    the same options recolour it). */
export function drawdownSeriesSpec(t){
  return { kind: "Baseline", options: {
    baseValue: { type: "price", price: 0 },
    topLineColor: t.down, topFillColor1: withAlpha(t.down, 0), topFillColor2: withAlpha(t.down, 0),
    bottomLineColor: t.down, bottomFillColor1: t.baseDnWeak, bottomFillColor2: t.baseDnStrong,
    lineWidth: 1, priceLineVisible: false, lastValueVisible: true,
    priceFormat: { type: "custom", minMove: 0.1, formatter: v => (Math.abs(v) < 0.05 ? 0 : v).toFixed(1) + "%" },
  } };
}
/** Make the drawdown chart in `host`. Returns {setData(points), applyTheme(), dispose(), chart}
    (points: [{time: "YYYY-MM-DD", value: percent}]). The chart is made at the first setData with
    points; the view is fitted two frames later (autoSize: never synchronously, pitfall 1). */
export function createDrawdownChart(host, { palette: paletteOf = () => T(), lwc = null, raf = null } = {}){
  const lib = () => lwc || globalThis.LightweightCharts;
  const frame = fn => (raf || globalThis.requestAnimationFrame)(fn);
  let chart = null, series = null, pal = null, gen = 0;
  const make = () => {
    const lw = lib(); pal = paletteOf();
    chart = lw.createChart(host, drawdownOptions(lw, pal));
    const spec = drawdownSeriesSpec(pal);
    series = addSeriesTo(chart, lw, spec.kind, spec.options);        // item 41: addSeries(BaselineSeries, ...)
  };
  return {
    setData(points){
      const pts = Array.isArray(points) ? points : [];
      if(!chart && !pts.length) return;
      if(!chart) make();
      series.setData(pts);
      const g = ++gen;
      frame(() => frame(() => { if(chart && g === gen) chart.timeScale().fitContent(); }));
    },
    applyTheme(){
      if(!chart) return;
      const t = paletteOf();
      if(t === pal) return;
      pal = t;
      chart.applyOptions(themeOptions(t));
      series.applyOptions(drawdownSeriesSpec(t).options);
    },
    /** Fit every point into view again (the tab shown after being hidden: its width was 0). */
    fit(){ if(!chart) return; const g = ++gen; frame(() => frame(() => { if(chart && g === gen) chart.timeScale().fitContent(); })); },
    dispose(){ if(chart){ chart.remove(); chart = series = null; } },
    get chart(){ return chart; },
    get series(){ return series; },
  };
}

/* ---------------- item 28: the Portfolio tab's value chart ---------------- */
/** The equity chart's two series: the portfolio's value as an area in the chart line colour, the
    benchmark (the same cash flows) as a line in the first compare colour; dollar labels. */
export function equitySeriesSpecs(t){
  const fmt = v => { const a = Math.abs(v), s = v < 0 ? "-" : "";
    return s + "$" + (a >= 1e6 ? (a / 1e6).toFixed(2) + "M" : a >= 1e4 ? (a / 1e3).toFixed(1) + "K" : a.toFixed(0)); };
  const priceFormat = { type: "custom", minMove: 1, formatter: fmt };
  return {
    value: { kind: "Area", options: { lineColor: t.line, topColor: withAlpha(t.line, t.alpha?.areaTop ?? 0.28),
             bottomColor: withAlpha(t.line, t.alpha?.areaBottom ?? 0.02), lineWidth: 2, priceLineVisible: false, lastValueVisible: true, priceFormat } },
    bench: { kind: "Line", options: { color: (t.cmp && t.cmp[0]) || t.text, lineWidth: 1, lineStyle: 0, priceLineVisible: false,
             lastValueVisible: true, crosshairMarkerVisible: true, priceFormat } },
  };
}
/** Make the portfolio's value chart in `host` (drawdownOptions' frame: no pan / zoom, no library logo).
    setData(points, benchPoints | null) with [{time: "YYYY-MM-DD", value}]; the view is fitted two
    frames later (pitfall 1). Every library call stays in this module (item 41). */
export function createEquityChart(host, { palette: paletteOf = () => T(), lwc = null, raf = null } = {}){
  const lib = () => lwc || globalThis.LightweightCharts;
  const frame = fn => (raf || globalThis.requestAnimationFrame)(fn);
  let chart = null, value = null, bench = null, pal = null, gen = 0;
  const make = () => {
    const lw = lib(); pal = paletteOf();
    chart = lw.createChart(host, drawdownOptions(lw, pal));
    const s = equitySeriesSpecs(pal);
    value = addSeriesTo(chart, lw, s.value.kind, s.value.options);    // item 41: addSeries(AreaSeries / LineSeries, ...)
    bench = addSeriesTo(chart, lw, s.bench.kind, s.bench.options);
  };
  const fit = () => { const g = ++gen; frame(() => frame(() => { if(chart && g === gen) chart.timeScale().fitContent(); })); };
  return {
    setData(points, benchPoints = null){
      const pts = Array.isArray(points) ? points : [];
      if(!chart && !pts.length) return;
      if(!chart) make();
      value.setData(pts);
      bench.setData(Array.isArray(benchPoints) ? benchPoints : []);
      fit();
    },
    applyTheme(){
      if(!chart) return;
      const t = paletteOf();
      if(t === pal) return;
      pal = t;
      chart.applyOptions(themeOptions(t));
      const s = equitySeriesSpecs(t);
      value.applyOptions(s.value.options); bench.applyOptions(s.bench.options);
    },
    fit(){ if(chart) fit(); },
    dispose(){ if(chart){ chart.remove(); chart = value = bench = null; } },
    get chart(){ return chart; },
    get series(){ return { value, bench }; },
  };
}

/* ---------------- item 25: the Macro tab's small charts ----------------
   Two more small instances in drawdownOptions' frame (no pan or zoom, no library logo; a finger scrolls the sidebar through
   them), every colour an item 42 token of the palette: a line over time, and the yield curve by maturity. */
const NO_LINE = "rgba(0,0,0,0)";
/** The options both share: the crosshair snaps to the values. */
function macroOptions(lw, t, fmt){
  const o = drawdownOptions(lw, t);
  return { ...o, crosshair: { ...o.crosshair, mode: lw.CrosshairMode.Magnet ?? lw.CrosshairMode.Normal },
           rightPriceScale: { ...o.rightPriceScale, scaleMargins: { top: 0.1, bottom: 0.08 } },
           timeScale: { ...o.timeScale, ...(fmt.tick ? { tickMarkFormatter: fmt.tick } : {}), ...fmt.time },
           localization: { timeFormatter: fmt.cross } };
}
/** The line over time of `kind`: "line", or "zero" (the part below zero in the down colour: an inverted curve). */
export function macroSeriesSpec(kind, t, fmt){
  const base = { lineWidth: 2, priceLineVisible: false, lastValueVisible: true, priceFormat: { type: "custom", minMove: 0.01, formatter: fmt } };
  return kind === "zero"
    ? { kind: "Baseline", options: { ...base, baseValue: { type: "price", price: 0 }, topLineColor: t.line, topFillColor1: withAlpha(t.line, t.alpha?.areaTop ?? 0.28),
        topFillColor2: withAlpha(t.line, t.alpha?.areaBottom ?? 0.02), bottomLineColor: t.down, bottomFillColor1: t.baseDnWeak, bottomFillColor2: t.baseDnStrong } }
    : { kind: "Line", options: { ...base, color: t.line } };
}
/** macro-model.js chartPoints as the series takes them: the stretch that begins at a point with `gap` is not drawn (4.2
    draws a line right over a date without a value; a stretch has its first point's colours). */
export function macroData(kind, points){
  const off = kind === "zero" ? { topLineColor: NO_LINE, topFillColor1: NO_LINE, topFillColor2: NO_LINE, bottomLineColor: NO_LINE, bottomFillColor1: NO_LINE, bottomFillColor2: NO_LINE } : { color: NO_LINE };
  return points.map(p => p.value == null ? { time: p.time } : p.gap ? { time: p.time, value: p.value, ...off } : { time: p.time, value: p.value });
}
/** The points with nothing drawn on either side (a value between two gaps): shown as dots, a line has none of them.
    None on a long line, where a dot is far wider than its date. */
export const DOTS_MAX = 500;
export const lonePoints = points => points.length > DOTS_MAX ? [] : points.filter((p, i) => p.value != null && (i === points.length - 1 || p.gap) && (i === 0 || points[i - 1].value == null))
  .map(p => ({ time: p.time, value: p.value }));
/** A series of dots over a line in its colour. */
const dotOptions = (color, r) => ({ color, lineVisible: false, pointMarkersVisible: true, pointMarkersRadius: r, crosshairMarkerVisible: false, lastValueVisible: false, priceLineVisible: false });
/** Make a chart of one series over time in `host` (kind as above; `fmt(v)` the axis' figures; `day(d)` a date in
    words). {setData(points), applyTheme(), fit(), dispose(), chart, series}. Made at the first points; fitted two
    frames later (pitfall 1). */
export function createMacroChart(host, { kind = "line", fmt = v => v.toFixed(2), day = null, palette: paletteOf = () => T(), lwc = null, raf = null } = {}){
  const lib = () => lwc || globalThis.LightweightCharts;
  const frame = fn => (raf || globalThis.requestAnimationFrame)(fn);
  let chart = null, series = null, dots = null, pal = null, gen = 0;
  const fit = () => { if(!chart) return; const g = ++gen; frame(() => frame(() => { if(chart && g === gen) chart.timeScale().fitContent(); })); };
  return {
    setData(points){
      const pts = Array.isArray(points) ? points : [];
      if(!chart && !pts.length) return;
      if(!chart){
        const lw = lib(); pal = paletteOf();
        chart = lw.createChart(host, macroOptions(lw, pal, { cross: d => (day && typeof d === "string" ? day(d) : String(d)) }));
        const spec = macroSeriesSpec(kind, pal, fmt);
        series = addSeriesTo(chart, lw, spec.kind, spec.options);       // item 41: addSeries(<Kind>Series, ...)
        dots = addSeriesTo(chart, lw, "Line", dotOptions(pal.line, 2));
      }
      series.setData(macroData(kind, pts));
      dots.setData(lonePoints(pts));
      fit();
    },
    applyTheme(){
      const t = paletteOf();
      if(!chart || t === pal) return;
      pal = t;
      chart.applyOptions(themeOptions(t));
      series.applyOptions(macroSeriesSpec(kind, t, fmt).options);
      dots.applyOptions({ color: t.line });
    },
    fit,
    dispose(){ if(chart){ chart.remove(); chart = series = dots = null; } },
    get chart(){ return chart; },
    get series(){ return series; },
    get dots(){ return dots; },
  };
}
/** The yield curve's lines: the latest (the chart line, solid), a month ago and a year ago (a compare colour and the
    tertiary grey, broken: never told apart by colour alone). */
export const CURVE_LINES = Object.freeze(["y1", "m1", "now"]);
export function curveSeriesSpecs(t, lw){
  const base = { lineWidth: 2, priceLineVisible: false, lastValueVisible: false, priceFormat: { type: "custom", minMove: 0.01, formatter: v => v.toFixed(2) } };
  return { now: { ...base, color: t.line },
           m1: { ...base, color: (t.cmp && t.cmp[3]) || t.text, lineStyle: lw.LineStyle.Dashed },
           y1: { ...base, color: t.level, lineStyle: lw.LineStyle.Dotted } };
}
/* 4.2's axis is time: the maturities stand on days in a row of one week (one weight, so every one keeps its label) */
const curveDay = i => `2001-01-${String(8 + i).padStart(2, "0")}`;
const curveAt = d => Number(String(typeof d === "string" ? d : d && d.day != null ? d.day : 0).slice(-2)) - 8;
/** Make the curve's chart in `host`: evenly spaced maturities, not time. setData(labels, {now, m1, y1}): the labels of
    the axis and each line's values in their order (null: a gap). */
export function createCurveChart(host, { palette: paletteOf = () => T(), lwc = null, raf = null } = {}){
  const lib = () => lwc || globalThis.LightweightCharts;
  const frame = fn => (raf || globalThis.requestAnimationFrame)(fn);
  let chart = null, series = {}, dots = {}, pal = null, gen = 0, names = [];
  const label = d => names[curveAt(d)] ?? "";
  const fit = () => { if(!chart) return; const g = ++gen; frame(() => frame(() => { if(chart && g === gen) chart.timeScale().fitContent(); })); };
  return {
    setData(labels, lines){
      if(!chart && !lines) return;
      names = labels || [];
      if(!chart){
        const lw = lib(); pal = paletteOf();
        chart = lw.createChart(host, macroOptions(lw, pal, { cross: label, tick: label, time: { tickMarkMaxCharacterLength: 2 } }));
        const specs = curveSeriesSpecs(pal, lw);
        for(const k of CURVE_LINES){
          series[k] = addSeriesTo(chart, lw, "Line", specs[k]);                                 // item 41: addSeries(LineSeries, ...)
          dots[k] = addSeriesTo(chart, lw, "Line", dotOptions(specs[k].color, k === "now" ? 3 : 2));   // a dot at every maturity that has a value
        }
      }
      for(const k of CURVE_LINES){
        const vals = names.map((_, i) => lines?.[k]?.[i] ?? null);
        series[k].setData(macroData("line", vals.map((v, i) => v == null ? { time: curveDay(i) } : { time: curveDay(i), value: v, gap: i < vals.length - 1 && vals[i + 1] == null })));
        dots[k].setData(vals.map((v, i) => ({ time: curveDay(i), value: v })).filter(p => p.value != null));
      }
      fit();
    },
    applyTheme(){
      const t = paletteOf();
      if(!chart || t === pal) return;
      pal = t;
      chart.applyOptions(themeOptions(t));
      const specs = curveSeriesSpecs(t, lib());
      for(const k of CURVE_LINES){ series[k].applyOptions(specs[k]); dots[k].applyOptions({ color: specs[k].color }); }
    },
    fit,
    dispose(){ if(chart){ chart.remove(); chart = null; series = {}; dots = {}; } },
    get chart(){ return chart; },
    get series(){ return series; },
    get dots(){ return dots; },
  };
}
