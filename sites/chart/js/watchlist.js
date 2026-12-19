/* ---------------- watchlist ----------------
   Item 51 (hot path): one row element per symbol, kept for as long as the symbol is listed
   (keyed rows: an add or remove creates or removes that row only; the others keep their element,
   their focus and their canvas). A paint writes only the cells whose text or class changed
   (watch-model.js rowPlan) and draws the sparkline only when what it shows changed
   (sparkNeedsDraw: closes, previous close, direction, colours, pixel ratio), so a poll that brings
   the same prices draws nothing. Each canvas is sized once, when its row is made, and again only
   when the pixel ratio changes. Clicks, hover and focus are handled by listeners on the list
   itself (initWatchNav), never one per row.
   Item 44 (restyle): a fixed column grid with a header (#watchCols), two densities (comfortable:
   40 px, symbol over name and price over change; compact: 30 px, one line) and two change styles
   (coloured text, tinted pill), set as data-density / data-change on #watch (one attribute write;
   a density switch resizes and redraws the sparklines, whose size it sets: watch-model.js
   sparkSize); the sparkline gets a soft area fill under its line besides the previous-close
   baseline; a row shows skeleton cells until its first data (or "No data" when Yahoo has none);
   on hover (or keyboard focus) the drag handle on the left and the actions on the right fade in
   over the row without moving anything (absolutely placed). Dragging the handle (or Alt+ArrowUp /
   Alt+ArrowDown on a row) reorders the list (saved; item 32 adds sections and the drop line
   between them). Item 50's keyboard navigation and prefetch, and item 51's keyed rows, partial
   paints and zero-draw polls are unchanged (tests/hotpath-dom.test.js).
   Item 13 (the real quote feed): each poll asks /api/quote once for the members item 49's
   scheduler found due, plus the chart symbol when its own quote is due (chunks of 50, the route's
   limit). Prices, the day change, the extended-hours move ("AH +0.40%" / "Pre -0.21%" in dim text:
   on the name line, or beside the symbol in compact rows), the amber delay clock (api-routes.js
   delayMinutes > 0) and the tooltip (day range, volume and relative volume) come from it. Every
   quote, whoever asked for it, goes through the shared store (js/quote-store.js); its listener
   paints the rows, so the header, the strip and the rows read one quote. The chart symbol's row
   shows exactly the header's figures (quote.js headerFigures: the newer of the chart meta and the
   quote), repainted with every header repaint (paintChartRow), so the two never disagree.
   /api/spark now draws the sparklines only: on first paint and every 5 minutes (market.js
   sparkDueSymbols; a closed market's line is fetched once after its close), on its own channel so
   a failure never makes the feed look stale. Without quotes (no crumb: /api/quote answers 503;
   no /api at all) the poll takes the prices from the spark closes as before item 13, asks quotes
   again after a minute, and the feed pill's tooltip says so (watchPriceSource).
   Fix round 1: there, a row that stopped being the chart symbol follows the spark closes again,
   at the precision last known, and drops an old quote's extended-hours move (sparkUpdate); the
   strip leaves the quotes these polls refresh to them (the quote store's carrier, carriesQuote).
   Fix round 2: the chart symbol's row and its tooltip drop an old quote's move and figures by the
   same age while quotes are unavailable (quote-store.js quoteSpeaks), as the header's line does.
   Item 22 (other features' symbols in the same call): addQuoteSymbols(id, fn) registers a source
   of symbols that are not members (the market strip's list; the Markets tab's sector ETFs and
   trending symbols while it is seen). They join the poll's plan as members do: each is asked when
   its own market cadence (item 49: an index closed on a weekend every 5 min, crypto every 30 s)
   has run out, in the same /api/quote call, and without quotes in the same spark call (its last
   close then prices it: watchExtraRow). quoteSymbolsChanged() asks the ones just registered that
   are due, at once. onRowFigures(fn) tells a listener whenever a row's figures (or the header's,
   for the chart symbol) or the list's members changed, so the strip shows a member's row's own
   figures at the same moment the row does.
   Item 32 (several lists, sections, sorting, flags, a fourth column): the active list of item 10's
   document (getDoc().watchlists, js/watchlists.js switches and edits them) is drawn here. A list
   with one unnamed section is "flat": its rows are the listbox's own children, in state.watch's
   order, as before. A list with sections draws one role="group" per section (a header: name,
   count, a chevron; a click folds it) with its rows in it; the rows stay keyed (a row moves
   between sections as the same element). Sorting (list.sort, the column header's buttons) is a
   view: it orders the rows inside each section and is applied again when the sorted figure
   changes (one placement per poll, after its paints; an unchanged poll moves and writes nothing),
   the order made by hand stays stored. Flags (list.flags) are a stripe on the row's left edge and
   words in its name; the flag filter (list.flagFilter) hides the other rows. The fourth column
   (list.column: volume, relative volume, extended-hours %, 52-week position, market cap) is a cell
   of the row data (`c4`, from the held quote), so the zero-draw rule holds for it too. Keys: Space
   (Shift+Space) goes to the next (previous) row and opens it, wrapping; Alt+ArrowUp / Down move a
   row, across a section's edge into the next section; Shift+F10 or the menu key opens the row's
   menu (watchlists.js). The handle drags a row anywhere, into another section too (the drop line
   at the nearest gap, or on a folded section's header). Every list's symbols that are shown go
   through the same feed (item 49's scheduler and item 13's one quote call): only the active list
   is polled. */
import { $, onDprChange, toast } from "./dom.js";
import { setTip, shownTip } from "./tooltip.js";
import { state, persist } from "./state.js";
import { fetchSpark, fetchQuote, isAbortError, feedHealth } from "./api.js";
import { pickQuote } from "./api-routes.js";
import { mountEmptyState, clearEmptyState } from "./empty-state.js";
import { setSymbol, prefetchSymbol, prefetchDrop } from "./loader.js";
import { staleNotOlder } from "./staleness.js";
import { sessions, answerAt, watchCadence, sparkDueSymbols, watchPlan, pollPeriod, watchDueSymbols } from "./market.js";
import { pricePrec } from "./format.js";
import { normPrefs } from "./prefs.js";
import { navTarget, navAhead, PREFETCH_DELAY_MS } from "./switching.js";
import { rowPlan, sparkState, sparkNeedsDraw, sparkGeometry, reconcileRows, sparkSize, normDensity, normChangeStyle,
         quoteRow, sparkRow, sameRow, newerPrice, rowTip, sparkUpdate, tipQuote, fallbackHint, fourthCell } from "./watch-model.js";
import { moveTo } from "./layout-model.js";
import { getDoc, commit } from "./sync.js";
import { flatSymbols, isQuoteless } from "./userdata.js";
import { activeOf, listOf, isFlat, listLayout, shownSections, listView, flagOf, flagLabel, removeSymbol, insertSymbol, moveSymbol,
         stepTarget, addSymbol, setCollapsed, nearestSlot, sectionOf, SORT_LABELS, FOURTH, normSort, nextSort, normColumn,
         normFlag, setFlag, renameSection, removeSection, addSection, seedKind } from "./watchlists-model.js";
import { withAlpha } from "./color.js";
import { T } from "./chart.js";
import { heldQuote, onQuotes, markPending, setQuoteCarrier, quoteRouteDown, quoteSpeaks } from "./quote-store.js";
import { noteQuotes, noteQuoteFailed } from "./keystats.js";
import { RETRY_MS, QUOTE_MAX_AGE } from "./keystats-model.js";
import { headerFigures } from "./quote.js";
import { zoneFor, hhmmText } from "./timezone.js";
export { sameRow };

/** sym -> the row's data (watch-model.js: {price, chg, prec, priceAt, src, name, ext, delay,
    closes[], prev, at (last spark timestamp)}). */
export const wlData = {};
/** Item 51 measurement hook: sparkline canvas draws, canvas (re)sizes, row elements made and
    removed, and paints (a paint that changed nothing still counts as a paint). */
export const watchStats = { sparkDraws: 0, canvasSizes: 0, rowsMade: 0, rowsRemoved: 0, paints: 0 };
/** sym -> {sym, el, wsym, wname, cv, wp, wc, shown: {price, chg, cls, name, value}, spark: what
    the canvas shows (sparkState) or null when blank, flashAlt}. Insertion order is not DOM order. */
const rows = new Map();
/* ---- item 32: the active list's structure ---- */
/** The active list of the document (null before item 10's data is loaded, e.g. in tests). */
const curList = () => { const d = getDoc(); return d ? activeOf(d) : null; };
/** True when the active list has sections (edited in the document); a flat list keeps state.watch
    as the order of its rows, as before item 32. */
const sectioned = () => { const l = curList(); return !!l && !isFlat(l); };
/** What the list shows: {sort, column, filter} (watchlists-model.js listView), read at each render. */
let view = { sort: null, column: null, filter: null };
export const watchView = () => ({ ...view });
/** The sections as last placed ([{id, name, collapsed, syms, matched, shown}], watchlists-model.js
    shownSections); a flat list is one section. Navigation, Alt+arrows and drags read it. */
let shownNow = [];
export const watchSections = () => shownNow.map(s => ({ id: s.id, name: s.name, kind: s.kind, collapsed: s.collapsed,
                                                       syms: s.syms.slice(), shown: s.shown.slice() }));
/** sectionId -> {el (the role="group"), head, title, sr, count, body, empty} while the list has sections. */
const secEls = new Map();
/* Item 28: the "Holdings" list (`auto: "holdings"`, js/portfolio.js keeps its symbols = the open
   positions) is read-only: no add, remove, move, drag, section edit or rename here (flags, sort and
   the fourth column are the user's view of it and stay). */
export const isAutoList = list => !!(list && list.auto);
const readOnly = () => isAutoList(curList());
export const watchReadOnly = () => readOnly();
let holdingsOpen = null;
/** Item 28: what the Holdings list's empty state's button does (js/portfolio.js: its tab). */
export function setHoldingsAction(fn){ holdingsOpen = typeof fn === "function" ? fn : null; }
function refuseReadOnly(){
  toast(`${curList()?.name || "This list"} follows your open positions; change them in the Portfolio tab`, 6000, { id: "watch-readonly" });
  return false;
}
/** Save an edit of the active list's sections: state.watch follows the list (sections in order). */
function saveList(list){
  state.watch = flatSymbols(list);
  commit();
}
/** Item 32: watchlists.js opens a row's menu (registered there: no import cycle). */
let rowMenu = null;
export function setRowMenuOpener(fn){ rowMenu = typeof fn === "function" ? fn : null; }
/* Item 30: what a row's bell does (js/alerts.js: the alert dialog for that symbol); the bells show
   only once one is set (#watch[data-bell]). */
let rowBell = null;
export function setRowBellAction(fn){
  rowBell = typeof fn === "function" ? fn : null;
  const w = typeof document !== "undefined" && document.querySelector ? document.querySelector("#watch") : null;
  if(w){ if(rowBell) w.dataset.bell = "1"; else delete w.dataset.bell; }
}
/* Item 34: the page icon of a symbol with notes: fn(sym) -> words ("3 notes", "" for none; js/notes.js).
   Painted when a row is made and when the notes change (paintRowNotes), never by a poll. */
let rowNotes = null;
export function setRowNotes(fn){ rowNotes = typeof fn === "function" ? fn : null; paintRowNotes(); }
/** Bring every row's page icon in line with the notes: a row whose words are the same is not touched. */
export function paintRowNotes(){
  for(const r of rows.values()){
    const words = rowNotes ? rowNotes(r.sym) || "" : "";
    if(r.shown.note === words) continue;
    r.noteSr.textContent = words ? `, ${words[0].toLowerCase()}${words.slice(1)}` : "";
    setTip(r.note, words);
    if(r.note.hidden !== !words) r.note.hidden = !words;
    r.shown.note = words;
  }
}
/* Sparkline colours: item 42's theme tokens (--up / --down of the theme and up/down scheme,
   --spark-base for the previous-close line). A theme repaint redraws a sparkline only when they
   differ (sparkNeedsDraw compares them). */
const sparkColors = () => { const t = T(); return { up: t.up, down: t.down, base: t.sparkBase, fillUp: t.sparkFillUp, fillDown: t.sparkFillDown }; };
let rowDpr = null;                       // the pixel ratio the row canvases are sized for
let rowDensity = null;                   // item 44: the density the row canvases are sized for (watch-model.js sparkSize)
/* Item 49: when each symbol was last covered by a fresh watchlist answer (ms), for the
   market-aware poll (feed.js asks only for the symbols whose own cadence has run out). */
const fetchedAt = new Map();
export const watchFetchedAt = sym => fetchedAt.get(sym) ?? null;
/* Item 49 fix round 3: symbols the last fresh answer had no data for (left out of a 200, or a 404
   for a request holding only such symbols). feed.js polls them at the closed-market pace until
   data comes back, so a delisted symbol is not asked alone every 30 s forever. */
const noData = new Set();
export const watchNoData = sym => noData.has(sym);
/* Item 13: when each member's sparkline was last fetched fresh (ms), for sparkDueSymbols. */
const sparkAt = new Map();
export const watchSparkAt = sym => sparkAt.get(sym) ?? null;
/* Item 13: where the prices come from. "quote" while /api/quote answers; "spark" once it said it
   is unavailable (503: no crumb, or no /api at all; 404: a server without the route), until
   `downUntil`, when quotes are asked again. null before the first answer. Item 33 fix round 2:
   `owed` from then until the symbols without a quote were asked once quotes answer again
   (askUnquoted): a spark answer counts as a fetch for a symbol's cadence, so a page opened without
   quotes showed no dates, names or ranges for as long as a closed market's 5 minutes after they
   came back. */
export const QUOTE_MAX = 50;                               // /api/quote refuses more (item 8)
const priceFeed = { source: null, downUntil: 0, owed: false };
export const watchPriceSource = () => priceFeed.source;
const quotesUnavailable = quoteRouteDown;                  // 503 or 404 (the store notes it: quoteSpeaks)
const K = s => String(s ?? "").toUpperCase();
/** Test hook: what the item-13 feed holds (prices' source, sparkline times). */
export const watchFeedInfo = () => ({ source: priceFeed.source, downUntil: priceFeed.downUntil,
  sparkAt: Object.fromEntries(sparkAt), fetchedAt: Object.fromEntries(fetchedAt), noData: [...noData],
  extras: extraQuoteSymbols() });
/** Tests (item 22): forget the feed's state (prices' source, fetch and sparkline times, no-data
    marks, the registered symbols' spark rows and the ones seen), as a fresh page would. */
export function resetWatchFeedForTests(){
  priceFeed.source = null; priceFeed.downUntil = 0; priceFeed.owed = false;
  fetchedAt.clear(); sparkAt.clear(); noData.clear(); extraRows.clear(); extrasSeen = new Set(); running.clear(); sparkPrices.clear();
}
/* Item 30 (fix round 2): the last spark close asked as a PRICE (quotes unavailable) of every symbol
   the poll prices, members and registered ones: {price, chg, prev, at (its last bar's start, s),
   fetched (ms: market.js answerAt)}. The rows keep no fetch time, and the bar's start stands still
   for 5 minutes while its close moves, so the alerts read the price with its fetch time here.
   Listeners hear the upper-case symbols after each such answer (never a copy served stale), also
   when no row changed. */
const sparkPrices = new Map();
export const watchSparkPrice = sym => sparkPrices.get(K(sym)) || null;
const sparkPriceListeners = new Map();
export function onSparkPrices(fn, id = fn){
  sparkPriceListeners.set(id, fn);
  return () => { if(sparkPriceListeners.get(id) === fn) sparkPriceListeners.delete(id); };
}

/* ---------------- item 22: other features' symbols in the poll's one quote call ---------------- */
const quoteSources = new Map();                            // id -> () => symbols (not members)
const SYM_OK = /^[A-Za-z0-9^.=&\-]{1,20}$/;                // the server's /api symbol rule (no ratio)
/** Register (or replace, by id) a source of symbols whose quotes the poll asks with the members'
    (the market strip, the Markets tab). `fn()` returns them now; null removes the source. Call
    quoteSymbolsChanged() when what it returns changed. */
export function addQuoteSymbols(id, fn){
  if(typeof fn === "function") quoteSources.set(id, fn); else quoteSources.delete(id);
}
/** The registered symbols that are not members, upper case, each once, in registration order. */
export function extraQuoteSymbols(){
  const have = new Set(state.watch.map(K)), out = [];
  for(const fn of quoteSources.values()){
    let list = [];
    try{ list = fn() || []; }catch(e){ list = []; }
    for(const s of list){
      const k = K(s).trim();
      if(!SYM_OK.test(k) || have.has(k)) continue;
      have.add(k); out.push(k);
    }
  }
  return out;
}
/** True when the poll has anything to ask: members, or registered symbols. */
export const watchHasSymbols = () => state.watch.length > 0 || extraQuoteSymbols().length > 0;
export const isWatchMember = sym => { const k = K(sym); return state.watch.some(s => K(s) === k); };
/** A member's row data (wlData; null for a symbol that is not a member or has no data yet). */
export function watchRowOf(sym){
  const k = K(sym), m = state.watch.find(s => K(s) === k);
  return m != null ? wlData[m] || null : null;
}
/** Final audit NEWS (the list export, watch-export-model.js listTable): the figures member `sym`'s row holds now,
    {name, price, pct, abs, prec, c4 (the fourth column's value)}, or null when it holds none; nothing is asked.
    The day change in price units is the source's own where the row shows that source's price (the header's for the
    chart symbol's row, the quote's, the spark's close less its previous close); else the model derives it from the
    price and the percent the row shows. */
export function exportFigures(sym){
  const d = wlData[sym], q = heldQuote(sym)?.q || null, fin = Number.isFinite;
  const name = d?.name || q?.shortName || q?.longName || "";
  if(!d || !fin(d.price)) return name ? { name } : null;
  let abs = null;
  if(d.src === "chart"){ const f = headerFigures(); if(f && f.price === d.price && fin(f.abs)) abs = f.abs; }
  else if(d.src === "quote"){ if(q && q.regularMarketPrice === d.price && fin(q.regularMarketChange)) abs = q.regularMarketChange; }
  else if(d.src === "spark" && fin(d.prev)) abs = d.price - d.prev;
  return { name, price: d.price, pct: fin(d.chg) ? d.chg : null, abs, prec: d.prec, c4: fin(d.c4?.v) ? d.c4.v : null };
}
/* A registered symbol's figures from its last spark close while quotes are unavailable (no crumb):
   row data as wlData's (src "spark", no Yahoo time of its own; `at` its last bar's). */
const extraRows = new Map();                               // SYM -> row data
export const watchExtraRow = sym => extraRows.get(K(sym)) || null;
let extrasSeen = new Set();
// Fix round 1: EVERY refreshWatchlist run in flight (promises), not only the latest: a poll that is
// skipped (the channel busy) settles at once while the run it was skipped for is still out
const running = new Set();
/** A source's symbols changed (the strip turned on or edited, the Markets tab shown): the ones just
    added that are due by their own cadence (never fetched, or fetched longer ago) are asked now,
    in one call, once every poll in flight has landed (so it is neither aborted nor skipped). Fix
    round 1: the wait is for every run in flight, looked at again when they have settled (another
    may have started meanwhile, e.g. the call of an earlier change), so the call it makes never
    lands on a busy channel. `ask: false` only notes them (at boot, where the first refresh asks
    every symbol anyway). Resolves when done. */
export function quoteSymbolsChanged({ ask = true } = {}){
  const extras = extraQuoteSymbols(), added = extras.filter(s => !extrasSeen.has(s));
  extrasSeen = new Set(extras);
  if(!added.length || !ask) return Promise.resolve();
  const go = () => {
    const now = Date.now(), plan = watchPlanNow(now), still = new Set(extraQuoteSymbols());
    const due = watchDueSymbols(plan.members.filter(m => added.includes(m.sym) && still.has(m.sym)), now, plan.period);
    return due.length ? refreshWatchlist({ symbols: due }) : undefined;
  };
  const after = () => running.size ? Promise.allSettled([...running]).then(after) : go();
  return Promise.resolve().then(after);
}
/** Final audit A2: the quotes of `symbols` (members, or symbols a source registered) in one call now,
    out of their turn, once every poll in flight has landed (as quoteSymbolsChanged's call: neither
    aborted nor skipped). Resolves when done. */
export function askQuotesNow(symbols){
  const want = [...new Set((symbols || []).map(K))];
  const go = () => want.length ? refreshWatchlist({ symbols: want }) : undefined;
  const after = () => running.size ? Promise.allSettled([...running]).then(after) : go();
  return Promise.resolve().then(after);
}
/* Listeners told (with the upper-case symbol) when a row's figures changed, when the header's
   figures were repainted (the chart symbol, paintChartRow), when a registered symbol's spark row
   changed, when a symbol joined or left the list and (fix round 1) when a symbol is first marked as
   one Yahoo has no data for (noteNoData). */
const rowListeners = new Map();
export function onRowFigures(fn, id = fn){
  rowListeners.set(id, fn);
  return () => { if(rowListeners.get(id) === fn) rowListeners.delete(id); };
}
function tellRow(sym){
  if(!rowListeners.size) return;
  const k = K(sym);
  for(const fn of [...rowListeners.values()]){ try{ fn(k); }catch(e){ /* a listener must not stop the others */ } }
}
/** Add `sym` to the watchlist (the Markets tab's + buttons): the same path as the search's add
    (saved through item 10's document, its row drawn, its quote and line asked). False when it is
    not a symbol or is listed already. */
export function addToWatch(sym, { kind = null, secId = null, refresh = true } = {}){
  const s = K(sym).trim();
  if(!SYM_OK.test(s) || isWatchMember(s)) return false;
  if(readOnly()) return refuseReadOnly();               // item 28: Holdings
  const list = curList();
  // item 32: a list with sections puts it into the section asked for, else the one seeded for its
  // kind (a stock into Stocks), else the last; a flag filter that would hide it is cleared
  if(list && list.flagFilter) list.flagFilter = null;
  if(list && !isFlat(list)){
    if(!addSymbol(list, s, { kind: kind || seedKind(s, heldQuote(s)?.q?.quoteType), secId })) return false;
    saveList(list);
  } else { state.watch.push(s); persist("watch"); }
  renderWatchRows();
  if(refresh) refreshWatchlist({ listChanged: true });
  return true;
}
/** A new row element for `sym` (static markup; the symbol goes in as text, item 6). Its canvas is
    sized here for the current pixel ratio and density, once. Item 44: it starts as a skeleton
    (.skel: grey blocks in its cells) until its first data is painted; the handle (.wgrip) and the
    actions (.wacts) are laid out from the start, absolutely placed, and only fade in on hover or
    focus, so showing them moves nothing. */
function makeRow(sym){
  const el = document.createElement("div"); el.className = "wrow skel";
  el.dataset.sym = sym;
  // item 46: an option of the #watchRows listbox (aria-selected = the chart's symbol, markActiveRow);
  // its name is its text (symbol, name, price, change). The handle and the ✕ are for the pointer
  // (hidden from screen readers, never Tab stops); the keyboard has Delete and Alt+Up / Alt+Down.
  el.setAttribute("role", "option"); el.setAttribute("aria-selected", "false");
  // item 13: the first line holds the symbol and the amber delay clock; the second the
  // extended-hours move ("AH +0.40%") before the name (compact rows: both on the one line)
  // item 32: the flag's stripe (left edge) with its words for the row's name, the fourth column's
  // cell (on the name line in comfortable rows, a column of its own in compact ones) and the row's
  // menu button beside the ✕ (the pointer's; the keyboard has Shift+F10 / the menu key)
  el.innerHTML = `<span class="wflag" aria-hidden="true"></span><span class="wgrip" aria-hidden="true"></span>
      <div class="ws"><div class="wl1"><span class="wsym"></span><span class="wclk"><svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true" focusable="false"><circle cx="6" cy="6" r="4.6" fill="none" stroke="currentColor" stroke-width="1.4"></circle><path d="M6 3.4V6l1.8 1.2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"></path></svg><span class="sr-only"></span></span><span class="wnote"><svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M2.5 1.2h4.6l2.4 2.4v7.2h-7z"></path><path d="M4.4 6h3.2M4.4 8.2h3.2" stroke-linecap="round"></path></svg><span class="sr-only"></span></span><span class="wflag-sr sr-only"></span></div><div class="wsub"><span class="w4"><span class="sr-only"></span><span class="w4-l" aria-hidden="true"></span><span class="w4-v num" aria-hidden="true"></span></span><span class="wext num"><span class="sr-only"></span><span class="wext-v" aria-hidden="true"></span></span><span class="wname"></span></div></div>
      <canvas class="wspark" aria-hidden="true"></canvas>
      <div class="wq"><div class="wp num">—</div><div class="wc num"></div></div>
      <span class="wacts" aria-hidden="true"><button class="wbell" type="button"><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true" focusable="false"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"></path><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"></path></svg></button><button class="wmore" type="button">⋯</button><button class="wx" type="button">✕</button></span>`;
  const clk = el.querySelector(".wclk"), ext = el.querySelector(".wext"), c4 = el.querySelector(".w4"), fsr = el.querySelector(".wflag-sr");
  const note = el.querySelector(".wnote");             // item 34: the page icon (paintRowNotes)
  const r = { sym, el, wsym: el.querySelector(".wsym"), wname: el.querySelector(".wname"), cv: el.querySelector("canvas"),
              wp: el.querySelector(".wp"), wc: el.querySelector(".wc"),
              clk, clkSr: clk.querySelector(".sr-only"), ext, extSr: ext.querySelector(".sr-only"), extV: ext.querySelector(".wext-v"),
              c4, c4Sr: c4.querySelector(".sr-only"), c4L: c4.querySelector(".w4-l"), c4V: c4.querySelector(".w4-v"), flagSr: fsr,
              note, noteSr: note.querySelector(".sr-only"),
              shown: { price: "—", chg: "", cls: null, name: "", value: null, ext: "", delay: 0, c4: "", flag: null, note: "" },
              spark: null, flashAlt: false, skel: true, noData: false, size: null };
  clk.hidden = true; ext.hidden = true; c4.hidden = true; note.hidden = true;
  r.wsym.textContent = sym;
  // the option's name is its symbol, its delay, name, price, change and extended-hours move (Chrome
  // would also read the hidden ✕'s label into a name taken from the whole row); the clock's and
  // the move's words are written only while they show (a hidden element named by
  // aria-labelledby is still read). Item 32: then the fourth column and the flag. Item 34: its notes.
  const key = "w-" + sym, cells = [[r.wsym, "s"], [clk, "d"], [r.wname, "n"], [r.wp, "p"], [r.wc, "c"], [ext, "x"], [c4, "4"], [fsr, "f"], [note, "t"]];
  for(const [c, k] of cells) c.id = `${key}-${k}`;
  el.setAttribute("aria-labelledby", cells.map(([, k]) => `${key}-${k}`).join(" "));
  const x = el.querySelector(".wx");
  x.setAttribute("aria-label", `Remove ${sym}`); setTip(x, `Remove ${sym} from the watchlist (or Delete on the row)`);
  // not a Tab stop (as before, when it was display:none until hover): the rows keep item 50's one
  // roving Tab stop; item 46: Delete on a focused row removes it (with Undo)
  x.tabIndex = -1;
  const more = el.querySelector(".wmore");
  more.setAttribute("aria-label", `${sym}: more actions`); setTip(more, `Flag, move, compare, copy… (Shift+F10 on the row)`);
  more.setAttribute("aria-haspopup", "menu");       // its click opens a menu (main.js's outside-click rule leaves it open)
  more.tabIndex = -1;
  // item 30: the row's bell (the pointer's; the keyboard has "Add alert…" in the row's menu)
  const bell = el.querySelector(".wbell");
  bell.setAttribute("aria-label", `Add an alert on ${sym}`); setTip(bell, `Add an alert on ${sym} (also in the row's menu)`);
  bell.setAttribute("aria-haspopup", "dialog");
  bell.tabIndex = -1;
  setTip(el.querySelector(".wgrip"), "Drag to reorder (or Alt+Up / Alt+Down)");
  el.tabIndex = -1;                      // item 50: focusable; markActiveRow makes one row the Tab stop
  sizeCanvas(r, currentDpr());
  watchStats.rowsMade++;
  return r;
}
const currentDpr = () => (typeof window !== "undefined" && window.devicePixelRatio) || 1;
function sizeCanvas(r, dpr){
  const sz = sparkSize(rowDensity ?? state.density);
  r.cv.width = sz.w * dpr; r.cv.height = sz.h * dpr;   // also clears it
  r.size = sz;
  r.spark = null;
  watchStats.canvasSizes++;
}
/** Bring the row elements in line with state.watch: rows of removed symbols go, new symbols get a
    row (painted from the data already held), the rest keep their element and move only when the
    order changed. Call markActiveRow after it (it does so itself). */
export function renderWatchRows(){
  listenQuotes();                        // item 13: the copy of this module that draws the rows hears the quotes
  registerCarrier();                     // fix round 1: and says which quotes its polls refresh
  const host = $("#watchRows");
  if(rowDpr == null){ rowDpr = currentDpr(); onDprChange(resizeRowCanvases); }
  if(rowDensity == null){ rowDensity = normDensity(state.density); paintWatchStyle(); }
  // item 32: the active list's sort, fourth column and flag filter
  const list = curList(), was = view;
  view = listView(list);
  paintWatchStyle();
  const plan = reconcileRows([...rows.keys()], state.watch);
  for(const sym of plan.remove){ rows.get(sym).el.remove(); rows.delete(sym); watchStats.rowsRemoved++; }
  for(const sym of plan.create) rows.set(sym, makeRow(sym));
  if(was.column !== view.column) refreshFourth();          // item 32: the cells of the new fourth column
  // place the rows in list order (item 32: inside their sections, sorted when a sort is chosen); an
  // element already in its place is not touched
  placeRows(host, list);
  // item 13: a new row whose quote is already held (e.g. the chart symbol just added) shows it at once
  for(const sym of plan.create){ if(!wlData[sym] && heldQuote(sym)) applyQuote(sym); else paintWatchRow(sym); }
  paintFlags(list);
  paintRowNotes();                       // item 34: a new row's page icon
  markActiveRow(state.symbol);
  paintEmptyList();
  paintCols(); paintSortBar(); paintFilterChip();
  // item 22: a symbol that joined or left the list (the strip shows a member's row's figures, the
  // Markets tab its + buttons)
  for(const sym of [...plan.remove, ...plan.create]) tellRow(sym);
}
/* ---- item 32: sections, sort and the flag filter on the page ---- */
/** The value `sym` is sorted by for `key` (watchlists-model.js SORT_KEYS). */
function sortValue(sym, key){
  const d = wlData[sym];
  if(key === "sym") return sym;
  if(key === "last") return d?.price ?? null;
  if(key === "chg") return d?.chg ?? null;
  if(key === view.column) return d?.c4?.v ?? null;
  return fourthCell(key, heldQuote(sym)?.q || null, d?.price, { ext: d?.ext ?? null })?.v ?? null;
}
/** The fourth column's cell of a row (null: no column chosen). The extended-hours % is the row's
    own move (item 13's rules: an old quote's move is dropped as the row drops it). */
const col4 = (sym, q, price, ext) => view.column ? fourthCell(view.column, q || null, price, { ext: ext ?? null }) : null;
/** The fourth column changed: every row with data gets the new column's cell (a row whose cell is
    the same is not painted). */
function refreshFourth(){
  for(const sym of rows.keys()){
    const d = wlData[sym]; if(!d) continue;
    commitRow(sym, { ...d, c4: col4(sym, heldQuote(sym)?.q, d.price, d.ext) });
  }
}
/** Place every row: a flat list's straight in the listbox, a sectioned list's in its section's
    group (sections in order, made or removed as the list says). Inside each: the rows the flag
    filter keeps, sorted when a sort is chosen, then the others (hidden). Only misplaced elements
    move; a row that had keyboard focus keeps it. */
function placeRows(host, list){
  if(!host) return;
  const act = typeof document !== "undefined" ? document.activeElement : null;
  const lay = listLayout(list, state.watch);
  const secs = shownSections(lay, { sort: view.sort, valueOf: sortValue, flagOf: s => list ? flagOf(list, s) : null, filter: view.filter });
  shownNow = secs;
  const ordered = s => { const m = new Set(s.matched); return { order: [...s.matched, ...s.syms.filter(x => !m.has(x))], keep: m }; };
  const hide = (keep, syms) => { for(const sym of syms){ const r = rows.get(sym); if(!r) continue; const h = !keep.has(sym); if(r.el.hidden !== h) r.el.hidden = h; } };
  if(lay.flat){
    const { order, keep } = ordered(secs[0]);
    placeIn(host, order);
    hide(keep, order);
    for(const [id, x] of secEls){ x.el.remove(); secEls.delete(id); }
  } else {
    let cursor = host.firstElementChild;
    for(const s of secs){
      const x = secEl(s.id);
      if(x.el !== cursor) host.insertBefore(x.el, cursor);
      paintSection(x, s);
      const { order, keep } = ordered(s);
      placeIn(x.body, order);
      hide(keep, order);
      // the next section goes after this one (rows still in the listbox from a flat list have just
      // moved into the bodies, so an old cursor may no longer be the listbox's child)
      cursor = x.el.nextElementSibling;
    }
    for(const [id, x] of secEls) if(!secs.some(s => s.id === id)){ x.el.remove(); secEls.delete(id); }
  }
  // moving a focused element takes its focus away in a browser: give it back
  if(act && act.classList && act.classList.contains("wrow") && act.isConnected !== false && document.activeElement !== act) act.focus?.({ preventScroll: true });
}
/** Put the rows of `syms` in that order in `container` (before anything else in it, e.g. a section's
    "empty" note, which stays last); a row already in its place is not touched. */
function placeIn(container, syms){
  let cursor = container.firstElementChild;
  for(const sym of syms){
    const el = rows.get(sym)?.el; if(!el) continue;
    if(el === cursor) cursor = cursor.nextElementSibling;
    else container.insertBefore(el, cursor);
  }
}
/** A section's group element (made once per section id): role="group" labelled by its header's
    name; the header (chevron, name, count, the pointer's add / rename / remove buttons), then the
    body holding its rows and, last, the note shown while it has none. */
function secEl(id){
  let x = secEls.get(id);
  if(x) return x;
  const el = document.createElement("div"); el.className = "wsec"; el.dataset.sec = id;
  el.setAttribute("role", "group");
  const nid = `wsec-${id}-n`;
  el.setAttribute("aria-labelledby", nid);
  el.innerHTML = `<div class="wsec-h"><span class="wsec-chev" aria-hidden="true"></span><span class="wsec-n"><span class="wsec-t"></span><span class="sr-only"></span></span><span class="wsec-c num" aria-hidden="true"></span><span class="wsec-acts" aria-hidden="true"><button class="wsec-add" type="button">+</button><button class="wsec-ren" type="button">✎</button><button class="wsec-x" type="button">✕</button></span></div><div class="wsec-b"><div class="wsec-empty"></div></div>`;
  const head = el.querySelector(".wsec-h"), n = el.querySelector(".wsec-n");
  n.id = nid;
  for(const b of el.querySelectorAll("button")) b.tabIndex = -1;      // the pointer's (the keyboard has the row's menu)
  setTip(el.querySelector(".wsec-add"), "Add a symbol to this section");
  setTip(el.querySelector(".wsec-ren"), "Rename the section (or double-click its name)");
  setTip(el.querySelector(".wsec-x"), "Remove the section (its symbols move to the one above)");
  x = { id, el, head, n, title: el.querySelector(".wsec-t"), sr: n.querySelector(".sr-only"), count: el.querySelector(".wsec-c"),
        body: el.querySelector(".wsec-b"), empty: el.querySelector(".wsec-empty"), shown: {} };
  secEls.set(id, x);
  return x;
}
function paintSection(x, s){
  const was = x.shown, name = s.name || "Untitled";
  const total = s.syms.length, n = view.filter ? s.matched.length : total;
  const count = view.filter ? `${n}/${total}` : String(total);
  const sr = `, ${n} symbol${n === 1 ? "" : "s"}${view.filter ? " flagged " + flagLabel(view.filter).toLowerCase() : ""}${s.collapsed ? ", folded" : ""}`;
  const empty = s.collapsed || s.shown.length ? "" : total ? `No ${flagLabel(view.filter).toLowerCase()} flags here` : "Empty: drag a symbol here, or use +";
  if(was.name !== name){ x.title.textContent = name; was.name = name; }
  if(was.count !== count){ x.count.textContent = count; was.count = count; }
  if(was.sr !== sr){ x.sr.textContent = sr; was.sr = sr; }
  if(was.collapsed !== s.collapsed){ x.el.classList.toggle("collapsed", s.collapsed); was.collapsed = s.collapsed;
    setTip(x.head, s.collapsed ? "Click to unfold the section" : "Click to fold the section"); }
  if(was.empty !== empty){ x.empty.textContent = empty; x.empty.hidden = !empty; was.empty = empty; }
}
/** The flag stripe and its words on each row (written when they change). */
function paintFlags(list){
  for(const r of rows.values()){
    const f = list ? flagOf(list, r.sym) : null;
    if(r.shown.flag === f) continue;
    if(f) r.el.dataset.flag = f; else if(r.el.dataset) delete r.el.dataset.flag;
    r.flagSr.textContent = f ? `, flagged ${flagLabel(f).toLowerCase()}` : "";
    r.shown.flag = f;
  }
}
/** The column header: each sort button's state (pressed, direction, name) and the fourth column's
    button (its label; hidden without one). Written when something changed. */
let colsShown = "";
function paintCols(){
  const cols = $("#watchCols"); if(!cols) return;
  const s = view.sort, c4 = view.column, key = `${s ? s.key + s.dir : ""}|${c4 || ""}`;
  if(key === colsShown) return;
  colsShown = key;
  const b4 = cols.querySelector(".c-4");
  if(b4){
    const def = FOURTH.find(x => x.id === c4);
    b4.hidden = !def; b4.dataset.key = def ? def.id : ""; b4.textContent = def ? def.label : "";
  }
  const words = (k, dir) => k === "sym" ? (dir === "asc" ? "A to Z" : "Z to A") : (dir === "asc" ? "low to high" : "high to low");
  for(const b of cols.querySelectorAll(".wsort")){
    const k = b.dataset.key; if(!k) continue;
    const on = !!s && s.key === k;
    b.setAttribute("aria-pressed", on ? "true" : "false");
    if(on) b.dataset.dir = s.dir; else if(b.dataset) delete b.dataset.dir;
    b.setAttribute("aria-label", `Sort by ${SORT_LABELS[k].toLowerCase()}${on ? `, sorted ${words(k, s.dir)}` : ""}`);
    setTip(b, on ? `Sorted ${words(k, s.dir)}: click to reverse` : `Sort by ${SORT_LABELS[k].toLowerCase()}`);
  }
  // the toolbar's one Tab stop stays on a shown button
  const btns = [...cols.querySelectorAll(".wsort")].filter(b => !b.hidden);
  if(!btns.some(b => b.tabIndex === 0)) btns.forEach((b, i) => { b.tabIndex = i ? -1 : 0; });
}
/** The header row's "Custom order" button while the list is sorted (its name says what by). In
    the header row, so starting a sort never moves the column header under the pointer. */
let sortShown = null;
function paintSortBar(){
  const b = $("#watchCustom"); if(!b) return;
  const s = view.sort;
  const text = s ? `Sorted by ${SORT_LABELS[s.key].toLowerCase()}, ${s.key === "sym" ? (s.dir === "asc" ? "A to Z" : "Z to A") : (s.dir === "asc" ? "low to high" : "high to low")}` : "";
  if(sortShown === text) return;
  sortShown = text;
  b.hidden = !s;
  const t = $("#watchSortTxt"); if(t) t.textContent = s ? text + ". " : "";
  setTip(b, s ? `${text}. Click to go back to your own order (drag and Alt+arrows work there)` : "");
}
/** Item 32: is this row shown (not hidden by the flag filter, not in a folded section)? */
const rowShown = el => !!el && !el.hidden && !(el.closest && el.closest(".wsec.collapsed"));
/** Item 32 fix round 1: where keyboard focus goes when it cannot stay where it was (a row's menu
    closed, a section folded or renamed, the filter cleared): `el` while it is a row on the page and
    shown, else the list's Tab stop (a shown row), else the add row under the list (the header's +
    while the list is empty: the add row is not drawn then). */
export function watchFocusTarget(el = null){
  if(el && el.isConnected !== false && rowShown(el)) return el;
  const host = $("#watchRows");
  const stop = host && !host.hidden ? [...host.querySelectorAll(".wrow")].find(r => r.tabIndex === 0 && rowShown(r)) : null;
  if(stop) return stop;
  const add = $("#watchAddRow");
  return add && $("#watch")?.dataset?.empty !== "1" ? add : $("#watchAdd");
}
const focusListStop = () => watchFocusTarget()?.focus?.();
/** The rows shown, in order (the arrow keys, Space and Delete walk these). */
function rowsShown(){
  const out = [];
  for(const s of shownNow) for(const sym of s.shown){ const el = rows.get(sym)?.el; if(el) out.push(el); }
  return out;
}
/** Item 45: an empty list says so, with the way to fill it (the shared empty-state helper; its
    button is the header's + ). Written only when the list becomes empty or stops being empty.
    Item 32 fix round 1: so does a flat list whose every row the flag filter hides ("No red flags
    in this list", its button shows every symbol again); a list with sections says it in each
    section instead ("No red flags here"). */
function paintEmptyList(){
  const empty = !state.watch.length, w = $("#watch");
  const filtered = !empty && !!view.filter && !secEls.size && !rowsShown().length;
  if(w && (w.dataset.empty === "1") !== empty) w.dataset.empty = empty ? "1" : "0";
  // item 46: an empty listbox is not left on the page (it would be a listbox with no options)
  const gone = empty || filtered;
  const list = $("#watchRows"); if(list && list.hidden !== gone) list.hidden = gone;
  const host = $("#watchScroll");
  if(!host) return;
  if(empty && readOnly()) mountEmptyState(host, "holdings", { action: holdingsOpen });     // item 28
  else if(empty) mountEmptyState(host, "watchlist", { action: () => { const b = $("#watchAdd"); if(b && typeof b.click === "function") b.click(); } });
  else if(filtered) mountEmptyState(host, "watchFiltered", { vars: { flag: flagLabel(view.filter).toLowerCase() }, compact: true,
                                                             action: () => { setFlagFilter(null); focusListStop(); } });
  else clearEmptyState(host);
}
/** Item 32 fix round 1: the filter bar under the header while the flag filter is on (any list, flat
    or with sections): "Red flags only" with the flag's colour, and Show all (#watchFilter). Under
    the header row, not in it: beside "Custom order" a chip there left the list's name no room in a
    272 px sidebar. Written when the filter changes. */
let filterShown = null;
function paintFilterChip(){
  const bar = $("#watchFilterBar"); if(!bar) return;
  const f = view.filter || "";
  if(filterShown === f) return;
  filterShown = f;
  if(bar.hidden !== !f) bar.hidden = !f;
  if(!f) return;
  const lower = flagLabel(f).toLowerCase();
  const sw = bar.querySelector(".wl-swatch"); if(sw) sw.dataset.flag = f;
  const t = bar.querySelector(".wl-fbar-t"); if(t) t.textContent = `Only ${lower} flags shown`;
  const b = $("#watchFilter");
  if(b){ b.setAttribute("aria-label", `Show all symbols (only ${lower} flags are shown)`); setTip(b, "Show every symbol of the list (List options > Show)"); }
}
/** Item 45: while the watchlist feed fails, rows still waiting for their first data stop pulsing
    (nothing is loading; the pill and the banner say why). One attribute, written on a change. */
function paintFeedDown(down){
  const w = $("#watch"); if(!w) return;
  const v = down ? "down" : "ok";
  if(w.dataset.feed !== v && (down || w.dataset.feed)) w.dataset.feed = v;
}
/** The pixel ratio changed (window moved to another screen, browser zoom): every canvas is sized
    for the new one and drawn again. */
function resizeRowCanvases(dpr){
  rowDpr = dpr;
  for(const r of rows.values()){ sizeCanvas(r, dpr); const d = wlData[r.sym]; if(d) drawSparkIfNeeded(r, d); }
}
/** The media-query event above is the trigger; this cheap comparison at every poll and repaint
    catches a change no event announced (device emulation changes the ratio without one). */
function checkDpr(){
  const dpr = currentDpr();
  if(rowDpr != null && dpr !== rowDpr) resizeRowCanvases(dpr);
}

/* ---- item 44: density and change style ---- */
/** The list's density and change style on #watch (CSS lays the rows out from them). Written only
    when they differ. */
function paintWatchStyle(){
  const w = $("#watch"); if(!w) return;
  const d = normDensity(state.density), c = normChangeStyle(state.changeStyle);
  if(w.dataset.density !== d) w.dataset.density = d;
  if(w.dataset.change !== c) w.dataset.change = c;
  // item 32: the fourth column (its grid column / its place on the name line), a sorted list (no
  // drag handles: the order made by hand is not what is shown) and a list with sections
  // (each attribute present only while it applies: app.css selects on presence)
  const mark = (k, v) => { if(v){ if(w.dataset[k] !== v) w.dataset[k] = v; } else if(w.dataset[k] !== undefined) delete w.dataset[k]; };
  mark("col4", view.column || "");
  mark("sorted", view.sort ? "1" : "");
  mark("sections", sectioned() ? "1" : "");
  mark("auto", readOnly() ? "1" : "");               // item 28: Holdings (no add row, handles, ✕, section edits)
}
/** Show state.density / state.changeStyle (a choice here, or another tab's: main.js applyRemote).
    A new density resizes every sparkline canvas and draws it again; a change style is CSS only. */
export function applyWatchStyle(){
  paintWatchStyle();
  const d = normDensity(state.density);
  if(rowDensity != null && d !== rowDensity){
    rowDensity = d;
    for(const r of rows.values()){ sizeCanvas(r, rowDpr ?? currentDpr()); const x = wlData[r.sym]; if(x) drawSparkIfNeeded(r, x); }
  } else if(rowDensity == null) rowDensity = d;
}
/** Choose the rows' density ("comfortable" | "compact"), saved in settings.density. */
export function setDensity(id){
  const d = normDensity(id);
  if(d === normDensity(state.density)) return;
  state.density = d; persist("watchStyle"); applyWatchStyle();
}
/** Choose how the change is shown ("text" | "pill"), saved in settings.changeStyle. */
export function setChangeStyle(id){
  const c = normChangeStyle(id);
  if(c === normChangeStyle(state.changeStyle)) return;
  state.changeStyle = c; persist("watchStyle"); applyWatchStyle();
}
/** Highlight the chart symbol's row. Item 50: that row is also the list's one Tab stop (roving
    tabindex; the other rows are reached with the arrow keys), or the first row when the chart
    symbol is not in the list. */
export function markActiveRow(sym){
  // item 32: the Tab stop is a row that is shown (the chart symbol's, else the first shown). Fix
  // round 1: never a hidden row (a folded section's, the flag filter's): with none shown the list
  // has no stop and Tab goes on to the add row
  const own = rows.get(sym)?.el;
  const stop = (own && rowShown(own) ? own : rowsShown()[0]) || null;
  for(const r of rows.values()){
    const on = r.sym === sym;
    if(r.el.classList.contains("active") !== on) r.el.classList.toggle("active", on);
    if(r.el.getAttribute("aria-selected") !== (on ? "true" : "false")) r.el.setAttribute("aria-selected", on ? "true" : "false");   // item 46
    const t = r.el === stop ? 0 : -1;
    if(r.el.tabIndex !== t) r.el.tabIndex = t;
  }
}
/** Item 46: remove `sym` from the watchlist (a row's ✕, or Delete on a focused row), saved, with
    an Undo toast that puts it back where it was. `focusNext`: keyboard focus goes to the row that
    took its place (else the one before it; the + button when the list is now empty).
    Fix round 1: removals made while the Undo toast is still shown join it (one toast, the newest,
    names them all), and its Undo puts every one of them back at its own index (the latest first,
    so the earlier indexes hold again); focus goes to the first one removed. */
let removed = null;                      // {toast, items: [{sym, i, list, secId, index, flag}]} while the Undo toast is shown
export function removeFromWatch(sym, { focusNext = false } = {}){
  const i = state.watch.indexOf(sym);
  if(i < 0) return false;
  if(readOnly()) return refuseReadOnly();               // item 28: Holdings
  const shown = rowsShown(), at = shown.findIndex(e => e.dataset.sym === sym);
  // item 32: with sections it leaves its section (Undo puts it back there, at its place); its flag
  // goes with it (and comes back with Undo)
  const list = curList(), flag = list ? flagOf(list, sym) : null;
  if(flag) setFlag(list, sym, null);
  let item;
  if(list && !isFlat(list)){
    const where = removeSymbol(list, sym);
    item = { sym, i, list: list.id, secId: where?.secId ?? null, index: where?.index ?? 0, flag };
    saveList(list);
  } else {
    item = { sym, i, list: list?.id ?? null, secId: list?.sections?.[0]?.id ?? null, index: i, flag };
    state.watch = state.watch.filter(s => s !== sym); persist("watch");
  }
  renderWatchRows();
  if(focusNext){
    const left = rowsShown();
    (left[Math.min(at, left.length - 1)] || watchFocusTarget())?.focus?.();
  }
  const batch = removed && removed.toast && removed.toast.isConnected ? removed : { toast: null, items: [] };
  batch.items.push(item);
  removed = batch;
  const syms = batch.items.map(x => x.sym);
  const msg = syms.length === 1 ? `${sym} removed from the watchlist`
            : syms.length <= 3 ? `${syms.join(", ")} removed from the watchlist`
            : `${syms.length} symbols removed from the watchlist`;
  batch.toast = toast(msg, 10000, { id: "watch-remove", action: { label: "Undo", run: () => {
    if(removed === batch) removed = null;
    if(!undoRemovals(batch.items)) return;
    rows.get(batch.items.find(x => rows.has(x.sym))?.sym)?.el?.focus?.();
  } } });
  return true;
}
/** Item 32: put removed symbols back (the latest first, so the earlier places hold again): into
    their list and section at their index (a list that is no longer the active one is edited in the
    document), with their flag. True when the active list changed. */
function undoRemovals(items){
  const d = getDoc(), cur = curList();
  let active = false, other = false;
  const w = state.watch.slice();
  for(const x of items.slice().reverse()){
    const l = d && x.list ? d.watchlists.find(v => v.id === x.list) || null : null;
    if(l && l !== cur){ if(insertSymbol(l, x.sym, x.secId, x.index)) other = true; }
    else if(l && !isFlat(l)){ if(insertSymbol(l, x.sym, x.secId, x.index)) active = true; }
    else if(!w.includes(x.sym)){ w.splice(Math.min(x.i, w.length), 0, x.sym); active = true; }
    if(l && x.flag) setFlag(l, x.sym, x.flag);
  }
  if(!active){ if(other) commit(); return false; }
  if(cur && !isFlat(cur)) saveList(cur); else { state.watch = w; persist("watch"); }
  renderWatchRows(); refreshWatchlist({ listChanged: true });
  return true;
}
/** Item 50: keyboard row navigation and prefetch on intent, delegated on the list. Item 51: the
    row clicks are delegated here too (a row's ✕ removes it, anywhere else loads it), so no row
    carries a listener of its own. Item 32 extends the keys (Space, Alt+arrows across sections, the
    row's menu) and the clicks (a section's header folds it; its buttons add, rename, remove).
    - ArrowDown / ArrowUp / Home / End on a focused row: the chart switches to that row inside the
      keydown handler (a view seen before is painted from memory there), then focus follows it, and
      once focus rests PREFETCH_DELAY_MS on it the row ahead is prefetched (switching.js navAhead:
      the next row in the direction of travel, or at the first / last row the only neighbour there
      is: after Home the second row, after End the one before last). An auto-repeating key
      (KeyboardEvent.repeat) tells the load so, and its request waits until the key rests (fix
      round 1). Enter loads the focused row. Item 32: Space goes to the next row (Shift+Space the
      previous), wrapping at the ends, the same way. Only rows shown are walked (a folded section's
      and the ones the flag filter hides are skipped).
    - Keyboard focus that arrives in the list (Tab, Shift+Tab) lands on the chart symbol's row (the
      roving Tab stop): its neighbour (switching.js navAhead: the row below, or above on the last
      row) is prefetched once focus rests PREFETCH_DELAY_MS there (fix round 1; prefetching the
      row itself would only skip it, it is the view on screen). Focus on any other row prefetches
      that row at once (Enter would load it). A row the pointer rests on for PREFETCH_DELAY_MS is
      prefetched too. Leaving the row (pointer) or the list (focus) cancels it. */
export function initWatchNav(){
  const host = $("#watchRows");
  const rowOf = t => t && t.closest ? t.closest(".wrow") : null;
  const rowsNow = rowsShown;
  let hovered = null;
  let moving = false;                    // the arrow handler is moving focus (it wants the row ahead itself)
  host.addEventListener("click", e => {
    // item 32: a section's header (its buttons, or anywhere else on it: fold / unfold)
    const head = e.target.closest?.(".wsec-h");
    if(head){ sectionHeadClick(head, e); return; }
    const row = rowOf(e.target); if(!row) return;
    const sym = row.dataset.sym;
    if(e.target.closest(".wx")){ removeFromWatch(sym); return; }      // item 46: with an Undo toast
    if(e.target.closest(".wbell")){ rowBell?.(sym); return; }        // item 30: the alert dialog for it
    if(e.target.closest(".wmore")){                 // item 32: the row's menu, under its ⋯
      const b = e.target.closest(".wmore");
      rowMenu?.(sym, { anchor: { getBoundingClientRect: () => b.getBoundingClientRect(), getAttribute: () => null }, returnTo: row });
      return;
    }
    if(e.target.closest(".wgrip")) return;      // item 44: the handle reorders (its pointer is captured), it does not load
    setSymbol(sym, { t0: e.timeStamp });
  });
  host.addEventListener("dblclick", e => {
    const t = e.target.closest?.(".wsec-t"), head = t && t.closest(".wsec-h");
    if(head) startRenameSection(head.parentNode?.dataset?.sec);
  });
  // item 32: the row's menu by the pointer's other button
  host.addEventListener("contextmenu", e => {
    const row = rowOf(e.target);
    if(!row || !rowMenu) return;
    e.preventDefault();
    rowMenu(row.dataset.sym, { x: e.clientX, y: e.clientY, returnTo: row });
  });
  // item 44: drag a row by its handle to reorder the list (item 32: into another section too)
  host.addEventListener("pointerdown", e => { const g = e.target.closest?.(".wgrip"); if(g) startReorder(host, rowOf(g), e); });
  host.addEventListener("pointermove", e => moveReorder(host, e));
  for(const t of ["pointerup", "pointercancel", "lostpointercapture"]) host.addEventListener(t, e => endReorder(host, e.type !== "pointercancel"));
  host.addEventListener("pointerover", e => {
    const row = rowOf(e.target);
    if(row === hovered) return;
    hovered = row;
    if(row) prepareTip(row);                  // item 13: its tooltip, from the quote held now
    if(row) prefetchSymbol("pointer", row.dataset.sym, PREFETCH_DELAY_MS);
    else prefetchDrop("pointer");
  });
  host.addEventListener("pointerleave", () => { hovered = null; prefetchDrop("pointer"); });
  host.addEventListener("focusin", e => {
    const row = rowOf(e.target);
    if(row && e.target === row) prepareTip(row);              // item 13

    // a click focuses the row too (and loads it): only keyboard focus is an intent of its own
    if(moving || !row || !row.matches(":focus-visible")) return;
    if(row.dataset.sym !== state.symbol){ prefetchSymbol("keys", row.dataset.sym, 0); return; }
    const rows = rowsNow(), j = rows.indexOf(row), k = navAhead(j, j, rows.length);
    if(k != null) prefetchSymbol("keys", rows[k].dataset.sym, PREFETCH_DELAY_MS);
  });
  host.addEventListener("focusout", e => { if(!host.contains(e.relatedTarget)) prefetchDrop("keys"); });
  host.addEventListener("keydown", e => {
    const row = rowOf(e.target);
    // item 44: Alt+ArrowUp / Alt+ArrowDown move the focused row (the handle's keyboard alternative);
    // item 32: past a section's edge into the next section
    if(row && e.target === row && e.altKey && !e.ctrlKey && !e.metaKey && (e.key === "ArrowUp" || e.key === "ArrowDown")){
      e.preventDefault();
      stepRow(row, e.key === "ArrowUp" ? -1 : 1);
      return;
    }
    if(!row || e.target !== row || e.ctrlKey || e.metaKey || e.altKey) return;
    // item 32: the row's menu (Shift+F10, the menu key)
    if(e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")){
      e.preventDefault();
      rowMenu?.(row.dataset.sym, { anchor: row, returnTo: row });
      return;
    }
    if(e.key === "Enter"){ e.preventDefault(); setSymbol(row.dataset.sym, { t0: e.timeStamp }); return; }
    // item 46: Delete (or Backspace) removes the focused row, with an Undo toast; focus moves on.
    // Fix round 1: a held key's auto-repeat removes nothing more (it would empty the list row by row)
    if(e.key === "Delete" || e.key === "Backspace"){
      e.preventDefault();
      if(!e.repeat) removeFromWatch(row.dataset.sym, { focusNext: true });
      return;
    }
    const rows = rowsNow(), i = rows.indexOf(row), n = rows.length;
    // item 32: Space cycles to the next row (Shift+Space the previous), wrapping at the ends
    const space = e.key === " " || e.key === "Spacebar";
    let j = null;
    if(space){ e.preventDefault(); if(i < 0 || n < 2) return; j = (i + (e.shiftKey ? -1 : 1) + n) % n; }
    else j = navTarget(i, n, e.key);
    if(j == null) return;
    e.preventDefault();
    const to = rows[j];
    // the paint happens here, before focus moves; a held key's request waits until it rests
    setSymbol(to.dataset.sym, { t0: e.timeStamp, repeat: e.repeat });
    moving = true;
    try{ to.focus(); }finally{ moving = false; }      // scrolls the row into view
    const k = space ? (n > 2 ? (j + (e.shiftKey ? -1 : 1) + n) % n : null) : navAhead(i, j, n);
    if(k != null) prefetchSymbol("keys", rows[k].dataset.sym, PREFETCH_DELAY_MS);
    else prefetchDrop("keys");
  });
  // item 32: the column header's sort buttons (a toolbar: Left / Right / Home / End move, one Tab stop)
  const cols = $("#watchCols");
  if(cols){
    cols.addEventListener("click", e => {
      const b = e.target.closest?.(".wsort"); if(!b || !b.dataset.key) return;
      setWatchSort(nextSort(view.sort, b.dataset.key));
    });
    cols.addEventListener("keydown", e => {
      const b = e.target.closest?.(".wsort"); if(!b) return;
      const btns = [...cols.querySelectorAll(".wsort")].filter(x => !x.hidden), i = btns.indexOf(b);
      const j = e.key === "ArrowRight" ? (i + 1) % btns.length : e.key === "ArrowLeft" ? (i - 1 + btns.length) % btns.length
              : e.key === "Home" ? 0 : e.key === "End" ? btns.length - 1 : null;
      if(j == null) return;
      e.preventDefault();
      btns.forEach((x, k) => { x.tabIndex = k === j ? 0 : -1; });
      btns[j].focus();
    });
  }
  $("#watchCustom")?.addEventListener("click", () => {
    setWatchSort(null);
    // focus to the list's stop (the button it was on goes)
    focusListStop();
  });
  // fix round 1: the filter chip shows every symbol again (focus as for Custom order)
  $("#watchFilter")?.addEventListener("click", () => { setFlagFilter(null); focusListStop(); });
}
/** Item 40: the chart goes to the next row shown (dir 1) or the previous one (-1), wrapping, as Space does on
    a row (a folded section's rows and the ones the flag filter hides are skipped). Keyboard focus on a row
    follows; otherwise it stays where it is and the row is scrolled into view. `repeat`: a held key. Returns
    the symbol, or null with no row to go to. */
export function stepWatchSymbol(dir, { t0, repeat = false } = {}){
  const list = rowsShown(), n = list.length;
  if(!n) return null;
  const i = list.findIndex(r => r.dataset.sym === state.symbol);
  if(i >= 0 && n < 2) return null;
  const j = i < 0 ? (dir > 0 ? 0 : n - 1) : (i + dir + n) % n, to = list[j];
  const a = document.activeElement, host = $("#watchRows"), onRow = !!a && !!host && host.contains(a);
  setSymbol(to.dataset.sym, { t0, repeat });
  if(onRow) to.focus(); else to.scrollIntoView?.({ block: "nearest" });
  const k = (j + dir + n) % n;
  if(n > 2) prefetchSymbol("keys", list[k].dataset.sym, PREFETCH_DELAY_MS); else prefetchDrop("keys");
  return to.dataset.sym;
}
/* ---- item 32: moving rows, sections ---- */
/** The rows shown per section, for stepTarget / the drop slots. */
const shownPerSection = () => shownNow.map(s => ({ id: s.id, syms: s.shown, all: s.syms, collapsed: s.collapsed }));
const sortedHint = () => `The list is sorted by ${SORT_LABELS[view.sort.key].toLowerCase()}: choose "Custom order" (in the list's header) to move rows by hand.`;
/** Alt+ArrowUp / Alt+ArrowDown on `row`: one place up / down among the rows shown, across a
    section's edge into the next section (a folded one unfolds). Not while the list is sorted. */
function stepRow(row, dir){
  if(view.sort){ toast(sortedHint(), 4000, { id: "watch-sorted" }); return false; }
  const sym = row.dataset.sym;
  const t = stepTarget(shownPerSection(), sym, dir);
  if(!t) return false;
  const ok = moveRowTo(sym, t.secId, t.before, { expand: true });
  row.focus();
  return ok;
}
/** Move `sym` into section `secId` before `before` (null: its end) and save. A flat list moves it
    in state.watch. `expand`: a folded target section unfolds (a keyboard move; a drop onto a folded
    header files it away). */
function moveRowTo(sym, secId, before, { expand = false } = {}){
  if(readOnly()) return refuseReadOnly();               // item 28: Holdings
  const list = curList();
  if(list && !isFlat(list)){
    const sec = sectionOf(list, secId);
    const unfold = expand && sec && sec.collapsed;
    if(unfold) sec.collapsed = false;
    if(!moveSymbol(list, sym, secId, before) && !unfold) return false;
    saveList(list);
  } else {
    const w = state.watch.filter(s => s !== sym);
    let i = before == null ? -1 : w.indexOf(before);
    if(i < 0) i = w.length;
    w.splice(i, 0, sym);
    if(w.join() === state.watch.join()) return false;
    state.watch = w; persist("watch");
  }
  renderWatchRows();
  return true;
}
/** A click on a section's header: its + (add a symbol into it: watchlists.js), ✎ (rename), ✕
    (remove), or anywhere else: fold / unfold. */
let sectionAdd = null;
export function setSectionAdder(fn){ sectionAdd = typeof fn === "function" ? fn : null; }
function sectionHeadClick(head, e){
  if(e.target.closest("input")) return;               // the rename box
  const id = head.parentNode?.dataset?.sec; if(!id) return;
  if(e.target.closest(".wsec-add")){ sectionAdd?.(id); return; }
  if(e.target.closest(".wsec-ren")){ startRenameSection(id); return; }
  if(e.target.closest(".wsec-x")){ deleteSection(id); return; }
  toggleSection(id);
}
/** Fold (or unfold) section `id`; `on` true / false, or toggle. Saved. A focused row inside it
    gives its focus to the list's Tab stop. */
export function toggleSection(id, on){
  const list = curList(), sec = list ? sectionOf(list, id) : null;
  if(!sec) return false;
  const want = on == null ? !sec.collapsed : !!on;
  const x = secEls.get(id), act = typeof document !== "undefined" ? document.activeElement : null;
  const inside = !!(x && act && x.el.contains(act));
  if(!setCollapsed(list, id, want)) return false;
  commit();
  renderWatchRows();
  if(inside && want) focusListStop();
  return true;
}
/** A new section in the active list (a flat list's own section gets a name first); its name box
    opens. Returns its id. */
export function newSection(name = "New section", { rename = true } = {}){
  const list = curList(); if(!list) return null;
  if(readOnly()){ refuseReadOnly(); return null; }      // item 28: Holdings
  const sec = addSection(list, name);
  saveList(list); renderWatchRows();
  if(rename) startRenameSection(sec.id);
  return sec.id;
}
/** Remove section `id` (its symbols join the one above), saved, with an Undo toast. */
export function deleteSection(id){
  const list = curList(), sec = list ? sectionOf(list, id) : null;
  if(!sec) return false;
  if(readOnly()) return refuseReadOnly();               // item 28: Holdings
  const before = JSON.parse(JSON.stringify(list.sections)), name = sec.name || "Untitled";
  const i = list.sections.indexOf(sec);
  if(!removeSection(list, id)){ toast("A list keeps at least one section."); return false; }
  const into = list.sections[Math.max(0, i - 1)];
  saveList(list); renderWatchRows();
  const listId = list.id;
  toast(sec.symbols.length ? `Section "${name}" removed; its symbols moved to "${into.name || "the list"}"` : `Section "${name}" removed`, 10000,
        { id: "watch-section", action: { label: "Undo", run: () => {
    const d = getDoc(), l = d?.watchlists.find(w => w.id === listId);
    if(!l) return;
    l.sections = before;
    if(l === curList()) saveList(l); else commit();
    renderWatchRows();
  } } });
  return true;
}
/** The inline name box of section `id` (Enter or leaving it saves, Escape cancels). Fix round 1:
    the name is saved into the document as it is when the box is left (another window's save
    merged meanwhile replaces it: sync.js), finding the list and the section by their ids. */
export function startRenameSection(id){
  const x = id ? secEls.get(id) : null, list = curList(), sec = list && id ? sectionOf(list, id) : null;
  if(!x || !sec || x.head.querySelector("input")) return false;
  if(readOnly()) return refuseReadOnly();               // item 28: Holdings
  const listId = list.id;
  const inp = document.createElement("input");
  inp.type = "text"; inp.className = "wsec-in"; inp.value = sec.name; inp.maxLength = 40;
  inp.setAttribute("aria-label", "Section name"); inp.setAttribute("autocomplete", "off");
  x.n.hidden = true;
  x.head.insertBefore(inp, x.count);
  let done = false;
  const finish = save => {
    if(done) return; done = true;
    const had = typeof document !== "undefined" && document.activeElement === inp;
    inp.remove(); x.n.hidden = false;
    const l = listOf(getDoc(), listId);
    if(save && l && renameSection(l, id, inp.value)){ commit(); renderWatchRows(); }
    if(had) focusListStop();
  };
  inp.addEventListener("keydown", e => {
    e.stopPropagation();
    if(e.key === "Enter"){ e.preventDefault(); finish(true); }
    else if(e.key === "Escape"){ e.preventDefault(); finish(false); }
  });
  inp.addEventListener("blur", () => finish(true));
  inp.focus(); inp.select?.();
  return true;
}
/** Move `sym` into section `secId` of the active list (the row's menu), at its end. */
export function moveToSection(sym, secId){ return moveRowTo(sym, secId, null); }
/** The list's sort (null: Custom, the order made by hand), saved with the list. */
export function setWatchSort(sort){
  const list = curList(), s = normSort(sort);
  if(!list) return false;
  if(JSON.stringify(normSort(list.sort)) === JSON.stringify(s)) return false;
  list.sort = s; commit();
  renderWatchRows();
  return true;
}
/** The list's fourth column (watchlists-model.js FOURTH ids, or null), saved with the list. A sort by
    the column given up goes back to Custom. */
export function setWatchColumn(id){
  const list = curList(), c = normColumn(id);
  if(!list || normColumn(list.column) === c) return false;
  if(normSort(list.sort) && list.sort.key === normColumn(list.column)) list.sort = null;
  list.column = c; commit();
  renderWatchRows();
  return true;
}
/** Show only the rows flagged `id` (null: every row), saved with the list. */
export function setFlagFilter(id){
  const list = curList(), f = normFlag(id);
  if(!list || normFlag(list.flagFilter) === f) return false;
  list.flagFilter = f; commit();
  renderWatchRows();
  return true;
}
/** Flag `sym` with colour `id` (null: none), saved with the list. */
export function setRowFlag(sym, id){
  const list = curList();
  if(!list || !setFlag(list, sym, id)) return false;
  commit();
  renderWatchRows();
  return true;
}
/* ---- item 44: reordering by the handle ----
   Pointer drag on a row's handle: the gaps between the rows shown are measured once at the start
   (item 32: per section, with a folded or empty section's header as one more place), an insertion
   line follows the pointer to the nearest gap (watchlists-model.js nearestSlot), and the drop moves
   the symbol (into another section too), saves the list and lets the keyed rows move only that
   row. A cancelled pointer leaves the order as it was. Not while the list is sorted. */
const reorder = { drag: null };
/** Move the symbol at index `from` of the list to insertion index `to` (0..n) and save. */
export function reorderWatch(from, to){
  if(readOnly()) return refuseReadOnly();               // item 28: Holdings
  if(sectioned()){
    // item 32: the indexes of state.watch (the sections in order); the target is the section of the
    // symbol it is dropped before (the end: the last section)
    const sym = state.watch[from], before = state.watch[to] ?? null, list = curList();
    if(sym == null || !(to >= 0 && to <= state.watch.length) || before === sym) return false;
    const lay = listLayout(list, state.watch);
    const sec = before == null ? lay.sections[lay.sections.length - 1] : lay.sections.find(s => s.syms.includes(before));
    return moveRowTo(sym, sec.id, before);
  }
  const next = moveTo(state.watch, from, to);
  if(next.join() === state.watch.join()) return false;
  state.watch = next; persist("watch"); renderWatchRows();
  return true;
}
/** The drop places of a drag: [{y (where the pointer is nearest to it), line (where the line is
    drawn), secId, before}], in #watchRows' own coordinates. */
function dragSlots(host){
  const hr = host.getBoundingClientRect(), rel = v => v - hr.top, out = [];
  for(const s of shownPerSection()){
    const x = secEls.get(s.id);
    if(x && (s.collapsed || !s.syms.length)){
      const h = x.head.getBoundingClientRect();
      out.push({ y: rel(h.top + h.height / 2), line: rel(h.bottom), secId: s.id, before: null });
      continue;
    }
    const els = s.syms.map(sym => rows.get(sym)?.el).filter(Boolean);
    els.forEach((el, i) => { const r = el.getBoundingClientRect(); out.push({ y: rel(r.top), line: rel(r.top), secId: s.id, before: s.syms[i] }); });
    if(els.length){ const r = els[els.length - 1].getBoundingClientRect(); out.push({ y: rel(r.bottom), line: rel(r.bottom), secId: s.id, before: null }); }
  }
  return out;
}
/** Dropping `sym` at `slot` changes nothing (just above or below itself). */
function dropIsNoop(sym, slot){
  const sec = shownNow.find(s => s.id === slot.secId);
  const i = sec ? sec.shown.indexOf(sym) : -1;
  return i >= 0 && (slot.before === sym || slot.before === (sec.shown[i + 1] ?? null));
}
function startReorder(host, row, e){
  if(!row || reorder.drag || e.button > 0) return;
  if(view.sort) return;                  // item 32: sorted: the order shown is not the one made by hand
  if(readOnly()) return;                 // item 28: Holdings (its handles are hidden too)
  const sym = row.dataset.sym;
  if(!state.watch.includes(sym)) return;
  e.preventDefault();
  try{ e.target.setPointerCapture?.(e.pointerId); }catch(err){}
  let line = host.querySelector(".wdrop");
  if(!line){ line = document.createElement("div"); line.className = "wdrop"; line.setAttribute("aria-hidden", "true"); host.append(line); }
  reorder.drag = { row, sym, slots: dragSlots(host), line, slot: null, id: e.pointerId, moved: false };
  row.classList.add("dragging"); host.classList.add("reordering");
  placeDropLine(host, e.clientY);
}
function placeDropLine(host, clientY){
  const d = reorder.drag; if(!d) return;
  const hr = host.getBoundingClientRect(), y = clientY - hr.top;
  d.slot = nearestSlot(d.slots, y);
  if(!d.slot){ d.line.classList.remove("on"); return; }
  d.line.style.transform = `translateY(${Math.round(d.slot.line - 1)}px)`;
  d.line.classList.toggle("on", !dropIsNoop(d.sym, d.slot));
}
function moveReorder(host, e){
  const d = reorder.drag;
  if(!d || (d.id != null && e.pointerId != null && e.pointerId !== d.id)) return;
  d.moved = true;
  placeDropLine(host, e.clientY);
}
function endReorder(host, drop){
  const d = reorder.drag; if(!d) return;
  reorder.drag = null;
  d.row.classList.remove("dragging"); host.classList.remove("reordering");
  d.line.classList.remove("on");
  if(drop && d.moved && d.slot && !dropIsNoop(d.sym, d.slot)) moveRowTo(d.sym, d.slot.secId, d.slot.before);
}

const FLASH = ["flash-up", "flash-dn", "flash-up2", "flash-dn2"];
/** Paint `sym`'s row from wlData: only the cells whose text or class changed are written, and the
    sparkline is drawn only when what it shows changed. */
export function paintWatchRow(sym){
  const d = wlData[sym]; if(!d) return;
  const r = rows.get(sym); if(!r) return;
  watchStats.paints++;
  const p = rowPlan(r.shown, d), s = r.shown;
  // item 44: the first data ends the skeleton (and a "No data" note a symbol had before, with its
  // tooltip: item 45)
  if(r.skel || r.noData){
    if(r.noData && !p.name){ r.wname.textContent = ""; setTip(r.el, ""); }
    r.skel = r.noData = false; r.el.classList.remove("skel", "nodata");
  }
  if(p.price){ r.wp.textContent = p.cells.price; s.price = p.cells.price; }
  if(p.chg){ r.wc.textContent = p.cells.chg; s.chg = p.cells.chg; }
  if(p.cls){ r.wc.className = "wc num" + (p.cells.cls ? " " + p.cells.cls : ""); s.cls = p.cells.cls; }
  if(p.name){ r.wname.textContent = p.cells.name; s.name = p.cells.name; }
  // item 13: the extended-hours move and the delay clock, each written only when it changes
  if(p.ext){
    const x = p.cells.ext;
    r.ext.hidden = !x;
    r.extV.textContent = x ? `${x.label} ${x.value}` : "";
    r.extSr.textContent = x ? `${x.long} ${x.value}` : "";
    s.ext = x ? x.key : "";
  }
  if(p.delay){
    const m = p.cells.delay;
    r.clk.hidden = !m;
    r.clkSr.textContent = m ? `, delayed ${m} min` : "";
    s.delay = m;
  }
  // item 32: the fourth column's cell (its label shows on a comfortable row's name line; an unknown
  // value there shows nothing, in a compact row's column "—"); its words only while it shows
  if(p.c4){
    const c = p.cells.c4, unk = !!c && d.c4?.v == null;
    r.c4.hidden = !c;
    r.c4.className = "w4" + (unk ? " unk" : "");
    r.c4L.textContent = c ? c.label : "";
    r.c4V.textContent = c ? c.text : "";
    r.c4V.className = "w4-v num" + (c && c.cls ? " " + c.cls : "");
    r.c4Sr.textContent = c && !unk ? c.sr : "";
    s.c4 = c ? c.key : "";
  }
  if(tipRow === r.el) setTip(r.el, tipText(r.sym));      // the tooltip shown (or about to be) follows
  s.value = d.price;
  if(p.flash){
    // item 51: restart the flash by alternating two identical animations (flash-up / flash-up2), as
    // quote.js does, instead of forcing a layout per row (`void row.offsetWidth`)
    r.flashAlt = !r.flashAlt;
    r.el.classList.remove(...FLASH);
    r.el.classList.add((p.flash === "up" ? "flash-up" : "flash-dn") + (r.flashAlt ? "2" : ""));
  }
  drawSparkIfNeeded(r, d);
}
/** Item 44: Yahoo had no data for `sym` (refreshWatchlist): a row still waiting for its first
    data leaves its skeleton and says so. Item 45: with a remove hint: "No data · remove?" in dim
    text (compact rows: "No data" in the change cell), its ✕ shown at rest (not only on hover), and
    a tooltip saying why. Written once (a later poll with still no data writes nothing). */
export const NO_DATA_NOTE = "No data · remove?";
const noDataTip = sym => `${sym}: Yahoo Finance has no data for this symbol (mistyped, renamed or delisted?). Remove it with ✕.`;
/* Item 13: a row's tooltip (watch-model.js rowTip: day range, volume, relative volume, the
   extended-hours trade, the delay) is written when the pointer comes onto the row or keyboard
   focus reaches it (initWatchNav), and again at each paint of that one row while it is the one
   pointed at or focused. So a poll that only moves the volume writes nothing on the other rows. */
let tipRow = null;
function tipText(sym){
  const r = rows.get(sym);
  if(r && r.noData) return noDataTip(sym);
  // fix round 1: beside a spark price, a quote held from before the crumb was lost speaks for the
  // row only while it is recent (watch-model.js tipQuote); fix round 2: so it does on the chart
  // symbol's row while quotes are unavailable (quote-store.js quoteSpeaks)
  const held = heldQuote(sym), now = Date.now();
  const q = tipQuote(wlData[sym] || null, held, now, quoteSpeaks(held, now));
  const zone = zoneFor(state.timezone, { exchangeTimezoneName: q?.exchangeTimezoneName });
  // item 32: the flag in words (its stripe is not the only sign of it)
  const list = curList(), f = list ? flagOf(list, sym) : null;
  return rowTip(sym, wlData[sym] || null, q, ts => hhmmText(ts, zone)) + (f ? `\nFlag: ${flagLabel(f)}` : "");
}
function prepareTip(el){
  tipRow = el || null;
  if(el && el.dataset && el.dataset.sym) setTip(el, tipText(el.dataset.sym));
}
/** Item 22 fix round 1: Yahoo has no data for `sym` (member or registered symbol): noted, and when
    the mark is new the row listeners are told, so a strip chip (or a Markets row) that waits for
    its quote says "no data" at once (a registered symbol has no row of its own to repaint). */
function noteNoData(sym){
  if(noData.has(sym)) return;
  noData.add(sym);
  tellRow(sym);
}
function markNoData(sym){
  const r = rows.get(sym); if(!r || !r.skel) return;
  r.skel = false; r.noData = true;
  r.el.classList.remove("skel"); r.el.classList.add("nodata");
  r.wname.textContent = NO_DATA_NOTE; r.shown.name = "";
  setTip(r.el, noDataTip(sym));
}
function drawSparkIfNeeded(r, d){
  const next = sparkState(d, sparkColors(), rowDpr ?? currentDpr(), r.size || sparkSize(state.density));
  if(!sparkNeedsDraw(r.spark, next)) return;
  drawSpark(r.cv, next);
  r.spark = next;
}
/** The one function that draws a sparkline (counted in watchStats.sparkDraws). Item 44: a soft
    area under the line (its colour at --spark-fill-alpha at the line's highest point, fading to
    nothing at the bottom), the previous-close baseline (dashed), then the line. */
function drawSpark(cv, sp){
  watchStats.sparkDraws++;
  const dpr = sp.dpr, W = sp.w, H = sp.h, ctx = cv.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
  if(sp.closes.length < 2) return;
  const g = sparkGeometry(sp.closes, sp.prev, W, H), pts = g.points;
  const fill = sp.up ? sp.colors.fillUp : sp.colors.fillDown;
  if(fill && typeof ctx.createLinearGradient === "function"){
    const grad = ctx.createLinearGradient(0, g.top, 0, H);
    grad.addColorStop(0, fill); grad.addColorStop(1, withAlpha(fill, 0));
    ctx.fillStyle = grad; ctx.beginPath();
    pts.forEach(([x, y], i) => { i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    ctx.lineTo(pts[pts.length - 1][0], H); ctx.lineTo(pts[0][0], H); ctx.closePath(); ctx.fill();
  }
  if(g.base != null){ ctx.strokeStyle = sp.colors.base; ctx.lineWidth = 1; ctx.setLineDash([2, 2]); ctx.beginPath();
    ctx.moveTo(0, g.base); ctx.lineTo(W, g.base); ctx.stroke(); ctx.setLineDash([]); }
  ctx.strokeStyle = sp.up ? sp.colors.up : sp.colors.down; ctx.lineWidth = 1.4; ctx.beginPath();
  pts.forEach(([x, y], i) => { i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.stroke();
}
/** Item 48: repaint every row from the data already held (theme change; no request). Item 51: a
    sparkline is drawn again only if its colours differ in the new theme or scheme (item 42). */
export function repaintWatchRows(){
  checkDpr();
  for(const sym of state.watch) paintWatchRow(sym);
}
/* ---- item 13: rows from the quote store ---- */
/** Store `row` as `sym`'s data and paint it when it differs from what is on screen (sameRow: an
    unchanged poll paints nothing and draws no sparkline). */
function commitRow(sym, row){
  const prev = wlData[sym], same = sameRow(prev, row);
  wlData[sym] = row;
  if(!same){
    paintWatchRow(sym); tellRow(sym);                    // item 22: the strip shows the same figures
    // item 32: a sorted list is ordered again once the poll's paints are done, when the figure it
    // is sorted by moved (one placement per burst; an unchanged order writes nothing)
    if(view.sort && sortFigure(prev, view.sort.key) !== sortFigure(row, view.sort.key)) resortSoon();
  }
}
const sortFigure = (d, key) => !d ? null : key === "last" ? d.price ?? null : key === "chg" ? d.chg ?? null
                                : key === "sym" ? null : d.c4?.v ?? null;
let resortQueued = false;
function resortSoon(){
  if(resortQueued) return;
  resortQueued = true;
  queueMicrotask(() => {
    resortQueued = false;
    if(reorder.drag || !view.sort) return;
    placeRows($("#watchRows"), curList());
    markActiveRow(state.symbol);
  });
}
/** The chart meta on screen is `sym`'s (mid-load it is still the previous symbol's). */
const chartMetaOf = sym => !!state.meta && K(state.meta.symbol) === K(sym) && K(state.symbol) === K(sym);
/** The chart symbol's row shows the header's figures (quote.js headerFigures: the newer of the
    chart meta and the quote held), so the header price and the active row's are always the same
    text. Called with every header repaint (loader.js: a load, a cached paint, a live tick) and
    when a quote for it arrives. Its sparkline, extended-hours move and delay are kept / come from
    the quote. Fix round 2: the move only while that quote speaks (quote-store.js quoteSpeaks:
    while quotes are unavailable, a quote fetched before then for QUOTE_RECENT_MS), by the rule
    the header's extended-hours line follows, so an old session's "AH +x%" never stays on the
    active row (or under the header's price) while the other rows drop it. */
export function paintChartRow(){
  paintChartRowOnly();
  tellRow(state.symbol);                 // item 22: the header's figures were repainted (the strip's chart symbol)
}
function paintChartRowOnly(){
  const sym = state.symbol;
  if(!rows.has(sym) || !chartMetaOf(sym)) return;
  const f = headerFigures();
  if(!f || !Number.isFinite(f.price)) return;
  const cur = wlData[sym] || null, held = heldQuote(sym), qr = held ? quoteRow(held.q) : null;
  const ext = qr ? (quoteSpeaks(held, Date.now()) ? qr.ext : null) : cur?.ext ?? null;
  const row = { closes: cur?.closes || [], prev: cur?.prev ?? null, at: cur?.at ?? null,
                price: f.price, chg: Number.isFinite(f.pct) ? f.pct : cur?.chg ?? null, prec: f.prec, priceAt: f.at ?? null,
                name: state.meta.shortName || qr?.name || cur?.name || "", ext,
                delay: qr ? qr.delay : cur?.delay ?? 0, src: "chart" };
  row.c4 = col4(sym, held && quoteSpeaks(held, Date.now()) ? held.q : null, row.price, ext);   // item 32
  commitRow(sym, row);
}
/** A quote for member `sym` is in the store: its row takes the quote's figures, unless it shows a
    newer price already (newerPrice by Yahoo's times; e.g. the chart's live tick while it was the
    chart symbol). The chart symbol's row follows the header instead. */
function applyQuote(sym){
  if(chartMetaOf(sym)){ paintChartRow(); return; }
  const held = heldQuote(sym), qr = held ? quoteRow(held.q) : null;
  if(!qr) return;
  const cur = wlData[sym] || null;
  const older = cur && cur.src !== "spark" && cur.price != null && !newerPrice(cur.priceAt, qr.priceAt);
  const row = { closes: cur?.closes || [], prev: cur?.prev ?? null, at: cur?.at ?? null,
                price: older ? cur.price : qr.price, chg: older ? cur.chg : qr.chg, prec: qr.prec,
                priceAt: older ? cur.priceAt : qr.priceAt, src: older ? cur.src : "quote",
                name: qr.name || cur?.name || "", ext: qr.ext, delay: qr.delay };
  row.c4 = col4(sym, held.q, row.price, row.ext);              // item 32
  commitRow(sym, row);
}
/** The store's listener: quotes for these symbols (upper case) were stored, from any request. */
function quotesStored(keys){
  const want = new Set(keys);
  for(const sym of rows.keys()) if(want.has(K(sym))) applyQuote(sym);
}
const listenQuotes = () => onQuotes(quotesStored, "watchlist");
listenQuotes();

const pollMode = () => normPrefs(state.prefs).polling;
/** Item 49's plan of the members now (market.js watchPlan: their sessions, cadences and the
    stream's period), each cadence scaled by the polling choice (item 47; "manual" is the
    scheduler's to handle). feed.js schedules the watchlist stream from it; fix round 1: the
    strip's carry check below reads the same stream period. */
export function watchPlanNow(now){
  const mode = pollMode();
  // item 22: the registered symbols (market strip, Markets tab) are planned as members are
  const plan = watchPlan([...state.watch, ...extraQuoteSymbols()], now, { sessionOf: s => sessions.session(s, now), delayOf: s => sessions.delayMs(s),
                                             fetchedAtOf: watchFetchedAt, noDataOf: watchNoData,
                                             periodOf: mode === "manual" ? (p => p) : (p => pollPeriod(p, mode)) });
  plan.manual = mode === "manual";
  return plan;
}
/** The chart symbol's own quote cadence in the watchlist's call: its market's watchlist cadence
    (item 49 watchCadence) scaled by the polling choice as the members' are (fix round 1: "slow"
    no longer re-asks it three times as often as a member in the same session). */
function chartQuotePeriod(sym, now){
  const p = watchCadence(sessions.session(sym, now), { now, delayMs: sessions.delayMs(sym) });
  return pollPeriod(p, pollMode()) ?? p;
}
/** The chart symbol joins the poll's quote call when it is not a member asked anyway and the
    quote held for it is due by its own cadence (chartQuotePeriod). So the header, the strip and
    the extended-hours line move at the watchlist's pace, in the same call. */
function withChartSymbol(list, now){
  const sym = state.symbol;
  if(!sym || isQuoteless(sym) || list.includes(sym) || state.watch.includes(sym)) return list;      // item 25: no quote for it
  if(extraQuoteSymbols().includes(K(sym))) return list;   // item 22: asked by its own cadence as a registered symbol
  const held = heldQuote(sym);
  if(held){
    const period = chartQuotePeriod(sym, now);
    if(now - held.at < period - Math.max(2000, 0.15 * period)) return list;
  }
  return [...list, sym];
}
/** Fix round 1 (the quote store's carrier): true while this list's polls refresh `sym`'s quote
    themselves, so the key-stats strip does not ask for it between two of them (keystats.js
    ensure). They do while the list polls (it has members, polling is not manual, quotes are
    available and the stream is not failing) for a member, and for the chart symbol riding their
    call (withChartSymbol) when the stream polls at least as often as the strip would ask (its
    own cadence, or the strip's QUOTE_MAX_AGE for the session if longer). */
function carriesQuote(sym, now){
  if(!watchHasSymbols() || priceFeed.source === "spark" || pollMode() === "manual") return false;
  if(feedHealth.stream("watch").failures) return false;
  const k = K(sym);
  // item 22: a registered symbol (market strip, Markets tab) is asked as a member is
  if(state.watch.some(s => K(s) === k) || extraQuoteSymbols().includes(k)) return true;
  if(k !== K(state.symbol) || isQuoteless(k)) return false;
  const st = sessions.session(sym, now).state;
  return watchPlanNow(now).period <= Math.max(chartQuotePeriod(sym, now), QUOTE_MAX_AGE[st] ?? QUOTE_MAX_AGE.unknown);
}
const registerCarrier = () => setQuoteCarrier(carriesQuote);
registerCarrier();
/** The members whose sparkline is due now (market.js sparkDueSymbols). */
function sparkDue(now, streamPeriod){
  // item 22: the registered symbols too, by the same rule: their spark entries draw nothing, but
  // they give the session book their regular session (a quote has no trading periods), so a
  // closed index is asked again at its open, not up to 5 min later
  const members = [...state.watch, ...extraQuoteSymbols()].map(sym => ({ sym, session: sessions.session(sym, now) }));
  return sparkDueSymbols(members, now, { sparkAtOf: watchSparkAt, delayOf: s => sessions.delayMs(s),
                                         noDataOf: watchNoData, streamPeriod });
}

/** Poll the watchlist. Timer/visibility calls are polls: they skip while the previous poll is
    still out. `{listChanged:true}` (a symbol was added) aborts that poll and asks for the new list.
    Item 49: `{symbols}` asks for those members only (feed.js: the ones whose market cadence is
    due); without it, the whole list (boot, list changes). A row whose data did not change is not
    repainted.
    Item 13: one /api/quote call (per 50 symbols) for those members and, when due, the chart symbol;
    then, when any member's sparkline is due, one /api/spark call for those (sparklines only).
    Without quotes (503 / 404) the prices come from that spark call, which then also carries the
    members asked. `opts.streamPeriod`: the stream's period (feed.js), for the sparkline tolerance. */
export function refreshWatchlist(opts = {}){
  const p = runRefresh(opts);
  running.add(p);
  const done = () => { running.delete(p); };
  p.then(done, done);
  return p;
}
async function runRefresh(opts){
  if(document.hidden) return;
  // item 22: the registered symbols (not members) are asked in the same call as the members
  const extras = extraQuoteSymbols();
  if(!state.watch.length && !extras.length) return;
  const all = [...state.watch, ...extras];
  const list = opts.symbols ? opts.symbols.filter(s => all.includes(s)) : all;
  if(!list.length) return;
  checkDpr();
  listenQuotes();                       // this copy of the module draws the page (see quote-store.js onQuotes)
  registerCarrier();
  const now = Date.now(), poll = !opts.listChanged;
  let quoted = false, missing = [];
  if(now >= priceFeed.downUntil){
    const r = await pollQuotes(list, now, poll);
    if(r.stop) return;                  // aborted, skipped, or the feed failed (recorded; the pill shows it)
    quoted = r.ok; missing = r.missing || [];
    if(quoted && r.fresh && priceFeed.owed) await askUnquoted(list, now);
  }
  const sparks = sparkDue(Date.now(), opts.streamPeriod);
  if(quoted){
    if(sparks.length) await pollSpark(sparks, { prices: false, channel: "spark", poll: true, missing });
    // a member neither answer had data for: "No data · remove?" (a row still waiting for its first data)
    for(const sym of missing) if(!wlData[sym]) markNoData(sym);
  } else {
    // no quotes: the spark closes are the prices (as before item 13), for the members asked and
    // every member whose sparkline is due, in one call on the watchlist's own channel
    const want = [...new Set([...list, ...sparks])];
    await pollSpark(want, { prices: true, channel: "watch", poll, priced: new Set(list) });
  }
}
/** Item 33 fix round 2: quotes answer again (a call for `list` just did): the polled symbols that have
    no quote yet, in one more call, whatever their cadence. */
async function askUnquoted(list, now){
  const want = [...state.watch, ...extraQuoteSymbols()].filter(s => !list.includes(s) && !heldQuote(s));
  const r = want.length ? await pollQuotes(want, now, true) : { ok: true };
  if(r.ok) priceFeed.owed = false;        // else they are asked with the next call that answers
}
/** The quote call(s) of a poll. Resolves {ok: true, missing, fresh} (members the answer had no quote
    for; fresh: no part was a copy served stale), {ok: false} (quotes unavailable: the caller uses
    spark prices) or {stop: true}. */
async function pollQuotes(list, now, poll){
  const ask = withChartSymbol(list, now);
  const settled = markPending(ask);
  const missing = [];
  let fresh = true;
  try{
    for(let i = 0; i < ask.length; i += QUOTE_MAX){
      const part = ask.slice(i, i + QUOTE_MAX);
      const ans = await fetchQuote(part, { channel: "watch", poll: poll && i === 0, unavailable: quotesUnavailable });
      const stale = ans.cache === "stale", got = Date.now(), fetched = answerAt(ans, got);
      const result = Array.isArray(ans.data?.quoteResponse?.result) ? ans.data.quoteResponse.result : [];
      paintFeedDown(stale);
      priceFeed.source = "quote";
      if(stale) fresh = false;
      // item 49: every quote tells the session book its kind, zone, delay, marketState and time
      for(const q of result) sessions.noteQuote(q, got, fetched);
      for(const sym of part){
        if(!list.includes(sym)) continue;                 // the chart symbol riding along
        // a stale copy is a feed failure: those members stay due
        if(!stale) fetchedAt.set(sym, got);
        if(pickQuote(ans.data, sym)){ if(!stale) noData.delete(sym); }
        else if(!stale){
          missing.push(sym);
          // no data at all unless its sparkline has some (a symbol with spark data but no v7 quote
          // keeps its spark price, and its sparkline stays due every 5 minutes)
          if(!(wlData[sym]?.closes?.length)) noteNoData(sym);
        }
      }
      // the shared store (via the strip's noteQuotes): its listener paints the rows, the loader's
      // the header, the strip its chips and the extended-hours line
      noteQuotes(result, got, fetched);
    }
    return { ok: true, missing, fresh };
  }catch(e){
    if(isAbortError(e)) return { stop: true };
    noteQuoteFailed(ask, e);
    if(quotesUnavailable(e)){
      priceFeed.source = "spark"; priceFeed.downUntil = Date.now() + RETRY_MS; priceFeed.owed = true;
      return { ok: false };
    }
    paintFeedDown(true);                // the feed is down (recorded on the watch channel)
    return { stop: true };
  }finally{ settled(); }
}
/** One /api/spark call (the server splits it into Yahoo's 20-symbol chunks). `prices`: the spark
    closes are the prices of the members in `priced` (no quotes), and its outcome is the watchlist
    feed's ("watch" channel); otherwise it draws the sparklines only (its own "spark" channel: a
    failure leaves the lines as they are and the feed's state alone), and gives a price only to a
    row that has none from a quote. */
async function pollSpark(syms, { prices, channel, poll, priced = new Set(), missing = [] }){
  try{
    const ans = await fetchSpark(syms, "1d", "5m", { channel, poll });
    const d = ans.data, stale = ans.cache === "stale", now = Date.now(), at = answerAt(ans, now);
    if(prices) paintFeedDown(stale);
    const entry = sym => d[sym] || (d.spark?.result||[]).find(x=>x.symbol===sym)?.response?.[0];
    const pricedNow = [];                                  // item 30: the symbols this answer priced
    if(prices && at != null) for(const sym of syms){
      const sp = priced.has(sym) ? sparkRow(entry(sym)) : null;
      if(!sp || sp.price == null) continue;
      sparkPrices.set(K(sym), { price: sp.price, chg: sp.chg, prev: sp.prev, at: sp.at, fetched: at });
      pricedNow.push(K(sym));
    }
    for(const sym of syms){
      if(!state.watch.includes(sym)){
        // item 22: a registered symbol: its session (and, while quotes are unavailable, its price
        // from the last spark close); no line is drawn for it
        if(!stale) sparkAt.set(sym, now);
        if(prices && priced.has(sym)) extraSpark(sym, entry(sym), { stale, now, at });
        else if(!stale && entry(sym)) sessions.noteSpark(sym, entry(sym), at);
        continue;
      }
      const pricing = prices && priced.has(sym);
      // a stale copy is a feed failure: those symbols stay due, and its trading periods may be old
      if(!stale){ sparkAt.set(sym, now); if(pricing) fetchedAt.set(sym, now); }
      const e = entry(sym);
      if(!e){ if(!stale && pricing){ noteNoData(sym); markNoData(sym); } continue; }
      if(!stale && (pricing || missing.includes(sym))) noData.delete(sym);
      if(!stale) sessions.noteSpark(sym, e, at);             // item 49: the regular session's start/end
      const sp = sparkRow(e);
      // item 8 (fix round 2): a stale copy (the server's last good body for this exact list, e.g. from
      // before a symbol was added and removed again) never rewinds a row that is newer on screen
      if(stale && wlData[sym] && !staleNotOlder({ lastTs: wlData[sym].at }, { lastTs: sp.at })) continue;
      if(sp.price == null) continue;
      // fix round 1 (watch-model.js sparkUpdate): without quotes a row that stopped being the chart
      // symbol takes the next spark close not older than its chart price (it kept that price for
      // good), at the precision of the last priceHint known (else fallbackHint: EURUSD=X, ^TNX 4
      // decimals); an old quote's extended-hours move is not kept beside a spark price.
      // Spark entries carry no name: the quote's or the chart load's is kept
      const chart = chartMetaOf(sym);
      const next = sparkUpdate(wlData[sym] || null, sp, { pricing, chart, fetched: at, held: heldQuote(sym), now,
                                                          hint: fallbackHint(sym), name: e.shortName });
      // item 32: the fourth column, from a held quote only while it may speak for this row (item 13's rule)
      const hq = heldQuote(sym);
      next.c4 = col4(sym, tipQuote(next, hq, now, quoteSpeaks(hq, now)), next.price, next.ext);
      commitRow(sym, next);
      if(chart) paintChartRow();                           // its price stays the header's
    }
    if(pricedNow.length) for(const fn of [...sparkPriceListeners.values()]){ try{ fn(pricedNow); }catch(e){ /* a listener must not stop the others */ } }
  }catch(e){
    if(isAbortError(e)) return;
    if(!prices){
      // a sparkline that failed stays as it is; a 404 (Yahoo has none for any symbol asked) was an
      // answer: those are not asked again every poll
      if(e && e.status === 404){ const now = Date.now(); for(const sym of syms) sparkAt.set(sym, now); }
      return;
    }
    // feed error (pill shows feed state). A 404 means Yahoo has no data for any symbol asked (fix
    // round 3): they were answered, so they wait for the closed-market pace.
    if(e && e.status === 404){ const now = Date.now(); for(const sym of syms){ if(!priced.has(sym)) continue; fetchedAt.set(sym, now); noteNoData(sym); markNoData(sym); } }
    else paintFeedDown(true);
  }
}
/** Item 22: a registered symbol's spark entry `e` (or none) while the spark closes are the prices:
    fetched (it waits for its cadence), its session noted, and its figures kept as row data
    (watchExtraRow) at the precision of the quote last seen (else fallbackHint); listeners told
    when they changed. A stale copy never rewinds what is held. */
function extraSpark(sym, e, { stale, now, at }){
  if(!stale) fetchedAt.set(sym, now);
  if(!e){ if(!stale) noteNoData(sym); return; }
  if(!stale){ noData.delete(sym); sessions.noteSpark(sym, e, at); }
  const sp = sparkRow(e);
  if(!sp || sp.price == null) return;
  const k = K(sym), cur = extraRows.get(k) || null, held = heldQuote(sym);
  if(stale && cur && !staleNotOlder({ lastTs: cur.at }, { lastTs: sp.at })) return;
  const hint = Number.isInteger(held?.q?.priceHint) ? held.q.priceHint : fallbackHint(sym);
  const row = { price: sp.price, chg: sp.chg, prec: pricePrec(sp.price, hint), priceAt: null, at: sp.at, src: "spark",
                name: String(held?.q?.shortName || held?.q?.longName || ""), ext: null, delay: cur?.delay ?? 0, closes: [], prev: sp.prev };
  if(sameRow(cur, row)) return;
  extraRows.set(k, row);
  tellRow(k);
}
