/* ---------------- item 40: the command palette (Ctrl+K) ----------------
   One box over everything the app can do: the registered commands (js/shortcuts.js paletteItems: the shortcuts'
   commands and the ones without a key), what its sources list when it opens (indicators, watchlists, chart
   types; item 39's layouts), and the symbols the app's search answers the text with (js/symbol-search.js: the
   same debounce, its own request channel). js/palette-model.js decides what is listed and in which order.
   A modal dialog (js/modal.js) like the symbol search: the input is a combobox over the listbox, focus stays in
   it (aria-activedescendant), Up / Down / Page Up / Page Down / Ctrl+Home / Ctrl+End move, Enter runs, Escape (or
   Ctrl+K again, or a click on the backdrop) closes; focus goes back to where it was first, so a dialog the
   command opens gives focus back there too. Every label goes in as text. */
import { $ } from "./dom.js";
import { paletteItems } from "./shortcuts.js";
import { paletteRows, choices, selectionAfter, waitsForSearch, runsAfterSearch } from "./palette-model.js";
import { comboParts, CAP_WORDS } from "./shortcuts-model.js";
import { createSymbolSearch, SEARCH_DEBOUNCE_MS, TYPE_LABEL } from "./symbol-search.js";
import { ratioQuery, ratioResult, ratioResults } from "./compare-model.js";
import { fredResults } from "./fred-model.js";          // item 25
import { typedSymbol } from "./search.js";
import { setSymbol } from "./loader.js";
import { showChartView, closeMore } from "./layout.js";
import { modalOpened, modalClosed } from "./modal.js";
import { announceSoon, cancelAnnounce } from "./announce.js";
import { activeColumn } from "./chart-instance.js";   // item 39 part 2: focus goes back to the active chart's column

let wrap = null, input = null, list = null, note = null, opener = null;
let items = [], rows = [], sel = -1, selId = null, moved = false;
let symbols = null, searching = false, enterFor = null;
let askNow = null;               // the search's pause is running: ask at once (an Enter that waits for the answer)
let held = "";                   // what the note says where that Enter found no symbol of that name and did not run the command by itself
const search = createSymbolSearch("palette");
export const isPaletteOpen = () => !!wrap && !wrap.hidden;

function el(tag, cls, text){ const e = document.createElement(tag); if(cls) e.className = cls; if(text != null) e.textContent = text; return e; }
/** A combination as key caps (the help overlay draws them too). */
export function keyCaps(parts, host = el("span", "kcaps")){
  parts.forEach((p, i) => {
    if(i) host.append(el("span", "kplus", "+"));
    const k = el("kbd", null, p);
    if(CAP_WORDS[p]) k.setAttribute("aria-label", CAP_WORDS[p]);
    host.append(k);
  });
  return host;
}

function build(){
  if(wrap && wrap.isConnected) return;
  wrap = el("div", "pal-wrap"); wrap.id = "palWrap"; wrap.hidden = true;
  const dlg = el("div", "pal-dlg"); dlg.id = "palDlg";
  dlg.setAttribute("role", "dialog"); dlg.setAttribute("aria-modal", "true"); dlg.setAttribute("aria-label", "Command palette");
  const head = el("div", "pal-head");
  input = document.createElement("input");
  input.id = "palInput"; input.type = "text"; input.autocomplete = "off"; input.spellcheck = false;
  input.placeholder = "Type a command, an indicator, a watchlist or a symbol…";
  for(const [k, v] of [["role", "combobox"], ["aria-label", "Command or symbol"], ["aria-autocomplete", "list"], ["aria-expanded", "false"], ["aria-controls", "palList"]]) input.setAttribute(k, v);
  const hint = el("span", "pal-hint", "↵ run · esc close"); hint.setAttribute("aria-hidden", "true");
  head.append(input, hint);
  list = el("div", "pal-list"); list.id = "palList";
  list.setAttribute("role", "listbox"); list.setAttribute("aria-label", "Commands and symbols");
  note = el("p", "pal-note"); note.id = "palNote"; note.hidden = true;
  dlg.append(head, list, note);
  wrap.append(dlg);
  document.body.append(wrap);
  wrap.addEventListener("mousedown", e => { if(e.target === wrap){ e.preventDefault(); closePalette(); } });
  // a press on a heading, the note or the dialog itself must not take the focus out of the input: what is typed next would be lost
  dlg.addEventListener("mousedown", e => { if(e.target !== input) e.preventDefault(); });
  dlg.addEventListener("keydown", e => { if(onPaletteKey(e)) e.stopPropagation(); });
  input.addEventListener("input", changed);
  list.addEventListener("click", e => {
    const b = e.target.closest?.(".pal-row"); if(!b) return;
    e.stopPropagation();                                    // the page's click would close a menu the command opens
    choose(Number(b.dataset.i));
  });
}

/** Open it, with `text` typed. */
export function openPalette(text = ""){
  build();
  if(!isPaletteOpen()) opener = document.activeElement;
  items = paletteItems();
  wrap.hidden = false;
  modalOpened(wrap);
  input.value = text;
  input.focus();
  changed();
}
export function closePalette(){
  if(!isPaletteOpen()) return;
  search.cancel(); cancelAnnounce("palette");
  searching = false; enterFor = askNow = null; held = ""; symbols = null;
  wrap.hidden = true;
  list.textContent = ""; rows = []; sel = -1; selId = null;
  input.setAttribute("aria-expanded", "false"); input.removeAttribute("aria-activedescendant");
  modalClosed(wrap);
  const back = opener && opener !== document.body && document.contains?.(opener) ? opener : activeColumn();
  opener = null;
  back?.focus?.({ preventScroll: true });
}

/* the text changed: the commands at once, the symbols when the search answers */
function changed(){
  const q = input.value.trim();
  search.cancel();
  symbols = null; searching = false; enterFor = askNow = null; held = ""; moved = false; selId = null;
  const fred = fredResults(q);
  if(fred){ symbols = fred.map(symbolOf); render(); return; }       // item 25: no request
  const rq = ratioQuery(q);
  if(rq.ratio) symbols = [symbolOf(ratioResult(rq.ratio))];         // at once; one that may be a share class ("BRK/B") is asked for too
  if(q && (!rq.ratio || rq.cls)) ask(q, rq, SEARCH_DEBOUNCE_MS);
  render();
}
const symbolOf = r => ({ symbol: String(r.symbol), name: r.shortname || r.longname || "", type: TYPE_LABEL[r.quoteType] || r.typeDisp || r.quoteType || "", exch: r.exchDisp || r.exchange || "" });
function ask(q, rq, delay){
  searching = true;
  askNow = delay ? () => ask(q, rq, 0) : null;
  const done = (quotes, failed) => {
    searching = false; askNow = null;
    symbols = (rq.ratio ? ratioResults(rq, quotes) : quotes).map(symbolOf);
    const waited = enterFor === q;
    enterFor = null;
    render();
    if(!waited || sel < 0) return;
    if(runsAfterSearch(choices(rows)[sel], quotes.length > 0)){ choose(sel); return; }
    held = `${failed ? "The symbol search isn't answering" : quotes.length ? `“${q}” may be a symbol` : `No symbol found for “${q}”`}: Enter again runs the selected command.`;
    render();
  };
  search.ask(rq.cls || q, delay, { sent: () => { askNow = null; }, answer: quotes => done(quotes, false), failed: () => done([], true) });
}

function optionRow(r, i){
  const b = el("div", "pal-row");
  b.id = "pal-" + i; b.dataset.i = String(i); b.dataset.id = r.id;
  b.setAttribute("role", "option");
  if(r.symbol){
    const s = r.symbol;
    b.append(el("span", "pal-sym", s.symbol), el("span", "pal-name", s.typed ? "Open it as a symbol" : s.name));
    if(s.type) b.append(el("span", "rtype", s.type));
    if(s.exch) b.append(el("span", "pal-group", s.exch));
    return b;
  }
  const x = r.item;
  const tick = el("span", "pal-tick", x.checked ? "✓" : ""); tick.setAttribute("aria-hidden", "true");
  b.append(tick, el("span", "pal-label", x.label));
  if(x.checked) b.append(el("span", "sr-only", " (on now)"));
  if(input.value.trim()) b.append(el("span", "pal-group", x.group));
  if(x.keys.length) b.append(keyCaps(comboParts(x.keys[0])));
  else if(x.typed.length){ const c = keyCaps([x.typed[0]]); c.append(el("span", "kplus", "then")); keyCaps(["Enter"], c); b.append(c); }
  return b;
}
function render(){
  const q = input.value.trim();
  rows = paletteRows({ query: q, items, symbols, typed: q ? typedSymbol(q) : null });
  const all = choices(rows);
  list.textContent = "";
  let group = list, n = 0, heads = 0;
  for(const r of rows){
    if(r.head){
      group = el("div", "pal-grp"); group.setAttribute("role", "group");
      const h = el("div", "pal-h", r.head); h.id = "palH-" + (++heads);
      group.setAttribute("aria-labelledby", h.id);
      group.append(h); list.append(group);
    } else group.append(optionRow(r, n++));
  }
  if(list.hidden !== !all.length) list.hidden = !all.length;       // no listbox without options
  const t = searching ? "Searching symbols…" : held || (all.length ? "" : `Nothing matches “${q}”.`);
  if(note.textContent !== t) note.textContent = t;
  note.hidden = !t;
  select(selectionAfter(rows, selId, moved), false);
  if(!searching) announceSoon("palette", !q ? "" : held ? held : all.length ? `${all.length} result${all.length === 1 ? "" : "s"}. Arrow keys to choose, Enter to run.` : t, 500);
}
function select(i, byUser = true){
  const all = choices(rows);
  sel = i; selId = all[i]?.id ?? null;
  if(byUser){ moved = true; enterFor = null; }                      // an Enter still waiting was for the row before
  for(const b of list.querySelectorAll(".pal-row")){
    const on = Number(b.dataset.i) === i;
    b.classList.toggle("sel", on);
    b.setAttribute("aria-selected", on ? "true" : "false");
    if(on) b.scrollIntoView?.({ block: "nearest" });
  }
  if(i === 0) list.scrollTop = 0;                                   // its heading too
  input.setAttribute("aria-expanded", all.length ? "true" : "false");
  if(i >= 0) input.setAttribute("aria-activedescendant", "pal-" + i); else input.removeAttribute("aria-activedescendant");
}
function choose(i){
  const r = choices(rows)[i]; if(!r) return;
  closePalette();
  closeMore();               // opened from the More panel ("Commands"): what it does is seen on the chart under it (a command that presses a control there opens it again)
  if(r.symbol){ setSymbol(r.symbol.symbol); showChartView(); }
  else r.item.run();
}
const PAGE = 8;
/** A key while the palette is open. True when it was used. */
export function onPaletteKey(e){
  const n = choices(rows).length;
  if(e.key === "Escape"){ e.preventDefault(); closePalette(); return true; }
  // Ctrl+K again (not the press that opened it, still held)
  if(e.ctrlKey && !e.altKey && !e.metaKey && (e.key === "k" || e.key === "K")){ e.preventDefault(); if(!e.repeat) closePalette(); return true; }
  if(e.key === "Tab"){ e.preventDefault(); input.focus(); return true; }     // the dialog's one stop is its input
  const to = e.key === "ArrowDown" ? Math.min(sel + 1, n - 1) : e.key === "ArrowUp" ? Math.max(sel - 1, 0)
           : e.key === "PageDown" ? Math.min(sel + PAGE, n - 1) : e.key === "PageUp" ? Math.max(sel - PAGE, 0)
           : e.ctrlKey && e.key === "Home" ? 0 : e.ctrlKey && e.key === "End" ? n - 1 : null;
  if(to != null){ e.preventDefault(); if(n) select(to); return true; }
  if(e.key === "Enter"){
    // so the same press does not also click what focus goes back to
    e.preventDefault();
    if(e.repeat) return true;
    const r = choices(rows)[sel];
    if(!moved && waitsForSearch(r, searching)){ enterFor = input.value.trim(); askNow?.(); return true; }
    if(r) choose(sel);
    return true;
  }
  return false;
}
/** Tests: what is listed and selected now. */
export const paletteInfo = () => ({ open: isPaletteOpen(), rows, sel, searching, waiting: enterFor });
