/* ---------------- the watchlist as a table or a heatmap (item 32) ----------------
   The header's table button (#wlTableBtn) opens item 44's bottom drawer over the chart (the chart
   keeps its size: nothing under it is rebuilt or fetched) with the active list:
   - Table: one row per symbol with price, day %, 1W, 1M, YTD, 1Y %, RSI 14, % from the 50- and
     200-day averages, % from the 52-week high, P/E, yield, market cap and next earnings
     (js/watch-table-model.js tableRow says where each comes from: the watchlist row's own figures,
     item 12's keyFigures as the Details tab reads them, item 14's metrics on daily closes). A
     column header sorts it (descending first, then ascending, then the list's own order); 50 rows
     sort in a millisecond or two (the rows are keyed elements: a sort only moves them). The
     symbol opens its chart.
   - Heatmap: a tile per symbol coloured by one period's change (Day, 1W, 1M, YTD, 1Y) with the
     signed figure always written, equal tiles or sized by market cap (a squarified treemap).
   Requests: the daily closes of every symbol in ONE /api/spark call (range 2y, interval 1d, on its
   own "wltable" channel, not a feed stream: a failure never touches the pill), only while the
   drawer is open, kept HISTORY_MAX_AGE (the last bar follows the live price from the row), a
   failure asked again after HISTORY_RETRY_MS while it stays open. Quotes, prices and summaries
   are the ones already held (the watchlist's one quote call keeps the members' fresh): nothing per
   row. Paints are coalesced into one animation frame and write only the cells that changed; while
   the drawer is closed nothing here runs. The view, the table's sort and the heatmap's choices are
   saved with the list (list.table). */
import { $ } from "./dom.js";
import { state } from "./state.js";
import { getDoc, commit } from "./sync.js";
import { activeOf } from "./watchlists-model.js";
import { openDrawer, closeDrawer, drawerOpen } from "./drawer.js";
import { fetchSpark, isAbortError } from "./api.js";
import { heldQuote, onQuotes } from "./quote-store.js";
import { heldSummary } from "./keystats.js";
import { watchRowOf, onRowFigures, watchPriceSource } from "./watchlist.js";
import { setSymbol } from "./loader.js";
import { TABLE_COLUMNS, TABLE_COL_IDS, TABLE_HISTORY, HISTORY_MAX_AGE, HISTORY_RETRY_MS, dailyBars, tableRow, tableOrder,
         nextTableSort, HEAT_PERIODS, HEAT_IDS, heatTile, tileWeights, squarify, tileLabel, zoneFallback } from "./watch-table-model.js";
import { setTip } from "./tooltip.js";
import { onListChange } from "./watchlists.js";
import { showChartView } from "./layout.js";
import { sidebarMode, setSidebarOpen } from "./sidebar.js";
import { announceSoon } from "./announce.js";
import { initBreadth, mountScreen } from "./screener.js";

const K = s => String(s ?? "").toUpperCase();
const ID = "wltable";
/** Measurement hook: paints, cell writes, sorts and their time (ms), history requests. */
export const tableStats = { paints: 0, writes: 0, sorts: 0, lastSortMs: 0, asks: 0 };
let api = null;                         // the drawer while it shows the table
let els = null;                         // {body, bar, note, scroll, table, tbody, thead, heat, ...}
const trs = new Map();                  // SYM -> {tr, cells: {colId: td}, shown: {colId: text|cls}}
const tiles = new Map();                // SYM -> {el, shown}
const hist = new Map();                 // SYM -> {at, bars}
const tried = new Map();                // SYM -> when its history was last asked
let inflight = false, retryTimer = null, frame = 0, unRow = null, unQuote = null, heatRO = null;
let rowsNow = new Map();                // SYM -> tableRow of the last paint
const memo = new Map();                 // SYM -> {key, row}: a row is computed again only when its inputs changed

const list = () => { const d = getDoc(); return d ? activeOf(d) : null; };
/** The table's saved choices for the active list: {view: "table" | "heat", sort, period, size}. */
function prefs(){
  const t = list()?.table || {};
  return { view: t.view === "heat" ? "heat" : "table",
           sort: t.sort && TABLE_COL_IDS.includes(t.sort.key) ? { key: t.sort.key, dir: t.sort.dir === "asc" ? "asc" : "desc" } : null,
           period: HEAT_IDS.includes(t.period) ? t.period : "day", size: t.size === "mcap" ? "mcap" : "equal" };
}
function savePrefs(patch){
  const l = list(); if(!l) return;
  l.table = { ...prefs(), ...patch };
  commit();
}
export const isWatchTableOpen = () => drawerOpen() === ID;
/** Test hook: what the table holds. */
export const watchTableInfo = () => ({ open: isWatchTableOpen(), rows: [...rowsNow.values()].map(r => ({ sym: r.sym,
  cells: Object.fromEntries(Object.entries(r.cells).map(([k, c]) => [k, c.text])) })), order: els ? [...els.tbody.children].map(t => t.dataset.sym) : [],
  history: [...hist.keys()], prefs: prefs(), stats: { ...tableStats } });

/* ---------------- opening and closing ---------------- */
export function toggleWatchTable(){ if(isWatchTableOpen()) closeDrawer(ID); else openWatchTable(); }
export function openWatchTable(){
  // the drawer lies over the chart: on a phone the chart view is shown, a tablet's overlay closes
  showChartView();
  if(sidebarMode() === "overlay") setSidebarOpen(false, { save: false });
  api = openDrawer({ id: ID, title: title(), mount: mount, onClose: closed });
  for(const b of [$("#wlTableBtn"), $("#wlBreadth")]){
    if(b){ b.setAttribute("aria-expanded", "true"); b.setAttribute("aria-controls", "drawer"); }
  }
  const vb = els?.viewBtns;
  if(vb) (prefs().view === "heat" ? vb[1] : vb[0]).focus?.();    // keyboard users land in the drawer
  return api;
}
function title(){ return `${list()?.name || "Watchlist"} · Screener`; }
function closed(){
  api = null; els = null;
  trs.clear(); tiles.clear(); rowsNow = new Map();
  if(frame && typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame);
  frame = 0;
  clearTimeout(retryTimer); retryTimer = null;
  unRow?.(); unRow = null;
  unQuote?.(); unQuote = null;
  heatRO?.disconnect?.(); heatRO = null;
  for(const b of [$("#wlTableBtn"), $("#wlBreadth")]) b?.setAttribute("aria-expanded", "false");
}
const el = (tag, cls, text) => { const e = document.createElement(tag); if(cls) e.className = cls; if(text != null) e.textContent = text; return e; };
function mount(body){
  const bar = el("div", "wt-bar");
  const seg = (label, items, cls) => {
    const g = el("div", "wt-seg " + (cls || "")); g.setAttribute("role", "group"); g.setAttribute("aria-label", label);
    const bs = items.map(([id, text, tip]) => { const b = el("button", "wt-b", text); b.type = "button"; b.dataset.id = id; if(tip) setTip(b, tip); g.append(b); return b; });
    return { g, bs };
  };
  const v = seg("View", [["table", "Table", "Every figure in a sortable table"], ["heat", "Heatmap", "A tile per symbol, coloured by its change"]]);
  const per = seg("Colour by", HEAT_PERIODS.map(p => [p.id, p.label, p.id === "day" ? "Today's change" : `${p.label} price change`]), "wt-heatopt");
  const size = seg("Tile size", [["equal", "Equal", "Every tile the same size"], ["mcap", "By market cap", "Tiles sized by market cap (a symbol without one, such as a fund, an index, a future or a currency pair, at the median)"]], "wt-heatopt");
  const note = el("span", "wt-note"); note.setAttribute("role", "status");
  bar.append(v.g);
  const screen = mountScreen(bar, paintNow);
  const info = el("div", "scr-info");
  info.append(per.g, size.g, note);
  // the table
  const scroll = el("div", "wt-scroll"); scroll.tabIndex = 0;
  scroll.setAttribute("role", "region"); scroll.setAttribute("aria-label", "Watchlist table");
  const table = el("table", "wt"), cap = el("caption", "sr-only"), thead = el("thead"), hr = el("tr"), tbody = el("tbody");
  const heads = new Map();
  for(const c of TABLE_COLUMNS){
    const th = el("th", c.num ? "num" : "");
    th.setAttribute("scope", "col");
    const b = el("button", "wt-sort", c.label); b.type = "button"; b.dataset.key = c.id; setTip(b, c.tip);
    th.append(b); hr.append(th); heads.set(c.id, th);
  }
  thead.append(hr); table.append(cap, thead, tbody); scroll.append(table);
  const heat = el("div", "wt-heat"); heat.setAttribute("role", "region"); heat.setAttribute("aria-label", "Watchlist heatmap");
  const tools = el("div", "scr-tools");
  tools.append(bar, info);
  body.append(tools, screen.empty, scroll, heat);
  els = { body, bar, note, scroll, table, cap, thead, tbody, heat, heads, screen, viewBtns: v.bs, perBtns: per.bs, sizeBtns: size.bs, perG: per.g, sizeG: size.g };
  for(const b of v.bs) b.addEventListener("click", () => { savePrefs({ view: b.dataset.id }); api?.setTitle(title()); paintNow(); });
  for(const b of per.bs) b.addEventListener("click", () => { savePrefs({ period: b.dataset.id }); paintNow(); });
  for(const b of size.bs) b.addEventListener("click", () => { savePrefs({ size: b.dataset.id }); paintNow(); });
  thead.addEventListener("click", e => { const b = e.target.closest?.(".wt-sort"); if(b) sortBy(b.dataset.key); });
  const open = e => { const b = e.target.closest?.("[data-open]"); if(b){ setSymbol(b.dataset.open); announceSoon("wltable", `${b.dataset.open} on the chart.`, 200); } };
  tbody.addEventListener("click", open);
  heat.addEventListener("click", open);
  // what moves the figures: a quote stored, a row's figures (the header's for the chart symbol)
  unQuote = onQuotes(() => { if(isWatchTableOpen()) paintSoon(); }, "wltable");
  unRow = onRowFigures(() => { if(isWatchTableOpen()) paintSoon(); }, "wltable");
  if(typeof ResizeObserver === "function"){ heatRO = new ResizeObserver(() => { if(prefs().view === "heat" && prefs().size === "mcap") paintSoon(); }); heatRO.observe(heat); }
  paintNow();
  ensureHistory();
}

/* ---------------- the daily closes: one batched request ---------------- */
const zoneOf = sym => heldQuote(sym)?.q?.exchangeTimezoneName
  || (state.meta && K(state.meta.symbol) === K(sym) ? state.meta.exchangeTimezoneName : null) || zoneFallback(sym);
async function ensureHistory(){
  if(!isWatchTableOpen() || inflight) return;
  const now = Date.now();
  const due = state.watch.filter(s => {
    const h = hist.get(s), t = tried.get(s) ?? -Infinity;
    return (!h || h.stale || now - h.at > HISTORY_MAX_AGE) && now - t >= HISTORY_RETRY_MS;
  }).slice(0, 100);                                  // the route takes 100 symbols; the rest at the next look
  if(!due.length) return;
  for(const s of due) tried.set(s, now);
  inflight = true; tableStats.asks++;
  paintNote();
  let failed = false;
  try{
    const ans = await fetchSpark(due, TABLE_HISTORY.range, TABLE_HISTORY.interval, { channel: "wltable" });
    const d = ans.data || {}, at = Date.now() - Math.max(0, ans.age || 0) * 1000;
    const entry = sym => d[sym] || (d.spark?.result || []).find(x => x.symbol === sym)?.response?.[0] || null;
    failed = ans.cache === "stale";
    for(const s of due){
      const bars = dailyBars(entry(s), zoneOf(s));
      if(!bars.length || hist.get(s)?.at > at){
        if(hist.has(s)){ hist.get(s).stale = true; failed = true; }
        continue;
      }
      hist.set(s, { at, bars, stale: ans.cache === "stale" });
    }
  }catch(e){ failed = !isAbortError(e); }
  finally{ inflight = false; }
  if(!isWatchTableOpen()) return;
  if(failed){
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => { retryTimer = null; ensureHistory(); }, HISTORY_RETRY_MS);
    els && (els.failed = true);
  } else if(els) els.failed = false;
  paintNow();
  if(!failed) ensureHistory();                       // a list over 100 symbols: the next part
}

/* ---------------- painting ---------------- */
function paintSoon(){
  if(frame || !isWatchTableOpen()) return;
  const raf = typeof requestAnimationFrame === "function" ? requestAnimationFrame : f => setTimeout(f, 16);
  // a table left open across HISTORY_MAX_AGE asks for the closes again (one call; never while one is out)
  frame = raf(() => { frame = 0; paintNow(); ensureHistory(); });
}
function computeRows(){
  const out = new Map(), now = Date.now();
  for(const sym of state.watch){
    const row = watchRowOf(sym), q = heldQuote(sym)?.q || null;
    const chart = state.meta && K(state.meta.symbol) === K(sym) && K(state.symbol) === K(sym) ? state.meta : null;
    const summary = heldSummary(sym), h = hist.get(sym) || null;
    // the row is computed again only when what it is made from changed (keyed by identity and time)
    const key = [row?.price, row?.chg, row?.prec, row?.priceAt, q?.regularMarketTime, q?.regularMarketPrice, q?.marketCap, q?.trailingPE,
                 chart ? chart.regularMarketTime : "", summary ? 1 : 0, h ? h.at : 0, Math.floor(now / 3600000)].join("|");
    const m = memo.get(sym);
    if(m && m.key === key && m.summary === summary && m.quote === q && m.hist === h){ out.set(sym, m.row); continue; }
    const r = tableRow({ sym, row, quote: q, meta: chart, summary, bars: h ? h.bars : null, now });
    memo.set(sym, { key, row: r, summary, quote: q, hist: h });
    out.set(sym, r);
  }
  for(const s of [...memo.keys()]) if(!out.has(s)) memo.delete(s);
  return out;
}
function paintNow(){
  if(!els || !isWatchTableOpen()) return;
  tableStats.paints++;
  const p = prefs();
  rowsNow = computeRows();
  els.symbols = els.screen.update(state.watch, rowsNow, p.sort, list()?.id);
  // the bar: which view, the heatmap's choices
  const press = (bs, id) => { for(const b of bs){ const on = b.dataset.id === id; if(b.getAttribute("aria-pressed") !== String(on)) b.setAttribute("aria-pressed", String(on)); } };
  press(els.viewBtns, p.view); press(els.perBtns, p.period); press(els.sizeBtns, p.size);
  const heat = p.view === "heat";
  const empty = !els.symbols.length;
  if(els.scroll.hidden !== (heat || empty)) els.scroll.hidden = heat || empty;
  if(els.heat.hidden !== (!heat || empty)) els.heat.hidden = !heat || empty;
  for(const g of [els.perG, els.sizeG]) if(g.hidden !== !heat) g.hidden = !heat;
  if(heat) paintHeat(p); else paintTable(p);
  paintNote();
}
function paintNote(){
  if(!els) return;
  const noQuotes = watchPriceSource() === "spark";
  const missing = state.watch.filter(s => !hist.get(s)?.bars.length).length;
  const stale = state.watch.some(s => hist.get(s)?.stale);
  const base = inflight ? "Loading daily closes…" : els.failed || stale ? "History may be stale. Retrying shortly."
    : missing ? `Daily closes missing for ${missing} of ${state.watch.length}.` : "";
  const t = [base, noQuotes ? "Quotes unavailable. Some figures may be missing." : "",
             !base ? "1W–1Y exclude dividends." : ""].filter(Boolean).join(" ");
  if(els.note.textContent !== t) els.note.textContent = t;
}
function paintTable(p){
  const want = new Set(els.symbols);
  for(const [sym, x] of trs) if(!want.has(sym)){ x.tr.remove(); trs.delete(sym); }
  for(const sym of els.symbols){
    let x = trs.get(sym);
    if(!x){
      const tr = el("tr"); tr.dataset.sym = sym;
      const cells = {};
      for(const c of TABLE_COLUMNS){
        let td;
        if(c.id === "sym"){
          td = el("th", "wt-symc"); td.setAttribute("scope", "row");
          const b = el("button", "wt-open", sym); b.type = "button"; b.dataset.open = sym; setTip(b, `Open ${sym}'s chart`);
          const n = el("span", "wt-name");
          td.append(b, n); td._name = n;
        } else td = el("td", "num");
        tr.append(td); cells[c.id] = td;
      }
      x = { tr, cells, shown: {} };
      trs.set(sym, x);
    }
    const r = rowsNow.get(sym);
    x.tr.classList.toggle("selected", sym === state.symbol);
    for(const c of TABLE_COLUMNS){
      const cell = r.cells[c.id], td = x.cells[c.id];
      if(c.id === "sym"){
        if(x.shown.name !== r.name){ td._name.textContent = r.name; x.shown.name = r.name; tableStats.writes++; }
        continue;
      }
      if(x.shown[c.id] !== cell.text){ td.textContent = cell.text; x.shown[c.id] = cell.text; tableStats.writes++; }
      const cls = "num" + (cell.cls ? " " + cell.cls : "");
      if(x.shown[c.id + ":c"] !== cls){ td.className = cls; x.shown[c.id + ":c"] = cls; }
      if(x.shown[c.id + ":t"] !== cell.tip){ setTip(td, cell.tip || ""); x.shown[c.id + ":t"] = cell.tip; }
    }
  }
  placeTable(p.sort);
  // the sort shown on the headers
  for(const [id, th] of els.heads){
    const v = p.sort && p.sort.key === id ? (p.sort.dir === "asc" ? "ascending" : "descending") : null;
    if(th.getAttribute("aria-sort") !== v){ if(v) th.setAttribute("aria-sort", v); else th.removeAttribute?.("aria-sort"); }
  }
  const cap = `${list()?.name || "Watchlist"}, ${els.symbols.length} symbols` + (p.sort ? `, sorted by ${TABLE_COLUMNS.find(c => c.id === p.sort.key).label} ${p.sort.dir === "asc" ? "ascending" : "descending"}` : "");
  if(els.cap.textContent !== cap) els.cap.textContent = cap;
}
/** Put the rows in the order of `sort` (keyed elements: only misplaced ones move). */
function placeTable(sort){
  const order = tableOrder(els.symbols, rowsNow, sort);
  let cursor = els.tbody.firstElementChild;
  for(const sym of order){
    const tr = trs.get(sym)?.tr; if(!tr) continue;
    if(tr === cursor) cursor = cursor.nextElementSibling;
    else els.tbody.insertBefore(tr, cursor);
  }
}
/** A click on column `key`: the next sort (descending, ascending, the list's order), saved. */
export function sortBy(key){
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const next = nextTableSort(prefs().sort, key);
  savePrefs({ sort: next });
  if(els && prefs().view === "table") paintNow();
  const t1 = typeof performance !== "undefined" ? performance.now() : Date.now();
  tableStats.sorts++; tableStats.lastSortMs = t1 - t0;
  const col = TABLE_COLUMNS.find(c => c.id === key);
  announceSoon("wltable", next ? `Sorted by ${col.label}, ${next.dir === "asc" ? "ascending" : "descending"}.` : "In the list's order.", 200);
  return next;
}
function paintHeat(p){
  const box = els.heat, want = new Set(els.symbols);
  for(const [sym, t] of tiles) if(!want.has(sym)){ t.el.remove(); tiles.delete(sym); }
  for(const sym of els.symbols){
    let t = tiles.get(sym);
    if(!t){
      const b = el("button", "wt-tile"); b.type = "button"; b.dataset.open = sym;
      const s = el("span", "wt-ts", sym), c = el("span", "wt-tc num");
      b.append(s, c); box.append(b);
      t = { el: b, c, shown: {} }; tiles.set(sym, t);
    }
    const m = heatTile(rowsNow.get(sym), p.period);
    t.el.classList.toggle("selected", sym === state.symbol);
    if(t.shown.chg !== m.chg){ t.c.textContent = m.chg; t.shown.chg = m.chg; }
    if(t.el.dataset.dir !== m.dir) t.el.dataset.dir = m.dir;
    if(t.el.dataset.level !== String(m.level)) t.el.dataset.level = String(m.level);
    if(t.shown.aria !== m.aria){ t.el.setAttribute("aria-label", m.aria); setTip(t.el, m.tip); t.shown.aria = m.aria; }
  }
  const mcap = p.size === "mcap";
  box.classList.toggle("treemap", mcap);
  if(!mcap){
    // equal tiles: the list's order, laid out by the grid (every tile has room for both lines)
    let cursor = box.firstElementChild;
    for(const sym of els.symbols){ const e = tiles.get(sym).el; if(e === cursor) cursor = cursor.nextElementSibling; else box.insertBefore(e, cursor); }
    for(const t of tiles.values()){
      for(const k of ["left", "top", "width", "height"]) if(t.el.style[k]) t.el.style[k] = "";
      for(const c of ["small", "one", "symonly"]) t.el.classList.toggle(c, false);
    }
    return;
  }
  const W = box.clientWidth, H = box.clientHeight;
  const weights = tileWeights(els.symbols, s => { const r = rowsNow.get(s); return r?.cells?.mcap?.v ?? null; });
  const rects = squarify(els.symbols.map(s => ({ key: s, w: weights.get(s) })), { x: 0, y: 0, w: W, h: H });
  for(const r of rects){
    const e = tiles.get(r.key)?.el; if(!e) continue;
    const st = { left: Math.round(r.x) + "px", top: Math.round(r.y) + "px", width: Math.max(0, Math.round(r.x + r.w) - Math.round(r.x)) + "px",
                 height: Math.max(0, Math.round(r.y + r.h) - Math.round(r.y)) + "px" };
    for(const k of Object.keys(st)) if(e.style[k] !== st[k]) e.style[k] = st[k];
    // fix round 1: what the tile has room for (watch-table-model.js tileLabel): a small tile keeps
    // its symbol and drops the figure, never the reverse (the name and tooltip keep both)
    const fit = tileLabel(parseInt(st.width, 10), parseInt(st.height, 10), r.key, tiles.get(r.key).shown.chg);
    e.classList.toggle("small", fit.small);
    e.classList.toggle("one", fit.layout === "one");
    e.classList.toggle("symonly", fit.layout === "sym");
  }
}

/* ---------------- boot ---------------- */
/** Wire the header's button; the table follows the list shown (watchlists.js). */
export function initWatchTable(){
  const b = $("#wlTableBtn");
  b?.addEventListener("click", toggleWatchTable);
  const breadthChanged = initBreadth(toggleWatchTable);
  onListChange(() => {
    breadthChanged();
    if(!isWatchTableOpen()) return;
    api?.setTitle(title());
    paintNow(); ensureHistory();
  });
}
/** Paint the open table now (tests; the page paints on its own frames). */
export function repaintWatchTable(){ paintNow(); }
/** Tests: forget what is held. */
export function resetWatchTableForTests(){ hist.clear(); tried.clear(); memo.clear(); inflight = false; Object.assign(tableStats, { paints: 0, writes: 0, sorts: 0, lastSortMs: 0, asks: 0 }); }
