/* ---------------- item 36: the indicator library's model (pure: no DOM, no chart) ----------------
   An indicator on a chart is an INSTANCE in its model's list (`model.indicators`, the schema-2 document's
   `indicators` entries of a computed kind): {id, kind, params, tone, colors, width, style, tf, hidden}.
   - id      "sma20" ... "macd" for the ones a document had before item 36 (its old toggles, kept so their saved
             pane heights, folds and legend eyes stay theirs), "i1", "i2" ... for every one added since. The id
             keys the series, the sub-pane (`data-pane`), the legend row and the pane label, view.paneHeights /
             paneFolded and model.indHidden.
   - kind    a key of the registry below (sma, ema, bb, vwap, rsi, macd; item 36 part 2 adds more with registerKind).
   - params  the kind's parameters, each clamped to its min / max (normParams); missing ones take the default.
   - tone    the theme token its first colour slot is drawn in (theme.js IND_TOKENS key: "sma20" = --ind-sma20 ...),
             chosen when it is added (pickTone: the first of the kind's tones no other instance uses), so a colour
             never moves when another indicator comes or goes.
   - colors  {slot: "#rrggbb"}: the colours the user picked (only those; a slot without one is its theme token:
             the deferred piece "indicator colours"). Width (1-4 px, null = the kind's) and style ("solid" | "dashed" |
             "dotted", null = solid) apply to its lines (a plot with a style of its own, Bollinger's dashed basis,
             keeps it).
   - tf      null (every interval) or the interval groups it is shown on (TF_GROUPS ids: min, hour, day, week, month).
   - hidden  its legend eye (item 43): on the chart and in the legend, not drawn.
   The fixed toggles (volume, the event markers, relative strength, the levels: TOGGLE_IDS) are not instances: they
   stay booleans in `model.ind`, as before.
   A KIND says how to compute and draw it: `calc` names the indicators.js tracker (track / updateLast: a live tick
   recomputes the last bar only), `place` "overlay" (lines on the main price scale) or "pane" (a sub-pane of its own,
   one per instance), `plots` the series ({part: the tracker's output key, "" for a single line; slot: its colour slot;
   type "line" | "hist"; style; dec: the decimals a pane shows; last: the value's label on the pane's axis}),
   `slots` the colour choices the settings dialog offers, `guides` (pane levels), `margins` (the pane's scale), `needs`
   (the bar fields: "close", "hlc", "hlcv"; a FRED series has closes only: fredWhy), `intradayOnly` (VWAP).
   Templates: a named set of instances plus the volume toggle (BUILT_IN_TEMPLATES: Trend, Momentum, Clean; the user's
   own in settings.indTemplates). Favourites: kind ids pinned at the top of the Indicators dialog (settings.indFavs). */

/** The Indicators dialog's groups, in order. */
export const GROUPS = Object.freeze([["trend", "Trend"], ["momentum", "Momentum"], ["volatility", "Volatility"], ["volume", "Volume"]]);
/** "Show on" in the settings dialog: interval groups (an instance with tf = a subset is drawn only on those). */
export const TF_GROUPS = Object.freeze([["min", "Minutes"], ["hour", "Hours"], ["day", "Days"], ["week", "Weeks"], ["month", "Months"]]);
const TF_IDS = TF_GROUPS.map(g => g[0]);
/** The interval group of a Yahoo interval ("5m" -> "min", "60m" -> "hour", "1d" -> "day" ...). */
export function tfOf(interval){
  const s = String(interval || "");
  if(s === "1wk") return "week";
  if(s === "1mo" || s === "3mo") return "month";
  if(/^\d+d$/.test(s)) return "day";
  if(s === "60m" || s === "90m" || /^\d+h$/.test(s)) return "hour";
  return "min";
}
/** Line styles the settings dialog offers (chart.js maps them to the library's LineStyle). */
export const STYLES = Object.freeze([["solid", "Solid"], ["dashed", "Dashed"], ["dotted", "Dotted"]]);
export const WIDTHS = Object.freeze([1, 2, 3, 4]);
/** The colour picker's 12 swatches (TradingView's line colours; a custom colour as well). */
export const SWATCHES = Object.freeze(["#2962ff", "#00bcd4", "#089981", "#4caf50", "#cddc39", "#ffeb3b",
                                       "#ff9800", "#f23645", "#e91e63", "#9c27b0", "#673ab7", "#787b86"]);
/** The fixed toggles of model.ind (not instances). */
export const TOGGLE_IDS = Object.freeze(["vol", "events", "earnings", "news", "rs", "levels", "targets"]);
/** Theme tokens an instance can be drawn in (theme.js IND_TOKENS keys; css/tokens.css --ind-<key>, with a text twin).
    Item 36 part 2: "up" / "down" are the theme's up and down colours (they follow the up/down scheme: Supertrend's two
    trends, Ichimoku's cloud, resistance and support). */
export const TONES = Object.freeze(["sma20", "sma50", "sma200", "ema9", "ema21", "bb", "vwap", "rsi", "macd", "macdSignal", "up", "down"]);

const KINDS = new Map();
const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);
const HEX = /^#[0-9a-f]{6}$/i;

/** Add kind `id` to the library (item 36 part 2: each new formula is one call, plus its tracker in indicators.js).
    def: {name, short, group, place, calc, params: [{key, label, def, min, max, step} | {key, label, type: "select",
    options: [[value, label, short?]], def, missing?} | {key, label, type: "anchor", def: null}], plots, slots, tones,
    width, guides?, margins?, needs?, intradayOnly?, keywords?, desc?, band? (the legend shows lower – upper)}.
    Item 36 part 2 adds:
    - place "canvas": drawn on the chart's overlay canvas by a module of its own (the volume profile: js/volume-profile.js),
      not by chart.js; no calc, no plots;
    - a plot's `type` "prim" (drawn by chart.js' overlay primitive, not a series: Ichimoku's spans and lagging span),
      `dots` (markers only: Parabolic SAR), `step` (a step line: levels that hold for a period), `label` (written before
      its value in the legend: "R1"), `legend: false` / true (left out of / put into the legend's values), `fmt` "price"
      (the symbol's decimals) | "vol" (1.2M) instead of `dec`, `paint: "volume"` (a histogram coloured by the bar's
      direction and its relative volume), `scale: false` (fix round 1: an overlay line left out of the price scale's
      auto-fit: pivots' R2, R3, S2, S3, which would squash the candles into a band);
    - `fills` [{a, b, slot, sign?}] (a band shaded between two parts; `sign`: in slot a's colour where a ≥ b, else b's),
      `shade` {hi, lo} (a pane's band between two levels shaded, and the line beyond them), guides as {price, style};
    - `plotsFor(params)` / `calcFor(params)` / `fillsFor(params)` (what is drawn depends on a parameter: VWAP's bands),
      `calcParams(params, ctx)` (the tracker's parameters for the bars on screen: ctx {interval, intraday, meta,
      project(t), trade (fix round 1: time.js tradeDateRule(meta), how the bars fall into trade dates), ref(per) (final
      audit A6: indicators.js periodLookup of the higher-timeframe bars for period `per`, or null)}), `args(params)` (the parameters as the legend writes them), `tfs` (the interval groups it can be shown
      on at all), `anchored` (its parameter `t` is a bar the user clicks: anchored VWAP);
    - final audit A6: `periodRef` (its tracker reads the prior period's high / low / close from the daily or monthly bars
      the loader asks for: ctx.ref; the previous day's lines and the pivots), a plot's `tag` (the words written at the
      left end of each period's segment of a `step` line: "PDH", "R1"; else its `label`). */
export function registerKind(id, def){
  const canvas = def && def.place === "canvas";
  if(!id || !def || (!def.calc && !canvas) || !["overlay", "pane", "canvas"].includes(def.place) || !Array.isArray(def.plots) || (!def.plots.length && !canvas))
    throw new Error("registerKind: an id, a calc, a place and plots are required (" + id + ")");
  const slots = def.slots && def.slots.length ? def.slots : [{ id: "main", label: "Line" }];
  KINDS.set(id, Object.freeze({ id, keywords: "", desc: "", needs: "close", tones: ["sma20"], width: 1.6, guides: [], params: [], fills: [], ...def, slots }));
}
/** Tests: kind `id` taken out of the library again (one a test registered). */
export function unregisterKindForTests(id){ KINDS.delete(id); }
export const kindOf = id => KINDS.get(id) || null;
export const kindIds = () => [...KINDS.keys()];
export const isKind = id => KINDS.has(id);

registerKind("sma", { name: "Moving average (simple)", short: "SMA", group: "trend", place: "overlay", calc: "sma",
  keywords: "sma ma moving average simple mean trend", desc: "The mean of the last N closes.",
  params: [{ key: "n", label: "Length", def: 20, min: 1, max: 1000, step: 1 }],
  plots: [{ part: "", slot: "main" }], slots: [{ id: "main", label: "Line" }],
  tones: ["sma20", "sma50", "sma200", "ema9", "ema21", "vwap", "macdSignal", "rsi"], width: 1.6 });
registerKind("ema", { name: "Moving average (exponential)", short: "EMA", group: "trend", place: "overlay", calc: "ema",
  keywords: "ema exponential moving average trend", desc: "Weights recent closes more (2 / (N + 1)), started at the first close.",
  params: [{ key: "n", label: "Length", def: 9, min: 1, max: 1000, step: 1 }],
  plots: [{ part: "", slot: "main" }], slots: [{ id: "main", label: "Line" }],
  tones: ["ema9", "ema21", "sma50", "sma200", "sma20", "vwap", "macdSignal", "rsi"], width: 1.6 });
registerKind("bb", { name: "Bollinger Bands", short: "BB", group: "volatility", place: "overlay", calc: "bb", band: true,
  keywords: "bollinger bands bb volatility standard deviation envelope", desc: "A moving average with bands a number of standard deviations above and below.",
  params: [{ key: "n", label: "Length", def: 20, min: 2, max: 1000, step: 1 }, { key: "mult", label: "Standard deviations", def: 2, min: 0.1, max: 10, step: 0.1 }],
  plots: [{ part: "up", slot: "main" }, { part: "mid", slot: "mid", style: "dashed" }, { part: "lo", slot: "main" }],
  slots: [{ id: "main", label: "Bands" }, { id: "mid", label: "Basis", tone: "bb" }], tones: ["bb"], width: 1,
  fills: [{ a: "up", b: "lo", slot: "main" }] });            // item 36 part 2: the shaded band
/* Item 36 part 2: VWAP's ±1 / ±2 σ bands (the volume-weighted standard deviation, TradingView's). A VWAP saved before
   the bands existed has none (`missing`); one added now has both. Without bands it is the one-line tracker it was. */
const VWAP_BANDS = Object.freeze([[0, "None", ""], [1, "±1σ", "1"], [2, "±1σ and ±2σ", "2"]]);
registerKind("vwap", { name: "VWAP (volume-weighted average price)", short: "VWAP", group: "volume", place: "overlay", calc: "vwap",
  keywords: "vwap volume weighted average price session intraday bands standard deviation", desc: "Intraday only: the session's average price weighted by volume, from the regular open, with ±1 and ±2 standard-deviation bands.",
  params: [{ key: "bands", label: "Bands", type: "select", options: VWAP_BANDS, def: 2, missing: 0 },
           { key: "m1", label: "Band 1 (σ)", def: 1, min: 0.1, max: 10, step: 0.1 }, { key: "m2", label: "Band 2 (σ)", def: 2, min: 0.1, max: 10, step: 0.1 }],
  plots: [{ part: "", slot: "main" }], slots: [{ id: "main", label: "VWAP" }, { id: "band", label: "Bands", tone: "bb" }], tones: ["vwap", "ema21", "sma200"], width: 1.6,
  intradayOnly: true, needs: "hlcv",
  calcFor: p => p.bands ? "vwapb" : "vwap",
  // final audit A6: a future's (and FX's) session by its trade date (indicators.js vwapKeyOf: CL=F from 18:00 New York the
  // evening before, not from midnight); equities and crypto keep item 19's key (no rule: the parameters as they are)
  calcParams: (p, ctx) => ctx?.trade ? { ...p, rule: ctx.trade } : p,
  plotsFor: p => !p.bands ? [{ part: "", slot: "main" }] : [{ part: "mid", slot: "main" },
    ...(p.bands >= 2 ? [{ part: "up2", slot: "band", style: "dotted", legend: false }] : []), { part: "up1", slot: "band", legend: false },
    { part: "lo1", slot: "band", legend: false }, ...(p.bands >= 2 ? [{ part: "lo2", slot: "band", style: "dotted", legend: false }] : [])],
  fillsFor: p => p.bands ? [{ a: "up1", b: "lo1", slot: "band" }] : [],
  args: p => p.bands ? `±${p.m1}σ` + (p.bands >= 2 ? ` ±${p.m2}σ` : "") : "" });
registerKind("rsi", { name: "Relative strength index", short: "RSI", group: "momentum", place: "pane", calc: "rsi",
  keywords: "rsi relative strength index momentum oscillator overbought oversold wilder", desc: "Wilder's RSI of the closes, 0-100, with guides at 70, 50 and 30 and the extremes shaded.",
  params: [{ key: "n", label: "Length", def: 14, min: 2, max: 500, step: 1 }],
  plots: [{ part: "", slot: "main", last: true, dec: 2 }], slots: [{ id: "main", label: "RSI" }], tones: ["rsi"], width: 1.6,
  // item 36 part 2: the 50 guide (dotted), the 30-70 band shaded, the line over 70 / under 30 shaded (TradingView's)
  guides: [70, { price: 50, style: "dotted" }, 30], shade: { hi: 70, lo: 30 }, margins: { top: 0.12, bottom: 0.08 } });
registerKind("macd", { name: "MACD", short: "MACD", group: "momentum", place: "pane", calc: "macd",
  keywords: "macd moving average convergence divergence momentum histogram signal", desc: "EMA(fast) − EMA(slow) of the closes, its signal line and the histogram between them.",
  params: [{ key: "f", label: "Fast length", def: 12, min: 1, max: 500, step: 1 }, { key: "s", label: "Slow length", def: 26, min: 1, max: 500, step: 1 },
           { key: "sig", label: "Signal smoothing", def: 9, min: 1, max: 500, step: 1 }],
  plots: [{ part: "hist", type: "hist" }, { part: "line", slot: "main", dec: 3 }, { part: "signal", slot: "signal", dec: 3 }],
  slots: [{ id: "main", label: "MACD" }, { id: "signal", label: "Signal", tone: "macdSignal" }], tones: ["macd"], width: 1.5 });

/* ---------------- item 36 part 2: the rest of the library ---------------- */
const LEN = (def, label = "Length", max = 1000, min = 1) => ({ key: "n", label, def, min, max, step: 1 });
const MA_TONES = ["sma20", "sma50", "sma200", "ema9", "ema21", "vwap", "macdSignal", "rsi"];
const GUIDE = (price, style = "dashed") => ({ price, style });
/** Interval -> minutes of one bar (null: daily or longer). */
const ivMinutes = iv => { const m = /^(\d+)m$/.exec(String(iv || "")); if(m) return +m[1]; const h = /^(\d+)h$/.exec(String(iv || "")); return h ? 60 * h[1] : null; };
/** The square root of the bars in a year on bars of `interval` (rolling volatility's annualisation): days a year 252
    (crypto 365), weeks 52, months 12; an intraday bar the minutes of a trading day over its own (US stocks 390, futures
    and FX 1,380, crypto 1,440). */
export function annualFactor(interval, meta){
  const type = String(meta?.instrumentType || "").toUpperCase(), crypto = type === "CRYPTOCURRENCY", day24 = type === "FUTURE" || type === "CURRENCY";
  const days = crypto ? 365 : 252, iv = String(interval || "1d");
  if(iv === "1wk") return Math.sqrt(52);
  if(iv === "1mo") return Math.sqrt(12);
  if(iv === "3mo") return Math.sqrt(4);
  const m = ivMinutes(iv);
  if(!m) return Math.sqrt(days);
  return Math.sqrt(days * (crypto ? 1440 : day24 ? 1380 : 390) / m);
}
/** Pivot points' "Auto" period (TradingView's): minutes up to 15 -> the prior day, longer intraday bars -> the prior
    week, daily bars -> the prior month, weekly and monthly bars -> the prior year. */
export function autoPivotPeriod(interval){
  const iv = String(interval || ""), m = ivMinutes(iv);
  if(m != null) return m <= 15 ? "day" : "week";
  return iv === "1d" ? "month" : "year";
}
/** Final audit A6: a level kind's tracker parameters `q` with the chart's lookup of the higher-timeframe bars for its
    period (ctx.ref(per): the daily bars on an intraday chart, the monthly bars on W), when it has one (else `q` as it is:
    the chart's own bars). */
function withRef(q, ctx){
  const ref = typeof ctx?.ref === "function" ? ctx.ref(q.per) : null;
  return ref ? { ...q, ref } : q;
}
/** An anchor (exchange-local epoch seconds) as the legend writes it: "2026-03-02", or "2026-03-02 09:30" off midnight. */
export function anchorText(t){
  if(!Number.isFinite(t)) return "";
  const d = new Date(t * 1000), iso = d.toISOString();
  return d.getUTCHours() || d.getUTCMinutes() ? `${iso.slice(0, 10)} ${iso.slice(11, 16)}` : iso.slice(0, 10);
}

registerKind("wma", { name: "Moving average (weighted)", short: "WMA", group: "trend", place: "overlay", calc: "wma",
  keywords: "wma weighted moving average linear trend", desc: "The last N closes weighted N, N − 1 … 1: the latest counts most.",
  params: [LEN(9)], plots: [{ part: "", slot: "main" }], tones: MA_TONES, width: 1.6 });
registerKind("kc", { name: "Keltner Channels", short: "KC", group: "volatility", place: "overlay", calc: "kc", band: true, needs: "hlc",
  keywords: "keltner channels kc envelope atr bands volatility", desc: "An EMA of the closes with bands a multiple of the average true range above and below.",
  params: [LEN(20), { key: "mult", label: "Multiplier", def: 2, min: 0.1, max: 10, step: 0.1 }, { key: "atr", label: "ATR length", def: 10, min: 1, max: 500, step: 1 }],
  plots: [{ part: "up", slot: "main" }, { part: "mid", slot: "mid", style: "dashed" }, { part: "lo", slot: "main" }],
  slots: [{ id: "main", label: "Bands" }, { id: "mid", label: "Basis" }], tones: ["ema9", "sma20", "ema21"], width: 1,
  fills: [{ a: "up", b: "lo", slot: "main" }] });
registerKind("dc", { name: "Donchian Channels", short: "DC", group: "volatility", place: "overlay", calc: "dc", band: true, needs: "hlc",
  keywords: "donchian channels dc breakout highest high lowest low price channel", desc: "The highest high and the lowest low of the last N bars, and the line halfway between.",
  params: [LEN(20)], plots: [{ part: "up", slot: "main" }, { part: "mid", slot: "mid" }, { part: "lo", slot: "main" }],
  slots: [{ id: "main", label: "Bands" }, { id: "mid", label: "Basis", tone: "macdSignal" }], tones: ["sma20", "ema9"], width: 1,
  fills: [{ a: "up", b: "lo", slot: "main" }] });
registerKind("ichimoku", { name: "Ichimoku Cloud", short: "Ichimoku", group: "trend", place: "overlay", calc: "ichimoku", needs: "hlc",
  keywords: "ichimoku cloud kinko hyo tenkan kijun senkou chikou kumo", desc: "Conversion and base lines, the lagging span, and the cloud between leading spans A and B, drawn 26 bars ahead.",
  params: [{ key: "conv", label: "Conversion line length", def: 9, min: 1, max: 500, step: 1 }, { key: "base", label: "Base line length", def: 26, min: 1, max: 500, step: 1 },
           { key: "spanB", label: "Leading span B length", def: 52, min: 1, max: 500, step: 1 }, { key: "disp", label: "Displacement", def: 26, min: 1, max: 500, step: 1 }],
  plots: [{ part: "conv", slot: "conv" }, { part: "base", slot: "base" }, { part: "lag", slot: "lag", type: "prim" },
          { part: "a", slot: "a", type: "prim" }, { part: "b", slot: "b", type: "prim" }],
  slots: [{ id: "conv", label: "Conversion line", tone: "sma20" }, { id: "base", label: "Base line", tone: "down" }, { id: "lag", label: "Lagging span", tone: "up" },
          { id: "a", label: "Leading span A (cloud up)", tone: "up" }, { id: "b", label: "Leading span B (cloud down)", tone: "down" }],
  tones: ["sma20"], width: 1, fills: [{ a: "a", b: "b", slot: "a", sign: true }] });
registerKind("psar", { name: "Parabolic SAR", short: "SAR", group: "trend", place: "overlay", calc: "psar", needs: "hlc",
  keywords: "parabolic sar stop and reverse wilder trailing stop", desc: "Wilder's stop-and-reverse dots: below the price in an uptrend, above it in a downtrend.",
  params: [{ key: "start", label: "Start", def: 0.02, min: 0.001, max: 1, step: 0.001 }, { key: "inc", label: "Increment", def: 0.02, min: 0.001, max: 1, step: 0.001 },
           { key: "max", label: "Maximum", def: 0.2, min: 0.01, max: 1, step: 0.01 }],
  plots: [{ part: "", slot: "main", dots: true }], slots: [{ id: "main", label: "Dots" }], tones: ["ema9", "sma20", "ema21"], width: 1 });
registerKind("supertrend", { name: "Supertrend", short: "ST", group: "trend", place: "overlay", calc: "supertrend", needs: "hlc",
  keywords: "supertrend super trend atr trailing stop", desc: "An ATR band that follows the trend: under the price while it rises, over it while it falls.",
  params: [{ key: "n", label: "ATR length", def: 10, min: 1, max: 500, step: 1 }, { key: "factor", label: "Factor", def: 3, min: 0.1, max: 20, step: 0.1 }],
  plots: [{ part: "up", slot: "up" }, { part: "dn", slot: "dn" }],
  slots: [{ id: "up", label: "Up trend", tone: "up" }, { id: "dn", label: "Down trend", tone: "down" }], tones: ["up"], width: 1.6 });
registerKind("avwap", { name: "Anchored VWAP", short: "AVWAP", group: "volume", place: "overlay", calc: "avwap", needs: "hlcv", anchored: true,
  keywords: "anchored vwap avwap volume weighted average price anchor", desc: "The volume-weighted average price from a bar you click on.",
  params: [{ key: "t", label: "Anchor", type: "anchor", def: null }],
  plots: [{ part: "", slot: "main" }], tones: ["vwap", "ema21", "sma50", "ema9"], width: 1.6,
  calcParams: (p, ctx) => ({ from: p.t == null || !ctx?.project ? null : ctx.project(p.t) }),
  args: p => anchorText(p.t) });
registerKind("pdl", { name: "Previous day high, low and close", short: "PD", group: "trend", place: "overlay", calc: "pdl", needs: "hlc", tfs: ["min", "hour", "day"],
  keywords: "previous day high low close yesterday levels pdh pdl pdc", desc: "Yesterday's high, low and close as lines through today (the regular session's).",
  params: [], plots: [{ part: "h", slot: "h", step: true, label: "H", tag: "PDH" }, { part: "l", slot: "l", step: true, label: "L", tag: "PDL" },
                      { part: "c", slot: "c", step: true, style: "dotted", label: "C", tag: "PDC" }],
  slots: [{ id: "h", label: "High", tone: "up" }, { id: "l", label: "Low", tone: "down" }, { id: "c", label: "Close", tone: "bb" }], tones: ["bb"], width: 1,
  periodRef: true,
  // fix round 1: a future's day is its trade date; final audit A6: its levels from the daily bars once the chart has them
  calcParams: (p, ctx) => withRef({ per: "day", rule: ctx?.trade || null }, ctx) });
registerKind("hl52", { name: "52-week high and low", short: "52W", group: "trend", place: "overlay", calc: "hl52", needs: "hlc", tfs: ["hour", "day", "week", "month"],
  keywords: "52 week high low year range 52w", desc: "The highest high and lowest low of the last 52 weeks at every bar (where a year of bars is loaded).",
  params: [], plots: [{ part: "h", slot: "h", step: true, label: "H", tag: "52W H" }, { part: "l", slot: "l", step: true, label: "L", tag: "52W L" }],
  slots: [{ id: "h", label: "52-week high", tone: "up" }, { id: "l", label: "52-week low", tone: "down" }], tones: ["bb"], width: 1 });
registerKind("pivots", { name: "Pivot points (classic)", short: "Pivots", group: "trend", place: "overlay", calc: "pivots", needs: "hlc",
  keywords: "pivot points classic support resistance floor levels r1 s1", desc: "The pivot and three support and resistance levels from the prior day, week or month's high, low and close.",
  params: [{ key: "per", label: "From the prior", type: "select", def: "auto",
             options: [["auto", "Auto (by interval)", "Auto"], ["day", "Day", "D"], ["week", "Week", "W"], ["month", "Month", "M"], ["year", "Year", "Y"]] }],
  // fix round 1: R2, R3, S2 and S3 are drawn where they fall but take no part in the price scale's auto-fit (yearly levels
  // on W / M stretched AAPL's axis from -236 to 826 around candles of 243-361); P, R1 and S1 keep it, as before
  plots: [{ part: "r3", slot: "r", step: true, label: "R3", scale: false }, { part: "r2", slot: "r", step: true, label: "R2", scale: false }, { part: "r1", slot: "r", step: true, label: "R1" },
          { part: "p", slot: "p", step: true, label: "P" },
          { part: "s1", slot: "s", step: true, label: "S1" }, { part: "s2", slot: "s", step: true, label: "S2", scale: false }, { part: "s3", slot: "s", step: true, label: "S3", scale: false }],
  slots: [{ id: "p", label: "Pivot", tone: "sma50" }, { id: "r", label: "Resistance", tone: "down" }, { id: "s", label: "Support", tone: "up" }], tones: ["sma50"], width: 1,
  periodRef: true,
  calcParams: (p, ctx) => withRef({ per: p.per === "auto" ? autoPivotPeriod(ctx?.interval) : p.per, rule: ctx?.trade || null }, ctx) });

registerKind("stoch", { name: "Stochastic", short: "Stoch", group: "momentum", place: "pane", calc: "stoch", needs: "hlc",
  keywords: "stochastic oscillator stoch %k %d momentum overbought oversold", desc: "Where the close is in the range of the last N bars, 0-100 (%K), and its average (%D).",
  params: [{ key: "k", label: "%K length", def: 14, min: 1, max: 500, step: 1 }, { key: "smooth", label: "%K smoothing", def: 1, min: 1, max: 50, step: 1 },
           { key: "d", label: "%D smoothing", def: 3, min: 1, max: 50, step: 1 }],
  plots: [{ part: "k", slot: "k", dec: 2, last: true }, { part: "d", slot: "d", dec: 2 }],
  slots: [{ id: "k", label: "%K", tone: "sma20" }, { id: "d", label: "%D", tone: "macdSignal" }], tones: ["sma20"], width: 1.5,
  guides: [80, GUIDE(50, "dotted"), 20], shade: { hi: 80, lo: 20 }, margins: { top: 0.1, bottom: 0.08 } });
registerKind("srsi", { name: "Stochastic RSI", short: "Stoch RSI", group: "momentum", place: "pane", calc: "srsi",
  keywords: "stochastic rsi stoch rsi srsi momentum oscillator", desc: "The stochastic of the RSI: where the RSI is in its own range, smoothed (%K) and averaged (%D).",
  params: [{ key: "k", label: "%K smoothing", def: 3, min: 1, max: 50, step: 1 }, { key: "d", label: "%D smoothing", def: 3, min: 1, max: 50, step: 1 },
           { key: "rsi", label: "RSI length", def: 14, min: 2, max: 500, step: 1 }, { key: "stoch", label: "Stochastic length", def: 14, min: 1, max: 500, step: 1 }],
  plots: [{ part: "k", slot: "k", dec: 2, last: true }, { part: "d", slot: "d", dec: 2 }],
  slots: [{ id: "k", label: "%K", tone: "sma20" }, { id: "d", label: "%D", tone: "macdSignal" }], tones: ["sma20"], width: 1.5,
  guides: [80, GUIDE(50, "dotted"), 20], shade: { hi: 80, lo: 20 }, margins: { top: 0.1, bottom: 0.08 } });
registerKind("atr", { name: "Average true range", short: "ATR", group: "volatility", place: "pane", calc: "atr", needs: "hlc",
  keywords: "atr average true range volatility wilder", desc: "Wilder's average of the true range (the bar's range, with a gap from the close before).",
  params: [LEN(14, "Length", 500)], plots: [{ part: "", slot: "main", fmt: "price", last: true }], tones: ["sma200", "rsi"], width: 1.5 });
registerKind("adx", { name: "ADX and directional movement (±DI)", short: "ADX", group: "trend", place: "pane", calc: "adx", needs: "hlc",
  keywords: "adx dmi directional movement index +di -di trend strength wilder", desc: "Wilder's +DI and −DI and the ADX, the strength of the trend whichever way it goes.",
  params: [{ key: "di", label: "DI length", def: 14, min: 1, max: 500, step: 1 }, { key: "adx", label: "ADX smoothing", def: 14, min: 1, max: 500, step: 1 }],
  plots: [{ part: "adx", slot: "adx", dec: 2, last: true }, { part: "plus", slot: "plus", dec: 2 }, { part: "minus", slot: "minus", dec: 2 }],
  slots: [{ id: "adx", label: "ADX", tone: "sma200" }, { id: "plus", label: "+DI", tone: "sma20" }, { id: "minus", label: "−DI", tone: "macdSignal" }],
  tones: ["sma200"], width: 1.5, margins: { top: 0.1, bottom: 0.08 } });
registerKind("obv", { name: "On-balance volume", short: "OBV", group: "volume", place: "pane", calc: "obv", needs: "hlcv",
  keywords: "obv on balance volume accumulation", desc: "The running total of volume, added on an up close and taken away on a down close (from the first bar loaded).",
  params: [], plots: [{ part: "", slot: "main", fmt: "vol", last: true }], tones: ["sma20", "ema9"], width: 1.5 });
registerKind("cci", { name: "Commodity channel index", short: "CCI", group: "momentum", place: "pane", calc: "cci", needs: "hlc",
  keywords: "cci commodity channel index momentum oscillator", desc: "How far the typical price is from its average, in units of its mean deviation (±100 guides).",
  params: [LEN(20, "Length", 500, 2)], plots: [{ part: "", slot: "main", dec: 2, last: true }], tones: ["sma20", "ema9"], width: 1.5,
  guides: [100, GUIDE(0, "dotted"), -100], shade: { hi: 100, lo: -100 }, margins: { top: 0.1, bottom: 0.1 } });
registerKind("wpr", { name: "Williams %R", short: "%R", group: "momentum", place: "pane", calc: "wpr", needs: "hlc",
  keywords: "williams %r percent r wpr momentum oscillator overbought oversold", desc: "Where the close is below the highest high of the last N bars, 0 to −100.",
  params: [LEN(14, "Length", 500)], plots: [{ part: "", slot: "main", dec: 2, last: true }], tones: ["rsi", "sma20"], width: 1.5,
  guides: [-20, GUIDE(-50, "dotted"), -80], shade: { hi: -20, lo: -80 }, margins: { top: 0.1, bottom: 0.08 } });
registerKind("mfi", { name: "Money flow index", short: "MFI", group: "volume", place: "pane", calc: "mfi", needs: "hlcv",
  keywords: "mfi money flow index volume oscillator", desc: "A volume-weighted RSI of the typical price, 0-100, with guides at 80 and 20.",
  params: [LEN(14, "Length", 500)], plots: [{ part: "", slot: "main", dec: 2, last: true }], tones: ["rsi", "sma20"], width: 1.5,
  guides: [80, GUIDE(50, "dotted"), 20], shade: { hi: 80, lo: 20 }, margins: { top: 0.1, bottom: 0.08 } });
registerKind("roc", { name: "Rate of change", short: "ROC", group: "momentum", place: "pane", calc: "roc",
  keywords: "roc rate of change momentum percent", desc: "The percent change of the close over the last N bars.",
  params: [LEN(9, "Length", 500)], plots: [{ part: "", slot: "main", dec: 2, last: true }], tones: ["sma20", "ema9"], width: 1.5, guides: [GUIDE(0, "dotted")] });
registerKind("volma", { name: "Volume with average", short: "Vol", group: "volume", place: "pane", calc: "volma", needs: "hlcv",
  keywords: "volume pane moving average relative volume rvol", desc: "Each bar's volume in its own pane, coloured by its direction, solid where it is a multiple of its average or more, with that average.",
  params: [{ key: "n", label: "Average length", def: 20, min: 1, max: 500, step: 1 }, { key: "hi", label: "High volume (× average)", def: 2, min: 1, max: 10, step: 0.1 }],
  plots: [{ part: "vol", type: "hist", paint: "volume", fmt: "vol", legend: true }, { part: "ma", slot: "main", fmt: "vol", last: true }],
  slots: [{ id: "main", label: "Average" }], tones: ["sma20", "sma50"], width: 1.5, margins: { top: 0.1, bottom: 0 } });
registerKind("hv", { name: "Rolling volatility", short: "Vol %", group: "volatility", place: "pane", calc: "hv",
  keywords: "rolling volatility historical volatility hv standard deviation annualised", desc: "The annualised standard deviation of the last N log returns, in percent.",
  params: [LEN(20, "Length", 500, 2)], plots: [{ part: "", slot: "main", dec: 2, last: true }], tones: ["sma20", "ema9"], width: 1.5,
  calcParams: (p, ctx) => ({ n: p.n, ann: annualFactor(ctx?.interval, ctx?.meta) }) });
registerKind("dd", { name: "Drawdown from peak", short: "DD", group: "volatility", place: "pane", calc: "dd",
  keywords: "drawdown from peak max drawdown underwater", desc: "How far the close is below the highest close so far (since the first bar loaded), in percent.",
  params: [], plots: [{ part: "", slot: "main", dec: 2, last: true }], tones: ["down", "sma200"], width: 1.5, guides: [GUIDE(0, "dotted")], margins: { top: 0.08, bottom: 0.08 } });
registerKind("vp", { name: "Volume profile (visible range)", short: "VP", group: "volume", place: "canvas", calc: null, needs: "hlcv",
  keywords: "volume profile vpvr visible range point of control poc value area", desc: "The volume traded at each price of the bars in view, at the right edge, with its point of control and value area.",
  params: [{ key: "rows", label: "Rows", def: 24, min: 24, max: 48, step: 1 }, { key: "va", label: "Value area (%)", def: 70, min: 50, max: 95, step: 1 },
           { key: "width", label: "Width (% of the chart)", def: 25, min: 10, max: 60, step: 1 }],
  plots: [], slots: [{ id: "main", label: "Volume", tone: "bb" }, { id: "va", label: "Value area", tone: "sma20" }, { id: "poc", label: "Point of control", tone: "sma50" }],
  tones: ["bb"], width: 1, args: p => `${p.rows} ${p.va}%` });

/** The ids the document's toggles had before item 36, as instances (their old kind and parameters, their own token). */
export const LEGACY = Object.freeze({
  sma20: { kind: "sma", params: { n: 20 }, color: "#2962ff" }, sma50: { kind: "sma", params: { n: 50 }, color: "#ff9800" },
  sma200: { kind: "sma", params: { n: 200 }, color: "#e91e63" }, ema9: { kind: "ema", params: { n: 9 }, color: "#00bcd4" },
  ema21: { kind: "ema", params: { n: 21 }, color: "#9c27b0" }, bb: { kind: "bb", params: { n: 20, mult: 2 }, color: "#787b86" },
  vwap: { kind: "vwap", params: { bands: 0 }, color: "#ab47bc" }, rsi: { kind: "rsi", params: { n: 14 }, color: "#7e57c2" },
  macd: { kind: "macd", params: { f: 12, s: 26, sig: 9 }, color: "#2962ff" },
});
export const LEGACY_IDS = Object.freeze(Object.keys(LEGACY));
/** A new document's instances (the old defaults: SMA 20 and SMA 50 on). */
export const DEFAULT_IDS = Object.freeze(["sma20", "sma50"]);
export const legacyInstance = id => LEGACY[id] ? normInstance({ id, kind: LEGACY[id].kind, params: { ...LEGACY[id].params }, tone: id }) : null;
export const defaultInstances = () => DEFAULT_IDS.map(legacyInstance);

/* ---------------- parameters, colours, labels ---------------- */
const roundTo = (v, step) => { if(!step || step >= 1) return Math.round(v); const d = Math.max(0, Math.round(-Math.log10(step))); return Number(v.toFixed(d)); };
/** One parameter value clamped to its spec (a number outside min / max is held there; not a number: the default).
    Item 36 part 2: a choice ("select") is one of its options' values, else the default; an anchor is a whole number of
    seconds or null. */
export function clampParam(spec, v){
  if(spec.type === "select"){ const o = spec.options.find(x => x[0] === v || (v != null && String(x[0]) === String(v))); return o ? o[0] : spec.def; }
  const x = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  if(spec.type === "anchor") return Number.isFinite(x) ? Math.round(x) : null;
  if(!Number.isFinite(x)) return spec.def;
  return roundTo(Math.min(spec.max, Math.max(spec.min, x)), spec.step);
}
/** Item 36 part 2: the parameters a NEW instance of `kind` gets (each spec's `def`; one saved without a parameter reads
    its `missing` value instead, when the spec has one: VWAP's bands). */
export function defaultParams(kind){
  const k = kindOf(kind); if(!k) return {};
  return Object.fromEntries(k.params.map(s => [s.key, s.def]));
}
/** Item 36 fix round 1: what the settings dialog says of the text `raw` typed for parameter `spec`: null when it is a
    value the parameter takes as it is (within min / max, on its step: a whole number for a length), else the error.
    clampParam would round or hold the rest (Length 20.5 drawn as SMA 21), so the field would not say what is drawn. */
export function paramError(spec, raw){
  if(spec.type === "select" || spec.type === "anchor") return null;          // chosen, never typed
  const s = String(raw ?? "").trim(), v = Number(s), whole = !(spec.step < 1);
  const msg = whole ? `Enter a whole number from ${spec.min} to ${spec.max}` : `Enter a number from ${spec.min} to ${spec.max}, in steps of ${spec.step}`;
  if(s === "" || !Number.isFinite(v) || v < spec.min || v > spec.max) return msg;
  return Math.abs(clampParam(spec, v) - v) > 1e-9 ? msg : null;
}
/** Kind `kind`'s parameters from `p` (the old names too: Bollinger's k, MACD's fast / slow / signal). */
export function normParams(kind, p){
  const k = kindOf(kind); if(!k) return {};
  const src = isObj(p) ? { ...p } : {};
  if(kind === "bb" && src.mult === undefined && src.k !== undefined) src.mult = src.k;
  if(kind === "macd"){
    if(src.f === undefined && src.fast !== undefined) src.f = src.fast;
    if(src.s === undefined && src.slow !== undefined) src.s = src.slow;
    if(src.sig === undefined && src.signal !== undefined) src.sig = src.signal;
  }
  const out = {};
  for(const spec of k.params) out[spec.key] = clampParam(spec, src[spec.key] === undefined && "missing" in spec ? spec.missing : src[spec.key]);
  return out;
}
const fmtArg = (s, v) => s.type === "select" ? (s.options.find(o => o[0] === v)?.[2] ?? String(v)) : s.type === "anchor" ? anchorText(v) : String(v);
/** An instance's parameters with every key filled (its own, else the defaults). */
const paramsOf = inst => kindOf(inst?.kind) ? normParams(inst.kind, inst.params) : {};
/** The parameters as the legend writes them after the name ("20", "20 2", "12 26 9"; "" without any; item 36 part 2:
    a kind's own words when it has them, a choice's short label, an anchor's date). */
export function argsText(inst){
  const k = kindOf(inst?.kind); if(!k) return "";
  if(typeof k.args === "function") return k.args(paramsOf(inst));
  return k.params.map(s => fmtArg(s, inst.params?.[s.key] ?? s.def)).filter(x => x !== "").join(" ");
}
/** Item 36 part 2: the plots instance `inst` draws (a kind whose plots depend on a parameter: VWAP with bands). */
export function plotsOf(inst){ const k = kindOf(inst?.kind); if(!k) return []; return typeof k.plotsFor === "function" ? k.plotsFor(paramsOf(inst)) : k.plots; }
/** The indicators.js tracker it is computed by. */
export function calcOf(inst){ const k = kindOf(inst?.kind); if(!k) return null; return typeof k.calcFor === "function" ? k.calcFor(paramsOf(inst)) : k.calc; }
/** The bands it shades ([{a, b, slot, sign?}]). */
export function fillsOf(inst){ const k = kindOf(inst?.kind); if(!k) return []; return typeof k.fillsFor === "function" ? k.fillsFor(paramsOf(inst)) : k.fills || []; }
/** What its series are (a change rebuilds them, not only their data). */
export const plotSig = inst => `${calcOf(inst)}|${plotsOf(inst).map(p => `${p.part}:${p.type || "line"}`).join(",")}`;
/** The tracker's parameters for the bars on screen (`ctx` {interval, intraday, meta, project}: a kind's calcParams). */
export function calcParamsOf(inst, ctx){ const k = kindOf(inst?.kind); if(!k) return {}; const p = paramsOf(inst); return typeof k.calcParams === "function" ? k.calcParams(p, ctx) : p; }
/** The plots whose values the legend shows: the lines, the primitive's lines, and a histogram that asks for it. */
export const legendPlots = inst => plotsOf(inst).filter(p => p.legend !== false && ((p.type || "line") !== "hist" || p.legend === true));
/** Its name in the legend and the dialogs: "SMA 20", "BB 20 2", "VWAP", "RSI 14", "MACD 12 26 9". */
export function instName(inst){
  const k = kindOf(inst?.kind); if(!k) return String(inst?.kind || "Indicator");
  const a = argsText(inst);
  return a ? `${k.short} ${a}` : k.short;
}
/** The colour the user picked for slot `slot` ("#rrggbb"), or null (the theme's token). */
export const pickedColor = (inst, slot) => { const c = inst?.colors?.[slot]; return typeof c === "string" && HEX.test(c) ? c.toLowerCase() : null; };
/** The theme token (IND_TOKENS key) slot `slot` of `inst` is drawn in without a picked colour. */
export function slotTone(inst, slot){
  const k = kindOf(inst?.kind), s = k ? k.slots.find(x => x.id === slot) : null;
  if(s && s.tone) return s.tone;
  return TONES.includes(inst?.tone) ? inst.tone : (k ? k.tones[0] : "sma20");
}
/** The plot's colour from palette.ind (`ind`: tone -> colour): the picked one, else its slot's token. */
export function plotColor(inst, plot, ind){
  if(!plot.slot) return null;
  return pickedColor(inst, plot.slot) || (ind && ind[slotTone(inst, plot.slot)]) || null;
}
/** The plot's line style ("solid" | "dashed" | "dotted"): its own when the kind gives it one, else the instance's. */
export const plotStyle = (inst, plot) => plot.style || (STYLES.some(s => s[0] === inst?.style) ? inst.style : "solid");
/** The plot's line width in px: the instance's (1-4), else the kind's. */
export const plotWidth = inst => WIDTHS.includes(inst?.width) ? inst.width : (kindOf(inst?.kind)?.width ?? 1.6);

/* ---------------- instances ---------------- */
/** A clean instance from anything (null for an unknown kind or a toggle's id). */
export function normInstance(x){
  if(!isObj(x) || !isKind(x.kind)) return null;
  const id = typeof x.id === "string" && /^[A-Za-z][\w-]{0,31}$/.test(x.id) && !TOGGLE_IDS.includes(x.id) && x.id !== "main" ? x.id : null;
  if(!id) return null;
  const k = kindOf(x.kind);
  const out = { id, kind: x.kind, params: normParams(x.kind, x.params), tone: TONES.includes(x.tone) ? x.tone : k.tones[0] };
  const colors = {};
  if(isObj(x.colors)) for(const s of k.slots){ const c = x.colors[s.id]; if(typeof c === "string" && HEX.test(c)) colors[s.id] = c.toLowerCase(); }
  if(Object.keys(colors).length) out.colors = colors;
  if(WIDTHS.includes(x.width)) out.width = x.width;
  if(STYLES.some(s => s[0] === x.style) && x.style !== "solid") out.style = x.style;
  if(Array.isArray(x.tf)){
    const tf = TF_IDS.filter(g => x.tf.includes(g));
    if(tf.length && tf.length < TF_IDS.length) out.tf = tf;
  }
  if(x.hidden === true) out.hidden = true;
  return out;
}
/** A list of clean instances (unknown kinds and repeated ids left out). */
export function normInstances(list){
  const out = [], seen = new Set();
  for(const x of Array.isArray(list) ? list : []){
    const n = normInstance(x);
    if(n && !seen.has(n.id)){ seen.add(n.id); out.push(n); }
  }
  return out;
}
/** Is `inst` drawn on bars of `interval` (its "show on" groups; VWAP: intraday only)? */
export function shownOn(inst, interval, intraday = tfOf(interval) === "min" || tfOf(interval) === "hour"){
  const k = kindOf(inst?.kind); if(!k) return false;
  if(k.intradayOnly && !intraday) return false;
  if(k.tfs && !k.tfs.includes(tfOf(interval))) return false;        // item 36 part 2: e.g. the previous day's lines: not on W / M
  return !inst.tf || inst.tf.includes(tfOf(interval));
}
/** Why kind `kind` cannot be drawn for a FRED series (one value per date), or "" (closes are enough). `fredOff` =
    fred-model.js FRED_OFF (its own words by key). */
export function fredWhy(kind, fredOff = {}){
  const k = kindOf(kind); if(!k) return "";
  if(fredOff[kind]) return fredOff[kind];
  return k.needs === "close" ? "" : `${k.short} needs a high, a low${k.needs === "hlcv" ? " and volume" : ""}: a FRED series has one value per date`;
}
/** The next free instance id ("i<n>"), past every id in `list` and every key in `taken` (pane heights, folds). */
export function nextId(list, taken = []){
  let n = 0;
  for(const id of [...(list || []).map(x => x && x.id), ...taken]){ const m = /^i(\d+)$/.exec(String(id || "")); if(m) n = Math.max(n, Number(m[1])); }
  return "i" + (n + 1);
}
/** The tone for a new instance of `kind`: the first of its tones no instance in `list` uses, else the least used. */
export function pickTone(kind, list){
  const k = kindOf(kind); if(!k) return "sma20";
  const used = new Map();
  for(const x of list || []) if(x && x.tone) used.set(x.tone, (used.get(x.tone) || 0) + 1);
  const free = k.tones.find(t => !used.has(t));
  if(free) return free;
  return [...k.tones].sort((a, b) => (used.get(a) || 0) - (used.get(b) || 0))[0];
}
/** A new instance of `kind` for `list` (its id and tone chosen; `over`: params / colours / width / style / tf). */
export function newInstance(kind, list, over = {}, taken = []){
  if(!isKind(kind)) return null;
  return normInstance({ ...over, id: nextId(list, taken), kind, tone: over.tone && TONES.includes(over.tone) ? over.tone : pickTone(kind, list),
                        params: normParams(kind, { ...defaultParams(kind), ...(isObj(over.params) ? over.params : {}) }) });   // item 36 part 2: a new one's defaults
}
/** A model's instance list: model.indicators, or (a model without one: a test's hand-made model) its old toggles'
    booleans (model.ind.sma20 ...) as the instances of those ids. */
const legacyCache = new WeakMap();
export function instancesOf(m){
  if(!m) return [];
  if(Array.isArray(m.indicators)) return m.indicators;
  const ind = isObj(m.ind) ? m.ind : null;
  if(!ind) return [];
  const hit = legacyCache.get(ind);
  if(hit) return hit;
  const out = LEGACY_IDS.filter(id => ind[id]).map(legacyInstance);
  legacyCache.set(ind, out);
  return out;
}
/** An instance's data signature (what its values depend on: kind and parameters). */
export const dataSig = inst => `${inst.kind}|${JSON.stringify(inst.params || {})}`;
/** What it looks like (colours, width, style, tone). */
export const lookSig = inst => `${inst.tone}|${JSON.stringify(inst.colors || {})}|${inst.width ?? ""}|${inst.style ?? ""}`;

/* ---------------- the document <-> the list ---------------- */
/** A document entry (schema-2 `indicators`) of instance `inst`. */
export function docEntry(inst){
  const e = { id: inst.id, kind: inst.kind, params: { ...inst.params }, tone: inst.tone, visible: true };
  if(inst.colors && Object.keys(inst.colors).length) e.colors = { ...inst.colors };
  if(inst.width != null) e.width = inst.width;
  if(inst.style) e.style = inst.style;
  if(inst.tf) e.tf = [...inst.tf];
  if(inst.hidden) e.hidden = true;
  return e;
}
/** A document entry read back: an instance, or null (not one: a toggle, an old toggle turned off, a kind this
    version does not know). An old toggle's entry (item 10's {id: "sma20", kind: "sma", params, color, visible})
    is an instance while it was on; its colour is the theme token while it is the old default (it always was:
    nothing could change it before item 36). */
export function fromDocEntry(x){
  if(!isObj(x) || TOGGLE_IDS.includes(x.id) || x.visible === false || !isKind(x.kind)) return null;
  const legacy = LEGACY[x.id];
  const src = { ...x };
  if(legacy && x.tone === undefined) src.tone = x.id;
  if(typeof x.color === "string" && HEX.test(x.color) && (!legacy || x.color.toLowerCase() !== legacy.color) && !isObj(x.colors))
    src.colors = { main: x.color };
  return normInstance(src);
}
/** Is document entry `x` one this version reads as an instance, or would drop (an old toggle turned off)? false for
    a toggle's entry and for a kind it does not know (kept untouched for the version that wrote it). */
export const isInstanceEntry = x => isObj(x) && !TOGGLE_IDS.includes(x.id) && isKind(x.kind);

/* ---------------- templates ---------------- */
/** The shipped templates: {id, name, vol (the volume toggle), items: [{kind, params}]}. */
export const BUILT_IN_TEMPLATES = Object.freeze([
  { id: "trend", name: "Trend", vol: true, builtIn: true,
    items: [{ kind: "ema", params: { n: 21 } }, { kind: "sma", params: { n: 50 } }, { kind: "sma", params: { n: 200 } }] },
  { id: "momentum", name: "Momentum", vol: false, builtIn: true,
    items: [{ kind: "ema", params: { n: 9 } }, { kind: "ema", params: { n: 21 } }, { kind: "rsi", params: { n: 14 } }, { kind: "macd", params: { f: 12, s: 26, sig: 9 } }] },
  { id: "clean", name: "Clean", vol: true, builtIn: true, items: [] },
]);
export const TEMPLATE_NAME_MAX = 40, TEMPLATES_MAX = 50;
const cleanName = s => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, TEMPLATE_NAME_MAX);
/** A template's item (an instance without id or eye; its colours, width, style and "show on" kept). */
function templateItem(x){
  const n = normInstance({ ...x, id: "t" });
  if(!n) return null;
  const { id, hidden, ...rest } = n;
  return rest;
}
/** A clean template from anything, or null. */
export function normTemplate(t){
  if(!isObj(t)) return null;
  const name = cleanName(t.name);
  if(!name) return null;
  const items = (Array.isArray(t.items) ? t.items : []).map(templateItem).filter(Boolean);
  const id = typeof t.id === "string" && /^[\w-]{1,40}$/.test(t.id) ? t.id : "u" + name.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 30);
  return { id, name, vol: t.vol !== false, items };
}
/** The user's templates (settings.indTemplates), clean: no repeated ids or names (the first kept), none named like a
    shipped one, at most TEMPLATES_MAX. */
export function normTemplates(list){
  const out = [], ids = new Set(BUILT_IN_TEMPLATES.map(t => t.id)), names = new Set(BUILT_IN_TEMPLATES.map(t => t.name.toLowerCase()));
  for(const x of Array.isArray(list) ? list : []){
    const t = normTemplate(x);
    if(!t || ids.has(t.id) || names.has(t.name.toLowerCase())) continue;
    ids.add(t.id); names.add(t.name.toLowerCase()); out.push(t);
    if(out.length >= TEMPLATES_MAX) break;
  }
  return out;
}
/** The template of the current set (`list`, the volume toggle `vol`) under `name`; null without a name. */
export function templateOf(name, list, vol){
  return normTemplate({ name, vol: !!vol, items: (list || []).map(templateItem).filter(Boolean) });
}
/** `templates` with `t` saved: a template of the same name (case aside) is replaced in place, else it is added. */
export function saveTemplate(templates, t){
  const list = normTemplates(templates), n = normTemplate(t);
  if(!n) return list;
  if(BUILT_IN_TEMPLATES.some(b => b.name.toLowerCase() === n.name.toLowerCase())) return list;
  const i = list.findIndex(x => x.name.toLowerCase() === n.name.toLowerCase());
  if(i >= 0){ list[i] = { ...n, id: list[i].id }; return list; }
  let id = n.id; for(let k = 2; list.some(x => x.id === id); k++) id = `${n.id}-${k}`;
  return [...list, { ...n, id }].slice(0, TEMPLATES_MAX);
}
export const removeTemplate = (templates, id) => normTemplates(templates).filter(t => t.id !== id);
/** The instance list a template makes (new ids past `taken`, tones as stored or chosen in order). */
export function templateInstances(t, taken = []){
  const out = [];
  for(const it of t?.items || []){
    const n = newInstance(it.kind, out, it, taken);
    if(n) out.push(n);
  }
  return out;
}
/** Every template the menu lists: the shipped ones, then the user's. */
export const allTemplates = user => [...BUILT_IN_TEMPLATES, ...normTemplates(user)];

/* ---------------- favourites and the dialog's list ---------------- */
export const normFavs = list => [...new Set((Array.isArray(list) ? list : []).filter(isKind))];
export const toggleFav = (favs, kind) => { const f = normFavs(favs); return f.includes(kind) ? f.filter(k => k !== kind) : isKind(kind) ? [...f, kind] : f; };
const words = s => String(s || "").toLowerCase().split(/[^a-z0-9%]+/).filter(Boolean);
/** Does kind `k` match the typed `query` (every word of it starts a word of its name, short name or keywords, or is
    in its short name)? An empty query matches everything. */
export function kindMatches(k, query){
  const q = words(query);
  if(!q.length) return true;
  const hay = words(`${k.name} ${k.short} ${k.keywords}`);
  return q.every(w => hay.some(h => h.startsWith(w)) || k.short.toLowerCase().includes(w));
}
/** The dialog's list for `query`: [{id, label, kinds: [kind def]}], Favourites first (pinned, when any match), then
    each group (a favourite is in its group too); empty groups left out. */
export function dialogGroups(query, favs = []){
  const f = normFavs(favs), all = kindIds().map(kindOf).filter(k => kindMatches(k, query));
  const out = [];
  const fav = f.map(kindOf).filter(k => k && all.includes(k));
  if(fav.length) out.push({ id: "fav", label: "Favourites", kinds: fav });
  for(const [id, label] of GROUPS){ const ks = all.filter(k => k.group === id); if(ks.length) out.push({ id, label, kinds: ks }); }
  return out;
}
