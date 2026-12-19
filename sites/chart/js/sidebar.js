/* ---------------- the sidebar: tab host, icon rail, resizable width (item 44) ----------------
   #side holds the panel (#sidePanel: the tab panels and the shared footer) and, on its right
   edge, the icon rail (#sideRail: one tab button per registered tab, then the collapse button).
   Only tabs whose feature exists are registered, so the rail never shows a dead tab.

   Adding a tab (items 12 Details, 14 Performance, 15 Financials, 21 News, 28 Portfolio, 30 Alerts,
   33 Calendar, 34 Notes) is one call, before or after main.js starts the sidebar:
     const tab = registerSidebarTab({ id: "news", label: "News", icon: "<svg …>", order: 40,
                                      mount(panel){ … build the tab's content into `panel` … },
                                      onShow(){ … start refreshing }, onHide(){ … stop } });
     tab.setBadge(3)      // a count on the rail button (null / 0 / "" removes it)
     tab.setHidden(true)  // off the rail while it does not apply (item 15 for an index or FX)
   - `mount(panel)` runs once, the first time the tab is shown (nothing is fetched for a tab nobody
     opened); `panel` is a <section role="tabpanel"> made for it (or pass `panel` to adopt an
     existing element, as the watchlist does).
   - `onShow()` / `onHide()` run whenever the tab becomes / stops being what the user sees: it is
     the selected tab AND the sidebar is open (items 21 and 22 refresh only while visible).
     isTabShown(id) asks the same; onSidebarChange(fn) hears every change ({tab, open}).
   - `order` places it on the rail (Watchlist is 0; ties keep the registration order).

   Saved with the view (persist "view"; schema-2 view.sidebarTab / sidebarWidth / sidebarOpen):
   the last tab (a saved tab that is not on the rail shows the first tab and is kept for when it
   comes back, unless keyboard focus is inside that first tab's panel then: it becomes the saved
   tab, item 15 fix round 1), the width (220-520 px, layout-model.js; double-click or Enter on the edge resets it
   to 272) and whether the panel is open (closed leaves only the rail). The top bar's sidebar
   button, the rail's collapse button and a click on the selected tab all open / close it.
   Dragging the edge resizes and paints the charts synchronously each frame (chart.js
   beginLiveResize / resizeChartsNow) and redraws the drawing overlay at once (drawings.js
   syncOverlaySize), so the chart never shows a frame at a stale width. */
import { $ } from "./dom.js";
import { state, persist } from "./state.js";
import { SIDEBAR, clampSidebarWidth, sidebarDragWidth, sidebarKeyWidth, railTabs, pickTab } from "./layout-model.js";
import { menuMove } from "./menu-nav.js";
import { resizeAllNow, beginLiveResizeAll, endLiveResizeAll } from "./drawings.js";   // item 39: every chart and its overlay
import { setTip } from "./tooltip.js";
import { activeColumn } from "./chart-instance.js";   // item 39 part 2: focus goes back to the active chart's column

const tabs = new Map();            // id -> tab record
let seq = 0, started = false, current = null;
let hookTab = null;                // the tab whose onShow ran last without its onHide yet (null: none)
let heardKey = null;               // "<selected tab>|<open>" the onSidebarChange listeners last heard
let hold = 0;                      // > 0 while selectTab makes several changes: one notify at its end
const listeners = new Set();
const tabListeners = new Set();    // item 46: told when the tabs on the rail (or a badge) change
/* Item 46: how the sidebar is presented (js/layout.js, from the window's width):
   - "docked"  (>= 1,100 px): beside the chart, open or collapsed as saved (state.watchOpen);
   - "overlay" (700-1,099 px): collapsed to its rail whenever the window enters this width; it opens
     over the chart with a scrim (#sideScrim) and closes again with the scrim, Escape or the
     selected tab. That open state is the moment's only (`transientOpen`): the saved docked state
     is not touched, so a wider window shows the sidebar as it was saved;
   - "view"    (< 700 px): the phone's full-screen view, open while the tab bar shows it. */
let mode = "docked", transientOpen = false;
const openNow = () => mode === "docked" ? state.watchOpen !== false : transientOpen;
/** Is the panel shown now (in any presentation)? */
export const isSidebarOpenNow = () => openNow();
export const sidebarMode = () => mode;
/** Item 40 fix round 1: what had the focus when the overlay opened (Escape gives it back), while it can still be seen; else null. */
let openedFrom = null;
export const sidebarOpener = () => openedFrom && openedFrom.isConnected !== false && openedFrom.offsetParent !== null ? openedFrom : null;
/** Fix round 2: where the focus goes when a shortcut or a press hides the panel: that opener for the overlay, else the
    chart. Never the rail's tabs: their arrows change the tab, which opens the panel again. */
export function sidebarReturn(){
  const from = mode === "overlay" ? sidebarOpener() : null;
  return from && !from.closest?.("#sideTablist") ? from : activeColumn();
}
/** Item 46: present the sidebar as `m` ("docked" | "overlay" | "view"); the overlay and the view
    start closed. */
export function setSidebarMode(m){
  const next = m === "overlay" || m === "view" ? m : "docked";
  if(next === mode) return;
  mode = next; transientOpen = false;
  const s = side(); if(s) s.dataset.mode = next;
  paintOpen();
  if(!started) return;                  // item 25 fix round 1: initSidebar shows the tab
  syncCharts();
  for(const t of tabs.values()) paintTab(t);
  notify();
}
/** Item 46: fn() after the rail's tabs or a badge changed (the phone's tab bar lists the same). */
export function onSidebarTabsChange(fn){ tabListeners.add(fn); return () => tabListeners.delete(fn); }
const tellTabs = () => { for(const fn of [...tabListeners]){ try{ fn(); }catch(e){ console.error(e); } } };
/** Measurement hook: synchronous chart resizes (drag frames, a collapse / expand, a reset). */
export const sidebarStats = { syncs: 0, frames: 0 };

const side = () => $("#side");
const ids = () => railTabs([...tabs.values()]).map(t => t.id);

/** Register a sidebar tab; returns {id, setBadge(v), setHidden(on), select(), isShown(), panel()}.
    See the header for the fields. */
export function registerSidebarTab(spec){
  const { id, label, icon = "", order = 100, panel = null, mount = null, onShow = null, onHide = null } = spec || {};
  if(typeof id !== "string" || !/^[a-z][a-z0-9-]*$/.test(id)) throw new Error("registerSidebarTab: id must be a lower-case word");
  if(tabs.has(id)) throw new Error(`registerSidebarTab: "${id}" is already registered`);
  const t = { id, label: String(label || id), icon, order: Number.isFinite(order) ? order : 100, seq: ++seq,
              panel, mount, onShow, onHide, hidden: !!spec.hidden, badge: null, btn: null, mounted: !!panel && !mount };
  tabs.set(id, t);
  if(spec.badge != null) t.badge = String(spec.badge);
  if(started){ renderRail(); settle(); }
  return {
    id,
    setBadge(v){ const b = v == null || v === 0 || v === "" ? null : String(v); if(b !== t.badge){ t.badge = b; paintTab(t); tellTabs(); } },
    setHidden(on){ if(t.hidden === !!on) return; t.hidden = !!on; if(started){ renderRail(); settle(on ? null : id); } },
    select(){ selectTab(id); },
    isShown: () => isTabShown(id),
    panel: () => panelOf(t),
  };
}
/** The tabs on the rail in order, [{id, label, icon, badge}] (item 46's phone tab bar can list the
    same tabs and show one with selectTab). */
export const listSidebarTabs = () => railTabs([...tabs.values()]).map(t => ({ id: t.id, label: t.label, icon: t.icon, badge: t.badge }));
/** Item 40: every registered tab in rail order, the ones off the rail now too ([{id, label, hidden}]): a
    tab keeps its Alt+digit whichever symbol is shown. */
export const allSidebarTabs = () => [...tabs.values()].sort((a, b) => a.order - b.order || a.seq - b.seq).map(t => ({ id: t.id, label: t.label, hidden: t.hidden }));
/** The tab the user sees (selected, and the sidebar open), or null. */
export const shownTab = () => started && openNow() && current ? current : null;
export const isTabShown = id => shownTab() === id;
export const selectedTab = () => current;
/** fn({tab, open}) after every change of the selected tab or the open state. Returns an unsubscribe. */
export function onSidebarChange(fn){ listeners.add(fn); return () => listeners.delete(fn); }

function panelOf(t){
  if(!t.panel){
    const host = $("#sideTabs");
    const p = document.createElement("section");
    p.className = "side-tab"; p.id = "sidePanel-" + t.id;
    p.setAttribute("role", "tabpanel");
    p.hidden = true;
    host?.append(p);
    t.panel = p;
  }
  if(!t.panel.id) t.panel.id = "sidePanel-" + t.id;
  return t.panel;
}
function makeTabButton(t){
  const b = document.createElement("button");
  b.type = "button"; b.className = "rail-tab"; b.id = "sideTab-" + t.id;
  b.setAttribute("role", "tab");
  b.dataset.tab = t.id;
  b.dataset.cmd = "tab." + t.id;                // item 40: its shortcut (tooltip, aria-keyshortcuts)
  const ic = document.createElement("span"); ic.className = "rail-ic"; ic.setAttribute("aria-hidden", "true");
  ic.innerHTML = t.icon;                        // the registering module's own static SVG
  const badge = document.createElement("span"); badge.className = "rail-badge"; badge.hidden = true;
  b.append(ic, badge);
  return b;
}
/** The rail's tab buttons in order (created once per tab; hidden tabs are taken off). */
function renderRail(){
  const list = $("#sideTablist"); if(!list) return;
  const want = railTabs([...tabs.values()]);
  for(const t of tabs.values()) if(t.hidden && t.btn && t.btn.parentNode) t.btn.remove();
  // final audit A5: a panel whose tab is off the rail (Financials for an index) names itself: aria-labelledby would point
  // at a button that is not on the page
  for(const t of tabs.values()) if(t.hidden && t.panel) nameTabPanel(t.panel, null, t.label);
  let cursor = list.firstElementChild;
  for(const t of want){
    if(!t.btn){ t.btn = makeTabButton(t); }
    const p = panelOf(t);
    t.btn.setAttribute("aria-controls", p.id);
    nameTabPanel(p, t.btn.id, t.label);
    if(t.btn === cursor) cursor = cursor.nextElementSibling;
    else list.insertBefore(t.btn, cursor);
    paintTab(t);
  }
  tellTabs();
}
/** A tab panel's name: by its rail tab (`btnId`) while that is on the rail, else its own aria-label (written on a change). */
function nameTabPanel(p, btnId, label){
  if(btnId){
    if(p.getAttribute("aria-labelledby") !== btnId) p.setAttribute("aria-labelledby", btnId);
    if(p.getAttribute("aria-label") !== null) p.removeAttribute("aria-label");
  } else {
    if(p.getAttribute("aria-labelledby") !== null) p.removeAttribute("aria-labelledby");
    if(p.getAttribute("aria-label") !== label) p.setAttribute("aria-label", label);
  }
}
function paintTab(t){
  const b = t.btn; if(!b) return;
  const sel = t.id === current;
  const name = t.badge ? `${t.label} (${t.badge})` : t.label;
  if(b.getAttribute("aria-selected") !== String(sel)) b.setAttribute("aria-selected", String(sel));
  const closes = sel && openNow();
  // item 40 fix round 1: the keys beside it are those of what the tooltip says (the tab's own key only shows it)
  if(closes) b.dataset.tipCmd = "sidebar.toggle"; else delete b.dataset.tipCmd;
  const tip = closes ? `${name}: click to ${mode === "docked" ? "collapse the sidebar" : "close it"}` : name;
  setTip(b, tip);
  if(b.getAttribute("aria-label") !== name) b.setAttribute("aria-label", name);
  b.tabIndex = sel ? 0 : -1;                  // roving tab stop (ArrowUp / ArrowDown move along the rail)
  b.classList.toggle("on", sel);
  const badge = b.querySelector(".rail-badge");
  if(badge){ badge.hidden = !t.badge; if(badge.textContent !== (t.badge || "")) badge.textContent = t.badge || ""; }
}

/** Pick the tab to show (the saved one when it is on the rail), mount it, show its panel.
    `back`: the id of a tab that has just come back onto the rail (setHidden(false)). Item 15 fix
    round 1: while the saved tab is off the rail the first tab is shown in its place; when the
    saved tab comes back (Financials with the next stock) while keyboard focus is inside the panel
    shown in its place (a watchlist row the user clicked or walks with the arrow keys), that panel
    stays and becomes the saved tab, so the list is not taken away from under the pointer and
    focus is not dropped to the page. Without focus there (the symbol came from the search, say),
    the saved tab comes back as before. */
function settle(back = null){
  const on = ids();
  let id = pickTab(state.sidebarTab, on);
  if(back && id === back && state.sidebarTab === back && current && current !== back && on.includes(current)
     && openNow() && focusInside(current)){
    state.sidebarTab = id = current;
    persist("view");
  }
  if(id !== current) show(id);
  else { for(const t of tabs.values()) paintTab(t); notify(); }
}
/** Is keyboard focus inside tab `id`'s panel? */
function focusInside(id){
  const p = tabs.get(id)?.panel, a = typeof document !== "undefined" ? document.activeElement : null;
  return !!(p && a && typeof p.contains === "function" && p.contains(a));
}
function show(id){
  current = id;
  for(const t of tabs.values()){
    const p = t.panel; const sel = t.id === id;
    if(sel && !t.mounted){ t.mounted = true; try{ t.mount?.(panelOf(t)); }catch(e){ console.error(e); } }
    if(p && p.hidden !== !sel) p.hidden = !sel;
    paintTab(t);
  }
  notify();
}
/** Tell what changed: the hooks follow the tab the user sees (onHide of the one that stops being
    seen, then onShow of the new one), the listeners the selected tab and the open state. */
function notify(){
  if(hold) return;
  const tab = shownTab();
  if(tab !== hookTab){
    const prev = hookTab;
    hookTab = tab;
    if(prev){ try{ tabs.get(prev)?.onHide?.(); }catch(e){ console.error(e); } }
    if(tab){ try{ tabs.get(tab)?.onShow?.(); }catch(e){ console.error(e); } }
  }
  const open = openNow(), key = `${current}|${open}`;
  if(key === heardKey) return;
  heardKey = key;
  for(const fn of [...listeners]){ try{ fn({ tab: current, open }); }catch(e){ console.error(e); } }
}

/** Show tab `id` (and open the sidebar). Saved as the last tab. */
export function selectTab(id, { open = true, save = true, focus = false } = {}){
  const t = tabs.get(id); if(!t || t.hidden) return;
  const opening = open && !openNow();
  const changed = state.sidebarTab !== id || opening;
  state.sidebarTab = id;
  // fix round 1: open the panel and switch the tab as one change, told once at the end, so a
  // collapsed sidebar opened on another tab runs only the new tab's onShow (not the old tab's
  // onShow and onHide first) and the listeners hear one event, naming the new tab
  hold++;
  try{
    if(opening) applyOpen(true);
    if(current !== id) show(id); else paintTab(t);
  }finally{ hold--; }
  notify();
  if(focus) t.btn?.focus();
  if(save && changed) persist("view");
}

/** The panel open (true) or only the rail (false). */
export function setSidebarOpen(open, { save = true } = {}){
  if(openNow() === !!open) return;
  applyOpen(!!open);
  if(save && mode === "docked") persist("view");     // item 46: an overlay's or a view's open state is not saved
}
export const toggleSidebar = () => setSidebarOpen(!openNow());
function applyOpen(open){
  if(mode === "docked") state.watchOpen = open; else transientOpen = open;
  if(open){ const a = document.activeElement; openedFrom = a && a !== document.body ? a : null; }
  paintOpen();
  syncCharts();
  for(const t of tabs.values()) paintTab(t);
  notify();
}
function paintOpen(){
  const open = openNow(), s = side();
  if(s) s.classList.toggle("collapsed", !open);
  const p = $("#sidePanel"); if(p && p.hidden !== !open) p.hidden = !open;
  const tb = $("#watchBtn"); if(tb) tb.setAttribute("aria-pressed", open ? "true" : "false");
  const tg = $("#sideToggle");
  if(tg){
    tg.setAttribute("aria-expanded", open ? "true" : "false");
    const tip = mode !== "docked" ? (open ? "Close the sidebar" : "Open the sidebar") : open ? "Collapse the sidebar" : "Expand the sidebar";
    tg.setAttribute("aria-label", tip); setTip(tg, tip);
  }
  // item 46: the overlay's scrim (a click on it closes the overlay, js/layout.js)
  const scrim = $("#sideScrim");
  if(scrim){ const h = !(mode === "overlay" && open); if(scrim.hidden !== h) scrim.hidden = h; }
}

/** The panel's width (220-520 px; the layout narrows it further on a small window, app.css). */
export function setSidebarWidth(w, { save = true, sync = true } = {}){
  const v = clampSidebarWidth(w);
  const changed = v !== state.sidebarWidth;
  state.sidebarWidth = v;
  paintWidth();
  if(sync) syncCharts();
  if(save && changed) persist("view");
}
function paintWidth(){
  const s = side(); if(!s) return;
  const v = clampSidebarWidth(state.sidebarWidth) + "px";
  if(s.style.getPropertyValue?.("--side-w") !== v) s.style.setProperty("--side-w", v);
  const g = $("#sideGrip");
  if(g){ const n = String(clampSidebarWidth(state.sidebarWidth)); if(g.getAttribute("aria-valuenow") !== n) g.setAttribute("aria-valuenow", n); }
}
function syncCharts(){
  if(!started) return;
  sidebarStats.syncs++;
  resizeAllNow();
}

/* ---- dragging the panel's left edge ---- */
let drag = null;
function startDrag(e){
  if(drag || e.button > 0 || !openNow()) return;
  e.preventDefault();
  const g = e.currentTarget, panel = $("#sidePanel");
  try{ g.setPointerCapture?.(e.pointerId); }catch(err){}
  const w0 = panel && panel.getBoundingClientRect ? Math.round(panel.getBoundingClientRect().width) : state.sidebarWidth;
  drag = { g, w0: clampSidebarWidth(w0), x0: e.clientX, x: e.clientX, queued: false, id: e.pointerId };
  g.classList.add("dragging"); side()?.classList.add("resizing");
  beginLiveResizeAll();
}
function dragFrame(){
  if(!drag) return;
  drag.queued = false;
  sidebarStats.frames++;
  const w = sidebarDragWidth(drag.w0, drag.x0, drag.x);
  if(w === state.sidebarWidth) return;
  state.sidebarWidth = w;
  paintWidth();
  syncCharts();
}
function moveDrag(e){
  if(!drag || (drag.id != null && e.pointerId != null && e.pointerId !== drag.id)) return;
  drag.x = e.clientX;
  if(!drag.queued){ drag.queued = true; requestAnimationFrame(dragFrame); }
}
function endDrag(){
  if(!drag) return;
  const d = drag;
  if(d.queued) dragFrame();
  drag = null;
  d.g.classList.remove("dragging"); side()?.classList.remove("resizing");
  endLiveResizeAll();
  persist("view");
}

/** Apply the saved sidebar state (boot, and Import / Reset through main.js applyRemote). */
export function applySidebarState(){
  paintWidth();
  paintOpen();
  if(started){ syncCharts(); settle(); }
}

/** Wire the rail, the collapse button, the edge, and show the saved tab (main.js boot, after the
    built-in tabs are registered). */
export function initSidebar(){
  const list = $("#sideTablist"), grip = $("#sideGrip"), tg = $("#sideToggle");
  list?.addEventListener("click", e => {
    const b = e.target.closest?.(".rail-tab"); if(!b) return;
    const id = b.dataset.tab;
    // the selected tab of an open sidebar collapses it (as an editor's activity bar); any other opens it
    if(id === current && openNow()){
      setSidebarOpen(false);
      // item 40 fix round 2: by a press (detail: not Enter or Space, whose focus stays on its button): the arrows move the chart next
      if(e.detail > 0) sidebarReturn()?.focus?.();
    }
    else selectTab(id);
  });
  list?.addEventListener("keydown", e => {
    const b = e.target.closest?.(".rail-tab"); if(!b) return;
    const all = [...list.querySelectorAll(".rail-tab")], i = all.indexOf(b);
    const j = menuMove(i, all.length, e.key);
    if(j == null) return;
    e.preventDefault();
    selectTab(all[j].dataset.tab, { focus: true });
  });
  tg?.addEventListener("click", toggleSidebar);
  if(grip){
    grip.addEventListener("pointerdown", startDrag);
    grip.addEventListener("pointermove", moveDrag);
    for(const t of ["pointerup", "pointercancel", "lostpointercapture"]) grip.addEventListener(t, endDrag);
    grip.addEventListener("dblclick", e => { e.preventDefault(); setSidebarWidth(SIDEBAR.def); });
    grip.addEventListener("keydown", e => {
      const w = sidebarKeyWidth(clampSidebarWidth(state.sidebarWidth), e.key, e.shiftKey);
      if(w == null) return;
      e.preventDefault();
      setSidebarWidth(w);
    });
    grip.setAttribute("aria-valuemin", String(SIDEBAR.min));
    grip.setAttribute("aria-valuemax", String(SIDEBAR.max));
  }
  globalThis.addEventListener?.("blur", endDrag);
  started = true;
  renderRail();
  paintWidth();
  paintOpen();
  settle();
}
/** Tests: forget every tab (a fresh page). */
export function resetSidebarForTests(){ tabs.clear(); seq = 0; started = false; current = null; hookTab = null; heardKey = null; hold = 0; listeners.clear(); drag = null;
  tabListeners.clear(); mode = "docked"; transientOpen = false; openedFrom = null; }
