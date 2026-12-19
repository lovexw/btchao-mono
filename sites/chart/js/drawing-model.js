/* ---------------- item 37: the drawing engine's pure parts (no DOM) ----------------
   js/drawings.js draws, hit-tests and edits the drawings on each chart's overlay; what can be decided without a
   page is here, so tests/drawing-model.test.js checks it in Node and in the browser:
   - the look: a drawing's colour (its own, or the theme's), width and dash pattern;
   - geometry: the distance from a point to a segment, a segment clipped to a rectangle;
   - anchors off the loaded bars: a stored anchor (exchange-local seconds, item 5) as a LOGICAL index of the bars on
     screen (a bar's own index when it falls on one; extrapolated in bars of the interval before the first bar or
     after the last: trading days (fix round 1: a US stock's without the exchange holidays), weeks, months, or
     intraday session bars), and back (a point dragged past the last bar is stored as the time that index stands
     for), so a trend line with an anchor off the data still draws the segment that is in view (plan item 37);
   - the undo / redo history: one entry per user action (draw, move, restyle, lock, hide, delete, duplicate,
     remove all), as the drawings it changed (by id, before and after), applied to a symbol's list in either
     direction; at most HISTORY_LIMIT entries per symbol;
   - words: a drawing's name in the object list, the toasts and the menus. */
import { projectAnchor, toLocalEpoch, IV_SECONDS, dateStr, usMarketHolidays, isUsMarketHoliday, usEarlyCloses } from "./time.js";
import { lineUnit, lineBarsAfter, lineClock, lineTimeAfter, isUsSummer } from "./alerts-model.js";   // final audit A1: the projection on the alert's clock
import { DRAW_COLOR, isThemeColor, isDrawColor, DRAW_WIDTHS, KIND_FORM, GRID_MAX } from "./drawing-store.js";

const fin = Number.isFinite;

/* ---------------- the look ---------------- */
/** The colours the floating toolbar offers ([name, "#rrggbb"]); "Theme" (the token --draw) comes first in the menu.
    None is DRAW_COLOR, which stands for the theme's colour. */
export const DRAW_SWATCHES = Object.freeze([
  ["Blue", "#2196f3"], ["Teal", "#26a69a"], ["Green", "#4caf50"], ["Yellow", "#fbc02d"], ["Orange", "#ff9800"],
  ["Red", "#f23645"], ["Pink", "#e91e63"], ["Purple", "#9c27b0"], ["Grey", "#9598a1"], ["White", "#ffffff"], ["Black", "#131722"],
]);
/** The width a drawing of `type` has when it carries none (px): a trend line's was 1.6 before item 37, a price line's 1.
    Item 37 part 2: the lines of a channel, a rectangle, a Fibonacci retracement, the ranges and a vertical line 1; a text
    label's "width" is its size (TEXT_SIZES). */
export const defaultWidth = type => ["hline", "hray", "vline", "channel", "rect", "fib", "prange", "drange", "measure"].includes(type) ? 1 : 2;
/** Item 37 part 2: a text label's font size (px) for each width 1-4 (the toolbar calls it the text size). */
export const TEXT_SIZES = Object.freeze({ 1: 11, 2: 13, 3: 16, 4: 20 });
export const TEXT_SIZE_NAMES = Object.freeze({ 1: "Small", 2: "Medium", 3: "Large", 4: "Extra large" });
/** The colour drawing `d` is drawn in: its own, or `themeInk` (the palette's --draw) for none / the old default. */
export const inkOf = (d, themeInk) => d && !isThemeColor(d.color) && isDrawColor(d.color) ? d.color : themeInk;
export const widthOf = d => d && DRAW_WIDTHS.includes(d.width) ? d.width : defaultWidth(d?.type);
/** The canvas dash pattern of a line style at width `w` ([] = solid). */
export function dashOf(style, w = 1){
  const k = Math.max(1, w);
  if(style === "dashed") return [5 * k, 4 * k];
  if(style === "dotted") return [Math.max(1, k), 3 * k];
  return [];
}
export const styleName = s => s === "dashed" ? "Dashed" : s === "dotted" ? "Dotted" : "Solid";
/** A colour's name in the menus ("Theme" for the theme's own). */
export function colorName(c){
  if(isThemeColor(c)) return "Theme";
  const hit = DRAW_SWATCHES.find(([, hex]) => hex.toLowerCase() === String(c).toLowerCase());
  return hit ? hit[0] : String(c).toUpperCase();
}
export { DRAW_COLOR };

/* ---------------- geometry ---------------- */
/** The distance (px) from (px, py) to the segment (x1, y1)-(x2, y2). */
export function distToSegment(px, py, x1, y1, x2, y2){
  const dx = x2 - x1, dy = y2 - y1, len = dx * dx + dy * dy;
  const u = len > 0 ? Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len)) : 0;
  return Math.hypot(px - (x1 + u * dx), py - (y1 + u * dy));
}
/** The part of segment (x1, y1)-(x2, y2) inside the rectangle [x0, x1] x [y0, y1] (Liang-Barsky): [x1, y1, x2, y2], or
    null when none of it is. A coordinate millions of px off (an anchor years before the bars in view) is cut to the
    rectangle before it reaches the canvas. */
export function clipSegment(ax, ay, bx, by, left, top, right, bottom){
  if(![ax, ay, bx, by].every(fin)) return null;
  let t0 = 0, t1 = 1;
  const dx = bx - ax, dy = by - ay;
  const edge = (p, q) => {
    if(p === 0) return q >= 0;
    const r = q / p;
    if(p < 0){ if(r > t1) return false; if(r > t0) t0 = r; }
    else { if(r < t0) return false; if(r < t1) t1 = r; }
    return true;
  };
  if(!edge(-dx, ax - left) || !edge(dx, right - ax) || !edge(-dy, ay - top) || !edge(dy, bottom - ay)) return null;
  return [ax + t0 * dx, ay + t0 * dy, ax + t1 * dx, ay + t1 * dy];
}
/** Item 37 part 2: the part inside the rectangle of the line through (x1, y1) and (x2, y2) drawn as `mode`: "segment"
    (between the two points), "ray" (from the first point through the second, on to the edge) or "extended" (both ways
    to the edges): [ax, ay, bx, by], or null when none of it is inside. Two equal points: the point itself (a segment). */
export function lineIn(x1, y1, x2, y2, mode, left, top, right, bottom){
  if(![x1, y1, x2, y2, left, top, right, bottom].every(fin)) return null;
  const dx = x2 - x1, dy = y2 - y1, m = Math.max(Math.abs(dx), Math.abs(dy));
  if(mode === "segment" || !(m > 0)) return clipSegment(x1, y1, x2, y2, left, top, right, bottom);
  // far enough that the line's end is outside the rectangle whatever the points' place
  const k = 2 + (Math.abs(right - left) + Math.abs(bottom - top) + Math.abs(x1) + Math.abs(y1) + Math.abs(left) + Math.abs(top)) / m;
  const ax = mode === "extended" ? x1 - dx * k : x1, ay = mode === "extended" ? y1 - dy * k : y1;
  return clipSegment(ax, ay, x1 + dx * k, y1 + dy * k, left, top, right, bottom);
}

/* ---------------- item 37 part 2: the drawing kinds ---------------- */
/* Every kind the engine draws itself (js/drawings.js; its pixels: js/draw-kinds.js). `clicks`: the clicks that place
   it; `line`: a line with a price at every time it covers (an alert can follow it: item 30, alerts-model.js
   linePriceAt); `dash`: a line style can be chosen; `fill`: shaded inside. A registered type (the position, item 35)
   is not one of them. */
export const KINDS = Object.freeze(Object.assign(Object.create(null), {   // (fix round 1: no prototype, as KIND_FORM)
  trend:    { title: "Trend line", word: "trend line", clicks: 2, line: true, dash: true },
  ray:      { title: "Ray", word: "ray", clicks: 2, line: true, dash: true },
  extended: { title: "Extended line", word: "extended line", clicks: 2, line: true, dash: true },
  hline:    { title: "Price line", word: "price line", clicks: 1, line: true, dash: true },
  hray:     { title: "Horizontal ray", word: "horizontal ray", clicks: 1, line: true, dash: true },
  vline:    { title: "Vertical line", word: "vertical line", clicks: 1, dash: true },
  channel:  { title: "Parallel channel", word: "parallel channel", clicks: 3, dash: true, fill: true },
  rect:     { title: "Rectangle", word: "rectangle", clicks: 2, dash: true, fill: true },
  fib:      { title: "Fibonacci retracement", word: "Fibonacci retracement", clicks: 2, dash: true, fill: true },
  prange:   { title: "Price range", word: "price range", clicks: 2, fill: true },
  drange:   { title: "Date range", word: "date range", clicks: 2, fill: true },
  measure:  { title: "Measure", word: "measure", clicks: 2, fill: true },
  text:     { title: "Text", word: "text", clicks: 1 },
  arrow:    { title: "Arrow", word: "arrow", clicks: 2, dash: true },
}));
export const isKind = type => Object.prototype.hasOwnProperty.call(KINDS, type);
/** The kinds an alert can follow ("near a drawn line": item 30). */
export const LINE_KINDS = Object.freeze(Object.keys(KINDS).filter(k => KINDS[k].line));
export const isLineKind = type => LINE_KINDS.includes(type);
/** A drawing's anchors as points [{t (exchange-local s, null: none), p (as traded, null: none)}], in their order (a
    channel's parallel is its `dp`, not a point). [] for a type that is not a kind. */
export function pointsOf(d){
  const f = d ? KIND_FORM[d.type] : null;
  if(f === "two" || f === "channel") return [{ t: d.t1, p: d.p1 }, { t: d.t2, p: d.p2 }];
  if(f === "price") return [{ t: null, p: d.price }];
  if(f === "one") return [{ t: d.t, p: d.price }];
  if(f === "time") return [{ t: d.t, p: null }];
  return [];
}
/** The fields of a drawing of `type` with anchors `pts` (pointsOf's form; a channel's `dp` from `extra`). */
export function fieldsOf(type, pts, extra = {}){
  const f = KIND_FORM[type], a = pts[0] || {}, b = pts[1] || {};
  if(f === "two") return { t1: a.t, p1: a.p, t2: b.t, p2: b.p };
  if(f === "channel") return { t1: a.t, p1: a.p, t2: b.t, p2: b.p, dp: fin(extra.dp) ? extra.dp : 0 };
  if(f === "price") return { price: a.p };
  if(f === "one") return { t: a.t, price: a.p };
  if(f === "time") return { t: a.t };
  return {};
}
/** The patch that moves point `k` of drawing `d` to {t, p} (a null field stays). */
export function pointPatch(d, k, { t = null, p = null } = {}){
  const pts = pointsOf(d).map(x => ({ ...x }));
  if(!pts[k]) return {};
  if(t != null && pts[k].t != null) pts[k].t = t;
  if(p != null && pts[k].p != null) pts[k].p = p;
  const out = fieldsOf(d.type, pts, d), was = fieldsOf(d.type, pointsOf(d), d);
  for(const key of Object.keys(out)) if(out[key] === was[key]) delete out[key];
  return out;
}
/** Item 37 part 2: a channel's parallel (`dp`) from its third click: price `p3` at logical index `i3`, against the line
    through (i1, p1) and (i2, p2) (in bars: what the screen shows; i1 === i2: the first point's price). */
export function channelDp(p1, i1, p2, i2, p3, i3){
  if(![p1, p2, p3].every(fin)) return 0;
  const at = fin(i1) && fin(i2) && fin(i3) && i2 !== i1 ? p1 + (p2 - p1) * (i3 - i1) / (i2 - i1) : p1;
  return p3 - at;
}

/** The Fibonacci retracement's levels (plan item 37: 0, 23.6, 38.2, 50, 61.8, 78.6, 100 %). */
export const FIB_LEVELS = Object.freeze([0, 0.236, 0.382, 0.5, 0.618, 0.786, 1]);
/** The retracement levels of a move from price `p1` (its start) to `p2` (its end): [{r, price}], level 0 at the end,
    1 at the start (a level r is the move given back by r: TradingView's convention). */
export const fibLevels = (p1, p2) => fin(p1) && fin(p2) ? FIB_LEVELS.map(r => ({ r, price: p2 + (p1 - p2) * r })) : [];
/** A level's words: "61.8%". */
export const fibWord = r => `${Math.round(r * 1000) / 10}%`;

/** Item 37 part 2 (the measure, the price and date ranges, Shift+drag): what lies between two points: {change (price),
    pct (% of the first price; null at 0), bars (whole bars: the logical indexes' difference), secs (calendar time)}. */
export function measureFigures({ p1, p2, i1, i2, t1, t2 }){
  const change = fin(p1) && fin(p2) ? p2 - p1 : null;
  return { change, pct: change != null && p1 !== 0 ? change / Math.abs(p1) * 100 : null,
           bars: fin(i1) && fin(i2) ? Math.round(i2 - i1) : null, secs: fin(t1) && fin(t2) ? t2 - t1 : null };
}
const sgn = (v, s) => (v < 0 ? "-" : v > 0 ? "+" : "") + s;
/** A span of calendar time in words: "32 days", "1 day", "6h 30m", "2d 4h", "45m" (signed with "-" backwards). */
export function spanWords(secs){
  if(!fin(secs)) return "";
  const s = Math.abs(Math.round(secs)), d = Math.floor(s / DAY_S), h = Math.floor((s % DAY_S) / 3600), m = Math.floor((s % 3600) / 60);
  const neg = secs < 0 ? "-" : "";
  if(!h && !m) return `${neg}${d} ${d === 1 ? "day" : "days"}`;
  return neg + [d ? `${d}d` : "", h ? `${h}h` : "", m ? `${m}m` : ""].filter(Boolean).join(" ");
}
const DAY_S = 86400;
/** The measure's two lines of words: {price: "+12.34 (+5.67%)", time: "23 bars · 32 days"} (`fmt` formats a price). */
export function measureWords(fig, fmt = v => v.toFixed(2)){
  const price = fig.change == null ? "" : sgn(fig.change, fmt(Math.abs(fig.change))) + (fig.pct == null ? "" : ` (${sgn(fig.pct, Math.abs(fig.pct).toFixed(2))}%)`);
  const bars = fig.bars == null ? "" : `${fig.bars} ${Math.abs(fig.bars) === 1 ? "bar" : "bars"}`;
  return { price, time: [bars, spanWords(fig.secs)].filter(Boolean).join(" · ") };
}

/** Item 37 part 2, the magnet: the open, high, low or close of `bar` nearest to `price` (`price` when the bar has none). */
export function snapToBar(price, bar){
  if(!fin(price) || !bar) return price;
  let best = price, d = Infinity;
  for(const v of [bar.open, bar.high, bar.low, bar.close]) if(fin(v) && Math.abs(v - price) < d){ d = Math.abs(v - price); best = v; }
  return best;
}
/** Is the magnet on for one press: the setting, the other way round while Ctrl is held (plan item 37). */
export const magnetFor = (setting, ctrl) => !!setting !== !!ctrl;

/* ---------------- anchors as logical indexes ---------------- */
const DAY = 86400;
const isDaily = iv => iv === "1d" || iv === "1wk" || iv === "1mo";
/** Index of `bar` (a time of `times`, ascending) or -1. */
function indexOf(times, bar){
  let i = 0, j = times.length - 1;
  while(i <= j){ const m = (i + j) >> 1; if(times[m] === bar) return m; if(times[m] < bar) i = m + 1; else j = m - 1; }
  return -1;
}
const weekday = s => { const d = new Date(s * 1000).getUTCDay(); return d !== 0 && d !== 6; };
const dayStart = s => Math.floor(s / DAY) * DAY;
/** The trading calendar of `opts` (anchorIndex's): {weekends (every day trades: crypto), holidays ("us": time.js
    usMarketHolidays left out; fix round 1)}. */
const calOf = opts => opts.cal ? { weekends: !!opts.cal.weekends, holidays: opts.cal.weekends ? null : opts.cal.holidays || null }   // final audit A1: the alert's
  : { weekends: !!opts.weekends, holidays: opts.weekends ? null : opts.holidays || null };
/** Is local day `s` one with bars on calendar `cal`? */
const tradingDay = (s, cal) => cal.weekends || (weekday(s) && !(cal.holidays === "us" && isUsMarketHoliday(s)));
/** The US exchange holidays in (a, b] (local seconds). */
function holidaysIn(a, b){
  let n = 0;
  for(let y = new Date(a * 1000).getUTCFullYear(), y1 = new Date(b * 1000).getUTCFullYear(); y <= y1; y++)
    for(const h of usMarketHolidays(y)) if(h > a && h <= b) n++;
  return n;
}
/** Trading days from local midnight `a` to `b` (b >= a): the weekdays after a up to b (calendar `cal`: every day for
    crypto; the US exchanges' holidays left out for "us"). */
function daysBetween(a, b, cal){
  if(cal.weekends) return (b - a) / DAY;
  const whole = Math.floor((b - a) / DAY);
  let n = Math.floor(whole / 7) * 5;
  for(let k = Math.floor(whole / 7) * 7 + 1; k <= whole; k++) if(weekday(a + k * DAY)) n++;
  if(cal.holidays === "us") n -= holidaysIn(a, a + whole * DAY);
  return n + ((b - a) / DAY - whole);                    // a part of a day (an intraday time on a daily chart)
}
/** Local midnight `k` trading days after `a` (k < 0: before) on calendar `cal`. */
function addDays(a, k, cal){
  if(cal.weekends || k === 0) return a + k * DAY;
  let t = a, left = Math.abs(k);
  const step = k > 0 ? DAY : -DAY;
  while(left > 0){ t += step; if(tradingDay(t, cal)) left--; }
  return t;
}
const monthsOf = s => { const d = new Date(s * 1000); return d.getUTCFullYear() * 12 + d.getUTCMonth() + (d.getUTCDate() - 1) / 31; };
const monthStart = m => Date.UTC(Math.floor(m / 12), ((m % 12) + 12) % 12, 1) / 1000;
/** The D / W / M bars between two stored times `a` <= `b`. */
function barsBetween(a, b, interval, cal){
  if(interval === "1d") return daysBetween(a, b, cal);
  if(interval === "1wk") return (b - a) / (7 * DAY);
  return monthsOf(b) - monthsOf(a);
}
/* Fix round 1: intraday bars off the loaded ones are counted as SESSION bars on both sides: the bars a trading day holds
   (`slots`, from `open`, the day's first bar), times the trading days between, plus the place in the day. A future time
   of another interval (a D point dragged past the last bar: a weekday's midnight) then lands on that day's first bar,
   as a time on the bars does (time.js projectAnchor), and a point dragged a few bars past the last one on the same day
   is that many bars of the interval later. (Before: the interval's length after the bars, counting every hour of the
   nights; the bars' average spacing before them.) */
const shapes = new WeakMap();
/** How the loaded intraday bars `times` fill a day: {open (seconds after local midnight of the earliest bar), slots (the
    bars a full day holds), len (the seconds they span from the open, to the end of the latest bar), full (the full days
    it was measured on)}. Final audit A1: measured on the FULL days loaded (every day but the last one, which may still be
    forming, and the US early closes): `slots` their median count, as the chart counts bars between two anchors (Yahoo's
    extended hours: AAPL 177-180 5m bars from 04:00 to 18:55, SPY 177; 16 1h bars, 09:30 and 15:30 among them), not the
    meta's 04:00-20:00 (192: the alert's line climbed about 7% faster than the drawn one); the latest SHAPE_DAYS of them
    only (Yahoo's extended bars end at about 00:00 UTC: 19:00 New York in winter, 20:00 in summer, so a 60m history back
    into the summer held 17 bars a day where November's hold 16). Only a chart of one day so far (no full day) has its
    day widened to `session` ({open, close} seconds of the day, the chart meta's), as before. Kept per bars array.
    Final audit A3 fix round 1: `cal` (the chart's lineCalendar): when its extended-hours day follows the US seasons
    (seasonClose), a day that shows the after-hours is measured on the full days of the latest one's season only, so
    `slots`, `len` and `grid` are all one season's and alerts-model.js dayUnit reads that season from the day's end (in
    the days after a clock change the median count was the new season's while the latest end was still the old one's:
    SPY 60m to Thu 2026-11-12 measured 16 bars ending 20:00, so every winter day counted 15). Fix round 2: the season
    most of the latest SHAPE_DAYS full days are in (shapeSeason), not the latest one's. */
const SHAPE_DAYS = 10;
/** Final audit A3 fix round 1: the regular close (local seconds) of calendar `cal` when its extended-hours days of bars
    `step` long follow the US seasons (alerts-model.js dayUnit's dst: a US zone's utcEnd, bars of 5 minutes and longer
    that divide an hour), else null. */
const seasonClose = (cal, step) => !!cal && Array.isArray(cal.utcEnd) && step >= 300 && 3600 % step === 0 && fin(cal.open) && fin(cal.len) ? cal.open + cal.len : null;
/** Final audit A3 fix round 2: the US season (true: summer time) a day is measured in, from `recent` (the local midnights
    of the latest SHAPE_DAYS full days, oldest first): the season most of them are in; on a tie the latest one's when it
    holds two of them or more, else the other's. So the first day of a new season is never the measure alone: Yahoo
    leaves the day after a clock change short (Mon 2026-11-02: no 09:00 1h bar, 5m without 08:30-09:10, SPY 168 bars for
    177; Mon 2025-03-10: the 1h day from 05:00), and fix round 1, which took the latest full day's season, measured the
    next day's chart on it alone (every later day 1 1h bar or 9-12 5m bars short, the open 05:00). The old season's days
    measure the same day: dayUnit's dst gives the other season its hour. */
function shapeSeason(recent){
  const latest = isUsSummer(recent[recent.length - 1]), same = recent.filter(d => isUsSummer(d) === latest).length, other = recent.length - same;
  return same > other || (same === other && same >= 2) ? latest : !latest;
}
function dayShape(times, step, session, cal = null){
  const close = seasonClose(cal, step);
  const key = (session ? `${step}|${session.open}|${session.close}` : String(step)) + (close != null ? `|s${close}` : "");
  let own = shapes.get(times);
  if(!own){ own = new Map(); shapes.set(times, own); }
  let s = own.get(key);
  if(s) return s;
  const days = new Map();                                  // local midnight -> {n, lo, hi}
  let lastDay = null;
  for(const x of times){
    const d = dayStart(x), tod = x - d;
    let e = days.get(d); if(!e){ e = { n: 0, lo: tod, hi: tod }; days.set(d, e); }
    e.n++; if(tod < e.lo) e.lo = tod; if(tod > e.hi) e.hi = tod;
    if(lastDay == null || d > lastDay) lastDay = d;
  }
  let fullDays = [...days].filter(([d]) => d !== lastDay && !usEarlyCloses(new Date(d * 1000).getUTCFullYear()).has(d)).sort((x, y) => x[0] - y[0]);
  // final audit A3 fix round 1: the after-hours shown (a bar at or after the regular close): one season's days
  if(close != null && fullDays.length && fullDays.some(([, e]) => e.hi >= close)){
    const summer = shapeSeason(fullDays.slice(-SHAPE_DAYS).map(([d]) => d));
    fullDays = fullDays.filter(([d]) => isUsSummer(d) === summer);
  }
  fullDays = fullDays.slice(-SHAPE_DAYS);
  const full = fullDays.map(([, e]) => e);
  if(full.length){
    let lo = Infinity, hi = -Infinity;
    for(const e of full){ if(e.lo < lo) lo = e.lo; if(e.hi > hi) hi = e.hi; }
    const counts = full.map(e => e.n).sort((a, b) => a - b), slots = counts[counts.length >> 1];
    s = { open: lo, slots, len: Math.min(DAY - lo, Math.max(step, hi + step - lo)), full: full.length, grid: gridOf(times, new Set(fullDays.map(([d]) => d)), step, lo) };
  } else {
    let lo = Infinity, hi = -Infinity;
    for(const e of days.values()){ if(e.lo < lo) lo = e.lo; if(e.hi > hi) hi = e.hi; }
    let open = lo, slots = Math.round((hi - lo) / step) + 1;
    if(session && fin(session.open) && fin(session.close) && session.close > session.open && session.close <= DAY){
      open = Math.min(open, session.open);
      slots = Math.max(Math.round((hi - open) / step) + 1, Math.ceil((session.close - open) / step));
    }
    slots = Math.max(1, slots);
    s = { open, slots, len: slots * step, full: 0, grid: null };
  }
  own.set(key, s);
  return s;
}
/** Final audit A1 fix round 1: where in the day the bars of the full days `fullSet` (local midnights) of `times` are:
    the times of day at least half of those days have a bar at, as runs [start, bars] one `step` apart (drawnOn.grid),
    or null when they make one run (no gap every day has), more than GRID_MAX (a thin stock's scattered bars: the clock
    from the open then, as before) or do not start at the day's first bar `open`. SPY 5m with the extended hours: [[14400, 63], [34200, 114]] (09:15-09:25 never
    trade); 1h: [[14400, 6], [34200, 7], [57600, 3]] (09:00, then the session's 09:30). */
function gridOf(times, fullSet, step, open){
  const seen = new Map();
  for(const x of times){ const d = dayStart(x); if(fullSet.has(d)) seen.set(x - d, (seen.get(x - d) || 0) + 1); }
  const runs = [];
  for(const tod of [...seen.keys()].sort((p, q) => p - q)){
    if(seen.get(tod) * 2 < fullSet.size) continue;
    const r = runs[runs.length - 1];
    if(r && tod === r[0] + r[1] * step) r[1]++; else runs.push([tod, 1]);
  }
  return runs.length > 1 && runs.length <= GRID_MAX && runs[0][0] === open ? runs : null;
}
/** Item 37 fix round 2: how intraday bars `times` of `interval` fill a day ({open, slots, len (only when it is not
    slots x the interval: final audit A1), full}: dayShape's; `session` the chart's day hours, as anchorIndex's
    opts.session), or null for D / W / M or no bars. A line stores it (drawing-store.js drawnOn) so an alert counts the
    bars that chart counts (alerts-model.js lineClock). Final audit A3 fix round 1: `cal`, the chart's lineCalendar (a
    day of the after-hours measured on one season's days: dayShape). */
export function dayShapeOf(times, interval, session = null, cal = null){
  const step = IV_SECONDS[interval];
  if(!step || isDaily(interval) || !times || !times.length || typeof times[0] !== "number") return null;
  const s = dayShape(times, step, session, cal), out = { open: s.open, slots: s.slots };
  if(s.len !== s.slots * step) out.len = s.len;
  if(s.grid) out.grid = s.grid.map(r => [r[0], r[1]]);          // fix round 1: where the bars are, a gap every day has
  return out;
}
/** Final audit A1: the full days dayShapeOf measured its shape on (0: one day so far, widened to the session). */
export function shapeDays(times, interval, session = null, cal = null){
  const step = IV_SECONDS[interval];
  return !step || isDaily(interval) || !times || !times.length || typeof times[0] !== "number" ? 0 : dayShape(times, step, session, cal).full;
}
/** Final audit A1: the calendar an intraday projection counts on: `opts.cal` (alerts-model.js lineCalendar of the
    chart's symbol: the alert's own), else one made of anchorIndex's older opts (weekends: crypto, every day all day;
    holidays). */
const clockCal = opts => opts.cal || (opts.weekends ? { kind: "crypto", weekends: true, holidays: null, open: 0, len: DAY, ext: null, early: false, roll: false }
  : { kind: "stock", weekends: false, holidays: opts.holidays || null, open: 0, len: DAY, ext: null, early: false, roll: false });
/** The intraday unit (alerts-model.js lineUnit) bars `times` of `interval` are counted in: the chart's day for a stock
    (dayShape), the calendar's for a future, FX or crypto, as the alert of a line drawn on them counts. */
function clockUnit(times, interval, step, opts, cal){
  const sh = dayShape(times, step, opts.session, cal);
  return lineUnit({ drawnOn: { iv: interval, open: sh.open, slots: sh.slots, len: sh.len, grid: sh.grid } }, cal);
}
/** Fix round 1: the hours of the trading day of a chart's `meta` (its currentTradingPeriod, the extended hours' when
    `ext`: the bars on screen show them) as exchange-local seconds after midnight, {open, close}; null without them or
    for a session that runs past midnight (futures: their bars show their day). dayShape's `session`. `interval`: the
    chart's (fix round 2: the extended end below depends on it). */
export function sessionHours(meta, ext = false, interval = null){
  const p = meta?.currentTradingPeriod, ok = x => !!x && fin(x.start) && fin(x.end) && x.end > x.start;
  if(!p || !ok(p.regular)) return null;
  const r = p.regular, off = fin(r.gmtoffset) ? r.gmtoffset : fin(meta.gmtoffset) ? meta.gmtoffset : 0;
  // final audit A1 fix round 1: Yahoo's extended-hours bars of 5m and longer end at 00:00 UTC (19:00 New York in winter,
  // where the meta says 20:00), so a chart of one day so far is widened only that far (dayShape); fix round 2: its 1m
  // and 2m bars run to the meta's end (SPY on 2026-11-20 to 11-25: 04:00-19:59 / 19:58, 927-937 1m bars a day)
  const fine = (IV_SECONDS[interval] || Infinity) < 300;
  const post = ext && ok(p.post) ? Math.max(r.end, fine ? p.post.end : Math.min(p.post.end, Math.floor(r.start / DAY) * DAY + DAY)) : r.end;
  const a = (ext && ok(p.pre) ? p.pre.start : r.start) + off, b = post + off, day = dayStart(a);
  return b - day <= DAY ? { open: a - day, close: b - day } : null;
}
/** The logical index of stored anchor `t` (exchange-local seconds) on bars `times` of `interval`: the index of the bar
    it projects onto (time.js projectAnchor), or, off the loaded bars, extrapolated: by the trading days (D: weekdays,
    the US exchanges' holidays left out for a US stock, ETF or index; crypto every day), weeks, months, or session bars
    (intraday: the day's bars times the trading days, see dayShape). null without bars. Fractional beyond the bars (a
    time between two bars to come). `opts`: rollWeekend (projectAnchor's), weekends (a market open every day: crypto),
    holidays ("us": time.js holidayCalendar), session ({open, close}: the day's hours, seconds after local midnight). */
export function anchorIndex(t, times, interval, opts = {}){
  if(!fin(t) || !times || !times.length) return null;
  const bar = projectAnchor(t, times, interval, { rollWeekend: !!opts.rollWeekend });
  if(bar != null){ const i = indexOf(times, bar); if(i >= 0) return i; }
  const n = times.length, first = toLocalEpoch(times[0]), last = toLocalEpoch(times[n - 1]);
  if(first == null || last == null || typeof times[0] !== (isDaily(interval) ? "string" : "number")) return null;
  const cal = calOf(opts);
  if(isDaily(interval)){
    if(t < first) return -barsBetween(t, first, interval, cal);
    if(t > last) return n - 1 + barsBetween(last, t, interval, cal);
    return null;                                          // inside the bars but on none (cannot happen: projectAnchor finds one)
  }
  // final audit A1: intraday by the alert's own clock (alerts-model.js lineClock): the chart's day of bars, the US
  // exchanges' early closes, a future's trade dates (23 hours from the evening before, its holidays out)
  const step = IV_SECONDS[interval] || 60, kc = clockCal(opts), u = clockUnit(times, interval, step, opts, kc);
  if(t > last) return n - 1 + lineBarsAfter(last, t, kc, u);   // fix round 1: the next day's first bar one after the last bar at least
  if(t < first){ const o = dayStart(t); return -(lineClock(first, o, kc, u) - lineClock(t, o, kc, u)) || 0; }
  return null;
}
/** The stored anchor (exchange-local seconds) logical index `i` stands for on bars `times` of `interval`: a loaded bar's
    time (whole indexes, rounded), or beyond them the time `anchorIndex` maps back to `i` (so a point dragged past the
    last bar keeps its place). null without bars. */
export function indexTime(i, times, interval, opts = {}){
  if(!fin(i) || !times || !times.length) return null;
  const n = times.length, k = Math.round(i);
  if(k >= 0 && k <= n - 1) return toLocalEpoch(times[k]);
  const first = toLocalEpoch(times[0]), last = toLocalEpoch(times[n - 1]);
  if(first == null || last == null) return null;
  const from = k > 0 ? last : first, by = k > 0 ? k - (n - 1) : k, cal = calOf(opts);
  if(interval === "1d") return addDays(from, by, cal);
  if(interval === "1wk") return from + by * 7 * DAY;
  if(interval === "1mo") return monthStart(Math.round(monthsOf(from)) + by);
  // intraday: `by` bars from the loaded bar on the alert's clock (final audit A1: alerts-model.js lineTimeAfter, the
  // inverse of anchorIndex's lineClock)
  const step = IV_SECONDS[interval] || 60, kc = clockCal(opts);
  return Math.round(lineTimeAfter(from, by, kc, clockUnit(times, interval, step, opts, kc)));
}

/* ---------------- the history ---------------- */
export const HISTORY_LIMIT = 50;
const clone = d => d == null ? null : JSON.parse(JSON.stringify(d));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** What changed from list `a` to list `b` of one symbol, by drawing id: [{id, before, after, index}] (before null: added,
    after null: removed; index: its place in `a`, or in `b` for one added). Copies, so later edits do not reach them. */
export function diffLists(a, b){
  const A = new Map((a || []).filter(Boolean).map((d, i) => [d.id, { d, i }]));
  const B = new Map((b || []).filter(Boolean).map((d, i) => [d.id, { d, i }]));
  const ops = [];
  for(const [id, { d, i }] of A){
    const y = B.get(id);
    if(!y) ops.push({ id, before: clone(d), after: null, index: i });
    else if(!same(d, y.d)) ops.push({ id, before: clone(d), after: clone(y.d), index: i });
  }
  for(const [id, { d, i }] of B) if(!A.has(id)) ops.push({ id, before: null, after: clone(d), index: i });
  return ops;
}
/** List `list` with `ops` undone (dir < 0) or done again (dir > 0), as a new list. By id, so the symbol's other
    drawings (changed meanwhile here or in another window) stay as they are: a change or a removal of a drawing that is
    gone by now is skipped; one put back lands at its old place (in that place's order).
    Fix round 1: a drawing put back whose id another drawing has by now (given out by another window, which does not
    know this one's history) never takes that one's place: it is put back under `opts.freshId()` (none: skipped), and
    `opts.renamed(oldId, newId)` is told, so the history's other entries follow it (renameEntry); a change whose id
    is held by a drawing of another type is skipped as one of a drawing that is gone (fix round 2: a removal too). */
export function applyOps(list, ops, dir, { freshId = null, renamed = null } = {}){
  let out = (list || []).slice();
  const want = op => dir < 0 ? op.before : op.after, had = op => dir < 0 ? op.after : op.before;
  const ins = [];
  for(const op of ops || []){
    const w = want(op), i = out.findIndex(d => d && d.id === op.id);
    if(w == null){ if(i >= 0 && out[i].type === had(op)?.type) out.splice(i, 1); continue; }
    if(had(op) == null){                                   // removed then (or added now): back at its place
      if(i < 0) ins.push({ op, id: op.id });
      else if(!same(out[i], w) && freshId){ const id = freshId(); if(id) ins.push({ op, id }); }   // its id is another's now
      continue;
    }
    if(i >= 0 && out[i].type === w.type) out[i] = clone(w);
  }
  for(const { op, id } of ins.sort((x, y) => x.op.index - y.op.index)){
    const d = clone(want(op));
    if(id !== op.id){ d.id = id; renamed?.(op.id, id); }
    out.splice(Math.min(op.index, out.length), 0, d);
  }
  return out;
}
/** History entry `e`'s changes now about drawing `to` where they named drawing `from` (applyOps put it back under a new
    id). True when one did. */
export function renameEntry(e, from, to){
  let hit = false;
  for(const op of e?.ops || []){
    if(op.id !== from) continue;
    op.id = to; hit = true;
    for(const side of [op.before, op.after]) if(side && side.id === from) side.id = to;
  }
  return hit;
}
/** Every symbol's undo and redo stacks: entry = {label, ops, ...} (whatever the caller keeps; ops as diffLists gives).
    Fix round 2: push stamps `entry.n`, its place in the order the entries were made (rename's `about`). */
export function createHistory(limit = HISTORY_LIMIT){
  const stacks = new Map();
  let made = 0;
  const of = sym => { let s = stacks.get(sym); if(!s){ s = { undo: [], redo: [] }; stacks.set(sym, s); } return s; };
  return {
    /** A new action on `sym`: on top of its undo stack (the oldest goes past `limit`); what was undone can no longer be redone. */
    push(sym, entry){ const s = of(sym); entry.n = ++made; s.undo.push(entry); while(s.undo.length > limit) s.undo.shift(); s.redo.length = 0; return entry; },
    /** Take the last action of `sym` to undo (it moves to the redo stack), or null. */
    undo(sym){ const s = of(sym), e = s.undo.pop() || null; if(e) s.redo.push(e); return e; },
    redo(sym){ const s = of(sym), e = s.redo.pop() || null; if(e) s.undo.push(e); return e; },
    /** Fix round 1: every drawing id the stacks of every symbol name (never to be given to a new drawing: an Undo may put
        that one back by its id). */
    ids(){ const out = new Set(); for(const s of stacks.values()) for(const e of [...s.undo, ...s.redo]) for(const op of e?.ops || []) out.add(op.id); return out; },
    /** Fix round 1: `sym`'s entries name drawing `to` where they named `from` (renameEntry): entry `about` (when given;
        its replay `dir` put that drawing back under the new id) itself, then fix round 2: only the entries about THAT
        drawing: those made before it when it was undone (dir < 0: it had deleted the drawing), those made after it when
        it was done again (dir > 0: it had drawn it). The others that name `from` were made while another window's
        drawing held that id (a recolour of it after our deletion): they stay that drawing's. No `about`: every entry. */
    rename(sym, from, to, { about = null, dir = 0 } = {}){
      const s = of(sym), mine = e => !about || e === about || (dir < 0 ? e.n < about.n : e.n > about.n);
      for(const e of [...s.undo, ...s.redo]) if(mine(e)) renameEntry(e, from, to);
      if(about) renameEntry(about, from, to);              // also when its toast took it out of the stacks
    },
    /** Take `entry` out of `sym`'s undo stack wherever it is (an Undo toast of an older action): true when it was there. */
    take(sym, entry){ const s = of(sym), i = s.undo.indexOf(entry); if(i < 0) return false; s.undo.splice(i, 1); s.redo.length = 0; return true; },
    has: (sym, entry) => of(sym).undo.includes(entry),
    sizes: sym => ({ undo: of(sym).undo.length, redo: of(sym).redo.length }),
    peek: sym => { const u = of(sym).undo; return u[u.length - 1] || null; },
    peekRedo: sym => { const r = of(sym).redo; return r[r.length - 1] || null; },
    clear(){ stacks.clear(); },
  };
}

/* ---------------- words ---------------- */
const TYPE_WORDS = Object.assign(Object.create(null), Object.fromEntries(Object.entries(KINDS).map(([k, v]) => [k, v.word])));
/** A text label's text on one line, at most `n` characters ("…" when cut). */
export const textExcerpt = (s, n = 32) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1).trimEnd() + "…" : t; };
/** A drawing's name, lower case, for the toasts and the menus ("trend line", "price line at 174.12"); `fmt(price)`
    formats a price, `own(d)` names a type of another module (the position: "long position at 140.00").
    Item 37 part 2: "horizontal ray at 174.12", "text “Breakout”", the others by their kind. */
export function drawingWords(d, { fmt = p => String(p), own = null } = {}){
  if(!d) return "drawing";
  if(own) return own(d);
  if(d.type === "hline") return `price line at ${fmt(d.price)}`;
  if(d.type === "hray" && fin(d.price)) return `horizontal ray at ${fmt(d.price)}`;
  if(d.type === "text" && d.text) return `text “${textExcerpt(d.text, 24)}”`;
  return TYPE_WORDS[d.type] || "drawing";
}
/** The object list's title of a drawing: "Trend line", "Price line", or `own` for another type. Item 37 part 2: its
    kind's title (KINDS). */
export const drawingTitle = (d, own = null) => { const w = own || KINDS[d?.type]?.title || TYPE_WORDS[d?.type] || "drawing"; return w.charAt(0).toUpperCase() + w.slice(1); };
/** The object list's detail of a trend line: its two days ("2026-09-02 → 2026-11-03"); intraday anchors with the time. */
export function trendSpan(d){
  if(!d || !fin(d.t1) || !fin(d.t2)) return "";
  const at = t => t % DAY === 0 ? dateStr(t) : `${dateStr(t)} ${new Date(t * 1000).toISOString().slice(11, 16)}`;
  return `${at(d.t1)} → ${at(d.t2)}`;
}
/** A copy of `d` (Ctrl+D, Duplicate) for symbol store `nextId`, its prices moved by `dp` (so it is not hidden under the
    first one). */
export function duplicateOf(d, id, dp = 0){
  const c = clone(d); c.id = id;
  delete c.locked;                                         // a copy is to be moved
  if(!fin(dp) || dp === 0) return c;
  if(c.type === "hline") c.price = c.price + dp;
  else if(c.type === "trend"){ c.p1 += dp; c.p2 += dp; }
  else if(isKind(c.type)){                                 // item 37 part 2: every price anchor (a vertical line has none)
    const pts = pointsOf(c).map(x => ({ t: x.t, p: x.p == null ? null : x.p + dp }));
    Object.assign(c, fieldsOf(c.type, pts, c));
  }
  return c;
}
