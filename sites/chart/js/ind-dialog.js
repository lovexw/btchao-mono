/* ---------------- item 36: the Indicators dialog (the top bar's Indicators button, Alt+I, the palette) ----------------
   A searchable list of every indicator kind (js/indicator-model.js), grouped Trend / Momentum / Volatility / Volume,
   with the user's favourites pinned at the top (the star of a row; settings.indFavs). Choosing a kind ADDS an instance
   of it to the active chart with its default parameters (any number of one kind: SMA 10, 50, 100 and 200 together);
   the dialog stays open for more, and "On the chart" lists the chart's instances, each with its settings (the gear:
   js/ind-settings.js) and its ✕. "Chart extras" are the fixed toggles (volume, dividends and splits, earnings, news,
   relative strength, the levels): checkboxes, as the old menu's.
   Keys: typing filters (the search box has focus when it opens); ArrowDown / ArrowUp move through the rows (from the
   box too), Home / End; Enter or Space chooses; Escape closes onto the opener (focus goes back), Tab stays inside
   (item 46's modal rules: everything behind is inert, js/modal.js). On a phone the dialog fills the screen. */
import { $ } from "./dom.js";
import { state } from "./state.js";
import { activeChart } from "./chart-instance.js";
import { dialogGroups, instancesOf, instName, slotTone, pickedColor } from "./indicator-model.js";
import { addIndicator, removeIndicatorById, toggleIndicator, toggleDefs, indicatorWhy, toggleFavourite } from "./toolbar.js";
import { modalOpened, modalClosed, trapTab } from "./modal.js";
import { setTip } from "./tooltip.js";
import { announce } from "./announce.js";
import { openIndicatorSettings } from "./ind-settings.js";
import { onIndicatorRemoved } from "./legend.js";

let wrap = null, dlg = null, input = null, listEl = null, onChartEl = null, extrasEl = null, status = null, opener = null;
const el = (tag, cls, text) => { const e = document.createElement(tag); if(cls) e.className = cls; if(text != null) e.textContent = text; return e; };
const cm = () => activeChart()?.model ?? state;
export const isIndDialogOpen = () => !!wrap && !wrap.hidden;

const STAR = '<svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.2l2.7 5.5 6 .9-4.4 4.2 1 6-5.3-2.8-5.3 2.8 1-6-4.4-4.2 6-.9z"/></svg>';
const GEAR = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="3"></circle><path d="M12 2v3m0 14v3M2 12h3m14 0h3M4.9 4.9l2.1 2.1m10 10 2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1"></path></svg>';
const CROSS = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"></path></svg>';

function build(){
  if(wrap && wrap.isConnected) return;
  wrap = el("div", "pfo-wrap ind-wrap"); wrap.id = "indWrap"; wrap.hidden = true;
  dlg = el("div", "pfo-dlg ind-dlg"); dlg.id = "indDlg";
  dlg.setAttribute("role", "dialog"); dlg.setAttribute("aria-modal", "true"); dlg.setAttribute("aria-labelledby", "indTitle");
  const head = el("div", "dlg-head"), title = el("h2", null, "Indicators"); title.id = "indTitle";
  const x = el("button", "dlg-x", "✕"); x.type = "button"; x.setAttribute("aria-label", "Close"); setTip(x, "Close (Esc)");
  x.addEventListener("click", () => closeIndDialog());
  head.append(title, x);
  const body = el("div", "dlg-body ind-body");
  input = el("input", "pfo-in ind-q"); input.type = "search"; input.id = "indQ"; input.placeholder = "Search: SMA, RSI, bands…";
  input.setAttribute("aria-label", "Search indicators"); input.setAttribute("aria-controls", "indList"); input.autocomplete = "off";
  status = el("p", "ind-status"); status.setAttribute("role", "status"); status.id = "indStatus";
  onChartEl = el("section", "ind-sec ind-on"); onChartEl.setAttribute("aria-labelledby", "indOnH");
  listEl = el("div", "ind-list"); listEl.id = "indList";
  extrasEl = el("section", "ind-sec ind-extras"); extrasEl.setAttribute("aria-labelledby", "indExtH");
  body.append(input, status, onChartEl, listEl, extrasEl);
  dlg.append(head, body); wrap.append(dlg);
  document.body.append(wrap);
  wrap.addEventListener("mousedown", e => { if(e.target === wrap){ e.preventDefault(); closeIndDialog(); } });
  dlg.addEventListener("keydown", onKey);
  // while a search is typed only what matches is listed: "On the chart" gives way, the extras are filtered too
  input.addEventListener("input", () => { renderList(); renderExtras(); onChartEl.hidden = !!input.value.trim(); });
  onIndicatorRemoved(() => { if(isIndDialogOpen()) renderAll(); });
}
/** The rows ArrowUp / ArrowDown move through, in order (every visible row button of the dialog). */
const rows = () => [...dlg.querySelectorAll(".ind-nav")].filter(b => b.offsetParent !== null || !("offsetParent" in b));
function onKey(e){
  if(e.key === "Escape"){ e.preventDefault(); e.stopPropagation(); closeIndDialog(); return; }
  if(trapTab(e, dlg)) return;
  const list = rows(), i = list.indexOf(document.activeElement);
  const go = k => { if(list.length){ list[Math.max(0, Math.min(list.length - 1, k))].focus(); e.preventDefault(); } };
  if(e.key === "ArrowDown"){ if(document.activeElement === input) go(0); else if(i >= 0) go(i + 1); }
  else if(e.key === "ArrowUp"){ if(i === 0){ input.focus(); e.preventDefault(); } else if(i > 0) go(i - 1); }
  else if((e.key === "Home" || e.key === "End") && i >= 0) go(e.key === "Home" ? 0 : list.length - 1);
}
function say(text){ status.textContent = text; announce(text); }

/** "On the chart": the active chart's instances, each with its gear and ✕. */
function renderOnChart(){
  onChartEl.textContent = "";
  const list = instancesOf(cm());
  const h = el("h3", "ind-h", list.length ? `On the chart (${list.length})` : "On the chart"); h.id = "indOnH";
  onChartEl.append(h);
  if(!list.length){ onChartEl.append(el("p", "ind-none", "No indicators yet: choose one below.")); return; }
  for(const inst of list){
    const row = el("div", "ind-row ind-cur"), name = instName(inst);
    const sw = el("span", "swatch"); sw.setAttribute("aria-hidden", "true");
    const c = pickedColor(inst, "main"); if(c) sw.style.setProperty("--ind", c); else sw.dataset.ind = slotTone(inst, "main");
    const gear = el("button", "ind-nav ind-name"); gear.type = "button"; gear.dataset.id = inst.id;
    const ic = el("span", "ind-gear"); ic.innerHTML = GEAR; ic.setAttribute("aria-hidden", "true");
    gear.append(sw, el("span", "ind-lbl", name), ic);
    gear.setAttribute("aria-label", `${name} settings`); setTip(gear, `${name}: its settings (Delete removes it)`);
    gear.addEventListener("click", () => openSettingsFor(inst.id, gear));
    const rm = el("button", "ind-ib"); rm.type = "button"; rm.tabIndex = -1; rm.innerHTML = CROSS;
    rm.setAttribute("aria-label", `Remove ${name}`); setTip(rm, `Remove ${name}`);
    rm.addEventListener("click", () => { const next = rows()[rows().indexOf(gear) + 1]; removeIndicatorById(inst.id); renderAll(); say(`${name} removed.`);
      (next && next.isConnected ? next : input).focus(); });
    gear.addEventListener("keydown", e => { if(e.key === "Delete"){ e.preventDefault(); rm.click(); } });
    row.append(gear, rm); onChartEl.append(row);
  }
}
/** The kinds, grouped (Favourites first), for the text typed. */
function renderList(){
  listEl.textContent = "";
  const groups = dialogGroups(input.value, state.indFavs), counts = new Map();
  for(const x of instancesOf(cm())) counts.set(x.kind, (counts.get(x.kind) || 0) + 1);
  if(!groups.length){ listEl.append(el("p", "ind-none", `No indicator matches "${input.value.trim()}".`)); return; }
  for(const g of groups){
    const sec = el("section", "ind-sec"), h = el("h3", "ind-h", g.label); h.id = "indG-" + g.id;
    sec.setAttribute("aria-labelledby", h.id); sec.append(h);
    for(const k of g.kinds){
      const row = el("div", "ind-row"), why = indicatorWhy(k.id);
      const add = el("button", "ind-nav ind-name"); add.type = "button"; add.dataset.kind = k.id;
      const n = counts.get(k.id) || 0;
      add.append(el("span", "ind-lbl", k.name), el("span", "ind-short", k.short));
      if(n) add.append(el("span", "ind-count", `${n} on chart`));
      add.setAttribute("aria-label", `Add ${k.name}${n ? ` (${n} on the chart)` : ""}`);
      setTip(add, why || (k.anchored ? `${k.desc} Then click the bar to anchor it at` : `${k.desc} Adds one with its default settings; the gear on its legend row changes them`));
      if(why) add.setAttribute("aria-disabled", "true");
      add.addEventListener("click", () => {
        // item 36 part 2: an anchored VWAP needs its bar: the dialog closes and the next click on the chart anchors it
        if(k.anchored && !indicatorWhy(k.id)){ closeIndDialog(); addIndicator(k.id); return; }
        const inst = addIndicator(k.id);
        if(!inst) return;
        renderOnChart(); renderList();
        say(`${instName(inst)} added.`);
        listEl.querySelector(`.ind-name[data-kind="${k.id}"]`)?.focus();
      });
      const fav = el("button", "ind-ib ind-fav"); fav.type = "button"; fav.tabIndex = -1; fav.innerHTML = STAR;
      const on = state.indFavs.includes(k.id);
      fav.setAttribute("aria-pressed", on ? "true" : "false");
      fav.setAttribute("aria-label", on ? `Unpin ${k.name} from Favourites` : `Pin ${k.name} to Favourites`);
      setTip(fav, on ? "Unpin from Favourites" : "Pin to Favourites (the top of this list)");
      fav.addEventListener("click", () => { const pinned = toggleFavourite(k.id); renderList(); say(pinned ? `${k.name} pinned to Favourites.` : `${k.name} unpinned.`);
        listEl.querySelector(`.ind-name[data-kind="${k.id}"]`)?.focus(); });
      // the keyboard's way to the star: F on a row
      add.addEventListener("keydown", e => { if((e.key === "f" || e.key === "F") && !e.ctrlKey && !e.metaKey && !e.altKey){ e.preventDefault(); fav.click(); } });
      add.setAttribute("aria-description", on ? "In Favourites; F unpins it" : "F pins it to Favourites");
      row.append(add, fav); sec.append(row);
    }
    listEl.append(sec);
  }
}
/** "Chart extras": the fixed toggles as checkboxes. */
function renderExtras(){
  extrasEl.textContent = "";
  const h = el("h3", "ind-h", "Chart extras"); h.id = "indExtH";
  extrasEl.append(h);
  const q = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const defs = toggleDefs().filter(d => q.every(w => d.name.toLowerCase().split(/[^a-z0-9]+/).some(x => x.startsWith(w))));
  extrasEl.hidden = !defs.length;
  for(const d of defs){
    const on = !!cm().ind[d.key], why = indicatorWhy(d.key);
    const b = el("button", "ind-nav ind-name ind-tog"); b.type = "button"; b.dataset.key = d.key;
    b.setAttribute("role", "checkbox"); b.setAttribute("aria-checked", on ? "true" : "false");
    const sw = el("span", "swatch"); sw.setAttribute("aria-hidden", "true"); if(d.key === "rs") sw.dataset.ind = "rs";
    b.append(el("span", "ind-box"), sw, el("span", "ind-lbl", d.name));
    if(why){ b.setAttribute("aria-disabled", "true"); setTip(b, why); } else if(d.tip) setTip(b, d.tip);
    b.addEventListener("click", () => { const now = toggleIndicator(d.key); b.setAttribute("aria-checked", now ? "true" : "false"); });
    const row = el("div", "ind-row"); row.append(b); extrasEl.append(row);
  }
}
function renderAll(){ renderOnChart(); renderList(); renderExtras(); onChartEl.hidden = !!input.value.trim(); }
function openSettingsFor(id, from){
  // the settings dialog opens over this one (its own layer); closing it comes back here. Fix round 1: the list is
  // built again (a new name, a new colour), so the row that opened it is a new button now: focus goes to the row of
  // the same instance (item 46: back to the opener), or the search box when it is no longer on the chart
  openIndicatorSettings(activeChart(), id, from, { onClose: () => {
    if(!isIndDialogOpen()) return;
    renderOnChart();
    (rows().find(b => b.dataset.id === id) || input).focus({ preventScroll: true });
  } });
}

/** Open the dialog on the active chart (the Indicators button, Alt+I, the palette's "Indicators…"). */
export function openIndDialog({ query = "" } = {}){
  build();
  opener = document.activeElement;
  input.value = query;
  status.textContent = "";
  renderAll();
  wrap.hidden = false;
  modalOpened(wrap);
  document.querySelector("#indBtn")?.setAttribute("aria-expanded", "true");
  input.focus();
  return true;
}
export function closeIndDialog(){
  if(!wrap || wrap.hidden) return;
  wrap.hidden = true;
  modalClosed(wrap);
  document.querySelector("#indBtn")?.setAttribute("aria-expanded", "false");
  const back = opener && document.contains?.(opener) && opener !== document.body && opener.offsetParent !== null ? opener : $("#indBtn") || activeChart()?.host("col");
  opener = null;
  back?.focus?.({ preventScroll: true });
}
/** Wire the top bar's Indicators button (main.js boot). */
export function initIndDialog(){
  const b = $("#indBtn"); if(!b) return;
  b.setAttribute("aria-expanded", "false");
  b.addEventListener("click", () => { if(isIndDialogOpen()) closeIndDialog(); else openIndDialog(); });
}
/** Test hook: what the dialog lists ({groups: [[label, [kind ids]]], onChart: [names], extras: [[key, checked]]}). */
export function indDialogInfo(){
  if(!dlg) return null;
  return { open: isIndDialogOpen(),
           groups: [...listEl.querySelectorAll(".ind-sec")].map(s => [s.querySelector(".ind-h")?.textContent, [...s.querySelectorAll(".ind-name")].map(b => b.dataset.kind)]),
           onChart: [...onChartEl.querySelectorAll(".ind-lbl")].map(x => x.textContent),
           extras: [...extrasEl.querySelectorAll(".ind-tog")].map(b => [b.dataset.key, b.getAttribute("aria-checked") === "true"]) };
}
