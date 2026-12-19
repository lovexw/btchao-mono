/* ---------------- feed status, stale banner and the poll scheduler (items 7 and 49) ----------------
   One 1-second heartbeat (item 7 replaced the three setIntervals main.js had with it):
   - polls the chart and the watchlist, each on its own exponential backoff after failures
     (15 s -> 30 s -> 60 s -> 120 s cap, reset on success);
   - repaints the source pill every second, so STALE counts up;
   - detects a wake from sleep (a heartbeat gap far longer than 1 s) and catches up.
   Item 49: the cadence follows each symbol's market session (js/market.js, from the answers the
   app gets anyway: chart meta, quotes, spark entries):
   - chart: regular 10 s intraday / 30 s daily, pre/post 60 s, closed: no polling at all and a
     timer for the next session open (plus a few seconds, so the first bar exists);
   - watchlist: one request per poll for the members that are due, at the fastest cadence any
     member needs (regular 30 s, pre/post 60 s); members whose market is closed are asked once per
     5 minutes, riding along with a poll that runs anyway when one does;
   - after a close both keep polling at 60 s for the feed's delay + 2 minutes (the last bars), then
     the chart every 5 minutes until 75 minutes after the close + delay (fix round 2: the official
     close of many exchanges comes that late; market.js FINAL_MS);
   - every timer is jittered by ±10% (re-drawn after each run) so the two streams drift apart.
   Item 7's staleness follows the cadence actually in force: an age is judged by the slowest
   cadence since the data was fetched (createPeriodLog), and a closed market whose data was fetched
   after the close reads CLOSED with that time: never STALE, no banner, because polling stopped
   (or slowed to the 5-min check for the official close). Fix round 2: the watchlist stream reads
   CLOSED too when every member's market is closed and its row is current as of that close, so
   the pill does not read LIVE while the chart stream does not count (a load out, an unknown
   symbol); a closed watchlist never turns a live chart's LIVE into CLOSED (staleness.js).
   At the open such data counts as current up to the open (markCurrent), so a market that opens
   while the page watches does not flash STALE or reload in full.
   Catch-up (tab visible again, wake, browser back online, Retry): if the chart's data is older
   than 3 polling periods (capped at 10 min) the whole view is reloaded quietly, keeping the
   visible range; otherwise it is an ordinary live refresh; a closed market's chart is reloaded
   only when its data is not current as of the close (the machine slept through it), and retried
   with a live refresh while its stream has failures (fix round 1: one success clears them, and the
   pill goes back to CLOSED). An exchange session is projected from the last day seen until an
   answer shows otherwise, so a weekday open the page slept or was hidden through is polled and
   corrected, never taken for a holiday unanswered (market.js). A view whose
   load failed because the feed did not answer is loaded again on the backoff schedule (item 7
   fix round 1); one that failed for another reason (unknown symbol) is not polled.
   Item 26: while the chart's crypto pair moves with Coinbase's trades (js/stream.js streamLive) the chart's Yahoo poll
   comes every 30 s at most (Yahoo's volume and its own bars; the price is the stream's), and any socket error puts
   this cadence back at the next heartbeat; the pill reads "LIVE · Coinbase stream" with the stream's line in its
   tooltip. Each heartbeat also lets the socket follow the chart (streamFollow: cheap when nothing changed). */
import { $ } from "./dom.js";
import { state, isIntraday, extOn } from "./state.js";
import { activeChart, forEachChart, charts, channelOf } from "./chart-instance.js";   // item 39: the chart stream is the active chart's
import { setTip } from "./tooltip.js";
import { announce } from "./announce.js";
import { feedHealth, onFeedChange, resetSource, fredHeld } from "./api.js";
import { parseFred } from "./userdata.js";               // item 25
import { lastObs } from "./fred-model.js";
import { feedView, looksLikeWake, recoveredElsewhere, chartAction, chartStreamActive,
         bannerText, feedAnnouncement, createAnnouncer, fmtAge } from "./staleness.js";
import { sessions, chartCadence, closedCurrent, chartDueAt, watchDueAt, watchDueSymbols,
         jitterFactor, createPeriodLog, createOpenCarry, pollFrom, pollPeriod, OPEN_DELAY_MS, CHART_MS } from "./market.js";
import { normPrefs } from "./prefs.js";
import { loadChart, refreshLive, chartView } from "./loader.js";
import { refreshWatchlist, watchPlanNow, watchPriceSource, watchHasSymbols, extraQuoteSymbols } from "./watchlist.js";
import { redrawDrawings } from "./drawings.js";
import { renderMarketState } from "./quote.js";
import { performanceCatchUp } from "./performance.js";
import { newsCatchUp } from "./news.js";                // item 21
import { marketsCatchUp } from "./markets.js";          // item 22
import { calendarCatchUp } from "./calendar.js";        // item 33
import { streamLive, streamView, streamFollow, onStreamChange } from "./stream.js";   // item 26
import { STREAM_POLL_MS } from "./stream-model.js";
import { clockOffset } from "./clock.js";               // final audit A3

const BEAT_MS = 1000;
/* item 22: the watchlist stream also carries the market strip's and the Markets tab's symbols (in
   the same quote call), so it runs with an empty list too while they are shown */
const watchActive = () => watchHasSymbols();
/* Item 47: the Settings dialog's polling choice (settings.polling, state.prefs): "auto" is item
   49's cadence, "fast" / "slow" scale it (market.js pollPeriod), "manual" polls nothing: a stream
   is asked again only when the user asks (the feed pill, Settings' Refresh now), the window is
   shown again or comes back online, or a failed request is retried on its backoff (until one
   success). The pill then reads MANUAL with the time of the data, never STALE for its age. */
const pollMode = () => normPrefs(state.prefs).polling;
/** Item 39: the active chart's model (the page's state before main.js made the page chart). */
const am = () => activeChart()?.model ?? state;

const sched = {
  chart: { busy: false, lastRun: 0, jitter: jitterFactor(), log: createPeriodLog() },
  watch: { busy: false, lastRun: 0, jitter: jitterFactor(), log: createPeriodLog() },
};
let lastBeat = null;

/** The chart symbol's session now and what it calls for: period (ms, null = closed and settled:
    no polling), while closed and settled {current, until} (current: its data was fetched after
    the close), and closedCurrent: the market is closed and the data current as of the close,
    whether or not it still polls for the official close (fix round 2: the pill reads CLOSED). */
function chartPlan(now){ return chartPlanFor(am(), now); }
/** Item 39 part 2: the same for the view of chart model `m` (a layout cell's). */
function chartPlanFor(m, now){
  const sym = m.symbol, session = sessions.session(sym, now), delayMs = sessions.delayMs(sym);
  const mode = pollMode(), manual = mode === "manual";
  // item 19: with extended hours shown the chart polls pre-market and after hours at 30 s (their bars move)
  const auto = chartCadence(session, { intraday: isIntraday(m), prepost: extOn(undefined, m), now, delayMs });
  const p0 = pollPeriod(auto, mode);                  // item 47: fast / slow / manual (null)
  // item 26: while the Coinbase stream delivers the pair's trades, Yahoo is asked every 30 s (its volume, its own
  // bars); any socket error ends `streamed`, and item 49's cadence is back at the next heartbeat
  const streamed = p0 != null && streamLive(sym);
  const period = streamed ? Math.max(p0, STREAM_POLL_MS) : p0;
  // item 25: a FRED series is current while it is held (six hours): then it is asked again, quietly
  const fred = parseFred(sym);
  const current = fred ? fredHeld(fred.id) : closedCurrent(feedHealth.dataAt("chart"), session, delayMs);
  // what a tick does for a closed, settled market (chartAction: nothing while current); manual
  // schedules nothing for it (no poll at the open) but a catch-up still acts on it the same way
  const actionClosed = auto == null ? { current, until: session.until } : null;
  const closed = manual ? null : actionClosed;
  return { session, period, closed, actionClosed, closedCurrent: current, manual, fred: !!fred, streamed };
}
/** Item 25: what the pill says of a FRED series on the chart (null: another symbol's bars). */
function datedFor(){
  const m = am(), f = m.meta && String(m.meta.symbol) === m.symbol ? m.meta.fred : null;
  const origin = f?.source?.startsWith("FRED ") ? f.source : "FRED series";
  return f ? { chart: { text: `FRED · ${lastObs(f)}`, line: `${origin}, latest observation ${lastObs(f)}, kept 6 hours`,
                        say: `The chart shows a FRED series up to ${lastObs(f)}.` } } : {};
}
/* The watchlist's members, their sessions and cadences now: watchlist.js watchPlanNow (market.js
   watchPlan; item 47: each cadence scaled by the polling choice; "manual" is handled by dueAt).
   It lives there since item 13's fix round 1, so the key-stats strip's carry check reads the
   same stream period this scheduler polls at. */

/** When the stream's next poll is due (ms epoch): from the latest of its last scheduled attempt,
    its last success and its last failed request of any kind (a user's load that failed counts as
    an attempt), the market cadence (jittered) or the backoff delay; a closed chart waits for the
    next open (market.js chartDueAt / watchDueAt). */
function dueAt(name, plan){
  const s = name === "chart" ? activeChartStream() : feedHealth.stream(name), sc = sched[name];
  const from = pollFrom(sc.lastRun, s);
  if(plan.manual && !s.failures) return Infinity;      // item 47: manual polling (a failure is still retried)
  if(name === "chart")
    return chartDueAt({ from, failures: s.failures, period: plan.period, jitter: sc.jitter, closed: plan.closed,
                        openedAt: plan.session.openedAt, openDelay: OPEN_DELAY_MS.chart });
  return watchDueAt({ from, failures: s.failures, period: plan.period, jitter: sc.jitter, opensAt: plan.opensAt,
                      latestOpen: plan.latestOpen, openDelay: OPEN_DELAY_MS.watch });
}
/** Item 39 part 2: the chart stream as the active chart's schedule sees it: its failures (the backoff) are every
    chart's, but the times it counts from are the active chart's own requests (another cell's poll, whose answer the
    pill also takes, must not push the active chart's next poll back). One chart: the stream itself, as before. */
function activeChartStream(){
  const s = feedHealth.stream("chart"), act = activeChart();
  if(!act || charts().length < 2) return s;
  const a = feedHealth.channel(channelOf(act, "chart")), b = feedHealth.channel(channelOf(act, "live"));
  return { ...s, lastOkAt: Math.max(a.lastOkAt || 0, b.lastOkAt || 0) || null, lastFailAt: Math.max(a.lastFailAt || 0, b.lastFailAt || 0) || null };
}
/** The polling period item 7's age thresholds use: the slowest cadence in force since the
    stream's data was fetched (Infinity while closed, which caps the threshold at 10 min). */
const thresholdPeriod = name => sched[name].log.maxSince(feedHealth.dataAt(name));

/** Chart tick (staleness.js chartAction): retry a load the feed failed, a quiet full reload when
    the data is too old for a live refresh to fill (or a closed market's data is not current as of
    the close), else the live refresh. */
async function chartTick(){
  if(document.hidden) return;
  const plan = chartPlan(Date.now()), inst = activeChart();
  if(!inst) return;
  // item 39 part 2: every chart showing the active chart's view takes the same tick (one request: identical requests
  // in flight are shared, requests.js createDeduper)
  const group = groupOf(inst);
  await Promise.all(group.map(c => tickChart(c, plan)));
}
/** One chart's tick of the plan of its view (staleness.js chartAction: a retry, a quiet reload or the live refresh). */
function tickChart(inst, plan){
  // (fix round 1: whether THIS chart's load failed for want of the feed is its own channel's word, not the page chart's)
  switch(chartAction(chartView(inst), feedHealth, Date.now(), thresholdPeriod("chart"), plan.actionClosed, channelOf(inst, "chart"))){
    case "reload": return loadChart(false, { retry: true, chart: inst });
    case "quiet":  return loadChart(false, { quiet: true, chart: inst });
    case "live":   return refreshLive(inst);
  }
}

/* ---------------- item 39 part 2: the layout's other cells ----------------
   Polling costs one request per distinct view (symbol, interval, hours), never one per cell: the charts are grouped by
   view; the active chart's group is the chart stream above (its cadence, backoff and pill); every other group has a
   schedule of its own here (its symbol's session and cadence, the chart stream's failures and backoff), and each
   chart of a group takes the same tick, whose requests are one (shared in flight). */
const viewKeyOf = m => `${String(m.symbol ?? "").toUpperCase()}|${m.interval}|${extOn(undefined, m) ? 1 : 0}`;
/** The charts showing chart `inst`'s view (it first). */
function groupOf(inst){
  const k = viewKeyOf(inst.model);
  return [inst, ...charts().filter(c => c !== inst && viewKeyOf(c.model) === k)];
}
const groups = new Map();       // view key -> {busy, lastRun, jitter}
/** The other groups: view key -> its charts. */
function otherGroups(){
  const act = activeChart(), ak = act ? viewKeyOf(act.model) : null, out = new Map();
  for(const c of charts()){
    const k = viewKeyOf(c.model);
    if(k === ak) continue;
    if(!out.has(k)) out.set(k, []);
    out.get(k).push(c);
  }
  return out;
}
function groupDueAt(rec, plan){
  const s = feedHealth.stream("chart");
  if(plan.manual && !s.failures) return Infinity;
  // from its own last run (the others' answers do not move it), on the charts' backoff while they fail
  return chartDueAt({ from: Math.max(rec.lastRun || 0, s.failures ? s.lastFailAt || 0 : 0), failures: s.failures, period: plan.period, jitter: rec.jitter,
                      closed: plan.closed, openedAt: plan.session.openedAt, openDelay: OPEN_DELAY_MS.chart });
}
async function runGroup(key, list, rec, plan){
  rec.busy = true;
  try{ await Promise.all(list.map(c => tickChart(c, plan))); }
  catch(e){ /* recorded in feedHealth */ }
  finally{ rec.busy = false; rec.lastRun = Date.now(); rec.jitter = jitterFactor(); }
}
/** Each other group whose cadence is due (`all`: every one, a catch-up). */
function cellsBeat(now, all = false){
  const live = otherGroups();
  for(const k of [...groups.keys()]) if(!live.has(k)) groups.delete(k);
  for(const [k, list] of live){
    let rec = groups.get(k);
    if(!rec){ rec = { busy: false, lastRun: now, jitter: jitterFactor() }; groups.set(k, rec); if(!all) continue; }   // a view just shown: its load was the tick
    if(rec.busy) continue;
    const plan = chartPlanFor(list[0].model, now);
    if(all || now >= groupDueAt(rec, plan)) runGroup(k, list, rec, plan);
  }
}
/** Test / checker hook: the other groups and when each is due. */
export function cellsScheduleInfo(now = Date.now()){
  const out = [];
  for(const [k, list] of otherGroups()){
    const rec = groups.get(k), plan = chartPlanFor(list[0].model, now);
    out.push({ key: k, charts: list.map(c => c.id), period: plan.period, dueIn: rec ? groupDueAt(rec, plan) - now : null, busy: !!rec?.busy });
  }
  return out;
}
/** Watchlist tick: one request for the members whose cadence is due (none due: no request). */
async function watchTick(){
  const now = Date.now(), plan = watchPlanNow(now);
  const due = watchDueSymbols(plan.members, now, plan.period);
  // item 13: one quote call for these (plus the chart symbol when due); the sparklines that are due ride along
  if(due.length) return refreshWatchlist({ symbols: due, streamPeriod: plan.period });
}
async function run(name){
  const s = sched[name];
  if(s.busy) return;
  s.busy = true;
  try{ await (name === "chart" ? chartTick() : watchTick()); }
  catch(e){ /* recorded in feedHealth */ }
  finally{ s.busy = false; s.lastRun = Date.now(); s.jitter = jitterFactor(); render(); }
}

/** Run both streams now (tab visible, wake, online, Retry). The watchlist asks for the members
    that are due (after a long absence: all of them). */
export function catchUp(){
  if(document.hidden) return;
  run("chart");
  run("watch");
  if(charts().length > 1) cellsBeat(Date.now(), true);   // item 39 part 2: the layout's other views too
  performanceCatchUp();                // item 14 fix round 2: the Performance tab's benchmark price (Manual polling)
  newsCatchUp();                       // item 21: the News tab's headlines when older than the refresh age (Manual too)
  marketsCatchUp();                    // item 22: the Markets tab's list when older than its refresh age (Manual too)
  calendarCatchUp();                   // item 33: the day may have changed; the held symbols' answers when old
}
/** Banner Retry: try both streams immediately. The failure counts are kept (the banner clears
    on the next success, not on the click); a success resets them and the backoff. */
export function retryNow(){
  resetSource();
  catchUp();
}
/** Item 47: refresh on request (the feed pill, Settings' "Refresh now"): both streams run now,
    as a catch-up does (a chart already current as of a close asks for nothing; the watchlist
    asks for the members whose cadence has run out). The way to update while polling is manual. */
export function refreshNow(){
  resetSource();
  catchUp();
}
/** Item 47: the polling choice changed (Settings, or another tab): the pill and its tooltip
    follow now; leaving "manual" catches up at once (the next due times come from the new cadence). */
let modeShown = null;
export function pollingChanged(){
  const m = pollMode(), was = modeShown;
  modeShown = m;
  render();
  if(was === "manual" && m !== "manual") catchUp();
}

/* The close -> open hand-over (item 49, market.js createOpenCarry): while the chart's market is
   closed and settled, remember whether its data was current as of the close; when the same view's
   market opens, that data was current up to the open (nothing traded in between), so its age
   counts from the open. Also logs each stream's cadence for the age thresholds. */
const carry = createOpenCarry();
// item 18: the range is the window in view (a range button changes no data): not part of the data's identity
const viewId = () => { const m = am(); return `${m.symbol}|${m.interval}|${extOn(undefined, m)}`; };
function observe(now, cp, wp){
  sched.chart.log.note(now, cp.period);
  sched.watch.log.note(now, wp.manual ? null : wp.period);
  const at = carry.step(viewId(), cp.closed, cp.session.openedAt, now);
  if(at != null) feedHealth.markCurrent("chart", at);
}

function beat(){
  const now = Date.now();
  const woke = looksLikeWake(lastBeat, now, BEAT_MS);
  lastBeat = now;
  const cp = chartPlan(now), wp = watchPlanNow(now);
  observe(now, cp, wp);
  render(now, cp, wp);
  renderMarketState(now);              // the header's session label moves at an open/close without a tick
  streamFollow();                      // item 26: the Coinbase socket follows the chart (cheap when nothing changed)
  if(document.hidden) return;
  if(woke){ catchUp(); return; }
  if(now >= dueAt("chart", cp)) run("chart");
  if(watchActive() && now >= dueAt("watch", wp)) run("watch");
  if(charts().length > 1) cellsBeat(now);   // item 39 part 2: the layout's other views
}

const NOTE_FMT = { weekday: "short", hour: "numeric", minute: "2-digit" };
const every = ms => `polled every ${fmtAge(ms)}`;
const SESSION_WORDS = { regular: "in session", pre: "pre-market", post: "after hours", unknown: "session unknown" };
/** Tooltip notes: the chart's session and cadence, the watchlist's members in session. */
function notesFor(cp, wp){
  if(cp.manual){                         // item 47
    const st = cp.fred ? "FRED series" : SESSION_WORDS[cp.session.state] || (cp.session.state === "closed" ? "market closed" : cp.session.state);
    return { chart: `${st} · not polled (manual)`, watch: `${wp.open} of ${wp.total} in session · not polled (manual)${priceNote()}` };
  }
  let chart;
  if(cp.fred) chart = "not polled";      // item 25
  // (final audit A3: the session book hands its times out on this PC's clock; the open is said by the data source's)
  else if(cp.closed) chart = cp.session.until != null ? `opens ${new Date(cp.session.until + clockOffset()).toLocaleString("en-US", NOTE_FMT)}` : "next open unknown";
  else if(cp.session.state === "closed"){
    // fix round 2: the 5-min window for the official close; a CLOSED line already says "market closed"
    const what = cp.period > CHART_MS.extended ? "checking for the official close" : "final bars";
    chart = `${cp.closedCurrent ? "" : "market closed, "}${what} · ${every(cp.period)}`;
  }
  else if(cp.streamed) chart = `streamed from Coinbase · Yahoo Finance ${every(cp.period)}`;   // item 26
  else chart = `${SESSION_WORDS[cp.session.state] || cp.session.state} · ${every(cp.period)}`;
  const watch = (!wp.open ? `no market in session · ${every(wp.period)}`
    : `${wp.open} of ${wp.total} in session · ${every(wp.period)}${wp.open < wp.total ? ", closed markets every 5m" : ""}`)
    + extrasNote() + priceNote();
  return { chart, watch };
}
/** Item 22: how many of those symbols the market strip and the Markets tab added to the call. */
const extrasNote = () => { const n = extraQuoteSymbols().length; return n ? ` · ${n} market strip / Markets tab symbol${n === 1 ? "" : "s"} in the same call` : ""; };
/** Item 13: where the watchlist's prices come from, when it is not the quote feed. */
const priceNote = () => watchPriceSource() === "spark" ? " · quotes unavailable (no Yahoo crumb): prices are the last 5-minute sparkline closes" : "";

let bannerShown = false;
let bannerStream = null;       // the stream the banner names; kept while it still qualifies (item 7 fix round 2)
const announcer = createAnnouncer(2000);   // a state is spoken once it has held for 2 s (item 7 fix round 2)
/** Paint the source pill, its tooltip and the stale banner from feedHealth. The pill and banner
    text tick every second, so neither is a live region; #feedAnnounce (visually hidden,
    role=status) is written only when feedAnnouncement() changes, i.e. on a state change, and
    only once the new state has held for 2 s (the 1 s heartbeat re-renders until it has). */
export function render(now = Date.now(), cp = chartPlan(now), wp = watchPlanNow(now)){
  const nextIn = name => Math.max(0, dueAt(name, name === "chart" ? cp : wp) - now);
  const act = activeChart(), view = chartView(act);
  const v = feedView(feedHealth, {
    now, online: navigator.onLine !== false,
    periods: { chart: thresholdPeriod("chart"), watch: thresholdPeriod("watch") },
    active: { chart: chartStreamActive(view, feedHealth, channelOf(act, "chart")), watch: watchActive() },
    nextIn: { chart: nextIn("chart"), watch: nextIn("watch") },
    bannerStream, chartLoading: view.busy,
    closed: { chart: cp.closedCurrent, watch: watchActive() && wp.closedCurrent },
    notes: notesFor(cp, wp),
    cached: { chart: view.cached },      // item 50: a cached paint whose revalidation is out
    copy: { chart: !!view.copy },        // item 27: a cached copy the server has not answered for (OFFLINE while it does not)
    manual: cp.manual,                   // item 47: polling off: MANUAL, never STALE for its age
    dated: cp.fred ? datedFor() : {},    // item 25: a FRED series: its date, not CLOSED
    stream: streamView(now),             // item 26: "LIVE · Coinbase stream", and the stream's line in the tooltip
    clock: clockOffset(),                // final audit A3: the times shown on the data source's clock
  });
  bannerStream = v.banner ? v.banner.stream : null;
  const pill = $("#srcPill");
  if(!pill) return;                      // no page to paint (a test's page already gone)
  pill.classList.toggle("ok", v.cls === "ok");
  pill.classList.toggle("warn", v.cls === "warn");
  pill.classList.toggle("bad", v.cls === "bad");
  pill.classList.toggle("closed", v.cls === "closed");
  pill.classList.toggle("cached", v.cls === "cached");
  pill.classList.toggle("manual", v.cls === "manual");
  pill.dataset.state = v.kind;
  setText($("#srcTxt"), v.text);
  // item 47: the pill is a button: a click refreshes now (the way to update while polling is manual)
  setTip(pill, v.title + "\nClick to refresh now");    // item 46: the custom tooltip (also on keyboard focus)

  const b = $("#feedBanner");
  const show = !!v.banner;
  if(show) setText($("#feedBannerTxt"), bannerText(v, now, nextIn(v.banner.stream), clockOffset()));
  const say = announcer.step(feedAnnouncement(v), now);
  // reaching LIVE (or a closed market's CLOSED) from nothing (page load) is not news; every later change is
  // item 46: the app's one live region (js/announce.js), which the chart loads and errors use too
  if(say && !((v.kind === "live" || v.kind === "closed" || v.kind === "manual") && !say.prev)) announce(say.text);
  if(show !== bannerShown){
    bannerShown = show;
    b.hidden = !show;
    // the banner takes height from the chart column: let autoSize settle, then redraw the overlay
    requestAnimationFrame(() => requestAnimationFrame(() => forEachChart(inst => redrawDrawings(inst))));
  }
}
const setText = (el, t) => { if(el.textContent !== t) el.textContent = t; };

/** Start the scheduler and the listeners. Call once from main.js after the first loads started.
    Returns stop() (tests: no feed listener or beat outlives the case; the page's own listeners go
    with the page). */
export function startFeed(){
  const now = Date.now();
  sched.chart.lastRun = now; sched.watch.lastRun = now;    // boot just started both loads
  const offStream = onStreamChange(() => render(), "feed");   // item 26: the pill follows the socket at once
  const offFeed = onFeedChange(() => {
    render();
    // one stream got through while another is backing off: the server is back, retry it now
    if(!document.hidden) for(const name of recoveredElsewhere(feedHealth)) run(name);
  });
  document.addEventListener("visibilitychange", () => { if(!document.hidden){ lastBeat = Date.now(); render(); catchUp(); } });
  window.addEventListener("online", () => { render(); catchUp(); });
  window.addEventListener("offline", () => render());
  $("#feedRetry").addEventListener("click", retryNow);
  $("#srcPill").addEventListener("click", refreshNow);      // item 47: a click refreshes now
  modeShown = pollMode();
  lastBeat = now;
  const beatTimer = setInterval(beat, BEAT_MS);
  render();
  return () => { offFeed(); offStream(); clearInterval(beatTimer); };
}
/** Test hook (item 7 Accept: "simulate a 7-day-old lastOkAt"): pretend the chart's last
    success was `ms` ago, then catch up as a wake or visibility change would. */
export function simulateStale(ms, stream = "chart"){
  feedHealth.setLastOk(stream, Date.now() - ms);
  render();
  catchUp();
}
/** Item 49 test hook: what the scheduler sees now (sessions, cadences, due times). */
export function scheduleInfo(now = Date.now()){
  const cp = chartPlan(now), wp = watchPlanNow(now);
  return {
    mode: pollMode(),                                   // item 47
    chart: { session: cp.session, period: cp.period, closed: cp.closed, closedCurrent: cp.closedCurrent, streamed: cp.streamed,
             dueIn: dueAt("chart", cp) - now, thresholdPeriod: thresholdPeriod("chart") },
    watch: { period: wp.period, open: wp.open, total: wp.total, opensAt: wp.opensAt, closedCurrent: wp.closedCurrent,
             dueIn: dueAt("watch", wp) - now,
             due: watchDueSymbols(wp.members, now, wp.period),
             members: wp.members.map(m => ({ sym: m.sym, state: m.session.state, period: m.period, fetchedAt: m.fetchedAt })) },
  };
}
