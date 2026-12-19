/* ---------------- request channels, abort and "latest wins" helpers (item 3) ----------------
   Pure: no DOM, and fetch is injected (createSource's deps.fetchImpl). Works in the browser and under Node (AbortController is global in both).

   A *channel* is one logical stream of requests (chart, live, search, watch). Starting a request
   on a channel aborts the one still in flight there, so a superseded response never arrives.
   An abort the app caused itself is not a feed failure: callers test it with isAbortError()
   and stay silent (no red pill, no error box). A timeout is a real failure and is NOT reported
   as an AbortError. */

/** An Error that isAbortError() recognises, for aborts the app caused itself. */
export function abortError(msg = "request superseded"){
  const e = new Error(msg); e.name = "AbortError"; return e;
}
/** True for an abort the app caused (fetch's DOMException "AbortError" or abortError()). */
export function isAbortError(e){ return !!e && e.name === "AbortError"; }

/** Named channels, each holding at most one AbortController. */
export function createChannels(){
  const live = new Map();       // name -> AbortController
  return {
    /** Abort the request in flight on `name` (if any) and return the signal for the new one. */
    start(name){
      live.get(name)?.abort();
      const c = new AbortController();
      live.set(name, c);
      return c.signal;
    },
    /** Abort whatever is in flight on `name` without starting anything. */
    abort(name){
      const c = live.get(name);
      if(c){ live.delete(name); c.abort(); }
    },
    /** Forget the controller once its request settled (only if it is still the current one). */
    done(name, signal){
      if(live.get(name)?.signal === signal) live.delete(name);
    },
    /** True while a request started on `name` has not settled or been aborted. */
    busy(name){ return live.has(name); },
  };
}

/** Combine an optional outer signal with a timeout. Returns {signal, cleanup, timedOut()}.
    The returned signal aborts when the outer one does or when `ms` elapses; timedOut() tells
    the two apart so the caller can report a timeout as an ordinary failure. */
export function withTimeout(outer, ms){
  const ctrl = new AbortController();
  let timedOut = false;
  const onAbort = () => ctrl.abort();
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, ms);
  if(outer){
    if(outer.aborted) ctrl.abort();
    else outer.addEventListener("abort", onAbort, { once: true });
  }
  return {
    signal: ctrl.signal,
    timedOut: () => timedOut && !(outer && outer.aborted),
    cleanup(){ clearTimeout(timer); if(outer) outer.removeEventListener("abort", onAbort); },
  };
}

/** One request channel layer over `fetchFrom(path, signal)`. request(path, {channel, poll}):
    - no channel: plain call, nothing is aborted;
    - channel: aborts the request still in flight there (a user action or view change supersedes);
    - channel + poll: a timer tick. If the channel is still busy the tick is skipped (rejects with an
      AbortError, so callers stay silent) instead of aborting the old request: a poll slower than its
      period (e.g. on the public-proxy chain) must still be allowed to finish. */
export function createRequester(fetchFrom){
  const channels = createChannels();
  return {
    async request(path, opts = {}){
      const ch = opts.channel || null;
      if(ch && opts.poll && channels.busy(ch)) throw abortError("poll skipped: previous request still in flight");
      const signal = ch ? channels.start(ch) : null;
      try{ return await fetchFrom(path, signal); }
      finally{ if(ch) channels.done(ch, signal); }
    },
    abort: name => channels.abort(name),
    busy: name => channels.busy(name),
  };
}

/* ---- the data source (item 8) ----
   The server's /api/* routes first (validated, cached server-side, crumb routes). While
   /api/health does not answer (an older server, or none yet at boot) the uncached /yahoo/
   passthrough is used for the requests that have one (chart, spark, search). The public CORS
   proxies are gone since item 7. */
export const API_PREFIX = "/api/";
export const LOCAL_PREFIX = "/yahoo/";

/** GET one JSON URL with a timeout combined with the caller's signal. Resolves
    {data, cache, age}: the server's X-CD-Cache (hit | miss | stale, null when absent) and
    X-CD-Age (seconds, null when absent). onAnswer(get) is handed a good answer's headers (get(name)
    -> text or null; item 38 fix round 1: X-CD-Clock, js/clock.js). An abort the caller caused rejects
    with abortError();
    a timeout with an ordinary "timeout after N ms" error marked `timeout: true` (item 7: the
    server may be up and waiting on a slow upstream, so the error box must not say it is down);
    an HTTP error carries `status` (item 7 tells 404 from 5xx) and the server's own JSON
    `detail`/`error` text in its message ("HTTP 400: symbol: ..."). A network failure stays the
    fetch TypeError (isNoAnswer). */
export async function getJson(fetchImpl, url, timeout, outer, onAnswer = null){
  const t = withTimeout(outer, timeout);
  try{
    const res = await fetchImpl(url, {signal: t.signal, cache:"no-store"});
    if(!res.ok){
      let detail = null, code = null, description = null;
      try{
        const j = await res.json();
        const d = j && (j.detail || (typeof j.error === "string" ? j.error : null));
        if(typeof d === "string" && d) detail = d.slice(0, 160);
        // item 45: the server's error code ("upstream_unreachable": Yahoo did not answer it) and
        // Yahoo's own words for a chart it has no data for ("No data found, symbol may be delisted")
        if(j && typeof j.error === "string") code = j.error;
        const yd = j && j.chart && j.chart.error && j.chart.error.description;
        if(typeof yd === "string" && yd) description = yd.slice(0, 200);
      }catch(e){ /* not JSON: the status says enough */ }
      const e = new Error("HTTP " + res.status + (detail ? ": " + detail : ""));
      e.status = res.status;
      if(detail) e.detail = detail;
      if(code) e.code = code;
      if(description) e.description = description;
      throw e;
    }
    const data = await res.json();
    const h = res.headers, get = name => (h && typeof h.get === "function" ? h.get(name) : null);
    onAnswer?.(get);
    const ageRaw = get("X-CD-Age");
    const age = ageRaw != null && ageRaw !== "" && Number.isFinite(+ageRaw) ? +ageRaw : null;
    const fred = get("X-CD-FRED");
    return { data, cache: get("X-CD-Cache") || null, age,
      ...(["api", "csv", "csv-fallback"].includes(fred) ? { fred } : {}) };
  }catch(e){
    if(outer?.aborted) throw abortError();                  // superseded: not a feed failure
    if(t.timedOut()){ const te = new Error(`timeout after ${timeout} ms`); te.timeout = true; throw te; }
    throw e;
  } finally { t.cleanup(); }
}

const cloneResult = r => ({ ...r, data: typeof structuredClone === "function" ? structuredClone(r.data) : JSON.parse(JSON.stringify(r.data)) });

/** De-duplicate identical in-flight GETs. get(key, signal) joins the request already out for
    `key`, or starts run(key, ownSignal). Reference-counted (item 3's rule): a caller whose own
    signal aborts leaves at once with an AbortError, and the shared request is aborted only when
    its last caller has left, so one channel's abort never cancels a request another channel (or
    item 50's prefetch) still waits on. A later get() of a key whose request was abandoned starts a
    fresh one. Every caller after the first gets its own copy of the result, so callers may mutate
    what they receive (loader.js keeps the chart meta and live ticks Object.assign into it). */
export function createDeduper(run, clone = cloneResult){
  const flights = new Map();      // key -> {key, ctrl, waiters: Set<{resolve, reject, signal, onAbort}>}
  function leave(f, w){
    if(!f.waiters.delete(w)) return;
    w.reject(abortError());
    if(!f.waiters.size){
      if(flights.get(f.key) === f) flights.delete(f.key);
      f.ctrl.abort();
    }
  }
  function settle(f, ok, value){
    if(flights.get(f.key) === f) flights.delete(f.key);
    let first = true;
    for(const w of f.waiters){
      if(w.onAbort) w.signal.removeEventListener("abort", w.onAbort);
      if(!ok) w.reject(value);
      else{ w.resolve(first ? value : clone(value)); first = false; }
    }
    f.waiters.clear();
  }
  return {
    get(key, signal){
      if(signal?.aborted) return Promise.reject(abortError());
      let f = flights.get(key);
      if(!f){
        const flight = f = { key, ctrl: new AbortController(), waiters: new Set() };
        flights.set(key, flight);
        Promise.resolve().then(() => run(key, flight.ctrl.signal))
          .then(v => settle(flight, true, v), e => settle(flight, false, e));
      }
      return new Promise((resolve, reject) => {
        const w = { resolve, reject, signal, onAbort: null };
        if(signal){ w.onAbort = () => leave(f, w); signal.addEventListener("abort", w.onAbort, { once: true }); }
        f.waiters.add(w);
      });
    },
    /** Number of distinct requests in flight. */
    size: () => flights.size,
  };
}

/** Reject with an AbortError as soon as `signal` aborts, else settle like `promise`. */
function untilAbort(promise, signal){
  if(!signal) return promise;
  if(signal.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(v => { signal.removeEventListener("abort", onAbort); resolve(v); },
                 e => { signal.removeEventListener("abort", onAbort); reject(e); });
  });
}

/** The app's data source. deps = {fetchImpl, now = Date.now, timeout = 12000,
    healthTimeout = 3000, reprobeMs = 15000, onAnswer = null (getJson's, for every answer)}.
    request(req, signal), req = {api: "chart?symbol=..." (under /api/), yahoo: "v8/finance/..." | null}
      -> {data, cache, age, source: "local server" | "local proxy"}.
    The first request waits for one shared GET /api/health; {ok: true} selects /api/* for good.
    Otherwise the /yahoo/ passthrough is used and /api/health is asked again on a request at least
    reprobeMs later (or after reset()). A request with no /yahoo/ form (quote: needs the crumb)
    fails with status 503 while /api is unavailable. Identical requests in flight are shared
    (createDeduper). */
export function createSource(deps){
  const { fetchImpl, now = () => Date.now(), timeout = 12000, healthTimeout = 3000, reprobeMs = 15000, onAnswer = null } = deps;
  let mode = null, checkedAt = -Infinity, probing = null, info = null;
  // FRED can try the optional API followed by a large CSV. Yahoo retains its fast timeout.
  const fredTimeout = deps.fredTimeout ?? deps.timeout ?? 35000;
  const dedupe = createDeduper((url, signal) => getJson(fetchImpl, url,
    url.startsWith(API_PREFIX + "fred?") ? fredTimeout : timeout, signal, onAnswer));
  const resolved = (r, fallback) => ({ ...r, source: r.fred === "api" ? "FRED API"
    : r.fred === "csv-fallback" ? "FRED CSV (API unavailable)" : r.fred === "csv" ? "FRED CSV" : fallback });
  function probe(){
    if(!probing){
      probing = getJson(fetchImpl, API_PREFIX + "health", healthTimeout, null)
        .then(r => { info = r.data; mode = !!(r.data && r.data.ok === true); }, () => { mode = false; })
        .then(() => { checkedAt = now(); probing = null; return mode; });
    }
    return probing;
  }
  function apiUp(signal){
    if(mode === true) return true;
    if(mode === false && now() - checkedAt < reprobeMs) return false;
    return untilAbort(probe(), signal);
  }
  async function viaProbe(req, signal){
    if(req.api && await apiUp(signal)) return resolved(await dedupe.get(API_PREFIX + req.api, signal), "local server");
    if(req.yahoo) return { ...(await dedupe.get(LOCAL_PREFIX + req.yahoo, signal)), source: "local proxy" };
    const e = new Error("needs ChartDesk server v2 (/api is not answering)");
    e.status = 503;
    throw e;
  }
  return {
    request(req, signal){
      if(signal?.aborted) return Promise.reject(abortError());
      // Item 50: with /api known to be up, the request joins (or starts) its de-duplicated flight
      // synchronously, inside the caller's own task. A load that follows its prefetch in one event
      // handler, which then drops that prefetch (focus moved on), must already be one of the
      // flight's callers, or the flight is abandoned and the load starts a second request.
      if(req.api && mode === true) return dedupe.get(API_PREFIX + req.api, signal).then(r => resolved(r, "local server"));
      return viaProbe(req, signal);
    },
    /** The last /api/health answer ({ok, version, edition, crumb, ...}) or null. */
    info: () => info,
    /** Item 41 part 3 (section 7.8): the /api/health answer through the SHARED probe: one in flight is joined, a known
        answer given at once; null when there is none. (welcome.js asked its own at boot, a second concurrent GET of
        /api/health beside the probe the first chart request was waiting for.) Never rejects. */
    health(){ if(info) return Promise.resolve(info); return probe().then(() => info, () => null); },
    /** true: /api in use; false: fallback; null: not asked yet. */
    mode: () => mode,
    /** Retry pressed: if in fallback, ask /api/health again on the next request. */
    reset(){ if(mode === false) checkedAt = -Infinity; },
    inFlight: () => dedupe.size(),
  };
}

/** A "latest wins" counter: next() hands out a token, isLatest(token) is true only for the
    newest one. Used for search, where a slow early response must not overwrite a newer one. */
export function createLatest(){
  let seq = 0;
  return {
    next(){ return ++seq; },
    isLatest(token){ return token === seq; },
    /** Invalidate every outstanding token (e.g. the search box was cleared or closed). */
    cancel(){ seq++; },
  };
}

/** The guard refreshLive applies after its await: the live response may be merged only when
    the chart still shows the view the request was made for AND that view's bars are loaded
    (a load in flight or a failed load leaves the previous symbol's bars in state.candles).
    Item 19: `pp` = extended hours as they apply to the view (the EXT toggle on an intraday
    interval, state.js extOn); a tick asked with other hours than the bars on screen is not merged. */
const extFor = st => !!st.prepost && !["1d", "1wk", "1mo"].includes(st.interval);
export function viewKey(st){ return { seq: st.loadSeq, sym: st.symbol, iv: st.interval, range: st.range, pp: extFor(st) }; }
export function liveMergeAllowed(st, key){
  return st.loadedSeq === st.loadSeq
    && key.seq === st.loadSeq && key.sym === st.symbol && key.iv === st.interval && key.range === st.range
    && !!key.pp === extFor(st);
}
