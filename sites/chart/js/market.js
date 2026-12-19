/* ---------------- market sessions and the poll cadence (item 49) ----------------
   Pure: no DOM, no timers; the clock is passed in (ms epoch). Works in the browser and under Node.

   Which session a symbol is in decides how often the feed polls it (js/feed.js):
     chart:     regular 10 s intraday / 30 s daily; pre/post 60 s (30 s intraday with extended
                hours on, item 19); closed: no polling, a timer for the next session open;
     watchlist: regular 30 s; pre/post 60 s; closed: once per 5 min. One request per poll for the
                symbols that are due, at the fastest cadence any member needs.
   For a while after a close (the feed's delay + SETTLE_MS) both keep polling at 60 s so the final
   bars of the session (and of a delayed feed) arrive. Then the chart keeps asking every 5 minutes
   until FINAL_MS after the close (plus the delay) before polling stops: many exchanges publish the
   day's official close well after Yahoo's last period ends (fix round 2, see FINAL_MS). Closed
   watchlist members are asked every 5 minutes anyway.

   Where the session comes from, by instrument kind:
     crypto            always "regular" (quoteType / instrumentType CRYPTOCURRENCY);
     future, fx        nearly 24/5 by a fixed weekly rule in New York time: open from Sunday 18:00
                       (futures, CME Globex) or 17:00 (FX) to Friday 17:00. Yahoo's own fields are
                       no help here: on Sunday morning 2026-11-15 GC=F and CL=F reported
                       marketState REGULAR and a currentTradingPeriod of "today 00:00-23:59" with
                       no bars at all;
     everything else   ("exchange": equities, ETFs, indices, funds) the exchange day's periods:
                       the chart meta's currentTradingPeriod {pre, regular, post} when this symbol
                       was charted, else the regular session's {start, end} that every /api/spark
                       entry carries. A day in the past (Friday's, on a weekend) is projected onto
                       the exchange's next trading days at the same local clock time (DST-corrected
                       with the exchange zone). The trading week is Monday to Friday except in the
                       zones of ZONE_WEEK (Sunday to Thursday in Riyadh, Qatar, Kuwait, Cairo, ...;
                       fix round 1), or what the chart's own daily/intraday bars show
                       (learnTradingWeek). Holidays are not known in advance: a projected session
                       is a holiday when an answer fetched HOLIDAY_GRACE_S or more after its
                       regular open still shows no data since that open; it is then closed until
                       the next trading day (its pre-market cannot be told from an ordinary one:
                       the app's data is regular hours only). Until such an answer has come (the
                       machine slept, the tab was hidden, the feed was down) the projected session
                       stands, so the chart polls and its answer corrects the periods (fix round 1:
                       "nothing fetched" is not "nothing traded"). With no periods at all the quote's
                       marketState is used for 15 minutes; failing that the session is "unknown"
                       and polled like a regular one.
   The kind comes from the quote's quoteType or the chart meta's instrumentType; before either is
   known, from Yahoo's symbol conventions (=F future, =X currency, XXX-USD crypto).

   classifySession() returns {state: "regular"|"pre"|"post"|"closed"|"unknown", kind,
     since:    closed: when it closed (ms), else null,
     until:    closed: the next open; active: the end of the current part (pre/regular/post); ms,
     openedAt: active: when this session opened (ms), else null,
     from:     active, from an exchange's periods: when the current part (pre/regular/post) began
               (ms; item 38's bar countdown),
     projected: the day's periods were projected from an earlier day,
     validUntil: until when this answer holds without new information (ms),
     lastClose: exchange sessions only (item 14 fix round 2): the end of the latest regular session
               that ended by now (ms): in pre-market the previous trading day's, after hours
               today's, closed the last trading day's (a closed state's `since` is the end of its
               post-market). A regular-hours price (regularMarketPrice) moves only from the open to
               that close's official value}. */
import { tzOffsetAt } from "./time.js";
import { delayMinutes } from "./api-routes.js";
import { noteTrade } from "./bar-clock.js";
import { sourceNow, clockOffset } from "./clock.js";
import { nextPollDelay, BACKOFF_STEPS } from "./staleness.js";

const DAY = 86400;
const NY = "America/New_York";

/* ---- cadences (ms) ---- */
export const CHART_MS = { regularIntraday: 10000, regularDaily: 30000, extendedIntraday: 30000, extended: 60000, final: 300000 };
export const WATCH_MS = { regular: 30000, extended: 60000, closed: 300000 };
/** Keep polling this long after a close (plus the feed's delay), at the extended cadence. */
export const SETTLE_MS = 2 * 60000;
/** Fix round 2: after the settle the chart keeps asking at CHART_MS.final (5 min) until this long
    after the close plus the feed's delay. The day's official value often comes well after the end
    of Yahoo's last period (a closing auction, an index's closing value): Yahoo's last
    regularMarketTime came +20 min after it for 2222.SR (Tadawul's auction and trade-at-last run
    to 15:20 Riyadh), +15 min for ^N225, +18 for ^BVSP, +55 for ^AXJO and +62 for ^NZ50 (2026-11-13
    and 15). With polls 5 min ± 10% apart the last one comes at least 69.5 min after the close (plus
    the delay): about 15 requests per close, and the whole window reads CLOSED (closedCurrent). */
export const FINAL_MS = 75 * 60000;
/** First poll after a session opens: this long after the open (± jitter), so its first bar exists. */
export const OPEN_DELAY_MS = { chart: 3000, watch: 6000 };
/** A projected session is a holiday when an answer fetched this long (or longer) after its regular
    open still shows no data since the open. */
export const HOLIDAY_GRACE_S = 30 * 60;
/** How long a quote's marketState stands in for unknown periods. */
export const MARKET_STATE_MS = 15 * 60000;
/** Item 22: a quote's "REGULAR" marketState, for a symbol whose trading periods are not known, is
    not believed once its last trade is this old (s): Yahoo keeps some indices REGULAR all weekend. */
export const STALE_REGULAR_S = 2 * 3600;

/** Instrument kind: "crypto" | "future" | "fx" | "fred" (item 25) | "exchange", or null when nothing tells. */
export function kindOf(type, sym){
  const t = String(type || "").toUpperCase();
  if(t === "CRYPTOCURRENCY") return "crypto";
  if(t === "FUTURE") return "future";
  if(t === "CURRENCY") return "fx";
  if(t === "FRED" || /^FRED:/i.test(String(sym || ""))) return "fred";
  if(t) return "exchange";
  const s = String(sym || "").toUpperCase();
  if(/=F$/.test(s)) return "future";
  if(/=X$/.test(s)) return "fx";
  if(/^[A-Z0-9]{2,12}-(USD|USDT|USDC|EUR|GBP|JPY|CAD|AUD|BTC|ETH)$/.test(s)) return "crypto";
  return null;
}

const validP = p => !!p && Number.isFinite(p.start) && Number.isFinite(p.end) && p.end > p.start;
const firstOf = P => (P.pre || P.regular).start;
const lastOf = P => (P.post || P.regular).end;

/** The exchange day's periods from what is known: the chart meta's currentTradingPeriod, or a
    spark entry's regular {start, end} when that is from a later day (or the only thing known). */
function dayPeriods(info){
  const c = info.ctp;
  const fromCtp = c && validP(c.regular)
    ? { pre: validP(c.pre) && c.pre.end <= c.regular.start + 1 ? c.pre : null, regular: c.regular,
        post: validP(c.post) && c.post.start >= c.regular.end - 1 ? c.post : null }
    : null;
  const fromSpark = validP(info.regular) ? { pre: null, regular: info.regular, post: null } : null;
  if(fromCtp && fromSpark && fromSpark.regular.start > fromCtp.regular.end) return fromSpark;
  return fromCtp || fromSpark;
}
/** Local offset (s) at `t` in zone `tz`, else `fallback`. */
const offAt = (t, tz, fallback) => { const o = tz ? tzOffsetAt(t, tz) : null; return o == null ? fallback : o; };
/** The periods of day P moved by `days` calendar days at the same local clock time. */
function shiftDay(P, days, tz){
  const d = days * DAY;
  const mv = t => { if(!tz) return t + d; const o0 = tzOffsetAt(t, tz), o1 = tzOffsetAt(t + d, tz);
                    return o0 == null || o1 == null ? t + d : t + d + (o0 - o1); };
  const sh = p => p && { start: mv(p.start), end: mv(p.end) };
  return { pre: sh(P.pre), regular: sh(P.regular), post: sh(P.post) };
}
/** Local weekday (0 Sunday … 6 Saturday) of day P's regular open. */
function weekdayOf(P, tz, fallbackOff){
  const t = P.regular.start;
  return new Date((t + offAt(t, tz, fallbackOff)) * 1000).getUTCDay();
}

/* ---- the exchange's trading week (fix round 1) ---- */
/** Trading weekdays as a bit mask: bit d is local weekday d (0 Sunday … 6 Saturday). */
export const WEEK = Object.freeze({ monFri: 0b0111110, sunThu: 0b0011111, satWed: 0b1001111 });
/** Exchange time zones (Yahoo's exchangeTimezoneName) whose trading week is not Monday to Friday.
    Sunday to Thursday: Saudi Arabia (Tadawul: 2222.SR's daily bars fall on Sun-Thu, and it traded
    on Sunday 2026-11-15), Qatar, Kuwait, Bahrain, Oman, Egypt, Jordan, Iraq, Syria, Bangladesh,
    Algeria, Libya; Saturday to Wednesday: Iran. Every other zone trades Monday to Friday (Tel Aviv
    too since January 2026: ^TA125.TA has Friday bars and no Sunday ones). */
export const ZONE_WEEK = Object.freeze({
  "Asia/Riyadh": WEEK.sunThu, "Asia/Qatar": WEEK.sunThu, "Asia/Kuwait": WEEK.sunThu, "Asia/Bahrain": WEEK.sunThu,
  "Asia/Muscat": WEEK.sunThu, "Africa/Cairo": WEEK.sunThu, "Asia/Amman": WEEK.sunThu, "Asia/Baghdad": WEEK.sunThu,
  "Asia/Damascus": WEEK.sunThu, "Asia/Dhaka": WEEK.sunThu, "Africa/Algiers": WEEK.sunThu, "Africa/Tripoli": WEEK.sunThu,
  "Asia/Tehran": WEEK.satWed,
});
/** The trading week of an exchange zone (Monday to Friday unless ZONE_WEEK says otherwise). */
export const weekOfZone = tz => (tz && Object.prototype.hasOwnProperty.call(ZONE_WEEK, tz) ? ZONE_WEEK[tz] : WEEK.monFri);
/** Local day number (days since 1970-01-01) of a bar's time: "YYYY-MM-DD" (daily bars) or the
    exchange-local seconds intraday bars carry (candles.js: ts + the zone's offset). */
export function barDay(time){
  if(typeof time === "string"){ const [y, m, d] = time.split("-").map(Number); return Math.floor(Date.UTC(y, m - 1, d) / 86400000); }
  return Math.floor(time / DAY);
}
const weekdayOfDay = d => (((d + 4) % 7) + 7) % 7;      // day 0, 1970-01-01, was a Thursday
const weekOfDay = d => Math.floor((d + 4) / 7);          // weeks starting on Sunday
const LEARN_WEEKS = 13;
/** The trading week shown by a daily or intraday chart's bars (null for W/M, whose bars are
    buckets). Over the last LEARN_WEEKS weeks of bars: a weekday with bars in at least a third of
    the weeks spanned trades, one with no bar at all does not. Anything in between (a one-off
    session such as a weekend make-up day, an instrument that skips days), bars spanning less than
    3 weeks or fewer than 3 trading weekdays: null, nothing learned (the zone's week stands). Every
    weekday occurs at least 3 times in 3 weeks, so holidays never remove one. */
export function learnTradingWeek(bars, interval){
  const n = bars?.length || 0;
  if(!n || interval === "1wk" || interval === "1mo") return null;
  const last = barDay(bars[n - 1].time), from = last - LEARN_WEEKS * 7 + 1;
  const weeks = [0, 0, 0, 0, 0, 0, 0], lastWeek = [-1, -1, -1, -1, -1, -1, -1];
  let first = last, prev = null;
  for(let i = n - 1; i >= 0; i--){
    const d = barDay(bars[i].time);
    if(d === prev) continue;
    if(d < from || !Number.isFinite(d)) break;
    prev = d; first = d;
    const wd = weekdayOfDay(d), w = weekOfDay(d);
    if(lastWeek[wd] !== w){ lastWeek[wd] = w; weeks[wd]++; }
  }
  if(last - first < 21) return null;
  const span = weekOfDay(last) - weekOfDay(first) + 1;
  let mask = 0, days = 0;
  for(let wd = 0; wd < 7; wd++){
    if(weeks[wd] * 3 >= span){ mask |= 1 << wd; days++; }
    else if(weeks[wd] > 0) return null;                  // neither a trading weekday nor a day off
  }
  return days >= 3 ? mask : null;
}

/** The next (dir +1) or previous (dir -1) trading day's periods after/before day P0 shifted by k0
    days; `week` = the exchange's trading weekdays (WEEK mask). */
function stepTradingDay(P0, k0, dir, tz, off, week){
  let k = k0;
  for(let g = 0; g < 8; g++){
    k += dir;
    const P = shiftDay(P0, k, tz);
    if(week & (1 << weekdayOf(P, tz, off))) return { P, k };
  }
  return { P: shiftDay(P0, k0 + dir, tz), k: k0 + dir };
}

const ms = s => (s == null ? null : s * 1000);
const UNKNOWN = Object.freeze({ state: "unknown", kind: null, since: null, until: null, openedAt: null, projected: false, validUntil: Infinity });

/** Exchange session from the day's periods at `t` (seconds).
    lastDataTs  the latest data time any answer showed (s);
    checkedAt   when the latest fresh answer about the symbol was fetched (s): the holiday rule
                needs one from HOLIDAY_GRACE_S after the regular open on (fix round 1);
    week        the exchange's trading weekdays (WEEK mask). */
function exchangeSession(P0, t, tz, { lastDataTs = null, checkedAt = null, week = WEEK.monFri } = {}){
  const off = offAt(P0.regular.start, tz, 0);
  const step = (k, dir) => stepTradingDay(P0, k, dir, tz, off, week);
  // lastClose (item 14 fix round 2): the end of the latest regular session that ended by t (s); a
  // closed state's `since` is the end of its post-market, which a regular-hours price ignores
  if(t < firstOf(P0)){
    const prev = step(0, -1).P;
    return { state: "closed", since: lastOf(prev), until: firstOf(P0), openedAt: null, projected: false, lastClose: prev.regular.end };
  }
  let P = P0, k = 0, prevLast = null, prevP = null;
  for(let g = 0; g < 12 && t >= lastOf(P); g++){
    prevLast = lastOf(P); prevP = P;
    ({ P, k } = step(k, +1));
  }
  if(t >= lastOf(P)) return null;                   // periods far in the past: give up, see the caller
  const projected = k > 0;
  const prevClose = () => (prevP || step(k, -1).P).regular.end;
  if(t < firstOf(P)) return { state: "closed", since: prevLast, until: firstOf(P), openedAt: null, projected, lastClose: prevClose() };
  // in session (projected or observed)
  const open = firstOf(P), regOpen = P.regular.start;
  // judged from the regular open (the regular-hours data the app gets has nothing before it), and
  // only by an answer fetched late enough to show it: no answer since then (asleep, hidden, feed
  // down) leaves the projected session standing, so the chart polls and learns the day's periods
  if(projected && !(lastDataTs >= regOpen) && checkedAt >= regOpen + HOLIDAY_GRACE_S){
    // checked, and still no data since this projected regular open: a holiday; closed until the
    // next trading day's open
    const next = step(k, +1).P;
    return { state: "closed", since: prevLast, until: firstOf(next), openedAt: null, projected, holiday: true, lastClose: prevClose() };
  }
  // item 38: `from` = where this part began (its bars are counted from there: js/bar-clock.js)
  let state, until, from;
  if(P.pre && t < P.pre.end){ state = "pre"; until = P.pre.end; from = P.pre.start; }
  else if(t < P.regular.end){ state = t < P.regular.start ? "pre" : "regular"; until = t < P.regular.start ? P.regular.start : P.regular.end;
                              from = state === "pre" ? firstOf(P) : P.regular.start; }
  else { state = "post"; until = P.post ? P.post.end : lastOf(P); from = P.post ? P.post.start : P.regular.end; }
  return { state, since: null, until, from, openedAt: open, projected, lastClose: state === "post" ? P.regular.end : prevClose() };
}

/** Futures and FX: nearly 24/5 in New York time (see the header). */
function weeklySession(t, kind){
  const openMin = kind === "future" ? 18 * 60 : 17 * 60, closeMin = 17 * 60;
  const off = offAt(t, NY, -18000);
  const L = t + off, d = new Date(L * 1000), wd = d.getUTCDay();
  const min = d.getUTCHours() * 60 + d.getUTCMinutes();
  const mid = Math.floor(L / DAY) * DAY;                       // local midnight, as local seconds
  const toUtc = loc => loc - offAt(loc - off, NY, off);
  const closed = wd === 6 || (wd === 5 && min >= closeMin) || (wd === 0 && min < openMin);
  if(closed){
    const since = toUtc(mid - ((wd + 2) % 7) * DAY + closeMin * 60);     // this weekend's Friday 17:00
    const until = toUtc(mid + ((7 - wd) % 7) * DAY + openMin * 60);      // Sunday's open
    return { state: "closed", since, until, openedAt: null, projected: false };
  }
  const openedAt = toUtc(mid - wd * DAY + openMin * 60);                // the last Sunday open
  const until = toUtc(mid + (5 - wd) * DAY + closeMin * 60);            // Friday 17:00
  return { state: "regular", since: null, until, openedAt, projected: false };
}

/** The quote's marketState as a session (no times known). */
function fromMarketState(ms_){
  const s = String(ms_ || "").toUpperCase();
  if(s === "REGULAR") return "regular";
  if(s === "PRE") return "pre";
  if(s === "POST") return "post";
  return s ? "closed" : null;          // CLOSED, PREPRE, POSTPOST: no trading on Yahoo's feed
}

/** The session of a symbol at `nowMs` from what is known about it (`info`, see createSessionBook;
    null: nothing yet). `sym` lets the symbol's form tell the kind before any answer did. */
export function classifySession(info, nowMs, sym){
  const t = nowMs / 1000;
  let kind = kindOf(info?.type, sym);
  if(!kind && info && validP(info.regular) && info.regular.end - info.regular.start >= 23 * 3600) kind = "crypto";
  if(kind === "crypto") return { state: "regular", kind, since: null, until: null, openedAt: null, projected: false, validUntil: Infinity };
  // item 25: a FRED series has no market: never polled; feed.js has it asked again six hours after it was
  if(kind === "fred") return { state: "closed", kind, since: null, until: null, openedAt: null, projected: false, validUntil: Infinity };
  if(kind === "future" || kind === "fx"){
    const w = weeklySession(t, kind);
    return { ...w, kind, since: ms(w.since), until: ms(w.until), openedAt: ms(w.openedAt), validUntil: ms(w.until) };
  }
  if(!info) return { ...UNKNOWN, kind };
  const P = dayPeriods(info);
  const ex = P ? exchangeSession(P, t, info.tz, { lastDataTs: info.lastDataTs, checkedAt: info.checkedAt,
                                                   week: info.week ?? weekOfZone(info.tz) }) : null;
  if(ex){
    // item 13: a watchlist member known only from its spark entries has the regular session alone,
    // so its pre-market and after hours read "closed" (polled every 5 minutes) although its quote,
    // polled since item 13, says PRE / POST and its row shows the move. A recent quote's marketState
    // (MARKET_STATE_MS) then gives the extended session; it holds until that state is 15 min old
    // or the day's next part begins. Not on a holiday found by an answer.
    const xs = ex.state === "closed" && !ex.holiday && info.marketStateAt != null && nowMs - info.marketStateAt < MARKET_STATE_MS
             ? fromMarketState(info.marketState) : null;
    if(xs === "pre" || xs === "post"){
      return { state: xs, kind: kind || "exchange", since: null, until: null, openedAt: null, projected: ex.projected, fromMarketState: true,
               lastClose: ms(ex.lastClose), validUntil: Math.min(info.marketStateAt + MARKET_STATE_MS, ms(ex.until ?? Infinity)) };
    }
    // a holiday is found by an answer (new information), not by the clock: the answer holds to `until`
    return { state: ex.state, kind: kind || "exchange", since: ms(ex.since), until: ms(ex.until), openedAt: ms(ex.openedAt),
             ...(ex.from != null ? { from: ms(ex.from) } : {}), projected: ex.projected, ...(ex.holiday ? { holiday: true } : {}), lastClose: ms(ex.lastClose), validUntil: ms(ex.until ?? Infinity) };
  }
  let st = info.marketStateAt != null && nowMs - info.marketStateAt < MARKET_STATE_MS ? fromMarketState(info.marketState) : null;
  // item 22: Yahoo answers marketState "REGULAR" all weekend for some indices it gives no trading
  // periods for (DX-Y.NYB, the market strip's dollar index, seen Sunday 2026-11-22 with its last
  // trade on Friday 17:59 New York): a "regular" state whose last trade is over STALE_REGULAR_S
  // old is taken as closed (polled every 5 min, not every 30 s)
  if(st === "regular" && Number.isFinite(info.lastDataTs) && t - info.lastDataTs > STALE_REGULAR_S) st = "closed";
  if(st) return { state: st, kind: kind || "exchange", since: null, until: null, openedAt: null, projected: false,
                  validUntil: info.marketStateAt + MARKET_STATE_MS };
  return { ...UNKNOWN, kind: kind || "exchange" };
}

/** Final audit A3: session `s` (classifySession's, on the data source's clock) with its times on this PC's clock,
    which reads `off` ms less (clock.js clockOffset); `s` itself when the clocks agree. */
export function onPcClock(s, off){
  if(!off || !s) return s;
  const out = { ...s };
  for(const f of ["since", "until", "openedAt", "from", "lastClose", "validUntil"]) if(Number.isFinite(out[f])) out[f] -= off;
  return out;
}

/** What the chart meta tells about its symbol's session (for marketStatus and the book). */
export const infoFromMeta = m => ({ type: m?.instrumentType, tz: m?.exchangeTimezoneName,
  ctp: m?.currentTradingPeriod || null, lastDataTs: Number.isFinite(m?.regularMarketTime) ? m.regularMarketTime : null });

/** When an answer's data was fetched from Yahoo (ms): `now` less the server cache's age, or null
    for a copy the server served stale (X-CD-Cache: stale: Yahoo did not answer, so it tells
    nothing about today; fix round 1). `ans` = api.js's {cache, age (s)}. */
export function answerAt(ans, now){
  if(!ans || ans.cache === "stale") return null;
  const age = Number.isFinite(ans.age) && ans.age > 0 ? ans.age : 0;
  return now - age * 1000;
}
/** How old an answer's data is, whatever it tells about today (item 33 fix round 1: which of two copies
    of the same facts is newer): as answerAt, and a copy served stale by its own age (null: not given). */
export function dataTime(ans, now){
  if(ans?.cache === "stale") return Number.isFinite(ans.age) ? now - Math.max(0, ans.age) * 1000 : null;
  return answerAt(ans, now);
}

/** Everything known about each symbol's market, collected from the answers the app gets anyway
    (no request of its own): chart meta (loader), quotes (the chart symbol's delay quote, which
    also asks for watchlist symbols not seen yet), spark entries (watchlist polls) and the trading
    week the chart's bars show (loader). Each note's `at` is when that answer was fetched (answerAt;
    null or missing for a stale copy): the latest is the symbol's checkedAt, which the holiday rule
    needs (fix round 1).
    session(sym, now) caches its answer until it can change (validUntil) or new information came. */
export function createSessionBook(){
  const book = new Map();              // SYM -> info {type, tz, ctp, regular, marketState, marketStateAt, lastDataTs, checkedAt, week, delayMin, late, quoted, v}
  const cache = new Map();             // SYM -> {v, session}
  const owner = new WeakMap();         // chart meta object -> SYM it was noted for (the header, quote.js)
  const key = sym => String(sym || "").toUpperCase();
  const get = sym => { const k = key(sym); let i = book.get(k); if(!i){ i = { v: 0 }; book.set(k, i); } return i; };
  const seen = (i, ts) => { if(Number.isFinite(ts) && !(i.lastDataTs >= ts)) i.lastDataTs = ts; };
  // final audit A3: the times the book keeps of its own are the data source's (clock.js), as the periods are
  const checked = (i, at) => { if(!Number.isFinite(at)) return; const s = sourceNow(at) / 1000; if(!(i.checkedAt >= s)) i.checkedAt = s; };
  // item 38 fix round 2: how late the feed is, by the trades its answers show (a stale copy's tell nothing)
  // and the data source's clock
  const trade = (i, ts, part, at) => { if(Number.isFinite(at)) i.late = noteTrade(i.late, ts, part, sourceNow(at)); };
  /* Final audit A3: `now` is this PC's clock (its callers compare the answer with times they took from it); the
     session is that of the moment the data source's clock reads then, and its times are handed out on this PC's
     clock, so a PC 81 s slow meets the open and the close on time, not 81 s late. */
  function session(sym, now){
    const k = key(sym), i = book.get(k) || null, c = cache.get(k), v = i ? i.v : -1, off = clockOffset();
    if(c && c.v === v && c.off === off && now < c.session.validUntil && now >= c.at) return c.session;
    const s = onPcClock(classifySession(i, now + off, sym), off);
    cache.set(k, { v, off, at: now, session: s });
    return s;
  }
  return {
    /** A chart answer's meta for `sym` (load or live tick), fetched at `at` (ms; omit for a stale copy). */
    noteMeta(sym, meta, at){
      if(!meta) return;
      const i = get(sym);
      if(meta.instrumentType) i.type = meta.instrumentType;
      if(meta.exchangeTimezoneName) i.tz = meta.exchangeTimezoneName;
      if(meta.currentTradingPeriod?.regular) i.ctp = meta.currentTradingPeriod;
      seen(i, meta.regularMarketTime);
      checked(i, at);
      trade(i, meta.regularMarketTime, "regular", at);
      if(typeof meta === "object") owner.set(meta, key(sym));
      i.v++;
    },
    /** One v7 quote (any symbol), received at `now`, fetched at `at` (ms; null for a stale copy). */
    noteQuote(q, now, at = now){
      if(!q || !q.symbol) return;
      const i = get(q.symbol);
      if(q.quoteType) i.type = q.quoteType;
      if(q.exchangeTimezoneName) i.tz = q.exchangeTimezoneName;
      if(q.marketState){ i.marketState = q.marketState; i.marketStateAt = sourceNow(now); }
      // (another delay than before: another feed, e.g. a stock's after the bell; its trades tell of it alone)
      const d = delayMinutes(q); if(d != null){ if(i.delayMin != null && i.delayMin !== d) i.late = null; i.delayMin = d; }
      seen(i, q.regularMarketTime);
      checked(i, at);
      for(const [ts, part] of [[q.regularMarketTime, "regular"], [q.preMarketTime, "pre"], [q.postMarketTime, "post"]]) trade(i, ts, part, at);
      i.quoted = true;
      i.v++;
    },
    /** Item 38 fix round 2: the last trade of a chart answer that ends with Yahoo's live row (candles.js
        liveTrade: {ts (s), part} | null), fetched at `at` (ms; null for a stale copy). After hours it is the
        one in the chart's own data that is newer than the meta's regularMarketTime. */
    noteTrade(sym, last, at){ if(last) trade(get(sym), last.ts, last.part, at); },
    /** One /api/spark entry (flat shape: {timestamp, close, start, end, ...}), fetched at `at` (ms). */
    noteSpark(sym, e, at){
      if(!e) return;
      const i = get(sym);
      if(Number.isFinite(e.start) && Number.isFinite(e.end) && e.end > e.start) i.regular = { start: e.start, end: e.end };
      const ts = e.timestamp;
      if(Array.isArray(ts) && ts.length) seen(i, ts[ts.length - 1]);
      checked(i, at);
      i.v++;
    },
    /** The trading week `sym`'s chart bars show (learnTradingWeek; null: nothing learned, the
        zone's week stands). */
    noteWeek(sym, week){
      if(week == null) return;
      const i = get(sym);
      if(i.week !== week){ i.week = week; i.v++; }
    },
    info: sym => book.get(key(sym)) || null,
    /** True once a quote told this symbol's kind, zone and delay. */
    hasQuote: sym => !!book.get(key(sym))?.quoted,
    /** The exchange delay of `sym`'s feed in ms (0 when real time or unknown). */
    delayMs: sym => ((book.get(key(sym))?.delayMin) || 0) * 60000,
    /** What its trades tell of how late it is (bar-clock.js noteTrade; the source's clock), or null. */
    late: sym => book.get(key(sym))?.late || null,
    session,
    /** The session of the symbol whose chart meta `meta` is (the object given to noteMeta, which
        live ticks merge into), or null when it was never noted: the header label then agrees with
        the poller exactly, including holidays and learned weeks (fix round 1). */
    sessionOfMeta(meta, now){
      const k = meta && typeof meta === "object" ? owner.get(meta) : null;
      return k ? session(k, now) : null;
    },
  };
}
/** The app's session book (filled by loader.js and watchlist.js, read by feed.js). */
export const sessions = createSessionBook();

/* ---- cadence for a session ---- */
/** True while a stream keeps polling after a close: the feed's delay plus SETTLE_MS. */
export function settling(session, nowMs, delayMs = 0){
  return session.state === "closed" && session.since != null && nowMs < session.since + delayMs + SETTLE_MS;
}
/** Fix round 2: true while a closed market's official close may still be published: until
    FINAL_MS after the close plus the feed's delay (the settle is the first part of it). */
export function awaitingFinal(session, nowMs, delayMs = 0){
  return session.state === "closed" && session.since != null && nowMs < session.since + delayMs + FINAL_MS;
}
/** The chart's polling period (ms) in `session`, or null: closed, no polling. After a close: 60 s
    while settling, then 5 min while the official close may still come (fix round 2), then none. */
export function chartCadence(session, { intraday = false, prepost = false, now = 0, delayMs = 0 } = {}){
  switch(session.state){
    case "closed": return settling(session, now, delayMs) ? CHART_MS.extended
                        : awaitingFinal(session, now, delayMs) ? CHART_MS.final : null;
    case "pre": case "post": return intraday && prepost ? CHART_MS.extendedIntraday : CHART_MS.extended;
    default: return intraday ? CHART_MS.regularIntraday : CHART_MS.regularDaily;      // regular, unknown
  }
}
/** One watchlist symbol's polling period (ms) in `session`. A closed member is asked every 5 min
    (WATCH_MS.closed = CHART_MS.final), so its official close arrives with no window of its own. */
export function watchCadence(session, { now = 0, delayMs = 0, noData = false } = {}){
  switch(session.state){
    case "closed": return settling(session, now, delayMs) ? WATCH_MS.extended : WATCH_MS.closed;
    case "pre": case "post": return WATCH_MS.extended;
    // fix round 3: a symbol Yahoo answered without data (delisted, renamed, mistyped) has no
    // session to learn; asking every 30 s would only repeat the 404. Ask at the closed pace.
    case "unknown": return noData ? WATCH_MS.closed : WATCH_MS.regular;
    default: return WATCH_MS.regular;
  }
}
/** Item 47: the Settings dialog's polling choice applied to a cadence above (ms; null = no polling).
    "auto" is the cadence itself; "fast" halves it (never under 5 s); "slow" triples it (at most
    5 min); "manual" never polls (null). Periods of 5 min and more (a closed market's check and the
    wait for the official close) are kept in "fast" and "slow". */
export function pollPeriod(period, mode){
  if(mode === "manual") return null;
  if(period == null || !Number.isFinite(period) || period >= CHART_MS.final) return period;
  if(mode === "fast") return Math.max(POLL_FLOOR_MS, Math.round(period / 2));
  if(mode === "slow") return Math.min(CHART_MS.final, period * 3);
  return period;
}
export const POLL_FLOOR_MS = 5000;
/** A closed market's data is current when it was fetched after the close (plus the feed's delay:
    the session's last bars of a delayed feed arrive that much later). Unknown close: current.
    The pill then reads CLOSED, also while the chart still polls for the official close (fix
    round 2). The threshold stays the close (not the end of FINAL_MS): a page that wakes inside
    that window gets the ordinary 5-min polls, never a quiet reload on every poll. */
export function closedCurrent(dataAt, session, delayMs = 0){
  if(session.state !== "closed" || dataAt == null) return false;
  return session.since == null || dataAt >= session.since + delayMs;
}

/* ---- the scheduler's arithmetic (feed.js uses exactly these) ---- */
/** A timer factor within ±10% (r in [0, 1); Math.random by default). */
export const jitterFactor = (r = Math.random()) => 0.9 + 0.2 * r;
/** Where a stream's next delay counts from: the latest of its last scheduled run, its last
    success and its last failed request (a user's load that failed counts as an attempt; item 7). */
export const pollFrom = (lastRun, s) => Math.max(lastRun || 0, s.lastOkAt || 0, s.lastFailAt || 0);

/** When the chart stream's next poll is due (ms).
    from     the latest of its last scheduled run, last success and last failed request;
    period   chartCadence (null: closed and settled);
    closed   null, or {current, until} while period is null (current: closedCurrent);
    openedAt the open of the session in force (the first poll after an open waits openDelay). */
export function chartDueAt({ from, failures = 0, period, jitter = 1, closed = null, openedAt = null, openDelay = OPEN_DELAY_MS.chart }){
  if(failures) return from + nextPollDelay(period ?? BACKOFF_STEPS[0], failures);
  if(period == null){
    if(closed && !closed.current) return from;                    // not current as of the close: catch up now
    return closed && closed.until != null ? closed.until + openDelay * jitter : Infinity;
  }
  const due = from + period * jitter;
  return openedAt != null && from < openedAt ? Math.max(due, openedAt + openDelay * jitter) : due;
}
/** When the watchlist stream's next poll is due (ms). period = the fastest member's cadence;
    opensAt = the earliest next open among closed members; latestOpen = the latest open among
    members in session (the first poll after it waits openDelay). */
export function watchDueAt({ from, failures = 0, period, jitter = 1, opensAt = null, latestOpen = null, openDelay = OPEN_DELAY_MS.watch }){
  if(failures) return from + nextPollDelay(period, failures);
  let due = from + period * jitter;
  if(opensAt != null && opensAt > from) due = Math.min(due, opensAt + openDelay * jitter);
  if(latestOpen != null && from < latestOpen) due = Math.max(due, latestOpen + openDelay * jitter);
  return due;
}
/** The members a watchlist poll asks for: each one whose own cadence has run out since it was
    last fetched (a tolerance of 15% of the stream's period absorbs the jitter), or never fetched.
    members = [{sym, period, fetchedAt}]. */
export function watchDueSymbols(members, now, streamPeriod){
  const tol = Math.max(2000, 0.15 * streamPeriod);
  return members.filter(m => m.fetchedAt == null || now - m.fetchedAt >= m.period - tol).map(m => m.sym);
}
/** Item 13: how often a watchlist sparkline is fetched again (the prices come from /api/quote). */
export const SPARK_MS = 5 * 60000;
/** Item 13: the members whose sparkline a watchlist poll fetches along with its quotes: never
    fetched (first paint, a symbol just added), or fetched SPARK_MS ago (less the same tolerance as
    watchDueSymbols) unless its market is closed and the sparkline was fetched after that close
    (closedCurrent, with its feed's delay: a closed day's line no longer changes, so a weekend
    costs no sparkline requests). A symbol Yahoo had no data for is fetched only once.
    members = [{sym, session}]; sparkAtOf(sym) = when its sparkline was last fetched fresh (ms). */
export function sparkDueSymbols(members, now, { sparkAtOf, delayOf = () => 0, noDataOf = () => false, streamPeriod = WATCH_MS.regular }){
  const tol = Math.max(2000, 0.15 * streamPeriod);
  return members.filter(m => {
    const at = sparkAtOf(m.sym);
    if(at == null) return true;
    if(noDataOf(m.sym) || now - at < SPARK_MS - tol) return false;
    return !closedCurrent(at, m.session, delayOf(m.sym));
  }).map(m => m.sym);
}
/** A watchlist's plan at `now`: members with their sessions and cadences, the stream period (the
    fastest member's), the earliest next open among closed members, the latest open among members
    in session, how many are in session, and `closedCurrent`: every member's market is closed and
    its row was fetched after that close (closedCurrent per member, with its own feed's delay), so
    the watchlist stream reads CLOSED like the chart (fix round 2). sessionOf(sym) and delayOf(sym)
    / fetchedAtOf(sym) come from the app (session book, watchlist). noDataOf(sym) (fix round 3):
    the last answer had no data for it; such a member with no known session is polled every
    5 min and counts neither as open nor against closedCurrent. periodOf(p) (item 47): each
    member's cadence as the polling setting makes it (pollPeriod; never null here: "manual" is
    the scheduler's to handle). */
export function watchPlan(symbols, now, { sessionOf, delayOf = () => 0, fetchedAtOf = () => null, noDataOf = () => false, periodOf = p => p }){
  const members = [];
  let period = WATCH_MS.closed, opensAt = null, latestOpen = null, open = 0, current = symbols.length > 0;
  for(const sym of symbols){
    const s = sessionOf(sym), delayMs = delayOf(sym), fetchedAt = fetchedAtOf(sym);
    const noData = s.state === "unknown" && !!noDataOf(sym);
    const p = periodOf(watchCadence(s, { now, delayMs, noData }));
    members.push({ sym, session: s, period: p, fetchedAt });
    if(p < period) period = p;
    if(noData) continue;                      // no market to be open or closed: left out of both
    if(s.state === "closed"){
      if(s.until != null && (opensAt == null || s.until < opensAt)) opensAt = s.until;
      if(!closedCurrent(fetchedAt, s, delayMs)) current = false;
    }
    else{ open++; current = false; if(s.openedAt != null && (latestOpen == null || s.openedAt > latestOpen)) latestOpen = s.openedAt; }
  }
  return { members, period, opensAt, latestOpen, open, total: symbols.length, closedCurrent: current };
}

/** The close -> open hand-over for the chart stream (feed.js calls step() every beat). While the
    view's market is closed and settled (`closed` = {current}), it remembers whether the data was
    current as of the close; on the first beat the same view's market is open again it returns the
    time from which that data counts as current: the open (nothing traded in between), or `now`
    if that is earlier. Otherwise null. `key` names the view (symbol, interval, range). */
export function createOpenCarry(){
  let seen = null;
  return {
    step(key, closed, openedAt, now){
      if(closed){ seen = { key, current: !!closed.current }; return null; }
      if(!seen) return null;
      const s = seen; seen = null;
      return s.key === key && s.current && openedAt != null ? Math.min(now, openedAt) : null;
    },
  };
}

/** The cadence a stream has had over time, for item 7's thresholds: a stream's data may be as
    old as the slowest cadence in force since it was fetched (a switch from 60 s pre-market polls
    to 10 s regular ones must not make 50 s old data look stale). null (closed) counts as Infinity. */
export function createPeriodLog(max = 16){
  const log = [];                       // [{at, p}] ascending
  return {
    note(at, p){
      const v = p == null ? Infinity : p;
      if(log.length && log[log.length - 1].p === v) return;
      log.push({ at, p: v });
      if(log.length > max) log.shift();
    },
    /** The slowest cadence in force at any time in [t, now] (the current one when t is null). */
    maxSince(t){
      if(!log.length) return Infinity;
      let m = log[log.length - 1].p;
      if(t == null) return m;
      for(let i = log.length - 1; i >= 0; i--){
        m = Math.max(m, log[i].p);
        if(log[i].at <= t) break;
      }
      return m;
    },
    current: () => log.length ? log[log.length - 1].p : Infinity,
  };
}
