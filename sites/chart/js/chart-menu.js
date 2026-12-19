/* ---------------- the chart's right-click menu (item 30; item 37 adds its entries) ----------------
   A right click (or a long press: the browser's contextmenu) on the main pane opens #chartMenu at
   the pointer with the entries registered here, each told the price under the pointer:
     registerChartMenuItem({ id, order, label(ctx) -> text, hint?(ctx) -> text, run(ctx),
                             disabled?(ctx) -> "" | why })
     ctx = { price (as drawn at that height), symbol (the bars on screen), x, y (in the pane),
             chart (item 39: the instance whose pane was pressed, js/chart-instance.js) }
   Item 30: "Add alert at 342.10…" (js/alerts.js). Item 37 (drawing tools, js/draw-ui.js): "Draw horizontal
   line at …", "Copy price …", "Reset view", "Chart settings…", and a drawing's own menu: an entry with
   `scope: "drawing"` shows only when the right click is on a drawing (ctx.drawing: its id; the hit test is
   the drawing engine's, handed in with setMenuTarget), the others only when it is not. With no entry
   registered, or no bars on screen, the browser's own menu shows. The menu's keys are the app's
   menu pattern (Arrow keys wrapping, Home / End, type-ahead, Enter, Escape back to the chart).
   Item 37: openListMenu(list, anchor) shows any list of choices in the same menu (the floating toolbar's
   colour, width, style and timeframe pickers). */
import { $, toast } from "./dom.js";
import { viewOnScreen } from "./state.js";
import { activeColumn, forEachChart } from "./chart-instance.js";
import { closeMenus, toggleMenu } from "./toolbar.js";
import { menuMove, menuTypeahead, isTypeaheadKey } from "./menu-nav.js";
import { setTip } from "./tooltip.js";

const entries = new Map();
let back = null;                 // where focus goes back to when the menu closes
/** Add (or replace, by id) an entry of the chart's menu. Item 37: `scope` "chart" (default) or "drawing". */
export function registerChartMenuItem(spec){
  if(spec && spec.id && typeof spec.run === "function" && typeof spec.label === "function") entries.set(spec.id, spec);
}
export const chartMenuEntries = (scope = null) => [...entries.values()].filter(e => scope == null || (e.scope || "chart") === scope)
  .sort((a, b) => (a.order ?? 50) - (b.order ?? 50));
/* Item 37: fn(inst, x, y) -> the id of the drawing at pane (x, y), or null (js/drawings.js drawingAt, by js/draw-ui.js);
   and fn(inst, id) when the menu opens on it (it is selected). */
let target = null, onTarget = null;
export function setMenuTarget(fn, picked = null){ target = typeof fn === "function" ? fn : null; onTarget = typeof picked === "function" ? picked : null; }

function item(label, hint, why, { swatch = null, checked = null, icon = null } = {}){
  const b = document.createElement("button");
  b.type = "button"; b.className = "mi"; b.tabIndex = -1; b.setAttribute("role", checked == null ? "menuitem" : "menuitemradio");
  if(checked != null) b.setAttribute("aria-checked", checked ? "true" : "false");
  if(swatch){ const s = document.createElement("span"); s.className = "swatch"; s.style.setProperty("--ind", swatch); s.setAttribute("aria-hidden", "true"); b.append(s); }
  // item 37 part 2: a tool's icon (constant markup of js/draw-icons.js, never data)
  if(icon){ const s = document.createElement("span"); s.className = "mi-ic"; s.setAttribute("aria-hidden", "true"); s.innerHTML = icon; b.append(s); }
  const l = document.createElement("span"); l.className = "lbl"; l.textContent = label;
  if(hint){ const h = document.createElement("span"); h.className = "hint"; h.textContent = hint; l.append(h); }
  b.append(l);
  if(checked != null){ const t = document.createElement("span"); t.className = "tick"; t.textContent = "✓"; t.setAttribute("aria-hidden", "true"); b.append(t); }
  if(why){ b.setAttribute("aria-disabled", "true"); setTip(b, why); }
  return b;
}
const items = m => [...m.querySelectorAll(".mi")];
const itemLabel = b => (b.querySelector(".lbl")?.firstChild?.textContent ?? "").trim();
function close(){
  closeMenus();
  const to = back && back.isConnected ? back : activeColumn();
  back = null;
  to?.focus?.({ preventScroll: true });
}

/** The context of a pointer at client (x, y) over chart `inst`'s main pane, or null (no bars there). */
export function chartContextAt(inst, clientX, clientY){
  const pane = inst?.host("main");
  if(!pane || !inst.view.hasSeries()) return null;
  const r = pane.getBoundingClientRect(), x = clientX - r.left, y = clientY - r.top;
  if(!(y >= 0 && y <= r.height && x >= 0 && x <= r.width)) return null;
  const price = inst.view.yToPrice(y);
  if(price == null || !Number.isFinite(price)) return null;
  const m = inst.model, sv = viewOnScreen(m);
  const drawing = target ? target(inst, x, y) || null : null;           // item 37: a right click on a drawing
  return { price, symbol: String(sv.symbol || m.symbol || ""), x, y, chart: inst, drawing };
}
/** Open the menu for `ctx` at client (x, y). False when there is nothing to show. Item 37: a drawing's own entries
    when ctx.drawing names one, else the chart's. */
export function openChartMenu(ctx, clientX, clientY){
  const list = ctx ? chartMenuEntries(ctx.drawing ? "drawing" : "chart").filter(e => !e.shown || e.shown(ctx)) : [];
  if(!ctx || !list.length) return false;
  if(ctx.drawing) onTarget?.(ctx.chart, ctx.drawing);
  return showMenu(list.map(e => ({ label: e.label(ctx), hint: typeof e.hint === "function" ? e.hint(ctx) : "",
                                   why: typeof e.disabled === "function" ? e.disabled(ctx) || "" : "", sep: !!e.sep, run: () => e.run(ctx) })),
                  { getBoundingClientRect: () => ({ left: clientX, right: clientX, top: clientY - 6, bottom: clientY - 6, width: 0, height: 0 }), getAttribute: () => null });
}
/** Item 37: a list of choices in the same menu, opened under `anchor` (a button: focus goes back to it):
    [{label, hint?, why? (disabled: the reason), swatch? (a colour), icon? (a tool's), checked? (a radio choice), sep? (a
    line above), run()}]. Item 37 part 2: `opts.side` "right": beside the button, its top at the button's (the rail's
    fly-outs), kept inside the window. */
export function openListMenu(list, anchor, opts = {}){
  if(!anchor || !Array.isArray(list) || !list.length) return false;
  if(opts.side !== "right") return showMenu(list, anchor, anchor);
  const r = anchor.getBoundingClientRect?.() || { right: 0, top: 0 };
  const beside = { getBoundingClientRect: () => ({ left: r.right + 6, right: r.right + 6, top: r.top, bottom: r.top - 6, width: 0, height: 0 }), getAttribute: () => null };
  const ok = showMenu(list, beside, anchor);
  const m = $("#chartMenu"), h = m?.offsetHeight || 0, H = globalThis.innerHeight || 0;
  if(ok && m && h > 0 && H > 0) m.style.top = Math.max(4, Math.min(r.top, H - 4 - h)) + "px";
  return ok;
}
function showMenu(list, anchor, backTo = null){
  const m = $("#chartMenu");
  if(!m) return false;
  closeMenus();
  m.textContent = "";
  for(const e of list){
    const b = item(e.label, e.hint || "", e.why || "", { swatch: e.swatch || null, checked: e.checked ?? null, icon: e.icon || null });
    if(e.sep) b.classList.add("mi-sep");
    b.addEventListener("click", () => {
      if(b.getAttribute("aria-disabled") === "true"){ toast(b.dataset.tip || "Not available"); return; }
      const to = back; closeMenus();
      back = null;
      e.run();
      // back to the button it was opened from, unless what ran put the focus somewhere (a dialog); the item just
      // hidden may still hold it for a moment
      const f = document.activeElement;
      if(to && to.isConnected && (!f || f === document.body || m.contains(f))) to.focus?.({ preventScroll: true });
    });
    m.append(b);
  }
  const a = document.activeElement;
  back = backTo || (a && a !== document.body && !m.contains(a) ? a : null);
  toggleMenu("#chartMenu", anchor);
  const all = items(m);
  (all.find(b => b.getAttribute("aria-checked") === "true") || all[0])?.focus({ preventScroll: true });
  return true;
}
/* Item 38: a right click on the price axis is the scale menu's (js/scale.js registers fn(e, inst) -> true when
   it took the event; item 39: `inst` the chart whose pane it was). */
let axisMenu = null;
export function setAxisMenu(fn){ axisMenu = typeof fn === "function" ? fn : null; }
/** Chart `inst`'s main pane: its contextmenu opens this menu (or the scale's on its price axis). initChartMenu
    attaches the charts on the page; item 39 part 2, a new cell (fix round 1: the listener goes with the chart,
    inst.signal). */
export function attachChartMenu(inst){
  const pane = inst.host("main");
  if(!pane) return;
  pane.addEventListener("contextmenu", e => {
    if(axisMenu && axisMenu(e, inst)){ e.preventDefault(); return; }      // item 38
    const ctx = chartContextAt(inst, e.clientX, e.clientY);
    if(!ctx || !entries.size) return;                 // the browser's own menu
    e.preventDefault();
    openChartMenu(ctx, e.clientX, e.clientY);
  }, { signal: inst.signal });
}
/** Wire every chart's contextmenu and the menu's keys (main.js boot). */
export function initChartMenu(){
  const m = $("#chartMenu");
  if(!m) return;
  forEachChart(attachChartMenu);
  m.addEventListener("keydown", e => {
    const all = items(m), i = all.indexOf(document.activeElement);
    if(e.key === "Escape"){ e.preventDefault(); e.stopPropagation(); close(); return; }
    if(e.key === "Tab"){ e.preventDefault(); close(); return; }
    if(isTypeaheadKey(e)){
      e.preventDefault(); e.stopPropagation();
      const k = menuTypeahead(all.map(itemLabel), i, e.key);
      if(k != null) all[k].focus();
      return;
    }
    const j = menuMove(i, all.length, e.key);
    if(j != null){ e.preventDefault(); all[j].focus(); }
  });
}
