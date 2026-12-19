/* ---------------- item 22: the market strip ----------------
   A slim row under the top bar (#mktStrip, above item 12's key-stats strip; both sit in #strips,
   the grid's "strip" row) with one chip per market symbol: its short name, last price and day
   change (sign and colour), from markets-model.js. A click (or Enter) opens that symbol's chart; on
   a phone the chart view is shown. The chip of the chart's own symbol is marked (aria-current).
   Keyboard: the chips are one Tab stop (a toolbar): Left / Right, Home / End move along them.
   The list (settings.stripSymbols, the plan's ten by default) and whether the strip shows
   (settings.stripOn) are prefs (item 47's registry: Settings > Market strip, with a list editor;
   the pencil at the strip's end opens it); both follow other tabs live (toolbar.js applyPrefs).
   Data: no request of its own. The symbols are registered with the watchlist's poll
   (watchlist.js addQuoteSymbols), so their quotes come in its one /api/quote call, each at its
   own market cadence (item 49), and are read from the shared quote store. A symbol that is also
   a watchlist member shows its row's own figures (watchlist.js watchRowOf; told by onRowFigures
   at the moment the row changes), so the strip and the watchlist never disagree; the chart
   symbol outside the list shows the header's (quote.js headerFigures). Without a crumb the poll's
   spark call prices them (watchExtraRow). Hidden, nothing is registered, so nothing is polled.
   Hot path: chips are keyed by symbol and built only when the list changes; every text, class,
   attribute and tooltip is written only when it differs, so an unchanged poll writes nothing. */
import { $ } from "./dom.js";
import { state } from "./state.js";
import { setTip } from "./tooltip.js";
import { setSymbol } from "./loader.js";
import { showChartView } from "./layout.js";
import { setPref } from "./toolbar.js";
import { registerSettingsSection, registerSetting, openSettings } from "./settings.js";
import { heldQuote, onQuotes } from "./quote-store.js";
import { headerFigures } from "./quote.js";
import { resizeAllNow } from "./drawings.js";   // item 39: every chart and its overlay
import { addQuoteSymbols, quoteSymbolsChanged, onRowFigures, watchRowOf, watchExtraRow, isWatchMember, watchNoData } from "./watchlist.js";
import { normPrefs, PREF_DEFAULTS } from "./prefs.js";
import { STRIP_DEFAULT, STRIP_MAX, pickFigures, chartRow, chipModel, editStrip, shortName, sameList } from "./markets-model.js";

const K = s => String(s ?? "").trim().toUpperCase();
const pref = k => normPrefs(state.prefs)[k];
const stripOn = () => !!pref("stripOn");
const stripSyms = () => pref("stripSymbols");
/** Measurement hook (tests, the checker): chips built / removed, chip paints, DOM writes. */
export const stripStats = { built: 0, removed: 0, paints: 0, writes: 0 };

/* ---------------- figures ---------------- */
/** `sym`'s figures as the strip shows them (markets-model.js pickFigures): a member's row, the
    header's for the chart symbol outside the list, else the newest quote / spark close. */
export function stripFigures(sym){
  const k = K(sym);
  const row = isWatchMember(k) ? watchRowOf(k) : null;
  const meta = state.meta && K(state.meta.symbol) === k && K(state.symbol) === k ? state.meta : null;
  const chart = !row && meta ? chartRow(headerFigures(), meta.shortName) : null;
  const held = heldQuote(k);
  return pickFigures({ row, chart, quotes: held ? [held.q] : [], spark: watchExtraRow(k) });
}

/* ---------------- the DOM ---------------- */
let dom = null, started = false, builtList = null, currentSym = null;
const chips = new Map();               // SYM -> {el, n, p, c, shown}
const set = (el, k, v) => { if(el[k] !== v){ el[k] = v; stripStats.writes++; } };
const setAttr = (el, k, v) => { if(el.getAttribute(k) !== v){ el.setAttribute(k, v); stripStats.writes++; } };
const delAttr = (el, k) => { if(el.getAttribute(k) != null){ el.removeAttribute(k); stripStats.writes++; } };
function makeChip(sym){
  const el = document.createElement("button");
  el.type = "button"; el.className = "ms-chip"; el.dataset.sym = sym; el.tabIndex = -1;
  const n = document.createElement("span"); n.className = "ms-n"; n.setAttribute("aria-hidden", "true");
  const v = document.createElement("span"); v.className = "ms-v"; v.setAttribute("aria-hidden", "true");
  const p = document.createElement("span"); p.className = "ms-p num";
  const c = document.createElement("span"); c.className = "ms-c num";
  v.append(p, c); el.append(n, v);
  stripStats.built++;
  return { el, n, p, c };
}
/** Keyed chips in list order (built or removed only when the list changes). */
function syncChips(){
  if(!dom) return;
  const list = stripSyms();
  if(builtList && sameList(list, builtList)) return;
  builtList = list.slice();
  for(const [sym, r] of chips) if(!list.includes(sym)){ r.el.remove(); chips.delete(sym); stripStats.removed++; }
  let cursor = dom.chips.firstElementChild;
  for(const sym of list){
    let r = chips.get(sym);
    if(!r){ r = makeChip(sym); chips.set(sym, r); }
    if(r.el === cursor) cursor = cursor.nextElementSibling;
    else dom.chips.insertBefore(r.el, cursor);
  }
  for(const sym of list) paintChip(sym);
  paintStops();
}
/** Paint one chip from its figures (written only where it differs). */
function paintChip(sym){
  const r = chips.get(sym); if(!r) return;
  stripStats.paints++;
  const fig = stripFigures(sym), cur = sym === K(state.symbol);
  const m = chipModel(sym, fig, { quote: heldQuote(sym)?.q || null, current: cur, noData: !fig && watchNoData(sym) });
  set(r.n, "textContent", m.label);
  set(r.p, "textContent", m.price);
  set(r.c, "textContent", m.chg);
  const cls = "ms-c num" + (m.cls ? " " + m.cls : "");
  set(r.c, "className", cls);
  setAttr(r.el, "aria-label", m.aria);
  if(m.current) setAttr(r.el, "aria-current", "true"); else delAttr(r.el, "aria-current");
  setTip(r.el, m.tip);
}
/** The chips are one Tab stop: the chart symbol's chip, else the first (roving tabindex). */
function paintStops(){
  if(!dom) return;
  const cs = K(state.symbol), stop = chips.get(cs)?.el || dom.chips.firstElementChild;
  for(const r of chips.values()){ const t = r.el === stop ? 0 : -1; if(r.el.tabIndex !== t) r.el.tabIndex = t; }
}
/** The chart symbol changed: its chip and the previous one are marked again. */
function followChartSymbol(){
  const cs = K(state.symbol);
  if(cs === currentSym) return;
  const was = currentSym; currentSym = cs;
  if(was && chips.has(was)) paintChip(was);
  if(chips.has(cs)) paintChip(cs);
  paintStops();
}
/** Show or hide the strip (settings.stripOn); a change resizes the charts now (the chart column's height changed). */
function paintShown(){
  if(!dom) return;
  const on = stripOn();
  if(dom.root.hidden === !on) return;
  dom.root.hidden = !on;
  if(typeof requestAnimationFrame === "function") requestAnimationFrame(() => {
    try{ resizeAllNow(); }catch(e){ /* no chart yet */ }
  });
}
/** Repaint the whole strip from what is held (tests, a theme or number-format change). */
export function renderStrip(){
  if(!dom) return;
  paintShown();
  syncChips();
  for(const sym of chips.keys()) paintChip(sym);
  followChartSymbol();
}

function onChipsKey(e){
  const list = [...dom.chips.children], i = list.indexOf(e.target);
  if(i < 0) return;
  const j = e.key === "ArrowRight" ? Math.min(list.length - 1, i + 1) : e.key === "ArrowLeft" ? Math.max(0, i - 1)
          : e.key === "Home" ? 0 : e.key === "End" ? list.length - 1 : null;
  if(j == null) return;
  e.preventDefault();
  for(const x of list) x.tabIndex = x === list[j] ? 0 : -1;
  list[j].focus();
  try{ list[j].scrollIntoView?.({ block: "nearest", inline: "nearest" }); }catch{}
}
function mount(){
  const root = $("#mktStrip"), host = $("#msChips");
  if(!root || !host) return false;
  dom = { root, chips: host };
  host.addEventListener("click", e => {
    const b = e.target.closest?.(".ms-chip"); if(!b) return;
    const sym = b.dataset.sym;
    if(K(state.symbol) !== sym) setSymbol(sym, { t0: e.timeStamp });
    showChartView();                                  // item 46: a phone shows the chart it opened
  });
  host.addEventListener("keydown", onChipsKey);
  // a mouse wheel scrolls the row sideways (its scrollbar is hidden; a trackpad and a finger swipe it)
  host.addEventListener("wheel", e => {
    if(!e.deltaY || Math.abs(e.deltaX) > Math.abs(e.deltaY) || host.scrollWidth <= host.clientWidth) return;
    host.scrollLeft += e.deltaY; e.preventDefault();
  }, { passive: false });
  $("#msEdit")?.addEventListener("click", () => openSettings("strip"));
  return true;
}

/* ---------------- Settings > Market strip ---------------- */
let editor = null;
function buildEditor(host){
  const box = document.createElement("div"); box.className = "ms-edit";
  const list = document.createElement("ol"); list.className = "ms-elist"; list.setAttribute("aria-label", "Market strip symbols, in order");
  const add = document.createElement("div"); add.className = "ms-eadd";
  const inp = document.createElement("input");
  inp.type = "text"; inp.className = "set-text"; inp.spellcheck = false; inp.autocomplete = "off";
  inp.placeholder = "e.g. ^N225, SI=F"; inp.setAttribute("aria-label", "Symbol to add to the strip");
  const btn = document.createElement("button"); btn.type = "button"; btn.className = "btn"; btn.textContent = "Add";
  const err = document.createElement("small"); err.className = "set-err"; err.setAttribute("role", "alert");
  add.append(inp, btn);
  box.append(list, add, err);
  host.append(box);
  const commit = v => setPref("stripSymbols", v);
  const doAdd = () => {
    const r = editStrip(stripSyms(), { add: inp.value });
    err.textContent = r.error;
    if(r.error) return;
    commit(r.list); inp.value = "";
    paintEditor(editor);
  };
  btn.addEventListener("click", doAdd);
  inp.addEventListener("keydown", e => { if(e.key === "Enter"){ e.preventDefault(); doAdd(); } });
  list.addEventListener("click", e => {
    const b = e.target.closest?.(".ms-ebtn"); if(!b || b.disabled) return;
    const sym = b.closest(".ms-eitem")?.dataset.sym; if(!sym) return;
    const act = b.dataset.act, before = stripSyms();
    const r = act === "remove" ? editStrip(before, { remove: sym }) : editStrip(before, { move: sym, by: act === "up" ? -1 : 1 });
    if(sameList(r.list, before)) return;
    commit(r.list); err.textContent = "";
    paintEditor(editor);
    // focus stays with the symbol moved (same button), or after a removal on the next one's ✕ (else the input)
    if(act === "remove"){
      const i = before.indexOf(sym), next = r.list[Math.min(i, r.list.length - 1)];
      const to = next ? editor.items.get(next)?.querySelector('[data-act="remove"]') : null;
      (to || inp).focus?.();
    } else {
      const again = editor.items.get(sym)?.querySelector(`[data-act="${act}"]`);
      (again && !again.disabled ? again : editor.items.get(sym)?.querySelector('[data-act="remove"]'))?.focus?.();
    }
  });
  editor = { box, list, inp, btn, err, items: new Map() };
  paintEditor(editor);
  return editor;
}
function editorItem(sym){
  const li = document.createElement("li"); li.className = "ms-eitem"; li.dataset.sym = sym;
  const s = document.createElement("span"); s.className = "ms-esym num"; s.textContent = sym;
  const n = document.createElement("span"); n.className = "ms-ename"; n.textContent = shortName(sym) !== sym ? shortName(sym) : "";
  const acts = document.createElement("span"); acts.className = "ms-eacts";
  for(const [act, text, label] of [["up", "↑", `Move ${sym} left (earlier in the strip)`], ["down", "↓", `Move ${sym} right (later in the strip)`],
                                   ["remove", "✕", `Remove ${sym} from the strip`]]){
    const b = document.createElement("button"); b.type = "button"; b.className = "ms-ebtn"; b.dataset.act = act;
    b.textContent = text; b.setAttribute("aria-label", label); setTip(b, label);
    acts.append(b);
  }
  li.append(s, n, acts);
  return li;
}
function paintEditor(ed, enabled = true){
  if(!ed) return;
  const list = stripSyms();
  for(const [sym, li] of ed.items) if(!list.includes(sym)){ li.remove(); ed.items.delete(sym); }
  let cursor = ed.list.firstElementChild;
  list.forEach((sym, i) => {
    let li = ed.items.get(sym);
    if(!li){ li = editorItem(sym); ed.items.set(sym, li); }
    if(li === cursor) cursor = cursor.nextElementSibling; else ed.list.insertBefore(li, cursor);
    const up = li.querySelector('[data-act="up"]'), down = li.querySelector('[data-act="down"]');
    if(up.disabled !== (i === 0)) up.disabled = i === 0;
    if(down.disabled !== (i === list.length - 1)) down.disabled = i === list.length - 1;
  });
  const full = list.length >= STRIP_MAX;
  if(ed.inp.disabled !== (!enabled || full)) ed.inp.disabled = !enabled || full;
  if(ed.btn.disabled !== (!enabled || full)) ed.btn.disabled = !enabled || full;
  ed.inp.placeholder = full ? `At most ${STRIP_MAX} symbols` : "e.g. ^N225, SI=F";
  if(!list.length && !ed.box.querySelector(".ms-enone")){
    const p = document.createElement("p"); p.className = "set-note ms-enone"; p.textContent = "No symbols: the strip is empty. Add some, or Restore defaults.";
    ed.box.insertBefore(p, ed.list);
  } else if(list.length) ed.box.querySelector(".ms-enone")?.remove();
}
function registerSettings(){
  registerSettingsSection({ id: "strip", label: "Market strip", order: 50,
    intro: "A row of market symbols under the top bar: last price and today's change; a click opens one on the chart. Their quotes ride the watchlist's own poll." });
  registerSetting({ section: "strip", id: "stripOn", order: 10, label: "Show the market strip", kind: "toggle",
    hint: "Off: the row is hidden and its symbols are not polled",
    get: () => stripOn(), set: v => setPref("stripOn", !!v), defaultValue: PREF_DEFAULTS.stripOn });
  registerSetting({ section: "strip", id: "stripSymbols", order: 20, label: "Symbols", kind: "custom",
    hint: `In the order the strip shows them, at most ${STRIP_MAX}: indices (^GSPC), futures (GC=F), currencies (EURUSD=X), crypto (BTC-USD), stocks`,
    render: host => buildEditor(host), sync: (ed, en) => paintEditor(ed, en !== false),
    get: () => stripSyms(), set: v => setPref("stripSymbols", v), defaultValue: () => [...STRIP_DEFAULT] });
}

/* ---------------- wiring ---------------- */
/** Item 47's settings keys changed (here, in Settings, in another tab: toolbar.js applyPrefs). */
export function stripPrefsChanged(changed){
  if(!started || !changed) return;
  if(!changed.includes("stripOn") && !changed.includes("stripSymbols")) return;
  renderStrip();
  if(editor) paintEditor(editor);
  quoteSymbolsChanged();                           // the symbols just shown are asked now when due
}
/** Mount the strip, register its symbols with the watchlist's poll and its Settings section
    (main.js boot, before the first watchlist refresh, so that call carries them). */
export function initMarketStrip(){
  if(started) return;
  started = true;
  mount();
  addQuoteSymbols("strip", () => stripOn() ? stripSyms() : []);
  quoteSymbolsChanged({ ask: false });             // nothing asked here at boot: the boot refresh asks every symbol
  onRowFigures(sym => {
    if(chips.has(sym)) paintChip(sym);
    if(sym === K(state.symbol)) followChartSymbol();
  }, "strip");
  onQuotes(keys => { for(const k of keys) if(chips.has(k)) paintChip(k); }, "strip");
  registerSettings();
  renderStrip();
}
/** What the strip shows now (tests, the checker). */
export function stripInfo(){
  return { on: stripOn(), symbols: stripSyms(), chips: [...chips.keys()],
           shown: [...chips.values()].map(r => ({ sym: r.el.dataset.sym, label: r.n.textContent, price: r.p.textContent, chg: r.c.textContent,
                                                  cls: r.c.className, current: r.el.getAttribute("aria-current") === "true" })) };
}
/** Tests: forget everything (a fresh page). */
export function resetStripForTests(){
  chips.clear(); dom = null; started = false; builtList = null; currentSym = null; editor = null;
  for(const k of Object.keys(stripStats)) stripStats[k] = 0;
  addQuoteSymbols("strip", null);
}
