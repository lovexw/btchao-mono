/* ---------------- the Portfolio tab, positions on the chart, the Holdings list (item 28) ----------------
   Data: schema-2 `portfolio` (item 10's document: userdata.json in the data folder, atomic writes by
   the server; this browser keeps a copy as for every section): {accounts: [{id, name}],
   transactions: [...], importMappings: [...]}. Positions, cash and gains are never stored: they are
   derived by js/portfolio-model.js (FIFO lots per account, the rules in its header).
   - The tab (sidebar.js registerSidebarTab, order 50): a summary (total value, day change, unrealised
     P/L, realised P/L this year split short / long term, cash), the positions (sortable; a click opens
     the symbol), an allocation donut (by position, type or sector), the value since the first
     transaction against the benchmark bought with the same cash flows (time-weighted and
     money-weighted returns, both labelled), the transactions (edit, delete with Undo), Add and Import.
     The account filter and the privacy eye are in its header.
   - Item 29: "Dividend income" after Allocation (js/portfolio-dividends.js, js/dividends-model.js):
     projected annual income, yields, the next 12 months by month, the next ex-dates, received to
     date, and past ex-dates no dividend transaction records, each added with one click (Undo).
     Its rates are the held quotes' / summaries' and its dates the same full histories: no request.
   - Live prices: the held symbols ride the watchlist's one quote call while the tab (or the table) is
     seen (watchlist.js addQuoteSymbols, item 22's registry); figures are read as the strip reads
     them (a member's row, the header for the chart symbol, the held quote, a spark close without a
     crumb), so the tab never shows another price than the rest of the app.
   - The value chart uses item 14's full daily histories (performance.js dailyHistory: one cache for
     both tabs), asked two at a time while the tab is seen; prices are turned back into prices as
     traded with each answer's splits (portfolio-model.js).
   - On the chart (setting "Show positions on the chart", on): a held symbol's dashed average-cost
     line with its gain ("Avg cost 310.25 · +14.8%"), an arrow at each of its buys and sells (the
     event markers, item 16/21's mechanism: tooltip with quantity and price) and its P/L in the
     legend. The eye (settings.privacy) takes all of it off the chart, and so out of chart images
     (screenshot.js runs this module's guard first).
   - Holdings: a read-only watchlist kept equal to the open positions (watchlists-model.js
     syncHoldingsList), made the first time there is a position.
   Nothing here leaves the machine: the only network use is the quotes and histories of the held
   symbols, as for any watchlist symbol. No tax advice, no recommendations. */
import { $, toast } from "./dom.js";
import { state, viewOnScreen } from "./state.js";
import { getDoc, commit } from "./sync.js";
import { registerSidebarTab, selectTab } from "./sidebar.js";
import { registerSettingsSection, registerSetting, closeSettings } from "./settings.js";
import { setPref } from "./toolbar.js";
import { normPrefs, PREF_DEFAULTS } from "./prefs.js";
import { heldQuote, onQuotes } from "./quote-store.js";
import { headerFigures } from "./quote.js";
import { addQuoteSymbols, quoteSymbolsChanged, onRowFigures, watchRowOf, watchExtraRow, isWatchMember, setHoldingsAction,
         renderWatchRows, refreshWatchlist } from "./watchlist.js";
import { watchlistsRemote } from "./watchlists.js";
import { pickFigures, chartRow } from "./markets-model.js";
import { setSymbol } from "./loader.js";
import { showChartView } from "./layout.js";
import { mountEmptyState, clearEmptyState } from "./empty-state.js";
import { openDrawer, closeDrawer, drawerOpen } from "./drawer.js";
import { createEquityChart } from "./chart.js";
import { activeChart, forEachChart } from "./chart-instance.js";    // item 39: each chart shows its symbol's position
import { setPositionReadout, renderPositionLine } from "./legend.js";
import { setShotGuard } from "./screenshot.js";
import { setTip } from "./tooltip.js";
import { fmtNum, fmtPrice, pricePrec } from "./format.js";
import { dailyHistory, ensureDailyHistory, onDailyHistory, RETRY_MS } from "./performance.js";
import { withLiveTrade } from "./metrics.js";
import { fetchSummary, isAbortError, channelBusy } from "./api.js";
import { heldSummary, onSummary } from "./keystats.js";
import { newestSummary, newestHistory, onCalData } from "./calendar-data.js";       // item 33: the held symbols' announced dates
import { offsetFnFor } from "./time.js";
import { syncHoldingsList, activeOf } from "./watchlists-model.js";
import { flatSymbols } from "./userdata.js";
import { announceSoon } from "./announce.js";
import { initPortfolioForms, openTxDialog, openImportDialog, isPortfolioDialogOpen, closePortfolioDialog } from "./portfolio-forms.js";
import { buildBook, portfolioView, sortRows, parseSort, nextSort, POSITION_COLUMNS, allocation, donutPaths, ALLOC_VIEWS,
         equityCurve, tradeItems, tradeTip, avgCostLine, positionReadout, money, signedPct, trimNum, TX_LABEL, TAX_NOTE,
         sortTxs, cashOf, newId, openSymbols, normTx, missingSplits, rememberMapping, typeWord, cleanAccountName, sameAccount, ACCOUNT_NAME_MAX,
         txErrors } from "./portfolio-model.js";
import { dividendModel, dividendTx, recordedBefore } from "./dividends-model.js";
import { mountDividends, paintDividends } from "./portfolio-dividends.js";

export { isPortfolioDialogOpen, closePortfolioDialog };
const K = s => String(s ?? "").trim().toUpperCase();
const fin = v => typeof v === "number" && Number.isFinite(v);
const pref = k => normPrefs(state.prefs)[k];
const fmtMoney = (v, opts = {}) => money(v, { fmt: (x, d) => fmtNum(x, d), ...opts });
/** The sidebar's narrow cells: cents below $100, whole dollars below $100K, then K / M (the full
    figure is in the row's name and tooltip, and in the table). */
const fmtMoneyShort = (v, opts = {}) => money(v, { ...opts, fmt: (x, d) => x >= 1e6 ? (x / 1e6).toFixed(2) + "M" : x >= 1e5 ? (x / 1e3).toFixed(1) + "K"
                                                      : fmtNum(x, x >= 100 ? 0 : d) });
const signCls = v => !fin(v) || Number(Math.abs(v).toFixed(2)) === 0 ? "" : v > 0 ? "up" : "down";
const todayStr = (d = new Date(Date.now())) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
/** Measurement hook (tests, the checker). */
export const portfolioStats = { renders: 0, books: 0, curves: 0, historyAsks: 0, sectorAsks: 0, chartSyncs: 0, holdingsSyncs: 0, writes: 0 };
/** Fix round 1: one request channel per history in flight. A new request on a channel aborts the
    one still out there (requests.js createChannels), so two histories asked on one channel
    cancelled each other, and the repaint each cancellation caused asked the other again: an
    endless stream of cancelled requests with nothing loaded (item 14 uses "metrics" / "metricsb"
    for the same reason). */
export const HISTORY_LANES = ["portfolio", "portfolio2"];
export const HISTORY_CONCURRENCY = HISTORY_LANES.length;
/** Fix round 1: the soonest the retry timer wakes (a failure's RETRY_MS is counted from its try). */
export const RETRY_WAKE_MIN_MS = 1000;
export const TX_SHOWN = 30;

/* ---------------- the document ---------------- */
function pf(){
  const d = getDoc();
  if(!d) return { accounts: [], transactions: [], importMappings: [] };
  if(!d.portfolio || typeof d.portfolio !== "object") d.portfolio = { accounts: [], transactions: [], importMappings: [] };
  const p = d.portfolio;
  for(const k of ["accounts", "transactions", "importMappings"]) if(!Array.isArray(p[k])) p[k] = [];
  return p;
}
const txs = () => pf().transactions;
const accounts = () => pf().accounts.filter(a => a && typeof a.id === "string");
const accountName = id => accounts().find(a => a.id === id)?.name || "";
/** The account the tab shows ("all" or an account that exists). */
function account(){ const a = pref("pfAccount"); return a !== "all" && accounts().some(x => x.id === a) ? a : "all"; }
/* Books are cached by the transactions array (a new one when another window's copy is merged), a
   version bumped on every local edit, and the account. */
let txVersion = 0, bookCache = new Map();
function bookOf(acc = "all"){
  const list = txs(), key = acc;
  const c = bookCache.get(key);
  if(c && c.list === list && c.v === txVersion) return c.book;
  const book = buildBook(list, { account: acc });
  portfolioStats.books++;
  bookCache.set(key, { list, v: txVersion, book });
  return book;
}
function edited(){ txVersion++; bookCache = new Map(); commit(); afterChange(); }

/* ---------------- figures (as the strip reads them) ---------------- */
function figuresOf(sym){
  const k = K(sym);
  const row = isWatchMember(k) ? watchRowOf(k) : null;
  const am = activeChart()?.model ?? state, meta = am.meta && K(am.meta.symbol) === k && K(am.symbol) === k ? am.meta : null;   // item 39: the active chart (the header)
  const hf = !row && meta ? headerFigures() : null;
  const chart = hf ? chartRow(hf, meta.shortName) : null;
  const held = heldQuote(k);
  const fig = pickFigures({ row, chart, quotes: held ? [held.q] : [], spark: watchExtraRow(k) });
  if(!fig) return null;
  // the day change of one share: the header's or the quote's own when it is of this price
  const out = { ...fig };
  if(chart && fig === chart && hf && fin(hf.abs)) out.change = hf.abs;
  else if(held?.q && fin(held.q.regularMarketChange) && held.q.regularMarketPrice === fig.price) out.change = held.q.regularMarketChange;
  return out;
}
const typeOf = sym => heldQuote(sym)?.q?.quoteType || dailyHistory(sym)?.meta?.instrumentType || ((activeChart()?.model ?? state).meta && K((activeChart()?.model ?? state).meta.symbol) === K(sym) ? (activeChart()?.model ?? state).meta.instrumentType : null) || null;

/* ---------------- sectors (the allocation's Sector view) ---------------- */
const sectors = new Map();      // SYM -> {sector, at, inflight, tried}
const sectorOf = sym => heldSummary(sym)?.assetProfile?.sector || sectors.get(K(sym))?.sector || null;
const SECTOR_RETRY_MS = 5 * 60 * 1000;
function askSectors(rows){
  if(document.hidden) return;
  if([...sectors.values()].some(e => e.inflight)) return;          // one at a time
  const now = Date.now();
  const want = rows.find(r => String(typeOf(r.sym) || "").toUpperCase() === "EQUITY" && !sectorOf(r.sym)
                              && !(sectors.get(r.sym)?.tried > now - SECTOR_RETRY_MS));
  if(!want) return;
  const e = { sector: null, inflight: true, tried: now };
  sectors.set(want.sym, e);
  portfolioStats.sectorAsks++;
  fetchSummary(want.sym, ["assetProfile"], { channel: "pfsector" }).then(a => {
    const s = a?.data?.modules?.assetProfile?.sector;
    if(typeof s === "string" && s.trim()) e.sector = s.trim().slice(0, 40);
  }).catch(err => { if(isAbortError(err)) e.tried = 0; }).finally(() => { e.inflight = false; scheduleRender(); });
}

/* ---------------- histories (the value chart, the table's 30-day lines) ---------------- */
function curveSymbols(){
  const syms = new Set();
  for(const t of sortTxs(txs())) if((t.type === "buy" || t.type === "sell" || t.type === "split") && (account() === "all" || t.account === account())) syms.add(t.symbol);
  return [...syms];
}
/** Ask the histories of `syms` that are due, two at a time, each on a lane of its own (a lane
    still busy is never reused: that would cancel its request). A failed one is passed in too:
    ensureDailyHistory asks it again only RETRY_MS after its try (item 14's rule). */
function askHistories(syms){
  if(document.hidden) return;
  let busy = syms.filter(s => dailyHistory(s)?.inflight).length;
  for(const s of syms){
    if(busy >= HISTORY_CONCURRENCY) break;
    const h = dailyHistory(s);
    if(h && (h.inflight || h.status === "ok")) continue;
    const lane = HISTORY_LANES.find(l => !channelBusy(l));
    if(!lane) break;
    ensureDailyHistory(s, lane);
    if(dailyHistory(s)?.inflight){ busy++; portfolioStats.historyAsks++; }
  }
}
/* Fix round 1: a history that failed (a 502, no answer) is asked again RETRY_MS after its try, by
   a timer of the tab's own while the tab or the table is seen: a closed market brings no repaint
   (no quote or chart tick) to ask it from. Was: never again in the session ("valued at the last
   trade price" until a reload). One timer, re-armed by each render for the soonest retry; none
   while the page is hidden (visibilitychange repaints it once it is seen). */
let retryTimer = null;
function clearRetry(){ if(retryTimer){ clearTimeout(retryTimer); retryTimer = null; } }
function armRetry(m){
  clearRetry();
  if(document.hidden) return;
  const now = Date.now();
  let due = Infinity;
  for(const s of m.retry){
    const h = dailyHistory(s);
    if(!h || h.inflight || h.last !== "failed") continue;
    due = Math.min(due, fin(h.tried) ? h.tried + RETRY_MS : now);
  }
  if(due === Infinity) return;
  retryTimer = setTimeout(() => { retryTimer = null; renderPortfolio(); }, Math.max(RETRY_WAKE_MIN_MS, due - now + 50));
}
/** A history's bars with today's live price on its own day (metrics.js withLivePrice). Final audit A10 fix round 1: on
    its TRADE date (metrics.js withLiveTrade: a future's evening price is the next trade date's, the history's last bar
    since A10, so it follows the price again instead of staying at the close the history was taken with). */
function liveBars(sym, h){
  const fig = figuresOf(sym);
  if(!h?.bars?.length || !fig || !fin(fig.price) || !fin(fig.priceAt)) return h?.bars || [];
  return withLiveTrade(h.bars, fig.price, fig.priceAt, h.meta || {}, offsetFnFor(h.meta || {}, [fig.priceAt]));
}

/* ---------------- what the tab shows ---------------- */
let curveCache = { key: "", val: null };
function model(){
  const acc = account(), book = bookOf(acc);
  const view = portfolioView(book, figuresOf, { year: todayStr().slice(0, 4) });
  view.rows = sortRows(view.rows, pref("pfSort"));
  const slices = allocation(view.rows, view.summary.cash, pref("pfAlloc"), { typeOf, sectorOf });
  // the value chart: every symbol ever traded in the filter + the benchmark
  const syms = curveSymbols(), bench = pref("benchmark");
  const prices = new Map();
  let have = 0;
  for(const s of syms){
    const h = dailyHistory(s);
    if(h?.bars?.length){ prices.set(s, { bars: liveBars(s, h), splits: h.splits || [] }); have++; }
  }
  const bh = dailyHistory(bench);
  const benchArg = bh?.bars?.length ? { sym: bench, bars: liveBars(bench, bh) } : null;
  const sig = [txVersion, txs().length, acc, bench, ...syms.map(s => { const p = prices.get(s); return p ? s + ":" + p.bars.length + ":" + p.bars[p.bars.length - 1].close : s; }),
               benchArg ? benchArg.bars.length + ":" + benchArg.bars[benchArg.bars.length - 1].close : "-"].join("|");
  if(curveCache.key !== sig){
    curveCache = { key: sig, val: txs().length ? equityCurve(txs(), { account: acc, prices, bench: benchArg }) : null };
    portfolioStats.curves++;
  }
  const pending = syms.filter(s => !prices.has(s) && !(dailyHistory(s)?.status === "nodata" || dailyHistory(s)?.last === "failed"));
  const failed = syms.filter(s => !prices.has(s) && !pending.includes(s));
  const benchState = bh?.bars?.length ? "ok" : bh && !bh.inflight && bh.last && bh.last !== "ok" ? "failed" : "pending";
  // fix round 1: what failed (not "no data") is asked again after RETRY_MS (askHistories, armRetry)
  const retry = [...failed.filter(s => dailyHistory(s)?.last === "failed"), ...(benchState === "failed" && bh.last === "failed" ? [bench] : [])];
  const splitsHint = missingSplits(txsOf(acc), s => dailyHistory(s)?.splits || []);
  // item 29: dividend income, from the held quotes / summaries and the same histories
  const div = divModelFor(acc);
  return { acc, book, view, slices, curve: curveCache.val, syms, have, pending, failed, retry, bench, benchState, splitsHint, div };
}
const txsOf = acc => txs().filter(t => acc === "all" || t.account === acc);
function divModelFor(acc){
  const list = txsOf(acc), today = todayStr();
  return dividendModel({ book: bookOf(acc), txs: list, accountIds: [...new Set(list.map(t => t.account || ""))], infoOf: divInfo,
                         priceOf: s => { const f = figuresOf(s); return f && fin(f.price) ? f.price : null; }, today, year: today.slice(0, 4) });
}
/** Item 29: what the dividend section knows of `sym`: the history's dividends (null while it is
    not in; [] when Yahoo has no data for it) and splits, the held quote and summary (no request). */
function divInfo(sym){
  const h = dailyHistory(sym);
  // item 33: the newest of the summaries and of the histories held (fix round 1; the strip asks the
  // chart symbol's summary only, a full history is asked once a session), as the calendar reads them,
  // so both tabs name the same next ex-date
  const n = h?.dividends || h?.status === "nodata" ? newestHistory(sym) : null;
  return { divs: n ? n.divs : null, splits: n ? n.splits : h?.splits || [], quote: heldQuote(sym)?.q || null, summary: newestSummary(sym) };
}

/* ---------------- the DOM ---------------- */
let started = false, shown = false, tab = null, dom = null, eqChart = null, renderTimer = null, txAll = false;
const el = (tag, cls, text) => { const e = document.createElement(tag); if(cls) e.className = cls; if(text != null) e.textContent = text; return e; };
const setText = (e, t) => { if(e && e.textContent !== t){ e.textContent = t; portfolioStats.writes++; } };
const setCls = (e, c) => { if(e && e.className !== c){ e.className = c; portfolioStats.writes++; } };
const setAttr = (e, k, v) => { if(e && e.getAttribute(k) !== v){ e.setAttribute(k, v); portfolioStats.writes++; } };
/** Item 29 fix round 2: show or hide, compare-first and counted (the Dividend income section). */
const setShown = (e, on) => { if(e && e.hidden !== !on){ e.hidden = !on; portfolioStats.writes++; } };
const ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 7h18v13H3z"/><path d="M8 7V4h8v3"/><path d="M3 12h18"/></svg>';
const EYE = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"></path><circle cx="12" cy="12" r="2.6"></circle><path class="slash" d="M4 4l16 16"></path></svg>';
function group(parent, cls, title){
  const sec = el("section", "dt-group " + cls);
  const head = el("div", "pf-gh"), h = el("h3", null, title);
  h.id = "pfoH-" + cls;
  sec.setAttribute("aria-labelledby", h.id);
  head.append(h); sec.append(head); parent.append(sec);
  return { sec, head, h };
}
function rowsList(host, ids){
  const dl = el("dl", "dt-rows"), out = {};
  for(const [id, label] of ids){
    const row = el("div", "dt-row"); row.dataset.r = id;
    const dt = el("dt", null, label), dd = el("dd", "num");
    row.append(dt, dd); dl.append(row); out[id] = { row, dt, dd };
  }
  host.append(dl);
  return out;
}
function mount(panel){
  panel.classList.add("dt-tab", "pfo-tab");
  const head = el("div", "dt-head"); head.append(el("span", "t", "Portfolio"));
  const acct = el("select", "pf-bench pfo-acct-sel"); acct.setAttribute("aria-label", "Account");
  acct.addEventListener("change", () => setPref("pfAccount", acct.value));
  const eye = el("button", "pfo-eye"); eye.type = "button"; eye.innerHTML = EYE;
  eye.addEventListener("click", () => setPref("privacy", !pref("privacy")));
  head.append(acct, eye);
  const scroll = el("div", "dt-scroll pfo-scroll");
  const bar = el("div", "pfo-bar");
  const add = el("button", "btn primary pfo-add", "Add transaction"); add.type = "button"; add.setAttribute("aria-haspopup", "dialog");
  add.addEventListener("click", () => openTxDialog({ prefill: { symbol: heldOrChartSymbol() } }));
  const imp = el("button", "btn", "Import CSV"); imp.type = "button"; imp.setAttribute("aria-haspopup", "dialog");
  imp.addEventListener("click", () => openImportDialog());
  const tbl = el("button", "btn", "Table"); tbl.type = "button"; tbl.setAttribute("aria-expanded", "false");
  setTip(tbl, "All the positions' columns, in a table over the chart");
  tbl.addEventListener("click", () => toggleTable());
  bar.append(add, imp, tbl);
  const note = el("p", "dt-note"); note.setAttribute("role", "status"); note.hidden = true;
  // summary
  const sg = group(scroll, "pfo-sum", "Summary");
  const sum = rowsList(sg.sec, [["value", "Total value"], ["day", "Day change"], ["unreal", "Unrealised P/L"], ["real", "Realised P/L this year"],
                                ["st", "Short-term"], ["lt", "Long-term"], ["realAll", "Realised P/L, all years"], ["cash", "Cash"]]);
  sum.st.row.classList.add("pfo-sub"); sum.lt.row.classList.add("pfo-sub");
  const tax = el("p", "pf-rf pfo-tax", `Short / long term by a one-year holding period. ${TAX_NOTE}.`);
  sg.sec.append(tax);
  // positions
  const pg = group(scroll, "pfo-posg", "Positions");
  const ptable = el("table", "pf-table pfo-pos");
  const pcap = el("caption", "sr-only", "Open positions");
  const phead = el("thead"), phr = el("tr"), pbody = el("tbody");
  const sorts = new Map();
  for(const [id, label, cls] of [["sym", "Symbol", "pf-p"], ["value", "Value", null], ["dayPL", "Day", null], ["totalPL", "Total", null]]){
    const th = el("th", cls); th.scope = "col";
    const b = el("button", "wt-sort", label); b.type = "button"; b.dataset.k = id;
    b.addEventListener("click", () => setPref("pfSort", nextSort(pref("pfSort"), id)));
    th.append(b); phr.append(th); sorts.set(id, th);
  }
  phead.append(phr); ptable.append(pcap, phead, pbody);
  const pempty = el("div", "pfo-empty");
  pg.sec.append(ptable, pempty);
  // allocation
  const ag = group(scroll, "pfo-alloc", "Allocation");
  const abtns = el("div", "pf-win"); abtns.setAttribute("role", "group"); abtns.setAttribute("aria-label", "Allocation by");
  const allocBtns = new Map();
  for(const v of ALLOC_VIEWS){
    const b = el("button", "pf-wbtn", v.label); b.type = "button"; b.dataset.a = v.id; b.setAttribute("aria-pressed", "false");
    b.addEventListener("click", () => setPref("pfAlloc", v.id));
    abtns.append(b); allocBtns.set(v.id, b);
  }
  ag.head.append(abtns);
  const abox = el("div", "pfo-abox");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 100 100"); svg.setAttribute("class", "pfo-donut"); svg.setAttribute("role", "img");
  const alist = el("ul", "pfo-alist");
  abox.append(svg, alist);
  ag.sec.append(abox);
  // item 29: dividend income
  const div = mountDividends(scroll, { el, group, rowsList });
  // value
  const vg = group(scroll, "pfo-val", "Value");
  const vnote = el("p", "pf-rf pfo-vnote");
  const vhost = el("div", "pf-ddchart pfo-eq"); vhost.setAttribute("role", "img"); vhost.hidden = true;
  const vkey = el("p", "pfo-key");
  const vrows = rowsList(vg.sec, [["twr", "Time-weighted return"], ["xirr", "Money-weighted (XIRR)"], ["bench", "Benchmark, same cash flows"], ["paid", "Money paid in"]]);
  vg.sec.insertBefore(vhost, vg.sec.querySelector(".dt-rows"));
  vg.sec.insertBefore(vkey, vg.sec.querySelector(".dt-rows"));
  const vsplit = el("div", "pfo-splits");
  vg.sec.append(vnote, vsplit);
  // transactions
  const tg = group(scroll, "pfo-txg", "Transactions");
  const tlist = el("ul", "pfo-txs");
  const tmore = el("button", "dt-more", ""); tmore.type = "button"; tmore.hidden = true;
  tmore.addEventListener("click", () => { txAll = !txAll; renderPortfolio(); });
  const tempty = el("div", "pfo-empty");
  tg.sec.append(tlist, tmore, tempty);
  const foot = el("p", "pf-rf pfo-foot", "Kept in this computer's data folder (userdata.json). Only symbol lookups go to Yahoo, as for the watchlist. Not tax advice and no recommendations.");
  scroll.prepend(bar, note);
  scroll.append(foot);
  panel.append(head, scroll);
  dom = { panel, acct, eye, add, tbl, note, sum, tax, ptable, pbody, pempty, sorts, allocBtns, svg, alist, div, vnote, vhost, vkey, vrows, vsplit,
          tlist, tmore, tempty, rows: new Map(), txRows: new Map(), acctSig: "", allocSig: "", txSig: "", splitSig: "", eqKey: "" };
}
/** The chart symbol when it is held (the form's starting symbol), else none. */
function heldOrChartSymbol(){
  const s = K(viewOnScreen(state).symbol);
  return bookOf("all").positions.some(p => p.sym === s) ? s : "";
}

function scheduleRender(){
  if(!started || renderTimer) return;
  renderTimer = setTimeout(() => { renderTimer = null; renderPortfolio(); }, 0);
}
/** Paint what is seen (the tab, the table) from the document and the live figures. */
export function renderPortfolio(){
  if(!started) return;
  const table = drawerOpen() === TABLE_ID;
  if(!(shown && dom) && !table){ clearRetry(); return; }
  portfolioStats.renders++;
  const m = model();
  if(shown && dom) paint(m);
  if(table) paintTable(m);
  // what is due: the histories of the value chart (while the tab is seen), sectors for that view
  askHistories([...m.pending, ...(m.benchState === "pending" ? [m.bench] : []), ...m.retry]);
  armRetry(m);
  if(shown && pref("pfAlloc") === "sector") askSectors(m.view.rows);
}
function paint(m){
  const { view, book } = m, s = view.summary;
  // header: the account filter (shown with two or more accounts) and the eye
  const accs = accounts(), asig = accs.map(a => a.id + ":" + a.name).join(",") + "|" + m.acc;
  if(dom.acctSig !== asig){
    dom.acctSig = asig;
    dom.acct.textContent = "";
    const all = el("option", null, "All accounts"); all.value = "all"; dom.acct.append(all);
    for(const a of accs){ const o = el("option", null, a.name); o.value = a.id; dom.acct.append(o); }
    dom.acct.value = m.acc;
    dom.acct.hidden = accs.length < 2;
  }
  const priv = !!pref("privacy");
  setCls(dom.eye, "pfo-eye" + (priv ? " hid" : ""));
  setAttr(dom.eye, "aria-pressed", priv ? "true" : "false");
  const eyeTip = priv ? "Personal data hidden from the chart and chart images: show it" : "Hide personal data from the chart and chart images (privacy when sharing an image)";
  setAttr(dom.eye, "aria-label", eyeTip);
  if(dom.eye.dataset.tipText !== eyeTip){ dom.eye.dataset.tipText = eyeTip; setTip(dom.eye, eyeTip); }
  // notes: prices still coming, an oversell
  const notes = [];
  if(s.unpriced) notes.push(`${s.unpriced} position${s.unpriced === 1 ? "" : "s"} without a price yet; ${s.unpriced === 1 ? "it is" : "they are"} left out of the totals.`);
  if(book.issues.size) notes.push([...book.issues.values()][0] + (book.issues.size > 1 ? ` (and ${book.issues.size - 1} more)` : ""));
  setText(dom.note, notes.join(" "));
  if(dom.note.hidden !== !notes.length) dom.note.hidden = !notes.length;
  // summary
  const S = dom.sum, has = book.count > 0;
  setText(S.value.dd, has ? fmtMoney(s.value) : "—");
  setText(S.day.dd, s.dayPL != null ? `${fmtMoney(s.dayPL, { sign: true })} (${signedPct(s.dayPct, 2)})` : "—");
  setCls(S.day.dd, "num " + signCls(s.dayPL));
  setText(S.unreal.dd, s.unrealized != null ? `${fmtMoney(s.unrealized, { sign: true })} (${signedPct(s.unrealizedPct)})` : "—");
  setCls(S.unreal.dd, "num " + signCls(s.unrealized));
  setText(S.real.dd, has ? fmtMoney(s.realizedYTD, { sign: true }) : "—");
  setCls(S.real.dd, "num " + signCls(s.realizedYTD));
  setText(S.st.dd, has ? fmtMoney(s.realizedYTDst, { sign: true }) : "—");
  setText(S.lt.dd, has ? fmtMoney(s.realizedYTDlt, { sign: true }) : "—");
  setText(S.realAll.dd, has ? fmtMoney(s.realizedAll, { sign: true }) : "—");
  setCls(S.realAll.dd, "num " + signCls(s.realizedAll));
  setText(S.cash.dd, has ? fmtMoney(s.cash) : "—");
  setText(S.real.dt, `Realised P/L ${todayStr().slice(0, 4)}`);
  // positions
  paintPositions(view.rows);
  // allocation
  const al = pref("pfAlloc");
  for(const [id, b] of dom.allocBtns) setAttr(b, "aria-pressed", id === al ? "true" : "false");
  const asig2 = al + "|" + m.slices.map(x => x.key + ":" + x.pct.toFixed(1)).join(",");
  if(dom.allocSig !== asig2){
    dom.allocSig = asig2;
    dom.svg.textContent = ""; dom.alist.textContent = "";
    const paths = donutPaths(m.slices);
    paths.forEach((p, i) => {
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", p.d); path.setAttribute("fill-rule", "evenodd");
      path.setAttribute("class", "pfo-s " + sliceCls(m.slices[i], i));
      dom.svg.append(path);
    });
    m.slices.forEach((x, i) => {
      const li = el("li"), sw = el("span", "pfo-sw " + sliceCls(x, i)); sw.setAttribute("aria-hidden", "true");
      li.append(sw, el("span", "pfo-al", x.label), el("span", "pfo-ap num", x.pct.toFixed(1) + "%"));
      dom.alist.append(li);
    });
    setAttr(dom.svg, "aria-label", m.slices.length ? `Allocation by ${al}: ` + m.slices.map(x => `${x.label} ${x.pct.toFixed(1)}%`).join(", ") : "Allocation: nothing priced yet");
    dom.svg.closest(".pfo-abox").hidden = !m.slices.length;
  }
  // item 29: dividend income
  paintDividends(dom.div, m.div, { setText, setCls, setAttr, setShown, fmtMoney, fmtMoneyShort, openSymbol, add: addDividends, remove: removeDividends, edit: editDividend,
                                   accountName, many: accounts().length > 1, hasTxs: txs().length > 0, year: todayStr().slice(0, 4),
                                   repaint: () => renderPortfolio(), sigExtra: pref("thousands"), fallback: dom.add });
  // value
  paintValue(m);
  // transactions
  paintTxs(m);
}
const SLICE_N = 8;
const sliceCls = (x, i) => x.key === "__cash" ? "pfo-cash" : x.key === "__other" ? "pfo-other" : "pfo-c" + (i % SLICE_N);
function paintPositions(rows){
  const sort = parseSort(pref("pfSort"));
  for(const [id, th] of dom.sorts){
    const on = sort.key === id;
    if(on) setAttr(th, "aria-sort", sort.dir === "asc" ? "ascending" : "descending");
    else if(th.hasAttribute("aria-sort")){ th.removeAttribute("aria-sort"); portfolioStats.writes++; }
  }
  const want = rows.map(r => r.sym);
  for(const [sym, r] of dom.rows) if(!want.includes(sym)){ r.tr.remove(); dom.rows.delete(sym); }
  rows.forEach((r, i) => {
    let x = dom.rows.get(r.sym);
    if(!x){
      const tr = el("tr");
      const th = el("th", "pf-p"); th.scope = "row";
      const open = el("button", "pfo-open"); open.type = "button";
      const sym = el("b", null, r.sym), sh = el("span", "pfo-sh");
      open.append(sym, sh);
      open.addEventListener("click", () => openSymbol(r.sym));
      th.append(open);
      const cells = ["value", "day", "total"].map(() => { const td = el("td", "num"); const a = el("span", "pfo-a"), b = el("span", "pfo-b"); td.append(a, b); return { td, a, b }; });
      tr.append(th, ...cells.map(c => c.td));
      x = { tr, open, sh, cells };
      dom.rows.set(r.sym, x);
    }
    if(dom.pbody.children[i] !== x.tr) dom.pbody.insertBefore(x.tr, dom.pbody.children[i] || null);
    setText(x.sh, `${trimNum(r.shares, 4)} sh @ ${fmtPrice(r.avgCost, pricePrec(r.avgCost))}`);
    const [cv, cd, ct] = x.cells;
    setText(cv.a, r.value != null ? fmtMoneyShort(r.value) : "—"); setText(cv.b, r.weight != null ? r.weight.toFixed(1) + "%" : "");
    setText(cd.a, r.dayPL != null ? fmtMoneyShort(r.dayPL, { sign: true }) : "—"); setText(cd.b, r.dayPct != null ? signedPct(r.dayPct, 2) : "");
    setCls(cd.td, "num " + signCls(r.dayPL));
    setText(ct.a, r.totalPL != null ? fmtMoneyShort(r.totalPL, { sign: true }) : "—"); setText(ct.b, r.totalPct != null ? signedPct(r.totalPct) : "");
    setCls(ct.td, "num " + signCls(r.totalPL));
    const label = `${r.sym}: ${trimNum(r.shares, 4)} shares at an average ${fmtPrice(r.avgCost, pricePrec(r.avgCost))}` +
      (r.last != null ? `, last ${fmtPrice(r.last, pricePrec(r.last))}, value ${fmtMoney(r.value)}` : ", no price yet") +
      (r.dayPL != null ? `, day ${fmtMoney(r.dayPL, { sign: true })}` : "") + (r.totalPL != null ? `, total ${fmtMoney(r.totalPL, { sign: true })}` : "") + ". Open its chart";
    setAttr(x.open, "aria-label", label);
    if(x.open.dataset.tipText !== label){ x.open.dataset.tipText = label; setTip(x.tr, label.replace(". Open its chart", "")); }
  });
  const none = !rows.length;
  if(dom.ptable.hidden !== none) dom.ptable.hidden = none;
  if(none){
    if(txs().length) mountEmptyState(dom.pempty, "positions", { compact: true });
    else clearEmptyState(dom.pempty);
  } else clearEmptyState(dom.pempty);
}
function openSymbol(sym){
  if(K((activeChart()?.model ?? state).symbol) !== K(sym)) setSymbol(sym);
  showChartView();
}
function paintValue(m){
  const c = m.curve;
  const lines = [];
  if(!txs().length) lines.push("");
  else if(m.pending.length) lines.push(`Loading daily prices (${m.have} of ${m.syms.length})…`);
  if(m.failed.length) lines.push(`No daily prices for ${m.failed.join(", ")}: valued at the last trade price.`);
  if(m.benchState === "failed") lines.push(`No daily prices for the benchmark ${m.bench}.`);
  if(m.retry.length) lines.push("ChartDesk tries again in a minute.");
  if(c && c.days < 1 && !m.pending.length) lines.push("The value chart starts once there is more than one day.");
  setText(dom.vnote, lines.filter(Boolean).join(" "));
  const R = dom.vrows;
  const pct = v => fin(v) ? signedPct(v * 100, 2) : "—";
  const ready = c && !m.pending.length;
  // fix round 1: under a year of history the money-weighted figures are over the period, as the
  // time-weighted one is (a yearly rate from two weeks says nothing: +3% read "+116.11%/yr")
  const yearly = !!c?.yearly;
  const mwOf = (annual, period) => !ready ? null : yearly ? annual : period;
  const mwText = v => fin(v) ? pct(v) + (yearly ? "/yr" : "") : "—";
  setText(R.twr.dd, ready && fin(c.twr) ? pct(c.twr) + (fin(c.twrAnnual) ? ` (${pct(c.twrAnnual)}/yr)` : "") : "—");
  setCls(R.twr.dd, "num " + (ready ? signCls(c.twr) : ""));
  const mine = mwOf(c?.xirr, c?.mwr), theirs = mwOf(c?.benchXirr, c?.benchMwr);
  setText(R.xirr.dt, yearly ? "Money-weighted (XIRR)" : "Money-weighted return");
  setText(R.xirr.dd, mwText(mine));
  setCls(R.xirr.dd, "num " + signCls(mine));
  setText(R.bench.dt, `${m.bench}, same cash flows`);
  setText(R.bench.dd, mwText(theirs));
  setCls(R.bench.dd, "num " + signCls(theirs));
  setText(R.paid.dd, c ? fmtMoney(c.paidIn) : "—");
  const tw = "Time-weighted: the growth of $1 kept invested throughout, so deposits and withdrawals do not move it (compare it with an index's return).";
  const mw = yearly ? "Money-weighted (XIRR): the yearly rate your actual deposits, withdrawals and today's value correspond to, so their timing counts."
                    : "Money-weighted: the return over the whole period that your actual deposits, withdrawals and today's value correspond to, so their timing counts (under a year of history: not raised to a yearly rate).";
  const bw = `The benchmark bought and sold with the same money on the same days (dividends reinvested): its money-weighted return${yearly ? " a year" : " over the period"}`;
  if(R.twr.row.dataset.tip !== String(yearly)){ R.twr.row.dataset.tip = String(yearly); setTip(R.twr.row, tw); setTip(R.xirr.row, mw); setTip(R.bench.row, bw);
    setTip(R.paid.row, "Deposits less withdrawals, plus buys beyond the cash recorded (counted as money paid in on their day)"); }
  // the chart: drawn when every price is in (a partial curve would read as a fall or a jump)
  const pts = ready && c.points.length > 1 ? c.points : [];
  const key = pts.length ? `${m.acc}|${pts.length}|${pts[0].time}|${pts[pts.length - 1].time}|${pts[pts.length - 1].value.toFixed(2)}|${c.bench ? c.bench.length + ":" + (c.bench[c.bench.length - 1]?.value || 0).toFixed(2) : "-"}` : "";
  const hide = !pts.length;
  if(dom.vhost.hidden !== hide) dom.vhost.hidden = hide;
  setText(dom.vkey, hide ? "" : `Portfolio · ${m.bench} with the same cash flows (dividends reinvested) · since ${c.start}`);
  if(key !== dom.eqKey){
    dom.eqKey = key;
    if(!hide){
      if(!eqChart) eqChart = createEquityChart(dom.vhost);
      eqChart.setData(pts, c.bench || []);
      setAttr(dom.vhost, "aria-label", `Portfolio value since ${c.start}: ${fmtMoney(pts[pts.length - 1].value)} now; ${m.bench} with the same cash flows ${c.bench?.length ? fmtMoney(c.bench[c.bench.length - 1].value) : "not available"}`);
    }
  }
  // splits Yahoo knows of that no transaction records (the shares would be wrong after them)
  // fix round 1: per account (a split transaction scales its own account's lots): each hint names
  // its account when there are several, and its button fills that account in
  const many = accounts().length > 1;
  const ssig = m.splitsHint.map(x => `${x.sym}|${x.day}|${x.ratio}|${x.account}|${many ? accountName(x.account) : ""}`).join(",");
  if(dom.splitSig !== ssig){
    dom.splitSig = ssig;
    dom.vsplit.textContent = "";
    for(const x of m.splitsHint.slice(0, 4)){
      const p = el("p", "dt-note pfo-split");
      const r = x.ratio >= 1 ? `${trimNum(x.ratio)}:1` : `1:${trimNum(1 / x.ratio)}`;
      const where = many && accountName(x.account) ? ` in ${accountName(x.account)}` : "";
      p.append(el("span", null, `${x.sym} split ${r} on ${x.day} while held${where}; no split transaction records it. `));
      const b = el("button", "dt-more", "Add the split"); b.type = "button";
      if(where) b.setAttribute("aria-label", `Add the ${x.sym} split${where}`);
      b.addEventListener("click", () => openTxDialog({ prefill: { type: "split", symbol: x.sym, date: x.day, qty: x.ratio, account: x.account } }));
      p.append(b);
      dom.vsplit.append(p);
    }
  }
}
function paintTxs(m){
  const list = sortTxs(txsOf(m.acc)).reverse();            // newest first (same day: the last applied first)
  const shownList = txAll ? list : list.slice(0, TX_SHOWN);
  // fix round 1: the number format too (the amounts are grouped by settings.thousands)
  const sig = shownList.map(t => t.id + ":" + JSON.stringify([t.date, t.type, t.symbol, t.qty, t.price, t.fees, t.account, t.note])).join(",") + "|" + m.book.issues.size + "|" + accounts().map(a => a.name).join()
              + "|" + pref("thousands");
  if(sig !== dom.txSig){
    dom.txSig = sig;
    dom.tlist.textContent = "";
    for(const t of shownList) dom.tlist.append(txRow(t, m.book.issues.get(t.id)));
  }
  setText(dom.tmore, txAll ? "Show fewer" : `Show all ${list.length}`);
  const more = list.length > TX_SHOWN;
  if(dom.tmore.hidden !== !more) dom.tmore.hidden = !more;
  if(!list.length) mountEmptyState(dom.tempty, "transactions", { compact: true, action: () => openTxDialog() });
  else clearEmptyState(dom.tempty);
  restoreFocus();
}
/* Fix round 1: keyboard focus after an edit. The list is rebuilt by the render that follows (a
   timer), so the control that had focus (the ✕ pressed, the dialog's opener ✎, the toast's Undo)
   is gone by then and focus fell to the page. An edit names where focus goes instead, applied
   once the list is repainted and only if focus is still lost (nowhere the user put it since):
   after a delete the row now in its place (the next older one; the last one when it was last; Add
   transaction when none is left), after an Undo the row brought back, after a save the saved
   transaction's ✎. {id, kind: "rm" | "edit", index, at} */
let pendingFocus = null;
export const FOCUS_WAIT_MS = 3000;
const focusLost = () => { const a = document.activeElement; return !a || a === document.body || a.isConnected === false; };
function focusAfterRender(spec){ pendingFocus = { ...spec, at: Date.now() }; }
function restoreFocus(){
  const p = pendingFocus;
  if(!p || !dom) return;
  pendingFocus = null;
  if(Date.now() - p.at > FOCUS_WAIT_MS || !focusLost()) return;
  const lis = [...dom.tlist.children];
  let li = p.id ? lis.find(x => x.dataset.id === p.id) : null;
  if(!li && p.index != null && lis.length) li = lis[Math.min(p.index, lis.length - 1)];
  const target = li ? li.querySelector(p.kind === "rm" ? ".pfo-rm" : ".pfo-ib") : dom.add;
  target?.focus?.();
}
function txRow(t, issue){
  const li = el("li", "pfo-tx"); li.dataset.id = t.id;
  const main = el("div", "pfo-txm");
  const top = el("div", "pfo-txt");
  top.append(el("span", "pfo-txd num", t.date), el("span", "pfo-badge " + t.type, TX_LABEL[t.type]));
  if(t.symbol) top.append(el("b", "pfo-txs", t.symbol));
  const c = cashOf(t);
  const amt = el("span", "pfo-txa num " + (c > 0 ? "up" : c < 0 ? "" : ""), t.type === "split" ? "" : fmtMoney(c, { sign: true }));
  top.append(amt);
  const det = el("div", "pfo-txx");
  const words = t.type === "buy" || t.type === "sell" ? `${trimNum(t.qty)} × ${fmtPrice(t.price, pricePrec(t.price))}` + (t.fees ? ` · fees ${fmtNum(t.fees, 2)}` : "")
              : t.type === "dividend" ? [t.qty > 0 ? `${trimNum(t.qty)} × ${fmtNum(t.price, 4)}` : "", t.fees ? `tax withheld ${fmtNum(t.fees, 2)}` : ""].filter(Boolean).join(" · ")
              : t.type === "split" ? (t.qty >= 1 ? `${trimNum(t.qty)} for 1` : `1 for ${trimNum(1 / t.qty)}`)
              : t.fees ? `fees ${fmtNum(t.fees, 2)}` : "";
  const parts = [words, accounts().length > 1 ? accountName(t.account) : "", t.note].filter(Boolean);
  det.textContent = parts.join(" · ");
  main.append(top, det);
  if(issue){ const w = el("div", "pfo-txw", issue); main.append(w); }
  const acts = el("div", "pfo-txb");
  const ed = el("button", "pfo-ib", "✎"); ed.type = "button";
  const what = `${TX_LABEL[t.type]} ${t.symbol || ""} ${t.date}`.replace(/\s+/g, " ");
  ed.setAttribute("aria-label", `Edit ${what}`); setTip(ed, "Edit");
  ed.addEventListener("click", () => { const cur = txs().find(x => x.id === t.id); if(cur) openTxDialog({ tx: cur }); });
  const rm = el("button", "pfo-ib pfo-rm", "✕"); rm.type = "button";
  rm.setAttribute("aria-label", `Delete ${what}`); setTip(rm, "Delete (with Undo)");
  rm.addEventListener("click", () => deleteTx(t.id));
  acts.append(ed, rm);
  li.append(main, acts);
  return li;
}

/* ---------------- edits ---------------- */
/** Add `tx` (or replace transaction `editId` by it). Returns true. */
function saveTx(tx, editId = null){
  const p = pf(), t = normTx(tx);
  if(editId){
    const i = p.transactions.findIndex(x => x.id === editId);
    if(i < 0){ toast("That transaction is no longer there (changed in another window?)"); return false; }
    p.transactions[i] = { ...p.transactions[i], ...t, id: editId };
    toast(`${TX_LABEL[t.type]} ${t.symbol || ""} ${t.date} saved`.replace(/\s+/g, " "), 4000, { id: "pfo-save" });
  } else {
    t.id = newId("t", p.transactions.map(x => x.id));
    p.transactions.push(t);
    lastAccount = t.account;
    const what = t.type === "buy" || t.type === "sell" ? `${TX_LABEL[t.type]} of ${trimNum(t.qty)} ${t.symbol}` : `${TX_LABEL[t.type]} ${t.symbol || ""}`;
    toast(`${what.trim()} on ${t.date} added to the portfolio`, 4000, { id: "pfo-save" });
  }
  edited();
  // fix round 1: its ✎ once the list is repainted (when the dialog's opener went with the old list:
  // the ✎ of an edit, "Add the split", the empty list's button)
  focusAfterRender({ id: editId || t.id, kind: "edit" });
  announceSoon("portfolio", "Saved.", 200);
  return true;
}
/** Item 29: record past dividends (dividends-model.js pastDividends entries) as dividend
    transactions in one edit, through the same commit as every edit, with one Undo for them all. */
function addDividends(list){
  const p = pf(), ids = p.transactions.map(x => x.id), added = [];
  for(const o of list || []){
    const t = normTx(dividendTx(o));
    if(txErrors(t, { today: todayStr() }).length) continue;
    t.id = newId("t", ids); ids.push(t.id);
    p.transactions.push(t); added.push(t);
  }
  if(!added.length) return 0;
  edited();
  const total = added.reduce((s, t) => s + cashOf(t), 0);
  const what = added.length === 1 ? `Dividend ${added[0].symbol} ${added[0].date} ${fmtMoney(total)} added`
                                  : `${added.length} dividends added (${fmtMoney(total)})`;
  toast(what, 10000, { id: "pfo-div", action: { label: "Undo", run: () => {
    const q = pf();
    let n = 0;
    for(const t of added){ const i = q.transactions.findIndex(x => x.id === t.id); if(i >= 0){ q.transactions.splice(i, 1); n++; } }
    if(n) edited();
  } } });
  announceSoon("portfolio", what + ".", 200);
  return added.length;
}
/** Item 29 fix round 2: remove dividends recorded twice (the ones added here; dividends-model.js
    doubles), in one edit through the same commit, with one Undo that puts them back where they were. */
function removeDividends(ids){
  const p = pf(), gone = [];
  for(const id of ids || []){ const i = p.transactions.findIndex(x => x.id === id); if(i >= 0) gone.push({ i, t: p.transactions.splice(i, 1)[0] }); }
  if(!gone.length) return 0;
  edited();
  const total = gone.reduce((s, g) => s + cashOf(normTx(g.t)), 0);
  const what = gone.length === 1 ? `Dividend ${gone[0].t.symbol} ${gone[0].t.date} ${fmtMoney(total)} removed` : `${gone.length} dividends removed (${fmtMoney(total)})`;
  toast(what, 10000, { id: "pfo-div", action: { label: "Undo", run: () => {
    const q = pf();
    let n = 0;
    for(const g of gone.slice().reverse()) if(!q.transactions.some(x => x.id === g.t.id)){ q.transactions.splice(Math.min(g.i, q.transactions.length), 0, g.t); n++; }
    if(n) edited();
  } } });
  announceSoon("portfolio", what + ".", 200);
  return gone.length;
}
/** Item 29: the transaction form filled in with a past dividend (to change it before it is saved). */
function editDividend(o){ openTxDialog({ prefill: dividendTx(o) }); }
let lastAccount = null;
function deleteTx(id){
  const p = pf(), i = p.transactions.findIndex(x => x.id === id);
  if(i < 0) return;
  const shownAt = dom ? [...dom.tlist.children].findIndex(x => x.dataset.id === id) : -1;
  const [t] = p.transactions.splice(i, 1);
  edited();
  const what = `${TX_LABEL[t.type] || "Transaction"} ${t.symbol || ""} ${t.date}`.replace(/\s+/g, " ");
  toast(`${what} deleted`, 10000, { id: "pfo-del", action: { label: "Undo", run: () => {
    const q = pf();
    if(q.transactions.some(x => x.id === t.id)) return;
    q.transactions.splice(Math.min(i, q.transactions.length), 0, t);
    edited();
    focusAfterRender({ id: t.id, kind: "rm" });            // fix round 1: on the row brought back
  } } });
  // fix round 1: keyboard focus stays in the list, on the row now in the deleted one's place (was a
  // requestAnimationFrame that ran before the list was rebuilt, so focus fell to the page)
  focusAfterRender({ kind: "rm", index: Math.max(0, shownAt) });
}
function addAccount(name){
  // fix round 2: one rule for every name (portfolio-model.js cleanAccountName: trimmed, cut to 40,
  // trimmed again) and the lookup by it, as the import's accountFor matches
  const p = pf(), n = cleanAccountName(name) || "Brokerage";
  const ex = p.accounts.find(a => sameAccount(a.name, n));
  if(ex) return ex.id;
  const id = newId("a", p.accounts.map(a => a.id));
  p.accounts.push({ id, name: n });
  return id;
}
function importTxs(list, memo){
  const p = pf();
  // accounts the file named (made now) and the "new account" choice; fix round 1: only the names
  // a transaction being imported goes to (a column mapped by mistake and set back, a row skipped
  // or a duplicate made an empty account each)
  const used = new Set(list.map(t => t?.account));
  const remap = new Map();
  for(const [k, name] of Object.entries(memo?.names || {})) if(used.has(k)) remap.set(k, addAccount(name));
  let fallback = null;
  const ids = p.transactions.map(x => x.id);
  let n = 0;
  for(const raw of list){
    const t = normTx(raw);
    if(remap.has(t.account)) t.account = remap.get(t.account);
    else if(t.account === "__new" || !t.account || !p.accounts.some(a => a.id === t.account)) t.account = fallback || (fallback = p.accounts[0]?.id || addAccount("Brokerage"));
    t.id = newId("t", ids); ids.push(t.id);
    delete t.dup;
    p.transactions.push(t); n++;
  }
  // final audit A3: the dividends added from the Dividend income section that imported broker rows replace (the
  // payment as received: dividends-model.js recordedBefore's `replace`), in the same edit
  const gone = new Set(memo?.replace || []);
  let r = 0;
  for(let i = p.transactions.length - 1; i >= 0 && gone.size; i--){
    const x = p.transactions[i];
    if(gone.has(x.id) && x.type === "dividend"){ p.transactions.splice(i, 1); r++; }
  }
  if(memo?.sig) rememberMapping(p.importMappings, memo.sig, { mapping: memo.mapping, dateFormat: memo.dateFormat, account: memo.account || fallback, at: new Date().toISOString() });
  edited();
  toast(`${n} transaction${n === 1 ? "" : "s"} imported` + (r ? ` (replacing ${r} dividend${r === 1 ? "" : "s"} added here)` : ""), 6000, { id: "pfo-import" });
  return n;
}

/* ---------------- after any change: holdings, the chart, the quotes ---------------- */
function afterChange(){
  syncHoldings();
  quoteSymbolsChanged();
  syncChart();
  scheduleRender();
  for(const fn of [...changeFns.values()]){ try{ fn(); }catch(e){ /* a listener must not stop the others */ } }   // item 35
}
/** Keep the Holdings watchlist equal to the open positions (all accounts). */
export function syncHoldings(){
  const d = getDoc(); if(!d || !Array.isArray(d.watchlists)) return false;
  const syms = openSymbols(txs());
  if(!syncHoldingsList(d, syms)) return false;
  portfolioStats.holdingsSyncs++;
  commit();
  const l = activeOf(d);
  if(l && l.auto){
    state.watch = flatSymbols(l);
    renderWatchRows();
    refreshWatchlist({ listChanged: true });
  }
  watchlistsRemote();
  return true;
}
/** The held symbols whose quotes the watchlist's call carries while the tab or the table is seen. */
const quoteSyms = () => (shown || drawerOpen() === TABLE_ID) ? bookOf(account()).positions.map(p => p.sym) : [];

/* ---------------- the chart: average cost, trades, the legend ---------------- */
/** The symbol whose bars chart model `m` shows (their meta's; mid-load the previous one's). */
const chartSym = m => K(m.meta?.symbol || viewOnScreen(m).symbol);
/* Item 39: what this module keeps for one chart: the line and the trades last handed to it, its legend line. */
const LAYER = Symbol("portfolio");
const my = inst => inst.layer(LAYER, () => ({ sentPos: null, sentTrades: null, tradesKey: null, readout: null }));
function chartOn(){ return !!pref("pfOnChart") && !pref("privacy"); }
/** Chart `inst`'s last price: the header's for the active chart (it shows that chart's symbol), else its last close. */
function chartLast(inst){
  if(inst === activeChart()){ const f = headerFigures(); return f && fin(f.price) ? f.price : null; }
  const cs = inst.model.candles, c = cs[cs.length - 1];
  return c && fin(c.close) ? c.close : null;
}
/** Hand chart `inst` the average-cost line and the trades of the symbol on its screen (only when they
    changed), and repaint its legend's position line. */
function syncChartOf(inst){
  portfolioStats.chartSyncs++;
  const m = inst.model, L = my(inst), hint = m.meta?.priceHint;
  const sym = chartSym(m);
  const on = chartOn();
  const pos = on && sym ? bookOf("all").positions.find(p => p.sym === sym) || null : null;
  const last = chartLast(inst);
  const prec = pricePrec(pos?.avgCost ?? last ?? 1, hint);
  const line = pos ? avgCostLine(pos, last, v => fmtPrice(v, prec)) : null;
  const pk = sym + "|" + JSON.stringify(line);
  if(pk !== L.sentPos){ L.sentPos = pk; inst.view.setPosition(sym, line); }
  // the trades change only with the transactions, the symbol or the switches (not with a tick)
  const tkey = [sym, on, txVersion, txs().length, accounts().map(a => a.id + a.name).join(), hint, pref("thousands")].join("|");
  if(tkey !== L.tradesKey){
    L.tradesKey = tkey;
    let items = null;
    if(on && sym){
      const list = tradeItems(txs(), sym, { accountName: id => accounts().length > 1 ? accountName(id) : "" });
      items = list.length ? list.map(x => ({ ...x, ...tradeTip(x, v => fmtPrice(v, pricePrec(v, hint)), v => fmtNum(v, 2)) })) : null;
    }
    const tk = sym + "|" + JSON.stringify(items);
    if(tk !== L.sentTrades){ L.sentTrades = tk; inst.view.setTrades(sym, items); }
  }
  // the legend's line, kept here (the legend asks on every crosshair frame: no work there)
  L.readout = pos ? positionReadout(pos, last, { fmt: (x, d) => fmtNum(x, d), prec: pricePrec(pos.avgCost, hint) }) : null;
  renderPositionLine(inst);
}
/** Every chart: the average-cost line, the trades and the legend's position line of its symbol. */
export function syncChart(){
  if(!started) return;
  forEachChart(syncChartOf);
}
const legendReadout = inst => started && chartOn() ? my(inst).readout : null;
/** The loader's repaints (a load, a cached paint, a revalidation, a live tick, a symbol change):
    the chart's lines follow the symbol and its price; the tab follows while it is seen. */
export function portfolioTick(){
  if(!started) return;
  syncChart();
  if(shown || drawerOpen() === TABLE_ID) scheduleRender();
}

/* ---------------- the table (the bottom drawer) ---------------- */
const TABLE_ID = "pftable";
let tableEls = null;
function toggleTable(){
  if(drawerOpen() === TABLE_ID){ closeDrawer(TABLE_ID); return; }
  openDrawer({ id: TABLE_ID, title: "Portfolio: positions", mount: mountTable, onClose: () => {
    tableEls = null;
    if(dom) dom.tbl.setAttribute("aria-expanded", "false");
    quoteSymbolsChanged();
  } });
  if(dom){ dom.tbl.setAttribute("aria-expanded", "true"); dom.tbl.setAttribute("aria-controls", "drawer"); }
  quoteSymbolsChanged();
  renderPortfolio();
  tableEls?.firstSort?.focus?.();
}
function mountTable(bodyEl){
  const scroll = el("div", "wt-scroll");
  const t = el("table", "wt pfo-wt");
  const cap = el("caption", "sr-only", "Positions");
  const thead = el("thead"), hr = el("tr"), tbody = el("tbody"), tfoot = el("tfoot");
  const ths = new Map();
  let first = null;
  for(const c of POSITION_COLUMNS){
    const th = el("th"); th.scope = "col";
    if(c.sort === false) th.textContent = c.label;
    else {
      const b = el("button", "wt-sort", c.label); b.type = "button";
      b.addEventListener("click", () => setPref("pfSort", nextSort(pref("pfSort"), c.id)));
      th.append(b); first = first || b;
    }
    hr.append(th); ths.set(c.id, th);
  }
  thead.append(hr); t.append(cap, thead, tbody, tfoot);
  scroll.append(t);
  const note = el("p", "wt-note pfo-wtnote", "Day P/L = shares × the day's change of one share. The 30-day line is the daily close.");
  const bar = el("div", "wt-bar"); bar.append(note);
  bodyEl.append(bar, scroll);
  tableEls = { tbody, tfoot, ths, firstSort: first, sig: "" };
}
function spark(sym){
  const h = dailyHistory(sym);
  if(!h?.bars?.length) return null;
  const bars = liveBars(sym, h), cut = bars[bars.length - 1].time;
  const from = new Date(Date.parse(cut + "T00:00:00Z") - 30 * 86400000).toISOString().slice(0, 10);
  const pts = bars.filter(b => b.time > from).map(b => b.close);
  if(pts.length < 2) return null;
  const lo = Math.min(...pts), hi = Math.max(...pts), w = 80, hgt = 22;
  const xy = pts.map((v, i) => `${(i / (pts.length - 1) * w).toFixed(1)},${(hi > lo ? hgt - 1 - (v - lo) / (hi - lo) * (hgt - 2) : hgt / 2).toFixed(1)}`);
  return { d: "M" + xy.join("L"), up: pts[pts.length - 1] >= pts[0], first: pts[0], last: pts[pts.length - 1] };
}
function paintTable(m){
  if(!tableEls) return;
  const sort = parseSort(pref("pfSort"));
  for(const [id, th] of tableEls.ths){
    if(sort.key === id) th.setAttribute("aria-sort", sort.dir === "asc" ? "ascending" : "descending");
    else th.removeAttribute("aria-sort");
  }
  const rows = m.view.rows;
  const cell = (v, cls = "") => { const td = el("td", "num " + cls, v); return td; };
  // fix round 1: every figure a cell shows (an edit moves the average cost and the total P/L with
  // the price unchanged), the name, the totals, the number format and each 30-day line's history
  const s0 = m.view.summary;
  const sig = JSON.stringify([pref("thousands"), rows.map(r => [r.sym, r.name, r.shares, r.avgCost, r.cost, r.last, r.value, r.dayPL, r.totalPL, r.totalPct, r.weight]),
                              [s0.invested, s0.dayPL, s0.unrealized, s0.unrealizedPct], rows.map(r => { const h = dailyHistory(r.sym); return h?.bars ? h.bars.length + ":" + h.at : 0; })]);
  if(sig === tableEls.sig) return;
  tableEls.sig = sig;
  tableEls.tbody.textContent = ""; tableEls.tfoot.textContent = "";
  for(const r of rows){
    const tr = el("tr");
    const th = el("th", "wt-symc"); th.scope = "row";
    const b = el("button", "wt-open", r.sym); b.type = "button"; b.addEventListener("click", () => openSymbol(r.sym));
    th.append(b);
    if(r.name){ const n = el("span", "wt-name", r.name); th.append(n); }
    tr.append(th, cell(trimNum(r.shares, 4)), cell(fmtPrice(r.avgCost, pricePrec(r.avgCost))), cell(r.last != null ? fmtPrice(r.last, pricePrec(r.last)) : "—"),
              cell(r.value != null ? fmtMoney(r.value) : "—"), cell(r.dayPL != null ? fmtMoney(r.dayPL, { sign: true }) : "—", signCls(r.dayPL)),
              cell(r.totalPL != null ? fmtMoney(r.totalPL, { sign: true }) : "—", signCls(r.totalPL)),
              cell(r.totalPct != null ? signedPct(r.totalPct) : "—", signCls(r.totalPct)), cell(r.weight != null ? r.weight.toFixed(1) + "%" : "—"));
    const sp = spark(r.sym), td = el("td", "pfo-spk");
    if(sp){
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 80 22"); svg.setAttribute("width", "80"); svg.setAttribute("height", "22");
      svg.setAttribute("role", "img"); svg.setAttribute("aria-label", `30 days: ${fmtPrice(sp.first, pricePrec(sp.first))} to ${fmtPrice(sp.last, pricePrec(sp.last))}`);
      const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
      p.setAttribute("d", sp.d); p.setAttribute("class", sp.up ? "up" : "down");
      svg.append(p); td.append(svg);
    } else td.textContent = "—";
    tr.append(td);
    tableEls.tbody.append(tr);
  }
  const s = m.view.summary, tr = el("tr");
  const th = el("th", null, "Total"); th.scope = "row";
  tr.append(th, cell(""), cell(""), cell(""), cell(fmtMoney(s.invested)), cell(s.dayPL != null ? fmtMoney(s.dayPL, { sign: true }) : "—", signCls(s.dayPL)),
            cell(s.unrealized != null ? fmtMoney(s.unrealized, { sign: true }) : "—", signCls(s.unrealized)),
            cell(s.unrealizedPct != null ? signedPct(s.unrealizedPct) : "—", signCls(s.unrealizedPct)), cell(""), cell(""));
  tableEls.tfoot.append(tr);
}

/* ---------------- settings ---------------- */
function registerSettings(){
  registerSettingsSection({ id: "portfolio", label: "Portfolio", order: 45,
    intro: "Your transactions stay in this computer's data folder. Positions, cash and gains are worked out from them." });
  registerSetting({ section: "portfolio", id: "pfOnChart", order: 10, label: "Show positions on the chart", kind: "toggle",
    hint: "A held symbol's average-cost line, an arrow at each buy and sell, and its P/L in the legend",
    get: () => !!pref("pfOnChart"), set: v => setPref("pfOnChart", !!v), defaultValue: PREF_DEFAULTS.pfOnChart });
  registerSetting({ section: "portfolio", id: "privacy", order: 20, label: "Hide personal data on the chart", kind: "toggle",
    hint: "The Portfolio tab's eye: nothing of your positions on the chart, so none in a chart image either",
    get: () => !!pref("privacy"), set: v => setPref("privacy", !!v), defaultValue: PREF_DEFAULTS.privacy });
  registerSetting({ section: "portfolio", id: "accounts", order: 30, label: "Accounts", kind: "custom",
    hint: "Rename an account here; one without transactions can be removed",
    render: host => { renderAccounts(host); return host; },
    sync: host => { if(host && host.dataset.sig !== accountsSig()) renderAccounts(host); } });
  registerSetting({ section: "portfolio", id: "import", order: 40, label: "Import transactions", kind: "action", action: "Import CSV…",
    hint: "A CSV file from your broker or a spreadsheet; rows already stored are left out",
    run: () => { closeSettings(); openImportDialog(); } });            // the dialog is a layer of its own
}
const accountsSig = () => accounts().map(a => a.id + ":" + a.name).join(",") + "|" + txs().map(t => t.account).join(",");
function renderAccounts(host){
  if(!host) return;
  host.textContent = "";
  host.dataset.sig = accountsSig();
  const list = el("ul", "pfo-accts");
  const counts = new Map();
  for(const t of txs()) counts.set(t.account, (counts.get(t.account) || 0) + 1);
  for(const a of accounts()){
    const li = el("li");
    const inp = el("input", "set-text"); inp.type = "text"; inp.value = a.name; inp.maxLength = ACCOUNT_NAME_MAX; inp.setAttribute("aria-label", `Name of account ${a.name}`);
    inp.addEventListener("change", () => {
      const n = cleanAccountName(inp.value);
      if(!n){ inp.value = a.name; return; }
      const cur = pf().accounts.find(x => x.id === a.id);
      if(cur && cur.name !== n){ cur.name = n; edited(); }
    });
    const n = counts.get(a.id) || 0;
    const info = el("span", "pfo-acn", `${n} transaction${n === 1 ? "" : "s"}`);
    const rm = el("button", "btn", "Remove"); rm.type = "button"; rm.disabled = n > 0;
    if(n > 0) setTip(rm, "It has transactions: delete or move them first");
    rm.addEventListener("click", () => {
      const p = pf(), i = p.accounts.findIndex(x => x.id === a.id);
      if(i < 0 || p.transactions.some(t => t.account === a.id)) return;
      p.accounts.splice(i, 1); edited(); renderAccounts(host);
    });
    li.append(inp, info, rm); list.append(li);
  }
  const add = el("button", "btn", "Add account"); add.type = "button";
  add.addEventListener("click", () => { addAccount(uniqueAccountName()); edited(); renderAccounts(host); host.querySelector("li:last-child input")?.focus(); });
  host.append(list, add);
}
function uniqueAccountName(){
  const names = new Set(accounts().map(a => cleanAccountName(a.name).toLowerCase()));
  if(!names.has("brokerage")) return "Brokerage";
  for(let n = 2; ; n++) if(!names.has("account " + n)) return "Account " + n;
}

/* ---------------- wiring ---------------- */
/** Settings keys changed (here, in the dialog, in another tab: toolbar.js applyPrefs). */
export function portfolioPrefsChanged(changed){
  if(!started || !changed) return;
  if(changed.some(k => k === "privacy" || k === "pfOnChart" || k === "thousands")){ syncChart(); }
  if(changed.some(k => ["pfAccount", "pfAlloc", "pfSort", "benchmark", "privacy", "thousands"].includes(k))){
    if(changed.includes("pfAccount")) quoteSymbolsChanged();
    scheduleRender();
  }
}
/** Fix round 1: the theme changed (toolbar.js applyTheme, next to item 14's drawdown chart): the
    value chart is recoloured in place (its background, text, grid, area and benchmark line were
    the old theme's until a reload). */
export function applyPortfolioTheme(){ eqChart?.applyTheme(); }
/** Another tab or browser changed the document (main.js applyRemote): the books, the lists, the chart. */
export function portfolioRemote(prev, next){
  if(!started) return;
  const a = JSON.stringify(prev?.portfolio ?? null), b = JSON.stringify(next?.portfolio ?? null);
  if(a === b) return;
  txVersion++; bookCache = new Map();
  afterChange();
}
export function initPortfolio(){
  if(started) return;
  started = true;
  initPortfolioForms({ save: saveTx, importTxs, accounts, addAccount, existing: () => txs(), mappings: () => pf().importMappings,
                       today: () => todayStr(), lastAccount: () => lastAccount,
                       // item 29 fix round 2: a dividend row whose ex-date one added here already records
                       dividendCheck: list => recordedBefore(txs(), list, s => divInfo(s).divs, { today: todayStr() }) });
  tab = registerSidebarTab({ id: "portfolio", label: "Portfolio", icon: ICON, order: 50, mount,
    onShow(){ shown = true; quoteSymbolsChanged(); renderPortfolio(); eqChart?.fit(); },
    onHide(){ shown = false; quoteSymbolsChanged(); } });
  addQuoteSymbols("portfolio", quoteSyms);
  onQuotes(keys => {
    if(shown || drawerOpen() === TABLE_ID){ const held = new Set(bookOf(account()).positions.map(p => p.sym)); if(keys.some(k => held.has(k))) scheduleRender(); }
  }, "portfolio");
  onRowFigures(sym => { if((shown || drawerOpen() === TABLE_ID) && bookOf(account()).positions.some(p => p.sym === sym)) scheduleRender(); }, "portfolio");
  onDailyHistory(() => { if(shown || drawerOpen() === TABLE_ID) scheduleRender(); }, "portfolio");
  // item 29: a held symbol's summary (its announced ex-date, pay date and rate) landed
  onSummary(k => { if(shown && bookOf(account()).positions.some(p => p.sym === k)) scheduleRender(); }, "portfolio");
  onCalData(() => { if(shown) scheduleRender(); }, "portfolio");              // item 33
  setPositionReadout(legendReadout);
  setShotGuard(() => syncChart());
  setHoldingsAction(() => { selectTab("portfolio", { open: true, focus: true }); });
  if(typeof document !== "undefined" && typeof document.addEventListener === "function")
    document.addEventListener("visibilitychange", () => { if(!document.hidden && (shown || drawerOpen() === TABLE_ID)) scheduleRender(); });
  registerSettings();
  syncHoldings();                       // a document from before item 28 with positions gets its Holdings list
}
/* ---------------- for later items ---------------- */
/** Item 33 (the calendar's "Holdings only"): the open positions' symbols, all accounts. */
export const heldSymbols = () => started ? bookOf("all").positions.map(p => p.sym) : [];
/** Item 29 (dividend income) and item 35 (account size): the open positions (shares, cost, average
    cost, lots by account) and the cash, all accounts or one. */
export const portfolioBook = (acc = "all") => bookOf(acc);
/** Item 35: the portfolio's value now (positions priced as in the tab, plus cash), or null when
    nothing is held. */
export function portfolioValue(acc = "all"){
  if(!started || !txs().length) return null;
  return portfolioView(bookOf(acc), figuresOf, { year: todayStr().slice(0, 4) }).summary.value;
}
/** Item 35 (the position calculator's account size): that value for all accounts and, with two or more
    accounts in use, each of them: [{id, name, value, unpriced (positions without a price, not in the
    value)}]; [] without transactions. onPortfolioChange(fn): the transactions or accounts changed
    (here or in another window). */
export function portfolioAccounts(){
  if(!started || !txs().length) return [];
  const used = accounts().filter(a => txs().some(t => t.account === a.id));
  const of = (id, name) => { const s = portfolioView(bookOf(id), figuresOf).summary; return { id, name, value: s.value, unpriced: s.unpriced }; };
  return [of("all", "All accounts"), ...(used.length > 1 ? used.map(a => of(a.id, a.name || a.id)) : [])];
}
const changeFns = new Map();
export function onPortfolioChange(fn, id = fn){
  changeFns.set(id, fn);
  return () => { if(changeFns.get(id) === fn) changeFns.delete(id); };
}
/** Item 29: open the transaction form with fields filled in (a dividend from a past ex-date). */
export { openTxDialog };
/** What the tab shows now (tests, the checker). */
export function portfolioInfo(){
  const m = started ? model() : null;
  return { shown, mounted: !!dom, account: account(), summary: m?.view.summary || null,
           rows: m ? m.view.rows.map(r => ({ sym: r.sym, shares: r.shares, avgCost: r.avgCost, last: r.last, value: r.value, dayPL: r.dayPL, totalPL: r.totalPL, weight: r.weight })) : [],
           slices: m?.slices || [], curve: m?.curve ? { start: m.curve.start, end: m.curve.end, points: m.curve.points.length, twr: m.curve.twr, xirr: m.curve.xirr,
           benchXirr: m.curve.benchXirr, mwr: m.curve.mwr, benchMwr: m.curve.benchMwr, yearly: m.curve.yearly,
           last: m.curve.points[m.curve.points.length - 1]?.value, benchLast: m.curve.bench?.[m.curve.bench.length - 1]?.value ?? null } : null,
           pending: m?.pending || [], failed: m?.failed || [], retry: m?.retry || [], retryArmed: !!retryTimer, quoteSyms: quoteSyms(), table: drawerOpen() === TABLE_ID,
           tableText: tableEls ? [...tableEls.tbody.children].map(tr => [...tr.children].map(c => c.textContent)) : null,
           realized: m?.book.realized || [], issues: m ? [...m.book.issues.values()] : [], sectors: Object.fromEntries([...sectors].map(([k, v]) => [k, v.sector])),
           div: m?.div ? { summary: m.div.summary, rows: m.div.rows, months: m.div.months.map(x => ({ key: x.key, total: x.total, syms: x.items.map(i => i.sym) })),
                           upcoming: m.div.upcoming, unrecorded: m.div.unrecorded, pending: m.div.pending, nonPayers: m.div.nonPayers, noDates: m.div.noDates,
                           pastCount: m.div.pastCount, lagKnown: m.div.lagKnown,
                           doubles: m.div.doubles.map(x => ({ sym: x.sym, account: x.account, ex: x.ex, id: x.tx.id, others: x.others.map(o => o.id) })) } : null };
}
/** Item 33 (the calendar) and later items: the dividend section's model for all accounts or one
    (dividends-model.js dividendModel: rates, each payer's next ex-date with the cash its shares
    would get, the months, the unrecorded past ex-dates), from the data held now (no request). */
export const dividendIncome = (acc = "all") => started ? divModelFor(acc) : null;
/** Tests: forget everything (a fresh page). */
export function resetPortfolioForTests(){
  started = false; shown = false; tab = null; dom = null; eqChart = null; tableEls = null; txAll = false;
  if(renderTimer){ clearTimeout(renderTimer); renderTimer = null; }
  clearRetry(); pendingFocus = null;
  txVersion = 0; bookCache = new Map(); curveCache = { key: "", val: null }; sectors.clear(); lastAccount = null;
  forEachChart(inst => { const L = my(inst); L.sentPos = L.sentTrades = L.tradesKey = L.readout = null; });
  for(const k of Object.keys(portfolioStats)) portfolioStats[k] = 0;
}
export { typeWord };
