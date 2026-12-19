/* ---------------- chart image: pure layout and text (item 4) ----------------
   No DOM. js/screenshot.js paints what these functions describe; tests/shot.test.js
   checks them under Node. */
import { fmtPrice, figuresChange, changeTone, fmtTime, quoteFigures } from "./format.js";
import { offsetFnFor, localDateStr } from "./time.js";
import { convertsBars, zoneFor, zoneAbbrev, barTimeText } from "./timezone.js";

export const SHOT_HEADER_H = 52;   // CSS px: symbol line + detail line
export const SHOT_FOOTER_H = 22;   // CSS px: "ChartDesk · Yahoo Finance data"
export const SHOT_SEP_H = 1;       // CSS px: border line between stacked panes

const devPx = (css, dpr) => Math.max(1, Math.round(css * dpr));

/** Vertical layout of the composed image, in DEVICE pixels (whole numbers only), so every
    library screenshot is copied 1:1 onto the device-pixel grid at any ratio (1, 1.25, 1.5, 2).
    width: bitmap width of the screenshots (the widest one); mainH and panes[].h: bitmap heights;
    dpr: ratio used for the header, separator and footer bands (CSS sizes × dpr, rounded).
    Returns {width, height, dpr, header:{y,h}, main:{y,h}, panes:[{key,y,h,sepY}], footer:{y,h}}. */
export function shotLayout({ width, mainH, panes = [], dpr = 1,
                             headerH = SHOT_HEADER_H, footerH = SHOT_FOOTER_H, sepH = SHOT_SEP_H }){
  const W = Math.max(1, Math.round(width)), MH = Math.max(1, Math.round(mainH));
  const HH = devPx(headerH, dpr), FH = devPx(footerH, dpr), SH = devPx(sepH, dpr);
  let y = 0;
  const header = { y, h: HH }; y += HH;
  const main = { y, h: MH }; y += MH;
  const out = [];
  for(const p of panes){
    const h = Math.max(1, Math.round(p.h));
    out.push({ key: p.key, sepY: y, y: y + SH, h });
    y += SH + h;
  }
  const footer = { y, h: FH }; y += FH;
  return { width: W, height: y, dpr, header, main, panes: out, footer };
}

/** The "as of" text. Daily and intraday bars are labelled with their own day/time. A W or M
    bar is labelled with the bucket start (the Monday, the 1st) while the price beside it is the
    latest quote, so for those the quote's own instant (meta.regularMarketTime) is shown, as an
    exchange-local date; without it the label says which bucket the bar is.
    Item 43 fix round 1: an intraday bar's time is in the display time zone `timezone` (the
    image's legend and time axis show that clock too) and names its zone: "as of 2026-11-17 10:10
    PST" (Local), "... 18:10 UTC", "... 13:10 EST" (Exchange, when the meta names the exchange's
    zone; without one, as before). Dates are never converted (timezone.js). */
export function shotAsOf(meta, last, interval, timezone = "exchange"){
  if(!last) return null;
  if(interval === "1wk" || interval === "1mo"){
    const rmt = meta?.regularMarketTime;
    if(Number.isFinite(rmt) && !(Number.isFinite(last.ts) && rmt < last.ts))
      return "as of " + localDateStr(rmt, offsetFnFor(meta));
    const t = fmtTime(last.time);
    return interval === "1wk" ? "week of " + t : "month of " + String(t).slice(0, 7);
  }
  if(typeof last.time !== "number") return "as of " + fmtTime(last.time);
  const mode = convertsBars(timezone) ? timezone : "exchange";
  const zone = mode === "exchange" ? meta?.exchangeTimezoneName : zoneFor(mode, meta);
  const abbr = Number.isFinite(last.ts) && (zone || mode === "local") ? zoneAbbrev(zone, last.ts * 1000) : "";
  return "as of " + barTimeText(last, mode) + (abbr ? " " + abbr : "");
}

/** Header-band text for the image. Strings only; colours are the painter's job.
    Returns {symbol, name, detail, price, change, up}. `detail` = interval · exchange · currency ·
    "Total return" (item 17: total-return bars are drawn; the legend in the image has the full
    label) · as-of. Price and change are the market quote, as traded, in either mode.
    Item 43 fix round 1: `timezone` = the display time zone (state.timezone) of the as-of time. */
export function shotHeader({ symbol, meta, candles, range, intervalLabel, interval, totalReturn = false, extended = false,
                             timezone = "exchange", quote = null }){
  const m = meta || {}; const cs = candles || [];
  const last = cs.length ? cs[cs.length - 1] : null;
  const q = quoteFigures(m, cs, range, quote);       // item 13: the header's figures (the held quote too)
  // item 19: "Extended hours" while pre-market / after-hours bars are drawn
  const detail = [intervalLabel, m.fullExchangeName || m.exchangeName, m.currency || m.fred?.units, totalReturn ? "Total return" : "",
                  extended ? "Extended hours" : "", shotAsOf(m, last, interval, timezone)].filter(Boolean).join(" · ");
  return {
    symbol: String(symbol || ""),
    name: String(m.shortName || m.longName || ""),
    detail,
    price: q ? fmtPrice(q.price, q.prec) : "",
    change: q ? figuresChange(m, q) : "",
    up: q ? (q.abs ?? 0) >= 0 : true,
    flat: !!q && changeTone(m, q.abs, q.prec) === "flat",     // item 25 fix round 1
  };
}

const p2 = n => String(n).padStart(2, "0");
/** Local "YYYY-MM-DD" of a Date (the file name and the footer stamp use the same clock). */
export const localDay = d => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
/** Footer stamp "Captured YYYY-MM-DD HH:MM", local time. */
export const shotStamp = d => `Captured ${localDay(d)} ${p2(d.getHours())}:${p2(d.getMinutes())}`;

/** File name for a saved image: SYMBOL_INTERVAL_YYYY-MM-DD.png (local date, same as the footer
    stamp), with characters Windows or a shell would trip on (e.g. "^" in ^GSPC, "=" in GC=F)
    replaced by "_". */
export function shotFileName(symbol, intervalLabel, date = new Date()){
  const safe = s => String(s || "").replace(/[^A-Za-z0-9.-]+/g, "_").replace(/^_+|_+$/g, "") || "chart";
  return `${safe(symbol)}_${safe(intervalLabel)}_${localDay(date)}.png`;
}

export const SHOT_CREDIT = "ChartDesk · Yahoo Finance data · Charts: TradingView Lightweight Charts";
export const SHOT_CREDIT_SHORT = "ChartDesk · Yahoo Finance · TradingView Lightweight Charts";
/** Item 25: a FRED series' image names its own source. */
export const FRED_CREDITS = ["ChartDesk · FRED (St. Louis Fed) data · Charts: TradingView Lightweight Charts", "ChartDesk · FRED · TradingView Lightweight Charts"];

/** Footer strings that fit side by side in `width` CSS px (12 px padding each side, 12 px gap).
    Prefers the full credit plus the stamp, then the short credit plus the stamp; when neither
    pair fits the stamp is dropped (the attribution matters more) and the credit is ellipsized
    as a last resort. Returns {left, right}. */
export function shotFooter(width, stamp, measure, pad = 12, gap = 12, [long, short] = [SHOT_CREDIT, SHOT_CREDIT_SHORT]){
  const avail = width - 2 * pad, sw = measure(stamp);
  for(const c of [long, short])
    if(measure(c) + gap + sw <= avail) return { left: c, right: stamp };
  if(measure(long) <= avail) return { left: long, right: "" };
  return { left: ellipsize(short, avail, measure), right: "" };
}

/** Why a capture must not be taken now, or null. While a load is in flight (or after one
    failed) state.symbol already names the new view but the chart, candles and meta are still
    the previous one's, so an image would label one symbol's chart with another's name. */
export function captureBlocker(st, errorShown){
  if(errorShown) return "Chart data failed to load";
  if(st.loadedSeq !== st.loadSeq) return "Chart is still loading";
  if(!st.candles || !st.candles.length) return "No chart to capture";
  return null;
}

/** Scale for blitting the #drawCanvas overlay into an image composed at `dpr`. The overlay was
    drawn by redrawDrawings at `drawnDpr` (window.devicePixelRatio) on the same css×dpr grid as
    the library bitmaps, so the same ratio means a 1:1 copy. Never derive this from
    canvas.width / clientWidth: the canvas truncates a fractional css×dpr width. */
export function overlayScale(dpr, drawnDpr){
  const d = drawnDpr > 0 ? drawnDpr : 1;
  return dpr === d ? 1 : dpr / d;
}

/** Shorten `text` with an ellipsis until measure(text) <= maxW. measure is ctx.measureText-like (→ width). */
export function ellipsize(text, maxW, measure){
  text = String(text ?? "");
  if(maxW <= 0) return "";
  if(measure(text) <= maxW) return text;
  let lo = 0, hi = text.length;
  while(lo < hi){                       // longest prefix that fits with the ellipsis
    const mid = (lo + hi + 1) >> 1;
    if(measure(text.slice(0, mid) + "…") <= maxW) lo = mid; else hi = mid - 1;
  }
  return lo ? text.slice(0, lo).trimEnd() + "…" : "";
}
