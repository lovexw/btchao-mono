/* ---------------- final audit A6: the higher-timeframe bars of the prior-period levels (pure) ----------------
   The previous day's lines and the pivot points (item 36) read the prior period's high, low and close from the DAILY
   bars on an intraday chart and from the MONTHLY bars on a weekly one, as TradingView's pivots read request.security
   of the higher timeframe (its "Use Daily-based Values", on by default): the official close and a future's settlement,
   the daily bar's own extremes, the months of the monthly bars. The loader (js/loader.js askPeriods) asks one request
   per symbol and interval (held for every chart of that symbol: a layout's cells share it) and hands the bars to each
   chart's view (setPeriodRef); the trackers read them through calcParams' ctx.ref (indicators.js periodLookup). Until
   they come, or without a feed, the chart's own bars give the levels, as before.
   This module says which bars a chart needs, how far back, with which Yahoo range, and when to ask again:
   - a new trade date (the chart's newest bar is of a unit after the newest row and after the one it was last asked
     for): the newest daily bar is not final until a later one exists, so the day that just ended is asked again;
   - a chart whose first bar is older than the rows reach (history put in front, item 18): a wider range;
   - the rows lack the period the chart's own bars hold before the newest one (a daily row Yahoo sends empty for a
     while: BTC-USD's for 11-29 at 03:54 UTC on 11-30): again after LACK_RETRY_MS;
   - a failed request (or a copy the server served stale): again after RETRY_MS, never in a loop;
   (fix round 2: the two retries are asked by a timer of the loader's own when they come due, loader.js armPeriodRetry:
   a closed market's chart polls nothing that would ask them;)
   - (fix round 1) a W chart whose dividend factors moved since the monthly rows were asked (a dividend went ex: the
     rows' total-return basis is the old one, refBasis): once.
   Fix round 1: a future's daily answer during its evening session ends with the next trade date's forming row under
   today's calendar date (withoutEveningRow), which would replace today's settled row: it is left out. */
import { offsetFnFor } from "./time.js";
import { trFactor, FACTOR_TOL } from "./total-return.js";

/** The periods by length. */
export const PER_RANK = Object.freeze({ day: 0, week: 1, month: 2, year: 3 });
/** A failed request (or a stale copy) is asked again after this. */
export const RETRY_MS = 2 * 60 * 1000;
/** Rows that lack a period the chart's own bars hold are asked again after this. */
export const LACK_RETRY_MS = 30 * 60 * 1000;
/** Yahoo's ranges with the days they cover at least, shortest first, per interval of the rows ("max" is asked as the
    history's window, period1=EARLIEST_TS: history-model.js spanWindow; range=max sends 3-month rows for 1mo). */
export const REF_RANGES = Object.freeze({
  "1d": [["3mo", 89], ["6mo", 180], ["1y", 365], ["2y", 730], ["5y", 1826], ["10y", 3652], ["max", Infinity]],
  "1mo": [["2y", 730], ["5y", 1826], ["10y", 3652], ["max", Infinity]],
});
const DAILY = ["1d", "5d", "1wk", "1mo", "3mo"];

/** The unit of the rows a chart of `interval` reads its prior periods from: "day" (an intraday chart: the daily bars),
    "month" (a weekly chart: the monthly bars), or null (D and M: its own bars are those bars already). */
export const refUnit = interval => !interval ? null : !DAILY.includes(interval) ? "day" : interval === "1wk" ? "month" : null;
/** The rows' interval for a unit. */
export const refInterval = unit => unit === "day" ? "1d" : unit === "month" ? "1mo" : null;
/** Can rows of `unit` give period `per`? (A week is no whole number of months: W's weekly pivots are its own bars.) */
export const refServes = (per, unit) => unit != null && PER_RANK[per] != null && PER_RANK[per] >= PER_RANK[unit] && !(unit === "month" && per === "week");

const dayOf = t => typeof t === "string" ? Date.UTC(+t.slice(0, 4), +t.slice(5, 7) - 1, +t.slice(8, 10)) / 86400000 : Math.floor(t / 86400);
/** UTC seconds the rows must reach back to for a chart whose first bar is at `firstTime` (exchange-local seconds or
    "YYYY-MM-DD") with periods `per`: a week before the start of the period before the first bar's (so that period is
    whole in the rows, and never the rows' first period, which periodLookup does not count). */
export function refReach(firstTime, per){
  const n = dayOf(firstTime);
  if(!Number.isFinite(n)) return null;
  const d = new Date(n * 86400000), y = d.getUTCFullYear(), m = d.getUTCMonth();
  let start;
  if(per === "year") start = Date.UTC(y - 1, 0, 1) / 86400000;
  else if(per === "month") start = Date.UTC(y, m - 1, 1) / 86400000;
  else if(per === "week") start = n - ((n + 3) % 7 + 7) % 7 - 7;          // the Monday before the first bar's week's
  else start = n - 7;
  return (start - 7) * 86400;
}
/** The shortest Yahoo range of rows of `interval` reaching back to UTC second `fromS` at UTC second `nowS`:
    {range, reachS (what it reaches back to)}. */
export function refRange(interval, fromS, nowS){
  const list = REF_RANGES[interval] || REF_RANGES["1d"];
  const days = Number.isFinite(fromS) ? (nowS - fromS) / 86400 : Infinity;
  const [range, d] = list.find(([, n]) => n >= days) || list[list.length - 1];
  return { range, reachS: d === Infinity ? -Infinity : nowS - d * 86400 };
}
/** Should the rows of a chart's `need` ({last: the chart's newest unit key, from: refReach, lack, basis (W: refBasis of
    its bars)}) be asked now, given what is held for its symbol (`e`: {ref, newest (the rows' newest unit key),
    askedFor, reachS, at, inflight, failedAt, basis (the asking chart's, when they were asked)} | undefined) at
    `nowMs`? -> the reason ("none", "reach", "day", "basis", "lack") or null. */
export function refDue(e, need, nowMs){
  if(!need) return null;
  if(!e) return "none";
  if(e.inflight) return null;
  if(e.failedAt != null && nowMs - e.failedAt < RETRY_MS) return null;
  if(!e.ref) return "none";
  if(need.from != null && e.reachS != null && e.reachS > need.from) return "reach";
  if(need.last != null && (e.newest == null || need.last > e.newest) && (e.askedFor == null || need.last > e.askedFor)) return "day";
  if(need.basis != null && e.basis != null && need.basis !== e.basis) return "basis";
  if(need.lack && nowMs - (e.at ?? 0) >= LACK_RETRY_MS) return "lack";
  return null;
}
/** Fix round 1: where a chart's raw D / W / M bars `bars` stand on Yahoo's dividend factors: the time of the newest bar
    whose factor is not 1 ("" when none). Yahoo's factors are relative to the newest close when an answer was made, so
    this moves only when a dividend goes ex (every bar before it takes the new factor); the monthly rows a W chart's
    total-return pivots read (trBars of them) are on the chart's basis while it is the one they were asked with. */
export function refBasis(bars){
  for(let i = (bars?.length ?? 0) - 1; i >= 0; i--) if(Math.abs(trFactor(bars[i]) - 1) > FACTOR_TOL) return String(bars[i].time);
  return "";
}
/** Fix round 1: a FUTURE's daily answer `result` (Yahoo's v8 chart result) without the forming row of the next trade
    date. While the evening session runs (the quote's exchange-local time at or after `rule.open`: CL=F from 18:00 New
    York) Yahoo ends the answer with that session's row under TODAY's calendar date (Sunday evening's row was stamped
    2026-11-29; at 00:34 Monday the same row was stamped Monday 00:00), so on a weekday evening it carries the date of
    today's settled row, and parseCandles keeps the later of two rows of one date: the session just begun would stand
    for the day that just settled. That row is still forming (never a prior period), so it is left out; today's settled
    row before it stays when Yahoo sends one, and where it does not the rows lack today and the chart's own bars give
    it (PHLC's lack, asked again after LACK_RETRY_MS). -> a shallow copy without the last row, or `result` itself (no
    rule with an evening open, outside the evening, or a last row of another date). */
export function withoutEveningRow(result, rule){
  const ts = result?.timestamp, meta = result?.meta || {}, rmt = meta.regularMarketTime, n = ts?.length || 0;
  if(!rule || rule.open == null || !n || !Number.isFinite(rmt)) return result;
  const off = offsetFnFor(meta, ts), localS = t => t + off(t);
  const tod = ((localS(rmt) % 86400) + 86400) % 86400;
  if(tod < rule.open) return result;
  if(Math.floor(localS(ts[n - 1]) / 86400) !== Math.floor(localS(rmt) / 86400)) return result;
  const cut = list => Array.isArray(list) && list.length === n ? list.slice(0, n - 1) : list;
  const ind = result.indicators || {};
  const blocks = obj => obj && typeof obj === "object" ? Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, cut(v)])) : obj;
  // (final audit A10: `eveningCut` tells parseCandles the evening row is gone, so it does not take today's settled row,
  // now the last one, for it: candles.js eveningRow)
  return { ...result, timestamp: ts.slice(0, n - 1), eveningCut: true,
           indicators: { ...ind, quote: (ind.quote || []).map(blocks), ...(ind.adjclose ? { adjclose: ind.adjclose.map(blocks) } : {}) } };
}
