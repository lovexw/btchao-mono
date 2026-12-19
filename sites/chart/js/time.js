/* ---------------- time helpers (pure, no DOM) ----------------
   Item 1: exchange-local dates and week/month bucket normalisation.
   Item 2: DST-aware offsets (makeOffsetResolver) used for every interval, the marker snap and,
   through the shifted intraday bar times, the VWAP day key. */

const pad2 = n => String(n).padStart(2, "0");

/** "YYYY-MM-DD" of an epoch-seconds value, read in UTC (callers pre-shift by the exchange offset). */
export function dateStr(epoch){ const d = new Date(epoch*1000);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth()+1)}-${pad2(d.getUTCDate())}`; }

/* One cached Intl formatter per time-zone name (formatter construction is the expensive part). */
const fmtCache = new Map();
function tzFormatter(tzName){
  let f = fmtCache.get(tzName);
  if(f === undefined){
    try{
      f = new Intl.DateTimeFormat("en-US", { timeZone: tzName, hourCycle: "h23",
        year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    }catch(e){ f = null; }                         // unknown zone name -> caller falls back
    fmtCache.set(tzName, f);
  }
  return f;
}

/** Offset (seconds, local minus UTC) of time zone `tzName` at epoch-seconds `ts`,
    or null when the zone is missing/unknown to this runtime. */
export function tzOffsetAt(ts, tzName){
  if(!tzName) return null;
  const f = tzFormatter(tzName); if(!f) return null;
  const p = {}; for(const part of f.formatToParts(new Date(ts*1000))) p[part.type] = part.value;
  const asUtc = Date.UTC(+p.year, +p.month-1, +p.day, +p.hour % 24, +p.minute, +p.second) / 1000;
  return asUtc - Math.floor(ts);
}

/* Item 2: piecewise offset resolver. The offset is looked up once at the ends of the data and at
   one probe per RESOLVER_STEP in between; where two probes differ the exact transition second is
   found by bisection (~20 lookups). Inside [first, last] the returned function is then a table
   lookup, so a parse costs a few hundred formatToParts calls at most instead of one per bar.
   Probing (rather than only comparing the two ends, as the plan sketched) is needed because a
   range that starts and ends in winter still has two clock changes in every year between. */
const RESOLVER_STEP = 7 * 86400;   // no real zone changes its clock twice within one week

/** ts -> offset seconds for zone `tzName`, precomputed over the span of `timestamps`.
    `fallback` (seconds) is used when the zone is missing or unknown. Timestamps outside the
    span are looked up directly, so the function is exact for any input. The function carries
    `.transitions` = [[utcSecond, newOffset], ...] inside the span (empty = constant there). */
export function makeOffsetResolver(timestamps, tzName, fallback = 0){
  const fixed = Number.isFinite(fallback) ? fallback : 0;
  if(!tzName || !tzFormatter(tzName)){ const f = () => fixed; f.transitions = []; return f; }
  // A non-finite ts (malformed event without a date) gets the fallback; Intl would throw on it.
  const direct = ts => { if(!Number.isFinite(ts)) return fixed;
    const o = tzOffsetAt(ts, tzName); return o == null ? fixed : o; };
  let lo = Infinity, hi = -Infinity;
  for(const t of timestamps || []) if(Number.isFinite(t)){ if(t < lo) lo = t; if(t > hi) hi = t; }
  if(lo === Infinity){ direct.transitions = []; return direct; }
  lo = Math.floor(lo); hi = Math.ceil(hi);
  const starts = [lo], offs = [direct(lo)];
  let a = lo, oa = offs[0];
  while(a < hi){
    const b = Math.min(a + RESOLVER_STEP, hi), ob = direct(b);
    if(ob === oa){ a = b; continue; }
    let x = a, y = b;                                  // direct(x) === oa, direct(y) !== oa
    while(y - x > 1){ const m = Math.floor((x + y) / 2); if(direct(m) === oa) x = m; else y = m; }
    a = y; oa = direct(y); starts.push(y); offs.push(oa);
  }
  const transitions = starts.slice(1).map((s, i) => [s, offs[i + 1]]);
  let f;
  if(starts.length === 1){ const k = offs[0]; f = ts => (ts >= lo && ts <= hi) ? k : direct(ts); }
  else f = ts => {
    if(!(ts >= lo && ts <= hi)) return direct(ts);
    let i = 0, j = starts.length - 1;                  // last start <= ts
    while(i < j){ const m = (i + j + 1) >> 1; if(starts[m] <= ts) i = m; else j = m - 1; }
    return offs[i];
  };
  f.transitions = transitions;
  return f;
}

/** Returns ts -> offset seconds for a chart meta: the exchange time zone (`exchangeTimezoneName`)
    when this runtime knows it, else the single `meta.gmtoffset`. With `timestamps` the result is
    a precomputed piecewise resolver over their span (item 2); without, each call looks up directly. */
export function offsetFnFor(meta, timestamps){
  const tz = meta?.exchangeTimezoneName, fixed = meta?.gmtoffset || 0;
  if(tz && tzFormatter(tz)) return makeOffsetResolver(timestamps || [], tz, fixed);
  return () => fixed;
}

/** Exchange-local "YYYY-MM-DD" of each UTC event timestamp (dividends, splits), through one
    DST-aware resolver built over the events' own span. An event without a numeric date gets
    null (no marker) instead of a bogus day or an exception. */
export function eventLocalDays(dates, meta){
  const off = offsetFnFor(meta, dates);
  return dates.map(ts => Number.isFinite(ts) ? localDateStr(ts, off) : null);
}

/** Snap each exchange-local day back to the latest bar time on or before it (for W/M that is
    the bar whose bucket holds the day). `times` are ascending "YYYY-MM-DD" bar times. Returns
    an array aligned with `days`; null where the day is null or before the first bar. */
export function snapDaysToBars(days, times){
  return days.map(d => {
    if(d == null) return null;
    let i = 0, j = times.length - 1, best = null;
    while(i <= j){ const m = (i + j) >> 1; if(times[m] <= d){ best = times[m]; i = m + 1; } else j = m - 1; }
    return best;
  });
}

/** Exchange-local "YYYY-MM-DD" of epoch seconds, given an offset function from offsetFnFor. */
export function localDateStr(ts, offsetAt){ return dateStr(ts + offsetAt(ts)); }

/** Monday of the week containing the "YYYY-MM-DD" date. */
export function weekStart(day){
  const [y, m, d] = day.split("-").map(Number);
  const t = Date.UTC(y, m-1, d), dow = new Date(t).getUTCDay();   // 0 = Sunday
  return dateStr(t/1000 - ((dow + 6) % 7) * 86400);
}

/** First of the month containing the "YYYY-MM-DD" date. */
export function monthStart(day){ return day.slice(0, 8) + "01"; }

/** Bucket-start date for a daily-or-longer interval: W -> Monday, M -> the 1st, D -> the day itself. */
export function bucketStart(day, interval){
  return interval === "1wk" ? weekStart(day) : interval === "1mo" ? monthStart(day) : day;
}

/* ---------------- item 5: drawing anchors across timeframes ----------------
   A drawing anchor is stored as exchange-local epoch seconds (plan 4.3): the same shifted
   convention intraday bar times use; a daily-or-longer bar is its local midnight. These pure
   helpers turn a chart time into an anchor and re-project an anchor onto any interval's bars. */

const DAILY_IVS = ["1d", "1wk", "1mo"];
/** Bar length in seconds of each intraday interval Yahoo serves. */
export const IV_SECONDS = { "1m": 60, "2m": 120, "5m": 300, "15m": 900, "30m": 1800, "60m": 3600, "90m": 5400, "1h": 3600 };

/** "YYYY-MM-DD" -> epoch seconds of that day's midnight (UTC-read, i.e. exchange-local), or null. */
export function dayToEpoch(day){
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day || "");
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / 1000 : null;
}

/** Any lightweight-charts time (epoch number, "YYYY-MM-DD" string or {year, month, day}
    business day) -> exchange-local epoch seconds; null when it is none of those. */
export function toLocalEpoch(t){
  if(typeof t === "number") return Number.isFinite(t) ? t : null;
  if(typeof t === "string") return dayToEpoch(t);
  if(t && typeof t === "object" && Number.isFinite(t.year) && Number.isFinite(t.month) && Number.isFinite(t.day))
    return Date.UTC(t.year, t.month - 1, t.day) / 1000;
  return null;
}

/** Does a weekend anchor of this instrument belong to the following Monday's trade date?
    True for futures and FX (Yahoo `instrumentType` FUTURE / CURRENCY), whose week opens on
    Sunday evening; false for equities, ETFs, indices, crypto and unknown metas. */
export const rollsWeekend = meta => meta?.instrumentType === "FUTURE" || meta?.instrumentType === "CURRENCY";

/* Item 37 fix round 1: the full-day closures of the US stock exchanges (NYSE / Nasdaq rules), so a time projected past
   the last daily bar of a US stock, ETF or index skips the days that will have no bar (a point dragged 4 bars past
   Wed 2026-11-25 is Wed 2026-12-02: Thanksgiving is closed). Computed from the rules, so it never runs out: New Year's
   Day (a Sunday's on Monday; a Saturday's is not made up), Martin Luther King Jr. Day (third Monday of January, from
   1998), Washington's Birthday (third Monday of February), Good Friday, Memorial Day (last Monday of May), Juneteenth
   (from 2022), Independence Day, Labor Day (first Monday of September), Thanksgiving (fourth Thursday of November) and
   Christmas (a Saturday's on Friday, a Sunday's on Monday, also for Juneteenth and Independence Day). Early closes (a
   half day still has its bar) and one-off closures (a national day of mourning) are not in it. */
const holidayYears = new Map();
const utcDay = (y, m, d) => Date.UTC(y, m, d) / 1000;
/** The n-th (1-based; -1: the last) weekday `wd` (0 = Sunday) of month `m` (0-based) of year `y`, as local midnight. */
function nthWeekday(y, m, wd, n){
  if(n < 0){ const last = new Date(Date.UTC(y, m + 1, 0)); return utcDay(y, m, last.getUTCDate() - ((last.getUTCDay() - wd + 7) % 7)); }
  const first = new Date(Date.UTC(y, m, 1)).getUTCDay();
  return utcDay(y, m, 1 + ((wd - first + 7) % 7) + (n - 1) * 7);
}
/** Easter Sunday of year `y` (the Gregorian computus), as local midnight. */
function easter(y){
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451), n = h + l - 7 * m + 114;
  return utcDay(y, Math.floor(n / 31) - 1, (n % 31) + 1);
}
/** The US exchanges' holidays of year `y`: a Set of local-midnight epoch seconds (weekdays only). */
export function usMarketHolidays(y){
  let s = holidayYears.get(y);
  if(s) return s;
  const observed = t => { const w = new Date(t * 1000).getUTCDay(); return w === 6 ? t - 86400 : w === 0 ? t + 86400 : t; };
  const ny = utcDay(y, 0, 1), list = [new Date(ny * 1000).getUTCDay() === 6 ? null : observed(ny),
    y >= 1998 ? nthWeekday(y, 0, 1, 3) : null, nthWeekday(y, 1, 1, 3), easter(y) - 2 * 86400, nthWeekday(y, 4, 1, -1),
    y >= 2022 ? observed(utcDay(y, 5, 19)) : null, observed(utcDay(y, 6, 4)), nthWeekday(y, 8, 1, 1), nthWeekday(y, 10, 4, 4),
    observed(utcDay(y, 11, 25))];
  s = new Set(list.filter(t => t != null));
  holidayYears.set(y, s);
  return s;
}
/** Item 37 fix round 2: the US stock exchanges' early closes of year `y` (13:00 New York, three hours before the usual
    close; the extended hours end at 17:00): the day after Thanksgiving, and July 3 and Christmas Eve when they fall on
    Monday to Thursday (on a Friday they are the holiday itself), as a Set of local midnights. */
const earlyYears = new Map();
export function usEarlyCloses(y){
  let s = earlyYears.get(y);
  if(s) return s;
  const monThu = t => { const w = new Date(t * 1000).getUTCDay(); return w >= 1 && w <= 4; };
  s = new Set([nthWeekday(y, 10, 4, 4) + 86400, ...[utcDay(y, 6, 3), utcDay(y, 11, 24)].filter(monThu)]);
  earlyYears.set(y, s);
  return s;
}
/** Is local midnight (or any time of) day `t` (exchange-local epoch seconds) a US exchange holiday? */
export const isUsMarketHoliday = t => Number.isFinite(t) && usMarketHolidays(new Date(t * 1000).getUTCFullYear()).has(Math.floor(t / 86400) * 86400);
/** The trading calendar a time projected past the loaded daily bars follows: "us" (the US exchanges' holidays left out)
    for a stock, ETF, fund or index listed in New York or Chicago; null (every weekday) for the rest (futures, FX and
    rates keep their own sessions on many of those days; crypto trades every day). */
export const holidayCalendar = meta => ["EQUITY", "ETF", "INDEX", "MUTUALFUND"].includes(meta?.instrumentType)
  && /^America\/(New_York|Chicago)$/.test(meta?.exchangeTimezoneName || "") ? "us" : null;

/** Item 36 fix round 1: the New York clock time (seconds of the day) at which the futures of the American exchanges (CME
    Globex: CME, CBOT, NYMEX, COMEX) open the session of the NEXT trade date (Sunday 18:00 for Monday's; market.js
    weeklySession keeps the same rule). Grains open later in the evening (20:00) and ICE US softs in the morning: the bars
    after 18:00 are still the next day's, and a session that never reaches 18:00 never moves. */
export const FUTURES_OPEN_NY = 18 * 3600;
/** How the bars of an instrument fall into trade dates (the previous day's levels, pivot points: indicators.js
    periodKey), or null for the exchange-local calendar date (equities, ETFs, indices, crypto: Yahoo's own daily bars are
    those days). Futures and FX: {open, roll}: `roll` puts a Saturday or Sunday on Monday (rollsWeekend); `open` (futures
    of an American exchange only, else null) is FUTURES_OPEN_NY as exchange-local seconds of the day (America/Chicago:
    17:00), a bar at or after it belongs to the next day. FX keeps calendar days: Yahoo's EURUSD=X daily bars and its
    hourly bars' week both start at midnight London. */
export function tradeDateRule(meta){
  if(!rollsWeekend(meta)) return null;
  let open = null;
  const tz = meta.exchangeTimezoneName;
  if(meta.instrumentType === "FUTURE" && (!tz || /^America\//.test(tz))){
    const at = Number.isFinite(meta.regularMarketTime) ? meta.regularMarketTime : 0;
    const ny = tzOffsetAt(at, "America/New_York"), ex = tz ? tzOffsetAt(at, tz) : meta.gmtoffset;
    if(ny != null && Number.isFinite(ex)) open = ((FUTURES_OPEN_NY + ex - ny) % 86400 + 86400) % 86400;
  }
  return { open, roll: true };
}

/** Re-project an anchor (exchange-local epoch seconds) onto ascending bar `times` of `interval`.
    Daily-or-longer: the bar whose bucket (day / Monday week / month) contains the anchor's local
    day; a day with no bar (weekend, holiday) maps to the next bar. Intraday: the bar containing
    the anchor (time <= t < time + bar length), else the first bar at or after it (a daily anchor
    at local midnight lands on the session's first bar). Returns that bar's time, or null when
    the anchor is outside the loaded data (the caller keeps the drawing, it just is not drawn).
    W / M: with `opts.rollWeekend` (see rollsWeekend: futures and FX, whose Sunday-evening
    session belongs to Monday's trade date) a Saturday or Sunday is rolled forward to Monday
    first, matching D. Everything else keeps the plain bucket rule: crypto trades at weekends,
    and equities on Sunday-Thursday exchanges (e.g. 2222.SR) have real Sunday bars inside a
    Monday-to-Sunday weekly bar. Bars whose time type does not match the interval (daily
    "YYYY-MM-DD" vs intraday epoch numbers, e.g. the previous view's bars while a load is in
    flight) give null, never a wrong bar. */
export function projectAnchor(t, times, interval, opts = {}){
  if(!Number.isFinite(t) || !times || !times.length) return null;
  const daily = DAILY_IVS.includes(interval);
  if(typeof times[0] !== (daily ? "string" : "number")) return null;
  if(daily){
    let day = dateStr(t);
    if(interval !== "1d" && opts.rollWeekend){
      const dow = new Date(dayToEpoch(day) * 1000).getUTCDay();   // 0 = Sunday, 6 = Saturday
      if(dow === 0 || dow === 6) day = dateStr(dayToEpoch(day) + (dow === 6 ? 2 : 1) * 86400);
    }
    const key = bucketStart(day, interval);
    if(key < times[0] || key > times[times.length - 1]) return null;
    let i = 0, j = times.length - 1;                    // first time >= key
    while(i < j){ const m = (i + j) >> 1; if(times[m] < key) i = m + 1; else j = m; }
    return times[i];
  }
  const step = IV_SECONDS[interval] || 60, last = times[times.length - 1];
  // before the first bar: still on screen when it is the same local day (a daily anchor at
  // midnight, the first session of the loaded range), otherwise outside the data
  if(t < times[0]) return dateStr(t) === dateStr(times[0]) ? times[0] : null;
  if(t >= last + step) return null;
  let i = 0, j = times.length - 1, at = -1;             // last time <= t
  while(i <= j){ const m = (i + j) >> 1; if(times[m] <= t){ at = m; i = m + 1; } else j = m - 1; }
  if(at >= 0 && t < times[at] + step) return times[at];
  return at + 1 < times.length ? times[at + 1] : null;
}
