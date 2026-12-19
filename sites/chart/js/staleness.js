/* ---------------- feed health: staleness, backoff, pill state (item 7) ----------------
   Pure: no DOM, no timers, the clock is passed in. Works in the browser and under Node.

   Request channels (item 3: chart, live, search, watch) are grouped into *streams*, the things
   the user sees go stale: "chart" (the chart load and its live refresh feed the same bars) and
   "watch" (watchlist quotes). Search is tracked but never makes the feed look stale.

   Per channel: lastOkAt, lastFailAt, lastError, lastOutcome. Per stream: lastOkAt, lastFailAt,
   the number of consecutive failures (reset by any success on the stream), and lastOutcome /
   lastAt (the stream's latest recorded outcome of any kind and when; fix round 2).
   Outcomes: ok / failure / neutral. An abort the app caused (isAbortError) is not recorded at
   all. An HTTP 4xx other than 408/429 is neutral: the server answered, the request was just
   wrong for that symbol (an unknown symbol is not a feed outage). A timeout, a network error
   (server stopped), a 5xx, 408 or 429 is a failure.

   Item 8 inputs (noteFeedMeta in api.js): `cache` / `cacheAge` (the X-CD-Cache and X-CD-Age
   headers of the stream's last answer: hit | miss | stale, seconds) and `delayMin` (the chart
   symbol's exchange delay from /api/quote, see api-routes.js delayMinutes). An answer the server
   served stale is recorded as a failure (servedStaleError): the feed is not updating, so the pill
   reads STALE and the backoff applies.
   Fix round 2 (item 8): a stale copy is only the last good body the server holds for that URL,
   of any age, so it can be OLDER than what is on screen (the full-range copy of a view is from
   its first load; live ticks refresh only the short live-range copy). Callers check it with
   chartLoadAction / staleNotOlder before using it, and when one is shown they record its time
   (staleCopyShown), so the pill's age is the age of the data on screen (streamDataAt), not only
   of the last fresh answer. */

export const STREAM_OF = { chart: "chart", live: "chart", watch: "watch", search: "search" };
const CELL_STREAM = /^(chart|live):[\w-]+$/;
/** Streams that decide the pill and the banner. */
export const FEED_STREAMS = ["chart", "watch"];
export const BACKOFF_STEPS = [15000, 30000, 60000, 120000];   // 15 s -> 30 s -> 60 s -> 120 s cap
export const BACKOFF_CAP = 120000;
export const BANNER_AFTER = 3;                                 // consecutive failures
export const STALE_PERIODS = 3;
export const STALE_MAX_MS = 10 * 60 * 1000;

/** True when an error means "the feed did not answer" (counts towards STALE and backoff). */
export function isFeedFailure(e){
  if(!e) return false;
  const s = e.status;
  if(typeof s === "number") return s >= 500 || s === 408 || s === 429;
  return true;   // network error (TypeError: Failed to fetch), timeout, unreadable body
}

/** The failure recorded for an answer the server served stale (X-CD-Cache: stale): Yahoo did not
    answer and the server sent its last good copy, `ageS` seconds old (X-CD-Age). Status 503, so
    it counts like the 5xx it replaced. */
export function servedStaleError(ageS){
  const age = typeof ageS === "number" && Number.isFinite(ageS) ? ` (${fmtAge(ageS * 1000)} old)` : "";
  // "sent", not "showing": a copy older than the screen is not shown (fix round 2)
  const e = new Error(`Yahoo is not answering; the server sent its last good copy${age}`);
  e.status = 503;
  e.stale = true;
  return e;
}

/* ---- stale copies vs the data on screen (item 8, fix round 2) ---- */
const finite = v => (typeof v === "number" && Number.isFinite(v) ? v : null);
/** How current chart data is: the raw UTC ts of its last bar and its meta.regularMarketTime
    (each null when missing). */
export function chartAsOf(meta, candles){
  const last = candles && candles.length ? candles[candles.length - 1] : null;
  return { lastTs: finite(last?.ts), marketTime: finite(meta?.regularMarketTime) };
}
/** True when `incoming` is not older than `shown` on any marker `shown` has (both objects of
    numbers or null, e.g. chartAsOf, or {lastTs} for a watchlist row). An incoming marker that is
    missing where the screen has one cannot prove it is not older: false. Nothing on screen: true. */
export function staleNotOlder(shown, incoming){
  if(!shown) return true;
  for(const k of Object.keys(shown)){
    const a = finite(shown[k]);
    if(a == null) continue;
    const b = finite(incoming?.[k]);
    if(b == null || b < a) return false;
  }
  return true;
}
/** Same chart request: symbol, interval, range and prepost all equal (null never matches). */
export const sameChartView = (a, b) => !!a && !!b && a.symbol === b.symbol && a.interval === b.interval
  && a.range === b.range && !!a.prepost === !!b.prepost;
/** What a chart load does with its answer.
      view     the request: {symbol, interval, range, prepost};
      shown    the bars on screen: {view, asOf: chartAsOf(state.meta, state.candles)}, or null;
      cache    the answer's X-CD-Cache (hit | miss | stale | null);
      incoming chartAsOf of the answer's meta and parsed bars.
    "apply": use the answer: it is fresh, or for another view than the one on screen (a stale copy
             beats an empty chart; the pill shows its age), or a stale copy newer than the screen;
    "same":  a stale copy of this same view whose markers equal the screen's (the normal outage
             answer): nothing new. A quiet catch-up leaves the chart exactly as it is, without
             destroying and rebuilding it on every backoff tick; any other load uses it as "apply";
    "older": the server served a stale copy older than this same view's bars on screen. A quiet
             catch-up then leaves the chart exactly as it is (like a failed quiet load); another
             load of the view (Retry) keeps the screen's bars and meta. (Since item 48 theme and
             chart type never load: they recolour / swap the series in place.) */
export function chartLoadAction(view, shown, cache, incoming){
  if(cache !== "stale" || !shown || !sameChartView(view, shown.view)) return "apply";
  if(!staleNotOlder(shown.asOf, incoming)) return "older";
  return staleNotOlder(incoming, shown.asOf) ? "same" : "apply";
}
/** What loadChart does with an answer, given `quiet` (a catch-up reload) and chartLoadAction's
    verdict. Kept pure so the tests cover the loader's real branch.
    "keep":   a quiet load answered by an older or the same stale copy: return at once; the chart
              stays exactly as it is (nothing touched on every backoff tick of an outage);
    "screen": any other load (Retry) answered by an older stale copy: redraw the bars and meta
              already on screen;
    "apply":  put the answer on screen ("same" outside a quiet load counts as apply). */
export function chartLoadStep(quiet, act){
  if(quiet && act !== "apply") return "keep";
  return act === "older" ? "screen" : "apply";
}
/** When a copy served `ageS` seconds before `now` was current (null when the age is unknown). */
export function staleCopyAt(now, ageS){
  const a = finite(ageS);
  return a == null ? null : now - a * 1000;
}
/** A stream's data time: when the data on screen was last known current. Normally its last fresh
    answer (lastOkAt); after a stale copy was put on screen (staleCopyShown), that copy's time.
    Item 49: never earlier than `currentAt`, a time the data was known current without a fetch
    (markCurrent: it was current as of a market's close, and nothing trades until it opens). */
export function streamDataAt(s){
  const base = s.shownAt != null ? s.shownAt : s.lastOkAt;
  if(s.currentAt == null) return base;
  return base == null ? s.currentAt : Math.max(base, s.currentAt);
}

/** No HTTP answer at all: fetch itself rejected, which the Fetch standard does with a TypeError
    (connection refused: the local server is not running). Not a browser timeout (getJson marks
    that `timeout`: the server may be up and still waiting on a slow upstream), not an HTTP error
    status, not an unreadable body (SyntaxError). */
export function isNoAnswer(e){
  return !!e && !e.timeout && typeof e.status !== "number" && e.name === "TypeError";
}
export const SERVER_DOWN_HINT = "The local ChartDesk server is not answering; start it again and the chart reloads on its own (or press Retry).";
export const RETRY_HINT = "Retrying automatically.";
/** The sentence after a failed load's message in the error box (fix round 2):
      ""               the request was answered (a 200 with no bars or chart.error) or the server
                       answered with a 4xx (unknown symbol): polling cannot fix it;
      SERVER_DOWN_HINT only when nothing answered at all (isNoAnswer);
      RETRY_HINT       every other feed failure: 5xx/408/429, an unreadable body, and a browser
                       timeout (a slow or hung upstream must not read as "restart the server"). */
export function loadErrorHint(e, answered){
  if(answered || !isFeedFailure(e)) return "";
  return isNoAnswer(e) ? SERVER_DOWN_HINT : RETRY_HINT;
}

/** Delay before the next poll of a stream: its normal period when healthy; after failures the
    backoff ladder 15 s, 30 s, 60 s, 120 s (cap), but never faster than the normal period and
    never slower than the cap unless the normal period itself is longer. */
export function nextPollDelay(periodMs, failures){
  if(!failures) return periodMs;
  const step = BACKOFF_STEPS[Math.min(failures, BACKOFF_STEPS.length) - 1];
  return Math.max(periodMs, Math.min(step, BACKOFF_CAP));
}

/** How old a stream's data may get before a catch-up does a full reload instead of a live
    tick: more than 3 polling periods, but never more than 10 minutes. */
export function staleThreshold(periodMs){
  return Math.min(STALE_PERIODS * periodMs, STALE_MAX_MS);
}
/** Should a catch-up (tab visible again, machine woke, back online, poll after an outage)
    reload the whole view? True when the data is older than staleThreshold(period). A stream
    that never succeeded is not "stale" here (its first load is still running or failed). */
export function needsFullReload(lastOkAt, now, periodMs){
  if(lastOkAt == null) return false;
  return now - lastOkAt > staleThreshold(periodMs);
}

/** "45s", "3m", "5h", "7d" (floored; negatives read 0s). */
export function fmtAge(ms){
  const s = Math.max(0, Math.floor(ms / 1000));
  if(s < 60) return s + "s";
  const m = Math.floor(s / 60); if(m < 60) return m + "m";
  const h = Math.floor(m / 60); if(h < 48) return h + "h";
  return Math.floor(h / 24) + "d";
}

export function createFeedHealth(){
  // channel: {lastOkAt, lastFailAt, lastError, lastOutcome: null | "ok" | "failure" | "neutral"}
  const channels = new Map();
  // name -> {lastOkAt, lastFailAt, failures, lastError, cache, cacheAge, delayMin, lastOutcome, lastAt,
  //          shownAt (fix round 2: time of the stale copy on screen, null after a fresh answer)}
  const streams = new Map();
  let source = null;            // last data source that answered ("local server", "local proxy")
  const ch = n => { if(!channels.has(n)) channels.set(n, {lastOkAt:null, lastFailAt:null, lastError:null, lastOutcome:null}); return channels.get(n); };
  const st = n => { if(!streams.has(n)) streams.set(n, {lastOkAt:null, lastFailAt:null, failures:0, lastError:null, cache:null, cacheAge:null, delayMin:null, lastOutcome:null, lastAt:null, shownAt:null, currentAt:null, noAnswer:false}); return streams.get(n); };
  // item 39 part 2: a layout cell's chart and live channels ("chart:c2", "live:c3"; chart-instance.js channelOf) are
  // the chart stream's too: the pill and the banner tell the charts' feed, whichever cell asked
  const streamOf = name => STREAM_OF[name] || CELL_STREAM.exec(String(name))?.[1] && "chart" || name;
  return {
    /** A request on `channel` succeeded at `now` (a fresh answer, which the caller shows).
        `info.source` names who answered. */
    ok(channel, now, info = {}){
      const c = ch(channel); c.lastOkAt = now; c.lastOutcome = "ok";
      const s = st(streamOf(channel)); s.lastOkAt = now; s.failures = 0; s.lastError = null; s.noAnswer = false;
      s.lastOutcome = "ok"; s.lastAt = now; s.shownAt = null;
      if(info.source) source = info.source;
      if("cache" in info) s.cache = info.cache ?? null;
    },
    /** A request on `channel` failed. Returns the outcome it was recorded as:
        "failure" (counts), "neutral" (server answered, e.g. 404) or "ignored" (abort). */
    fail(channel, now, err, isAbort = e => !!e && e.name === "AbortError"){
      if(isAbort(err)) return "ignored";
      const c = ch(channel); c.lastError = String(err?.message || err);
      const s = st(streamOf(channel)); s.lastAt = now;
      if(!isFeedFailure(err)){ c.lastOutcome = s.lastOutcome = "neutral"; return "neutral"; }
      c.lastFailAt = now; c.lastOutcome = s.lastOutcome = "failure";
      s.failures++; s.lastError = c.lastError; s.lastFailAt = now;
      s.noAnswer = isNoAnswer(err);          // item 27: nothing answered at all (the local server is not running)
      return "failure";
    },
    /** Item 8: X-CD-Cache value (+ X-CD-Age seconds) and/or the exchange delay (minutes) for a channel's stream. */
    note(channel, meta = {}){
      const s = st(streamOf(channel));
      if("cache" in meta){ s.cache = meta.cache ?? null; s.cacheAge = meta.cacheAge ?? null; }
      if("delayMin" in meta) s.delayMin = meta.delayMin ?? null;
    },
    /** Fix round 2: a copy the server served stale, `ageS` seconds old, was put on screen for
        `channel`'s stream. `sameView`: it replaced or was merged into that same view's data, which
        it is not older than (chartLoadAction / staleNotOlder), so the data time never moves back;
        otherwise (a new view) the copy's own time is the data time. A fresh answer (ok) clears it. */
    staleCopyShown(channel, now, ageS, sameView){
      const at = staleCopyAt(now, ageS);
      if(at == null) return;
      const s = st(streamOf(channel)), prev = streamDataAt(s);
      s.shownAt = sameView && prev != null ? Math.max(prev, at) : at;
      // item 50: a new view's copy (a cached paint, a stale answer for another view) has only its
      // own time; "current as of an open" (markCurrent) was about the previous view's data
      if(!sameView) s.currentAt = null;
    },
    /** Item 49: the stream's data is known current at `at` without a fetch: it was current as of
        its market's close and the market has only now opened (feed.js, at the open). */
    markCurrent(stream, at){
      const s = st(stream);
      if(Number.isFinite(at) && !(s.currentAt >= at)) s.currentAt = at;
    },
    /** Test / simulation hook: pretend a stream last succeeded at `at` (and nothing since). */
    setLastOk(stream, at){ const s = st(stream); s.lastOkAt = at; s.currentAt = null; },
    channel: name => ({ ...ch(name) }),
    stream: name => ({ ...st(name) }),
    failures: name => st(name).failures,
    lastOkAt: name => st(name).lastOkAt,
    /** When the stream's data on screen was last known current (streamDataAt). */
    dataAt: name => streamDataAt(st(name)),
    source: () => source,
    /** Reset the failure counters (user pressed Retry): the next poll runs at its normal period. */
    resetBackoff(){ for(const s of streams.values()) s.failures = 0; },
  };
}

const RANK = { connecting: 0, live: 1, manual: 2, closed: 2, cached: 3, delayed: 4, stale: 5, offline: 6 };

/** The status of one stream at `now`:
      {kind: connecting|live|closed|delayed|stale|offline, age (ms since lastOk, or null), failures}
    offline: the browser says it is offline, or the stream has failed and never succeeded;
    stale:   it is failing, or its data is older than staleThreshold(period) (e.g. polls stopped
             while the machine slept, until the catch-up reload lands);
    closed:  item 49: its market is closed (no polling) and the data is current as of the close
             (`closed` true; market.js closedCurrent): never stale for its age, since nothing
             trades until the open; still stale when it is failing;
    delayed: the exchange feed is delayed (item 8: delayMin > 0);
    live:    otherwise. connecting: nothing has happened yet.
    manual:  item 47: polling is off (the Settings dialog's "Manual"): the data is as old as the
             last time it was asked for, which is not a fault; still stale when it is failing
             (it comes before `closed`, so the pill says that nothing polls);
    periodMs: the polling period the age is judged by (item 49: the slowest cadence in force since
    the data was fetched; Infinity while closed, which caps the threshold at STALE_MAX_MS). */
export function streamStatus(s, now, periodMs, online = true, closed = false, manual = false){
  const okAt = streamDataAt(s);           // fix round 2: the age of the data on screen
  const age = okAt == null ? null : now - okAt;
  const base = { age, failures: s.failures || 0, delayMin: s.delayMin || 0 };
  if(online === false) return { ...base, kind: "offline" };
  if(okAt == null) return { ...base, kind: s.failures ? "offline" : "connecting" };
  if(manual && !s.failures) return { ...base, kind: "manual" };     // item 47: the user's choice shows first
  if(closed && !s.failures) return { ...base, kind: "closed" };
  if(s.failures || age > staleThreshold(periodMs)) return { ...base, kind: "stale" };
  if(s.delayMin > 0) return { ...base, kind: "delayed" };
  return { ...base, kind: "live" };
}

/* ---- the chart stream's view (fix round 1) ----
   view = {loadedSeq, loadSeq, hasCandles, hasChart, busy} from loader.js chartView():
   busy = a request is in flight on the "chart" channel (a user load, a retry or a catch-up). */

/** True when the bars on screen belong to the current view (its load finished with bars). */
export function chartViewLoaded(view){
  return view.loadedSeq === view.loadSeq && !!view.hasCandles && !!view.hasChart;
}
/** What a chart poll tick should do:
      "none"   a load is in flight (it brings the data), or the view failed for a reason polling
               cannot fix (unknown symbol: 404, a 200 with no bars): the error box explains it;
      "reload" the view's load failed because the feed did not answer (server stopped, network
               down, 5xx): run that load again (on the backoff schedule), so it clears by itself;
      "quiet"  the view is loaded but its data is older than staleThreshold: quiet full reload
               (the data's own time, fix round 2: a view loaded from an old stale copy is not
               filled by a short live range);
      "live"   the ordinary live refresh.
    Item 49: `closed` = null while the chart's market is in session (or unknown) or a closed
    market is still polled (the settle and, fix round 2, the 5-min check for the official close:
    ordinary polls), else {current} while it is closed and polling has stopped (market.js
    chartCadence null):
    current (the data was fetched after the close, closedCurrent) → "none"; not current (the
    machine slept through the close) → "quiet", once: the reload makes it current.
    Fix round 1: while the chart stream has failures (one recorded after the data became current,
    e.g. a 5xx on the last settle poll) a closed market is still retried ("live", on the backoff
    schedule) until one success clears the count, so the pill goes back from STALE to CLOSED and
    Retry / a recovery elsewhere send a request.
    Item 27 fix round 2: `view.short` (the bars on screen are a saved copy shorter than the view's span, shown because
    its request found no answer) → "quiet", open or closed: the poll that finds the feed back loads the span (a live
    tick would confirm the copy and leave it short of the range for good).
    Item 39 part 2 fix round 1: `channel` is the polled chart's own chart channel (chart-instance.js channelOf: "chart"
    for the page's chart, "chart:c2" for a layout cell's): whether ITS load failed for want of the feed. */
export function chartAction(view, health, now, periodMs, closed = null, channel = "chart"){
  if(view.busy) return "none";
  if(!chartViewLoaded(view)) return health.channel(channel).lastOutcome === "failure" ? "reload" : "none";
  if(view.short) return "quiet";
  if(closed){
    if(!closed.current) return "quiet";
    return health.failures("chart") ? "live" : "none";
  }
  return needsFullReload(health.dataAt("chart"), now, periodMs) ? "quiet" : "live";
}
/** Does the chart stream count for the pill and the banner? Yes while its view is loaded (a quiet
    catch-up keeps it loaded), or while its last chart request was a feed failure (that view is
    being retried). No while the chart shows a load error that is not a feed outage (unknown
    symbol: nothing polls it, so its age would only count up), and no while a new view's first
    load is out (the previous view's age, judged by the new view's period, would flash STALE). `channel`: that chart's
    own chart channel (as chartAction's). */
export function chartStreamActive(view, health, channel = "chart"){
  return chartViewLoaded(view) || health.channel(channel).lastOutcome === "failure";
}

const NAMES = { chart: "Chart", watch: "Watchlist" };
const attempts = n => `${n} failed attempt${n === 1 ? "" : "s"}`;
/** Local clock time of `t`; with the date when it is not the same local day as `now`
    (and the year when that differs too). */
export function clockAt(t, now){
  const d = new Date(t), n = new Date(now);
  const opt = { hour: "numeric", minute: "2-digit", second: "2-digit" };
  if(d.toDateString() === n.toDateString()) return d.toLocaleTimeString("en-US", opt);
  return d.toLocaleString("en-US", { month: "short", day: "numeric",
    ...(d.getFullYear() !== n.getFullYear() ? { year: "numeric" } : {}), ...opt }).replace(" at ", ", ");
}
/** Item 49, for the pill: clockAt without seconds ("7:45 AM", "Nov 13, 4:00 PM"); "—" for null. */
export function shortClockAt(t, now){
  if(t == null) return "—";
  const d = new Date(t), n = new Date(now);
  const opt = { hour: "numeric", minute: "2-digit" };
  if(d.toDateString() === n.toDateString()) return d.toLocaleTimeString("en-US", opt);
  return d.toLocaleString("en-US", { month: "short", day: "numeric",
    ...(d.getFullYear() !== n.getFullYear() ? { year: "numeric" } : {}), ...opt }).replace(" at ", ", ");
}

/** The feed stream with the latest recorded outcome (ok, failure or neutral), or null. */
function lastWord(health){
  let best = null;
  for(const name of FEED_STREAMS){
    const s = health.stream(name);
    if(s.lastAt != null && (!best || s.lastAt > best.s.lastAt)) best = { name, s };
  }
  return best;
}

/** Everything the pill, its tooltip and the banner need, from a health tracker.
    opts = {now, online, periods: {chart: ms, watch: ms}, active: {chart: bool, watch: bool},
            nextIn: {chart: ms, watch: ms} (time to each stream's next attempt, optional),
            bannerStream (the stream the banner named last time, or null),
            chartLoading (a request is out on the chart channel)}
    Returns {kind, cls (ok|warn|bad|""), text, title, banner: null | {stream, failures, since}, per}.

    No active stream (fix round 2): the watchlist is empty and the chart shows a load error that
    polling cannot fix (unknown symbol) or a new view's first load is out. Nothing on screen is
    then refreshed on a period, so an age means nothing; the pill reports the feed's last word:
      - the last request failed: that stream counts as usual (STALE/OFFLINE, banner, next try);
      - it was answered (a success, or a 404: the server is up): LIVE, except while a load is out
        after more than STALE_MAX_MS without an answer (the bars behind the spinner are old):
        "connecting…";
      - nothing recorded yet: "connecting…".
    Banner: it names the stream with the most consecutive failures (a tie goes to the chart), and
    keeps naming `bannerStream` while that still has BANNER_AFTER failures. Both streams back off
    to the same 2-minute cap in a long outage, so their counts overtake each other every minute;
    without the carry-over the banner (and the live region) would switch subject each time.
    Item 49 opts: `closed` = {chart: true|false, watch: true|false}: that stream's market is
    closed (for the watchlist: every member's) and its data is current as of the close, while
    polling has stopped or only checks for the official close (it reads CLOSED with the data's
    time, never STALE for its age, and no banner unless it is failing); `notes` = {chart, watch}:
    a short text appended to that stream's tooltip line (its session and cadence).
    Fix round 2: a closed watchlist decides the pill only when the chart stream does not count (a
    new view's load is out, an unknown symbol): the pill then reads CLOSED, not LIVE. While the
    chart counts it is the chart's state that shows: a closed watchlist never turns a live
    chart's LIVE (BTC-USD on a weekend) into CLOSED.
    Item 50 opt: `cached` = {chart: true} while the chart shows a cached copy of a view it switched
    to and the request revalidating it is out: the chart stream reads "cached → live" (class
    cached) instead of its age-based STALE, LIVE, CLOSED or DELAYED, because the copy's age (which
    the stream's data time is, noteStaleShown) is about to be replaced. A failing stream still reads
    STALE / OFFLINE: the revalidation is then not expected to bring live data.
    Item 25 opt: `dated` = {chart: {text, line, say}} for a chart with no market (a FRED series): where it would read
    CLOSED (or MANUAL) the pill says `text`, its tooltip line `line`, the live region `say`.
    Item 27 opt: `copy` = {chart: true} while the chart shows a cached copy (item 50's memory or item 27's disk) that
    the server has not answered for since: when that stream is failing because nothing answers at all (isNoAnswer:
    the local server is stopped) it reads OFFLINE, with "saved copy shown" in its tooltip line, rather than STALE (the
    copy was never live in this session; a view that was live when the server stopped still reads STALE, item 7).
    Item 26 opt: `stream` = {live, line} (js/stream.js streamView): while the chart's crypto pair moves with Coinbase's
    trades a LIVE pill reads "LIVE · Coinbase stream" (every other state still shows: a failing Yahoo feed is STALE,
    the stream does not hide it), and `line` (the stream's state: live with its last trade, reconnecting, not listed)
    is the tooltip's second line. */
export function feedView(health, opts){
  const { now, online = true, periods = {}, active = {}, nextIn = {}, bannerStream = null,
          chartLoading = false, closed = {}, notes = {}, cached = {}, manual = false, dated = {}, copy = {}, stream = null, clock = 0 } = opts;
  // final audit A3: `clock` (clock.js clockOffset, ms) puts the times shown (taken on this PC's clock) on the data
  // source's; the ages are differences of two of the PC's readings and stand as they are
  const wall = t => clockAt(t + clock, now + clock), shortWall = t => t == null ? "—" : shortClockAt(t + clock, now + clock);
  const per = {};
  let worst = null, lastAnswer = null;
  const rank = v => (v.kind === "closed" && v.stream !== "chart" && per.chart ? RANK.live : RANK[v.kind]);
  const add = (name, s, periodMs) => {
    const v = per[name] = streamStatus(s, now, periodMs, online, !!closed[name], manual);
    if(cached[name] && !v.failures && v.kind !== "offline" && v.kind !== "connecting") v.kind = "cached";
    if(copy[name] && v.failures && s.noAnswer){ v.kind = "offline"; v.copy = true; }
    v.stream = name; v.cache = s.cache; v.cacheAge = s.cacheAge; v.lastError = s.lastError; v.lastOkAt = streamDataAt(s);
    if(!worst || rank(v) > rank(worst)) worst = v;
  };
  for(const name of FEED_STREAMS){
    if(active[name] === false) continue;
    add(name, health.stream(name), periods[name] || 60000);
  }
  if(!worst){
    const last = lastWord(health);
    if(last && last.s.lastOutcome === "failure") add(last.name, last.s, Infinity);   // failing: stale/offline by its failures
    else{
      const answered = !!last && !(chartLoading && now - last.s.lastAt > STALE_MAX_MS);
      worst = { kind: online === false ? "offline" : answered ? "live" : "connecting", age: null, failures: 0,
                stream: last ? last.name : "chart" };
      if(last) lastAnswer = last.s.lastAt;
    }
  }
  const src = health.source();
  const quiet = v => (v.kind === "closed" || v.kind === "manual") && dated[v.stream] ? dated[v.stream] : null;       // item 25
  let text, cls;
  if(quiet(worst)){ text = quiet(worst).text; cls = worst.kind; }
  else switch(worst.kind){
    // item 26: the chart's crypto pair moves with Coinbase's trades (js/stream.js) while every stream is live
    case "live":    text = stream && stream.live ? "LIVE · Coinbase stream" : `LIVE · ${src || "local proxy"}`; cls = "ok"; break;
    case "closed":  text = `CLOSED · as of ${shortWall(worst.lastOkAt)}`; cls = "closed"; break;
    case "manual":  text = `MANUAL · as of ${shortWall(worst.lastOkAt)}`; cls = "manual"; break;
    case "cached":  text = "cached → live"; cls = "cached"; break;
    case "delayed": text = `DELAYED ${worst.delayMin}m`; cls = "warn"; break;
    case "stale":   text = `STALE ${fmtAge(worst.age)}`; cls = "warn"; break;
    case "offline": text = "OFFLINE"; cls = "bad"; break;
    default:        text = "connecting…"; cls = "";
  }
  const lines = [`Source: ${src || "—"}`];
  if(stream && stream.line) lines.push(stream.line);             // item 26: the Coinbase stream (live, lost, unlisted…)
  for(const [name, v] of Object.entries(per)){
    let l = `${NAMES[name]}: ` + (v.kind === "closed" ? (quiet(v) ? quiet(v).line + " · " : "market closed, data current as of the close · ") : "")
      + (v.kind === "manual" ? "polling is manual (Settings, Data) · " : "")
      + (v.kind === "cached" ? "cached copy shown while it is refreshed · " : "")
      + (v.copy ? "saved copy shown, the local server is not answering · " : "")
      + (v.lastOkAt == null ? "no data yet" : `last update ${wall(v.lastOkAt)} (${fmtAge(v.age)} ago)`);
    if(v.failures) l += ` · ${attempts(v.failures)}`;
    // each stream that is behind says when it is tried next (its own backoff, not the other's)
    if((v.kind === "stale" || v.kind === "offline") && nextIn[name] != null && Number.isFinite(nextIn[name])) l += ` · next try in ${fmtAge(nextIn[name])}`;
    if(notes[name]) l += ` · ${notes[name]}`;
    lines.push(l);
  }
  if(lastAnswer != null) lines.push(`Last answer from the feed: ${wall(lastAnswer)} (${fmtAge(now - lastAnswer)} ago)`);
  lines.push(cacheLine(per.chart));
  if(online === false) lines.push("Browser reports no network connection");
  else if(worst.lastError && worst.failures) lines.push(`Last error: ${worst.lastError}`);
  const qualifies = name => !!per[name] && per[name].failures >= BANNER_AFTER;
  let pick = qualifies(bannerStream) ? bannerStream : null;
  if(!pick) for(const name of FEED_STREAMS)
    if(qualifies(name) && (!pick || per[name].failures > per[pick].failures)) pick = name;
  const banner = pick ? { stream: pick, failures: per[pick].failures, since: per[pick].lastOkAt } : null;
  return { kind: worst.kind, cls, text, title: lines.join("\n"), banner, per, ...(quiet(worst) ? { say: quiet(worst).say } : {}) };
}

/** Tooltip line for the chart stream's last answer: "Cache: hit (2s old)", "Cache: miss",
    "Cache: stale (served copy 3m old)", "Cache: n/a" (no answer yet, or the /yahoo/ fallback). */
export function cacheLine(p){
  const c = p?.cache, age = p?.cacheAge;
  if(!c) return "Cache: n/a";
  const old = typeof age === "number" && Number.isFinite(age) ? fmtAge(age * 1000) : null;
  if(!old || c === "miss") return `Cache: ${c}`;
  return c === "stale" ? `Cache: stale (served copy ${old} old)` : `Cache: ${c} (${old} old)`;
}

const BANNER_NOUN = { chart: "Chart data is", watch: "Watchlist quotes are" };
/** The banner sentence for a feedView result: the count belongs to the stream it names, another
    failing stream gets its own count, the last update carries its age (and its date when it is
    not today). `nextInMs` = time to the banner stream's next attempt. "" when there is no banner. */
export function bannerText(v, now, nextInMs, clock = 0){           // final audit A3: `clock` as feedView's
  const b = v.banner;
  if(!b) return "";
  const since = b.since == null ? "no data received yet"
    : `last update ${clockAt(b.since + clock, now + clock)}, ${fmtAge(now - b.since)} ago`;
  let t = `${BANNER_NOUN[b.stream]} not updating: ${attempts(b.failures)} in a row (${since}).`;
  for(const [name, p] of Object.entries(v.per || {}))
    if(name !== b.stream && p.failures > 0) t += ` ${NAMES[name]}: ${attempts(p.failures)}.`;
  if(nextInMs != null && Number.isFinite(nextInMs)) t += ` Next try in ${fmtAge(nextInMs)}.`;
  return t;
}

/** What the hidden live region announces for a feedView result ("" while connecting). It has no
    ticking numbers (ages, countdowns, counts), so it changes only when the state does: the pill's
    kind, or the banner appearing, switching stream or clearing. The banner only switches stream
    when the one it named recovers while the other is still failing (feedView's bannerStream). */
export function feedAnnouncement(v){
  if(v.kind === "connecting") return "";
  let t = v.say ? v.say : v.kind === "closed" ? "Market closed; the chart shows data as of the close."
    : v.kind === "cached" ? "Showing cached chart data while it refreshes."
    : v.kind === "manual" ? "Automatic updates are off; the feed pill refreshes the data." : `Data feed ${v.kind}.`;
  if(v.banner) t += ` ${BANNER_NOUN[v.banner.stream]} not updating; Retry is above the chart.`;
  return t;
}

/** Live-region gate (fix round 2): a feedAnnouncement is spoken only once it has held for
    `holdMs`. A state that lasts a moment is never spoken, e.g. on recovery the watchlist gets
    through a few hundred ms before the chart retry it kicked, and the banner would otherwise
    switch to "Chart data is not updating" just before "Data feed live.". step(text, now) returns
    null (nothing to write yet) or {text, prev} (write `text`; `prev` is what was spoken before). */
export function createAnnouncer(holdMs = 2000){
  let spoken = "", pending = null, since = 0;
  return {
    step(text, now){
      if(text === spoken){ pending = null; return null; }
      if(text !== pending){ pending = text; since = now; }
      if(now - since < holdMs) return null;
      const prev = spoken;
      spoken = text; pending = null;
      return { text, prev };
    },
  };
}

/** Keep the user's view across a reload that may have added or dropped bars.
    range = {from, to} (logical), oldTimes/newTimes = ascending bar times (numbers or
    "YYYY-MM-DD" strings, compared with < like the chart does).
    - If the right edge was in view (to >= last old index), keep the same number of bars and the
      same right offset from the new last bar: new bars that filled the gap come into view.
    - Otherwise keep the same bars: shift by how far the bar at the right edge moved.
    Returns {from, to} or null when there is nothing to restore. */
export function carryLogicalRange(range, oldTimes, newTimes){
  if(!range || !oldTimes?.length || !newTimes?.length) return null;
  const oldLast = oldTimes.length - 1, newLast = newTimes.length - 1;
  const width = range.to - range.from;
  if(range.to >= oldLast){
    const to = newLast + (range.to - oldLast);
    return { from: to - width, to };
  }
  // anchor on the bar at the right edge of the view: it is the one least likely to have been
  // dropped off the left of a moving window (range=1y loses old bars as new ones arrive)
  const i = Math.max(0, Math.min(oldLast, Math.floor(range.to)));
  const t = oldTimes[i];
  let lo = 0, hi = newLast;                     // first new index with time >= t
  while(lo < hi){ const mid = (lo + hi) >> 1; if(newTimes[mid] < t) lo = mid + 1; else hi = mid; }
  const shift = lo - i;
  return { from: range.from + shift, to: range.to + shift };
}

/** Streams still in backoff although another feed stream has succeeded since their last
    failure: the server is evidently back, so they should retry now instead of waiting out up to
    two minutes of backoff. */
export function recoveredElsewhere(health, streams = FEED_STREAMS){
  const lastOk = Math.max(...streams.map(n => health.lastOkAt(n) || 0));
  return streams.filter(n => { const s = health.stream(n); return s.failures > 0 && lastOk > (s.lastFailAt || 0); });
}

/** Wake detection for a heartbeat timer: a gap far longer than its period means the machine
    slept (timers do not run) or the tab was frozen. */
export function looksLikeWake(prevBeatAt, now, beatMs, slackMs = 30000){
  return prevBeatAt != null && now - prevBeatAt > beatMs + slackMs;
}
