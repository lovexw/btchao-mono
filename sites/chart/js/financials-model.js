/* ---------------- the Financials tab: the model (item 15), pure: no DOM ----------------
   What the tab shows, from two answers the app already has or asks once per symbol:
     timeseries  /api/timeseries (Yahoo's fundamentals-timeseries, no crumb; 12 h server cache):
                 revenue, net income, diluted EPS and free cash flow, quarterly and annual, plus the
                 trailing P/E history. Yahoo gives the newest FIVE quarters and FOUR years of each
                 in a window (checked live 2026-11-21 on AAPL), so the server answers two windows
                 as one (fix round 1: server/api.py r_timeseries, the second ending 440 days
                 earlier): the charts show the newest five / four, and growth also reaches the
                 older points (AAPL: three of five quarters, four of four years; Yahoo has no
                 quarter before Mar 2025 for it); trailingPeRatio is a dozen dated points;
     summary     the key-stats strip's one /api/summary per symbol (keystats.js heldSummary):
                 earningsHistory + earnings (the last four reports), calendarEvents (the next
                 report's EPS and revenue estimate ranges), financialData (price targets, the
                 consensus), recommendationTrend (four months of analyst counts) and
                 upgradeDowngradeHistory (the server keeps the newest 20).
   Growth is year over year: each point against the point of the same series that ended one year
   earlier (365 days ± YOY_SLACK_DAYS, so 52/53-week years still match). A point with no such
   point in Yahoo's data has no growth ("—"), and growth from a prior value of 0 or below is "n/m"
   (not meaningful).
   Only an equity has a Financials tab (finTabApplies): an index, FX pair, future, coin, ETF or
   fund has no income statement. Every string reaches the page as text (financials.js uses
   textContent), so a firm name from the network cannot inject markup.
   Tested in tests/financials.test.js. */
import { DASH, fmtBig, fmtNum, fmtPrice, fmtDay } from "./format.js";
import { dayNum } from "./metrics.js";
import { pctText } from "./performance-model.js";
import { fiscalLabel } from "./events.js";
import { tzOffsetAt } from "./time.js";

/** The four bar charts, in the order shown; `type` is Yahoo's name without the period prefix. */
export const FIN_SERIES = [
  { id: "revenue", label: "Revenue", type: "TotalRevenue", unit: "money" },
  { id: "netIncome", label: "Net income", type: "NetIncome", unit: "money" },
  { id: "eps", label: "Diluted EPS", type: "DilutedEPS", unit: "eps" },
  { id: "fcf", label: "Free cash flow", type: "FreeCashFlow", unit: "money" },
];
/** Quarterly / Annual: Yahoo's type prefix and how many points the charts keep (all Yahoo gives). */
export const FIN_PERIODS = [
  { id: "quarterly", label: "Quarterly", prefix: "quarterly", keep: 5, word: "quarter" },
  { id: "annual", label: "Annual", prefix: "annual", keep: 4, word: "year" },
];
export const FIN_PERIOD_IDS = FIN_PERIODS.map(p => p.id);
export const PE_TYPE = "trailingPeRatio";
/** Final audit DOCS fix round 1: the P/E at each quarter's end. Checked live 2026-12-03 on AAPL (the audit's checker saw
    MSFT's trailingPeRatio empty too): Yahoo sent trailingPeRatio empty and quarterlyPeRatio with 7 points (asOfDate and
    reportedValue.raw, as trailingPeRatio's),
    so the line is drawn from it when trailingPeRatio has no point above 0. (The per-share types, DilutedEPS and
    BasicEPS, and the share counts came back empty with no other name found: the EPS chart says "No figures from
    Yahoo".) */
export const PE_QUARTER_TYPE = "quarterlyPeRatio";
/** Every type the tab asks for, in ONE request per symbol (the server sorts them for its key). */
export const FIN_TYPES = [...FIN_PERIODS.flatMap(p => FIN_SERIES.map(s => p.prefix + s.type)), PE_TYPE, PE_QUARTER_TYPE];
/** A year-earlier point may end this many days before or after exactly 365 days back. */
export const YOY_SLACK_DAYS = 20;
/** The tab's request timing: a symbol's answer is kept this long (the server's own TTL), a failure
    is asked again after RETRY_MS, a new symbol only once it has stayed on screen SETTLE_MS. */
export const FIN_MAX_AGE = 12 * 3600 * 1000;
export const RETRY_MS = 60 * 1000;
export const SETTLE_MS = 400;
/** How many rating changes the tab lists. */
export const UPGRADES_SHOWN = 5;
/** The recommendation trend's five counts, best first, with the class their colour comes from. */
export const REC_KEYS = [
  { id: "strongBuy", label: "Strong buy", cls: "sb" },
  { id: "buy", label: "Buy", cls: "b" },
  { id: "hold", label: "Hold", cls: "h" },
  { id: "sell", label: "Sell", cls: "s" },
  { id: "strongSell", label: "Strong sell", cls: "ss" },
];
const ACTIONS = { up: "Upgrade", down: "Downgrade", init: "Initiated", main: "Maintained", reit: "Reiterated" };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const fin = v => typeof v === "number" && Number.isFinite(v);
const str = v => typeof v === "string" && v.trim() ? v.trim() : null;
const rawOf = v => v && typeof v === "object" && !Array.isArray(v) ? v.raw : v;     // Yahoo's {raw, fmt}, or a plain number
const numOf = v => { const x = typeof v === "string" && v.trim() ? Number(v) : rawOf(v); return fin(x) ? x : null; };
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Only an equity has statements to show. */
export const finTabApplies = kind => kind === "equity";

/* ---------------- the timeseries answer ---------------- */
/** Yahoo's fundamentals-timeseries JSON -> {types: {name: [{end "YYYY-MM-DD", value, currency}]},
    count}: each type's points in date order, one per end date (the last one Yahoo lists wins),
    points without a finite value or a date left out. */
export function parseTimeseries(data){
  const res = data?.timeseries?.result;
  const types = {};
  let count = 0;
  if(!Array.isArray(res)) return { types, count };
  for(const r of res){
    const type = r?.meta?.type?.[0];
    if(typeof type !== "string" || !Array.isArray(r[type])) continue;
    const byEnd = new Map();
    for(const v of r[type]){
      if(!v || typeof v.asOfDate !== "string" || !DAY_RE.test(v.asOfDate)) continue;
      const value = numOf(v.reportedValue);
      if(value == null) continue;
      byEnd.set(v.asOfDate, { end: v.asOfDate, value, currency: str(v.currencyCode) });
    }
    const pts = [...byEnd.values()].sort((a, b) => (a.end < b.end ? -1 : a.end > b.end ? 1 : 0));
    if(pts.length){ types[type] = pts; count += pts.length; }
  }
  return { types, count };
}
/** The points of one chart: `period` "quarterly" | "annual", `series` an FIN_SERIES id. */
export function seriesPoints(parsed, period, series){
  const p = FIN_PERIODS.find(x => x.id === period), s = FIN_SERIES.find(x => x.id === series);
  if(!p || !s) return [];
  const pts = parsed?.types?.[p.prefix + s.type] || [];
  return pts.slice(-p.keep);
}
/** Year-over-year growth of each point (ascending dates) against `all` (the same series' points,
    which may reach further back than the ones shown): {g (fraction) | null, prev | null, why:
    "ok" | "none" (no point a year earlier) | "nm" (that point is 0 or below)}. */
export function yoyGrowth(points, all = points){
  return points.map(p => {
    const d = dayNum(p.end);
    let prev = null;
    for(const q of all){
      const gap = d - dayNum(q.end);
      if(gap >= 365 - YOY_SLACK_DAYS && gap <= 365 + YOY_SLACK_DAYS && (!prev || Math.abs(gap - 365) < Math.abs(d - dayNum(prev.end) - 365))) prev = q;
    }
    if(!prev) return { g: null, prev: null, why: "none" };
    if(!(prev.value > 0)) return { g: null, prev, why: "nm" };
    return { g: p.value / prev.value - 1, prev, why: "ok" };
  });
}
/** The month (1-12) the company's fiscal year ends: that of its newest annual point (Yahoo dates
    them at a month's end), or null. */
export function fiscalYearEndMonth(parsed){
  for(const s of FIN_SERIES){
    const pts = parsed?.types?.["annual" + s.type];
    if(pts && pts.length){ const m = DAY_RE.exec(pts[pts.length - 1].end); if(m) return +m[2]; }
  }
  return null;
}
/** A quarter's fiscal label from its end date and the fiscal year's last month: "Q1 FY2026" (AAPL's
    year ends in September, so the December 2025 quarter is the first of FY2026), or null. */
export function fiscalQuarterOf(end, fyMonth){
  const m = DAY_RE.exec(String(end));
  if(!m || !Number.isInteger(fyMonth) || fyMonth < 1 || fyMonth > 12) return null;
  const y = +m[1], mo = +m[2];
  const q = Math.floor((((mo - fyMonth - 1) % 12) + 12) % 12 / 3) + 1;
  const fy = mo > fyMonth ? y + 1 : y;
  return `Q${q} FY${fy}`;
}
/** The bar's short label: "Sep '26" for a quarter, "FY2026" for a year. */
export function periodLabel(end, period){
  const m = DAY_RE.exec(String(end));
  if(!m) return DASH;
  return period === "annual" ? `FY${m[1]}` : `${MONTHS[+m[2] - 1]} '${m[1].slice(2)}`;
}
const longDay = end => { const n = dayNum(end); return Number.isFinite(n) ? fmtDay(n * 86400, { year: true }) : DASH; };

/** Bar geometry in percent of the plot's height: the zero line (`zero`, from the top) and each
    bar's top and height. Positive bars rise from zero, negative ones hang from it; the scale holds
    0, the highest and the lowest value. */
export function barGeometry(values){
  const vs = values.filter(fin);
  const hi = Math.max(0, ...vs), lo = Math.min(0, ...vs), span = hi - lo;
  const pct = v => span > 0 ? v / span * 100 : 0;
  const zero = span > 0 ? pct(hi) : 100;
  return {
    zero,
    bars: values.map(v => !fin(v) ? null : v >= 0 ? { top: zero - pct(v), height: pct(v), neg: false }
                                                   : { top: zero, height: pct(-v), neg: true }),
  };
}
const valueText = (v, unit) => !fin(v) ? DASH : unit === "eps" ? fmtNum(v, 2) : fmtBig(v);
const growthText = gr => gr.why === "ok" ? pctText(gr.g, { digits: 1, compact: true }) : gr.why === "nm" ? "n/m" : DASH;
const signCls = v => !fin(v) || v === 0 ? "" : v > 0 ? "up" : "down";
const round4 = v => Math.round(v * 1e4) / 1e4;

/** One bar chart: {id, label, period, bars: [{label, valueText, growthText, cls, top, height, neg,
    tip}], zero, latest: {valueText, growthText, cls} | null, aria}. */
export function chartModel(parsed, period, seriesId, fyMonth = fiscalYearEndMonth(parsed)){
  const s = FIN_SERIES.find(x => x.id === seriesId), p = FIN_PERIODS.find(x => x.id === period);
  const pts = seriesPoints(parsed, period, seriesId);
  const all = parsed?.types?.[(p?.prefix || "") + (s?.type || "")] || pts;
  const growth = yoyGrowth(pts, all);
  const geo = barGeometry(pts.map(x => x.value));
  const cur = pts.find(x => x.currency)?.currency || "";
  const bars = pts.map((x, i) => {
    const gr = growth[i], g = geo.bars[i] || { top: geo.zero, height: 0, neg: false };
    const when = period === "annual" ? `Fiscal year ended ${longDay(x.end)}`
                                     : [fiscalQuarterOf(x.end, fyMonth), `quarter ended ${longDay(x.end)}`].filter(Boolean).join(" · ");
    const full = s.unit === "eps" ? fmtNum(x.value, 2) : fmtPrice(x.value, 0);
    const vs = gr.why === "ok" ? `${growthText(gr)} year over year (${valueText(gr.prev.value, s.unit)}, ${longDay(gr.prev.end)})`
             : gr.why === "nm" ? `growth not meaningful: a year earlier was ${valueText(gr.prev.value, s.unit)}`
             : `no ${p.word} a year earlier in Yahoo's data`;
    return { end: x.end, label: periodLabel(x.end, period), value: x.value, valueText: valueText(x.value, s.unit),
             growth: gr.g, growthText: growthText(gr), cls: gr.why === "ok" ? signCls(gr.g) : "na",
             top: round4(g.top), height: round4(g.height), neg: g.neg,
             tip: `${when} · ${s.label} ${full}${cur ? " " + cur : ""} · ${vs}` };
  });
  const last = bars.length ? bars[bars.length - 1] : null;
  const aria = !bars.length ? `${s.label}, ${p.label.toLowerCase()}: no data`
    : `${s.label}, ${p.label.toLowerCase()}: ` + bars.map(b => `${b.label} ${b.valueText}${b.growthText !== DASH ? " (" + b.growthText + ")" : ""}`).join(", ");
  return { id: s.id, label: s.label, unit: s.unit, period, bars, zero: round4(geo.zero),
           latest: last ? { valueText: last.valueText, growthText: last.growthText, cls: last.cls } : null, aria };
}

/* ---------------- trailing P/E history ---------------- */
/** The median of finite numbers (null for none). */
export function median(vs){
  const a = vs.filter(fin).sort((x, y) => x - y), n = a.length;
  if(!n) return null;
  return n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2;
}
/** The P/E line: points above 0 (a loss has no P/E) in a 0..100 box (x by date, y down), the
    median's y, the last point, the range and the words. null when there is no point. Final audit DOCS fix round 1:
    Yahoo's trailing P/E points, else its quarter-end ones (PE_QUARTER_TYPE). */
export function peModel(parsed){
  const of = type => (parsed?.types?.[type] || []).filter(p => p.value > 0);
  const trailing = of(PE_TYPE), pts = trailing.length ? trailing : of(PE_QUARTER_TYPE);
  if(!pts.length) return null;
  const vals = pts.map(p => p.value), med = median(vals);
  const lo = Math.min(...vals), hi = Math.max(...vals);
  const d0 = dayNum(pts[0].end), d1 = dayNum(pts[pts.length - 1].end);
  const pad = (hi - lo) * 0.12 || Math.max(hi * 0.05, 0.5);
  const top = hi + pad, bot = lo - pad;
  const y = v => round4((top - v) / (top - bot) * 100);
  const x = d => d1 > d0 ? round4((d - d0) / (d1 - d0) * 100) : 50;
  const xy = pts.map(p => ({ x: x(dayNum(p.end)), y: y(p.value) }));
  const last = pts[pts.length - 1];
  return {
    points: xy, line: xy.map(p => `${p.x},${p.y}`).join(" "), medianY: y(med),
    last: { ...xy[xy.length - 1], value: last.value, text: fmtNum(last.value, 2), end: last.end },
    median: med, medianText: fmtNum(med, 2), lo, hi, rangeText: `${fmtNum(lo, 2)} – ${fmtNum(hi, 2)}`,
    from: longDay(pts[0].end), to: longDay(last.end), count: pts.length,
    aria: `Trailing P/E, ${pts.length} points from ${longDay(pts[0].end)} to ${longDay(last.end)}: now ${fmtNum(last.value, 2)}, median ${fmtNum(med, 2)}, range ${fmtNum(lo, 2)} to ${fmtNum(hi, 2)}`,
  };
}

/* ---------------- earnings record and the next report ---------------- */
/** The last four reports: earningsHistory (EPS actual, estimate, surprise by fiscal period end),
    with the report date and fiscal quarter from earnings.earningsChart.quarterly where it has the
    same period end; a quarter only one of them has is kept. Oldest first. */
export function earningsRecord(mods, fyMonth = null, zone = "America/New_York"){
  const hist = Array.isArray(mods?.earningsHistory?.history) ? mods.earningsHistory.history : [];
  const chart = Array.isArray(mods?.earnings?.earningsChart?.quarterly) ? mods.earnings.earningsChart.quarterly : [];
  const ends = new Set();
  for(const h of hist) if(fin(h?.quarter)) ends.add(h.quarter);
  for(const c of chart) if(fin(c?.periodEndDate)) ends.add(c.periodEndDate);
  const rows = [];
  for(const end of [...ends].sort((a, b) => a - b).slice(-4)){
    const h = hist.find(x => x && x.quarter === end) || {}, c = chart.find(x => x && x.periodEndDate === end) || {};
    const eps = fin(h.epsActual) ? h.epsActual : numOf(c.actual), est = fin(h.epsEstimate) ? h.epsEstimate : numOf(c.estimate);
    let surprise = fin(h.surprisePercent) ? h.surprisePercent * 100 : numOf(c.surprisePct);
    if(surprise == null && fin(eps) && fin(est) && est !== 0) surprise = (eps - est) / Math.abs(est) * 100;
    const endDay = new Date(end * 1000).toISOString().slice(0, 10);
    const fiscal = fiscalLabel(c.fiscalQuarter) || fiscalQuarterOf(endDay, fyMonth);
    const reported = fin(c.reportedDate) ? c.reportedDate : null;
    rows.push({
      end, fiscal, quarter: fiscal ? fiscal.replace(/FY20(\d\d)$/, "FY$1") : periodLabel(endDay, "quarterly"),
      reported, reportedText: reported ? fmtDay(reported, { zone }) : DASH,
      eps, est, epsText: fin(eps) ? fmtNum(eps, 2) : DASH, estText: fin(est) ? fmtNum(est, 2) : DASH,
      surprise, surpriseText: fin(surprise) ? pctText(surprise / 100, { digits: 1 }) : DASH, cls: signCls(surprise),
      tip: [fiscal, `quarter ended ${longDay(endDay)}`, reported ? `reported ${fmtDay(reported, { zone, year: true })}` : null,
            `EPS ${fin(eps) ? fmtNum(eps, 2) : DASH} vs ${fin(est) ? fmtNum(est, 2) : DASH} estimated`,
            fin(surprise) ? `surprise ${pctText(surprise / 100, { digits: 2 })}` : null].filter(Boolean).join(" · "),
    });
  }
  return rows;
}
/** Fix round 1: is one of calendarEvents.earnings' `earningsDate`s today or later on the exchange's
    calendar (`now` ms)? Its estimates are that report's; once every date it lists is past, Yahoo
    has not moved it on to the next report yet and they are the reported quarter's (BRK-B on
    2026-11-21: earningsDate Nov 9, earningsAverage 6.13528, the Q3 estimate in earningsHistory). */
export function calendarUpcoming(ce, zone = "America/New_York", now = Date.now()){
  const day = ts => { const o = zone ? tzOffsetAt(ts, zone) : 0; return Math.floor((ts + (o ?? 0)) / 86400); };
  const today = day(Math.floor(now / 1000));
  return Array.isArray(ce?.earningsDate) && ce.earningsDate.some(t => fin(t) && day(t) >= today);
}
/** Fix round 2: an EPS estimate equal to another "within rounding" (earningsChart's are to the cent). */
export const EST_SAME = 0.005;
/** Fix round 2: are calendarEvents.earnings' estimates (`ce`) the next report's? While one of its
    dates is today or later, yes (calendarUpcoming). Once every date is past it depends on whether
    Yahoo has moved them on before the date: NVDA on 2026-11-21 (date Nov 17, the day it reported;
    earningsAverage 2.88028, the next quarter's, while the reported quarter's estimate in
    earningsHistory is 2.47313) has, BRK-B (date Nov 9; earningsAverage 6.13528 = the reported Q3's
    own estimate) has not. So they are the next report's when the report of that date is the
    newest in the record (reported at most a week before the date or later; without a report date,
    its quarter ended at most 100 days before the date) and its estimate differs from theirs by
    more than rounding. When in doubt they are left out. */
export function calendarAhead(ce, mods, zone = "America/New_York", now = Date.now()){
  if(calendarUpcoming(ce, zone, now)) return true;
  const avg = numOf(ce?.earningsAverage);
  const dates = Array.isArray(ce?.earningsDate) ? ce.earningsDate.filter(fin) : [];
  if(avg == null || !dates.length) return false;
  const rows = earningsRecord(mods, null, zone), last = rows[rows.length - 1];
  if(!last || !fin(last.est)) return false;
  const when = Math.max(...dates);
  const reportedThen = fin(last.reported) ? last.reported >= when - 7 * 86400
                                          : last.end < when && when - last.end <= 100 * 86400;
  return reportedThen && Math.abs(avg - last.est) > EST_SAME;
}
/** The next report: `earn` = keystats-model.js keyFigures().earn ({ts, end, est, days}: the strip's
    own date, so the tab, the strip and the chart's "E in 12d" agree) and calendarEvents.earnings'
    estimate ranges, only while they are the next report's (calendarAhead). Lines of text, or null
    when nothing is known. */
export function nextReport(earn, mods, zone = "America/New_York", now = Date.now()){
  const ce0 = mods?.calendarEvents?.earnings || {};
  const upcoming = calendarUpcoming(ce0, zone, now);
  const ce = upcoming || calendarAhead(ce0, mods, zone, now) ? ce0 : {};
  const lines = [];
  if(earn && fin(earn.ts)){
    const d = fmtDay(earn.ts, { zone, year: true });
    const range = fin(earn.end) ? ` – ${fmtDay(earn.end, { zone, year: true })}` : "";
    const days = fin(earn.days) ? (earn.days <= 0 ? " · today" : earn.days === 1 ? " · tomorrow" : ` · in ${earn.days}d`) : "";
    lines.push({ id: "date", label: "Next report", value: `${d}${range}${days}${earn.est ? " (est.)" : ""}`,
                 tip: earn.est ? "The date is Yahoo's estimate; the company has not announced it yet" : "The date the company announced" });
  }
  const span = (a, l, h, f) => !fin(a) ? null : `${f(a)}${fin(l) && fin(h) ? ` (${f(l)} – ${f(h)})` : ""}`;
  const eps = span(numOf(ce.earningsAverage), numOf(ce.earningsLow), numOf(ce.earningsHigh), v => fmtNum(v, 2));
  const rev = span(numOf(ce.revenueAverage), numOf(ce.revenueLow), numOf(ce.revenueHigh), fmtBig);
  // fix round 2: the next report's estimates with no date for it (NVDA after its report, before
  // Yahoo has a new date): say so, so the lines below read as the next report's
  if((eps || rev) && !lines.length && !upcoming)
    lines.push({ id: "date", label: "Next report", value: "No date yet", tip: "Yahoo has no date for the next report yet; the estimates below are for it" });
  if(eps) lines.push({ id: "eps", label: "EPS est.", value: eps, tip: "Analysts' average EPS estimate for the next report (lowest – highest)" });
  if(rev) lines.push({ id: "rev", label: "Revenue est.", value: rev, tip: "Analysts' average revenue estimate for the next report (lowest – highest)" });
  return lines.length ? lines : null;
}

/* ---------------- analysts ---------------- */
/** The recommendation trend's months, newest first: {period, month, monthLong, counts, total,
    shares (fractions summing to 1), tip}. `now` (ms) names the months: Yahoo's "0m" is this month. */
export function recTrend(mods, now = Date.now()){
  const trend = Array.isArray(mods?.recommendationTrend?.trend) ? mods.recommendationTrend.trend : [];
  const d = new Date(now), y0 = d.getUTCFullYear(), m0 = d.getUTCMonth();
  const out = [];
  for(const t of trend){
    const mm = /^(-?\d+)m$/.exec(String(t?.period || ""));
    if(!mm) continue;
    const off = -Number(mm[1]);
    if(off < 0 || off > 11) continue;
    const counts = {};
    let total = 0;
    for(const k of REC_KEYS){ const v = numOf(t[k.id]); counts[k.id] = fin(v) && v > 0 ? Math.round(v) : 0; total += counts[k.id]; }
    if(!total) continue;
    const mi = ((m0 - off) % 12 + 12) % 12, yr = y0 - (m0 - off < 0 ? 1 : 0);
    out.push({ period: t.period, off, month: MONTHS[mi], monthLong: `${MONTHS_LONG[mi]} ${yr}`, counts, total,
               shares: Object.fromEntries(REC_KEYS.map(k => [k.id, counts[k.id] / total])),
               tip: `${MONTHS_LONG[mi]} ${yr}: ` + REC_KEYS.map(k => `${k.label} ${counts[k.id]}`).join(" · ") + ` (${total} analysts)` });
  }
  return out.sort((a, b) => a.off - b.off).slice(0, 4);
}
/** The price-target range bar: low / mean / median / high from financialData against `price` (the
    live price), positions in percent of the track (which holds the targets and the price, with a
    margin), the upside to the mean. null without low, mean and high. */
export function targetModel(fd, price, prec = 2){
  const low = numOf(fd?.targetLowPrice), mean = numOf(fd?.targetMeanPrice), high = numOf(fd?.targetHighPrice);
  const med = numOf(fd?.targetMedianPrice);
  if(low == null || mean == null || high == null || !(high >= low)) return null;
  const p = fin(price) && price > 0 ? price : null;
  const lo = Math.min(low, p ?? low), hi = Math.max(high, p ?? high);
  const pad = (hi - lo) * 0.06 || Math.max(hi * 0.05, 0.01);
  const a = lo - pad, b = hi + pad;
  const pos = v => fin(v) ? round4((v - a) / (b - a) * 100) : null;
  const t = v => fin(v) ? fmtPrice(v, prec) : DASH;
  const upside = p ? mean / p - 1 : null;
  const n = numOf(fd?.numberOfAnalystOpinions);
  return { low, mean, median: med, high, price: p, upside, n,
           pos: { low: pos(low), mean: pos(mean), median: pos(med), high: pos(high), price: pos(p) },
           lowText: t(low), meanText: t(mean), medianText: t(med), highText: t(high), priceText: t(p),
           upsideText: upside == null ? DASH : pctText(upside, { digits: 1 }), cls: signCls(upside),
           aria: `Analyst price targets${fin(n) ? " (" + n + " analysts)" : ""}: low ${t(low)}, mean ${t(mean)}${med != null ? ", median " + t(med) : ""}, high ${t(high)}`
                 + (p ? `; price ${t(p)}, ${upside == null ? "" : pctText(upside, { digits: 1 }) + " to the mean"}` : "") };
}
/** Words for Yahoo's recommendationKey ("strong_buy" -> "Strong buy"). */
export const recWord = k => { const s = str(k); return !s || s === "none" ? null : (s[0].toUpperCase() + s.slice(1)).replace(/_/g, " "); };
/** The last UPGRADES_SHOWN rating changes, newest first: {ts, date, firm, action, cls, grade, pt, tip}.
    Dates in `zone`, with the year when it is not `now`'s. */
export function upgradesList(mods, now = Date.now(), zone = "America/New_York", n = UPGRADES_SHOWN){
  const hist = Array.isArray(mods?.upgradeDowngradeHistory?.history) ? mods.upgradeDowngradeHistory.history : [];
  const thisYear = new Date(now).getUTCFullYear();
  return hist.filter(x => x && fin(numOf(x.epochGradeDate)))
    .sort((a, b) => numOf(b.epochGradeDate) - numOf(a.epochGradeDate)).slice(0, n)
    .map(x => {
      const ts = numOf(x.epochGradeDate), firm = str(x.firm) || "Unknown firm";
      const act = str(x.action), action = ACTIONS[act] || (act ? act[0].toUpperCase() + act.slice(1) : DASH);
      const from = str(x.fromGrade), to = str(x.toGrade);
      const grade = from && to && from !== to ? `${from} → ${to}` : to || from || "";
      const cur = numOf(x.currentPriceTarget), prior = numOf(x.priorPriceTarget);
      const pp = v => fmtPrice(v, v >= 100 ? 0 : 2);
      const pt = cur > 0 ? (prior > 0 && prior !== cur ? `PT ${pp(prior)} → ${pp(cur)}` : `PT ${pp(cur)}`) : "";
      const year = new Date(ts * 1000).getUTCFullYear() !== thisYear;
      return { ts, date: fmtDay(ts, { zone, year }), firm, action, cls: act === "up" ? "up" : act === "down" ? "down" : "",
               grade, pt,
               tip: [fmtDay(ts, { zone, year: true }), firm, action, grade, str(x.priceTargetAction) && pt ? `${x.priceTargetAction.trim().toLowerCase()} the price target: ${pt.slice(3)}` : pt].filter(Boolean).join(" · ") };
    });
}

/* ---------------- the whole tab ---------------- */
/** Everything the tab paints. `src` = {sym, name, kind, period, ts: {status: "ok" | "pending" |
    "failed" | "nodata" | "waiting" (fix round 2: its chart could not load), parsed}, summary: {status: "ok" | "pending" | "failed" | "none", mods},
    figures: keystats-model.js keyFigures() of the symbol (price, prec, zone, earn, rating), now}. */
export function finModel(src){
  const s = src || {};
  const sym = String(s.sym || "").toUpperCase();
  const period = FIN_PERIOD_IDS.includes(s.period) ? s.period : FIN_PERIOD_IDS[0];
  const ts = s.ts || { status: "pending", parsed: null }, sm = s.summary || { status: "pending", mods: null };
  const f = s.figures || {};
  const parsed = ts.status === "ok" ? ts.parsed : null;
  const fyMonth = parsed ? fiscalYearEndMonth(parsed) : null;
  const notes = [];
  // fix round 2: "waiting" = the chart could not load and nothing says what the symbol is (the tab
  // asks nothing until it loads): one note, no "Loading…", no earnings or analyst groups
  const waiting = ts.status === "waiting";
  if(waiting) notes.push("Waiting for the chart to load.");
  if(ts.status === "failed") notes.push("Financial statements unavailable right now; tries again in a minute.");
  if(ts.status === "nodata") notes.push(`Yahoo has no financial statements for ${sym}.`);
  const charts = parsed ? FIN_SERIES.map(x => chartModel(parsed, period, x.id, fyMonth)) : [];
  const currency = parsed ? Object.values(parsed.types).flat().find(p => p.currency)?.currency || null : null;
  const sub = [period === "annual" ? "Fiscal years, as reported" : "Quarters, as reported", currency,
               fyMonth ? `year ends ${MONTHS[fyMonth - 1]}` : null].filter(Boolean).join(" · ");
  const mods = !waiting && sm.status === "ok" ? sm.mods : null;
  const sumNote = waiting ? ""
                : sm.status === "failed" ? "Unavailable right now (needs Yahoo's sign-in cookie, which the server could not get)."
                : sm.status === "pending" ? "Loading…" : "";
  const zone = f.zone || "America/New_York";
  const earnRows = mods ? earningsRecord(mods, fyMonth, zone) : [];
  const next = !waiting && (mods || f.earn) ? nextReport(f.earn, mods, zone, fin(s.now) ? s.now : Date.now()) : null;
  const trend = mods ? recTrend(mods, s.now) : [];
  const target = mods ? targetModel(mods.financialData, f.price, f.prec) : null;
  const upgrades = mods ? upgradesList(mods, s.now, zone) : [];
  const rating = f.rating && (f.rating.word || fin(f.rating.score))
    ? [f.rating.word, fin(f.rating.score) ? `(${f.rating.score.toFixed(2)})` : null].filter(Boolean).join(" ") + (fin(f.rating.n) ? ` · ${f.rating.n} analysts` : "")
    : mods && recWord(mods.financialData?.recommendationKey) ? recWord(mods.financialData.recommendationKey) : null;
  return {
    sym, period, status: ts.status, notes, sub,
    title: sym ? (s.name ? `${sym} · ${s.name}` : sym) : "",
    loading: ts.status === "pending" ? "Loading…" : "",
    charts, pe: parsed ? peModel(parsed) : null,
    earnings: { status: sm.status, note: sumNote || (mods && !earnRows.length ? "Yahoo has no earnings history for it." : ""), rows: earnRows, next },
    analysts: { status: sm.status, note: sumNote || (mods && !trend.length && !target && !upgrades.length ? "No analyst coverage in Yahoo's data." : ""),
                rating, trend, target, upgrades },
  };
}
