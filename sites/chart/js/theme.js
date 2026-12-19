/* ---------------- themes, up/down schemes, the chart palette (item 42) ----------------
   One token source: every colour is a CSS custom property in css/tokens.css, defined per theme
   (`[data-theme="…"]`), with the up/down colours overridden per scheme (`[data-scheme="…"]`). The
   page shows the theme and scheme set on <html> (toolbar.js applyTheme). The UI reads the tokens
   through CSS; the chart library needs colour strings, so chartPalette() reads the tokens with
   getComputedStyle from a hidden probe element carrying the theme and scheme asked for (every
   theme block defines every token, so the probe never inherits the page's values; a test checks
   it), turns them into the forms lightweight-charts parses (color.js) and caches the result per
   theme + scheme. Nothing here holds a colour value.
   Node tests (and the self-test page) have no app stylesheet: they install a source built from
   css/tokens.css itself (tests/css-tokens.js, setTokenSource), so they check the real values. */
import { normColor, withAlpha } from "./color.js";

export const THEMES = [
  { id: "dark",     label: "Dark" },
  { id: "light",    label: "Light" },
  { id: "midnight", label: "Midnight", hint: "True black, for OLED screens" },
  { id: "gold",     label: "Gold",     hint: "Gold on dark" },
];
export const SCHEMES = [
  { id: "green-red",   label: "Green / red" },
  { id: "blue-orange", label: "Blue / orange", hint: "Colour-blind safe" },
  { id: "mono",        label: "Monochrome",    hint: "Hollow up, filled down" },
];
export const THEME_IDS = THEMES.map(t => t.id);
export const SCHEME_IDS = SCHEMES.map(s => s.id);
export const DEFAULT_THEME = "dark", DEFAULT_SCHEME = "green-red";
export const normTheme = (v, fallback = DEFAULT_THEME) => THEME_IDS.includes(v) ? v : fallback;
export const normScheme = v => SCHEME_IDS.includes(v) ? v : DEFAULT_SCHEME;

/** The operating system's light/dark preference ("light" | "dark"); used for the theme on the
    first run only (userdata.js: a document whose settings.theme was never set). */
export function systemTheme(win = globalThis){
  try{ return win.matchMedia && win.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark"; }
  catch(e){ return "dark"; }
}

/* the chart palette: field -> token. Colours are normalised for the library (color.js normColor). */
const COLOR_TOKENS = {
  bg: "--chart-bg", text: "--chart-text", grid: "--chart-grid", border: "--chart-border",
  // item 41 part 2: the library's pane separators: the border colour, the accent under the pointer (item 44's splitter look)
  splitHover: "--accent",
  cross: "--chart-cross", label: "--chart-cross-label",
  up: "--up", down: "--down", candleUpBody: "--candle-up-body", candleDownBody: "--candle-down-body",
  line: "--chart-line", extPre: "--ext-pre", extPost: "--ext-post", draw: "--draw",
  divMark: "--info", splitMark: "--warn", sparkBase: "--spark-base",
  // item 16: earnings markers, green / red by the EPS surprise in the text-safe up / down colours
  // (the marker's letter is text), neutral without one; the next date's line and label
  earnUp: "--up-text", earnDown: "--down-text", earnMark: "--earn-mark",
  // item 21: the N markers over the bars of the chart symbol's headlines
  newsMark: "--news-mark",
  // item 34: the pinned notes' speech bubbles (the fill; the lines and the count on it are the chart's background)
  noteMark: "--note-mark",
  // item 23: Auto levels / Analyst targets (dashed grey price lines with grey labels)
  level: "--level-line", levelLabel: "--level-label", levelText: "--level-label-text",
  // item 28: the user's buys / sells (arrows in the text-safe up / down colours) and a held
  // symbol's dashed average-cost line
  buyMark: "--up-text", sellMark: "--down-text", posLine: "--pos-line",
  // item 30: an alert's dashed level line with its bell title and axis label (fix round 1: the
  // label's digits in their own token)
  alertLine: "--alert-line", alertText: "--alert-label-text",
  // item 38: the optional price lines (previous close, day / pre-market / 52-week high and low), bid, ask
  refLine: "--ref-line", bidLine: "--bid-line", askLine: "--ask-line",
  // item 24: the implied-move band's dashed edges (moveFill / moveHatch below: the same colour, translucent)
  moveLine: "--move-line",
};
/** Indicator series colours (chart.js IND_DEFS keys -> token). */
export const IND_TOKENS = {
  sma20: "--ind-sma20", sma50: "--ind-sma50", sma200: "--ind-sma200", ema9: "--ind-ema9", ema21: "--ind-ema21",
  bb: "--ind-bb", vwap: "--ind-vwap", rsi: "--ind-rsi", macd: "--ind-macd", macdSignal: "--ind-macd-signal",
  rs: "--ind-rs", rsAvg: "--ind-rs-avg",          // item 20: the relative-strength pane
  up: "--ind-up", down: "--ind-down",             // item 36 part 2: the theme's up / down colours (Supertrend, the cloud, levels)
};
/** Item 20: the compare lines' colours, by position in the compare list (palette.cmp[i]). */
export const CMP_TOKENS = ["--cmp-1", "--cmp-2", "--cmp-3", "--cmp-4"];
/* opacities (numbers) the translucent chart colours are made with */
const ALPHA_TOKENS = {
  vol: "--vol-alpha", volExt: "--vol-ext-alpha", areaTop: "--area-alpha-top", areaBottom: "--area-alpha-bottom",
  baseStrong: "--baseline-alpha", baseWeak: "--baseline-alpha-weak", hist: "--hist-alpha",
  sparkFill: "--spark-fill-alpha",       // item 44: the watchlist sparkline's soft area fill (top of its fade)
  watermark: "--watermark-alpha",        // item 47: the main pane's watermark (the chart text, faint)
  zone: "--zone-alpha", zoneLabel: "--zone-label-alpha",   // item 35: a position drawing's zones, its labels' backing
  move: "--move-alpha", moveHatch: "--move-hatch-alpha",   // item 24: the implied-move band's fill and hatch
  // item 36 part 2: an indicator's shaded band (Bollinger, Keltner, Donchian, VWAP's ±1σ), Ichimoku's cloud, a pane's band
  // between its guides (RSI's 70 / 30) and its line beyond them
  indBand: "--ind-band-alpha", indCloud: "--ind-cloud-alpha", indShade: "--ind-shade-alpha", indExtreme: "--ind-extreme-alpha",
  vp: "--vp-alpha", vpVa: "--vp-va-alpha",                 // the volume profile's rows (outside / inside the value area)
};
/** Every token chartPalette reads. */
export const PALETTE_TOKENS = [...Object.values(COLOR_TOKENS), ...Object.values(IND_TOKENS), ...CMP_TOKENS, ...Object.values(ALPHA_TOKENS)];
const MISSING = "rgb(128, 128, 128)";             // shown for a token that is not defined (a test fails on it)

/** The chart palette from a token getter (name -> CSS value text). Pure. `missing` lists the
    tokens that were absent or unreadable (always empty with css/tokens.css; tests check it). */
export function paletteFromTokens(get, theme = DEFAULT_THEME, scheme = DEFAULT_SCHEME){
  const missing = [];
  const col = name => { const v = normColor(get(name)); if(v == null){ missing.push(name); return MISSING; } return v; };
  const num = name => { const v = parseFloat(get(name)); if(!Number.isFinite(v)){ missing.push(name); return 0.5; } return v; };
  const p = { theme, scheme, missing };
  for(const [k, name] of Object.entries(COLOR_TOKENS)) p[k] = col(name);
  p.ind = {};
  for(const [k, name] of Object.entries(IND_TOKENS)) p.ind[k] = col(name);
  p.cmp = CMP_TOKENS.map(col);                                                                      // item 20
  const a = {};
  for(const [k, name] of Object.entries(ALPHA_TOKENS)) a[k] = num(name);
  p.alpha = a;
  p.volUp = withAlpha(p.up, a.vol);       p.volDn = withAlpha(p.down, a.vol);
  p.volUpExt = withAlpha(p.up, a.volExt); p.volDnExt = withAlpha(p.down, a.volExt);
  p.area = withAlpha(p.line, a.areaTop);  p.areaLo = withAlpha(p.line, a.areaBottom);
  p.baseUpStrong = withAlpha(p.up, a.baseStrong);   p.baseUpWeak = withAlpha(p.up, a.baseWeak);
  p.baseDnStrong = withAlpha(p.down, a.baseStrong); p.baseDnWeak = withAlpha(p.down, a.baseWeak);
  p.histUp = withAlpha(p.up, a.hist);     p.histDn = withAlpha(p.down, a.hist);
  p.sparkFillUp = withAlpha(p.up, a.sparkFill); p.sparkFillDown = withAlpha(p.down, a.sparkFill);   // item 44
  p.watermark = withAlpha(p.text, a.watermark);                                                     // item 47
  p.rewardZone = withAlpha(p.up, a.zone); p.riskZone = withAlpha(p.down, a.zone);                    // item 35
  p.zoneLabel = withAlpha(p.bg, a.zoneLabel);
  p.moveFill = withAlpha(p.moveLine, a.move); p.moveHatch = withAlpha(p.moveLine, a.moveHatch);      // item 24
  return p;
}

/* ---------------- where the token values come from ---------------- */
let source = null;                 // (theme, scheme) -> (name -> value) | null; null = the page's CSS
const cache = new Map();           // "theme|scheme" -> palette (complete palettes only)
let probe = null;

/** Tests: read tokens from `fn(theme, scheme)` (a getter per theme + scheme) instead of the page's
    CSS; null puts the page back. Clears the palette cache. */
export function setTokenSource(fn){ source = fn || null; cache.clear(); }

/** The page's CSS: the computed tokens of a hidden probe element carrying the theme and scheme
    (null without a document, e.g. Node). Every theme block in tokens.css matches the probe, so
    the values do not depend on the theme the page itself shows. */
export function domTokenSource(theme, scheme){
  const doc = globalThis.document;
  if(!doc || typeof globalThis.getComputedStyle !== "function" || !doc.createElement) return null;
  if(!probe || !probe.isConnected){
    probe = doc.createElement("div");
    probe.hidden = true;
    probe.setAttribute("aria-hidden", "true");
    probe.className = "token-probe";
    (doc.body || doc.documentElement).appendChild(probe);
  }
  probe.setAttribute("data-theme", theme);
  probe.setAttribute("data-scheme", scheme);
  const cs = globalThis.getComputedStyle(probe), vals = {};
  for(const n of PALETTE_TOKENS) vals[n] = cs.getPropertyValue(n).trim();   // read now: the probe is reused
  return n => vals[n];
}

/** The chart palette of `theme` + `scheme` (unknown names fall back to the defaults). The same
    object is returned for the same pair (chart.js compares palettes by identity). */
export function chartPalette(theme, scheme){
  const t = normTheme(theme), s = normScheme(scheme), key = t + "|" + s;
  const hit = cache.get(key);
  if(hit) return hit;
  const get = (source || domTokenSource)(t, s) || (() => "");
  const p = paletteFromTokens(get, t, s);
  if(!p.missing.length) cache.set(key, p);       // an incomplete read (stylesheet not there yet) is not kept
  return p;
}
