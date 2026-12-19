/* ---------------- the watchlist's table and heatmap views (item 32), pure: no DOM, no fetch ----------------
   js/watch-table.js opens them in item 44's bottom drawer over the chart. Every figure comes from
   data the app already holds or from one batched request:
   - price and day change: the watchlist row's own (watchlist.js wlData; the chart symbol's row is
     the header's figures), so the table, the row and the header never disagree;
   - P/E, yield, market cap, next earnings, the 50- / 200-day averages and the 52-week high: item
     12's keyFigures from the same sources the Details tab reads (the chart meta for the chart
     symbol, the held quote, the held summary), so they agree with it;
   - 1W, 1M, YTD, 1Y and RSI 14: item 14's metrics.js rules (periodReturn's calendar anchors,
     trendState's Wilder RSI) over each symbol's daily closes from ONE /api/spark call for the whole
     list (range 2y, interval 1d: a 1y window starts after its own 1-year anchor, so 1Y would be
     n/a), with today's price from the row as the last bar (withLivePrice). Spark has no adjusted
     close, so these are PRICE changes (dividends not included); the Performance tab's are total
     returns. The column tooltips say so.
   The heatmap colours each tile by one period's change with the sector tiles' three tint levels
   (markets-model.js heatLevel's idea, steps scaled to the period) and always prints the signed
   figure; tiles are equal, or sized by market cap in a squarified treemap. */
import { keyFigures } from "./keystats-model.js";
import { periodReturn, adjustedCloses, trendState, withLivePrice } from "./metrics.js";
import { tzOffsetAt, dateStr } from "./time.js";
import { fmtPrice, fmtPct, fmtNum, fmtBig, fmtDay, DASH } from "./format.js";
import { sortSymbols, seedKind } from "./watchlists-model.js";

const fin = v => typeof v === "number" && Number.isFinite(v);
const sgn = v => !fin(v) ? "" : Number(Math.abs(v * 100).toFixed(2)) === 0 ? "" : v > 0 ? "up" : "down";

const PRICE_NOTE = "price change from daily closes, dividends not included";
/** The columns, in order: {id, label, tip, num (right aligned, numeric sort)}. */
export const TABLE_COLUMNS = Object.freeze([
  { id: "sym", label: "Symbol", tip: "Symbol and name", num: false },
  { id: "price", label: "Price", tip: "Last price (the watchlist row's)", num: true },
  { id: "day", label: "Day", tip: "Today's change (the watchlist row's)", num: true },
  { id: "w1", label: "1W", tip: `One week: ${PRICE_NOTE}`, num: true },
  { id: "m1", label: "1M", tip: `One month: ${PRICE_NOTE}`, num: true },
  { id: "ytd", label: "YTD", tip: `Year to date: ${PRICE_NOTE}`, num: true },
  { id: "y1", label: "1Y", tip: `One year: ${PRICE_NOTE}`, num: true },
  { id: "rsi", label: "RSI 14", tip: "14-day RSI (Wilder) of the daily closes", num: true },
  { id: "vs50", label: "vs 50D", tip: "Price against the 50-day average (the Details tab's)", num: true },
  { id: "vs200", label: "vs 200D", tip: "Price against the 200-day average (the Details tab's)", num: true },
  { id: "high", label: "52W high", tip: "Price against the 52-week high", num: true },
  { id: "pe", label: "P/E", tip: "Price / earnings, trailing 12 months", num: true },
  { id: "yield", label: "Yield", tip: "Dividend yield (stocks: forward; funds: distribution yield)", num: true },
  { id: "mcap", label: "Mkt cap", tip: "Market capitalisation", num: true },
  { id: "earn", label: "Earnings", tip: "Next earnings date (est. = estimated)", num: true },
]);
export const TABLE_COL_IDS = TABLE_COLUMNS.map(c => c.id);
/** The history the table asks for: one /api/spark call (range, interval) for every symbol. */
export const TABLE_HISTORY = Object.freeze({ range: "2y", interval: "1d" });
/** A held history is used this long (ms); older, it is asked again when the table opens (the last
    bar always follows the live price, so only a new trading day needs it). */
export const HISTORY_MAX_AGE = 30 * 60 * 1000;
/** A failed history is not asked again before this (ms). */
export const HISTORY_RETRY_MS = 60 * 1000;

/** The zone a symbol's daily bars are dated in when nothing (quote, meta) says: UTC for a coin,
    London for a currency pair, else New York (Yahoo's default for the US listings this app is for). */
export function zoneFallback(sym){
  const k = seedKind(sym);
  return k === "crypto" ? "UTC" : /=X$/i.test(String(sym)) ? "Europe/London" : "America/New_York";
}
/** One spark entry (/api/spark range=2y interval=1d: {timestamp[], close[]}) as daily bars
    [{time: "YYYY-MM-DD" (exchange-local day), open, high, low, close, volume, ts}], oldest first,
    one per day (the later of two rows of a day), bars without a close left out. */
export function dailyBars(entry, zone){
  const ts = Array.isArray(entry?.timestamp) ? entry.timestamp : [];
  const closes = entry?.close ?? entry?.indicators?.quote?.[0]?.close;
  const cl = Array.isArray(closes) ? closes : [];
  const out = [];
  for(let i = 0; i < ts.length; i++){
    const t = ts[i], c = cl[i];
    if(!fin(t) || !fin(c) || c <= 0) continue;
    const time = dateStr(t + (tzOffsetAt(t, zone) ?? 0));
    const b = { time, open: c, high: c, low: c, close: c, volume: 0, ts: t };
    if(out.length && out[out.length - 1].time === time) out[out.length - 1] = b;
    else if(!out.length || out[out.length - 1].time < time) out.push(b);
  }
  return out;
}

const cell = (v, text, cls = "", tip = "") => ({ v: v ?? null, text, cls, tip });
const pctCell = v => cell(fin(v) ? v : null, fmtPct(v, { sign: true }), sgn(v));
/** One table row: {sym, name, kind, cells: {colId: {v (sort value; null = unknown), text, cls, tip}}}.
    src = {sym, row (the watchlist's row data: price, chg, prec, priceAt), quote, meta (the chart
    meta, for the chart symbol only), summary, bars (dailyBars or null), now (ms)}. */
export function tableRow({ sym, row = null, quote = null, meta = null, summary = null, bars = null, now = Date.now() }){
  const f = keyFigures({ sym, meta, quote, summary, now });
  const zone = quote?.exchangeTimezoneName || meta?.exchangeTimezoneName ? f.zone : zoneFallback(sym);
  const price = fin(row?.price) ? row.price : f.price;
  const prec = fin(row?.prec) ? row.prec : f.prec;
  // the daily closes with today's price as the last bar (its exchange-local day from Yahoo's time of it)
  let b = Array.isArray(bars) && bars.length ? bars : null;
  if(b && fin(price) && price > 0){
    const at = fin(row?.priceAt) ? row.priceAt : fin(quote?.regularMarketTime) ? quote.regularMarketTime : null;
    if(at != null) b = withLivePrice(b, price, dateStr(at + (tzOffsetAt(at, zone) ?? 0)));
  }
  const pts = b ? adjustedCloses(b) : [];
  const ret = id => { const r = pts.length > 1 ? periodReturn(pts, id) : null; return r ? r.ret : null; };
  const tr = b ? trendState(b) : null;
  const dayChg = fin(row?.chg) ? row.chg : fin(quote?.regularMarketChangePercent) ? quote.regularMarketChangePercent : null;
  const rel = base => fin(price) && fin(base) && base > 0 ? price / base - 1 : null;
  const fund = f.kind === "etf" || f.kind === "fund";
  const yld = f.kind === "equity" ? f.divYield : fund ? f.fundYield : null;
  const pe = fin(f.pe) && f.pe > 0 && (f.kind === "equity" || fund) ? f.pe : null;
  const earn = f.kind === "equity" && f.earn ? f.earn : null;
  const cells = {
    sym: cell(sym, sym),
    price: cell(fin(price) ? price : null, fmtPrice(price, prec)),
    day: cell(dayChg, fin(dayChg) ? fmtPct(dayChg, { sign: true, ratio: false }) : DASH, sgn(fin(dayChg) ? dayChg / 100 : null)),
    w1: pctCell(ret("1w")), m1: pctCell(ret("1m")), ytd: pctCell(ret("ytd")), y1: pctCell(ret("1y")),
    rsi: cell(tr?.rsi ?? null, fin(tr?.rsi) ? fmtNum(tr.rsi, 1) : DASH),
    vs50: pctCell(rel(f.avg50)), vs200: pctCell(rel(f.avg200)), high: pctCell(rel(f.w52Hi)),
    pe: cell(pe, fmtNum(pe)),
    yield: cell(fin(yld) ? yld : null, fmtPct(yld)),
    mcap: cell(fin(f.mcap) ? f.mcap : null, fmtBig(f.mcap)),
    earn: cell(earn ? earn.ts : null, earn ? fmtDay(earn.ts, { zone: f.zone }) + (earn.est ? " est." : "") : DASH, "",
               earn ? `Next earnings ${fmtDay(earn.ts, { zone: f.zone, year: true })}${earn.est ? " (estimated date)" : ""}` : ""),
  };
  return { sym, name: f.name || row?.name || "", kind: f.kind, prec, cells, hasHistory: !!b };
}
/** The table's symbols in the order shown: sorted by `sort` ({key: a column id, dir}; null: the
    list's own order) on the rows' sort values. */
export function tableOrder(syms, rows, sort){
  if(!sort || !TABLE_COL_IDS.includes(sort.key)) return syms.slice();
  return sortSymbols(syms, sort, (s, k) => rows.get(s)?.cells?.[k]?.v ?? null);
}
/** The next sort of the table after a click on column `key`: a new column sorts descending (the
    symbol: ascending), the same column flips, a third click goes back to the list's order. */
export function nextTableSort(cur, key){
  const first = key === "sym" ? "asc" : "desc";
  if(!cur || cur.key !== key) return { key, dir: first };
  if(cur.dir === first) return { key, dir: first === "asc" ? "desc" : "asc" };
  return null;
}

/* ---------------- the heatmap ---------------- */
export const HEAT_PERIODS = Object.freeze([
  { id: "day", label: "Day" }, { id: "w1", label: "1W" }, { id: "m1", label: "1M" }, { id: "ytd", label: "YTD" }, { id: "y1", label: "1Y" },
]);
export const HEAT_IDS = HEAT_PERIODS.map(p => p.id);
/** The tint steps (in %) of each period: a day's 0.5 / 1.5 (the sector tiles'), wider for longer periods. */
export const HEAT_STEPS = Object.freeze({ day: [0.5, 1.5], w1: [1, 3], m1: [2, 6], ytd: [5, 15], y1: [5, 15] });
/** A tile's change in percent for `period` from its table row (null when unknown). */
export function tileChange(row, period){
  const c = row?.cells?.[period];
  if(!c || !fin(c.v)) return null;
  return period === "day" ? c.v : c.v * 100;
}
/** {dir: "up" | "down" | "flat" | "none", level 0..3} of a change of `pct` % over `period`. */
export function heatFor(pct, period){
  if(!fin(pct)) return { dir: "none", level: 0 };
  const a = Math.abs(pct), [s1, s2] = HEAT_STEPS[period] || HEAT_STEPS.day;
  if(a.toFixed(2) === "0.00") return { dir: "flat", level: 0 };
  return { dir: pct > 0 ? "up" : "down", level: a < s1 ? 1 : a < s2 ? 2 : 3 };
}
/** The weight of each tile when sized by market cap: the market cap (sizeOf), else the
    median of the known weights (so an index, a future or a currency pair still shows); every tile
    1 when none is known. Returns Map sym -> weight. */
export function tileWeights(syms, sizeOf){
  const known = [];
  const raw = new Map(syms.map(s => { const v = sizeOf(s); const w = fin(v) && v > 0 ? v : null; if(w) known.push(w); return [s, w]; }));
  known.sort((a, b) => a - b);
  const med = known.length ? known[Math.floor((known.length - 1) / 2)] : 1;
  return new Map(syms.map(s => [s, raw.get(s) ?? med]));
}
/** A squarified treemap (Bruls, Huizing, van Wijk) of `items` ([{key, w > 0}]) in the rectangle
    {x, y, w, h}: [{key, x, y, w, h}], areas in proportion to the weights, the largest first, rows
    laid along the shorter side so tiles stay close to square. */
export function squarify(items, rect){
  const list = items.filter(i => fin(i.w) && i.w > 0).sort((a, b) => b.w - a.w);
  const total = list.reduce((s, i) => s + i.w, 0);
  if(!total || !(rect.w > 0) || !(rect.h > 0)) return [];
  const scale = rect.w * rect.h / total;
  const areas = list.map(i => ({ key: i.key, a: i.w * scale }));
  const out = [];
  let { x, y, w, h } = rect, row = [];
  const sum = r => r.reduce((s, q) => s + q.a, 0);
  const worst = (r, side) => {
    const s = sum(r); let mx = -Infinity, mn = Infinity;
    for(const q of r){ if(q.a > mx) mx = q.a; if(q.a < mn) mn = q.a; }
    return Math.max(side * side * mx / (s * s), (s * s) / (side * side * mn));
  };
  const place = () => {
    if(!row.length) return;
    const s = sum(row);
    if(w >= h){
      const cw = h > 0 ? s / h : 0; let yy = y;
      for(const q of row){ const rh = cw > 0 ? q.a / cw : 0; out.push({ key: q.key, x, y: yy, w: cw, h: rh }); yy += rh; }
      x += cw; w -= cw;
    } else {
      const rh = w > 0 ? s / w : 0; let xx = x;
      for(const q of row){ const rw = rh > 0 ? q.a / rh : 0; out.push({ key: q.key, x: xx, y, w: rw, h: rh }); xx += rw; }
      y += rh; h -= rh;
    }
    row = [];
  };
  for(let i = 0; i < areas.length;){
    const side = Math.min(w, h);
    if(!row.length || worst([...row, areas[i]], side) <= worst(row, side)){ row.push(areas[i]); i++; }
    else place();
  }
  place();
  return out;
}
/* Fix round 1: what a treemap tile has room for. The tile's label is the symbol over its figure
   (12 px type, 15 px lines, 4 / 8 px padding; "small": 10 px type, 12 px lines, 2 / 4 px). A tile
   too short for two lines puts them on one line ("SYM +1.2%"); one too narrow for its figure
   drops the figure, never the symbol (its name and tooltip keep both). Text widths are estimated
   from the characters (bold, the app's sans-serif; checked live against the drawn widths). */
// (measured in Chrome / Edge on Windows, bold Segoe UI: "+2.28%" 3.57 em, "+128.4%" 4.15 em, "MMM" 2.87 em,
// "ETH-USD" 4.32 em; the figure's estimate is never below its drawn width, so a figure shown is never cut)
const CHAR_EM = c => /[MW]/.test(c) ? 0.96 : /[A-Z]/.test(c) ? 0.68 : /[0-9+\-−]/.test(c) ? 0.6
                   : c === "%" ? 0.9 : c === "." || c === "," ? 0.3 : 0.62;
/** The estimated width (px) of `s` in bold type of `px`. */
export const labelWidth = (s, px) => [...String(s ?? "")].reduce((a, c) => a + CHAR_EM(c), 0) * px;
export const TILE_TYPE = Object.freeze({ normal: { px: 12, line: 15, padY: 8, padX: 16 }, small: { px: 10, line: 12, padY: 4, padX: 8 } });
/** How a tile of w x h px shows `sym` and `chg`: {small, layout: "two" (symbol over figure) | "one"
    (side by side) | "sym" (the symbol alone)}. */
export function tileLabel(w, h, sym, chg){
  const two = t => h >= t.padY + 2 * t.line + 1 && w >= t.padX + Math.max(labelWidth(sym, t.px), labelWidth(chg, t.px));
  if(two(TILE_TYPE.normal)) return { small: false, layout: "two" };
  const s = TILE_TYPE.small;
  if(two(s)) return { small: true, layout: "two" };
  if(w >= s.padX + labelWidth(sym, s.px) + 4 + labelWidth(chg, s.px)) return { small: true, layout: "one" };
  return { small: true, layout: "sym" };
}
/** One heatmap tile: {sym, chg ("+1.23%" or "—"), dir, level, aria, tip}. */
export function heatTile(row, period){
  const pct = tileChange(row, period), h = heatFor(pct, period);
  const label = HEAT_PERIODS.find(p => p.id === period)?.label || period;
  const chg = fin(pct) ? fmtPct(pct, { sign: true, ratio: false }) : DASH;
  const words = !fin(pct) ? "no figure yet" : h.dir === "flat" ? "unchanged" : `${pct > 0 ? "up" : "down"} ${fmtPct(Math.abs(pct), { ratio: false })}`;
  return { sym: row.sym, chg, dir: h.dir, level: h.level, aria: `${row.sym}${row.name ? " (" + row.name + ")" : ""}, ${label} ${words}`,
           tip: `${row.sym}${row.name ? " · " + row.name : ""}\n${label} ${chg}` };
}
