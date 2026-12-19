/* ---------------- chart event markers: dividends, splits, earnings (item 16) ----------------
   Pure (no DOM, no chart library). The chart view (js/chart.js) draws what these return, and
   js/chart-events.js feeds it the earnings and shows the hover tooltip:
   - Dividends and splits come with every v8 chart answer (`events`, chartEventList). Earnings do
     not (`events=earn` returns nothing): they come from the quoteSummary (earningsModel). Checked
     live on 2026-11-21 (AAPL): `earnings.earningsChart.quarterly[].reportedDate` holds the report
     time of each of the last four quarters (epoch seconds, 1769722200 = 2026-01-29 16:30 New York,
     after the close), next to `periodEndDate`; `earningsHistory.history[].quarter` is the fiscal
     period END (1767139200 = 2025-12-31), not the report date. Yahoo gives no older report dates,
     so past earnings are those four quarters.
   - placeOnBars puts each event on the bar that holds it: D/W/M by its exchange-local day (the
     bar whose bucket holds the day), intraday on the bar of its own time on its own day.
   - groupMarks makes one marker per bar and kind (several dividends in one M bar share one marker
     and one tooltip); thinStride keeps every k-th dividend marker when more than THIN_MAX markers
     fall in the visible range (k a power of two: a pan keeps the same markers, a zoom changes k).
   - tipLines gives the hover tooltip's lines: "Dividend $0.26 · ex-date 2026-08-10 · yield at the
     time 0.4%", "Split 4:1 · 2020-08-31", "EPS 2.84 vs 2.67 est · +6.3%". The yield at the time is
     the forward annual dividend over the close before the ex-date, the same on D, W and M (raw
     prices, never the total-return bars: dividendYields, closeBefore).
   - The next earnings date (after the last bar) is drawn by chart.js as a dashed vertical line
     with "E in 12d" (barsAhead places it, earnLabel words it).
   Event times: `local` is the event's instant shifted to exchange-local seconds (ts + the
   exchange's offset at ts: the convention of intraday bar times), computed once per answer. */
import { dateStr, bucketStart, weekStart, projectAnchor, toLocalEpoch } from "./time.js";

/** The Indicators menu's tooltips of the two marker toggles. Yahoo gives report dates for the last
    four quarters only, which the Earnings entry says (plan: "say so in the legend tooltip"). */
export const MENU_TIPS = {
  events: "D under the bar of each ex-dividend date (amount and the yield at the time on hover), S at each split",
  earnings: "E at each of the last four reports Yahoo gives a date for (older ones it does not), green or red by the EPS surprise; the next date as a dashed line. Stocks only; needs the fundamentals feed",
  // item 21
  // final audit NEWS: the newest 50 (was 20)
  news: "N over the bar of each headline the News tab lists for the chart symbol (Yahoo gives the newest 50: about the last day for a busy name, a week or more for a quieter one); the headlines on hover",
};
/** Above this many markers in the visible range the dividend markers are thinned (plan: ~60). */
export const THIN_MAX = 60;
/** Marker kinds in stacking order on one bar, and their letters. Item 21: news headlines ("N",
    drawn over the bar: markSide). Like splits and earnings they are never thinned (at most
    news-model.js NEWS_COUNT of them, grouped per bar); they count against THIN_MAX, so the
    dividends thin around them. */
export const KIND_ORDER = { div: 0, split: 1, earn: 2, note: 3, news: 4, buy: 5, sell: 6 };
/** Item 28: the user's own buys and sells are arrows without a letter (markShape). Item 34: a pinned
    note is a speech bubble (chart.js createNotePrimitive), nearest to its bar of what is over it. */
export const KIND_TEXT = { div: "D", split: "S", earn: "E", note: "", news: "N", buy: "", sell: "" };
/** Item 21: where a kind's marker is drawn: "above" the bar (news) or "below" it (the rest).
    Item 28: a sell's arrow points down from over the bar, a buy's up from under it. Item 34: notes over it. */
export const markSide = kind => kind === "news" || kind === "sell" || kind === "note" ? "above" : "below";
/** Item 28: the marker's shape: arrows for trades, circles for the rest. Item 34: the room a note's
    bubble takes is a square of the library's (drawn transparent: the bubble itself is the primitive's). */
export const markShape = kind => kind === "buy" ? "arrowUp" : kind === "sell" ? "arrowDown" : kind === "note" ? "square" : "circle";
/** Item 28: at most this many trades in one bar's tooltip (then "+N more trades"). */
export const TRADE_TIP_MAX = 6;
/** Item 21: at most this many headlines in one bar's tooltip (then "+N more headlines"). */
export const NEWS_TIP_MAX = 4;
/** Item 34: at most this many pinned notes in one bar's tooltip (then "+N more notes"), and this much
    of each: a note pinned on the chart in full (notes-model.js PIN_MAX); the Notes tab has the rest of
    a longer entry. */
export const NOTE_TIP_MAX = 4, NOTE_TIP_CHARS = 280;
const DAY = 86400;
const fin = v => typeof v === "number" && Number.isFinite(v);
const numOf = v => fin(v) ? v : typeof v === "string" && /^\s*[-+]?\d+(\.\d+)?\s*$/.test(v) ? Number(v) : null;
const first = (...vs) => { for(const v of vs) if(fin(v)) return v; return null; };
const utcDays = day => { const [y, m, d] = day.split("-").map(Number); return Date.UTC(y, m - 1, d) / 86400000; };

/** A split's ratio as "4:1": Yahoo's splitRatio when it reads as one, else numerator:denominator. */
export function splitRatio(s, num, den){
  const m = typeof s === "string" ? /^\s*(\d+(?:\.\d+)?)\s*[:/]\s*(\d+(?:\.\d+)?)\s*$/.exec(s) : null;
  if(m) return `${Number(m[1])}:${Number(m[2])}`;
  return fin(num) && fin(den) && num > 0 && den > 0 ? `${num}:${den}` : "";
}

/** The dividends and splits of a v8 chart answer's `events` ({dividends: {k: {amount, date}},
    splits: {k: {date, numerator, denominator, splitRatio}}}) as one list in time order:
    {kind: "div", ts, local, amount} | {kind: "split", ts, local, num, den, ratio}. `off(ts)` is the
    exchange's offset in seconds (time.js offsetFnFor). Entries without a numeric date (or a
    dividend without a positive amount) are left out. */
export function chartEventList(ev, off = () => 0){
  const out = [];
  for(const e of Object.values(ev?.dividends || {})){
    if(e && fin(e.date) && fin(e.amount) && e.amount > 0) out.push({ kind: "div", ts: e.date, amount: e.amount });
  }
  for(const e of Object.values(ev?.splits || {})){
    if(!e || !fin(e.date)) continue;
    const num = fin(e.numerator) ? e.numerator : null, den = fin(e.denominator) ? e.denominator : null;
    out.push({ kind: "split", ts: e.date, num, den, ratio: splitRatio(e.splitRatio, num, den) });
  }
  for(const x of out) x.local = x.ts + (off(x.ts) || 0);
  return out.sort((a, b) => a.ts - b.ts || KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
}

/** "1Q2026" (Yahoo's fiscalQuarter) -> "Q1 FY2026"; anything else -> null. */
export function fiscalLabel(s){
  const m = typeof s === "string" ? /^\s*([1-4])Q(\d{4})\s*$/.exec(s) : null;
  return m ? `Q${m[1]} FY${m[2]}` : null;
}

/** The earnings a symbol's markers show, from its quoteSummary modules (`mods`, flattened by the
    server: earnings, earningsHistory, calendarEvents) and `next` = the next earnings date exactly
    as the key-stats strip finds it ({ts, end, est} | null: keystats-model.js keyFigures().earn, so
    the chart's "E in 12d" and the strip's "12d" agree). `divRate` = the annual dividend
    (summaryDetail / quote), the yield's last resort (dividendYields).
    Returns {past: [{kind: "earn", ts, eps, est, surprise (percent), fiscal}], next: {kind: "next",
    ts, end, estimated, epsAvg, epsLow, epsHigh} | null, divRate} or null when it has none of them.
    past: the quarters Yahoo gives a report date for (earnings.earningsChart.quarterly
    reportedDate; the EPS figures from there, else from earningsHistory for the same period end).
    A next date within 3 days of a past report is that report (Yahoo keeps the date it just passed
    for a while): dropped. */
export function earningsModel(mods, next = null, divRate = null){
  const m = mods && typeof mods === "object" ? mods : {};
  const q = Array.isArray(m.earnings?.earningsChart?.quarterly) ? m.earnings.earningsChart.quarterly : [];
  const hist = Array.isArray(m.earningsHistory?.history) ? m.earningsHistory.history : [];
  const past = [];
  for(const r of q){
    if(!r || !fin(r.reportedDate) || past.some(p => p.ts === r.reportedDate)) continue;
    const h = fin(r.periodEndDate) ? hist.find(x => x && x.quarter === r.periodEndDate) : null;
    const eps = first(r.actual, h?.epsActual), est = first(r.estimate, h?.epsEstimate);
    let surprise = numOf(r.surprisePct);
    if(surprise == null && fin(h?.surprisePercent)) surprise = h.surprisePercent * 100;   // a fraction there
    if(surprise == null && fin(eps) && fin(est) && est !== 0) surprise = (eps - est) / Math.abs(est) * 100;
    past.push({ kind: "earn", ts: r.reportedDate, eps, est, surprise, fiscal: fiscalLabel(r.fiscalQuarter) });
  }
  past.sort((a, b) => a.ts - b.ts);
  const ce = m.calendarEvents?.earnings || {};
  let nx = null;
  if(next && fin(next.ts) && !past.some(p => Math.abs(p.ts - next.ts) < 3 * DAY)){
    nx = { kind: "next", ts: next.ts, end: fin(next.end) && next.end > next.ts ? next.end : null, estimated: next.est === true,
           epsAvg: first(ce.earningsAverage), epsLow: first(ce.earningsLow), epsHigh: first(ce.earningsHigh) };
  }
  const rate = fin(divRate) && divRate > 0 ? divRate : null;
  if(!past.length && !nx && rate == null) return null;
  return { past, next: nx, divRate: rate };
}

/** Each item ({local, ...}) on the bar that holds it among `bars` (ascending times: "YYYY-MM-DD"
    on D/W/M, exchange-local epoch seconds intraday), as a copy with `i` = that bar's index.
    D/W/M: the item's exchange-local day goes to the bar whose bucket (time.js bucketStart) holds
    it, i.e. the latest bar on or before the bucket's start (a day without a bar of its own goes to
    the bar before it), never past the last bar's bucket nor before the first. Intraday: the bar
    that holds its time on its own exchange-local day, i.e. that day's latest bar starting at or
    before it (a dividend at the open: the open's bar; a report after the close: the day's last
    regular bar, or with extended hours the after-hours bar holding it, 16:00 for 16:30 on 1h), else
    the day's first bar (a report before the open on a regular-hours chart). Items on no bar
    (before the first, after the last, a day without bars) are left out, but for a headline (final
    audit A3): intraday, one of a day without bars goes on the next bar. Item 21: an item with a
    `place` (exchange-local seconds) is placed by it instead of `local` (newsPlace). */
export function placeOnBars(items, bars, intraday, interval){
  const n = bars ? bars.length : 0, out = [];
  if(!n) return out;
  for(const x of items || []){
    if(!x || !fin(x.local)) continue;
    const at = fin(x.place) ? x.place : x.local;
    let i = -1;
    if(intraday){
      const t = at, day = Math.floor(t / DAY);
      let lo = 0, hi = n;                                       // lo = the first bar after t
      while(lo < hi){ const mid = (lo + hi) >> 1; if(bars[mid].time <= t) lo = mid + 1; else hi = mid; }
      if(lo > 0 && Math.floor(bars[lo - 1].time / DAY) === day) i = lo - 1;      // the bar that holds t
      else if(lo < n && Math.floor(bars[lo].time / DAY) === day) i = lo;         // before the day's first bar
      // final audit A3: a headline of a day without bars (a weekend, a holiday) on the next bar after it, as TradingView
      // does (one after the last bar is on the last bar already: newsPlace); never one from before the bars loaded
      else if(x.kind === "news" && lo > 0 && lo < n) i = lo;
    } else {
      const b = bucketStart(dateStr(at), interval);
      if(b < bars[0].time || b > bars[n - 1].time) continue;
      let lo = 0, hi = n - 1;
      while(lo <= hi){ const mid = (lo + hi) >> 1; if(bars[mid].time <= b){ i = mid; lo = mid + 1; } else hi = mid - 1; }
    }
    if(i >= 0) out.push({ ...x, i });
  }
  return out;
}

/** Item 21: headlines that came out after the last bar (a weekend's on a stock's D chart, the
    night's on an intraday one) go on the last bar: each item gets `place` = its `local`, at most
    the end of the last bar's day (D/W/M, `lastTime` "YYYY-MM-DD") or the last bar's own time
    (intraday). A headline is never in the future, so none is lost past the right edge. */
export function newsPlace(items, lastTime){
  const last = typeof lastTime === "string" ? utcDays(lastTime) * DAY + DAY - 1 : fin(lastTime) ? lastTime : null;
  return (items || []).map(x => ({ ...x, place: last != null && fin(x.local) && x.local > last ? last : x.local }));
}

/** Item 34: pinned notes (`local` = the bar each is pinned to, exchange-local seconds) as items
    placeOnBars puts on a bar of any interval, as item 5's drawing anchors are: each gets `place`.
    Intraday: the bar that holds its time on its own day, a daily pin (local midnight) its day's first
    bar; D/W/M: the bar whose bucket holds its day. A day without bars (a Monday holiday's W bar, a
    month that begins on a Sunday): the next bar (time.js projectAnchor). One after the last bar (an
    after-hours bar's while extended hours are off, a weekend day) is on the last bar for 4 days.
    Outside the loaded bars: left out (the note is kept, it is only not drawn). */
export function notePlace(items, bars, intraday, interval, rollWeekend = false){
  const n = bars ? bars.length : 0, out = [];
  if(!n) return out;
  let times = null;
  for(const x of items || []){
    if(!x || !fin(x.local)) continue;
    if(intraday && placeOnBars([{ local: x.local }], bars, true, interval).length){ out.push({ ...x, place: x.local }); continue; }
    if(!times) times = bars.map(b => b.time);
    const t = projectAnchor(x.local, times, interval, { rollWeekend }), last = toLocalEpoch(times[n - 1]);
    let place = t == null ? null : toLocalEpoch(t);
    if(place == null && x.local >= last && Math.floor(x.local / DAY) - Math.floor(last / DAY) <= 4) place = last;
    if(place != null) out.push({ ...x, place });
  }
  return out;
}

/** A dividend that is more than this many times the median amount of the chart's dividends is an
    extra (special) one: it counts once in its yield, never times the payment frequency. */
export const SPECIAL_DIV = 2.5;
const median = xs => { if(!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[s.length >> 1]; };
/** Payments a year for a gap of `g` days between two dividends (monthly, quarterly, half-yearly, yearly). */
export const payFrequency = g => g < 45 ? 12 : g < 135 ? 4 : g < 270 ? 2 : 1;
/** The close a dividend of `amount` on bar `i` of `raw` (bars as traded, with item 17's dividend
    factors `af` = adjclose / close) is measured against: the close before its ex-date. Yahoo's
    factor steps by (1 − amount / that close) from the bar before the ex-date's bar to that bar
    on D, W and M bars alike (adjclose follows CRSP's rule), so it is amount / (1 − af(i−1) / af(i)):
    checked live on AAPL 2026-11-21, D 1Y, W 5Y and M 10Y give 313.32 / 313.32 / 313.34 for the
    Aug 10 dividend (the D close before it 313.33; the three bars' own closes 308.26 / 305.93 /
    316.85). Without such a step (intraday bars carry no factors, a factor Yahoo has not updated
    yet, two dividends on one bar: `shared`), or an implausible one, the bar's own raw close. */
export function closeBefore(raw, i, amount, shared = false){
  const c = raw?.[i]?.close;
  if(!fin(c) || c <= 0) return null;
  if(shared || i < 1 || !fin(amount) || amount <= 0) return c;
  const f = b => fin(b?.af) && b.af > 0 ? b.af : 1;
  const step = 1 - f(raw[i - 1]) / f(raw[i]);
  const p = step > 0 ? amount / step : null;
  return fin(p) && p > c / 2 && p < c * 2 ? p : c;
}
/** The dividend yield at the time of each dividend in `divs` (placed: with `i`; time order), the
    same on every D, W and M chart of a symbol (fix round 1: it was the trailing 12 months where
    the bars reached a year back, else the forward amount, each over its own bar's close, so one
    ex-date read 0.4% on D 1Y and 0.3% on W 5Y): the annual dividend over the close before the
    ex-date (closeBefore: the same price on D, W and M; the RAW prices, never total-return bars).
    The annual dividend is the amount times the payment frequency (the forward rate Yahoo quotes;
    the frequency read from the median gap between the chart's dividends, so one odd gap does not
    change it); an extra dividend (over SPECIAL_DIV times the median amount) counts once; a lone
    dividend (a short chart, e.g. intraday): `rate` (the annual dividend the summary or quote
    gives now) when it is not older than 400 days at `nowS`. null when none of these is known. */
export function dividendYields(divs, raw, rate = null, nowS = null){
  const gaps = [];
  for(let k = 1; k < divs.length; k++) gaps.push(Math.abs(divs[k].ts - divs[k - 1].ts) / DAY);
  const g = median(gaps), amt = median(divs.map(d => d.amount));
  return divs.map(d => {
    const c = closeBefore(raw, d.i, d.amount, divs.some(e => e !== d && e.i === d.i));
    if(!fin(c) || c <= 0) return null;
    let annual = null;
    if(g != null) annual = d.amount > SPECIAL_DIV * amt ? d.amount : d.amount * payFrequency(g);
    else if(fin(rate) && rate > 0 && (!fin(nowS) || nowS - d.ts < 400 * DAY)) annual = rate;
    return fin(annual) && annual > 0 ? annual / c : null;
  });
}

/** One marker per bar and kind from placed items: [{i, kind: "div" | "split" | "earn", items}] in
    bar order (dividend, split, earnings on the same bar). An earnings date without results yet
    (kind "next" on a bar) is an "earn" marker. Each dividend group carries `o`, its ordinal among
    the dividend groups (the thinning keeps o % k === 0). */
export function groupMarks(placed){
  const map = new Map();
  for(const x of placed){
    const kind = x.kind === "next" ? "earn" : x.kind;
    if(!(kind in KIND_ORDER)) continue;
    const key = x.i + ":" + kind;
    let g = map.get(key);
    if(!g){ g = { i: x.i, kind, items: [] }; map.set(key, g); }
    g.items.push(x);
  }
  const groups = [...map.values()].sort((a, b) => a.i - b.i || KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
  let o = 0;
  for(const g of groups) if(g.kind === "div") g.o = o++;
  return groups;
}

/** How many dividend markers to skip: k = 1, 2, 4, ... such that at most `max` markers fall in
    the visible bar indexes [from, to] (splits and earnings are always kept; only dividends thin).
    `prev`, the stride on screen, is kept while zooming in until the markers would fit in 85% of
    `max` with a smaller one, so a count hovering at the limit does not make markers blink. */
export function thinStride(groups, from, to, max = THIN_MAX, prev = 1){
  let d = 0, r = 0;
  for(const g of groups){ if(g.i < from || g.i > to) continue; if(g.kind === "div") d++; else r++; }
  const need = limit => { const room = Math.max(1, limit - r); let k = 1; while(Math.ceil(d / k) > room && k < 1 << 20) k *= 2; return k; };
  let k = need(max);
  if(prev > k) k = Math.min(prev, need(Math.floor(max * 0.85)));
  return k;
}
/** The groups drawn at stride k (every k-th dividend group; every other group). */
export const thinned = (groups, k) => k <= 1 ? groups : groups.filter(g => g.kind !== "div" || g.o % k === 0);

/** The marker colour field (theme.js palette) of a group: dividends --info, splits --warn, earnings
    green / red by the latest report's EPS surprise (the text-safe up / down colours: the letter is
    text), neutral (--earn-mark) without a surprise or before the results. */
export function markColorKey(g){
  if(g.kind === "div") return "divMark";
  if(g.kind === "split") return "splitMark";
  if(g.kind === "news") return "newsMark";           // item 21 (--news-mark, text-safe on the chart)
  if(g.kind === "note") return "noteMark";           // item 34 (the bubble's fill)
  if(g.kind === "buy") return "buyMark";             // item 28: the text-safe up / down colours
  if(g.kind === "sell") return "sellMark";
  const x = g.items[g.items.length - 1];
  return x.kind !== "earn" || !fin(x.surprise) || x.surprise === 0 ? "earnMark" : x.surprise > 0 ? "earnUp" : "earnDown";
}

/* ---------------- the tooltip's words ---------------- */
/** A dividend amount: "$0.26" in US dollars, else "0.26 EUR"; at least 2 decimals, up to 4 (6 below a cent). */
export function money(v, currency = "USD"){
  if(!fin(v)) return "—";
  let s = v.toFixed(Math.abs(v) < 0.01 ? 6 : 4);
  s = s.replace(/0+$/, ""); const dot = s.indexOf(".");
  if(dot < 0) s += ".00"; else if(s.length - dot - 1 < 2) s += "0".repeat(2 - (s.length - dot - 1));
  const c = String(currency || "").toUpperCase();
  return c === "USD" || !c ? "$" + s : `${s} ${c}`;
}
/** A yield (a fraction) as "0.4%" (two decimals below 0.1%). */
export const fmtYield = y => { const p = y * 100; return (p < 0.1 ? p.toFixed(2) : p.toFixed(1)) + "%"; };
const eps = v => fin(v) ? v.toFixed(2) : "—";
const surprisePct = v => (v > 0 ? "+" : v < 0 ? "-" : "") + Math.abs(v).toFixed(1) + "%";
/** "before the open" | "after the close" | "" for an exchange-local time (`local` seconds) against
    the regular session's open and close (seconds after local midnight; 09:30 and 16:00 by default). */
export function sessionWord(local, session = null){
  const s = ((local % DAY) + DAY) % DAY;
  const open = fin(session?.open) ? session.open : 34200, close = fin(session?.close) ? session.close : 57600;
  return s >= close ? "after the close" : s < open ? "before the open" : "";
}
/** Days from `nowLocal` to `local` (both exchange-local seconds) by the exchange's calendar. */
export const daysUntil = (local, nowLocal) => Math.floor(local / DAY) - Math.floor(nowLocal / DAY);
/** The chart's label of the next earnings date: "E today", "E in 12d". */
export const earnLabel = days => days <= 0 ? "E today" : `E in ${days}d`;
const inDays = d => d <= 0 ? "today" : d === 1 ? "tomorrow" : `in ${d}d`;

/** The tooltip line of one event: {main, sub?} (sub in the secondary colour). ctx = {currency,
    session ({open, close}: sessionWord), nowLocal (exchange-local seconds now: the next date's days),
    wall (item 34: exchange-local seconds -> what the display time zone's clock reads then)}.
    Dividend: "Dividend $0.26 · ex-date 2026-08-10 · yield at the time 0.4%" (`yield` on the item,
    dividendYields); split: "Split 4:1 · 2020-08-31"; a report: "EPS 2.84 vs 2.67 est · +6.3%" with
    "Earnings 2026-01-29 after the close · Q1 FY2026" under it; the next date: "Next earnings
    2027-01-28 · in 68d" with "Estimated date · EPS est 2.91 (2.83–3.18)"; a date that has passed
    without results: "Earnings 2026-11-20 · results not in yet". */
export function tipLine(x, ctx = {}){
  const day = dateStr(x.local);
  switch(x.kind){
    case "div":
      return { main: `Dividend ${money(x.amount, ctx.currency)} · ex-date ${day}` + (fin(x.yield) ? ` · yield at the time ${fmtYield(x.yield)}` : "") };
    case "split":
      return { main: `Split ${x.ratio || "?"} · ${day}` };
    case "earn": {
      const when = [`Earnings ${day}`, sessionWord(x.local, ctx.session)].filter(Boolean).join(" ");
      const sub = [when, x.fiscal].filter(Boolean).join(" · ");
      if(!fin(x.eps)) return { main: `Earnings ${day}`, sub: x.fiscal || "" };
      if(!fin(x.est)) return { main: `EPS ${eps(x.eps)} · no estimate`, sub };
      return { main: `EPS ${eps(x.eps)} vs ${eps(x.est)} est` + (fin(x.surprise) ? ` · ${surprisePct(x.surprise)}` : ""), sub };
    }
    case "next": {
      const nowL = fin(ctx.nowLocal) ? ctx.nowLocal : null;
      if(nowL != null && x.local <= nowL) return { main: `Earnings ${day} · results not in yet` };
      const range = x.end && x.end > x.ts ? ` to ${dateStr(x.end - x.ts + x.local)}` : "";
      const main = `Next earnings ${day}${range}` + (nowL != null ? ` · ${inDays(daysUntil(x.local, nowL))}` : "");
      const est = fin(x.epsAvg) ? `EPS est ${eps(x.epsAvg)}` + (fin(x.epsLow) && fin(x.epsHigh) ? ` (${eps(x.epsLow)}–${eps(x.epsHigh)})` : "") : "";
      const when = x.estimated ? "Estimated date" : sessionWord(x.local, ctx.session);
      return { main, sub: [when ? when[0].toUpperCase() + when.slice(1) : "", est].filter(Boolean).join(" · ") };
    }
    case "news": {                                     // item 21: the headline, then its source and time
      const s = ((x.local % DAY) + DAY) % DAY, hh = String(Math.floor(s / 3600)).padStart(2, "0"), mm = String(Math.floor(s / 60) % 60).padStart(2, "0");
      const title = String(x.title || "");
      return { main: title.length > 110 ? title.slice(0, 109).trimEnd() + "…" : title,
               sub: [x.publisher || "", `${day} ${hh}:${mm}`].filter(Boolean).join(" · ") };
    }
    case "note": {                                     // item 34: the note's text, then its bar (an intraday one's with its time, read as the axis reads it: ctx.wall)
      const timed = ((x.local % DAY) + DAY) % DAY !== 0, w = timed && ctx.wall ? ctx.wall(x.local) : x.local;
      const s = ((w % DAY) + DAY) % DAY, p2 = n => String(n).padStart(2, "0");
      const text = String(x.text || "");
      return { main: text.length > NOTE_TIP_CHARS ? text.slice(0, NOTE_TIP_CHARS - 1).trimEnd() + "…" : text,
               sub: `Note · ${dateStr(w)}${timed ? ` ${p2(Math.floor(s / 3600))}:${p2(Math.floor(s / 60) % 60)}` : ""}` };
    }
    // item 28: the user's trade, worded by its feeder (portfolio-model.js tradeTip)
    case "buy": case "sell": return { main: String(x.main || ""), sub: String(x.sub || "") };
    default: return { main: "" };
  }
}
/** The tooltip of the markers on one bar (groups in stacking order): one line per event; a bar's
    headlines newest first, at most NEWS_TIP_MAX of them, then "+N more headlines" (item 21). */
export function tipLines(groups, ctx = {}){
  const out = [];
  for(const g of groups){
    if(g.kind === "news"){
      const xs = [...g.items].sort((a, b) => b.ts - a.ts);
      for(const x of xs.slice(0, NEWS_TIP_MAX)) out.push(tipLine(x, ctx));
      if(xs.length > NEWS_TIP_MAX) out.push({ main: `+${xs.length - NEWS_TIP_MAX} more headline${xs.length - NEWS_TIP_MAX === 1 ? "" : "s"} in the News tab` });
      continue;
    }
    if(g.kind === "note"){                             // item 34: newest first
      const xs = [...g.items].sort((a, b) => b.ts - a.ts), more = xs.length - NOTE_TIP_MAX;
      for(const x of xs.slice(0, NOTE_TIP_MAX)) out.push(tipLine(x, ctx));
      if(more > 0) out.push({ main: `+${more} more note${more === 1 ? "" : "s"} in the Notes tab` });
      continue;
    }
    if(g.kind === "buy" || g.kind === "sell"){         // item 28: a W / M bar can hold many trades
      for(const x of g.items.slice(0, TRADE_TIP_MAX)) out.push(tipLine(x, ctx));
      const more = g.items.length - TRADE_TIP_MAX;
      if(more > 0) out.push({ main: `+${more} more ${g.kind === "buy" ? "buy" : "sell"}${more === 1 ? "" : "s"} in the Portfolio tab` });
      continue;
    }
    for(const x of g.items) out.push(tipLine(x, ctx));
  }
  return out;
}

/** D/W/M: how many bars after the last one (time `lastTime`) the bar of exchange-local day `day`
    would be: D, the weekdays after the last bar's day up to `day` (holidays are not known ahead;
    the tooltip carries the exact date); W, weeks; M, months. 0 when it is the last bar's own
    bucket (or earlier); null for intraday bars (the label then sits at the right edge). */
export function barsAhead(lastTime, day, interval){
  if(typeof lastTime !== "string" || typeof day !== "string") return null;
  let n;
  if(interval === "1wk") n = Math.round((utcDays(weekStart(day)) - utcDays(lastTime)) / 7);
  else if(interval === "1mo"){
    const [y1, m1] = lastTime.split("-").map(Number), [y2, m2] = day.split("-").map(Number);
    n = (y2 - y1) * 12 + (m2 - m1);
  } else {
    n = 0;
    const a = utcDays(lastTime), b = utcDays(day);
    for(let d = a + 1; d <= b; d++){ const w = (d + 4) % 7; if(w !== 0 && w !== 6) n++; }   // 1970-01-01 was a Thursday
  }
  return Math.max(0, n);
}
