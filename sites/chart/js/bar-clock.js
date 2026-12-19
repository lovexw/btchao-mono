/* ---------------- item 38: when the bar now forming closes (pure, no DOM, no timer) ----------------
   Built on item 49's sessions (market.js: which part of the day a symbol is in and where that part
   begins and ends, half days included) and item 2's exchange offsets (time.js, DST-aware):
   - stocks, ETFs, indices: an intraday bar is counted from the open of the part of the day it is in
     (60-minute bars run 9:30, 10:30, ... and the last one closes with the session at 16:00); the
     pre-market and after hours only while extended-hours bars are shown, of a symbol that has them (an
     index's day has a pre and a post part too, with no bars in them). A daily bar closes with the
     regular session, and only then is there anything to count ("during the session").
   - crypto, FX, futures: bars sit on the exchange's clock (Yahoo stamps them so); a daily bar runs
     from local midnight to the next (a coin: UTC; FX: London). FX's last bar of the week ends with
     Friday's close in New York. Futures trade from 18:00 to 17:00 New York: no bar runs over that
     hour's break (its daily bar closes at 17:00), and nothing is forming during it.
   - W and M bars, a closed market, a session nothing is known about: null (no countdown).
   `now` is the moment the bars have come to (scale.js barsNow): the data source's clock, less the feed's
   delay (feedDelay): a bar of a feed ten minutes late opens on the chart ten minutes late. Fix round 2:
   how late that is, the trades seen tell (noteTrade). After the close (by the clock itself: `real`) a chart
   of the regular session alone has a countdown only for a feed seen to be late while that session was on
   (`since`): a trade first seen after the bell may be old for any reason. */
import { IV_SECONDS, tzOffsetAt } from "./time.js";

const DAY = 86400, NY = "America/New_York";
const fin = Number.isFinite;
/** The futures' daily break, seconds after New York midnight. */
export const FUTURES_BREAK = Object.freeze({ from: 17 * 3600, to: 18 * 3600 });
const offAt = (t, tz, fallback) => { const o = tz ? tzOffsetAt(t, tz) : null; return o == null ? fallback : o; };
/** UTC seconds of local wall-clock second `loc` in `tz` (`off`: the offset near it). */
const utcOf = (loc, tz, off) => loc - offAt(loc - off, tz, off);

/** When (ms) the bar of `interval` that is forming at `now` (ms) closes, or null when none is.
    session: market.js classifySession's answer for the symbol at that moment; ext: extended-hours bars
    are shown; meta: the chart meta (its exchange's time zone; whether it has extended hours); real, since
    (ms): the data source's clock itself (default `now`: a feed that is not late) and when the first of the
    trades that tell the feed's delay was seen (null: none). */
export function barCloseAt({ interval, ext = false, session, meta = null, now, real = now, since = null }){
  const daily = interval === "1d", step = IV_SECONDS[interval];
  if(!session || !fin(now) || (!daily && !step)) return null;
  const st = session.state;
  if(session.kind === "exchange"){
    const { from, until } = session, extBars = !daily && ext && meta?.hasPrePostMarketData !== false;
    if(!fin(from) || !fin(until) || now < from || now >= until) return null;
    if(!(st === "regular" || (extBars && (st === "pre" || st === "post")))) return null;
    if(st === "regular" && !extBars && real >= until && !(fin(since) && since < until)) return null;
    if(daily) return until;
    const len = step * 1000;
    return Math.min(from + (Math.floor((now - from) / len) + 1) * len, until);
  }
  if(st !== "regular") return null;                        // FX and futures over the weekend, unknown
  const t = now / 1000, tz = meta?.exchangeTimezoneName || null;
  const off = offAt(t, tz, meta?.gmtoffset || 0), loc = t + off;
  let close = daily ? utcOf((Math.floor(loc / DAY) + 1) * DAY, tz, off) : (Math.floor(loc / step) + 1) * step - off;
  if(session.kind === "future"){
    const o = offAt(t, NY, -18000), l = t + o, mid = Math.floor(l / DAY) * DAY, tod = l - mid;
    const end = utcOf(mid + FUTURES_BREAK.from + (tod >= FUTURES_BREAK.to ? DAY : 0), NY, o);
    close = daily ? end : Math.min(close, end);            // during the break: in the past, so none
  }
  if(session.kind !== "crypto" && fin(session.until)) close = Math.min(close, session.until / 1000);
  return close > t ? close * 1000 : null;
}

/** Fix round 2: how many of the newest trades the age is taken from, and how far ahead of the clock (ms)
    one is still believed. */
export const LATE_KEEP = 20, AHEAD_MAX = 60000;
/** Fix round 2: what the trades seen tell of how late a feed is. A trade `ts` (s) of `part` of the day
    ("pre" | "regular" | "post") was in hand at `at` (ms): the feed is no later than its age then, however
    long ago the last trade is by now (a close, a stock nobody trades after hours). Of the newest trades
    only (each poll's, when there is a newer one), and of one part of the day: a feed may come in real
    time until the bell and fifteen minutes late after it.
    -> {ts, part, ages, age: the least of them (ms), since: when the first of them was seen (ms)}, or
    `late` itself when the trade tells nothing new. */
export function noteTrade(late, ts, part, at){
  if(!fin(ts) || !fin(at) || ts * 1000 > at + AHEAD_MAX || (late && ts <= late.ts)) return late || null;
  const same = late && late.part === part, ages = [...(same ? late.ages : []), at - ts * 1000].slice(-LATE_KEEP);
  return { ts, part, ages, age: Math.min(...ages), since: same ? late.since : at };
}

const DELAY_STEP = 5 * 60000, DELAY_SLACK = 30000;
/** How late (ms) a feed's bars come: the delay its quote declares (market.js delayMs: the pill's), or, when
    its trades were seen at a lesser `age` (ms: noteTrade), the steps of five minutes that age leaves
    (feeds are late by whole ones; a feed that is real time after all: 0), and never more than the age
    itself, so the moment the bars have come to is never before a trade shown. No trade seen, or only
    older ones: the declared delay stands. */
export function feedDelay(declared, age){
  if(!(declared > 0)) return 0;
  if(!fin(age)) return declared;
  const a = Math.max(0, age);
  return Math.min(declared, a, Math.floor((a + DELAY_SLACK) / DELAY_STEP) * DELAY_STEP);
}

const PARTS = ["pre", "regular", "post"];
/** Final audit A3: the moment (ms) a feed's bars have come to when the data source's clock reads `real`, with the
    session then (`sessionAt(t)`: market.js classifySession for the symbol at t): {t, session}, or null when nothing the
    chart shows is forming. By the trades seen (`late`: noteTrade, feedDelay), with one exception: a feed seen in real
    time in one part of the day (pre / regular / post) while its quote declares a delay (`declared`, ms) can turn late
    at the bell (a stock in real time until 16:00 and fifteen minutes late after it), so its trades tell nothing of
    the next part: that part's bars come as late as declared until a trade of its own is seen, and while the moment
    the declared delay gives is still in the part before (whose bars are all on the chart already) there is none. A
    feed seen late keeps its delay across the bell, as before. */
export function barsMoment({ real, declared = 0, late = null, sessionAt }){
  const t = real - feedDelay(declared, late?.age), session = sessionAt(t);
  if(!(declared > 0) || !late || t !== real || session?.kind !== "exchange" || !PARTS.includes(session.state)
     || session.state === late.part) return { t, session };
  const t2 = real - declared, s2 = sessionAt(t2);
  return s2?.state === session.state ? { t: t2, session: s2 } : null;
}

const p2 = n => String(n).padStart(2, "0");
/** "04:59", "1:02:03" (hours without a leading zero); never negative. Whole seconds, rounded down:
    the last second of a bar reads 00:00 and the next tick is the new bar's. */
export function countdownText(ms){
  const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600);
  const mmss = `${p2(Math.floor(s % 3600 / 60))}:${p2(s % 60)}`;
  return h ? `${h}:${mmss}` : mmss;
}
/** How long (ms) until the next whole second of the countdown to `closeAt`, plus a little so that the
    timer never lands just before it. */
export const nextTick = (closeAt, now) => { const r = (closeAt - now) % 1000; return (r > 0 ? r : 1000) + 5; };
