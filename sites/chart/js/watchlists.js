/* ---------------- watchlists: the list picker, a row's menu, the first-run sections (item 32) ----------------
   - The list picker (#wlListBtn, the active list's name in the watchlist's header) opens a menu
     (#wlListMenu, role="menu"): the lists (a radio group; a choice switches the list shown and
     polled), then New list…, Rename…, Duplicate and Delete…. New and Rename edit the name in place
     (#wlNameInput: Enter or leaving the box saves, Escape cancels); Delete asks in place
     (#wlConfirm: Delete / Cancel; no window.confirm anywhere) and its toast has Undo. The last list
     is never deleted. Final audit NEWS: then "Export this list": Export list as CSV, Export list as
     text (TradingView's plain-text watchlist) and Copy symbols (js/watch-export-model.js); final
     audit TVSYM: the text and the copy in TradingView's spellings (js/tv-symbols.js).
   - A row's menu (#wlRowMenu: the right button, the row's ⋯, Shift+F10 / the menu key on a focused
     row): compare it with the chart, copy the symbol, the actions later items register
     (registerRowAction: item 30's "Add alert", item 34's "Add note"; none until they exist), its
     flag (five colours, or none), move it to another section or list, the section's own actions
     (fold, rename, remove), and remove it. Arrow keys, Home / End, type-ahead, Escape (back to the
     row), Tab.
   - First run (item 10's deferred piece): the active list, when it is still the one flat section
     item 10 migrated (or a fresh install's default list) and was never seeded, is split into
     Indices / Stocks / Crypto / Futures & FX by each symbol's quoteType, once the watchlist's first
     quote call has answered for its members (members it had no quoteType for: by their symbols'
     forms, SEED_WAIT_MS of the page being seen after that answer; at once without quotes), as an
     ordinary edit of getDoc().watchlists and commit(). Fix round 1: never before that answer (a
     page opened in a background tab, a slow first call), so an ETF is never filed by its form.
   - "Holdings" (the plan's read-only list from the portfolio) waits for item 28 (a deferred piece
     in docs/IMPLEMENTATION_LOG.md); there is no portfolio yet. */
import { $, toast } from "./dom.js";
import { state, viewOnScreen } from "./state.js";
import { getDoc, commit } from "./sync.js";
import { flatSymbols } from "./userdata.js";
import { activeOf, listOf, createList, duplicateList, renameList, deleteList, restoreList, needsSeed, seedSections, seedKind,
         isFlat, FLAGS, flagOf, setFlag, findSymbol, addSymbol, removeSymbol, insertSymbol, sectionOf } from "./watchlists-model.js";
import { renderWatchRows, refreshWatchlist, removeFromWatch, setRowMenuOpener, setSectionAdder, setRowFlag, moveToSection,
         toggleSection, startRenameSection, deleteSection, newSection, watchSections, watchPriceSource, watchFetchedAt,
         watchFocusTarget, onRowFigures, exportFigures } from "./watchlist.js";
import { toggleMenu, closeMenus } from "./toolbar.js";
import { listCsv, listText, listCount, listLeft, listFileName } from "./watch-export-model.js";   // final audit NEWS, TVSYM
import { downloadBlob } from "./screenshot.js";
import { menuMove, menuTypeahead, isTypeaheadKey } from "./menu-nav.js";
import { heldQuote, onQuotes } from "./quote-store.js";
import { openSearch } from "./search.js";
import { addCompare } from "./compare.js";
import { setTip } from "./tooltip.js";
import { announceSoon } from "./announce.js";

const K = s => String(s ?? "").toUpperCase();
const doc = () => getDoc();
const cur = () => { const d = doc(); return d ? activeOf(d) : null; };
/** How long the first-run split waits for the members' quotes before it uses the symbols' forms. */
export const SEED_WAIT_MS = 6000;

/* ---------------- row actions other items add (alert, note) ---------------- */
const rowActions = new Map();
/** Item 30 ("Add alert…") and item 34 ("Add note…") add their entry to a row's menu:
    registerRowAction({id, label: string | sym => string, order, run(sym), disabled?(sym) -> "" | why}).
    Shown only once registered (no dead entries before those items exist). */
export function registerRowAction(spec){ if(spec && spec.id && typeof spec.run === "function") rowActions.set(spec.id, spec); }

/* ---------------- switching lists ---------------- */
/** The active list's name in the header and the listbox's name. */
export function paintListName(){
  const l = cur(); if(!l) return;
  const name = l.name || "Watchlist", t = $("#wlListName");
  if(t && t.textContent !== name) t.textContent = name;
  // item 28: a lock after the name of a read-only list (Holdings), its words for a screen reader
  const btn = listBtn();
  let lock = btn?.querySelector?.(".wl-lock");
  if(btn && !lock && l.auto){
    lock = document.createElement("span"); lock.className = "wl-lock";
    lock.innerHTML = '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg><span class="sr-only"> (read-only: your open positions)</span>';
    t?.after?.(lock);
  }
  if(lock && lock.hidden !== !l.auto) lock.hidden = !l.auto;
  const rowsEl = $("#watchRows");
  const label = `Watchlist ${name}${l.auto ? " (read-only)" : ""}`;
  if(rowsEl && rowsEl.getAttribute("aria-label") !== label) rowsEl.setAttribute("aria-label", label);
}
/** The list shown changed (another chosen, made, deleted, duplicated): its rows, its quotes and
    lines in one call (the watchlist's own poll), the table view, the first-run split. */
function listChanged({ speak = true } = {}){
  const l = cur();
  state.watch = l ? flatSymbols(l) : [];
  paintListName();
  renderWatchRows();
  refreshWatchlist({ listChanged: true });
  tableHook?.();
  armSeed();
  if(speak && l) announceSoon("watchlist", `Watchlist ${l.name}, ${state.watch.length} symbol${state.watch.length === 1 ? "" : "s"}.`, 300);
}
let tableHook = null;
/** The table view follows the list shown (js/watch-table.js registers). */
export function onListChange(fn){ tableHook = typeof fn === "function" ? fn : null; }
/** Show list `id` (saved as activeWatchlist). */
export function selectList(id){
  const d = doc(); if(!d || d.activeWatchlist === id || !listOf(d, id)) return false;
  d.activeWatchlist = id;
  commit();
  listChanged();
  return true;
}
/** Another tab or browser changed the lists (main.js applyRemote): the name and the split follow. */
export function watchlistsRemote(){ paintListName(); armSeed(); tableHook?.(); }

/* ---------------- the first-run split into sections ---------------- */
let seedTimer = null;
function typeOf(sym){
  const q = heldQuote(sym)?.q;
  if(q && q.quoteType) return q.quoteType;
  return state.meta && K(state.meta.symbol) === K(sym) ? state.meta.instrumentType || null : null;
}
/** Fix round 1: the watchlist's own quote call has answered for at least one of `syms` (a fresh
    answer: watchFetchedAt), or quotes are known to be unavailable (no crumb: the spark source).
    Only then can the wait for the members still without a quoteType end with their forms: before
    it, nothing is known (a page opened in a background tab polls nothing; a cold crumb can take
    longer than SEED_WAIT_MS), and the forms cannot tell an ETF from a stock. */
const quotesAnswered = syms => watchPriceSource() === "spark" || syms.some(s => watchFetchedAt(s) != null);
/** Split the active list into sections when it needs it and its kinds are known (force: with what
    is known; the rest by their symbols' forms). Returns true when it was split. Fix round 1: force
    is refused until the watchlist's quote call has answered (quotesAnswered). */
export function maybeSeed(force = false){
  const d = doc(); if(!d) return false;
  const list = activeOf(d);
  if(!needsSeed(list)) return false;
  const syms = list.sections[0].symbols;
  if(watchPriceSource() !== "spark" && syms.some(s => !typeOf(s))){
    if(!force || !quotesAnswered(syms)){ armSeedWait(syms); return false; }
  }
  clearTimeout(seedTimer); seedTimer = null;
  const split = seedSections(list, s => seedKind(s, typeOf(s)));
  state.watch = flatSymbols(list);
  commit();
  if(split){ renderWatchRows(); announceSoon("watchlist", `The watchlist is now in sections: ${list.sections.map(s => s.name).join(", ")}.`, 500); }
  return split;
}
/** Fix round 1: the wait for the members' kinds starts once the quote call has answered (a quote
    for some member is in, so the others have had their chance in the same call), and runs only
    while the page is seen: a timer that runs out while it is hidden does nothing, and the next
    quotes (the poll when the page is seen again) start it again. */
function armSeedWait(syms){
  if(seedTimer || !quotesAnswered(syms)) return;
  seedTimer = setTimeout(() => {
    seedTimer = null;
    if(typeof document !== "undefined" && document.hidden) return;
    maybeSeed(true);
  }, SEED_WAIT_MS);
}
function armSeed(){
  const d = doc();
  if(!d || !needsSeed(activeOf(d))){ clearTimeout(seedTimer); seedTimer = null; return; }
  onQuotes(seedSoon, "watchlists-seed");
  // fix round 1: without a crumb no quote is ever stored; the spark prices' rows say the poll answered
  onRowFigures(seedSoon, "watchlists-seed");
  maybeSeed();
}
/** Look again once the quotes or rows just told have all been painted (one look per burst, never in
    the middle of the poll's paints). */
let seedQueued = false;
function seedSoon(){
  if(seedQueued) return;
  seedQueued = true;
  Promise.resolve().then(() => { seedQueued = false; maybeSeed(); });
}

/* ---------------- menus: shared pieces ---------------- */
function item(role, label, { checked = null, hint = "", disabled = "", swatch = null } = {}){
  const b = document.createElement("button");
  b.type = "button"; b.className = "mi"; b.tabIndex = -1;
  b.setAttribute("role", role);
  if(checked != null) b.setAttribute("aria-checked", checked ? "true" : "false");
  const lbl = document.createElement("span"); lbl.className = "lbl"; lbl.textContent = label;
  if(hint){ const h = document.createElement("span"); h.className = "hint"; h.textContent = hint; lbl.append(h); }
  if(swatch){ const s = document.createElement("span"); s.className = "wl-swatch"; s.dataset.flag = swatch; s.setAttribute("aria-hidden", "true"); b.append(s); }
  const tick = document.createElement("span"); tick.className = "tick"; tick.textContent = "✓"; tick.setAttribute("aria-hidden", "true");
  b.append(lbl, tick);
  if(disabled){ b.setAttribute("aria-disabled", "true"); setTip(b, disabled); }
  return b;
}
function group(menu, id, title){
  const g = document.createElement("div"); g.setAttribute("role", "group"); g.setAttribute("aria-labelledby", id);
  const h = document.createElement("div"); h.className = "mh"; h.id = id; h.textContent = title;
  g.append(h); menu.append(g);
  return g;
}
const items = menu => [...menu.querySelectorAll(".mi")];
const itemLabel = b => (b.querySelector(".lbl")?.firstChild?.textContent ?? "").trim();
/** The keys of a menu opened from `back()` (the element focus returns to). */
function menuKeysTo(menu, back){
  menu.addEventListener("keydown", e => {
    const all = items(menu), i = all.indexOf(document.activeElement);
    if(e.key === "Escape"){ e.preventDefault(); e.stopPropagation(); closeMenus(); back()?.focus?.(); return; }
    if(e.key === "Tab"){ closeMenus(); back()?.focus?.(); return; }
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
/** Wire `b` to run `fn` (closing the menu first and giving focus back); a disabled item says why. */
function act(b, fn, back){
  b.addEventListener("click", () => {
    if(b.getAttribute("aria-disabled") === "true"){ toast(b.dataset.tip || "Not available"); return; }
    closeMenus();
    const r = fn();
    if(r !== "keep-focus") back()?.focus?.();
  });
}

/* ---------------- the list picker ---------------- */
const listBtn = () => $("#wlListBtn");
function buildListMenu(){
  const m = $("#wlListMenu"), d = doc();
  if(!m || !d) return;
  m.textContent = "";
  const l = activeOf(d), back = () => listBtn();
  const g1 = group(m, "wlListsH", "Watchlists");
  for(const w of d.watchlists){
    const n = flatSymbols(w).length;
    // item 28: Holdings says it follows the portfolio (read-only)
    const b = item("menuitemradio", w.name, { checked: w.id === l.id, hint: `${n} symbol${n === 1 ? "" : "s"}${w.auto ? " · from the portfolio" : ""}` });
    act(b, () => { selectList(w.id); }, back);
    g1.append(b);
  }
  const g2 = group(m, "wlListActH", "This list");
  const auto = l.auto ? `“${l.name}” follows your open positions (Portfolio tab)` : "";
  const nb = item("menuitem", "New list…"); act(nb, () => { editListName("new"); return "keep-focus"; }, back);
  const rb = item("menuitem", `Rename “${l.name}”…`, { disabled: auto }); act(rb, () => { editListName("rename"); return "keep-focus"; }, back);
  const db = item("menuitem", `Duplicate “${l.name}”`); act(db, () => { duplicate(); }, back);
  const xb = item("menuitem", `Delete “${l.name}”…`, { disabled: auto || (d.watchlists.length < 2 ? "The last list cannot be deleted" : "") });
  act(xb, () => { askDelete(); return "keep-focus"; }, back);
  g2.append(nb, rb, db, xb);
  // final audit NEWS: the list on screen on its own, as a file or on the clipboard (watch-export-model.js)
  const g3 = group(m, "wlListExpH", "Export this list");
  const none = listCount(l) ? "" : `“${l.name}” has no symbols`;
  const cb = item("menuitem", "Export list as CSV", { disabled: none }); act(cb, () => { exportListCsv(); }, back);
  const tb = item("menuitem", "Export list as text", { hint: "for TradingView", disabled: none }); act(tb, () => { exportListText(); }, back);
  // final audit TVSYM: the same TradingView text as the file, so the same hint
  const yb = item("menuitem", "Copy symbols", { hint: "for TradingView", disabled: none }); act(yb, () => { copyListSymbols(); }, back);
  g3.append(cb, tb, yb);
}
/* ---------------- final audit NEWS: the list exported on its own ---------------- */
const countWord = n => `${n} symbol${n === 1 ? "" : "s"}`;
/** "Export list as CSV": the list on screen with the figures its rows hold now (nothing is asked), downloaded through
    the app's one download path (the chart CSV's: screenshot.js downloadBlob). */
export function exportListCsv(){
  const l = cur(); if(!l) return;
  const n = listCount(l);
  if(!n){ toast(`“${l.name}” has no symbols`); return; }
  downloadBlob(new Blob([listCsv(l, exportFigures)], { type: "text/csv;charset=utf-8" }), listFileName(l.name, "csv"));
  const t = `Exported ${countWord(n)} of “${l.name}” to CSV`;
  toast(t, 2600, { id: "wl-export" }); announceSoon("watchlist", t + ".", 200);
}
/** Final audit TVSYM: what the TradingView text says of its spellings: "in TradingView's spellings", and the symbols
    the mapping does not know, written as Yahoo spells them (at most 6 named). */
function tvNote(l){
  const left = listLeft(l);
  if(!left.length) return " in TradingView's spellings";
  const names = left.length > 6 ? `${left.slice(0, 6).join(", ")} and ${left.length - 6} more` : left.join(", ");
  return ` in TradingView's spellings; ${left.length} kept as Yahoo writes ${left.length === 1 ? "it" : "them"}: ${names}`;
}
/** "Export list as text": TradingView's plain-text watchlist ("###Section,SYM,SYM,..."), each symbol in TradingView's
    spelling (final audit TVSYM), downloaded as a .txt file. */
export function exportListText(){
  const l = cur(); if(!l) return;
  const n = listCount(l);
  if(!n){ toast(`“${l.name}” has no symbols`); return; }
  downloadBlob(new Blob([listText(l)], { type: "text/plain;charset=utf-8" }), listFileName(l.name, "txt"));
  const note = tvNote(l), t = `Exported ${countWord(n)} of “${l.name}” as text${note}`;
  toast(t, listLeft(l).length ? 6000 : 2600, { id: "wl-export" }); announceSoon("watchlist", t + ".", 200);
}
/** "Copy symbols": the same text on the clipboard (TradingView's spellings: final audit TVSYM), with the row menu's
    "Copy symbol" toasts (copySymbol). */
export function copyListSymbols(){
  const l = cur(); if(!l) return;
  const n = listCount(l), what = `${countWord(n)} of “${l.name}”`;
  const ok = () => toast(`Copied ${what}${tvNote(l)}`, listLeft(l).length ? 6000 : 2600), fail = () => toast(`Couldn't copy ${what}`);
  try{
    const p = navigator.clipboard?.writeText?.(listText(l));
    if(p && typeof p.then === "function") p.then(ok, fail); else fail();
  }catch(e){ fail(); }
}
function openListMenu(){
  const m = $("#wlListMenu"), btn = listBtn();
  if(!m || !btn) return;
  if(m.classList.contains("open")){ closeMenus(); return; }
  buildListMenu();
  toggleMenu("#wlListMenu", btn);
  const all = items(m);
  (all.find(b => b.getAttribute("aria-checked") === "true") || all[0])?.focus();
}
function duplicate(){
  const d = doc(), l = cur(); if(!d || !l) return;
  const copy = duplicateList(d, l.id);
  commit();
  listChanged({ speak: false });
  toast(`“${copy.name}” made from “${l.name}”`);
}
/** The name box in the header: "new" makes a list with the name typed (empty: "New list"),
    "rename" renames the active one. Enter saves, Escape cancels, leaving the box saves what it holds.
    Fix round 1: the document is read again when the box is left (sync.js replaces it with a new
    object when it merges another window's save meanwhile); only the list's id is kept. */
function editListName(mode){
  const btn = listBtn(), inp = $("#wlNameInput"), l = cur();
  if(!btn || !inp || !doc() || !l) return;
  const listId = l.id;
  inp.value = mode === "rename" ? l.name : "";
  inp.placeholder = mode === "new" ? "New list name" : "";
  inp.setAttribute("aria-label", mode === "new" ? "Name of the new list" : `New name of “${l.name}”`);
  btn.hidden = true; inp.hidden = false;
  inp.focus(); inp.select?.();
  let done = false;
  const finish = save => {
    if(done) return; done = true;
    inp.removeEventListener("keydown", onKey); inp.removeEventListener("blur", onBlur);
    const v = inp.value, d = doc();
    inp.hidden = true; btn.hidden = false;
    if(save && d && mode === "new"){
      const nl = createList(d, v.trim() || "New list");
      commit(); listChanged({ speak: false });
      toast(`New list “${nl.name}”: add symbols with + or paste several`);
    } else if(save && d && mode === "rename" && renameList(d, listId, v)){ commit(); paintListName(); }
    btn.focus();
  };
  const onKey = e => {
    e.stopPropagation();
    if(e.key === "Enter"){ e.preventDefault(); finish(true); }
    else if(e.key === "Escape"){ e.preventDefault(); finish(false); }
  };
  const onBlur = () => finish(!!inp.value.trim());
  inp.addEventListener("keydown", onKey);
  inp.addEventListener("blur", onBlur);
}
/** The inline confirm before a list is deleted (focus on Cancel); Delete removes it with an Undo toast.
    Fix round 1: Delete edits the document as it is then (another window's save merged while the
    confirm was open replaces it), finding the list by its id. */
function askDelete(){
  const box = $("#wlConfirm"), d = doc(), l = cur();
  if(!box || !d || !l || d.watchlists.length < 2) return;
  const listId = l.id;
  const n = flatSymbols(l).length;
  $("#wlConfirmTxt").textContent = `Delete the list “${l.name}”${n ? ` and its ${n} symbol${n === 1 ? "" : "s"}` : ""}?`;
  box.hidden = false;
  const yes = $("#wlConfirmYes"), no = $("#wlConfirmNo");
  const close = () => { box.hidden = true; yes.onclick = no.onclick = box.onkeydown = null; };
  no.onclick = () => { close(); listBtn()?.focus(); };
  yes.onclick = () => {
    close();
    const dd = doc(), rec = dd ? deleteList(dd, listId) : null;
    if(!rec){ listBtn()?.focus(); return; }
    commit(); listChanged({ speak: false });
    listBtn()?.focus();
    toast(`List “${rec.list.name}” deleted`, 10000, { id: "wl-delete", action: { label: "Undo", run: () => {
      const dd = doc(); if(!dd || !restoreList(dd, rec)) return;
      commit(); listChanged({ speak: false });
    } } });
  };
  box.onkeydown = e => { if(e.key === "Escape"){ e.preventDefault(); e.stopPropagation(); no.onclick(); } };
  no.focus();
}

/* ---------------- a row's menu ---------------- */
let rowBack = null;
/** Where focus goes back to after the menu: its row while it is shown; fix round 1: a row the choice
    hid (its section folded, moved into a folded section, flagged out of the filter) or took away
    gives it to the list's Tab stop, else the add row (watchlist.js watchFocusTarget). */
const backToRow = () => watchFocusTarget(rowBack);
function buildRowMenu(sym){
  const m = $("#wlRowMenu"), d = doc(), l = cur();
  if(!m) return;
  m.textContent = "";
  m.setAttribute("aria-label", sym);
  const top = group(m, "wlRowH", sym);
  const chartSym = viewOnScreen(state).symbol;
  const cmpWhy = K(sym) === K(chartSym) ? "It is the chart's symbol" : state.compares.length >= 4 ? "Up to 4 symbols can be compared"
               : state.compares.some(c => K(c) === K(sym)) ? "Already compared" : "";
  const cmp = item("menuitem", "Compare with the chart", { disabled: cmpWhy });
  act(cmp, () => { addCompare(sym); }, backToRow);
  const copy = item("menuitem", "Copy symbol");
  act(copy, () => { copySymbol(sym); }, backToRow);
  top.append(cmp, copy);
  // item 30 / item 34 (and any later item): their entries, by order
  for(const a of [...rowActions.values()].sort((x, y) => (x.order ?? 50) - (y.order ?? 50))){
    const why = typeof a.disabled === "function" ? a.disabled(sym) || "" : "";
    const b = item("menuitem", typeof a.label === "function" ? a.label(sym) : a.label, { disabled: why });
    act(b, () => a.run(sym), backToRow);
    top.append(b);
  }
  if(l){
    // its flag (five colours; the filter is in the list options)
    const gf = group(m, "wlRowFlagH", "Flag");
    const f = flagOf(l, sym);
    const none = item("menuitemradio", "No flag", { checked: !f });
    act(none, () => { setRowFlag(sym, null); }, backToRow);
    gf.append(none);
    for(const x of FLAGS){
      const b = item("menuitemradio", x.label, { checked: f === x.id, swatch: x.id });
      act(b, () => { setRowFlag(sym, x.id); }, backToRow);
      gf.append(b);
    }
    // item 28: Holdings (read-only): its flag, nothing that moves or removes a row
    if(l.auto) return;
    // move it to another section (or a new one)
    const secs = watchSections(), mine = secs.find(s => s.syms.includes(sym));
    const gs = group(m, "wlRowSecH", "Move to section");
    if(!isFlat(l)) for(const s of secs){
      if(s === mine) continue;
      const b = item("menuitem", s.name || "Untitled");
      act(b, () => { moveToSection(sym, s.id); announceSoon("watchlist", `${sym} moved to ${s.name || "Untitled"}.`, 200); }, backToRow);
      gs.append(b);
    }
    const ns = item("menuitem", "New section…", { hint: "with this symbol in it" });
    act(ns, () => { const id = newSection("New section", { rename: false }); if(id){ moveToSection(sym, id); startRenameSection(id); } return "keep-focus"; }, backToRow);
    gs.append(ns);
    // move it to another list
    // item 28 fix round 1: never into the read-only Holdings list (moveToList refuses it, so the
    // item did nothing and said nothing); with no other list the group is left out
    const targets = d ? d.watchlists.filter(w => w !== l && !w.auto) : [];
    if(targets.length){
      const gl = group(m, "wlRowListH", "Move to list");
      for(const w of targets){
        const b = item("menuitem", w.name, { disabled: findSymbol(w, sym) ? `Already in “${w.name}”` : "" });
        act(b, () => { moveToList(sym, w.id); }, backToRow);
        gl.append(b);
      }
    }
    // the section's own actions (keyboard users have no header buttons)
    if(!isFlat(l) && mine){
      const gx = group(m, "wlRowSecActH", `Section “${mine.name || "Untitled"}”`);
      const fold = item("menuitem", "Fold section");
      act(fold, () => { toggleSection(mine.id, true); }, backToRow);      // its row is hidden then: the list's stop
      const ren = item("menuitem", "Rename section…");
      act(ren, () => { startRenameSection(mine.id); return "keep-focus"; }, backToRow);
      const rm = item("menuitem", "Remove section", { hint: "its symbols move to the one above", disabled: secs.length < 2 ? "A list keeps at least one section" : "" });
      act(rm, () => { deleteSection(mine.id); }, backToRow);
      gx.append(fold, ren, rm);
    }
  }
  const gr = group(m, "wlRowRmH", "Remove");
  const rm = item("menuitem", "Remove from the list", { hint: "Delete" });
  act(rm, () => { removeFromWatch(sym, { focusNext: true }); return "keep-focus"; }, backToRow);
  gr.append(rm);
}
/** Open the row menu of `sym`: under `anchor` (the row, its ⋯), or at the pointer ({x, y}). */
export function openRowMenu(sym, { anchor = null, x = 0, y = 0, returnTo = null } = {}){
  const m = $("#wlRowMenu"); if(!m) return;
  closeMenus();
  rowBack = returnTo || null;
  buildRowMenu(sym);
  const at = anchor || { getBoundingClientRect: () => ({ left: x, right: x, top: y, bottom: y, width: 0, height: 0 }), getAttribute: () => null };
  toggleMenu("#wlRowMenu", at);
  items(m)[0]?.focus();
}
function copySymbol(sym){
  const ok = () => toast(`Copied ${sym}`), fail = () => toast(`Couldn't copy ${sym}`);
  try{
    const p = navigator.clipboard?.writeText?.(sym);
    if(p && typeof p.then === "function") p.then(ok, fail); else fail();
  }catch(e){ fail(); }
}
/** Move `sym` from the active list to list `toId` (its section of that kind, else its last), with
    its flag; an Undo toast puts it back where it was. */
export function moveToList(sym, toId){
  const d = doc(), from = cur(), to = d ? listOf(d, toId) : null;
  if(!from || !to || from === to || !findSymbol(from, sym) || findSymbol(to, sym)) return false;
  if(from.auto || to.auto) return false;               // item 28: Holdings is read-only
  const flag = flagOf(from, sym);
  const toSec = addSymbol(to, sym, { kind: seedKind(sym, typeOf(sym)) });
  if(!toSec) return false;
  if(flag){ setFlag(to, sym, flag); setFlag(from, sym, null); }
  const where = removeSymbol(from, sym);
  commit();
  state.watch = flatSymbols(from);
  renderWatchRows(); refreshWatchlist({ listChanged: true });
  tableHook?.();
  toast(`${sym} moved to “${to.name}”`, 10000, { id: "wl-move", action: { label: "Undo", run: () => {
    const dd = doc(), a = dd && listOf(dd, from.id), b = dd && listOf(dd, to.id);
    if(!a || !b) return;
    removeSymbol(b, sym); if(flag) setFlag(b, sym, null);
    insertSymbol(a, sym, where.secId, where.index); if(flag) setFlag(a, sym, flag);
    commit();
    if(a === cur()){ state.watch = flatSymbols(a); renderWatchRows(); refreshWatchlist({ listChanged: true }); tableHook?.(); }
  } } });
  return true;
}

/* ---------------- boot ---------------- */
/** Wire the list picker, the confirm, the row menu and the section adder; paint the name; arm the
    first-run split (main.js boot, after the document is loaded). */
export function initWatchlists(){
  const btn = listBtn();
  if(btn){
    btn.addEventListener("click", openListMenu);
    btn.addEventListener("keydown", e => { if(e.key === "ArrowDown"){ e.preventDefault(); if(!$("#wlListMenu")?.classList.contains("open")) openListMenu(); } });
  }
  const lm = $("#wlListMenu"); if(lm) menuKeysTo(lm, listBtn);
  const rm = $("#wlRowMenu"); if(rm) menuKeysTo(rm, backToRow);
  setRowMenuOpener(openRowMenu);
  setSectionAdder(secId => openSearch("add", "", { section: secId }));
  $("#watchAddRow")?.addEventListener("click", () => openSearch("add"));
  paintListName();
  armSeed();
}
/** Tests: forget the timers and hooks. */
export function resetWatchlistsForTests(){
  clearTimeout(seedTimer); seedTimer = null; rowActions.clear(); tableHook = null; rowBack = null;
  onQuotes(() => {}, "watchlists-seed"); onRowFigures(() => {}, "watchlists-seed");   // this copy stops listening (both are shared)
}
export { sectionOf };
