/* ---------------- the Financials tab (item 15) ----------------
   One sidebar tab (sidebar.js registerSidebarTab, order 30, after Details and Performance) built
   from js/financials-model.js:
   - four bar charts (revenue, net income, diluted EPS, free cash flow), Quarterly / Annual (saved
     as the pref `finPeriod`), each bar with its year-over-year growth above it, its period and
     value under it, and a tooltip with the full figure and what it was compared with;
   - the trailing P/E history as a line with its median (dashed);
   - the earnings record (the last four reports: EPS vs estimate, surprise) and the next report's
     date and estimate ranges;
   - analysts: the consensus, the recommendation trend of the last four months (stacked bars),
     the price-target range against the current price, the last five rating changes.
   Data:
   - /api/timeseries (no crumb; the server caches it 12 h and, since fix round 1, answers it from
     two of Yahoo's windows so the older bars have a year-earlier point to grow from): ONE request
     per symbol for every type (financials-model.js FIN_TYPES), asked only while the tab is shown,
     for a symbol known to be a stock (its chart meta or quote), once a symbol has stayed
     on screen SETTLE_MS (a walk down the watchlist asks for the row it stops on), on the request
     channel "fundamentals" (a new symbol's request aborts the previous one's; it is not a feed
     stream, so the pill never moves). Kept per symbol for the session (asked again after
     FIN_MAX_AGE), so going back to a symbol asks nothing. A failure (5xx, 408, 429, no answer) is
     asked again after RETRY_MS by a timer of its own while the tab is shown and the page is seen
     (never from its own paint, never in a loop: no symbol is asked twice within RETRY_MS); only a
     refusal (404, another 4xx) or an answer with no points means "no data" (asked again after
     FIN_MAX_AGE). Statements held stay on screen whatever a refetch answers.
   - nothing is asked while the symbol's kind is not known; when its chart could not load (item 45's
     full pane) the tab says it is waiting for the chart instead of "Loading…" (fix round 2).
   - everything else is the key-stats strip's one /api/summary per symbol (keystats.js
     heldSummary / summaryStatusFor / onSummary; SUMMARY_MODULES carries recommendationTrend and
     upgradeDowngradeHistory since this item): no request of its own. Without a crumb the charts
     still show and the earnings / analyst groups say they are unavailable.
   - the price-target bar's price is the chart's live price (keyFigures: the chart meta, merged by
     every tick, or the held quote).
   The tab exists for equities only: it is taken off the rail (tab.setHidden) for an index, FX
   pair, future, coin, ETF or fund (keystats-model.js instrumentKind, the strip's own rule), and
   comes back with the next stock; while the new symbol's kind is not known yet it stays as it was.
   Charts are HTML + inline SVG drawn with the theme's tokens (css/app.css .fn-*), so a theme or
   up/down scheme change and a sidebar resize need no repaint. Every network string (firm names,
   grades) is written with textContent. Hot path: every text, class, style and tooltip is written
   only when it changed, and a chart's columns are rebuilt only when their count changes, so an
   unchanged tick writes nothing. */
import { state } from "./state.js";
import { fetchTimeseries, isAbortError } from "./api.js";
import { isFeedFailure } from "./staleness.js";
import { registerSidebarTab } from "./sidebar.js";
import { setPref } from "./toolbar.js";
import { setTip } from "./tooltip.js";
import { heldSummary, onSummary, summaryStatusFor } from "./keystats.js";
import { heldQuote, onQuotes } from "./quote-store.js";
import { loadPaneShown, loadPaneView } from "./load-ui.js";
import { instrumentKind, keyFigures } from "./keystats-model.js";
import { normPrefs } from "./prefs.js";
import { FIN_TYPES, FIN_SERIES, FIN_PERIODS, REC_KEYS, UPGRADES_SHOWN, FIN_MAX_AGE, RETRY_MS, SETTLE_MS,
         parseTimeseries, finModel, finTabApplies } from "./financials-model.js";

const K = s => String(s ?? "").trim().toUpperCase();
const pageHidden = () => typeof document !== "undefined" && !!document.hidden;
const pref = k => normPrefs(state.prefs)[k];
/** Measurement hook (tests, the checker): timeseries requests, paints, column rebuilds, visibility flips. */
export const finStats = { asks: 0, renders: 0, rebuilds: 0, flips: 0, retries: 0 };

/* ---------------- data ---------------- */
// SYM -> {parsed (financials-model.js parseTimeseries), at (received, ms), status "ok" | "failed" |
// "nodata" | null (the last answer's), inflight, tried (ms)}
const series = new Map();
let started = false, shown = false, tab = null;

function entryStatus(e){
  if(!e) return "pending";
  // fix round 1: statements held are shown whatever a refetch answered (a 4xx, a failure)
  if(e.parsed && e.parsed.count) return "ok";
  if(e.inflight) return "pending";
  return e.status || "pending";
}
/** Ask for `k`'s statements when none are held fresh enough (or a failure is old enough). */
function ensureSeries(k, now = Date.now()){
  if(!k || pageHidden()) return;
  const e = series.get(k);
  if(e && e.inflight) return;
  // fix round 2: never sooner than RETRY_MS after the last try, whatever it answered (a failure's
  // retry; and a paint follows every answer, so a rule below that let an answer through would
  // otherwise ask in a loop)
  if(e && now - e.tried < RETRY_MS) return;
  if(e && e.status === "nodata" && now - e.tried < FIN_MAX_AGE) return;   // Yahoo has none: not again this session
  if(e && e.parsed && now - e.at < FIN_MAX_AGE) return;
  ask(k, now);
}
function ask(k, now){
  const e = series.get(k) || { parsed: null, at: 0, status: null, tried: -Infinity };
  e.inflight = true; e.tried = now;
  series.set(k, e);
  finStats.asks++;
  fetchTimeseries(k, FIN_TYPES, { channel: "fundamentals" }).then(a => {
    const parsed = parseTimeseries(a?.data);
    if(parsed.count || !e.parsed){ e.parsed = parsed; e.at = Date.now(); }    // an empty refetch keeps what was shown
    // fix round 2: the answer's own status. An empty 200 on the 12 h refetch is "nodata" (the
    // statements held stay on screen: entryStatus), so the next try waits FIN_MAX_AGE from this
    // one; it was "ok" with the old `at`, and every paint after the answer asked again at once
    e.status = parsed.count ? "ok" : "nodata";
  }).catch(err => {
    if(isAbortError(err)){ e.tried = -Infinity; return; }        // superseded (another symbol): not a try
    // fix round 1: only a refusal is "no data" (404, another 4xx: not asked again this session);
    // Yahoo throttling or timing out (429, 408, which the server passes on when it holds no copy),
    // a 5xx and no answer at all are failures, asked again after RETRY_MS (staleness.js's rule)
    e.status = isFeedFailure(err) ? "failed" : "nodata";
  }).finally(() => {
    e.inflight = false;
    scheduleRender();
  });
}

/* ---------------- which symbols have the tab ---------------- */
/** The chart symbol's kind, or null while nothing says (no meta of it, no quote, a plain ticker). */
function kindNow(){
  const k = K(state.symbol);
  if(!k) return null;
  const meta = state.meta && K(state.meta.symbol) === k ? state.meta : null;
  const q = heldQuote(k)?.q || null;
  const kind = instrumentKind(meta, q, k);
  return !meta && !q && kind === "other" ? null : kind;
}
function syncVisibility(){
  if(!tab) return;
  const kind = kindNow();
  if(kind == null) return;                        // not known yet: the tab stays as it is
  const hide = !finTabApplies(kind);
  if(hide !== hiddenNow){ hiddenNow = hide; finStats.flips++; tab.setHidden(hide); }
}
let hiddenNow = false;

/* ---------------- what is shown ---------------- */
let ensureSym = null, settleTimer = null, renderTimer = null, retryTimer = null, retryAt = Infinity;
function source(now = Date.now()){
  const sym = K(state.symbol);
  const meta = state.meta && K(state.meta.symbol) === sym ? state.meta : null;
  const quote = heldQuote(sym)?.q || null, mods = heldSummary(sym);
  const figures = keyFigures({ sym, meta, quote, summary: mods, now });
  const e = series.get(sym);
  let status = settleTimer && !(e && e.parsed) ? "pending" : entryStatus(e);
  // fix round 2: the symbol's chart could not load and nothing else is on screen (item 45's full
  // pane: the server or Yahoo down at boot, a symbol that no longer exists), so nothing says what
  // it is and nothing will be asked until a load brings its meta: "waiting", not an endless
  // "Loading…" (the key-stats strip's `stuck` rule, keystats.js source)
  if(status === "pending" && !(e && e.inflight) && kindNow() == null && chartStuck(sym)) status = "waiting";
  return { sym, name: figures.name, kind: figures.kind, period: pref("finPeriod"),
           ts: { status, parsed: e?.parsed || null }, summary: { status: summaryStatusFor(sym), mods }, figures, now };
}
/** Is item 45's full pane up for `sym` (its load failed with nothing on screen)? */
function chartStuck(sym){
  if(!loadPaneShown()) return false;
  const pv = loadPaneView();
  return !pv || K(pv.symbol) === sym;
}
/** Start what the symbol on screen still needs: its statements, after the settle. */
function ensure(){
  if(!started || !shown) return;
  const sym = K(state.symbol);
  if(sym !== ensureSym){
    ensureSym = sym;
    if(settleTimer) clearTimeout(settleTimer);
    settleTimer = setTimeout(() => { settleTimer = null; if(K(state.symbol) === sym && shown) renderFinancials(); }, SETTLE_MS);
    return;
  }
  if(settleTimer) return;
  // the tab is going (not a stock), or nothing says yet what the symbol is (no chart meta of it,
  // no quote: fix round 1, an ETF at boot or typed in is not asked for statements): nothing to
  // ask. The loader's repaint with the symbol's meta calls financialsTick, which asks for a stock.
  const kind = kindNow();
  if(kind == null || !finTabApplies(kind)) return;
  ensureSeries(sym);
}
function scheduleRender(){
  if(!started || !shown || renderTimer) return;
  renderTimer = setTimeout(() => { renderTimer = null; renderFinancials(); }, 0);
}
/** A failed answer is asked again after RETRY_MS: by this timer while the tab is shown and the
    page is seen (a closed market has no tick to do it). An empty one is "nodata": no timer. */
function clearRetry(){ if(retryTimer){ clearTimeout(retryTimer); retryTimer = null; } retryAt = Infinity; }
function armRetry(now = Date.now()){
  const e = series.get(K(state.symbol));
  const due = shown && !pageHidden() && e && !e.inflight && e.status === "failed" ? e.tried + RETRY_MS : Infinity;
  if(due === retryAt && retryTimer) return;
  clearRetry();
  if(!Number.isFinite(due)) return;
  retryAt = due;
  retryTimer = setTimeout(() => { retryTimer = null; retryAt = Infinity; finStats.retries++; renderFinancials(); }, Math.max(1000, due - now));
}
/** The loader's repaints (a load, a cached paint, a revalidation, a live tick, a symbol change):
    the rail follows the symbol's kind; the tab repaints while it is shown. */
export function financialsTick(){
  if(!started) return;
  syncVisibility();
  if(shown) scheduleRender();
}
/** Item 47's settings keys changed (here, or in another tab: toolbar.js applyPrefs). */
export function financialsPrefsChanged(changed){
  if(!started || !changed || !changed.includes("finPeriod")) return;
  syncControls();
  scheduleRender();
}
/** Paint the tab now (while it is shown). */
export function renderFinancials(){
  if(!started || !shown || !dom) return;
  ensure();
  const src = source();
  paint(finModel(src));
  armRetry();
}

/* ---------------- the DOM ---------------- */
let dom = null;
const SVG = "http://www.w3.org/2000/svg";
const setText = (el, t) => { if(el && el.textContent !== t) el.textContent = t; };
const setCls = (el, c) => { if(el && el.className !== c) el.className = c; };
const setAttr = (el, k, v) => { if(el && el.getAttribute(k) !== v) el.setAttribute(k, v); };
const setHidden = (el, h) => { if(el && el.hidden !== !!h) el.hidden = !!h; };
function setVar(el, name, v){
  const s = String(v);
  el._v = el._v || {};
  if(el._v[name] === s) return;
  el._v[name] = s;
  el.style.setProperty(name, s);
}
const el = (tag, cls, text) => { const e = document.createElement(tag); if(cls) e.className = cls; if(text != null) e.textContent = text; return e; };
const svgEl = (tag, cls) => { const e = document.createElementNS(SVG, tag); if(cls) e.setAttribute("class", cls); return e; };
function group(parent, id, title){
  const sec = el("section", "dt-group fn-group");
  sec.dataset.g = id;
  const head = el("div", "pf-gh"), h = el("h3", null, title);
  h.id = "fnH-" + id;
  sec.setAttribute("aria-labelledby", h.id);
  head.append(h); sec.append(head); parent.append(sec);
  return { sec, head, h };
}
/** `host` keeps exactly `n` children made by `make()` (built only when the count changes). */
function keepChildren(host, n, make){
  if(host.children.length === n) return false;
  while(host.children.length > n) host.lastElementChild.remove();
  while(host.children.length < n) host.append(make());
  finStats.rebuilds++;
  return true;
}
function makeCol(){
  const col = el("div", "fn-col");
  const g = el("span", "fn-g"), plot = el("div", "fn-plot"), bar = el("i", "fn-bar"), x = el("span", "fn-x"), v = el("span", "fn-v num");
  plot.append(bar); col.append(g, plot, x, v);
  return col;
}
function mount(panel){
  panel.classList.add("dt-tab", "fn-tab");
  const head = el("div", "dt-head"); head.append(el("span", "t", "Financials"));
  const wins = el("div", "pf-win"); wins.setAttribute("role", "group"); wins.setAttribute("aria-label", "Period");
  const periodBtns = new Map();
  for(const p of FIN_PERIODS){
    const b = el("button", "pf-wbtn", p.label); b.type = "button"; b.dataset.p = p.id;
    b.setAttribute("aria-pressed", "false");
    b.addEventListener("click", () => setPref("finPeriod", p.id));
    wins.append(b); periodBtns.set(p.id, b);
  }
  head.append(wins);
  const scroll = el("div", "dt-scroll");
  // nothing inside is a Tab stop (the charts are images with their figures in aria-label), so the
  // scrolling body itself takes focus: keyboard users scroll it with the arrow keys
  scroll.tabIndex = 0; scroll.setAttribute("role", "region"); scroll.setAttribute("aria-label", "Financial figures");
  const title = el("div", "dt-title"), name = el("b", "dt-name"), sub = el("span", "dt-sub");
  title.append(name, sub);
  const note = el("p", "dt-note"); note.setAttribute("role", "status"); note.hidden = true;
  const loading = el("p", "fn-small fn-loading"); loading.hidden = true;
  scroll.append(title, note, loading);

  const charts = new Map();
  for(const s of FIN_SERIES){
    const g = group(scroll, s.id, s.label);
    const last = el("span", "fn-last"), lv = el("b", "num"), lg = el("span", "fn-g");
    last.append(lv, lg); g.head.append(last);
    const bars = el("div", "fn-bars"); bars.setAttribute("role", "img");
    const empty = el("p", "fn-small", "No figures from Yahoo."); empty.hidden = true;
    g.sec.append(bars, empty);
    charts.set(s.id, { ...g, lv, lg, bars, empty });
  }
  const yoy = el("p", "fn-small fn-yoy");
  scroll.append(yoy);

  // trailing P/E with its median
  const pg = group(scroll, "pe", "Valuation · trailing P/E");
  const pLast = el("span", "fn-last"), pLv = el("b", "num"); pLast.append(pLv); pg.head.append(pLast);
  const peBox = el("div", "fn-pechart"); peBox.setAttribute("role", "img");
  const svg = svgEl("svg"); svg.setAttribute("viewBox", "0 0 100 100"); svg.setAttribute("preserveAspectRatio", "none"); svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const medLine = svgEl("line", "fn-med"); medLine.setAttribute("x1", "0"); medLine.setAttribute("x2", "100");
  const peLine = svgEl("polyline", "fn-line");
  for(const n of [medLine, peLine]) n.setAttribute("vector-effect", "non-scaling-stroke");
  svg.append(medLine, peLine);
  const dot = el("i", "fn-dot"), medLabel = el("span", "fn-medl");
  peBox.append(svg, dot, medLabel);
  const axis = el("div", "fn-axis"), a0 = el("span"), a1 = el("span"); axis.append(a0, a1);
  const peInfo = el("p", "fn-small");
  // final audit DOCS fix round 1: no reason guessed (Yahoo also sends none for profitable companies at times)
  const peEmpty = el("p", "fn-small", "No P/E history from Yahoo for this symbol."); peEmpty.hidden = true;
  pg.sec.append(peBox, axis, peInfo, peEmpty);

  // earnings record
  const eg = group(scroll, "earn", "Earnings record");
  const eNote = el("p", "fn-small");
  const table = el("table", "pf-table fn-etable"), cap = el("caption", "sr-only", "The last four reports: EPS against the analysts' estimate");
  const thead = el("thead"), hr = el("tr");
  for(const [t, c] of [["Quarter", "fn-q"], ["Reported", "fn-rep"], ["EPS", null], ["Est.", null], ["Surprise", null]]){
    const th = el("th", c, t); th.scope = "col"; hr.append(th);
  }
  thead.append(hr);
  const tbody = el("tbody");
  table.append(cap, thead, tbody);
  const nextRows = el("dl", "dt-rows fn-next");
  eg.sec.append(eNote, table, nextRows);

  // analysts
  const ag = group(scroll, "analysts", "Analysts");
  const aLast = el("span", "fn-last fn-rating"); ag.head.append(aLast);
  const aNote = el("p", "fn-small");
  const recH = el("h4", "fn-sub", "Recommendations");
  const rec = el("div", "fn-rec"); rec.setAttribute("role", "img");
  const legend = el("ul", "fn-legend");
  const legendItems = new Map();
  for(const k of REC_KEYS){
    const li = el("li"), sw = el("i", "fn-sw " + k.cls), b = el("b", "num");
    li.append(sw, document.createTextNode(k.label + " "), b); legend.append(li);
    legendItems.set(k.id, b);
  }
  const tH = el("h4", "fn-sub", "Price target");
  const target = el("div", "fn-target"); target.setAttribute("role", "img");
  const track = el("div", "fn-track"), range = el("i", "fn-range"), mean = el("i", "fn-mean"), price = el("i", "fn-price");
  track.append(range, mean, price); target.append(track);
  const tLabels = el("div", "fn-tlabels"), tLow = el("span"), tMean = el("span", "fn-tmean"), tHigh = el("span");
  tLabels.append(tLow, tMean, tHigh);
  const tInfo = el("p", "fn-small");
  const uH = el("h4", "fn-sub", "Rating changes");
  const upg = el("ol", "fn-upg");
  ag.sec.append(aNote, recH, rec, legend, tH, target, tLabels, tInfo, uH, upg);

  panel.append(head, scroll);
  dom = { panel, periodBtns, scroll, name, sub, note, loading, charts, yoy,
          pe: { sec: pg.sec, lv: pLv, box: peBox, medLine, peLine, dot, medLabel, axis, a0, a1, info: peInfo, empty: peEmpty },
          earn: { sec: eg.sec, note: eNote, table, tbody, next: nextRows },
          an: { sec: ag.sec, last: aLast, note: aNote, recH, rec, legend, legendItems, tH, target, range, mean, price, tLabels, tLow, tMean, tHigh, tInfo, uH, upg } };
  finStats.rebuilds++;
  syncControls();
}
/** The Quarterly / Annual buttons follow the saved choice. */
function syncControls(){
  if(!dom) return;
  const p = pref("finPeriod");
  for(const [id, b] of dom.periodBtns) setAttr(b, "aria-pressed", id === p ? "true" : "false");
}
function paintChart(ref, c){
  setHidden(ref.sec, false);
  setText(ref.lv, c.latest ? c.latest.valueText : "");
  setText(ref.lg, c.latest && c.latest.growthText !== "—" ? c.latest.growthText : "");
  setCls(ref.lg, "fn-g" + (c.latest && c.latest.cls ? " " + c.latest.cls : ""));
  setAttr(ref.bars, "aria-label", c.aria);
  setHidden(ref.bars, !c.bars.length);
  setHidden(ref.empty, !!c.bars.length);
  keepChildren(ref.bars, c.bars.length, makeCol);
  setVar(ref.bars, "--n", c.bars.length || 1);
  c.bars.forEach((b, i) => {
    const col = ref.bars.children[i];
    const [g, plot, x, v] = col.children, bar = plot.firstElementChild;
    setText(g, b.growthText);
    setCls(g, "fn-g" + (b.cls ? " " + b.cls : ""));
    setVar(plot, "--z", c.zero);
    setVar(bar, "--t", b.top); setVar(bar, "--h", b.height);
    setCls(bar, "fn-bar" + (b.neg ? " neg" : "") + (i === c.bars.length - 1 ? " last" : ""));
    setText(x, b.label);
    setText(v, b.valueText);
    setTip(col, b.tip);
  });
}
function paintPe(m){
  const r = dom.pe;
  setHidden(r.box, !m); setHidden(r.axis, !m); setHidden(r.info, !m); setHidden(r.empty, !!m);
  setText(r.lv, m ? m.last.text : "");
  if(!m) return;
  setAttr(r.box, "aria-label", m.aria);
  setAttr(r.peLine, "points", m.count > 1 ? m.line : `0,${m.last.y} 100,${m.last.y}`);
  setAttr(r.medLine, "y1", String(m.medianY)); setAttr(r.medLine, "y2", String(m.medianY));
  setVar(r.dot, "--x", m.last.x); setVar(r.dot, "--y", m.last.y);
  setVar(r.medLabel, "--y", m.medianY);
  setText(r.medLabel, `median ${m.medianText}`);
  setText(r.a0, m.from); setText(r.a1, m.to);
  setText(r.info, `Now ${m.last.text} · median ${m.medianText} · range ${m.rangeText} · ${m.count} points`);
}
function paintEarnings(e){
  const r = dom.earn;
  setText(r.note, e.note);
  setHidden(r.note, !e.note);
  setHidden(r.table, !e.rows.length);
  keepChildren(r.tbody, e.rows.length, () => {
    const tr = el("tr"), th = el("th", "fn-q"); th.scope = "row";
    tr.append(th, ...["fn-rep", null, null, null].map(c => el("td", "num" + (c ? " " + c : ""))));
    return tr;
  });
  e.rows.forEach((row, i) => {
    const tr = r.tbody.children[i], [q, rep, eps, est, sur] = tr.children;
    setText(q, row.quarter); setText(rep, row.reportedText); setText(eps, row.epsText); setText(est, row.estText);
    setText(sur, row.surpriseText); setCls(sur, "num" + (row.cls ? " " + row.cls : ""));
    setTip(tr, row.tip);
  });
  const next = e.next || [];
  setHidden(r.next, !next.length);
  keepChildren(r.next, next.length, () => { const row = el("div", "dt-row"); row.append(el("dt"), el("dd", "num")); return row; });
  next.forEach((n, i) => {
    const row = r.next.children[i];
    if(row.dataset.r !== n.id) row.dataset.r = n.id;
    setText(row.children[0], n.label); setText(row.children[1], n.value);
    setTip(row, n.tip);
  });
}
function paintAnalysts(a){
  const r = dom.an;
  setText(r.last, a.rating || "");
  setText(r.note, a.note);
  setHidden(r.note, !a.note);
  const hasTrend = a.trend.length > 0;
  setHidden(r.recH, !hasTrend); setHidden(r.rec, !hasTrend); setHidden(r.legend, !hasTrend);
  setAttr(r.rec, "aria-label", hasTrend ? "Analyst recommendations by month: " + a.trend.map(t => t.tip).join("; ") : "");
  keepChildren(r.rec, a.trend.length, () => {
    const row = el("div", "fn-recrow"), m = el("span", "fn-m"), stack = el("div", "fn-stack"), n = el("span", "fn-n num");
    for(const k of REC_KEYS){ const seg = el("i", "fn-seg " + k.cls); seg.dataset.k = k.id; stack.append(seg); }
    row.append(m, stack, n);
    return row;
  });
  a.trend.forEach((t, i) => {
    const row = r.rec.children[i], [m, stack, n] = row.children;
    setText(m, t.month); setText(n, String(t.total));
    REC_KEYS.forEach((k, j) => {
      const seg = stack.children[j], w = Math.round(t.shares[k.id] * 10000) / 100;
      setVar(seg, "--w", w);
      setHidden(seg, !t.counts[k.id]);
    });
    setTip(row, t.tip);
  });
  const latest = a.trend[0];
  for(const k of REC_KEYS) setText(r.legendItems.get(k.id), latest ? String(latest.counts[k.id]) : "");
  const t = a.target;
  setHidden(r.tH, !t); setHidden(r.target, !t); setHidden(r.tLabels, !t); setHidden(r.tInfo, !t);
  if(t){
    setAttr(r.target, "aria-label", t.aria);
    setVar(r.range, "--a", t.pos.low); setVar(r.range, "--b", t.pos.high);
    setVar(r.mean, "--x", t.pos.mean);
    setHidden(r.price, t.pos.price == null);
    if(t.pos.price != null) setVar(r.price, "--x", t.pos.price);
    setText(r.tLow, `Low ${t.lowText}`); setText(r.tMean, `Mean ${t.meanText}`); setText(r.tHigh, `High ${t.highText}`);
    const info = [t.price ? `Price ${t.priceText}` : null, t.upside != null ? `${t.upsideText} to the mean` : null,
                  t.median != null ? `median ${t.medianText}` : null, t.n ? `${t.n} analysts` : null].filter(Boolean).join(" · ");
    setText(r.tInfo, info);
    setTip(r.target, info);
  }
  const ups = a.upgrades;
  setHidden(r.uH, !ups.length); setHidden(r.upg, !ups.length);
  keepChildren(r.upg, Math.min(ups.length, UPGRADES_SHOWN), () => {
    const li = el("li"), l1 = el("div", "fn-u1"), l2 = el("div", "fn-u2");
    l1.append(el("span", "fn-d num"), el("span", "fn-firm"));
    l2.append(el("span", "fn-act"), el("span", "fn-gr"), el("span", "fn-pt num"));
    li.append(l1, l2);
    return li;
  });
  ups.slice(0, UPGRADES_SHOWN).forEach((u, i) => {
    const li = r.upg.children[i], [d, firm] = li.children[0].children, [act, gr, pt] = li.children[1].children;
    setText(d, u.date); setText(firm, u.firm);
    setText(act, u.action); setCls(act, "fn-act" + (u.cls ? " " + u.cls : ""));
    setText(gr, u.grade); setText(pt, u.pt);
    setTip(li, u.tip);
  });
}
function paint(m){
  finStats.renders++;
  const d = dom;
  setText(d.name, m.title);
  setText(d.sub, m.status === "ok" ? m.sub : "");
  const note = m.notes.join(" ");
  setHidden(d.note, !note); setText(d.note, note);
  setHidden(d.loading, !m.loading); setText(d.loading, m.loading);
  const ok = m.status === "ok";
  for(const s of FIN_SERIES){
    const ref = d.charts.get(s.id), c = m.charts.find(x => x.id === s.id);
    if(!ok || !c){ setHidden(ref.sec, true); continue; }
    paintChart(ref, c);
  }
  setHidden(d.yoy, !ok);
  setText(d.yoy, m.period === "annual"
    ? "Growth: each fiscal year against the one before it (— where Yahoo's data has no year before it)."
    : "Growth: each quarter against the same quarter a year earlier (— where Yahoo's data has no quarter a year earlier).");
  setHidden(d.pe.sec, !ok);
  if(ok) paintPe(m.pe);
  // fix round 2: waiting for a chart that could not load: the note only (nothing will come yet)
  const waiting = m.status === "waiting";
  setHidden(d.earn.sec, waiting); setHidden(d.an.sec, waiting);
  paintEarnings(m.earnings);
  paintAnalysts(m.analysts);
}

/* ---------------- wiring ---------------- */
const FIN_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 20h16"/><rect x="5" y="11" width="3" height="6"/><rect x="10.5" y="7" width="3" height="10"/><rect x="16" y="4" width="3" height="13"/></svg>';
/** Register the Financials tab (main.js boot, after Performance, before initSidebar). */
export function initFinancials(){
  if(started) return;
  started = true;
  // the first paint's rail: hidden for a symbol known not to be a stock; for one not known yet
  // (no meta, no quote at boot) shown only when it is the saved tab (no tab switch at boot)
  const kind = kindNow();
  hiddenNow = kind != null ? !finTabApplies(kind) : state.sidebarTab !== "financials";
  tab = registerSidebarTab({
    id: "financials", label: "Financials", icon: FIN_ICON, order: 30, hidden: hiddenNow,
    mount,
    onShow(){ shown = true; ensureSym = null; renderFinancials(); },
    onHide(){ shown = false; if(settleTimer){ clearTimeout(settleTimer); settleTimer = null; } ensureSym = null; clearRetry(); },
  });
  onSummary(k => { if(k === K(state.symbol)) financialsTick(); }, "financials");
  onQuotes(keys => { if(keys.includes(K(state.symbol))) financialsTick(); }, "financials");
  if(typeof document !== "undefined" && typeof document.addEventListener === "function")
    document.addEventListener("visibilitychange", () => { if(!pageHidden()) financialsTick(); else clearRetry(); });
}
/** What the tab shows now (tests, the checker). */
export function financialsInfo(){
  const s = started ? source() : null;
  return { shown, mounted: !!dom, hidden: hiddenNow, sym: K(state.symbol), kind: kindNow(), source: s, model: s && shown ? finModel(s) : null,
           entries: [...series.entries()].map(([k, e]) => ({ sym: k, status: entryStatus(e), last: e.status, points: e.parsed ? e.parsed.count : 0, at: e.at, tried: e.tried })),
           retryAt: retryTimer ? retryAt : null };
}
/** Tests: forget everything (a fresh page). */
export function resetFinancialsForTests(){
  series.clear(); clearRetry();
  started = false; shown = false; tab = null; dom = null; hiddenNow = false; ensureSym = null;
  if(settleTimer){ clearTimeout(settleTimer); settleTimer = null; }
  if(renderTimer){ clearTimeout(renderTimer); renderTimer = null; }
  for(const k of Object.keys(finStats)) finStats[k] = 0;
}
