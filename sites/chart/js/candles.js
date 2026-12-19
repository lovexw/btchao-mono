/* ---------------- Yahoo chart result -> candle array (pure, no DOM) ----------------
   Item 1: weekly/monthly bars are stamped with their bucket start (Monday / the 1st, in the
   exchange's own time zone) and Yahoo's trailing "latest day" row is folded into the period bar.
   Item 2: the intraday shift and every date use the DST-aware exchange offset; bars keep `ts`.
   Item 17: a D/W/M bar also keeps its dividend factor `af` (adjclose / close) where it is not 1.
   Item 19: an intraday bar of an extended-hours answer carries `ext: "pre" | "post"` outside the
   regular session (extended.js markExtended; absent on regular bars and on every other answer). */
import { offsetFnFor, localDateStr, bucketStart, dateStr, dayToEpoch, IV_SECONDS, tradeDateRule, isUsMarketHoliday } from "./time.js";
import { adjFactor, sameBarFactor } from "./total-return.js";
import { markExtended, partStarts, extClassifier } from "./extended.js";

const DAILY = ["1d","1wk","1mo"];
const BUCKETED = ["1wk","1mo"];

/** Each bar is {time, open, high, low, close, volume, ts}: `time` is what the chart shows
    (exchange-local epoch seconds intraday, an exchange-local "YYYY-MM-DD" for D/W/M), `ts` is the
    raw UTC timestamp of the Yahoo row that opened the bar (item 2; for alerts, exports, drawings).
    The exchange offset is DST-aware (makeOffsetResolver over this response's timestamps).
    Item 17: `af` = Yahoo's adjclose / close of the row whose close the bar carries, present only
    when it is a number other than 1 (the bars stay as traded; total-return.js scales them for
    display). Intraday answers have no adjclose, so intraday bars never carry it. */
export function parseCandles(result, interval){
  // item 20: a ratio view's answer (compare-model.js ratioAnswer) carries its bars already parsed
  if(Array.isArray(result.parsed)) return result.parsed.map(b => ({ ...b }));
  return parseRows(result, interval).bars;
}
/** Final audit A10: the bar times (as parseCandles stamps them) the answer `result` holds a row of with no prices
    (Yahoo's empty row, every field null) and no bar: at 00:00 UTC Yahoo blanked BTC-USD's 5m rows 23:00-23:55 of the
    day that had just ended (2026-11-30, still empty at 00:30) and its 11-30 daily row (still empty at 04:15). Also the
    calendar date a future's evening row was moved off (parseCandles: the next trade date's bar) when no other row of
    it is left: that answer has no settled row of the day. A Set; empty for an already parsed answer. The bars on
    screen at those times are kept (history-model.js keepHeld). */
export function blankTimes(result, interval){
  if(!result || Array.isArray(result.parsed)) return new Set();
  // (an answer with every row priced and no evening row has none: no second parse of a long answer)
  const q = (result.indicators?.quote || [])[0] || {}, n = (result.timestamp || []).length;
  let empty = false;
  for(let i = 0; i < n && !empty; i++) empty = q.close?.[i] == null || q.open?.[i] == null || q.high?.[i] == null || q.low?.[i] == null;
  if(!empty && !(DAILY.includes(interval) && !result.eveningCut && eveningRow(result))) return new Set();
  return parseRows(result, interval).blank;
}
function parseRows(result, interval){
  const meta = result.meta || {};
  const ts = result.timestamp || [], q = (result.indicators?.quote||[])[0] || {};
  const adj = (result.indicators?.adjclose||[])[0]?.adjclose || null;
  const daily = DAILY.includes(interval), bucketed = BUCKETED.includes(interval);
  const offsetAt = offsetFnFor(meta, ts);
  const rmt = meta.regularMarketTime, lastIdx = ts.length - 1;
  const starts = daily ? [] : partStarts(meta);          // item 38 fix round 1: the grid starts anew there
  const rmtBucket = daily ? quoteBucket(meta, offsetAt, interval) : null;
  // final audit A10: a future's evening row (the next trade date's session, under today's calendar date)
  const evening = daily && !result.eveningCut ? eveningRow(result) : null;
  const out = [], blank = new Set();
  const timeOf = i => bucketed ? bucketStart(localDateStr(ts[i], offsetAt), interval)
                    : daily ? localDateStr(ts[i], offsetAt) : ts[i] + offsetAt(ts[i]);
  for(let i=0;i<ts.length;i++){
    let o=q.open?.[i], h=q.high?.[i], l=q.low?.[i], c=q.close?.[i];
    const trailing = bucketed && i === lastIdx && ts[i] === rmt;
    // final audit A3: Yahoo's D / W / M answer can end with today's row holding open, high, low and volume but
    // no close (TSLA 1y D, 2026-11-24 21:00 New York, hours after the bell). The row of the quote's own day
    // (or W / M bucket) then takes the quote's price as its close, so the chart does not end a day early.
    if(c == null && rmtBucket && o != null && h != null && l != null
       && bucketStart(localDateStr(ts[i], offsetAt), interval) === rmtBucket){
      c = meta.regularMarketPrice; h = Math.max(h, c); l = Math.min(l, c);
    }
    if(trailing && c != null) ({ o, h, l } = sanitizeTrailing(o, h, l, c));
    if(c==null || o==null || h==null || l==null){ if(Number.isFinite(ts[i])) blank.add(timeOf(i)); continue; }
    const v = q.volume?.[i]||0;
    // item 38: an intraday answer's live row goes onto the interval's grid (see liveRowStart). Final audit A10: the grid
    // is counted from the row before it, empty or not (at 00:00 UTC Yahoo's BTC-USD 5m range=1d answer was the 00:00 row
    // still empty and the live row at 00:00:45: with no bar before it the live row was kept as a bar of its own, beside
    // the 00:00 bar, and every later tick went to it), or from the session's start when it is the answer's first row
    if(!daily && i === lastIdx && o === c && h === c && l === c && !(v > 0)){
      const step = IV_SECONDS[interval], p = out[out.length-1];
      const at = liveRowStart(i > 0 ? ts[i-1] : gridStart(meta, ts[i], step), ts[i], step, starts);
      if(at != null && p && at === p.ts){ out[out.length-1] = mergeInto(p, c, c, c, c, 0); continue; }
      if(at != null && (!p || at + offsetAt(at) > p.time)){ out.push({ ...bar(at + offsetAt(at), c, c, c, c, v, at), live: true }); continue; }
    }
    const af = daily && adj ? adjFactor(adj[i], c) : null;
    let t = timeOf(i), rowTs = ts[i];
    // final audit A10: the evening row is the NEXT trade date's forming bar (TradingView's way): a D bar of that date
    // stamped at its local midnight (as Yahoo restamps the row after 00:00 New York), on W / M the trade date's bucket
    // (Sunday evening opens Monday's week, the last evening of a month the next month); the settled row of today's date
    // stays today's, and when the answer has none the day counts as blank (the one on screen is kept)
    const moved = !!evening && i === evening.index;
    let lack = null;
    if(moved){
      // final audit A10b: on D the calendar date the row moved off is blank only when it is a trade date of the future (a
      // weekday that is not a US exchange holiday: Yahoo has no futures bar of those, time.js isUsMarketHoliday, as
      // alerts-model.js and chart.js take them): Sunday's evening row comes under Sunday's date, a day no settled row is
      // ever sent of, and a month ending on a Sunday (2027-01-31) or on Memorial Day (2027-05-31) was `short` for
      // lackBucket all evening (no bar of the month, its daily rows asked every 30 minutes). W / M keep the bucket blank:
      // an answer with no row of it keeps the one held (keepHeld)
      if(bucketed || tradesOnDay(t)) blank.add(t);
      const mid = dayToEpoch(evening.day), t0 = t;
      rowTs = mid - offsetAt(mid);
      t = bucketed ? bucketStart(evening.day, interval) : evening.day;
      // fix round 1: on W / M the calendar bucket the row left that has no row of its own (CL=F M at 23:11 on the month's
      // last evening: September, October and the evening's row, no November) is named on the moved bar (`lack`): the
      // loader builds it from that bucket's daily bars (askLack: one request, as item 18's fill); a held one stays
      if(bucketed && t0 !== t && out[out.length - 1]?.time !== t0) lack = t0;
    }
    if(lack){
      const b = bar(t, o, h, l, c, v, rowTs, af);
      if(evening.day > firstWeekday(t)) b.partial = evening.day;
      b.lack = lack;
      out.push(b);
      continue;
    }
    const prev = out[out.length-1];
    if(prev && prev.time === t){
      // Yahoo appends a row stamped regularMarketTime holding only the latest day's OHLCV after
      // the period row. Fold it in rather than replace or drop: for a closed equity day the
      // period row already contains that day (the fold is a no-op), but for crypto, FX or a
      // session in progress the period row stops at the previous day and this row is the only
      // one carrying today's range and the live close.
      if(trailing){ out[out.length-1] = foldTrailing(prev, o, h, l, c, v, af); continue; }
      if(!daily && ts[i] !== prev.ts){ out[out.length-1] = mergeInto(prev, o, h, l, c, v); continue; }  // see below
      out[out.length-1] = bar(t, o, h, l, c, v, rowTs, af);
    }
    else if(trailing){
      // item 18 (the deferred piece of item 1): Yahoo sent no period row for this W/M bucket (GC=F and CL=F M,
      // 2026-11-14 and 2026-11-26: November held only that day), so the trailing row is the whole bar. When its
      // day is later than the bucket's first weekday the bar lacks the days before: `partial` names its one day,
      // and the loader completes it from one daily request (fillBucket)
      const b = bar(t, o, h, l, c, v, rowTs, af), d = moved ? evening.day : localDateStr(ts[i], offsetAt);
      if(d > firstWeekday(t)) b.partial = d;
      out.push(b);
    }
    else if(prev && !daily && t < prev.time){
      // Repeated local hour when clocks fall back (a 24h market in a DST zone): the shifted
      // time repeats or goes backwards. The chart needs strictly ascending times, so the row is
      // merged into the bar before it instead of overwriting or reordering anything.
      out[out.length-1] = mergeInto(prev, o, h, l, c, v);
    }
    else out.push(bar(t, o, h, l, c, v, rowTs, af));
  }
  // item 19: an extended-hours answer (EXT on) marks its pre-market / after-hours bars `ext`
  if(!daily) markExtended(out, meta, offsetAt);
  for(const b of out) blank.delete(b.time);                // (a bucket another row of it made a bar of is not blank)
  return { bars: out, blank };
}
/* Final audit A10: where the grid of an answer whose first row is Yahoo's live row starts: the latest start of its
   current pre-market or regular session at or before UTC second `t` (a coin's day at 00:00 UTC, a stock's 09:30, a
   future's day at 00:00 New York), else `t` floored to the interval in UTC. */
function gridStart(meta, t, step){
  let from = null;
  const cur = meta?.currentTradingPeriod || {};
  for(const k of ["pre", "regular"]){ const s = cur[k]?.start; if(Number.isFinite(s) && s <= t && (from == null || s > from)) from = s; }
  return from ?? t - ((t % step) + step) % step;
}
/** Final audit A10: in the first minutes of a coin's day (00:00 UTC) Yahoo's daily answer can end with the new day's
    row carrying the day before's open, high and low with the live close (2026-12-01 00:00:53: the 11-30 row empty, a
    12-01 row O 59,953.66 H 60,465.05 L 57,814.59 = 11-30's; gone by 00:30). A new day never opens with the day before's
    extremes: such a last bar of `fresh` (parsed 1d bars of a CRYPTOCURRENCY meta) whose open is exactly the day before's
    and whose range covers it (the day before: the answer's own bar of it, else the latest bar of `held`, the bars on
    screen, before it) becomes a `live` bar of its close alone, the new day's last trade as far as the answer says
    (mergeLive widens the forming bar with it; Yahoo's own row replaces it once it sends one). -> a new array, or
    `fresh` itself. */
export function uncarryDay(fresh, held, meta, interval){
  const n = fresh?.length || 0, b = n ? fresh[n - 1] : null;
  if(interval !== "1d" || meta?.instrumentType !== "CRYPTOCURRENCY" || !b || b.live || typeof b.time !== "string") return fresh;
  let p = n > 1 ? fresh[n - 2] : null;
  for(let i = (held?.length || 0) - 1; i >= 0; i--){
    const h = held[i];
    if(h && typeof h.time === "string" && h.time < b.time){ if(!p || h.time > p.time) p = h; break; }
  }
  if(!p || b.open !== p.open || !(b.high >= p.high) || !(b.low <= p.low)) return fresh;
  const out = fresh.slice();
  out[n - 1] = { time: b.time, open: b.close, high: b.close, low: b.close, close: b.close, volume: 0, ts: b.ts, live: true };
  return out;
}
/** Final audit A10: a FUTURE's daily (D / W / M) answer whose last row is its evening session's (the same test as
    period-ref.js withoutEveningRow: the quote's exchange-local time at or after the trade-date rule's open, CL=F from
    18:00 New York, and the last row of the quote's calendar date). Yahoo sends that session under TODAY's date until it
    restamps it around 00:00 New York: at 18:08 on Mon 2026-11-30 CL=F's 1d answer held ONE 11-30 row with the
    evening's values (O 82.55 H 82.66 L 82.50 C 82.54 V 60, Monday's settled row O 83.45 H 84.85 L 82.28 gone), at 23:11
    the settled 11-30 row and a row stamped at the quote's time (04:03:30 UTC, still 11-30 in New York). -> {index (that
    row), day: the next trade date "YYYY-MM-DD" (nextTradeDay: a weekend or a US exchange holiday skipped)}, or null. */
export function eveningRow(result){
  const meta = result?.meta || {}, ts = result?.timestamp, n = ts?.length || 0, rmt = meta.regularMarketTime;
  const rule = tradeDateRule(meta);
  if(!rule || rule.open == null || !n || !Number.isFinite(rmt)) return null;
  const off = offsetFnFor(meta), localS = t => t + off(t);      // (two lookups: no resolver over the whole answer)
  const tod = ((localS(rmt) % 86400) + 86400) % 86400;
  if(tod < rule.open) return null;
  const today = Math.floor(localS(rmt) / 86400);
  if(Math.floor(localS(ts[n - 1]) / 86400) !== today) return null;
  return { index: n - 1, day: dateStr(nextTradeDay(today) * 86400) };
}
/** Final audit A10b: is "YYYY-MM-DD" `day` a trade date of an American exchange's future (eveningRow's instruments): a
    Monday-to-Friday day that is not a US exchange holiday. */
function tradesOnDay(day){
  const t = dayToEpoch(day);
  return t == null || tradesOnDayNum(Math.floor(t / 86400));
}
/** tradesOnDay of exchange-local day number `n` (days since 1970-01-01). */
function tradesOnDayNum(n){
  const dow = ((n + 4) % 7 + 7) % 7;                       // 0 = Sunday (1970-01-01 was a Thursday)
  return dow !== 0 && dow !== 6 && !isUsMarketHoliday(n * 86400);
}
/** The trade date after exchange-local day number `n` (days since 1970-01-01): the next Monday-to-Friday day that is not
    a US exchange holiday (tradesOnDay). Final audit A10b fix round 1: was a Saturday or Sunday rolled to Monday only, so
    the session of the evening before a holiday (Sun 2027-05-30 18:00, Memorial Day next) was dated the holiday, which
    CME dates to the day after it (Tue 06-01): on D a bar of Memorial Day, on M May's bar the evening's prices (its close
    81 for Friday's settlement 75.6) all evening; the same on the evenings before MLK, Presidents' and Labor Day and the
    Wednesday before Thanksgiving. */
function nextTradeDay(n){
  let next = n + 1;
  for(let i = 0; i < 7 && !tradesOnDayNum(next); i++) next++;
  return next;
}
/** Final audit A10 fix round 1: the trade date ("YYYY-MM-DD") a price at UTC second `t` belongs to, for an instrument of
    meta `meta` ({instrumentType, exchangeTimezoneName, gmtoffset}; `offsetAt` its exchange-local offset): the
    exchange-local calendar date, except a future's evening session (time.js tradeDateRule's open: CL=F from 18:00 New
    York), which is the NEXT trade date (a weekend or a US exchange holiday skipped): the date eveningRow moves Yahoo's evening row to.
    The day a live price updates or opens in the daily bars of the Performance and Portfolio tabs and the alerts (at
    23:40 New York on Mon 2026-11-30 CL=F's 83.58 is Tuesday's, the history's last bar). Null without a time. */
export function quoteTradeDay(meta, t, offsetAt = offsetFnFor(meta || {})){
  if(!Number.isFinite(t)) return null;
  const local = t + (offsetAt(t) || 0), day = Math.floor(local / 86400);
  const rule = tradeDateRule({ ...(meta || {}), regularMarketTime: t });
  return dateStr((rule && rule.open != null && local - day * 86400 >= rule.open ? nextTradeDay(day) : day) * 86400);
}
/* final audit A3: the exchange-local day (D) or W / M bucket of the meta's quote, when the meta has a usable
   price and time; else null (no close is taken from it). */
function quoteBucket(meta, offsetAt, interval){
  const p = meta.regularMarketPrice, t = meta.regularMarketTime;
  if(!(typeof p === "number" && isFinite(p) && p > 0) || !Number.isFinite(t)) return null;
  return bucketStart(localDateStr(t, offsetAt), interval);
}
/* a parsed bar; `af` only when there is a factor (item 17) */
function bar(time, open, high, low, close, volume, ts, af){
  const b = {time, open, high, low, close, volume, ts};
  if(af != null) b.af = af;
  return b;
}

/** Item 18: the first Monday-to-Friday day on or after `day` ("YYYY-MM-DD"): a W/M bucket's first possible
    trading day (a holiday on it only costs one daily request that changes nothing). */
export function firstWeekday(day){
  const t = Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10)) / 1000;
  const dow = new Date(t * 1000).getUTCDay();
  return dow === 0 ? dateStr(t + 86400) : dow === 6 ? dateStr(t + 2 * 86400) : day;
}
/** Item 18: a W/M bar Yahoo's trailing row made alone (`b.partial` = the one day it holds) completed from the
    same symbol's daily bars `daily` (parsed 1d bars): first open, highest high, lowest low and summed volume of
    the bucket's days before that day, then that day's row (its close, which is the bar's: its factor `af` too).
    The bar keeps `fill` = those earlier days ({open, high, low, volume, ts, upTo: the trailing day}), so a live
    tick of the same day completes its new trailing bar with refill() and no request. `b` itself when `daily`
    holds none of those days. */
export function fillBucket(b, daily, interval){
  if(!b || !b.partial || !Array.isArray(daily)) return b;
  const days = daily.filter(d => d && typeof d.time === "string" && d.time >= b.time && d.time < b.partial
                                   && bucketStart(d.time, interval) === b.time);
  if(!days.length) return b;
  let high = -Infinity, low = Infinity, volume = 0;
  for(const d of days){ high = Math.max(high, d.high); low = Math.min(low, d.low); volume += d.volume || 0; }
  return refill(b, { bucket: b.time, open: days[0].open, high, low, volume, ts: days[0].ts, upTo: b.partial });
}
/** Final audit A10 fix round 1: the W / M bar of bucket `bucket` ("YYYY-MM-DD", its first day) built whole from daily bars
    `daily` (parsed 1d: a future's evening is already the next trade date's): first open, highest high, lowest low, last
    close (and its dividend factor), summed volume, the first day's ts. Null when `daily` holds none of its days. (A
    bucket Yahoo's W / M answer sent no row of, named by a moved evening bar's `lack`.) */
export function wholeBucket(daily, bucket, interval){
  const days = (Array.isArray(daily) ? daily : []).filter(d => d && typeof d.time === "string" && !d.live && bucketStart(d.time, interval) === bucket);
  if(!days.length) return null;
  let high = -Infinity, low = Infinity, volume = 0;
  for(const d of days){ high = Math.max(high, d.high); low = Math.min(low, d.low); volume += d.volume || 0; }
  const last = days[days.length - 1];
  return bar(bucket, days[0].open, high, low, last.close, volume, days[0].ts, last.af ?? null);
}
/** Final audit A10 fix round 2: the bar of lacking bucket `bucket` from Yahoo's DAILY answer `result` (a v8 result of
    interval 1d), for a W / M chart (`interval`): {bar: wholeBucket's (null: no day of it), short: a day of the bucket is
    blank in the answer}. In Yahoo's one-row evening shape (CL=F 1d at 18:08 on Mon 2026-11-30: one 11-30 row holding
    the evening, Monday's settled row gone) the settled day is not in the answer (parseCandles moves that row to Tuesday
    and counts 11-30 blank): November built from it would lack Monday (C 83.20 = Friday's, H 83.70 without Monday's
    84.85), so then `bar` is null and `short` true (the loader asks again later and puts nothing meanwhile). */
export function lackBucket(result, bucket, interval){
  if(!result || Array.isArray(result.parsed)) return { bar: null, short: false };
  const { bars, blank } = parseRows(result, "1d");
  for(const d of blank) if(typeof d === "string" && bucketStart(d, interval) === bucket) return { bar: null, short: true };
  return { bar: wholeBucket(bars, bucket, interval), short: false };
}
/** Item 18: bar `b` (a trailing-row-only W/M bar of day `base.upTo`) on top of the earlier days `base`. */
export function refill(b, base){
  const out = { ...b, open: base.open, high: Math.max(base.high, b.high), low: Math.min(base.low, b.low),
                volume: (base.volume || 0) + (b.volume || 0), ts: base.ts, fill: base };
  delete out.partial;
  return out;
}
/** Item 18: the earlier days to complete `b` with: `base` when it is of b's bucket and day, else null. */
export const fillFor = (b, base) => !!b && !!b.partial && !!base && base.upTo === b.partial && base.bucket === b.time ? base : null;

/** Combine a later row into an existing bar: keep time/ts/open, widen high/low, take its close, add volume.
    (Intraday only: such rows have no dividend factor.) */
export function mergeInto(prev, o, h, l, c, v){
  return { time: prev.time, open: prev.open, high: Math.max(prev.high, h), low: Math.min(prev.low, l),
           close: c, volume: (prev.volume||0) + (v||0), ts: prev.ts };
}

/** Yahoo's trailing regularMarketTime row can carry only a real close: for ^TNX its open, high
    and low are 0 (fix round 2). Treat a non-positive or non-finite o/h/l as missing and use the
    close, so the fold never pulls a W/M low to zero and a kept new-bucket bar is never 0/0/0/c. */
export function sanitizeTrailing(o, h, l, c){
  const ok = v => typeof v === "number" && isFinite(v) && v > 0;
  return { o: ok(o) ? o : c, h: ok(h) ? h : c, l: ok(l) ? l : c };
}

/** Fold Yahoo's trailing one-day row into the W/M period bar: keep the period's time and open,
    widen high/low, take the trailing close. Its volume is added only when the period row does
    not already contain that day (same close and range inside the period's = already covered).
    Item 17: the bar's dividend factor is the trailing row's (`af`, null = 1), the factor of the
    close it now carries. */
export function foldTrailing(prev, o, h, l, c, v, af = null){
  const covered = c === prev.close && h <= prev.high && l >= prev.low;
  const b = { time: prev.time, open: prev.open, high: Math.max(prev.high, h), low: Math.min(prev.low, l),
              close: c, volume: (prev.volume||0) + (covered ? 0 : v), ts: prev.ts };
  if(af != null) b.af = af;
  return b;
}

/** Item 38: Yahoo ends an intraday answer with a live row: the last trade alone (open = high = low = close,
    no volume), stamped with its second (22:11:53 after the 22:10 bar of a 5-minute chart). Drawn as it
    comes it was a bar of its own, and every 10-second tick of a coin, a future or an after-hours stock
    appended another one; a bar opens on the interval's grid, which is what the countdown to its close
    counts. -> the `ts` of the bar such a row belongs to: the bar before it (`prevTs`) while that one's
    interval lasts, else the grid's bar that has begun since; null for a row that is on the grid (an
    ordinary bar) or an unknown interval. The grid is counted from the bar before it, so 60-minute bars
    keep their half hours, and anew from a part of the day that began since (`starts`, fix round 1: with
    extended hours the 09:00 bar ends at 09:30 and the 15:30 one at 16:00). A bar made of such a row
    alone carries `live`: it knows the last trade only, so on a live tick it joins the forming bar on
    screen (mergeLive) until Yahoo's own row of it comes. */
export function liveRowStart(prevTs, ts, step, starts = []){
  if(!(step > 0) || !(ts > prevTs)) return null;
  let from = prevTs;
  for(const s of starts) if(s > from && s <= ts) from = s;
  const into = (ts - from) % step;
  return into === 0 ? null : ts - into;
}

/** Item 38 fix round 2: the last trade of an answer that ends with such a live row: {ts (s), part: "pre" |
    "regular" | "post"}; else null (no such row, or one on the grid: a bar's time, not a trade's). The bar
    it is folded into keeps the bar's own time, and the meta's regularMarketTime stops at the close. */
export function liveTrade(result, interval){
  const ts = result?.timestamp || [], q = (result?.indicators?.quote || [])[0] || {}, i = ts.length - 1, c = q.close?.[i];
  if(c == null || q.open?.[i] !== c || q.high?.[i] !== c || q.low?.[i] !== c || q.volume?.[i] > 0) return null;
  let p = i - 1;
  while(p >= 0 && q.close?.[p] == null) p--;
  const meta = result.meta || {};
  if(liveRowStart(ts[p], ts[i], IV_SECONDS[interval], partStarts(meta)) == null) return null;       // (none of a daily interval; none without a bar before it)
  return { ts: ts[i], part: extClassifier(meta)?.(ts[i]) || "regular" };
}

/** Range to request on a live refresh. Wide enough that W/M responses contain the period row
    (range=5d&interval=1mo returns only the one-day duplicate row).
    Item 19: intraday with extended hours is "1d" too (the plan said 5d): range=1d with
    includePrePost returns the whole last session from the pre-market open to the after-hours
    close (AAPL 5m on Sunday 2026-11-15: Friday 04:00-19:59, 193 rows, 13 KB; 5d is 889 rows,
    57 KB, and 1m 5d about 4,800 rows on every 10 s regular-hours poll). A live merge only needs the
    bars at or after the last one on screen, nothing trades between 20:00 and 04:00, and a gap
    longer than a session is a quiet full reload (staleness.js chartAction). The `prepost`
    argument stays in the signature for the callers; it no longer changes the range. */
export function liveRangeFor(interval, prepost=false){   // eslint-disable-line no-unused-vars
  if(interval === "1wk") return "1mo";
  if(interval === "1mo") return "3mo";
  if(DAILY.includes(interval)) return "5d";
  return "1d";
}

/** Item 49: true when a live answer brings nothing new for the bars on screen: the same
    meta.regularMarketTime, no bar after the last loaded one, and the last loaded bar unchanged
    (OHLCV, ts and, item 17, its dividend factor within float noise: total-return.js
    sameBarFactor). Then the tick skips the merge, the indicators and the repaint; only the feed's
    "last update" moves (recorded when the answer arrived). Bars before the last one are ignored,
    exactly as mergeLive ignores them. */
export function sameLiveTick(cs, fresh, shownMeta, meta){
  if(!cs || !cs.length) return false;
  if((shownMeta?.regularMarketTime ?? null) !== (meta?.regularMarketTime ?? null)) return false;
  const last = cs[cs.length - 1];
  for(const b of fresh || []){
    if(b.time < last.time) continue;
    if(b.time > last.time) return false;
    if(b.live){ if(b.close !== last.close) return false; continue; }      // item 38: the forming bar's last trade again
    if(b.open !== last.open || b.high !== last.high || b.low !== last.low || b.close !== last.close
       || (b.volume || 0) !== (last.volume || 0) || b.ts !== last.ts || !sameBarFactor(b, last)) return false;
  }
  return true;
}

/** Item 50: the fields of a chart meta that describe the requested window, not the market.
    chartPreviousClose is the close before the LOADED range (the Baseline base level, the legend's
    first-bar change, the header change on a 1d range); a live tick asks for a shorter range
    (liveRangeFor), so its value differs. */
export const RANGE_META_FIELDS = ["chartPreviousClose", "range", "dataGranularity", "validRanges", "tradingPeriods"];
/** A live tick's meta without RANGE_META_FIELDS, to merge into the meta on screen: that meta keeps
    describing the range it was loaded for, so a cached copy of the view (item 50) paints exactly
    what a fresh load of it shows. The market fields (price, quote time, session) are kept. */
export function liveMeta(meta){
  const m = { ...(meta || {}) };
  for(const k of RANGE_META_FIELDS) delete m[k];
  return m;
}

/** Item 51: bar time -> index in `bars`, for the crosshair (one Map lookup instead of a scan).
    chart.js rebuilds it with every data load (setData, which item 18's prepend goes through too)
    and adds the bars a live tick appends. */
export function timeIndex(bars){
  const m = new Map();
  for(let i = 0; i < bars.length; i++) m.set(bars[i].time, i);
  return m;
}

/** Merge freshly parsed bars into the loaded array in place. Only bars at or after the last
    loaded bar are applied (an equal time replaces it, a later one appends). Returns the
    applied bars in order, for series.update(). */
export function mergeLive(cs, fresh){
  if(!cs.length) return [];
  const lastTime = cs[cs.length-1].time, applied = [];
  for(const b of fresh){
    if(b.time < lastTime) continue;
    const prev = cs[cs.length-1];
    let put = b;
    if(b.time === prev.time){
      // item 38: the last trade alone: the forming bar keeps its open and widens
      if(b.live) put = { ...prev, high: Math.max(prev.high, b.high), low: Math.min(prev.low, b.low), close: b.close };
      cs[cs.length-1] = put;
    }
    else if(b.time > prev.time) cs.push(b);
    else continue;
    applied.push(put);
  }
  return applied;
}
