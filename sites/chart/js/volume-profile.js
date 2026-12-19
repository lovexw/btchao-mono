/* ---------------- item 36 part 2: the volume profile of the bars in view ----------------
   An indicator instance of kind "vp" (js/indicator-model.js, place "canvas") is drawn here, on the chart's overlay canvas
   (js/drawings.js registerOverlayLayer: under the drawings, in the chart image like them), not by chart.js: a horizontal
   histogram of the volume traded at each price of the bars in view (indicators.js volumeProfile: `rows` equal price rows,
   24-48), against the right edge of the plot, `width` % of it at the row with the most volume; the rows of the value area
   (`va` % of the volume around the point of control) in the value area's colour, the others fainter; the point of
   control a line across the plot. Its legend row reads "POC 231.10 · VA 225.10 – 236.40".
   - It reads only the view's interface (barCount, barAt, visibleLogicalRange, plotSize, priceToY, canvasIndicators;
     item 41 keeps them), the real bars (never Heikin-Ashi's: volume is the bars'), and the rows are prices: a price
     scale dragged, log, % or inverted moves them with the candles at the next paint.
   - It is computed again when the bars in view change (a pan, a zoom, a live tick: debounced, PROFILE_DEBOUNCE_MS after
     the last change; the overlay is redrawn on every paint, so the old profile stays in place meanwhile) and at once for
     new bars (a load, another symbol or interval, older bars put in front), for new parameters, and before the chart
     image is taken (flush).
   The page's overlay and legend are handed in by initVolumeProfile (main.js: drawings.js registerOverlayLayer /
   redrawDrawings, legend.js setCanvasValues / legendRefresh), so this module imports only pure ones and its scheduling
   is tested under Node and in the self-test page alike (tests/indicator-library.test.js). */
import { volumeProfile } from "./indicators.js";
import { normParams, plotColor } from "./indicator-model.js";
import { withAlpha } from "./color.js";

let redrawDrawings = () => {}, legendRefresh = () => {};
export const PROFILE_DEBOUNCE_MS = 150;
/** Measurement / test hook: profiles computed, at once and after the debounce. */
export const profileStats = { computes: 0, now: 0, later: 0 };
const LAYER = Symbol("volume profile");
const my = inst => inst.layer(LAYER, () => ({
  prof: new Map(),        // instance id -> {data, key, p (volumeProfile's result | null)}
  timer: null,
  want: null,             // fix round 1: what the waiting timer will compute (the keys it was armed for)
  dispose(){ if(this.timer) clearTimeout(this.timer); this.timer = null; this.want = null; this.prof.clear(); },
}));

/** The profiles chart `inst` draws now: its "vp" instances on screen whose eye is open. */
const shownProfiles = inst => (inst.view.canvasIndicators?.() || []).filter(x => x.kind === "vp" && !inst.model.indHidden?.[x.id]);
/** The bars in view of a view: the indexes whose centre is inside its logical range, or null. */
export function viewWindow(view){
  const n = view.barCount(), r = view.visibleLogicalRange();
  if(!n || !r) return null;
  const from = Math.max(0, Math.ceil(r.from)), to = Math.min(n - 1, Math.floor(r.to));
  return to >= from ? { from, to, n } : null;
}
/** What a profile was computed from: `data` (the bars themselves: a load, a prepend) and `key` (data + the window, the
    last bar's volume and range, the parameters). */
function keysOf(inst, x){
  const v = inst.view, w = viewWindow(v), n = v.barCount(), first = n ? v.barAt(0) : null, last = n ? v.barAt(n - 1) : null;
  const p = normParams("vp", x.params);
  const data = `${inst.model.symbol}|${inst.model.interval}|${v.stats?.mainSetDataCount ?? 0}|${first?.time}|${JSON.stringify(p)}`;
  return { w, p, data, key: `${data}|${w ? w.from + "-" + w.to : "-"}|${n}|${last?.time}|${last?.volume}|${last?.high}|${last?.low}` };
}
function compute(inst, x, k){
  const v = inst.view, bars = [];
  if(k.w) for(let i = k.w.from; i <= k.w.to; i++) bars.push(v.barAt(i));
  const p = k.w ? volumeProfile(bars, 0, bars.length - 1, k.p.rows, k.p.va) : null;
  my(inst).prof.set(x.id, { data: k.data, key: k.key, p });
  profileStats.computes++;
  return p;
}
/** Chart `inst`'s profiles brought up to date: at once where the bars or the parameters changed (or `now`), else after
    the debounce. -> true when one was computed now. */
function update(inst, now = false){
  const L = my(inst), list = shownProfiles(inst), later = [];
  let did = false;
  for(const x of list){
    const k = keysOf(inst, x), e = L.prof.get(x.id);
    if(e && e.key === k.key) continue;
    if(now || !e || e.data !== k.data){ compute(inst, x, k); profileStats.now++; did = true; }
    else later.push(x.id + "=" + k.key);
  }
  for(const id of [...L.prof.keys()]) if(!list.some(x => x.id === id)) L.prof.delete(id);
  if(later.length) schedule(inst, later.join("\n"));
  return did;
}
/** Compute the profiles `want` names PROFILE_DEBOUNCE_MS from now. Fix round 1: the timer starts again only when what is
    wanted changed (another window, a tick): the legend's readout and every paint ask for the same profile on each frame
    of a moving crosshair, and re-arming then put the profile off for as long as the pointer moved. */
function schedule(inst, want){
  const L = my(inst);
  if(L.timer && L.want === want) return;
  if(L.timer) clearTimeout(L.timer);
  L.want = want;
  L.timer = setTimeout(() => {
    L.timer = null; L.want = null;
    if(inst.disposed) return;
    let any = false;
    for(const x of shownProfiles(inst)){
      const k = keysOf(inst, x), e = L.prof.get(x.id);
      if(!e || e.key !== k.key){ compute(inst, x, k); profileStats.later++; any = true; }
    }
    if(any){ redrawDrawings(inst); legendRefresh(inst); }
  }, PROFILE_DEBOUNCE_MS);
}

/** Paint chart `inst`'s profiles (ctx in CSS px, the overlay's size w x h; `pal` the chart palette). */
function paint(ctx, { pal, chart: inst }){
  const view = inst.view, plot = view.plotSize?.();
  if(!plot) return;
  const fresh = update(inst);
  const W = plot.width, H = plot.height, a = pal.alpha || {};
  ctx.save();
  ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.clip();
  for(const x of shownProfiles(inst)){
    const e = my(inst).prof.get(x.id), p = e?.p;
    if(!p) continue;
    const prm = normParams("vp", x.params), maxW = W * prm.width / 100;
    const maxVol = p.rows.reduce((m, r) => Math.max(m, r.vol), 0); if(!(maxVol > 0)) continue;
    const col = slot => plotColor(x, { slot }, pal.ind) || pal.line;
    const outside = withAlpha(col("main"), a.vp ?? 0.28), inside = withAlpha(col("va"), a.vpVa ?? 0.45);
    p.rows.forEach((r, k) => {
      if(!(r.vol > 0)) return;
      const y1 = view.priceToY(r.hi), y2 = view.priceToY(r.lo);
      if(y1 == null || y2 == null) return;
      const top = Math.min(y1, y2), hgt = Math.abs(y2 - y1), len = maxW * r.vol / maxVol;
      ctx.fillStyle = k >= p.vaLo && k <= p.vaHi ? inside : outside;
      ctx.fillRect(W - len, top + (hgt > 3 ? 0.5 : 0), len, Math.max(1, hgt - (hgt > 3 ? 1 : 0)));    // a hairline apart
    });
    const yp = view.priceToY(p.pocPrice);
    if(yp != null){ ctx.strokeStyle = col("poc"); ctx.lineWidth = 1.5; ctx.setLineDash([]); ctx.beginPath(); ctx.moveTo(0, Math.round(yp) + 0.5); ctx.lineTo(W, Math.round(yp) + 0.5); ctx.stroke(); }
  }
  ctx.restore();
  if(fresh && typeof queueMicrotask === "function") queueMicrotask(() => { if(!inst.disposed) legendRefresh(inst); });   // its row's new values
}

/** Test hook: chart `inst`'s profile of instance `id` as computed last (volumeProfile's result) or null. */
export const profileOf = (inst, id) => my(inst).prof.get(id)?.p || null;
/** The chart image: every profile of the bars in view now (no debounce left). */
export function flushProfiles(inst){ const L = my(inst); if(L.timer){ clearTimeout(L.timer); L.timer = null; L.want = null; } update(inst, true); }

/** The overlay layer (drawings.js registerOverlayLayer's shape) and the legend's readout of a profile's row. */
export const profileLayer = Object.freeze({ active: inst => shownProfiles(inst).length > 0, paint, flush: flushProfiles });
export function profileReadout(inst, key){
  // new bars (a load) are computed for the legend at once too, before the overlay's next paint
  if(shownProfiles(inst).some(x => x.id === key)) update(inst);
  const p = profileOf(inst, key);
  return p ? { poc: p.pocPrice, vaLo: p.vaLowPrice, vaHi: p.vaHighPrice } : null;
}
/** Boot: the layer on every chart's overlay, and the legend's readout of its row. `page`: {registerLayer, redraw,
    setValues, refreshLegend} (drawings.js registerOverlayLayer / redrawDrawings, legend.js setCanvasValues / legendRefresh). */
export function initVolumeProfile(page = {}){
  if(typeof page.redraw === "function") redrawDrawings = page.redraw;
  if(typeof page.refreshLegend === "function") legendRefresh = page.refreshLegend;
  page.registerLayer?.("volume-profile", profileLayer);
  page.setValues?.(profileReadout);
}
