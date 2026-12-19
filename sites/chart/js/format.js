/* ---------------- formatting (pure, no DOM) ---------------- */
/** Item 6: every string that came from the network (or from storage, which the network filled)
    goes through this before it reaches innerHTML. null/undefined become "". Prefer textContent
    where the surrounding markup is static. */
const HTML_ESC = { "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" };
export function escapeHtml(s){ return s == null ? "" : String(s).replace(/[&<>"']/g, c => HTML_ESC[c]); }
export function precFor(p){ p = Math.abs(p||0); return p >= 1 ? 2 : p >= 0.01 ? 4 : 6; }
/* Item 49: one cached Intl.NumberFormat per precision. Number#toLocaleString with options builds a
   formatter on every call, which made the price formatting a large share of a live tick. */
const PRICE_FMT = new Map();
/* Item 47: prices group their digits ("65,178.32") unless the setting says not to ("65178.32",
   settings.thousands; main.js / toolbar.js call setGrouping). The price axis is the chart
   library's and never groups. */
let grouping = true;
const priceFmt = d => { let f = PRICE_FMT.get(d);
  if(!f){ f = new Intl.NumberFormat("en-US", { minimumFractionDigits: d, maximumFractionDigits: d, useGrouping: grouping }); PRICE_FMT.set(d, f); } return f; };
/** Item 47: group the digits of every price (true, the default) or not. Returns true when it changed. */
export function setGrouping(on){
  const g = on !== false;
  if(g === grouping) return false;
  grouping = g; PRICE_FMT.clear();
  return true;
}
export const groupsDigits = () => grouping;
export function fmtPrice(p, prec){ if(p==null || !isFinite(p)) return "—"; return priceFmt(prec ?? precFor(p)).format(p); }
export function fmtVol(v){ if(v==null||!isFinite(v)||v===0) return "—";
  const a=Math.abs(v); if(a>=1e9) return (v/1e9).toFixed(2)+"B"; if(a>=1e6) return (v/1e6).toFixed(2)+"M"; if(a>=1e3) return (v/1e3).toFixed(1)+"K"; return String(Math.round(v)); }
export function fmtChg(abs, pct, prec){ if(abs==null||!isFinite(abs)) return ""; const s = abs>=0?"+":"-";
  return `${s}${fmtPrice(Math.abs(abs),prec)} (${s}${Math.abs(pct??0).toFixed(2)}%)`; }
/** Item 25: a change in the series' own steps: "+0.02 pp" (percentage points), "-12" without a word. */
export const fmtStep = (abs, prec, unit = "") => abs == null || !isFinite(abs) ? "" : `${isFlat(abs, prec) ? "" : abs >= 0 ? "+" : "-"}${fmtPrice(Math.abs(abs), prec)}${unit ? " " + unit : ""}`;
/** A change that shows as zero at these decimals. */
const isFlat = (abs, prec) => Number(Math.abs(abs).toFixed(prec ?? 2)) === 0;
/** "up" | "down" | "flat": the side a change is shown on. A FRED series that stayed where it was is on neither (a policy
    rate does for weeks; item 25 fix round 1); any other symbol's is up, as everywhere in the app. */
export const changeTone = (m, abs, prec) => m?.fred && (abs == null || isFlat(abs, prec)) ? "flat" : (abs ?? 0) >= 0 ? "up" : "down";
/** The change of a FRED series by its meta (fred-model.js): percentage points for one in percent (a percentage of a
    rate says nothing), else the change with its percentage where there is one. */
export const fredChange = (m, abs, pct, prec) => m?.fred?.pct ? fmtStep(abs, prec, "pp") : pct == null ? fmtStep(abs, prec)
  : changeTone(m, abs, prec) === "flat" ? fmtChg(abs, pct, prec).replace(/[+-]/g, "") : fmtChg(abs, pct, prec);
/** The header's change text for quoteFigures' answer `q`. */
export const figuresChange = (m, q) => m?.fred ? fredChange(m, q.abs, q.pct, q.prec) : fmtChg(q.abs, q.pct, q.prec);
/** The latest value against the one before it (its date is the last observation's). */
function fredFigures(m){
  const price = m.regularMarketPrice;
  if(price == null) return null;
  return { price, abs: m.regularMarketChange ?? null, pct: m.regularMarketChangePercent ?? null, prec: pricePrec(price, m.priceHint), at: m.regularMarketTime ?? null };
}
/** Last price and day change for the quote block and the screenshot header (item 4).
    meta: chart meta; candles: loaded bars; range: the loaded range string.
    Item 13: `quote` = the v7 quote held for the symbol (js/quote-store.js), used only when it is
    the meta's symbol. The newer of the two by Yahoo's own regularMarketTime gives the price (a
    tie goes to the quote); the day change is always the quote's day: its own change while its
    price is shown, else the meta's price against the quote's base (its price less its change,
    i.e. the previous close) when the quote is of the meta's trading day. The v8 chart meta's
    change is not the day's for crypto on an intraday view (BTC-USD 5m: 0.09% while the day was
    -1.3%), so with a quote the header, the watchlist row and the strip agree. Without a quote
    (crumbless server), or with one of an earlier trading day, the meta alone as before.
    Returns {price, abs, pct, prec, at (s: Yahoo's time of the price, or null)} or null when there
    is no price. */
export function quoteFigures(meta, candles, range, quote = null){
  const m = meta || {}; const cs = candles || [];
  if(m.fred) return fredFigures(m);
  const q = quote && m.symbol && String(quote.symbol).toUpperCase() === String(m.symbol).toUpperCase()
          && Number.isFinite(quote.regularMarketPrice) ? quote : null;
  const mt = Number.isFinite(m.regularMarketTime) ? m.regularMarketTime : null;
  if(q){
    const qt = Number.isFinite(q.regularMarketTime) ? q.regularMarketTime : null;
    const hint = m.priceHint ?? q.priceHint;
    const qChg = Number.isFinite(q.regularMarketChange) ? q.regularMarketChange : null;
    const base = qChg != null ? q.regularMarketPrice - qChg
               : Number.isFinite(q.regularMarketPreviousClose) ? q.regularMarketPreviousClose : null;
    if(mt == null || !Number.isFinite(m.regularMarketPrice) || (qt != null && qt >= mt)){
      const price = q.regularMarketPrice, abs = qChg ?? (base != null ? price - base : null);
      const pct = Number.isFinite(q.regularMarketChangePercent) ? q.regularMarketChangePercent
                : abs != null && base ? abs / base * 100 : null;
      return { price, abs, pct, prec: pricePrec(price, hint), at: qt ?? mt };
    }
    // the meta is newer (a live tick between two quote polls): its price against the quote's base,
    // when the quote is of this trading day (from the meta's current regular open on)
    const day0 = m.currentTradingPeriod?.regular?.start;
    if(base && qt != null && (!Number.isFinite(day0) || qt >= day0)){
      const price = m.regularMarketPrice, abs = price - base;
      return { price, abs, pct: abs / base * 100, prec: pricePrec(price, hint), at: mt };
    }
  }
  const price = m.regularMarketPrice ?? (cs.length ? cs[cs.length-1].close : null);
  if(price==null) return null;
  const prec = pricePrec(price, m.priceHint);        // item 12: Yahoo's priceHint (EURUSD=X, ^TNX: 4 decimals)
  let pct = m.regularMarketChangePercent, abs = null;
  // chartPreviousClose is the close before the LOADED RANGE — only a day reference on a 1d range
  const prev = m.previousClose ?? (range==="1d" ? m.chartPreviousClose : null);
  if(pct!=null){ abs = prev!=null ? price - prev : price*pct/(100+pct); }
  else if(prev!=null){ abs = price - prev; pct = prev ? abs/prev*100 : 0; }
  return { price, abs, pct: pct ?? null, prec, at: mt };
}
/* ---- item 12: the key-stats strip and the Details tab ----
   One set of helpers for every figure they show: large numbers with a unit (3.52T, 812.4B,
   45.1M), percentages, ratios (1.4×), plain numbers and calendar dates; DASH for anything
   missing (null, NaN, a non-number). */
export const DASH = "—";
const fin = v => typeof v === "number" && Number.isFinite(v);
const UNITS = [[1e12, "T"], [1e9, "B"], [1e6, "M"], [1e3, "K"]];
/** A large number with its unit: 2 decimals below 10 of the unit, 1 from 10 (3.52T, 812.4B,
    45.1M, 12.3K); a value that rounds up to 1,000 of a unit takes the next one (999,960 ->
    1.00M). Below 1,000 the number itself (2 decimals below 100, none from 100). */
export function fmtBig(v){
  if(!fin(v)) return DASH;
  const a = Math.abs(v), s = v < 0 ? "-" : "";
  for(let i = 0; i < UNITS.length; i++){
    const [u, name] = UNITS[i];
    if(a < u) continue;
    const x = a / u;
    let d = x < 10 ? 2 : 1, r = x.toFixed(d);
    if(d === 2 && Number(r) >= 10){ d = 1; r = x.toFixed(1); }             // 9.996 -> 10.0
    if(Number(r) >= 1000 && i > 0) return s + (a / UNITS[i - 1][0]).toFixed(2) + UNITS[i - 1][1];
    return s + r + name;
  }
  const r = a.toFixed(a < 100 ? 2 : 0);
  return Number(r) >= 1000 ? s + "1.00K" : s + r;
}
/** A percentage: `v` is a fraction (0.0031 -> "0.31%") unless `ratio: false` says it is already in
    percent (Yahoo's v7 quote gives dividendYield 0.31 for 0.31%). `sign`: "+" before a gain. */
export function fmtPct(v, { digits = 2, sign = false, ratio = true } = {}){
  if(!fin(v)) return DASH;
  const x = ratio ? v * 100 : v, r = Math.abs(x).toFixed(digits);
  const neg = x < 0 && Number(r) !== 0;
  return (neg ? "-" : sign && x > 0 && Number(r) !== 0 ? "+" : "") + r + "%";
}
/** A multiple with one decimal: relative volume 1.4×. */
export function fmtRatio(v, digits = 1){ return fin(v) ? (v < 0 ? "-" : "") + Math.abs(v).toFixed(digits) + "×" : DASH; }
/** A plain number with `d` decimals, digits grouped as prices are (settings.thousands). */
export function fmtNum(v, d = 2){ return fin(v) ? fmtPrice(v, d) : DASH; }
/** A whole number, grouped (27,307,057). */
export function fmtInt(v){ return fin(v) ? fmtPrice(Math.round(v), 0) : DASH; }
/** The decimals a price of this instrument shows: precFor's, or Yahoo's priceHint when it asks
    for more (EURUSD=X and ^TNX: priceHint 4, so 1.0976 rather than 1.10). Item 25: {exact: n} is
    exactly n (a FRED series: 0.28 is 0.28, not 0.2800). */
export function pricePrec(price, hint){
  if(hint && typeof hint === "object" && Number.isInteger(hint.exact) && hint.exact >= 0 && hint.exact <= 8) return hint.exact;
  const p = precFor(price);
  return Number.isInteger(hint) && hint >= 0 && hint <= 8 ? Math.max(p, hint) : p;
}
/* Calendar dates: one cached Intl.DateTimeFormat per zone and form. */
const DATE_FMT = new Map();
function dateFmt(zone, year){
  const k = `${zone}|${year ? 1 : 0}`;
  let f = DATE_FMT.get(k);
  if(!f){
    const o = { month: "short", day: "numeric", timeZone: zone || "UTC" };
    if(year) o.year = "numeric";
    try{ f = new Intl.DateTimeFormat("en-US", o); }catch(e){ f = new Intl.DateTimeFormat("en-US", { ...o, timeZone: "UTC" }); }
    DATE_FMT.set(k, f);
  }
  return f;
}
/** A date (epoch seconds) as "Jan 28" or, with `year`, "Jan 28, 2027", in `zone` (an IANA name;
    default UTC: Yahoo's date-only fields, such as exDividendDate, are midnight UTC). */
export function fmtDay(ts, { zone = "UTC", year = false } = {}){
  return fin(ts) ? dateFmt(zone, year).format(new Date(ts * 1000)) : DASH;
}
/** Item 33: a calendar day "2026-12-02" in words: "Wed, Dec 2", with `year` "Wed, Dec 2, 2026",
    without `weekday` "Dec 2"; DASH for anything that is not such a day. */
export function fmtDayKey(day, { weekday = true, year = false } = {}){
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day ?? ""));
  if(!m) return DASH;
  const ts = Date.UTC(+m[1], +m[2] - 1, +m[3]) / 1000;
  return (weekday ? WEEKDAYS[((Math.floor(ts / 86400) + 4) % 7 + 7) % 7] + ", " : "") + fmtDay(ts, { year });   // 1970-01-01 was a Thursday
}
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export function fmtTime(t){
  if(typeof t === "string") return t;
  const d = new Date(t*1000);
  const p = n => String(n).padStart(2,"0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth()+1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}
