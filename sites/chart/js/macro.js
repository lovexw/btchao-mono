/* ---------------- item 25: the Macro tab ----------------
   One sidebar tab (sidebar.js registerSidebarTab, order 90) built from js/macro-model.js over FRED's series (item 8's
   /api/fred, optional key) showing the Treasury yield curve against a month and a year ago (a chart by maturity and its table),
   then the 10Y–2Y spread, the fed funds rate, CPI year over year and unemployment, each with its latest value, its
   date, its units and a small line chart (chart.js createCurveChart / createMacroChart). A series' button opens it on
   the main chart ("FRED:DGS10").
   Data: asked only while the tab is seen (selected, the sidebar open, the page visible), one request per series, one
   at a time GAP_MS apart (macro-model.js nextAsk), from api.js's store, which holds a series six hours and shares it
   with the main chart. A failure is asked again a minute later; FAIL_MAX in a row end the round until then, so a
   server or a FRED that does not answer is asked once or twice a minute. What is held stays on screen meanwhile. One
   timer of the tab's own (the gap, the next retry, the six hours), dropped on onHide and when the page is hidden.
   Requests run on the channel "macro" (not a feed stream: the pill never moves).
   Hot path: every text, class and attribute is written only when it differs, a chart gets its points only when they
   changed. Every network string is written with textContent. */
import { state } from "./state.js";
import { fetchFred, fredHeld, peekFred, warmFred, isAbortError } from "./api.js";
import { registerSidebarTab } from "./sidebar.js";
import { setPref } from "./toolbar.js";
import { setTip } from "./tooltip.js";
import { normPrefs } from "./prefs.js";
import { mountEmptyState, clearEmptyState } from "./empty-state.js";
import { setSymbol } from "./loader.js";
import { showChartView } from "./layout.js";
import { createCurveChart, createMacroChart } from "./chart.js";
import { fredPage, obsWords } from "./fred-model.js";
import { clockAt } from "./staleness.js";
import { MACRO_CHARTS, MACRO_IDS, MACRO_RANGES, CURVE, CURVE_DATES, GAP_MS, FAIL_MAX, chartModel, curveView, figure, nextAsk, noneHere, stateOf } from "./macro-model.js";

const pageHidden = () => typeof document !== "undefined" && !!document.hidden;
const range = () => normPrefs(state.prefs).macroRange;
/** Measurement hook (tests, the checker): requests asked, paints, charts given points, timer wakes. */
export const macroStats = { asks: 0, renders: 0, charts: 0, wakes: 0 };

/* ---------------- data ---------------- */
// series id -> {rows | null, at (ms: when FRED sent them), status: null | "ok" | "failed" | "nodata", tried, inflight}
const entries = new Map();
let started = false, shown = false, gapUntil = 0, pauseUntil = 0, failsInRow = 0, busy = false, visit = 0, warmed = false;
/** A series' entry (one object for good, so an answer on its way finds it). What the chart's own request brought is
    the tab's too. */
function entryOf(id){
  let e = entries.get(id);
  if(!e) entries.set(id, e = { rows: null, at: null, status: null, tried: null, inflight: false });
  const p = peekFred(id);
  if(p && (!e.rows || (e.at ?? 0) < p.at)){
    e.rows = p.rows; e.at = p.at;
    if(p.fresh){ e.status = "ok"; e.tried = Math.max(e.tried ?? -Infinity, p.at); }
  }
  return e;
}
/** Ask for what is due, one series at a time; else wait for what comes next. */
function pump(now = Date.now()){
  if(!started || !shown || pageHidden() || busy){ clearWake(); return; }
  const hold = Math.max(gapUntil, pauseUntil);
  if(now < hold){ arm(hold); return; }
  const n = nextAsk(MACRO_IDS, entryOf, fredHeld, now);
  if(n.id) ask(n.id, now); else arm(n.wake);
}
function ask(id, now){
  const e = entryOf(id);
  e.inflight = true; e.tried = now;
  busy = true;
  macroStats.asks++;
  clearWake();
  const v = visit;
  fetchFred(id, { channel: "macro" }).then(a => {
    if(!e.rows || a.at >= (e.at ?? 0)){ e.rows = a.data; e.at = a.at; e.source = a.source; }
    e.status = a.cache === "stale" ? "failed" : "ok";       // FRED did not answer the server: its old copy, asked again
  }).catch(err => {
    if(isAbortError(err)){ e.tried = null; return; }
    e.status = err && err.status === 404 ? "nodata" : "failed";
  }).finally(() => {
    if(v !== visit) return;                                  // (tests: the page is another one)
    e.inflight = false; busy = false;
    const t = Date.now();
    failsInRow = e.status === "failed" ? failsInRow + 1 : 0;
    gapUntil = t + GAP_MS;
    if(failsInRow >= FAIL_MAX){ pauseUntil = e.tried + 60000; failsInRow = 0; }
    scheduleRender();
    pump(t);
  });
}
let wakeTimer = null, wakeAt = Infinity;
function clearWake(){ if(wakeTimer){ clearTimeout(wakeTimer); wakeTimer = null; } wakeAt = Infinity; }
function arm(due){
  if(due === wakeAt && wakeTimer) return;
  clearWake();
  if(!Number.isFinite(due) || !shown || pageHidden()) return;
  wakeAt = due;
  // (a browser's timer takes 24.8 days at most; the longest wait here is six hours)
  wakeTimer = setTimeout(() => { wakeTimer = null; wakeAt = Infinity; macroStats.wakes++; pump(); }, Math.max(0, due - Date.now()));
}
/** The empty state's button: every failed series is due now. */
function tryAgain(){
  if(!started || !shown || busy) return;
  for(const e of entries.values()) if(e.status === "failed" || e.status === "nodata") e.tried = null;
  gapUntil = pauseUntil = 0; failsInRow = 0;
  pump();
  render();
}

/* ---------------- the DOM ---------------- */
let dom = null, renderTimer = null;
const setText = (x, t) => { if(x && x.textContent !== t) x.textContent = t; };
const setAttr = (x, k, v) => { if(x && x.getAttribute(k) !== v) x.setAttribute(k, v); };
const setHidden = (x, h) => { if(x && x.hidden !== !!h) x.hidden = !!h; };
const el = (tag, cls, text) => { const e = document.createElement(tag); if(cls) e.className = cls; if(text != null) e.textContent = text; return e; };
function openSeries(id){
  const sym = "FRED:" + id;
  if(state.symbol !== sym) setSymbol(sym);
  showChartView();                                  // item 46: a phone shows the chart it opened
}
/** A series' button (its id as the chart takes it). */
function seriesButton(cls, id, text, what){
  const b = el("button", cls, text); b.type = "button"; b.dataset.series = id;
  const tip = `Open FRED:${id} on the chart${what ? ` (${what})` : ""}`;
  b.setAttribute("aria-label", tip); setTip(b, tip);
  b.addEventListener("click", () => openSeries(id));
  return b;
}
function section(parent, id, title){
  const sec = el("section", "dt-group mc-sec"); sec.dataset.m = id;
  const head = el("div", "pf-gh"), h = el("h3", null, title); h.id = "mcH-" + id;
  sec.setAttribute("aria-labelledby", h.id);
  head.append(h); sec.append(head); parent.append(sec);
  const now = el("p", "mc-now"), val = el("b", "mc-val num"), date = el("span", "mc-date"), chg = el("span", "mc-chg num");
  now.append(val, date, chg);
  const note = el("p", "fn-small mc-note"); note.hidden = true;
  return { sec, head, now, val, date, chg, note };
}
function mount(panel){
  panel.classList.add("dt-tab", "mc-tab");
  const head = el("div", "dt-head"); head.append(el("span", "t", "Macro"));
  const wins = el("div", "pf-win mc-win"); wins.setAttribute("role", "group"); wins.setAttribute("aria-label", "How far back the charts over time go");
  const rangeBtns = new Map();
  for(const r of MACRO_RANGES){
    const b = el("button", "pf-wbtn", r.label); b.type = "button"; b.dataset.r = r.id;
    b.setAttribute("aria-pressed", "false"); setTip(b, r.id === "max" ? "The charts over time: everything FRED has" : `The charts over time: the last ${r.words}`);
    b.addEventListener("click", () => setPref("macroRange", r.id));
    wins.append(b); rangeBtns.set(r.id, b);
  }
  head.append(wins);
  const scroll = el("div", "dt-scroll mc-scroll");
  scroll.setAttribute("role", "region"); scroll.setAttribute("aria-label", "Macro"); scroll.tabIndex = 0;
  const emptyHost = el("div", "mc-empty"); emptyHost.hidden = true;
  const body = el("div", "mc-body");

  // the yield curve
  const cv = section(body, "curve", "Treasury yield curve");
  const legend = el("ul", "mc-legend"), keys = new Map();
  for(const [key] of CURVE_DATES){ const li = el("li"), sw = el("i", "mc-sw"), t = el("span"); sw.dataset.l = key; sw.setAttribute("aria-hidden", "true"); li.append(sw, t); legend.append(li); keys.set(key, t); }
  const curveHost = el("div", "mc-chart mc-curve"); curveHost.setAttribute("role", "img");
  const table = el("table", "pf-table mc-table"), cap = el("caption", "sr-only", "Treasury yields by maturity, in percent"), thead = el("thead"), hr = el("tr"), tbody = el("tbody");
  const th0 = el("th", "pf-p", "Maturity"); th0.scope = "col"; hr.append(th0);
  for(const [key, label] of CURVE_DATES){ const th = el("th"); th.scope = "col"; const sw = el("i", "mc-sw"); sw.dataset.l = key; sw.setAttribute("aria-hidden", "true"); th.append(sw, label); hr.append(th); }
  thead.append(hr);
  const cells = new Map();
  for(const [id, label, words] of CURVE){
    const tr = el("tr"), th = el("th", "pf-p"); th.scope = "row";
    th.append(seriesButton("mc-open", id, label, `the ${words.replace(/s$/, "").replace(" ", "-")} yield`));
    const tds = CURVE_DATES.map(([key]) => { const td = el("td", "num"); td.dataset.c = key; return td; });
    tr.append(th, ...tds); tbody.append(tr);
    cells.set(id, new Map(CURVE_DATES.map(([key], i) => [key, tds[i]])));
  }
  table.append(cap, thead, tbody);
  cv.sec.append(cv.now, legend, curveHost, table, cv.note);

  // the charts over time
  const charts = new Map();
  for(const c of MACRO_CHARTS){
    const s = section(body, c.id, c.title);
    setTip(s.head.firstChild, c.tip);
    s.head.append(seriesButton("mc-open mc-id", c.series, c.series, c.yoy ? "the index itself" : ""));
    const host = el("div", "mc-chart"); host.setAttribute("role", "img");
    s.sec.append(s.now, host, s.note);
    charts.set(c.id, { ...s, c, host, chart: null, key: "" });
  }
  const src = el("p", "fn-small mc-src"), link = el("a", "dt-link", "fred.stlouisfed.org");
  link.href = fredPage("").replace(/series\/$/, ""); link.target = "_blank"; link.rel = "noopener noreferrer";
  const checked = el("span");
  src.append("Source: FRED, Federal Reserve Bank of St. Louis (", link, "). ", checked);
  const hint = el("p", "fn-small mc-hint", "Any FRED series opens on the chart: type FRED: and its id in the symbol search, for example FRED:GDP.");
  body.append(src, hint);
  scroll.append(emptyHost, body);
  panel.append(head, scroll);
  dom = { panel, rangeBtns, scroll, emptyHost, body, cv, keys, curveHost, cells, charts, checked, curve: null, curveKey: "" };
  syncControls();
}
function syncControls(){
  if(!dom) return;
  const r = range();
  for(const [id, b] of dom.rangeBtns) setAttr(b, "aria-pressed", id === r ? "true" : "false");
}
function scheduleRender(){
  if(!started || !shown || renderTimer) return;
  renderTimer = setTimeout(() => { renderTimer = null; render(); }, 0);
}
function render(){
  if(!started || !shown || !dom) return;
  macroStats.renders++;
  const d = dom, view = new Map(MACRO_IDS.map(id => [id, entryOf(id)]));
  const none = noneHere(view);
  setHidden(d.emptyHost, !none); setHidden(d.body, none);
  if(none) mountEmptyState(d.emptyHost, "macro", { action: tryAgain }); else clearEmptyState(d.emptyHost);
  if(none) return;
  paintCurve(d, curveView(view));
  for(const x of d.charts.values()) paintChart(x, chartModel(x.c, view.get(x.c.series), range()));
  const times = [...view.values()].map(e => e?.rows ? e.at : null).filter(t => t != null);
  const waiting = MACRO_IDS.some(id => stateOf(view.get(id)) === "loading");
  const sources = [...new Set([...view.values()].map(e => e.source).filter(s => s?.startsWith("FRED ")))];
  const read = waiting ? "Loading…" : times.length ? `Read ${clockAt(Math.min(...times), Date.now())}. Kept for 6 hours.` : "";
  setText(d.checked, [...sources, read].filter(Boolean).join(" · "));
}
function paintCurve(d, m){
  const s = d.cv;
  setText(s.val, m.status === "ok" ? "Percent" : ""); setText(s.date, m.date);
  setHidden(s.now, !m.date);
  for(const [key, label] of CURVE_DATES){
    const l = m.legend.find(x => x.key === key), t = l ? `${label} · ${l.text}` : "";
    setText(d.keys.get(key), t);
  }
  setHidden(d.keys.get("now").parentNode.parentNode, m.status !== "ok");
  setHidden(d.curveHost, m.status !== "ok"); setHidden(d.cells.get(CURVE[0][0]).get("now").closest("table"), m.status !== "ok");
  for(const r of m.rows) for(const [key] of CURVE_DATES) setText(d.cells.get(r.id).get(key), r[key]);
  setText(s.note, m.note); setHidden(s.note, !m.note);
  setAttr(d.curveHost, "aria-label", m.aria);
  if(m.status !== "ok") return;
  const key = JSON.stringify([m.labels, m.lines]);
  if(key === d.curveKey) return;
  d.curveKey = key; macroStats.charts++;
  if(!d.curve) d.curve = createCurveChart(d.curveHost);
  d.curve.setData(m.labels, m.lines);
}
function paintChart(x, m){
  setText(x.val, m.value); setText(x.date, m.date); setText(x.chg, m.change); setTip(x.chg, m.changeTip);
  setHidden(x.now, !m.value);
  setHidden(x.host, !m.points.length);
  setAttr(x.host, "aria-label", m.aria);
  setText(x.note, m.note); setHidden(x.note, !m.note);
  if(!m.points.length) return;
  const p = m.points, key = `${range()}|${p.length}|${p[0].time}|${p[p.length - 1].time}|${p[p.length - 1].value}|${entryOf(x.c.series)?.at}`;
  if(key === x.key) return;
  x.key = key; macroStats.charts++;
  if(!x.chart) x.chart = createMacroChart(x.host, { kind: x.c.zero ? "zero" : "line", fmt: v => figure(v, x.c.digits) + (x.c.unit === "%" ? "%" : ""), day: t => obsWords(t, x.c.freq) });
  x.chart.setData(p);
}
const eachChart = fn => { if(!dom) return; if(dom.curve) fn(dom.curve); for(const x of dom.charts.values()) if(x.chart) fn(x.chart); };
/** The theme or up/down scheme changed (toolbar.js applyTheme): the charts take the new tokens in place. */
export function applyMacroTheme(){ eachChart(c => c.applyTheme()); }
/** Item 47's settings keys changed (here or in another tab: toolbar.js applyPrefs). */
export function macroPrefsChanged(changed){
  if(!started || !changed || !changed.includes("macroRange")) return;
  syncControls();
  scheduleRender();
}

/* ---------------- wiring ---------------- */
const ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 21h18M5 21V10M9.7 21V10M14.3 21V10M19 21V10M3 10 12 3l9 7z"/></svg>';
/** Register the Macro tab (main.js boot, after the Notes tab, before initSidebar): order over 80, so no tab's Alt+digit
    moves (item 40); as the eleventh it has none of its own (the palette lists it). */
export function initMacro(){
  if(started) return;
  started = true;
  registerSidebarTab({
    id: "macro", label: "Macro", icon: ICON, order: 90, mount,
    onShow(){
      shown = true; render(); pump(); eachChart(c => c.fit());
      // item 27: the series kept on disk paint before the network answers (once a session; nothing when none is kept)
      if(!warmed){ warmed = true; warmFred(MACRO_IDS)?.then(() => { if(shown) scheduleRender(); }, () => {}); }
    },
    onHide(){ shown = false; clearWake(); },
  });
  if(typeof document !== "undefined" && typeof document.addEventListener === "function")
    document.addEventListener("visibilitychange", () => { if(pageHidden()) clearWake(); else if(shown){ scheduleRender(); pump(); } });
}
/** What the tab shows now (tests, the checker). */
export function macroInfo(){
  return { shown, mounted: !!dom, range: range(), busy, wakeAt: wakeTimer ? wakeAt : null, pauseUntil,
           entries: MACRO_IDS.map(id => { const e = entries.get(id); return { id, status: e?.status ?? null, rows: e?.rows ? e.rows.length : null, at: e?.at ?? null, tried: e?.tried ?? null, inflight: !!e?.inflight, held: fredHeld(id) }; }),
           curve: dom?.curve || null, charts: dom ? new Map([...dom.charts].map(([k, x]) => [k, x.chart])) : new Map() };
}
/** Tests: forget everything (a fresh page). */
export function resetMacroForTests(){
  entries.clear(); clearWake();
  started = false; shown = false; dom = null; busy = false; gapUntil = pauseUntil = failsInRow = 0; visit++;
  if(renderTimer){ clearTimeout(renderTimer); renderTimer = null; }
  for(const k of Object.keys(macroStats)) macroStats[k] = 0;
}
