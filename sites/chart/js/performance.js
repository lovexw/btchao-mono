/* ---------------- the Performance tab: returns, risk, benchmark, trend, drawdown (item 14) ----------------
   One sidebar tab (sidebar.js registerSidebarTab, order 20) built from js/metrics.js (the maths) and
   js/performance-model.js (the words), over the chart symbol's FULL daily history:
   - asked only while the tab is shown, once a symbol has stayed on screen SETTLE_MS (a fast walk
     down the watchlist asks for the row it stops on): /api/chart?interval=1d&period1=-2208988800&period2=
     9999999999 (item 18 fix round 1: from 1900, the chart's Max; never range=max: Yahoo answers that with
     quarterly bars), on the request channel
     "metrics" (the benchmark's on "metricsb"); those are not feed streams (staleness.js), so they
     never move the feed pill. Kept per symbol for the session (asked again after HISTORY_MAX_AGE,
     the copy on screen kept meanwhile); a failure is asked again after RETRY_MS, never in a loop
     (fix round 1: also a failed refetch of a history kept on screen), by a timer of its own while
     the tab is shown (a closed market has no repaint to do it), and when the page is seen again;
   - the last day follows the live price: the chart meta of the symbol on screen (merged by every
     tick, item 49) or the held v7 quote (js/quote-store.js), when it is later than the history's
     own (metrics.js withLivePrice), so 1D matches the header through the day;
   - the benchmark (settings.benchmark, default SPY) the same way, from its own history. Fix
     round 1: when no one keeps its price current (it is not the chart symbol and the watchlist's
     polls do not carry its quote: ^GSPC, a symbol outside the list, or any benchmark without a
     crumb), the tab asks for it itself while it is shown: /api/chart range=1d interval=1d (no
     crumb needed) on the channel "metricsbl", at a watchlist member's cadence for its market
     (market.js watchCadence, scaled by the polling choice); after its regular close, every 5 min
     while the official close may still come (market.js awaitingFinal), then, with a price fetched
     after the close in hand, not again until the next regular open. Fix round 2: the price read
     (regularMarketPrice) does not move in the pre-market or after hours, so those count from the
     regular close (market.js lastClose), not as sessions of their own; and in Manual polling a
     feed catch-up (Refresh now, the page seen again: feed.js catchUp) asks it once;
   - the risk-free rate: ^IRX's last price ÷ 100 from /api/quote ("metricsrf", stored in the shared
     quote store; asked at most every RF_RETRY_MS and again when the held one is RF_MAX_AGE old),
     4% while it cannot be read (no crumb), or a fixed 4% / 0 (Settings > Data > Risk-free rate).
   The drawdown chart is a second lightweight-charts instance made through chart.js
   createDrawdownChart (its colours are the theme's tokens; applyPerformanceTheme recolours it).
   Hot path: the metrics are computed again only when an input changed (symbol, benchmark,
   window, risk-free rate, a history, the live last close); every text, class and tooltip is
   written only when it changed (item 51's rule), so an unchanged tick writes nothing. */
import { $ } from "./dom.js";
import { state } from "./state.js";
import { fetchChart, fetchQuote, isAbortError } from "./api.js";
import { answerAt, sessions, watchCadence, pollPeriod, closedCurrent, awaitingFinal, OPEN_DELAY_MS } from "./market.js";
import { parseCandles, liveMeta } from "./candles.js";
import { offsetFnFor, localDateStr } from "./time.js";
import { groupsDigits } from "./format.js";
import { registerSidebarTab } from "./sidebar.js";
import { registerSetting, openSettings } from "./settings.js";
import { setPref } from "./toolbar.js";
import { heldQuote, storeQuotes, quotePending, markPending, quoteCarried } from "./quote-store.js";
import { createDrawdownChart } from "./chart.js";
import { setTip } from "./tooltip.js";
import { instrumentKind } from "./keystats-model.js";
import { computeMetrics, withLiveTrade, PERIODS, RISK_WINDOWS, PERIODS_PER_YEAR, FALLBACK_RF } from "./metrics.js";
import { perfModel, pctText, dayText, returnsWithDividends } from "./performance-model.js";
import { normPrefs, PREF_DEFAULTS, RISK_FREE, BENCH_RE } from "./prefs.js";
import { isFred } from "./userdata.js";                 // item 25
import { mountEmptyState, clearEmptyState } from "./empty-state.js";
import { splitDays } from "./portfolio-model.js";       // item 28: the histories' splits
import { dividendDays } from "./dividends-model.js";    // item 29: and their dividends
import { MAX_WINDOW, mergeEvents, keepAnswer, laterHeld } from "./history-model.js";   // item 18 fix round 1: the chart's "max" window
import { tailPlan, splitAfterTail, joinBars } from "./bar-store-model.js";   // item 27: the history on disk, its tail
import { barStore, dailyRecord, saveDaily } from "./bar-cache.js";

export const HISTORY_MAX_AGE = 6 * 3600 * 1000;   // a session that stays open asks again after this
export const RETRY_MS = 60 * 1000;                 // a failed history is asked again after this
export const RF_MAX_AGE = 3600 * 1000;             // ^IRX is asked again when the held quote is this old
export const RF_RETRY_MS = 5 * 60 * 1000;          // at most one ^IRX request per this
export const SETTLE_MS = 400;
// item 18 fix round 1: the chart's "max" window (history-model.js MAX_WINDOW: from 1900, Yahoo has bars before 1970), so
// the chart's Max on D and this tab share one URL and one server cache
export const FULL_HISTORY = { interval: "1d", ...MAX_WINDOW };
/** Fix round 1: the benchmark's live price when nothing else keeps it current (see the header). */
export const BENCH_LIVE = { interval: "1d", range: "1d" };
/** Fix round 1: the shortest wait of the tab's own timer (a due retry that cannot run yet, e.g.
    ^IRX carried by another request in flight, is looked at again no sooner than this). */
export const MIN_WAKE_MS = 1000;
const PREF_IDS = ["benchmark", "riskFree", "riskWindow", "polling"];
const BENCH_CHOICES = ["SPY", "QQQ", "DIA", "IWM", "^GSPC", "BTC-USD"];
const IRX = "^IRX";

const K = s => String(s ?? "").trim().toUpperCase();
const fin = v => typeof v === "number" && Number.isFinite(v);
const pref = k => normPrefs(state.prefs)[k];
/** Measurement hook (tests, the checker). */
export const perfStats = { historyAsks: 0, rfAsks: 0, liveAsks: 0, wakes: 0, computes: 0, renders: 0, rebuilds: 0, catchUps: 0 };

/* ---------------- data ---------------- */
// SYM -> {bars, meta, asOf (the answer's regularMarketTime), offsetAt, at (received, ms), fetchedAt (ms:
// market.js answerAt, null for a copy the server served stale), status "ok"|"failed"|"nodata"|null
// (the last answer's: a failed refetch keeps the bars it had), inflight, tried (ms)}
const hist = new Map();
// fix round 1: SYM -> the benchmark's live price {price, time (s), at (fetched, ms), inflight, tried (ms), failed}
const live = new Map();
const rfState = { inflight: false, tried: -Infinity };
// fix round 2: the time of a feed catch-up the tab has not looked at yet (null: none), see benchLiveDueAt
let catchUpAt = null;
let started = false, shown = false, tab = null;
const pageHidden = () => typeof document !== "undefined" && !!document.hidden;

function entryStatus(e){
  if(!e) return "idle";
  if(e.bars) return "ok";
  if(e.inflight) return "pending";
  return e.status || "idle";
}
/** Ask for `sym`'s full daily history when it has none fresh enough (or a failure old enough). */
function ensureHistory(sym, channel, now = Date.now()){
  const k = K(sym);
  if(!k || pageHidden()) return;
  const e = hist.get(k);
  if(e && e.inflight) return;
  // fix round 1: an answer that was not ok waits RETRY_MS whether or not an older copy is kept (a
  // failed 6 h refetch kept its bars and was asked again at once from its own repaint, in a loop)
  if(e && e.status && e.status !== "ok" && now - e.tried < RETRY_MS) return;
  if(e && e.bars && now - e.at < HISTORY_MAX_AGE) return;
  askHistory(k, channel, now);
}
/** A full daily history's bars, meta and events into entry `e` (received at `at`, fetched at `fetchedAt`). */
function takeHistory(e, bars, meta, events, at, fetchedAt){
  e.bars = bars; e.meta = meta; e.events = events ?? null; e.status = "ok";
  e.asOf = fin(meta.regularMarketTime) ? meta.regularMarketTime : bars[bars.length - 1].ts;
  e.offsetAt = offsetFnFor(meta, fin(e.asOf) ? [e.asOf] : []);
  // item 28: the answer's splits by exchange-local day (the portfolio's prices as traded)
  e.splits = splitDays(events, ts => localDateStr(ts, offsetFnFor(meta, [ts])));
  // item 29: its dividends by exchange-local ex-date (split-adjusted amounts, as Yahoo sends them)
  e.dividends = dividendDays(events, ts => localDateStr(ts, offsetFnFor(meta, [ts])));
  e.at = at;
  e.fetchedAt = fetchedAt;
}
/* Item 27: the full daily history of a symbol is kept on disk (js/bar-cache.js: the chart's own record of SYM|1d, so a D
   chart of it, its Max and these tabs share it). The first ask of a session takes the disk copy at once (its
   `fetchedAt` is when Yahoo sent it: item 33's calendar reads that); one fetched less than HISTORY_MAX_AGE ago asks
   nothing, an older one asks only its tail (bar-store-model.js tailPlan: from one bar before the last five), joined on
   the bar of overlap; a split since the copy (or a tail that does not meet it) asks the whole history again. Every
   answer goes back to the disk. */
function askHistory(k, channel, now){
  const e = hist.get(k) || { bars: null, meta: null, asOf: null, offsetAt: null, at: 0, fetchedAt: null, status: null };
  e.inflight = true; e.tried = now;
  hist.set(k, e);
  scheduleRender();                    // "Loading…" while it comes
  (async () => {
    // final audit A10b: the record whatever it reaches (`any`): one that does not reach the start of the data (a D chart's
    // 2y) is not this history, but a full answer below keeps the days it holds where Yahoo's rows are empty (its merge
    // made the answer the record: BTC-USD's tab opened after 00:00 UTC lost 11-30 from its 1D and from the D chart's
    // record); read before every full ask (a D chart on screen keeps it more current than the history held)
    let rec = null;
    if(barStore() && (!e.bars || !e.disk)){                      // (no store: nothing awaited, asked at once as before)
      rec = await dailyRecord(k, true).catch(() => null);
      if(rec && rec.atStart && !e.bars){
        takeHistory(e, rec.bars, rec.meta || {}, rec.events, rec.fetchedAt ?? rec.dataAt ?? 0, rec.fetchedAt ?? null);
        e.disk = { forming: rec.forming };
        if(Date.now() - (rec.fetchedAt ?? 0) < HISTORY_MAX_AGE){ e.status = "ok"; return; }   // as good as an answer of this session
        scheduleRender(); tellHistory(k);
      }
    }
    // a disk copy's tail (until one answer of this session replaced it); else the whole history, as before
    const tail = e.bars && e.disk ? tailPlan(e.bars, { symbol: k, interval: "1d", span: "max" }, { nowS: Date.now() / 1000, forming: e.disk.forming }) : null;
    perfStats.historyAsks++;
    let split = false;
    if(tail){
      const a = await fetchChart({ symbol: k, interval: "1d", period1: tail.period1, period2: tail.period2 }, { channel });
      const res = a?.data?.chart?.result?.[0];
      // final audit A10 fix round 1: the days held where Yahoo's rows are empty (a coin's day that ended, empty for hours
      // after 00:00 UTC; a future's settled day under the evening's row) stay, as on the chart (history-model.js
      // keepAnswer): this history and the D chart share the SYM|1d record (saveDaily), whose merge takes these bars
      const cs = res ? keepAnswer(e.bars, parseCandles(res, "1d"), res, "1d", e.meta) : [];
      split = cs.length > 0 && splitAfterTail({ shown: e.bars, tail: cs, events: res.events, dataAtMs: e.fetchedAt ?? e.at, overlapTime: tail.overlapTime });
      const joined = cs.length && !split ? joinBars(e.bars, cs) : null;
      if(joined){
        const at = Date.now();
        takeHistory(e, joined, { ...e.meta, ...liveMeta(res.meta || {}) }, mergeEvents(res.events || null, e.events), at, answerAt(a, at));
        e.disk = null;
        noted(k, e);
        return;
      }
    }
    const a = await fetchChart({ symbol: k, ...FULL_HISTORY }, { channel });
    const res = a?.data?.chart?.result?.[0];
    // (fix round 1: the days held at Yahoo's empty rows stay here too; not across a split, where the held days are dropped.
    // Final audit A10b: held by the later of this history and the record, history-model.js laterHeld)
    const held = split ? null : laterHeld(e.bars ? e : null, rec);
    const bars = res ? keepAnswer(held ? held.bars : null, parseCandles(res, "1d"), res, "1d", held ? held.meta : null) : [];
    if(!bars.length){ e.status = "nodata"; return; }
    const at = Date.now();
    takeHistory(e, bars, res.meta || {}, res.events || null, at, answerAt(a, at));
    e.disk = null;
    noted(k, e);
  })().catch(err => {
    if(isAbortError(err)){ e.tried = -Infinity; return; }      // superseded (another symbol): not a try
    e.status = err && err.status === 404 ? "nodata" : "failed";
  }).finally(() => {
    e.inflight = false;
    scheduleRender();
    tellHistory(k);
  });
}
/** An answer kept: the session book learns the benchmark's market (kind, zone, today's periods) for its live price's
    cadence (the chart symbol's is the loader's to note, from fresher answers, unless the book knows nothing of it), and
    item 27's disk keeps it. */
function noted(k, e){
  if(k !== K(state.symbol) || !sessions.info(k)) sessions.noteMeta(k, e.meta, e.fetchedAt ?? undefined);
  if(e.fetchedAt != null) saveDaily(k, { bars: e.bars, meta: e.meta, events: e.events, fetchedAt: e.fetchedAt });
}
function tellHistory(k){
  for(const fn of [...historyListeners.values()]){ try{ fn(k); }catch(err){ /* a listener must not stop the others */ } }
}
/* ---------------- item 28: the same histories for the portfolio's equity curve ----------------
   One cache for both tabs (item 14's gotcha: a small getter rather than a second cache): the
   Portfolio tab asks a held symbol's full daily history through ensureDailyHistory (same rules:
   once per session, again after HISTORY_MAX_AGE, a failure after RETRY_MS, nothing while the page
   is hidden) and reads it with dailyHistory; onDailyHistory tells it when an answer landed. */
const historyListeners = new Map();
/** The full daily history held for `sym`: {bars, meta, splits, dividends, status, at} or null
    (none yet). Item 29: `dividends` [{day, amount}] (null until an answer with bars is in). Item 33
    fix round 1: `fetchedAt`, when Yahoo sent it (ms; null for a copy the server served stale). */
export function dailyHistory(sym){
  const e = hist.get(K(sym));
  return e ? { bars: e.bars, meta: e.meta, splits: e.splits || [], dividends: e.bars ? e.dividends || [] : null, status: entryStatus(e), last: e.status, at: e.at, inflight: !!e.inflight,
               fetchedAt: e.bars ? e.fetchedAt : null,
               tried: e.tried } : null;        // item 28 fix round 1: the try a failure's RETRY_MS counts from
}
/** Ask for `sym`'s full daily history when it is due (on request channel `channel`). */
export function ensureDailyHistory(sym, channel = "portfolio"){ ensureHistory(sym, channel); }
/** Item 27: take the full daily histories of `syms` kept on disk that are not held yet (no request; each symbol looked
    for once a session), so item 33's calendar (freshHistory, by their `fetchedAt`) and the Portfolio tab have them at
    once. Resolves when done; null (nothing awaited) when there is no cache or nothing to look for. */
const diskLooked = new Set();
export function warmDailyHistory(syms){
  if(!barStore()) return null;
  const todo = [...new Set((syms || []).map(K))].filter(k => k && !hist.has(k) && !diskLooked.has(k));
  if(!todo.length) return null;
  for(const k of todo) diskLooked.add(k);
  return Promise.all(todo.map(k => dailyRecord(k).then(rec => {
    if(!rec || hist.has(k)) return;
    const e = { bars: null, meta: null, asOf: null, offsetAt: null, at: 0, fetchedAt: null, status: null, tried: -Infinity };
    takeHistory(e, rec.bars, rec.meta || {}, rec.events, rec.fetchedAt ?? rec.dataAt ?? 0, rec.fetchedAt ?? null);
    e.disk = { forming: rec.forming };
    hist.set(k, e);
    tellHistory(k);
  }, () => {}))).then(() => { scheduleRender(); });
}
/** fn(SYM) after every history answer (or failure) of either tab. */
export function onDailyHistory(fn, id = fn){ historyListeners.set(id, fn); }

/* Fix round 1: the benchmark's live price. */
/** The session as the benchmark's regularMarketPrice sees it (fix round 2): only the regular
    session moves that price, and after it only the official close can still come. So in the
    pre-market, after hours and overnight the market counts as closed since its last regular close
    (market.js lastClose), not since the end of its post-market: after hours is the official close's
    wait (60 s while settling, then 5 min until FINAL_MS after the close), and a price fetched after
    that close is final until the next regular open. Futures, FX and crypto have no extended
    sessions (their closed state's `since` is the close). */
function priceSession(s){
  if((s.state === "pre" || s.state === "post" || s.state === "closed") && s.lastClose != null)
    return { ...s, state: "closed", since: s.lastClose };
  return s;
}
/** When the benchmark `b`'s own live price is due (ms; Infinity: not wanted). Not while its
    history has not come (that answer carries the price of its fetch), when it is the chart symbol
    (state.meta follows every tick) or the watchlist's polls carry its quote (quote-store.js
    quoteCarried). Otherwise at a watchlist member's cadence for its session (a failure: at least
    RETRY_MS), counted from the newest price held for it (the history's, the held quote's or its
    own). Outside the regular session (priceSession) it is asked while the official close may
    still come (market.js awaitingFinal), then, with a price fetched after the close in hand, not
    until the next regular open: the time returned is then the end of the session part it is in
    (plus the watchlist's open delay), when the tab's timer looks again (no request) and, once the
    regular session has opened, asks. Manual polling (fix round 2): once per catch-up (feed.js
    catchUp: Refresh now, the page seen again, a wake, back online: performanceCatchUp) that finds
    no price fetched since, and a failure again every RETRY_MS until one answer comes, as the
    feed's streams do in manual. */
function benchLiveDueAt(b, now){
  const be = b ? hist.get(b) : null;
  if(!be || !be.bars || K(state.symbol) === b || quoteCarried(b, now)) return Infinity;
  const l = live.get(b);
  if(l && l.inflight) return Infinity;
  const fetched = Math.max(l?.at ?? -Infinity, heldQuote(b)?.at ?? -Infinity, be.fetchedAt ?? -Infinity);
  const tried = l?.tried ?? -Infinity;
  const s0 = sessions.session(b, now), s = priceSession(s0), delay = sessions.delayMs(b);
  const mode = pref("polling"), manual = mode === "manual";
  if(s.state === "closed" && closedCurrent(fetched, s, delay) && !awaitingFinal(s, now, delay))
    return !manual && s0.until != null && s0.until > now ? s0.until + OPEN_DELAY_MS.watch : Infinity;
  const period = pollPeriod(watchCadence(s, { now, delayMs: delay }), mode);
  if(manual || period == null || !Number.isFinite(period)){
    if(catchUpAt != null && catchUpAt > fetched) return catchUpAt;
    return l?.failed ? tried + RETRY_MS : Infinity;
  }
  return Math.max(fetched, tried) + (l?.failed ? Math.max(period, RETRY_MS) : period);
}
function askBenchLive(b, now){
  const l = live.get(b) || { price: null, time: null, at: null, tried: -Infinity, failed: false };
  l.inflight = true; l.tried = now;
  live.set(b, l);
  perfStats.liveAsks++;
  fetchChart({ symbol: b, ...BENCH_LIVE }, { channel: "metricsbl" }).then(a => {
    const got = Date.now(), at = answerAt(a, got), m = a?.data?.chart?.result?.[0]?.meta;
    // a copy the server served stale tells nothing about now: as a failure (asked again later)
    if(at == null || !m || !fin(m.regularMarketPrice) || !fin(m.regularMarketTime)){ l.failed = true; return; }
    sessions.noteMeta(b, m, at);
    if(!(l.time > m.regularMarketTime)){ l.price = m.regularMarketPrice; l.time = m.regularMarketTime; }
    l.at = at; l.failed = false;
  }).catch(err => {
    if(isAbortError(err)){ l.tried = -Infinity; return; }      // superseded (another benchmark): not a try
    l.failed = true;
  }).finally(() => {
    l.inflight = false;
    scheduleRender();
  });
}
/** The history's bars with the latest price known for that symbol (chart meta, held quote or,
    for the benchmark, its own live price), whichever trade is the latest. */
function liveBars(k, e){
  let price = null, time = null;
  const take = (p, t) => { if(fin(p) && fin(t) && (time == null || t > time)){ price = p; time = t; } };
  const m = state.meta;
  if(m && K(m.symbol) === k) take(m.regularMarketPrice, m.regularMarketTime);
  const q = heldQuote(k)?.q;
  if(q) take(q.regularMarketPrice, q.regularMarketTime);
  const l = live.get(k);
  if(l) take(l.price, l.time);
  // later than the history's own last price, and not from the future (a unit slip would add a bar)
  if(price == null || !(time > (e.asOf ?? 0)) || time > Date.now() / 1000 + 86400) return e.bars;
  // final audit A10 fix round 1: on its trade date (a future's evening price is the next trade date's, the history's
  // last bar since A10: CL=F's 1D at 23:40 New York followed the header again, not the 12-01 close the history was taken at)
  return withLiveTrade(e.bars, price, time, e.meta, e.offsetAt || (() => 0));
}
/** The ^IRX quote held, when it is a usable rate. */
function heldRf(){
  const h = heldQuote(IRX), p = h?.q?.regularMarketPrice;
  return fin(p) && p > 0 && p < 50 ? h : null;
}
/** The risk-free rate in use now: {rate, source}. Asks for ^IRX when it is wanted and due. */
function riskFree(now = Date.now()){
  const mode = pref("riskFree");
  if(mode === "fixed") return { rate: FALLBACK_RF, source: "fixed" };
  if(mode === "zero") return { rate: 0, source: "zero" };
  const h = heldRf();
  if(!h || now - h.at > RF_MAX_AGE) askRiskFree(now);
  return h ? { rate: h.q.regularMarketPrice / 100, source: "irx" } : { rate: FALLBACK_RF, source: "irx-fallback" };
}
function askRiskFree(now){
  if(rfState.inflight || quotePending(IRX) || now - rfState.tried < RF_RETRY_MS) return;
  if(pageHidden()) return;
  rfState.inflight = true; rfState.tried = now;
  perfStats.rfAsks++;
  const settled = markPending([IRX]);
  fetchQuote([IRX], { channel: "metricsrf" }).finally(settled).then(a => {
    const at = Date.now();
    storeQuotes(a?.data?.quoteResponse?.result || [], at, answerAt(a, at));
  }).catch(() => { /* no crumb (503) or Yahoo down: 4% until the next try */ }).finally(() => {
    rfState.inflight = false;
    scheduleRender();
  });
}

/** returnsWithDividends, looked at once per history (its bars array is kept until a refetch). */
const divCache = new WeakMap();
function withDividends(bars, kind){
  if(!Array.isArray(bars)) return returnsWithDividends(bars, kind);
  const key = `${kind}`;
  let c = divCache.get(bars);
  if(!c){ c = {}; divCache.set(bars, c); }
  if(!(key in c)) c[key] = returnsWithDividends(bars, kind);
  return c[key];
}

/* ---------------- what is shown ---------------- */
let ensureSym = null, settleTimer = null, renderTimer = null;
let lastSig = null, lastMetrics = null;
/** The figures for the symbol on the button now (also the checker's hook). */
function source(now = Date.now()){
  const sym = K(state.symbol), bench = pref("benchmark"), window = pref("riskWindow");
  const rf = riskFree(now);
  const e = hist.get(sym), be = hist.get(bench);
  // nothing asked yet for the symbol on screen: it will be (after the settle), so "Loading…"
  const status = e ? entryStatus(e) : "pending", benchStatus = be ? entryStatus(be) : "pending";
  const bars = e && e.bars ? liveBars(sym, e) : null;
  const bbars = be && be.bars ? liveBars(bench, be) : null;
  const kind = instrumentKind(e?.meta || (state.meta && K(state.meta.symbol) === sym ? state.meta : null), heldQuote(sym)?.q, sym);
  const perYear = kind === "crypto" ? PERIODS_PER_YEAR.crypto : PERIODS_PER_YEAR.trading;
  const tail = b => b && b.length ? `${b.length}:${b[b.length - 1].time}:${b[b.length - 1].close}:${b[0].time}` : "-";
  const sig = [sym, bench, window, rf.rate, rf.source, status, benchStatus, tail(bars), tail(bbars), perYear].join("|");
  if(sig !== lastSig){
    lastSig = sig;
    lastMetrics = bars ? computeMetrics({ bars, bench: bbars, rf: rf.rate, window, perYear }) : null;
    perfStats.computes++;
  }
  // fix round 1: "Total return, dividends reinvested" only where the data has dividends (or can)
  const bkind = instrumentKind(be?.meta || null, heldQuote(bench)?.q, bench);
  return { sym, bench, window, rf, status, benchStatus, metrics: lastMetrics, kind,
           dividends: withDividends(e?.bars, kind), benchDividends: withDividends(be?.bars, bkind),
           name: e?.meta?.longName || e?.meta?.shortName || "" };
}
/** Start what the symbol on screen still needs: its history after the settle, the benchmark's now. */
function ensure(){
  if(!started || !shown) return;
  const sym = K(state.symbol);
  if(sym !== ensureSym){
    ensureSym = sym;
    if(settleTimer) clearTimeout(settleTimer);
    settleTimer = setTimeout(() => { settleTimer = null; if(K(state.symbol) === sym && shown) ensure(); }, SETTLE_MS);
    return;
  }
  if(settleTimer || isFred(sym)) return;             // item 25: a FRED series is not a price: nothing is asked
  ensureHistory(sym, "metrics");
  const b = pref("benchmark");
  if(pageHidden()) return;
  if(b !== sym){
    ensureHistory(b, "metricsb");
    const now = Date.now();
    if(benchLiveDueAt(b, now) <= now) askBenchLive(b, now);
  }
  // fix round 2: a catch-up is answered by this look: asked, or nothing to ask (its price final or
  // fetched since, in flight, kept current by the chart or the watchlist, its history coming)
  catchUpAt = null;
}
function scheduleRender(){
  if(!started || !shown || renderTimer) return;
  renderTimer = setTimeout(() => { renderTimer = null; renderPerformance(); }, 0);
}
/* Fix round 1: the tab's own timer. A retry used to run only from a later repaint, and a closed
   market has none (no chart ticks), so "tries again in a minute" never came. While the tab is
   shown and the page is seen, one timer is armed for the earliest of: a failed history's retry
   (the chart symbol's, the benchmark's), ^IRX's while no usable rate is held, the benchmark's live
   price. It repaints, and the repaint asks for what is due. Never a loop: every request it starts
   records its try first (the wait counts from it), and a due item that cannot start yet (in
   flight, the settle, another request carrying ^IRX) is looked at again after MIN_WAKE_MS at the
   soonest; a hidden page arms nothing (visibilitychange repaints it when it is seen again). */
let wakeTimer = null, wakeAt = Infinity;
function clearWake(){ if(wakeTimer){ clearTimeout(wakeTimer); wakeTimer = null; } wakeAt = Infinity; }
function nextWake(now){
  const sym = K(state.symbol), b = pref("benchmark");
  const failedAt = k => { const e = hist.get(k); return e && !e.inflight && e.status === "failed" ? e.tried + RETRY_MS : Infinity; };
  if(isFred(sym)) return Infinity;
  let t = settleTimer ? Infinity : failedAt(sym);
  if(b !== sym) t = Math.min(t, failedAt(b), benchLiveDueAt(b, now));
  if(pref("riskFree") === "irx" && !rfState.inflight && !heldRf()) t = Math.min(t, rfState.tried + RF_RETRY_MS);
  // an item due since forever (never tried, or its try forgotten after an abort) is due now
  return t === Infinity ? t : Math.max(t, now);
}
function armWake(now){
  if(!started || !shown || pageHidden()){ clearWake(); return; }
  const t = nextWake(now);
  if(t === wakeAt && wakeTimer) return;
  clearWake();
  if(!Number.isFinite(t)) return;
  wakeAt = t;
  wakeTimer = setTimeout(() => { wakeTimer = null; wakeAt = Infinity; perfStats.wakes++; renderPerformance(); }, Math.max(MIN_WAKE_MS, t - now));
}
/** The loader's quote repaint (a load, a cached paint, a revalidation, a live tick, a symbol
    change): the tab follows while it is shown; nothing at all while it is not. */
export function performanceTick(){ if(started && shown) scheduleRender(); }
/** Fix round 2: feed.js catchUp (Refresh now, the page seen again, a wake, back online, Retry):
    the chart and the watchlist are asked now, and so is the benchmark's own live price in Manual
    polling (where nothing else asks for it), when no price of it was fetched since and its market
    can still move it (benchLiveDueAt). Looked at by the tab's next paint while it is shown. */
export function performanceCatchUp(){
  catchUpAt = Date.now();
  perfStats.catchUps++;
  performanceTick();
}
/** Paint the tab now (while it is shown). */
export function renderPerformance(){
  if(!started || !shown || !dom) return;
  ensure();
  // item 25: a FRED series has no returns: the tab says so in place of its tables
  const fred = isFred(state.symbol), back = !fred && !dom.fred.hidden;
  if(dom.fred.hidden === fred) dom.fred.hidden = !fred;
  for(const x of dom.body) if(x.hidden !== fred && x !== dom.note) x.hidden = fred;
  if(fred){
    if(!dom.note.hidden) dom.note.hidden = true;
    mountEmptyState(dom.fred, "perfFred", { vars: { sym: K(state.symbol) } });
  } else {
    clearEmptyState(dom.fred);
    const src = source();
    paint(perfModel(src), src);
    if(back) ddChart?.fit();                           // it was out of sight, without a width
  }
  armWake(Date.now());
}
/** Item 47's settings keys changed (here, in the dialog or in another tab: toolbar.js applyPrefs). */
export function performancePrefsChanged(changed){
  if(!started || !changed || !changed.some(k => PREF_IDS.includes(k))) return;
  syncControls();
  scheduleRender();                    // a new benchmark is asked for at once (ensure: no settle for it)
}
/** The theme or up/down scheme changed: the drawdown chart takes the new tokens in place. */
export function applyPerformanceTheme(){ ddChart?.applyTheme(); }

/* ---------------- the DOM ---------------- */
let dom = null, ddChart = null;
const setText = (el, t) => { if(el && el.textContent !== t) el.textContent = t; };
const setCls = (el, c) => { if(el && el.className !== c) el.className = c; };
const setAttr = (el, k, v) => { if(el && el.getAttribute(k) !== v) el.setAttribute(k, v); };
const el = (tag, cls, text) => { const e = document.createElement(tag); if(cls) e.className = cls; if(text != null) e.textContent = text; return e; };
function rowsList(host, defs){
  const dl = el("dl", "dt-rows"), refs = new Map();
  for(const d of defs){
    const row = el("div", "dt-row"), dt = el("dt", null, d.label), dd = el("dd", "num");
    row.dataset.r = d.id;
    row.append(dt, dd); dl.append(row);
    refs.set(d.id, { row, dt, dd });
  }
  host.append(dl);
  return refs;
}
function group(parent, cls, title){
  const sec = el("section", "dt-group " + cls);
  const head = el("div", "pf-gh"), h = el("h3", null, title);
  h.id = "pfH-" + cls;
  sec.setAttribute("aria-labelledby", h.id);
  head.append(h); sec.append(head); parent.append(sec);
  return { sec, head, h };
}
function mount(panel){
  panel.classList.add("dt-tab", "pf-tab");
  const head = el("div", "dt-head"); head.append(el("span", "t", "Performance"));
  const bl = el("label", "pf-bench-l"); bl.append(el("span", null, "vs"));
  const bench = el("select", "pf-bench"); bench.setAttribute("aria-label", "Benchmark");
  bench.addEventListener("change", () => {
    const v = bench.value;
    if(v === "__other"){ syncControls(); openSettings("data"); return; }
    setPref("benchmark", v);
  });
  bl.append(bench); head.append(bl);
  const scroll = el("div", "dt-scroll");
  const title = el("div", "dt-title"), name = el("b", "dt-name"), sub = el("span", "dt-sub");
  title.append(name, sub);
  const note = el("p", "dt-note"); note.setAttribute("role", "status"); note.hidden = true;
  scroll.append(title, note);

  // returns table
  const rg = group(scroll, "pf-returns", "Returns");
  const table = el("table", "pf-table"), cap = el("caption", "sr-only");
  const thead = el("thead"), hr = el("tr"), tbody = el("tbody");
  const thB = el("th", "pf-b");
  for(const [t, c] of [["Period", "pf-p"], ["Return", null], ["CAGR", "pf-cagr"], [null, "pf-b"], ["Excess", null]]){
    const th = t == null ? thB : el("th", c, t);
    th.scope = "col"; hr.append(th);
  }
  thead.append(hr);
  const rows = new Map();
  for(const p of PERIODS){
    const tr = el("tr"); tr.dataset.p = p.id;
    const th = el("th", "pf-p", p.label); th.scope = "row";
    const cells = ["ret", "cagr", "bench", "excess"].map(k => { const td = el("td", "num"); td.dataset.c = k; return td; });
    tr.append(th, ...cells); tbody.append(tr);
    rows.set(p.id, { tr, ret: cells[0], cagr: cells[1], bench: cells[2], excess: cells[3] });
  }
  table.append(cap, thead, tbody);
  rg.sec.append(table);

  // risk, with the window choice
  const kg = group(scroll, "pf-risk", "Risk");
  const wins = el("div", "pf-win"); wins.setAttribute("role", "group"); wins.setAttribute("aria-label", "Risk window");
  const winBtns = new Map();
  for(const w of RISK_WINDOWS){
    const b = el("button", "pf-wbtn", w.label); b.type = "button"; b.dataset.w = w.id;
    b.setAttribute("aria-pressed", "false");
    b.setAttribute("aria-label", `Risk window ${w.label}`);
    b.addEventListener("click", () => setPref("riskWindow", w.id));
    wins.append(b); winBtns.set(w.id, b);
  }
  kg.head.append(wins);
  const riskRows = rowsList(kg.sec, perfModel({}).risk);
  const rfLine = el("p", "pf-rf");
  kg.sec.append(rfLine);

  const vg = group(scroll, "pf-vs", "Versus");
  const vsRows = rowsList(vg.sec, perfModel({}).vs.rows);
  const tg = group(scroll, "pf-trend", "Trend");
  const trendRows = rowsList(tg.sec, perfModel({}).trend);
  const dg = group(scroll, "pf-dd", "Drawdown");
  const ddHost = el("div", "pf-ddchart"); ddHost.setAttribute("role", "img"); ddHost.hidden = true;
  const ddEmpty = el("p", "pf-rf pf-ddna");
  dg.sec.append(ddHost, ddEmpty);

  const fred = el("div", "pf-fred"); fred.hidden = true;              // item 25
  const body = [...scroll.children];
  scroll.append(fred);
  panel.append(head, scroll);
  dom = { panel, bench, scroll, fred, body, name, sub, note, cap, thB, rows, winBtns, riskRows, rfLine, kh: kg.h, vh: vg.h, vsRows,
          th: tg.h, trendRows, dh: dg.h, ddHost, ddEmpty, benchOpts: "" };
  perfStats.rebuilds++;
  syncControls();
}
/** The benchmark list and the window buttons follow the saved choices. */
function syncControls(){
  if(!dom) return;
  const b = pref("benchmark"), w = pref("riskWindow");
  const list = BENCH_CHOICES.includes(b) ? BENCH_CHOICES : [b, ...BENCH_CHOICES];
  const sig = list.join(",");
  if(dom.benchOpts !== sig){
    dom.benchOpts = sig;
    dom.bench.textContent = "";
    for(const s of list){ const o = el("option", null, s); o.value = s; dom.bench.append(o); }
    const o = el("option", null, "Other…"); o.value = "__other"; dom.bench.append(o);
  }
  if(dom.bench.value !== b) dom.bench.value = b;
  for(const [id, btn] of dom.winBtns) setAttr(btn, "aria-pressed", id === w ? "true" : "false");
}
function paintRows(refs, rows){
  for(const r of rows){
    const ref = refs.get(r.id); if(!ref) continue;
    setText(ref.dt, r.label);
    setText(ref.dd, r.value);
    setCls(ref.dd, "num" + (r.cls ? " " + r.cls : ""));
    setTip(ref.row, r.tip || "");
  }
}
function paint(model, src){
  perfStats.renders++;
  const d = dom;
  setText(d.name, model.sym ? (src.name ? `${model.sym} · ${src.name}` : model.sym) : "");
  setText(d.sub, model.sub);
  const note = model.notes.join(" ");
  if(d.note.hidden !== !note) d.note.hidden = !note;
  setText(d.note, note);
  setText(d.cap, model.returns.caption);
  setText(d.thB, model.returns.benchLabel);
  setTip(d.thB, model.returns.benchTip);
  for(const r of model.returns.rows){
    const ref = d.rows.get(r.id);
    for(const k of ["ret", "cagr", "bench", "excess"]){
      setText(ref[k], r[k].text);
      setCls(ref[k], "num" + (r[k].cls ? " " + r[k].cls : ""));
    }
    setTip(ref.tr, r.tip);
  }
  setText(d.kh, model.riskTitle);
  paintRows(d.riskRows, model.risk);
  setText(d.rfLine, model.status === "ok" ? model.rf : "");
  setText(d.vh, model.vs.title);
  paintRows(d.vsRows, model.vs.rows);
  setText(d.th, model.trendTitle);
  paintRows(d.trendRows, model.trend);
  setText(d.dh, model.drawdown.title);
  paintDrawdown(model, src);
}
let ddKey = null;
function paintDrawdown(model, src){
  const pts = model.drawdown.points;
  const dd = src.metrics?.risk?.maxDrawdown;
  setAttr(dom.ddHost, "aria-label", pts.length
    ? `Drawdown chart, ${model.windowLabel}: deepest ${pctText(dd ? dd.depth : null, { digits: 1 })}${dd && dd.trough ? " on " + dayText(dd.trough) : ""}`
    : `Drawdown chart, ${model.windowLabel}: no data`);
  setText(dom.ddEmpty, model.drawdown.empty);
  const hide = !pts.length;
  const key = pts.length ? `${model.sym}|${model.window}|${pts.length}|${pts[0].time}|${pts[pts.length - 1].time}|${pts[pts.length - 1].value}` : "";
  if(key === ddKey) return;
  ddKey = key;
  if(dom.ddHost.hidden !== hide) dom.ddHost.hidden = hide;
  if(hide) return;                         // the chart keeps its last points, unseen, until there are new ones
  if(!ddChart) ddChart = createDrawdownChart(dom.ddHost);
  ddChart.setData(pts);
}

/* ---------------- wiring ---------------- */
const PERF_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 3v18h18"/><path d="M7 15l4-4 3 3 6-7"/><path d="M16 7h4v4"/></svg>';
/** Register the Performance tab and its Settings > Data rows (main.js boot, before initSidebar). */
export function initPerformance(){
  if(started) return;
  started = true;
  tab = registerSidebarTab({
    id: "performance", label: "Performance", icon: PERF_ICON, order: 20,
    mount,
    onShow(){ shown = true; ensureSym = null; renderPerformance(); ddChart?.fit(); },
    onHide(){ shown = false; if(settleTimer){ clearTimeout(settleTimer); settleTimer = null; } ensureSym = null; clearWake(); },
  });
  // fix round 1: a page seen again repaints, so what came due while it was hidden is asked (a closed
  // market has no tick to do it; a settle that ended while hidden asked for nothing). Fix round 2:
  // a page hidden drops the timer (it may be armed for the next session's open, hours away)
  if(typeof document !== "undefined" && typeof document.addEventListener === "function")
    document.addEventListener("visibilitychange", () => { if(!pageHidden()) performanceTick(); else clearWake(); });
  // item 47's Settings > Data (the deferred piece: orders 50 and 60)
  registerSetting({ section: "data", id: "benchmark", order: 50, label: "Benchmark", kind: "text", placeholder: "SPY",
    hint: "What the Performance and Portfolio tabs compare with (beta, correlation, capture, excess returns; the portfolio's value over time): a Yahoo symbol such as SPY, QQQ, ^GSPC or BTC-USD",
    validate: v => BENCH_RE.test(v) ? "" : "Not a symbol: letters, digits and ^ . = & - only, at most 20",
    get: () => pref("benchmark"), set: v => setPref("benchmark", v), defaultValue: PREF_DEFAULTS.benchmark });
  registerSetting({ section: "data", id: "riskFree", order: 60, label: "Risk-free rate", kind: "choice", options: RISK_FREE,
    hint: () => RISK_FREE.find(o => o.id === pref("riskFree"))?.hint || "The Performance tab's Sharpe and Sortino ratios use it",
    get: () => pref("riskFree"), set: v => setPref("riskFree", v), defaultValue: PREF_DEFAULTS.riskFree });
}
/** What the tab shows now (tests, the checker). */
export function performanceInfo(){
  const s = shown && dom ? source() : null;
  return { shown, mounted: !!dom, sym: K(state.symbol), source: s, model: s ? perfModel(s) : null,
           history: [...hist.entries()].map(([k, e]) => ({ sym: k, status: entryStatus(e), last: e.status, bars: e.bars ? e.bars.length : 0, at: e.at, tried: e.tried })),
           live: [...live.entries()].map(([k, l]) => ({ sym: k, price: l.price, time: l.time, at: l.at, tried: l.tried, failed: l.failed })),
           wakeAt: wakeTimer ? wakeAt : null, drawdownChart: !!ddChart?.chart, groups: groupsDigits() };
}
/** Tests: forget everything (a fresh page). */
export function resetPerformanceForTests(){
  hist.clear(); live.clear(); clearWake(); rfState.inflight = false; rfState.tried = -Infinity; catchUpAt = null;
  started = false; shown = false; tab = null; dom = null; ddChart = null; ddKey = null;
  ensureSym = null; lastSig = null; lastMetrics = null;
  if(settleTimer){ clearTimeout(settleTimer); settleTimer = null; }
  if(renderTimer){ clearTimeout(renderTimer); renderTimer = null; }
  for(const k of Object.keys(perfStats)) perfStats[k] = 0;
}
