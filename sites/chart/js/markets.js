/* ---------------- item 22: the Markets tab ----------------
   One sidebar tab (sidebar.js registerSidebarTab, order 45, after News) built from
   js/markets-model.js:
   - the sector heat row: the 11 Select Sector SPDR ETFs as tiles tinted by today's change (three
     levels each way from item 42's up/down tokens; the signed percent is always written, so colour
     is never the only signal: item 46); a tile opens that ETF's chart;
   - the movers lists, one at a time (Gainers / Losers / Active / Trending; the pref `moversList`,
     saved): Yahoo's predefined screeners day_gainers, day_losers, most_actives (/api/screener) and
     the trending symbols (/api/trending); each row with its symbol and name (a button that opens
     the chart), price, day change and a + that adds it to the watchlist (watchlist.js addToWatch,
     the search's own path: saved through item 10's document); a symbol already listed shows ✓.
   Data: the list shown is asked when the tab is shown and then every MOVERS_MAX_AGE (60 s; Slow
   3 min; Manual: only on opening, a switch, a catch-up) ONLY while the tab is seen (selected, the
   sidebar open, the page visible): one timer of the tab's own, dropped on onHide and when the page
   is hidden; no interval. A failure (5xx, 408, 429, no answer, a copy served stale) is asked again
   after MOVERS_RETRY_MS, never sooner; a refusal is "no data" until the next refresh; a list held
   stays on screen whatever a refetch answers. Requests run on the channels "movers" and
   "trending" (not feed streams: the pill never moves).
   Prices: the sector ETFs and the trending symbols (Yahoo's trending answer has symbols only) are
   registered with the watchlist's poll while the tab is seen (watchlist.js addQuoteSymbols), so
   their quotes ride its one /api/quote call at each market's own cadence, and without a crumb its
   spark call. A screener row shows the newest of its own quote (the screener's copy) and the one
   held in the quote store; a watchlist member shows its row's figures, the chart symbol the
   header's (markets-model.js pickFigures), so one symbol never shows two prices on screen.
   Every network string is written with textContent. Hot path: rows and tiles are built only when
   their count changes and every text, class and attribute is written only when it differs. */
import { state } from "./state.js";
import { fetchScreener, fetchTrending, isAbortError } from "./api.js";
import { isFeedFailure } from "./staleness.js";
import { registerSidebarTab } from "./sidebar.js";
import { setPref } from "./toolbar.js";
import { setTip } from "./tooltip.js";
import { toast } from "./dom.js";
import { heldQuote, onQuotes } from "./quote-store.js";
import { headerFigures } from "./quote.js";
import { normPrefs } from "./prefs.js";
import { mountEmptyState, clearEmptyState } from "./empty-state.js";
import { setSymbol } from "./loader.js";
import { showChartView } from "./layout.js";
import { addQuoteSymbols, quoteSymbolsChanged, onRowFigures, watchRowOf, watchExtraRow, isWatchMember, addToWatch } from "./watchlist.js";
import { updatedText, copyTime } from "./news-model.js";
import { SECTORS, SECTOR_SYMS, MOVERS_LISTS, MOVERS_COUNT, TRENDING_COUNT, MOVERS_MAX_AGE, MOVERS_RETRY_MS, normMoversList,
         moversPeriod, parseScreener, parseTrending, pickFigures, chartRow, moverRows, sectorTile } from "./markets-model.js";

const K = s => String(s ?? "").trim().toUpperCase();
const pageHidden = () => typeof document !== "undefined" && !!document.hidden;
const pref = k => normPrefs(state.prefs)[k];
const listId = () => normMoversList(pref("moversList"));
const period = () => moversPeriod(pref("polling"));
const TICK_MS = 60 * 1000;                 // the "Updated 3m ago" words
/** Measurement hook (tests, the checker): requests, paints, row rebuilds, timer wakes. */
export const marketsStats = { asks: 0, renders: 0, rebuilds: 0, wakes: 0 };

/* ---------------- data ---------------- */
// list id -> {items: [{sym, q}] | null, at (ms: its copy's time), status "ok" | "nodata" | "failed" | null, inflight, tried}
const entries = new Map();
let started = false, shown = false, tab = null;
const retryNext = e => e.status === "failed";
function isDue(e, maxAge, now){
  if(!e) return true;
  if(e.inflight || now - e.tried < MOVERS_RETRY_MS) return false;
  if(retryNext(e)) return true;
  if(maxAge == null) return !e.items && e.status == null;
  return now - Math.max(e.at || 0, e.status === "nodata" ? e.tried : 0) >= maxAge;
}
function ask(id, now = Date.now()){
  const e = entries.get(id) || { items: null, at: 0, status: null, inflight: false, tried: -Infinity };
  entries.set(id, e);
  e.inflight = true; e.tried = now;
  marketsStats.asks++;
  const trending = id === "trending";
  const req = trending ? fetchTrending(TRENDING_COUNT, { channel: "trending" }) : fetchScreener(id, MOVERS_COUNT, { channel: "movers" });
  return req.then(a => {
    const items = (trending ? parseTrending : parseScreener)(a?.data);
    const stale = a?.cache === "stale", at = copyTime(a, Date.now());
    if(!items){ e.status = "nodata"; return; }
    // a copy the server served stale (Yahoo did not answer) is a failure, asked again after a minute;
    // it is shown only when nothing newer is held; an empty answer never replaces a list held
    if(!e.items || (items.length && at >= e.at)){ e.items = items; e.at = at; }
    e.status = stale ? "failed" : items.length ? "ok" : "nodata";
    if(trending) quoteSymbolsChanged();          // the new trending symbols' quotes, in the watchlist's call
  }).catch(err => {
    if(isAbortError(err)){ e.tried = -Infinity; return; }   // superseded (another list): not a try
    e.status = isFeedFailure(err) ? "failed" : "nodata";
  }).finally(() => {
    e.inflight = false;
    scheduleRender("auto");
  });
}
/** Ask the list shown when it is due. how "user" (the tab opened, a switch, a catch-up): older
    than the refresh age (in Manual too); "auto" (the timer, an answer): by the polling choice. */
function ensure(how, now){
  if(pageHidden() || !shown) return;
  const p = period(), maxAge = how === "user" ? (p ?? MOVERS_MAX_AGE) : p, id = listId();
  if(isDue(entries.get(id), maxAge, now)) ask(id, now);
}
/** The symbols whose quotes the tab needs from the watchlist's poll while it is seen. */
function quoteSyms(){
  if(!shown) return [];
  const e = listId() === "trending" ? entries.get("trending") : null;
  return [...SECTOR_SYMS, ...(e?.items || []).map(x => x.sym)];
}

/* ---------------- figures ---------------- */
function figuresOf(sym, q = null){
  const k = K(sym);
  const row = isWatchMember(k) ? watchRowOf(k) : null;
  const meta = state.meta && K(state.meta.symbol) === k && K(state.symbol) === k ? state.meta : null;
  const chart = !row && meta ? chartRow(headerFigures(), meta.shortName) : null;
  const held = heldQuote(k);
  return pickFigures({ row, chart, quotes: [held?.q, q].filter(Boolean), spark: watchExtraRow(k) });
}

/* ---------------- what is shown ---------------- */
let renderTimer = null, renderHow = null;
function scheduleRender(how = "auto"){
  if(!started || !shown) return;
  renderHow = renderHow === "user" || how === "user" ? "user" : "auto";
  if(renderTimer) return;
  renderTimer = setTimeout(() => { renderTimer = null; const h = renderHow; renderHow = null; renderMarkets(h); }, 0);
}
/** Paint the tab now (while it is shown) and ask what is due. */
export function renderMarkets(how = "auto"){
  if(!started || !shown || !dom) return;
  const now = Date.now();
  ensure(how, now);
  paint(now);
  armWake(now);
}
let wakeTimer = null, wakeAt = Infinity;
function clearWake(){ if(wakeTimer){ clearTimeout(wakeTimer); wakeTimer = null; } wakeAt = Infinity; }
/* The tab's one timer, while it is seen: the list's next refresh or failure retry, or the next
   minute (the "Updated" words), whichever is first. */
function armWake(now = Date.now()){
  let due = Infinity;
  if(shown && !pageHidden()){
    due = now + TICK_MS;
    const e = entries.get(listId()), p = period();
    if(e && !e.inflight){
      const floor = e.tried + MOVERS_RETRY_MS;
      if(retryNext(e)) due = Math.min(due, floor);
      else if(p != null) due = Math.min(due, Math.max(floor, Math.max(e.at || 0, e.status === "nodata" ? e.tried : 0) + p));
    }
  }
  if(due === wakeAt && wakeTimer) return;
  clearWake();
  if(!Number.isFinite(due)) return;
  wakeAt = due;
  wakeTimer = setTimeout(() => { wakeTimer = null; wakeAt = Infinity; marketsStats.wakes++; renderMarkets("auto"); }, Math.max(1000, due - now));
}
/** Fix round 1: the empty state's "Refresh now": list `id` (the one shown) is asked at once, by the
    user's own press, whatever its age and the failure floor (the server's own 60 s / 5 min cache
    still answers a press within it); nothing while it is in flight already. */
function refreshNow(id){
  if(!started || !shown || pageHidden() || id !== listId()) return;
  const e = entries.get(id);
  if(!e || !e.inflight) ask(id);
  renderMarkets("auto");
}
/** feed.js catchUp (the page seen again, a wake, back online, Refresh now): the list is asked
    again when older than the refresh age (in Manual polling too). */
export function marketsCatchUp(){ if(started && shown) scheduleRender("user"); }
/** Item 47's settings keys changed (here, in Settings, or in another tab: toolbar.js applyPrefs). */
export function marketsPrefsChanged(changed){
  if(!started || !changed) return;
  if(changed.includes("moversList")){ syncControls(); quoteSymbolsChanged(); scheduleRender("user"); }
  else if(changed.includes("polling") || changed.includes("thousands")) scheduleRender("auto");
  if(changed.includes("stripOn")) syncControls();
}

/* ---------------- the DOM ---------------- */
let dom = null, emptySig = null;
const setText = (el, t) => { if(el && el.textContent !== t) el.textContent = t; };
const setAttr = (el, k, v) => { if(el && el.getAttribute(k) !== v) el.setAttribute(k, v); };
const setHidden = (el, h) => { if(el && el.hidden !== !!h) el.hidden = !!h; };
const setCls = (el, c) => { if(el && el.className !== c) el.className = c; };
const el = (tag, cls, text) => { const e = document.createElement(tag); if(cls) e.className = cls; if(text != null) e.textContent = text; return e; };
function keepChildren(host, n, make){
  if(host.children.length === n) return false;
  while(host.children.length > n) host.lastElementChild.remove();
  while(host.children.length < n) host.append(make());
  marketsStats.rebuilds++;
  return true;
}
function openChart(sym){
  if(!sym) return;
  if(K(state.symbol) !== sym) setSymbol(sym);
  showChartView();                                  // item 46: a phone shows the chart it opened
}
function mount(panel){
  panel.classList.add("dt-tab", "mk-tab");
  const head = el("div", "dt-head"); head.append(el("span", "t", "Markets"));
  const stripBtn = el("button", "pf-wbtn mk-stripbtn", "Strip"); stripBtn.type = "button";
  setTip(stripBtn, "Show the market strip under the top bar (Settings > Market strip edits its symbols)");
  stripBtn.setAttribute("aria-label", "Market strip");
  stripBtn.addEventListener("click", () => setPref("stripOn", !pref("stripOn")));
  head.append(stripBtn);
  const scroll = el("div", "dt-scroll mk-scroll");
  scroll.setAttribute("role", "region"); scroll.setAttribute("aria-label", "Markets"); scroll.tabIndex = 0;
  // the sector heat row
  const secH = el("h3", "mk-h"); secH.id = "mkSecH";
  secH.append(el("span", "", "Sectors"), el("span", "mk-hsub", "SPDR sector ETFs · today"));
  const heat = el("div", "mk-heat"); heat.setAttribute("role", "group"); heat.setAttribute("aria-labelledby", "mkSecH");
  for(const s of SECTORS){
    const b = el("button", "mk-tile"); b.type = "button"; b.dataset.sym = s.sym;
    const l = el("span", "l"), v = el("span", "v num");
    l.setAttribute("aria-hidden", "true"); v.setAttribute("aria-hidden", "true");
    b.append(l, v); heat.append(b);
    b.addEventListener("click", () => openChart(s.sym));
  }
  // the movers lists
  const movH = el("h3", "mk-h"); movH.id = "mkMovH"; movH.append(el("span", "", "Movers"));
  const wins = el("div", "pf-win mk-lists"); wins.setAttribute("role", "group"); wins.setAttribute("aria-label", "Movers list");
  const listBtns = new Map();
  for(const l of MOVERS_LISTS){
    const b = el("button", "pf-wbtn", l.label); b.type = "button"; b.dataset.l = l.id;
    b.setAttribute("aria-pressed", "false"); setTip(b, l.tip);
    b.addEventListener("click", () => setPref("moversList", l.id));
    wins.append(b); listBtns.set(l.id, b);
  }
  const sub = el("p", "fn-small mk-sub");
  const note = el("p", "dt-note"); note.hidden = true;
  const loading = el("p", "fn-small mk-loading"); loading.hidden = true;
  const list = el("ul", "mk-list"); list.setAttribute("aria-labelledby", "mkMovH");
  const emptyHost = el("div", "mk-empty");
  scroll.append(secH, heat, movH, wins, sub, note, loading, list, emptyHost);
  panel.append(head, scroll);
  list.addEventListener("click", e => {
    const row = e.target.closest?.(".mk-row"); if(!row) return;
    const sym = row._sym;
    if(e.target.closest(".mk-add")){
      if(addToWatch(sym)){
        toast(`${sym} added to the watchlist`);
        // fix round 1: the + becomes a disabled ✓, which would drop keyboard focus to the page:
        // it moves to the row's own button (the symbol's name and figures) instead
        const x = row._r;
        if(x && document.activeElement === x.add) x.open.focus();
      }
      scheduleRender("auto");
      return;
    }
    if(e.target.closest(".mk-open")) openChart(sym);
  });
  dom = { panel, stripBtn, heat, listBtns, sub, note, loading, list, emptyHost };
  syncControls();
}
function syncControls(){
  if(!dom) return;
  const id = listId();
  for(const [k, b] of dom.listBtns) setAttr(b, "aria-pressed", k === id ? "true" : "false");
  setAttr(dom.stripBtn, "aria-pressed", pref("stripOn") ? "true" : "false");
}
function makeRow(){
  const li = el("li", "mk-row");
  const open = el("button", "mk-open"); open.type = "button";
  const sym = el("span", "mk-sym"), name = el("span", "mk-name");
  open.append(sym, name);
  const p = el("span", "mk-p num"), c = el("span", "mk-c num");
  p.setAttribute("aria-hidden", "true"); c.setAttribute("aria-hidden", "true");
  const add = el("button", "mk-add"); add.type = "button";
  li.append(open, p, c, add);
  li._r = { open, sym, name, p, c, add };
  return li;
}
function paintRow(li, r){
  const x = li._r;
  li._sym = r.sym;
  setText(x.sym, r.sym); setText(x.name, r.name);
  setText(x.p, r.price); setText(x.c, r.chg);
  setCls(x.c, "mk-c num" + (r.cls ? " " + r.cls : ""));
  setAttr(x.open, "aria-label", r.aria + (r.current ? ", on the chart" : ""));
  if(r.current) setAttr(x.open, "aria-current", "true"); else if(x.open.getAttribute("aria-current") != null) x.open.removeAttribute("aria-current");
  setTip(x.open, r.tip);
  setText(x.add, r.inWatch ? "✓" : "+");
  if(x.add.disabled !== r.inWatch) x.add.disabled = r.inWatch;
  const lbl = r.inWatch ? `${r.sym} is in the watchlist` : `Add ${r.sym} to the watchlist`;
  setAttr(x.add, "aria-label", lbl); setTip(x.add, lbl);
}
function paint(now){
  marketsStats.renders++;
  const d = dom;
  // sectors
  SECTORS.forEach((s, i) => {
    const b = d.heat.children[i], t = sectorTile(s, figuresOf(s.sym));
    setText(b.children[0], t.label); setText(b.children[1], t.chg);
    setAttr(b, "data-dir", t.dir); setAttr(b, "data-level", String(t.level));
    setAttr(b, "aria-label", t.aria); setTip(b, t.tip);
  });
  // the list shown
  const id = listId(), meta = MOVERS_LISTS.find(l => l.id === id), e = entries.get(id) || null;
  const items = e?.items || [];
  const rows = moverRows(items, { figuresOf, watch: state.watch, chartSym: state.symbol });
  keepChildren(d.list, rows.length, makeRow);
  rows.forEach((r, i) => paintRow(d.list.children[i], r));
  setHidden(d.list, !rows.length);
  const upd = e && e.items ? updatedText(e.at, now) : "";
  setText(d.sub, upd ? `${meta.title} · ${upd} · Yahoo Finance` : meta.title);
  const failed = !!e && e.status === "failed";
  const noteText = failed ? (e.items ? "Could not refresh this list; tries again in a minute." : "Could not load this list; tries again in a minute.") : "";
  setHidden(d.note, !noteText); setText(d.note, noteText);
  // an empty answer, an answer that is not a list or a refusal (4xx), with nothing held: the shared
  // empty state (a failure has its note instead, and is retried). Fix round 1: it stays while the
  // list is asked again (its Refresh now, the timer), so the button pressed keeps focus
  const none = !!e && e.status != null && e.status !== "failed" && !(e.items && e.items.length);
  const loading = !none && (!e || (e.inflight && !e.items)) ? "Loading…" : "";
  setHidden(d.loading, !loading); setText(d.loading, loading);
  const empty = none ? { id: "movers", vars: { list: meta.title.toLowerCase() } } : null;
  const sig = empty ? JSON.stringify(empty) : null;
  if(sig !== emptySig){
    emptySig = sig;
    if(empty) mountEmptyState(d.emptyHost, "movers", { vars: empty.vars, action: () => refreshNow(id) });
    else {
      // the list filled in under a focused Refresh now: focus goes to its first row, not the page
      const a = typeof document !== "undefined" ? document.activeElement : null, had = !!a && d.emptyHost.contains(a);
      clearEmptyState(d.emptyHost);
      if(had) (d.list.children[0]?._r?.open || d.list.closest?.(".mk-scroll"))?.focus?.();
    }
  }
}

/* ---------------- wiring ---------------- */
const MARKETS_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z"/></svg>';
/** Register the Markets tab (main.js boot, after News, before initSidebar). */
export function initMarkets(){
  if(started) return;
  started = true;
  addQuoteSymbols("markets", quoteSyms);
  tab = registerSidebarTab({
    id: "markets", label: "Markets", icon: MARKETS_ICON, order: 45,
    mount,
    onShow(){ shown = true; quoteSymbolsChanged(); renderMarkets("user"); },
    onHide(){ shown = false; clearWake(); quoteSymbolsChanged(); },
  });
  onQuotes(() => { if(shown) scheduleRender("auto"); }, "markets");
  onRowFigures(() => { if(shown) scheduleRender("auto"); }, "markets");
  if(typeof document !== "undefined" && typeof document.addEventListener === "function")
    document.addEventListener("visibilitychange", () => { if(pageHidden()) clearWake(); else if(shown) scheduleRender("user"); });
}
/** What the tab shows now (tests, the checker). */
export function marketsInfo(){
  return { shown, mounted: !!dom, list: listId(), quoteSyms: quoteSyms(), wakeAt: wakeTimer ? wakeAt : null, tab: !!tab,
           entries: [...entries.entries()].map(([k, e]) => ({ id: k, status: e.status, items: e.items ? e.items.length : null, at: e.at, tried: e.tried, inflight: e.inflight })) };
}
/** Tests: forget everything (a fresh page). */
export function resetMarketsForTests(){
  entries.clear(); clearWake();
  started = false; shown = false; tab = null; dom = null; emptySig = null;
  if(renderTimer){ clearTimeout(renderTimer); renderTimer = null; renderHow = null; }
  for(const k of Object.keys(marketsStats)) marketsStats[k] = 0;
  addQuoteSymbols("markets", null);
}
