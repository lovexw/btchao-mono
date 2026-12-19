/* ---------------- item 20: compare mode, ratio and relative strength (pure, no DOM) ----------------
   - Compare: up to MAX_COMPARES other symbols drawn as lines over the main symbol, on the main
     price scale in percent mode (lightweight-charts rebases EVERY series to its own first visible
     value, so all lines start at 0% at the left edge and re-base as the chart is panned). Each
     compare symbol's bars are aligned on the main symbol's timeline (alignIndex): at every main
     bar, the latest compare bar at or before it (D/W/M by the bar's exchange-local date label,
     intraday by the bar's instant `ts`), which forward-fills the gaps (crypto every day against
     an equity's weekdays, an equity's closed hours against crypto).
   - Ratio: "AAPL/SPY" (userdata.js parseRatio) is a chart symbol of its own: api.js asks for the
     two legs at the same interval and range and ratioAnswer() divides the numerator's closes by
     the denominator's aligned closes into one synthetic answer (parsed bars, a meta of its own), so
     the loader, the cache, live ticks, indicators and total return (each bar's factor is the ratio
     of the legs' factors) work on it unchanged. A ratio has closes only: it is drawn as a line.
   - Relative strength: symbol / benchmark at each bar (rsModel), rebased to 100 at the first bar
     in view (rsRebased), with its RS_AVG-bar simple average. */
import { parseCandles } from "./candles.js";
import { parseRatio, isRatio, isFred, isChartSymbol, MAX_COMPARES, cleanCompares, SYMBOL_RE } from "./userdata.js";

export { parseRatio, isRatio, isChartSymbol, MAX_COMPARES, cleanCompares };

const DAILY = ["1d", "1wk", "1mo"];
/** The relative-strength pane's average length (bars). */
export const RS_AVG = 50;
/** A compare symbol's bars are asked again (its live range, merged) at most this often while the
    chart's own live ticks run: once a minute on intraday bars, every 5 minutes on D/W/M. Between
    those, its last point follows the quote store (the watchlist's quote poll) when it holds a
    newer quote for it. A failed or missing answer is asked again after CMP_RETRY_MS. */
export const CMP_REFRESH_MS = { intraday: 60000, daily: 300000 };
export const CMP_RETRY_MS = 60000;
/** How many compare views (symbol | interval | range | hours) are kept in memory. */
export const CMP_CACHE_MAX = 24;
/** Fix round 1: trim the compare cache `map` (key -> {busy}, in least-recently-used order: the
    caller re-inserts an entry each time it is used) to `max` entries, oldest first, never an
    entry with a request out (`busy`) nor one whose key is in `keep` (the view on screen's: its
    line would go and its row read "…" until the next ask). May stay above `max` when everything
    left is kept. Returns the keys removed. */
export function cacheTrim(map, max = CMP_CACHE_MAX, keep = new Set()){
  const gone = [];
  if(map.size <= max) return gone;
  for(const [k, e] of map){
    if(map.size <= max) break;
    if((e && e.busy) || keep.has(k)) continue;
    map.delete(k); gone.push(k);
  }
  return gone;
}
/** Fix round 1, narrowed in fix round 2: a typed "BRK/B" or "BF/B" MAY be a share class written with
    a slash (Yahoo: BRK-B, BF-B): a plain-letter symbol over one letter (US share classes are one
    letter: BRK/B, BF/B, LEN/B, HEI/A, MOG/A). It is no more than worth checking: GM/F, AAPL/V,
    PEP/K are real ratios of the same shape (F, V, K, B are tickers too). The search keeps the ratio
    as its instant first result and asks Yahoo's search for the hyphenated spelling
    (shareClassSymbol); only when Yahoo lists exactly that symbol does the class come first, the
    ratio second (checked 2026-11-21: "BRK-B", "BF-B", "HEI-A" each answer the class first; "GM-F"
    lists no GM-F; Yahoo's answers for "BRK/B" itself lack BRK-B). Two letters (GS/MS, XOM/GE)
    are never taken for a class. */
export const shareClassLike = r => !!r && /^[A-Z]{1,5}$/.test(r.num) && /^[A-Z]$/.test(r.den);
/** The share class "BRK/B" stands for, in Yahoo's spelling: "BRK-B". */
export const shareClassSymbol = r => `${r.num}-${r.den}`;
/** The one result a typed ratio gets (no request: Yahoo's search knows no ratios). */
export const ratioResult = r => ({ symbol: r.symbol, shortname: `Ratio: ${r.num} ÷ ${r.den}`, quoteType: "RATIO", exchDisp: "" });
/** Item 40 fix round 1: what a typed text means in a symbol search (search.js and the command palette): its ratio
    (null: none), and the share class it may be instead ("BRK/B": `cls` "BRK-B"), which is then what to ask the search
    for, with Enter waiting for the answer. */
export function ratioQuery(q){
  const ratio = parseRatio(q);
  return { ratio, cls: ratio && shareClassLike(ratio) ? shareClassSymbol(ratio) : null };
}
/** The results of such a text: Yahoo knows the class: its own row first, the ratio second, its other answers; else
    (GM/F, or no answer) the ratio alone, as for any other ratio. */
export function ratioResults({ ratio, cls }, quotes){
  const hit = quotes.find(r => String(r.symbol).toUpperCase() === cls);
  return hit ? [hit, ratioResult(ratio), ...quotes.filter(r => r !== hit)] : [ratioResult(ratio)];
}

/** Item 20 quick preset: the sector of a stock (Yahoo's assetProfile.sector, or the search
    result's `sector`) -> its Select Sector SPDR ETF. A few other spellings are accepted. */
export const SECTOR_ETF = {
  "Technology": "XLK", "Information Technology": "XLK",
  "Financial Services": "XLF", "Financial": "XLF", "Financials": "XLF",
  "Healthcare": "XLV", "Health Care": "XLV",
  "Energy": "XLE",
  "Consumer Cyclical": "XLY", "Consumer Discretionary": "XLY",
  "Consumer Defensive": "XLP", "Consumer Staples": "XLP",
  "Industrials": "XLI",
  "Basic Materials": "XLB", "Materials": "XLB",
  "Utilities": "XLU",
  "Real Estate": "XLRE",
  "Communication Services": "XLC", "Communication": "XLC", "Telecommunication Services": "XLC",
};
/** The sector ETF of `sector`, or null. */
export function sectorEtf(sector){
  if(typeof sector !== "string") return null;
  const s = sector.trim();
  if(SECTOR_ETF[s]) return SECTOR_ETF[s];
  const k = Object.keys(SECTOR_ETF).find(x => x.toLowerCase() === s.toLowerCase());
  return k ? SECTOR_ETF[k] : null;
}

/** A symbol as compare mode keeps it (upper case; a ratio normalised), or null. */
export function normCompare(sym){
  if(typeof sym !== "string") return null;
  const r = parseRatio(sym);
  if(r) return r.symbol;
  const s = sym.trim().toUpperCase();
  return SYMBOL_RE.test(s) ? s : null;
}
/** Item 25: compare mode (percent from the first bar in view) and relative strength are for prices. */
export const FRED_COMPARE_WHY = "Not with a FRED series on the chart: its values are not prices";
/** Why `sym` cannot be added to `list` with `main` on the chart (a short sentence), or "". */
export function compareRefusal(sym, list, main){
  if(isFred(main)) return FRED_COMPARE_WHY;                  // item 25
  if(isFred(sym)) return "A FRED series cannot be compared: its values are not prices";
  const s = normCompare(sym);
  if(!s) return "Not a symbol";
  if(String(main ?? "").toUpperCase() === s) return `${s} is the chart's own symbol`;
  if((list || []).includes(s)) return `${s} is already compared`;
  if((list || []).length >= MAX_COMPARES) return `Up to ${MAX_COMPARES} symbols can be compared`;
  return "";
}

/* ---- alignment on the main timeline ---- */
const keyOf = (b, intraday) => intraday ? b.ts : b.time;
/** For each bar of `main`, the index in `src` of the latest bar at or before it (-1 before src's
    first bar): D/W/M by the date label (`time`, "YYYY-MM-DD", the same bucket rule for every
    symbol since item 1), intraday by the instant (`ts`). Both arrays ascending. O(n + m). */
export function alignIndex(main, src, intraday){
  const n = main ? main.length : 0, out = new Int32Array(n).fill(-1);
  if(!n || !src || !src.length) return out;
  let j = -1;
  for(let i = 0; i < n; i++){
    const k = keyOf(main[i], intraday);
    while(j + 1 < src.length && keyOf(src[j + 1], intraday) <= k) j++;
    out[i] = j;
  }
  return out;
}
/** The index in `src` of the latest bar at or before main bar `b` (binary search), or -1. */
export function indexAtOrBefore(src, b, intraday){
  if(!src || !src.length || !b) return -1;
  const k = keyOf(b, intraday);
  let lo = 0, hi = src.length - 1, ans = -1;
  while(lo <= hi){
    const mid = (lo + hi) >> 1;
    if(keyOf(src[mid], intraday) <= k){ ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}
/** The closes of `src` aligned on `main` (null before src's first bar). */
export function alignCloses(main, src, intraday){
  const idx = alignIndex(main, src, intraday), out = new Array(idx.length);
  for(let i = 0; i < idx.length; i++) out[i] = idx[i] >= 0 ? src[idx[i]].close : null;
  return out;
}

/** Seconds a bar of `interval` spans (D/W/M: a day, a week, a month at most). */
export function barSpan(interval){
  const m = /^(\d+)m$/.exec(interval || "");
  if(m) return +m[1] * 60;
  return { "1h": 3600, "60m": 3600, "90m": 5400, "1d": 86400, "1wk": 7 * 86400, "1mo": 31 * 86400 }[interval] || 86400;
}
/** Does a compare symbol's quote `last` ({price, ts}: its regularMarketTime, seconds) give the
    value at the main symbol's last bar `mainLast`? Only when it is newer than the compare's chart
    data (`asOf`, that answer's regularMarketTime) and falls inside that bar's span: a crypto price
    on Saturday never moves an equity's Friday bar. */
export function quoteApplies(last, mainLast, asOf, interval){
  if(!last || !mainLast || !Number.isFinite(last.price) || !(last.price > 0) || !Number.isFinite(last.ts)) return false;
  if(Number.isFinite(asOf) && last.ts <= asOf) return false;
  const start = mainLast.ts;
  if(!Number.isFinite(start)) return false;
  return last.ts >= start && last.ts < start + barSpan(interval);
}

/* ---- the legend's percent ---- */
/** The first index at or after `from` (a visible logical range's left edge, rounded DOWN: the bar
    cut by the left edge counts, as lightweight-charts 4.2's percent scale counts it; measured live,
    from 86.33: every line meets at 0% on bar 86) whose value is a number, or -1. */
export function firstValueIdx(vals, from = 0){
  if(!vals) return -1;
  for(let i = Math.max(0, Math.floor(Number.isFinite(from) ? from : 0)); i < vals.length; i++) if(vals[i] != null) return i;
  return -1;
}
/** The change in percent from the first value in view (at or after `from`) to the value at `at`
    (the bar under the crosshair, or the last), as lightweight-charts' percent scale reads it; null
    when either is missing or the base is not positive. */
export function pctFrom(vals, from, at){
  const b = firstValueIdx(vals, from);
  if(b < 0 || at == null || at < b || vals[at] == null || !(vals[b] > 0)) return null;
  return (vals[at] / vals[b] - 1) * 100;
}
/** "+3.21%", "-0.48%", "0.00%" (null: "—"). */
export function pctText(p){
  if(p == null || !Number.isFinite(p)) return "—";
  const r = Math.round(p * 100) / 100;
  const s = Math.abs(r).toFixed(2);
  return (r > 0 ? "+" : r < 0 ? "-" : "") + s + "%";
}

/* ---- ratio ---- */
/** The ratio bars of `num` over `den` (parsed bars of one interval): each numerator bar with a
    denominator bar at or before it becomes a bar whose open, high, low and close are the close
    ratio (closes only), no volume, the numerator's time / ts / `ext`, and (item 17) the dividend
    factor num.af / den.af where it is not 1, so total-return mode shows the ratio of the legs'
    total returns. */
export function ratioBars(num, den, intraday){
  const idx = alignIndex(num, den, intraday), out = [];
  for(let i = 0; i < idx.length; i++){
    if(idx[i] < 0) continue;
    const a = num[i], d = den[idx[i]];
    if(!(d.close > 0) || !Number.isFinite(a.close)) continue;
    const r = a.close / d.close;
    const b = { time: a.time, open: r, high: r, low: r, close: r, volume: 0, ts: a.ts };
    const af = (a.af ?? 1) / (d.af ?? 1);
    if(Number.isFinite(af) && Math.abs(af - 1) > 1e-12) b.af = af;
    if(a.ext) b.ext = a.ext;
    out.push(b);
  }
  return out;
}
const CACHE_RANK = { stale: 3, miss: 2, hit: 1 };
/** The weaker of two X-CD-Cache labels (stale over miss over hit; null when neither has one). */
export function weakerCache(a, b){
  const ra = CACHE_RANK[a] || 0, rb = CACHE_RANK[b] || 0;
  return ra >= rb ? (a ?? null) : (b ?? null);
}
const div = (x, y) => Number.isFinite(x) && Number.isFinite(y) && y !== 0 ? x / y : null;
/** A leg's previous close from its chart meta: previousClose, the range's own on a 1d range, or
    the price before Yahoo's day change. null when none can be had. */
export function legPrevClose(m, range){
  if(!m) return null;
  if(Number.isFinite(m.previousClose)) return m.previousClose;
  if(range === "1d" && Number.isFinite(m.chartPreviousClose)) return m.chartPreviousClose;
  const p = m.regularMarketPrice;
  if(Number.isFinite(p) && Number.isFinite(m.regularMarketChange)) return p - m.regularMarketChange;
  if(Number.isFinite(p) && Number.isFinite(m.regularMarketChangePercent) && m.regularMarketChangePercent > -100) return p / (1 + m.regularMarketChangePercent / 100);
  return null;
}
/** One chart answer for the ratio view `view` ({symbol: "A/B", interval, ...}) from the answers of
    its two legs ([numerator, denominator], each {data, cache, age, source}). Its result carries
    `parsed` (candles.js parseCandles returns those bars) and a meta of its own: the numerator's
    exchange fields (zone, trading periods: the bars are on its timeline), symbol "A/B", names
    "A ÷ B", instrumentType "RATIO", no currency, 4 decimals, the ratio of the prices and previous
    closes, the later of the two quote times. A leg Yahoo has no data for (chart.error or no
    result) makes the whole answer a chart.error naming that leg. */
export function ratioAnswer(answers, view){
  const r = parseRatio(view?.symbol);
  const [a, b] = answers || [];
  const base = { cache: weakerCache(a?.cache, b?.cache), age: Math.max(a?.age ?? -1, b?.age ?? -1) >= 0 ? Math.max(a?.age ?? 0, b?.age ?? 0) : null,
                 source: a?.source || b?.source || null };
  if(!r) return { ...base, data: { chart: { result: null, error: { code: "Bad Request", description: "not a ratio" } } } };
  const leg = (ans, sym) => {
    const c = ans?.data?.chart;
    if(c?.error) return { err: `${sym}: ${c.error.description || "no data"}` };
    const res = c?.result?.[0];
    return res ? { res } : { err: `${sym}: no data` };
  };
  const la = leg(a, r.num), lb = leg(b, r.den);
  const err = la.err || lb.err;
  if(err) return { ...base, data: { chart: { result: null, error: { code: "Not Found", description: err } } } };
  const interval = view.interval, intraday = !DAILY.includes(interval);
  const bars = ratioBars(parseCandles(la.res, interval), parseCandles(lb.res, interval), intraday);
  const ma = la.res.meta || {}, mb = lb.res.meta || {};
  const price = div(ma.regularMarketPrice, mb.regularMarketPrice);
  const prev = div(legPrevClose(ma, view.range), legPrevClose(mb, view.range));
  const meta = {
    ...ma,
    symbol: r.symbol, shortName: `${r.num} ÷ ${r.den}`, longName: `${r.num} ÷ ${r.den} (ratio)`,
    exchangeName: "Ratio", fullExchangeName: "Ratio",
    instrumentType: "RATIO", quoteType: "RATIO", currency: "", priceHint: 4, ratio: { num: r.num, den: r.den },
    regularMarketPrice: price,
    chartPreviousClose: div(ma.chartPreviousClose, mb.chartPreviousClose),
    // the day's change of the ratio: today's price ratio against yesterday's close ratio (the legs'
    // own changes never apply to it)
    previousClose: prev,
    regularMarketChange: price != null && prev != null ? price - prev : null,
    regularMarketChangePercent: price != null && prev ? (price / prev - 1) * 100 : null,
    regularMarketDayHigh: null, regularMarketDayLow: null, regularMarketVolume: null, regularMarketOpen: null,
    fiftyTwoWeekHigh: null, fiftyTwoWeekLow: null,
    regularMarketTime: Math.max(ma.regularMarketTime || 0, mb.regularMarketTime || 0) || null,
  };
  return { ...base, data: { chart: { result: [{ meta, parsed: bars, events: {} }], error: null } } };
}

/* ---- relative strength ---- */
/** Symbol / benchmark at each main bar (`bench`: the benchmark's bars on the drawn basis, aligned
    and forward-filled as compare lines are), and its `n`-bar simple average (from the n-th
    consecutive ratio on). {ratio: [], avg: []}, null where there is none. */
export function rsModel(main, bench, intraday, n = RS_AVG){
  const len = main ? main.length : 0;
  const ratio = new Array(len).fill(null), avg = new Array(len).fill(null);
  if(!len || !bench || !bench.length) return { ratio, avg };
  const idx = alignIndex(main, bench, intraday);
  let sum = 0, run = 0;
  for(let i = 0; i < len; i++){
    const d = idx[i] >= 0 ? bench[idx[i]].close : null;
    const r = d > 0 && Number.isFinite(main[i].close) ? main[i].close / d : null;
    ratio[i] = r;
    if(r == null){ sum = 0; run = 0; continue; }
    sum += r; run++;
    if(run > n) sum -= ratio[i - n];
    if(run >= n) avg[i] = sum / n;
  }
  return { ratio, avg };
}
/** The index the relative strength is rebased at: the first bar in view with a ratio (`from` = the
    visible range's left edge), else the first ratio at all; -1 with none. */
export function rsBaseIdx(ratio, from){
  const i = firstValueIdx(ratio, from);
  return i >= 0 ? i : firstValueIdx(ratio, 0);
}
/** `arr` rebased so that ratio[base] reads 100 (null stays null). */
export function rsRebased(arr, ratio, base){
  const b = base >= 0 ? ratio[base] : null;
  return arr.map(v => v == null || !(b > 0) ? null : v / b * 100);
}
