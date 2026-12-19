/* ---------------- item 23: technical outlook, auto support/resistance, analyst target lines ----------------
   - The Details tab (item 12) gets a "Technical outlook" section right under the symbol's name
     (keystats.js registerDetailsSection): Trading Central's Short / Mid / Long term outlook as
     three badges (an up, down or sideways arrow, coloured up / down / grey), its valuation
     ("Overvalued, 8% premium"), its key levels (support, resistance, stop loss) and Argus
     Research's rating, with the providers named and "Third-party opinion, not advice.". Shown only
     when the symbol has insights: nothing at all (no note, no error) for the others.
   - Two Indicators-menu toggles (chart.js IND_DEFS kind "levels", schema-2 indicators "levels" /
     "targets", off by default): "Auto levels" draws Trading Central's support, resistance and stop
     loss, "Analyst targets" the analysts' low, mean and high price targets (the quoteSummary's
     financialData, which the strip asks for once per stock anyway: no request of its own), as
     dashed grey price lines with grey labels (chart.js setChartLevels / levelLineOptions). They
     are not drawings: never in the drawing store, never saved, never hit by the drawing tools.
   Data: /api/insights (item 8; the server reduces Yahoo's ~140 KB and keeps it 6 h), one request per
   symbol on the "insights" channel (not a feed stream: never moves the pill), only for a stock,
   ETF or fund whose chart is on screen, only while the Details tab is shown or Auto levels is on,
   after the symbol has stayed SETTLE_MS; held per symbol for the session and asked again 6 h after
   it arrived; a failure after RETRY_MS (fix round 1: one timer per failure, so a closed market
   with no chart ticks and the Details tab hidden still asks again; no timer otherwise). Crypto,
   indices, futures, FX and ratios are never asked (Yahoo answers them empty). Every network
   string reaches the page through textContent. */
import { state } from "./state.js";
import { fetchInsights, isAbortError } from "./api.js";
import { isFeedFailure } from "./staleness.js";
import { activeChart, charts, forEachChart } from "./chart-instance.js";
import { redrawDrawings } from "./drawings.js";
import { heldSummary, onSummary, registerDetailsSection, detailsVisible, renderKeyStats } from "./keystats.js";
import { heldQuote } from "./quote-store.js";
import { instrumentKind } from "./keystats-model.js";
import { isQuoteless } from "./userdata.js";
import { pricePrec } from "./format.js";
import { setTip } from "./tooltip.js";
import { parseInsights, outlookModel, chartLevels, insightsWanted, insightsDue, arrowSvg, SETTLE_MS, RETRY_MS } from "./insights-model.js";

const K = s => String(s ?? "").trim().toUpperCase();
const pageHidden = () => typeof document !== "undefined" && !!document.hidden;
const ENTRIES_MAX = 200;
const entries = new Map();          // SYM -> {data (parseInsights | null), at, tried, status, inflight}
let started = false;
/** Measurement hook (tests, the checker): requests asked, level lists sent to the chart, section
    rebuilds and text writes. */
export const insightsStats = { asks: 0, sent: 0, rebuilds: 0, writes: 0 };

/** Item 39: the active chart's model (the chart symbol the Details tab and the asking follow; the page's state
    before there is one). */
const am = () => activeChart()?.model ?? state;
/** The symbol whose bars chart model `m` shows (their meta's; mid-load still the previous one's). */
const shownSymbol = (m = am()) => K(m.meta?.symbol || m.symbol);
/** The kind of `sym` once its chart meta is on screen (null before: nothing is asked then); item 39: any chart's. */
function kindOf(sym){
  const meta = charts().map(c => c.model.meta).find(x => x && K(x.symbol) === sym)
            ?? (state.meta && K(state.meta.symbol) === sym ? state.meta : null);
  if(!meta) return null;
  return instrumentKind(meta, heldQuote(sym)?.q || null, sym);
}

/* ---------------- the chart symbol, once it has settled ---------------- */
let settleSym = null, settledSym = null, settleTimer = null;
/** The chart symbol when it has stayed SETTLE_MS, else null (the wait is started). A walk down the
    watchlist asks only for the row it stops on. */
function settled(){
  const sym = K(am().symbol);
  if(!sym) return null;
  if(sym === settledSym) return sym;
  if(sym !== settleSym || !settleTimer){
    settleSym = sym;
    if(settleTimer) clearTimeout(settleTimer);
    settleTimer = setTimeout(() => {
      settleTimer = null;
      if(K(am().symbol) !== settleSym){ settleSym = null; return; }   // moved on: the next call waits again
      settledSym = settleSym;
      insightsTick();
    }, SETTLE_MS);
  }
  return null;
}

/* ---------------- asking ---------------- */
function trim(){
  if(entries.size <= ENTRIES_MAX) return;
  const keep = new Set([K(am().symbol), ...charts().map(c => shownSymbol(c.model)), shownSymbol()]);
  for(const k of entries.keys()){ if(entries.size <= ENTRIES_MAX) break; if(!keep.has(k) && !entries.get(k).inflight) entries.delete(k); }
}
function ask(sym, now, channel = "insights"){
  let e = entries.get(sym);
  if(!e){ e = { data: null, at: null, tried: null, status: null, inflight: false }; entries.set(sym, e); trim(); }
  e.inflight = true; e.tried = now;
  insightsStats.asks++;
  return fetchInsights(sym, { channel }).then(a => {
    e.data = parseInsights(a?.data);
    e.at = Date.now();
    // a copy the server served stale (Yahoo did not answer) is shown, and asked again after RETRY_MS
    e.status = a?.cache === "stale" ? "failed" : e.data ? "ok" : "none";
  }).catch(err => {
    if(isAbortError(err)){ e.tried = null; return; }               // superseded (another symbol): not a try
    // a refusal (404, another 4xx) is "none" for the max age; 5xx / 408 / 429 / no answer: a failure
    // asked again after RETRY_MS. Insights held from an earlier answer stay on screen either way.
    if(isFeedFailure(err)) e.status = "failed";
    else { e.status = "none"; e.at = Date.now(); }
  }).finally(() => {
    e.inflight = false;
    if(e.status === "failed") armRetry(sym, e);
    else if(retrySym === sym) clearRetry();
    changed(sym);
  });
}
/* Fix round 1: a failure is asked again RETRY_MS after its try even when nothing else repaints (a
   closed market has no chart ticks; the watchlist's poll repaints Details only while it is shown):
   one timer for the chart symbol's failure, never a loop of its own (each retry that fails arms
   the next, a minute apart, only while the symbol is still the chart's and still wanted).
   Fix round 2: the one slot is never the only memory of a failure. A symbol's failure that lands
   after it was left keeps the chart symbol's timer; ensure() arms the timer again for the chart
   symbol's failure that is not yet due whenever the slot holds another symbol's (or none): A
   fails, B fails, back on A within the minute, and A is still asked at its try + RETRY_MS. */
const RETRY_SLACK_MS = 1000;            // the timer fires once the try is surely RETRY_MS old
let retryTimer = null, retrySym = null;
function clearRetry(){ if(retryTimer) clearTimeout(retryTimer); retryTimer = null; retrySym = null; }
function armRetry(sym, e){
  if(sym !== K(am().symbol)) return;   // a symbol left: armed by ensure() when it is the chart's again
  clearRetry();
  retrySym = sym;
  const wait = Math.max(0, (e.tried ?? Date.now()) + RETRY_MS - Date.now()) + RETRY_SLACK_MS;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    const due = retrySym; retrySym = null;
    if(due === K(am().symbol)) insightsTick();    // ensure(): only while wanted, seen and due
  }, wait);
}
/** Ask for the chart symbol's insights when they are wanted (Details shown or Auto levels on, a
    stock / ETF / fund on screen) and due. */
function ensure(now = Date.now()){
  if(!started || pageHidden()) return;
  ensureCells(now);
  const sym = settled();
  if(!sym) return;
  const kind = kindOf(sym);
  if(!kind || !insightsWanted({ kind, ratio: isQuoteless(sym), detailsShown: detailsVisible(), levelsOn: !!am().ind?.levels })) return;
  const e = entries.get(sym);
  if(insightsDue(e, now)) ask(sym, now);
  // fix round 2: a failure not yet due has its timer (another symbol's failure may have taken the
  // slot, or this one failed after it was left); at most one, so a repaint never adds a second
  else if(e && e.status === "failed" && !e.inflight && retrySym !== sym) armRetry(sym, e);
}
/** Item 39 part 2: a layout cell (not the active chart) whose Auto levels are on asks for the insights of the symbol on
    its screen too (its bars loaded: no settle needed, a cell's symbol does not run through the watchlist), on a channel
    of that symbol's (an ask for the active chart's never aborts it). A failure is asked again with the next tick past
    RETRY_MS (insightsDue). */
function ensureCells(now){
  const act = activeChart();
  for(const c of charts()){
    const m = c.model;
    if(c === act || !m.ind?.levels || m.loadedSeq !== m.loadSeq || !m.candles?.length) continue;
    const s = shownSymbol(m), kind = s ? kindOf(s) : null;
    if(!kind || !insightsWanted({ kind, ratio: isQuoteless(s), detailsShown: false, levelsOn: true })) continue;
    const e = entries.get(s);
    if(!e?.inflight && insightsDue(e, now)) ask(s, now, "insights:" + s);
  }
}
/** An answer (or a failure) for `sym` was kept: the chart's lines and the Details section follow. */
function changed(sym){
  forEachChart(inst => { if(sym === shownSymbol(inst.model)) syncChartLevels(inst); });
  if(sym === K(am().symbol) && detailsVisible()) renderKeyStats();
}

/* ---------------- the chart's lines ---------------- */
/* Item 39: what this module keeps for one chart: the lines last sent to it. */
const LAYER = Symbol("insights");
const my = inst => inst.layer(LAYER, () => ({ sentKey: null }));
/** The lines for `sym` on the chart with model `m` (default: the active chart) from what is held (chartLevels):
    Auto levels from its insights, Analyst targets from its summary (stocks only), as that chart's indicator
    choices ask. */
export function chartLevelsNow(sym = shownSymbol(), m = am()){
  const ind = m.ind || {};
  if(!ind.levels && !ind.targets) return [];
  const insights = ind.levels ? entries.get(sym)?.data || null : null;
  const kind = ind.targets ? kindOf(sym) : null;
  const summary = ind.targets && kind === "equity" ? heldSummary(sym) : null;
  return chartLevels({ insights, summary, levelsOn: !!ind.levels, targetsOn: !!ind.targets });
}
/** Hand chart `inst` the lines of the symbol on its screen (when they differ from what it has). */
export function syncChartLevels(inst){
  if(!started) return;
  const m = inst.model, sym = shownSymbol(m);
  const list = chartLevelsNow(sym, m);
  const key = sym + "|" + JSON.stringify(list), L = my(inst);
  if(key === L.sentKey) return;
  L.sentKey = key; insightsStats.sent++;
  inst.view.setLevels(sym, list);
  redrawSoon(inst);
}
/** Fix round 1: the levels enter the main series' auto-scale (chart.js withLevels), so new ones
    can re-fit the price axis; the trend lines on the overlay canvas are redrawn once the library
    has (two frames, as compare.js and the chart-type swap do), or they would sit at their old
    pixels against the candles until the next pan, zoom or resize. */
const redrawSoon = inst => {
  if(typeof requestAnimationFrame === "function") requestAnimationFrame(() => requestAnimationFrame(() => redrawDrawings(inst)));
};
/** The loader's repaints (a symbol change, a load, a cached paint, a live tick): the settle starts,
    every chart's lines follow the bars on its screen, what is due is asked. */
export function insightsTick(){
  if(!started) return;
  forEachChart(syncChartLevels);
  ensure();
}
/** The Indicators menu's Auto levels / Analyst targets changed (toolbar.js, or another tab: main.js). */
export function levelsChanged(){ insightsTick(); }

/* ---------------- the Details section ---------------- */
let dom = null, sig = null, refs = null;
const setText = (el, t) => { if(el && el.textContent !== t){ el.textContent = t; insightsStats.writes++; } };
const mk = (tag, cls, text) => { const e = document.createElement(tag); if(cls) e.className = cls; if(text != null) e.textContent = text; return e; };
function mountSection(host){
  const sec = mk("section", "dt-group dt-outlook"); sec.dataset.g = "outlook"; sec.hidden = true;
  const h = mk("h3", null, "Technical outlook"); h.id = "dtH-outlook";
  sec.setAttribute("aria-labelledby", h.id);
  const badges = mk("ul", "ol-badges"); badges.setAttribute("aria-label", "Outlook by term");
  const rows = mk("dl", "dt-rows ol-rows");
  const src = mk("p", "ol-src");
  sec.append(h, badges, rows, src);
  host.append(sec);
  dom = { sec, badges, rows, src };
  sig = null; refs = null;
}
function build(m){
  insightsStats.rebuilds++;
  dom.badges.textContent = ""; dom.rows.textContent = "";
  refs = { badges: new Map(), rows: new Map() };
  for(const b of m.badges){
    const li = mk("li", "ol-badge"); li.dataset.t = b.id;
    const ic = mk("span", "ol-ic"); ic.setAttribute("aria-hidden", "true");
    const t = mk("span", "ol-t"), sr = mk("span", "sr-only");
    li.append(ic, t, sr); dom.badges.append(li);
    refs.badges.set(b.id, { li, ic, t, sr, dir: null });
  }
  for(const r of m.rows){
    const row = mk("div", "dt-row"), d1 = mk("dt"), d2 = mk("dd", "num");
    row.dataset.r = r.id; row.append(d1, d2); dom.rows.append(row);
    refs.rows.set(r.id, { row, dt: d1, dd: d2 });
  }
  dom.badges.hidden = !m.badges.length;
  dom.rows.hidden = !m.rows.length;
}
/** keystats.js renderDetails: paint the section for the symbol on the button (compare-first). */
function paintSection(src){
  if(!dom) return;
  const sym = K(src.sym);
  settled(); ensure();                    // the tab shown asks (after the settle)
  const e = entries.get(sym);
  const meta = src.meta || null;
  const prec = pricePrec(meta?.regularMarketPrice ?? src.quote?.regularMarketPrice, meta?.priceHint ?? src.quote?.priceHint);
  // only once the symbol's own chart meta is on screen (mid-load the precision is the old symbol's)
  const m = meta && e?.data ? outlookModel(e.data, prec) : null;
  if(dom.sec.hidden !== !m) dom.sec.hidden = !m;
  if(!m) return;
  const s = m.badges.map(b => b.id).join(",") + "|" + m.rows.map(r => r.id).join(",");
  if(s !== sig){ sig = s; build(m); }
  for(const b of m.badges){
    const r = refs.badges.get(b.id); if(!r) continue;
    if(r.dir !== b.dir){ r.dir = b.dir; r.li.dataset.dir = b.dir; r.ic.innerHTML = arrowSvg(b.dir); insightsStats.writes++; }
    setText(r.t, b.label); setText(r.sr, b.sr); setTip(r.li, b.tip);
  }
  for(const row of m.rows){
    const r = refs.rows.get(row.id); if(!r) continue;
    setText(r.dt, row.label); setText(r.dd, row.value); setTip(r.row, row.tip);
  }
  setText(dom.src, [m.source, m.note].filter(Boolean).join(" "));
}

/** Boot (main.js, after initKeyStats and before initSidebar): the Details section, and the lines
    follow the summaries (Analyst targets) of the symbol on screen. */
export function initInsights(){
  if(started) return;
  started = true;
  registerDetailsSection({ id: "outlook", order: 10, where: "before", mount: mountSection, paint: paintSection });
  onSummary(k => { forEachChart(inst => { if(k === shownSymbol(inst.model)) syncChartLevels(inst); }); }, "insights");
  // nothing is asked while the page is hidden; seen again, what is wanted and due is asked (a page
  // loaded in the background on a closed market has no chart tick to ride, so Auto levels on at
  // boot would otherwise wait for the next symbol change)
  if(typeof document !== "undefined" && typeof document.addEventListener === "function")
    document.addEventListener("visibilitychange", () => { if(started && !pageHidden()) insightsTick(); });
}
/** What is held and shown now (tests, the checker). */
export const insightsInfo = (sym = K(am().symbol)) => {
  const e = entries.get(K(sym));
  return { sym: K(sym), status: e?.status ?? null, at: e?.at ?? null, inflight: !!e?.inflight, data: e?.data ?? null,
           lines: chartLevelsNow(shownSymbol()), sectionShown: !!dom && !dom.sec.hidden, settled: settledSym };
};
/** Tests: forget everything (a fresh page). */
export function resetInsightsForTests(){
  entries.clear(); started = false; dom = null; sig = null; refs = null; forEachChart(inst => { my(inst).sentKey = null; });
  settleSym = null; settledSym = null;
  if(settleTimer){ clearTimeout(settleTimer); settleTimer = null; }
  clearRetry();
  for(const k of Object.keys(insightsStats)) insightsStats[k] = 0;
}
