/* ---------------- item 25: FRED series (pure: no DOM, no request of its own) ----------------
   The St. Louis Fed's series through /api/fred (public CSV or optional API) as an array of {date: "YYYY-MM-DD",
   value: number | null} (null: FRED's "." for a day without a value).
   - A series is a chart symbol of its own, "FRED:DGS10" (userdata.js parseFred), as a ratio is (item 20): api.js
     asks for the series and fredAnswer() makes one chart answer of it (parsed bars and a meta of its own), so the
     loader, the cache, the indicators, drawings, notes and the chart image work on it unchanged. It is never sent
     to a quote, summary, news, options, alert or watchlist request, and it has daily, weekly and monthly bars only.
   - A bar is one value: open = high = low = close, no volume. On D a bar is an observation; on W and M it is the last
     value of the week or month. A day FRED has no value for has no bar (the value before it is never repeated).
   - A range ("1Y") counts back from the series' last observation, not from today: a discontinued series still shows.
   - createFredStore holds each series HOLD_MS (6 h, as the server does), so the Macro tab and the chart ask once for
     the same series, and a live tick, another interval or another range asks nothing. */
import { parseFred } from "./userdata.js";
import { bucketStart, dateStr } from "./time.js";
import { fmtDayKey, DASH } from "./format.js";
import { abortError } from "./requests.js";

export const HOLD_MS = 6 * 3600 * 1000;      // a series is asked again after this (the server's own TTL)
export const RETRY_MS = 60 * 1000;           // a failed one, or one the server served stale, after this
export const FRED_STORE_MAX = 32;            // series kept in memory
const DAILY = ["1d", "1wk", "1mo"];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const fin = v => typeof v === "number" && Number.isFinite(v);

/* ---------------- what is known about the usual series ----------------
   The CSV has neither a title nor units. id -> [title (42 letters at most: the legend's), units, how often]. A series that is not here is named by its
   id alone, its frequency read off its dates, its units "not given" (FRED's own page says). */
const PCT = "Percent", PP = "Percentage points";
export const FRED_SERIES = Object.freeze({
  DGS1MO: ["1-month Treasury yield", PCT, "daily"], DGS3MO: ["3-month Treasury yield", PCT, "daily"], DGS6MO: ["6-month Treasury yield", PCT, "daily"],
  DGS1: ["1-year Treasury yield", PCT, "daily"], DGS2: ["2-year Treasury yield", PCT, "daily"], DGS3: ["3-year Treasury yield", PCT, "daily"],
  DGS5: ["5-year Treasury yield", PCT, "daily"], DGS7: ["7-year Treasury yield", PCT, "daily"], DGS10: ["10-year Treasury yield", PCT, "daily"],
  DGS20: ["20-year Treasury yield", PCT, "daily"], DGS30: ["30-year Treasury yield", PCT, "daily"],
  T10Y2Y: ["10-year minus 2-year Treasury yield", PP, "daily"], T10Y3M: ["10-year minus 3-month Treasury yield", PP, "daily"],
  DFII10: ["10-year real yield (TIPS)", PCT, "daily"], T10YIE: ["10-year breakeven inflation", PCT, "daily"], T5YIFR: ["5-year, 5-year forward inflation", PCT, "daily"],
  DFF: ["Effective federal funds rate", PCT, "daily"], FEDFUNDS: ["Effective federal funds rate, monthly", PCT, "monthly"],
  DFEDTARU: ["Federal funds target, upper limit", PCT, "daily"], DFEDTARL: ["Federal funds target, lower limit", PCT, "daily"], SOFR: ["Secured overnight financing rate", PCT, "daily"],
  MORTGAGE30US: ["30-year fixed mortgage rate", PCT, "weekly"], BAMLH0A0HYM2: ["US high-yield bond spread", PP, "daily"],
  CPIAUCSL: ["Consumer price index (CPI-U, s.a.)", "Index, 1982–84 = 100", "monthly"],
  CPILFESL: ["Core consumer price index (s.a.)", "Index, 1982–84 = 100", "monthly"],
  PCEPI: ["PCE price index", "Index", "monthly"], PCEPILFE: ["Core PCE price index", "Index", "monthly"],
  UNRATE: ["Unemployment rate (s.a.)", PCT, "monthly"], PAYEMS: ["Nonfarm payrolls", "Thousands of persons", "monthly"],
  ICSA: ["Initial jobless claims", "Persons", "weekly"], CIVPART: ["Labor force participation rate", PCT, "monthly"], JTSJOL: ["Job openings", "Thousands", "monthly"],
  GDP: ["Gross domestic product", "Billions of dollars, annual rate", "quarterly"], GDPC1: ["Real gross domestic product", "Billions of chained dollars, annual rate", "quarterly"],
  INDPRO: ["Industrial production", "Index", "monthly"], RSAFS: ["Retail sales", "Millions of dollars", "monthly"], HOUST: ["Housing starts", "Thousands of units, annual rate", "monthly"],
  UMCSENT: ["Consumer sentiment (U. of Michigan)", "Index", "monthly"],
  M2SL: ["M2 money stock", "Billions of dollars", "monthly"], WALCL: ["Federal Reserve total assets", "Millions of dollars", "weekly"],
  RRPONTSYD: ["Overnight reverse repurchase agreements", "Billions of dollars", "daily"],
  VIXCLS: ["CBOE volatility index (VIX)", "Index", "daily"], DTWEXBGS: ["US dollar index, broad", "Index", "daily"], DCOILWTICO: ["Crude oil, WTI spot", "Dollars per barrel", "daily"],
  SP500: ["S&P 500", "Index", "daily"],
});
const known = id => FRED_SERIES[String(id ?? "").toUpperCase()] || null;
export const fredTitle = id => known(id)?.[0] || `FRED series ${String(id ?? "").toUpperCase()}`;
/** "" when the units are not known here. */
export const fredUnits = id => known(id)?.[1] || "";
/** A change of the series reads in percentage points, not as a percentage of a percentage. */
export const inPercent = id => [PCT, PP].includes(fredUnits(id));
/** The series' page on FRED (its own words, units and notes). */
export const fredPage = id => `https://fred.stlouisfed.org/series/${encodeURIComponent(String(id ?? "").toUpperCase())}`;

/* ---------------- the observations ---------------- */
/** /api/fred's answer as ascending rows [{date, value: number | null}], one per date; null: not such an answer. */
export function cleanRows(data){
  if(!Array.isArray(data)) return null;
  const rows = [];
  let sorted = true;
  for(const r of data){
    if(!r || typeof r.date !== "string" || !DAY.test(r.date)) continue;
    const last = rows[rows.length - 1];
    if(last && last.date >= r.date) sorted = false;
    rows.push({ date: r.date, value: fin(r.value) ? r.value : null });
  }
  if(sorted) return rows;
  const by = new Map(rows.map(r => [r.date, r]));
  return [...by.values()].sort((a, b) => a.date < b.date ? -1 : 1);
}
/** The last row with a value ({date, value}), or null. */
export function lastValue(rows){
  for(let i = (rows || []).length - 1; i >= 0; i--) if(rows[i].value != null) return rows[i];
  return null;
}
/** The row with a value before index `i`, or null. */
function valueBefore(rows, i){
  for(let k = i - 1; k >= 0; k--) if(rows[k].value != null) return rows[k];
  return null;
}
/** The latest value, and the one before it: {last, prev} (each a row or null). */
export function lastTwo(rows){
  for(let i = (rows || []).length - 1; i >= 0; i--) if(rows[i].value != null) return { last: rows[i], prev: valueBefore(rows, i) };
  return { last: null, prev: null };
}
const num = day => Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10)) / 86400000;
/** "2026-03-31" moved by whole days. */
export const addDays = (day, n) => dateStr((num(day) + n) * 86400);
/** "2026-03-31" moved by whole months: a day the month does not have is its last one (2026-02-28). */
export function addMonths(day, n){
  const y = +day.slice(0, 4), m = +day.slice(5, 7) - 1 + n, d = +day.slice(8, 10);
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return dateStr(Date.UTC(y, m, Math.min(d, last)) / 1000);
}
/** How often the series has an observation: the catalogue's word, else by the middle gap of its last 24 dates:
    "daily" | "weekly" | "monthly" | "quarterly" | "yearly"; null with fewer than two. */
export function fredFrequency(id, rows = null){
  const k = known(id);
  if(k) return k[2];
  const days = (rows || []).slice(-25).map(r => num(r.date)), gaps = days.slice(1).map((d, i) => d - days[i]).sort((a, b) => a - b);
  if(!gaps.length) return null;
  const g = gaps[Math.floor(gaps.length / 2)];
  return g <= 4 ? "daily" : g <= 16 ? "weekly" : g <= 45 ? "monthly" : g <= 120 ? "quarterly" : "yearly";
}
const SLOW = ["monthly", "quarterly", "yearly"];
/** The view a FRED series opens with: the one on screen where it can be, else (an intraday interval) D over a year; a
    series with a value a month or fewer opens on M over ten years (a year of D is twelve points). */
export function fredView({ interval, range }, freq = null){
  const daily = DAILY.includes(interval);
  if(SLOW.includes(freq) && interval !== "1mo") return { interval: "1mo", range: "10y" };
  return daily ? { interval, range } : { interval: "1d", range: "1y" };
}
/** A range button on a FRED series: its own range and interval, the intraday month on daily bars, null for the ranges
    of a few intraday days. */
export function fredRange(range, interval){
  if(DAILY.includes(interval)) return { range, interval };
  return range === "1mo" ? { range, interval: "1d" } : null;
}
/** How many decimals its values show: as many as FRED gives the latest 60, at least two under 100 (at most 4). */
export function fredDecimals(rows){
  let d = 0, last = null;
  for(const r of (rows || []).slice(-60)) if(r.value != null){
    last = r.value;
    const s = String(r.value), i = s.indexOf(".");
    if(i >= 0 && !/e/i.test(s)) d = Math.max(d, s.length - i - 1);
  }
  return Math.min(4, last != null && Math.abs(last) < 100 ? Math.max(2, d) : d);
}

/* ---------------- the chart's bars ---------------- */
/* a FRED date has no time of day: 16:00 UTC stands for it, which is that date in New York (the zone of the clock and of
   anything that asks a bar's) the year round */
const stamp = date => num(date) * 86400 + 57600;
const bar = (time, date, value) => ({ time, open: value, high: value, low: value, close: value, volume: 0, ts: stamp(date) });
/** The bars of `interval` ("1d" | "1wk" | "1mo"): one per observation, or the last value of each week / month. */
export function fredBars(rows, interval){
  const out = [];
  for(const r of rows || []){
    if(r.value == null) continue;
    const t = bucketStart(r.date, interval), b = bar(t, r.date, r.value);
    if(out.length && out[out.length - 1].time === t) out[out.length - 1] = b; else out.push(b);
  }
  return out;
}
const MONTHS = { "1mo": 1, "3mo": 3, "6mo": 6, "1y": 12, "2y": 24, "3y": 36, "5y": 60, "10y": 120 };
/** The first date of `range` counted back from `last` ("" = everything). */
export function rangeStart(range, last){
  if(MONTHS[range]) return addMonths(last, -MONTHS[range]);
  if(range === "ytd") return last.slice(0, 4) + "-01-01";
  if(range === "5d") return addDays(last, -7);
  if(range === "1d") return last;
  return "";
}
/** One chart answer for the view {symbol: "FRED:ID", interval, range | period1 + period2} from the store's answer
    {data: rows, cache, age, source}. An intraday interval, or a series without a single value, is a chart.error. */
export function fredAnswer(ans, view){
  const f = parseFred(view?.symbol);
  const base = { cache: ans?.cache ?? null, age: ans?.age ?? null, source: ans?.source ?? null };
  const fail = description => ({ ...base, data: { chart: { result: null, error: { code: "Not Found", description } } } });
  if(!f) return fail("not a FRED series");
  if(!DAILY.includes(view.interval)) return fail("FRED series have daily, weekly and monthly bars only");
  const rows = Array.isArray(ans?.data) ? ans.data : [];
  const { last, prev } = lastTwo(rows);
  if(!last) return fail(`FRED has no values for ${f.id}`);
  const day = s => dateStr(Number(s) || 0);
  // item 18 fix round 1: a period1 at or before the epoch (the chart's "max" window: loader.js asks a FRED view whole) is
  // the first row, not 1970-01-01 (DGS10 from 1962, UNRATE 1948, FEDFUNDS 1954)
  const from = view.range != null ? rangeStart(view.range, last.date) : Number(view.period1) > 0 ? day(view.period1) : "";
  const to = view.range != null ? last.date : day(Math.min(Number(view.period2) || 0, 253402300799));
  const i = rows.findIndex(r => r.date >= from);
  const cut = rows.filter(r => r.date >= from && r.date <= to);
  const bars = fredBars(cut, view.interval);
  if(!bars.length) return fail(`FRED has no values for ${f.id} in this window`);
  const before = i > 0 ? valueBefore(rows, i) : null;
  const pct = inPercent(f.id), freq = fredFrequency(f.id, rows);
  const meta = {
    symbol: f.symbol, shortName: fredTitle(f.id), longName: fredTitle(f.id),
    exchangeName: "FRED", fullExchangeName: "FRED", instrumentType: "FRED", quoteType: "FRED", currency: "",
    exchangeTimezoneName: "America/New_York", timezone: "EST", gmtoffset: -18000,
    priceHint: { exact: fredDecimals(rows) },                       // format.js pricePrec: these decimals, no more
    regularMarketPrice: last.value, regularMarketTime: stamp(last.date),
    previousClose: prev ? prev.value : null, chartPreviousClose: before ? before.value : null,
    regularMarketChange: prev ? last.value - prev.value : null,
    regularMarketChangePercent: !pct && prev && prev.value > 0 ? (last.value / prev.value - 1) * 100 : null,
    hasPrePostMarketData: false, range: view.range ?? null, dataGranularity: view.interval,
    // js/format.js quoteFigures, the legend, the header and the Details tab read this
    fred: { id: f.id, title: fredTitle(f.id), units: fredUnits(f.id), freq, pct, date: last.date, prevDate: prev ? prev.date : null,
            first: rows[0].date, ...(ans.source?.startsWith("FRED ") ? { source: ans.source } : {}) },
  };
  return { ...base, data: { chart: { result: [{ meta, parsed: bars, events: {} }], error: null } } };
}

/* ---------------- words ---------------- */
/** "Percent, daily" (either part left out when it is not known). */
export const fredKind = f => [f?.units, f?.freq].filter(Boolean).join(", ");
/** "Nov 23, 2026". */
export const dayWords = day => fmtDayKey(day, { weekday: false, year: true });
/** An observation's date as its series means it: "Nov 23, 2026"; "Oct 2026" for a monthly one (FRED dates it the 1st),
    "Q3 2026" for a quarterly one, "2026" for a yearly one. */
export function obsWords(day, freq){
  const words = dayWords(day);
  if(words === DASH) return words;
  if(freq === "monthly") return words.replace(/ \d+,/, "");
  if(freq === "quarterly") return `Q${Math.floor((+day.slice(5, 7) - 1) / 3) + 1} ${day.slice(0, 4)}`;
  return freq === "yearly" ? day.slice(0, 4) : words;
}
/** The latest observation's date, and the one before it, of a chart meta's `fred`. */
export const lastObs = f => obsWords(f?.date, f?.freq);
export const prevObs = f => obsWords(f?.prevDate, f?.freq);
/** The bars' meaning on W and M ("" on D). */
export const barWords = interval => interval === "1wk" ? "the last value of each week" : interval === "1mo" ? "the last value of each month" : "";
export const FRED_INTERVAL_WHY = "FRED series have daily, weekly and monthly bars only";
export const FRED_TYPE_TIP = "A FRED series has one value per date: candles and bars are drawn as a line";
export const FRED_SCALE_WHY = "Not for a FRED series: its scale is its own units";
export const FRED_TR_WHY = "Total return is for prices: a FRED series pays no dividends";
/** The indicators a FRED series has no data for, and why (the Indicators menu; chart.js does not draw them). The others
    (averages, Bollinger, RSI, MACD) are computed from the values. */
export const FRED_OFF = Object.freeze({
  vol: "A FRED series has no volume", vwap: "VWAP needs a high, a low and volume: a FRED series has one value per date",
  rs: "Relative strength divides two prices: not for a FRED series",
  events: "A FRED series has no dividends or splits", earnings: "A FRED series has no earnings", news: "A FRED series has no headlines",
  levels: "Not for a FRED series", targets: "Not for a FRED series",
});

/* ---------------- typing a series ---------------- */
export const FRED_SUGGEST_MAX = 12;
const result = id => ({ symbol: "FRED:" + id, shortname: fredTitle(id), quoteType: "FRED", exchDisp: "FRED" });
/** The search's results for a typed "FRED:…" (no request: Yahoo knows none): the id as typed first, then the usual
    series whose id starts with the letters or whose title has them; for "FRED:" alone the usual series. null for any
    other text. */
export function fredResults(q){
  const m = /^\s*FRED\s*:(.*)$/is.exec(String(q ?? ""));
  if(!m) return null;
  const typed = m[1].trim(), own = parseFred(q)?.id || null, t = typed.toUpperCase();
  const ids = Object.keys(FRED_SERIES);
  const starts = ids.filter(id => id.startsWith(t)), has = ids.filter(id => !id.startsWith(t) && FRED_SERIES[id][0].toUpperCase().includes(t));
  const rest = typed ? [...starts, ...has] : ids;
  return [...new Set([...(own ? [own] : []), ...rest])].slice(0, FRED_SUGGEST_MAX).map(result);
}

/* ---------------- the store ---------------- */
/** Series by id, held HOLD_MS from when FRED sent them (an answer's age counts; at least RETRY_MS, so one the server
    has kept for nearly six hours is not asked again at once). A copy the server served stale (FRED did not answer it)
    is kept to be shown, never to be held: the next get() asks again.
      request(id, signal) -> {data, cache, age (s), source};  now() -> ms
      get(id, signal, {allowStale}) -> {data: rows, cache, age (s), source, at (ms: when FRED sent it)}
      peek(id) -> {rows, at, fresh} | null;  fresh(id): it is held
    Callers share the rows and must not change them.
    Item 27: `disk` = {get(id) -> Promise<{rows, at} | null>, put(id, {rows, at})} (js/bar-cache.js fredDisk): a series not
    in memory is looked for on disk once (get(), or warm(ids) for the Macro tab, which then paints before the network);
    such a copy is kept to be shown, never held (the network is asked as before), and every answer FRED sent fresh is
    written back. */
export function createFredStore({ request, now = () => Date.now(), max = FRED_STORE_MAX, disk = null }){
  const kept = new Map();                  // ID -> {rows, at, from, until, source}; until = from: not held
  const reading = new Map();              // share one disk read between the dashboard and a chart
  let generation = 0;
  const K = id => String(id ?? "").toUpperCase();
  const isFresh = (e, t) => !!e && t >= e.from && t < e.until;      // (a clock set back: not held)
  function keep(id, e){
    kept.delete(id); kept.set(id, e);
    for(const k of kept.keys()){ if(kept.size <= max) break; if(k !== id) kept.delete(k); }
    return e;
  }
  const answer = (e, t, cache) => ({ data: e.rows, cache, age: Math.max(0, Math.round((t - e.at) / 1000)), source: e.source, at: e.at });
  function fromDisk(k){
    if(!disk || disk.available?.() === false || kept.has(k)) return;
    if(reading.has(k)) return reading.get(k);
    const gen = generation;
    const read = Promise.resolve().then(() => disk.get(k)).then(d => {
      if(!d || generation !== gen || kept.has(k)) return;
      const rows = cleanRows(d.rows);
      if(rows?.length){
        const t = now();
        keep(k, { rows, at:fin(d.at) ? d.at : t, from:t, until:t, source:"FRED saved copy" });
      }
    }).catch(() => {}).finally(() => { if(reading.get(k) === read) reading.delete(k); });
    reading.set(k,read);
    return read;
  }
  return {
    async get(id, signal, {allowStale = false} = {}){
      const k = K(id), t0 = now(), gen = generation;
      if(signal?.aborted) throw abortError();
      if(isFresh(kept.get(k), t0)) return answer(keep(k, kept.get(k)), t0, "hit");
      if(disk && disk.available?.() !== false && !kept.has(k)) await fromDisk(k);   // (none in use: nothing awaited)
      if(signal?.aborted || gen !== generation) throw abortError();
      let a, rows;
      try{
        a = await request(k, signal);
        rows = cleanRows(a?.data);
        if(!rows?.length) throw new Error("FRED sent an answer ChartDesk cannot read");
      }catch(err){
        if(signal?.aborted || gen !== generation) throw abortError();
        const old = kept.get(k);
        // The chart can use the underlying observations even when no rendered
        // bars for this interval exist. Preserve explicit rejections and cancels.
        const temporary = !err?.status || err.status >= 500 || [408,429].includes(err.status);
        if(!allowStale || !old || !temporary || err?.name === "AbortError") throw err;
        return answer(old, now(), "stale");
      }
      if(signal?.aborted || gen !== generation) throw abortError();
      const t = now(), e = kept.get(k);
      const stale = a.cache === "stale", at = t - (fin(a.age) && a.age > 0 ? a.age * 1000 : 0);
      if(isFresh(e,t) && (stale || e.at >= at)) return answer(e,t,"hit");
      // a stale copy never replaces a newer one
      if(stale) return answer(keep(k, e && e.at >= at ? { ...e, until: e.from } : { rows, at, from: t, until: t, source: a.source ?? null }), t, "stale");
      if(disk) try{ disk.put(k, { rows, at }); }catch(err){ /* the cache never breaks a load */ }
      return answer(keep(k, { rows, at, from: t, until: Math.max(at + HOLD_MS, t + RETRY_MS), source: a.source ?? null }), t, a.cache ?? null);
    },
    /** Item 27: look for these series on disk (those not in memory); resolves when done. */
    warm: ids => Promise.all((ids || []).map(id => fromDisk(K(id)))),
    peek(id){ const e = kept.get(K(id)); return e ? { rows: e.rows, at: e.at, fresh: isFresh(e, now()) } : null; },
    fresh(id){ return isFresh(kept.get(K(id)), now()); },
    size: () => kept.size,
    clear(){ generation++; kept.clear(); reading.clear(); },
  };
}
