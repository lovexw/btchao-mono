/* ---------------- item 47: the settings that have no home of their own (pure, no DOM) ----------------
   The Settings dialog (js/settings.js) shows every setting; most of them already belong to a
   feature (theme and up/down colours: item 42, row density and change style: item 44, display
   time zone: item 43, extended hours: item 19, total return: item 17). The ones listed here exist
   only as settings, so their names, defaults, allowed values and the small rules around them live
   in this module:
     watermark      "off" | "symbol" | "symbol-interval"   the symbol (and interval) drawn faintly
                    behind the main pane's bars (lightweight-charts' own watermark, so the chart
                    image has it too); item 38: on by default
     grid           "both" | "horz" | "vert" | "none"     which grid lines the charts draw
     candleWicks    true | false                           candle wicks drawn
     candleBorders  true | false                           candle borders drawn (always drawn while
                    the up body is hollow, i.e. the monochrome scheme: see candleLook)
     thousands      true | false                           prices group their digits (65,178.32);
                    the price axis is the library's and never groups
     openWith       "last" | "default"                     what a new start opens: the last chart,
                    or the last symbol at defaultInterval / defaultRange
     defaultInterval, defaultRange                         that interval and range (item 10's keys)
     rightOffset    0..50                                  empty bars right of the last bar
     crosshair      "normal" | "magnet"                    magnet: the crosshair snaps to the close
     scaleTop, scaleBottom  0..40 (%)                      the main price scale's margins
     polling        "auto" | "fast" | "slow" | "manual"    item 49's cadence as is, twice as often,
                    a third as often, or no polling (market.js pollPeriod; feed.js)
     benchmark      a symbol (default "SPY")               item 14: what the Performance tab compares
                    with (item 10's key; upper case, the server's symbol rule)
     riskFree       "irx" | "fixed" | "zero"               item 14: the Sharpe / Sortino risk-free rate:
                    the 13-week T-bill (^IRX last ÷ 100, 4% while it cannot be read), 4%, or 0
     riskWindow     "1y" | "3y" | "5y"                     item 14: the Performance tab's risk window
     finPeriod      "quarterly" | "annual"                 item 15: the Financials tab's bars
     newsScope      "symbol" | "watchlist"                 item 21: the News tab's headlines: the chart
                    symbol's, or the first 15 watchlist symbols' merged
     newsThumbs     true | false                           item 21: each headline's small picture,
                    loaded from Yahoo's image host (s.yimg.com); off by default (no third-party
                    image is loaded until it is turned on)
     stripOn        true | false                           item 22: the market strip under the top bar
     stripSymbols   [symbol, ...]                          item 22: its symbols, in order (upper case,
                    the server's rule, at most 20; markets-model.js normStripSymbols); an array, so
                    changedPrefs compares it by its items
     moversList     "day_gainers" | "day_losers" | "most_actives" | "trending"   item 22: the
                    Markets tab's list
     privacy        true | false                           item 28 (item 10's key): the eye: no
                    personal data on the chart (average-cost line, trade arrows, the legend's P/L)
                    and so none in a chart image
     pfOnChart      true | false                           item 28: a held symbol's average cost,
                    trades and P/L on the chart
     pfAlloc        "position" | "type" | "sector"         item 28: the allocation donut's grouping
     pfSort         "<column>:<asc|desc>"                  item 28: the positions' order
     pfAccount      "all" | an account id                  item 28: the Portfolio tab's account filter
     sound          true | false                           item 30 (item 10's key): an alert's short beep
     alertVolume    0..100 (%)                             item 30: the beep's loudness
     alertNotify    true | false                           item 30: a desktop notification per alert
                    (when the browser allows them: Settings > Alerts asks, from a click)
     alertFlash     true | false                           item 30: the tab's title flashes while the
                    window is not looked at
     alertTelegram  true | false                           item 52: also send each firing to the Telegram
                    chat of Settings > Keys & connections (off by default; the background checker reads it too)
     calScope       "all" | "held"                         item 33: the Calendar tab's symbols: every
                    watchlist's and the holdings', or the holdings' only
     calEarnings, calDividends   true | false              item 33: which events it lists
     notesScope     "symbol" | "journal"                   item 34: the Notes tab's view: the chart
                    symbol's thesis and journal, or every symbol's journal with its search
     sizeFrom       "all" | "typed" | an account id        item 35: the position calculator's account
                    size: the portfolio's value (all accounts, or one), or the amount typed
     sizeAccount    a number | null                        item 35: the amount typed last (null: none)
     sizeRiskMode   "pct" | "usd"                          item 35: the risk per trade is a percentage of
                    the account or an amount
     sizeRiskPct, sizeRiskUsd   numbers (the amount may be null: none typed yet)   item 35: the two
     sizeAtrMult    0 < n <= 20                            item 35: the stop's distance in ATRs
     candleBasis    "open" | "prev"                        item 38: candles and bars are up by their own
                    open, or by the previous close (chart-types.js)
     candleVolume   true | false                           item 38: candle bodies fade with low volume
     countdown      true | false                           item 38: the time to the bar's close under the
                    last price
     linePrev, lineDay, linePre, lineYear, lineBidAsk   true | false   item 38: the optional price lines
                    (price-lines.js LINE_SETS)
     letterKeys     true | false                           item 40: single-letter shortcuts (L, F, T) wait a
                    moment for the next letter; off: every letter starts the symbol search at once
     macroRange     "1y" | "5y" | "10y" | "max"            item 25: how far back the Macro tab's charts go
     optMove        true | false                           item 24: the options' implied move as a band on
                    the chart (the Details tab's Options section has the switch)
     cryptoStream   true | false                           item 26: a crypto pair Coinbase lists moves with each
                    trade from Coinbase's public WebSocket feed (js/stream.js); off: polled from Yahoo
     drawMagnet     true | false                           item 37: a drawing's points snap to the open, high, low or
                    close of the bar under the pointer (Ctrl inverts it for a press; js/drawings.js)
     drawStay       true | false                           item 37: a drawing tool stays armed after each drawing
   They are saved as keys of the schema-2 `settings` section (one merge unit each, item 10),
   read with normPrefs (unknown or broken values fall back to the default) and held in
   state.prefs. */
import { INTERVALS, IV_DEFAULT_RANGE, RANGES } from "./state.js";
import { canShow } from "./history-model.js";          // item 18
import { STRIP_DEFAULT, normStripSymbols, normMoversList, sameList } from "./markets-model.js";
import { RISK_MODES, ATR_MULT_MAX, posNum } from "./risk-model.js";
import { CANDLE_BASES } from "./chart-types.js";      // item 38
import { LINE_PREFS } from "./price-lines.js";

export const PREF_DEFAULTS = Object.freeze({
  watermark: "symbol-interval", grid: "both", candleWicks: true, candleBorders: true, thousands: true,
  openWith: "last", defaultInterval: "1d", defaultRange: "1y",
  rightOffset: 4, crosshair: "normal", scaleTop: 20, scaleBottom: 10,
  polling: "auto",
  benchmark: "SPY", riskFree: "irx", riskWindow: "1y",      // item 14
  finPeriod: "quarterly",                                    // item 15
  newsScope: "symbol", newsThumbs: false,                    // item 21
  stripOn: true, stripSymbols: STRIP_DEFAULT, moversList: "day_gainers",   // item 22
  privacy: false, pfOnChart: true, pfAlloc: "position", pfSort: "value:desc", pfAccount: "all",   // item 28
  sound: true, alertVolume: 60, alertNotify: true, alertFlash: true,                              // item 30
  alertTelegram: false,                                                                           // item 52
  calScope: "all", calEarnings: true, calDividends: true,                                         // item 33
  notesScope: "symbol",                                                                           // item 34
  sizeFrom: "all", sizeAccount: null, sizeRiskMode: "pct", sizeRiskPct: 1, sizeRiskUsd: null, sizeAtrMult: 2,   // item 35
  candleBasis: "open", candleVolume: false, countdown: true,                                       // item 38
  linePrev: false, lineDay: false, linePre: false, lineYear: false, lineBidAsk: false,
  letterKeys: true,                                                                                // item 40
  optMove: false,                                                                                  // item 24
  macroRange: "5y",                                                                                // item 25
  cryptoStream: true,                                                                              // item 26
  drawMagnet: false, drawStay: false,                                                              // item 37
});
export const PREF_KEYS = Object.keys(PREF_DEFAULTS);
/** Item 14: a benchmark symbol (the server's /api symbol rule, = userdata.js SYMBOL_RE; a test
    checks they agree). */
export const BENCH_RE = /^[A-Za-z0-9^.=&\-]{1,20}$/;
export const normBenchmark = v => typeof v === "string" && BENCH_RE.test(v.trim()) ? v.trim().toUpperCase() : PREF_DEFAULTS.benchmark;
export const RISK_FREE = [
  { id: "irx", label: "13-week T-bill", hint: "^IRX's last price ÷ 100 (4% while it cannot be read)" },
  { id: "fixed", label: "Fixed 4%" },
  { id: "zero", label: "None (0%)" },
];
export const RISK_WINDOW_IDS = ["1y", "3y", "5y"];
/** Item 15: the Financials tab's bars (= financials-model.js FIN_PERIOD_IDS; a test checks). */
export const FIN_PERIOD_CHOICES = ["quarterly", "annual"];
/** Item 28: the Portfolio tab's allocation views (= portfolio-model.js ALLOC_VIEWS ids; a test
    checks) and its positions' sort ("<column>:<asc|desc>", portfolio-model.js parseSort). */
export const PF_ALLOC = ["position", "type", "sector"];
export const PF_SORT_RE = /^(sym|shares|avgCost|last|value|dayPL|totalPL|totalPct|weight):(asc|desc)$/;
/** Item 21: the News tab's two views (its Symbol / Watchlist buttons). */
export const NEWS_SCOPES = ["symbol", "watchlist"];
/** Item 33: the Calendar tab's symbols (= calendar-model.js CAL_SCOPES ids; a test checks). */
export const CAL_SCOPE_IDS = ["all", "held"];
/** Item 34: the Notes tab's two views (its Symbol / Journal buttons). */
export const NOTES_SCOPES = ["symbol", "journal"];

/** Item 25: the Macro tab's ranges (= macro-model.js MACRO_RANGES ids; a test checks). */
export const MACRO_RANGE_IDS = ["1y", "5y", "10y", "max"];

/* the choices the dialog lists ({id, label, hint?}) */
export const WATERMARKS = [
  { id: "off", label: "Off" },
  { id: "symbol", label: "Symbol" },
  { id: "symbol-interval", label: "Symbol and interval" },
];
export const GRIDS = [
  { id: "both", label: "Both" },
  { id: "horz", label: "Horizontal" },
  { id: "vert", label: "Vertical" },
  { id: "none", label: "None" },
];
export const CROSSHAIRS = [
  { id: "normal", label: "Normal", hint: "Follows the pointer" },
  { id: "magnet", label: "Magnet", hint: "Snaps to the bar's close" },
];
export const OPEN_WITH = [
  { id: "last", label: "The last chart", hint: "Symbol, interval and range as you left them" },
  { id: "default", label: "The default interval", hint: "The last symbol, at the interval and range below" },
];
export const POLL_MODES = [
  { id: "auto", label: "Auto", hint: "Follows each market's session: every 10 s on an intraday chart in session, nothing while a market is closed" },
  { id: "fast", label: "Fast", hint: "Twice as often while markets trade (not under 5 s)" },
  { id: "slow", label: "Slow", hint: "A third as often (at most every 5 min)" },
  { id: "manual", label: "Manual", hint: "No polling: data is fetched when you open a chart, come back to the window or click the feed pill" },
];
export const RANGE_LABELS = { "1d": "1 day", "5d": "5 days", "1mo": "1 month", "3mo": "3 months", "6mo": "6 months",
                              ytd: "Year to date", "1y": "1 year", "2y": "2 years", "3y": "3 years", "5y": "5 years", "10y": "10 years",
                              max: "All the history" };
/** The ranges each interval can open with: item 18, the range buttons whose window it can show (history-model.js
    canShow: Yahoo's history limits for the interval, and at least MIN_BARS of its bars; YTD as of mid-year, so the
    list does not change with the calendar). */
let byInterval = null;          // (made at first use: no call into another module while modules load)
const rangesByInterval = () => byInterval || (byInterval = Object.fromEntries(INTERVALS.map(([, iv]) => [iv, RANGES.map(r => r[1]).filter(r => canShow(iv, r, "2026-07-01"))])));
const IV_IDS = () => INTERVALS.map(x => x[1]);

const pick = (v, list, d) => list.some(x => x.id === v) ? v : d;
const bool = (v, d) => typeof v === "boolean" ? v : d;
/** An integer within [min, max] from a number or numeric text; `d` for anything else. */
export function clampInt(v, min, max, d){
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  if(!Number.isFinite(n)) return d;
  return Math.min(max, Math.max(min, Math.round(n)));
}
export const LIMITS = { rightOffset: [0, 50], scaleTop: [0, 40], scaleBottom: [0, 40], alertVolume: [0, 100] };

/** The interval choices for the default interval ({id, label}). */
export const intervalChoices = () => INTERVALS.map(([label, id]) => ({ id, label }));
/** The range choices for an interval ({id, label}), in order. */
export function rangesFor(interval){
  const by = rangesByInterval();
  return (by[interval] || by["1d"]).map(id => ({ id, label: RANGE_LABELS[id] || id }));
}
/** `range` when `interval` can open with it, else the interval's own default range. */
export function rangeFor(interval, range){
  const ok = rangesFor(interval).some(r => r.id === range);
  return ok ? range : (IV_DEFAULT_RANGE[interval] || "1y");
}

/** The preferences from a schema-2 `settings` object (missing or invalid values: the defaults). */
export function normPrefs(s){
  const src = s && typeof s === "object" ? s : {};
  const D = PREF_DEFAULTS;
  const defaultInterval = IV_IDS().includes(src.defaultInterval) ? src.defaultInterval : D.defaultInterval;
  return {
    watermark: pick(src.watermark, WATERMARKS, D.watermark),
    grid: pick(src.grid, GRIDS, D.grid),
    candleWicks: bool(src.candleWicks, D.candleWicks),
    candleBorders: bool(src.candleBorders, D.candleBorders),
    thousands: bool(src.thousands, D.thousands),
    openWith: pick(src.openWith, OPEN_WITH, D.openWith),
    defaultInterval,
    defaultRange: rangeFor(defaultInterval, src.defaultRange),
    rightOffset: clampInt(src.rightOffset, ...LIMITS.rightOffset, D.rightOffset),
    crosshair: pick(src.crosshair, CROSSHAIRS, D.crosshair),
    scaleTop: clampInt(src.scaleTop, ...LIMITS.scaleTop, D.scaleTop),
    scaleBottom: clampInt(src.scaleBottom, ...LIMITS.scaleBottom, D.scaleBottom),
    polling: pick(src.polling, POLL_MODES, D.polling),
    benchmark: normBenchmark(src.benchmark),
    riskFree: pick(src.riskFree, RISK_FREE, D.riskFree),
    riskWindow: RISK_WINDOW_IDS.includes(src.riskWindow) ? src.riskWindow : D.riskWindow,
    finPeriod: FIN_PERIOD_CHOICES.includes(src.finPeriod) ? src.finPeriod : D.finPeriod,
    newsScope: NEWS_SCOPES.includes(src.newsScope) ? src.newsScope : D.newsScope,
    newsThumbs: bool(src.newsThumbs, D.newsThumbs),
    stripOn: bool(src.stripOn, D.stripOn),
    stripSymbols: normStripSymbols(src.stripSymbols),
    moversList: normMoversList(src.moversList),
    privacy: bool(src.privacy, D.privacy),                                             // item 28
    pfOnChart: bool(src.pfOnChart, D.pfOnChart),
    pfAlloc: PF_ALLOC.includes(src.pfAlloc) ? src.pfAlloc : D.pfAlloc,
    pfSort: typeof src.pfSort === "string" && PF_SORT_RE.test(src.pfSort) ? src.pfSort : D.pfSort,
    pfAccount: typeof src.pfAccount === "string" && /^[\w-]{1,40}$/.test(src.pfAccount) ? src.pfAccount : D.pfAccount,
    sound: bool(src.sound, D.sound),                                                   // item 30 (item 10's key)
    alertVolume: clampInt(src.alertVolume, ...LIMITS.alertVolume, D.alertVolume),
    alertNotify: bool(src.alertNotify, D.alertNotify),
    alertFlash: bool(src.alertFlash, D.alertFlash),
    alertTelegram: bool(src.alertTelegram, D.alertTelegram),                           // item 52
    calScope: CAL_SCOPE_IDS.includes(src.calScope) ? src.calScope : D.calScope,        // item 33
    calEarnings: bool(src.calEarnings, D.calEarnings),
    calDividends: bool(src.calDividends, D.calDividends),
    notesScope: NOTES_SCOPES.includes(src.notesScope) ? src.notesScope : D.notesScope,   // item 34
    sizeFrom: typeof src.sizeFrom === "string" && /^[\w-]{1,40}$/.test(src.sizeFrom) ? src.sizeFrom : D.sizeFrom,   // item 35
    sizeAccount: posNum(src.sizeAccount, D.sizeAccount),
    sizeRiskMode: RISK_MODES.includes(src.sizeRiskMode) ? src.sizeRiskMode : D.sizeRiskMode,
    sizeRiskPct: posNum(src.sizeRiskPct, D.sizeRiskPct, 100),
    sizeRiskUsd: posNum(src.sizeRiskUsd, D.sizeRiskUsd),
    sizeAtrMult: posNum(src.sizeAtrMult, D.sizeAtrMult, ATR_MULT_MAX),
    candleBasis: pick(src.candleBasis, CANDLE_BASES, D.candleBasis),                    // item 38
    candleVolume: bool(src.candleVolume, D.candleVolume),
    countdown: bool(src.countdown, D.countdown),
    ...Object.fromEntries(LINE_PREFS.map(k => [k, bool(src[k], D[k])])),
    letterKeys: bool(src.letterKeys, D.letterKeys),                                      // item 40
    optMove: bool(src.optMove, D.optMove),                                               // item 24
    macroRange: MACRO_RANGE_IDS.includes(src.macroRange) ? src.macroRange : D.macroRange,   // item 25
    cryptoStream: bool(src.cryptoStream, D.cryptoStream),                                // item 26
    drawMagnet: bool(src.drawMagnet, D.drawMagnet),                                      // item 37
    drawStay: bool(src.drawStay, D.drawStay),
  };
}
/** `prefs` with key `k` set to `v`, normalised (a new default interval brings a range it can open with). */
export function withPref(prefs, k, v){
  return normPrefs({ ...normPrefs(prefs), [k]: v });
}
/** Names of the preferences that differ between two (normalised) preference objects. */
export function changedPrefs(a, b){
  const x = normPrefs(a), y = normPrefs(b);
  // item 22: stripSymbols is a list (a new array each time): equal when its items are
  return PREF_KEYS.filter(k => Array.isArray(x[k]) ? !sameList(x[k], y[k]) : x[k] !== y[k]);
}

/** The interval and range a new start opens with, or null to keep the saved view (openWith "last"). */
export function startView(prefs){
  const p = normPrefs(prefs);
  return p.openWith === "default" ? { interval: p.defaultInterval, range: p.defaultRange } : null;
}

/* ---- the chart's look (js/chart.js applies it) ---- */
/** The preferences the chart view draws with. */
export function normLook(prefs){
  const p = normPrefs(prefs);
  return { watermark: p.watermark, grid: p.grid, candleWicks: p.candleWicks, candleBorders: p.candleBorders,
           rightOffset: p.rightOffset, crosshair: p.crosshair, scaleTop: p.scaleTop, scaleBottom: p.scaleBottom,
           candleBasis: p.candleBasis, candleVolume: p.candleVolume };                     // item 38
}
/** Which grid lines a grid choice draws. */
export function gridLines(mode){
  return { vert: mode === "both" || mode === "vert", horz: mode === "both" || mode === "horz" };
}
/** The watermark text for a mode ("" = none): "AAPL" or "AAPL · 5m". */
export function watermarkText(mode, symbol, intervalLabel){
  if(mode === "off" || !symbol) return "";
  return mode === "symbol-interval" && intervalLabel ? `${symbol} · ${intervalLabel}` : String(symbol);
}
/** The main price scale's margins as the library takes them (fractions of the pane height). The
    two together keep at least 20% of the pane for the bars. */
export function scaleMargins(look){
  let top = clampInt(look?.scaleTop, ...LIMITS.scaleTop, PREF_DEFAULTS.scaleTop) / 100;
  let bottom = clampInt(look?.scaleBottom, ...LIMITS.scaleBottom, PREF_DEFAULTS.scaleBottom) / 100;
  return { top, bottom };
}
/** The candle series' wick and border options. A hollow up body (the monochrome scheme: its body
    colour is not the up colour) is only its border, so the border is drawn then whatever the
    choice; with filled bodies a border in the body's own colour adds nothing but crispness.
    Item 38: bodies faded by volume keep it too (a faint one is only its border). */
export function candleLook(look, t){
  const hollow = look?.candleVolume === true || (!!t && (t.candleUpBody !== t.up || t.candleDownBody !== t.down));
  return { wickVisible: look?.candleWicks !== false, borderVisible: look?.candleBorders !== false || hollow };
}
