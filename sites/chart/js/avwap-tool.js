/* ---------------- item 36 part 2: anchored VWAP's anchor, a click on a bar ----------------
   Adding an "Anchored VWAP" (the Indicators dialog, the palette, toolbar.js addIndicator) or "Choose another bar" in its
   settings arms the chart's click tool "avwap" (js/drawings.js setToolHandler): the next click on a bar of a chart sets
   the anchor (`params.t`: that bar's exchange-local time, the convention of the drawings' anchors, so it is projected
   onto the bars of any interval: chart.js through time.js projectAnchor) and the instance is added or changed, saved
   and drawn. Escape, or another tool, puts it down with nothing changed.
   Item 37 will list anchored VWAP among the drawing tools: its rail button calls startAnchoring(inst) (Deferred piece). */
import { setToolHandler, setTool } from "./drawings.js";
import { toast } from "./dom.js";
import { addInstance, replaceInstance, persistView } from "./state.js";
import { instancesOf, instName } from "./indicator-model.js";
import { renderLegend } from "./legend.js";
import { activeChart } from "./chart-instance.js";
import { closeMore } from "./layout.js";
import { isIndDialogOpen, closeIndDialog } from "./ind-dialog.js";   // fix round 2 (no top-level use: the import cycle is safe)

export const AVWAP_TOOL = "avwap";
let pending = null;                // {id}: the instance to anchor again (null id: a new one) while the tool is armed

/** Arm the anchor tool: the next click on a bar anchors a new anchored VWAP (or instance `id`'s again). Fix round 1: the
    More panel (a phone's full-screen More view, the tablet's panel) is closed first, as a drawing tool chosen there does
    (layout.js), so the chart is there for the click; keyboard focus left in the closed panel goes to the chart.
    Fix round 2: so is the Indicators dialog (modal: the page behind it is inert, full screen on a phone). Its "On the
    chart" list opens an instance's settings, whose "Choose another bar" comes here with the dialog still open: no click
    reached the chart and the first Escape only closed the dialog. Closed as its row for a new anchored VWAP closes it
    (focus back to its opener), before the More panel that may hold that opener. */
export function startAnchoring(inst = activeChart(), id = null){
  pending = { id: id || null, chart: inst || null };
  if(isIndDialogOpen()) closeIndDialog();
  closeMore({ focus: false });
  const sheet = typeof document !== "undefined" ? document.querySelector?.("#moreSheet") : null;
  if(sheet && sheet.hidden && sheet.contains?.(document.activeElement)) (inst?.host?.("col") || document.querySelector("#chartCol"))?.focus?.();
  setTool(AVWAP_TOOL);
  toast(id ? "Click the bar to anchor the VWAP at (Esc keeps it where it is)" : "Click a bar to anchor the VWAP at (Esc cancels)", 6000, { id: "avwap" });
  return true;
}
export const isAnchoring = () => !!pending;
/** Anchor on chart `inst` at exchange-local time `t` (seconds): instance `id` moved there, or a new one. -> it, or null. */
export function anchorAt(inst, t, id = null){
  if(!inst || !Number.isFinite(t)) return null;
  const m = inst.model, ex = id ? instancesOf(m).find(x => x.id === id && x.kind === "avwap") : null;
  const n = ex ? replaceInstance(m, ex.id, { ...ex, params: { ...ex.params, t } }) : addInstance(m, "avwap", { params: { t } });
  if(!n) return null;
  persistView();
  inst.view.syncIndicators();
  renderLegend(inst, m.candles[m.candles.length - 1]);
  return n;
}
/** Boot: the click tool. */
export function initAnchorTool(){
  setToolHandler(AVWAP_TOOL, ({ time, chart }) => {
    const p = pending; pending = null;
    const n = anchorAt(chart || p?.chart || activeChart(), time, p?.id);
    if(n) toast(`${instName(n)}: the VWAP from that bar`, 3000, { id: "avwap" });
  }, { cancel(){ pending = null; } });
}
