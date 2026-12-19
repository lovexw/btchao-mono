/* ---------------- watchlist rows: what to paint (pure, no DOM) ----------------
   Item 51: watchlist.js keeps one element per symbol (keyed rows) and paints only what changed.
   These functions decide it, so tests/hotpath.test.js can check them without a page:
   - rowCells / rowPlan: the texts and class a row shows, and which of them differ from the row;
   - sparkNeedsDraw: whether the sparkline canvas must be drawn again (its closes, its previous-
     close line, its colour, its colours or the pixel ratio changed; never for an unchanged poll);
   - sparkGeometry: where the line and the previous-close line go (the pre-item-51 maths);
   - reconcileRows: which row elements to create and remove for a new list.
   Item 44: two row densities (comfortable: 40 px, symbol over name, price over change; compact:
   30 px, one line) with their own sparkline size (sparkSize), and two change styles (coloured
   text, or a tinted pill). Both are classes on the list, never per row, so a switch writes one
   attribute; only a density switch redraws the sparklines (their canvases change size).
   Item 13: the row's price, change, extended-hours move, delay and tooltip come from the v7 quote
   (quoteRow, rowExt, rowTip); the sparkline (and, without quotes, the price) from /api/spark
   (sparkRow). A row's data d = {price, chg (% or null), prec (decimals or null: precFor), priceAt
   (Yahoo's time of the price, s), src ("quote" | "chart" | "spark"), name, ext (rowExt or null),
   delay (minutes, 0 = real time), closes, prev (the sparkline's previous close), at (the last
   sparkline timestamp)}. Fix round 1: without quotes a spark answer prices a row through
   sparkUpdate (a row that stopped being the chart symbol takes the next spark close not older
   than its price; a precision from the last priceHint known, or fallbackHint; an old quote's
   extended-hours move and tooltip figures dropped). Fix round 2: the chart symbol's row drops
   them by the same age (tipQuote's `speaks`, watchlist.js paintChartRow). */
import { precFor, fmtPrice, pricePrec, fmtBig, fmtRatio } from "./format.js";
import { extInfo } from "./keystats-model.js";
import { extLine } from "./topbar-model.js";
import { delayMinutes } from "./api-routes.js";
import { MARKET_STATE_MS } from "./market.js";

const fin = v => typeof v === "number" && Number.isFinite(v);
const pctText = v => (v >= 0 ? "+" : "") + v.toFixed(2) + "%";

export const SPARK_W = 58, SPARK_H = 26;
/** Item 44: the row densities and change styles (settings.density, settings.changeStyle). */
export const DENSITIES = [
  { id: "comfortable", label: "Comfortable", hint: "Two lines with the name, 40 px" },
  { id: "compact", label: "Compact", hint: "One line, 30 px" },
];
export const CHANGE_STYLES = [
  { id: "text", label: "Coloured text" },
  { id: "pill", label: "Tinted pill" },
];
export const normDensity = v => v === "compact" ? "compact" : "comfortable";
export const normChangeStyle = v => v === "pill" ? "pill" : "text";
/** The sparkline's CSS size for a density (the comfortable one is SPARK_W x SPARK_H). */
export const sparkSize = density => normDensity(density) === "compact" ? { w: 40, h: 18 } : { w: SPARK_W, h: SPARK_H };

/** Element-wise equality of two close arrays (a poll brings a new array with the same values). */
export function sameCloses(a, b){
  if(a === b) return true;
  if(!a || !b || a.length !== b.length) return false;
  for(let i = 0; i < a.length; i++) if(a[i] !== b[i]) return false;
  return true;
}

/** The texts a row shows for its data d (see the header). Item 13: the price at the quote's
    precision (`prec`: pricePrec with Yahoo's priceHint, EURUSD=X 4 decimals); no change text
    while the change is unknown; `ext` = the extended-hours move ({label: "AH" | "Pre", long, value,
    key}) or null; `delay` = the feed's delay in minutes (0: none). */
export function rowCells(d){
  const known = fin(d.chg);
  const x = d.ext || null;
  const c4 = d.c4 || null;
  return { price: fmtPrice(d.price, fin(d.prec) ? d.prec : precFor(d.price)), chg: known ? pctText(d.chg) : "",
           cls: !known ? "" : d.chg >= 0 ? "up" : "down", name: d.name || "",
           ext: x ? { label: x.label, long: x.long, value: x.value, cls: x.cls, key: `${x.label} ${x.value}` } : null,
           delay: fin(d.delay) && d.delay > 0 ? d.delay : 0,
           // item 32: the fourth column's cell ({text, sr, cls, label}; null while none is chosen)
           c4: c4 ? { text: c4.text, sr: c4.sr || "", cls: c4.cls || "", label: c4.label || "", key: `${c4.label}|${c4.text}|${c4.cls || ""}` } : null };
}

/** What painting data `d` changes on a row that shows `shown` ({price, chg, cls, name, value, ext,
    delay}: the texts it shows and the price they were made from; a new row shows nothing). A name
    is only ever set, never cleared (spark entries carry none). `flash` is "up"/"dn" when the price
    moved. Item 13: `ext` / `delay` when the extended-hours move or the delay clock changed. */
export function rowPlan(shown, d){
  const cells = rowCells(d), s = shown || {};
  const extKey = cells.ext ? cells.ext.key : "";
  return {
    cells,
    price: cells.price !== s.price,
    chg: cells.chg !== s.chg,
    cls: cells.cls !== s.cls,
    name: !!cells.name && cells.name !== s.name,
    ext: extKey !== (s.ext ?? ""),
    delay: cells.delay !== (s.delay ?? 0),
    c4: (cells.c4 ? cells.c4.key : "") !== (s.c4 ?? ""),
    flash: s.value != null && s.value !== d.price ? (d.price > s.value ? "up" : "dn") : null,
  };
}

/* ---- item 13: rows on the quote feed ---- */
/** The row's extended-hours move from extInfo (keystats-model.js: pre-market while marketState is
    PRE, after hours while POST / POSTPOST / PREPRE, only when that price is later than the regular
    one): {label: "Pre" | "AH", long: "Pre-market" | "After hours", value: "+0.40%", cls}, or null. */
export function rowExt(info){
  if(!info || !fin(info.price)) return null;
  let pct = fin(info.changePct) ? info.changePct : null;
  if(pct == null && fin(info.change) && info.price - info.change) pct = info.change / (info.price - info.change) * 100;
  if(pct == null) return null;
  const pre = info.session === "pre";
  return { label: pre ? "Pre" : "AH", long: pre ? "Pre-market" : "After hours", value: pctText(pct), cls: pct >= 0 ? "up" : "down" };
}
/** A row's figures from a v7 quote: the regular price and change (the quote's own day change), its
    precision, Yahoo's time of the price, the name, the extended-hours move and the delay
    (api-routes.js delayMinutes: a real-time source counts as 0, AAPL's "15" with "Nasdaq Real Time
    Price" included). null without a price. */
export function quoteRow(q){
  if(!q || !fin(q.regularMarketPrice)) return null;
  const price = q.regularMarketPrice;
  const abs = fin(q.regularMarketChange) ? q.regularMarketChange : null;
  const base = abs != null ? price - abs : fin(q.regularMarketPreviousClose) ? q.regularMarketPreviousClose : null;
  const chg = fin(q.regularMarketChangePercent) ? q.regularMarketChangePercent
            : base ? (price - base) / base * 100 : null;
  return { price, chg, prec: pricePrec(price, q.priceHint), priceAt: fin(q.regularMarketTime) ? q.regularMarketTime : null,
           name: String(q.shortName || q.longName || ""), ext: rowExt(extInfo(q)), delay: delayMinutes(q) || 0 };
}
/** Item 32: the fourth column's cell for column `id` (watchlists-model.js FOURTH: vol, rvol, ext,
    w52, mcap) from the v7 quote `q` held for the row (null: none) and the row's price `price`:
    {v (the sort value; null = unknown), text ("—" when unknown), sr (the words a screen reader
    hears), cls ("up" | "down" | ""), label (the short column name)}; null for no column. */
export function fourthCell(id, q, price = null, opts = {}){
  const p = fin(price) ? price : fin(q?.regularMarketPrice) ? q.regularMarketPrice : null;
  const none = (label, long) => ({ v: null, text: "—", sr: "", cls: "", label, long });
  switch(id){
    case "vol": {
      const v = q?.regularMarketVolume;
      return fin(v) && v > 0 ? { v, text: fmtBig(v), sr: `, volume ${fmtBig(v)}`, cls: "", label: "Vol" } : none("Vol");
    }
    case "rvol": {
      const v = q?.regularMarketVolume, avg = q?.averageDailyVolume3Month;
      const r = fin(v) && v > 0 && fin(avg) && avg > 0 ? v / avg : null;
      return r != null ? { v: r, text: fmtRatio(r, 1), sr: `, relative volume ${fmtRatio(r, 1)}`, cls: "", label: "RVol" } : none("RVol");
    }
    case "ext": {
      // `opts.ext`: the row's own move (rowExt), when the caller has it (the watchlist: its rules for
      // an old quote's move apply); else from the quote
      const x = opts && "ext" in opts ? opts.ext : q ? rowExt(extInfo(q)) : null;
      const n = x ? Number(x.value.replace("%", "")) : null;
      return x && fin(n) ? { v: n, text: x.value, sr: `, ${x.long} ${x.value}`, cls: x.cls, label: x.label } : none("Ext");
    }
    case "w52": {
      const lo = q?.fiftyTwoWeekLow, hi = q?.fiftyTwoWeekHigh;
      if(!(fin(lo) && fin(hi) && hi > lo && fin(p))) return none("52W");
      const pos = Math.min(1, Math.max(0, (p - lo) / (hi - lo)));
      return { v: pos, text: Math.round(pos * 100) + "%", sr: `, ${Math.round(pos * 100)}% of its 52-week range`, cls: "", label: "52W" };
    }
    case "mcap": {
      // as the Details tab: the quote's market cap at the row's price
      const m = q?.marketCap, qp = q?.regularMarketPrice;
      const v = fin(m) && m > 0 ? (fin(p) && fin(qp) && qp > 0 ? m * p / qp : m) : null;
      return v != null ? { v, text: fmtBig(v), sr: `, market cap ${fmtBig(v)}`, cls: "", label: "Cap" } : none("Cap");
    }
    default: return null;
  }
}
/** True when figures of Yahoo time `nextAt` may replace a price of time `shownAt` (both s; never
    an older price over a newer one, so a stale copy or a slower source cannot rewind a row). */
export const newerPrice = (shownAt, nextAt) => !fin(shownAt) || !fin(nextAt) || nextAt >= shownAt;
/** A sparkline's data from one /api/spark entry (flat shape {timestamp, close, previousClose,
    chartPreviousClose}): its closes, previous close and last timestamp, and the price and change
    it implies (the last close against the previous close: the watchlist's price without quotes). */
export function sparkRow(e){
  if(!e) return null;
  const closes = (e.close || []).filter(v => v != null);
  const prev = e.previousClose ?? e.chartPreviousClose ?? null;
  const ts = Array.isArray(e.timestamp) && e.timestamp.length ? e.timestamp[e.timestamp.length - 1] : null;
  const price = closes.length ? closes[closes.length - 1] : prev;
  return { closes, prev, at: ts, price: price ?? null, chg: price != null && prev ? (price - prev) / prev * 100 : price != null ? 0 : null };
}
/* ---- fix round 1: rows priced from spark closes (no crumb) ---- */
/** How long a held quote still speaks for a row whose price is a spark close (ms): its
    extended-hours move and its tooltip figures (day range, volume, the after-hours trade) are
    kept beside the spark price this long, as the session book trusts a quote's marketState. */
export const QUOTE_RECENT_MS = MARKET_STATE_MS;
/** The decimals Yahoo shows for `sym` when no quote or chart meta has told its priceHint (the
    spark answer has none): 4 for currency pairs ("=X": every pair's priceHint, JPY=X 158.5120
    too) and the 13-week, 5- and 10-year Treasury yields (^IRX, ^FVX, ^TNX: 4.9120); else null
    (precFor's rule). Checked against /api/quote on 2026-11-21 (^TYX and ^VIX are 2). */
export function fallbackHint(sym){
  const s = String(sym || "").toUpperCase();
  return /=X$/.test(s) || /^\^(IRX|FVX|TNX)$/.test(s) ? 4 : null;
}
/** Whether a spark answer's close replaces the price of row `cur`. A row with no price, or a spark
    price, always. A price from a quote or the chart (src "quote" | "chart") only while the spark
    closes are the prices (`pricing`: no quotes), never on the chart symbol's row (`chart`: it shows
    the header's figures), and only once the spark is not older than that price: its last bar
    (`sp.at`, Yahoo's time, s) at or after the price's time, or the answer fetched (`fetched`, ms:
    market.js answerAt) at or after it. So a row that stops being the chart symbol takes the next
    spark close that is not older than the chart's last price (the bar clause bounds it to one
    5-minute bar whatever the local clock says) instead of keeping that price for good. */
export function sparkTakesPrice(cur, sp, { pricing = false, chart = false, fetched = null } = {}){
  if(!cur || cur.price == null || cur.src === "spark") return true;
  if(!pricing || chart) return false;
  if(!fin(cur.priceAt)) return true;
  return (!!sp && fin(sp.at) && sp.at >= cur.priceAt) || (fin(fetched) && fetched >= cur.priceAt * 1000);
}
/** Row `cur` (null: none yet) after spark entry `sp` (sparkRow): the sparkline always; the price
    when sparkTakesPrice says so (options as there), at the precision of the quote's priceHint
    when one is held (`held` = quote-store.js {q, at}), else the row's own (a quote's or the
    chart's), else `hint` (fallbackHint); then the extended-hours move is kept only while the held
    quote is recent (QUOTE_RECENT_MS at `now`, ms): spark closes are regular-session prices.
    `name`: the spark entry's (it carries none today), else the row's. */
export function sparkUpdate(cur, sp, { pricing = false, chart = false, fetched = null, held = null, now = 0, hint = null, name = "" } = {}){
  const row = cur ? { ...cur } : { name: "", ext: null, delay: 0, prec: null, priceAt: null, src: null };
  row.closes = sp.closes; row.prev = sp.prev; row.at = sp.at;
  if(sparkTakesPrice(cur, sp, { pricing, chart, fetched })){
    row.price = sp.price; row.chg = sp.chg; row.priceAt = null; row.src = "spark";
    const h = Number.isInteger(held?.q?.priceHint) ? held.q.priceHint : fin(cur?.prec) ? cur.prec : hint;
    row.prec = pricePrec(sp.price, h);
    if(!(held && now - held.at < QUOTE_RECENT_MS)) row.ext = null;
  }
  row.name = name || cur?.name || "";
  return row;
}
/** The quote a row's tooltip is built from: the one held (quote-store.js {q, at}), except beside a
    spark price (`d.src` "spark") once it is QUOTE_RECENT_MS old at `now` (its day range, volume
    and after-hours trade are another session's by then). Fix round 2: on any other row (the chart
    symbol's, src "chart", which never takes a spark price) only while `speaks` (quote-store.js
    quoteSpeaks: quotes can be had, or the quote is recent), so the row the header speaks for
    drops an old quote's figures as the others do. */
export function tipQuote(d, held, now, speaks = true){
  if(!held) return null;
  if(d && d.src === "spark") return now - held.at < QUOTE_RECENT_MS ? held.q || null : null;
  return speaks ? held.q || null : null;
}
/** True when a row would paint exactly what is on screen (no repaint, no canvas draw). Yahoo's
    time of the price is not compared: a poll that brings the same figures paints nothing. */
export function sameRow(a, b){
  if(!a || !b) return false;
  if(a.price !== b.price || a.chg !== b.chg || a.prev !== b.prev || a.name !== b.name || a.at !== b.at) return false;
  if((a.prec ?? null) !== (b.prec ?? null) || (a.delay || 0) !== (b.delay || 0)) return false;
  const ea = a.ext || null, eb = b.ext || null;
  if(!!ea !== !!eb || (ea && (ea.label !== eb.label || ea.value !== eb.value))) return false;
  const ca = a.c4 || null, cb = b.c4 || null;     // item 32: the fourth column
  if(!!ca !== !!cb || (ca && (ca.text !== cb.text || (ca.cls || "") !== (cb.cls || "") || ca.label !== cb.label))) return false;
  return sameCloses(a.closes || [], b.closes || []);
}
/** The row's tooltip (item 13): the name, the day range, the volume with its relative volume
    (today / the 3-month average daily volume), the extended-hours trade, the delay, and where the
    price comes from when it is not a quote. `q` = the v7 quote held (or null), `d` the row's data,
    `timeText(ts)` the time of day in the display zone. Every line comes from figures Yahoo sent. */
export function rowTip(sym, d, q, timeText = () => ""){
  const name = (d && d.name) || (q && (q.shortName || q.longName)) || "";
  const lines = [name ? `${sym} · ${name}` : String(sym)];
  if(q){
    const prec = fin(d?.prec) ? d.prec : pricePrec(q.regularMarketPrice, q.priceHint);
    const lo = q.regularMarketDayLow, hi = q.regularMarketDayHigh;
    if(fin(lo) && fin(hi) && hi >= lo) lines.push(`Day range ${fmtPrice(lo, prec)} – ${fmtPrice(hi, prec)}`);
    const v = q.regularMarketVolume, avg = q.averageDailyVolume3Month;
    if(fin(v) && v > 0){
      const crypto = String(q.quoteType || "").toUpperCase() === "CRYPTOCURRENCY";
      lines.push(`${crypto ? "Volume (24 h)" : "Volume"} ${fmtBig(v)}` + (fin(avg) && avg > 0 ? ` · ${fmtRatio(v / avg, 2)} the 3-month average` : ""));
    }
    const l = extLine(extInfo(q), timeText);
    if(l) lines.push([l.label, l.price, l.chg, l.time].filter(Boolean).join(" "));
    const dm = delayMinutes(q);
    if(dm > 0) lines.push(`Delayed ${dm} min${q.quoteSourceName ? ` (${q.quoteSourceName})` : ""}`);
  } else if(d && fin(d.delay) && d.delay > 0) lines.push(`Delayed ${d.delay} min`);   // fix round 1: the clock the row still shows
  if(d && d.src === "spark") lines.push("Price: last 5-minute close (quotes unavailable)");
  return lines.join("\n");
}

/** What a sparkline shows: its closes, previous close, direction, colours, the pixel ratio its
    canvas is sized for and (item 44) its CSS size (`size` = {w, h}; default the comfortable one). */
export function sparkState(d, colors, dpr, size = { w: SPARK_W, h: SPARK_H }){
  return { closes: d.closes || [], prev: d.prev || null, up: !(d.chg < 0), colors, dpr, w: size.w, h: size.h };
}
// item 44: the soft area fills are part of the colours (each theme has its own fill opacity)
const sameColors = (a, b) => a === b || (!!a && !!b && a.up === b.up && a.down === b.down && a.base === b.base
  && a.fillUp === b.fillUp && a.fillDown === b.fillDown);
/** True when the canvas must be drawn: `drawn` is what it shows (null: blank, e.g. new or just
    resized), `next` what it should show (sparkState). A blank canvas needs nothing for fewer than
    two closes; a drawn one is cleared then. An unchanged poll (equal closes, same previous close,
    colours, pixel ratio and size) draws nothing. */
export function sparkNeedsDraw(drawn, next){
  const has = next.closes.length >= 2;
  if(!drawn) return has;
  if(!has) return drawn.closes.length >= 2;
  return !sameCloses(drawn.closes, next.closes) || drawn.prev !== next.prev || drawn.up !== next.up
      || drawn.dpr !== next.dpr || drawn.w !== next.w || drawn.h !== next.h || !sameColors(drawn.colors, next.colors);
}

/** Sparkline geometry in CSS pixels on a w×h canvas: the close line's points, the y of the
    previous-close line (null without one), and (item 44) `top`, the highest point of the line,
    where the soft area fill under it starts fading to the bottom edge. The scale spans the closes
    and the previous close. */
export function sparkGeometry(closes, prev, w = SPARK_W, h = SPARK_H){
  let lo = Infinity, hi = -Infinity;
  for(const v of closes){ if(v < lo) lo = v; if(v > hi) hi = v; }
  if(prev){ if(prev < lo) lo = prev; if(prev > hi) hi = prev; }
  if(hi === lo){ hi += 1; lo -= 1; }
  const n = closes.length, X = i => 1 + i * ((w - 2) / (n - 1)), Y = v => (h - 3) - (v - lo) / (hi - lo) * (h - 6) + 1;
  const points = closes.map((v, i) => [X(i), Y(v)]);
  let top = h;
  for(const p of points) if(p[1] < top) top = p[1];
  return { points, base: prev ? Y(prev) : null, top };
}

/** Keyed rows for a new list: `have` = symbols with a row now (any order), `want` = the list.
    Returns {remove: symbols whose row goes, create: symbols that need one, order: the list
    without duplicates (one row per symbol)}. */
export function reconcileRows(have, want){
  const wantSet = new Set(want), haveSet = new Set(have), order = [], seen = new Set();
  for(const s of want) if(!seen.has(s)){ seen.add(s); order.push(s); }
  return { remove: [...haveSet].filter(s => !wantSet.has(s)), create: order.filter(s => !haveSet.has(s)), order };
}
