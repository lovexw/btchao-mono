/* ---------------- the bottom drawer (item 44) ----------------
   A reusable panel that slides up over the chart area (it covers the chart; the chart keeps its
   size, so nothing is resized or re-fetched under it), to a height the user drags. One drawer is
   open at a time; opening another replaces the first. Built for item 32's watchlist table view
   and item 15's Financials:
     const d = openDrawer({ id: "table", title: "Watchlist table", mount(body, d){ …fill body… },
                            onClose(){ … } });
     d.setTitle("…"); d.close(); drawerOpen() === "table"
   - `mount(body, api)` builds the content into the drawer's body (emptied for every opening).
   - The top edge is a separator (role="separator"): drag it, or ArrowUp / ArrowDown (8 px, Shift
     40), Enter or a double-click for the default height (45% of the chart column). The height is
     kept (view.drawerHeight, persist "view"); at least 120 px, and at most the column less 48 px
     (layout-model.js clampDrawerHeight; app.css caps it the same way when the window shrinks).
   - Escape inside the drawer, or its ✕, closes it; focus goes back to where it was when the drawer
     opened if it was inside the drawer.
   - The slide is a 160 ms transform (none with prefers-reduced-motion).
   - Final audit A5: what it covers is out of reach while it is covered (a Tab stop is never wholly hidden under it, a
     covered link is no pointer target): a pane, a splitter or a Tab stop of the chart area wholly under the drawer is
     inert, and a chart's corner mark (final audit A9: the ChartDesk mark, chart.js updateMark; was the library's
     TradingView logo) is hidden while its middle is under the drawer, through its pane's class `mark-under` (app.css:
     the view moves the mark between panes, so the class is the pane's). Measured when the
     drawer opens or is resized and, while it is open, whenever the chart area or a pane in it changes size (panes
     added, dragged, maximised, another layout) and (fix round 1) in the next frame after its content changes (the
     legend's rows and labels built again, a row or "+N more" shown; fix round 2: not a value's colour); all given back
     when it closes. */
import { $ } from "./dom.js";
import { state, persist } from "./state.js";
import { clampDrawerHeight, separatorStep, DRAWER } from "./layout-model.js";
import { setTip } from "./tooltip.js";

let el = null, cur = null, drag = null, hideTimer = null;
const SLIDE_MS = 180;

function build(){
  if(el && el.parentNode) return el;
  const host = $("#chartArea") || $("#chartCol");     // item 39 part 2: over every chart of the layout
  el = document.createElement("section");
  el.id = "drawer"; el.className = "drawer"; el.hidden = true;
  el.setAttribute("role", "region"); el.setAttribute("aria-labelledby", "drawerTitle");
  el.innerHTML = `<div class="drawer-grip" role="separator" aria-orientation="horizontal" tabindex="0" aria-label="Resize the drawer"></div>
    <div class="drawer-head"><h2 id="drawerTitle"></h2><button class="dlg-x drawer-x" type="button" aria-label="Close the drawer" data-tip="Close (Esc)">✕</button></div>
    <div class="drawer-body"></div>`;
  host.append(el);
  const grip = el.querySelector(".drawer-grip");
  grip.setAttribute("aria-valuemin", String(DRAWER.min));
  setTip(grip, "Drag to resize; double-click (or Enter) for the default height; arrow keys move it");
  el.querySelector(".drawer-x").addEventListener("click", () => closeDrawer());
  el.addEventListener("keydown", e => { if(e.key === "Escape"){ e.preventDefault(); e.stopPropagation(); closeDrawer(); } });
  grip.addEventListener("pointerdown", e => {
    if(e.button > 0) return;
    e.preventDefault();
    try{ grip.setPointerCapture?.(e.pointerId); }catch(err){}
    drag = { y0: e.clientY, h0: el.getBoundingClientRect().height, id: e.pointerId };
    el.classList.add("resizing");
  });
  grip.addEventListener("pointermove", e => {
    if(!drag || (drag.id != null && e.pointerId !== drag.id)) return;
    setHeight(drag.h0 + (drag.y0 - e.clientY), false);
  });
  const end = () => { if(!drag) return; drag = null; el.classList.remove("resizing"); persist("view"); };
  for(const t of ["pointerup", "pointercancel", "lostpointercapture"]) grip.addEventListener(t, end);
  grip.addEventListener("dblclick", e => { e.preventDefault(); setHeight(null); });
  grip.addEventListener("keydown", e => {
    if(e.key === "Enter"){ e.preventDefault(); setHeight(null); return; }
    const d = separatorStep(e.key, e.shiftKey, "horizontal");
    if(d == null) return;
    e.preventDefault();
    setHeight(el.getBoundingClientRect().height - d);
  });
  return el;
}
const avail = () => ($("#chartArea") || $("#chartCol"))?.clientHeight || 0;

/* ---- final audit A5: what the drawer covers (see the header) ---- */
let underInert = new Set(), underMark = new Set(), coverRO = null, coverMO = null, coverQueued = false;
/** What may lie under it: the panes and splitters, and any Tab stop of the chart area (a legend row's buttons under a
    drawer pulled up to its tallest). */
const COVERABLE = ".pane, .pane-split, a[href], button, input, select, textarea, [tabindex]";
/** The drawer's top edge on screen once it has slid in (its layout box: the slide's transform is left out); Infinity
    while it is closed or cannot be measured. */
function drawerTop(){
  const host = el?.parentNode;
  if(!cur || !host?.getBoundingClientRect || !(el.offsetHeight > 0)) return Infinity;
  const r = host.getBoundingClientRect();
  return r.top + (host.clientTop || 0) + (host.clientHeight || 0) - el.offsetHeight;
}
/** Take out of reach what lies under the drawer now, and give back what no longer does. */
export function syncCovered(){
  const host = el?.parentNode, top = drawerTop();
  const inert = new Set(), marks = new Set();
  if(top < Infinity && host?.querySelectorAll){
    for(const x of host.querySelectorAll(COVERABLE)){
      if(el.contains(x)) continue;
      const hostEl = x.classList?.contains("pane") || x.classList?.contains("pane-split");
      if(!hostEl && !(x.tabIndex >= 0)) continue;              // (a column's tabindex -1: no Tab stop, and the layout's)
      const r = x.getBoundingClientRect?.();
      if(!r || !(r.height > 0)) continue;
      if(r.top >= top - 0.5 && (underInert.has(x) || !x.inert)) inert.add(x);      // (never one made inert by someone else)
      const mark = x.classList?.contains("pane") ? x.querySelector?.(".cd-mark") : null, mr = mark?.getBoundingClientRect?.();
      if(mr && mr.height > 0 && (mr.top + mr.bottom) / 2 >= top) marks.add(x);
    }
  }
  for(const x of underInert) if(!inert.has(x)) x.inert = false;
  for(const x of inert) if(!underInert.has(x)) x.inert = true;
  for(const x of underMark) if(!marks.has(x)) x.classList.remove("mark-under");
  for(const x of marks) if(!underMark.has(x)) x.classList.add("mark-under");
  underInert = inert; underMark = marks;
  // while it is open, the area and its panes are watched (each once: observing an element again would report it again
  // at the next frame, and that report would measure again, every frame)
  if(top < Infinity && typeof ResizeObserver === "function"){
    if(!coverRO){
      coverRO = new ResizeObserver(entries => {
        if(cur && !drag && entries?.some(r => r.target === host)) measureHeight(state.drawerHeight);
        syncCovered();
      });
      coverRO.seen = new WeakSet();
    }
    for(const x of [host, ...host.querySelectorAll(".pane")]) if(!coverRO.seen.has(x)){ coverRO.seen.add(x); coverRO.observe(x); }
  } else if(coverRO){ coverRO.disconnect(); coverRO = null; }
  // fix round 1: and what is in it (watchContent); what this measure just wrote (inert, mark-under) is no change of it
  if(top < Infinity && typeof MutationObserver === "function"){
    if(!coverMO){ coverMO = new MutationObserver(contentChanged); coverMO.observe(host, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "hidden"] }); }
    coverMO.takeRecords();
  } else if(coverMO){ coverMO.disconnect(); coverMO = null; coverQueued = false; }
}
/* Fix round 1: the chart area's content changes while the drawer is open with no change of size: the legend builds its
   rows and pane labels again at each change of the indicators (added, removed, renamed), "+N more" or a row shows or
   hides. The ResizeObserver saw none of it, so new buttons under the drawer were Tab stops (a keyboard user could remove
   an indicator they could not see), and the detached old ones were the inert ones. Such a change is measured again in the
   next frame, once however many came: an element added or taken away, or a class / hidden change of an element that is
   COVERABLE or holds one (a row, a pane label: it shows or hides the Tab stops in it). Fix round 2: a class change of
   anything else counts for nothing, so a legend value's colour class never asks for a measure, whether the value is a
   text cell or a cell holding its <b> (the OHLC change, "num up" / "num down" at each crosshair move; was: any element
   holding elements counted, so that cell asked for a measure at about every other move). A text-only cell shown or
   hidden (the HA close, Vol) can wrap the OHLC line again, as a wider value's text can; neither is looked at (they come
   with a chart type or an indicator change, whose own rows are rebuilt or shown). The drawer's own content (a table
   refreshed with each quote) is not looked at. */
function contentChanged(records){
  if(coverQueued || !cur) return;
  const els = list => [...(list || [])].some(n => n.nodeType === 1);
  const counts = r => !el.contains(r.target) && (r.type === "childList" ? els(r.addedNodes) || els(r.removedNodes)
                      : r.target.nodeType === 1 && (!!r.target.matches?.(COVERABLE) || !!r.target.querySelector?.(COVERABLE)));
  if(!records.some(counts)) return;
  coverQueued = true;
  requestAnimationFrame(() => { coverQueued = false; if(cur) syncCovered(); });
}
/** Recompute the displayed height on rotation without overwriting the user's choice. */
function measureHeight(h){
  const px = clampDrawerHeight(h, avail(), cur?.id, el.parentNode?.clientWidth);
  el.style.setProperty("--drawer-h", px + "px");
  el.querySelector(".drawer-grip").setAttribute("aria-valuenow", String(px));
  el.querySelector(".drawer-grip").setAttribute("aria-valuemax", String(Math.max(DRAWER.min, avail() - DRAWER.top)));
  return px;
}
function setHeight(h, save = true){
  const px = measureHeight(h);
  state.drawerHeight = h == null ? null : px;
  syncCovered();                                    // (final audit A5)
  if(save) persist("view");
}

/** Open a drawer (see the header). Returns its api: {id, body, setTitle(text), close(), isOpen()}. */
export function openDrawer({ id, title = "", mount = null, onClose = null } = {}){
  build();
  if(cur) closeNow(cur);
  clearTimeout(hideTimer);
  const body = el.querySelector(".drawer-body");
  body.textContent = "";
  const api = { id, body, setTitle: t => { el.querySelector("#drawerTitle").textContent = t; },
                close: () => closeDrawer(id), isOpen: () => cur === rec };
  const rec = { id, onClose, api, from: document.activeElement };
  cur = rec;
  api.setTitle(title);
  el.dataset.drawer = id || "";
  measureHeight(state.drawerHeight);
  el.hidden = false;
  // fix round 1: a transition needs a style to start from, and an element just out of display:none
  // has none until the browser computes one (an animation-frame callback runs before that frame's
  // style update, so adding .open there made the drawer appear at once). Computing the shown
  // drawer's style now (still translated down) lets adding .open slide it in.
  void globalThis.getComputedStyle?.(el).transform;
  el.classList.add("open");
  try{ mount?.(body, api); }catch(e){ console.error(e); }
  syncCovered();                                    // (final audit A5: shown, its height set)
  return api;
}
function closeNow(rec){
  cur = null;
  try{ rec.onClose?.(); }catch(e){ console.error(e); }
}
/** Close the drawer (`id`: only if that one is open). */
export function closeDrawer(id){
  if(!cur || (id != null && cur.id !== id)) return;
  const rec = cur, inside = el.contains(document.activeElement);
  closeNow(rec);
  syncCovered();                                    // (final audit A5: everything given back)
  el.classList.remove("open");
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => { if(!cur){ el.hidden = true; el.querySelector(".drawer-body").textContent = ""; } }, SLIDE_MS);
  if(inside && rec.from && rec.from.isConnected) rec.from.focus?.();
}
/** The id of the open drawer, or null. */
export const drawerOpen = () => cur ? cur.id : null;
