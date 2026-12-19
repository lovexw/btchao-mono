/* ---------------- item 18: deeper history, the range as a window over the bars, go to a date (pure) ----------------
   The interval sets the bar size and the range buttons set the VISIBLE WINDOW. A view loads a "span" of bars:
   the smallest of its interval's spans (SPANS) that holds the range's window plus BACKFILL_BARS more (so a view
   rarely opens already wanting older bars), as one of Yahoo's own range strings ("2d", "10d", "2y"...; "Nd" counts
   SESSIONS, checked 2026-11-26: range=10d&interval=5m = Nov 12-25) or "max" (period1=EARLIEST_TS, never range=max:
   section 3.1's trap). Panning left loads older chunks with period1/period2 (CHUNK_DAYS), one bar of overlap with the
   bars on screen, until the start of available data: a request window must lie within HISTORY_DAYS of now for
   intraday intervals (checked 2026-11-26: 1m "within the last 30 days", 5m "the last 60 days"; 60m reached 729 days),
   and a 1m request spans at most 7 days; D/W/M go back to EARLIEST_TS (AAPL: 1980-12-12, meta.firstTradeDate; fix
   round 1: before 1970 too, with a negative period1: ^GSPC from 1927-12-30).
   Times: a bar's `time` is what the chart shows (exchange-local epoch seconds intraday, an exchange-local
   "YYYY-MM-DD" for D/W/M), its `ts` the UTC second of the Yahoo row that opened it (candles.js). Windows across
   intervals (an interval change keeping the dates in view) go by `ts`; windows within one view by `time`. */
import { RANGES, DAILY_INTERVALS } from "./state.js";
import { dateStr, dayToEpoch, bucketStart, IV_SECONDS, tradeDateRule, offsetFnFor } from "./time.js";
import { seamRatio, scaleFactors } from "./total-return.js";
import { blankTimes, uncarryDay } from "./candles.js";   // final audit A10 fix round 1: keepAnswer

/** The span a view of each interval opens with (plan item 18). */
export const INITIAL_SPAN = Object.freeze({ "1m": "2d", "5m": "10d", "15m": "20d", "30m": "30d", "60m": "6mo", "1d": "2y", "1wk": "10y", "1mo": "max" });
/** The spans a load may ask for, smallest first (each a Yahoo range string the server accepts, or "max"). */
export const SPANS = Object.freeze({
  "1m": ["2d", "5d", "7d"], "5m": ["10d", "1mo", "60d"], "15m": ["20d", "60d"], "30m": ["30d", "60d"],
  "60m": ["6mo", "1y", "2y"], "1d": ["2y", "5y", "10y", "max"], "1wk": ["10y", "max"], "1mo": ["max"],
});
/** Fix round 1: the earliest UTC second D/W/M ask for, 1900-01-01. Yahoo serves daily bars before 1970 with a
    negative period1 (checked 2026-11-26: ^GSPC from 1927-12-30, its meta.firstTradeDate -1325583000; IBM and KO from
    1962); period1=0 stopped every history at 1970-01-01 and called it the start. */
export const EARLIEST_TS = -2208988800;
/** How far back (calendar days from now) a period1/period2 request may reach; null: to EARLIEST_TS. */
export const HISTORY_DAYS = Object.freeze({ "1m": 30, "5m": 60, "15m": 60, "30m": 60, "60m": 730, "1d": null, "1wk": null, "1mo": null });
/** The days one backfill chunk asks for (null: everything before the first bar, from EARLIEST_TS). A 1m request may
    span 7 days at most (Yahoo); the others take what is left of their limit, D ten years at a time. */
export const CHUNK_DAYS = Object.freeze({ "1m": 7, "5m": 60, "15m": 60, "30m": 60, "60m": 730, "1d": 3653, "1wk": null, "1mo": null });
/** A view wants older bars once fewer than this many are left of its left edge (plan: barsBefore < 50). */
export const BACKFILL_BARS = 50;
/** A range is shown on an interval only when its window holds at least this many of its bars (else the
    range's own interval is chosen: 1D on D would be one candle). */
export const MIN_BARS = 10;
/** The window of a "max" span (also what performance.js asks for a full daily history: one URL, one cache). */
export const MAX_WINDOW = Object.freeze({ period1: EARLIEST_TS, period2: 9999999999 });
/** Fix round 1: two copies of one bar whose closes differ by more than this (relative) are on two price bases: a
    split went ex between the two answers (Yahoo's OHLC is split-adjusted). Float noise between answers is ~1e-8. */
const SPLIT_TOL = 1e-3;
/** Safety margin inside Yahoo's intraday limit (its "now" is not the PC's, and a request takes a moment). */
const LIMIT_SLACK_S = 3600;

const DAY_S = 86400, SESSION_DAYS = 7 / 5;              // a session is 1.4 calendar days on average (weekends)
const isDaily = iv => DAILY_INTERVALS.includes(iv);
const fin = v => typeof v === "number" && Number.isFinite(v);

/** Calendar days a span (or a range's own string) reaches back, about: "Nd" counts sessions. */
export function spanDays(span){
  if(span === "max") return Infinity;
  const m = /^(\d+)(d|mo|y)$/.exec(String(span || ""));
  if(!m) return 0;
  const n = +m[1];
  return m[2] === "d" ? n * SESSION_DAYS : m[2] === "mo" ? n * 30.44 : n * 365.25;
}
/** Calendar days of range `range`'s window, about (YTD: from January 1st of `today`, "YYYY-MM-DD"). */
export function rangeDays(range, today = dateStr(Date.now() / 1000)){
  if(range === "max") return Infinity;
  if(range === "ytd"){ const t = dayToEpoch(today) ?? 0, y = dayToEpoch(String(today).slice(0, 4) + "-01-01") ?? t; return (t - y) / DAY_S + 1; }
  if(range === "1d") return SESSION_DAYS;
  return spanDays(range);
}
/** Calendar days one bar of `interval` stands for, about (a regular US session of 390 minutes). */
export function barDays(interval){
  if(interval === "1d") return SESSION_DAYS;
  if(interval === "1wk") return 7;
  if(interval === "1mo") return 30.44;
  const s = IV_SECONDS[interval];
  return s ? s / 60 / 390 * SESSION_DAYS : SESSION_DAYS;
}
/** About how many bars of `interval` a window of `days` calendar days holds. */
export const estBars = (interval, days) => days / barDays(interval);
/** Seconds one bar of `interval` covers (a month: 31 days, its longest). */
export function barSeconds(interval){
  if(interval === "1d") return DAY_S;
  if(interval === "1wk") return 7 * DAY_S;
  if(interval === "1mo") return 31 * DAY_S;
  return IV_SECONDS[interval] || 60;
}

/** Can `interval` show range `range`: its spans reach that far back, and the window holds MIN_BARS of its bars? */
export function canShow(interval, range, today){
  const list = SPANS[interval];
  if(!list) return false;
  const days = rangeDays(range, today);
  return days <= spanDays(list[list.length - 1]) + 1e-9 && estBars(interval, days) >= MIN_BARS;
}
/** The bar size a range button shows: the interval on screen when it can show the range, else the range's own
    (state.js RANGES: 1D -> 1m, 5Y -> W, ...). */
export function rangeInterval(range, interval, today){
  if(canShow(interval, range, today)) return interval;
  const row = RANGES.find(r => r[1] === range);
  return row ? row[2] : interval;
}
/** The longest window (calendar days) `interval` can show: its longest range that it can show. */
export function maxWindowDays(interval, today){
  let most = 0;
  for(const [, r] of RANGES) if(canShow(interval, r, today)) most = Math.max(most, rangeDays(r, today));
  return most;
}

/** The bars a view keeps left of its window so that it does not want older bars yet (wantsOlder's own rule: BACKFILL_BARS
    or half the window, whichever is more), for a window of `bars` bars. */
const marginBars = bars => Math.max(BACKFILL_BARS, bars / 2);
/** The span a view of `interval` at range `range` loads: the smallest of SPANS[interval] (not below the initial
    one) that holds the range's window, `back` days more if asked (an interval change keeping older dates in view),
    and the bars wantsOlder keeps left of it (fix round 1: half the window when that is more than BACKFILL_BARS, a
    tenth to spare: 30m 1M loaded 30 sessions and wanted older bars the moment it opened); else the largest. */
export function loadSpan(interval, range, { back = 0, today } = {}){
  const list = SPANS[interval];
  if(!list) return "max";
  const start = Math.max(0, list.indexOf(INITIAL_SPAN[interval]));
  const days = Math.max(rangeDays(range, today), fin(back) ? back : 0);
  const need = days + marginBars(estBars(interval, days)) * 1.1 * barDays(interval);
  for(let i = start; i < list.length; i++) if(spanDays(list[i]) >= need) return list[i];
  return list[list.length - 1];
}
/** The request window of a span: {range} or the "max" window (period1=EARLIEST_TS). */
export const spanWindow = span => span === "max" ? { ...MAX_WINDOW } : { range: span };

/* ---- the visible window of a range ---- */
const pad = n => String(n).padStart(2, "0");
/** "YYYY-MM-DD" moved by whole months (a day the month does not have is its last one). */
export function addMonths(day, n){
  const y = +day.slice(0, 4), m = +day.slice(5, 7) - 1 + n, d = +day.slice(8, 10);
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const t = new Date(Date.UTC(y, m, Math.min(d, last)));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}
const MONTHS = { "1mo": 1, "3mo": 3, "6mo": 6, "1y": 12, "2y": 24, "3y": 36, "5y": 60, "10y": 120 };
/** First index i with bars[i].time >= t (bars.length when none). */
export function firstAtOrAfter(bars, t){
  let lo = 0, hi = bars.length;
  while(lo < hi){ const m = (lo + hi) >> 1; if(bars[m].time < t) lo = m + 1; else hi = m; }
  return lo;
}
/** First index i with bars[i].ts >= ts (bars.length when none). */
function firstTsAtOrAfter(bars, ts){
  let lo = 0, hi = bars.length;
  while(lo < hi){ const m = (lo + hi) >> 1; if(bars[m].ts < ts) lo = m + 1; else hi = m; }
  return lo;
}
/** The index of the first bar of range `range`'s window over `bars` (ascending, of `interval`), counted back from
    the last bar: 1D the last session (its local day), 5D the last five, months back from the last bar's day, YTD
    from January 1st; at least MIN_BARS bars (a session just begun, YTD in January). 0 for "max". */
export function windowStart(range, bars, interval){
  const n = bars.length;
  if(!n || range === "max") return 0;
  const last = bars[n - 1], daily = isDaily(interval);
  const lastDay = daily ? String(last.time) : dateStr(last.time);
  let i0;
  if(range === "1d" || range === "5d"){
    const want = range === "1d" ? 1 : 5;
    if(daily) i0 = n - want;
    else {
      let days = 0, prev = null; i0 = 0;
      for(let i = n - 1; i >= 0; i--){
        const d = dateStr(bars[i].time);
        if(d !== prev){ if(++days > want){ i0 = i + 1; break; } prev = d; }
      }
    }
  } else {
    const from = range === "ytd" ? lastDay.slice(0, 4) + "-01-01" : MONTHS[range] ? addMonths(lastDay, -MONTHS[range]) : null;
    if(from == null) return 0;
    const key = daily ? (interval === "1d" ? from : bucketStart(from, interval)) : dayToEpoch(from);
    i0 = firstAtOrAfter(bars, key);
  }
  return Math.max(0, Math.min(i0, n - MIN_BARS));
}
/** Does the loaded data reach range `range`'s window start (else older bars are needed first)? With "max" only at
    the start of available data. */
export function windowCovered(range, bars, interval, atStart = false){
  if(atStart) return true;
  if(!bars.length || range === "max") return false;
  const n = bars.length, last = bars[n - 1], daily = isDaily(interval);
  if(range === "1d" || range === "5d"){
    if(daily) return n >= (range === "1d" ? 1 : 5);
    const want = range === "1d" ? 1 : 5, days = new Set();
    for(let i = n - 1; i >= 0 && days.size <= want; i--) days.add(dateStr(bars[i].time));
    return days.size > want;
  }
  const lastDay = daily ? String(last.time) : dateStr(last.time);
  const from = range === "ytd" ? lastDay.slice(0, 4) + "-01-01" : MONTHS[range] ? addMonths(lastDay, -MONTHS[range]) : null;
  if(from == null) return true;
  const key = daily ? (interval === "1d" ? from : bucketStart(from, interval)) : dayToEpoch(from);
  return bars[0].time <= key;
}
/** The UTC second the window of `range` starts at, about (to ask older bars for it), or EARLIEST_TS for "max". */
export function windowStartTs(range, bars, interval){
  if(range === "max" || !bars.length) return EARLIEST_TS;
  const lastTs = bars[bars.length - 1].ts;
  const days = rangeDays(range, isDaily(interval) ? String(bars[bars.length - 1].time) : dateStr(bars[bars.length - 1].time));
  return Math.max(EARLIEST_TS, Math.floor(lastTs - days * DAY_S - DAY_S));
}
/** The visible logical range of range `range` over `bars`: from its first bar to the last one with `offset`
    empty bars right of it (as the library's fitContent), or "fit" for "max" / a window holding every bar. */
export function rangeLogical(range, bars, interval, offset = 0){
  const n = bars.length;
  if(!n) return "fit";
  const i0 = windowStart(range, bars, interval);
  if(i0 <= 0) return "fit";
  return { from: i0, to: n - 1 + offset };
}

/* ---- an interval change keeps the dates in view ---- */
/** The time window on screen ({fromTs, toTs (exclusive), atEnd, days}) of the visible logical range `r` over
    `bars` of `interval`, or null. `atEnd`: the last bar is in view (the new view keeps its right edge on it). */
export function shownWindow(bars, r, interval){
  const n = bars ? bars.length : 0;
  if(!n || !r || !fin(r.from) || !fin(r.to)) return null;
  const i0 = Math.max(0, Math.min(n - 1, Math.ceil(r.from))), i1 = Math.max(0, Math.min(n - 1, Math.floor(r.to)));
  if(i1 < i0 || !fin(bars[i0].ts) || !fin(bars[i1].ts)) return null;
  const toTs = bars[i1].ts + barSeconds(interval);
  return { fromTs: bars[i0].ts, toTs, atEnd: r.to >= n - 1, days: (toTs - bars[i0].ts) / DAY_S };
}
/** Can window `win` (shownWindow) be kept on `interval`: no longer than the longest range it shows, and holding
    MIN_BARS of its bars from where its data starts (HISTORY_DAYS before `nowS`)? Returns the window to keep
    (its start moved up to the data's limit) or null. */
export function keepableWindow(win, interval, nowS, today){
  if(!win) return null;
  const lim = HISTORY_DAYS[interval];
  const fromTs = lim == null ? win.fromTs : Math.max(win.fromTs, nowS - lim * DAY_S + LIMIT_SLACK_S);
  const days = (win.toTs - fromTs) / DAY_S;
  if(!(days > 0) || win.days > maxWindowDays(interval, today) + 1e-9 || estBars(interval, days) < MIN_BARS) return null;
  return { ...win, fromTs, days };
}
/** The logical range showing window `win` over the new `bars` of `interval`: from the first bar that ends after
    the window starts to the last one that starts before it ends (the last bar with `offset` more when the window
    ended at the last bar); null when fewer than MIN_BARS bars fall in it. */
export function keptLogical(win, bars, interval, offset = 0){
  const n = bars ? bars.length : 0;
  if(!win || !n) return null;
  const i0 = Math.max(0, firstTsAtOrAfter(bars, win.fromTs - barSeconds(interval) + 1));
  const i1 = win.atEnd ? n - 1 : firstTsAtOrAfter(bars, win.toTs) - 1;
  if(i1 - i0 + 1 < MIN_BARS) return null;
  return { from: i0, to: win.atEnd ? n - 1 + offset : i1 };
}
/** Days from `nowS` back to the window's start (for loadSpan's `back`). */
export const windowBack = (win, nowS) => win ? Math.max(0, (nowS - win.fromTs) / DAY_S) : 0;

/* ---- backfill ---- */
/** The earliest UTC second a period1/period2 request of `interval` may ask for (EARLIEST_TS: no limit but 1900). */
export function earliestTs(interval, nowS){
  const d = HISTORY_DAYS[interval];
  return d == null ? EARLIEST_TS : Math.floor(nowS - d * DAY_S + LIMIT_SLACK_S);
}
/** The window of the next older chunk before the first bar on screen (UTC second `firstTs`), with one bar of
    overlap, for the dividend-factor seam, the price seam (a split between the answers) and a W period the range
    answer cut short: period2 = firstTs + 1 (that row is in both), and for W/M the end of that bar's period (fix
    round 1: Yahoo cuts a W/M answer's last period at period2, so firstTs + 1 gave the week's Monday alone: AAPL's
    2016-11-21 week read Monday's 117M shares instead of the week's 376.5M; period2 a week on, checked 2026-11-26,
    gives the whole week, and the next week's first day, which prependBars leaves out). `target` (a UTC second;
    EARLIEST_TS = the start): reach that far in this one request where Yahoo lets a request span it (all but 1m),
    always within the interval's limit. Null at the limit (nothing older can be asked).
    {period1, period2, limited (period1 is the limit: this chunk reaches the start)} */
export function chunkWindow({ interval, firstTs, nowS, target = null }){
  if(!fin(firstTs)) return null;
  const limit = earliestTs(interval, nowS);
  if(firstTs <= limit) return null;
  const days = CHUNK_DAYS[interval];
  let p1 = days == null ? limit : firstTs - days * DAY_S;
  if(fin(target) && interval !== "1m") p1 = Math.min(p1, target);
  p1 = Math.max(limit, Math.floor(p1));
  if(p1 >= firstTs) return null;
  const p2 = Math.floor(firstTs) + (interval === "1wk" || interval === "1mo" ? barSeconds(interval) : 1);
  return { period1: p1, period2: p2, limited: p1 === limit };
}
/** Is the first bar on screen (UTC second `firstTs`) the start of available data? D/W/M: within a bar of Yahoo's
    first trade date (meta.firstTradeDate); intraday: at the limit. */
export function atDataStart({ interval, firstTs, nowS, firstTrade = null }){
  if(!fin(firstTs)) return false;
  if(isDaily(interval)) return fin(firstTrade) && firstTs <= firstTrade + barSeconds(interval);
  return firstTs <= earliestTs(interval, nowS) + barSeconds(interval);
}
/** Fix round 2: do the monthly bars start well after the symbol's first trade (meta.firstTradeDate)? Yahoo's M series
    goes back to 1985-01-01 at most, whatever period1 asks (checked 2026-11-26: ^GSPC and AAPL M 504 bars from
    1985-01-01, their W from 1927-12-26 / 1980-12-08, D from their first trade date). Their first M bar is then the
    start of the MONTHLY bars, not of the data. */
export function monthlyCut({ interval, firstTs, firstTrade = null }){
  return interval === "1mo" && fin(firstTs) && fin(firstTrade) && firstTs - firstTrade > 45 * DAY_S;
}
/** Does the view want older bars now: fewer than BACKFILL_BARS (or, with `wide`, half a screen, whichever is more)
    left of the visible logical range `r`? Fix round 1: history.js asks with `wide` only once the user has moved the
    chart since it was placed, so a view whose largest span cannot hold half a screen more (1m 5D: seven sessions)
    asks nothing the moment it opens. */
export function wantsOlder(r, wide = true){
  if(!r || !fin(r.from) || !fin(r.to)) return false;
  return r.from < (wide ? marginBars(r.to - r.from) : BACKFILL_BARS);
}

/* ---- fix round 1: a split between two answers ----
   Yahoo's open / high / low / close are split-adjusted, its dividend factors (af = adjclose / close) are not moved by
   a split. Bars from an answer before a split and bars from one after it are on two price bases (a 4:1 split: 400
   then 101), so where two answers are joined on a common bar, the closes of its two copies are compared and the
   older side put on the other's basis (prices times the ratio, volume over it, dividends times it). */
/** The price ratio of two copies of one bar (b's close over a's), or 1 when they agree within SPLIT_TOL (or either
    is not a price). */
export function priceRatio(a, b){
  const x = a?.close, y = b?.close;
  if(!fin(x) || !fin(y) || x <= 0 || y <= 0) return 1;
  const r = y / x;
  return Math.abs(r - 1) > SPLIT_TOL ? r : 1;
}
/** `bars` on another price basis: open, high, low, close (and a first bar's `prevClose`) times `r`, volume over it
    (new objects; `bars` itself when r is 1). */
export function scalePrices(bars, r){
  if(!(fin(r) && r > 0) || r === 1) return bars;
  return bars.map(b => {
    const o = { ...b, open: b.open * r, high: b.high * r, low: b.low * r, close: b.close * r };
    if(fin(b.volume)) o.volume = Math.round(b.volume / r);
    if(fin(b.prevClose)) o.prevClose = b.prevClose * r;
    return o;
  });
}
/** `events` with the dividends paid before UTC second `beforeTs` (all of them without one) times `r` (a dividend's
    amount is split-adjusted like the prices); `events` itself when r is 1. */
export function scaleDividends(events, r, beforeTs = Infinity){
  if(!events || !events.dividends || !(fin(r) && r > 0) || r === 1) return events;
  const dividends = {};
  for(const [k, d] of Object.entries(events.dividends))
    dividends[k] = d && fin(d.amount) && (fin(d.date) ? d.date : +k) < beforeTs ? { ...d, amount: d.amount * r } : d;
  return { ...events, dividends };
}

/** Older bars `chunk` (parsed, ascending) put in front of the bars on screen `shown`: the chunk's bars before the
    first one shown, and its own copy of that first bar (one bar of overlap: a W/M period the range answer cut
    short, e.g. range=10y's first week holds only its last day, comes whole in the chunk). The chunk is first put on
    the basis of the bars shown: item 17's dividend factors (total-return.js seamRatio / scaleFactors: the latest
    common bar carries the same factor in both) and, fix round 1, the prices (priceRatio of its copy of the overlap
    bar to the one shown: a split between the two answers). Raw bars in, raw bars out. `opts.prevClose` (the chunk
    answer's chartPreviousClose: the close before its first bar; null when unknown) goes on the new first bar as
    `prevClose` (legend-model.js: the meta's own is the close before the span loaded, far later). Returns {bars (a
    new array), added (the bars before the old first one), ratio (the factor seam's), price (the price ratio the
    chunk was put on)}. Bars at or after the second shown bar are ignored (an intraday chunk ends with Yahoo's live
    row of today; a W chunk with the next week's first day). */
export function prependBars(shown, chunk, opts = {}){
  const cs = shown || [], ck = (chunk || []).filter(b => b && !b.live);
  if(!cs.length) return { bars: ck.slice(), added: ck.length, ratio: null, price: 1 };
  const first = cs[0].time;
  let older = ck.filter(b => b.time <= first);
  if(!older.length) return { bars: cs, added: 0, ratio: null, price: 1 };
  const last = older[older.length - 1];
  const price = last.time === first ? priceRatio(last, cs[0]) : 1;
  if(price !== 1) older = scalePrices(older, price);
  const ratio = seamRatio(older, cs);
  if(ratio != null && ratio !== 1) older = scaleFactors(older, ratio);
  const head = older[older.length - 1].time === first ? older.pop() : null;
  if(!older.length && !head) return { bars: cs, added: 0, ratio, price };
  if(older.length && "prevClose" in opts){
    const pc = opts.prevClose;
    older[0] = { ...older[0], prevClose: fin(pc) && pc > 0 ? pc * price : null };
  }
  const bars = older.concat(head ? [head] : [cs[0]], cs.slice(1));
  return { bars, added: older.length, ratio, price };
}
/** A fresh answer `fresh` for the view on screen (a quiet catch-up, a revalidation, a compare's full refresh)
    that starts later than the bars shown: the older bars shown (backfilled history) are kept in front of it, on
    its basis (dividend factors; fix round 1: prices, when a split went ex between the two answers: the common bar's
    two closes differ), and where both hold a bar at fresh's first time the one shown stays (a whole period, where
    the span's own first W/M bar may be cut short). {bars, price (the ratio the older bars were put on)}: bars is
    fresh itself when the bars shown do not reach before it or do not meet it. */
export function joinHistory(shown, fresh){
  const cs = shown || [], fr = fresh || [];
  if(!cs.length || !fr.length || !(cs[0].time < fr[0].time)) return { bars: fr, price: 1 };
  const t0 = fr[0].time;
  const k = firstAtOrAfter(cs, t0);
  if(k >= cs.length || cs[k].time !== t0) return { bars: fr, price: 1 };   // they do not meet on a common bar
  let older = cs.slice(0, k + 1);
  // (fresh's first bar is settled history, unless it is its only one: a forming bar's close says nothing of a split)
  const price = fr.length > 1 ? priceRatio(cs[k], fr[0]) : 1;
  if(price !== 1) older = scalePrices(older, price);
  const ratio = seamRatio(older, fr);
  if(ratio != null && ratio !== 1) older = scaleFactors(older, ratio);
  return { bars: older.concat(fr.slice(1)), price };
}
/** joinHistory's bars. */
export const withHistory = (shown, fresh) => joinHistory(shown, fresh).bars;
/** Final audit A10: a fresh answer `fresh` (parsed bars) for the bars on screen `shown` (the same symbol, interval and
    hours), with the bars on screen it would take away put back: those at a time the answer's row is empty (`blank`, a
    Set of bar times: candles.js blankTimes) and those after its last bar (an answer whose window ends earlier never
    cuts what is held past it). Where the answer has a bar it stands (Yahoo's values when it sends them again). At
    00:00 UTC Yahoo's BTC-USD 5m answers blanked 23:00-23:55 of the day that had just ended and the chart dropped the
    twelve bars it held (22:50, 22:55, 00:00); its daily answer sent 11-30 empty for hours. -> `fresh` itself when
    nothing is put back, else a new ascending array. */
export function keepHeld(shown, fresh, blank = null, keepAt = null){
  const cs = shown || [], fr = fresh || [];
  if(!cs.length || !fr.length) return fr;
  const end = fr[fr.length - 1].time, add = [];
  if(blank && blank.size) for(const t of blank){
    if(!(t <= end)) continue;                                // (after the end: the loop below)
    const i = firstAtOrAfter(cs, t);
    // (fix round 1: `keepAt(i)` false: that held bar is a cut-short copy of a period that has ended since: not kept)
    if(i < cs.length && cs[i].time === t && (!keepAt || keepAt(i))){ const j = firstAtOrAfter(fr, t); if(j >= fr.length || fr[j].time !== t) add.push(cs[i]); }
  }
  for(let i = cs.length - 1; i >= 0 && cs[i].time > end; i--) add.push(cs[i]);
  if(!add.length) return fr;
  add.sort((a, b) => a.time < b.time ? -1 : a.time > b.time ? 1 : 0);
  const out = [];
  let i = 0, j = 0;
  while(i < fr.length || j < add.length) out.push(j >= add.length || (i < fr.length && fr[i].time < add[j].time) ? fr[i++] : add[j++]);
  return out;
}
/** Final audit A10 fix round 1: a held bar this close to its period's end (seconds) when its copy was taken counts as
    final: the last trade before a close is stamped a second or two before it (CL=F "at close 16:59:58"). */
export const SETTLE_SLACK_S = 60;
/** Final audit A10 fix round 1: the UTC second bar `b` of `interval` ends: intraday its ts plus the interval; D / W / M
    the end of its last day, a future's day (time.js tradeDateRule with an open: CL=F) at its close an hour before the
    next trade date's open (17:00 New York; Monday to Friday), any other day at the next local midnight. `rule`
    tradeDateRule(meta), `off` the exchange-local offset function. Infinity when unknown. */
export function periodEndS(b, interval, rule, off){
  const iv = IV_SECONDS[interval];
  if(iv) return fin(b?.ts) ? b.ts + iv : Infinity;
  const start = typeof b?.time === "string" ? dayToEpoch(b.time) : null;
  if(start == null) return Infinity;
  let last = (interval === "1wk" ? start + 7 * DAY_S : interval === "1mo" ? dayToEpoch(addMonths(b.time, 1)) : start + DAY_S) - DAY_S;
  let end = last + DAY_S;
  if(rule && rule.open != null){
    for(let k = 0; k < 2 && [0, 6].includes(new Date(last * 1000).getUTCDay()); k++) last -= DAY_S;   // (a future's week ends on Friday)
    end = last + rule.open - 3600;
  }
  return end - (off ? off(fin(b.ts) ? b.ts : end) || 0 : 0);
}
/** The last bar of `fresh` when it is Yahoo's live row alone (`live`: the last trade only, candles.js; a coin's restamped
    day, uncarryDay) and `held` has a bar of its time: folded into that bar as a poll's mergeLive folds it (its open and
    volume kept, high / low widened, the close taken), so a catch-up never resets the forming bar to one price. */
function foldLiveLast(held, fresh){
  const n = fresh.length, b = fresh[n - 1];
  if(!b || !b.live) return fresh;
  const i = firstAtOrAfter(held, b.time);
  if(i >= held.length || held[i].time !== b.time) return fresh;
  const h = held[i], out = fresh.slice();
  out[n - 1] = { ...h, high: Math.max(h.high, b.high), low: Math.min(h.low, b.low), close: b.close };
  return out;
}
/** Final audit A10 fix round 1: what Yahoo's answer `fresh` (parsed bars of v8 result `r`, for `interval`) leaves of the
    bars held for the same data (`held`: a chart's bars, a memory copy's, a bar-cache record's, a tab's daily history;
    `heldMeta` theirs): a coin's restamped new day as a bar of the live price (candles.js uncarryDay), a live last bar
    folded into the held bar of its time (foldLiveLast), and the held bars it would take away put back (keepHeld): those
    at its empty rows (candles.js blankTimes) and after its last bar. A held bar at an empty row (one before the answer's
    last bar, so of a period that has ended) is not put back when it was its copy's forming bar, cut short then (its
    period ended more than SETTLE_SLACK_S after the copy's quote time: BTC-USD D viewed at 20:00 UTC and reopened at
    00:30, that 11-30 bar is 20 hours of the day, not the day; the gap is the Deferred piece's). The forming bar held
    after the answer's last bar always stays. Every writer of bars over held ones goes through it (the chart's keepOlder, the
    prefetch, the Performance tab's histories, compare lines). -> `fresh` or a new array (the held bars before the
    answer's first are the caller's: joinHistory, joinBars). */
export function keepAnswer(held, fresh, r, interval, heldMeta = null){
  const hs = held || [];
  let fr = uncarryDay(fresh, hs, r?.meta, interval);
  if(!hs.length || !fr || !fr.length) return fr;
  fr = foldLiveLast(hs, fr);
  // (a blank row before the answer's last bar is of a period that has ended: a later one has begun)
  const asOf = heldMeta?.regularMarketTime, last = hs.length - 1;
  let keepAt = null;
  if(fin(asOf)){
    const meta = r?.meta || heldMeta, rule = tradeDateRule(meta), off = offsetFnFor(meta);
    keepAt = i => i < last || !(periodEndS(hs[i], interval, rule, off) > asOf + SETTLE_SLACK_S);   // (a later bar followed it in its copy: final there)
  }
  return keepHeld(hs, fr, r ? blankTimes(r, interval) : null, keepAt);
}
/** Final audit A10b: of two held copies of the same data (`a` memory's, `b` the bar cache's record; either may be null; their
    bars `barsOf(copy)`, their meta `copy.meta`) the newer one, `a` on a tie: the one whose last bar is of the later period;
    of the same period (a D / W / M copy's forming day, week, month), the one whose quote is the later
    (meta.regularMarketTime, when both have one), else whose last bar's ts is. By the last bar's ts alone two D copies ending
    on the same day tied: BTC-USD D left at 20:00 UTC (its 11-30 bar cut short then) and its record kept current to 23:59 by
    another writer, memory's copy won after 00:00 UTC, and with Yahoo's 11-30 row empty the day was lost from the screen and
    the record. Null when neither has bars. */
export function laterHeld(a, b, barsOf = c => c.bars){
  const xs = a ? barsOf(a) : null, ys = b ? barsOf(b) : null;
  const x = xs && xs.length ? xs[xs.length - 1] : null, y = ys && ys.length ? ys[ys.length - 1] : null;
  if(!x || !y) return x ? a : y ? b : null;
  if(x.time !== y.time) return y.time > x.time ? b : a;
  const ma = a.meta?.regularMarketTime, mb = b.meta?.regularMarketTime;
  if(fin(ma) && fin(mb)) return mb > ma ? b : a;
  return y.ts > x.ts ? b : a;
}
/** Final audit A10 fix round 1: an answer for bars held of the same view (loader.js keepOlder for the chart on screen, the
    prefetch for a memory copy): keepAnswer, then the older held bars in front (joinHistory) with their dividends on the
    answer's price basis, the first one carrying the close before it (`prevClose`, from `heldMeta.chartPreviousClose`).
    -> {cs, events}. */
export function keepShown(held, heldMeta, heldEvents, fresh, events, r, interval){
  const cs = keepAnswer(held, fresh, r, interval, heldMeta);
  const { bars, price } = joinHistory(held, cs);
  if(bars === cs) return { cs, events };
  if(!("prevClose" in bars[0])){
    const pc = heldMeta?.chartPreviousClose;               // the close before the span held, whose first bar this is
    bars[0] = { ...bars[0], prevClose: Number.isFinite(pc) && pc > 0 ? pc * price : null };
  }
  return { cs: bars, events: mergeEvents(events, scaleDividends(heldEvents, price, cs[0].ts)) };
}
/** Dividends and splits of two answers in one (each keyed by Yahoo's timestamps, so a merge is a union). */
export function mergeEvents(a, b){
  if(!a && !b) return null;
  const out = {};
  for(const k of new Set([...Object.keys(a || {}), ...Object.keys(b || {})])){
    const x = a?.[k], y = b?.[k];
    out[k] = x && typeof x === "object" && y && typeof y === "object" ? { ...y, ...x } : x ?? y;
  }
  return out;
}

/** Final audit A3: the events on screen `shown` with a live answer's `live` merged in (those on screen win a shared
    key), when the answer holds a dividend or split they lack (one gone ex since the bars were loaded); else null. */
export function addedEvents(shown, live){
  for(const kind of ["dividends", "splits"]){
    const have = shown?.[kind] || {}, got = live?.[kind];
    if(got && typeof got === "object" && Object.keys(got).some(k => !(k in have))) return mergeEvents(shown, live);
  }
  return null;
}

/* ---- go to a date ---- */
/** Where day `day` ("YYYY-MM-DD") falls on `bars` of `interval`: {at: bar index} (the bar holding that day, or
    intraday the middle bar of that day's session, or the next bar when it has none), {before: true} (older than
    the first bar: older bars needed) or {after: true, at: the last index} (later than the last bar). */
export function dateTarget(day, bars, interval){
  const n = bars ? bars.length : 0;
  if(!n || !/^\d{4}-\d{2}-\d{2}$/.test(String(day || ""))) return null;
  if(isDaily(interval)){
    const key = interval === "1d" ? day : bucketStart(day, interval);
    if(key < bars[0].time) return { before: true };
    if(key > bars[n - 1].time) return { after: true, at: n - 1 };
    return { at: Math.min(n - 1, firstAtOrAfter(bars, key)) };
  }
  const t0 = dayToEpoch(day), t1 = t0 + DAY_S;
  if(t1 <= bars[0].time) return { before: true };
  if(t0 > bars[n - 1].time) return { after: true, at: n - 1 };
  const i = firstAtOrAfter(bars, t0), j = firstAtOrAfter(bars, t1) - 1;
  return { at: j >= i ? Math.round((i + j) / 2) : Math.min(n - 1, i) };
}
/** The UTC second to ask older bars from so that day `day` can be centred: half a screen (`width` bars) before it,
    and as many more as wantsOlder keeps left of a view (half a screen, BACKFILL_BARS at least), with a tenth to spare
    for holidays, so the date centred does not ask for another chunk at once. */
export function dateTargetTs(day, interval, width = 100){
  const t = dayToEpoch(day);
  if(t == null) return null;
  return Math.max(EARLIEST_TS, Math.floor(t - DAY_S - (width / 2 + marginBars(width)) * 1.1 * barDays(interval) * DAY_S));
}
/** A logical range of the same width centred on bar `at` (n bars on the chart). */
export function centreOn(at, r, n){
  const w = r && fin(r.from) && fin(r.to) ? r.to - r.from : Math.min(100, n);
  return { from: at - w / 2, to: at + w / 2 };
}
