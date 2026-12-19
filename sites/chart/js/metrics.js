/* ---------------- performance and risk metrics (item 14), pure: no DOM, no fetch ----------------
   Everything here works from one symbol's full daily history (the Performance tab asks for it once
   per symbol: /api/chart period1=0, interval 1d) parsed by candles.js parseCandles, so each bar is
   {time: "YYYY-MM-DD" (exchange-local), open, high, low, close, volume, ts, af?}. Returns and risk
   use the dividend-adjusted close (close × af = Yahoo's adjclose, item 17; absent af = 1), so every
   return is a total return. The trend figures use the prices as traded (they match the chart's
   own SMA / RSI with total return off).

   Rules:
   - A period starts at the last bar on or before its calendar anchor (1D: the day before the last
     bar, 1W: 7 days, 1M/3M/6M: calendar months, clamped to the month's end, YTD: Dec 31 of the year
     before, 1Y/3Y/5Y/10Y: 12/36/60/120 months, Max: the first bar). No bar on or before the anchor
     (the history starts later: a recent IPO) = null, shown as "n/a", never as 0.
   - CAGR for 1Y and longer (and Max once it spans a year): (1 + R)^(1 / years) - 1, years = the
     calendar days between the start and the last bar / 365.25.
   - Risk over a window (1Y / 3Y / 5Y) that starts the same way; a window the history does not
     cover is null. Volatility = sample stdev of the daily log returns x sqrt(252) (sqrt(365) for
     crypto). Sharpe and Sortino from the daily simple returns in excess of rf / periods-per-year:
     Sharpe = mean / stdev x sqrt(N), Sortino = mean / downside deviation x sqrt(N) (downside
     deviation = root mean square of the negative excess returns, over every day).
   - Versus a benchmark: daily returns between consecutive dates both series have (so a crypto
     weekend folds into Monday against an equity benchmark), inside the window. Beta = cov / var(b),
     correlation = cov / (sd(a) sd(b)); up / down capture = the geometric mean daily return of the
     symbol on the benchmark's up (down) days over the benchmark's own on those days. Excess return
     per period = the symbol's return minus the benchmark's over the same dates (the benchmark from
     its last bar on or before the symbol's start to its last bar on or before the symbol's last).
   Figures computed from fewer than MIN_RETURNS daily returns are null. */
import { track } from "./indicators.js";
import { quoteTradeDay } from "./candles.js";           // final audit A10 fix round 1: withLiveTrade

export const PERIODS = [
  { id: "1d", label: "1D" }, { id: "1w", label: "1W" }, { id: "1m", label: "1M" }, { id: "3m", label: "3M" },
  { id: "6m", label: "6M" }, { id: "ytd", label: "YTD" },
  { id: "1y", label: "1Y", cagr: true }, { id: "3y", label: "3Y", cagr: true }, { id: "5y", label: "5Y", cagr: true },
  { id: "10y", label: "10Y", cagr: true }, { id: "max", label: "Max", cagr: true },
];
export const PERIOD_IDS = PERIODS.map(p => p.id);
/** The risk windows the tab offers. */
export const RISK_WINDOWS = [{ id: "1y", label: "1Y" }, { id: "3y", label: "3Y" }, { id: "5y", label: "5Y" }];
export const PERIODS_PER_YEAR = { trading: 252, crypto: 365 };
export const MIN_RETURNS = 20;         // the fewest daily returns a statistic is computed from
export const MIN_CAPTURE_DAYS = 5;     // the fewest up (down) benchmark days a capture ratio needs
export const FALLBACK_RF = 0.04;       // risk-free rate when ^IRX cannot be read
const MONTHS = { "1m": 1, "3m": 3, "6m": 6, "1y": 12, "3y": 36, "5y": 60, "10y": 120 };

const fin = v => typeof v === "number" && Number.isFinite(v);
const pad = n => String(n).padStart(2, "0");
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/* ---------------- calendar ---------------- */
/** "YYYY-MM-DD" -> whole days since 1970-01-01 (NaN for anything else). */
export function dayNum(s){
  const m = DAY_RE.exec(String(s));
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000 : NaN;
}
/** Whole days since 1970-01-01 -> "YYYY-MM-DD". */
export function dayStr(n){
  const d = new Date(n * 86400000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}
/** `s` moved by `n` calendar months, the day clamped to the month's last (Mar 31 - 1M = Feb 28/29). */
export function addMonths(s, n){
  const m = DAY_RE.exec(String(s));
  if(!m) return null;
  const t = +m[1] * 12 + (+m[2] - 1) + n, y = Math.floor(t / 12), mo = t - y * 12;
  const last = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
  return `${y}-${pad(mo + 1)}-${pad(Math.min(+m[3], last))}`;
}
/** The calendar anchor of period `id` for a series whose last bar is on `last` (null for Max). */
export function anchorFor(last, id){
  if(id === "1d") return dayStr(dayNum(last) - 1);
  if(id === "1w") return dayStr(dayNum(last) - 7);
  if(id === "ytd") return `${+String(last).slice(0, 4) - 1}-12-31`;
  if(MONTHS[id]) return addMonths(last, -MONTHS[id]);
  return null;
}

/* ---------------- series ---------------- */
const okBar = b => !!b && typeof b.time === "string" && fin(b.close) && b.close > 0;
/** Daily points [{t, c}]: c = the dividend-adjusted close (close x af). Bars without a usable close
    are left out. */
export function adjustedCloses(bars){
  const out = [];
  for(const b of bars || []) if(okBar(b)){ const f = fin(b.af) && b.af > 0 ? b.af : 1; out.push({ t: b.time, c: b.close * f }); }
  return out;
}
/** Index of the last point on or before `day` (-1: none). Points are in date order. */
export function indexOnOrBefore(pts, day){
  let lo = 0, hi = pts.length - 1, ans = -1;
  while(lo <= hi){
    const mid = (lo + hi) >> 1;
    if(pts[mid].t <= day){ ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}
/** Index of the point period `id` starts at, for a series ending on `endDay` (-1: not covered). */
export function periodStart(pts, id, endDay){
  if(!pts.length) return -1;
  if(id === "max") return 0;
  const a = anchorFor(endDay, id);
  return a == null ? -1 : indexOnOrBefore(pts, a);
}
/** The return from the last point on or before `fromDay` to the last on or before `toDay`, or
    null when no point is that early. */
export function returnBetween(pts, fromDay, toDay){
  const s = indexOnOrBefore(pts, fromDay), e = indexOnOrBefore(pts, toDay);
  if(s < 0 || e < s) return null;
  return pts[e].c / pts[s].c - 1;
}
/** Years between two "YYYY-MM-DD" days. */
export const yearsBetween = (a, b) => (dayNum(b) - dayNum(a)) / 365.25;
/** Compound annual growth of a total return over `years` (null under one year: 365 days, the
    shortest a 1Y period can span; 365 / 365.25 is just under 1). */
export const MIN_CAGR_YEARS = 365 / 365.25;
export function cagr(ret, years){
  if(!fin(ret) || !fin(years) || years < MIN_CAGR_YEARS - 1e-9 || ret <= -1) return null;
  return Math.pow(1 + ret, 1 / years) - 1;
}
/** Period `id`'s total return: {ret, start, end, years, cagr} or null (not enough history). */
export function periodReturn(pts, id){
  const e = pts.length - 1;
  if(e < 1) return null;
  const s = periodStart(pts, id, pts[e].t);
  if(s < 0 || s >= e) return null;
  const ret = pts[e].c / pts[s].c - 1, years = yearsBetween(pts[s].t, pts[e].t);
  const def = PERIODS.find(p => p.id === id);
  return { ret, start: pts[s].t, end: pts[e].t, years, cagr: def && def.cagr ? cagr(ret, years) : null };
}
/** The points of risk window `win` (from its start to the last point), or null when not covered. */
export function windowPoints(pts, win){
  if(pts.length < 2) return null;
  const s = periodStart(pts, win, pts[pts.length - 1].t);
  return s < 0 ? null : pts.slice(s);
}

/* ---------------- statistics ---------------- */
const mean = a => a.reduce((s, x) => s + x, 0) / a.length;
function sampleSd(a){
  if(a.length < 2) return null;
  const m = mean(a);
  let s = 0;
  for(const x of a) s += (x - m) * (x - m);
  return Math.sqrt(s / (a.length - 1));
}
/** Daily simple returns [{t, r}] (t = the day the return ends on). */
export function dailyReturns(pts){
  const out = [];
  for(let i = 1; i < pts.length; i++) out.push({ t: pts[i].t, r: pts[i].c / pts[i - 1].c - 1 });
  return out;
}
/** Annualised volatility: sample stdev of the daily log returns x sqrt(perYear). */
export function volatility(pts, perYear = PERIODS_PER_YEAR.trading){
  if(!pts || pts.length - 1 < MIN_RETURNS) return null;
  const lr = [];
  for(let i = 1; i < pts.length; i++) lr.push(Math.log(pts[i].c / pts[i - 1].c));
  const sd = sampleSd(lr);
  return sd == null ? null : sd * Math.sqrt(perYear);
}
/** Sharpe and Sortino of the daily simple returns over the annual risk-free rate `rf`. */
export function sharpeSortino(pts, rf = FALLBACK_RF, perYear = PERIODS_PER_YEAR.trading){
  if(!pts || pts.length - 1 < MIN_RETURNS || !fin(rf)) return { sharpe: null, sortino: null };
  const d = rf / perYear, ex = dailyReturns(pts).map(x => x.r - d);
  const m = mean(ex), sd = sampleSd(ex);
  let dn = 0;
  for(const x of ex) if(x < 0) dn += x * x;
  const dd = Math.sqrt(dn / ex.length), k = Math.sqrt(perYear);
  return { sharpe: sd ? m / sd * k : null, sortino: dd ? m / dd * k : null };
}
/** Best and worst day: {best: {t, r}, worst: {t, r}} or null. */
export function bestWorst(pts){
  if(!pts || pts.length - 1 < MIN_RETURNS) return null;
  let best = null, worst = null;
  for(const x of dailyReturns(pts)){
    if(!best || x.r > best.r) best = x;
    if(!worst || x.r < worst.r) worst = x;
  }
  return { best, worst };
}
/** The deepest fall from a running peak: {depth (<= 0), peak, trough, recovered (day or null),
    days (calendar days from the trough to the recovery, null while not recovered)}. A series that
    never fell has depth 0 and no dates. */
export function maxDrawdown(pts){
  if(!pts || pts.length < 2) return null;
  let peakI = 0, depth = 0, pI = -1, tI = -1;
  for(let i = 1; i < pts.length; i++){
    if(pts[i].c > pts[peakI].c) peakI = i;
    const dd = pts[i].c / pts[peakI].c - 1;
    if(dd < depth){ depth = dd; pI = peakI; tI = i; }
  }
  if(tI < 0) return { depth: 0, peak: null, trough: null, recovered: null, days: null };
  let rec = null;
  for(let j = tI + 1; j < pts.length; j++) if(pts[j].c >= pts[pI].c){ rec = pts[j].t; break; }
  return { depth, peak: pts[pI].t, trough: pts[tI].t, recovered: rec, days: rec ? dayNum(rec) - dayNum(pts[tI].t) : null };
}
/** The drawdown curve [{time, value}] in percent (0 at a new high, negative below it). */
export function drawdownSeries(pts){
  const out = [];
  let peak = -Infinity;
  for(const p of pts || []){ if(p.c > peak) peak = p.c; out.push({ time: p.t, value: (p.c / peak - 1) * 100 }); }
  return out;
}
/** The last point's fall from the highest close since index `from`. */
export function drawdownFrom(pts, from = 0){
  if(!pts || !pts.length || from < 0 || from >= pts.length) return null;
  let hi = -Infinity, at = null;
  for(let i = from; i < pts.length; i++) if(pts[i].c >= hi){ hi = pts[i].c; at = pts[i].t; }
  return { value: pts[pts.length - 1].c / hi - 1, high: at };
}

/* ---------------- versus a benchmark ---------------- */
/** Daily returns of `a` and `b` between consecutive days both have, from `fromDay` on. */
export function alignedReturns(a, b, fromDay = ""){
  const m = new Map();
  for(const p of b || []) m.set(p.t, p.c);
  const ra = [], rb = [], ts = [];
  let pa = null, pb = null;
  for(const p of a || []){
    if(p.t < fromDay) continue;
    const cb = m.get(p.t);
    if(cb == null) continue;
    if(pa != null){ ra.push(p.c / pa - 1); rb.push(cb / pb - 1); ts.push(p.t); }
    pa = p.c; pb = cb;
  }
  return { ra, rb, ts };
}
/** Beta and correlation of `ra` against `rb` (null under MIN_RETURNS, or a flat benchmark). */
export function betaCorr(ra, rb){
  const n = Math.min(ra.length, rb.length);
  if(n < MIN_RETURNS) return { beta: null, corr: null, n };
  let ma = 0, mb = 0;
  for(let i = 0; i < n; i++){ ma += ra[i]; mb += rb[i]; }
  ma /= n; mb /= n;
  let cov = 0, va = 0, vb = 0;
  for(let i = 0; i < n; i++){ const x = ra[i] - ma, y = rb[i] - mb; cov += x * y; va += x * x; vb += y * y; }
  return { beta: vb > 0 ? cov / vb : null, corr: va > 0 && vb > 0 ? cov / Math.sqrt(va * vb) : null, n };
}
const geoMean = xs => Math.exp(xs.reduce((s, x) => s + Math.log1p(x), 0) / xs.length) - 1;
/** Up and down capture (1 = moves with the benchmark) from aligned daily returns. */
export function captureRatios(ra, rb){
  const up = [[], []], dn = [[], []];
  for(let i = 0; i < Math.min(ra.length, rb.length); i++){
    if(rb[i] > 0){ up[0].push(ra[i]); up[1].push(rb[i]); }
    else if(rb[i] < 0){ dn[0].push(ra[i]); dn[1].push(rb[i]); }
  }
  const ratio = ([s, b]) => {
    if(b.length < MIN_CAPTURE_DAYS || s.some(x => x <= -1)) return null;
    const gb = geoMean(b);
    return gb ? geoMean(s) / gb : null;
  };
  return { up: ratio(up), down: ratio(dn), upDays: up[1].length, downDays: dn[1].length };
}

/* ---------------- trend state (prices as traded) ---------------- */
/** % from the 50- and 200-day averages, ATR 14 as % of the price, RSI 14 and the 50/200 cross
    (state "golden" | "death" and the first day of it; since null when no cross is in the data). */
export function trendState(bars){
  const bs = (bars || []).filter(b => okBar(b) && fin(b.high) && fin(b.low));
  const n = bs.length;
  const out = { sma50: null, sma200: null, vs50: null, vs200: null, atrPct: null, rsi: null, cross: null };
  if(!n) return out;
  const close = bs[n - 1].close;
  const closes = bs.map(b => b.close);
  // rolling sums: averages aligned to the bars (null while warming up)
  const smaAt = k => {
    const v = new Array(n).fill(null);
    let s = 0;
    for(let i = 0; i < n; i++){ s += closes[i]; if(i >= k) s -= closes[i - k]; if(i >= k - 1) v[i] = s / k; }
    return v;
  };
  const s50 = smaAt(50), s200 = smaAt(200);
  out.sma50 = s50[n - 1]; out.sma200 = s200[n - 1];
  if(out.sma50 != null) out.vs50 = close / out.sma50 - 1;
  if(out.sma200 != null) out.vs200 = close / out.sma200 - 1;
  if(n >= 15){
    const atr = track("atr", bs, { n: 14 }).vals[n - 1];
    out.atrPct = fin(atr) ? atr / close : null;
    const rsi = track("rsi", bs, { n: 14 }).vals[n - 1];
    out.rsi = fin(rsi) ? rsi : null;
  }
  if(out.sma200 != null){
    const sign = i => Math.sign(s50[i] - s200[i]);
    // the state now: the last day the averages differ (an exact tie keeps the state before it)
    let k = n - 1, cur = sign(k);
    while(!cur && k > 199) cur = sign(--k);
    if(cur){
      // back to the first day of that state: the day after the last one on the other side
      let j = k;
      while(j > 199 && sign(j - 1) !== -cur) j--;
      out.cross = { state: cur > 0 ? "golden" : "death", since: j > 199 ? bs[j].time : null, from: bs[199].time };
    }
  }
  return out;
}

/* ---------------- the live price ---------------- */
/** `bars` with a live price for exchange-local day `day`: the last bar's close (and range) when it
    is that day, a new bar after it when the day is later; unchanged for an older day. The new last
    bar's factor is 1 (Yahoo's adjclose basis is the latest bar). */
export function withLivePrice(bars, price, day){
  if(!Array.isArray(bars) || !bars.length || !fin(price) || price <= 0 || typeof day !== "string") return bars;
  const last = bars[bars.length - 1];
  if(day < last.time) return bars;
  const out = bars.slice();
  if(day === last.time){
    if(last.close === price) return bars;
    const b = { ...last, close: price, high: Math.max(last.high, price), low: Math.min(last.low, price) };
    if(fin(last.af) && last.af !== 1) b.af = last.af;
    out[out.length - 1] = b;
  } else out.push({ time: day, open: price, high: price, low: price, close: price, volume: 0, ts: null });
  return out;
}
/** Final audit A10 fix round 1: withLivePrice on the TRADE date of a price at UTC second `time` (candles.js
    quoteTradeDay; `meta` the history's, `offsetAt` its exchange-local offset): a future's evening price is the next trade
    date's, which is the history's last bar since A10 (CL=F at 23:40 New York: the 12-01 bar follows it, so 1D is the
    header's; a history taken before 18:00 gets a 12-01 bar instead of Monday's close being overwritten). The Performance
    and Portfolio tabs' live bars. */
export function withLiveTrade(bars, price, time, meta, offsetAt){
  const day = quoteTradeDay(meta || {}, time, offsetAt);
  return day ? withLivePrice(bars, price, day) : bars;
}

/* ---------------- everything for the tab ---------------- */
/** All the figures of the Performance tab.
    bars     the symbol's daily bars (oldest first), bench the benchmark's (or null)
    rf       the annual risk-free rate (fraction), window "1y" | "3y" | "5y", perYear 252 | 365.
    Returns null when there is no usable bar. */
export function computeMetrics({ bars, bench = null, rf = FALLBACK_RF, window = "1y", perYear = PERIODS_PER_YEAR.trading } = {}){
  const pts = adjustedCloses(bars);
  if(!pts.length) return null;
  const bp = bench ? adjustedCloses(bench) : null;
  const last = pts[pts.length - 1];
  const returns = PERIODS.map(p => {
    const r = periodReturn(pts, p.id);
    const b = r && bp && bp.length ? returnBetween(bp, r.start, r.end) : null;
    return { id: p.id, label: p.label, ...(r || { ret: null, start: null, end: null, years: null, cagr: null }),
             bench: b, excess: r && b != null ? r.ret - b : null };
  });
  const win = RISK_WINDOWS.some(w => w.id === window) ? window : "1y";
  const w = windowPoints(pts, win);
  const ss = w ? sharpeSortino(w, rf, perYear) : { sharpe: null, sortino: null };
  const bw = w ? bestWorst(w) : null;
  const risk = {
    window: win, start: w ? w[0].t : null, days: w ? w.length - 1 : 0,
    volatility: w ? volatility(w, perYear) : null,
    maxDrawdown: w ? maxDrawdown(w) : null,
    sharpe: ss.sharpe, sortino: ss.sortino,
    best: bw ? bw.best : null, worst: bw ? bw.worst : null,
  };
  const y1 = periodStart(pts, "1y", last.t);
  const current = { fromHigh: drawdownFrom(pts, 0), from52w: y1 >= 0 ? drawdownFrom(pts, y1) : null };
  let vs = null;
  if(bp){
    const covered = w && bp.length && indexOnOrBefore(bp, w[0].t) >= 0;
    const al = covered ? alignedReturns(w, bp, w[0].t) : { ra: [], rb: [] };
    const bc = betaCorr(al.ra, al.rb), cap = captureRatios(al.ra, al.rb);
    vs = { window: win, days: al.ra.length, beta: bc.beta, corr: bc.corr, up: covered ? cap.up : null, down: covered ? cap.down : null };
  }
  return {
    asOf: last.t, first: pts[0].t, count: pts.length, perYear, rf,
    returns, risk, current, vs, trend: trendState(bars),
    drawdown: w ? drawdownSeries(w) : [],
  };
}
