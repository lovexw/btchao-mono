/* ---------------- data layer: the local server's /api/* (item 8) ----------------
   Item 8: every request goes to the server's /api/* routes (validated, cached server-side, with
   the Yahoo crumb for quotes); while /api/health does not answer, chart, spark and search fall
   back to the uncached /yahoo/ passthrough (requests.js createSource). Identical requests in
   flight are shared, reference-counted so one channel's abort never cancels another's wait.
   Item 3: every caller names a channel (chart, live, search, watch, quote); a new request on a
   channel aborts the previous one, a timer poll skips while its previous request is still out,
   and an abort is silent.
   Item 7: every outcome of a channel request is recorded in `feedHealth` (js/staleness.js:
   lastOkAt per channel and stream, consecutive failures); js/feed.js renders the source pill and
   the stale banner from it. Item 8 feeds it the X-CD-Cache value of every answer, and an answer
   the server served stale (Yahoo not answering, its last good copy sent instead) is counted as a
   failure, so the pill reads STALE and the backoff applies.
   Fix round 2: every fetch* resolves the whole answer {data, cache, age, source}, not just the
   JSON, because a stale copy can be older than what is on screen: the chart and watchlist check
   it (staleness.js chartLoadAction / staleNotOlder) before using it, and record a copy they did
   put on screen with noteStaleShown so the pill's age is the age of that data. */
import { createRequester, createSource, isAbortError } from "./requests.js";
import { chartReq, sparkReq, searchReq, quoteReq, summaryReq, timeseriesReq, newsReq, screenerReq, trendingReq, insightsReq, optionsReq, fredReq } from "./api-routes.js";
import { createFeedHealth, servedStaleError } from "./staleness.js";
import { parseRatio, ratioAnswer } from "./compare-model.js";               // item 20
import { parseFred, isFred, isQuoteless } from "./userdata.js";           // item 25
import { createFredStore, fredAnswer } from "./fred-model.js";
import { noteClock } from "./clock.js";                                  // item 38 fix round 1
import { fredDisk } from "./bar-cache.js";                               // item 27
import { storeHeaders } from "./access.js";

export const isHttp = location.protocol.startsWith("http");

/** Feed health shared by the whole app (read by js/feed.js). */
export const feedHealth = createFeedHealth();
const listeners = new Set();
/** Call `fn()` whenever feed health changes (a request succeeded or failed, meta noted). */
export function onFeedChange(fn){ listeners.add(fn); return () => listeners.delete(fn); }
const changed = () => { for(const fn of listeners){ try{ fn(); }catch(e){} } };

// Only the same-origin macro route needs permission to use an optional stored key.
// The FRED key itself never travels to the browser on this route.
const source = createSource({
  fetchImpl: (url, init) => fetch(url, url.startsWith("/api/fred?")
    ? { ...init, headers: { ...storeHeaders }, redirect: "error" } : init),
  onAnswer: get => noteClock(get("X-CD-Clock")),
});
/* Item 20: a request with `parts` (a ratio view: its two legs) runs each part through the source
   (each de-duplicated and cached on the server as an ordinary chart request) under the caller's
   one signal, and `combine` makes one answer of them; a channel sees it as one request.
   Item 25: a FRED series ({fred: id}) comes from its store (fred-model.js): held six hours, so the
   Macro tab and the chart ask the server once for the same series. */
// item 27: the series' rows are kept on disk too (js/bar-cache.js), so the Macro tab paints before the network
const fredStore = createFredStore({ request: (id, signal) => source.request(fredReq(id), signal), disk: fredDisk });
const run = (req, signal) => req.fred ? fredStore.get(req.fred, signal, {allowStale:req.allowStale})
  : req.parts ? Promise.all(req.parts.map(p => run(p, signal))).then(req.combine)
  : source.request(req, signal);
const requester = createRequester(run);
/** Item 20: the request for a chart view: a ratio "A/B" is its two legs at the same interval and
    window, divided (compare-model.js ratioAnswer); item 25: "FRED:ID" the series, cut to the view
    (fredAnswer); anything else the ordinary chart route. */
function chartRequest(view){
  const f = parseFred(view?.symbol);
  if(f) return { parts: [{ fred:f.id, allowStale:true }], combine: ([a]) => fredAnswer(a, { ...view, symbol: f.symbol }) };
  const r = parseRatio(view?.symbol);
  if(!r) return chartReq(view);
  return { parts: [chartReq({ ...view, symbol: r.num }), chartReq({ ...view, symbol: r.den })],
           combine: answers => ratioAnswer(answers, { ...view, symbol: r.symbol }) };
}
/** Item 20: Yahoo has no quote, summary or statements for a ratio (item 25: nor for a FRED series):
    never asked. */
const notQuoted = s => !isQuoteless(s);
function quotelessRefused(sym){
  const e = new Error(`HTTP 404: ${sym} is a ${isFred(sym) ? "FRED series" : "ratio"}`);
  e.status = 404; e.ratio = true;
  return Promise.reject(e);
}

/** Record what the server said about a channel's response:
      noteFeedMeta("live", { cache: "hit", cacheAge: 2 })      // X-CD-Cache / X-CD-Age
      noteFeedMeta("chart", { delayMin: 10 })                 // exchange delay in minutes; 0 = real time
    The pill then shows DELAYED <n>m and the tooltip the cache status. */
export function noteFeedMeta(channel, meta){ feedHealth.note(channel, meta); changed(); }
/** Item 50: repaint the feed status now (a cached paint's revalidation request has just started,
    so the pill reads "cached → live" while it is out). */
export function feedViewChanged(){ changed(); }
/** Fix round 2: a copy the server served stale (answer.cache "stale", answer.age seconds old) was
    put on screen for `channel`. `sameView`: it replaced or was merged into that same view's data
    (it was checked to be not older), else it is a new view's data. The pill's age then counts from
    that copy's time until the next fresh answer. */
export function noteStaleShown(channel, ageS, sameView){
  feedHealth.staleCopyShown(channel, Date.now(), ageS, sameView);
  changed();
}

/** Run one request description ({api, yahoo}) on opts.channel (opts.poll: skip while busy).
    Resolves the answer {data, cache: "hit"|"miss"|"stale"|null, age: seconds|null, source}.
    Aborted or skipped calls reject with an AbortError and are not recorded. Item 13:
    `opts.unavailable(err)` true = the route is unavailable rather than the feed down (the
    watchlist's quote poll without a crumb: 503), so it is not recorded either: the caller falls
    back to another source on the same channel, whose outcome is the feed's. */
async function call(req, opts = {}){
  const ch = opts.channel;
  try{
    const r = await requester.request(req, opts);
    if(ch){
      const now = Date.now();
      if(r.cache === "stale") feedHealth.fail(ch, now, servedStaleError(r.age), isAbortError);
      else feedHealth.ok(ch, now, { source: r.source });
      noteFeedMeta(ch, { cache: r.cache, cacheAge: r.age });
    }
    return r;
  }catch(e){
    if(ch && !(opts.unavailable && opts.unavailable(e)) && feedHealth.fail(ch, Date.now(), e, isAbortError) !== "ignored") changed();
    throw e;
  }
}

/* Each resolves the answer {data, cache, age, source}; `data` is the JSON below. */
/** v8 chart JSON for view = {symbol, interval, range | period1+period2, prepost}. */
export const fetchChart = (view, opts) => call(chartRequest(view), opts);
/** Item 50: prefetch a chart view on the "prefetch" lane. It is not one of the requester's channels:
    the prefetcher (switching.js createPrefetcher) keeps up to two in flight, each with its own
    `signal`, and aborts them when the pointer or focus leaves the row. It is never recorded in
    feedHealth (a prefetch is not the feed the user sees). The source's de-duplicator shares it with
    a later real load of the same URL, reference-counted, so neither aborts the other's wait. */
export const prefetchChart = (view, signal) => run(chartRequest(view), signal);
/** v8 spark JSON (flat object keyed by symbol) for any number of symbols. */
export const fetchSpark = (symbols, range, interval, opts) => call(sparkReq(symbols, range, interval), opts);
/** v1 search JSON (quotes only). */
export const fetchSearch = (q, opts) => call(searchReq(q), opts);
/** v7 quote JSON ({quoteResponse: {result: [...]}}); needs /api (503 while unavailable or crumbless). */
export function fetchQuote(symbols, opts){
  // item 20: a ratio (item 25: a FRED series) is left out (the server would refuse the whole call); none left: no request
  const list = (symbols || []).filter(notQuoted);
  if(!list.length) return Promise.resolve({ data: { quoteResponse: { result: [], error: null } }, cache: null, age: null, source: null });
  return call(quoteReq(list), opts);
}
/** Item 12: quoteSummary JSON ({symbol, modules: {summaryDetail: {...}, ...}}, values flattened);
    needs /api (503 while unavailable or crumbless). Items 20 and 25: a ratio and a FRED series answer 404 with no
    request, here and below. */
export const fetchSummary = (symbol, modules, opts) => isQuoteless(symbol) ? quotelessRefused(symbol) : call(summaryReq(symbol, modules), opts);
/** Item 15: fundamentals-timeseries JSON (Yahoo's own shape); no crumb, but /api only. Item 20: a
    ratio answers 404 with no request. */
export const fetchTimeseries = (symbol, types, opts) => isQuoteless(symbol) ? quotelessRefused(symbol) : call(timeseriesReq(symbol, types), opts);
/** Item 21: /api/news JSON (Yahoo's v1 search answer; `news` is the list) for a symbol or a
    coin's name; no crumb, /api only. A ratio answers 404 with no request. */
export const fetchNews = (query, count, opts) => isQuoteless(query) ? quotelessRefused(query) : call(newsReq(query, count), opts);

/** Item 23: /api/insights JSON ({symbol, instrumentInfo: {technicalEvents, keyTechnicals, valuation,
    recommendation}, companySnapshot}; parts null when Yahoo has none); no crumb, /api only. A ratio
    answers 404 with no request. */
export const fetchInsights = (symbol, opts) => isQuoteless(symbol) ? quotelessRefused(symbol) : call(insightsReq(symbol), opts);

/** Item 24: /api/options JSON (Yahoo's v7 options: optionChain.result[0] = {expirationDates, quote,
    options: [{expirationDate, calls, puts}]}); needs the crumb (503 without). A ratio answers 404 with no
    request. */
export const fetchOptions = (symbol, date, opts) => isQuoteless(symbol) ? quotelessRefused(symbol) : call(optionsReq(symbol, date), opts);

/** Item 22: /api/screener JSON (Yahoo's predefined screener: finance.result[0].quotes) and
    /api/trending JSON (finance.result[0].quotes = [{symbol}]); no crumb, /api only. */
export const fetchScreener = (id, count, opts) => call(screenerReq(id, count), opts);
export const fetchTrending = (count, opts) => call(trendingReq(count), opts);

/** Item 25: a FRED series: {data: rows ({date, value | null}, ascending; shared, never to be changed), cache, age, source,
    at (ms: when FRED sent it)}. The local server handles any optional key. Fresh data is held for 6 h. */
export const fetchFred = (id, opts) => call({ fred: id }, opts);
/** Is `id` held (asked less than 6 h ago)? / What is kept of it, held or not: {rows, at, fresh} | null. */
export const fredHeld = id => fredStore.fresh(id);
export const peekFred = id => fredStore.peek(id);
/** Item 27: look for these series' rows on disk (the Macro tab, before it asks the network). */
export const warmFred = ids => fredDisk.available() ? fredStore.warm(ids) : null;   // (null: no cache in use)
/** Tests: forget the series. */
export const resetFredForTests = () => fredStore.clear();

/** The server's last /api/health answer (version, edition, crumb, ...) or null. */
export const serverInfo = () => source.info();
/** Item 41 part 3: the same answer, asked through the data source's own probe (joined while it is in flight, so the
    page never has two GETs of /api/health out at once); null when the server gave none. */
export const serverHealth = () => source.health();
/** true: /api in use; false: /yahoo/ fallback; null: not asked yet. */
export const apiMode = () => source.mode();
/** Retry pressed: look for /api again if the fallback is in use. */
export function resetSource(){ source.reset(); }
/** Item 45: does the local server answer at all? One GET /api/health (no Yahoo call behind it),
    given up after `ms`. Never recorded in feedHealth (it is not the data feed). */
export async function serverAnswers(ms = 4000){
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const t = setTimeout(() => ctrl && ctrl.abort(), ms);
  try{ const r = await fetch("/api/health", { cache: "no-store", signal: ctrl ? ctrl.signal : undefined }); return !!r.ok; }
  catch(e){ return false; }
  finally{ clearTimeout(t); }
}
/** Abort whatever is in flight on a channel (e.g. loadChart cancels a pending live refresh). */
export const abortChannel = name => requester.abort(name);
/** True while a request on the channel has not settled. */
export const channelBusy = name => requester.busy(name);
export { isAbortError };
