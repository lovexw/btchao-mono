/* ---------------- extended-hours sessions (item 19; pure, no DOM) ----------------
   With the EXT toggle on (intraday intervals only), the chart asks Yahoo for includePrePost=true.
   Such an answer carries every day's sessions in meta.tradingPeriods as an OBJECT
   {pre: [[p]], regular: [[p]], post: [[p]]} (p = {start, end} in UTC seconds; checked live
   2026-11-15, AAPL 5m 5d: pre 04:00-09:30, regular 09:30-16:00, post 16:00-20:00 New York). An
   answer without extended hours (EXT off, or a symbol Yahoo has none for: ^GSPC, BTC-USD, GC=F,
   EURUSD=X, whose meta says hasPrePostMarketData false) carries the regular periods only, as an
   ARRAY [[p]]; its bars are never marked.
   parseCandles marks each intraday bar of an extended answer whose row falls outside the regular
   session with `ext: "pre" | "post"` (absent = regular), from the bar's raw `ts`:
     - inside a known period (tradingPeriods, plus meta.currentTradingPeriod when it is a day the
       list lacks): that period's kind;
     - on a day no period covers (a live answer on a day the loaded meta did not know, a bar
       between two sessions): by its exchange-local clock time against the regular session's local
       clock times of the nearest known day (DST-aware with the response's own offset resolver, so
       the projection across a clock change keeps 04:00 / 09:30 / 16:00 local).
   The chart (js/chart.js) shades each run of extended bars (extBands) behind the series and draws
   their volume at half opacity; VWAP (js/indicators.js vwapSessionKey) resets at the regular open
   only: pre-market bars continue the previous session's VWAP.
   Fix round 1: the toggle keeps the user's zoom and pan (extToggleRange), as TR, log and % do. */

/** Label of an extended session for the legend ("Pre-market" / "After hours"). */
export const EXT_LABELS = Object.freeze({ pre: "Pre-market", post: "After hours" });
/** The EXT button on a daily or longer interval (tooltip) and when clicked there (toast). */
export const EXT_DAILY_TIP = "Extended hours: intraday intervals only (D, W and M bars cover the regular session)";
export const EXT_DAILY_TOAST = "Extended hours need an intraday interval; D, W and M bars are regular-session";
/** The EXT button on an intraday interval, off and on. */
export const EXT_OFF_TIP = "Extended hours: show pre-market and after-hours bars, shaded (stocks and ETFs)";
export const EXT_ON_TIP = "Extended hours on: pre-market and after-hours bars shown and shaded (click for the regular session only)";

const DAY = 86400;
const validP = p => !!p && Number.isFinite(p.start) && Number.isFinite(p.end) && p.end > p.start;
const mod = (a, n) => ((a % n) + n) % n;
/** Every valid period of a tradingPeriods list ([[p], [p]] or [p, p]), sorted by start, repeats dropped. */
function periodsOf(list){
  const out = [];
  const walk = x => { if(Array.isArray(x)) x.forEach(walk); else if(validP(x)) out.push({ start: x.start, end: x.end }); };
  walk(list);
  out.sort((a, b) => a.start - b.start);
  return out.filter((p, i) => !i || p.start !== out[i - 1].start);
}
/** The last period with start <= ts (index), or -1. */
function lastAtOrBefore(list, ts){
  let lo = 0, hi = list.length - 1, at = -1;
  while(lo <= hi){ const mid = (lo + hi) >> 1; if(list[mid].start <= ts){ at = mid; lo = mid + 1; } else hi = mid - 1; }
  return at;
}
const inside = (list, ts) => { const i = lastAtOrBefore(list, ts); return i >= 0 && ts < list[i].end; };

/** True when a chart answer's meta describes extended sessions (an includePrePost answer for a
    symbol that has them): tradingPeriods is the {pre, regular, post} object form. */
export function hasExtendedPeriods(meta){
  const tp = meta && meta.tradingPeriods;
  return !!tp && typeof tp === "object" && !Array.isArray(tp) && periodsOf(tp.regular).length > 0;
}

/** ts (UTC seconds) -> "pre" | "post" | null (regular session) for the bars of one chart answer,
    or null when the answer has no extended periods (nothing is marked then).
    offsetAt: ts -> exchange offset in seconds (time.js offsetFnFor(meta, timestamps)); without it
    the meta's constant gmtoffset is used. */
export function extClassifier(meta, offsetAt = null){
  if(!hasExtendedPeriods(meta)) return null;
  const tp = meta.tradingPeriods;
  const reg = periodsOf(tp.regular), pre = periodsOf(tp.pre), post = periodsOf(tp.post);
  const c = meta.currentTradingPeriod;
  if(c && validP(c.regular) && !inside(reg, c.regular.start)){
    reg.push({ start: c.regular.start, end: c.regular.end }); reg.sort((a, b) => a.start - b.start);
    if(validP(c.pre) && !inside(pre, c.pre.start)){ pre.push({ start: c.pre.start, end: c.pre.end }); pre.sort((a, b) => a.start - b.start); }
    if(validP(c.post) && !inside(post, c.post.start)){ post.push({ start: c.post.start, end: c.post.end }); post.sort((a, b) => a.start - b.start); }
  }
  const off = typeof offsetAt === "function" ? offsetAt : () => meta.gmtoffset || 0;
  const localClock = t => mod(t + off(t), DAY);
  return ts => {
    if(!Number.isFinite(ts)) return null;
    if(inside(reg, ts)) return null;
    if(inside(pre, ts)) return "pre";
    if(inside(post, ts)) return "post";
    // a day no period covers: the regular session's local clock times of the nearest known day
    const i = lastAtOrBefore(reg, ts), r = reg[i < 0 ? 0 : i];
    const ls = localClock(r.start), le = localClock(r.end), lt = localClock(ts);
    if(le <= ls) return null;                        // a session across local midnight: no projection
    return lt < ls ? "pre" : lt >= le ? "post" : null;
  };
}

/** Final audit A4: ts (UTC s) -> the end (UTC s) of the trading period of an intraday answer's `meta` that holds it
    (tradingPeriods: the regular sessions; of an extended answer the pre-market and after hours too; and
    meta.currentTradingPeriod's), NaN when none does (older bars than the answer lists, a daily answer). The layout's
    time-range sync ends a stock's 15:30 hourly bar at the 16:00 close (cells-model.js srcEnd). Kept per meta. */
const ENDS = new WeakMap();
export function periodEnds(meta){
  if(!meta || typeof meta !== "object") return () => NaN;
  const tp = meta.tradingPeriods, c = meta.currentTradingPeriod || null, hit = ENDS.get(meta);
  if(hit && hit.tp === tp && hit.c === c) return hit.fn;
  const ext = !!tp && typeof tp === "object" && !Array.isArray(tp);
  const list = periodsOf(ext ? [tp.pre, tp.regular, tp.post, c?.pre, c?.regular, c?.post] : [tp, c?.regular]);
  const fn = ts => { const i = Number.isFinite(ts) ? lastAtOrBefore(list, ts) : -1; return i >= 0 && ts < list[i].end ? list[i].end : NaN; };
  ENDS.set(meta, { tp, c, fn });
  return fn;
}

/** Item 38 fix round 1: when (UTC s) the parts of the days of an extended answer begin (the pre-market, the
    regular session, after hours): an intraday bar never runs over one. None for any other answer. */
export function partStarts(meta){
  if(!hasExtendedPeriods(meta)) return [];
  const tp = meta.tradingPeriods, c = meta.currentTradingPeriod || {}, out = new Set();
  for(const part of ["pre", "regular", "post"]) for(const p of periodsOf([tp[part], c[part]])) out.add(p.start);
  return [...out];
}

/** Mark the bars of one answer in place: `ext` = "pre" | "post" where the bar's ts is outside the
    regular session (absent otherwise). Returns the bars. Bars of an answer without extended
    periods are left exactly as they are. */
export function markExtended(bars, meta, offsetAt = null){
  const cls = extClassifier(meta, offsetAt);
  if(!cls) return bars;
  for(const b of bars){ const k = cls(b.ts); if(k) b.ext = k; }
  return bars;
}

/* ---- the shaded bands: runs of consecutive extended bars of one kind ---- */
function scan(bars, from, out){
  for(let i = Math.max(0, from); i < bars.length; i++){
    const k = bars[i].ext;
    if(k !== "pre" && k !== "post") continue;
    const last = out[out.length - 1];
    if(last && last.kind === k && last.to === i - 1) last.to = i;
    else out.push({ from: i, to: i, kind: k });
  }
  return out;
}
/** The bands of `bars`: [{from, to, kind}] with bar indexes (inclusive), in order. */
export const extBands = bars => scan(bars || [], 0, []);
/** The bands after a live tick changed bars from index `from` on (mergeLive replaces the last bar
    or appends): the bands that end before `from` are kept (copied), the band that reaches into the
    changed bars is scanned again from its start, and a kept band that ends at from - 1 is extended
    by the scan when the next bar continues it. A new array; `bands` is not changed.
    O(length of the last band + bars touched). */
export function updateBands(bands, bars, from){
  let k = bands.length;
  while(k > 0 && bands[k - 1].to >= from) k--;
  const start = k < bands.length ? Math.min(bands[k].from, from) : from;
  return scan(bars, start, bands.slice(0, k).map(b => ({ ...b })));
}
/** Same bands (kind and both ends of each). */
export function sameBands(a, b){
  if(a === b) return true;
  if(!a || !b || a.length !== b.length) return false;
  for(let i = 0; i < a.length; i++) if(a[i].from !== b[i].from || a[i].to !== b[i].to || a[i].kind !== b[i].kind) return false;
  return true;
}
/* ---- the toggle keeps the window on screen (fix round 1) ---- */
/** A window the toggle leaves with fewer bars than this (or than its own width, when that was
    smaller) held almost only bars the new set lacks; it keeps its width in bars instead of its
    times (extToggleRange), so a view of after hours turned off never shows one or two regular
    bars at maximum zoom. */
export const EXT_MIN_BARS = 10;
// first index whose time is >= t (times ascending: epoch numbers, or "YYYY-MM-DD" compared with <)
function firstAtOrAfter(times, t){
  let lo = 0, hi = times.length;
  while(lo < hi){ const mid = (lo + hi) >> 1; if(times[mid] < t) lo = mid + 1; else hi = mid; }
  return lo;
}
// last index whose time is <= t, or -1
function lastAtOrBeforeTime(times, t){
  let lo = 0, hi = times.length;
  while(lo < hi){ const mid = (lo + hi) >> 1; if(times[mid] <= t) lo = mid + 1; else hi = mid; }
  return lo - 1;
}
/** Where the visible logical range goes when the EXT toggle replaces the bars on screen by the
    same view with (or without) its extended-hours bars, so a zoom or pan survives the toggle.
    `range` = the visible logical range over `oldTimes` (the bars on screen, ascending times);
    `newTimes` = the bars that replace them. By time, edge by edge:
    - every bar was in view (the first and the last): "fit", so the whole new set shows (04:00-20:00
      each day with EXT on, 09:30-16:00 off);
    - the left edge at or before the first bar keeps its distance from the new first bar, and the
      right edge at or past the last bar (the live edge) keeps its offset from the new last bar;
    - another left edge goes to the first new bar at or after the time of the first bar it showed,
      another right edge to the last new bar at or before the time of the last bar it showed (each
      with the same fraction of a bar), so a window of regular hours shows the same hours with the
      extended bars between them, and the reverse;
    - a window left with fewer than min(its width, EXT_MIN_BARS) bars (it held almost only bars
      the new set lacks: after hours, EXT turned off) keeps its width in bars (the zoom), ending at
      its new right edge (or starting at its new left edge when no new bar is at or before the
      right one), as staleness.js carryLogicalRange keeps it.
    Returns {from, to}, "fit", or null when there is nothing to carry (no range, no bars, or a
    window inside one gap between two old bars that every new bar falls in: loader.js then fits). */
export function extToggleRange(range, oldTimes, newTimes){
  if(!range || !Number.isFinite(range.from) || !Number.isFinite(range.to) || !(range.to > range.from)
     || !oldTimes?.length || !newTimes?.length) return null;
  const oldLast = oldTimes.length - 1, newLast = newTimes.length - 1;
  const atStart = range.from <= 0, atEnd = range.to >= oldLast;
  if(atStart && atEnd) return "fit";
  let from = null, to = null;
  if(atStart) from = range.from;
  else {
    const i = Math.min(oldLast, Math.ceil(range.from)), j = firstAtOrAfter(newTimes, oldTimes[i]);
    if(j <= newLast) from = j - (i - range.from);
  }
  if(atEnd) to = newLast + (range.to - oldLast);
  else {
    const i = Math.max(0, Math.floor(range.to)), j = lastAtOrBeforeTime(newTimes, oldTimes[i]);
    if(j >= 0) to = j + (range.to - i);
  }
  const width = range.to - range.from;
  if(from != null && to != null && to - from >= Math.min(width, EXT_MIN_BARS)) return { from, to };
  if(to != null) return { from: to - width, to };
  if(from != null) return { from, to: from + width };
  return null;
}

/** The x extent (media pixels) of each band that overlaps the visible logical range `vr`, from the
    chart's logical-index -> x mapping `toX` (the bar's centre; called with WHOLE indexes only:
    lightweight-charts 4.2's logicalToCoordinate answers 0 for a fractional one). A band spans its
    first bar's left edge to its last bar's right edge: centre -/+ half the bar spacing (the
    distance between two neighbouring indexes' centres). Bands off screen are left out. */
export function bandRects(bands, vr, toX){
  const out = [];
  if(!vr || !bands || !bands.length) return out;
  for(const b of bands){
    if(b.to < vr.from - 1 || b.from > vr.to + 1) continue;
    const c1 = toX(b.from), c2 = toX(b.to), next = toX(b.from + 1);
    if(c1 == null || c2 == null || next == null) continue;
    const half = (next - c1) / 2;
    if(!(half > 0)) continue;
    out.push({ x1: c1 - half, x2: c2 + half, kind: b.kind });
  }
  return out;
}
