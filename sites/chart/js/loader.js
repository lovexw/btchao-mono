/* ---------------- data load & live refresh ----------------
   Item 39 (part 1): the loader loads INTO A CHART INSTANCE (js/chart-instance.js): every function takes the instance
   (or, for the toolbar's, the keys' and the feed's entry points, the active chart: loadChart's opts.chart, setSymbol's
   opts.chart, refreshLive(inst), chartView(inst)); the view's fields, bars and meta are that instance's model
   (`inst.model`: the page chart's is `state`), what the loader keeps about the view on its screen (the request whose
   bars are shown, their events, the cached paint being revalidated, the disk wait, the stream's held trade ...) is
   the instance's record, every draw goes through `inst.view`, and its requests use the instance's channels
   (channelOf: "chart", "live", "fill" for the page chart). The memory cache, the disk tier, the prefetcher and the W/M
   fills are the page's (keyed by view: every chart shares them). The header, the strip, the side panels, the
   watchlist's active row and the saved view follow the ACTIVE chart only. */
import { toast, dismissToast } from "./dom.js";
import { state, persistView, extOn, isIntraday, pageModel } from "./state.js";
import { activeChart, chartsShowing, channelOf, spreadTo, charts } from "./chart-instance.js";
import { isFred, parseFred, isQuoteless } from "./userdata.js";          // item 25
import { fredView, fredFrequency } from "./fred-model.js";
import { pricePrec } from "./format.js";
import { fetchChart, fetchQuote, prefetchChart, feedHealth, noteFeedMeta, noteStaleShown, feedViewChanged,
         abortChannel, channelBusy, isAbortError, resetSource, peekFred } from "./api.js";
import { pickQuote, delayMinutes } from "./api-routes.js";
import { viewKey, liveMergeAllowed } from "./requests.js";
import { carryLogicalRange, chartAsOf, chartLoadAction, chartLoadStep, staleNotOlder,
         sameChartView, staleCopyAt } from "./staleness.js";
import { loadFailKind, loadFailReason, failLabel, failToastText, failPane, revertPlan, retryState, posixLauncher,
         FAIL_TOAST_MS, SERVER_DOWN } from "./load-model.js";
import { loadIndicator, paintChartArea, showLoadPane, hideLoadPane, loadPaneView, setPaneStatus, checkedClock } from "./load-ui.js";
import { renderIntervalButtons, renderRangeButtons, renderTypeBtn } from "./toolbar.js";
import { compareFollow, compareTick } from "./compare.js";   // item 20
import { parseCandles, liveRangeFor, mergeLive, sameLiveTick, liveMeta, liveTrade, fillBucket, fillFor, refill, uncarryDay, lackBucket } from "./candles.js";
import { splitAfterTail, DISK_WAIT_MS } from "./bar-store-model.js";   // item 27: the tail after a disk paint
import { loadSpan, spanWindow, rangeLogical, keptLogical, windowBack, keepShown, laterHeld, mergeEvents, prependBars, scaleDividends, addedEvents } from "./history-model.js";   // item 18
import { historyShown } from "./history.js";   // item 18: the backfill follows the bars on screen
import { normPrefs } from "./prefs.js";
import { dateStr, tradeDateRule } from "./time.js";
import { periodKey } from "./indicators.js";                 // final audit A6: the rows' newest trade date
import { refDue, refRange, withoutEveningRow, RETRY_MS as REF_RETRY_MS, LACK_RETRY_MS } from "./period-ref.js";
import { renderScaleButtons } from "./scale.js";
import { sessions, answerAt, learnTradingWeek } from "./market.js";
import { createChartCache, cacheEntry, chartCacheKey, cachePaintAction, revalidateDecision, leavingEntry,
         loadFailStep, switchRequestDelay, createSettler, createPrefetcher, PREFETCH_FRESH_MS } from "./switching.js";
import { rebuildPriceLines, redrawDrawings, fixLegacyForView, dropHalfMade, refreshDrawnOn } from "./drawings.js";
import { renderLegend } from "./legend.js";
import { renderQuote, resetLastShownPrice, renderSymbolButton, renderNoQuote } from "./quote.js";
import { renderKeyStats, noteQuotes, noteQuoteFailed, keyStatsTick } from "./keystats.js";   // item 12: the strip, Details, extended-hours line
import { performanceTick } from "./performance.js";      // item 14: the Performance tab follows the symbol and its live price
import { financialsTick } from "./financials.js";        // item 15: the Financials tab follows the symbol (and its kind)
import { newsTick } from "./news.js";                    // item 21: the News tab and the N markers follow the symbol
import { insightsTick } from "./insights.js";            // item 23: Auto levels / Analyst targets follow the bars on screen
import { optionsTick } from "./options.js";              // item 24: the implied move's band follows the bars on screen
import { portfolioTick } from "./portfolio.js";          // item 28: a held symbol's average cost, trades and P/L on the chart
import { alertsTick } from "./alerts.js";                // item 30: the chart symbol's alert levels
import { notesTick } from "./notes.js";                  // item 34: the chart symbol's pinned notes, the Notes tab
import { riskTick } from "./risk.js";                    // item 35 fix round 1: an open position calculator follows
import { scaleTick } from "./scale.js";                  // item 38: the optional price lines and the bar countdown follow
import { markActiveRow, paintChartRow } from "./watchlist.js";
import { onQuotes, quotePending, markPending } from "./quote-store.js";
import { extToggleRange } from "./extended.js";
import { refreshSettings } from "./settings.js";   // item 47 fix round 1 (a no-op while the dialog is closed)
import { announceSoon } from "./announce.js";
import { syncChartEarnings } from "./chart-events.js";   // item 16: the earnings markers follow the bars on screen
import { loadAnnouncement } from "./a11y-model.js";
import { setStreamSink, streamFollow } from "./stream.js";                      // item 26: the Coinbase stream
import { foldTicks, holdTicks, heldOver, overlayBar, settleClosed } from "./stream-model.js";
/** Item 27 fix round 2: the failures where no answer could come (loadFailKind): the local server is not running, or it
    could not reach Yahoo Finance. A saved copy shorter than the view's span is shown then. */
const NO_FEED = new Set(["server", "upstream"]);

/** Load the current view. `opts.quiet` (item 7): a background catch-up of the view already on
    screen (data went stale: tab hidden for long, machine slept, feed outage). No spinner, no
    error box: on failure the chart is left exactly as it was (the stale banner reports it), and
    on success the visible range is carried over (carryLogicalRange), so the bars that filled the
    gap come into view at the right edge.
    `opts.retry` (item 7, fix round 1): the scheduler runs a load that failed because the feed did
    not answer again (staleness.js chartAction "reload"). No spinner; the error box stays up until
    a load succeeds, and the retried load's own `fit` is replayed.
    Item 8 (fix round 2): an answer the server served stale (X-CD-Cache: stale) is its last good
    copy for that URL, which can be older than the same view's bars on screen (the full-range copy
    dates from the view's first load; live ticks refresh only the live-range copy). Such a copy
    never replaces newer bars (staleness.js chartLoadAction, then chartLoadStep): a quiet load then
    leaves the chart as it is, as it does for a copy equal to the screen; any other load of the
    same view (Retry) redraws the bars on screen.
    Item 48: theme and chart-type changes no longer come through here (they recolour / swap the
    series in place, chart.js); a load is only for data, and it reuses the chart.
    Item 50 (instant switching): a user's load (not quiet, not a retry) looks for the view in the
    memory cache first (switching.js createChartCache: the last 30 views as they were last on
    screen) and paints it inside this call, before any await, so a keypress that switches to a seen
    view has its bars in the chart in the same frame. The network answer then revalidates the copy
    (revalidate(): item 8's rules as for a quiet catch-up, then the tail patched in place, or a full
    redraw with the visible range carried). While it is out the pill reads "cached → live", and
    its age is the copy's age (noteStaleShown). Below memory sits a disk tier hook for item 27
    (setDiskTier), then the network.
    Item 50 fix round 1: a user load's request can wait (switching.js switchRequestDelay): a
    cached paint's revalidation always waits SWITCH_SETTLE_MS, and an unseen view's load waits
    too while switches come fast or the key auto-repeats, unless it joins a prefetch of the same
    URL in flight. A newer load drops the waiting one, so a fast or held arrow key costs one Yahoo
    request for the row it stops on, not one per row passed. While it waits the chart stream counts
    as busy (chartView), so the scheduler neither retries nor polls in between.
    Item 19 fix round 1: `opts.carry` (the EXT toggle: the same symbol, interval and range with or
    without the extended-hours bars) keeps the window on screen by time over the new bars
    (placement: extended.js extToggleRange; a view showing every bar is fitted again), both for a
    cached paint and for the network's answer; a retry replays it. */
/* Item 39: what the loader keeps about the view on one chart's screen (the instance's record). */
const LAYER = Symbol("loader");
const my = inst => inst.layer(LAYER, () => ({
  lastFit: true,             // fit of the last ordinary load, replayed by a retry
  lastCarry: false,          // item 19 fix round 1: its carry (the EXT toggle), replayed with it
  lastKeep: null,            // item 18: its kept time window (an interval change), replayed with it
  shownView: null,           // the request whose answer is in the model's candles / meta
  shownEvents: null,         // item 50: that answer's dividends/splits (they go into the cache with it)
  revalSeq: 0,               // item 50: the load whose bars were painted from a cached copy
  copyOnScreen: false,       // item 27: the bars on screen are a cached copy (memory or disk) the server has not answered for since
  copyNote: null,            // final audit A7 fix round 1: that copy's refresh failed, in words (noteCopy; null: none)
  diskWaitSeq: 0,            // item 27: the user load waiting for its disk copy (the chart stream is busy meanwhile)
  answerSeq: 0,              // final audit A10b fix round 1: the user load holding its answer while it waits for its record
                             // (a covered copy read meanwhile goes under the answer: lookDisk paints none for it)
  liveSavedAt: -Infinity,    // item 27 fix round 1: when the view on screen was last sent to the disk (persistShown)
  // item 27 fix round 2: the bars on screen are a saved copy shorter than its view's span, shown because the span's request
  // found nothing answering (a 1Y visit's two years under 5Y with the server stopped): the span is loaded once it answers
  shortOnScreen: false,
  // a cached paint's range placement: `id` chart.js's record of it (the view's placement(): shown by the library yet,
  // nothing placed since), `byRange` the range's own window over the copy
  paintPlaced: { seq: 0, range: "fit", id: null, byRange: false },
  lastUserLoadAt: -Infinity, // fix round 1: performance.now() when the previous user load began
  settler: createSettler(),  // fix round 1: the user load whose request is waiting to settle
  streamHeld: null,          // item 26: the newest Coinbase trade and the forming bar's range over a Yahoo answer
  slowAt: -Infinity, slowTimer: null,   // item 26: the slower followers of the stream's ticks
  fredAsk: null,             // item 25: {symbol, base, to}: opened before it was known how often the series has a value
  dispose(){ this.settler.drop(); if(this.slowTimer != null){ clearTimeout(this.slowTimer); this.slowTimer = null; } },
}));
const LIVE_SAVE_MS = 60000;
/** Final audit A7 fix round 1: chart `inst`'s bars are a cached copy (item 50's memory, item 27's disk) whose refresh
    failed for its own request (`text`: the note, "MSFT: cached copy shown, not refreshed: <reason>"), or no longer
    (null: an answer the server did not serve stale came for them, or other bars went on screen). A layout's cells share
    the pill's chart stream, so the other cells' answers kept it LIVE while one cell showed a midday copy with nothing
    said: js/cells.js shows the note on that cell (none with one chart, whose pill is its own). */
function noteCopy(inst, text){
  const L = my(inst);
  if(L.copyNote === text) return;
  L.copyNote = text;
  cellHooks.copy?.(inst, text);
}
/** ... the note of a refresh that failed with `e` (`answered`: the request itself succeeded), or null when the local
    server is not answering (every request fails then, and the pill says so: OFFLINE). */
function copyFailNote(view, e, answered){
  const kind = loadFailKind(e, answered);
  return kind === "server" ? null : `${failLabel(view, null)}: cached copy shown, not refreshed: ${loadFailReason(kind, e, { fred: isFred(view.symbol) })}`;
}
/** The active chart (the header, the strip, the panels, the watchlist's row and the saved view are its). */
const isActive = inst => inst === activeChart();
/** Item 39 part 2: the load indicator's token for load `seq` of chart `inst` (each model counts its own loads). */
const tok = (inst, seq) => inst.id === "main" ? seq : inst.id + ":" + seq;

/* ---- item 50: the view cache, the disk-tier hook and prefetch ---- */
/** The memory tier: the last 30 views as they were on screen when they were left (live ticks
    included), plus prefetched views. */
export const chartCache = createChartCache();
/* Item 27: the disk tier under the memory cache (js/bar-cache.js chartDiskTier over IndexedDB, plugged in by main.js),
   {get(key, view) -> Promise<entry | null>, put(entry), older(view, firstTs, fromTs) -> Promise<chunk | null>}, entries
   shaped like switching.js cacheEntry, plus `disk` = {tail, dataAt}: the request that brings the copy up to date
   (bar-store-model.js tailPlan: period1 at one bar before the last five, or null: the whole span). A user load whose
   view memory does not hold asks it first, for at most DISK_WAIT_MS (the 2 px bar runs meanwhile): a copy is painted
   at once, then only its tail is asked (a split since the copy: the whole span again); without one, or once the wait
   is over, the span is asked as before (a copy that comes later still paints while that answer has not landed, and
   is revalidated by it). Written when a view is left (rememberShown) and when the bars on screen changed
   (persistShown: a load, a revalidation, a backfill chunk; js/bar-cache.js writes after a quiet moment).
   Fix round 2: an entry whose `disk.covered` is false (the record is shorter than the view's span) is never painted
   while the span is asked; it is shown only when that request fails with no answer (NO_FEED), as the OFFLINE copy. */
let diskTier = null;
export function setDiskTier(t){ diskTier = t || null; }
/** Item 27 measurement hook: loads answered by a tail after a disk paint, by the whole span (no tail possible, or a
    split since the copy), and tails that failed over to the whole span; fix round 2: `short`, shorter copies shown
    because the span's request found no answer. */
export const diskStats = { painted: 0, tails: 0, spans: 0, splits: 0, short: 0 };
/** Item 27 fix round 2: the view on chart `inst`'s screen is such a shorter copy (history.js asks no older bars
    meanwhile: the span brings them once the feed answers). */
export const shortShown = inst => my(inst).shortOnScreen && !!viewShown(inst);
/** Item 27: the backfill's chunk from the disk (history.js loadOlder), or null. */
export function diskOlder(view, firstTs, fromTs){
  if(!diskTier?.older) return Promise.resolve(null);
  try{ return Promise.resolve(diskTier.older(view, firstTs, fromTs)).catch(() => null); }catch(e){ return Promise.resolve(null); }
}
/** Item 27: the view on chart `inst`'s screen goes to the disk tier as it is now (after new bars came: a load, a
    revalidation, a backfill chunk; main.js, for every chart, when the page is hidden). The tier writes after a quiet moment. */
export function persistShown(inst){
  if(!diskTier?.put) return;
  const L = my(inst), m = inst.model;
  const e = leavingEntry({ view: L.shownView, meta: m.meta, candles: m.candles, events: L.shownEvents,
                           loadedSeq: m.loadedSeq, loadSeq: m.loadSeq, dataAt: feedHealth.dataAt("chart") });
  if(!e) return;
  L.liveSavedAt = Date.now();                                // fix round 1: the live ticks' next write a minute from now
  try{ diskTier.put(e); }catch(err){ /* a disk tier must never break a load */ }
}
/** Measurement hook (item 50 Accept): per user load, the time from the input event (setSymbol's
    opts.t0, e.g. a keydown's timeStamp; else the loadChart call) to the main series' setData, and
    where the bars came from: "memory" | "disk" | "network". `revalidated` counts how the network
    answers after a cached paint went on screen. */
export const switchStats = { count: 0, last: null, recent: [], revalidated: { same: 0, tail: 0, full: 0, keep: 0 } };
function noteSwitch(inst, t0, source, view){
  const at = inst.view.stats.mainSetDataAt;
  const rec = { symbol: view.symbol, interval: view.interval, range: view.range, source,
                ms: at == null || !Number.isFinite(t0) ? null : Math.round((at - t0) * 1000) / 1000 };
  switchStats.count++; switchStats.last = rec;
  switchStats.recent.push(rec); if(switchStats.recent.length > 100) switchStats.recent.shift();
}
// item 19: prepost is the EXT toggle as it applies to this interval (state.js extOn: intraday only); item 25: fredFrom goes
// with the view it belongs to (the one on screen is what a failed load goes back to and what is saved)
// Item 18: `span` is the data the view loads (history-model.js loadSpan: the range is only its window in view)
const currentView = m => ({ symbol: m.symbol, range: m.range, interval: m.interval, prepost: extOn(m.interval, m),
                            span: viewSpan(m.symbol, m.interval, m.range), ...(fredBack(m) ? { fredFrom: m.fredFrom } : {}) });
/* ---- item 18: the data a view loads, and where its window goes ---- */
const todayStr = () => dateStr(Date.now() / 1000);
/** The span `symbol` at `interval` loads for window `range` (`back`: days further back it must reach). Item 25: a FRED
    series comes whole from its store (no request), so it is always "max" and never backfilled. */
export function viewSpan(symbol, interval, range, back = 0){
  return isFred(symbol) ? "max" : loadSpan(interval, range, { back, today: todayStr() });
}
/** The chart request of a view: its span's window ({range} or period1=0 for "max"), never the range in view. */
export const requestOf = view => ({ symbol: view.symbol, interval: view.interval, prepost: !!view.prepost,
                                    ...spanWindow(view.span ?? viewSpan(view.symbol, view.interval, view.range)) });
/** Item 47: the empty bars right of the last one (Settings > Chart > Right offset), as the library's own fit. */
export const rightOffsetNow = () => normPrefs(state.prefs).rightOffset;
/** The view on screen goes into the cache as it is now, when it is left (the start of every load;
    switching.js leavingEntry says when). Item 27 fix round 2: not a copy shorter than its view's span (memory would
    hold it under that span's key and paint it as that view; the disk has it already). */
function rememberShown(inst){
  const L = my(inst), m = inst.model;
  if(L.shortOnScreen) return;
  const e = leavingEntry({ view: L.shownView, meta: m.meta, candles: m.candles, events: L.shownEvents,
                           loadedSeq: m.loadedSeq, loadSeq: m.loadSeq, dataAt: feedHealth.dataAt("chart") });
  if(!e) return;
  chartCache.put(e);
  try{ diskTier?.put?.(e); }catch(err){ /* a disk tier must never break a load */ }
}
/** Item 19 fix round 1: where a load of `view` puts the visible range over its bars `cs`, read
    while the bars on screen are still the old ones. place.carry (the EXT toggle): the window on
    screen kept by time (extended.js extToggleRange) when those bars are the same symbol, interval
    and range; else, or with nothing to carry, "fit". Otherwise place.fit: "fit", or null (left as
    it is: showChart's placeRange). */
function placement(inst, place, view, cs){
  if(place.carry){
    const shownView = my(inst).shownView, m = inst.model;
    const same = !!shownView && m.candles.length > 0 && shownView.symbol === view.symbol
              && shownView.interval === view.interval && shownView.range === view.range;
    const r = same ? extToggleRange(inst.view.visibleLogicalRange(), m.candles.map(c => c.time), cs.map(c => c.time)) : null;
    return r || rangeLogical(view.range, cs, view.interval, rightOffsetNow());
  }
  // item 18: an interval change keeps the dates in view where the new bars have them (place.keep, a time window)
  if(place.keep){ const r = keptLogical(place.keep, cs, view.interval, rightOffsetNow()); if(r) return r; }
  // item 18: "fit" is the range's window over the bars (they may hold more: 1Y on D loads two years)
  return place.fit || place.keep ? rangeLogical(view.range, cs, view.interval, rightOffsetNow()) : null;
}
/* ---- item 18 (item 1's deferred piece): a W/M bar Yahoo's trailing row made alone ----
   Yahoo sometimes sends no period row for the current week or month (GC=F and CL=F M on 2026-11-14 and 2026-11-26:
   November held only that day's row). parseCandles marks such a bar `partial` (its one day); one daily request
   for the bucket (range 5d for W, 1mo for M; channel "fill") gives the days before it, kept here, so every later
   answer of the same day (live ticks, a revalidation, a reload) completes its bar without asking again. */
const fills = new Map();          // SYMBOL|interval|bucket -> the earlier days (candles.js fillBucket's `fill`), or `none`
const FILLS_MAX = 40;
const fillKey = (sym, iv, bucket) => `${String(sym ?? "").toUpperCase()}|${iv}|${bucket}`;
let fillAsked = "";               // the bar (key and day) whose daily request is out
/** Fix round 1: Yahoo's daily answer had no earlier day of the bucket (the bucket's first weekday was a holiday:
    GC=F M on Mon 2027-01-04 after New Year's Day): the bar is whole as it is, until its day changes. Held like the
    earlier days, so the live ticks of that day ask nothing again (each asked once more before). */
const noneFill = b => ({ bucket: b.time, upTo: b.partial, none: true });
function keepFill(k, f){
  fills.delete(k); fills.set(k, f);
  if(fills.size > FILLS_MAX) fills.delete(fills.keys().next().value);
}
/** The view's symbol, interval and hours: the data of a view (fix round 1: a range button changes only its window). */
const sameData = (a, b) => !!a && !!b && a.symbol === b.symbol && a.interval === b.interval && !!a.prepost === !!b.prepost;
/** `cs` with its last bar completed from the earlier days held for it (a new array), or `cs`. */
function withFill(view, cs){
  const n = cs ? cs.length : 0, b = n ? cs[n - 1] : null;
  if(!b || !b.partial || !view) return cs;
  const base = fillFor(b, fills.get(fillKey(view.symbol, view.interval, b.time)));
  if(!base || base.none) return cs;
  const out = cs.slice(); out[n - 1] = refill(b, base);
  return out;
}
/* Final audit A10 fix round 1: a future's evening row moved to the next month (parseCandles) can leave the month that
   just ended with no row at all (CL=F M at 23:11 on Mon 2026-11-30: September, October and the evening's row): the moved
   bar names it (`lack`). Built whole from that month's daily bars (one request, channel "fill", as item 18's fill; the
   settled days, the evening being the next trade date's there too) and put before the last bar (askFill's callers, after
   every load); held per bucket, so another load of the view puts it back with no request. A bar held for it on screen,
   in memory or in the bar cache already stands (keepHeld: the bucket is blank in the answer). */
const lackKey = (sym, iv, bucket) => fillKey(sym, iv, bucket) + "|whole";
/** The bucket the last bar of `cs` names as lacking and the bar before it is not, or null. */
function lackOf(cs){
  const n = cs ? cs.length : 0, b = n ? cs[n - 1] : null;
  return b && typeof b.lack === "string" && !(n > 1 && cs[n - 2].time >= b.lack) ? b.lack : null;
}
let lackAsked = "";
function askLack(inst, view){
  const lk = lackOf(inst.model.candles);
  if(!lk || !view || (view.interval !== "1wk" && view.interval !== "1mo") || isFred(view.symbol)) return;
  const k = lackKey(view.symbol, view.interval, lk), held = fills.get(k);
  // (bar null: Yahoo's daily bars had none of its days; fix round 2: or lacked one of them, asked again from `retryAt`)
  if(held && !(held.retryAt <= Date.now())){ if(held.bar) putLack(inst, view, held.bar); return; }
  if(lackAsked === k) return;
  lackAsked = k;
  fetchChart({ symbol: view.symbol, interval: "1d", range: "1mo" }, { channel: channelOf(inst, "fill") }).then(ans => {
    if(lackAsked === k) lackAsked = "";
    const res = ans?.data?.chart?.result?.[0];
    if(!res) return;
    // fix round 2: Yahoo's one-row evening shape (18:00 New York until its daily answer has the settled row again) holds
    // no settled row of today: the month built from it would lack its last day, and was held for the session and saved
    // to the bar cache. Nothing is put (the month stays lacking, as with no daily bar of it) and it is asked again
    // LACK_RETRY_MS later (askLack runs on every load and on every poll that brings something new)
    const { bar: whole, short } = lackBucket(res, lk, view.interval);
    if(short){ keepFill(k, { bucket: lk, bar: null, retryAt: Date.now() + LACK_RETRY_MS }); return; }
    keepFill(k, { bucket: lk, bar: whole });
    if(whole) putLack(inst, view, whole);
  }).catch(() => { if(lackAsked === k) lackAsked = ""; });
}
/** The lacking bucket's bar `whole` put before the last bar on chart `inst`'s screen (still that view, still lacking it). */
function putLack(inst, view, whole){
  const L = my(inst), mo = inst.model, n = mo.candles.length;
  if(!L.shownView || !sameData(view, L.shownView) || mo.loadedSeq !== mo.loadSeq || lackOf(mo.candles) !== whole.time || !inst.view.hasChart()) return;
  const r = inst.view.visibleLogicalRange(), last = mo.candles[n - 1];
  mo.candles = [...mo.candles.slice(0, n - 1), whole, last];
  inst.view.setData({ prec: pricePrec(mo.meta.regularMarketPrice ?? last.close, mo.meta.priceHint), resetScale: false,
                      range: r ? { from: r.from + 1, to: r.to + 1 } : null });
  renderLegend(inst, last);
  if(isActive(inst)) renderKeyStats();
  scaleTick(inst);
  requestAnimationFrame(() => redrawDrawings(inst));
  persistShown(inst);                                      // item 27: the record holds it from now on
}
/** The bars on chart `inst`'s screen end with such a bar: ask its bucket's daily bars once and complete it in place
    (a tail update). Final audit A10 fix round 1: or with a bar naming a bucket they lack (askLack). */
function askFill(inst, view){
  askLack(inst, view);
  const mo = inst.model, n = mo.candles.length, b = n ? mo.candles[n - 1] : null;
  if(!view || !b || !b.partial || (view.interval !== "1wk" && view.interval !== "1mo") || isFred(view.symbol)) return;
  const k = fillKey(view.symbol, view.interval, b.time), asked = k + "|" + b.partial;
  if(fillAsked === asked || fillFor(b, fills.get(k))) return;       // out, or answered for this day (fix round 1: none too)
  fillAsked = asked;
  fetchChart({ symbol: view.symbol, interval: "1d", range: view.interval === "1wk" ? "5d" : "1mo" }, { channel: channelOf(inst, "fill") }).then(ans => {
    if(fillAsked === asked) fillAsked = "";
    const res = ans?.data?.chart?.result?.[0];
    if(!res) return;
    const shownView = my(inst).shownView;
    const m = mo.candles.length, last = m ? mo.candles[m - 1] : null;
    if(!shownView || !sameData(view, shownView) || mo.loadedSeq !== mo.loadSeq || !last || !last.partial || last.time !== b.time) return;
    const done = fillBucket(last, parseCandles(res, "1d"), view.interval);
    if(!done.fill){ keepFill(k, noneFill(last)); return; }
    keepFill(k, done.fill);
    inst.view.tickBars(mergeLive(mo.candles, [done]));
    renderLegend(inst, mo.candles[mo.candles.length - 1]);
    if(isActive(inst)) renderKeyStats();
    scaleTick(inst);
    requestAnimationFrame(() => redrawDrawings(inst));
  }).catch(() => { if(fillAsked === asked) fillAsked = ""; });
}
/* ---- final audit A6: the prior periods' high / low / close from the daily (intraday) or monthly (W) bars ----
   The previous day's lines and the pivots read the higher-timeframe bars (js/period-ref.js says why and when): one
   request per symbol and interval, held here for every chart of that symbol (a layout's cells, the next visit) and
   handed to each one's view (setPeriodRef); the chart's own bars give the levels until it answers, or with no feed.
   Asked after a load (afterShown), when a live answer brings a new trade date (refreshLive: the newest daily bar was
   not final until then), when older bars came in front (prependShown) and when a level kind is added (the view's
   periodsWanted, main.js). Fix round 1: after a cached paint (memory, prefetch, disk) the rows held are handed over at
   once, but a request waits for that paint's revalidation (revalidate), which item 50 lets the view settle first and
   drops on a newer switch: walking down the watchlist asks nothing of the symbols only passed. Each symbol and
   interval has its own request channel (`periods:SYM|1d`, `periods:SYM|1mo`): an intraday cell's and a W cell's asks
   of one symbol go out together without one aborting the other. Not written to the bar cache (item 27): a few months
   of daily rows, asked again at most once a trade date. Fix round 2: a live answer with nothing new asks too (when
   due), and a failure or a lack is asked again by a timer of its own (armPeriodRetry): a closed market's chart polls
   nothing. */
const periodRefs = new Map();        // SYMBOL|1d / SYMBOL|1mo -> {ref, newest, askedFor, reachS, fromS (A10: the reach asked for), at, inflight, failedAt, basis}
const PERIOD_REFS_MAX = 40;
const KS = s => String(s ?? "").toUpperCase();
/** The newest row's unit key under the symbol's trade-date rule (as the chart's view computes its own `last`). */
function newestUnit(rows, unit, meta){
  const b = rows[rows.length - 1];
  if(!b || typeof b.time !== "string") return null;
  return periodKey(Date.UTC(+b.time.slice(0, 4), +b.time.slice(5, 7) - 1, +b.time.slice(8, 10)) / 1000, unit, tradeDateRule(meta));
}
/** Hand the rows held for chart `inst`'s symbol to its view; its legend follows when a level changed. */
function handPeriods(inst, ref){
  if(!inst?.view?.setPeriodRef || !ref) return;
  if(inst.view.setPeriodRef(ref)){
    const cs = inst.model.candles;
    renderLegend(inst, cs[cs.length - 1]);
    requestAnimationFrame(() => redrawDrawings(inst));
  }
}
/* Fix round 2: a failed ask (a stale copy, rows Yahoo sent none of) and rows that LACK a period the chart's own bars
   hold are asked again by a timer of their own. refDue lets them go again after RETRY_MS / LACK_RETRY_MS, but only when
   something asks, and a closed market's chart asks nothing: feed.js waits for the next open (chartDueAt), staleness.js
   chartAction is "none" while its data is current, and the periods channel is a stream of its own (its failure never
   makes the chart poll). So a single failed daily request on an evening or a weekend would leave the levels on the
   chart's own bars (the pre-A6 values) until the next open or a user's action. One one-shot timer per symbol and
   interval, armed for the soonest of those retries, cleared by an answer that needs none; it calls askPeriods for every
   chart still showing that symbol (refDue decides: one request at most, the others find it in flight). A hidden page
   waits until it is seen again. Each retry that fails arms the next: one request per RETRY_MS at most, never a loop
   (a retry that is not due any more arms nothing). */
const periodRetries = new Map();     // SYMBOL|interval -> {timer, at: when the retry is due (ms epoch)}
const periodRetryOnShow = new Map(); // SYMBOL|interval -> the symbol: the retries that came due while the page was hidden
const PERIOD_RETRY_SLACK_MS = 1000;  // the timer fires once the retry is surely due
let periodShowHooked = null;         // the document whose visibilitychange runs them
function clearPeriodRetry(k){ const r = periodRetries.get(k); if(r){ clearTimeout(r.timer); periodRetries.delete(k); } periodRetryOnShow.delete(k); }
/** Arm the retry of `k` (rows of symbol `sym`) for `at` (ms epoch), unless one as soon is armed already; a time already
    past arms nothing (refDue said it is not due: nothing to ask). */
function armPeriodRetry(k, sym, at){
  const now = Date.now(), r = periodRetries.get(k);
  if(!Number.isFinite(at) || at <= now || (r && r.at <= at)) return;
  if(r) clearTimeout(r.timer);
  const timer = setTimeout(() => { if(periodRetries.get(k)?.timer === timer){ periodRetries.delete(k); retryPeriods(k, sym); } },
                           at - now + PERIOD_RETRY_SLACK_MS);
  periodRetries.set(k, { timer, at });
}
/** What held entry `e` of `k` still waits for, as chart need `need` sees it: a failure's (or a stale copy's) retry, or
    a lack's. */
function keepPeriodRetry(k, sym, e, need){
  if(!e || e.inflight) return;
  if(e.failedAt != null) armPeriodRetry(k, sym, e.failedAt + REF_RETRY_MS);
  if(e.ref && need?.lack) armPeriodRetry(k, sym, (e.at ?? 0) + LACK_RETRY_MS);
}
/** The retry of `k` came due: every chart still showing `sym` asks what it needs (refDue decides for each). */
function retryPeriods(k, sym){
  const doc = typeof document !== "undefined" ? document : null;
  if(doc?.hidden){
    periodRetryOnShow.set(k, sym);
    if(periodShowHooked !== doc && doc.addEventListener){
      periodShowHooked = doc;
      doc.addEventListener("visibilitychange", () => {
        if(doc.hidden || !periodRetryOnShow.size) return;
        const due = new Set(periodRetryOnShow.values()); periodRetryOnShow.clear();
        for(const s of due) for(const c of chartsShowing(s)) askPeriods(c);
      });
    }
    return;
  }
  for(const c of chartsShowing(sym)) askPeriods(c);
}
/** Ask (or hand over) the rows the level kinds on chart `inst` read, when due (period-ref.js refDue). Fix round 1:
    `opts.ask` false hands over what is held and asks nothing (a cached paint: its revalidation asks). Fix round 2: what
    is not due yet keeps the retry it waits for armed. */
export function askPeriods(inst, opts = {}){
  const view = inst ? viewShown(inst) : null;
  if(!view || isQuoteless(view.symbol) || !inst.view.periodRefNeed) return;
  let need = inst.view.periodRefNeed();
  if(!need) return;
  const sym = KS(view.symbol), k = `${sym}|${need.interval}`;
  let e = periodRefs.get(k);
  if(e){ periodRefs.delete(k); periodRefs.set(k, e); }      // the most recently used last (the first goes past PERIOD_REFS_MAX)
  if(e?.ref){ handPeriods(inst, e.ref); need = inst.view.periodRefNeed() || need; }   // the lack is the held rows'
  if(opts.ask === false) return;
  const now = Date.now();
  // fix round 2: not due yet: the retry a failure or a lack waits for is armed (a chart back on the symbol within
  // RETRY_MS of its failure, a lack seen first by another chart of it)
  if(!refDue(e, need, now)){ keepPeriodRetry(k, sym, e, need); return; }
  if(!e){ e = { ref: null, newest: null, askedFor: null, reachS: null, fromS: null, at: 0, inflight: false, failedAt: null, basis: null }; periodRefs.set(k, e); }
  if(periodRefs.size > PERIOD_REFS_MAX){ const old = periodRefs.keys().next().value; periodRefs.delete(old); clearPeriodRetry(old); }
  // final audit A10: from the reach asked for (the need's: refReach of the chart's first bar; never less than another
  // chart of the symbol asked for), not from what the last range happened to reach: that is the range's length back
  // from the moment it was asked, so every later ask (a new trade date, a lack's retry) took the next wider range
  // (BTC-USD's rows 93 -> 183 at 00:00 UTC -> 365 at the 00:30 retry). A wider one is asked only when the reach grew.
  const from = e.ref && e.fromS != null ? Math.min(need.from ?? Infinity, e.fromS) : need.from;
  const { range, reachS } = refRange(need.interval, from, now / 1000), askedFor = need.last, unit = need.unit, basis = need.basis ?? null;
  e.inflight = true;
  // "max" is the history's window (period1=EARLIEST_TS), never range=max: Yahoo answers that with 3-month bars for 1mo
  // (AAPL's "2025-12" row ran to February: 2025's close 264.18, measured in the app). Fix round 1: the channel is the
  // symbol's AND the interval's (one channel for both aborted the first of an intraday and a W cell's asks)
  fetchChart({ symbol: sym, interval: need.interval, ...spanWindow(range) }, { channel: `periods:${k}` }).then(ans => {
    const res = ans?.data?.chart?.result?.[0], meta = res?.meta || {};
    // fix round 1: a future's evening session: the next trade date's forming row under today's date is left out
    const rows = res ? parseCandles(need.interval === "1d" ? withoutEveningRow(res, tradeDateRule(meta)) : res, need.interval) : [];
    if(!rows.length){ e.failedAt = Date.now(); return; }
    // a copy the server served stale (Yahoo not answering) is no proof the day before had ended when it was made
    const stale = ans.cache === "stale";
    e.ref = { symbol: sym, interval: need.interval, bars: rows, asOf: stale ? null : askedFor };
    e.newest = newestUnit(rows, unit, meta);
    e.askedFor = stale ? null : askedFor; e.reachS = reachS; e.fromS = Number.isFinite(from) ? from : null;
    e.at = Date.now(); e.failedAt = stale ? e.at : null; e.basis = basis;
    for(const c of chartsShowing(sym)) handPeriods(c, e.ref);      // each view keeps the rows of its own interval
  }).catch(err => { if(!isAbortError(err)) e.failedAt = Date.now(); })
    .finally(() => {
      e.inflight = false;
      // fix round 2: the answer clears the retry; a failure (or a stale copy) arms it again for RETRY_MS, rows that
      // lack a period some chart of the symbol holds for LACK_RETRY_MS (its lack is known once the rows were handed in)
      if(periodRefs.get(k) !== e) return;                  // forgotten meanwhile (the map's oldest, a test's clear)
      clearPeriodRetry(k);
      keepPeriodRetry(k, sym, e, null);
      if(e.ref) for(const c of chartsShowing(sym)){
        const v = viewShown(c), n = v && KS(v.symbol) === sym ? c.view.periodRefNeed?.() : null;
        if(n?.interval === need.interval) keepPeriodRetry(k, sym, e, n);
      }
    });
}
/** Test hook: what is held (key -> {newest, askedFor, rows, asOf, failedAt, basis, retryAt (fix round 2: when the armed
    retry is due, or null)}). */
export const periodRefInfo = () => [...periodRefs.entries()].map(([k, e]) => [k, { newest: e.newest, askedFor: e.askedFor, rows: e.ref?.bars.length ?? 0,
                                                                                   asOf: e.ref?.asOf ?? null, failedAt: e.failedAt, basis: e.basis,
                                                                                   retryAt: periodRetries.get(k)?.at ?? null }]);
/** Test hook: forget them (and their retries' timers: fix round 2). */
export function clearPeriodRefsForTests(){
  periodRefs.clear();
  for(const r of periodRetries.values()) clearTimeout(r.timer);
  periodRetries.clear(); periodRetryOnShow.clear();
}

/** Test hook: the earlier days held (key -> fill). */
export const fillInfo = () => [...fills.entries()];
/** Test hook (item 27): forget them (a case that held some leaves none to the next). */
export function clearFillsForTests(){ fills.clear(); fillAsked = ""; lackAsked = ""; }

/* ---- item 18: the view on screen, for the backfill (js/history.js) ---- */
/** The request whose bars are on chart `inst`'s screen ({symbol, interval, range, prepost, span}), or null while a
    load of another view is out (or after one failed: its bars are not the model's view's). */
export const viewShown = inst => { const L = my(inst), m = inst.model;
  return L.shownView && m.loadedSeq === m.loadSeq && m.candles.length ? L.shownView : null; };
/** The dividends and splits on chart `inst`'s screen. */
export const eventsShown = inst => my(inst).shownEvents;
/** Older bars `chunk` (parsed, raw: item 17's factors as Yahoo sent them) for `view`, the view on screen: put in front
    of its bars (history-model.js prependBars: one bar of overlap, the dividend-factor seam), its `events` merged into
    those on screen (the D / S markers of the older bars), and drawn through the chart's setData with the visible
    range moved by the bars added, so nothing in view moves (item 48: the price scale the user may have dragged is
    kept). Every layer drawn from the bars follows that setData (indicators and their warm-up, Heikin-Ashi, the
    extended-hours bands, the markers and their thinning, the crosshair's index); the compare lines and the RS pane
    are aligned again (compare.js asks the same window for them). Returns the bars added (0: nothing older), or
    null when the view's bars are no longer those it was asked for (fix round 1: another symbol, interval or hours, a
    load of the view out, or its first bar not `opts.firstTs` any more); a range button changes only the window (the
    view's `range`), so a chunk asked before it is still put in front. `opts.prevClose`: the chunk answer's
    chartPreviousClose, for the legend's change of the new first bar. */
export function prependShown(inst, view, chunk, events, opts = {}){
  const L = my(inst), m = inst.model;
  if(!viewShown(inst) || !sameData(view, L.shownView) || !inst.view.hasChart()) return null;
  if(opts.firstTs != null && m.candles[0]?.ts !== opts.firstTs) return null;
  const { bars, added, price } = prependBars(m.candles, chunk, "prevClose" in opts ? { prevClose: opts.prevClose } : {});
  if(bars === m.candles) return 0;
  const r = inst.view.visibleLogicalRange();
  m.candles = bars;
  // those on screen win a shared key; fix round 1: a chunk put on the screen's price basis (a split since) brings its
  // dividends on it too
  L.shownEvents = mergeEvents(L.shownEvents, scaleDividends(events || null, price));
  inst.view.setEvents(L.shownEvents, m.meta);
  const last = bars[bars.length - 1];
  inst.view.setData({ prec: pricePrec(m.meta.regularMarketPrice ?? last.close, m.meta.priceHint), resetScale: false,
                      range: r ? { from: r.from + added, to: r.to + added } : null, shift: added });
  fixLegacyForView(inst);                                   // item 5: anchors that had no bar may have one now
  askPeriods(inst);                                         // final audit A6: the older bars' prior periods (a wider range when due)
  renderLegend(inst, last);
  compareFollow(inst);                                      // item 20: aligned on the longer timeline
  requestAnimationFrame(() => redrawDrawings(inst));
  if(!opts.fromDisk) persistShown(inst);                    // item 27: a network chunk goes to the disk too
  return added;
}
/** A range button changed the window on the same bars of chart `inst` (no load): the view on screen is of that range
    now (the saved view). Its `span` stays the one LOADED (the cache key it is kept under when left: those bars, with
    any history put in front since; "max" only when period1=0 was asked: history.js takes that as the start of the data). */
export function noteRangeShown(inst, range){
  if(!viewShown(inst)) return;
  const L = my(inst);
  L.shownView = inst.model.shownView = { ...L.shownView, range };
}

/* Item 18: an answer for the view on screen (a quiet catch-up, a Retry, a revalidation of a cached copy) brings the
   span only: the older bars on screen (backfilled history) are kept in front of it (history-model.js joinHistory),
   with their dividends and splits. Fix round 1: on the answer's price basis (a split that went ex since the bars on
   screen were loaded: the app open overnight, a symbol cached in memory), their dividends too; and the first bar
   kept carries the close before it (`prevClose`), the answer's chartPreviousClose being the close before ITS span. */
function keepOlder(inst, view, cs, events, r = null){
  const L = my(inst), m = inst.model;
  if(!m.candles.length || !sameData(view, L.shownView)) return { cs, events };
  // final audit A10: the bars on screen where Yahoo's answer has empty rows (a coin's last hour at 00:00 UTC, its daily
  // row of the day that ended, a future's settled day under the evening's row) and after its last bar stay; a coin's new
  // day never opens with the day before's extremes (Yahoo's restamped row). Fix round 1: one pure helper with the
  // prefetch (history-model.js keepShown / keepAnswer): a live last bar folds into the forming bar on screen, and a bar
  // on screen that was cut short when it was taken is not put back for a period that has ended since
  return keepShown(m.candles, m.meta, L.shownEvents, cs, events, r, view.interval);
}
/** Put a cached copy of `view` on screen at once: the steps of a load's apply, with no request.
    Not when this load is no longer current or already shows its bars, and never an older copy of
    the very view on screen (cachePaintAction). The pill's age becomes the copy's age; a cached
    body is not a check of the market, so the session book gets no time (item 49 gotcha).
    `place` = {fit, carry}: placement. Item 27 fix round 2: `short`, the copy is shorter than the view's span (shown
    after the span's request found no answer). */
function paintCached(inst, entry, view, seq, place, t0, source, short = false){
  const L = my(inst), m = inst.model;
  if(seq !== m.loadSeq || m.loadedSeq === seq) return false;
  const shown = m.candles.length ? { view: L.shownView, asOf: chartAsOf(m.meta, m.candles) } : null;
  if(cachePaintAction(view, shown, entry) !== "paint") return false;
  const range = placement(inst, place, view, entry.candles);   // before the bars on screen are replaced
  L.shortOnScreen = short;
  // item 27: a W/M bar completed from its earlier days (item 18's fill rides on the bar, also on disk): those days
  // are held again, so the revalidating answer's trailing-row-only copy of it is completed with no request
  const lastC = entry.candles[entry.candles.length - 1];
  if(lastC && lastC.fill && lastC.fill.bucket === lastC.time && (view.interval === "1wk" || view.interval === "1mo"))
    keepFill(fillKey(view.symbol, view.interval, lastC.time), lastC.fill);
  m.meta = entry.meta;
  m.candles = entry.candles;
  L.shownView = m.shownView = view; L.shownEvents = entry.events;
  inst.view.setEvents(entry.events, entry.meta);
  m.loadedSeq = seq; L.revalSeq = seq;
  L.copyOnScreen = true;                  // item 27: until the server answers for it (OFFLINE while it does not)
  noteCopy(inst, null);                   // final audit A7 fix round 1: another copy, its refresh out
  // item 45: no bar, no spinner, no pane: the bars are on screen in this same call (a load still
  // showing the bar for an earlier view has been superseded by this one)
  if(isActive(inst)){
    hideLoadPane();
    loadIndicator.stop();
    dismissToast("load");
  }
  const last = m.candles[m.candles.length - 1];
  inst.view.setData({ prec: pricePrec(m.meta.regularMarketPrice ?? last.close, m.meta.priceHint), resetScale: true, range,
                      fresh: !!place.fit || !!place.keep });
  // the skeleton goes if these are the first bars (item 27's disk copy at boot; item 39 part 2 fix round 1: it is the
  // page chart's, whichever cell is active)
  if(isActive(inst) || inst.model === pageModel) paintChartArea();
  // lightweight-charts 4.2 shows a range set by code a frame after it is applied, and a chart this paint made (the disk
  // copy at boot) gets it only two frames later: until then the range on screen is the previous view's (or the new
  // chart's own), which a full revalidation must not carry. Item 27 fix round 1: `byRange`, the window is the range's
  // own over the copy (not item 19's carried window, not item 18's kept dates). Fix round 2: `id`, chart.js's record of
  // this placement, which says when the library shows it and whether anything was placed since (the frame after the
  // paint read the new chart's own range, so a boot paint's revalidation took its own window for a move)
  const pl = range ? inst.view.placement() : null;
  L.paintPlaced = { seq, range, byRange: !!place.fit && !place.carry && !place.keep, id: pl && pl.current ? pl.id : null };
  if(source === "disk") diskStats.painted++;
  noteSwitch(inst, t0, source, view);
  // the pill's age is the copy's; it reads "cached → live" once the revalidation is out (loadChart)
  if(isActive(inst)) noteStaleShown("chart", entry.dataAt == null ? null : (Date.now() - entry.dataAt) / 1000, false);
  sessions.noteMeta(view.symbol, m.meta, null);
  afterShown(inst, { cached: true });     // final audit A6 fix round 1: the prior periods' rows asked by its revalidation
  if(isActive(inst)){
    refreshDelay(false, true);            // the exchange delay, if the session book already knows it
    persistView();                        // item 45: a view is saved once its bars are on screen
    speakView(view);                      // item 46
  }
  return true;
}
/** Item 46: the live region names a view the user asked for once it is on screen (symbol,
    interval, range, last price and change as the quote block shows them); a burst of switches
    (an arrow key held down the watchlist) speaks only the last one. */
function speakView(view){
  const p = document.querySelector("#qPrice"), c = document.querySelector("#qChg");
  announceSoon("view", loadAnnouncement(view, { price: p?.textContent, chg: c?.textContent }), 600);
}
/** Item 27: ask the disk tier for `view`. `painted` resolves the entry it painted, or null (none, refused, or not
    within DISK_WAIT_MS: a copy that comes later still paints while the network's answer has not landed). Fix round 2:
    `spare` resolves a record shorter than the view's span (`disk.covered` false: never painted here), or null. Final
    audit A10b: `held` resolves the entry whatever it covers when it was not painted (else null), once the paint was
    tried: loadChart waits for it before an answer goes on screen with nothing painted, and merges it under the answer.
    A10b fix round 1: a covered copy read while that load holds its answer (`answerSeq`) is not painted: painted after
    the answer it took the pill's age, the "saved copy" mark (OFFLINE) and the switch's source from the fresh load. */
function lookDisk(inst, view, seq, place, t0){
  const L = my(inst);
  let p;
  try{ p = Promise.resolve(diskTier.get(chartCacheKey(view), view)); }catch(e){ p = Promise.resolve(null); }
  const got = p.catch(() => null);
  const look = got.then(entry => entry && entry.disk?.covered !== false && L.answerSeq !== seq
                                 && paintCached(inst, entry, view, seq, place, t0, "disk") ? entry : null).catch(() => null);
  const spare = got.then(entry => entry && entry.disk?.covered === false ? entry : null);
  const held = look.then(v => v ? null : got);
  const painted = new Promise(res => {
    const t = setTimeout(() => res(null), DISK_WAIT_MS);
    look.then(v => { clearTimeout(t); res(v); });
  });
  return { painted, spare, held };
}
/** Fix round 2: a disk read's entry (`spare`; final audit A10b: `held`, or a retry's diskCopy), waiting at most DISK_WAIT_MS more
    (the request may fail, or its answer land, before a slow read is back). */
function diskSoon(p){
  return new Promise(res => { const t = setTimeout(() => res(null), DISK_WAIT_MS); p.then(v => { clearTimeout(t); res(v); }, () => { clearTimeout(t); res(null); }); });
}
/** The UI that follows new bars on chart `inst` (a load's apply, a cached paint, a full revalidation). Item 39: the
    layers of that chart; the header, the strip, the panels, the watchlist's row and the toolbar's buttons when it is
    the active chart; the per-symbol layers' ticks (news, levels, the band, positions, alerts, notes) hand every
    chart what is its symbol's. Final audit A6 fix round 1: `opts.cached` (a cached paint) asks no prior-period rows:
    those held are handed over, the request waits for the paint's revalidation (it settles first, a newer switch drops
    it: revalidate asks). */
function afterShown(inst, opts = {}){
  const m = inst.model, active = isActive(inst);
  syncChartEarnings(inst);                                // item 16: this symbol's earnings (held summary / quote) on its bars
  fixLegacyForView(inst);                                 // item 5: migrated anchors vs this view's bars
  refreshDrawnOn(inst);                                   // final audit A1: lines drawn on this view follow what it draws now
  rebuildPriceLines(inst);
  renderLegend(inst, m.candles[m.candles.length-1]);
  if(active){
    renderQuote();
    renderKeyStats();                                     // item 12: with the quote block, from the same meta
    performanceTick();                                    // item 14 (nothing while its tab is not shown)
    financialsTick();                                     // item 15: the rail follows the symbol's kind; the tab repaints while shown
  }
  newsTick();                                             // item 21: the N markers on these bars (the symbol's headlines)
  insightsTick();                                         // item 23: this symbol's levels / targets on its bars (asked when wanted)
  optionsTick();                                          // item 24: its implied move's band on its bars
  portfolioTick();                                        // item 28: its average cost, trades and P/L on these bars
  alertsTick();                                           // item 30: its alert levels on these bars
  notesTick();                                            // item 34: its pinned notes on these bars
  if(active) riskTick();                                  // item 35 fix round 1: an open calculator is this symbol's
  scaleTick(inst);                                        // item 38: its price lines, the countdown to its bar's close
  if(active) paintChartRow();                             // item 13: the active row shows the header's price (and the meta's name)
  compareFollow(inst);                                    // item 20: compare lines and RS aligned on these bars (asked when missing)
  if(active){
    renderTypeBtn();                                      // item 20: a ratio's candles are drawn as a line
    renderScaleButtons();                                 // item 25: no percent or indexed scale on a FRED series
  }
  askFill(inst, my(inst).shownView);                      // item 18: a W/M bar Yahoo's trailing row made alone, completed
  askPeriods(inst, { ask: !opts.cached });                // final audit A6: the prior periods' levels from the daily / monthly bars
  historyShown(inst);                                     // item 18: the backfill and its note follow these bars
  streamFollow();                                         // item 26: a crypto pair's Coinbase stream (opened once its bars are on screen; item 39 part 2: every cell's pair)
  cellHooks.shown?.(inst);                                // item 39 part 2: the cell's name and its note (js/cells.js)
  requestAnimationFrame(() => redrawDrawings(inst));
}
/* Item 39 part 2: what js/cells.js hears of a chart's loads: shown(inst) (new bars on screen), failed(inst, text,
   retry, view, place) (fix round 1: a chart's load failed: with nothing on screen, any chart (`retry` null: its view is
   the model's, retryChart); with bars on screen (`retry`: that view again, retryFailedView), a cell that is not the
   active one and (fix round 2) the active one too, whose toast says it: js/cells.js keeps it when the layout's symbol
   or interval sync spread that choice; `view` the view that failed (final audit A4: `place` its placement, for
   retrySynced; fix round 2: `reason`, the words after the label, from which js/cells.js makes each synced kind's
   note); the note `text` is shown while it is not the active cell), retry(inst) (chart `inst`'s Retry, its
   toast's or its full pane's: every other cell whose load failed is tried again), loading(inst) (final audit A4b fix
   round 1: chart `inst` starts a load the user asked for, loadChart's `user`: a symbol, interval or range of its own
   or spread by a sync, a layout's view, a press's retry; not the scheduler's retry nor a catch-up), copy(inst, text)
   (final audit A7 fix round 1: chart `inst` shows a cached copy whose refresh failed, `text` the note; null: no longer,
   noteCopy). */
const cellHooks = { shown: null, failed: null, retry: null, loading: null, copy: null };
export function setCellHooks(h){
  cellHooks.shown = h?.shown || null; cellHooks.failed = h?.failed || null; cellHooks.retry = h?.retry || null; cellHooks.loading = h?.loading || null;
  cellHooks.copy = h?.copy || null;
}
/** Item 39 part 2: chart `inst` became the active one (a press in its cell, the layout menu, a layout applied): the
    page's own UI follows it now (the symbol button, the strip, the side panels, the toolbar's buttons, the
    watchlist's highlighted row, the quote, the delay pill, the load indicator and the full-pane message). */
export function chartActivated(inst){
  if(!inst || !isActive(inst)) return;
  const m = inst.model;
  forgetOtherDelay();
  resetLastShownPrice();
  loadIndicator.stop();
  if(loadPaneView() && !sameChartView(currentView(m), loadPaneView())) hideLoadPane();
  renderViewControls();
  renderTypeBtn(); renderScaleButtons();
  // final audit A4: the bars on screen are its symbol's (its view's, or the view a load of another interval, range or EXT
  // of the same symbol is replacing: a layout reloading the active chart): its last good quote at once, no "—" between
  if(m.candles.length && (m.loadedSeq === m.loadSeq || my(inst).shownView?.symbol === m.symbol)){ renderQuote(); paintChartRow(); }
  // fix round 2: none of its symbol's bars yet (its first load failed or is out, or another symbol's load is out): the
  // header shows nothing of the chart left (its bars' renderQuote fills it in; loadFailed's, the bars it goes back to)
  else renderNoQuote();
  riskTick();
  const v = chartView(inst);
  if(v.busy && m.loadedSeq !== m.loadSeq) loadIndicator.start(tok(inst, m.loadSeq));
  paintChartArea();
  refreshDelay(false, true);
  streamFollow();
  feedViewChanged();
}
const sameEvents = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
/** Item 27 fix round 1: is the window on screen still the one the cached paint being revalidated placed, the range's
    own window over the copy? True before the library shows it; after, while the chart's visible range is the one it
    showed for it (a pan, a zoom, a range button, a date, a resize or a prepend since: false). Its revalidation then
    places the range's window over the answer's bars, as a fresh load does: a copy of an earlier session, painted with
    yesterday's 1D session (or last year's YTD), shows today's once the tail brings it.
    Fix round 2: "shown" is chart.js's word (chartPlacement), not a read in the frame after the paint: a chart the paint
    made (the boot's disk copy) gets its range two frames later, so that read was the new chart's own range and every
    such revalidation took the window for moved (yesterday's session kept). */
function paintWindowKept(inst){
  const L = my(inst), p = L.paintPlaced;
  if(p.seq !== L.revalSeq || !p.byRange || p.id == null) return false;
  const q = inst.view.placement();
  if(!q || q.id !== p.id || !q.current) return false;      // another window placed since (a prepend, a fit)
  if(!q.at) return true;                                   // not on screen yet: nothing can have moved it
  const r = inst.view.visibleLogicalRange();
  return !!r && Math.abs(r.from - q.at.from) < 1e-6 && Math.abs(r.to - q.at.to) < 1e-6;
}
/** Has the library shown chart `inst`'s cached paint's window (or another placed since)? Before, the range on screen
    is still the previous view's (or a new chart's own). */
function paintShown(inst){
  const L = my(inst), p = L.paintPlaced;
  if(p.seq !== L.revalSeq) return false;
  const q = inst.view.placement();
  return p.id == null || !q || q.id !== p.id || !q.current || q.at != null;
}
/** The network answer for a view painted from a cached copy (stale-while-revalidate). It is
    compared with what is shown exactly as a quiet catch-up compares it (item 8): a stale copy older
    than or equal to the screen leaves the cached paint as it is (its age stays on the pill). Else
    the tail is patched in place when the answer only changes the last bar or appends bars
    (mergeLive + the chart's incremental update: nothing is rebuilt), or the whole view is redrawn
    with the visible range carried when more changed (the range's window moved on, a split).
    The decision is switching.js revalidateDecision (fix round 1: pure and tested).
    Item 27: `opts.meta` replaces the answer's meta (a tail's: the market fields of the tail answer over the painted
    copy's, which keeps describing its span, as a live tick's do: candles.js liveMeta); `opts.dropOlder` (the whole span
    asked again after a split since a disk copy) keeps none of the painted bars the answer does not reach (they are
    on the old price basis and are never rescaled). */
function revalidate(inst, view, ans, r, cs0, opts = {}){
  const L = my(inst), m = inst.model, active = isActive(inst);
  const meta = opts.meta || r.meta || {};
  const shown = { view: L.shownView, asOf: chartAsOf(m.meta, m.candles) };
  // item 18: the copy painted may hold backfilled history the span's answer does not reach; a W/M bar completed
  let base = { cs: withFill(view, cs0), events: r.events || null };
  // final audit A10 fix round 2: `opts.held`, the bar cache's copy of a view painted from memory: when it ends later than the
  // bars on screen, the answer is merged over it first (the bars Yahoo blanks that only the record holds stay), then over
  // the screen's (keepOlder)
  const held = opts.held && !opts.dropOlder && sameData(opts.held.view, view) ? opts.held : null;
  if(held && m.candles.length && laterCopy({ candles: m.candles, meta: m.meta }, held) === held)
    base = keepShown(held.candles, held.meta, held.events, base.cs, base.events, r, view.interval);
  const kept = opts.dropOlder ? base : keepOlder(inst, view, base.cs, base.events, r), cs = kept.cs;
  const how = revalidateDecision(view, shown, ans.cache, chartAsOf(meta, cs), m.candles, cs,
                                 sameEvents(L.shownEvents, kept.events));
  switchStats.revalidated[how.kind]++;
  // final audit A6 fix round 1: the cached paint asked no prior-period rows; its revalidation (settled, not superseded) does
  if(how.kind === "keep"){ askPeriods(inst); return; }
  L.shortOnScreen = false;                                 // (fix round 2: the span's bars, or a covered copy's tail)
  if(ans.cache === "stale" && active) noteStaleShown("chart", ans.age, true);
  const fetchedAt = answerAt(ans, Date.now());
  // item 27 fix round 1: the paint's window untouched since: the range's own window over the bars brought (below)
  const reRange = paintWindowKept(inst), rangeNow = (L.shownView && L.shownView.range) || view.range;
  if(how.kind === "full"){
    // the user's view of the painted bars (a pan or zoom since is kept) once the library shows the
    // paint's placement; before that the range on screen is still the previous view's: place it again
    // ("fit", null, or item 19's carried window, itself carried from the painted bars onto these)
    const settled = paintShown(inst);
    const shownTimes = m.candles.map(c => c.time), nextTimes = cs.map(c => c.time);
    const placed = L.paintPlaced.range;
    const range = reRange ? rangeLogical(rangeNow, cs, view.interval, rightOffsetNow())
                : settled ? carryLogicalRange(inst.view.visibleLogicalRange(), shownTimes, nextTimes)
                : placed && placed !== "fit" ? carryLogicalRange(placed, shownTimes, nextTimes) : placed;
    m.meta = meta; m.candles = cs; L.shownEvents = kept.events;
    m.shownView = L.shownView;                             // the same view (revalidated), new bars
    // fix round 1: the session book learns the new meta object before the header reads it
    // (afterShown -> renderQuote -> renderMarketState finds its session by that object), as a
    // load's apply and a cached paint do; noted after it, the header classified the meta alone
    noteSession(inst, view, fetchedAt, r);
    inst.view.setEvents(L.shownEvents);
    inst.view.setData({ prec: pricePrec(meta.regularMarketPrice ?? cs[cs.length-1].close, meta.priceHint), resetScale: false, range });
    afterShown(inst);
  } else {
    // same range, same first bars: the meta's range fields are this view's too
    Object.assign(m.meta, meta);
    const n0 = m.candles.length;
    if(how.kind === "tail") inst.view.tickBars(mergeLive(m.candles, cs.slice(how.from)));
    // item 27 fix round 1: bars appended (a disk copy's tail: today's session after yesterday's) under the paint's
    // window: the range's window over them (the chart keeps the window's width in bars on update())
    if(reRange && m.candles.length > n0) inst.view.placeWindow(rangeLogical(rangeNow, m.candles, view.interval, rightOffsetNow()));
    noteSession(inst, view, fetchedAt, r);                 // before the header is rendered, as above
    if(how.kind === "tail") requestAnimationFrame(() => redrawDrawings(inst));
    if(m.candles[m.candles.length - 1]?.partial || lackOf(m.candles)) askFill(inst, L.shownView);   // item 27: a W/M bar of one day (another day's)
    renderLegend(inst, m.candles[m.candles.length-1]);
    if(active){
      renderQuote();
      renderKeyStats();
      performanceTick();                                   // item 14
      financialsTick();                                    // item 15
    }
    portfolioTick();                                       // item 28
    scaleTick(inst);                                       // item 38
    if(active) paintChartRow();                            // item 13
    askPeriods(inst);                                      // final audit A6 fix round 1 (the full branch: afterShown)
  }
  if(active) refreshDelay(true);
  persistShown(inst);                                      // item 27: the bars brought up to date go to the disk
}
/** Item 49: the session book learns the view's meta on chart `inst`'s screen (its trading periods, kind, when it
    was checked: `at`, null for a stale copy) and the trading week its bars show. Item 38 fix round 2:
    and the last trade of the answer `r` (after the meta's own). */
function noteSession(inst, view, at, r){
  const m = inst.model;
  sessions.noteMeta(view.symbol, m.meta, at);
  sessions.noteTrade(view.symbol, liveTrade(r, view.interval), at);
  sessions.noteWeek(view.symbol, learnTradingWeek(m.candles, view.interval));
}

/* Prefetch on intent (watchlist.js: a row the pointer rests on, keyboard focus, the next row in the
   direction of travel): the view a click on that row would load (current interval and range). The
   answer goes into the memory cache, so the later switch paints at once, and its request warms the
   server's 4 s chart cache, so the revalidation is a hit. Skipped for the view on screen (or
   loading), for a copy younger than PREFETCH_FRESH_MS and in a hidden tab. */
export const prefetchStats = { started: 0, kept: 0 };
const prefetcher = createPrefetcher({
  run: (view, signal) => { prefetchStats.started++; return prefetchChart(requestOf(view), signal).then(ans => keepPrefetched(view, ans)); },
  skip: view => document.hidden || sameChartView(view, currentView(am())) || freshInCache(view),
});
function freshInCache(view){
  const e = chartCache.peek(chartCacheKey(view));
  return !!e && e.dataAt != null && Date.now() - e.dataAt < PREFETCH_FRESH_MS;
}
async function keepPrefetched(view, ans){
  if(sameChartView(view, currentView(am()))) return;      // the load of this view (sharing this request) shows it
  const r = ans?.data?.chart?.result?.[0];
  if(!r || ans.data.chart?.error) return;
  let cs = withFill(view, parseCandles(r, view.interval)), events = r.events || null;
  if(!cs.length) return;
  // final audit A10 fix round 1: over a copy already held for the view, the answer goes through the same merge as a
  // revalidation (history-model.js keepShown): the bars it blanks (a coin's last hour at 00:00 UTC), those past its end
  // and the older history stay, a coin's restamped day is a bar of the live price; else the painted copy would lack them.
  // Fix round 2: the bar cache's copy (item 27) is held too: after a reload or an app start memory has none, and a
  // layout's other cell showing the view keeps only the record up to date, so the answer went into memory whole, was
  // painted on selection (memory first: the disk never looked at), and its revalidation and persistShown took the
  // blanked bars out of the screen and the record. The copy merged over is memory's, or the record's when memory has
  // none or one that ends earlier (a background request: the read costs nothing visible)
  const key = chartCacheKey(view), disk = await diskCopy(key, view);
  if(sameChartView(view, currentView(am()))) return;      // its load began meanwhile (it revalidates what it painted)
  const mem = chartCache.peek(key);
  const old = laterCopy(mem && mem.candles?.length && sameData(mem.view, view) ? mem : null, disk && sameData(disk.view, view) ? disk : null);
  if(old) ({ cs, events } = keepShown(old.candles, old.meta, old.events, cs, events, r, view.interval));
  const now = Date.now(), meta = r.meta || {};
  // a fresh answer is a real check of the market (fetched at answerAt); a stale copy is not
  sessions.noteMeta(view.symbol, meta, answerAt(ans, now));
  sessions.noteWeek(view.symbol, learnTradingWeek(cs, view.interval));
  const at = ans.cache === "stale" ? staleCopyAt(now, ans.age) : (staleCopyAt(now, ans.age) ?? now);
  if(chartCache.put(cacheEntry(view, meta, cs, events, at))) prefetchStats.kept++;
}
/** Final audit A10 fix round 2: the bar cache's copy of `view` (any length: a shorter record still holds the bars an
    answer may blank), or null; never throws. */
async function diskCopy(key, view){
  if(!diskTier?.get) return null;
  try{
    const e = await diskTier.get(key, view);
    return e && Array.isArray(e.candles) && e.candles.length ? e : null;
  }catch(err){ return null; }                              // a disk tier must never break a prefetch
}
/** Of two held copies of one view (memory's `a`, the record's `b`; either may be null) the newer data, `a` on a tie: the
    bars on screen when it was left. Final audit A10b: history-model.js laterHeld (of the same last period, the later
    quote: was the later last bar's ts, a tie for two D copies of one forming day). */
const laterCopy = (a, b) => laterHeld(a, b, e => e.candles);
/** Prefetch `sym`'s chart at the interval and range choosing it would load (the current ones; item 25: from a FRED
    series the user's own) for `slot` ("pointer" | "keys"), after `delay` ms (switching.js PREFETCH_DELAY_MS for a
    resting pointer, 0 for keyboard focus). */
export function prefetchSymbol(slot, sym, delay){
  // item 18: the span a click would load (sized per interval: history-model.js loadSpan), keyed by it; item 39: a
  // watchlist click loads into the active chart
  const m = am(), { interval, range } = nextBase(m), view = { symbol: sym, range, interval, prepost: extOn(interval, m), span: viewSpan(sym, interval, range) };
  prefetcher.want(slot, chartCacheKey(view), view, delay);
}
/** The pointer left the row / focus left the list: cancel that slot's prefetch. */
export function prefetchDrop(slot){ prefetcher.drop(slot); }
/** Test hook: the prefetcher's state now. */
export const prefetchInfo = () => ({ inFlight: prefetcher.inFlight(), pending: prefetcher.pending(),
  pointer: prefetcher.wanted("pointer"), keys: prefetcher.wanted("keys"), ...prefetchStats });

/* Item 8: the DELAYED pill's input. The v8 chart meta has no exchange delay, so the chart symbol's
   quote is asked once per symbol on the "quote" channel (/api/quote: it needs the crumb). While it
   is unknown (crumbless server, quote failed) the pill shows no delay; a live tick retries at most
   once a minute.
   Item 49 asked for the watchlist symbols without a quote in the same call; since item 13 the
   watchlist polls its own quotes (all members at boot, plus the chart symbol when its quote is due),
   so this asks only for the chart symbol, and only when no quote request carrying it is out (the
   watchlist's answer then sets the pill: the store listener below). */
let delayFor = null, delayTriedAt = 0;
const DELAY_RETRY_MS = 60000;
/** The active chart's model (the pill, the header: the page's state before there is one). */
const am = () => activeChart()?.model ?? state;
function forgetOtherDelay(){
  if(delayFor !== null && delayFor !== am().symbol){ delayFor = null; noteFeedMeta("chart", { delayMin: null }); }
}
function refreshDelay(force, bookOnly = false){
  const sym = am().symbol, now = Date.now();
  if(delayFor === sym || isQuoteless(sym)) return;          // item 25: no quote to ask for
  // item 50: a symbol whose quote the session book already holds needs no request
  if(sessions.hasQuote(sym)){
    delayFor = sym;
    noteFeedMeta("chart", { delayMin: sessions.info(sym)?.delayMin ?? 0 });
    return;
  }
  if(bookOnly || quotePending(sym) || (!force && now - delayTriedAt < DELAY_RETRY_MS)) return;
  delayTriedAt = now;
  const settled = markPending([sym]);
  fetchQuote([sym], { channel: "quote" }).finally(settled).then(a => {
    const at = Date.now(), fetched = answerAt(a, at);      // null for a stale copy (fix round 1)
    for(const q of a.data?.quoteResponse?.result || []) sessions.noteQuote(q, at, fetched);
    noteQuotes(a.data?.quoteResponse?.result, at, fetched);  // item 12: the strip's quote (and the watchlist symbols')
    const q = pickQuote(a.data, sym);
    if(am().symbol !== sym || !q) return;
    delayFor = sym;
    noteFeedMeta("chart", { delayMin: delayMinutes(q) });
  }).catch(e => {
    /* crumb unavailable (503), aborted by a newer symbol, or down: stays unknown */
    noteQuoteFailed([sym], e);                             // item 12: the strip does not ask the same at once
  });
}
/* Item 13: a quote for the chart symbol arrived (the watchlist's poll, this delay quote, the
   strip's refresh): the header shows it when it is newer than the chart meta (quote.js
   headerFigures; the watchlist's own listener repaints the active row from the same figures), and
   the DELAYED pill learns the delay from the session book (noted before the store). */
onQuotes(keys => {
  const m = am(), sym = m.symbol, k = String(sym ?? "").toUpperCase();
  if(!keys.includes(k)) return;
  if(m.meta && String(m.meta.symbol ?? "").toUpperCase() === k && m.candles.length) renderQuote();
  refreshDelay(false, true);
}, "loader");

/** opts: quiet / retry / carry (above); t0: the input event's timeStamp (switchStats); repeat: the
    keydown that asked for it is an auto-repeat (fix round 1: its request waits to settle). Item 39: opts.chart, the
    chart instance to load (default: the active chart: the toolbar's, the keys', the feed's). */
export async function loadChart(fit=true, opts={}){
  const inst = opts.chart || activeChart();
  if(!inst) return;
  const L = my(inst), m = inst.model, active = isActive(inst);
  const quiet = !!opts.quiet, retry = !!opts.retry && !quiet, user = !quiet && !retry;
  // item 45: a retry the user asked for (the full pane's Retry, or its health check finding the
  // server back): it shows the bar and "Checking…", where the scheduler's own retries show nothing
  const manual = retry && !!opts.manual;
  const t0 = Number.isFinite(opts.t0) ? opts.t0 : performance.now();
  let carry = !!opts.carry && !quiet, keep = quiet ? null : opts.keep || null;
  if(retry){ fit = L.lastFit; carry = L.lastCarry; keep = L.lastKeep; } else if(!quiet){ L.lastFit = fit; L.lastCarry = carry; L.lastKeep = keep; }
  const place = { fit, carry, keep };
  dropHalfMade(inst);                                       // item 37 fix round 1: another symbol's points half placed, its measure
  rememberShown(inst);                                      // item 50: the view being left, as it is now
  // item 25: a FRED series has no intraday bars, whatever chose the view (the start view, Import, another symbol's)
  if(isFred(m.symbol) && isIntraday(m)) fitFredView(inst, ivNow(m));
  L.settler.drop();                                         // fix round 1: a waiting request is superseded
  const seq = ++m.loadSeq;
  if(active) forgetOtherDelay();                            // never show the previous symbol's delay
  // Quiet: the bars on screen are this same view's and stay usable (drawings, clicks, capture)
  // while the catch-up request is out; nothing replaces the model's candles before the response, and a
  // user load still supersedes it because it bumps loadSeq again.
  if(quiet) m.loadedSeq = seq;
  abortChannel(channelOf(inst, "live"));                    // a pending live tick belongs to the old view
  let view = currentView(m);
  // item 18: an interval change keeping older dates in view loads far enough back for them
  if(keep){ const sp = viewSpan(view.symbol, view.interval, view.range, windowBack(keep, Date.now() / 1000)); if(sp !== view.span) view = { ...view, span: sp }; }
  // final audit A4b fix round 1: js/cells.js ends a failure of this chart's own with nothing on screen (its note named
  // the view this load leaves, and the page chart's skeleton stayed hidden until this load landed); a new failure says
  // so again
  if(user) cellHooks.loading?.(inst);
  // item 50: memory first, painted right here (no await before it); else the spinner, the disk tier
  // (item 27) and the network race
  const painted = user && paintCached(inst, chartCache.get(chartCacheKey(view)), view, seq, place, t0, "memory");
  let diskLook = null;
  if(user && !painted){
    // item 45: the bars on screen stay (never dimmed) until this view's are parsed; the 2 px bar
    // runs at once, the spinner joins it after 400 ms. A full pane about another view goes (the
    // skeleton shows meanwhile); one about this view stays up while it is tried again.
    if(active){
      if(!sameChartView(view, loadPaneView())) hideLoadPane();
      loadIndicator.start(tok(inst, seq));
    }
    if(diskTier) diskLook = lookDisk(inst, view, seq, place, t0);  // item 27: painted before the request, which then asks its tail
  } else if(manual && active){
    loadIndicator.start(tok(inst, seq));
    setPaneStatus(SERVER_DOWN.checking);
  }
  // final audit A10b: the bar cache's record of the view for a load that paints nothing of it (a user load: the disk look's
  // entry when it was not painted: a record shorter than the view's span, never painted while the span is asked, or (fix
  // round 1) a covered one whose read missed DISK_WAIT_MS and comes back after the answer; a retry, which never looks at
  // the disk: read while its request is out). An answer put on screen over nothing of this view is merged over it (below)
  const recRead = diskLook ? diskLook.held
                : retry && diskTier && !(m.candles.length && sameChartView(view, L.shownView)) ? diskCopy(chartCacheKey(view), view) : null;
  // fix round 1: while switches come fast the request waits for them to settle (switchRequestDelay)
  let wait = 0, joins = false, sincePrev = Infinity;
  if(user){
    const at = performance.now();
    joins = prefetcher.inFlightFor(chartCacheKey(view)); sincePrev = at - L.lastUserLoadAt;
    L.lastUserLoadAt = at;
  }
  let answered = false;                                     // the request itself succeeded
  try{
    // item 27: the disk copy first (DISK_WAIT_MS at most); one painted waits to settle as a memory copy does. Meanwhile
    // the chart stream counts as busy (chartView), so the scheduler neither retries nor polls in between
    let disk = null;
    if(diskLook){
      L.diskWaitSeq = seq;
      try{ disk = await diskLook.painted; } finally { if(L.diskWaitSeq === seq) L.diskWaitSeq = 0; }
      if(seq !== m.loadSeq) return;                         // a newer load superseded this one meanwhile
    }
    if(user) wait = switchRequestDelay({ joins, painted: painted || !!disk, repeat: !!opts.repeat, sincePrev });
    if(wait > 0){
      abortChannel(channelOf(inst, "chart"));               // a superseded load's answer would be dropped anyway
      const go = L.settler.wait(wait);
      if(L.revalSeq === seq && active) feedViewChanged();   // "cached → live" while it waits (chartView busy)
      if(!(await go) || seq !== m.loadSeq) return;          // a newer load dropped it
    }
    // final audit A10 fix round 2: a copy painted from memory may end before the bar cache's record (another writer kept
    // the record up to date since the view was left: a layout's other cell showing it, a compare line, the Performance
    // tab's history): the record is read while the request is out (only once the switch settled: none for the rows only
    // passed) and its bars go under the revalidation's merge too
    const heldDisk = painted && L.revalSeq === seq && diskTier ? diskCopy(chartCacheKey(view), view) : null;
    // item 27: after a disk paint only the copy's tail is asked (a prefetch of the span in flight is joined instead)
    const tail = disk && L.revalSeq === seq && !joins ? disk.disk?.tail || null : null;
    const req = tail ? { symbol: view.symbol, interval: view.interval, prepost: !!view.prepost, period1: tail.period1, period2: tail.period2 }
                     : requestOf(view);
    // channel "chart": starting this request aborts the superseded load still in flight. After a
    // cached paint it is the revalidation (a prefetch of the same URL still out is joined, not repeated)
    const pending = fetchChart(req, {channel: channelOf(inst, "chart")});
    if(L.revalSeq === seq && !wait && active) feedViewChanged();   // item 50: "cached → live" while it is out
    let ans = await pending;
    answered = true;
    if(seq !== m.loadSeq) return;                           // superseded by a newer request
    // item 27 fix round 2: a quiet load over a cached copy the server never answered for (the scheduler's, once it
    // answers again: a shorter copy's span, a copy whose tail failed) whose window nothing moved: the range's own window
    // over the answer, as its revalidation would have placed (carried, two stored years stayed under 5Y)
    const copyWindow = quiet && (L.copyOnScreen || L.shortOnScreen) && paintWindowKept(inst);
    L.copyOnScreen = false;                                 // item 27: the server answers (no longer OFFLINE, whatever comes)
    if(ans.cache !== "stale") noteCopy(inst, null);         // final audit A7 fix round 1: refreshed (a failure below notes again)
    // item 25 fix round 1: now its dates are known: the view it should have opened with (the rows are held: no request)
    if(L.revalSeq === seq) L.fredAsk = null;
    else if(refitFred(inst, view)){
      view = currentView(m);
      ans = await fetchChart(requestOf(view), {channel: channelOf(inst, "chart")});
      if(seq !== m.loadSeq) return;
    }
    if(tail){
      // item 27: the tail of a disk copy. Its answer joins the copy (revalidate -> keepOlder, on the seam of the bar of
      // overlap) with the market fields of its meta over the copy's (liveMeta); a split since the copy, or a tail Yahoo
      // has nothing for, asks the whole span again: the copy's bars are never rescaled
      const rt = ans.data?.chart?.result?.[0];
      const ct = rt && !ans.data.chart?.error ? withFill(view, parseCandles(rt, view.interval)) : [];
      const split = ct.length > 0 && splitAfterTail({ shown: m.candles, tail: ct, events: rt.events, dataAtMs: disk.disk.dataAt,
                                                      overlapTime: tail.overlapTime });
      if(ct.length && !split){
        diskStats.tails++;
        return revalidate(inst, view, ans, rt, ct, { meta: { ...m.meta, ...liveMeta(rt.meta) } });
      }
      if(split) diskStats.splits++;
      ans = await fetchChart(requestOf(view), {channel: channelOf(inst, "chart")});
      if(seq !== m.loadSeq) return;
      const r2 = ans.data?.chart?.result?.[0];
      if(!r2 || ans.data.chart?.error) throw noDataError(ans.data?.chart?.error?.description);
      diskStats.spans++;
      return revalidate(inst, view, ans, r2, withFill(view, parseCandles(r2, view.interval)), { dropOlder: split });
    }
    const d = ans.data;
    const r = d.chart?.result?.[0];
    if(!r || d.chart?.error) throw noDataError(d.chart?.error?.description);
    let cs = withFill(view, parseCandles(r, view.interval));   // item 18: a W/M bar Yahoo's trailing row made alone, completed
    // final audit A10b: the record (as a rule read long before the answer came; at most DISK_WAIT_MS more). Fix round 1: a
    // covered copy whose read comes back meanwhile is merged under this answer like a shorter record (`answerSeq`: lookDisk
    // does not paint it). Painted then, after the answer was recorded, it put the copy's age on the pill (STALE), marked
    // the bars a saved copy (OFFLINE once the server stopped) and gave the scheduler the copy's data time (a quiet full
    // reload at its next tick), none of which its revalidation undid
    let heldRec = null;
    if(recRead && L.revalSeq !== seq && !(m.candles.length && sameChartView(view, L.shownView))){
      L.answerSeq = seq;
      try{ heldRec = await diskSoon(recRead); } finally { if(L.answerSeq === seq) L.answerSeq = 0; }
      if(seq !== m.loadSeq) return;
    }
    if(L.revalSeq === seq){                                     // item 50: a cached paint is on screen
      if(disk) diskStats.spans++;
      const held = heldDisk ? await heldDisk : null;            // (read long before the answer came, as a rule)
      if(seq !== m.loadSeq) return;
      return revalidate(inst, view, ans, r, cs, { held });
    }
    // a stale copy older than this view's bars on screen is not used (fix round 2)
    const shown = m.candles.length ? { view: L.shownView, asOf: chartAsOf(m.meta, m.candles) } : null;
    // keep: a quiet load answered by an older or the same stale copy leaves the chart exactly as it
    // was (like a failed quiet load: nothing is touched on each backoff tick of an outage);
    // screen: another load of this view (Retry) answered by an older copy redraws the bars on screen
    const step = chartLoadStep(quiet, chartLoadAction(view, shown, ans.cache, chartAsOf(r.meta, cs)));
    if(step === "keep") return;
    // item 18: the same view's answer keeps the older bars on screen (backfilled history) in front of the span's
    let events = r.events || null;
    if(quiet || (shown && sameChartView(view, L.shownView))){ const k = keepOlder(inst, view, cs, events, r); cs = k.cs; events = k.events; }
    else{
      // final audit A10b: an answer put on screen over nothing of this view goes over the held copy as a revalidation's
      // does (history-model.js keepShown): the later of memory's and the bar cache's record. Applied raw, the bars Yahoo
      // sends empty were not on screen, and persistShown's merge (bar-store-model.js joinBars: the answer starts earlier
      // than a record shorter than the span) made the answer the record: BTC-USD D at 5Y (span 10y) over a 2y record
      // lost 11-30 between 00:00 UTC and Yahoo's filling it, and in its first minutes 12-01 opened at 11-30's extremes
      const mem = chartCache.peek(chartCacheKey(view));
      const copy = laterCopy(mem && mem.candles?.length && sameData(mem.view, view) ? mem : null,
                             heldRec && heldRec.candles?.length && sameData(heldRec.view, view) ? heldRec : null);
      if(copy) ({ cs, events } = keepShown(copy.candles, copy.meta, copy.events, cs, events, r, view.interval));
    }
    // item 45: an answer with no bars fails before anything on screen is replaced (the previous
    // view's bars, meta and events stay, and go on matching each other)
    if((quiet || step === "apply") && !cs.length) throw noBarsError();
    // captured now, not before the request: a pan or zoom made while it was out is kept
    // (the model's candles cannot change meanwhile: no live merge runs during a quiet load)
    const prevTimes = quiet ? m.candles.map(c => c.time) : null;
    const prevRange = quiet ? inst.view.visibleLogicalRange() : null;
    // any other load: fit, leave, or (item 19 fix round 1, the EXT toggle) the window on screen
    // carried onto the bars this load draws, read like the quiet carry after the request
    const range = quiet ? null : placement(inst, place, view, step === "apply" ? cs : m.candles);
    // item 39 part 2 fix round 1: whether this chart is the active one NOW (a press in another cell, or in this one,
    // while the request was out changes it): the page's UI and the saved view follow the chart active at the answer
    const activeNow = isActive(inst);
    if(step === "apply"){
      // the pill's age follows a stale copy put on screen (merged with this view's bars: never back)
      if(ans.cache === "stale" && activeNow) noteStaleShown("chart", ans.age, !!shown && sameChartView(view, L.shownView));
      m.meta = r.meta || {};
      m.candles = cs;
      L.shownView = m.shownView = view;
      L.shownEvents = events;
      L.shortOnScreen = false;            // item 27 fix round 2: the span's own bars
      if(!shown || !sameChartView(view, shown.view)) noteCopy(inst, null);   // final audit A7 fix round 1: another view's bars (a stale copy too)
      inst.view.setEvents(L.shownEvents); // drawn by the setData below (never if the load throws first)
      // item 49: its session (trading periods, kind; when it was checked: none for a stale copy)
      // and the trading week its daily/intraday bars show (fix round 1)
      noteSession(inst, view, answerAt(ans, Date.now()), r);
    }                                     // "screen" (Retry of this view): keep the bars on screen
    m.loadedSeq = seq;                                      // the model's candles now belong to this view
    if(!m.candles.length) throw noBarsError();
    if(activeNow) hideLoadPane();                           // a retry keeps it up until now
    // item 12: Yahoo's priceHint where it asks for more decimals (EURUSD=X, ^TNX: 4)
    const prec = pricePrec(m.meta.regularMarketPrice ?? m.candles[m.candles.length-1].close, m.meta.priceHint);
    // item 48: the chart is built once and reused; this is setData on its existing series. A quiet
    // catch-up keeps the user's view (carried onto the new bars) and any price scale they dragged
    // (item 27 fix round 2: over a copy's untouched window, the range's own: copyWindow above).
    inst.view.setData({ prec, resetScale: !quiet, fresh: copyWindow || (!quiet && (!!place.fit || !!place.keep)),
                        range: copyWindow ? rangeLogical(view.range, cs, view.interval, rightOffsetNow())
                             : quiet ? carryLogicalRange(prevRange, prevTimes, cs.map(c => c.time)) : range });
    // item 45: the first bars end the skeleton (item 39 part 2 fix round 1: the skeleton is the page chart's, so its
    // first bars end it whether or not it is the active cell)
    if(activeNow || inst.model === pageModel) paintChartArea();
    if(user) noteSwitch(inst, t0, "network", view);
    afterShown(inst);
    if(activeNow) refreshDelay(true);
    persistShown(inst);                                     // item 27: the bars on screen go to the disk
    // item 45: saved once its bars are on screen (fix round 1: by the chart active now; one that is not is saved by
    // js/cells.js cellShown, from afterShown above)
    if(!quiet && activeNow){ persistView(); dismissToast("load"); }
    if((user || manual) && activeNow) speakView(view);      // item 46: a view the user waited for
  }catch(e){
    // item 27 fix round 2: the span's request found no answer (the server stopped, or Yahoo out of its reach) and the
    // disk holds a copy of the view shorter than its span (a 1Y visit's two years, the view now at 5Y): that copy is
    // shown with the range's window over it, as a disk copy whose tail failed (the pill OFFLINE, or STALE while the
    // server answers), instead of the failed-load toast; the scheduler loads the span once the feed answers
    // (chartView().short), and history.js asks no older bars meanwhile
    if(user && diskLook && seq === m.loadSeq && L.revalSeq !== seq && !isAbortError(e) && NO_FEED.has(loadFailKind(e, answered))){
      const copy = await diskSoon(diskLook.spare);
      if(copy && seq === m.loadSeq && paintCached(inst, copy, view, seq, place, t0, "disk", true)){
        diskStats.short++;
        noteCopy(inst, copyFailNote(view, e, answered));    // final audit A7 fix round 1 (Yahoo's error: the pill may be another cell's)
        if(active) feedViewChanged();
        return;
      }
    }
    // silent (switching.js loadFailStep): superseded or aborted; a quiet load (same view, nothing was
    // replaced: the chart stays as it was); item 50: a cached paint of this view stays on screen, the
    // pill and the banner report the outage, and the scheduler's quiet catch-up retries it (its data
    // time is the copy's). Final audit A7 fix round 1: a failure of its own request (Yahoo's error for it, while the
    // pill may read another cell's answers) is noted on its cell until an answer refreshes it
    if(seq === m.loadSeq && L.revalSeq === seq && !quiet && !isAbortError(e)) noteCopy(inst, copyFailNote(view, e, answered));
    if(loadFailStep({ current: seq === m.loadSeq, aborted: isAbortError(e), quiet,
                      cachedPaint: L.revalSeq === seq }) === "silent") return;
    loadFailed(inst, e, answered, view, place, retry);
  }finally{
    // item 39 part 2: the chart active now (another cell may have become active while this load was out)
    if(seq === m.loadSeq && !quiet && isActive(inst)) loadIndicator.stop(tok(inst, seq));
  }
}
/** Item 45: the request was answered, but Yahoo has nothing for it (chart.error, or no result):
    `description` is Yahoo's own words when it gave some. */
function noDataError(description){
  const e = new Error(description || "no data for this symbol/interval");
  e.noData = true;
  if(description) e.description = String(description);
  return e;
}
function noBarsError(){
  const e = new Error("Yahoo returned no bars for this range/interval");
  e.noData = true; e.noBars = true;
  return e;
}
/** Item 45: a load that failed for real (not superseded, not a quiet catch-up, not a cached
    paint's revalidation: those stay silent, item 7's banner reports an outage).
    - Bars on screen (a symbol, interval, range or EXT change failed): they stay, the view goes back
      to theirs (symbol button, interval and range buttons, the watchlist's highlighted row, the
      saved view), and a toast names what failed and why, with Retry (it goes to that view again).
    - Nothing on screen (the first load, or after one): the full-pane message, with Retry; the
      scheduler retries it by itself when the feed did not answer (item 7), and a "server is not
      answering" pane also checks /api/health every 5 s (load-ui.js). `answered`: the request
      itself succeeded (an error after it is not the feed's); `again`: this was a retry (the
      status line says when it was tried; a retry never toasts). */
function loadFailed(inst, e, answered, view, place, again){
  const L = my(inst), m = inst.model, active = isActive(inst), shownView = L.shownView;
  const kind = loadFailKind(e, answered), fred = isFred(view.symbol);      // item 25: who did not answer
  if(m.candles.length && shownView){
    const symbolChanged = view.symbol !== shownView.symbol;
    const label = failLabel(view, shownView), reason = loadFailReason(kind, e, { symbolChanged, fred });
    if(!sameChartView(view, shownView)){
      Object.assign(m, revertPlan(view, shownView, m.prepost), { fredFrom: shownView.fredFrom ?? null });
      if(active) renderViewControls();
      renderLegend(inst, m.candles[m.candles.length-1]);    // its title names the view on screen again
    }
    m.loadedSeq = m.loadSeq;                                // the bars on screen are the model's view's again
    // fix round 1: a redraw while the load was out (a theme change, a pane resize, the stale banner)
    // projected nothing (drawings.js viewReady) and cleared the trend lines: draw them again, as
    // afterShown does for new bars
    requestAnimationFrame(() => redrawDrawings(inst));
    // item 39 part 2 fix round 1: a layout cell that is not the active one says it in a note of its own (js/cells.js),
    // never in the page's toast (with symbol sync on, every cell's failure raised it and the last one's Retry retried
    // that cell only); it is tried again (that view) when it becomes the active one, or by the active chart's Retry.
    // Fix round 2: the active chart's failure is told too (js/cells.js keeps a choice the layout's sync spread, so that
    // making another of those cells active tries it in every one of them, this chart too, and this chart notes it
    // once another cell is active)
    cellHooks.failed?.(inst, `${failLabel(view, shownView)}: ${reason}`, () => retryFailedView(inst, view, place), view, place, reason);
    if(!active) return;
    // final audit A4: the header shows the bars it went back to (a cell made active while this load was out showed "—"
    // beside the symbol asked for, and kept it until the next quote)
    renderQuote(); paintChartRow();
    refreshDelay(false, true);                              // the delay pill for that symbol, from the book
    persistView();                                          // (unchanged: the failed view was never saved)
    feedViewChanged();
    // its Retry: that view again on this chart, and the other cells whose loads failed too (the same symbol chosen
    // with symbol sync on, the same interval with interval sync on: each its own view)
    if(!again) toast(failToastText(label, reason), FAIL_TOAST_MS,
                     { id: "load", action: { label: "Retry", run: () => { retryFailedView(inst, view, place); cellHooks.retry?.(inst); } } });
    return;
  }
  // (the full pane, the strip and the tabs are the active chart's; item 39 part 2: another cell says it in a note of
  // its own, js/cells.js, and is tried again when it becomes the active one; fix round 1: the active one's failure is
  // told to js/cells.js too, which shows that note once another cell is made active)
  const why = loadFailReason(kind, e, { fred }), note = `${failLabel(view, null)}: ${why}`;
  cellHooks.failed?.(inst, note, null, view, null, why);
  if(!active) return;
  const ua = typeof navigator !== "undefined" ? navigator.userAgent || "" : "";
  const model = failPane(kind, { label: failLabel(view, null), reason: loadFailReason(kind, e, { fred }), e, fred,
                                 posix: posixLauncher(ua), checked: again ? checkedClock() : null });
  showLoadPane(model, { view, onRetry: () => { retryChart(inst); cellHooks.retry?.(inst); } });
  renderKeyStats();                                         // item 12 fix round 1: nothing will come: no "Loading…"
  financialsTick();                                         // item 15 fix round 2: nor in the Financials tab
}
/** The symbol button, the interval and range buttons (TR, EXT too) and the watchlist's highlighted
    row show the state's view; so does an open Settings dialog (item 47 fix round 1: Extended hours
    turned on there, then put back by a failed load, read on until the dialog was opened again). */
function renderViewControls(){
  renderSymbolButton();
  renderKeyStats();                                         // item 12: the strip follows the symbol put back
  performanceTick();                                        // item 14
  financialsTick();                                         // item 15
  newsTick();                                               // item 21: the symbol put back
  insightsTick();                                           // item 23
  portfolioTick();                                          // item 28
  alertsTick();                                             // item 30
  notesTick();                                              // item 34
  riskTick();                                               // item 35 fix round 1
  renderIntervalButtons(); renderRangeButtons();
  markActiveRow(am().symbol);
  refreshSettings();
}
/** Final audit A4: chart `inst` tries again a choice the layout's sync spread that it could not take (js/cells.js, when
    the cell is made active): only what the syncs `by` ("symbol", "interval", or a list of both) spread is the failed
    `view`'s (its symbol; its interval and range); the rest is the view the chart shows now (a change of its own since,
    or the other sync's newer choice: with symbol and interval sync on, a cell left on daily bars by a failed 1h choice,
    then given a new symbol, went back to the OLD symbol at 1h). `place`: that failure's placement. */
export function retrySynced(inst, view, by, place = null){
  if(!inst || !view) return;
  const m = inst.model, kinds = [].concat(by || []);
  let v = currentView(m);
  if(kinds.includes("symbol")) v = { ...v, symbol: view.symbol, fredFrom: view.fredFrom ?? null };
  if(kinds.includes("interval")) v = { ...v, interval: view.interval, range: view.range, prepost: extOn(view.interval, m) };
  retryFailedView(inst, v, place || { fit: true, carry: false, keep: null });
}
/** A failed load's toast Retry: that view again on chart `inst` (as it was asked for, with the same placement). */
function retryFailedView(inst, view, place){
  const m = inst.model;
  if(!sameChartView(view, currentView(m))){
    Object.assign(m, retryState(view, m.prepost), { fredFrom: view.fredFrom ?? null });
    if(isActive(inst)){ resetLastShownPrice(); renderViewControls(); }
  }
  resetSource();
  // item 18 fix round 2: with the time window an interval change was keeping (as loadChart's own retry replays it)
  loadChart(place.fit, { carry: place.carry, keep: place.keep, chart: inst });
}
/** Item 45: the full pane's Retry (and its health check finding the server back): the failed
    view's load again on chart `inst` (default: the active chart), as the scheduler's retry runs it, but with the
    bar and "Checking…". */
export function retryChart(inst = activeChart()){
  resetSource();
  return loadChart(false, { retry: true, manual: true, chart: inst });
}
/** Item 7 (fix round 1): what the chart poller needs to decide a tick of chart `inst` (default: the active chart;
    staleness.js chartAction). */
export function chartView(inst = activeChart()){
  if(!inst) return { loadedSeq: 0, loadSeq: 0, hasCandles: false, hasChart: false, busy: false, cached: false, copy: false, short: false };
  const L = my(inst), m = inst.model;
  // fix round 1: a user load whose request is waiting to settle counts as a load in flight (item 27: or its disk copy)
  const busy = channelBusy(channelOf(inst, "chart")) || L.settler.waiting() || (L.diskWaitSeq !== 0 && L.diskWaitSeq === m.loadSeq);
  return { loadedSeq: m.loadedSeq, loadSeq: m.loadSeq, hasCandles: m.candles.length > 0,
           hasChart: inst.view.hasChart(), busy,
           // item 50: a cached copy is on screen and the request revalidating it is out ("cached → live")
           cached: busy && L.revalSeq === m.loadSeq,
           // item 27: a cached copy (memory or disk) is on screen and no fresh answer has confirmed it yet: with the
           // local server not answering the pill reads OFFLINE (staleness.js feedView `copy`)
           copy: L.copyOnScreen && m.candles.length > 0,
           // fix round 2: that copy is shorter than the view's span: the next poll is the span's load (chartAction)
           short: L.shortOnScreen && m.candles.length > 0 };
}
/** Item 49 measurement hook: the scripting time of the live-tick handler (from the answer's arrival
    to the end of the repaint it triggers; the library's own drawing happens in its next frame),
    in ms. `same` counts ticks that brought nothing new (skipped after the comparison). */
export const tickStats = { count: 0, same: 0, last: null, max: 0, sum: 0, recent: [] };
function noteTick(t0, same){
  const ms = performance.now() - t0;
  tickStats.count++; if(same) tickStats.same++;
  tickStats.last = ms; tickStats.sum += ms; if(ms > tickStats.max) tickStats.max = ms;
  tickStats.recent.push(Math.round(ms * 1000) / 1000); if(tickStats.recent.length > 100) tickStats.recent.shift();
}
/** A live poll of chart `inst` (default: the active chart; feed.js). */
export async function refreshLive(inst = activeChart()){
  if(!inst) return;
  const L = my(inst), m = inst.model, active = isActive(inst);
  if(document.hidden || !m.candles.length || !inst.view.hasChart()) return;
  // A load in flight (or one that failed) leaves the previous view's bars in the model's candles:
  // merging the new symbol's tick into them would corrupt the last candle. The load brings fresh data.
  const key = viewKey(m);
  if(!liveMergeAllowed(m, key)) return;
  try{
    const { sym, iv, pp } = key;
    // poll: a tick while the previous live request is still out is skipped, not restarted
    // (loadChart aborts "live" explicitly when the view changes). Item 19: with extended hours on
    // the tick asks for them too (its pre-market / after-hours bars are marked and shaded alike)
    const ans = await fetchChart({ symbol: sym, range: liveRangeFor(iv, pp), interval: iv, prepost: pp },
                                 {channel: channelOf(inst, "live"), poll:true});
    const t0 = performance.now();
    if(!liveMergeAllowed(m, key)) return;                    // view changed while the request was out
    L.copyOnScreen = false;                                   // item 27: the server answers for the bars on screen
    const r = ans.data.chart?.result?.[0]; if(!r) return;
    if(ans.cache !== "stale") noteCopy(inst, null);           // final audit A7 fix round 1: a copy's failed refresh is over
    const meta = r.meta || {};
    // item 18: a W/M bar Yahoo's trailing row made alone takes the earlier days already asked for (no request)
    const cs = m.candles;
    // final audit A10: a coin's new day never opens with the day before's extremes (Yahoo's restamped row at 00:00 UTC);
    // mergeLive takes no bar before the last one on screen away (Yahoo's empty rows of them are simply not merged)
    const fresh = uncarryDay(withFill({ symbol: sym, interval: iv }, parseCandles(r, iv)), cs, meta, iv);
    if(ans.cache === "stale"){
      // fix round 2: the server's last good live-range copy can be older than the bars and quote on
      // screen (e.g. from an earlier visit to this view): merging it would rewind the header price
      // and the last bar
      if(!staleNotOlder(chartAsOf(m.meta, cs), chartAsOf(meta, fresh))) return;
      if(active) noteStaleShown("live", ans.age, true);
    }
    sessions.noteMeta(sym, meta, answerAt(ans, Date.now())); // item 49: the session can move on without new bars
    sessions.noteTrade(sym, liveTrade(r, iv), answerAt(ans, Date.now()));   // item 38 fix round 2: how late the feed is
    if(active){
      refreshDelay(false);                                    // still unknown (e.g. crumbless): retry, throttled
      keyStatsTick();                                         // item 12: the strip's quote may be due (rides this poll)
    }
    compareTick(inst);                                        // item 20: compare bars at their slower cadence (rides this poll)
    insightsTick();                                           // item 23: a failed or 6 h old answer asked again (rides this poll, new bars or not)
    optionsTick();                                            // item 24: the band goes when it expired or a new session opened (asks nothing)
    // item 17: a dividend that went ex since these bars were loaded rescales every older bar's
    // factor (fresh carries the new ones); total-return bars on screen are derived again, with
    // the range and any dragged price scale kept (D/W/M only: chart.js takeLiveFactors). Before
    // the "nothing new" check: the factors can move while the last bar does not.
    if(inst.view.takeLiveFactors(fresh)){ refreshDrawnOn(inst); requestAnimationFrame(() => redrawDrawings(inst)); }   // final audit A1: a dividend gone ex
    // final audit A3: and its D marker (or a split's S) now, not at the next full load: the answer's events the bars on
    // screen lack join theirs (in each chart's own poll, so in every cell of a layout), and go to the disk with them
    const evs = addedEvents(L.shownEvents, r.events || null);
    if(evs){ L.shownEvents = evs; inst.view.showEvents(evs, m.meta); persistShown(inst); }
    // item 26 fix round 1: the bars the Coinbase stream closed take Yahoo's own rows of them from the first answer taken
    // after their end (stream-model.js settleClosed): Yahoo publishes a coin's volume per completed minute, so that
    // answer is the one that completes a bar, and it comes once the stream has opened the next one. The chart replaces
    // the points from the first bar changed on (item 41 part 3: 5.x's historical update; at most once a poll: every
    // 30 s while streaming)
    const settled = settleClosed(cs, fresh, meta.regularMarketTime, iv);
    if(settled.from >= 0) inst.view.reviseBars(settled.from);
    // item 49: nothing new (same last bar and regularMarketTime): no merge, no indicator work, no
    // repaint; the feed's "last update" already moved when the answer was recorded
    // (final audit A6 fix round 2: the prior periods' rows still ask when due: a failure's or a lack's retry, a dividend
    // gone ex under a W chart's monthly rows; refDue is a few comparisons, and almost always says no)
    if(settled.from < 0 && sameLiveTick(cs, fresh, m.meta, meta)){ askPeriods(inst); noteTick(t0, true); return; }
    // item 26: the Coinbase stream's newer trade stands over this (older) answer: its price and time stay the
    // header's, and its range and price are folded back onto the forming bar Yahoo's row just replaced
    const held = heldOver(L.streamHeld, streamViewId(key), meta.regularMarketTime, Date.now());
    // item 50: the market fields only; the meta keeps describing the range it was loaded for (the
    // live range's chartPreviousClose would move the Baseline base, and the cached copy of this view)
    Object.assign(m.meta, liveMeta(meta));
    if(held){ m.meta.regularMarketPrice = held.price; m.meta.regularMarketTime = Math.floor(held.ts); }
    const n0 = cs.length;
    const applied = mergeLive(cs, fresh);
    const over = held ? overlayBar(cs[cs.length - 1], held) : null;
    if(over) applied.push(...mergeLive(cs, [over]));
    inst.view.tickBars(applied);                              // update() on every series, indicator tails only
    if(cs[cs.length - 1]?.partial || lackOf(cs)) askFill(inst, L.shownView);   // item 18: a new day of such a bar: its earlier days again
    askPeriods(inst);                                         // final audit A6: a new trade date: the day that ended, final now
    renderLegend(inst, cs[cs.length-1]);
    if(active){
      renderQuote();
      renderKeyStats();                                       // item 12: day range, volume, price marker
      performanceTick();                                      // item 14: the last day follows the live price
      financialsTick();                                       // item 15: the price against the analysts' targets
    }
    newsTick();                                               // item 21: the N markers' headlines when due (rides the chart's ticks)
    portfolioTick();                                          // item 28: the average cost's % and the legend's P/L follow the price
    scaleTick(inst);                                          // item 38: the day's high and low, the countdown
    if(active) paintChartRow();                               // item 13: the active row keeps the header's price
    noteTick(t0, false);
    // item 27 fix round 1: bars the ticks completed go to the disk now and then (at most once a minute: a reload's tail
    // then starts near the last bar seen, not where the view was loaded); item 26 fix round 1: so do bars Yahoo's
    // answer just completed
    const since = Date.now() - L.liveSavedAt;
    if((cs.length > n0 || settled.settled > 0) && (since >= LIVE_SAVE_MS || since < 0)) persistShown(inst);
  }catch(e){ /* aborted (silent) or feed error: recorded in feedHealth, shown by the pill/banner (item 7) */ }
}

/* ---------------- item 26: the Coinbase stream's ticks onto the bars on screen ----------------
   js/stream.js hands over the ticks it buffered, at most 4 times a second. They go through the same path as a live
   poll's bars (candles.js mergeLive + chart.js applyLiveBars: update() on every series, the indicators' tails only;
   item 49), as `live` bars on the interval's grid (stream-model.js foldTicks: the forming bar widens and takes the
   price, a tick past its end opens the next bar; no volume is ever added: the volume shown is Yahoo's). The header
   and the chart symbol's watchlist row are repainted together from the same figures (quote.js headerFigures, item
   13), with the legend, the price lines and the countdown (item 38); the strip, the Performance, Financials and
   Portfolio figures and an open position calculator follow at most once a second. Bars a tick opened go to the disk
   at most once a minute, as a poll's do (item 27). `streamHeld` keeps the newest tick and the forming bar's range,
   so a Yahoo answer older than them moves neither back (refreshLive). */
const streamViewId = key => `${String(key.sym ?? "").toUpperCase()}|${key.iv}|${key.pp ? 1 : 0}`;
const SLOW_MS = 1000;
/** Measurement hook: the scripting time of each tick flush (ms), as tickStats for the polls. */
export const streamTickStats = { count: 0, last: null, max: 0, sum: 0, bars: 0, opened: 0 };
function slowFollow(inst){
  const L = my(inst), now = Date.now();
  if(now - L.slowAt < SLOW_MS){
    if(L.slowTimer == null) L.slowTimer = setTimeout(() => { L.slowTimer = null; slowFollow(inst); }, SLOW_MS - (now - L.slowAt));
    return;
  }
  L.slowAt = now;
  if(isActive(inst)){
    renderKeyStats();                                       // item 12: day range, the price marker
    performanceTick();                                      // item 14
    financialsTick();                                       // item 15
  }
  portfolioTick();                                          // item 28: the average cost's % and the legend's P/L
  if(isActive(inst)) riskTick();                            // item 35: an open position calculator's price
}
/** Fold `ticks` ([{price, ts (s), at (ms)}]) of `sym` onto the bars on chart `inst`'s screen. -> true when they went on
    (false: another view, a load in flight, a hidden page, every tick older than the forming bar). `placed(tick)`
    (stream.js) hears the trade put on the bars before anything is repainted (the alerts the row's repaint evaluates read it). */
export function applyTicks(inst, sym, ticks, placed = null){
  const L = my(inst), m = inst.model, active = isActive(inst);
  if(document.hidden || !m.candles.length || !inst.view.hasChart() || !m.meta) return false;
  const key = viewKey(m), k = String(sym ?? "").toUpperCase();
  if(!liveMergeAllowed(m, key) || String(key.sym).toUpperCase() !== k || String(m.meta.symbol ?? "").toUpperCase() !== k) return false;
  const t0 = performance.now(), cs = m.candles, n0 = cs.length;
  const { bars, last } = foldTicks(cs[n0 - 1], ticks, key.iv, m.meta);
  if(!bars.length || !last) return false;
  // the header's price and its time (headerFigures: the newer of the meta's and the held quote's)
  m.meta.regularMarketPrice = last.price;
  m.meta.regularMarketTime = Math.floor(last.ts);
  inst.view.tickBars(mergeLive(cs, bars));                  // update() on every series, indicator tails only
  // fix round 1: a bar the trades closed (the one before, and any they opened and closed in this batch) is not
  // Yahoo's own row of it yet: `live` until Yahoo's answer taken after its end replaced it (refreshLive,
  // stream-model.js settleClosed), so item 27's record never takes it for final meanwhile (bar-store-model.js formingFrom)
  for(let i = Math.max(0, n0 - 1); i < cs.length - 1; i++) if(!cs[i].live) cs[i] = { ...cs[i], live: true };
  L.streamHeld = holdTicks(L.streamHeld, streamViewId(key), bars, last);
  if(typeof placed === "function") placed(last);
  renderLegend(inst, cs[cs.length - 1]);
  if(active){
    renderQuote();
    paintChartRow();                                        // item 13: the same figures as the header, in the same call
  }
  scaleTick(inst);                                          // item 38: the day's lines, the countdown to the new bar's close
  slowFollow(inst);
  const ms = performance.now() - t0;
  streamTickStats.count++; streamTickStats.last = ms; streamTickStats.sum += ms; if(ms > streamTickStats.max) streamTickStats.max = ms;
  streamTickStats.bars += bars.length; streamTickStats.opened += cs.length - n0;
  const since = Date.now() - L.liveSavedAt;
  if(cs.length > n0 && (since >= LIVE_SAVE_MS || since < 0)) persistShown(inst);   // item 27, as a poll's new bars
  return true;
}
/** What js/stream.js asks of the charts (registered here; a test puts it back with setStreamSink(streamSink)): the
    ticks of `sym` go onto every chart showing it (`placed` heard once, for the first); what the stream follows is the
    active chart's view. */
export const streamSink = {
  apply(sym, ticks, placed = null){
    let ok = false;
    for(const inst of chartsShowing(sym)) if(applyTicks(inst, sym, ticks, ok ? null : placed)) ok = true;
    return ok;
  },
  shown(){ const inst = activeChart(), m = inst?.model; return m ? { meta: m.meta, hasBars: m.candles.length > 0 && inst.view.hasChart() } : { meta: null, hasBars: false }; },
  /** Item 39 part 2: every chart on the page (the layout's cells: their pairs ride on the same socket). */
  all(){ const act = activeChart(); return charts().map(c => ({ symbol: c.model.symbol, meta: c.model.meta, hasBars: c.model.candles.length > 0 && c.view.hasChart(), active: c === act })); },
};
setStreamSink(streamSink);
/** Tests: what the stream holds over a Yahoo answer on chart `inst` (default: the active chart). */
export const streamHeldInfo = (inst = activeChart()) => { const h = inst ? my(inst).streamHeld : null; return h ? { ...h } : null; };
/* Item 25: the interval and range chosen for the user when a FRED series came on (fredView): state.fredFrom = {from, to}.
   `from` is put back by the next symbol while the view is still `to`, so 5-minute bars come back after a look at a yield.
   Fix round 1: it goes with the view on screen (currentView), so a switch that fails gives it back with that view, and it
   is saved with it, so a reload keeps it. */
const ivNow = m => ({ interval: m.interval, range: m.range });
const sameIv = (a, b) => a.interval === b.interval && a.range === b.range;
/** The user's own interval and range while the view of chart model `m` is the one chosen for the FRED series on it, else null. */
const fredBack = m => isFred(m.symbol) && m.fredFrom && sameIv(ivNow(m), m.fredFrom.to) ? m.fredFrom.from : null;
/** The interval and range the next symbol of chart model `m` starts from. */
const nextBase = m => fredBack(m) || ivNow(m);
function setView(inst, { interval, range }){
  const m = inst.model;
  m.interval = interval; m.range = range;
  if(isActive(inst)){ renderIntervalButtons(); renderRangeButtons(); }
}
/** Put the FRED series of chart `inst` on the view it opens with from the user's `base`. */
function fitFredView(inst, base, repaint = false){
  const L = my(inst), m = inst.model;
  const { id } = parseFred(m.symbol), freq = fredFrequency(id, peekFred(id)?.rows), to = fredView(base, freq);
  m.fredFrom = sameIv(to, base) ? null : { from: base, to };
  L.fredAsk = freq ? null : { symbol: m.symbol, base, to };
  if(repaint || !sameIv(ivNow(m), to)) setView(inst, to);
}
/** The first rows of such a series have come, for `view` on chart `inst`: is it to open with another one (set then)?
    Not when the user has chosen a view for it meanwhile. */
function refitFred(inst, view){
  const L = my(inst), p = L.fredAsk;
  if(!isFred(view.symbol) || !p) return false;
  L.fredAsk = null;
  if(p.symbol !== view.symbol || !sameIv(p.to, view)) return false;
  fitFredView(inst, p.base);
  L.fredAsk = null;                    // (still not known: one date only)
  return !sameIv(p.to, ivNow(inst.model));
}
/** The view for the symbol just chosen on chart `inst` from the user's `base`; `was`: the symbol before. */
function fitSymbolView(inst, base, was){
  const m = inst.model;
  if(isFred(m.symbol)) return fitFredView(inst, base, !isFred(was));
  m.fredFrom = my(inst).fredAsk = null;
  if(isFred(was) || !sameIv(ivNow(m), base)) setView(inst, base);
}
/** Show `sym` at the current interval and range of chart opts.chart (default: the active chart: the watchlist's,
    the search's, the keys'). opts.t0: the input event's timeStamp, for switchStats (item 50); opts.repeat: an
    auto-repeating keydown (fix round 1). A view seen before is painted from memory inside this call. */
export function setSymbol(sym, opts = {}){
  const inst = opts.chart || activeChart();
  if(!inst) return;
  // item 39 part 2: with the layout's symbol sync on, a symbol chosen for the active chart (the watchlist, the search,
  // the keys, a chip, a link: every caller without opts.chart) shows in every other cell too, each at its own interval
  // (final audit A4: spreadTo tells js/cells.js first: this choice supersedes the last one's failures)
  const linked = opts.chart ? [] : spreadTo("symbol", inst);
  showSymbol(inst, sym, opts);
  for(const c of linked) showSymbol(c, sym, opts);
}
function showSymbol(inst, sym, opts){
  const m = inst.model, active = isActive(inst);
  if(sym === m.symbol) return;
  const was = m.symbol, base = nextBase(m);
  m.symbol = sym;
  if(active) streamFollow();           // item 26: the previous pair's Coinbase socket is closed at once
  fitSymbolView(inst, base, was);      // item 25: a FRED series has no intraday bars
  if(active){
    renderSymbolButton();              // item 43 fix round 1: no badges of the previous symbol beside the new one
    renderKeyStats();                  // item 12: the new symbol's strip at once (its quote if known, else empty)
    performanceTick();                 // item 14: the Performance tab follows (its history after a settle)
    financialsTick();                  // item 15: the Financials tab (its statements after a settle; off the rail for a non-stock)
  }
  newsTick();                          // item 21: the News tab (the new symbol's headlines after a settle)
  insightsTick();                      // item 23: the settle starts; the old symbol's lines stay on its bars until the new ones
  portfolioTick();                     // item 28: the new symbol's position (drawn only on its own bars)
  alertsTick();                        // item 30: the new symbol's alert levels (drawn only on its own bars)
  notesTick();                         // item 34: the new symbol's notes (the thesis being typed is saved for the old one first)
  if(active){
    resetLastShownPrice();
    markActiveRow(sym);
  }
  loadChart(true, { t0: opts.t0, repeat: !!opts.repeat, chart: inst });
  if(active) persistView();            // item 50: saved after the paint, never in front of it
}
