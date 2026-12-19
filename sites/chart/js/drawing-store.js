/* ---------------- drawings storage model (pure, no DOM) ----------------
   Item 5: drawings are stored per SYMBOL, shaped exactly like the `drawings` object of the
   schema-2 user data (plan 4.3), so item 10 can lift `cd.drawings` as is:
     { "AAPL": [ {id, type:"hline", price, color}, {id, type:"trend", t1, p1, t2, p2},
                 {id, type:"position", side, t, t1, t2, entry, stop, target} ] }   (item 35: risk-model.js)
   Anchors t1/t2 are exchange-local epoch seconds (see projectAnchor in time.js). A drawing may
   carry `tf: "all" | "this:<interval>"` (absent = "all"); item 37 sets it (the drawing toolbar, its menu) and adds
   the style fields of cleanStyle below.

   Before item 5 the store was keyed "SYM|interval" with daily anchors as "YYYY-MM-DD" labels and
   intraday anchors shifted by the constant meta.gmtoffset of the moment they were saved.
   migrateDrawings() folds those lists into the per-symbol form once. Anchors that need the
   symbol's time zone (and, when the save offset is in doubt, real bars of their original
   interval) keep a transient `legacyIv` field until fixLegacyDrawings() resolves them on a
   later load of that symbol. */
import { dateStr, dayToEpoch, toLocalEpoch, makeOffsetResolver, IV_SECONDS } from "./time.js";
import { cleanPosition } from "./risk-model.js";

/* The `color` stored with a horizontal line (user data, kept as it is in saved documents). Item 37:
   a drawing's own colour is its `color`; this value (or none) means "the theme's drawing colour"
   (the token --draw, item 42), so every line saved before item 37 keeps following the theme. */
export const DRAW_COLOR = "#2962ff";
export const HLINE_TOL = 1e-4;            // 0.01 %: hlines closer than this are one line
const DAILY = ["1d", "1wk", "1mo"];

/* Item 37: what a drawing may carry besides its geometry (all optional; absent = the default):
     color  "#rrggbb" (DRAW_COLOR or none: the theme's drawing colour)
     width  1 | 2 | 3 | 4 (px; none: the type's own, drawing-model.js defaultWidth)
     style  "solid" | "dashed" | "dotted"
     locked true (it can be selected, not moved), hidden true (not drawn, kept, listed)
     tf     "all" | "this:<interval>" (item 5) */
export const DRAW_WIDTHS = Object.freeze([1, 2, 3, 4]);
export const DRAW_STYLES = Object.freeze(["solid", "dashed", "dotted"]);
const HEX = /^#[0-9a-f]{6}$/i;
export const isDrawColor = c => typeof c === "string" && HEX.test(c);
/** Is stored colour `c` "the theme's drawing colour" (none, or the old default)? */
export const isThemeColor = c => !c || String(c).toLowerCase() === DRAW_COLOR;
/** A copy of `d` with its item-37 fields checked: a value that is not one of the allowed ones is dropped
    (a damaged or hand-edited file can never put markup or a script into a colour). */
export function cleanStyle(d){
  const out = { ...d };
  if("color" in out && !isDrawColor(out.color)) delete out.color;
  if("width" in out && !DRAW_WIDTHS.includes(out.width)) delete out.width;
  if("style" in out && !DRAW_STYLES.includes(out.style)) delete out.style;
  for(const k of ["locked", "hidden"]) if(k in out && out[k] !== true) delete out[k];
  if("tf" in out && !(out.tf === "all" || (typeof out.tf === "string" && /^this:[0-9a-z]{1,6}$/i.test(out.tf)))) delete out.tf;
  if("drawnOn" in out){ const on = cleanDrawnOn(out.drawnOn); if(on) out.drawnOn = on; else delete out.drawnOn; }
  // item 39 part 2: the layout cell it was drawn in while the drawing sync was off (cells-model.js CELL_IDS)
  if("cell" in out && !(typeof out.cell === "string" && /^(main|c[2-4])$/.test(out.cell))) delete out.cell;
  return out;
}

/* Item 37 fix round 2: what a line an alert can follow (trend line, ray, extended line, horizontal ray) was last placed
   or moved on, `drawnOn`, so the alert follows the line as the chart drew it (alerts-model.js linePriceAt):
     iv     the interval of its bars ("5m", "1d", ...): the line climbs by bars of it
     open, slots   intraday: how that chart's bars filled a day (drawing-model.js dayShapeOf: the first bar's time of
            day, seconds after local midnight, and the bars a day holds: the regular session's, or the extended hours'
            when they were shown)
     len    final audit A1: the seconds those bars span from `open` (the end of the latest bar of a full day), when it
            is not slots x the interval (Yahoo's extended hours: 177-180 5m bars from 04:00 to 19:00; 16 1h bars over
            15 hours)
     grid   final audit A1 fix round 1: where in the day those bars are, when a gap every full day had breaks them
            (2 to GRID_MAX runs [start (seconds after local midnight), bars], one bar a step apart; the first starts at
            `open`): SPY's extended 5m day [[14400, 63], [34200, 114]] (09:15-09:25 never trade), the 1h extended day
            [[14400, 6], [34200, 7], [57600, 3]] (04:00-09:00, the session's 09:30-15:30, then 16:00-18:00)
     log    true: on a logarithmic price scale (the line is straight in log price)
     f1, f2 the dividend factors its anchors were drawn with (total-return bars; absent: 1)
     fd     final audit A1: drawn with total return: the day ("YYYY-MM-DD") of the latest data those factors are
            relative to; a dividend that goes ex after it lowers the anchors on or before that day (alerts-model.js
            factorSince / lineGains / lineFactors)
     n      final audit A1 fix round 2: a two-point line's bars from its first anchor to its second as that chart
            counted them (its logical indexes: negative when the second is earlier; a fraction off the loaded bars), so
            its alert climbs by the chart's bars between the anchors where Yahoo left bars out on some days only
            (AAPL's scattered pre-market: alerts-model.js linePriceAt)
   Written by the drawing engine (drawings.js drawnOnFor); a value that is not one of these is dropped. */
export const DRAWN_IVS = Object.freeze([...Object.keys(IV_SECONDS), ...DAILY]);
export const GRID_MAX = 8;
/** Final audit A1 fix round 2: the largest drawnOn.n kept (bars between two anchors: 40 years of 1m bars is below). */
export const N_MAX = 1e7;
/** Final audit A1 fix round 1: drawnOn.grid checked (runs of bars of `step` s from `open`), a clean copy, or null. */
function cleanGrid(g, open, step){
  if(!Array.isArray(g) || g.length < 2 || g.length > GRID_MAX) return null;
  let prev = null, total = 0;
  for(const r of g){
    if(!Array.isArray(r) || r.length !== 2 || !Number.isInteger(r[0]) || !Number.isInteger(r[1]) || r[1] < 1) return null;
    if(prev ? r[0] <= prev[0] + (prev[1] - 1) * step : r[0] !== open) return null;   // after the run before's last bar
    if(r[0] + r[1] * step > 86400) return null;
    total += r[1]; prev = r;
  }
  return total <= Math.ceil(86400 / step) ? g.map(r => [r[0], r[1]]) : null;
}
/** A stored `drawnOn` checked: a clean copy, or null when it is unusable (no interval of DRAWN_IVS). */
export function cleanDrawnOn(on){
  if(!on || typeof on !== "object" || Array.isArray(on) || !DRAWN_IVS.includes(on.iv)) return null;
  const out = { iv: on.iv }, step = IV_SECONDS[on.iv];
  if(step && Number.isInteger(on.open) && on.open >= 0 && on.open < 86400 && Number.isInteger(on.slots) && on.slots >= 1 && on.slots <= Math.ceil(86400 / step)){
    out.open = on.open; out.slots = on.slots;
    if(Number.isInteger(on.len) && on.len >= step && on.open + on.len <= 86400 && on.len !== on.slots * step) out.len = on.len;
    const grid = cleanGrid(on.grid, on.open, step);
    if(grid) out.grid = grid;
  }
  if(on.log === true) out.log = true;
  for(const k of ["f1", "f2"]) if(finite(on[k]) && on[k] > 0 && on[k] <= 1000 && on[k] !== 1) out[k] = on[k];
  if(typeof on.fd === "string" && /^\d{4}-\d{2}-\d{2}$/.test(on.fd)) out.fd = on.fd;
  if(finite(on.n) && on.n !== 0 && Math.abs(on.n) <= N_MAX) out.n = on.n;          // fix round 2: the bars between the anchors
  return out;
}

/* Item 37 part 2: the stored form of every engine kind (what its anchors are; js/drawing-model.js KINDS says the rest):
     "two"     t1, p1, t2, p2   two points (trend, ray, extended line, rectangle, Fibonacci, the ranges, measure, arrow)
     "channel" t1, p1, t2, p2, dp   a line and its parallel `dp` higher (as traded; dp < 0: below)
     "price"   price            a horizontal line (no time)
     "one"     t, price         one point (horizontal ray, text label: also `text`)
     "time"    t                a vertical line (no price)
   Times are exchange-local epoch seconds (item 5), prices as traded (item 17). */
export const KIND_FORM = Object.freeze(Object.assign(Object.create(null), {   // (fix round 1: no prototype: a type "constructor" is none)
  trend: "two", ray: "two", extended: "two", rect: "two", fib: "two", prange: "two", drange: "two", measure: "two", arrow: "two",
  channel: "channel", hline: "price", hray: "one", text: "one", vline: "time",
}));
/** The longest text label (characters). */
export const TEXT_MAX = 500;
/* control characters except the tab and the line feed */
const TEXT_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
/** A text label's text as stored: plain text, "\n" line ends, no control characters, no blank lines before it or
    space after it, at most TEXT_MAX characters (never half a surrogate pair); "" when there is none. */
export function cleanLabelText(s){
  let t = String(s ?? "").replace(/\r\n?|[\u2028\u2029]/g, "\n").replace(TEXT_CONTROL, "");
  t = t.replace(/^(?:[^\S\n]*\n)+/, "").trimEnd();
  if(t.length > TEXT_MAX){
    t = t.slice(0, TEXT_MAX);
    const c = t.charCodeAt(t.length - 1);
    if(c >= 0xd800 && c <= 0xdbff) t = t.slice(0, -1);
    t = t.trimEnd();
  }
  return t;
}
/** Item 37 part 2: a stored drawing of an engine kind with its anchors checked (finite numbers; a text label with its
    text): a copy (cleanStyle's too), or null when it is unusable. */
function cleanKind(d){
  const f = KIND_FORM[d.type];
  const ok = k => finite(d[k]);
  if(f === "two" && !["t1", "p1", "t2", "p2"].every(ok)) return null;
  if(f === "channel" && !["t1", "p1", "t2", "p2", "dp"].every(ok)) return null;
  if(f === "one" && !(ok("t") && ok("price"))) return null;
  if(f === "time" && !ok("t")) return null;
  const c = cleanStyle(d);
  if(d.type === "text"){
    const t = cleanLabelText(d.text);
    if(!t.trim()) return null;
    c.text = t;
  }
  return c;
}

export const isLegacyKey = k => typeof k === "string" && k.includes("|");

/** Should drawing `d` show on a chart of `interval`? */
export function visibleOn(d, interval){
  const tf = d && d.tf;
  return !tf || tf === "all" || tf === "this:" + interval;
}

/** The number of drawing id `id` ("d12": 12; 0 for anything else). */
export const idNum = id => { const m = /^d(\d+)$/.exec(typeof id === "string" ? id : ""); return m ? +m[1] : 0; };
/** Item 37 fix round 2: the highest drawing number given out so far, as the document keeps it (`doc.drawSeq`, a
    top-level number synced with the rest of it, so every window and every reload knows it), or 0. A window that does
    not know another one's undo history then still never gives a new drawing the id of one deleted there (whose Undo
    would act on the new one). */
export const drawSeqOf = doc => { const n = doc && typeof doc === "object" ? doc.drawSeq : null; return Number.isSafeInteger(n) && n > 0 ? n : 0; };
/** The highest id number of the drawings in `list`. */
export const highestIdNum = list => { let n = 0; for(const d of Array.isArray(list) ? list : []) n = Math.max(n, idNum(d && d.id)); return n; };
/** Next free "d<n>" id over the whole store (ids are unique across symbols). Item 37 fix round 1: and past every id of
    `taken` (ids still referred to although their drawing is gone: the undo history's, an alert's line), so a drawing
    deleted and then put back by an Undo never finds its id given to another one meanwhile. */
export function nextId(store, taken = []){
  let n = 0;
  for(const list of Object.values(store || {})) n = Math.max(n, highestIdNum(list));
  for(const id of taken || []) n = Math.max(n, idNum(id));
  return "d" + (n + 1);
}

const sameLevel = (a, b, tol = HLINE_TOL) => Math.abs(a - b) <= tol * Math.max(Math.abs(a), Math.abs(b));

/** Old label -> exchange-local epoch of the bar it meant. Old W labels of rows stamped at local
    midnight in a negative-offset zone read Sunday (the week starting the NEXT day); old M labels
    read the last day of the previous month (they belong to the FOLLOWING month). */
export function legacyAnchor(t, iv){
  if(typeof t === "string"){
    let e = dayToEpoch(t); if(e == null) return null;
    const d = new Date(e * 1000);
    if(iv === "1wk" && d.getUTCDay() === 0) e += 86400;
    if(iv === "1mo" && d.getUTCDate() !== 1){
      const next = new Date(e * 1000 + 86400000);
      if(next.getUTCDate() === 1) e += 86400;          // last day of a month -> the 1st of the next
    }
    return e;
  }
  return toLocalEpoch(t);
}

/** Add `d` to `list` unless it duplicates one already there (hlines within 0.01 %, identical
    trend lines). Returns true when added. */
function addUnique(list, d){
  if(d.type === "hline"){ if(list.some(x => x.type === "hline" && sameLevel(x.price, d.price))) return false; }
  else if(list.some(x => x.type === "trend" && x.t1 === d.t1 && x.p1 === d.p1 && x.t2 === d.t2 && x.p2 === d.p2)) return false;
  list.push(d); return true;
}

const finite = Number.isFinite;
/** A clean copy of a current-format drawing, or null when it is unusable. */
function cleanDrawing(d){
  if(!d || typeof d !== "object") return null;
  if(d.type === "hline"){ if(!finite(d.price)) return null; const c = cleanStyle(d); c.color = c.color || DRAW_COLOR; return c; }
  if(d.type === "trend") return finite(d.t1) && finite(d.t2) && finite(d.p1) && finite(d.p2) ? cleanStyle(d) : null;
  if(d.type === "position"){ const c = cleanPosition(d); return c && cleanStyle(c); }   // item 35: the Long / Short position tool
  if(KIND_FORM[d.type]) return cleanKind(d);           // item 37 part 2: the new tools' anchors checked
  return cleanStyle(d);                                // a type of a later version: kept, its style fields checked
}

/** One-time migration of the raw `cd.drawings` value. Returns {store, changed, migrated}:
    `store` is per-symbol, `changed` says whether it differs from the input (write it back),
    `migrated` counts drawings taken over from "SYM|interval" lists. Idempotent. */
export function migrateDrawings(raw){
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const out = {};
  let changed = src !== raw, migrated = 0;
  // current-format lists first, so their ids and order win
  for(const [k, list] of Object.entries(src)){
    if(isLegacyKey(k)) continue;
    if(!Array.isArray(list)){ changed = true; continue; }
    const kept = [];
    for(const d of list){
      const c = cleanDrawing(d);
      if(c){ kept.push(c); if(d && typeof d === "object" && Object.keys(d).some(k => !(k in c))) changed = true; }   // item 37: a bad style field dropped
      else changed = true;
    }
    if(kept.length) out[k] = kept; else changed = true;
  }
  const legacy = Object.entries(src).filter(([k]) => isLegacyKey(k));
  if(legacy.length) changed = true;
  let n = idNum(nextId(out)) - 1;
  for(const d of Object.values(out).flat()) if(!d.id){ d.id = "d" + (++n); changed = true; }
  for(const [k, list] of legacy){
    const cut = k.lastIndexOf("|"), sym = k.slice(0, cut), iv = k.slice(cut + 1);
    if(!sym || !Array.isArray(list)) continue;
    const dest = out[sym] || [];
    for(const d of list){
      if(!d || typeof d !== "object") continue;
      let m = null;
      if(d.type === "hline" && finite(d.price)) m = { id: "", type: "hline", price: d.price, color: DRAW_COLOR };
      else if(d.type === "trend" && finite(d.p1) && finite(d.p2)){
        const t1 = legacyAnchor(d.t1, iv), t2 = legacyAnchor(d.t2, iv);
        if(t1 == null || t2 == null) continue;
        m = { id: "", type: "trend", t1, p1: d.p1, t2, p2: d.p2 };
        // D labels (local-midnight instruments) and intraday anchors need the bars to correct
        if(iv === "1d" || !DAILY.includes(iv)) m.legacyIv = iv;
      }
      if(m && addUnique(dest, m)){ m.id = "d" + (++n); migrated++; }
    }
    if(dest.length) out[sym] = dest;
  }
  return { store: out, changed, migrated };
}

/* ---------- legacy anchors, corrected against the loaded bars of their own interval ---------- */

/** Offsets (seconds) the old code may have used as its constant meta.gmtoffset when the drawing
    was saved: the save happened after the newest anchor's bar and before `now`, so only the
    zone's offsets over that window are possible. Most recent first. */
export function saveOffsets(newestTs, ctx){
  const g = finite(ctx.gmtoffset) ? ctx.gmtoffset : 0;
  if(!ctx.tz || !finite(newestTs) || !finite(ctx.now)) return [g];
  const lo = Math.min(newestTs, ctx.now);
  const r = makeOffsetResolver([lo, ctx.now], ctx.tz, g);
  const offs = [r(ctx.now), ...r.transitions.map(x => x[1]).reverse(), r(lo)];
  return [...new Set(offs.filter(finite))];
}

/** Correct one migrated trend line (`d.legacyIv` set). ctx = {interval, bars:[{time, ts}], tz,
    gmtoffset, now} of the symbol's current load. Returns the corrected drawing (without
    legacyIv), or null when nothing applies yet (the line stays as is and still marked).
    The old code shifted every anchor of a line by the SAME constant offset G (the one in force
    when the line was saved), so G is chosen once per line, never per anchor:
      Intraday: old anchor A = ts + G; under G the anchor means the instant ts = A - G.
      Daily: the old label was dateStr(ts + G); under G it means the bar whose ts reads that way.
    Intraday with only one possible G (saveOffsets; no clock change between the newest anchor
    and now): the save offset is certain and no bars are needed, so the line is corrected on
    any load of the symbol, at any interval: A -> (A - G) + zone offset at (A - G). This matters
    for 1m/5m/15m lines, whose own bars (5 days at most) are soon never loaded again.
    Otherwise (two possible G, or a daily label) only bars of the line's own interval decide.
    For each possible G an anchor is "exact" when such a bar is loaded, "inside" when A - G
    (intraday) / the label (daily) falls within the loaded bars but hits none (then the nearest
    bar by ts, or the label kept as is), else "outside". An offset that puts either anchor
    outside the loaded bars cannot be ruled out (an anchor one bar before the first loaded bar
    can be outside under the true G yet exact under the other), so then nothing changes.
    When every G resolves both anchors, the ones with the most exact anchors win. If they
    disagree (the save time is unknowable, e.g. both anchors before a clock change that happened
    before or after the save), the offset in force at the anchors themselves is used, which
    leaves exact anchors unchanged: a line saved before the change was already right.
    All or nothing: the line is left untouched and still marked until a load where every
    candidate G resolves both anchors; then it is fixed exactly once. */
export function fixLegacyTrend(d, ctx){
  if(!d || d.type !== "trend" || !d.legacyIv) return null;
  const intraday = !DAILY.includes(d.legacyIv);
  const g0 = finite(ctx.gmtoffset) ? ctx.gmtoffset : 0;
  const newest = Math.max(d.t1, d.t2) - g0;
  const offs = saveOffsets(newest, ctx);
  if(intraday && ctx.tz && offs.length === 1){           // save offset certain: no bars needed
    const g = offs[0], zone = makeOffsetResolver([], ctx.tz, g0);
    const fix = A => { const ts = A - g; return ts + zone(ts); };
    const out = { ...d, t1: fix(d.t1), t2: fix(d.t2) };
    delete out.legacyIv;
    return out;
  }
  if(d.legacyIv !== ctx.interval) return null;
  const bars = ctx.bars || []; if(!bars.length) return null;
  const first = bars[0].ts, last = bars[bars.length - 1].ts;
  const byTs = intraday ? new Map(bars.map(b => [b.ts, b])) : null;
  // one anchor under one offset -> {t, exact} or null (outside the loaded bars)
  const resolve = (A, g) => {
    if(intraday){
      const ts = A - g, b = byTs.get(ts);
      if(b) return { t: b.time, exact: true };
      if(ts < first || ts > last) return null;
      let best = bars[0];
      for(const x of bars) if(Math.abs(x.ts - ts) < Math.abs(best.ts - ts)) best = x;
      return { t: best.time, exact: false };
    }
    const label = dateStr(A), b = bars.find(x => dateStr(x.ts + g) === label);
    if(b) return { t: toLocalEpoch(b.time), exact: true };
    if(label < dateStr(first + g) || label > dateStr(last + g)) return null;
    return { t: A, exact: false };
  };
  const fits = [];
  for(const g of offs){
    const a = resolve(d.t1, g), b = resolve(d.t2, g);
    if(!a || !b) return null;                          // this G cannot be ruled out: decide later
    fits.push({ g, t1: a.t, t2: b.t, score: a.exact + b.exact });
  }
  const top = Math.max(...fits.map(f => f.score));
  const best = fits.filter(f => f.score === top);
  const own = makeOffsetResolver([], ctx.tz, g0)(newest);   // offset in force at the newest anchor
  const pick = best.every(f => f.t1 === best[0].t1 && f.t2 === best[0].t2) ? best[0]
             : best.find(f => f.g === own) || best[0];
  const out = { ...d, t1: pick.t1, t2: pick.t2 };
  delete out.legacyIv;
  return out;
}

/** Apply fixLegacyTrend to every drawing of a symbol's list. Returns {list, changed}. */
export function fixLegacyDrawings(list, ctx){
  let changed = false;
  const out = (list || []).map(d => { const f = fixLegacyTrend(d, ctx); if(f){ changed = true; return f; } return d; });
  return { list: out, changed };
}
