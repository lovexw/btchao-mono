/* ---------------- price and indicator alerts (item 30) ----------------
   The rules, their evaluation and their words are pure (js/alerts-model.js); this module wires them:
   - Storage: the schema-2 document's `alerts` (one merge unit per alert, userdata.js) and
     `alertLog` (the last 200 firings). Of its own in localStorage only the device-local
     cd.alertSeen (when the newest data evaluated was fetched, per symbol; fix round 2).
   - One tab evaluates (Web Locks "chartdesk-alerts"; the tab the user last showed takes it, the
     others wait in line), so two tabs never both fire. It evaluates on every quote the app's one
     quote store receives (quote-store.js onQuotes: the watchlist's poll carries the alert symbols
     through item 22's registry, addQuoteSymbols("alerts")), and while quotes are unavailable on
     the spark closes that price the rows then (watchlist.js onSparkPrices) and the chart's own
     ticks for its symbol (pickSource: the newest by when it was fetched, so a quote held from
     before an outage never hides the prices the app shows; fix round 2). Item 26: the chart's crypto
     pair's Coinbase trades (js/stream.js) are evaluated as they reach the header and its row (the
     row's repaint calls evaluate, which keeps item 31's turns), the newest trade by its own time
     (pickSource "stream"; the volume stays the quote's). Unavailable is any way a
     quote cannot be had fresh (quote-store.js quoteOut; fix round 3): a 503, a failed request, and a
     copy the server served stale, which a long-running server does for every list it has answered
     before. A firing's state (armed,
     lastFiredAt, the zone) and its log entry are committed (localStorage now, the data folder
     800 ms later) BEFORE it is delivered, so neither a reload nor another tab fires it again. A tab
     that takes over first adopts the alerts and the history of the shared localStorage copy, where
     the last tab's newest edits and firings are before the data folder has them (userdata.js
     adoptAlerts; fix round 3: whole alerts, new and deleted ones too, and it does not write its own
     older copy over that one), and evaluates nothing older than the newest data that tab
     evaluated (fix round 2).
   - While the page is hidden the watchlist does not poll (item 49), so the evaluating tab asks
     its alert symbols' quotes itself, at each symbol's watchlist cadence (the browser slows a
     hidden tab's timers to about once a minute); never in Manual polling. While a symbol's quote is
     out it asks its spark close instead, also in the shown page (fix round 3).
   - Indicator alerts (moving average, RSI, 52-week high / low) read the symbol's daily closes
     (2 years, /api/chart; item 14's full history when it holds a fresher copy) with today's live
     price as the last close, asked again at most every 5 minutes and only once the day changed;
     on a new day nothing is measured until that answer is in (fix round 2), and a copy the server
     served stale is not that answer unless it ends on that day (fix round 3).
   - Delivery: a toast that stays until dismissed (all tabs), the live region (item 46's
     announce), and, from the evaluating tab, a desktop notification (permission asked only from
     a click), a short WebAudio beep (no audio file; Settings > Alerts: sound, volume) and the tab
     title flashing while the window is not looked at.
   - Creation: the top bar's bell (the chart symbol), the chart's right-click menu ("Add alert at
     342.10…", js/chart-menu.js), Alt+click on the chart (at once, once, from the side of the
     price), a watchlist row's bell and menu entry. A price alert is a bell-labelled dashed line on
     its symbol's chart (chart.js setAlerts), dragged to change the level; never a drawing.
   - Item 33: reminders (kind `date`: the Calendar tab's "one day before", or any day) read only the
     computer's clock: evaluated by the same tab on its 15 s check, shown or hidden, in Manual
     polling too, and when a tab starts or takes over, so one whose time passed while ChartDesk was
     closed fires then. They ask no quote and leave the per-symbol "newest data seen" alone.
   - The Alerts sidebar tab (order 60): the active alerts (on / off, edit, delete with Undo) and
     the history; "Alerts are checked only while ChartDesk is open in a browser tab".
   - Item 31: a background checker may check them while ChartDesk is closed (the owner's edition),
     from the same data folder. The two take turns (alerts-model.js CHECKER): the evaluating tab
     tells the data folder it is watching at least every 45 s, shown or hidden (POST
     /api/userdata/alerts-heartbeat on the 15 s check), and after a gap (it just took over, was
     frozen or asleep, a heartbeat failed) it says so again and reads the data folder before it
     evaluates, so it never fires what the checker recorded meanwhile. The heartbeat's answer
     names the checker ("... and by the background alert checker while it is closed"); a tab that
     sends none (another tab evaluates, no enabled alert yet) asks for it (GET on that route) when
     it shows the Alerts tab or the dialog. */
import { $, toast } from "./dom.js";
import { state, viewOnScreen } from "./state.js";
import { getDoc, commit, checkServer, storeApi } from "./sync.js";
import { LS_DOC, LS_SYNC, adoptAlerts } from "./userdata.js";
import { registerSidebarTab, selectTab, isTabShown } from "./sidebar.js";
import { showView, showChartView } from "./layout.js";
import { mountEmptyState, clearEmptyState } from "./empty-state.js";
import { announce } from "./announce.js";
import { registerSettingsSection, registerSetting, refreshSettings, readKeyProviders, knownKeyProviders, onKeysChange } from "./settings.js";
import { setPref } from "./toolbar.js";
import { normPrefs, PREF_DEFAULTS, LIMITS } from "./prefs.js";
import { heldQuote, onQuotes, quoteRouteDown, quotesFailed, quoteOut } from "./quote-store.js";
import { headerFigures } from "./quote.js";
import { noteQuotes, noteQuoteFailed } from "./keystats.js";
import { fetchQuote, fetchSpark, fetchChart, isAbortError, feedHealth, serverInfo } from "./api.js";
import { SPARK_CACHE_S } from "./api-routes.js";
import { addQuoteSymbols, quoteSymbolsChanged, watchSparkPrice, onSparkPrices, onRowFigures,
         setRowBellAction, watchNoData, QUOTE_MAX, askQuotesNow } from "./watchlist.js";
import { registerRowAction } from "./watchlists.js";
import { sessions, watchCadence, pollPeriod, answerAt } from "./market.js";
import { parseCandles, quoteTradeDay } from "./candles.js";
import { dailyHistory, onDailyHistory } from "./performance.js";
import { activeColumn, activeChart, forEachChart } from "./chart-instance.js";   // item 39: every chart draws its symbol's alert lines
import { onPlot, giveBack, dropSecondPress, TOUCH_SLOP } from "./plot-drag.js";
import { registerChartMenuItem } from "./chart-menu.js";
import { setSymbol } from "./loader.js";
import { streamTick } from "./stream.js";                // item 26: the chart's crypto pair's Coinbase trades
import { modalOpened, modalClosed, trapTab } from "./modal.js";
import { setTip } from "./tooltip.js";
import { fmtPrice, pricePrec, fmtDayKey } from "./format.js";
import { dayNum, dayStr } from "./metrics.js";
import { tzOffsetAt, dateStr } from "./time.js";
import { sparkRow } from "./watch-model.js";
import { sessionHours } from "./drawing-model.js";
import { lineOnBars } from "./drawings.js";              // item 37 fix round 2: a line on the bars of a chart showing them
import { ALERT_RULES, KIND_IDS, REPEATS, DIR_LABELS, MA_LABELS, ALERT_MAX, NOTE_MAX, COOLDOWN_MAX, BELL,
         normAlert, alertErrors, newAlertId, measure, stepAlert, armedState, pickSource, condText, firedText, statusOf, lineWords,
         alertLines, quickAlert, distancePct, logEntry, logKey, appendLog, alertSymbols, dailySymbols, liveBars, linePriceAt, lineCalendar, lineAsDrawn, ALERT_LINE_TYPES,
         lineGains, rayLevel,
         dayKeyOf, createHistoryQueue, alertOrder, ALERT_SYMBOL_RE, nowWords,
         clockAt as clockOn, clockWords, dayReached, isReminder, repeatsOf, EVENT_WORDS,
         coverStep, heartbeatStep, knownChecker } from "./alerts-model.js";
import { sourceNow } from "./clock.js";
import { telegramText, telegramHint, TG_ROUTE } from "./telegram-model.js";       // item 52
import { isGuest } from "./welcome-model.js";                                     // item 52

/** Final audit A3: the day and minute a reminder (and a date it may be set for) is judged by: the data source's clock
    (clock.js) at this PC's `now`, not the PC's own, which can be a minute off. */
const clockAt = (now = Date.now()) => clockOn(sourceNow(now));
const K = s => String(s ?? "").trim().toUpperCase();
const fin = v => typeof v === "number" && Number.isFinite(v);
const el = (tag, cls, text) => { const e = document.createElement(tag); if(cls) e.className = cls; if(text != null) e.textContent = text; return e; };
const pref = k => normPrefs(state.prefs)[k];
const setText = (e, t) => { if(e && e.textContent !== t) e.textContent = t; };
/** "Crosses above 1.00" -> "crosses above 1.00" (only the first letter: "RSI 14", "SMA 50" stay). */
const lcFirst = s => s ? s[0].toLowerCase() + s.slice(1) : s;

export const LOCK_NAME = "chartdesk-alerts";
const CHANNEL = "chartdesk-alerts";
const BG_TICK_MS = 15000;              // the hidden page's own check (the browser may slow it to 1 / min)
const TOASTS_MAX = 4;                  // fired-alert toasts kept on screen at once (the oldest goes)
const SEEN_KEY = "cd.alertSeen";       // device-local: {SYM: the time (ms) of the newest data evaluated}
const REQUEUE_MS = 200;                // a tab whose lock was taken waits this long, then gets in line
const ADOPT_CHECK_MS = 2000;           // after adopting another tab's unsent changes: ask the data folder (its save is there by then)
const SPARK_RETRY_MS = 30000, SPARK_RETRY_MAX = 120000;   // the spark closes' own pace while they fail too
/* Final audit A2: the server keeps a spark answer SPARK_CACHE_S. So the watchlist's spark price of a
   symbol it polls can be that old plus one of its polls and still be the newest there is, and this
   tab's own spark call for a symbol is not sent again before the server's copy of its last answer (made
   when the server fetched it: answerAt) has expired. */
const SPARK_CACHE_MS = SPARK_CACHE_S * 1000;
const HIST_RANGE = "2y";               // daily closes for the indicator alerts (SMA 200, RSI warm-up, 52 weeks)
/** Test / checker hook. */
export const alertStats = { evaluations: 0, fired: 0, delivered: 0, beeps: 0, notified: 0, bgPolls: 0, histAsks: 0, commits: 0, remoteFired: 0, staleSkips: 0,
                            heartbeats: 0, renewals: 0, coverWaits: 0, checkerAsks: 0, outOfTurn: 0,
                            telegramSent: 0, telegramFailed: 0 };                    // item 52

let started = false, tab = null, dom = null;
let leader = false, lockGen = 0, queuedCtrl = null;
let chan = null;
const tabId = Math.random().toString(36).slice(2, 10);
const seenStamp = new Map();           // alert id -> inputs stamp last evaluated
const bgSpark = new Map();             // SYM -> spark close (price, chg, prev, at, fetched) from the hidden page's own poll without quotes
const bgAsked = new Map();             // SYM -> when the hidden page last asked its price (ms)
const sparkCopy = new Map();           // SYM -> when the server made the copy this tab's own spark call for it last got (ms; while one is out, its send time: final audit A2)
let seen = {};                         // SYM -> time (ms) of the newest data an evaluating tab of this browser evaluated
let bgTimer = null, bgBusy = false;
let sparkFails = 0, sparkRetryAt = 0;  // the spark closes asked while quotes are out failed this often; not asked again before
let adoptTimer = null;
let unseen = 0;
let dialogSym = null;                  // the dialog's symbol: its quote is asked while the dialog is open
let dialogRefresh = null;              // the open dialog's preview (repainted when its symbol's quote lands)
let dialogFoot = null;                 // the open dialog's foot (item 31: repainted when the checker becomes known)


/* ---------------- the document ---------------- */
function docAlerts(){
  const d = getDoc();
  if(!d) return [];
  if(!Array.isArray(d.alerts)) d.alerts = [];
  return d.alerts;
}
const alertsNow = () => docAlerts().map(normAlert);
const rawAlert = id => docAlerts().find(a => a && a.id === id) || null;
function saveDoc(){ alertStats.commits++; commit(); }
/** Item 39: the active chart's model (the chart symbol of the header, the bell button and the inputs below; the
    page's state before there is one). */
const am = () => activeChart()?.model ?? state;
/** The symbol whose bars chart model `m` (default: the active chart's) shows. */
const chartSym = (m = am()) => K(m.meta?.symbol || viewOnScreen(m).symbol || m.symbol);
const drawingsOf = sym => { const d = getDoc(); const l = d && d.drawings ? d.drawings[K(sym)] : null; return Array.isArray(l) ? l : []; };
const drawingOf = (sym, id) => drawingsOf(sym).find(d => d && d.id === id) || null;
const lineName = sym => id => { const d = drawingOf(sym, id); return lineWords(d, precOf(sym), factorNow(sym, d)); };   // final audit A1: a ray at the level measured
const LINE_TYPE_WORDS = { trend: "Trend line", ray: "Ray", extended: "Extended line" };
/** The alert dialog's option for line `d` of symbol `sym` (final audit A1: a horizontal ray at the level measured). */
const lineLabel = (sym, d) => d.type === "hline" ? `Price line at ${fmtPrice(d.price, precOf(sym, d.price))}`
  : d.type === "hray" ? `Horizontal ray at ${fmtPrice(rayLevel(d, factorNow(sym, d)), precOf(sym, d.price))} from ${dateStr(d.t)}`
  : `${LINE_TYPE_WORDS[d.type]} ${dateStr(d.t1)} → ${dateStr(d.t2)}`;

/* ---------------- one evaluating tab (Web Locks) ---------------- */
export const isAlertLeader = () => leader;
function setLeader(on){
  if(leader === on) return;
  leader = on;
  if(on){ adoptSharedState(); readSeen(); }
  quoteSymbolsChanged();
  scheduleBg();
  paint();
  if(on) evaluate(null, { force: true });
}
/** Ask to be the evaluating tab: `steal` takes it from another tab (this one was just shown).
    Fix round 2: only an AbortError means the lock is another tab's (it stole it, or this request was
    given up for a newer one). Any other rejection means no lock can be had at all (Chromium refuses
    navigator.locks with a SecurityError where the site's data is blocked, item 10's case): this tab
    evaluates by itself, as in a browser without the API, and does not ask again. */
function lead(steal = false){
  let locks = null;
  try{ locks = typeof navigator !== "undefined" ? navigator.locks : null; }catch{ locks = null; }
  if(!locks || typeof locks.request !== "function"){ setLeader(true); return; }
  if(steal && leader) return;              // it holds it already
  const gen = ++lockGen;
  if(steal && queuedCtrl){ queuedCtrl.abort(); queuedCtrl = null; }
  const ctrl = steal ? null : new AbortController();
  if(ctrl) queuedCtrl = ctrl;
  const opts = steal ? { steal: true } : { signal: ctrl.signal };
  let held;
  try{
    held = locks.request(LOCK_NAME, opts, () => new Promise(() => {
      if(gen !== lockGen) return;          // a newer request of this tab holds or waits for it
      setLeader(true);
    }));
  }catch(e){ held = Promise.reject(e); }
  Promise.resolve(held).then(() => null, e => e || new Error("lock refused")).then(err => {
    // released (another tab stole it) or this request was aborted; only the newest request speaks
    if(gen !== lockGen) return;
    if(err && !isAbortError(err)){ setLeader(true); return; }
    setLeader(false);
    setTimeout(() => { if(gen === lockGen) lead(false); }, REQUEUE_MS);   // wait in line again
  });
}
/* Fix round 2: the newest data the evaluating tab evaluated, per symbol, shared through
   localStorage (device-local, never user data: written at most once per quote answer). A zone's own
   time (zoneAt) moves only when the zone does, so a tab that takes over could still fire on a quote
   older than what the last tab had already evaluated: the firing would be real but late, with an
   old price. A time in the future (the clock was set back) says nothing. */
function readSeen(){
  let s = null;
  try{ s = JSON.parse(window.localStorage.getItem(SEEN_KEY)); }catch{ s = null; }
  const now = Date.now(), out = {};
  for(const src of [s && typeof s === "object" ? s : {}, seen])
    for(const [k, v] of Object.entries(src)) if(fin(v) && v <= now && !(out[k] >= v)) out[k] = v;
  seen = out;
}
function writeSeen(){
  const keep = {};
  for(const k of alertSymbols(docAlerts())) if(fin(seen[k])) keep[k] = seen[k];
  seen = keep;
  try{ window.localStorage.setItem(SEEN_KEY, JSON.stringify(seen)); }catch{}
}
/** A tab that takes over adopts the alerts and the history of the shared localStorage copy (written
    at every commit of every tab): a firing just recorded there is not repeated here, and an edit,
    a new alert or a deletion the data folder does not have yet (it is sent 800 ms later) stands
    (userdata.js adoptAlerts). Fix round 3: whole alerts (the new zone used to be paired with this
    tab's old rule), and nothing is saved for it: that copy holds them already, and this tab's
    document may be older than it elsewhere. The data folder is asked soon after (its answer also
    moves this tab's merge base on, so an alert deleted later is not taken for one added here). */
function adoptSharedState(){
  const d = getDoc(); if(!d) return;
  let got = null;
  try{
    const shared = JSON.parse(window.localStorage.getItem(LS_DOC) || "null"), sync = JSON.parse(window.localStorage.getItem(LS_SYNC) || "null");
    if(shared && Array.isArray(shared.alerts)) got = adoptAlerts(d, shared, sync && typeof sync.units === "object" ? sync.units : null);
  }catch{ got = null; }
  if(!got) return;
  d.alerts = got.alerts; d.alertLog = got.alertLog;
  seenStamp.clear();
  syncChartAlerts();
  clearTimeout(adoptTimer);
  // (its own reason: the heartbeat's renewal asks with "alerts"; sync.js syncStats counts each)
  adoptTimer = setTimeout(() => { adoptTimer = null; checkServer("alerts-adopted", true); }, ADOPT_CHECK_MS);
}

/* ---------------- the inputs ---------------- */
/** The decimals of `sym`'s prices: its quote's priceHint, the chart's meta for the chart symbol. */
function precOf(sym, price = null){
  const q = heldQuote(sym)?.q;
  const m = am();
  const hint = Number.isInteger(q?.priceHint) ? q.priceHint : K(sym) === chartSym(m) ? m.meta?.priceHint : null;
  const p = price ?? q?.regularMarketPrice ?? (K(sym) === chartSym(m) ? m.candles[m.candles.length - 1]?.close : null) ?? 1;
  return pricePrec(p, hint);
}
/** The newest spark close held for `sym` as a price (quotes unavailable): the watchlist's poll's
    or the hidden page's own. */
function sparkOf(k){
  const a = watchSparkPrice(k), b = bgSpark.get(k) || null;
  return a && b ? (b.fetched > a.fetched ? b : a) : a || b;
}
/** The chart symbol's own price while its quote is out (the header's and its row's figure: the
    newer of the chart's tick and the quote held), or null (a hidden page's chart does not
    tick: the spark closes it asks itself speak there). The day's change is measured from
    the spark's previous close when one is held (the chart meta's is not the day's for a crypto on
    an intraday view: format.js quoteFigures). */
function chartOf(k, spark){
  if(document.hidden || !quoteOut(k)) return null;
  const m = am();
  if(!m.meta || K(m.meta.symbol) !== k || K(m.symbol) !== k) return null;
  const f = headerFigures();
  if(!f || !fin(f.price)) return null;
  const prev = spark && fin(spark.prev) && spark.prev > 0 ? spark.prev : fin(f.abs) ? f.price - f.abs : null;
  return { price: f.price, chg: spark && prev === spark.prev ? (f.price - prev) / prev * 100 : f.pct, prev, at: f.at, fetched: feedHealth.dataAt("chart") };
}
/** Item 26: the chart symbol's last Coinbase trade the chart shows (js/stream.js streamTick, while the socket
    delivers) as a price: the header's figures (its day change against the quote's previous close), the trade's
    time (whole seconds, the header's) and when it came; null otherwise (another symbol, a hidden page: closed). */
function streamOf(k){
  const m = am();
  if(document.hidden || !m.meta || K(m.meta.symbol) !== k || K(m.symbol) !== k) return null;
  const t = streamTick(k);
  if(!t || !fin(t.price) || !fin(t.ts) || !fin(t.at)) return null;
  const f = headerFigures();
  const prev = f && fin(f.abs) && f.price === t.price ? f.price - f.abs : null;
  return { price: t.price, chg: prev ? (t.price - prev) / prev * 100 : null, prev, at: Math.floor(t.ts), fetched: t.at };
}
/** The quote held for `k` with the time of its data: when it was fetched; a copy served stale has
    no known fetch time (the store counts it as 30 minutes old), so its trade's time at most, and it
    never passes for newer than what was read since (fix round 3). */
function heldAt(k){
  const h = heldQuote(k);
  if(!h || !h.stale) return h;
  return { q: h.q, at: Math.min(h.at, fin(h.q.regularMarketTime) ? h.q.regularMarketTime * 1000 : h.at) };
}
/** The live figures of `sym`: its held v7 quote (any requester's), or, when quotes are unavailable
    and newer figures are held, its spark close or the chart's own tick (alerts-model.js
    pickSource; fix round 2: whatever the watchlist's source says now, and by when each was
    fetched). `at`: that time (ms), one scale for every source, so a switch between them is neither
    read as stale nor as newer than it is.
    Item 26: the Coinbase stream's trade (the chart's crypto pair) gives the price, its day change (the header's)
    and its time; the volume, the averages, the open and the previous close stay the held quote's (Yahoo's: the
    stream's volume is one exchange's), the day's high and low widened to the trade. */
function quoteInputs(sym){
  const k = K(sym), h = heldAt(k), spark = sparkOf(k), chart = chartOf(k, spark), stream = streamOf(k);
  const src = pickSource({ held: h, spark, chart, stream });
  if(src === "quote" || (src === "stream" && h && h.q)){
    const q = h.q, s = src === "stream" ? stream : null;
    const price = s ? s.price : q.regularMarketPrice;
    const wide = (v, f) => s && fin(v) ? f(v, price) : v;
    return { price, changePct: s ? (fin(s.chg) ? s.chg : null) : fin(q.regularMarketChangePercent) ? q.regularMarketChangePercent : null,
             volume: fin(q.regularMarketVolume) ? q.regularMarketVolume : null,
             avgVolume: fin(q.averageDailyVolume3Month) ? q.averageDailyVolume3Month : fin(q.averageDailyVolume10Day) ? q.averageDailyVolume10Day : null,
             high: wide(q.regularMarketDayHigh, Math.max), low: wide(q.regularMarketDayLow, Math.min), open: q.regularMarketOpen,
             base: fin(q.regularMarketPreviousClose) ? q.regularMarketPreviousClose : null, rolling: q.quoteType === "CRYPTOCURRENCY",
             ts: s ? s.at : fin(q.regularMarketTime) ? q.regularMarketTime : h.at / 1000, tz: q.exchangeTimezoneName || null,
             type: typeof q.quoteType === "string" ? q.quoteType : null, at: s ? s.fetched : h.at, src };
  }
  const r = src === "spark" ? spark : src === "chart" ? chart : src === "stream" ? stream : null;
  if(!r) return null;
  return { price: r.price, changePct: fin(r.chg) ? r.chg : null, volume: null, avgVolume: null, base: fin(r.prev) ? r.prev : null,
           ts: fin(r.at) ? r.at : null, tz: sessions.info(sym)?.tz || null, at: r.fetched, src };
}
/** The daily bars held per symbol (fix round 1: alerts-model.js createHistoryQueue). Every symbol's
    request goes on the one "alerthist" channel, so they are asked ONE AT A TIME: a second symbol's
    request no longer aborts the first's (two symbols used to abort each other for ever, each
    abort re-asking at once). Each request started counts as a try, so a symbol is asked at most
    once per 5 minutes whatever its answer; only an answer with bars evaluates its alerts again. */
const hist = createHistoryQueue({
  ask(k){
    alertStats.histAsks++;
    return fetchChart({ symbol: k, interval: "1d", range: HIST_RANGE }, { channel: "alerthist" }).then(a => {
      const res = a?.data?.chart?.result?.[0];
      const bars = res ? parseCandles(res, "1d") : [];
      if(!bars.length) return { nodata: true };
      const meta = res.meta || {}, ts = fin(meta.regularMarketTime) ? meta.regularMarketTime : bars[bars.length - 1].ts;
      if(!sessions.info(k)) sessions.noteMeta(k, meta, answerAt(a, Date.now()) ?? undefined);
      return { bars, day: fin(ts) ? dayKeyOf(ts, tzOffsetAt(ts, meta.exchangeTimezoneName) ?? meta.gmtoffset ?? 0) : null, stale: a.cache === "stale" };
    });
  },
  isAbort: isAbortError,
  onSettled(k, status){
    if(status === "ok") evaluate([k], { force: true });
    paintSoon();
  },
});
/** The daily bars held for `sym` for day `day`: this module's own copy, or item 14's full history
    when it is newer; asks again when due (historyDue). */
function historyOf(sym, day){
  const k = K(sym);
  const e = hist.entry(k);
  const perf = dailyHistory(k);
  if(perf && Array.isArray(perf.bars) && perf.bars.length && perf.last === "ok" && fin(perf.at) && (!e || !e.bars || perf.at > e.at)){
    const meta = perf.meta || {}, ts = fin(meta.regularMarketTime) ? meta.regularMarketTime : null;
    const pday = ts != null ? dayKeyOf(ts, tzOffsetAt(ts, meta.exchangeTimezoneName) ?? meta.gmtoffset ?? 0) : null;
    if(!day || !pday || pday === day) hist.adopt(k, { bars: perf.bars, day: pday, at: perf.at, tried: perf.at, status: "ok", from: "performance" });
  }
  return hist.want(k, day);
}
/** Item 37 fix round 2: a symbol's regular session as exchange-local seconds of the day ({open, close}), from the session
    book: a chart meta's currentTradingPeriod, else a spark's start / end; null when neither is known. */
function ownHours(info, tz){
  if(info?.ctp) return sessionHours({ currentTradingPeriod: info.ctp });
  const r = info?.regular;
  if(!r || !fin(r.start) || !fin(r.end) || !(r.end > r.start)) return null;
  const off = tzOffsetAt(r.start, tz), a = fin(off) ? r.start + off : null;
  if(a == null) return null;
  const day = Math.floor(a / 86400) * 86400;
  return a + (r.end - r.start) - day <= 86400 ? { open: a - day, close: a + (r.end - r.start) - day } : null;
}
/** Final audit A1 (total return): the factor line `d`'s dividend factors have gained since they were read (drawnOn.fd):
    the dividends gone ex since, read off the daily bars held for its symbol (this module's or item 14's, the newer;
    alerts-model.js factorSince; fix round 2: one per anchor, lineGains), as a chart on total return draws the line now;
    1 when unknown. Fix round 1: null while
    none are held and the first ask for them is not answered yet (after a page load): the line's level is not known yet,
    so its alert waits for them as the daily kinds do (it is not measured on the factors stored before a dividend). */
function factorNow(sym, d){
  const fd = d?.drawnOn?.fd;
  if(typeof fd !== "string") return 1;
  const k = K(sym), e = hist.entry(k), perf = dailyHistory(k);
  const bars = perf && perf.last === "ok" && Array.isArray(perf.bars) && perf.bars.length && fin(perf.at) && (!e?.bars || perf.at > e.at) ? perf.bars : e?.bars;
  const f = lineGains(d, bars);                          // fix round 2: per anchor (one placed past the last bar then)
  if(f != null) return f;
  return !bars && !!e && e.status == null && (e.queued || e.inflight) ? null : 1;
}
/** Everything alert `a` reads now: {price, changePct, volume, avgVolume, bars, line, day, prec, stamp}. */
function inputsFor(a, now = Date.now()){
  const sym = K(a.symbol);
  if(isReminder(a)){                                     // item 33: the clock alone (no data time: `at` null)
    const c = clockAt(now);
    return { ...c, day: c.today, prec: null, at: null, session: null, stamp: `c${c.today}|${a.params.day ? dayReached(a.kind, a.params.day, c) : "-"}` };
  }
  const q = quoteInputs(sym);
  const rule = ALERT_RULES.kinds[a.kind];
  const nowS = sourceNow(now) / 1000;                   // final audit A3: the market's time (a line's place on its clock), not the PC's
  const ts = q && fin(q.ts) ? q.ts : nowS;
  const off = tzOffsetAt(ts, q?.tz || sessions.info(sym)?.tz) ?? 0;
  const day = dayKeyOf(ts, off);
  // `at`: when the data was fetched: never evaluated against a zone measured on newer data (fix
  // round 1: alerts-model.js staleInput). `session`: what the day's figures belong to, for the kinds
  // that restart with it (fix round 2: sessionRestarted; a crypto's volume is a rolling 24 hours)
  const inp = { price: q ? q.price : null, changePct: q ? q.changePct : null, volume: q ? q.volume : null,
                avgVolume: q ? q.avgVolume : null, day, prec: precOf(sym, q?.price ?? null), at: q && fin(q.at) && q.at > 0 ? q.at : null,
                session: q && !(a.kind === "volume" && q.rolling) ? { day, base: q.base } : null };
  let stamp = q ? `${q.src}:${q.at}:${q.price}` : "none";
  if(rule?.needs.includes("daily") && q){
    const h = historyOf(sym, day);
    // final audit A10 fix round 1: the live figures go on their TRADE date's bar: a future's evening (CL=F from 18:00 New
    // York; the quote's open / high / low are that session's) is the next trade date's, never the settled day's
    // (candles.js quoteTradeDay, as parseCandles moves Yahoo's evening row; scripts/alert_model.py trade_day_of the same)
    const tday = quoteTradeDay({ instrumentType: q.type || sessions.info(sym)?.type || null, exchangeTimezoneName: q.tz || sessions.info(sym)?.tz || null,
                                 gmtoffset: off }, ts, () => off) ?? day;
    if(h){ inp.bars = liveBars(h.bars, { price: q.price, day: tday, high: q.high, low: q.low, volume: q.volume, open: q.open }); stamp += "|h" + h.at; }
  }
  if(rule?.needs.includes("drawing")){
    const d = drawingOf(sym, a.params?.drawing);
    const info = sessions.info(sym), tz = q?.tz || info?.tz || null;
    const local = nowS + (tzOffsetAt(nowS, tz) ?? 0);
    // item 37 fix round 1: a sloped line climbs by trading time, as the chart draws it (alerts-model.js lineClock);
    // fix round 2: in bars of what it was drawn on (d.drawnOn), the symbol's own hours when known (a line drawn before);
    // on the bars themselves while a chart on screen shows them (drawings.js lineOnBars; a hidden page's charts are not
    // polled, their last bar may be hours old)
    const cal = lineCalendar({ symbol: sym, type: info?.type || null, tz, hours: ownHours(info, tz) });
    const bars = d && !document.hidden ? lineOnBars(sym, d) : null;
    // final audit A1: a total-return line moves down with each dividend gone ex since it was drawn (its daily bars asked
    // when due, as the daily kinds')
    if(typeof d?.drawnOn?.fd === "string") historyOf(sym, day);
    const g = d ? factorNow(sym, d) : 1;
    inp.line = d ? (g == null ? null : linePriceAt(d, local, cal, bars, g)) : undefined;   // fix round 1: null: its bars first
    stamp += "|d" + (d ? JSON.stringify([d.price, d.t1, d.p1, d.t2, d.p2, d.t, d.drawnOn, bars, g]) : "gone");
  }
  inp.stamp = stamp;
  return inp;
}
/** What alert `a` finds now (the dialog's preview, a new alert's starting zone). */
export function measureNow(a){ const n = normAlert(a); return measure(n, inputsFor(n)); }
/** The state alert `a` (normalised) starts from now: its zone on the data held, with that data's time. */
function startState(a, now){ const inp = inputsFor(a, now); return armedState(a, measure(a, inp), now, inp.at, inp.session); }

/* ---------------- item 31: taking turns with the background checker ----------------
   alerts-model.js CHECKER says why. `cover` holds when the data folder last stored this tab's
   heartbeat (ack; pricesAck: one that said prices) and when one failed. While the folder cannot be
   told (an older server, the server down) every evaluation reads the folder first (a conditional
   GET, 304 when nothing changed) and then evaluates as before item 31. */
const HEARTBEAT_PATH = "/api/userdata/alerts-heartbeat";
const CHECKER_ASK_MS = 60000;          // fix round 1: a tab that sends no heartbeat asks the checker's last run at most this often (above CHECKER.heartbeatMs: the evaluating tab's answers keep it from asking)
const cover = { ack: null, pricesAck: null, failedAt: null, sentAt: null, pending: null, checker: null, again: null,
                checkerAt: null, askedAt: null, asking: false };
/** This tab polls the prices (a heartbeat that says so covers the price and indicator alerts). */
const watchesPrices = () => pollMode() !== "manual";
const hasEnabled = (pred = () => true) => docAlerts().some(a => a && a.enabled !== false && pred(a));
/** One heartbeat. -> Promise<true when the data folder stored it>. */
function heartbeat(prices){
  const sent = Date.now();
  cover.sentAt = sent;
  alertStats.heartbeats++;
  return Promise.resolve().then(() => storeApi("POST", HEARTBEAT_PATH, { body: JSON.stringify({ tab: tabId, prices }), timeout: 5000 })).then(r => {
    if(r.status !== 200 || !r.data || r.data.ok !== true){ cover.failedAt = Date.now(); return false; }
    cover.ack = sent; if(prices) cover.pricesAck = sent;
    noteChecker(r.data.checker);
    return true;
  }, () => { cover.failedAt = Date.now(); return false; });
}
/** What the data folder said of the background checker (a heartbeat's answer, or askChecker's):
    the sentences that say where alerts are checked follow it. */
function noteChecker(c){
  const ck = c && fin(c.lastRun) ? { lastRun: c.lastRun } : null;
  cover.checkerAt = Date.now();
  if((ck?.lastRun ?? null) === (cover.checker?.lastRun ?? null)) return;
  cover.checker = ck;
  paintSoon();
  if(isAlertDialogOpen()) dialogFoot?.();
}
/** Fix round 1: only the evaluating tab sends heartbeats, and only while it has an enabled alert, so
    a tab that shows where alerts are checked (the Alerts tab, the dialog) without a recent answer
    asks the data folder for the checker's last run (GET: stores nothing), at most once a minute. */
function askChecker(){
  const now = Date.now(), recent = t => t != null && now >= t && now - t < CHECKER_ASK_MS;
  if(isGuest(serverInfo())) return;                     // item 52: the guest edition has no background checker
  if(!started || cover.asking || recent(cover.askedAt) || recent(cover.checkerAt)) return;
  cover.asking = true; cover.askedAt = now;
  alertStats.checkerAsks++;
  Promise.resolve().then(() => storeApi("GET", HEARTBEAT_PATH, { timeout: 5000 })).then(r => {
    if(r.status === 200 && r.data && r.data.ok === true) noteChecker(r.data.checker);
  }, () => {}).then(() => { cover.asking = false; });
}
/** Say this tab is watching, read the data folder (the checker may have recorded firings since this
    tab last could tell it; also when the heartbeat was not stored), then run the evaluations held
    back meanwhile (cover.again). */
function renew(prices){
  if(cover.pending) return cover.pending;
  alertStats.renewals++;
  const p = cover.pending = heartbeat(prices).then(() => checkServer("alerts", true)).catch(() => {}).then(() => {
    if(cover.pending === p) cover.pending = null;
    const again = cover.again; cover.again = null;
    // just read: these run now even when the heartbeat was not stored (no second round for them)
    if(again && started && leader) evaluate(again.syms ? [...again.syms] : null, { force: again.force, clock: again.clock, read: true });
  });
  return p;
}
/** An evaluation held back until the data folder was read: kept to run then (one, the union). */
function holdBack(syms, force, clock){
  const g = cover.again || { syms: new Set(), force: false, clock: true };
  if(syms == null || g.syms == null) g.syms = null; else for(const s of syms) g.syms.add(s);
  g.force = g.force || force; g.clock = g.clock && clock;
  cover.again = g;
}
/** The 15 s check's heartbeat (while this tab evaluates enabled alerts). */
function beat(){
  if(!started || !leader || !hasEnabled()) return;
  const prices = watchesPrices(), step = heartbeatStep(cover, prices, Date.now());
  if(step === "plain") heartbeat(prices);
  else if(step === "renew") renew(prices);
}
/** Final audit STOP: did the background alert checker run within a day, as this tab last heard (never in the guest
    edition)? "Stop ChartDesk" then says that it is a separate program and keeps running. */
export const backgroundCheckerKnown = () => !isGuest(serverInfo()) && !!knownChecker(cover.checker, Date.now());
/** Where the alerts are checked, in one sentence (a checker that ran within a day is named). */
function checkedWords(){
  const ck = isGuest(serverInfo()) ? null : knownChecker(cover.checker, Date.now());   // item 52: no checker in the guest edition
  return ck ? "Alerts are checked while ChartDesk is open in a browser tab, and by the background alert checker while it is closed (its last run: "
              + new Date(ck.lastRun).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) + ")."
            : "Alerts are checked only while ChartDesk is open in a browser tab.";
}

/* ---------------- evaluation ---------------- */
/** Evaluate the enabled alerts of `syms` (upper case; null: all) on the data held now. Only the
    evaluating tab does; an alert is evaluated again only when its inputs changed (`force`: anyway).
    The state changes and the log entries are committed before anything is delivered.
    `clock` (item 33): only the reminders (the 15 s check, no data behind it).
    Item 31: after a gap in this tab's heartbeats it first tells the data folder and reads it
    (renew); what was asked meanwhile runs then (`read`: the folder was just read). */
function evaluate(syms = null, { force = false, clock = false, read = false } = {}){
  if(!started || !leader) return;
  const d = getDoc(); if(!d) return;
  if(!hasEnabled(a => !clock || isReminder(a))) return;
  const scope = clock || !hasEnabled(a => !isReminder(a)) ? "clock" : "prices";
  const step = read ? "go" : coverStep(cover, scope, Date.now());
  if(step !== "go"){
    alertStats.coverWaits++;
    holdBack(syms, force, clock);
    if(step === "renew") renew(scope === "prices" || watchesPrices());
    return;
  }
  const now = Date.now();
  const fired = [], unmeasured = [];
  let changed = false, moved = false;
  for(const raw of docAlerts()){
    if(!raw || raw.enabled === false || (clock && !isReminder(raw))) continue;
    const s = K(raw.symbol);
    if(syms && !syms.includes(s)) continue;
    const a = normAlert(raw);
    const inp = inputsFor(a, now);
    if(!force && seenStamp.get(a.id) === inp.stamp) continue;
    // fix round 2: older than what this browser's evaluating tab evaluated already (a tab taking
    // over with the quotes it held while hidden): wait for its next answer. Final audit A2: an alert
    // no data was measured for yet (a new or edited "fire immediately" one: no zone) asks for it now
    if(inp.at != null && inp.at < (seen[s] ?? 0)){ alertStats.staleSkips++; if(a.zone == null) unmeasured.push(a); continue; }
    if(inp.at != null && inp.at > (seen[s] ?? 0)){ seen[s] = inp.at; moved = true; }
    seenStamp.set(a.id, inp.stamp);
    alertStats.evaluations++;
    const m = measure(a, inp);
    // data not newer than the stored zone (a tab taking over with old quotes) is skipped: stale
    const { fire, patch, stale } = stepAlert(a, m, { now, day: inp.day, at: inp.at, session: inp.session });
    if(stale){ alertStats.staleSkips++; continue; }
    if(patch){ Object.assign(raw, patch); changed = true; }
    if(fire){
      const after = { ...a, ...patch };
      const text = firedText(a, m, { prec: inp.prec, lineName: lineName(s) });
      fired.push(logEntry(after, m, text, now));
    }
  }
  if(fired.length) d.alertLog = appendLog(d.alertLog, fired);
  if(changed || fired.length) saveDoc();              // stored first: a reload or another tab sees it fired
  if(moved) writeSeen();
  if(fired.length){
    alertStats.fired += fired.length;
    deliver(fired, { local: true });
    try{ chan?.postMessage({ type: "fired", tab: tabId, entries: fired }); }catch{}
  }
  if(changed){ syncChartAlerts(); quoteSymbolsChanged(); paintSoon(); }
  if(unmeasured.length) askOutOfTurn(unmeasured);
}
/* Final audit A2: a new (or edited) "fire immediately" alert on a symbol whose data here is older than
   what this browser's evaluating tab evaluated (the other tab evaluated newer quotes before this one took
   over, or before it made the alert) would wait for the symbol's next poll, up to 5 minutes with the
   market closed. Its symbol's quote is asked now instead, once per version of the alert: the
   watchlist's call when the page is shown (its batch; the answer evaluates through onQuotes), this
   tab's own when hidden. */
const outOfTurn = new Map();           // alert id -> the version (updatedAt) its data was asked for
const owedHidden = new Set();          // hidden page: symbols its next own call asks whatever their cadence
function askOutOfTurn(list){
  if(pollMode() === "manual") return;                   // Manual: nothing is asked by itself
  const version = a => a.updatedAt ?? a.createdAt ?? 0;
  const syms = [...new Set(list.filter(a => outOfTurn.get(a.id) !== version(a)).map(a => { outOfTurn.set(a.id, version(a)); return K(a.symbol); }))];
  if(!syms.length) return;
  alertStats.outOfTurn += syms.length;
  if(!document.hidden){ askQuotesNow(syms).catch(() => {}); return; }
  if(bgBusy){ for(const s of syms) owedHidden.add(s); return; }      // with the call after the one out
  bgBusy = true;
  const now = Date.now();
  for(const s of syms) bgAsked.set(s, now);
  bgPoll(syms).catch(() => {}).finally(() => { bgBusy = false; scheduleBg(); });
}

/* ---------------- delivery ----------------
   Fix round 2: a firing is spoken once, by announce() (its toast is marked aria-live="off": #toasts
   is a polite region of its own); every other message here is a toast alone, which #toasts speaks. */
function deliver(entries, { local }){
  for(const e of entries){
    alertStats.delivered++;
    showFiredToast(e);
    announce(`Alert: ${e.text}`);
    if(local){ beep(); notify(e); }
    flashTitle(e.text);
  }
  if(local) sendTelegram(entries);                      // item 52: one message for the evaluation's firings
  if(!isTabShown("alerts")){ unseen += entries.length; tab?.setBadge(unseen); }
  paintSoon();
}
/* Item 52: Telegram, when Settings > Alerts "Also send to Telegram" is on. Only the tab that fired them
   (local: the evaluating tab) sends, once, through the local server's key store (POST
   /api/keys/telegram/send adds the bot and the chat; this page never has them). The background checker
   sends what it recorded itself (scripts/), so each firing goes out once whichever side recorded it.
   A failure is a toast; nothing is sent again. */
async function sendTelegram(entries, { test = false } = {}){
  if(!pref("alertTelegram") || !entries.length) return false;
  const text = telegramText(entries, timeWords);
  if(!text) return false;
  let why;
  try{
    const r = await storeApi("POST", TG_ROUTE, { body: JSON.stringify({ text }), timeout: 15000 });
    if(r.status === 200 && r.data?.ok === true){ alertStats.telegramSent++; if(test) toast("Telegram: the test alert was sent", 4000, { id: "alert-telegram" }); return true; }
    why = r.data?.detail || r.data?.error || "HTTP " + r.status;
  }catch{ why = "the ChartDesk server is not answering"; }
  alertStats.telegramFailed++;
  toast(`Telegram: ${test ? "the test alert" : "the alert"} was not sent (${why})`, 7000, { id: "alert-telegram" });
  return false;
}
const tgProvider = () => knownKeyProviders().find(p => p.id === "telegram") || null;
const timeWords = at => new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
function showFiredToast(e){
  const host = $("#toasts");
  if(host){
    const old = [...host.querySelectorAll(".toast.al-toast")];
    for(let i = 0; i <= old.length - TOASTS_MAX; i++) old[i].remove();
  }
  const sym = e.symbol;
  toast(`${BELL} ${e.text} · ${timeWords(e.at)}${e.note ? ` · ${e.note}` : ""}`, 0, {
    sticky: true, cls: "al-toast", silent: true, id: "alert-" + e.alertId + "-" + e.at, dismissLabel: "Dismiss this alert",
    action: { label: "Open chart", run: () => { if(K(am().symbol) !== K(sym)) setSymbol(sym); showChartView(); } },
  });
}
/* the desktop notification (permission is asked only from a click: askNotifyPermission) */
const notifyOk = () => typeof Notification === "function" && Notification.permission === "granted";
function notify(e){
  if(!pref("alertNotify") || !notifyOk()) return;
  try{
    const n = new Notification(`ChartDesk alert: ${e.symbol}`, { body: e.text + (e.note ? `\n${e.note}` : ""), tag: "cd-alert-" + e.alertId + "-" + e.at,
                                                                icon: "icons/chartdesk-192.png" });
    n.onclick = () => { try{ window.focus(); }catch{} if(K(am().symbol) !== K(e.symbol)) setSymbol(e.symbol); showChartView(); n.close(); };
    alertStats.notified++;
  }catch(err){ /* a browser that refuses page notifications (some need a service worker): the toast stays */ }
}
/** Ask for the notification permission (only ever from a click or a key press). */
export function askNotifyPermission(){
  if(typeof Notification !== "function" || Notification.permission !== "default" || !pref("alertNotify")) return;
  try{
    const p = Notification.requestPermission();
    if(p && typeof p.then === "function") p.then(() => { paint(); refreshSettings(); }, () => {});
  }catch{}
}
function permissionWords(){
  if(typeof Notification !== "function") return "This browser has no desktop notifications.";
  if(Notification.permission === "granted") return "Allowed in this browser.";
  if(Notification.permission === "denied") return "Blocked in this browser's site settings for this address (the padlock or site icon left of the address).";
  return "Not allowed yet: the browser asks when you create an alert, or with the button.";
}
/* the beep: two short sine tones made by WebAudio; the context is started by the first click or key
   press after load (browsers keep audio off until then) */
let audio = null;
function unlockAudio(){
  if(!pref("sound")) return;
  try{
    if(!audio){ const C = globalThis.AudioContext || globalThis.webkitAudioContext; if(!C) return; audio = new C(); }
    if(audio.state === "suspended") audio.resume().catch(() => {});
  }catch{ audio = null; }
}
/* item 40 fix round 1: a press, where it is one the browser counts: Alt alone (the first half of a shortcut, and now a
   usual first key) is none, and a context started by it is refused with a warning in the console.
   Final audit A8: a press no longer makes the context, it only resumes one the browser holds suspended. `new
   AudioContext()` opens the audio output there and then: 393 ms measured on the first press of a page, a long task in
   the first drag, click or key of every session, with or without an alert. The beep makes it when an alert fires (the
   page's earlier press counts for that: the browsers' sticky activation), and the alert dialog's, the chart menu's and
   Settings' own buttons still make it from their click, where an alert is being set up. */
function unlockOnPress(){
  if(!audio || audio.state !== "suspended") return;
  const ua = globalThis.navigator?.userActivation;
  if(!ua || ua.hasBeenActive) unlockAudio();
}
export function beep(){
  const vol = pref("alertVolume");
  if(!pref("sound") || !(vol > 0)) return false;
  unlockAudio();
  if(!audio) return false;
  try{
    if(audio.state === "suspended") audio.resume().catch(() => {});
    const peak = Math.max(0.0002, 0.35 * vol / 100), t0 = audio.currentTime + 0.02;
    for(const [f, s, e] of [[880, 0, 0.13], [1320, 0.17, 0.32]]){
      const o = audio.createOscillator(), g = audio.createGain();
      o.type = "sine"; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t0 + s);
      g.gain.exponentialRampToValueAtTime(peak, t0 + s + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + e);
      o.connect(g); g.connect(audio.destination);
      o.start(t0 + s); o.stop(t0 + e + 0.02);
    }
    alertStats.beeps++;
    return true;
  }catch{ return false; }
}
/* the flashing title, while the window is hidden or not focused (quote.js keeps writing the base
   title with each price: it is taken up at each flip) */
let flashTimer = null, flashText = "", baseTitle = "";
const looked = () => !document.hidden && (typeof document.hasFocus !== "function" || document.hasFocus());
function flashTitle(text){
  if(!pref("alertFlash") || looked()) return;
  flashText = `${BELL} ${text}`;
  if(flashTimer) return;
  const flip = () => {
    if(looked()){ stopFlash(); return; }
    if(document.title === flashText) document.title = baseTitle || "ChartDesk";
    else { baseTitle = document.title; document.title = flashText; }
  };
  flip();
  flashTimer = setInterval(flip, 1000);
}
function stopFlash(){
  if(!flashTimer) return;
  clearInterval(flashTimer); flashTimer = null;
  if(document.title === flashText) document.title = baseTitle || "ChartDesk";
}
/** Settings > Alerts: one of each, as a real firing would (its toast, beep, notification, flash in 3 s). */
export function testAlert(){
  askNotifyPermission();
  unlockAudio();
  const e = { at: Date.now(), alertId: "test", symbol: chartSym() || "TEST", kind: "price", text: `Test alert for ${chartSym() || "ChartDesk"}: this is how an alert arrives`, note: "" };
  showFiredToast(e);
  announce(`Alert: ${e.text}`);
  beep();
  setTimeout(() => { notify(e); flashTitle(e.text); }, 3000);
  sendTelegram([e], { test: true });                     // item 52: when "Also send to Telegram" is on
}

/* ---------------- the page hidden, or quotes out: the evaluating tab's own check ---------------- */
const pollMode = () => pref("polling");
function periodOf(sym, now){
  const p = watchCadence(sessions.session(sym, now), { now, delayMs: sessions.delayMs(sym) });
  return pollPeriod(p, pollMode());
}
function scheduleBg(){
  if(bgTimer || !started) return;
  bgTimer = setTimeout(bgTick, BG_TICK_MS);
}
function bgTick(){
  bgTimer = null;
  if(!started) return;
  beat();                                                // item 31: this tab is watching (the checker leaves its alerts alone)
  evaluate(null, { clock: true });                       // item 33: a reminder's time may have come
  if(!leader || pollMode() === "manual" || bgBusy){ if(leader) scheduleBg(); return; }
  const now = Date.now(), hidden = document.hidden;
  const due = alertSymbols(alertsNow()).filter(s => {
    const per = periodOf(s, now); if(per == null) return false;
    const asked = bgAsked.get(s) ?? 0;
    if(hidden) return owedHidden.has(s) || now - Math.max(heldQuote(s)?.at ?? 0, asked) >= per - 2000;
    // shown: the watchlist polls the quotes. Fix round 3: while a symbol's quote is out its spark
    // close is asked here, unless the watchlist's poll asks it as a price (503: no crumb). Final
    // audit A2: a price the server's spark copy gave it is up to SPARK_CACHE_S older than its poll
    // (it was 1.5 periods, 45 s, against the 60 s copy: one call of its own every second poll)
    if(!quoteOut(s)) return false;
    const w = watchSparkPrice(s);
    return !(w && now - w.fetched < SPARK_CACHE_MS + 1.5 * per) && now - asked >= per - 2000 && sparkFree(s, now);
  });
  if(!due.length || (!hidden && now < sparkRetryAt)){ scheduleBg(); return; }
  bgBusy = true;
  alertStats.bgPolls++;
  for(const s of due){ bgAsked.set(s, now); if(hidden) owedHidden.delete(s); }
  (hidden ? bgPoll(due) : bgSparkPoll(due)).catch(() => {}).finally(() => { bgBusy = false; scheduleBg(); });
}
/** The hidden page's quote call, at most QUOTE_MAX symbols each (the server refuses more: fix round
    2), one after the other. Fix round 3: whenever they cannot be had fresh, the spark closes: of
    that part after a copy served stale, of all that is left after a failure (no crumb, 429, 5xx,
    a timeout). */
async function bgPoll(due){
  for(let i = 0; i < due.length; i += QUOTE_MAX){
    const part = due.slice(i, i + QUOTE_MAX);
    let fetched = null;
    try{
      const ans = await fetchQuote(part, { channel: "alerts", unavailable: quoteRouteDown });
      const t = Date.now();
      fetched = answerAt(ans, t);
      const list = Array.isArray(ans.data?.quoteResponse?.result) ? ans.data.quoteResponse.result : [];
      for(const q of list) sessions.noteQuote(q, t, fetched);
      noteQuotes(list, t, fetched);                     // the shared store: its listener evaluates
    }catch(e){
      if(isAbortError(e)) return;
      noteQuoteFailed(part, e);
      if(quotesFailed(e)) await bgSparkPoll(due.slice(i));
      return;
    }
    if(fetched == null) await bgSparkPoll(part);
  }
}
/** Final audit A2: this tab's own spark call for `s` may go out now: the server's copy of its last
    answer has expired (SPARK_CACHE_MS after the server fetched it; sooner it would be answered from
    that copy, nothing newer). */
const sparkFree = (s, now) => !(now - (sparkCopy.get(s) ?? -Infinity) < SPARK_CACHE_MS);
/** Quotes out: the last 5-minute spark closes are the prices (as the watchlist's are without a
    crumb). While these fail too they are asked more slowly (30 s, 60 s, 120 s). Final audit A2: a
    symbol only once the server's copy of its last answer has expired (sparkFree). */
async function bgSparkPoll(syms){
  if(Date.now() < sparkRetryAt) return;
  syms = syms.filter(s => sparkFree(s, Date.now()));
  // a call with no fresh answer leaves no copy to wait for: its failure's own pace (sparkFailed) decides
  const unask = part => { for(const s of part) sparkCopy.delete(s); };
  for(let i = 0; i < syms.length; i += QUOTE_MAX){
    const part = syms.slice(i, i + QUOTE_MAX), sent = Date.now();
    for(const s of part) sparkCopy.set(s, sent);
    let ans;
    try{ ans = await fetchSpark(part, "1d", "5m", { channel: "alerts" }); }
    catch(e){ unask(part); if(!isAbortError(e)) sparkFailed(); throw e; }
    const d = ans.data || {}, t = Date.now(), fetched = answerAt(ans, t);
    if(fetched == null){ unask(part); sparkFailed(); return; }        // a copy served stale: no new price in it
    for(const s of part) sparkCopy.set(s, fetched);
    sparkFails = 0; sparkRetryAt = 0;
    const entry = s => d[s] || (d.spark?.result || []).find(x => x.symbol === s)?.response?.[0];
    for(const s of part){
      const e = entry(s); if(!e) continue;
      sessions.noteSpark(s, e, fetched);
      const r = sparkRow(e); if(!r || r.price == null) continue;
      bgSpark.set(s, { price: r.price, chg: r.chg, prev: r.prev, at: r.at, fetched });
    }
    evaluate(part);
    if(dom && isTabShown("alerts")) paintSoon();
    if(isAlertDialogOpen() && dialogSym && part.includes(dialogSym)) dialogRefresh?.();
  }
}
function sparkFailed(){
  sparkRetryAt = Date.now() + Math.min(SPARK_RETRY_MAX, SPARK_RETRY_MS * 2 ** sparkFails);
  sparkFails++;
}

/* ---------------- the quote registry, the chart's lines ---------------- */
/** The symbols this tab wants quotes for: the alerts' while it evaluates or shows them, the dialog's. */
function quoteWants(){
  const out = leader || isTabShown("alerts") ? alertSymbols(alertsNow()) : [];
  if(dialogSym && ALERT_SYMBOL_RE.test(dialogSym) && !out.includes(dialogSym)) out.push(dialogSym);
  return out;
}
/* Item 39: what the alert lines keep for one chart: the lines last handed to it, a drag of one in progress. */
const LAYER = Symbol("alerts");
const my = inst => inst.layer(LAYER, () => ({ sentLines: null, drag: null }));
/** Chart `inst`'s symbol's price alerts as dashed lines (only when they changed; never during a drag there). */
function syncAlertsOf(inst){
  const L = my(inst);
  if(!started || L.drag) return;
  const sym = chartSym(inst.model);
  const lines = alertLines(alertsNow(), sym).map(l => ({ ...l, title: `${BELL} ${l.dir}` }));
  const sig = sym + "|" + JSON.stringify(lines);
  if(sig === L.sentLines) return;
  L.sentLines = sig;
  inst.view.setAlerts(sym, lines);
}
/** Every chart: its symbol's alert lines. */
function syncChartAlerts(){ forEachChart(syncAlertsOf); }
/** The chart moved to other bars (a load, a symbol picked): their symbol's lines (loader.js). */
export function alertsTick(){ if(started){ syncChartAlerts(); if(isTabShown("alerts")) paintSoon(); } }

/* ---------------- creating, editing, deleting ---------------- */
const roundTo = (v, d) => { const f = 10 ** Math.max(0, Math.min(8, d)); return Math.round(v * f) / f; };
/** The price under the pointer rounded to the symbol's decimals. */
const levelOf = (sym, price) => roundTo(price, precOf(sym, price));
function lastPrice(sym){
  const q = quoteInputs(sym);
  if(q && fin(q.price)) return q.price;
  const m = am();
  if(K(sym) === chartSym(m)){ const c = m.candles[m.candles.length - 1]; if(c && fin(c.close)) return c.close; }
  return null;
}
/** Fix round 1: Yahoo answered the quote call with nothing for `sym` (the watchlist's mark, as its
    rows and the strip's chips say "no data") and no price is held: an alert on it could never fire. */
const symbolUnknown = sym => { const k = K(sym); return !!k && watchNoData(k) && !fin(lastPrice(k)); };
const noDataWords = sym => `Yahoo Finance has no data for ${K(sym)} (mistyped, renamed or delisted?).`;
/** Store a new alert (normalised, with its starting state). -> its id. The caller tells the user. */
function addAlert(spec){
  const d = getDoc(); if(!d) return null;
  if(docAlerts().length >= ALERT_MAX){ toast(`At most ${ALERT_MAX} alerts; delete some first.`, 5000); return null; }
  const now = Date.now();
  const a = normAlert({ ...spec, id: newAlertId(docAlerts().map(x => x.id), now), createdAt: now, updatedAt: now, fireCount: 0, lastFiredAt: null });
  Object.assign(a, startState(a, now));
  d.alerts = [...docAlerts(), a].sort(alertOrder);
  saveDoc();
  afterChange();
  evaluate([a.symbol], { force: true });                 // "fire immediately if already true"
  return a.id;
}
/** Replace alert `id`'s rule with `spec` (it starts again from the price now). */
function updateAlert(id, spec){
  const raw = rawAlert(id); if(!raw) return false;
  const now = Date.now();
  const a = normAlert({ ...raw, ...spec, id, updatedAt: now });
  Object.assign(a, startState(a, now));
  for(const k of Object.keys(raw)) delete raw[k];
  Object.assign(raw, a);
  getDoc().alerts = docAlerts().sort(alertOrder);
  saveDoc();
  afterChange();
  evaluate([a.symbol], { force: true });
  return true;
}
function setEnabled(id, on){
  const raw = rawAlert(id); if(!raw) return;
  const now = Date.now();
  if(on && isReminder(raw) && raw.params?.day && dayReached(raw.kind, raw.params.day, clockAt(now))){
    // item 33: it would only fire again at once
    toast("That reminder's day has come: edit it to choose a later one.", 6000, { id: "al-reminder", action: { label: "Edit", run: () => { const r = rawAlert(id); if(r) openAlertDialog({ alert: normAlert(r) }); } } });
    paint();
    return;
  }
  if(on){ const a = normAlert(raw); Object.assign(raw, startState(a, now)); }
  else { raw.enabled = false; raw.stateAt = now; }
  saveDoc();
  afterChange();
  if(on) evaluate([K(raw.symbol)], { force: true });
}
function deleteAlert(id){
  const list = docAlerts(), i = list.findIndex(a => a.id === id);
  if(i < 0) return;
  const [gone] = list.splice(i, 1);
  saveDoc();
  afterChange();
  const a = normAlert(gone);
  toast(`Alert deleted: ${a.symbol} ${lcFirst(condText(a, { prec: precOf(a.symbol) }))}`, 10000, { id: "al-delete", action: { label: "Undo", run: () => {
    const dd = getDoc(); if(!dd || rawAlert(gone.id)) return;
    dd.alerts = [...docAlerts(), gone].sort(alertOrder);
    saveDoc(); afterChange();
  } } });
}
function afterChange(){ seenStamp.clear(); syncChartAlerts(); quoteSymbolsChanged(); paintSoon(); }

/** Alt+click on chart `inst`: an alert at that price, at once (once, from the side of the price now).
    main.js calls it first with every chart click; true = it was one (the drawing tools ignore it). */
export function alertsChartClick(inst, p){
  const ev = p && p.sourceEvent;
  if(!started || !ev || !ev.altKey || ev.ctrlKey || ev.metaKey || !p.point) return false;
  const price = inst.view.yToPrice(p.point.y);
  if(!fin(price)) return false;
  quickAt(chartSym(inst.model), price);
  return true;
}
/** Why a chart symbol has no alerts (item 25: a FRED series has no live quote). */
const noAlertWhy = sym => /^FRED:/.test(sym) ? "Alerts need a live quote: not for a FRED series" : "Alerts work on one symbol, not a ratio";
function quickAt(sym, price){
  if(!sym || !ALERT_SYMBOL_RE.test(sym)){ toast(noAlertWhy(sym) + "."); return null; }
  askNotifyPermission(); unlockAudio();                 // from this click
  const level = levelOf(sym, price);
  const spec = quickAlert({ symbol: sym, level, last: lastPrice(sym) });
  const id = addAlert(spec);
  if(!id) return null;
  const a = normAlert(rawAlert(id));
  const words = `${a.symbol} ${lcFirst(condText(a, { prec: precOf(sym) }))}`;
  toast(`Alert created: ${words}`, 6000, { id: "al-quick", action: { label: "Edit", run: () => openAlertDialog({ alert: a }) } });
  return id;
}

/* ---------------- dragging an alert line ---------------- */
/* Which presses are the alert lines' to take (onPlot, fix round 2), and a finger's (TOUCH_SLOP,
   giveBack, fix round 3) are plot-drag.js's, shared with item 35's position drawings. A finger's press
   near a line (14 px either way: a wide band on a phone) is a drag of the line only when its first
   TOUCH_SLOP px go mostly up or down; sideways it is a pan. A line moves by what the pointer moved,
   so it never jumps to a pointer that took it beside itself.
   Item 39: every chart's pane has its own drag (attachAlertDrag(inst): the lines, the coordinates and the drag in
   progress are that chart's; initAlerts attaches the charts on the page; item 39 part 2, a new cell). Fix round 1:
   every listener goes with the chart (inst.signal), the document's Escape included. */
export function attachAlertDrag(inst){
  const pane = inst.host("main"); if(!pane) return;
  const L = my(inst), view = inst.view, signal = inst.signal;
  /** The drag is over, nothing changed: the pane as before, the lines at their stored levels. */
  const drop = () => {
    const d = L.drag; L.drag = null;
    pane.classList.remove("al-drag");
    try{ pane.releasePointerCapture(d.pointerId); }catch{}
    L.sentLines = null; syncAlertsOf(inst);
    return d;
  };
  pane.addEventListener("pointerdown", e => {
    if(L.drag){
      if(e.pointerId === L.drag.pointerId || e.isPrimary) drop();          // its end was lost: a new press
      else { if(L.drag.undecided) giveBack(drop()); return; }              // a second finger
    }
    if(!started || e.button !== 0 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !view.hasSeries()) return;
    const r = pane.getBoundingClientRect(), touch = e.pointerType === "touch";
    if(!onPlot(inst, e, e.clientX - r.left, e.clientY - r.top)) return;
    const hit = view.alertLineAt(e.clientY - r.top, touch ? 14 : 6);
    const raw = hit ? rawAlert(hit.id) : null;
    if(!raw) return;
    e.preventDefault(); e.stopPropagation();           // the chart neither pans nor sees a click
    L.drag = { id: hit.id, from: raw.value, dirFrom: raw.params?.dir, price: hit.price, pointerId: e.pointerId, x0: e.clientX, y0: e.clientY,
               lineY: hit.y, moved: false, undecided: touch, touch: null, sym: K(raw.symbol) };
    try{ pane.setPointerCapture(e.pointerId); }catch{}
    pane.classList.add("al-drag");
  }, { capture: true, signal });
  const stopTouch = e => {
    const drag = L.drag;
    if(!drag) return;
    if(e.type === "touchstart" && !drag.touch) drag.touch = e.changedTouches?.[0] || null;
    e.stopPropagation(); if(e.cancelable) e.preventDefault();
  };
  pane.addEventListener("touchstart", stopTouch, { capture: true, passive: false, signal });
  pane.addEventListener("touchmove", stopTouch, { capture: true, passive: false, signal });
  pane.addEventListener("pointermove", e => {
    const drag = L.drag;
    if(drag && e.pointerId === drag.pointerId){
      const dx = Math.abs(e.clientX - drag.x0), dy = Math.abs(e.clientY - drag.y0);
      if(drag.undecided && Math.max(dx, dy) >= TOUCH_SLOP){
        if(dx > dy){ giveBack(drop()); return; }        // a sideways swipe: the chart pans
        drag.undecided = false;
      }
      e.stopPropagation();
      if(drag.undecided || (!drag.moved && dy < 3)) return;
      drag.moved = true;
      const p = view.yToPrice(drag.lineY + e.clientY - drag.y0);
      if(!fin(p) || p <= 0) return;
      drag.price = levelOf(drag.sym, p);
      const last = lastPrice(drag.sym);
      const dir = fin(last) ? (drag.price < last ? "below" : "above") : drag.dirFrom;
      view.moveAlertLine(drag.id, drag.price, `${BELL} ${dir}`);
      return;
    }
    // final audit A5: toggle(…, false), not remove(): a remove of a class the pane does not have still rewrites its class
    // attribute (a mutation on every mouse move over a chart without alert lines); toggle writes only on a change
    if(e.buttons || e.pointerType !== "mouse" || !L.sentLines || L.sentLines.endsWith("|[]")) { pane.classList.toggle("al-hover", false); return; }
    const r = pane.getBoundingClientRect();
    pane.classList.toggle("al-hover", onPlot(inst, e, e.clientX - r.left, e.clientY - r.top) && !!view.alertLineAt(e.clientY - r.top, 6));
  }, { capture: true, signal });
  const end = ok => e => {
    if(!L.drag || (e && e.pointerId !== L.drag.pointerId)) return;
    e?.stopPropagation?.();
    if(ok && L.drag.moved){
      const d = L.drag; L.drag = null;
      pane.classList.remove("al-drag");
      try{ pane.releasePointerCapture(d.pointerId); }catch{}
      finishDrag(inst, d);
      return;
    }
    const d = drop();
    if(ok){ const a = rawAlert(d.id); if(a){ openAlertDialog({ alert: normAlert(a) }); dropSecondPress(wrap, e); } }    // item 35 fix round 1
  };
  pane.addEventListener("pointerup", end(true), { capture: true, signal });
  pane.addEventListener("pointercancel", end(false), { capture: true, signal });
  document.addEventListener("keydown", e => {
    if(e.key === "Escape" && L.drag){ e.preventDefault(); e.stopPropagation(); drop(); }
  }, { capture: true, signal });
}
function finishDrag(inst, d){
  const raw = rawAlert(d.id);
  if(!raw || !fin(d.price) || d.price <= 0){ my(inst).sentLines = null; syncAlertsOf(inst); return; }
  const last = lastPrice(d.sym);
  const dir = fin(last) ? (d.price < last ? "below" : "above") : raw.params?.dir;
  const before = { value: raw.value, params: { ...(raw.params || {}) } };
  updateAlert(d.id, { value: d.price, params: { ...(raw.params || {}), dir } });
  const a = normAlert(rawAlert(d.id));
  const words = `${a.symbol} ${lcFirst(condText(a, { prec: precOf(a.symbol) }))}`;
  toast(`Alert moved: ${words}`, 8000, { id: "al-move", action: { label: "Undo", run: () => { if(rawAlert(d.id)) updateAlert(d.id, before); } } });
}

/* ---------------- the dialog ---------------- */
let wrap = null, dlg = null, body = null, titleEl = null, opener = null, previewTimer = null;
export const isAlertDialogOpen = () => !!wrap && !wrap.hidden;
function buildDialog(){
  if(wrap && wrap.isConnected) return;
  wrap = el("div", "pfo-wrap al-wrap"); wrap.id = "alWrap"; wrap.hidden = true;
  dlg = el("div", "pfo-dlg al-dlg"); dlg.id = "alDlg";
  dlg.setAttribute("role", "dialog"); dlg.setAttribute("aria-modal", "true"); dlg.setAttribute("aria-labelledby", "alTitle");
  const head = el("div", "dlg-head");
  titleEl = el("h2", null, ""); titleEl.id = "alTitle";
  const x = el("button", "dlg-x", "✕"); x.type = "button"; x.setAttribute("aria-label", "Close"); setTip(x, "Close (Esc)");
  x.addEventListener("click", () => closeAlertDialog());
  head.append(titleEl, x);
  body = el("div", "dlg-body pfo-body");
  dlg.append(head, body);
  wrap.append(dlg);
  document.body.append(wrap);
  wrap.addEventListener("mousedown", e => { if(e.target === wrap){ e.preventDefault(); closeAlertDialog(); } });
  dlg.addEventListener("keydown", e => {
    if(e.key === "Escape"){ e.preventDefault(); e.stopPropagation(); closeAlertDialog(); return; }
    trapTab(e, dlg);
  });
}
export function closeAlertDialog(){
  if(!wrap || wrap.hidden) return;
  wrap.hidden = true;
  modalClosed(wrap);
  body.textContent = "";
  clearInterval(previewTimer); previewTimer = null;
  dialogSym = null; dialogRefresh = null; dialogFoot = null; quoteSymbolsChanged();
  // back to the opener while it is still shown (a chart menu's item has gone with its menu: the chart)
  const back = opener && document.contains?.(opener) && opener !== document.body && opener.offsetParent !== null ? opener : activeColumn();
  opener = null;
  back?.focus?.({ preventScroll: true });
}
let fid = 0;
function field(host, { id, label, input, hint = "" }){
  const row = el("div", "pfo-field"); row.dataset.f = id;
  const lab = el("label", "pfo-lab", label); lab.htmlFor = input.id = input.id || `al-${id}-${++fid}`;
  const err = el("p", "pfo-err"); err.id = input.id + "-err"; err.hidden = true;
  row.append(lab, input);
  if(hint){ const h = el("p", "pfo-hint", hint); h.id = input.id + "-hint"; row.append(h); input.setAttribute("aria-describedby", h.id); }
  row.append(err);
  host.append(row);
  return { row, lab, input, err, hintId: hint ? input.id + "-hint" : null };
}
function showErr(f, msg){
  f.err.textContent = msg || ""; f.err.hidden = !msg;
  const ids = [msg ? f.err.id : null, f.hintId].filter(Boolean).join(" ");
  if(msg) f.input.setAttribute("aria-invalid", "true"); else f.input.removeAttribute("aria-invalid");
  if(ids) f.input.setAttribute("aria-describedby", ids); else f.input.removeAttribute("aria-describedby");
}
const textIn = (mode = "text") => { const i = el("input", "pfo-in"); i.type = "text"; i.autocomplete = "off"; i.spellcheck = false; if(mode !== "text"){ i.inputMode = mode; i.classList.add("num"); } return i; };
function selectIn(options){
  const s = el("select", "pfo-in");
  for(const [v, label] of options){ const o = el("option", null, label); o.value = v; s.append(o); }
  return s;
}
const numStr = (v, d = 8) => fin(v) ? String(roundTo(v, d)) : "";

/** Open the alert dialog: a new alert ({symbol, kind, level}; item 33: {symbol, kind: "date", day,
    event, eventDay, est, note}, the Calendar tab's reminder) or `alert` to edit (with `day`, a
    reminder's new day, event and eventDay filled in: its event's date moved; fix round 2: with
    `note`, its note too). */
export function openAlertDialog({ symbol = null, kind = "price", level = null, alert = null, day = null, event = "", eventDay = null, est = false, note: note0 = null, drawing = null } = {}){
  if(!started) return;
  buildDialog();
  if(wrap.hidden) opener = document.activeElement;
  const edit = !!alert && !!rawAlert(alert.id);
  titleEl.textContent = edit ? "Edit alert" : "New alert";
  body.textContent = "";
  // (item 25: a FRED series has no alerts: the symbol is for the user to type, whichever button was pressed)
  const want = K(symbol || chartSym()), sym0 = edit ? K(alert.symbol) : /^FRED:/.test(want) ? "" : want;
  const a0 = edit ? normAlert(alert) : normAlert({ symbol: sym0, kind: KIND_IDS.includes(kind) ? kind : "price" });
  if(!edit && a0.kind === "price"){
    const last = lastPrice(sym0), lv = fin(level) ? levelOf(sym0, level) : fin(last) ? levelOf(sym0, last) : null;
    a0.value = lv;
    a0.params.dir = fin(last) && fin(lv) && lv < last ? "below" : "above";
  }
  if(!edit && a0.kind === "line" && typeof drawing === "string" && drawing) a0.params.drawing = drawing;   // item 37: "Add alert on this line…"
  if(a0.kind === "date" && (!edit || day)) Object.assign(a0.params, { day, event: event || "", eventDay, est: est === true });
  if(a0.kind === "date" && (!edit || (day && note0 != null))) a0.note = String(note0 || "").slice(0, NOTE_MAX);
  /* fix round 1: a price level belongs to its symbol. Until the user types a level here, a new
     symbol (once typed: its change event) gets its own price as the level (and "above"), filled
     when its quote arrives; the old symbol's level is never kept for it. */
  let levelEdited = false, levelFor = a0.kind === "price" && fin(a0.value) ? sym0 : null, committedSym = sym0;
  let ndShown = false;                                   // the Symbol field shows "no data" (fix round 1)
  const form = el("form", "pfo-form al-form"); form.noValidate = true;
  const grid = el("div", "pfo-grid");
  const sym = textIn(); sym.value = sym0; sym.maxLength = 20; sym.placeholder = "BTC-USD"; sym.classList.add("al-symin");
  const fSym = field(grid, { id: "symbol", label: "Symbol", input: sym });
  const kindSel = selectIn(KIND_IDS.map(k => [k, ALERT_RULES.kinds[k].label])); kindSel.value = a0.kind;
  const fKind = field(grid, { id: "kind", label: "Condition", input: kindSel });
  const dirSel = el("select", "pfo-in");
  const fDir = field(grid, { id: "dir", label: "Direction", input: dirSel });
  const val = textIn("decimal");
  const fVal = field(grid, { id: "value", label: "Level", input: val });
  const maSel = selectIn(ALERT_RULES.kinds.ma.params.type.choices.map(c => [c, MA_LABELS[c]]));
  const fMa = field(grid, { id: "type", label: "Average", input: maSel });
  const nIn = textIn("numeric");
  const fN = field(grid, { id: "n", label: "Period (days)", input: nIn });
  const lineSel = el("select", "pfo-in");
  const fLine = field(grid, { id: "drawing", label: "Drawn line", input: lineSel, hint: "A horizontal or trend line drawn on this symbol's chart (a trend line is followed beyond its ends)" });
  const dayIn = el("input", "pfo-in"); dayIn.type = "date"; dayIn.min = clockAt().today;       // item 33
  const fDay = field(grid, { id: "day", label: "Day", input: dayIn,
    hint: `At ${clockWords(ALERT_RULES.kinds.date.fromMin)} on that day by this computer's clock, or when ChartDesk is next opened` });
  const repSel = selectIn(REPEATS.map(r => [r.id, r.label])); repSel.value = a0.repeat;
  const fRep = field(grid, { id: "repeat", label: "How often", input: repSel });
  const cd = textIn("numeric"); cd.value = String(a0.cooldownMin);
  const fCd = field(grid, { id: "cooldownMin", label: "Cooldown (minutes)", input: cd, hint: `After a firing it waits this long, 0 to ${COOLDOWN_MAX}` });
  const immRow = el("label", "al-check");
  const imm = el("input"); imm.type = "checkbox"; imm.checked = a0.immediate && !ALERT_RULES.kinds[a0.kind].immediate;   // a reminder's is its kind's, not a choice another kind would inherit
  immRow.append(imm, el("span", null, "Fire immediately if already true"));
  const note = el("textarea", "pfo-in"); note.rows = 2; note.maxLength = NOTE_MAX; note.value = a0.note;
  const fNote = field(grid, { id: "note", label: "Note (optional)", input: note });
  const preview = el("p", "pfo-sum al-preview");
  const repHint = el("p", "pfo-hint al-rephint");
  const acts = el("div", "pfo-acts");
  const save = el("button", "btn primary", edit ? "Save changes" : "Create alert"); save.type = "submit";
  const cancel = el("button", "btn", "Cancel"); cancel.type = "button"; cancel.addEventListener("click", () => closeAlertDialog());
  acts.append(save, cancel);
  const foot = el("p", "pfo-hint al-foot", checkedWords() + " Prices are the regular session's.");
  form.append(grid, immRow, repHint, preview, acts, foot);
  body.append(form);
  sym.addEventListener("input", () => { const u = sym.value.toUpperCase(); if(u !== sym.value){ const p = sym.selectionStart; sym.value = u; try{ sym.setSelectionRange(p, p); }catch{} } });

  const fill = (kindId, keep) => {
    const r = ALERT_RULES.kinds[kindId];
    dirSel.textContent = "";
    for(const d of r.dirs){ const o = el("option", null, DIR_LABELS[d] || d); o.value = d; dirSel.append(o); }
    dirSel.value = keep && r.dirs.includes(keep.params.dir) ? keep.params.dir : r.dirs[0];
    fDir.row.hidden = r.dirs.length < 2;
    fVal.row.hidden = !r.value;
    if(r.value){
      fVal.lab.textContent = r.value.unit === "price" ? "Level" : r.value.unit === "%" ? `${r.value.label} (%)` : r.value.unit === "×" ? `${r.value.label} (×)` : r.value.label;
      val.value = keep && fin(keep.value) ? numStr(keep.value) : numStr(r.value.def);
    }
    fMa.row.hidden = kindId !== "ma"; fN.row.hidden = !r.params.n;
    if(r.params.type) maSel.value = keep?.params?.type || r.params.type.def;
    if(r.params.n){ nIn.value = String(keep?.params?.n ?? r.params.n.def); fN.lab.textContent = kindId === "rsi" ? "RSI period (days)" : "Period (days)"; }
    fLine.row.hidden = kindId !== "line";
    if(kindId === "line") fillLines(keep?.params?.drawing);
    // item 33: tomorrow until one is chosen. Fix round 2: another Condition and back keeps the day the
    // dialog holds (the one filled in for its event, or the user's): it stays that event's reminder
    fDay.row.hidden = !r.params.day;
    if(r.params.day) dayIn.value = keep?.params?.day || dayIn.value || (a0.kind === kindId && a0.params.day) || dayStr(dayNum(clockAt().today) + 1);
  };
  const fillLines = keepId => {
    lineSel.textContent = "";
    // item 37 part 2: every line kind (ALERT_LINE_TYPES)
    const s = K(sym.value), list = drawingsOf(s).filter(d => d && ALERT_LINE_TYPES.includes(d.type));
    if(!list.length){ const o = el("option", null, `No lines on ${s || "this symbol"} yet`); o.value = ""; lineSel.append(o); }
    for(const d of list){ const o = el("option", null, lineLabel(s, d)); o.value = d.id; lineSel.append(o); }
    lineSel.value = keepId && list.some(d => d.id === keepId) ? keepId : list[0]?.id || "";
  };
  // fix round 1: a horizontal ray's option names the level its alert measures once the symbol's daily bars are in
  // (a total-return line: the dividends gone ex since), as the preview does, without reopening the dialog
  const relabelLines = () => {
    const s = K(sym.value);
    for(const o of lineSel.children){ const d = o.value ? drawingOf(s, o.value) : null; if(d){ const w = lineLabel(s, d); if(o.textContent !== w) o.textContent = w; } }
  };
  fill(a0.kind, a0);
  const paintFoot = () => setText(foot, checkedWords() + (repeatsOf(kindSel.value).length < 2 ? "" : " Prices are the regular session's."));
  const paintRepeat = () => {
    const once = repeatsOf(kindSel.value).length < 2;    // item 33: a reminder fires once
    fRep.row.hidden = once;
    fCd.row.hidden = once || repSel.value !== "every";
    immRow.hidden = ALERT_RULES.kinds[kindSel.value]?.immediate === true;
    paintFoot();
    repHint.textContent = once ? "" : REPEATS.find(r => r.id === repSel.value)?.hint || "";
    imm.disabled = ALERT_RULES.kinds[kindSel.value]?.test === "cross" && dirSel.value === "either";
  };
  paintRepeat();
  const specNow = () => {
    const k = kindSel.value, r = ALERT_RULES.kinds[k];
    const params = { dir: dirSel.value };
    if(r.params.type) params.type = maSel.value;
    if(r.params.n) params.n = nIn.value.trim() === "" ? null : Number(nIn.value);
    if(r.params.drawing) params.drawing = lineSel.value || null;
    if(r.params.day){                                     // what it is for stays only with its symbol
      params.day = dayIn.value || null;
      if(a0.kind === "date" && K(sym.value) === sym0 && a0.params.event) Object.assign(params, { event: a0.params.event, eventDay: a0.params.eventDay, est: a0.params.est });
    }
    return { symbol: K(sym.value), kind: k, value: r.value ? (val.value.trim() === "" ? null : Number(val.value.replace(/,/g, ""))) : null, params,
             repeat: repeatsOf(k).includes(repSel.value) ? repSel.value : repeatsOf(k)[0], cooldownMin: cd.value.trim() === "" ? null : Number(cd.value), immediate: imm.checked && !imm.disabled, note: note.value };
  };
  /** The level from the committed symbol's price, while the user has not typed one (see above). */
  const fillLevel = () => {
    if(levelEdited || kindSel.value !== "price" || levelFor === committedSym || K(sym.value) !== committedSym) return;
    const last = ALERT_SYMBOL_RE.test(committedSym) ? lastPrice(committedSym) : null;
    if(fin(last)){ val.value = numStr(levelOf(committedSym, last)); dirSel.value = "above"; levelFor = committedSym; }
    else if(val.value !== "") val.value = "";             // the old symbol's level is no level for this one
  };
  const paintPreview = () => {
    fillLevel();
    if(kindSel.value === "line") relabelLines();
    const s = specNow();
    dialogSym = ALERT_SYMBOL_RE.test(s.symbol) ? s.symbol : null;
    const errs = alertErrors(s, { drawings: drawingsOf(s.symbol), ...clockAt() });
    // a symbol Yahoo answered with no data: said under Symbol at once, and Create refuses it
    const unknown = !errs.symbol && symbolUnknown(s.symbol);
    if(unknown){ showErr(fSym, noDataWords(s.symbol)); ndShown = true; preview.textContent = ""; return; }
    if(ndShown){ showErr(fSym, ""); ndShown = false; }
    if(!errs.symbol && kindSel.value === "price" && !levelEdited && val.value.trim() === "" && !fin(lastPrice(s.symbol))){
      preview.textContent = `No price for ${s.symbol} yet; it is asked now.`; return;
    }
    if(errs.symbol || errs.value || errs.n || errs.drawing || errs.day){ preview.textContent = ""; return; }
    const n = normAlert(s), inp = inputsFor(n), m = measure(n, inp);
    if(n.kind === "date"){
      preview.textContent = `${fmtDayKey(n.params.day, { year: true })} at ${clockWords(ALERT_RULES.kinds.date.fromMin)} (${nowWords(n, m)})`
        + (n.params.event && n.params.eventDay ? ` · ${EVENT_WORDS[n.params.event].noun} ${fmtDayKey(n.params.eventDay)}${n.params.est ? " (est.)" : ""}` : "") + ".";
      return;
    }
    const P = v => fmtPrice(v, inp.prec);
    let t = "";
    if(!fin(inp.price)) t = `No price for ${n.symbol} yet; it is asked now.`;
    else if(!m.ok) t = `Now ${P(inp.price)} · ${m.why}.`;
    else if(n.kind === "price"){ const dp = distancePct(n, inp.price); t = `Now ${P(inp.price)} · the level is ${Math.abs(dp).toFixed(2)}% ${dp >= 0 ? "above" : "below"}.`; }
    else if(n.kind === "change") t = `Day change now ${(m.input >= 0 ? "+" : "") + m.input.toFixed(2)}%.`;
    else if(n.kind === "ma") t = `Now ${P(inp.price)} · ${MA_LABELS[n.params.type]} ${n.params.n} ${P(m.ref)} (${m.zone}).`;
    else if(n.kind === "rsi") t = `RSI ${n.params.n} now ${m.input.toFixed(1)}.`;
    else if(n.kind === "hilo") t = `Now ${P(inp.price)} · 52-week ${n.params.dir === "low" ? "low" : "high"} before today ${P(m.ref)}.`;
    else if(n.kind === "volume") t = `Volume now ${m.ratio.toFixed(2)}× its 3-month average.`;
    else if(n.kind === "line"){                          // item 37 fix round 2: and which line (as drawn: its bars, scale, prices)
      const how = lineAsDrawn(drawingOf(K(n.symbol), n.params.drawing));
      t = `Now ${P(inp.price)} · the line ${P(m.ref)}${how ? ` ${how}` : ""} (${m.dist.toFixed(2)}% away).`;
    }
    if(m.ok && (n.immediate ? false : m.zone && (n.kind === "price" || n.kind === "rsi" || n.kind === "ma") && n.params.dir !== "either" && m.zone === n.params.dir))
      t += " Already on that side: it fires on the next crossing (or tick “Fire immediately”).";
    else if(m.ok && !n.immediate && m.zone === "in") t += " Already true: it fires the next time it becomes true (or tick “Fire immediately”).";
    preview.textContent = t;
  };
  kindSel.addEventListener("change", () => { levelEdited = false; levelFor = null; fill(kindSel.value, null); paintRepeat(); paintPreview(); quoteSymbolsChanged(); });
  for(const x of [dirSel, repSel, maSel, lineSel, dayIn]) x.addEventListener("change", () => { paintRepeat(); paintPreview(); });
  val.addEventListener("input", () => { if(kindSel.value === "price") levelEdited = true; });   // before the preview's
  for(const x of [val, nIn, cd]) x.addEventListener("input", paintPreview);
  imm.addEventListener("change", paintPreview);
  sym.addEventListener("change", () => { committedSym = K(sym.value); if(kindSel.value === "line") fillLines(null); paintPreview(); quoteSymbolsChanged(); });
  const fields = { symbol: fSym, kind: fKind, dir: fDir, value: fVal, type: fMa, n: fN, drawing: fLine, day: fDay, repeat: fRep, cooldownMin: fCd, note: fNote };
  form.addEventListener("submit", e => {
    e.preventDefault();
    // Enter in Symbol: never the old symbol's level; a level just filled in is shown before it is used
    committedSym = K(sym.value);
    const lvBefore = val.value; fillLevel();
    if(val.value !== lvBefore && val.value !== ""){ paintPreview(); val.focus(); val.select?.(); return; }
    const s = specNow();
    const errs = alertErrors(s, { drawings: drawingsOf(s.symbol), ...clockAt() });
    if(!errs.symbol && symbolUnknown(s.symbol)) errs.symbol = noDataWords(s.symbol);
    ndShown = !!errs.symbol && errs.symbol === noDataWords(s.symbol);
    for(const [k, f] of Object.entries(fields)) showErr(f, errs[k] || "");
    const first = Object.keys(fields).find(k => errs[k] && !fields[k].row.hidden);
    if(first){ fields[first].input.focus(); return; }
    askNotifyPermission(); unlockAudio();              // from this click
    const spec = { ...s, value: s.value, params: s.params };
    if(edit) updateAlert(alert.id, spec); else addAlert(spec);
    closeAlertDialog();
    toast(edit ? "Alert saved" : `Alert created: ${s.symbol} ${lcFirst(condText(normAlert(s), { prec: precOf(s.symbol), lineName: lineName(s.symbol) }))}`);
  });
  wrap.hidden = false;
  modalOpened(wrap);
  dialogRefresh = paintPreview;
  dialogFoot = paintFoot;
  askChecker();                                          // fix round 1: where the alerts are checked, in any tab
  paintPreview();
  quoteSymbolsChanged();
  clearInterval(previewTimer);
  previewTimer = setInterval(() => { if(isAlertDialogOpen()) paintPreview(); }, 2000);
  (a0.kind === "date" ? dayIn : edit ? kindSel : (a0.kind === "price" ? val : kindSel)).focus();
  if(!edit && a0.kind === "price") val.select?.();
}

/* ---------------- the Alerts tab ---------------- */
const BELL_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>';
const BELL_SMALL = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true" focusable="false"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>';
let paintQueued = false;
function paintSoon(){
  if(paintQueued || !dom) return;
  paintQueued = true;
  requestAnimationFrame(() => { paintQueued = false; paint(); });
}
function mount(panel){
  panel.classList.add("dt-tab", "al-tab");
  const head = el("div", "dt-head"); head.append(el("span", "t", "Alerts"));
  const add = el("button", "btn al-add", "New alert"); add.type = "button"; add.setAttribute("aria-haspopup", "dialog");
  setTip(add, "A price level, the day's change, a moving average, RSI, a 52-week high or low, volume, a drawn line, or a reminder on a date");
  add.addEventListener("click", () => openAlertDialog({ symbol: chartSym() }));
  head.append(add);
  const scroll = el("div", "dt-scroll al-scroll");
  scroll.setAttribute("role", "region"); scroll.setAttribute("aria-label", "Alerts"); scroll.tabIndex = 0;
  const note = el("p", "dt-note al-where");
  const perm = el("p", "dt-note al-perm"); perm.hidden = true;
  const permTxt = el("span"), permBtn = el("button", "btn al-permbtn", "Allow notifications"); permBtn.type = "button";
  permBtn.addEventListener("click", () => askNotifyPermission());
  perm.append(permTxt, permBtn);
  const act = el("section", "dt-group al-active"); act.setAttribute("aria-labelledby", "alActH");
  const actH = el("h3", null, "Active"); actH.id = "alActH";
  const list = el("ul", "al-list"); list.setAttribute("aria-labelledby", "alActH");
  const emptyHost = el("div", "al-empty");
  act.append(actH, list, emptyHost);
  const his = el("section", "dt-group al-hist"); his.setAttribute("aria-labelledby", "alHisH");
  const hh = el("div", "pf-gh"), hisH = el("h3", null, "History"); hisH.id = "alHisH";
  const clear = el("button", "dt-more al-clear", "Clear"); clear.type = "button"; setTip(clear, "Clear the history of fired alerts");
  clear.addEventListener("click", () => {
    const d = getDoc(); if(!d || !d.alertLog?.length) return;
    const kept = d.alertLog; d.alertLog = []; saveDoc(); paint();
    toast("Alert history cleared", 8000, { id: "al-clear", action: { label: "Undo", run: () => { const dd = getDoc(); if(dd){ dd.alertLog = appendLog(kept, dd.alertLog || []); saveDoc(); paint(); } } } });
  });
  hh.append(hisH, clear);
  const log = el("ol", "al-log"); log.setAttribute("aria-labelledby", "alHisH");
  const logNone = el("p", "fn-small al-lognone", "No alert has fired yet.");
  his.append(hh, log, logNone);
  scroll.append(note, perm, act, his);
  panel.append(head, scroll);
  dom = { panel, note, perm, permTxt, permBtn, list, emptyHost, log, logNone, clear, rows: new Map() };
  list.addEventListener("click", onListClick);
  list.addEventListener("change", e => { const c = e.target.closest?.(".al-on"); if(c) setEnabled(c.closest(".al-row").dataset.id, c.checked); });
  paint();
}
function onListClick(e){
  const row = e.target.closest?.(".al-row"); if(!row) return;
  const id = row.dataset.id;
  if(e.target.closest(".al-edit")){ const a = rawAlert(id); if(a) openAlertDialog({ alert: normAlert(a) }); return; }
  if(e.target.closest(".al-del")){
    // focus goes to the row now in its place (else the one before, else "New alert"), not the page
    const had = row.contains(document.activeElement), i = [...dom.list.children].indexOf(row);
    deleteAlert(id); paint();
    if(had){ const next = dom.list.children[i] || dom.list.children[i - 1]; (next?.querySelector(".al-del") || dom.panel.querySelector(".al-add"))?.focus(); }
    return;
  }
  if(e.target.closest(".al-sym")){ const a = rawAlert(id); if(a){ if(K(am().symbol) !== K(a.symbol)) setSymbol(K(a.symbol)); showChartView(); } }
}
function makeRow(id){
  const li = el("li", "al-row"); li.dataset.id = id;
  const sw = el("label", "set-switch al-sw");
  const cb = el("input", "al-on"); cb.type = "checkbox"; cb.setAttribute("role", "switch");
  sw.append(cb, el("span", "track"));
  const main = el("div", "al-main");
  const l1 = el("div", "al-l1");
  const bell = el("span", "al-bell"); bell.setAttribute("aria-hidden", "true"); bell.innerHTML = BELL_SMALL;
  l1.append(bell);
  const symB = el("button", "al-sym"); symB.type = "button";
  const cond = el("span", "al-cond");
  l1.append(symB, cond);
  const st = el("div", "al-st"), nt = el("div", "al-nt");
  main.append(l1, st, nt);
  const btns = el("div", "al-btns");
  const ed = el("button", "pfo-ib al-edit", "✎"); ed.type = "button";
  const del = el("button", "pfo-ib al-del", "✕"); del.type = "button";
  btns.append(ed, del);
  li.append(sw, main, btns);
  return { li, cb, symB, cond, st, nt, ed, del };
}
function paint(){
  if(!dom) return;
  const now = Date.now();
  const list = alertsNow();
  // where they are checked (fix round 1: a tab without a recent heartbeat answer asks the folder)
  if(isTabShown("alerts")) askChecker();
  const manual = pref("polling") === "manual";
  setText(dom.note, checkedWords()
    + (leader ? " This tab checks them." : " Another ChartDesk tab checks them and plays the sound.")
    + (manual ? " Polling is Manual (Settings > Data): they are checked only when prices are fetched." : ""));
  // the notification permission
  const showPerm = typeof Notification === "function" && pref("alertNotify") && Notification.permission !== "granted" && list.length > 0;
  if(dom.perm.hidden !== !showPerm) dom.perm.hidden = !showPerm;
  if(showPerm){
    setText(dom.permTxt, Notification.permission === "denied" ? "Desktop notifications are blocked for this address in the browser's site settings. " : "Desktop notifications are not allowed yet. ");
    dom.permBtn.hidden = Notification.permission !== "default";
  }
  // the alerts, newest first; one that is off stays in its place (greyed), so a switch never moves
  // from under the pointer or keyboard focus
  const order = [...list].sort((a, b) => (b.createdAt - a.createdAt) || (a.id < b.id ? 1 : -1));
  const ids = new Set(order.map(a => a.id));
  for(const [id, r] of dom.rows) if(!ids.has(id)){ r.li.remove(); dom.rows.delete(id); }
  let prevEl = null;
  for(const a of order){
    let r = dom.rows.get(a.id);
    if(!r){ r = makeRow(a.id); dom.rows.set(a.id, r); }
    const want = prevEl ? prevEl.nextSibling : dom.list.firstChild;
    if(r.li !== want) dom.list.insertBefore(r.li, want);
    prevEl = r.li;
    const prec = precOf(a.symbol), cond = condText(a, { prec, lineName: lineName(a.symbol) });
    setText(r.symB, a.symbol); setText(r.cond, cond);
    const s = statusOf(a, now);
    let st = s.text;
    const rem = isReminder(a), q = rem ? null : quoteInputs(a.symbol);
    if(rem && a.enabled){ const w = nowWords(a, measure(a, inputsFor(a, now))); if(w) st += ` · ${w} at ${clockWords(ALERT_RULES.kinds.date.fromMin)}`; }
    // fix round 1: a symbol Yahoo has no data for can never fire: its row says so
    if(a.enabled && !rem && symbolUnknown(a.symbol)) st = `Not measured · Yahoo Finance has no data for ${a.symbol}`;
    else if(a.enabled && q && fin(q.price)){
      const dp = distancePct(a, q.price);
      st += ` · ${fmtPrice(q.price, prec)}` + (dp != null ? ` (${Math.abs(dp).toFixed(2)}% ${dp >= 0 ? "to go up" : "to go down"})` : "");
      if(a.kind !== "price"){ const w = nowWords(a, measure(a, inputsFor(a, now)), { prec }); if(w) st += ` · ${w}`; }
    }
    if(a.lastFiredAt) st += ` · last fired ${new Date(a.lastFiredAt).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`;
    setText(r.st, st);
    if(r.st.dataset.kind !== s.kind) r.st.dataset.kind = s.kind;
    setText(r.nt, a.note || ""); r.nt.hidden = !a.note;
    if(r.cb.checked !== a.enabled) r.cb.checked = a.enabled;
    const words = `${a.symbol} ${cond}`;
    if(r.cb.getAttribute("aria-label") !== `Alert ${words}`) r.cb.setAttribute("aria-label", `Alert ${words}`);   // the switch says on / off itself
    r.li.classList.toggle("off", !a.enabled);
    if(r.ed.getAttribute("aria-label") !== `Edit ${words}`){ r.ed.setAttribute("aria-label", `Edit ${words}`); setTip(r.ed, "Edit"); r.del.setAttribute("aria-label", `Delete ${words}`); setTip(r.del, "Delete"); setTip(r.symB, `Open ${a.symbol}`); }
  }
  if(list.length) clearEmptyState(dom.emptyHost);
  else mountEmptyState(dom.emptyHost, "alerts", { action: () => openAlertDialog({ symbol: chartSym() }), compact: true });
  dom.list.hidden = !list.length;
  // the history, newest first
  const logList = (getDoc()?.alertLog || []).slice().reverse();
  const sig = logList.map(logKey).join();               // fix round 3: an entry of another browser can land between two
  if(dom.log.dataset.sig !== sig){
    dom.log.dataset.sig = sig;
    dom.log.textContent = "";
    for(const e of logList){
      const li = el("li", "al-le");
      const t = el("time", "al-lt", new Date(e.at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }));
      t.dateTime = new Date(e.at).toISOString();
      li.append(t, el("span", "al-lx", String(e.text || "")));
      if(e.note) li.append(el("span", "al-ln", String(e.note)));
      dom.log.append(li);
    }
  }
  dom.logNone.hidden = logList.length > 0;
  dom.clear.hidden = !logList.length;
}

/* ---------------- Settings > Alerts ---------------- */
function registerSettings(){
  registerSettingsSection({ id: "alerts", label: "Alerts", order: 40,
    intro: "How a fired alert reaches you. One ChartDesk tab checks them and plays the sound; the Alerts tab says when they are checked.",
    onShow: () => { readKeyProviders().then(() => refreshSettings()); } });     // item 52: is Telegram set?
  registerSetting({ section: "alerts", id: "sound", order: 10, label: "Sound", kind: "toggle",
    hint: "A short beep made by the browser (no sound file). It plays once you have clicked or typed in the page since it was opened",
    get: () => !!pref("sound"), set: v => setPref("sound", !!v), defaultValue: PREF_DEFAULTS.sound });
  registerSetting({ section: "alerts", id: "alertVolume", order: 20, label: "Volume", kind: "number", min: LIMITS.alertVolume[0], max: LIMITS.alertVolume[1], step: 5, unit: "%",
    enabled: () => !!pref("sound"), get: () => pref("alertVolume"), set: v => setPref("alertVolume", v), defaultValue: PREF_DEFAULTS.alertVolume });
  registerSetting({ section: "alerts", id: "alertNotify", order: 30, label: "Desktop notifications", kind: "toggle",
    hint: () => typeof Notification === "function" && Notification.permission === "default" ? "One from the browser for each alert, also while ChartDesk is in the background" : permissionWords(),
    get: () => !!pref("alertNotify"), set: v => { setPref("alertNotify", !!v); if(v) askNotifyPermission(); }, defaultValue: PREF_DEFAULTS.alertNotify });
  registerSetting({ section: "alerts", id: "alertPermission", order: 35, label: "Browser permission", kind: "action", action: "Allow notifications",
    hint: () => permissionWords(), visible: () => typeof Notification === "function" && Notification.permission === "default",
    enabled: () => !!pref("alertNotify") && typeof Notification === "function" && Notification.permission === "default", run: () => askNotifyPermission() });
  registerSetting({ section: "alerts", id: "alertFlash", order: 40, label: "Flash the tab's title", kind: "toggle",
    hint: "While the window is in the background, until you look at it again",
    get: () => !!pref("alertFlash"), set: v => setPref("alertFlash", !!v), defaultValue: PREF_DEFAULTS.alertFlash });
  // item 52: one switch for every alert (not one per alert: the background checker reads the same switch, and the alert's
  // own fields, which the Python port and its golden cases mirror, stay as they are)
  registerSetting({ section: "alerts", id: "alertTelegram", order: 45, label: "Also send to Telegram", kind: "toggle",
    hint: () => telegramHint(tgProvider()),
    enabled: () => !!pref("alertTelegram") || !!tgProvider()?.configured,
    get: () => !!pref("alertTelegram"), set: v => setPref("alertTelegram", !!v), defaultValue: PREF_DEFAULTS.alertTelegram });
  onKeysChange(() => refreshSettings());                  // item 52: a key set or removed (Keys & connections, the welcome)
  registerSetting({ section: "alerts", id: "alertTest", order: 50, label: "Try it", kind: "action", action: "Send a test alert",
    hint: () => "Its toast and beep now; the notification and the title flash 3 seconds later (switch to another window to see them)"
      + (pref("alertTelegram") ? "; and a Telegram message" : ""),
    run: () => testAlert() });
}
/** Item 47's prefs changed (here, in Settings, in another tab: toolbar.js applyPrefs). */
export function alertsPrefsChanged(changed){
  if(!started || !changed) return;
  if(changed.includes("polling")){ scheduleBg(); paintSoon(); }
  if(changed.includes("alertNotify")) paintSoon();
  if(changed.includes("alertFlash") && !pref("alertFlash")) stopFlash();
}
/** The document changed elsewhere (another tab or browser, Import / Reset: main.js applyRemote). */
export function alertsRemote(){
  if(!started) return;
  seenStamp.clear();
  forEachChart(inst => { my(inst).sentLines = null; });
  syncChartAlerts();
  quoteSymbolsChanged();
  paintSoon();
  evaluate(null);
}

/* ---------------- wiring ---------------- */
/** Register the Alerts tab, Settings > Alerts, the chart's menu entry, a row's entry and bell, the
    drag, the quote registry and the evaluating tab (main.js boot, before initSidebar). */
export function initAlerts(){
  if(started) return;
  started = true;
  tab = registerSidebarTab({ id: "alerts", label: "Alerts", icon: BELL_ICON, order: 60, mount,
    onShow(){ unseen = 0; tab?.setBadge(null); quoteSymbolsChanged(); askChecker(); paintSoon(); },
    onHide(){ quoteSymbolsChanged(); } });
  registerSettings();
  addQuoteSymbols("alerts", quoteWants);
  quoteSymbolsChanged({ ask: false });                 // the boot refresh asks every symbol
  onQuotes(keys => {
    evaluate(keys);
    if(dom && isTabShown("alerts")) paintSoon();
    if(isAlertDialogOpen() && dialogSym && keys.includes(dialogSym)) dialogRefresh?.();   // its level, its preview
  }, "alerts");
  // quotes out: the spark closes that price the rows (fix round 2), and, for the chart's symbol, its
  // own ticks (the row and the header show them)
  onSparkPrices(keys => {
    evaluate(keys);
    if(dom && isTabShown("alerts")) paintSoon();
    if(isAlertDialogOpen() && dialogSym && keys.includes(dialogSym)) dialogRefresh?.();
  }, "alerts");
  onRowFigures(sym => {
    const k = K(sym);
    // item 26: a Coinbase trade on the chart is a tick too (the row and the header were just repainted from it)
    const tick = k === chartSym() && (chartOf(k, null) != null || streamOf(k) != null);
    if(tick) evaluate([k]);
    if(isAlertDialogOpen() && k === dialogSym) dialogRefresh?.();                       // its price, a "no data" mark
    if(dom && isTabShown("alerts") && (tick || watchNoData(k))) paintSoon();
  }, "alerts");
  onDailyHistory(sym => evaluate([K(sym)], { force: true }), "alerts");
  registerChartMenuItem({ id: "alert", order: 10,
    label: ctx => `Add alert at ${fmtPrice(levelOf(ctx.symbol, ctx.price), precOf(ctx.symbol, ctx.price))}…`,
    hint: () => "Alt+click on the chart adds one at once",
    disabled: ctx => ALERT_SYMBOL_RE.test(ctx.symbol) ? "" : noAlertWhy(ctx.symbol),
    run: ctx => openAlertDialog({ symbol: ctx.symbol, kind: "price", level: ctx.price }) });
  registerRowAction({ id: "alert", order: 30, label: "Add alert…", run: sym => openAlertDialog({ symbol: sym }) });
  setRowBellAction(sym => openAlertDialog({ symbol: sym }));
  $("#alertBtn")?.addEventListener("click", () => openAlertDialog({ symbol: chartSym() }));
  forEachChart(attachAlertDrag);
  // the beep needs a page that was clicked or typed in (the browser's rule): start audio on the first
  for(const t of ["pointerdown", "keydown"]) document.addEventListener(t, unlockOnPress, { capture: true, passive: true });
  if(typeof BroadcastChannel === "function"){
    try{
      chan = new BroadcastChannel(CHANNEL);
      chan.onmessage = e => {
        const m = e.data;
        if(!m || m.tab === tabId || m.type !== "fired" || !Array.isArray(m.entries)) return;
        alertStats.remoteFired += m.entries.length;
        deliver(m.entries, { local: false });            // the toast here too; the sound came from that tab
      };
    }catch{ chan = null; }
  }
  window.addEventListener("focus", stopFlash);
  document.addEventListener("visibilitychange", () => {
    if(!document.hidden){ stopFlash(); lead(true); }     // the tab looked at takes the evaluation
    else scheduleBg();
  });
  lead(!document.hidden);
  syncChartAlerts();
}
/** What the alerts look like now (tests, the checker). */
export function alertsInfo(){
  return { started, leader, alerts: alertsNow(), log: (getDoc()?.alertLog || []).length, unseen, stats: { ...alertStats },
           cover: { ack: cover.ack, pricesAck: cover.pricesAck, failedAt: cover.failedAt, sentAt: cover.sentAt, pending: !!cover.pending,
                    checker: cover.checker, checkerAt: cover.checkerAt, held: !!cover.again },
           history: hist.list().map(([k, e]) => ({ sym: k, bars: e.bars ? e.bars.length : 0, day: e.day, status: e.status, from: e.from || "own",
                                                   tried: e.tried, inflight: e.inflight, queued: e.queued })),
           wants: quoteWants(), dialog: isAlertDialogOpen(), flashing: !!flashTimer, audio: audio ? audio.state : null,
           permission: typeof Notification === "function" ? Notification.permission : "unsupported" };
}
