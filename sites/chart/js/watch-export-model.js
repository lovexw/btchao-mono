/* ---------------- final audit NEWS: the watchlist on screen exported on its own (pure, no DOM) ----------------
   The owner's request (2026-12-01): "add watchlist only export". js/watchlists.js offers it in the list menu
   (beside New / Rename / Duplicate / Delete list) and hands the files to the app's one download path
   (screenshot.js downloadBlob, as the chart's CSV export); nothing is fetched for it and nothing is stored.
   - "Export list as CSV": one header row, then one row per symbol in the list's OWN order (its sections in order,
     each section's symbols in the order made by hand: not the sort on screen, not the flag filter; folded sections
     included): Section, Symbol, Name, Last, Change, Change %, Flag, and the list's fourth column when it shows one
     (list.column: Volume, Relative volume, Extended-hours change %, 52-week position %, Market cap). The flag is
     the only figure a list stores per symbol; the fourth column is the list's own choice of a per-row figure. The
     figures are the ones the rows hold at that moment (watchlist.js exportFigures), blank when a row has none.
     Written by export-model.js (csvText: its formula guard, RFC 4180 quoting, CRLF line ends and the UTF-8 mark
     Excel needs); numbers with a "." and no thousands separators (cellPrice / cellNum).
   - "Export list as text" and "Copy symbols": TradingView's plain-text watchlist: the symbols on one line separated
     by commas, each section started by "###Section name," (a flat list has no marker). Final audit TVSYM (the owner:
     "it should convert yahoos spelling"): every symbol is written as TradingView spells it (tv-symbols.js
     toTradingView: ^GSPC -> SP:SPX, GC=F -> COMEX:GC1!, EURUSD=X -> FX_IDC:EURUSD, BTC-USD -> CRYPTO:BTCUSD,
     BRK-B -> BRK.B, AAPL stays AAPL); one the mapping does not know is written in Yahoo's spelling, unchanged
     (listLeft names them; a list holds no ratio or FRED series: userdata.js keeps only symbols of the server's rule
     in a list). A marker's name loses the characters the format separates with (, ; tabs, line breaks), so the line
     reads back the same. The CSV keeps Yahoo's symbols: it is ChartDesk's own data.
   - The paste path (watchlists-model.js parseTickers) skips the "###" markers and reads TradingView's spellings back
     into Yahoo's (tv-symbols.js fromTradingView), so that line pasted into "add several symbols" adds the same
     symbols. */
import { csvText, cellNum, cellPrice } from "./export-model.js";
import { isFlat, flagOf, flagLabel, normColumn } from "./watchlists-model.js";
import { toTradingView } from "./tv-symbols.js";

const fin = v => typeof v === "number" && Number.isFinite(v);
const pad = n => String(n).padStart(2, "0");

/** The name an unnamed section of a list with sections goes by (as the row menu says it). */
export const UNTITLED = "Untitled";

/** The list's sections as exported: [{name, named, syms}] in the list's order, each symbol once (the first section
    holding it, as userdata.js flatSymbols). A flat list (one unnamed section) is one section with `named` false. */
export function exportSections(list){
  const secs = Array.isArray(list?.sections) ? list.sections : [];
  const flat = isFlat(list) || !secs.length, seen = new Set();
  return secs.map(s => {
    const syms = [];
    for(const x of Array.isArray(s?.symbols) ? s.symbols : []) if(typeof x === "string" && x && !seen.has(x)){ seen.add(x); syms.push(x); }
    return { name: flat ? "" : String(s?.name || "") || UNTITLED, named: !flat, syms };
  }).filter((s, i) => !flat || i === 0);
}

/** The fourth column's CSV header and cell (its sort value `v`, watch-model.js fourthCell), by list.column. */
export const FOURTH_CSV = Object.freeze({
  vol: { head: "Volume", cell: v => cellNum(v, 0) },
  rvol: { head: "Relative volume", cell: v => cellNum(v, 2) },
  ext: { head: "Extended-hours change %", cell: v => cellNum(v, 2) },
  w52: { head: "52-week position %", cell: v => cellNum(v * 100, 1) },
  mcap: { head: "Market cap", cell: v => cellNum(v, 0) },
});
export const LIST_COLS = ["Section", "Symbol", "Name", "Last", "Change", "Change %", "Flag"];

/** A row's day change in price units: the one given (`abs`), else from the price and the percent (price · pct / (100 +
    pct), as format.js quoteFigures does), else null. */
export function dayChange({ price, pct, abs } = {}){
  if(fin(abs)) return abs;
  return fin(price) && fin(pct) && pct !== -100 ? price * pct / (100 + pct) : null;
}

/** The CSV table of `list`: {header, rows}. figuresOf(sym) -> the row's figures now ({name, price, pct, abs, prec, c4})
    or null (nothing held: blank cells). */
export function listTable(list, figuresOf = () => null){
  const col = normColumn(list?.column), fourth = col ? FOURTH_CSV[col] : null;
  const header = fourth ? [...LIST_COLS, fourth.head] : LIST_COLS.slice();
  const rows = [];
  for(const s of exportSections(list)) for(const sym of s.syms){
    const f = figuresOf(sym) || {};
    const prec = fin(f.prec) ? Math.max(0, Math.min(10, f.prec | 0)) : 2;
    const row = [s.name, sym, typeof f.name === "string" ? f.name : "",
                 cellPrice(f.price, prec), fin(f.price) ? cellNum(dayChange(f), prec) : "", fin(f.price) ? cellNum(f.pct, 2) : "",
                 flagLabel(flagOf(list, sym))];
    if(fourth) row.push(fin(f.c4) ? fourth.cell(f.c4) : "");
    rows.push(row);
  }
  return { header, rows };
}
/** The CSV file's text (export-model.js csvText: UTF-8 mark, CRLF, quoting, the formula guard). */
export const listCsv = (list, figuresOf) => csvText(listTable(list, figuresOf));

/** A section name as a TradingView marker: none of the format's separators in it, never empty. */
export const markerName = name => String(name ?? "").replace(/[,;\t\r\n]+/g, " ").replace(/\s+/g, " ").trim() || UNTITLED;
/** TradingView's plain-text watchlist of `list` in TradingView's spellings: "###Indices,SPY,TVC:TNX,###Stocks,AAPL"
    (a flat list: "SPY,QQQ,AAPL"; an empty list: ""). No line end: the same text is the file and the clipboard's. */
export function listText(list){
  const parts = [];
  for(const s of exportSections(list)){
    if(s.named) parts.push("###" + markerName(s.name));
    for(const sym of s.syms) parts.push(toTradingView(sym).symbol);
  }
  return parts.join(",");
}
/** How many symbols the export writes. */
export const listCount = list => exportSections(list).reduce((n, s) => n + s.syms.length, 0);
/** The symbols listText writes in Yahoo's spelling because the mapping does not know them, in the list's order. */
export const listLeft = list => exportSections(list).flatMap(s => s.syms).filter(sym => !toTradingView(sym).known);

/** "ChartDesk-<list name>-<YYYY-MM-DD>.<ext>", the day in this computer's time zone (as the chart's export), the name
    made safe for Windows and macOS: no < > : " / \ | ? * and no control or invisible direction characters (they
    become "_" or go), whitespace collapsed, at most 60 characters (whole characters: an emoji is never cut in two);
    letters of any script are kept. An empty name: "Watchlist". */
export function listFileName(name, ext, date = new Date()){
  const s = String(name ?? "").normalize("NFC")
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "")
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, "_")
    .replace(/\s+/g, " ").trim();
  const cut = Array.from(s).slice(0, 60).join("").trim() || "Watchlist";
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `ChartDesk-${cut}-${day}.${ext}`;
}
