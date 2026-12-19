/* ---------------- instant symbol switching (item 50) ----------------
   Pure: no DOM; timers and the request are injected. Works in the browser and under Node.

   - createChartCache(): an in-memory LRU of the last 30 chart views ("symbol|interval|range", plus
     "|prepost" with extended hours) as they were last on screen: meta, parsed bars, dividend/split
     events and when that data was last known current (dataAt, ms). loader.js paints a switch from
     it at once and then revalidates over the network (stale-while-revalidate).
   - cachePaintAction(): may a cached copy be painted now? (item 8's rule: never an older copy over
     newer bars of the same view).
   - revalidateStep(): how the network answer goes on screen after a cached paint: nothing, the tail
     patched in place, or a full redraw.
   - revalidateDecision(): the whole of the loader's decision on that answer (fix round 1: item 8's
     quiet-load comparison with the screen first, then revalidateStep), so the tests cover the
     loader's real branch; leavingEntry() and loadFailStep(): its other two branches.
   - switchRequestDelay(): how long a user load's request waits for the switching to settle (fix
     round 1: rows only passed through by fast or held arrow keys cost no Yahoo request).
   - createPrefetcher(): prefetch on intent (a watchlist row the pointer rests on for 150 ms, keyboard
     focus on a row, the next row in the direction of travel), at most 2 in flight, cancelled on leave.
   - navTarget(), navAhead(): the minimal keyboard row navigation of the watchlist (item 32 extends it)
     and the row to prefetch once focus rests.

   Where a view's bars come from, in order: this memory cache (synchronous, so a seen view paints in
   the same frame as the keypress), then a disk tier (item 27: IndexedDB, plugged in through
   loader.js setDiskTier), then the network (through the server's 4 s chart cache and the source's
   in-flight de-duplicator, requests.js createDeduper). */
import { chartAsOf, staleNotOlder, chartLoadAction, chartLoadStep } from "./staleness.js";
import { sameBarFactor } from "./total-return.js";

export const CACHE_MAX = 30;               // views kept
export const CACHE_MAX_BARS = 400000;      // and at most this many bars in all (about 40 MB)
export const PREFETCH_DELAY_MS = 150;      // the pointer must rest this long on a row
export const PREFETCH_MAX = 2;             // prefetches in flight at once
export const PREFETCH_FRESH_MS = 10000;    // a cached copy younger than this is not prefetched again
export const SWITCH_SETTLE_MS = 150;       // a user load's request waits this long while switches come fast

/** The cache key of a chart view {symbol, interval, range, prepost, span}. Item 18: the range is the window in view
    and the data is the view's `span` (history-model.js loadSpan: 1Y and 6M on D both load "2y"), so the key names
    the span; a view without one (a test, an old caller) names its range as before. */
export function chartCacheKey(v){
  return `${v.symbol}|${v.interval}|${v.span ?? v.range}` + (v.prepost ? "|prepost" : "");
}

/** One cached view: what was (or would be) on screen for it. `dataAt` (ms): when that data was
    last known current (a fresh answer's fetch time, a stale copy's own age, the chart stream's data
    time when the view was left); null when unknown. The bars are not copied: the entry of the view
    on screen shares state.candles / state.meta, so live ticks keep it current. */
export function cacheEntry(view, meta, candles, events, dataAt){
  return { key: chartCacheKey(view), view: { symbol: view.symbol, interval: view.interval, range: view.range,
           prepost: !!view.prepost, ...(view.span != null ? { span: view.span } : {}) }, meta: meta || {}, candles: candles || [], events: events ?? null,
           dataAt: Number.isFinite(dataAt) ? dataAt : null };
}
/** How current a cache entry is (staleness.js chartAsOf: its last bar's ts and regularMarketTime). */
export const entryAsOf = e => chartAsOf(e.meta, e.candles);

/** The LRU. opts = {max, maxBars}. put() never replaces an entry by an OLDER copy of the same view
    (staleNotOlder on the last bar's ts and the quote time); an equal copy replaces it but keeps the
    later dataAt. The least recently used views go first when there are more than `max` views or
    more than `maxBars` bars in all (the newest entry always stays). */
export function createChartCache({ max = CACHE_MAX, maxBars = CACHE_MAX_BARS } = {}){
  const map = new Map();                   // key -> entry; Map order = least recently used first
  const barsOf = e => (e.candles && e.candles.length) || 0;
  function evict(){
    let total = 0;
    for(const e of map.values()) total += barsOf(e);       // recounted: a shown entry's bars grow with live ticks
    for(const [k, e] of map){
      if(map.size <= 1 || (map.size <= max && total <= maxBars)) break;
      map.delete(k); total -= barsOf(e);
    }
  }
  return {
    /** The entry for `key` (marked most recently used), or null. */
    get(key){ const e = map.get(key); if(!e) return null; map.delete(key); map.set(key, e); return e; },
    /** The entry for `key` without touching the order, or null. */
    peek: key => map.get(key) || null,
    /** Store `entry` (most recently used). false when an older copy was refused. */
    put(entry){
      if(!entry || !entry.key) return false;
      const old = map.get(entry.key);
      if(old && old !== entry){
        const a = entryAsOf(old), b = entryAsOf(entry);
        if(!staleNotOlder(a, b)) return false;              // never an older copy over newer bars
        if(staleNotOlder(b, a) && old.dataAt != null && !(entry.dataAt >= old.dataAt)) entry = { ...entry, dataAt: old.dataAt };
      }
      map.delete(entry.key);
      map.set(entry.key, entry);
      evict();
      return true;
    },
    delete: key => map.delete(key),
    clear(){ map.clear(); },
    keys: () => [...map.keys()],
    get size(){ return map.size; },
    bars(){ let n = 0; for(const e of map.values()) n += barsOf(e); return n; },
  };
}

/** May `entry` be painted for `view` now? `shown` = {view, asOf} of the bars on screen, or null (as
    chartLoadAction takes it). "paint" unless there is no entry, it has no bars, it is another view,
    or it is an OLDER copy of the very view on screen (item 8: treated like a stale copy; an equal
    one may be painted, e.g. the range button of the view already shown). Otherwise "none". */
export function cachePaintAction(view, shown, entry){
  if(!entry || !entry.candles || !entry.candles.length) return "none";
  if(chartCacheKey(entry.view) !== chartCacheKey(view)) return "none";
  return chartLoadAction(view, shown, "stale", entryAsOf(entry)) === "older" ? "none" : "paint";
}

/** Same bar: time, OHLCV and ts all equal, and (item 17) the same dividend factor. A new dividend
    changes the factors of every older bar, so such an answer is never patched in as a "tail". The
    factors are compared within float noise (total-return.js sameBarFactor): Yahoo's adjclose of an
    unchanged bar differs by up to ~4e-7 between two requests, which must not turn every revisit of
    a dividend payer into a full redraw (fix round 1). */
export const sameBar = (a, b) => !!a && !!b && a.time === b.time && a.open === b.open && a.high === b.high
  && a.low === b.low && a.close === b.close && (a.volume || 0) === (b.volume || 0) && a.ts === b.ts
  && sameBarFactor(a, b);

/** After a cached paint, how the revalidated answer's bars `fresh` go over the bars on screen
    `shown` (both ascending). `sameEvents`: the answer's dividends/splits equal those on screen.
      {kind: "same"}        identical bars: only the meta moves (the quote time, the price);
      {kind: "tail", from}  every shown bar but the last is unchanged and the last keeps its time:
                            fresh.slice(from) goes in through mergeLive and the chart's incremental
                            update (no rebuild); `from` is the last shown index when that bar changed,
                            else the first appended one;
      {kind: "full"}        anything else (the range's window moved on, an older bar changed, e.g. a
                            split, fewer bars, other events, another time kind): redraw the view. */
export function revalidateStep(shown, fresh, sameEvents = true){
  if(!shown || !shown.length || !fresh || !fresh.length || !sameEvents) return { kind: "full" };
  const n = shown.length;
  if(fresh.length < n) return { kind: "full" };
  for(let i = 0; i < n - 1; i++) if(!sameBar(shown[i], fresh[i])) return { kind: "full" };
  if(fresh[n - 1].time !== shown[n - 1].time) return { kind: "full" };
  const lastSame = sameBar(shown[n - 1], fresh[n - 1]);
  if(lastSame && fresh.length === n) return { kind: "same" };
  return { kind: "tail", from: lastSame ? n : n - 1 };
}

/** Fix round 1: everything loader.js revalidate() decides about the network answer for a view
    painted from a cached copy, in one pure call.
      view       the request {symbol, interval, range, prepost};
      shown      {view, asOf: chartAsOf(state.meta, state.candles)} of the screen (the painted copy);
      cache      the answer's X-CD-Cache (hit | miss | stale | null);
      incoming   chartAsOf of the answer's meta and parsed bars;
      shownBars, freshBars   the bars on screen and the answer's parsed bars;
      sameEvents the answer's dividends/splits equal those on screen.
    {kind: "keep"} leaves the cached paint exactly as it is: the answer has no bars, or it is a
    stale copy older than or equal to the screen. That is item 8's rule for a quiet catch-up of
    the view on screen (chartLoadAction, then chartLoadStep with quiet = true): a revalidation is
    one, so an older copy never becomes "screen" or "apply" and never goes over the painted bars.
    Otherwise revalidateStep's {kind: "same" | "tail", from | "full"}. */
export function revalidateDecision(view, shown, cache, incoming, shownBars, freshBars, sameEvents = true){
  if(!freshBars || !freshBars.length) return { kind: "keep" };
  if(chartLoadStep(true, chartLoadAction(view, shown, cache, incoming)) === "keep") return { kind: "keep" };
  return revalidateStep(shownBars, freshBars, sameEvents);
}

/** Fix round 1: the cache entry for the view on screen as a load leaves it, or null. Only when
    that view's own load finished (`loadedSeq === loadSeq`) and it has bars: while a newer load is
    out or after one failed, the bars on screen are still the previous view's, which went into the
    cache when that load began, and the chart stream's data time (`dataAt`) may no longer be theirs.
    s = {view, meta, candles, events, loadedSeq, loadSeq, dataAt}. */
export function leavingEntry(s){
  if(!s || !s.view || s.loadedSeq !== s.loadSeq || !s.candles || !s.candles.length) return null;
  return cacheEntry(s.view, s.meta, s.candles, s.events, s.dataAt);
}

/** Fix round 1: what loadChart does when its load threw. "silent": the load was superseded
    (`current` false) or aborted, it was a quiet catch-up (the chart stays as it was), or a cached
    copy of this view is on screen (`cachedPaint`: its revalidation failed; the bars stay, and the
    pill and banner report a feed outage). Otherwise "error": the error box. */
export function loadFailStep({ current, aborted, quiet, cachedPaint }){
  return !current || aborted || quiet || cachedPaint ? "silent" : "error";
}

/** Fix round 1: how long (ms) a user load's chart request waits before it is sent. A press or a
    held arrow key passes rows faster than it would want any of them; the client aborts all but
    the last request, but the server still fetches each one from Yahoo. So:
      joins    a prefetch of this very URL is in flight: 0, the request joins it (no new fetch);
      painted  a cached copy is on screen: SWITCH_SETTLE_MS, always (its bars are there already;
               the revalidation only waits for focus to rest on the row);
      repeat   the key is auto-repeating: SWITCH_SETTLE_MS;
      sincePrev  ms since the previous user load began: under SWITCH_SETTLE_MS (switches coming
               fast) SWITCH_SETTLE_MS, else 0, so a single press or click on an unseen row is sent
               at once.
    A newer load drops the waiting one (loader.js), so only the row the switching stops on sends. */
export function switchRequestDelay({ joins = false, painted = false, repeat = false, sincePrev = Infinity } = {}){
  if(joins) return 0;
  if(painted || repeat) return SWITCH_SETTLE_MS;
  return sincePrev >= 0 && sincePrev < SWITCH_SETTLE_MS ? SWITCH_SETTLE_MS : 0;
}

/** Fix round 1: the one user load whose request waits to settle (loader.js). wait(ms) drops any
    earlier wait, then resolves true after `ms`, or false as soon as drop() comes first (a newer
    load began); waiting() is true in between (the chart stream then counts as busy).
    deps = {setTimer, clearTimer}. */
export function createSettler({ setTimer = (f, ms) => setTimeout(f, ms), clearTimer = id => clearTimeout(id) } = {}){
  let cur = null;                          // {done, timer} of the waiting load
  function drop(){
    const c = cur;
    if(!c) return;
    cur = null; clearTimer(c.timer); c.done(false);
  }
  return {
    wait(ms){
      drop();
      return new Promise(resolve => {
        const c = cur = { done: resolve, timer: null };
        c.timer = setTimer(() => { if(cur === c) cur = null; resolve(true); }, ms);
      });
    },
    drop,
    waiting: () => cur != null,
  };
}

/** Prefetch on intent. Each *slot* wants at most one view at a time ("pointer": the watchlist row
    the pointer rests on; "keys": the row keyboard focus is on, or the next row in the direction of
    travel). want(slot, key, payload, delay) drops the slot's previous want (its timer is cleared,
    its request aborted) unless it is the same key; it fires after `delay` ms (default 150; 0 = at
    once). When it fires: skip(payload) true (the view on screen, a fresh cached copy, a hidden tab)
    → nothing; else, with `max` requests already in flight, the oldest one is aborted to make room,
    and run(payload, signal) makes the request and handles its answer. Its errors and aborts are
    swallowed: a prefetch is never a feed failure. drop(slot): the pointer left the row, focus left
    the list. deps = {run, skip, max, delay, setTimer, clearTimer}. */
export function createPrefetcher(deps){
  const { run, skip = () => false, max = PREFETCH_MAX, delay = PREFETCH_DELAY_MS,
          setTimer = (f, ms) => setTimeout(f, ms), clearTimer = id => clearTimeout(id) } = deps;
  const slots = new Map();                 // slot -> {key, payload, timer, ctrl, n}
  let started = 0;
  const flying = () => [...slots.entries()].filter(([, w]) => w.ctrl).sort((a, b) => a[1].n - b[1].n);
  function drop(slot){
    const w = slots.get(slot); if(!w) return;
    slots.delete(slot);
    if(w.timer != null){ clearTimer(w.timer); w.timer = null; }
    if(w.ctrl) w.ctrl.abort();
  }
  function fire(slot, w){
    w.timer = null;
    if(slots.get(slot) !== w) return;
    let no = true;
    try{ no = !!skip(w.payload); }catch(e){ no = true; }
    if(no){ slots.delete(slot); return; }
    const others = flying();
    while(others.length >= max) drop(others.shift()[0]);
    w.ctrl = new AbortController(); w.n = ++started;
    Promise.resolve().then(() => run(w.payload, w.ctrl.signal)).catch(() => {})
      .then(() => { if(slots.get(slot) === w) slots.delete(slot); });
  }
  return {
    want(slot, key, payload, ms = delay){
      const cur = slots.get(slot);
      if(cur && cur.key === key) return;
      drop(slot);
      const w = { key, payload, timer: null, ctrl: null, n: 0 };
      slots.set(slot, w);
      if(ms > 0) w.timer = setTimer(() => fire(slot, w), ms);
      else fire(slot, w);
    },
    drop,
    /** Requests in flight / wants still waiting for their delay. */
    inFlight: () => flying().length,
    pending: () => [...slots.values()].filter(w => w.timer != null).length,
    /** The key a slot wants (waiting or in flight), or null. */
    wanted: slot => slots.get(slot)?.key ?? null,
    /** True while a request for `key` is in flight in any slot (a load of it would join it). */
    inFlightFor: key => flying().some(([, w]) => w.key === key),
  };
}

/** Watchlist keyboard navigation: the row index `key` moves to from row `i` of `n`, or null when the
    key does nothing there. ArrowDown / ArrowUp: the next / previous row (no wrap-around); Home /
    End: the first / last row. Item 32 adds Delete, Space, Alt+arrows on top. */
export function navTarget(i, n, key){
  if(!(n > 0) || i < 0 || i >= n) return null;
  let j;
  switch(key){
    case "ArrowDown": j = i + 1; break;
    case "ArrowUp":   j = i - 1; break;
    case "Home":      j = 0; break;
    case "End":       j = n - 1; break;
    default: return null;
  }
  return j < 0 || j >= n || j === i ? null : j;
}

/** Fix round 1: the row to prefetch once keyboard focus rests on row `j` of `n`, having come from
    row `i` (i === j: focus came by Tab, with no direction; down is assumed). The next row in the
    direction of travel when there is one; at the first or last row, the only neighbour there is
    (after Home: the second row; after End: the one before last), unless that is the row just left
    (`i`: it went into the memory cache as it was left). null when there is none. */
export function navAhead(i, j, n){
  if(!(n > 1) || !(j >= 0 && j < n)) return null;
  const dir = i > j ? -1 : 1;              // up after ArrowUp / Home, else down
  const k = j + dir >= 0 && j + dir < n ? j + dir : j - dir;
  return k === i && i !== j ? null : k;
}
