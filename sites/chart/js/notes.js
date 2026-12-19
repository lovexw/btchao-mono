/* ---------------- notes and the thesis journal (item 34) ----------------
   The pure part (the stored form, the search, the words) is js/notes-model.js. Here:
   - the Notes tab (sidebar.js registerSidebarTab, order 80, after the Calendar). Its Symbol view has
     the chart symbol's thesis (why I own or watch it, target, exit conditions; saved as it is typed)
     and its journal (a box for a new entry, the entries newest first, each with the price at the moment
     it was written; edit, delete with Undo). Its Journal view lists every symbol's entries newest
     first, with a search (theses that match are listed too). The view is the pref `notesScope`;
   - the note dialog: a watchlist row's "Add note…" (item 32's menu, any symbol), an entry's ✎, and the
     pinned note of the two ways below;
   - notes pinned to a bar: the tool rail's Text note (one click on a bar), the chart's right-click menu
     ("Pin a note here…") or a day typed in the dialog. They are journal entries with a `pin`, drawn as
     speech bubbles (chart.js setNotes; events.js kind "note": item 21's mechanism) on every interval;
     hovering one shows its text, a click opens it in the tab;
   - the page icon of a watchlist row whose symbol has notes (watchlist.js setRowNotes: written when the
     notes change, never by a poll).
   The price of an entry is the one the app shows for the symbol then (the header's figure for the chart
   symbol, else the held v7 quote, else the spark close a row shows while quotes are out); before the
   open and after the close the extended-hours price shown beside it, marked so (`ext`). When the
   quote held is over FRESH_MS old (a closed market, Manual polling) it is asked once and the entry's
   price follows its answer.
   Data: the schema-2 document's `notes` and `theses` (commit: localStorage now, the data folder 800 ms
   later, other tabs after that); a change from elsewhere shows at once, but never replaces words being
   typed. What is typed and not added yet stays on this device (cd.noteDrafts, shared by its windows:
   each writes only the symbols typed in it and follows the others). Every user text is written with
   textContent or a form control's value; this module never sets HTML from it.
   Hot path: a repaint with nothing changed writes nothing (keyed rows, compare-first). */
import { $, toast } from "./dom.js";
import { state, store } from "./state.js";
import { getDoc, commit } from "./sync.js";
import { isQuoteless } from "./userdata.js";
import { registerSidebarTab, selectTab } from "./sidebar.js";
import { showChartView } from "./layout.js";
import { mountEmptyState, clearEmptyState } from "./empty-state.js";
import { announce } from "./announce.js";
import { setPref } from "./toolbar.js";
import { normPrefs } from "./prefs.js";
import { setTip } from "./tooltip.js";
import { heldQuote, quoteOut, quoteSpeaks } from "./quote-store.js";
import { extInfo } from "./keystats-model.js";
import { noteQuotes, noteQuoteFailed } from "./keystats.js";
import { fetchQuote } from "./api.js";
import { sessions, answerAt } from "./market.js";
import { headerFigures } from "./quote.js";
import { watchRowOf, watchExtraRow, setRowNotes, paintRowNotes, onRowFigures } from "./watchlist.js";
import { registerRowAction } from "./watchlists.js";
import { registerChartMenuItem } from "./chart-menu.js";
import { activeColumn, activeChart, forEachChart } from "./chart-instance.js";    // item 39: every chart shows its symbol's pins
import { setToolHandler, isToolArmed, setNoteHooks } from "./drawings.js";
import { setSymbol } from "./loader.js";
import { modalOpened, modalClosed, trapTab } from "./modal.js";
import { fmtPrice, pricePrec, fmtDay } from "./format.js";
import { toLocalEpoch, dateStr, tzOffsetAt } from "./time.js";
import { normTz, zoneFor, wallAt, convertsBars, instantOf, zoneAbbrev } from "./timezone.js";
import { zoneFallback } from "./watch-table-model.js";
import { NOTE_MAX, PIN_MAX, NOTE_PAGE, THESIS_FIELDS, EXT_WORDS, noteSym, cleanText, entriesOf, findEntry, makeEntry, setEntryPrice, putEntry, removeEntry, editEntry,
         thesisOf, hasThesis, setThesis, thesisText, noteWords, journalView, whenText, pinText, pinTimed, pinFrom, pinItems, cleanDrafts, mergeDrafts,
         pinnedEntries, setPinHidden } from "./notes-model.js";

const K = noteSym;
const fin = v => typeof v === "number" && Number.isFinite(v);
const el = (tag, cls, text) => { const e = document.createElement(tag); if(cls) e.className = cls; if(text != null) e.textContent = text; return e; };
const nowS = () => Date.now() / 1000;
const scope = () => normPrefs(state.prefs).notesScope;
/** A held quote older than this is asked again for an entry's price; a thesis is saved this long after
    the last key; drafts likewise. */
export const FRESH_MS = 60000, SAVE_MS = 700, DRAFT_MS = 400;
const DRAFTS = "noteDrafts";
/** Measurement hook (tests, the checker): paints, DOM writes, quotes asked for an entry's price. */
export const noteStats = { paints: 0, writes: 0, asks: 0, saves: 0 };

let started = false, shown = false, dom = null;
let drafts = {};                                       // SYM -> text typed in the new-entry box, not added yet
let query = "", limit = NOTE_PAGE, symLimit = NOTE_PAGE;
/** Item 39: the active chart's model (the chart symbol the Notes tab follows; the page's state before there is one). */
const am = () => activeChart()?.model ?? state;
/** The chart symbol (a ratio, a FRED series too). */
const cur = () => K(am().symbol);

/* ---------------- the price at the moment ---------------- */
/** The price the app shows for `sym` now (see the header): {price, ext: "pre" | "post" | null}, or null.
    An extended-hours price is the one of the header's line and the row's move (keystats-model.js
    extInfo, while the quote speaks for it); not once the chart has a later price, nor from a quote
    that has been out for a while. */
export function quoteNow(sym){
  const k = K(sym), h = heldQuote(k), q = h?.q, row = watchRowOf(k) || watchExtraRow(k), out = quoteOut(k);
  const m = am(), f = m.meta && K(m.meta.symbol) === k && K(m.symbol) === k ? headerFigures() : null;
  const x = q && quoteSpeaks(h, Date.now(), out ? Infinity : undefined) ? extInfo(q) : null;
  if(x && !(f && fin(f.price) && fin(f.at) && fin(x.time) && f.at > x.time)) return { price: x.price, ext: x.session };
  const price = f && fin(f.price) ? f.price
    : q && fin(q.regularMarketPrice) && !(out && fin(row?.price)) ? q.regularMarketPrice
    : fin(row?.price) ? row.price : null;
  return price == null ? null : { price, ext: null };
}
/** Its number alone, or null. */
export const priceNow = sym => quoteNow(sym)?.price ?? null;
function precOf(sym, price){
  const k = K(sym), q = heldQuote(k)?.q;
  const meta = am().meta, hint = Number.isInteger(q?.priceHint) ? q.priceHint : meta && K(meta.symbol) === k ? meta.priceHint : null;
  return pricePrec(price, hint);
}
/** "351.12", an extended-hours price "195.00 after hours" (an entry, or quoteNow's answer); "" without one. */
const priceText = (sym, e) => e && fin(e.price) ? fmtPrice(e.price, Number.isInteger(e.prec) ? e.prec : precOf(sym, e.price)) + (EXT_WORDS[e.ext] ? " " + EXT_WORDS[e.ext] : "") : "";
/** Ask a symbol's quote (one request per symbol at a time, whoever waits for it; another symbol's is a
    request of its own): true when a fresh one came. */
const asking = new Map();
function askQuote(sym){
  let p = asking.get(sym);
  if(p) return p;
  noteStats.asks++;
  p = (async () => {
    try{
      const ans = await fetchQuote([sym], { channel: "notes:" + sym });
      const t = Date.now(), fetched = answerAt(ans, t), list = Array.isArray(ans.data?.quoteResponse?.result) ? ans.data.quoteResponse.result : [];
      for(const q of list) sessions.noteQuote(q, t, fetched);
      noteQuotes(list, t, fetched);
      return fetched != null;                          // null: a copy the server served stale, no newer price
    }catch(e){ noteQuoteFailed([sym], e); return false; }
    finally{ asking.delete(sym); }
  })();
  asking.set(sym, p);
  return p;
}
/** The entry just written took a price the app had for a while: its quote is asked once and the entry
    takes the answer's (unless it was changed or deleted meanwhile). */
async function freshen(sym, id, from){
  const k = K(sym);
  if(isQuoteless(k)) return;                             // item 25: a FRED series has no quote either
  const h = heldQuote(k);
  if(h && !h.stale && Date.now() - h.at < FRESH_MS) return;
  if(!await askQuote(k)) return;
  const d = getDoc(), e = d ? findEntry(d, k, id) : null, p = quoteNow(k);
  if(!e || !p || e.price !== from) return;
  if(setEntryPrice(e, p, precOf(k, p.price))) saved();
}

/* ---------------- a pinned bar's time, as the chart reads it ---------------- */
/** The exchange's time zone of `sym` ("" = not known). */
function exchangeZone(sym){
  const k = K(sym), z = sessions.info(k)?.tz || heldQuote(k)?.q?.exchangeTimezoneName || (/\.[A-Z]+$/.test(k) ? "" : zoneFallback(k));
  return z && tzOffsetAt(0, z) != null ? z : "";
}
/** The clock at an intraday pin: {wall: what it reads in the display time zone (item 43: as the time
    axis and the crosshair label), mark: the zone's abbreviation ("" for a day, and in Local, the
    clock the entry's own time is read on)}. */
function pinClock(sym, t){
  if(!pinTimed(t)) return { wall: t, mark: "" };
  const ex = exchangeZone(sym), mode = normTz(state.timezone);
  if(!ex) return { wall: t, mark: "exchange time" };
  const ts = instantOf(t, s => tzOffsetAt(s, ex));
  return { wall: convertsBars(mode) ? wallAt(ts, mode) : t,
           mark: mode === "local" ? "" : zoneAbbrev(zoneFor(mode, { exchangeTimezoneName: ex }), ts * 1000) };
}
/** The bar a note of `sym` is pinned to, in words: "Aug 10, 2026", "Aug 10, 2026, 09:30 EDT". */
function pinWords(sym, t){
  const c = pinClock(sym, t);
  return pinText(t, c.wall) + (c.mark ? " " + c.mark : "");
}

/* ---------------- the document ---------------- */
/** The notes changed here: saved, and shown everywhere they show. */
function saved(){
  noteStats.saves++;
  commit();
  paintRowNotes();
  syncChart();
  changed();
}
/** Write an entry for `sym` (pin {t} | null); the entry, or null when there is no text. */
function addNote(sym, text, { pin = null, max = NOTE_MAX } = {}){
  const d = getDoc(); if(!d) return null;
  const p = quoteNow(sym), e = makeEntry({ text, price: p?.price ?? null, prec: p ? precOf(sym, p.price) : null, ext: p?.ext ?? null, now: nowS(), pin, max });
  if(!e) return null;
  putEntry(d, sym, e);
  saved();
  freshen(sym, e.id, e.price);
  return e;
}
function deleteNote(sym, id){
  const d = getDoc(), e = d ? removeEntry(d, sym, id) : null;
  if(!e) return;
  saved();
  toast(`Note on ${sym} deleted`, 10000, { id: "nt-del", action: { label: "Undo", run: () => {
    const dd = getDoc(); if(!dd) return;
    putEntry(dd, sym, e);
    saved();
    announce(`Note on ${sym} is back`);
  } } });
}

/** The bar time under a chart menu context's x (item 39: on the chart it was opened on; the active one for a context without). */
const timeAt = ctx => { const inst = ctx.chart || activeChart(); return inst ? inst.view.xToTime(ctx.x) : null; };
/* ---------------- the chart's bubbles ---------------- */
/* Item 39: what this module keeps for one chart: the pins last handed to it and their symbol. */
const LAYER = Symbol("notes");
const my = inst => inst.layer(LAYER, () => ({ sentKey: "", sentSym: "" }));
/** Hand chart `inst` the pinned notes of its symbol (only when they differ; nothing while there are none). */
function syncChartOf(inst){
  const sym = K(inst.model.symbol), items = pinItems(getDoc()?.notes?.[sym]), L = my(inst);
  const key = items.length ? sym + "|" + JSON.stringify(items) : "";
  if(key === L.sentKey) return;
  L.sentKey = key; L.sentSym = sym;
  inst.view.setNotes(sym, items.length ? items : null);
}
/** Every chart: its symbol's pinned notes. Item 37 part 2: the Drawings tab hears it (its notes' rows). */
function syncChart(){
  if(!started) return;
  forEachChart(syncChartOf);
  for(const fn of [...pinListeners]){ try{ fn(); }catch(e){ console.error(e); } }
}

/* ---------------- item 37 part 2: the bubbles as drawings ----------------
   The Drawings tab (js/draw-ui.js) lists a symbol's pinned notes beside its drawings: an eye hides a bubble (the pin's
   `hidden`; the note keeps its day), ✕ takes the pin off (the note stays in the journal; a toast puts it back), its name
   opens the note. A mouse drags a bubble to another bar (js/drawings.js takes the press: setNoteHooks below); the new day
   is saved with an Undo toast. Undo / redo of the drawings does not cover them (the notes have their own toasts). */
const pinListeners = new Set();
/** fn() whenever the pinned notes may have changed (the Drawings tab). */
export function onPinsChange(fn){ pinListeners.add(fn); return () => pinListeners.delete(fn); }
/** `sym`'s pinned notes ([{id, t, text, hidden, when (the bar in words)}]), oldest first. */
export function pinnedNotes(sym){
  const k = K(sym);
  return pinnedEntries(getDoc()?.notes?.[k]).map(p => ({ ...p, when: pinWords(k, p.t) }));
}
/** Note `id` of `sym`: its bubble hidden or shown again. */
export function setNoteHidden(sym, id, hidden){
  const d = getDoc(); if(!d || !setPinHidden(d, K(sym), id, hidden)) return false;
  saved();
  return true;
}
/** Note `id` of `sym` no longer pinned to a bar (it stays in the journal), with an Undo toast. */
export function unpinNote(sym, id){
  const d = getDoc(), k = K(sym), e = d ? findEntry(d, k, id) : null;
  if(!e || !e.pin) return false;
  const was = { ...e.pin };
  if(!editEntry(d, k, id, { pin: null, now: nowS() })) return false;
  saved();
  toast(`Note taken off the chart (it stays in the journal)`, 8000, { id: "nt-unpin", action: { label: "Undo", run: () => {
    const dd = getDoc(), x = dd ? findEntry(dd, k, id) : null; if(!x) return;
    x.pin = was; saved();
  } } });
  return true;
}
/** Note `id` of `sym` pinned to the bar of exchange-local time `t` instead, with an Undo toast. */
export function moveNotePin(sym, id, t){
  const d = getDoc(), k = K(sym), e = d ? findEntry(d, k, id) : null;
  if(!e || !e.pin || !fin(t)) return false;
  const was = { ...e.pin };
  if(!editEntry(d, k, id, { pin: { t }, now: nowS() })){ syncChart(); return false; }
  saved();
  toast(`Note moved to ${pinWords(k, t)}`, 6000, { id: "nt-move", action: { label: "Undo", run: () => {
    const dd = getDoc(), x = dd ? findEntry(dd, k, id) : null; if(!x) return;
    x.pin = was; saved();
  } } });
  return true;
}
/** While a bubble is dragged: chart `inst` shows note `id` at time `t` (null: where it is stored). */
function previewPin(inst, id, t){
  const L = my(inst), sym = K(inst.model.symbol);
  const items = pinItems(getDoc()?.notes?.[sym]).map(x => x.id === id && t != null ? { ...x, local: t } : x);
  L.sentKey = "";                                   // the stored pins are handed again at the next sync
  inst.view.setNotes(sym, items.length ? items : null);
  if(t == null) syncChartOf(inst);
}
/** main.js: a click on chart `inst`. On a note's bubble (no tool armed) it opens that note in the tab. */
export function notesChartClick(inst, p){
  const L = my(inst);
  if(!started || !L.sentKey || isToolArmed() || !p || !p.point) return false;
  const coarse = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  const ids = inst.view.notesAt(p.point.x, p.point.y, coarse ? 12 : 2);
  if(!ids || !ids.length) return false;
  showEntry(L.sentSym, ids[0]);
  return true;
}
/** The Notes tab's Symbol view with entry `id` of the chart symbol in view and focused. */
export function showEntry(sym, id){
  if(K(sym) !== cur()) return;
  if(scope() !== "symbol") setPref("notesScope", "symbol");
  selectTab("notes");
  const i = entriesOf(getDoc(), sym).findIndex(e => e.id === id);
  if(i >= symLimit) symLimit = i + 1;
  renderNotes();
  const r = dom?.sym.rows.get(sym + "|" + id);
  if(!r) return;
  r.li.scrollIntoView?.({ block: "center" });
  r.li.focus?.({ preventScroll: true });
  r.li.classList.add("hit");
  setTimeout(() => r.li.classList.remove("hit"), 2000);
}

/* ---------------- what changed ---------------- */
let renderTimer = null;
function changed(){
  if(!started || !shown || renderTimer) return;
  renderTimer = setTimeout(() => { renderTimer = null; renderNotes(); }, 0);
}
/** The loader's repaints (a symbol change, a load, a cached paint). */
export function notesTick(){
  if(!started) return;
  if(dom && th.sym && th.sym !== cur()) flushThesis();   // what was typed belongs to the symbol it was typed for
  syncChart();
  changed();
}
/** The document changed elsewhere (another tab or browser, Import / Reset: main.js applyRemote). */
export function notesRemote(){
  if(!started) return;
  paintRowNotes();
  syncChart();
  changed();
}
/** Item 47's settings keys changed (here, in Settings, in another tab: toolbar.js applyPrefs), or item
    43's display time zone (applyTimezone: "timezone"). */
export function notesPrefsChanged(keys){
  if(!started || !keys) return;
  if(keys.includes("notesScope") || keys.includes("thousands") || keys.includes("timezone")) changed();
}

/* ---------------- the thesis: saved as it is typed ---------------- */
const th = { sym: "", inputs: new Map(), dirty: new Set(), timer: null };
function flushThesis(){
  clearTimeout(th.timer); th.timer = null;
  if(!th.dirty.size) return;
  const d = getDoc(); if(!d) return;
  const patch = {};
  for(const k of th.dirty) patch[k] = th.inputs.get(k).value;
  th.dirty.clear();
  if(setThesis(d, th.sym, patch, nowS())) saved();
}
/* ---------------- the new entry's draft (this device only) ----------------
   cd.noteDrafts belongs to every window of this browser: a write reads it again and changes only the
   symbols typed in here since the last one; what another window wrote or added shows here. */
let draftTimer = null;
const draftDirty = new Set();                          // the symbols typed in here and not written yet
function flushDrafts(){
  if(!draftTimer) return;
  clearTimeout(draftTimer); draftTimer = null;
  drafts = mergeDrafts(store.get(DRAFTS, {}), drafts, draftDirty);
  store.set(DRAFTS, drafts);
  if(JSON.stringify(store.get(DRAFTS, null)) === JSON.stringify(drafts)) draftDirty.clear();   // (else storage is full or blocked: with the next)
}
function setDraft(sym, text){
  if(!sym) return;
  if(text.trim()) drafts[sym] = text; else delete drafts[sym];
  draftDirty.add(sym);
  clearTimeout(draftTimer);
  draftTimer = setTimeout(flushDrafts, DRAFT_MS);
}
/** Another window wrote the drafts: followed here, but for the symbols being typed in. */
function draftsRemote(){
  const was = drafts[th.sym] || "";
  drafts = mergeDrafts(store.get(DRAFTS, {}), drafts, draftDirty);
  const text = drafts[th.sym] || "";
  if(dom && th.sym && text !== was) dom.sym.ta.value = text;
}
/** How many texts are typed and not added or saved yet (Settings > Reset names them: no backup has them). */
export const draftCount = () => Object.keys(drafts).length + unsent.size;
/** Settings > Reset: they go too. */
export function dropDrafts(){
  clearTimeout(draftTimer); draftTimer = null;
  drafts = {}; draftDirty.clear(); unsent.clear();
  store.set(DRAFTS, drafts);
  if(dom) dom.sym.ta.value = "";
}
function flushAll(){ flushThesis(); flushDrafts(); }

/* ---------------- the tab's DOM ---------------- */
const wrote = () => { noteStats.writes++; };
const setText = (e, t) => { if(e && e.textContent !== t){ e.textContent = t; wrote(); } };
const setAttr = (e, k, v) => { if(e && e.getAttribute(k) !== v){ e.setAttribute(k, v); wrote(); } };
const setHidden = (e, h) => { if(e && e.hidden !== !!h){ e.hidden = !!h; wrote(); } };
const PIN_ICON = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-6l-4 4v-4H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"></path></svg>';
const SCOPES = [{ id: "symbol", label: "Symbol", tip: "The chart symbol's thesis and journal" },
                { id: "journal", label: "Journal", tip: "Every symbol's entries, newest first, with a search" }];
let uid = 0;
function mount(panel){
  panel.classList.add("dt-tab", "nt-tab");
  const head = el("div", "dt-head"); head.append(el("span", "t", "Notes"));
  const wins = el("div", "pf-win"); wins.setAttribute("role", "group"); wins.setAttribute("aria-label", "Notes of");
  const btns = new Map();
  for(const s of SCOPES){
    const b = el("button", "pf-wbtn", s.label); b.type = "button"; b.setAttribute("aria-pressed", "false"); setTip(b, s.tip);
    b.addEventListener("click", () => { flushThesis(); setPref("notesScope", s.id); renderNotes(); });
    wins.append(b); btns.set(s.id, b);
  }
  head.append(wins);
  const scroll = el("div", "dt-scroll nt-scroll");
  scroll.setAttribute("role", "region"); scroll.setAttribute("aria-label", "Notes"); scroll.tabIndex = 0;
  const sym = mountSymbol(), jr = mountJournal();
  scroll.append(sym.box, jr.box);
  panel.append(head, scroll);
  dom = { panel, scroll, btns, sym, jr };
}
function mountSymbol(){
  const box = el("div", "nt-sym-view");
  const title = el("div", "dt-title"), name = el("span", "dt-name"), sub = el("span", "dt-sub");
  title.append(name, sub);
  // the thesis
  const tg = el("section", "dt-group nt-thesis"), thead = el("div", "pf-gh"), h = el("h3", null, "Thesis"), st = el("span", "nt-status");
  h.id = "ntThH"; tg.setAttribute("aria-labelledby", h.id);
  thead.append(h, st); tg.append(thead);
  for(const f of THESIS_FIELDS){
    const row = el("div", "pfo-field"), lab = el("label", "pfo-lab", f.label);
    const inp = f.rows > 1 ? el("textarea", "pfo-in nt-ta") : el("input", "pfo-in");
    if(f.rows > 1) inp.rows = f.rows; else { inp.type = "text"; inp.autocomplete = "off"; }
    inp.maxLength = f.max; inp.placeholder = f.placeholder;
    inp.id = "ntTh-" + f.key; lab.htmlFor = inp.id;
    inp.addEventListener("input", () => { th.dirty.add(f.key); clearTimeout(th.timer); th.timer = setTimeout(flushThesis, SAVE_MS); });
    inp.addEventListener("change", flushThesis);
    row.append(lab, inp); tg.append(row);
    th.inputs.set(f.key, inp);
  }
  // the journal: the new entry's box, the entries
  const jg = el("section", "dt-group nt-journal"), jh = el("h3", null, "Journal");
  jh.id = "ntJrH"; jg.setAttribute("aria-labelledby", jh.id);
  const form = el("form", "nt-new"); form.noValidate = true;
  const lab = el("label", "sr-only", "New journal entry"), ta = el("textarea", "pfo-in nt-ta nt-add");
  ta.id = "ntNew"; lab.htmlFor = ta.id; ta.rows = 2; ta.maxLength = NOTE_MAX; ta.placeholder = "Write a dated entry";
  const bar = el("div", "nt-bar"), btn = el("button", "btn nt-addbtn", "Add entry"), hint = el("span", "nt-hint");
  btn.type = "submit"; hint.id = "ntNewHint"; ta.setAttribute("aria-describedby", hint.id);
  setTip(btn, "Add the entry (Ctrl+Enter in the box)");
  bar.append(btn, hint);
  form.append(lab, ta, bar);
  ta.addEventListener("input", () => { setDraft(th.sym, ta.value); if(dom) paintHint(); });
  const submit = () => {
    const s = th.sym || cur(), e = addNote(s, ta.value);
    if(!e){ setText(hint, "Write something first"); announce("Write something first"); ta.focus(); return; }
    ta.value = ""; setDraft(s, "");
    announce(`Entry added to the journal of ${s}`);
    ta.focus();
    renderNotes();
  };
  form.addEventListener("submit", e => { e.preventDefault(); submit(); });
  ta.addEventListener("keydown", e => { if(e.key === "Enter" && (e.ctrlKey || e.metaKey)){ e.preventDefault(); submit(); } });
  const list = el("ul", "nt-list"); list.setAttribute("aria-labelledby", jh.id);
  const more = moreBtn(list, () => { symLimit += NOTE_PAGE; }), empty = el("div", "nt-empty");
  list.addEventListener("click", onListClick);
  jg.append(jh, form, list, more, empty);
  box.append(title, tg, jg);
  return { box, name, sub, st, ta, btn, hint, list, more, empty, rows: new Map(), emptySig: null };
}
function mountJournal(){
  const box = el("div", "nt-jr-view"); box.hidden = true;
  const lab = el("label", "sr-only", "Search the journal"), q = el("input", "pfo-in nt-q");
  q.type = "search"; q.id = "ntQ"; lab.htmlFor = q.id; q.placeholder = "Search symbols, entries and theses"; q.autocomplete = "off"; q.spellcheck = false;
  q.addEventListener("input", () => { query = q.value; limit = NOTE_PAGE; renderNotes(); });
  const count = el("p", "fn-small nt-count"); count.setAttribute("role", "status");
  const thH = el("h3", "nt-h3", "Theses"); thH.id = "ntJthH";
  const ths = el("ul", "nt-list nt-theses"); ths.setAttribute("aria-labelledby", thH.id);
  const enH = el("h3", "nt-h3", "Entries"); enH.id = "ntJenH";
  const list = el("ul", "nt-list"); list.setAttribute("aria-label", "Journal entries");
  const more = moreBtn(list, () => { limit += NOTE_PAGE; }), empty = el("div", "nt-empty");
  ths.addEventListener("click", onListClick); list.addEventListener("click", onListClick);
  box.append(lab, q, count, thH, ths, enH, list, more, empty);
  return { box, q, count, thH, ths, enH, list, more, empty, rows: new Map(), thRows: new Map(), emptySig: null };
}
function moreBtn(list, grow){
  const b = el("button", "dt-more nt-more", "Show more"); b.type = "button"; b.hidden = true;
  b.addEventListener("click", () => {
    const n = list.children.length, had = document.activeElement === b;
    grow();
    renderNotes();
    // it went with the last page: focus goes on at the first entry it showed, not back to the page's start
    if(had && b.hidden) list.children[n]?.focus?.({ preventScroll: true });
  });
  return b;
}
function onListClick(e){
  const li = e.target.closest?.(".nt-item"), x = li && li._x;
  if(!x) return;
  if(e.target.closest(".nt-symb")){ openSymbol(x.sym); return; }
  if(x.thesis){ if(e.target.closest(".nt-edit")) openThesis(x.sym); return; }
  if(e.target.closest(".nt-edit")){ const n = findEntry(getDoc(), x.sym, x.entry.id); if(n) openNoteDialog({ symbol: x.sym, entry: n, returnTo: li.querySelector(".nt-edit") }); return; }
  if(e.target.closest(".nt-del")){
    // focus goes to the row now in its place (else the one before, else the box above), not the page
    const host = li.parentNode, had = li.contains(document.activeElement), i = [...host.children].indexOf(li);
    deleteNote(x.sym, x.entry.id);
    renderNotes();
    if(had){ const next = host.children[i] || host.children[i - 1]; (next?.querySelector(".nt-del") || (scope() === "journal" ? dom.jr.q : dom.sym.ta))?.focus(); }
  }
}
function openSymbol(sym){
  if(cur() !== sym) setSymbol(sym);
  showChartView();                                     // item 46: a phone shows the chart it opened
}
function openThesis(sym){
  if(cur() !== sym) setSymbol(sym);
  setPref("notesScope", "symbol");
  renderNotes();
  th.inputs.get("text")?.focus();
}

/* ---------------- painting ---------------- */
/** Paint the tab now (while it is shown). */
export function renderNotes(){
  if(!started || !shown || !dom) return;
  clearTimeout(renderTimer); renderTimer = null;
  noteStats.paints++;
  const sc = scope();
  for(const [id, b] of dom.btns) setAttr(b, "aria-pressed", id === sc ? "true" : "false");
  setHidden(dom.sym.box, sc !== "symbol");
  setHidden(dom.jr.box, sc !== "journal");
  if(sc === "symbol") paintSymbol(); else paintJournal();
}
function nameOf(sym){
  const q = heldQuote(sym)?.q, meta = am().meta, m = meta && K(meta.symbol) === sym ? meta : null;
  return q?.longName || m?.longName || q?.shortName || m?.shortName || "";
}
function paintSymbol(){
  const d = dom.sym, doc = getDoc(), sym = cur();
  if(th.sym !== sym){                                   // another symbol: its thesis, its draft
    flushThesis();
    th.sym = sym; th.dirty.clear(); symLimit = NOTE_PAGE;
    d.ta.value = drafts[sym] || "";
  }
  setText(d.name, sym); const nm = nameOf(sym); setText(d.sub, nm); setHidden(d.sub, !nm);
  const t = thesisOf(doc, sym);
  for(const f of THESIS_FIELDS){
    const inp = th.inputs.get(f.key);
    // words being typed are never replaced, nor a space just typed at their end
    if(!th.dirty.has(f.key) && cleanText(inp.value, f.max) !== t[f.key]){ inp.value = t[f.key]; wrote(); }
  }
  setText(d.st, hasThesis(t) && t.updatedAt ? `Edited ${whenText(t.updatedAt)}` : "Saved as you type");
  paintHint();
  const all = entriesOf(doc, sym);
  paintEntries(d, d.list, d.rows, all.slice(0, symLimit).map(entry => ({ sym, entry })), false);
  paintMore(d.more, all.length - symLimit);
  const id = all.length ? null : "notes", sig = id ? id + sym : null;
  if(sig !== d.emptySig){
    d.emptySig = sig;
    if(id) mountEmptyState(d.empty, id, { vars: { sym }, compact: true, action: () => d.ta.focus() }); else clearEmptyState(d.empty);
  }
}
/** The line under the new entry's box: the price that goes with it. */
function paintHint(){
  const sym = th.sym || cur(), p = priceText(sym, quoteNow(sym));
  setText(dom.sym.hint, p ? `with the price, ${p}` : "no price for it yet");
}
function paintMore(b, left){
  setHidden(b, !(left > 0));
  if(left > 0) setText(b, `Show ${Math.min(left, NOTE_PAGE)} more`);
}
function paintJournal(){
  const d = dom.jr, doc = getDoc(), v = journalView(doc, query), q = query.trim();
  if(d.q.value !== query) d.q.value = query;
  const n = v.entries.length, plural = (k, one, many) => `${k} ${k === 1 ? one : many}`;
  setText(d.count, !v.total && !v.theses.length ? "" : q ? `${n} of ${plural(v.total, "entry", "entries")}` + (v.theses.length ? `, ${plural(v.theses.length, "thesis", "theses")}` : "")
                                          : plural(v.total, "entry", "entries"));
  setHidden(d.count, !d.count.textContent);
  setHidden(d.thH, !v.theses.length); setHidden(d.ths, !v.theses.length);
  setHidden(d.enH, !v.theses.length || !n);
  paintEntries(d, d.ths, d.thRows, v.theses.map(x => ({ sym: x.sym, thesis: x.thesis })), true);
  paintEntries(d, d.list, d.rows, v.entries.slice(0, limit), true);
  paintMore(d.more, n - limit);
  const id = n || v.theses.length ? null : q ? "journalSearch" : "journal", sig = id ? id + "|" + q : null;
  if(sig !== d.emptySig){
    const a = document.activeElement, had = !!a && d.empty.contains(a);
    d.emptySig = sig;
    if(id === "journalSearch") mountEmptyState(d.empty, id, { vars: { q: q.slice(0, 40) }, action: () => { query = ""; renderNotes(); d.q.focus(); } });
    else if(id) mountEmptyState(d.empty, id, { action: () => { setPref("notesScope", "symbol"); renderNotes(); dom.sym.ta.focus(); } });
    else { clearEmptyState(d.empty); if(had) d.q.focus(); }
  }
}
/** Rows for `items` ([{sym, entry} | {sym, thesis}]) in `host`, keyed (`rows`); `withSym`: each names
    its symbol (the Journal view). */
function paintEntries(view, host, rows, items, withSym){
  const key = x => x.thesis ? x.sym : x.sym + "|" + x.entry.id;
  const a = document.activeElement, had = !!a && host.contains(a);
  const keep = new Set(items.map(key));
  for(const [k, r] of rows) if(!keep.has(k)){ r.li.remove(); rows.delete(k); wrote(); }
  items.forEach((x, i) => {
    const k = key(x);
    let r = rows.get(k);
    if(!r){ r = makeRow(withSym, !!x.thesis); rows.set(k, r); wrote(); }
    if(host.children[i] !== r.li){ host.insertBefore(r.li, host.children[i] || null); wrote(); }
    r.li._x = x;
    if(x.thesis) paintThesisRow(r, x); else paintEntryRow(r, x);
  });
  setHidden(host, !items.length);
  // a focused row that went (deleted in another window): focus stays in the tab
  if(had && !host.contains(document.activeElement)) (items.length ? host.children[0] : dom.scroll).focus?.({ preventScroll: true });
}
function makeRow(withSym, thesis){
  const li = el("li", "nt-item" + (thesis ? " nt-th" : "")); li.tabIndex = -1;
  const head = el("div", "nt-hd");
  const sym = withSym ? el("button", "nt-symb") : null;
  if(sym){ sym.type = "button"; head.append(sym); }
  const when = el(thesis ? "span" : "time", "nt-when num"), at = el("span", "nt-at num"), ed = el("span", "nt-ed", "edited");
  head.append(when, at, ed);
  const pin = el("div", "nt-pin"), pinT = el("span"), ic = el("span", "nt-pinic"); ic.innerHTML = PIN_ICON;
  pin.append(ic, pinT);
  const text = el("div", "nt-text");
  const acts = el("div", "nt-acts"), e = el("button", "pfo-ib nt-edit", "✎"), x = el("button", "pfo-ib nt-del", "✕");
  e.type = x.type = "button";
  acts.append(e); if(!thesis) acts.append(x);
  const main = el("div", "nt-main"); main.append(head, pin, text);
  li.append(main, acts);
  return { li, sym, when, at, ed, pin, pinT, text, edit: e, del: x, shown: {} };
}
function paintSym(r, sym){
  if(!r.sym) return;
  setText(r.sym, sym);
  const on = sym === cur();
  if(r.shown.on === on) return;
  r.shown.on = on;
  if(on) r.sym.setAttribute("aria-current", "true"); else r.sym.removeAttribute("aria-current");
  r.sym.setAttribute("aria-label", on ? `${sym}, the chart's symbol` : `Open the ${sym} chart`);
  setTip(r.sym, on ? `${sym} is on the chart` : `Open ${sym}`);
  wrote();
}
function paintEntryRow(r, { sym, entry: n }){
  paintSym(r, sym);
  const when = whenText(n.ts), price = priceText(sym, n), pin = n.pin ? pinWords(sym, n.pin.t) : "";
  setText(r.when, when);
  if(n.ts > 0) setAttr(r.when, "datetime", new Date(n.ts * 1000).toISOString());
  setText(r.at, price ? `at ${price}` : ""); setHidden(r.at, !price);
  setHidden(r.ed, !n.edited);
  if(n.edited && r.shown.ed !== n.edited){ r.shown.ed = n.edited; setTip(r.ed, `Edited ${whenText(n.edited)}`); }
  setHidden(r.pin, !pin); setText(r.pinT, pin ? `Pinned to ${pin}` : "");
  setText(r.text, n.text);
  const words = `the note on ${sym} of ${when}`;
  if(r.shown.words !== words){
    r.shown.words = words;
    setAttr(r.edit, "aria-label", `Edit ${words}`); setTip(r.edit, "Edit");
    setAttr(r.del, "aria-label", `Delete ${words}`); setTip(r.del, "Delete");
  }
}
function paintThesisRow(r, { sym, thesis: t }){
  paintSym(r, sym);
  setText(r.when, t.updatedAt ? `Edited ${whenText(t.updatedAt)}` : "Thesis");
  setHidden(r.at, true); setHidden(r.ed, true); setHidden(r.pin, true);
  setText(r.text, thesisText(t));
  if(r.shown.words !== sym){ r.shown.words = sym; setAttr(r.edit, "aria-label", `Edit the thesis of ${sym}`); setTip(r.edit, "Edit the thesis"); }
}

/* ---------------- the dialog ---------------- */
let wrap = null, dlg = null, body = null, titleEl = null, opener = null, priceTimer = null, dlgKey = null, dlgText = null;
const unsent = new Map();                              // what was typed in a dialog closed without saving (Escape, a press beside it)
export const isNoteDialogOpen = () => !!wrap && !wrap.hidden;
function buildDialog(){
  if(wrap && wrap.isConnected) return;
  wrap = el("div", "pfo-wrap"); wrap.id = "ntWrap"; wrap.hidden = true;
  dlg = el("div", "pfo-dlg nt-dlg"); dlg.id = "ntDlg";
  dlg.setAttribute("role", "dialog"); dlg.setAttribute("aria-modal", "true"); dlg.setAttribute("aria-labelledby", "ntTitle");
  const head = el("div", "dlg-head");
  titleEl = el("h2", null, ""); titleEl.id = "ntTitle";
  const x = el("button", "dlg-x", "✕"); x.type = "button"; x.setAttribute("aria-label", "Close"); setTip(x, "Close (Esc)");
  x.addEventListener("click", () => closeNoteDialog());
  head.append(titleEl, x);
  body = el("div", "dlg-body pfo-body");
  dlg.append(head, body); wrap.append(dlg);
  document.body.append(wrap);
  wrap.addEventListener("mousedown", e => { if(e.target === wrap){ e.preventDefault(); closeNoteDialog(); } });
  dlg.addEventListener("keydown", e => {
    if(e.key === "Escape"){ e.preventDefault(); e.stopPropagation(); closeNoteDialog(); return; }
    trapTab(e, dlg);
  });
}
/** Close it; unless `drop`, what was typed comes back when the same note is opened again. */
export function closeNoteDialog({ drop = false } = {}){
  if(!wrap || wrap.hidden) return;
  if(dlgKey){
    const t = dlgText ? dlgText.value : "";
    if(drop || !t.trim() || t === dlgText._was) unsent.delete(dlgKey); else unsent.set(dlgKey, t);
  }
  dlgKey = dlgText = null;
  wrap.hidden = true;
  modalClosed(wrap);
  body.textContent = "";
  clearInterval(priceTimer); priceTimer = null;
  const back = opener && document.contains?.(opener) && opener !== document.body && opener.offsetParent !== null ? opener : activeColumn();
  opener = null;
  back?.focus?.({ preventScroll: true });
}
function field(host, { id, label, input, hint = "" }){
  const row = el("div", "pfo-field"); row.dataset.f = id;
  const lab = el("label", "pfo-lab", label); lab.htmlFor = input.id = `nt-${id}-${++uid}`;
  const h = el("p", "pfo-hint", hint), err = el("p", "pfo-err");
  h.id = input.id + "-hint"; err.id = input.id + "-err"; err.hidden = true; h.hidden = !hint;
  row.append(lab, input, h, err);
  host.append(row);
  const describe = () => { const ids = [err.hidden ? null : err.id, h.hidden ? null : h.id].filter(Boolean).join(" ");
    if(ids) input.setAttribute("aria-describedby", ids); else input.removeAttribute("aria-describedby"); };
  describe();
  return { row, input,
    hint(t){ h.textContent = t; h.hidden = !t; describe(); },
    error(t){ err.textContent = t || ""; err.hidden = !t; if(t) input.setAttribute("aria-invalid", "true"); else input.removeAttribute("aria-invalid"); describe(); } };
}
/** Open the note dialog for `symbol`: a new note (`pin` {t}: pinned to that bar), or `entry` to edit.
    `returnTo`: the element focus goes back to (default: the one that has it now; the chart when that is
    gone, as a menu's entry is). */
export function openNoteDialog({ symbol = null, entry = null, pin = null, returnTo = null } = {}){
  if(!started) return;
  const sym = K(symbol || cur());
  if(!sym) return;
  buildDialog();
  if(!wrap.hidden) closeNoteDialog();
  opener = returnTo || document.activeElement;
  const edit = !!entry, orig = edit ? JSON.parse(JSON.stringify(entry)) : null;
  const pin0 = edit ? (orig.pin ? { t: orig.pin.t } : null) : pin && fin(pin.t) ? { t: Math.floor(pin.t) } : null;
  // a note pinned on the chart is short; an entry that is longer already may stay so
  const max = !edit && pin0 ? PIN_MAX : NOTE_MAX;
  titleEl.textContent = `${edit ? "Edit note" : pin0 ? "Pin a note" : "Add a note"} · ${sym}`;
  body.textContent = "";
  const form = el("form", "pfo-form nt-form"); form.noValidate = true;
  const ta = el("textarea", "pfo-in nt-ta"); ta.rows = 4; ta.maxLength = max;
  dlgKey = edit ? "e|" + sym + "|" + orig.id : pin0 ? "p|" + sym : "n|" + sym;
  ta._was = edit ? orig.text : "";
  ta.value = unsent.get(dlgKey) ?? ta._was;
  dlgText = ta;
  const fText = field(form, { id: "text", label: "Note", input: ta });
  const today = () => { const n = new Date(Date.now()); return dateStr(n.getTime() / 1000 - n.getTimezoneOffset() * 60 + 86400); };   // (an exchange may be a day ahead)
  const day = el("input", "pfo-in"); day.type = "date"; day.min = "1900-01-01"; day.max = today();
  day.value = pin0 ? dateStr(pin0.t) : "";
  const fPin = field(form, { id: "pin", label: "Pin to the bar of (optional)", input: day });
  // a date half typed or cleared in part ("mm/03/2026") reads as "" like an empty box: it is no date, not "unpinned"
  const dayPin = () => day.validity?.badInput ? { error: "Choose a date" } : pinFrom(day.value, pin0, today());
  const pinHint = () => {
    const r = dayPin(), t = r.pin?.t, wall = r.pin ? pinClock(sym, t).wall : null;
    // (a 24-hour market's bar may fall on another date of the display time zone than its own day in the box)
    const own = r.pin && dateStr(wall) !== dateStr(t) ? ` (${fmtDay(t)} on the exchange)` : "";
    fPin.hint(r.error ? "" : !r.pin ? "Empty: not on the chart" : `A speech bubble over the bar of ${pinWords(sym, t)}${own}`);
    if(!r.error) fPin.error("");
  };
  const info = el("p", "pfo-sum");
  const paintInfo = () => {
    const p = edit ? "" : priceText(sym, quoteNow(sym));
    setText(info, edit ? `Written ${whenText(orig.ts)}${fin(orig.price) ? ` at ${priceText(sym, orig)}` : ""}; its date and price stay.`
      : p ? `Saved with the price now, ${p}.` : "There is no price for it yet.");
  };
  const acts = el("div", "pfo-acts");
  const save = el("button", "btn primary", edit ? "Save changes" : pin0 ? "Pin note" : "Add note"); save.type = "submit";
  const cancel = el("button", "btn", "Cancel"); cancel.type = "button"; cancel.addEventListener("click", () => closeNoteDialog({ drop: true }));
  acts.append(save, cancel);
  form.append(info, acts);
  body.append(form);
  pinHint(); paintInfo();
  day.addEventListener("input", () => { fPin.error(""); pinHint(); });
  day.addEventListener("keyup", pinHint);                 // (a part typed into an empty box is no input event)
  ta.addEventListener("input", () => fText.error(""));
  const submit = () => {
    const text = cleanText(ta.value, max), r = dayPin();
    fText.error(text.trim() ? "" : "Write something first");
    fPin.error(r.error || "");
    if(!text.trim()){ ta.focus(); return; }
    if(r.error){ day.focus(); return; }
    let done = "";
    if(edit){
      const d = getDoc(); if(!d) return;
      // deleted in another window meanwhile: saving keeps it
      if(!findEntry(d, sym, orig.id)) putEntry(d, sym, orig);
      editEntry(d, sym, orig.id, { text, pin: r.pin, now: nowS(), max });
      saved();
      done = "Note saved";
    } else {
      addNote(sym, text, { pin: r.pin, max });
      done = r.pin ? `Note pinned to ${sym}'s bar of ${pinWords(sym, r.pin.t)}` : `Note added to ${sym}'s journal`;
    }
    closeNoteDialog({ drop: true });
    toast(done);
  };
  form.addEventListener("submit", e => { e.preventDefault(); submit(); });
  ta.addEventListener("keydown", e => { if(e.key === "Enter" && (e.ctrlKey || e.metaKey)){ e.preventDefault(); submit(); } });
  wrap.hidden = false;
  modalOpened(wrap);
  clearInterval(priceTimer);
  priceTimer = edit ? null : setInterval(() => { if(isNoteDialogOpen()) paintInfo(); }, 2000);
  ta.focus();
  if(ta.setSelectionRange) ta.setSelectionRange(ta.value.length, ta.value.length);
}

/* ---------------- wiring ---------------- */
const ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M6 3h9l4 4v14H6z"/><path d="M14.5 3v4.5H19"/><path d="M9 12h7M9 16h7" stroke-linecap="round"/></svg>';
/** The watchlist row of `sym` (its menu's entry has gone with the menu when the dialog closes). */
const rowOf = sym => [...($("#watchRows")?.querySelectorAll(".wrow") || [])].find(r => r.dataset.sym === sym) || null;
/** Register the Notes tab, the Text note tool, the menu entries and the rows' icons (main.js boot, after
    the Calendar, before initSidebar). */
export function initNotes(){
  if(started) return;
  started = true;
  drafts = cleanDrafts(store.get(DRAFTS, {}));
  registerSidebarTab({ id: "notes", label: "Notes", icon: ICON, order: 80, mount,
    onShow(){ shown = true; renderNotes(); },
    onHide(){ flushAll(); shown = false; } });
  setRowNotes(sym => noteWords(getDoc(), sym));
  registerRowAction({ id: "note", order: 35, label: "Add note…", run: sym => openNoteDialog({ symbol: sym, returnTo: rowOf(sym) }) });
  setToolHandler("note", ({ time, symbol }) => openNoteDialog({ symbol, pin: { t: time } }));
  // item 37 part 2: a mouse on a bubble: the drawing engine takes the press (a click opens the note, a drag moves it)
  setNoteHooks({
    at: (inst, x, y) => { if(!my(inst).sentKey) return null; const ids = inst.view.notesAt(x, y, 2); return ids && ids.length ? ids[0] : null; },
    preview: previewPin,
    drop: (inst, id, t) => { if(!moveNotePin(my(inst).sentSym || inst.model.symbol, id, t)) previewPin(inst, id, null); },
    click: (inst, id) => showEntry(my(inst).sentSym, id),
  });
  registerChartMenuItem({ id: "note", order: 20, label: () => "Pin a note here…",
    disabled: ctx => toLocalEpoch(timeAt(ctx)) == null ? "Right-click on a bar" : "",
    run: ctx => { const t = toLocalEpoch(timeAt(ctx)); if(t != null) openNoteDialog({ symbol: ctx.symbol, pin: { t } }); } });
  onRowFigures(sym => { if(shown && dom && scope() === "symbol" && K(sym) === th.sym) paintHint(); }, "notes");
  // what is being typed is saved before the page goes (in the capture phase: before sync.js sends what is unsent)
  if(typeof window !== "undefined" && typeof window.addEventListener === "function"){
    window.addEventListener("pagehide", flushAll, true);
    window.addEventListener("storage", e => { if(e.key === "cd." + DRAFTS) draftsRemote(); });
  }
  if(typeof document !== "undefined" && typeof document.addEventListener === "function")
    document.addEventListener("visibilitychange", () => { if(document.hidden) flushAll(); }, true);
  syncChart();
}
/** What the notes look like now (tests, the checker). */
export function notesInfo(){
  return { started, shown, mounted: !!dom, scope: scope(), sym: cur(), thesisSym: th.sym, dirty: [...th.dirty], drafts: { ...drafts },
           query, dialog: isNoteDialogOpen(), sentKey: activeChart() ? my(activeChart()).sentKey : "", stats: { ...noteStats } };
}
/** Tests: forget everything (a fresh page). */
export function resetNotesForTests(){
  clearTimeout(renderTimer); renderTimer = null; clearTimeout(th.timer); th.timer = null; clearTimeout(draftTimer); draftTimer = null;
  clearInterval(priceTimer); priceTimer = null;
  if(wrap && !wrap.hidden){ wrap.hidden = true; modalClosed(wrap); }
  wrap = dlg = body = titleEl = opener = dlgText = null; dlgKey = null; unsent.clear(); draftDirty.clear(); asking.clear();
  started = false; shown = false; dom = null; drafts = {}; query = ""; limit = symLimit = NOTE_PAGE; forEachChart(inst => { const L = my(inst); L.sentKey = L.sentSym = ""; });
  th.sym = ""; th.inputs.clear(); th.dirty.clear();
  setRowNotes(null); setToolHandler("note", null); setNoteHooks(null);
  for(const k of Object.keys(noteStats)) noteStats[k] = 0;
}
