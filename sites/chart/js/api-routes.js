/* ---------------- request descriptions for the data source (item 8) ----------------
   Pure. Each returns {api, yahoo}: the /api/ route + query (server v2) and, for chart, spark and
   search, the /yahoo/ passthrough path used while /api is unavailable (null: no fallback).
   Symbols go through encodeURIComponent, so ^GSPC, GC=F and M&M.NS survive both forms. */
const enc = encodeURIComponent;
export const SEARCH_MAX = 64;          // the server refuses longer queries
/** How long the server keeps a /api/spark answer (server/api.py TTL_SPARK, seconds; tests/server_test.py
    checks they agree): the same call asked again sooner is answered from that copy, no newer. */
export const SPARK_CACHE_S = 60;

/** view = {symbol, interval, range} or {symbol, interval, period1, period2}, optional prepost. */
export function chartReq({ symbol, interval, range, period1, period2, prepost }){
  const win = range != null ? `range=${enc(range)}` : `period1=${+period1}&period2=${+period2}`;
  return {
    api: `chart?symbol=${enc(symbol)}&interval=${enc(interval)}&${win}${prepost ? "&prepost=1" : ""}`,
    yahoo: `v8/finance/chart/${enc(symbol)}?${win}&interval=${enc(interval)}&includePrePost=${prepost ? "true" : "false"}&events=div%2Csplit`,
  };
}
/** Spark closes for many symbols (the server splits them into Yahoo's 20-symbol chunks). */
export function sparkReq(symbols, range = "1d", interval = "5m"){
  const list = symbols.map(enc).join(",");
  return {
    api: `spark?symbols=${list}&range=${enc(range)}&interval=${enc(interval)}`,
    yahoo: `v8/finance/spark?symbols=${list}&range=${enc(range)}&interval=${enc(interval)}`,
  };
}
export function searchReq(q, count = 12){
  const text = String(q).trim().slice(0, SEARCH_MAX);
  return {
    api: `search?q=${enc(text)}&count=${count}`,
    yahoo: `v1/finance/search?q=${enc(text)}&quotesCount=${count}&newsCount=0&listsCount=0`,
  };
}
/** v7 quote needs the crumb: /api only. */
export function quoteReq(symbols){
  return { api: `quote?symbols=${symbols.map(enc).join(",")}`, yahoo: null };
}

/** Item 12: v10 quoteSummary (needs the crumb: /api only). The server answers {symbol, modules}
    with Yahoo's {raw, fmt} values flattened to raw; `modules` must be in its fixed set
    (server/api.py SUMMARY_MODULES; tests/server_test.py checks keystats-model.js's list). */
export function summaryReq(symbol, modules){
  return { api: `summary?symbol=${enc(symbol)}&modules=${modules.map(enc).join(",")}`, yahoo: null };
}
/** Item 15: fundamentals-timeseries (no crumb, but /api only: the server caches it 12 h; its own
    period1 = 0 and period2 = the end of today, so the key changes once a day). Yahoo's answer is
    passed through as it is ({timeseries: {result: [{meta: {type: [name]}, timestamp, <name>: [...]}]}}). */
export function timeseriesReq(symbol, types){
  return { api: `timeseries?symbol=${enc(symbol)}&types=${types.map(enc).join(",")}`, yahoo: null };
}
/** Item 21: headlines (v1 search with quotesCount=0; the server caches them 5 min). `query` is a
    symbol, or a coin's name (news-model.js newsQuery): the route's `symbol` parameter takes either
    (the server's symbol rule). /api only. Final audit NEWS: the default is news-model.js NEWS_COUNT
    (50; tests/news.test.js keeps the two equal). */
export function newsReq(query, count = 50){
  return { api: `news?symbol=${enc(query)}&count=${count}`, yahoo: null };
}

/** Item 22: one of Yahoo's predefined screeners (day_gainers, day_losers, most_actives; no crumb;
    the server caches it 60 s and refuses any other id). /api only. */
export function screenerReq(id, count = 25){
  return { api: `screener?id=${enc(id)}&count=${count}`, yahoo: null };
}
/** Item 23: Trading Central's outlook, key levels and valuation and Argus Research's rating
    (ws/insights; no crumb). The server keeps only instrumentInfo's technicalEvents, keyTechnicals,
    valuation and recommendation (+ companySnapshot) of Yahoo's ~140 KB and caches it 6 h; a symbol
    without insights answers 200 with those parts null. /api only. */
export function insightsReq(symbol){
  return { api: `insights?symbol=${enc(symbol)}`, yahoo: null };
}
/** Item 24: the option chain of one expiration (`date`: its midnight UTC, s; null: the nearest) with every
    expiration's date and the underlying's quote (v7 options; needs the crumb; the server keeps it 60 s). A
    symbol without options answers 200 with no dates. /api only. */
export function optionsReq(symbol, date = null){
  return { api: `options?symbol=${enc(symbol)}${date == null ? "" : `&date=${+date}`}`, yahoo: null };
}
/** The server normalizes public CSV or optional keyed API data to [{date, value | null}]
    and caches the result for six hours. An unknown id answers 404. */
export function fredReq(id){
  return { api: `fred?id=${enc(id)}`, yahoo: null };
}
/** Item 22: the trending symbols (US; no crumb; the server caches them 5 min). /api only. */
export function trendingReq(count = 20){
  return { api: `trending?count=${count}`, yahoo: null };
}

/** The quote for `sym` in a v7 quote answer (case-insensitive), or null. */
export function pickQuote(d, sym){
  const list = d?.quoteResponse?.result;
  if(!Array.isArray(list)) return null;
  const want = String(sym).toUpperCase();
  return list.find(q => q && String(q.symbol).toUpperCase() === want) || null;
}

/** Minutes the exchange feed is delayed for this quote, for the DELAYED pill (item 7):
    exchangeDataDelayedBy, except that a quote whose quoteSourceName says it is real time is not
    delayed. Seen live 2026-11-14: AAPL reports exchangeDataDelayedBy 15 with quoteSourceName
    "Nasdaq Real Time Price" (and its chart is real time), GC=F 10 with "Delayed Quote".
    null when there is no quote (unknown: no pill change). */
export function delayMinutes(q){
  if(!q || typeof q !== "object") return null;
  if(/real[\s-]*time/i.test(q.quoteSourceName || "")) return 0;
  const d = q.exchangeDataDelayedBy;
  return typeof d === "number" && Number.isFinite(d) && d > 0 ? d : 0;
}
