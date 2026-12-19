/* ---------------- item 37 part 2: the drawing kinds on the screen ----------------
   What each kind of drawing the engine draws itself (js/drawings.js) looks like and where it can be pressed: its screen
   geometry from its anchors, its pixels on the overlay canvas, its handles, what a press on it is, what a drag of a
   handle or of the whole drawing makes of it. The engine hands every function an environment `E` for one chart:
     E.W, E.H        the plot's size (CSS px; not finite: nothing is clipped or extended, a test page)
     E.pt(t, p)      a stored anchor on the pane: {x, y, f (its dividend factor), bar} | null (drawings.js anchorPoint)
     E.tx(t)         the x of a time (a vertical line) | null
     E.py(p)         the y of a price, no factor (a horizontal line has no bar) | null
     E.toY(P)        the y of a price as drawn | null;   E.toP(y) the price as drawn at y | null
     E.idx(t)        the logical index of a time (bars) | null
     E.fmt(P)        a price in words;   E.when(t) a time in words ("2026-11-20", "2026-11-20 14:30")
     E.pal           the palette (theme.js);   E.boxes   Map id -> what a text label's box was measured as
   A kind:
     geom(E, d) -> g | null                    where it is now (g.p: its anchors on the pane), null: it cannot be placed
     paint(ctx, E, d, g, look)                 look = {ink, lw, own (a colour of its own), sel, hov, preview}
     marks(E, d, g) -> [[x, y, part, press = true, axis = "xy"]]   its handles (press false: drawn, never pressed)
     body(E, d, g, x, y, tol) -> {dist, axis?, cls?, y0?, x0?} | null   a press on the drawing itself
     drag(E, d, g, part, dx, dy, at) -> patch | null    a handle dragged by (dx, dy) px
     move(E, d, g, dx, dy, at, snap) -> patch | null    the whole drawing dragged
     visible(E, d, g) -> bool                  some of it is in the plot
   at(x, y, snap) -> {t, p, P} | null: the anchor a pane point stands for (t null for x null, p / P null for y null;
   p as traded, P as drawn; the magnet's bar price when `snap`; drawings.js). Geometry and words that need no canvas are
   drawing-model.js's (tested in Node). Item 41 ports nothing here: it is canvas 2D on the app's own overlay. */
import { lineIn, distToSegment, clipSegment, fibLevels, fibWord, measureFigures, measureWords, TEXT_SIZES } from "./drawing-model.js";

const fin = Number.isFinite;
const FONT = '-apple-system,"Segoe UI",system-ui,Roboto,sans-serif';
const LABEL_H = 17;
const bounded = E => fin(E.W) && fin(E.H);
/** Segment / ray / extended line through two screen points as drawn: clipped to the plot (with a margin), or as it is
    when the plot's size is not known. */
function lineSeg(E, a, b, mode){
  if(!bounded(E) || ![a.x, a.y, b.x, b.y].every(fin)) return [a.x, a.y, b.x, b.y];
  return lineIn(a.x, a.y, b.x, b.y, mode, -2, -2, E.W + 2, E.H + 2);
}
const strokeSeg = (ctx, s) => { if(!s) return; ctx.beginPath(); ctx.moveTo(s[0], s[1]); ctx.lineTo(s[2], s[3]); ctx.stroke(); };
const segDist = (s, x, y) => s && s.every(fin) ? distToSegment(x, y, s[0], s[1], s[2], s[3]) : Infinity;
/** A filled shape at `alpha` of colour `ink`. */
function fillWith(ctx, ink, alpha, path){
  ctx.save(); ctx.globalAlpha = alpha; ctx.fillStyle = ink; ctx.beginPath(); path(); ctx.fill(); ctx.restore();
}
/** A label chip: `text` on the palette's label backing, centred at (cx, cy), kept inside the plot. */
function chip(ctx, E, text, cx, cy, ink){
  if(!text) return;
  ctx.font = `600 11px ${FONT}`; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.setLineDash([]);
  const w = (ctx.measureText(text).width || text.length * 6) + 12, W = bounded(E) ? E.W : Infinity, H = bounded(E) ? E.H : Infinity;
  const x = Math.min(Math.max(cx, w / 2 + 2), Math.max(w / 2 + 2, W - w / 2 - 2));
  const y = Math.min(Math.max(cy, LABEL_H / 2 + 2), Math.max(LABEL_H / 2 + 2, H - LABEL_H / 2 - 2));
  ctx.fillStyle = E.pal.zoneLabel || E.pal.bg; ctx.fillRect(x - w / 2, y - LABEL_H / 2, w, LABEL_H);
  ctx.fillStyle = ink || E.pal.text; ctx.fillText(text, x, y + 0.5);
}
/** An arrowhead at (x2, y2) pointing away from (x1, y1). */
function head(ctx, x1, y1, x2, y2, size, ink){
  const a = Math.atan2(y2 - y1, x2 - x1);
  if(!fin(a)) return;
  ctx.save(); ctx.setLineDash([]); ctx.fillStyle = ink;
  ctx.beginPath(); ctx.moveTo(x2, y2);
  ctx.lineTo(x2 - size * Math.cos(a - 0.45), y2 - size * Math.sin(a - 0.45));
  ctx.lineTo(x2 - size * Math.cos(a + 0.45), y2 - size * Math.sin(a + 0.45));
  ctx.closePath(); ctx.fill(); ctx.restore();
}
const inRect = (x, y, r, pad = 0) => !!r && x >= r.x - pad && x <= r.x + r.w + pad && y >= r.y - pad && y <= r.y + r.h + pad;
/** The two anchors of a two-point drawing on the pane, or null. */
function two(E, d){
  const a = E.pt(d.t1, d.p1), b = E.pt(d.t2, d.p2);
  return a && b ? { p: [a, b], a, b } : null;
}
const boxOf = g => ({ x: Math.min(g.a.x, g.b.x), y: Math.min(g.a.y, g.b.y), w: Math.abs(g.b.x - g.a.x), h: Math.abs(g.b.y - g.a.y) });
/** The distance from (x, y) to the edges of rectangle `r`. */
function edgeDist(r, x, y){
  const L = r.x, R = r.x + r.w, T = r.y, B = r.y + r.h;
  return Math.min(distToSegment(x, y, L, T, R, T), distToSegment(x, y, R, T, R, B), distToSegment(x, y, L, B, R, B), distToSegment(x, y, L, T, L, B));
}
/** A press on a box: its edge within `tol` (that distance), else inside it (just past `tol`: an edge or a line nearby
    wins, as a position's lines win over its zone), else null. */
function boxHit(r, x, y, tol){
  const e = edgeDist(r, x, y);
  if(e <= tol) return { dist: e };
  return inRect(x, y, r) ? { dist: tol + 1 } : null;
}
const twoMarks = (E, d, g) => [[g.a.x, g.a.y, "p1"], [g.b.x, g.b.y, "p2"]];
/** A handle of a two-point drawing dragged: that anchor to where the pointer is (the magnet's price when it is on). */
function twoDrag(E, d, g, part, dx, dy, at){
  const k = part === "p1" ? 0 : part === "p2" ? 1 : -1;
  if(k < 0) return null;
  const s = g.p[k], q = at(s.x + dx, s.y + dy, true);
  if(!q) return null;
  return k === 0 ? { t1: q.t, p1: q.p } : { t2: q.t, p2: q.p };
}
/** The whole two-point drawing moved by (dx, dy) px (each anchor onto the bar and price it is moved to). */
function twoMove(E, d, g, dx, dy, at){
  const a = at(g.a.x + dx, g.a.y + dy, false), b = at(g.b.x + dx, g.b.y + dy, false);
  return a && b ? { t1: a.t, p1: a.p, t2: b.t, p2: b.p } : null;
}
/* `visible`: false only when it is KNOWN to be wholly off the plot (fix round 1: the engine then draws nothing of it);
   a place that is not a number (a test page's library) cannot be told, and is drawn as lineSeg draws it. */
const segVisible = (E, s) => !bounded(E) || (!!s && (!s.every(fin) || !!clipSegment(s[0], s[1], s[2], s[3], 0, 0, E.W, E.H)));
const rectVisible = (E, r) => !bounded(E) || ![r.x, r.y, r.w, r.h].every(fin) || (r.x <= E.W && r.x + r.w >= 0 && r.y <= E.H && r.y + r.h >= 0);

/* ---------------- the kinds ---------------- */
/** A line through two anchors: "segment" (trend line, arrow), "ray", "extended". */
const lineKind = (mode, arrowHead = false) => ({
  geom(E, d){ const g = two(E, d); if(g) g.s = lineSeg(E, g.a, g.b, mode); return g; },
  paint(ctx, E, d, g, look){
    strokeSeg(ctx, g.s);
    if(arrowHead && g.s && Math.hypot(g.b.x - g.a.x, g.b.y - g.a.y) > 2) head(ctx, g.a.x, g.a.y, g.b.x, g.b.y, 7 + 2 * look.lw, look.ink);
  },
  marks: twoMarks,
  body: (E, d, g, x, y, tol) => { const dd = segDist(g.s, x, y); return dd <= tol ? { dist: dd } : null; },
  drag: twoDrag, move: twoMove,
  visible: (E, d, g) => segVisible(E, g.s),
});
const hline = {
  geom(E, d){ const y = E.py(d.price); return y == null ? null : { y, p: [] }; },
  paint(ctx, E, d, g){ ctx.beginPath(); ctx.moveTo(0, g.y); ctx.lineTo(bounded(E) ? E.W : 1e6, g.y); ctx.stroke(); },
  // its handle is drawn in the middle, never pressed as one: the whole line goes up and down
  marks: (E, d, g) => [[bounded(E) ? E.W / 2 : 0, g.y, "body", false]],
  body: (E, d, g, x, y, tol) => x >= 0 && x <= (bounded(E) ? E.W : Infinity) && Math.abs(g.y - y) <= tol ? { dist: Math.abs(g.y - y), axis: "y", cls: "ns", y0: g.y } : null,
  drag: () => null,
  move(E, d, g, dx, dy, at, snap){ const q = at(null, g.y + dy, snap); return q && fin(q.P) ? { price: q.P } : null; },
  visible: (E, d, g) => !bounded(E) || !fin(g.y) || (g.y >= 0 && g.y <= E.H),
};
const hray = {
  geom(E, d){ const a = E.pt(d.t, d.price); return a ? { a, p: [a] } : null; },
  paint(ctx, E, d, g){
    const x0 = bounded(E) ? Math.max(-2, g.a.x) : g.a.x, x1 = bounded(E) ? E.W + 2 : g.a.x + 1e6;
    if(x0 <= x1){ ctx.beginPath(); ctx.moveTo(x0, g.a.y); ctx.lineTo(x1, g.a.y); ctx.stroke(); }
  },
  marks: (E, d, g) => [[g.a.x, g.a.y, "p1"]],
  body: (E, d, g, x, y, tol) => x >= g.a.x - tol && x <= (bounded(E) ? E.W : Infinity) && Math.abs(g.a.y - y) <= tol ? { dist: Math.abs(g.a.y - y) } : null,
  drag(E, d, g, part, dx, dy, at){ if(part !== "p1") return null; const q = at(g.a.x + dx, g.a.y + dy, true); return q ? { t: q.t, price: q.p } : null; },
  move(E, d, g, dx, dy, at){ const q = at(g.a.x + dx, g.a.y + dy, false); return q ? { t: q.t, price: q.p } : null; },
  visible: (E, d, g) => !bounded(E) || !fin(g.a.x) || !fin(g.a.y) || (g.a.x <= E.W && g.a.y >= 0 && g.a.y <= E.H),
};
const vline = {
  geom(E, d){ const x = E.tx(d.t); return x == null ? null : { x, p: [] }; },
  paint(ctx, E, d, g, look){
    ctx.beginPath(); ctx.moveTo(g.x, bounded(E) ? -2 : 0); ctx.lineTo(g.x, bounded(E) ? E.H + 2 : 1e6); ctx.stroke();
    if(bounded(E)) chip(ctx, E, E.when(d.t), g.x, E.H - LABEL_H / 2 - 4, E.pal.text);      // its date at the plot's foot
  },
  marks: (E, d, g) => [[g.x, bounded(E) ? E.H / 2 : 0, "body", false]],
  body: (E, d, g, x, y, tol) => Math.abs(g.x - x) <= tol && y >= 0 && y <= (bounded(E) ? E.H : Infinity) ? { dist: Math.abs(g.x - x), axis: "x", cls: "ew", x0: g.x } : null,
  drag: () => null,
  move(E, d, g, dx, dy, at){ const q = at(g.x + dx, null, false); return q && q.t != null ? { t: q.t } : null; },
  visible: (E, d, g) => !bounded(E) || !fin(g.x) || (g.x >= 0 && g.x <= E.W),
};
const channel = {
  geom(E, d){
    const g = two(E, d); if(!g) return null;
    const c = E.pt(d.t1, d.p1 + d.dp), e = E.pt(d.t2, d.p2 + d.dp);
    if(!c || !e) return null;
    g.c = c; g.e = e; g.s = lineSeg(E, g.a, g.b, "segment"); g.s2 = lineSeg(E, c, e, "segment");
    g.mid = lineSeg(E, { x: (g.a.x + c.x) / 2, y: (g.a.y + c.y) / 2 }, { x: (g.b.x + e.x) / 2, y: (g.b.y + e.y) / 2 }, "segment");
    const ys = [g.a.y, g.b.y, c.y, e.y];
    g.r = { x: Math.min(g.a.x, g.b.x), y: Math.min(...ys), w: Math.abs(g.b.x - g.a.x), h: Math.max(...ys) - Math.min(...ys) };
    return g;
  },
  paint(ctx, E, d, g, look){
    fillWith(ctx, look.ink, 0.1, () => { ctx.moveTo(g.a.x, g.a.y); ctx.lineTo(g.b.x, g.b.y); ctx.lineTo(g.e.x, g.e.y); ctx.lineTo(g.c.x, g.c.y); ctx.closePath(); });
    strokeSeg(ctx, g.s); strokeSeg(ctx, g.s2);
    ctx.save(); ctx.setLineDash([4, 4]); ctx.globalAlpha = 0.7; strokeSeg(ctx, g.mid); ctx.restore();
  },
  // the parallel's handles move it up and down only (its offset)
  marks: (E, d, g) => [[g.a.x, g.a.y, "p1"], [g.b.x, g.b.y, "p2"], [g.c.x, g.c.y, "q1", true, "y"], [g.e.x, g.e.y, "q2", true, "y"]],
  body(E, d, g, x, y, tol){
    const dd = Math.min(segDist(g.s, x, y), segDist(g.s2, x, y));
    if(dd <= tol) return { dist: dd };
    // inside the band: between the two lines, within the anchors' x
    const lo = Math.min(g.a.x, g.b.x), hi = Math.max(g.a.x, g.b.x);
    if(x < lo || x > hi || hi === lo) return null;
    const u = (x - g.a.x) / (g.b.x - g.a.x), y1 = g.a.y + u * (g.b.y - g.a.y), y2 = g.c.y + u * (g.e.y - g.c.y);
    return y >= Math.min(y1, y2) && y <= Math.max(y1, y2) ? { dist: tol + 1 } : null;
  },
  drag(E, d, g, part, dx, dy, at){
    if(part === "p1" || part === "p2") return twoDrag(E, d, g, part, dx, dy, at);
    if(part !== "q1" && part !== "q2") return null;
    // a new offset by the price the pointer moved, as traded at that anchor's bar
    const q = part === "q1" ? g.c : g.e, f = part === "q1" ? g.a.f : g.b.f;
    const P0 = E.toP(q.y), P1 = E.toP(q.y + dy);
    return P0 != null && P1 != null && f ? { dp: d.dp + (P1 - P0) / f } : null;
  },
  move: twoMove,
  visible: (E, d, g) => segVisible(E, g.s) || segVisible(E, g.s2) || rectVisible(E, g.r),
};
const rect = {
  geom(E, d){ const g = two(E, d); if(g) g.r = boxOf(g); return g; },
  paint(ctx, E, d, g, look){
    fillWith(ctx, look.ink, 0.12, () => ctx.rect(g.r.x, g.r.y, g.r.w, g.r.h));
    ctx.beginPath(); ctx.rect(g.r.x, g.r.y, g.r.w, g.r.h); ctx.stroke();
  },
  marks: (E, d, g) => [[g.a.x, g.a.y, "p1"], [g.b.x, g.b.y, "p2"], [g.a.x, g.b.y, "p3"], [g.b.x, g.a.y, "p4"]],
  body: (E, d, g, x, y, tol) => boxHit(g.r, x, y, tol),
  drag(E, d, g, part, dx, dy, at){
    if(part === "p1" || part === "p2") return twoDrag(E, d, g, part, dx, dy, at);
    // the other two corners: one anchor's time and the other one's price. Fix round 1: that price is the OTHER anchor's,
    // drawn with its bar's dividend factor (total-return bars), so it is stored as traded at that bar, not at the bar
    // under the pointer (q.p). Fix round 2: the anchor whose time moves keeps the price it is DRAWN at (its edge stays
    // put): its price as traded is taken to the factor of the bar it moves to (q.f)
    const s = part === "p3" ? { x: g.a.x, y: g.b.y } : part === "p4" ? { x: g.b.x, y: g.a.y } : null;
    const q = s ? at(s.x + dx, s.y + dy, true) : null;
    if(!q || !fin(q.P)) return null;
    const kept = (p, f) => p * (f || 1) / (q.f || 1);
    return part === "p3" ? { t1: q.t, p1: kept(d.p1, g.a.f), p2: q.P / (g.b.f || 1) } : { t2: q.t, p2: kept(d.p2, g.b.f), p1: q.P / (g.a.f || 1) };
  },
  move: twoMove,
  visible: (E, d, g) => rectVisible(E, g.r),
};
const fib = {
  geom(E, d){
    const g = two(E, d); if(!g) return null;
    const lo = Math.min(g.a.x, g.b.x), hi = Math.max(g.a.x, g.b.x);
    g.levels = fibLevels(d.p1 * g.a.f, d.p2 * g.b.f).map(l => ({ ...l, y: E.toY(l.price) })).filter(l => l.y != null && fin(l.y));
    g.lo = lo; g.hi = Math.max(hi, lo + 1);
    const ys = g.levels.map(l => l.y);
    g.r = ys.length ? { x: lo, y: Math.min(...ys), w: g.hi - lo, h: Math.max(...ys) - Math.min(...ys) } : boxOf(g);
    g.s = lineSeg(E, g.a, g.b, "segment");
    return g;
  },
  paint(ctx, E, d, g, look){
    const L = g.levels;
    for(let i = 0; i + 1 < L.length; i++) fillWith(ctx, look.ink, i % 2 ? 0.05 : 0.1, () => ctx.rect(g.lo, Math.min(L[i].y, L[i + 1].y), g.hi - g.lo, Math.abs(L[i + 1].y - L[i].y)));
    for(const l of L){ ctx.beginPath(); ctx.moveTo(g.lo, l.y); ctx.lineTo(g.hi, l.y); ctx.stroke(); }
    ctx.save(); ctx.setLineDash([4, 4]); ctx.globalAlpha = 0.6; strokeSeg(ctx, g.s); ctx.restore();
    // each level's words over its left end, inside the plot: "61.8% 412.34"
    ctx.font = `600 11px ${FONT}`; ctx.textBaseline = "bottom"; ctx.textAlign = "left"; ctx.setLineDash([]); ctx.fillStyle = look.ink;
    const x = bounded(E) ? Math.max(4, Math.min(g.lo + 4, E.W - 110)) : g.lo + 4;
    for(const l of L) ctx.fillText(`${fibWord(l.r)} ${E.fmt(l.price)}`, x, l.y - 2);
  },
  marks: twoMarks,
  body(E, d, g, x, y, tol){
    if(x < g.lo - tol || x > g.hi + tol) return null;
    let best = segDist(g.s, x, y);
    for(const l of g.levels) best = Math.min(best, Math.abs(l.y - y));
    if(best <= tol) return { dist: best };
    return inRect(x, y, g.r) ? { dist: tol + 1 } : null;
  },
  drag: twoDrag, move: twoMove,
  visible: (E, d, g) => rectVisible(E, g.r),
};
/** The price range, the date range and the measure (the date and price range): a box between the two anchors with
    arrows and their figures (drawing-model.js measureFigures; prices as drawn). `which`: "price" | "date" | "both". */
const rangeKind = which => ({
  geom(E, d){
    const g = two(E, d); if(!g) return null;
    g.r = boxOf(g);
    g.fig = measureFigures({ p1: d.p1 * g.a.f, p2: d.p2 * g.b.f, i1: E.idx(d.t1), i2: E.idx(d.t2), t1: d.t1, t2: d.t2 });
    return g;
  },
  paint(ctx, E, d, g, look){
    // the measure: in the up or the down colour (a colour of its own wins); the ranges: the drawing's colour
    const ink = which === "both" && !look.own ? ((g.fig.change ?? 0) >= 0 ? E.pal.up : E.pal.down) : look.ink;
    ctx.strokeStyle = ink;
    fillWith(ctx, ink, 0.14, () => ctx.rect(g.r.x, g.r.y, g.r.w, g.r.h));
    const cx = (g.a.x + g.b.x) / 2, cy = (g.a.y + g.b.y) / 2, size = 6 + look.lw * 2;
    if(which !== "date"){                                 // from the first anchor's price to the second's
      ctx.beginPath(); ctx.moveTo(cx, g.a.y); ctx.lineTo(cx, g.b.y); ctx.stroke();
      if(Math.abs(g.b.y - g.a.y) > size) head(ctx, cx, g.a.y, cx, g.b.y, size, ink);
      for(const y of [g.a.y, g.b.y]){ ctx.beginPath(); ctx.moveTo(g.r.x, y); ctx.lineTo(g.r.x + g.r.w, y); ctx.stroke(); }
    }
    if(which !== "price"){                                // from the first anchor's bar to the second's
      ctx.beginPath(); ctx.moveTo(g.a.x, cy); ctx.lineTo(g.b.x, cy); ctx.stroke();
      if(Math.abs(g.b.x - g.a.x) > size) head(ctx, g.a.x, cy, g.b.x, cy, size, ink);
      for(const x of [g.a.x, g.b.x]){ ctx.beginPath(); ctx.moveTo(x, g.r.y); ctx.lineTo(x, g.r.y + g.r.h); ctx.stroke(); }
    }
    const w = measureWords(g.fig, E.fmt);
    const rows = (which === "price" ? [w.price] : which === "date" ? [w.time] : [w.price, w.time]).filter(Boolean);
    // under the box when the second anchor is lower down, else over it (the scale may be inverted: by y, not by price)
    const step = LABEL_H + 2, below = g.b.y >= g.a.y;
    const first = below ? g.r.y + g.r.h + 4 + LABEL_H / 2 : g.r.y - 4 - LABEL_H / 2 - (rows.length - 1) * step;
    rows.forEach((t, i) => chip(ctx, E, t, cx, first + i * step, E.pal.text));
  },
  marks: twoMarks,
  body: (E, d, g, x, y, tol) => boxHit(g.r, x, y, tol),
  drag: twoDrag, move: twoMove,
  visible: (E, d, g) => rectVisible(E, g.r),
});
const text = {
  geom(E, d){
    const a = E.pt(d.t, d.price); if(!a) return null;
    const size = TEXT_SIZES[d.width] || TEXT_SIZES[2], lines = String(d.text || "").split("\n"), lh = Math.round(size * 1.3);
    // the width it was painted at (its text measured), else one estimated from its length
    const known = E.boxes?.get(d.id);
    const w = known && known.text === d.text && known.size === size ? known.w : Math.max(1, ...lines.map(l => l.length)) * size * 0.58 + 8;
    return { a, p: [a], size, lh, lines, r: { x: a.x - 4, y: a.y - Math.round(lh / 2) - 3, w, h: lines.length * lh + 6 } };
  },
  paint(ctx, E, d, g, look){
    ctx.font = `600 ${g.size}px ${FONT}`; ctx.textAlign = "left"; ctx.textBaseline = "middle"; ctx.setLineDash([]); ctx.fillStyle = look.ink;
    let wmax = 0;
    g.lines.forEach((l, i) => { ctx.fillText(l, g.a.x, g.a.y + i * g.lh); wmax = Math.max(wmax, ctx.measureText(l).width || l.length * g.size * 0.58); });
    g.r.w = wmax + 8;
    E.boxes?.set(d.id, { w: g.r.w, text: d.text, size: g.size });
    if(look.sel || look.hov){ ctx.save(); ctx.globalAlpha = 0.8; ctx.strokeStyle = look.ink; ctx.lineWidth = 1; ctx.setLineDash([3, 3]); ctx.beginPath(); ctx.rect(g.r.x, g.r.y, g.r.w, g.r.h); ctx.stroke(); ctx.restore(); }
  },
  marks: () => [],
  body: (E, d, g, x, y, tol) => inRect(x, y, g.r, Math.min(tol, 4)) ? { dist: 0.5 } : null,
  drag: () => null,
  move(E, d, g, dx, dy, at){ const q = at(g.a.x + dx, g.a.y + dy, false); return q ? { t: q.t, price: q.p } : null; },
  visible: (E, d, g) => rectVisible(E, g.r),
};

/** Every kind's screen functions (drawing-model.js KINDS lists the kinds and their words). */
export const KIND_IMPL = Object.freeze(Object.assign(Object.create(null), {   // (fix round 1: no prototype, as KIND_FORM)
  trend: lineKind("segment"), ray: lineKind("ray"), extended: lineKind("extended"), arrow: lineKind("segment", true),
  hline, hray, vline, channel, rect, fib, prange: rangeKind("price"), drange: rangeKind("date"), measure: rangeKind("both"), text,
}));
