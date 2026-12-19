/* ---------------- item 22: the market strip and the Markets tab (pure, no DOM) ----------------
   What js/market-strip.js (the slim row of market symbols under the top bar) and js/markets.js
   (the Markets sidebar tab: the sector heat row and the movers lists) show, decided here so the
   rules are testable without a page:
   - the strip's symbol list (settings.stripSymbols; the plan's ten by default) and its short names;
   - pickFigures: where a symbol's price and day change come from. A watchlist member's are its
     row's own figures (watchlist.js wlData), so the strip and the watchlist can never show two
     values for one symbol; the chart symbol outside the list shows the header's (quote.js
     headerFigures); any other symbol the newest of the quote held (quote-store.js), a list's own
     quote (a screener answer) and, without quotes (no crumb), its last spark close;
   - the texts are the watchlist's (watch-model.js rowCells: the price at the quote's precision,
     "+0.45%" with its sign, the up / down class), and the spoken words say the direction;
   - the 11 SPDR sector ETFs and their heat levels (the tile is tinted by the size of the day's
     move; its sign is always written, so colour is never the only signal: item 46);
   - the movers lists: Yahoo's predefined screeners (day_gainers, day_losers, most_actives) and the
     trending symbols, parsed from /api/screener and /api/trending; refreshed every MOVERS_MAX_AGE
     (60 s; Slow 3 min, Manual none) and only while the tab is seen. */
import { rowCells, quoteRow, newerPrice } from "./watch-model.js";
/* no import of news-model.js / userdata.js here: prefs.js imports this module, and userdata.js
   imports prefs.js (a cycle would leave bindings unset while modules load) */

const fin = v => typeof v === "number" && Number.isFinite(v);
/** A network string as one line of plain text, at most `max` characters (news-model.js cleanText's rule). */
export function cleanText(s, max = 120){
  if(typeof s !== "string") return "";
  // eslint-disable-next-line no-control-regex
  const t = s.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1).trimEnd() + "…" : t;
}
const K = s => String(s ?? "").trim().toUpperCase();
/** The server's /api symbol rule (= userdata.js SYMBOL_RE; tests/markets.test.js checks they agree). */
export const SYMBOL_RE = /^[A-Za-z0-9^.=&\-]{1,20}$/;

/* ---------------- the strip ---------------- */
/** The plan's list: the US indices, the VIX, the 10-year yield, the dollar index, gold, crude, bitcoin. */
export const STRIP_DEFAULT = Object.freeze(["^GSPC", "^IXIC", "^DJI", "^RUT", "^VIX", "^TNX", "DX-Y.NYB", "GC=F", "CL=F", "BTC-USD"]);
/** At most this many symbols in the strip (their quotes ride the watchlist's one call). */
export const STRIP_MAX = 20;
/** Short names for well-known market symbols (the strip is slim); any other symbol shows itself. */
export const SHORT_NAMES = Object.freeze({
  "^GSPC": "S&P 500", "^IXIC": "Nasdaq", "^DJI": "Dow", "^RUT": "Russell", "^VIX": "VIX", "^NDX": "Nasdaq 100",
  "^TNX": "10Y yield", "^IRX": "13W yield", "^FVX": "5Y yield", "^TYX": "30Y yield",
  "DX-Y.NYB": "Dollar", "GC=F": "Gold", "SI=F": "Silver", "HG=F": "Copper", "CL=F": "Crude", "BZ=F": "Brent",
  "NG=F": "Nat. gas", "ES=F": "S&P fut.", "NQ=F": "Nasdaq fut.", "YM=F": "Dow fut.", "RTY=F": "Russell fut.",
  "BTC-USD": "Bitcoin", "ETH-USD": "Ether", "SOL-USD": "Solana",
  "EURUSD=X": "EUR/USD", "GBPUSD=X": "GBP/USD", "JPY=X": "USD/JPY",
  "^FTSE": "FTSE 100", "^GDAXI": "DAX", "^FCHI": "CAC 40", "^STOXX50E": "Euro Stoxx 50", "^N225": "Nikkei 225", "^HSI": "Hang Seng",
});
export const shortName = sym => SHORT_NAMES[K(sym)] || K(sym);
/** settings.stripSymbols cleaned: symbols of the server's rule, upper case, no repeats, no ratio,
    at most STRIP_MAX. Not an array (a document from before item 22): the default list. An empty
    array stays empty (the user removed them all). */
export function normStripSymbols(v){
  if(!Array.isArray(v)) return [...STRIP_DEFAULT];
  const out = [];
  for(const s of v){
    if(typeof s !== "string") continue;
    const k = K(s);
    if(SYMBOL_RE.test(k) && !out.includes(k)) out.push(k);
    if(out.length >= STRIP_MAX) break;
  }
  return out;
}
/** Two symbol lists hold the same symbols in the same order. */
export const sameList = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => x === b[i]);
/** The strip list after an edit: `add` a symbol (typed; checked against the rule), `remove` one,
    `move` one by `by` places. Returns {list, error} (error text, or "" when the edit applied). */
export function editStrip(list, op){
  const cur = normStripSymbols(list);
  if(op.add != null){
    const k = K(op.add);
    if(!k) return { list: cur, error: "Type a symbol, e.g. ^N225 or SI=F" };
    if(!SYMBOL_RE.test(k)) return { list: cur, error: "Not a symbol (letters, digits and ^ . = & - only)" };
    if(cur.includes(k)) return { list: cur, error: `${k} is in the strip already` };
    if(cur.length >= STRIP_MAX) return { list: cur, error: `The strip holds at most ${STRIP_MAX} symbols` };
    return { list: [...cur, k], error: "" };
  }
  const i = cur.indexOf(K(op.remove ?? op.move));
  if(i < 0) return { list: cur, error: "" };
  if(op.remove != null) return { list: cur.filter((_, j) => j !== i), error: "" };
  const j = Math.max(0, Math.min(cur.length - 1, i + (op.by | 0)));
  if(j === i) return { list: cur, error: "" };
  const next = cur.slice(); next.splice(i, 1); next.splice(j, 0, cur[i]);
  return { list: next, error: "" };
}

/* ---------------- figures ---------------- */
/** The header's figures (quote.js headerFigures: {price, abs, pct, prec, at}) as a row's data. */
export function chartRow(f, name = ""){
  if(!f || !fin(f.price)) return null;
  return { price: f.price, chg: fin(f.pct) ? f.pct : null, prec: fin(f.prec) ? f.prec : null, priceAt: fin(f.at) ? f.at : null,
           name: String(name || ""), ext: null, delay: 0, src: "chart" };
}
/** A row's data from a spark entry's figures (watch-model.js sparkRow): no quote time, the last bar's. */
const sparkTime = r => fin(r?.at) ? r.at : null;
/** Where `sym`'s price and day change come from (row data as watch-model.js describes, or null):
    - `row`: the watchlist's row of a member (its figures exactly, so the strip equals the row);
    - `chart`: the header's figures while `sym` is the chart symbol outside the list (chartRow);
    - otherwise the newest by Yahoo's time of `quotes` (v7 quote objects: the one held, a list's
      own), and `spark` (the last spark close, no crumb) when it is newer than all of them. */
export function pickFigures({ row = null, chart = null, quotes = [], spark = null } = {}){
  if(row && fin(row.price)) return row;
  if(chart && fin(chart.price)) return chart;
  let best = null;
  for(const q of quotes){
    const r = quoteRow(q);
    if(!r) continue;
    if(!best || (fin(r.priceAt) && fin(best.priceAt) && r.priceAt > best.priceAt) || (!fin(best.priceAt) && fin(r.priceAt))) best = r;
  }
  if(spark && fin(spark.price)){
    if(!best) return spark;
    const st = sparkTime(spark);
    if(st != null && !newerPrice(st, best.priceAt)) return spark;     // the spark's last bar is later than the quote's time
  }
  return best;
}
/** The words a screen reader hears for a change: "up 0.45%", "down 1.20%", "unchanged". */
export function changeWords(chg){
  if(!fin(chg)) return "";
  const v = Math.abs(chg).toFixed(2);
  return v === "0.00" ? "unchanged" : `${chg > 0 ? "up" : "down"} ${v}%`;
}
/** What one strip chip shows for `sym` with figures `fig` (pickFigures, or null). `quote` the v7
    quote held (its name and delay for the tooltip), `current` the chart's symbol, `noData` Yahoo
    had none for it. -> {sym, label, price, chg, cls, aria, tip, current}. */
export function chipModel(sym, fig, { quote = null, current = false, noData = false } = {}){
  const s = K(sym), label = shortName(s);
  const c = fig ? rowCells(fig) : null;
  const price = c ? c.price : "—", chg = c ? c.chg : "";
  const name = cleanText(quote?.shortName || quote?.longName || fig?.name || "", 80);
  const tip = [label !== s ? `${s} · ${name || label}` : (name ? `${s} · ${name}` : s)];
  if(fig?.src === "spark") tip.push("Price: last 5-minute close (quotes unavailable)");
  const delay = fin(fig?.delay) && fig.delay > 0 ? fig.delay : 0;
  if(delay) tip.push(`Delayed ${delay} min`);
  if(!fig) tip.push(noData ? "Yahoo Finance has no data for this symbol" : "Waiting for its quote");
  tip.push(current ? "On the chart" : "Click to open its chart");
  const words = fig ? [label, price, changeWords(fig.chg)].filter(Boolean).join(", ") : `${label}, ${noData ? "no data" : "no price yet"}`;
  return { sym: s, label, price, chg, cls: c ? c.cls : "", aria: words + (current ? ", on the chart" : ""), tip: tip.join("\n"), current: !!current };
}

/* ---------------- the sector heat row ---------------- */
/** The 11 Select Sector SPDR ETFs (S&P 500 sectors), in the order Yahoo's sector pages list them. */
export const SECTORS = Object.freeze([
  { sym: "XLK", name: "Technology", short: "Tech" },
  { sym: "XLF", name: "Financials", short: "Financials" },
  { sym: "XLV", name: "Health Care", short: "Health" },
  { sym: "XLY", name: "Consumer Discretionary", short: "Cons. Disc." },
  { sym: "XLC", name: "Communication Services", short: "Comm." },
  { sym: "XLI", name: "Industrials", short: "Industrials" },
  { sym: "XLP", name: "Consumer Staples", short: "Staples" },
  { sym: "XLE", name: "Energy", short: "Energy" },
  { sym: "XLU", name: "Utilities", short: "Utilities" },
  { sym: "XLRE", name: "Real Estate", short: "Real Estate" },
  { sym: "XLB", name: "Materials", short: "Materials" },
]);
export const SECTOR_SYMS = Object.freeze(SECTORS.map(s => s.sym));
/** Heat level of a day change (%): direction "up" | "down" | "flat" | "none" (unknown) and a level
    0..3 by size (below 0.5%, below 1.5%, 1.5% and more), which picks the tile's tint (app.css). */
export const HEAT_STEPS = Object.freeze([0.5, 1.5]);
export function heatLevel(chg){
  if(!fin(chg)) return { dir: "none", level: 0 };
  const a = Math.abs(chg);
  if(a.toFixed(2) === "0.00") return { dir: "flat", level: 0 };
  return { dir: chg > 0 ? "up" : "down", level: a < HEAT_STEPS[0] ? 1 : a < HEAT_STEPS[1] ? 2 : 3 };
}
/** One sector tile: {sym, label, name, chg ("+1.23%" or "—"), dir, level, aria, tip}. */
export function sectorTile(sec, fig){
  const c = fig ? rowCells(fig) : null, h = heatLevel(fig?.chg);
  const chg = c && c.chg ? c.chg : "—";
  return { sym: sec.sym, label: sec.short, name: sec.name, chg, dir: h.dir, level: h.level,
           aria: `${sec.name} (${sec.sym}), ${fig ? changeWords(fig.chg) || "no change yet" : "no price yet"}`,
           tip: `${sec.sym} · ${sec.name} Select Sector SPDR` + (c ? `\n${c.price} ${c.chg}` : "") + "\nClick to open its chart" };
}

/* ---------------- the movers lists ---------------- */
export const MOVERS_LISTS = Object.freeze([
  { id: "day_gainers", label: "Gainers", title: "Day gainers", tip: "US stocks up most today (Yahoo's screener)" },
  { id: "day_losers", label: "Losers", title: "Day losers", tip: "US stocks down most today (Yahoo's screener)" },
  { id: "most_actives", label: "Active", title: "Most active", tip: "US stocks with the most shares traded today" },
  { id: "trending", label: "Trending", title: "Trending", tip: "The symbols most looked up on Yahoo Finance in the US right now" },
]);
export const MOVERS_IDS = Object.freeze(MOVERS_LISTS.map(l => l.id));
export const normMoversList = v => MOVERS_IDS.includes(v) ? v : MOVERS_IDS[0];
export const MOVERS_COUNT = 25, TRENDING_COUNT = 20;
/** How old a list may get while the tab is seen (plan: every 60 s; Slow 3 min; Manual: never by a timer). */
export const MOVERS_MAX_AGE = 60 * 1000, MOVERS_SLOW_AGE = 3 * 60 * 1000;
export const MOVERS_RETRY_MS = 60 * 1000;
export function moversPeriod(polling){
  if(polling === "manual") return null;
  return polling === "slow" ? MOVERS_SLOW_AGE : MOVERS_MAX_AGE;
}
/** One /api/screener answer -> [{sym, q}] (q: the v7-shaped quote Yahoo's screener carries), at
    most MOVERS_COUNT, symbols of the server's rule only. null: not a screener answer. */
export function parseScreener(json){
  const r = json?.finance?.result?.[0];
  if(!r || !Array.isArray(r.quotes)) return null;
  const out = [], seen = new Set();
  for(const q of r.quotes){
    const s = K(q?.symbol);
    if(!SYMBOL_RE.test(s) || seen.has(s)) continue;
    seen.add(s); out.push({ sym: s, q });
    if(out.length >= MOVERS_COUNT) break;
  }
  return out;
}
/** One /api/trending answer -> [{sym, q: null}] (Yahoo sends the symbols only; their quotes come
    through the watchlist's call), at most TRENDING_COUNT. null: not a trending answer. */
export function parseTrending(json){
  const r = json?.finance?.result?.[0];
  if(!r || !Array.isArray(r.quotes)) return null;
  const out = [], seen = new Set();
  for(const x of r.quotes){
    const s = K(x?.symbol);
    if(!SYMBOL_RE.test(s) || seen.has(s)) continue;
    seen.add(s); out.push({ sym: s, q: null });
    if(out.length >= TRENDING_COUNT) break;
  }
  return out;
}
/** A list's rows: `items` ([{sym, q}]), `figuresOf(sym, q)` -> row data or null, `watch` the
    watchlist's symbols, `chartSym` the chart's. -> [{sym, name, price, chg, cls, inWatch, current, aria, tip}]. */
export function moverRows(items, { figuresOf, watch = [], chartSym = "", nameOf = () => "" } = {}){
  const inList = new Set((watch || []).map(K)), cs = K(chartSym);
  return (items || []).map(({ sym, q }) => {
    const fig = figuresOf(sym, q), c = fig ? rowCells(fig) : null;
    const name = cleanText(q?.shortName || q?.longName || fig?.name || nameOf(sym) || "", 80);
    const inWatch = inList.has(sym), current = sym === cs;
    return { sym, name, price: c ? c.price : "—", chg: c ? c.chg : "", cls: c ? c.cls : "", inWatch, current,
             aria: [sym, name, c ? c.price : "no price yet", fig ? changeWords(fig.chg) : ""].filter(Boolean).join(", "),
             tip: (name ? `${sym} · ${name}` : sym) + (current ? "\nOn the chart" : "\nClick to open its chart") };
  });
}
