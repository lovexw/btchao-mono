/* ---------------- dragging something drawn on the chart's plot (shared) ----------------
   Item 30's alert lines (js/alerts.js) and item 35's position drawings (js/position-tool.js) take a
   press on #paneMain in the capture phase, before the chart sees it. What they share:
   - onPlot: which presses are theirs to take at all (item 30 fix round 2);
   - a finger (item 30 fix round 3): a press near a line is a drag of the line only when its first
     TOUCH_SLOP px go the line's way; otherwise the press is given back to the chart (giveBack), which
     then pans from where the finger went down; a second finger (a pinch) gives it back too;
   - dropSecondPress (item 35 fix round 1): a double click on a line opens its dialog and nothing else;
     fix round 2: so does one on whatever brings the position calculator or takes it away. */
import { isToolArmed } from "./drawings.js";

export const TOUCH_SLOP = 8;
/** The second press of a double click comes within this time (ms, the system's default) and distance (px). */
export const DOUBLE_MS = 500;
const DOUBLE_PX = { mouse: 8, touch: 24 };
/** Whether a pointer event at (x, y) of chart `inst`'s main pane (item 39: the instance whose pane it is) is a drawn
    line's to take: on the chart's own plot, not on the legend or a control over it, not on the price axis (a drag
    there scales it) or the time axis (an off-screen level's y can fall there), and with no drawing tool armed (the
    click is its). Item 37 fix round 1: nor a press in a text box or a control laid over the plot (a text label's editor,
    .dt-edit; the drawing's floating toolbar, .draw-bar): a click there places the caret, never drags an alert line. */
const OVER_PLOT = "button, a, input, textarea, select, [contenteditable], .dt-edit, .draw-bar";
export function onPlot(inst, e, x, y){
  const legend = inst.host("legend");                       // item 39: this chart's legend
  if(isToolArmed() || e.target?.closest?.(OVER_PLOT) || (legend && e.target && legend.contains?.(e.target))) return false;
  const p = inst.view.plotSize();
  return !p || (x >= 0 && x <= p.width && y >= 0 && y <= p.height);
}
/** The chart gets the touch it was not shown: the library listens to touch events, so the finger's
    touchstart (`d.touch`) is sent to the element it went down on; its moves then reach the chart. */
export function giveBack(d){
  const t = d.touch;
  if(!t || typeof TouchEvent !== "function" || typeof Touch !== "function") return;
  try{
    const at = new Touch({ identifier: t.identifier, target: t.target, clientX: t.clientX, clientY: t.clientY, pageX: t.pageX, pageY: t.pageY, screenX: t.screenX, screenY: t.screenY });
    t.target.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, cancelable: true, composed: true, touches: [at], targetTouches: [at], changedTouches: [at] }));
  }catch{}
}
/** The last press let go of anywhere on the page (its pointerup), from trackPresses() on. */
let last = null, trackedDoc = null;
export function trackPresses(){
  if(trackedDoc === document) return;
  trackedDoc = document; last = null;
  document.addEventListener("pointerup", e => { last = { clientX: e.clientX, clientY: e.clientY, timeStamp: e.timeStamp, pointerType: e.pointerType }; }, true);
}
/** `layer` is what the click of `press` (its pointerup; by default the last one) has just put under the
    pointer: the outermost element of the dialog it opened, or the page (`document`) under a dialog it took
    away. A press there at the same place right after is the second one of a double click, the usual gesture
    on a drawing, and would fall on whatever is there now (the backdrop closes the dialog, a button in it is
    pressed, the chart is clicked). Nothing of that press reaches the layer; any other press does. */
const opened = new WeakMap();                    // layer -> {x, y, until, px, held (the last press on it was the second one)}
export function dropSecondPress(layer, press = last){
  if(!layer || !press || !Number.isFinite(press.timeStamp)) return;
  const at = { x: press.clientX, y: press.clientY, until: press.timeStamp + DOUBLE_MS, px: DOUBLE_PX[press.pointerType === "touch" ? "touch" : "mouse"], held: false };
  if(opened.has(layer)){ opened.set(layer, at); return; }
  opened.set(layer, at);
  const on = e => {
    const a = opened.get(layer);
    if(e.type === "pointerdown") a.held = e.timeStamp <= a.until && Math.abs(e.clientX - a.x) <= a.px && Math.abs(e.clientY - a.y) <= a.px;
    if(!a.held || (e.type === "click" && e.detail === 0)) return;                    // detail 0: a key's click, no press
    if(!/^(pointer|touch)/.test(e.type)) e.preventDefault();                         // the focus stays, nothing is pressed
    e.stopPropagation(); e.stopImmediatePropagation?.();
  };
  // touchstart: what the chart library hears a finger by; dblclick: a splitter under it resets its pane
  for(const type of ["pointerdown", "touchstart", "pointerup", "mousedown", "mouseup", "click", "dblclick"]) layer.addEventListener(type, on, true);
}
