/* ---------------- item 20: compare mode, ratio and relative strength (the UI and the data) ----------------
   - The "+ Compare" button (#cmpBtn, the top bar's chart group) opens a menu: "Search a symbol…"
     (the search in "compare" mode), the presets vs SPY, vs QQQ and vs the stock's sector ETF (the
     sector from the key-stats strip's one /api/summary: assetProfile.sector, compare-model.js
     sectorEtf), "Ratio chart…" (the search prefilled with "SYM/benchmark": a ratio is a chart
     symbol of its own, see compare-model.js), the compares with a remove item each and "Remove all",
     and the relative-strength pane's toggle (the same toggle as the Indicators menu's).
   - Up to MAX_COMPARES symbols (state.compares, saved in view.compares). The first one switches the
     main price scale to percent mode and a candle / bar chart to a line, and remembers the mode
     before (state.compareBase, saved); removing the last one puts back whatever compare mode itself
     changed (a type or scale the user chose meanwhile stays).
   - Data: each compare symbol's bars at the interval, range and hours of the view ON SCREEN
     (state.shownView), kept per view in a small memory cache (CMP_CACHE_MAX), so a switch of the
     main symbol reuses them at once (no request) and only an interval / range / hours change asks
     again. One request per symbol on its own channel ("cmp:<SYM>": a newer view's request aborts
     the older one's; not a feed stream, the pill never moves).
   - Live: the chart's own live ticks (loader.js refreshLive -> compareTick) ask a compare symbol's
     live range again only every CMP_REFRESH_MS (1 min intraday, 5 min D/W/M), merged into its bars,
     and only while its market moves (item 49's session book, which its answers feed: a closed
     market, e.g. SPY on a weekend under BTC-USD, is not asked again until it reopens);
     between those, the line's last point follows the quote store (the watchlist's quote poll: SPY,
     QQQ and the other members cost nothing extra) when it holds a quote newer than those bars and
     inside the main symbol's last bar (compare-model.js quoteApplies). Main bars appended by a tick
     are forward-filled from the compare's latest bar (chart.js tickCmp: update() only).
   - Legend: one row per compare (#cmpLegend, inside the chart legend): colour, symbol, the change
     from the first bar in view to the bar under the crosshair (the last bar off it), as the percent
     scale reads it, and a remove button. Written compare-first on every legend render (the
     crosshair's frame), so an unchanged bar writes nothing.
   - The relative-strength pane (chart.js, key "rs") gets the benchmark's bars (settings.benchmark,
     item 14's choice, default SPY) through the same cache.
   Item 39 (part 1): the data cache is the page's (every chart showing the same symbol, interval and hours shares an
   entry); the compare list, the colours, the lines, the RS pane's benchmark and the legend rows are each chart's
   (its model's compares / compareBase, its view, its record: js/chart-instance.js). The "+ Compare" menu and the
   search act on the active chart; a legend row's remove button on its own chart. */
import { $, toast } from "./dom.js";
import { state, persist, persistView, setIndicatorOn, viewOnScreen } from "./state.js";
import { activeChart, charts, forEachChart } from "./chart-instance.js";
import { fetchChart, isAbortError } from "./api.js";
import { parseCandles, liveRangeFor, mergeLive, liveMeta } from "./candles.js";
import { applyScaleMode } from "./scale.js";
import { renderLegend, setCompareRows, setRsArgs, legendRangeChanged } from "./legend.js";
import { renderTypeBtn, closeMenus, toggleMenu, menuKeys } from "./toolbar.js";
import { openSearch, registerSearchMode } from "./search.js";
import { heldQuote, onQuotes } from "./quote-store.js";
import { heldSummary, onSummary } from "./keystats.js";
import { normPrefs } from "./prefs.js";
import { setTip } from "./tooltip.js";
import { redrawDrawings } from "./drawings.js";
import { announceSoon } from "./announce.js";
import { normCompare, compareRefusal, sectorEtf, pctFrom, pctText, MAX_COMPARES, CMP_REFRESH_MS, CMP_RETRY_MS,
         CMP_CACHE_MAX, RS_AVG, isRatio, parseRatio, cacheTrim, FRED_COMPARE_WHY } from "./compare-model.js";
import { isFred } from "./userdata.js";                 // item 25
import { FRED_OFF } from "./fred-model.js";
import { sessions, answerAt, chartCadence } from "./market.js";
import { isOhlc } from "./chart-types.js";      // item 38
import { loadSpan, spanWindow, withHistory, prependBars, chunkWindow, barSeconds, mergeEvents, keepAnswer } from "./history-model.js";   // item 18
import { splitAfterTail, joinBars } from "./bar-store-model.js";                       // item 27: compare bars on disk
import { barStore, compareRecord, saveCompare } from "./bar-cache.js";

const K = s => String(s ?? "").toUpperCase();
const DAILY = ["1d", "1wk", "1mo"];
/** Measurement hook: requests made (full loads and live-range refreshes), pushes to the chart. */
export const compareStats = { asks: 0, liveAsks: 0, pushes: 0, rowsBuilt: 0, olderAsks: 0, disk: 0 };   // item 27: copies from disk

/* ---- data: per symbol and view ---- */
const data = new Map();            // key -> {sym, interval, bars, asOf, at, status, triedAt, busy, older (item 18)}
/* Item 18: keyed by symbol, interval and hours only: the range is the window in view (a range button changes no
   data), and the bars follow the main view's back in time (older(): the window the main bars reach) */
const keyOf = (sym, v) => `${K(sym)}|${v.interval}|${v.prepost ? 1 : 0}`;
/* Item 39: what compare mode keeps for one chart: its colours, its legend rows, the bar they were painted for. */
const LAYER = Symbol("compare");
const my = inst => inst.layer(LAYER, () => ({
  slots: new Map(),     // SYM -> colour index 0..MAX_COMPARES-1
  rows: null,           // {sig, list: [{sym, row, b}]}
  lastIdx: -1,          // the bar index the rows were last painted for (-1: the last bar)
}));
/** The view whose bars are on chart `inst`'s screen (the compare lines are aligned on them), or null. */
function viewNow(inst){
  const m = inst.model, v = m.shownView;
  return v && v.symbol && m.candles.length ? v : null;
}
const benchmark = () => normPrefs(state.prefs).benchmark;
/** The symbols whose bars chart `inst` wants: its compares, plus the benchmark while its RS pane is on. */
function wanted(inst){
  const m = inst.model, out = [...m.compares];
  if(m.ind.rs){ const b = benchmark(); if(!out.includes(b)) out.push(b); }
  return out;
}
/** The keys of the entries the charts on the page show now (never evicted: compare-model.js cacheTrim). */
function shownKeys(){
  const out = new Set();
  for(const inst of charts()){ const v = viewNow(inst); if(v) for(const s of wanted(inst)) out.add(keyOf(s, v)); }
  return out;
}
/** Put entry `e` at the newest end of the cache (fix round 1: on every use, so the cache is least
    recently used, not first in first out), then trim it, keeping `k` and the view on screen's. */
function keep(k, e){
  data.delete(k); data.set(k, e);
  if(data.size > CMP_CACHE_MAX){ const ks = shownKeys(); ks.add(k); cacheTrim(data, CMP_CACHE_MAX, ks); }
}
const cadence = v => DAILY.includes(v.interval) ? CMP_REFRESH_MS.daily : CMP_REFRESH_MS.intraday;
/** Bars older than this are asked again in full, not by their live range (a gap it cannot bridge). */
const FULL_AFTER_MS = 6 * 3600 * 1000;
/* Item 27: the first ask of a symbol at a view looks on disk first (js/bar-cache.js compareRecord: the same records as
   the chart's, so SPY seen as a chart is drawn at once as a compare line, and the reverse); a copy is drawn at once and
   only its tail is asked (`live` = {tail, dataAt}), joined on the bar of overlap; a split since the copy, or a tail that
   does not meet it, asks the whole span again (the copy's bars are dropped, never rescaled). Every answer goes back. */
function ask(sym, v, live){
  const k = keyOf(sym, v);
  let e = data.get(k);
  if(!e){ e = { sym: K(sym), interval: v.interval, bars: null, asOf: null, at: 0, status: "pending", triedAt: 0, busy: false }; keep(k, e); }
  if(e.busy) return;
  if(!e.bars && !live && !e.diskTried && barStore()){
    e.diskTried = true; e.busy = true;
    compareRecord(e.sym, v).catch(() => null).then(rec => {
      e.busy = false;
      if(rec && !e.bars && rec.bars.length){
        e.bars = rec.bars; e.meta = rec.meta || null; e.events = rec.events ?? null;
        e.asOf = rec.meta?.regularMarketTime ?? null; e.at = rec.dataAt ?? 0; e.status = "ok";
        compareStats.disk++;
        pushAll();
        ask(sym, v, rec.tail ? { tail: rec.tail, dataAt: rec.dataAt } : false);
      } else ask(sym, v, false);
    });
    return;
  }
  const tail = live && live.tail && e.bars ? live : null;
  const useLive = !tail && !!live && !!e.bars;
  e.busy = true; e.triedAt = Date.now();
  if(!e.bars) e.status = "pending";
  compareStats.asks++; if(useLive) compareStats.liveAsks++;
  // item 18: a full ask is the main view's span (history-model.js loadSpan), never its range
  const win = tail ? { period1: tail.tail.period1, period2: tail.tail.period2 }
            : useLive ? { range: liveRangeFor(v.interval, !!v.prepost) } : spanWindow(v.span ?? loadSpan(v.interval, v.range));
  const req = { symbol: e.sym, interval: v.interval, prepost: !!v.prepost, ...win };
  fetchChart(req, { channel: "cmp:" + e.sym }).then(ans => {
    e.busy = false;
    const d = ans?.data, res = d?.chart?.result?.[0];
    e.at = Date.now();
    if(tail){
      // final audit A10 fix round 1: the bars held where Yahoo's rows are empty stay (history-model.js keepAnswer), as on
      // the chart: this is the chart's own SYM|interval record (saveCompare), whose merge takes these bars
      const ct = res && !d.chart?.error ? keepAnswer(e.bars, parseCandles(res, v.interval), res, v.interval, e.meta) : [];
      const split = ct.length > 0 && splitAfterTail({ shown: e.bars, tail: ct, events: res.events, dataAtMs: tail.dataAt, overlapTime: tail.tail.overlapTime });
      const joined = ct.length && !split ? joinBars(e.bars, ct) : null;
      if(!joined){ e.dropOlder = true; e.at = 0; ask(sym, v, false); return; }
      e.bars = joined;
      e.meta = { ...(e.meta || {}), ...liveMeta(res.meta || {}) };
      e.events = mergeEvents(res.events || null, e.events ?? null);
    } else {
      if(!res || d.chart?.error){ if(!e.bars) e.status = "nodata"; pushAll(); return; }
      const cs = parseCandles(res, v.interval);
      if(useLive){ const nb = e.bars.slice(); if(mergeLive(nb, cs).length) e.bars = nb; e.meta = { ...(e.meta || {}), ...liveMeta(res.meta || {}) }; }
      else if(cs.length){
        // item 18: older bars asked before stay; final audit A10 fix round 1: and those held at Yahoo's empty rows or past
        // the answer's end (keepAnswer; not after a split: dropOlder)
        e.bars = e.bars && !e.dropOlder ? withHistory(e.bars, keepAnswer(e.bars, cs, res, v.interval, e.meta)) : cs;
        e.meta = res.meta || null; e.events = res.events || null; e.dropOlder = false;
      }
    }
    if(!e.bars){ e.status = "nodata"; pushAll(); return; }
    // the session book learns the compare symbol's session (a closed market is not asked again)
    const fetched = answerAt(ans, Date.now());
    if(res.meta && !isRatio(e.sym)) sessions.noteMeta(e.sym, res.meta, fetched);
    e.asOf = res.meta?.regularMarketTime ?? e.asOf;
    e.status = "ok";
    if(fetched != null) saveCompare(e.sym, v, { bars: e.bars, meta: e.meta, events: e.events, at: fetched });   // item 27
    pushAll();
  }).catch(err => {
    e.busy = false;
    if(isAbortError(err)){ e.triedAt = 0; return; }          // superseded (another view's request): not a try
    if(!e.bars) e.status = err && err.status === 404 ? "nodata" : "failed";
    pushAll();
  });
}
/** Ask for what the view on chart `inst`'s screen still needs: a symbol with no bars for it (a failed one after
    CMP_RETRY_MS; Yahoo's "no data" not again), bars older than the cadence by their live range. */
function ensure(inst){
  const v = viewNow(inst);
  if(!v || isFred(v.symbol)) return;                     // item 25: nothing is drawn over a FRED series
  const now = Date.now();
  for(const sym of wanted(inst)){
    // the chart's own symbol draws no compare line (it still is the RS pane's benchmark when it is that)
    if(K(sym) === K(v.symbol) && !(inst.model.ind.rs && K(sym) === K(benchmark()))) continue;
    const k = keyOf(sym, v), e = data.get(k);
    if(!e){ ask(sym, v, false); continue; }
    data.delete(k); data.set(k, e);                    // fix round 1: used now (least-recently-used order)
    if(e.busy || e.status === "nodata") continue;
    if(!e.bars){ if(now - e.triedAt >= (e.status === "failed" ? CMP_RETRY_MS : 0)) ask(sym, v, false); continue; }
    if(now - e.at >= FULL_AFTER_MS){ if(now - e.triedAt >= CMP_RETRY_MS) ask(sym, v, false); }   // item 27: a disk copy whose refresh failed waits too
    else if(now - e.at >= cadence(v) && marketMoves(sym, v, now)) ask(sym, v, true);
    else older(inst, sym, v, e);
  }
}
/** Item 18: the main bars reach further back than `sym`'s (the chart was backfilled, or a range asked older bars):
    the same window for it, once at a time per symbol, on its own channel ("cmph:<SYM>": the full and live asks
    on "cmp:<SYM>" go on), put in front of its bars (a new array: the chart compares by identity). When it has
    nothing older (a younger listing, the interval's limit) it is not asked again for this view. */
function older(inst, sym, v, e){
  const first = inst.model.candles[0];
  if(!first || !e.bars || !e.bars.length || e.oldBusy || e.oldDone || !(first.ts < e.bars[0].ts - barSeconds(v.interval))) return;
  const w = chunkWindow({ interval: v.interval, firstTs: e.bars[0].ts, nowS: Date.now() / 1000, target: first.ts - barSeconds(v.interval) });
  if(!w){ e.oldDone = true; return; }
  e.oldBusy = true; compareStats.olderAsks++;
  fetchChart({ symbol: e.sym, interval: v.interval, prepost: !!v.prepost, period1: w.period1, period2: w.period2 }, { channel: "cmph:" + e.sym }).then(ans => {
    e.oldBusy = false;
    const res = ans?.data?.chart?.result?.[0];
    if(!res || ans.data.chart?.error || !e.bars){ e.oldDone = true; return; }
    const { bars, added } = prependBars(e.bars, parseCandles(res, v.interval));
    if(!added || w.limited) e.oldDone = true;
    if(bars !== e.bars){ e.bars = bars; pushAll(); }
    if(added && !e.oldDone) older(inst, sym, v, e);          // further still (1m: seven days a request)
  }).catch(err => {
    e.oldBusy = false;
    if(!isAbortError(err) && err && err.status >= 400 && err.status < 500 && err.status !== 429) e.oldDone = true;
  });
}
/** Is `sym`'s market still moving (item 49's session book: open, or a close still settling)? A
    closed market's bars are not asked again until it reopens (or FULL_AFTER_MS passed). A ratio
    compare asks while either leg's market does. */
function marketMoves(sym, v, now){
  const r = parseRatio(sym);
  if(r) return marketMoves(r.num, v, now) || marketMoves(r.den, v, now);
  const s = sessions.session(sym, now);
  return chartCadence(s, { intraday: !DAILY.includes(v.interval), prepost: !!v.prepost, now, delayMs: sessions.delayMs(sym) }) != null;
}
/** A compare symbol's quote for the last point ({price, ts: its regularMarketTime}), or null. */
function lastOf(sym){
  const q = heldQuote(sym)?.q;
  return q && Number.isFinite(q.regularMarketPrice) && Number.isFinite(q.regularMarketTime)
    ? { price: q.regularMarketPrice, ts: q.regularMarketTime } : null;
}
/* Each compare keeps its colour while it is compared (removing another one does not recolour it):
   the lowest colour slot free when it came (in list order at boot). */
function colorOf(inst, sym){
  const slots = my(inst).slots;
  for(const k of [...slots.keys()]) if(!inst.model.compares.some(s => K(s) === k)) slots.delete(k);
  const k = K(sym);
  if(!slots.has(k)){
    const used = new Set(slots.values());
    let ci = 0; while(used.has(ci) && ci < MAX_COMPARES - 1) ci++;
    slots.set(k, ci);
  }
  return slots.get(k);
}
/** Hand chart `inst` what it shows now: the compare lines and the RS pane's benchmark; then its rows. */
function push(inst){
  compareStats.pushes++;
  const v = viewNow(inst), m = inst.model;
  const list = m.compares.map(sym => {
    const e = v ? data.get(keyOf(sym, v)) : null;
    return { sym, ci: colorOf(inst, sym), bars: e?.bars || null, interval: v ? v.interval : null, asOf: e?.asOf ?? null, last: lastOf(sym) };
  });
  inst.view.setCompares(list);
  const b = benchmark(), be = v && m.ind.rs ? data.get(keyOf(b, v)) : null;
  const rsChanged = inst.view.setRsBenchmark(be?.bars ? { sym: b, raw: be.bars, interval: v.interval } : null);
  paintRows(inst, my(inst).lastIdx);
  // fix round 2: the pane's values were computed again (the benchmark's bars came, or went): its
  // label at the bar the legend shows, which nothing else repaints while the range stays put (was
  // "RS vs SPY · 50 — —" beside a drawn line until the pointer crossed the chart); only on a change,
  // so an unchanged push writes nothing
  if(rsChanged) legendRangeChanged(inst);
}
/** An entry changed (an answer, a disk copy): every chart is handed what it shows now. */
const pushAll = () => forEachChart(push);

/* ---- the legend rows ---- */
const slot = el => ({ el, t: null, c: null });
const put = (s, text) => { if(s.t !== text){ s.el.textContent = text; s.t = text; } };
const putClass = (s, cls) => { if(s.c !== cls){ s.el.className = cls; s.c = cls; } };
const make = (tag, cls) => { const e = document.createElement(tag); if(cls) e.className = cls; return e; };
const REMOVE_ICON = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"></path></svg>';
function buildRows(inst){
  const host = inst.host("cmpLegend"), m = inst.model;
  if(!host) return null;
  host.textContent = "";
  const list = m.compares.map(sym => {
    const row = make("div", "row"), dot = make("span", "dot"), name = make("span", "cmp-sym"), b = make("b", "num");
    row.dataset.cmp = String(colorOf(inst, sym));
    name.textContent = sym;
    const acts = make("span", "lg-acts"), rm = make("button", "lg-btn");
    rm.type = "button"; rm.dataset.cmpAct = "remove"; rm.dataset.sym = sym;
    const label = `Stop comparing ${sym}`;
    rm.setAttribute("aria-label", label); setTip(rm, label);
    rm.innerHTML = REMOVE_ICON;
    acts.append(rm);
    row.append(dot, name, " ", b, acts);
    host.append(row);
    return { sym, row: slot(row), b: slot(b) };
  });
  compareStats.rowsBuilt++;
  return { sig: m.compares.join(","), list };
}
/** What a row reads when its line is not drawn. */
function rowStatus(sym, v){
  if(!v) return "…";
  if(isFred(v.symbol)) return "not with a FRED series";  // item 25
  if(K(sym) === K(v.symbol)) return "chart symbol";
  const e = data.get(keyOf(sym, v));
  if(!e || e.status === "pending") return "…";
  if(e.status === "nodata") return "no data";
  if(e.status === "failed") return "unavailable";
  return "—";
}
/** Chart `inst`'s rows for bar `i` on its screen (-1: the last bar): the change from the first bar in view. */
function paintRows(inst, i = -1){
  const L = my(inst);
  L.lastIdx = i;
  if(!L.rows || L.rows.sig !== inst.model.compares.join(",")) L.rows = buildRows(inst);
  const rows = L.rows;
  if(!rows) return;
  const v = viewNow(inst), r = rows.list.length ? inst.view.visibleLogicalRange() : null;
  for(const x of rows.list){
    const vals = inst.view.compareValues(x.sym);
    if(!vals){ putClass(x.row, "row na"); put(x.b, rowStatus(x.sym, v)); continue; }
    const at = i >= 0 && i < vals.length ? i : vals.length - 1;
    putClass(x.row, "row");
    put(x.b, pctText(pctFrom(vals, r ? r.from : 0, at)));
  }
}

/* ---- entering and leaving compare mode ---- */
const redrawSoon = inst => requestAnimationFrame(() => requestAnimationFrame(() => redrawDrawings(inst)));
const lastBar = inst => inst.model.candles[inst.model.candles.length - 1];
const legendNow = inst => { if(inst.model.candles.length) renderLegend(inst, lastBar(inst)); };
/** Compare `sym` (a symbol or a ratio) on chart `inst` (default: the active chart: the menu, the search). Returns ""
    when added, else the reason it was not. */
export function addCompare(sym, inst = activeChart()){
  if(!inst) return "No chart";
  const m = inst.model, s = normCompare(sym);
  const why = compareRefusal(s ?? sym, m.compares, viewOnScreen(m).symbol);
  if(why){ toast(why); return why; }
  if(!m.compares.length){
    // entering: the mode before is kept for the way back; percent scale, candles / bars as a line
    // item 38: an indexed scale gives way to percent too (and comes back); every candle or bar type to the line
    m.compareBase = { type: m.type, scalePct: !!m.scalePct, scaleLog: !!m.scaleLog, scaleIdx: !!m.scaleIdx };
    if(!m.scalePct){ m.scalePct = true; m.scaleLog = m.scaleIdx = false; applyScaleMode(inst); }
    if(isOhlc(m.type)){ m.type = "line"; renderTypeBtn(); inst.view.setType(m.type); }
  }
  m.compares = [...m.compares, s];
  persist("view");
  ensure(inst); push(inst);
  legendNow(inst);
  redrawSoon(inst);
  announceSoon("compare", `Comparing ${m.compares.join(", ")} in percent.`, 300);
  return "";
}
/** Stop comparing `sym` on chart `inst` (default: the active chart); the last one leaves compare mode. */
export function removeCompare(sym, inst = activeChart()){
  if(!inst) return;
  const m = inst.model, k = K(sym);
  if(!m.compares.some(x => K(x) === k)) return;
  m.compares = m.compares.filter(x => K(x) !== k);
  if(!m.compares.length) leave(inst);
  persist("view");
  push(inst);
  legendNow(inst);
  redrawSoon(inst);
  announceSoon("compare", m.compares.length ? `Comparing ${m.compares.join(", ")}.` : "Compare mode off.", 300);
}
/** Remove every compare of chart `inst` (default: the active chart) and leave compare mode. */
export function clearCompares(inst = activeChart()){
  if(!inst) return;
  const m = inst.model;
  if(!m.compares.length) return;
  m.compares = [];
  leave(inst);
  persist("view");
  push(inst);
  legendNow(inst);
  redrawSoon(inst);
  announceSoon("compare", "Compare mode off.", 300);
}
/** Put back what compare mode changed on chart `inst`: the chart type if it is still the line compare chose, the
    scale if it is still percent (the user's own choices meanwhile stay). */
function leave(inst){
  const m = inst.model, b = m.compareBase;
  m.compareBase = null;
  if(!b) return;
  if(m.type === "line" && b.type !== "line"){ m.type = b.type; renderTypeBtn(); inst.view.setType(m.type); }
  if(m.scalePct && !b.scalePct){ m.scalePct = false; m.scaleLog = !!b.scaleLog; m.scaleIdx = !!b.scaleIdx && !b.scaleLog; applyScaleMode(inst); }
}

/* ---- the menu ---- */
function menuItem(role, label, { checked = null, lead = "", disabled = "" } = {}){
  const b = document.createElement("button");
  b.type = "button"; b.className = "mi"; b.tabIndex = -1;
  b.setAttribute("role", role);
  if(checked != null) b.setAttribute("aria-checked", checked ? "true" : "false");
  b.innerHTML = `${lead}<span class="lbl"></span><span class="tick" aria-hidden="true">✓</span>`;
  b.querySelector(".lbl").textContent = label;
  if(disabled){ b.setAttribute("aria-disabled", "true"); setTip(b, disabled); }
  return b;
}
function menuGroup(menu, id, title){
  const g = document.createElement("div"); g.setAttribute("role", "group"); g.setAttribute("aria-labelledby", id);
  const h = document.createElement("div"); h.className = "mh"; h.id = id; h.textContent = title;
  g.append(h); menu.append(g);
  return g;
}
/** The sector of `sym` from the key-stats strip's summary (assetProfile), or null. */
function sectorOf(sym){
  const m = heldSummary(sym);
  const s = m?.assetProfile?.sector;
  return typeof s === "string" && s ? s : null;
}
/** The active chart's model (the page's state before there is one). */
const am = () => activeChart()?.model ?? state;
/** The sector preset: {etf, label, why} (why: the reason it cannot apply, "" when it can). */
export function sectorPreset(sym = viewOnScreen(am()).symbol){
  if(isFred(sym)) return { etf: null, label: "vs sector ETF", why: FRED_COMPARE_WHY };            // item 25
  if(isRatio(sym)) return { etf: null, label: "vs sector ETF", why: "Only for a stock (a ratio has no sector)" };
  const sector = sectorOf(sym), etf = sectorEtf(sector);
  if(!etf) return { etf: null, label: "vs sector ETF", why: sector ? `No sector ETF for “${sector}”` : "Only for a stock whose sector is known (from its key stats)" };
  return { etf, label: `vs ${etf} (${sector})`, why: compareRefusal(etf, am().compares, sym) };
}
/** The menu of the active chart's compares. */
function buildMenu(){
  const m = $("#cmpMenu"); if(!m) return;
  m.innerHTML = "";
  const cm = am(), main = viewOnScreen(cm).symbol;
  const run = (b, fn) => b.addEventListener("click", () => {
    if(b.getAttribute("aria-disabled") === "true"){ toast(b.dataset.tip || "Not available"); return; }
    fn();
  });
  const g1 = menuGroup(m, "cmpAddH", "Compare with");
  const search = menuItem("menuitem", "Search a symbol…", { disabled: isFred(main) ? FRED_COMPARE_WHY : cm.compares.length >= MAX_COMPARES ? `Up to ${MAX_COMPARES} symbols can be compared` : "" });
  run(search, () => { closeMenus(); openSearch("compare"); });
  g1.append(search);
  for(const p of ["SPY", "QQQ"]){
    const b = menuItem("menuitem", `vs ${p}`, { disabled: compareRefusal(p, cm.compares, main) });
    run(b, () => { closeMenus(); $("#cmpBtn")?.focus(); addCompare(p); });
    g1.append(b);
  }
  const sp = sectorPreset(main);
  const sb = menuItem("menuitem", sp.label, { disabled: sp.why });
  run(sb, () => { closeMenus(); $("#cmpBtn")?.focus(); addCompare(sp.etf); });
  g1.append(sb);
  const bench = benchmark();
  // fix round 1: the chart symbol is the benchmark (SPY on the chart, benchmark SPY): "SPY/SPY" is
  // no ratio, so the search opens with "SPY/" for the other side to be typed
  const own = K(main) === K(bench), fred = isFred(main);
  const ratioTxt = fred || isRatio(main) ? "Ratio chart…" : own ? `Ratio chart (${K(main)}/…)…` : `Ratio chart (${K(main)}/${bench})…`;
  const rb = menuItem("menuitem", ratioTxt);
  setTip(rb, "A chart of one symbol divided by another: type A/B in the search (e.g. AAPL/SPY)");
  run(rb, () => { closeMenus(); openSearch("set", fred ? "" : isRatio(main) ? K(main) : own ? `${K(main)}/` : `${K(main)}/${bench}`); });
  g1.append(rb);
  if(cm.compares.length){
    const g2 = menuGroup(m, "cmpNowH", "Comparing");
    cm.compares.forEach(sym => {
      const b = menuItem("menuitem", `Remove ${sym}`, { lead: `<span class="swatch" data-cmp="${activeChart() ? colorOf(activeChart(), sym) : 0}" aria-hidden="true"></span>` });
      run(b, () => { closeMenus(); $("#cmpBtn")?.focus(); removeCompare(sym); });
      g2.append(b);
    });
    const all = menuItem("menuitem", "Remove all");
    run(all, () => { closeMenus(); $("#cmpBtn")?.focus(); clearCompares(); });
    g2.append(all);
  }
  const g3 = menuGroup(m, "cmpPaneH", "Pane");
  const rs = menuItem("menuitemcheckbox", `Relative strength vs ${bench}`, { checked: !!cm.ind.rs, disabled: fred ? FRED_OFF.rs : "", lead: '<span class="swatch" data-ind="rs" aria-hidden="true"></span>' });
  if(cm.ind.rs) rs.classList.add("on");
  if(!fred) setTip(rs, own ? `${K(main)} is the benchmark itself (Settings > Data > Benchmark): its relative strength is a flat 100; choose another benchmark there`
                 : `${K(main)} divided by ${bench} (Settings > Data > Benchmark), rebased to 100 at the first bar in view, with its ${RS_AVG}-bar average`);
  run(rs, () => { if(isFred(viewOnScreen(am()).symbol)) return; toggleRs(); rs.classList.toggle("on", !!am().ind.rs); rs.setAttribute("aria-checked", am().ind.rs ? "true" : "false"); });
  g3.append(rs);
}
/** The relative-strength pane of chart `inst` (default: the active chart) on or off (the menu's toggle; the
    Indicators menu does the same). */
export function toggleRs(inst = activeChart()){
  if(!inst) return;
  setIndicatorOn("rs", !inst.model.ind.rs, inst.model);
  persistView();
  inst.view.syncIndicators();
  compareFollow(inst);
  legendNow(inst);
}
const focusFirst = m => { const items = [...m.querySelectorAll(".mi")]; (items.find(b => b.getAttribute("aria-disabled") !== "true") || items[0])?.focus(); };
function openMenu(btn){
  const m = $("#cmpMenu");
  if(!m) return;
  if(m.classList.contains("open")){ closeMenus(); return; }
  buildMenu();
  toggleMenu("#cmpMenu", btn);
  focusFirst(m);
}

/* ---- hooks for the loader, the toolbar and boot ---- */
/** New bars on chart `inst` (loader.js afterShown: a load, a cached paint, a full revalidation), a compare
    or the RS pane turned on, another benchmark: ask what is missing and hand the chart what it has. */
export function compareFollow(inst){
  ensure(inst);
  push(inst);
}
/** A live tick of chart `inst` (loader.js refreshLive, every answer): the compare symbols' bars asked
    again at their slower cadence only. */
export function compareTick(inst){
  if(!wanted(inst).length) return;
  ensure(inst);
}
/** Settings changed (toolbar.js applyPrefs): a new benchmark for every chart's RS pane. */
export function comparePrefsChanged(changed){
  if(!changed || !changed.includes("benchmark")) return;
  forEachChart(inst => { compareFollow(inst); legendNow(inst); });
}
/** The document changed elsewhere (main.js applyRemote, a full change: Import / Reset): every chart's
    compares and RS pane follow. */
export function comparesChanged(){
  forEachChart(inst => { my(inst).rows = null; compareFollow(inst); });
}
/** Test / checker hook: what compare mode holds now on chart `inst` (default: the active chart). */
export function compareState(inst = activeChart()){
  const v = inst ? viewNow(inst) : null, m = inst ? inst.model : state;
  return { compares: [...m.compares], base: m.compareBase, view: v && { ...v },
           entries: [...data.entries()].map(([k, e]) => ({ key: k, status: e.status, bars: e.bars ? e.bars.length : 0, busy: e.busy, at: e.at })),
           ...compareStats };
}
/** Chart `inst`'s compare rows: a row's remove button stops that compare on that chart. initCompare attaches the
    charts on the page; item 39 part 2, a new cell (fix round 1: the listener goes with the chart, inst.signal). */
export function attachCompare(inst){
  inst.host("cmpLegend")?.addEventListener("click", e => {
    const b = e.target.closest?.('[data-cmp-act="remove"]');
    if(!b) return;
    e.preventDefault();
    removeCompare(b.dataset.sym, inst);
  }, { signal: inst.signal });
}
export function initCompare(){
  const btn = $("#cmpBtn"), menu = $("#cmpMenu");
  if(btn && menu){
    btn.addEventListener("click", () => openMenu(btn));
    btn.addEventListener("keydown", e => { if(e.key === "ArrowDown"){ e.preventDefault(); if(!menu.classList.contains("open")) openMenu(btn); } });
    menuKeys(menu, btn);
  }
  forEachChart(attachCompare);
  registerSearchMode("compare", { title: "Compare with a symbol", ratio: true, pick: sym => addCompare(sym) });
  setCompareRows((inst, i) => paintRows(inst, i));
  setRsArgs(() => `vs ${benchmark()} · ${RS_AVG}`);
  // the watchlist's quote poll (and any other quote) moves a compare line's last point
  onQuotes(keys => { forEachChart(inst => { if(inst.model.compares.some(s => keys.includes(K(s)))) push(inst); }); }, "compare");
  // the sector preset waits for the strip's summary: an open menu is rebuilt when it lands
  onSummary(k => {
    const m = $("#cmpMenu");
    if(m?.classList.contains("open") && k === K(viewOnScreen(am()).symbol)){ buildMenu(); focusFirst(m); }
  }, "compare");
}
