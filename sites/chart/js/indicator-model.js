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
export const GROUPS = Object.freeze([["trend", "趋势"], ["momentum", "动量"], ["volatility", "波动率"], ["volume", "成交量"]]);
/** "Show on" in the settings dialog: interval groups (an instance with tf = a subset is drawn only on those). */
export const TF_GROUPS = Object.freeze([["min", "分钟"], ["hour", "小时"], ["day", "天"], ["week", "周"], ["month", "个月"]]);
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
export const STYLES = Object.freeze([["solid", "实线"], ["dashed", "虚线"], ["dotted", "点线"]]);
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
  const slots = def.slots && def.slots.length ? def.slots : [{ id: "main", label: "线" }];
  KINDS.set(id, Object.freeze({ id, keywords: "", desc: "", needs: "close", tones: ["sma20"], width: 1.6, guides: [], params: [], fills: [], ...def, slots }));
}
/** Tests: kind `id` taken out of the library again (one a test registered). */
export function unregisterKindForTests(id){ KINDS.delete(id); }
export const kindOf = id => KINDS.get(id) || null;
export const kindIds = () => [...KINDS.keys()];
export const isKind = id => KINDS.has(id);

registerKind("sma", { name: "简单移动平均（SMA）", short: "SMA", group: "trend", place: "overlay", calc: "sma",
  keywords: "sma ma moving average simple mean trend", desc: "最近 N 根收盘价的平均值。",
  params: [{ key: "n", label: "周期", def: 20, min: 1, max: 1000, step: 1 }],
  plots: [{ part: "", slot: "main" }], slots: [{ id: "main", label: "线" }],
  tones: ["sma20", "sma50", "sma200", "ema9", "ema21", "vwap", "macdSignal", "rsi"], width: 1.6 });
registerKind("ema", { name: "指数移动平均（EMA）", short: "EMA", group: "trend", place: "overlay", calc: "ema",
  keywords: "ema exponential moving average trend", desc: "给近期收盘价更高权重（2 / (N + 1)），从首根收盘价起算。",
  params: [{ key: "n", label: "周期", def: 9, min: 1, max: 1000, step: 1 }],
  plots: [{ part: "", slot: "main" }], slots: [{ id: "main", label: "线" }],
  tones: ["ema9", "ema21", "sma50", "sma200", "sma20", "vwap", "macdSignal", "rsi"], width: 1.6 });
registerKind("bb", { name: "布林带", short: "BB", group: "volatility", place: "overlay", calc: "bb", band: true,
  keywords: "bollinger bands bb volatility standard deviation envelope", desc: "移动平均线，上下各加减若干倍标准差形成通道。",
  params: [{ key: "n", label: "周期", def: 20, min: 2, max: 1000, step: 1 }, { key: "mult", label: "标准差倍数", def: 2, min: 0.1, max: 10, step: 0.1 }],
  plots: [{ part: "up", slot: "main" }, { part: "mid", slot: "mid", style: "dashed" }, { part: "lo", slot: "main" }],
  slots: [{ id: "main", label: "带宽" }, { id: "mid", label: "中轨", tone: "bb" }], tones: ["bb"], width: 1,
  fills: [{ a: "up", b: "lo", slot: "main" }] });            // item 36 part 2: the shaded band
/* Item 36 part 2: VWAP's ±1 / ±2 σ bands (the volume-weighted standard deviation, TradingView's). A VWAP saved before
   the bands existed has none (`missing`); one added now has both. Without bands it is the one-line tracker it was. */
const VWAP_BANDS = Object.freeze([[0, "无", ""], [1, "±1σ", "1"], [2, "±1σ 与 ±2σ", "2"]]);
registerKind("vwap", { name: "VWAP（成交量加权均价）", short: "VWAP", group: "volume", place: "overlay", calc: "vwap",
  keywords: "vwap volume weighted average price session intraday bands standard deviation", desc: "仅日内：从常规开盘起按成交量加权的当日均价，附 ±1、±2 标准差带。",
  params: [{ key: "bands", label: "带宽", type: "select", options: VWAP_BANDS, def: 2, missing: 0 },
           { key: "m1", label: "带宽 1（σ）", def: 1, min: 0.1, max: 10, step: 0.1 }, { key: "m2", label: "带宽 2（σ）", def: 2, min: 0.1, max: 10, step: 0.1 }],
  plots: [{ part: "", slot: "main" }], slots: [{ id: "main", label: "VWAP" }, { id: "band", label: "带宽", tone: "bb" }], tones: ["vwap", "ema21", "sma200"], width: 1.6,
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
registerKind("rsi", { name: "相对强弱指数（RSI）", short: "RSI", group: "momentum", place: "pane", calc: "rsi",
  keywords: "rsi relative strength index momentum oscillator overbought oversold wilder", desc: "Wilder 的收盘价 RSI，0–100，参考线 70、50、30，并高亮极端区域。",
  params: [{ key: "n", label: "周期", def: 14, min: 2, max: 500, step: 1 }],
  plots: [{ part: "", slot: "main", last: true, dec: 2 }], slots: [{ id: "main", label: "RSI" }], tones: ["rsi"], width: 1.6,
  // item 36 part 2: the 50 guide (dotted), the 30-70 band shaded, the line over 70 / under 30 shaded (TradingView's)
  guides: [70, { price: 50, style: "dotted" }, 30], shade: { hi: 70, lo: 30 }, margins: { top: 0.12, bottom: 0.08 } });
registerKind("macd", { name: "MACD", short: "MACD", group: "momentum", place: "pane", calc: "macd",
  keywords: "macd moving average convergence divergence momentum histogram signal", desc: "收盘价的 EMA（快）减 EMA（慢），以及信号线和两者之间的柱状图。",
  params: [{ key: "f", label: "快线周期", def: 12, min: 1, max: 500, step: 1 }, { key: "s", label: "慢线周期", def: 26, min: 1, max: 500, step: 1 },
           { key: "sig", label: "信号线平滑", def: 9, min: 1, max: 500, step: 1 }],
  plots: [{ part: "hist", type: "hist" }, { part: "line", slot: "main", dec: 3 }, { part: "signal", slot: "signal", dec: 3 }],
  slots: [{ id: "main", label: "MACD" }, { id: "signal", label: "信号线", tone: "macdSignal" }], tones: ["macd"], width: 1.5 });

/* ---------------- item 36 part 2: the rest of the library ---------------- */
const LEN = (def, label = "周期", max = 1000, min = 1) => ({ key: "n", label, def, min, max, step: 1 });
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

registerKind("wma", { name: "加权移动平均（WMA）", short: "WMA", group: "trend", place: "overlay", calc: "wma",
  keywords: "wma weighted moving average linear trend", desc: "最近 N 根收盘价按 N、N−1 … 1 加权，越新权重越大。",
  params: [LEN(9)], plots: [{ part: "", slot: "main" }], tones: MA_TONES, width: 1.6 });
registerKind("kc", { name: "肯特纳通道", short: "KC", group: "volatility", place: "overlay", calc: "kc", band: true, needs: "hlc",
  keywords: "keltner channels kc envelope atr bands volatility", desc: "收盘价的 EMA，上下各加减一定倍数的平均真实波幅作为通道。",
  params: [LEN(20), { key: "mult", label: "倍数", def: 2, min: 0.1, max: 10, step: 0.1 }, { key: "atr", label: "ATR 周期", def: 10, min: 1, max: 500, step: 1 }],
  plots: [{ part: "up", slot: "main" }, { part: "mid", slot: "mid", style: "dashed" }, { part: "lo", slot: "main" }],
  slots: [{ id: "main", label: "带宽" }, { id: "mid", label: "中轨" }], tones: ["ema9", "sma20", "ema21"], width: 1,
  fills: [{ a: "up", b: "lo", slot: "main" }] });
registerKind("dc", { name: "唐奇安通道", short: "DC", group: "volatility", place: "overlay", calc: "dc", band: true, needs: "hlc",
  keywords: "donchian channels dc breakout highest high lowest low price channel", desc: "最近 N 根K线的最高价与最低价，以及两者的中线。",
  params: [LEN(20)], plots: [{ part: "up", slot: "main" }, { part: "mid", slot: "mid" }, { part: "lo", slot: "main" }],
  slots: [{ id: "main", label: "带宽" }, { id: "mid", label: "中轨", tone: "macdSignal" }], tones: ["sma20", "ema9"], width: 1,
  fills: [{ a: "up", b: "lo", slot: "main" }] });
registerKind("ichimoku", { name: "一目云图", short: "一目均衡表", group: "trend", place: "overlay", calc: "ichimoku", needs: "hlc",
  keywords: "ichimoku cloud kinko hyo tenkan kijun senkou chikou kumo", desc: "转换线与基准线、延迟线，以及先行带 A、B 之间的云带，向右绘制 26 根K线。",
  params: [{ key: "conv", label: "转换线周期", def: 9, min: 1, max: 500, step: 1 }, { key: "base", label: "基准线周期", def: 26, min: 1, max: 500, step: 1 },
           { key: "spanB", label: "先行带 B 周期", def: 52, min: 1, max: 500, step: 1 }, { key: "disp", label: "位移", def: 26, min: 1, max: 500, step: 1 }],
  plots: [{ part: "conv", slot: "conv" }, { part: "base", slot: "base" }, { part: "lag", slot: "lag", type: "prim" },
          { part: "a", slot: "a", type: "prim" }, { part: "b", slot: "b", type: "prim" }],
  slots: [{ id: "conv", label: "转换线", tone: "sma20" }, { id: "base", label: "基准线", tone: "down" }, { id: "lag", label: "延迟线", tone: "up" },
          { id: "a", label: "先行带 A（上涨云）", tone: "up" }, { id: "b", label: "先行带 B（下跌云）", tone: "down" }],
  tones: ["sma20"], width: 1, fills: [{ a: "a", b: "b", slot: "a", sign: true }] });
registerKind("psar", { name: "抛物线转向（SAR）", short: "SAR", group: "trend", place: "overlay", calc: "psar", needs: "hlc",
  keywords: "parabolic sar stop and reverse wilder trailing stop", desc: "Wilder 的转向点：上升趋势时在价格下方，下降趋势时在价格上方。",
  params: [{ key: "start", label: "开始", def: 0.02, min: 0.001, max: 1, step: 0.001 }, { key: "inc", label: "步长", def: 0.02, min: 0.001, max: 1, step: 0.001 },
           { key: "max", label: "最大值", def: 0.2, min: 0.01, max: 1, step: 0.01 }],
  plots: [{ part: "", slot: "main", dots: true }], slots: [{ id: "main", label: "圆点" }], tones: ["ema9", "sma20", "ema21"], width: 1 });
registerKind("supertrend", { name: "超级趋势", short: "ST", group: "trend", place: "overlay", calc: "supertrend", needs: "hlc",
  keywords: "supertrend super trend atr trailing stop", desc: "跟随趋势的 ATR 通道：上涨时在价格下方，下跌时在价格上方。",
  params: [{ key: "n", label: "ATR 周期", def: 10, min: 1, max: 500, step: 1 }, { key: "factor", label: "系数", def: 3, min: 0.1, max: 20, step: 0.1 }],
  plots: [{ part: "up", slot: "up" }, { part: "dn", slot: "dn" }],
  slots: [{ id: "up", label: "上升趋势", tone: "up" }, { id: "dn", label: "下降趋势", tone: "down" }], tones: ["up"], width: 1.6 });
registerKind("avwap", { name: "锚定 VWAP", short: "AVWAP", group: "volume", place: "overlay", calc: "avwap", needs: "hlcv", anchored: true,
  keywords: "anchored vwap avwap volume weighted average price anchor", desc: "从你点击的K线开始计算的成交量加权均价。",
  params: [{ key: "t", label: "锚点", type: "anchor", def: null }],
  plots: [{ part: "", slot: "main" }], tones: ["vwap", "ema21", "sma50", "ema9"], width: 1.6,
  calcParams: (p, ctx) => ({ from: p.t == null || !ctx?.project ? null : ctx.project(p.t) }),
  args: p => anchorText(p.t) });
registerKind("pdl", { name: "昨日最高、最低与收盘", short: "昨日", group: "trend", place: "overlay", calc: "pdl", needs: "hlc", tfs: ["min", "hour", "day"],
  keywords: "previous day high low close yesterday levels pdh pdl pdc", desc: "以昨日最高、最低、收盘价画出的水平线，贯穿今日（取常规交易时段）。",
  params: [], plots: [{ part: "h", slot: "h", step: true, label: "H", tag: "昨高" }, { part: "l", slot: "l", step: true, label: "L", tag: "昨低" },
                      { part: "c", slot: "c", step: true, style: "dotted", label: "C", tag: "昨收" }],
  slots: [{ id: "h", label: "最高价", tone: "up" }, { id: "l", label: "最低价", tone: "down" }, { id: "c", label: "收盘", tone: "bb" }], tones: ["bb"], width: 1,
  periodRef: true,
  // fix round 1: a future's day is its trade date; final audit A6: its levels from the daily bars once the chart has them
  calcParams: (p, ctx) => withRef({ per: "day", rule: ctx?.trade || null }, ctx) });
registerKind("hl52", { name: "52 周最高与最低", short: "52周", group: "trend", place: "overlay", calc: "hl52", needs: "hlc", tfs: ["hour", "day", "week", "month"],
  keywords: "52 week high low year range 52w", desc: "每根K线处最近 52 周的最高价与最低价（需已加载一年K线）。",
  params: [], plots: [{ part: "h", slot: "h", step: true, label: "H", tag: "52周高" }, { part: "l", slot: "l", step: true, label: "L", tag: "52周低" }],
  slots: [{ id: "h", label: "52 周最高", tone: "up" }, { id: "l", label: "52 周最低", tone: "down" }], tones: ["bb"], width: 1 });
registerKind("pivots", { name: "枢轴点（经典）", short: "枢轴点", group: "trend", place: "overlay", calc: "pivots", needs: "hlc",
  keywords: "pivot points classic support resistance floor levels r1 s1", desc: "以上一日、周或月的最高、最低与收盘价计算枢轴点及三档支撑、阻力位。",
  params: [{ key: "per", label: "基于前一期", type: "select", def: "auto",
             options: [["auto", "自动（按周期）", "自动"], ["day", "日", "D"], ["week", "周", "W"], ["month", "月", "M"], ["year", "年", "Y"]] }],
  // fix round 1: R2, R3, S2 and S3 are drawn where they fall but take no part in the price scale's auto-fit (yearly levels
  // on W / M stretched AAPL's axis from -236 to 826 around candles of 243-361); P, R1 and S1 keep it, as before
  plots: [{ part: "r3", slot: "r", step: true, label: "R3", scale: false }, { part: "r2", slot: "r", step: true, label: "R2", scale: false }, { part: "r1", slot: "r", step: true, label: "R1" },
          { part: "p", slot: "p", step: true, label: "P" },
          { part: "s1", slot: "s", step: true, label: "S1" }, { part: "s2", slot: "s", step: true, label: "S2", scale: false }, { part: "s3", slot: "s", step: true, label: "S3", scale: false }],
  slots: [{ id: "p", label: "枢轴点", tone: "sma50" }, { id: "r", label: "阻力位", tone: "down" }, { id: "s", label: "支撑位", tone: "up" }], tones: ["sma50"], width: 1,
  periodRef: true,
  calcParams: (p, ctx) => withRef({ per: p.per === "auto" ? autoPivotPeriod(ctx?.interval) : p.per, rule: ctx?.trade || null }, ctx) });

registerKind("stoch", { name: "随机指标（KDJ）", short: "随机指标", group: "momentum", place: "pane", calc: "stoch", needs: "hlc",
  keywords: "stochastic oscillator stoch %k %d momentum overbought oversold", desc: "收盘价在最近 N 根K线区间中的位置，0–100（%K）及其均值（%D）。",
  params: [{ key: "k", label: "%K 周期", def: 14, min: 1, max: 500, step: 1 }, { key: "smooth", label: "%K 平滑", def: 1, min: 1, max: 50, step: 1 },
           { key: "d", label: "%D 平滑", def: 3, min: 1, max: 50, step: 1 }],
  plots: [{ part: "k", slot: "k", dec: 2, last: true }, { part: "d", slot: "d", dec: 2 }],
  slots: [{ id: "k", label: "%K", tone: "sma20" }, { id: "d", label: "%D", tone: "macdSignal" }], tones: ["sma20"], width: 1.5,
  guides: [80, GUIDE(50, "dotted"), 20], shade: { hi: 80, lo: 20 }, margins: { top: 0.1, bottom: 0.08 } });
registerKind("srsi", { name: "随机 RSI", short: "随机 RSI", group: "momentum", place: "pane", calc: "srsi",
  keywords: "stochastic rsi stoch rsi srsi momentum oscillator", desc: "RSI 在自身区间内所处位置的随机指标：平滑得 %K，再取均值得 %D。",
  params: [{ key: "k", label: "%K 平滑", def: 3, min: 1, max: 50, step: 1 }, { key: "d", label: "%D 平滑", def: 3, min: 1, max: 50, step: 1 },
           { key: "rsi", label: "RSI 周期", def: 14, min: 2, max: 500, step: 1 }, { key: "stoch", label: "随机指标周期", def: 14, min: 1, max: 500, step: 1 }],
  plots: [{ part: "k", slot: "k", dec: 2, last: true }, { part: "d", slot: "d", dec: 2 }],
  slots: [{ id: "k", label: "%K", tone: "sma20" }, { id: "d", label: "%D", tone: "macdSignal" }], tones: ["sma20"], width: 1.5,
  guides: [80, GUIDE(50, "dotted"), 20], shade: { hi: 80, lo: 20 }, margins: { top: 0.1, bottom: 0.08 } });
registerKind("atr", { name: "平均真实波幅（ATR）", short: "ATR", group: "volatility", place: "pane", calc: "atr", needs: "hlc",
  keywords: "atr average true range volatility wilder", desc: "Wilder 的真实波幅均值（K线振幅，并考虑与前一收盘价的跳空）。",
  params: [LEN(14, "周期", 500)], plots: [{ part: "", slot: "main", fmt: "price", last: true }], tones: ["sma200", "rsi"], width: 1.5 });
registerKind("adx", { name: "ADX 与动向指标（±DI）", short: "ADX", group: "trend", place: "pane", calc: "adx", needs: "hlc",
  keywords: "adx dmi directional movement index +di -di trend strength wilder", desc: "Wilder 的 +DI、−DI 与 ADX，衡量趋势强弱（不分方向）。",
  params: [{ key: "di", label: "DI 周期", def: 14, min: 1, max: 500, step: 1 }, { key: "adx", label: "ADX 平滑", def: 14, min: 1, max: 500, step: 1 }],
  plots: [{ part: "adx", slot: "adx", dec: 2, last: true }, { part: "plus", slot: "plus", dec: 2 }, { part: "minus", slot: "minus", dec: 2 }],
  slots: [{ id: "adx", label: "ADX", tone: "sma200" }, { id: "plus", label: "+DI", tone: "sma20" }, { id: "minus", label: "−DI", tone: "macdSignal" }],
  tones: ["sma200"], width: 1.5, margins: { top: 0.1, bottom: 0.08 } });
registerKind("obv", { name: "能量潮（OBV）", short: "OBV", group: "volume", place: "pane", calc: "obv", needs: "hlcv",
  keywords: "obv on balance volume accumulation", desc: "成交量的累计值：收涨累加、收跌减去（从加载的首根K线起）。",
  params: [], plots: [{ part: "", slot: "main", fmt: "vol", last: true }], tones: ["sma20", "ema9"], width: 1.5 });
registerKind("cci", { name: "顺势指标（CCI）", short: "CCI", group: "momentum", place: "pane", calc: "cci", needs: "hlc",
  keywords: "cci commodity channel index momentum oscillator", desc: "典型价格偏离其均值的程度，以平均偏差为单位（±100 为参考线）。",
  params: [LEN(20, "周期", 500, 2)], plots: [{ part: "", slot: "main", dec: 2, last: true }], tones: ["sma20", "ema9"], width: 1.5,
  guides: [100, GUIDE(0, "dotted"), -100], shade: { hi: 100, lo: -100 }, margins: { top: 0.1, bottom: 0.1 } });
registerKind("wpr", { name: "威廉指标 %R", short: "%R", group: "momentum", place: "pane", calc: "wpr", needs: "hlc",
  keywords: "williams %r percent r wpr momentum oscillator overbought oversold", desc: "收盘价低于最近 N 根最高价的幅度，0 到 −100。",
  params: [LEN(14, "周期", 500)], plots: [{ part: "", slot: "main", dec: 2, last: true }], tones: ["rsi", "sma20"], width: 1.5,
  guides: [-20, GUIDE(-50, "dotted"), -80], shade: { hi: -20, lo: -80 }, margins: { top: 0.1, bottom: 0.08 } });
registerKind("mfi", { name: "资金流量指数（MFI）", short: "MFI", group: "volume", place: "pane", calc: "mfi", needs: "hlcv",
  keywords: "mfi money flow index volume oscillator", desc: "典型价格的成交量加权 RSI，0–100，参考线 80 与 20。",
  params: [LEN(14, "周期", 500)], plots: [{ part: "", slot: "main", dec: 2, last: true }], tones: ["rsi", "sma20"], width: 1.5,
  guides: [80, GUIDE(50, "dotted"), 20], shade: { hi: 80, lo: 20 }, margins: { top: 0.1, bottom: 0.08 } });
registerKind("roc", { name: "变动率（ROC）", short: "ROC", group: "momentum", place: "pane", calc: "roc",
  keywords: "roc rate of change momentum percent", desc: "收盘价相对 N 根K线前的百分比变化。",
  params: [LEN(9, "周期", 500)], plots: [{ part: "", slot: "main", dec: 2, last: true }], tones: ["sma20", "ema9"], width: 1.5, guides: [GUIDE(0, "dotted")] });
registerKind("volma", { name: "成交量与均量", short: "成交量", group: "volume", place: "pane", calc: "volma", needs: "hlcv",
  keywords: "volume pane moving average relative volume rvol", desc: "每根K线的成交量画在独立副图，按涨跌着色；达到均量倍数以上的用实心表示，并画出该均量线。",
  params: [{ key: "n", label: "均线周期", def: 20, min: 1, max: 500, step: 1 }, { key: "hi", label: "放量倍数（× 均量）", def: 2, min: 1, max: 10, step: 0.1 }],
  plots: [{ part: "vol", type: "hist", paint: "volume", fmt: "vol", legend: true }, { part: "ma", slot: "main", fmt: "vol", last: true }],
  slots: [{ id: "main", label: "均线" }], tones: ["sma20", "sma50"], width: 1.5, margins: { top: 0.1, bottom: 0 } });
registerKind("hv", { name: "滚动波动率", short: "成交量 %", group: "volatility", place: "pane", calc: "hv",
  keywords: "rolling volatility historical volatility hv standard deviation annualised", desc: "最近 N 个对数收益率的年化标准差（百分比）。",
  params: [LEN(20, "周期", 500, 2)], plots: [{ part: "", slot: "main", dec: 2, last: true }], tones: ["sma20", "ema9"], width: 1.5,
  calcParams: (p, ctx) => ({ n: p.n, ann: annualFactor(ctx?.interval, ctx?.meta) }) });
registerKind("dd", { name: "峰值回撤", short: "DD", group: "volatility", place: "pane", calc: "dd",
  keywords: "drawdown from peak max drawdown underwater", desc: "收盘价低于迄今最高收盘价（从加载的首根K线起）的百分比。",
  params: [], plots: [{ part: "", slot: "main", dec: 2, last: true }], tones: ["down", "sma200"], width: 1.5, guides: [GUIDE(0, "dotted")], margins: { top: 0.08, bottom: 0.08 } });
registerKind("vp", { name: "成交量分布（可见区间）", short: "VP", group: "volume", place: "canvas", calc: null, needs: "hlcv",
  keywords: "volume profile vpvr visible range point of control poc value area", desc: "在右侧按价位统计可见K线的成交量分布，并标出最大成交量价位与价值区间。",
  params: [{ key: "行", label: "行数", def: 24, min: 24, max: 48, step: 1 }, { key: "va", label: "价值区间占比（%）", def: 70, min: 50, max: 95, step: 1 },
           { key: "width", label: "宽度（占图表 %）", def: 25, min: 10, max: 60, step: 1 }],
  plots: [], slots: [{ id: "main", label: "成交量", tone: "bb" }, { id: "va", label: "价值区间", tone: "sma20" }, { id: "poc", label: "最大成交量价位（POC）", tone: "sma50" }],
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
  const msg = whole ? `请输入 ${spec.min} 至 ${spec.max} 之间的整数` : `请输入 ${spec.min} 至 ${spec.max} 之间的数值，步长为 ${spec.step}`;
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
  const k = kindOf(inst?.kind); if(!k) return String(inst?.kind || "指标");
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
  return k.needs === "close" ? "" : `${k.short} 需要最高价、最低价${k.needs === "hlcv" ? "和成交量" : ""}：FRED 序列每个日期只有一个数值`;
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
  { id: "trend", name: "趋势", vol: true, builtIn: true,
    items: [{ kind: "ema", params: { n: 21 } }, { kind: "sma", params: { n: 50 } }, { kind: "sma", params: { n: 200 } }] },
  { id: "momentum", name: "动量", vol: false, builtIn: true,
    items: [{ kind: "ema", params: { n: 9 } }, { kind: "ema", params: { n: 21 } }, { kind: "rsi", params: { n: 14 } }, { kind: "macd", params: { f: 12, s: 26, sig: 9 } }] },
  { id: "clean", name: "精简", vol: true, builtIn: true, items: [] },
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
  if(fav.length) out.push({ id: "fav", label: "收藏", kinds: fav });
  for(const [id, label] of GROUPS){ const ks = all.filter(k => k.group === id); if(ks.length) out.push({ id, label, kinds: ks }); }
  return out;
}
