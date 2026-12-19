/* ---------------- final audit TVSYM: Yahoo's symbols in TradingView's spellings, and back (pure, no DOM) ----------------
   The owner's answer (2026-12-03) to part NEWS's Deferred piece "TradingView may not find Yahoo's spellings in the
   exported text": "yes it should convert yahoos spelling". The list menu's "Export list as text" and "Copy symbols"
   (TradingView's plain-text watchlist, watch-export-model.js listText) write each symbol as TradingView spells it
   (toTradingView); the paste path (watchlists-model.js parseTickers / looksLikeList) reads those spellings back into
   Yahoo's (fromTradingView), with or without the EXCHANGE: prefix, so that text pasted into "Add symbol" adds the same
   symbols. Every TradingView name and prefix below was read on its own public tradingview.com/symbols/... page on
   2026-12-03 (docs/IMPLEMENTATION_LOG.md, part TVSYM, says which and how).
   - US stocks and ETFs: the plain ticker (AAPL, SPY: TradingView finds the US listing); a share class's dash is
     TradingView's dot (BRK-B -> BRK.B, BF-B -> BF.B: NYSE:BRK.B, NYSE:BF.B). A class letter A to E is written bare
     (it reads back bare); any other letter with NYSE's prefix (MKC-V -> NYSE:MKC.V), because bare it would read back
     as Yahoo's one-letter suffix (.F .L .T .V: MKC.V is a TSX Venture spelling), and Yahoo's dashed class form is
     the NYSE family's (Nasdaq's classes have no separator: GOOGL).
   - Indices and rates, futures: the table TV_NAMES (^GSPC -> SP:SPX, ^TNX -> TVC:TNX, DX-Y.NYB -> TVC:DXY; Yahoo's
     continuous "=F" -> TradingView's continuous "1!" on its exchange: GC=F -> COMEX:GC1!, BZ=F -> NYMEX:BZ1!, the
     Brent Last Day Financial contract Yahoo's BZ=F is; NYMEX:BB1! is another, untraded Brent contract).
     TradingView has no page for CBOE's 5-year and 13-week yields (TVC:FVX, CBOE:FVX, TVC:IRX, CBOE:IRX: none), so
     ^FVX and ^IRX are written as TradingView's own 5-year and 3-month Treasury yields (TVC:US05Y, TVC:US03MY).
   - FX: ICE's feed, the one TradingView's own pair pages show (EURUSD=X -> FX_IDC:EURUSD; Yahoo's USD-base form
     JPY=X is USD/JPY -> FX_IDC:USDJPY).
   - Crypto: TradingView's own crypto index, which carries every coin, as Yahoo's XXX-USD does (BTC-USD ->
     CRYPTO:BTCUSD). A coin Yahoo tells apart by a number (UNI7083-USD) is not known.
   - Foreign listings by Yahoo's suffix: the exchange's prefix (VOD.L -> LSE:VOD, 0700.HK -> HKEX:700, 7203.T ->
     TSE:7203, RCI-B.TO -> TSX:RCI.B, ERIC-B.ST -> OMXSTO:ERIC_B). London's codes of one or two characters carry
     TradingView's trailing dot (BP.L -> LSE:BP., RR.L -> LSE:RR.; LSE:BP is not a TradingView symbol). Best effort: a
     few exchanges only.
   - Anything else (an index, a future or a suffix not here, a preferred share, a coin in another currency) is not
     known: written in Yahoo's spelling, unchanged, never dropped (toTradingView's `known` is false).
   Back (fromTradingView): the exact inverse of each rule, plus TradingView's other prefixes for the same kinds (any
   US exchange, any FX or crypto source, any futures exchange's "1!", the table's index names that read bare, on any
   prefix but a foreign exchange's: TVC:VIX -> ^VIX, CBOE:SPX -> ^GSPC). Without a prefix only the spellings that cannot
   be another ticker are read: the US index names of the table, the "1!" futures, a pair of two currencies, a coin
   against USD, a dotted share class A to E (BRK.B; never Yahoo's one-letter suffixes .F .L .T .V: SIG.V stays
   SIG.V). Two cannot come back exactly (the prefix does not say which): EURONEXT is
   Paris and Amsterdam (read as Paris: ASML.AS comes back ASML.PA), and Yahoo's USDJPY=X comes back as its own
   JPY=X. Anything not recognised is returned unchanged (the paste then reports a piece with ":" as "not a symbol"),
   and a Yahoo spelling is never changed (fromTradingView("^GSPC") is "^GSPC"). */

const up = s => String(s ?? "").trim().toUpperCase();

/** Yahoo -> TradingView for the symbols no rule can spell: indices, rates and the continuous futures. */
export const TV_NAMES = Object.freeze({
  // US indices and rates (the default list's ^TNX; the market strip's ^GSPC, ^IXIC, ^DJI, ^RUT, ^VIX, DX-Y.NYB)
  "^GSPC": "SP:SPX", "^DJI": "DJ:DJI", "^IXIC": "NASDAQ:IXIC", "^NDX": "NASDAQ:NDX", "^RUT": "TVC:RUT", "^VIX": "CBOE:VIX",
  "^TNX": "TVC:TNX", "^TYX": "TVC:TYX", "^FVX": "TVC:US05Y", "^IRX": "TVC:US03MY", "DX-Y.NYB": "TVC:DXY",
  // the market strip's other indices (markets-model.js SHORT_NAMES)
  "^FTSE": "TVC:UKX", "^GDAXI": "XETR:DAX", "^FCHI": "EURONEXT:PX1", "^STOXX50E": "TVC:SX5E", "^N225": "TVC:NI225", "^HSI": "TVC:HSI",
  // futures: Yahoo's continuous contract -> TradingView's "1!" (the front month, rolled) on its exchange
  "ES=F": "CME_MINI:ES1!", "NQ=F": "CME_MINI:NQ1!", "RTY=F": "CME_MINI:RTY1!", "YM=F": "CBOT_MINI:YM1!",
  "ZB=F": "CBOT:ZB1!", "ZN=F": "CBOT:ZN1!",
  "CL=F": "NYMEX:CL1!", "NG=F": "NYMEX:NG1!", "BZ=F": "NYMEX:BZ1!",
  "GC=F": "COMEX:GC1!", "SI=F": "COMEX:SI1!", "HG=F": "COMEX:HG1!",
});
/** The TradingView names of TV_NAMES that are read back without their prefix: names no listed ticker has (the
    futures' "1!", the US index names, names with a digit). DAX (a Nasdaq ETF's ticker), UKX and HSI need theirs. */
const BARE_OK = new Set(["SPX", "DJI", "IXIC", "NDX", "RUT", "VIX", "TNX", "TYX", "US05Y", "US03MY", "DXY", "NI225", "SX5E", "PX1"]);
const FROM_FULL = new Map(), FROM_BARE = new Map();
for(const [y, tv] of Object.entries(TV_NAMES)){
  FROM_FULL.set(tv, y);
  const bare = tv.slice(tv.indexOf(":") + 1);
  if(bare.endsWith("1!") || BARE_OK.has(bare)) FROM_BARE.set(bare, y);
}

/** Yahoo's suffix -> TradingView's exchange prefix (and the share-class separator TradingView uses there). */
export const TV_SUFFIX = Object.freeze({
  L: "LSE", TO: "TSX", V: "TSXV", HK: "HKEX", T: "TSE", DE: "XETR", PA: "EURONEXT", AS: "EURONEXT", SW: "SIX", AX: "ASX",
  MI: "MIL", MC: "BME", NS: "NSE", KS: "KRX", TW: "TWSE", OL: "OSL", ST: "OMXSTO",
});
const CLASS_SEP = { OMXSTO: "_" };
/** TradingView's exchange prefix -> Yahoo's suffix (EURONEXT: Paris, the larger of the two). */
const SUFFIX_OF = new Map();
for(const [sfx, ex] of Object.entries(TV_SUFFIX)) if(!SUFFIX_OF.has(ex)) SUFFIX_OF.set(ex, sfx);

/** TradingView's prefixes read back by kind (TradingView's other sources for the same instruments). */
const US_EXCH = new Set(["NASDAQ", "NYSE", "AMEX", "NYSEARCA", "ARCA", "BATS", "CBOE", "OTC", "NYSEMKT"]);
const FX_EXCH = new Set(["FX_IDC", "FX", "OANDA", "FOREXCOM", "FXCM", "SAXO", "PEPPERSTONE", "ICMARKETS", "CAPITALCOM"]);
const CRYPTO_EXCH = new Set(["CRYPTO", "COINBASE", "BITSTAMP", "BINANCE", "BINANCEUS", "KRAKEN", "GEMINI", "BITFINEX", "BYBIT", "OKX", "KUCOIN"]);
const ISO = new Set(("USD EUR JPY GBP AUD NZD CAD CHF CNY CNH HKD SGD SEK NOK DKK MXN ZAR TRY INR KRW BRL RUB PLN HUF CZK " +
                     "ILS THB TWD IDR MYR PHP SAR AED").split(" "));

const FX_PAIR = /^([A-Z]{3})([A-Z]{3})=X$/, FX_USD = /^([A-Z]{3})=X$/;
const COIN = /^([A-Z0-9]{2,10})-USD$/, COIN_ID = /\d{3,}$/;          // Yahoo's numbered coins: UNI7083-USD
const CLASS = /^([A-Z]{1,5})-([A-Z])$/, PLAIN = /^[A-Z0-9]{1,6}$/;
const BARE_CLASS = /^[A-E]$/;                                        // the class letters read back without a prefix
const FOREIGN = /^([A-Z0-9][A-Z0-9-]*)\.([A-Z]{1,2})$/;
const CONT = /^([A-Z0-9]{1,5})1!$/;

/** `sym` (Yahoo's spelling) as TradingView spells it: {symbol, known}. `known` false: no rule knows it, and
    `symbol` is Yahoo's spelling, unchanged. A spelling that is already TradingView's (it has ":" or "!") stays. */
export function toTradingView(sym){
  const s = up(sym);
  if(!s) return { symbol: s, known: false };
  if(/[:!]/.test(s)) return { symbol: s, known: true };
  if(TV_NAMES[s]) return { symbol: TV_NAMES[s], known: true };
  let m;
  if((m = FX_PAIR.exec(s))) return { symbol: `FX_IDC:${m[1]}${m[2]}`, known: true };
  if((m = FX_USD.exec(s))) return { symbol: `FX_IDC:USD${m[1]}`, known: true };
  if((m = COIN.exec(s)) && !COIN_ID.test(m[1])) return { symbol: `CRYPTO:${m[1]}USD`, known: true };
  if((m = CLASS.exec(s))) return { symbol: `${BARE_CLASS.test(m[2]) ? "" : "NYSE:"}${m[1]}.${m[2]}`, known: true };
  if((m = FOREIGN.exec(s)) && TV_SUFFIX[m[2]]){
    const ex = TV_SUFFIX[m[2]];
    let base = m[1].replace(/-/g, CLASS_SEP[ex] || ".");
    if(ex === "HKEX") base = base.replace(/^0+(?=\d)/, "");          // 0700.HK -> HKEX:700
    if(ex === "LSE" && base.length <= 2) base += ".";                // BP.L -> LSE:BP. (TradingView's spelling)
    return { symbol: `${ex}:${base}`, known: true };
  }
  if(PLAIN.test(s)) return { symbol: s, known: true };               // a US stock or ETF: TradingView's spelling too
  return { symbol: s, known: false };
}
/** TradingView's spelling of `sym` (Yahoo's when no rule knows it). */
export const tvSymbol = sym => toTradingView(sym).symbol;

const fxYahoo = pair => pair.startsWith("USD") ? `${pair.slice(3)}=X` : `${pair}=X`;   // USDJPY -> JPY=X (Yahoo's form)
const classYahoo = t => t.replace(/^([A-Z]{1,5})\.([A-Z])$/, "$1-$2");

/** A pasted piece in TradingView's spelling -> Yahoo's symbol; anything else (Yahoo's own spellings included) is
    returned unchanged, upper case. */
export function fromTradingView(text){
  const s = up(text);
  if(!s) return s;
  let m;
  const colon = s.indexOf(":");
  if(colon >= 0){
    if(FROM_FULL.has(s)) return FROM_FULL.get(s);
    const ex = s.slice(0, colon), name = s.slice(colon + 1);
    if(!ex || !name || name.includes(":")) return s;
    if((m = CONT.exec(name))) return `${m[1]}=F`;                     // any exchange's continuous future
    if(FX_EXCH.has(ex) && /^[A-Z]{6}$/.test(name)) return fxYahoo(name);
    if(CRYPTO_EXCH.has(ex) && (m = /^([A-Z0-9]{2,10})USD$/.exec(name))) return `${m[1]}-USD`;
    const sfx = SUFFIX_OF.get(ex);
    // the table's index names that read bare, on TradingView's other sources (TVC:VIX, TVC:DJI, CBOE:SPX); a
    // foreign exchange's name is that exchange's listing (below)
    if(!sfx && FROM_BARE.has(name)) return FROM_BARE.get(name);
    if(US_EXCH.has(ex)){
      if(/^[A-Z]{1,5}\.[A-Z]$/.test(name)) return classYahoo(name);
      return PLAIN.test(name) ? name : s;
    }
    if(sfx && /^[A-Z0-9][A-Z0-9._]*$/.test(name)){
      let base = (ex === "LSE" ? name.replace(/\.$/, "") : name).replace(/[._]/g, "-");   // LSE:BP. -> BP.L
      if(ex === "HKEX" && /^\d{1,3}$/.test(base)) base = base.padStart(4, "0");   // HKEX:700 -> 0700.HK
      return `${base}.${sfx}`;
    }
    return s;
  }
  if(FROM_BARE.has(s)) return FROM_BARE.get(s);
  if((m = CONT.exec(s))) return `${m[1]}=F`;
  if((m = /^([A-Z]{3})([A-Z]{3})$/.exec(s)) && ISO.has(m[1]) && ISO.has(m[2])) return fxYahoo(s);
  if((m = /^([A-Z][A-Z0-9]{2,9})USD$/.exec(s))) return `${m[1]}-USD`;  // a coin (no US ticker has 6 characters)
  if(/^[A-Z]{1,5}\.[A-E]$/.test(s)) return classYahoo(s);              // BRK.B; never Yahoo's .F .L .T .V suffixes
  return s;
}
/** Whether `text` is a TradingView spelling this module reads back (it maps to something else). */
export const isTradingViewSpelling = text => { const s = up(text); return !!s && fromTradingView(s) !== s; };
