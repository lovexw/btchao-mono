/* ---------------- item 46: the layout on the page (breakpoints, More panel, phone views) ----------------
   responsive.js decides; this module applies it whenever the window crosses a breakpoint or the
   pointer kind changes:
   - <html data-layout="full|tablet|phone" data-coarse data-more>: CSS keys a few rules off them
     (the layout itself is media queries in app.css, so the first paint is already right);
   - the "More" panel (#moreSheet): the top bar's chart and app groups move into it below 900 px
     (on a phone also the drawing tools and the status bar's display controls). Each control is the
     real element, moved with its listeners and state, and put back where it was (a placeholder
     comment marks the spot) when the window grows again; a button a later item adds to one of
     those groups while it is moved follows it in. Below 700 px the panel is the tab bar's
     full-screen "More" view; between 700 and 899 px a panel under the More button (Escape, a
     click outside it or Tab out of it closes it, focus goes back to the button);
   - the sidebar's presentation (sidebar.js setSidebarMode): docked, an overlay with a scrim, or
     the phone's full-screen view;
   - the phone's bottom tab bar (#tabBar): Chart, the sidebar's tabs (item 44's tab host: a tab a
     later item registers appears by itself), More. The views a tab covers are made inert, so Tab
     and a screen reader only reach the top bar, the view shown and the tab bar. Item 22: the bar
     holds as many buttons as the width gives each its label uncut (responsive.js tabBarBudget:
     5 at 375 px); the sidebar tabs beyond it are listed at the top of the More view (#moreViews).
   - the skip links (to the chart, to the watchlist) show the view they jump into first. */
import { $ } from "./dom.js";
import { state } from "./state.js";
import { MEDIA, layoutMode, tabBarItems, tabBarOverflow, tabBarBudget, tabTarget } from "./responsive.js";
import { setSidebarMode, setSidebarOpen, selectTab, listSidebarTabs, onSidebarChange, onSidebarTabsChange,
         selectedTab, sidebarMode, isSidebarOpenNow, sidebarOpener, sidebarReturn } from "./sidebar.js";
import { renderIntervalButtons, renderRangeButtons, closeMenus } from "./toolbar.js";
import { resizeAllNow } from "./drawings.js";   // item 39: every chart and its overlay
import { setTip } from "./tooltip.js";
import { setLegendCompact } from "./legend.js";
import { topModal } from "./modal.js";
import { layoutAllPanes } from "./panes.js";
import { activeColumn } from "./chart-instance.js";   // item 39 part 2: focus goes back to the active chart's column

let mode = layoutMode(0, false);
let view = "chart";                      // phone: "chart" | "side" | "more"
let moreOpen = false, moreOpener = null, started = false, viewOpener = null;
const moved = new Map();                 // element -> its placeholder comment (where it goes back)
let sourceObserver = null;
/** The layout in force (tests, the checker). */
export const currentLayout = () => mode;
/** Test hook (item 36 fix round 1): the next initLayout wires the page again (a later case's page, its own matchMedia). */
export function resetLayoutForTests(){ started = false; }
export const currentView = () => view;

const mq = q => (typeof matchMedia === "function" ? matchMedia(q) : null);
function measure(){
  const w = typeof innerWidth === "number" ? innerWidth : 1440;
  const c = mq(MEDIA.coarse);
  return layoutMode(w, !!(c && c.matches));
}

/** Item 25 fix round 1: the sidebar takes this window's presentation before initSidebar shows the saved tab (main.js boot):
    shown docked first, a tab that a narrow window does not show would begin to ask for its data. */
export const presentSidebar = () => setSidebarMode(measure().sidebar);
/** Wire it all (main.js boot, after the sidebar's tabs are registered). */
export function initLayout(){
  if(started) return; started = true;
  for(const q of [MEDIA.phone, MEDIA.compact, MEDIA.overlay, MEDIA.touchCompact, MEDIA.coarse]){
    const m = mq(q); if(m && m.addEventListener) m.addEventListener("change", () => apply(measure()));
  }
  // the More panel and its button: the button closes what it opened (fix round 1: on a phone the
  // More view too, which its aria-expanded="true" promises; focus stays on the button)
  $("#moreBtn")?.addEventListener("click", e => {
    if(!isMoreOpen()){ openMore(); return; }
    closeMore({ focus: false });
    (e.currentTarget || $("#moreBtn"))?.focus?.();
  });
  $("#moreClose")?.addEventListener("click", () => closeMore());
  const sheet = $("#moreSheet");
  sheet?.addEventListener("keydown", e => {
    if(e.key === "Escape"){ e.preventDefault(); e.stopPropagation(); closeMore(); return; }
    // the tablet's panel is not modal: Tab out of it closes it (as the menus do)
    if(e.key === "Tab" && !mode.phone) requestAnimationFrame(() => { if(moreOpen && !sheet.contains(document.activeElement) && !inMenu(document.activeElement)) closeMore({ focus: false }); });
  });
  // a drawing tool chosen in the panel: back to the chart, where it is used
  sheet?.addEventListener("click", e => {
    if(!(e.target.closest?.(".tool[data-tool]") && e.target.closest(".tool").dataset.tool !== "cross")) return;
    closeMore({ focus: false });
    // keyboard focus was on the tool, now in the closed panel: the chart takes it
    if(sheet.contains(document.activeElement)) activeColumn()?.focus();
  });
  document.addEventListener("pointerdown", e => {
    if(!moreOpen || mode.phone) return;
    // fix round 1: a press inside Settings or the desktop dialog opened from the panel (a modal
    // layer over it) leaves the panel open, so closing the dialog gives focus back to its button
    if(topModal()) return;
    const t = e.target;
    if(sheet.contains(t) || t.closest?.("#moreBtn") || inMenu(t)) return;
    closeMore({ focus: false });
  }, true);
  // the sidebar overlay: its scrim and Escape close it; the phone's views follow the sidebar
  $("#sideScrim")?.addEventListener("click", () => setSidebarOpen(false));
  $("#side")?.addEventListener("keydown", e => {
    if(e.key !== "Escape" || sidebarMode() === "docked" || !isSidebarOpenNow()) return;
    if(e.defaultPrevented) return;
    e.preventDefault(); e.stopPropagation();
    closeSide();
  });
  onSidebarChange(({ open }) => {
    if(!mode.phone) return;
    if(open && view !== "side") showView("side");
    else if(!open && view === "side") showView("chart");
    else renderTabBar();
  });
  onSidebarTabsChange(() => renderTabBar());
  $("#tabBar")?.addEventListener("click", e => {
    const b = e.target.closest?.(".tabbar-btn"); if(!b) return;
    pickTab(b.dataset.id);
  });
  // item 22: a sidebar tab listed in the More view (no room in the tab bar)
  $("#moreViews")?.addEventListener("click", e => {
    const b = e.target.closest?.(".more-view"); if(!b) return;
    pickTab(b.dataset.id);
  });
  // item 22: the tab bar's room follows the width inside the phone layout too (a phone turned sideways)
  if(typeof addEventListener === "function"){
    let rt = null;
    addEventListener("resize", () => { if(rt) return; rt = setTimeout(() => { rt = null; if(mode.phone) renderTabBar(); }, 150); });
  }
  // phone: a symbol picked in the watchlist view (a tap, or Enter) shows its chart
  $("#watchRows")?.addEventListener("click", e => {
    if(!mode.phone) return;
    const row = e.target.closest?.(".wrow");
    if(!row || e.target.closest(".wacts") || e.target.closest(".wgrip")) return;   // item 32: the row's ⋯ too
    showChartView();
  });
  $("#watchRows")?.addEventListener("keydown", e => {
    if(mode.phone && e.key === "Enter" && e.target.closest?.(".wrow") && !e.altKey && !e.ctrlKey && !e.metaKey){
      showChartView(); activeColumn()?.focus();
    }
  });
  // skip links
  $("#skipChart")?.addEventListener("click", e => { e.preventDefault(); skipTo("chart"); });
  $("#skipWatch")?.addEventListener("click", e => { e.preventDefault(); skipTo("watch"); });
  apply(measure());
}

const inMenu = t => !!(t && t.closest && t.closest(".menu"));

function apply(next){
  const prev = mode;
  mode = next;
  const html = document.documentElement;
  // fix round 1: a folded pane's height follows the pointer (24 px, 40 px under a finger: panes.js)
  const pointerChanged = prev.coarse !== next.coarse && html.hasAttribute("data-laid");
  html.dataset.layout = next.name;
  html.toggleAttribute("data-coarse", next.coarse);
  const sheet = $("#moreSheet");
  if(prev.compact !== next.compact || prev.phone !== next.phone || !html.hasAttribute("data-laid")){
    closeMenus();
    moreOpen = false; moreOpener = null;
    if(sheet) sheet.hidden = true;
    view = "chart";
    relocate(next.more);
    html.toggleAttribute("data-more", next.more.length > 0);
    paintMoreBtn();
    setTip($("#moreBtn"), moreTip());
  }
  html.setAttribute("data-laid", "");
  setSidebarMode(next.sidebar);
  setLegendCompact(next.phone);          // the legend's indicator rows start folded on a phone
  if(sheet){
    // a full-screen view on a phone, a panel (non-modal dialog) under its button on a tablet
    if(next.phone){ sheet.setAttribute("role", "region"); sheet.removeAttribute("aria-modal"); }
    else sheet.setAttribute("role", "dialog");
  }
  const tb = $("#tabBar"); if(tb) tb.hidden = !next.tabBar;
  renderTabBar();
  paintViews();
  // the interval and range controls show themselves as dropdowns on a narrow window
  renderIntervalButtons(); renderRangeButtons();
  if(pointerChanged){ try{ layoutAllPanes({ sync: true }); }catch(e){ /* no chart yet */ } }
  syncCharts();
}

/* ---- moving the controls into the More panel and back ---- */
function relocate(groups){
  const host = $("#moreGroups");
  if(sourceObserver){ sourceObserver.disconnect(); sourceObserver = null; }
  // everything back first: each control goes in front of its own mark, so the old order comes back
  // whatever order this runs in (a control a later item added while they were away comes back after them)
  for(const [el, mark] of [...moved].reverse()){
    if(mark.parentNode) mark.parentNode.insertBefore(el, mark);
    mark.remove();
  }
  moved.clear();
  if(!host) return;
  host.textContent = "";
  if(!groups.length) return;
  const sources = [];
  for(const g of groups){
    const box = document.createElement("section");
    box.className = "more-group"; box.dataset.group = g.id;
    const h = document.createElement("h3"); h.id = "moreH-" + g.id; h.textContent = g.label;
    const items = document.createElement("div"); items.className = "more-items"; items.setAttribute("role", "group");
    items.setAttribute("aria-labelledby", h.id);
    box.append(h, items);
    host.append(box);
    for(const sel of g.from){
      const src = $(sel); if(!src) continue;
      if(g.self) move(src, items);
      else { for(const el of [...src.children]) move(el, items); sources.push([src, items]); }
    }
    if(!items.children.length) box.hidden = true;
  }
  // a control a later item adds to a moved group while it is in the panel goes in after the others
  if(typeof MutationObserver === "function" && sources.length){
    sourceObserver = new MutationObserver(() => {
      for(const [src, items] of sources) for(const el of [...src.children]){ move(el, items); items.closest(".more-group").hidden = false; }
    });
    for(const [src] of sources) sourceObserver.observe(src, { childList: true });
  }
}
function move(el, into){
  if(moved.has(el)) return;
  const mark = document.createComment("item 46: back here from the More panel");
  el.parentNode.insertBefore(mark, el);
  moved.set(el, mark);
  into.append(el);
}

/* ---- the More panel ---- */
/** Open the More panel (the More view on a phone). Focus goes to its first control. */
export function openMore(){
  if(!mode.compact) return;
  const sheet = $("#moreSheet"); if(!sheet) return;
  if(mode.phone){ showView("more"); return; }
  moreOpener = document.activeElement;
  moreOpen = true;
  sheet.hidden = false;
  paintMoreBtn();
  focusFirst(sheet);
}
/** Close it (focus back to the More button, unless `focus` is false). */
export function closeMore({ focus = true } = {}){
  if(mode.phone){ if(view === "more") showView("chart", { focus }); return; }
  if(!moreOpen) return;
  moreOpen = false;
  const sheet = $("#moreSheet"); if(sheet) sheet.hidden = true;
  closeMenus();
  paintMoreBtn();
  if(focus){ const b = moreOpener && document.contains(moreOpener) ? moreOpener : $("#moreBtn"); b?.focus?.(); }
  moreOpener = null;
}
export const isMoreOpen = () => moreOpen || (mode.phone && view === "more");
function paintMoreBtn(){
  const b = $("#moreBtn"); if(!b) return;
  b.setAttribute("aria-expanded", isMoreOpen() ? "true" : "false");
}
function focusFirst(root){
  const f = [...root.querySelectorAll("button, [tabindex]")].find(x => !x.disabled && x.tabIndex >= 0 && x.offsetParent !== null);
  (f || root)?.focus?.();
}

/* ---- the phone's views and tab bar ---- */
/** On a phone, show `v` ("chart" | "side" | "more"). */
export function showView(v, { focus = false } = {}){
  if(!mode.phone) return;
  const was = view;
  // the control that left the chart for a view (the top bar's More, a tab of the tab bar) gets focus
  // back when the view closes with focus (Escape, its ✕); else the chart
  if(was === "chart" && v !== "chart") viewOpener = document.activeElement;
  view = v;
  if(v === "side"){ if(!isSidebarOpenNow()) selectTab(selectedTab() || state.sidebarTab || "watch"); }
  else if(isSidebarOpenNow()) setSidebarOpen(false);
  if(v !== "more") closeMenus();
  const sheet = $("#moreSheet"); if(sheet) sheet.hidden = v !== "more";
  paintViews();
  renderTabBar();
  paintMoreBtn();
  if(was !== v && v === "more") focusFirst(sheet);
  if(v === "chart"){
    const back = viewOpener; viewOpener = null;
    if(focus){
      const ok = back && back.isConnected && back.offsetParent !== null && !back.closest?.("[inert]")
                 && (back.closest?.("#topbar") || back.closest?.("#tabBar"));
      (ok ? back : activeColumn())?.focus?.();
    }
  }
}
/** A symbol was picked (watchlist row, search): on a phone, its chart is shown. */
export function showChartView(){ if(mode.phone && view !== "chart") showView("chart"); }
function pickTab(id){
  const t = tabTarget(id);
  if(t.view === "side"){
    if(view === "side" && selectedTab() === t.tab) return;
    selectTab(t.tab);                    // opens the sidebar: onSidebarChange shows the view
    showView("side");
  } else showView(t.view);
}
function paintViews(){
  const app = $("#app"); if(!app) return;
  const v = mode.phone ? view : "chart";
  if(app.dataset.view !== v) app.dataset.view = v;
  // what a full-screen view covers takes no focus and is not read (the top bar and tab bar stay)
  // item 12: the key-stats strip under the top bar is covered by both views
  // item 22: so is the market strip above it (both in #strips)
  // item 39 part 2: the chart area (the stale banner and every layout cell) with the page chart's column
  const cover = { chart: [], side: ["#strips", "#chartArea", "#chartCol", "#bottom"], more: ["#strips", "#chartArea", "#chartCol", "#bottom", "#side"] }[v] || [];
  for(const sel of ["#strips", "#chartArea", "#chartCol", "#bottom", "#side"]){ const el = $(sel) || (sel === "#strips" ? $("#keyStats") : null); if(el) el.inert = cover.includes(sel); }
}
const TAB_ICONS = {
  chart: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 19V5M4 19h16"/><path d="M8 15l3-4 3 2 4-6"/></svg>',
  more: '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>',
};
let tabSig = null;
function renderTabBar(){
  const bar = $("#tabBar"); if(!bar) return;
  if(!mode.tabBar){ if(bar.childElementCount){ bar.textContent = ""; tabSig = null; } renderMoreViews([]); return; }
  const max = tabBarBudget(typeof innerWidth === "number" ? innerWidth : 375);
  const items = tabBarItems(listSidebarTabs(), { view, tab: selectedTab(), max });
  renderMoreViews(tabBarOverflow(listSidebarTabs(), { view, tab: selectedTab(), max }));
  const sig = items.map(i => `${i.id}:${i.label}:${i.badge ?? ""}`).join("|");
  if(sig !== tabSig){
    tabSig = sig;
    bar.textContent = "";
    for(const i of items){
      const b = document.createElement("button");
      b.type = "button"; b.className = "tabbar-btn"; b.dataset.id = i.id;
      const ic = document.createElement("span"); ic.className = "tabbar-ic"; ic.setAttribute("aria-hidden", "true");
      ic.innerHTML = TAB_ICONS[i.icon] || i.icon;         // static SVG (the registering module's own)
      const lb = document.createElement("span"); lb.className = "tabbar-lbl"; lb.textContent = i.label;
      b.append(ic, lb);
      if(i.badge){ const bd = document.createElement("span"); bd.className = "tabbar-badge"; bd.textContent = i.badge; bd.setAttribute("aria-hidden", "true"); b.append(bd); }
      if(i.badge) b.setAttribute("aria-label", `${i.label} (${i.badge})`);
      bar.append(b);
    }
  }
  for(const b of bar.children){
    const i = items.find(x => x.id === b.dataset.id);
    if(i?.current) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
  }
}

/** Item 22: the sidebar tabs the tab bar has no room for, as a "Views" group at the top of the More
    view (each opens its full-screen view, as a tab bar button does). Built only when they change. */
let viewsSig = null;
function renderMoreViews(items){
  const host = $("#moreViews"); if(!host) return;
  const sig = items.map(i => `${i.id}:${i.label}:${i.badge ?? ""}`).join("|");
  if(sig !== viewsSig){
    viewsSig = sig;
    host.textContent = "";
    if(items.length){
      const box = document.createElement("section"); box.className = "more-group"; box.dataset.group = "views";
      const h = document.createElement("h3"); h.id = "moreH-views"; h.textContent = "Views";
      const list = document.createElement("div"); list.className = "more-items"; list.setAttribute("role", "group"); list.setAttribute("aria-labelledby", h.id);
      for(const i of items){
        const b = document.createElement("button"); b.type = "button"; b.className = "tb-btn more-view"; b.dataset.id = i.id;
        const ic = document.createElement("span"); ic.className = "tabbar-ic"; ic.setAttribute("aria-hidden", "true");
        ic.innerHTML = TAB_ICONS[i.icon] || i.icon;         // static SVG (the registering module's own)
        const lb = document.createElement("span"); lb.className = "tb-lbl"; lb.textContent = i.label;
        b.append(ic, lb);
        if(i.badge){ const bd = document.createElement("span"); bd.className = "tabbar-badge"; bd.textContent = i.badge; bd.setAttribute("aria-hidden", "true"); b.append(bd);
                     b.setAttribute("aria-label", `${i.label} (${i.badge})`); }
        list.append(b);
      }
      box.append(h, list); host.append(box);
    }
  }
  if(host.hidden !== !items.length) host.hidden = !items.length;
  for(const b of host.querySelectorAll(".more-view")){
    const i = items.find(x => x.id === b.dataset.id);
    if(i?.current) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
  }
}

/* ---- the sidebar overlay ---- */
function closeSide(){
  if(mode.phone){ showView("chart", { focus: true }); return; }     // focus back on the tab (or button) that opened it
  // item 40 fix round 1: the focus goes back to where it was when the overlay opened (the rail: its selected tab), else
  // to the chart: on the rail the arrows, Home and End change the tab, which opens the overlay again
  const onRail = !!sidebarOpener()?.closest?.("#sideTablist");
  setSidebarOpen(false);
  ((onRail && $("#sideTab-" + selectedTab())) || sidebarReturn())?.focus?.();
}

/* ---- skip links ---- */
function skipTo(where){
  if(where === "chart"){
    if(mode.phone) showView("chart");
    else if(sidebarMode() === "overlay" && isSidebarOpenNow()) setSidebarOpen(false);
    activeColumn()?.focus();
    return;
  }
  // the watchlist: shown first (the phone's view, the tablet's overlay, a collapsed docked sidebar)
  if(mode.phone) showView("side");
  if(!isSidebarOpenNow() || selectedTab() !== "watch") selectTab("watch");
  requestAnimationFrame(() => {
    const row = $("#watchRows .wrow[tabindex=\"0\"]") || $("#watchRows .wrow") || $("#watchAdd");
    row?.focus();
  });
}

function syncCharts(){
  try{
    resizeAllNow();
  }catch(e){ /* no chart yet */ }
}
/** The More button's tooltip: what the panel holds in this layout. */
function moreTip(){ return mode.phone ? "More: chart type, indicators, drawing tools, display options, theme, settings"
                                      : "More: chart type, indicators, chart image, theme, settings, sidebar"; }
