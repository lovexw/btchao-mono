/* ---------------- item 18: deeper history: the backfill, the start of available data, go to a date ----------------
   - Lazy backfill: every range change of the chart (main.js rangeChange, one per frame) asks whether fewer than
     BACKFILL_BARS (or half a screen) bars are left of the view (history-model.js wantsOlder: an O(1) test on the
     visible logical range, nothing else on that path); then the previous chunk is asked with period1 / period2
     (chunkWindow: one bar of overlap, Yahoo's intraday limits) on the "history" channel, ONE at a time, and put in
     front of the bars on screen through loader.js prependShown (the chart's setData with the range moved by the
     bars added: no visible jump). The compare lines and the RS benchmark are asked for the same window
     (compare.js follows the main bars). A FRED series comes whole (no backfill).
   - The start of available data: D/W/M at Yahoo's first trade date (meta.firstTradeDate) or after a chunk asked from
     EARLIEST_TS (1900: fix round 1, Yahoo has bars before 1970), intraday at the limit (1m 30 days, 5m-30m 60, 60m
     730). A chunk that lands after the view's bars changed is dropped without a word about the start (a range button
     keeps the bars: its chunk is put in front). While the first bar is in view a small note in
     the main pane says so (#histNote; "Loading earlier bars…" while a chunk it waits for is out), written only when
     its words change; the live region says it once.
   - Ranges: a range the interval on screen can show is a window over its bars (toolbar.js chooseRange ->
     showRange): placed at once when the bars reach its start, else after the older bars it needs (one request for
     D/W/M, Max included: period1=EARLIEST_TS), unless another range, date or Home was chosen meanwhile.
   - Go to a date: G (commands.js) or a click on the time axis opens a small dialog with a date; the chart is centred
     on it, older bars asked first where needed (reachBack). Home goes to the start of available data. A double
     click on the time axis puts the range's window back.
   Item 39 (part 1): the backfill is each chart's (js/chart-instance.js): what it knows of the view on screen (`cur`,
   the latest placement, whether the user moved the chart, the note) is the instance's record, the bars and the
   window are that chart's model and view, its note is in that chart's pane ("histNote" host) and its chunk goes
   on a channel of its own (channelOf: "history" for the page's chart). The dialog is the page's; it goes to a
   date on the chart it was opened for (the active one, or the one whose time axis was clicked). */
import { $, toast } from "./dom.js";
import { ivLabel } from "./state.js";
import { fetchChart, isAbortError, abortChannel } from "./api.js";
import { parseCandles } from "./candles.js";
import { activeChart, forEachChart, channelOf } from "./chart-instance.js";
import { viewShown, prependShown, rightOffsetNow, diskOlder, shortShown } from "./loader.js";
import { chunkWindow, atDataStart, monthlyCut, wantsOlder, windowCovered, windowStartTs, rangeLogical, dateTarget, dateTargetTs, centreOn,
         HISTORY_DAYS, EARLIEST_TS } from "./history-model.js";
import { hasExtendedPeriods, markExtended } from "./extended.js";
import { offsetFnFor, dateStr } from "./time.js";
import { isFred } from "./userdata.js";
import { loadIndicator } from "./load-ui.js";
import { announceSoon } from "./announce.js";
import { modalOpened, modalClosed, trapTab } from "./modal.js";
import { setTip } from "./tooltip.js";
import { fmtDayKey } from "./format.js";

const IV_WORDS = { "1m": "1-minute", "5m": "5-minute", "15m": "15-minute", "30m": "30-minute", "60m": "1-hour" };
/** How many requests one reach back may make (1m: a 7-day chunk at a time over 30 days). */
const REACH_MAX = 6;
/** After a failed chunk the next try waits this long (a pan does not hammer an outage). */
const RETRY_MS = 15000;

/** Measurement and test hook. */
export const historyStats = { asked: 0, added: 0, failed: 0, prepends: 0, checks: 0, disk: 0 };   // item 27: chunks from the disk

/* ---- the state of the view on a chart's screen (item 39: the instance's record) ---- */
const LAYER = Symbol("history");
const my = inst => inst.layer(LAYER, () => ({
  cur: { key: null, start: false, busy: false, failedAt: 0, seq: 0, reached: Infinity },   // reached: the oldest period1 asked
  /* Fix round 1: a range, a date or Home placed after a reach back only while it is still the latest of them (a slow
     older request never takes back the window chosen since). */
  placeSeq: 0,
  /* Fix round 1: wantsOlder's half-a-screen rule (asking before the edge is near) applies once the user has moved the
     chart (a press or wheel on it, a key) since its window was placed; until then only BACKFILL_BARS: a view whose
     largest span cannot hold half a screen more (1m 5D: seven sessions) asks nothing the moment it opens. */
  userMoved: false,
  noteShown: "",
  down: null, clickTimer: null,
  /* item 39 fix round 1: a disposed chart opens no "Go to a date" from a click on its axis just before */
  dispose(){ clearTimeout(this.clickTimer); this.clickTimer = null; },
}));
const keyOf = v => v ? `${v.symbol}|${v.interval}|${v.prepost ? 1 : 0}` : null;
const nowS = () => Date.now() / 1000;
/** New bars on chart `inst` (loader.js afterShown: a load, a cached paint, a full revalidation). Another symbol,
    interval or hours start over (a chunk of the previous one still out is dropped); the same view keeps what it
    learned. */
export function historyShown(inst){
  const L = my(inst), v = viewShown(inst), k = keyOf(v);
  if(k !== L.cur.key){
    if(L.cur.busy) abortChannel(channelOf(inst, "history"));
    L.cur = { key: k, start: false, busy: false, failedAt: 0, seq: L.cur.seq + 1, reached: Infinity };
  }
  L.userMoved = false;
  if(v) L.cur.start = L.cur.start || startNow(inst, v);
  paintNote(inst);
}
/** Is the first bar on chart `inst`'s screen the start of what can be had (without asking)? */
function startNow(inst, v){
  if(isFred(v.symbol) || v.span === "max") return true;
  const m = inst.model, b = m.candles[0];
  return !!b && atDataStart({ interval: v.interval, firstTs: b.ts, nowS: nowS(), firstTrade: m.meta?.firstTradeDate });
}
/** Chart `inst`'s visible range changed (main.js rangeChange, once per frame): older bars when few are left of it.
    Item 27 fix round 2: not while the bars are a saved copy shorter than the view's span (loader.js shortShown: its
    request found no answer); the span's load brings them once the feed answers. */
export function historyRangeChanged(inst){
  historyStats.checks++;
  paintNote(inst);
  const L = my(inst), cur = L.cur;
  if(cur.start || cur.busy || !cur.key || shortShown(inst)) return;
  if(Date.now() - cur.failedAt < RETRY_MS) return;
  if(!wantsOlder(inst.view.visibleLogicalRange(), L.userMoved)) return;
  loadOlder(inst).catch(() => {});
}

/** Ask the chunk before the first bar on chart `inst`'s screen (or, with `target` (a UTC second, EARLIEST_TS = the
    start), as far back as one request may reach) and put it in front. Resolves the bars added (0: none, nothing can
    be asked, or the view changed while it was out). */
export async function loadOlder(inst, { target = null } = {}){
  const L = my(inst), m = inst.model, v = viewShown(inst), cur = L.cur;
  if(!v || keyOf(v) !== cur.key || cur.start || cur.busy) return 0;
  const first = m.candles[0];
  if(startNow(inst, v)){ cur.start = true; paintNote(inst); return 0; }
  const w = chunkWindow({ interval: v.interval, firstTs: first.ts, nowS: nowS(), target });
  if(!w){ cur.start = true; paintNote(inst); return 0; }
  const seq = cur.seq;
  cur.busy = true; paintNote(inst);
  const req = { symbol: v.symbol, interval: v.interval, prepost: !!v.prepost, period1: w.period1, period2: w.period2 };
  try{
    // item 27: the disk first: what the cache holds before the first bar on screen (a chunk of an earlier visit, the
    // Performance tab's full daily history), with the bar of overlap; the rest of the window, if any, from the network
    // the next time older bars are wanted
    const dk = await diskOlder(v, first.ts, w.period1);
    if(seq !== L.cur.seq) return 0;
    if(dk && dk.bars.length > 1){
      const added = prependShown(inst, v, dk.bars, dk.events || null, { firstTs: first.ts, prevClose: dk.prevClose, fromDisk: true });
      if(added == null) return 0;
      if(added > 0){
        historyStats.disk++; historyStats.added += added; historyStats.prepends++;
        if(dk.complete) cur.reached = Math.min(cur.reached, w.period1);
        if(startNow(inst, v) || (dk.first && dk.atStart) || (dk.complete && w.limited)) cur.start = true;
        return added;
      }
    }
    historyStats.asked++;
    const ans = await fetchChart(req, { channel: channelOf(inst, "history") });
    if(seq !== L.cur.seq) return 0;
    const r = ans?.data?.chart?.result?.[0];
    if(!r || ans.data.chart?.error){ cur.start = true; return 0; }       // Yahoo has nothing older
    const chunk = parseCandles(r, v.interval);
    // item 19: a chunk asked with extended hours whose meta lacks the {pre, regular, post} periods is classified by
    // the clock against the sessions of the view on screen
    if(v.prepost && !hasExtendedPeriods(r.meta)) markExtended(chunk, m.meta, offsetFnFor(r.meta || {}, r.timestamp || []));
    // (prependShown aligns the compare lines and the RS pane again; compare.js asks their bars for the window)
    const added = prependShown(inst, v, chunk, r.events || null, { firstTs: first.ts, prevClose: r.meta?.chartPreviousClose ?? null });
    // fix round 1: the view's bars changed while the chunk was out (another load of it; a range button only changes the
    // window and keeps it): nothing learned about the start, asked again when wanted. Only a real 0 is the start.
    if(added == null) return 0;
    historyStats.added += added; if(added) historyStats.prepends++;
    if(added) cur.reached = Math.min(cur.reached, w.period1);       // asked back to here (a holiday there has no bar)
    if(!added || w.limited || startNow(inst, v)) cur.start = true;
    return added;
  }catch(e){
    if(isAbortError(e) || seq !== L.cur.seq) return 0;
    // a 4xx is Yahoo saying the window has no data it will give (beyond its limit): the start; else try later
    if(e && e.status >= 400 && e.status < 500 && e.status !== 429){ cur.start = true; return 0; }
    cur.failedAt = Date.now(); historyStats.failed++;
    toast("Couldn't load earlier bars. Scroll again to retry.", 4000, { id: "history" });
    return 0;
  }finally{
    if(seq === L.cur.seq){ L.cur.busy = false; paintNote(inst); }
  }
}
/** Ask older chunks for chart `inst`, one at a time, until the first bar on its screen is at or before UTC second
    `targetTs` (EARLIEST_TS: the start of available data), or nothing more comes. Resolves true when it got there (or
    the data starts later). */
export async function reachBack(inst, targetTs){
  const L = my(inst), v = viewShown(inst); if(!v) return false;
  const k = keyOf(v);
  if(L.cur.busy) await waitIdle(inst);
  for(let i = 0; i < REACH_MAX; i++){
    if(keyOf(viewShown(inst)) !== k) return false;
    const b = inst.model.candles[0];
    if(!b || L.cur.start || b.ts <= targetTs || L.cur.reached <= targetTs) return true;
    const added = await loadOlder(inst, { target: targetTs });
    if(!added && !L.cur.start) return false;                          // failed or superseded
  }
  return true;
}
function waitIdle(inst){
  const L = my(inst);
  return new Promise(res => { const t0 = Date.now(); const tick = () => !L.cur.busy || Date.now() - t0 > 20000 ? res() : setTimeout(tick, 50); tick(); });
}
/** A long reach back the user waits for (a range, a date, Home): the 2 px bar meanwhile. */
async function waited(fn){
  const token = {};
  loadIndicator.start(token);
  try{ return await fn(); } finally { loadIndicator.stop(token); }
}

/* ---- ranges, Home, the time axis' double click ---- */
/** Range `range` as the window over the bars on chart `inst`'s screen (toolbar.js chooseRange, when the interval on
    screen can show it; the time axis' double click: its model's range again). Older bars are asked first when the
    bars do not reach its start. Resolves true when it was placed. */
export async function showRange(inst, range){
  const L = my(inst), m = inst.model, v = viewShown(inst); if(!v) return false;
  const k = keyOf(v), mine = ++L.placeSeq;
  if(!windowCovered(range, m.candles, v.interval, L.cur.start || startNow(inst, v))){
    await waited(() => reachBack(inst, windowStartTs(range, m.candles, v.interval)));
    // fix round 1: another range, a date or Home chosen meanwhile is the user's latest choice
    if(mine !== L.placeSeq || m.range !== range || keyOf(viewShown(inst)) !== k) return false;
  }
  const r = rangeLogical(range, m.candles, v.interval, rightOffsetNow());
  inst.view.placeWindow(r);
  L.userMoved = false;
  return true;
}
/** Home on chart `inst`: the start of available data (older bars asked first), the first bar at the left edge. */
export async function goToStart(inst){
  const L = my(inst), v = viewShown(inst); if(!v) return false;
  const k = keyOf(v), mine = ++L.placeSeq;
  if(!L.cur.start && !startNow(inst, v)){
    await waited(() => reachBack(inst, EARLIEST_TS));
    if(mine !== L.placeSeq || keyOf(viewShown(inst)) !== k) return false;
  }
  inst.view.jumpTo("first");
  const b = inst.model.candles[0], s = startWords(inst, v);
  if(b) announceSoon("history", L.cur.start ? `${s.lead}: ${s.day}${s.tail}.` : `First bar loaded: ${dayWords(b)}.`, 300);
  return true;
}
/** Go to day `day` ("YYYY-MM-DD") on chart `inst`: centred on it at the same zoom, older bars asked first where
    needed. Resolves {ok, note}: note says when the day was outside the data. */
export async function goToDate(inst, day){
  const L = my(inst), m = inst.model, v = viewShown(inst); if(!v) return { ok: false, note: "No chart on screen" };
  const k = keyOf(v);
  let t = dateTarget(day, m.candles, v.interval);
  if(!t) return { ok: false, note: "Not a date" };
  const mine = ++L.placeSeq;
  const r0 = inst.view.visibleLogicalRange(), width = r0 ? r0.to - r0.from : 100;
  if(t.before){
    const got = await waited(() => reachBack(inst, dateTargetTs(day, v.interval, width)));
    if(mine !== L.placeSeq || keyOf(viewShown(inst)) !== k) return { ok: false, note: "" };
    t = dateTarget(day, m.candles, v.interval) || { at: 0 };
    // fix round 2: the older bars did not come (a failure, a 429, a chunk still out after the wait): the window stays
    // and the note says so, never that the data starts at the first bar loaded
    if(!got && t.before && !L.cur.start)
      return { ok: false, note: L.cur.busy ? "Earlier bars are still loading. Try again in a moment." : "Couldn't load earlier bars. Try again in a moment." };
  }
  let note = "";
  // (here the older bars came, or the start was known: Yahoo had none before the first bar since the target)
  if(t.before){ t = { at: 0 }; const s = startWords(inst, v); note = `${s.lead}: ${s.day}${s.tail}`; }
  else if(t.after) note = `The last bar is ${dayWords(m.candles[m.candles.length - 1])}`;
  inst.view.placeWindow(centreOn(t.at, inst.view.visibleLogicalRange() || r0, m.candles.length));
  L.userMoved = false;
  return { ok: true, note };
}
const dayWords = b => !b ? "" : fmtDayKey(typeof b.time === "string" ? b.time : dateStr(b.time), { weekday: false, year: true });
const limitWords = iv => HISTORY_DAYS[iv] ? ` (${IV_WORDS[iv] || ivLabel(iv)} bars go back ${HISTORY_DAYS[iv]} days)` : "";
/** Fix round 2: the words for the first bar on screen as the start: "Start of available data" (with an intraday
    interval's limit), or, for M bars that start well after the symbol's first trade (Yahoo's monthly series reaches
    1985 at the earliest: history-model.js monthlyCut), "Start of monthly bars" and how far D and W go back. */
function startWords(inst, v){
  const b = inst.model.candles[0], ft = inst.model.meta?.firstTradeDate;
  if(b && monthlyCut({ interval: v.interval, firstTs: b.ts, firstTrade: ft }))
    return { lead: "Start of monthly bars", day: dayWords(b), tail: ` (daily and weekly bars go back to ${fmtDayKey(dateStr(ft), { weekday: false, year: true })})` };
  return { lead: "Start of available data", day: dayWords(b), tail: limitWords(v.interval) };
}

/* ---- the note in a chart's main pane ---- */
function noteText(inst){
  const v = viewShown(inst), cur = my(inst).cur;
  if(!v || !inst.view.hasSeries() || !inst.model.candles.length) return "";
  const r = inst.view.visibleLogicalRange();
  if(!r || r.from > 0.5) return "";                                  // the first bar is not in view
  if(cur.busy) return "Loading earlier bars…";
  if(!cur.start) return "";
  if(isFred(v.symbol)) return "";                                     // (the series' own first value; nothing more exists)
  const s = startWords(inst, v);
  return `${s.lead} · ${s.day}${s.tail}`;
}
function paintNote(inst){
  const el = inst.host("histNote"); if(!el) return;
  const L = my(inst), t = noteText(inst);
  if(t === L.noteShown) return;
  const wasStart = L.noteShown.startsWith("Start");
  L.noteShown = t;
  el.textContent = t;
  el.hidden = !t;
  if(t.startsWith("Start") && !wasStart) announceSoon("history", `${t.replace(" · ", ": ")}.`, 600);
}

/* ---- go to a date: the dialog (the page's; `target` the chart it goes to a date on) ---- */
let wrap = null, dlg = null, input = null, hint = null, err = null, opener = null, target = null;
const el = (tag, cls, text) => { const e = document.createElement(tag); if(cls) e.className = cls; if(text != null) e.textContent = text; return e; };
export const isGotoOpen = () => !!wrap && !wrap.hidden;
function build(){
  if(wrap && wrap.isConnected) return;
  wrap = el("div", "pfo-wrap goto-wrap"); wrap.id = "gotoWrap"; wrap.hidden = true;
  dlg = el("div", "pfo-dlg goto-dlg"); dlg.id = "gotoDlg";
  dlg.setAttribute("role", "dialog"); dlg.setAttribute("aria-modal", "true"); dlg.setAttribute("aria-labelledby", "gotoTitle");
  const head = el("div", "dlg-head"), title = el("h2", null, "Go to a date"); title.id = "gotoTitle";
  const x = el("button", "dlg-x", "✕"); x.type = "button"; x.setAttribute("aria-label", "Close"); setTip(x, "Close (Esc)");
  x.addEventListener("click", () => closeGoto());
  head.append(title, x);
  const body = el("div", "dlg-body pfo-body");
  const form = el("form", "pfo-form goto-form"); form.noValidate = true;
  const row = el("div", "pfo-field"), lab = el("label", "pfo-lab", "Date");
  input = el("input", "pfo-in"); input.type = "date"; input.id = "gotoDate"; lab.htmlFor = "gotoDate";
  hint = el("p", "pfo-hint"); hint.id = "gotoHint";
  err = el("p", "pfo-err"); err.id = "gotoErr"; err.hidden = true;
  input.setAttribute("aria-describedby", "gotoHint");
  row.append(lab, input, hint, err);
  const acts = el("div", "pfo-acts");
  const go = el("button", "btn primary", "Go"); go.type = "submit";
  const cancel = el("button", "btn", "Cancel"); cancel.type = "button"; cancel.addEventListener("click", () => closeGoto());
  acts.append(go, cancel);
  form.append(row, acts); body.append(form); dlg.append(head, body); wrap.append(dlg);
  document.body.append(wrap);
  wrap.addEventListener("mousedown", e => { if(e.target === wrap){ e.preventDefault(); closeGoto(); } });
  dlg.addEventListener("keydown", e => {
    if(e.key === "Escape"){ e.preventDefault(); e.stopPropagation(); closeGoto(); return; }
    trapTab(e, dlg);
  });
  input.addEventListener("input", () => showErr(""));
  form.addEventListener("submit", e => { e.preventDefault(); submit(); });
}
function showErr(t){
  err.textContent = t || ""; err.hidden = !t;
  if(t){ input.setAttribute("aria-invalid", "true"); input.setAttribute("aria-describedby", "gotoErr gotoHint"); }
  else { input.removeAttribute("aria-invalid"); input.setAttribute("aria-describedby", "gotoHint"); }
}
/** The day at the middle of chart `inst`'s view ("YYYY-MM-DD"), for the dialog's first value. */
function dayInView(inst){
  const cs = inst.model.candles, n = cs.length; if(!n) return "";
  const r = inst.view.visibleLogicalRange(), i = r ? Math.max(0, Math.min(n - 1, Math.round((r.from + r.to) / 2))) : n - 1;
  const b = cs[i];
  return typeof b.time === "string" ? b.time : dateStr(b.time);
}
/** Open the dialog for chart `inst` (default: the active chart; G, a click on the time axis; the palette). */
export function openGoto(inst = activeChart()){
  if(!inst || !viewShown(inst)) return false;
  build();
  opener = document.activeElement;
  target = inst;
  const v = viewShown(inst), today = dateStr(Date.now() / 1000 + 86400);
  input.value = dayInView(inst);
  input.max = today; input.min = "1900-01-01";
  const first = inst.model.candles[0];
  hint.textContent = my(inst).cur.start ? `${ivLabel(v.interval)} bars from ${dayWords(first)}${startWords(inst, v).tail}`
                   : `Loaded from ${dayWords(first)}; older bars are asked for when needed${limitWords(v.interval)}`;
  showErr("");
  wrap.hidden = false;
  modalOpened(wrap);
  input.focus();
  return true;
}
export function closeGoto(){
  if(!wrap || wrap.hidden) return;
  wrap.hidden = true;
  modalClosed(wrap);
  const back = opener && document.contains?.(opener) && opener !== document.body && opener.offsetParent !== null ? opener : (target ?? activeChart())?.host("col");
  opener = null;
  back?.focus?.({ preventScroll: true });
}
async function submit(){
  const day = input.value;
  if(!day || input.validity?.badInput || !/^\d{4}-\d{2}-\d{2}$/.test(day)){ showErr("Choose a date"); input.focus(); return; }
  closeGoto();
  const inst = target && !target.disposed ? target : activeChart();
  if(!inst) return;
  const res = await goToDate(inst, day);
  if(res.note) toast(res.note, 4500, { id: "history" });
  if(res.note || res.ok) announceSoon("history", res.note || `Centred on ${fmtDayKey(day, { weekday: false, year: true })}.`, 300);
}

/* ---- the time axis: a click opens the dialog, a double click puts the range's window back ---- */
const DOUBLE_MS = 300;
/** Wire chart `inst`'s time axis and note. initHistory attaches the charts on the page; item 39 part 2, a new cell.
    Item 39 fix round 1: every listener goes with the chart (inst.signal), the document's keydown included. */
export function attachHistory(inst){
  const col = inst.host("col"); if(!col) return;
  const L = my(inst), onAxis = e => inst.view.timeAxisAt(e.clientX, e.clientY), signal = inst.signal;
  col.addEventListener("pointerdown", e => { L.userMoved = true; L.down = onAxis(e) ? { x: e.clientX, y: e.clientY } : null; }, { capture: true, signal });
  // fix round 1: what can move the chart (a drag or a press, the wheel, the keys) arms wantsOlder's half-a-screen rule
  col.addEventListener("wheel", () => { L.userMoved = true; }, { capture: true, passive: true, signal });
  document.addEventListener("keydown", () => { L.userMoved = true; }, { capture: true, signal });
  col.addEventListener("click", e => {
    if(!L.down || !onAxis(e)) return;
    const moved = Math.abs(e.clientX - L.down.x) + Math.abs(e.clientY - L.down.y) > 5;
    L.down = null;
    if(moved || e.detail > 1) return;                                 // a drag zooms the axis; the second click is the double click's
    clearTimeout(L.clickTimer);
    L.clickTimer = setTimeout(() => { L.clickTimer = null; openGoto(inst); }, DOUBLE_MS);
  }, { signal });
  col.addEventListener("dblclick", e => {
    if(!onAxis(e)) return;
    clearTimeout(L.clickTimer); L.clickTimer = null;
    e.preventDefault();
    showRange(inst, inst.model.range);
  }, { signal });
}
/** Wire every chart's time axis (main.js boot). */
export function initHistory(){ forEachChart(attachHistory); }
/** Test hook: what the backfill knows of the view on chart `inst` (default: the active chart). */
export const historyState = (inst = activeChart()) => { const L = inst ? my(inst) : { cur: {}, noteShown: "", userMoved: false };
  return { ...L.cur, note: L.noteShown, moved: L.userMoved, ...historyStats }; };
