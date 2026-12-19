/* ---------------- item 46: the custom tooltip (replaces title attributes) ----------------
   A control's tooltip text is its data-tip attribute, written through setTip(el, text) (compare
   first: an unchanged text writes nothing) or in index.html. No title attribute is used, so the
   browser's own tooltip (mouse only, slow, unstyled, never on keyboard focus) never shows.
   One element, #tip (role="tooltip"), shows the text of the control that has
   - the mouse or pen resting on it (after SHOW_MS; at once while another tip was just shown, so
     moving along the top bar reads each button), or
   - keyboard focus (:focus-visible; after FOCUS_MS, so arrowing through a list does not flash one
     per row).
   While shown, the control's aria-describedby includes "tip" (the WAI-ARIA tooltip pattern: a
   screen reader reads the text as the control's description), unless the text is the control's
   own name already. It follows WCAG 1.4.13: it stays while the pointer moves onto it (a short
   grace on leaving the control), Escape hides it without moving focus or the pointer (the key
   still does what it does there), and it goes on a press, a scroll, a wheel, a resize, focus leaving, or the
   control leaving the page. A finger never shows one (a tap is a press). It opens below its control;
   inside an element with data-tip-beside (a list whose rows are the click targets), left of that
   element where there is room, so it never covers the next row. */
import { $ } from "./dom.js";
import { tipPlacement } from "./a11y-model.js";

const SHOW_MS = 450, FOCUS_MS = 250, WARM_MS = 400, GRACE_MS = 140;
let tipEl = null, anchor = null, via = null, shownAt = 0, lastHideAt = -1e9;
let showTimer = null, hideTimer = null, watchTimer = null, started = false;
let pressed = null;                      // a control pressed with the pointer: no tip until it is left

/* Item 40: the keys of a control, from the shortcut registry (js/shortcuts.js hands in el -> "Alt+I" for the
   command its data-cmd names): added to whatever its tooltip says at the moment it is shown. */
let keysOf = null;
export function setTipKeys(fn){ keysOf = typeof fn === "function" ? fn : null; }
/** The tooltip text of `el` ("" for none), with its shortcut. Final audit A5b fix round 1: then what it says after the
    key (data-tip-after, setTip's `after`: the rail group's "Right-click for more line tools"), so the key stays with the
    words it belongs to ("Trend line (two clicks on the chart) (Alt+T). Right-click for …"; was: after the hint). */
export const tipOf = el => {
  const t = (el && el.dataset && el.dataset.tip) || "";
  const k = t && keysOf && el.dataset.cmd ? keysOf(el) : "";
  const after = t && el.dataset.tipAfter || "";
  return (k ? `${t} (${k})` : t) + (after ? `. ${after}` : "");
};
/** Set (or with "" / null remove) the tooltip text of `el`; written only when it changes. `after` (fix round 1): words
    shown after the control's shortcut, as a sentence of their own (none when not given). */
export function setTip(el, text, after = ""){
  if(!el || !el.dataset) return;
  const v = text == null ? "" : String(text), w = v && after != null ? String(after) : "";
  if((el.dataset.tip ?? "") === v && (el.dataset.tipAfter ?? "") === w) return;
  if(v) el.dataset.tip = v; else delete el.dataset.tip;
  if(w) el.dataset.tipAfter = w; else delete el.dataset.tipAfter;
  if(anchor === el){ if(v) render(); else hideTip(); }
}
/** The tooltip on screen: {el, text, via: "pointer" | "focus"} or null (tests, the checker). */
export const shownTip = () => anchor ? { el: anchor, text: tipOf(anchor), via } : null;

const label = el => (el.getAttribute("aria-label") || el.textContent || "").trim().replace(/\s+/g, " ");
function describe(el, on){
  const cur = (el.getAttribute("aria-describedby") || "").split(/\s+/).filter(Boolean);
  const has = cur.includes("tip");
  // (the text without its shortcut: aria-keyshortcuts says that)
  if(on && !has && ((el.dataset.tip || "").trim() !== label(el) || el.dataset.tipAfter)) el.setAttribute("aria-describedby", [...cur, "tip"].join(" "));
  else if(!on && has){
    const rest = cur.filter(x => x !== "tip");
    if(rest.length) el.setAttribute("aria-describedby", rest.join(" ")); else el.removeAttribute("aria-describedby");
  }
}
function render(){
  if(!tipEl || !anchor) return;
  const text = tipOf(anchor);
  if(!text || !anchor.isConnected){ hideTip(); return; }
  if(tipEl.textContent !== text) tipEl.textContent = text;
  tipEl.hidden = false;
  const a = anchor.getBoundingClientRect();
  if(!a.width && !a.height){ hideTip(); return; }       // not laid out (display: none)
  // item 33 fix round 2: measured at the window's left edge, never where the last tip was: its width is
  // what fits right of its left (shrink-to-fit), so beside the window's right edge it measured far too
  // narrow, was placed for that width and then grew over the control it belongs to
  tipEl.style.left = tipEl.style.top = "0px";
  const t = tipEl.getBoundingClientRect();
  const beside = anchor.closest("[data-tip-beside]")?.getBoundingClientRect() || null;      // item 33 fix round 1: a list of rows
  const p = tipPlacement(a, { width: t.width, height: t.height }, { width: innerWidth, height: innerHeight }, { beside });
  tipEl.style.left = p.left + "px"; tipEl.style.top = p.top + "px";
  tipEl.dataset.side = p.side;
}
function show(el, how){
  clearTimeout(showTimer); clearTimeout(hideTimer); showTimer = hideTimer = null;
  if(anchor && anchor !== el) describe(anchor, false);
  anchor = el; via = how; shownAt = performance.now();
  render();
  if(anchor === el && !tipEl.hidden) describe(el, true);
  clearInterval(watchTimer);
  // the control can go (a row removed, a menu closed) without a pointer or focus event telling us
  watchTimer = setInterval(() => { if(!anchor || !anchor.isConnected || anchor.offsetParent === null) hideTip(); }, 500);
}
/** Hide the tooltip (if any). */
export function hideTip(){
  clearTimeout(showTimer); clearTimeout(hideTimer); showTimer = hideTimer = null;
  clearInterval(watchTimer); watchTimer = null;
  if(anchor){ describe(anchor, false); lastHideAt = performance.now(); }
  anchor = null; via = null;
  if(tipEl && !tipEl.hidden) tipEl.hidden = true;
}
function schedule(el, how, ms){
  clearTimeout(showTimer);
  showTimer = setTimeout(() => { showTimer = null; show(el, how); }, ms);
}
const tipTarget = t => (t && t.closest) ? t.closest("[data-tip]") : null;

/** Wire the tooltip (main.js boot). */
export function initTooltips(){
  if(started) return; started = true;
  tipEl = $("#tip");
  if(!tipEl){ tipEl = document.createElement("div"); tipEl.id = "tip"; tipEl.setAttribute("role", "tooltip"); tipEl.hidden = true; document.body.append(tipEl); }
  // pointerover reaches every element the pointer enters: the control under it (or none) decides
  document.addEventListener("pointerover", e => {
    if(e.pointerType === "touch") return;
    if(tipEl.contains(e.target)){ clearTimeout(hideTimer); hideTimer = null; return; }   // onto the tip itself
    const t = tipTarget(e.target);
    if(t !== pressed) pressed = null;
    if(!t || t === pressed){ clearTimeout(showTimer); showTimer = null; if(anchor && via === "pointer") leaveSoon(); return; }
    if(t === anchor){ clearTimeout(hideTimer); hideTimer = null; return; }
    const warm = performance.now() - lastHideAt < WARM_MS || (anchor && via === "pointer");
    schedule(t, "pointer", warm ? 0 : SHOW_MS);
  });
  // the pointer left the window
  document.addEventListener("pointerout", e => {
    if(e.pointerType === "touch" || e.relatedTarget) return;
    clearTimeout(showTimer); showTimer = null;
    if(anchor && via === "pointer") leaveSoon();
  });
  document.addEventListener("pointerdown", e => { pressed = tipTarget(e.target); if(!tipEl.contains(e.target)) hideTip(); }, true);
  document.addEventListener("focusin", e => {
    const t = tipTarget(e.target);
    if(!t || !e.target.matches?.(":focus-visible")){ if(via === "focus") hideTip(); return; }
    if(t === anchor) return;
    if(via === "focus" || !anchor) hideTip();
    schedule(t, "focus", FOCUS_MS);
  });
  document.addEventListener("focusout", e => {
    if(showTimer && via !== "pointer") { clearTimeout(showTimer); showTimer = null; }
    if(via === "focus" && anchor && (e.target === anchor || anchor.contains(e.target))) hideTip();
  });
  // WCAG 1.4.13: Escape dismisses it without moving focus or the pointer. The key goes on to do
  // what it does there too (close the panel or menu around the control), so a keyboard user who
  // lands on a control with a tooltip never needs two Escapes
  document.addEventListener("keydown", e => {
    if(e.key === "Escape"){ if(anchor) hideTip(); }
    else if(e.key !== "Shift" && via === "pointer") hideTip();
  }, true);
  for(const t of ["scroll", "wheel"]) document.addEventListener(t, () => { if(anchor) hideTip(); }, { capture: true, passive: true });
  addEventListener("resize", () => { if(anchor) hideTip(); });
  addEventListener("blur", () => hideTip());
}
function leaveSoon(){
  clearTimeout(showTimer); showTimer = null;
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => { hideTimer = null; hideTip(); }, GRACE_MS);
}
