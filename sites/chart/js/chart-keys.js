/* ---------------- item 40: moving the chart by keys (pure) ----------------
   A range is the library's visible logical range {from, to}: indexes of bars, the left edge and the right one
   (`to` - `from` + 1 bars wide). `n` bars are on the chart, 0 to n - 1. */

/** Item 18: the library's smallest bar spacing (chart.js createOptions timeScale.minBarSpacing; 4.2's default is 0.5 px,
    which shows at most 2,200 bars on a 1,100 px plot: Max on D is 11,000+ bars, ^GSPC's about 25,000). */
export const ZOOM_STEP = 1.2, MIN_SPACING = 0.01;
const span = r => r.to - r.from + 1;
/** `r` moved so that at least two bars (or the only one) stay in view, as the library keeps them. */
export function keepInView(r, n){
  if(!r || !(n > 0)) return r;
  const k = Math.min(2, n), d = r.to < k - 1 ? k - 1 - r.to : r.from > n - k ? n - k - r.from : 0;
  return d ? { from: r.from + d, to: r.to + d } : r;
}
/** `r` moved by `by` bars (below 0: towards the past), or with `page` by that many screens, less one bar that stays in
    sight; a page stops at the first bar, and at the last one with `offset` empty bars right of it. */
export function panRange(r, by, n, { page = false, offset = 0 } = {}){
  let d = by;
  if(page){
    d = by * Math.max(1, Math.floor(span(r)) - 1);
    d = d < 0 ? Math.max(d, Math.min(0, -r.from)) : Math.min(d, Math.max(0, n - 1 + offset - r.to));
  }
  return d ? keepInView({ from: r.from + d, to: r.to + d }, n) : r;
}
/** The same width with the first bar at the left edge, or (end "last") the latest one with `offset` empty bars right
    of it. A view wider than all the bars shows them with no more space at the right than that. */
export function endRange(r, end, n, offset = 0){
  const last = n - 1 + offset, w = span(r);
  const to = end === "last" ? last : Math.min(w - 1, last);
  return keepInView({ from: to - w + 1, to }, n);
}
/** One step in (dir 1) or out (-1), the right edge staying, between the library's limits: two bars, and `min` px per
    bar on a plot `width` px wide. The same range back when it is at its limit. */
export function zoomRange(r, dir, n, width, min = MIN_SPACING){
  const w = span(r), most = width > 0 ? Math.max(2, width / min) : Infinity;
  const next = Math.min(Math.max(dir > 0 ? w / ZOOM_STEP : w * ZOOM_STEP, 2), most);
  return Math.abs(next - w) < 1e-6 ? r : keepInView({ from: r.to - next + 1, to: r.to }, n);
}
