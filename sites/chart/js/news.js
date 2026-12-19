/* ---------------- the News tab and the chart's N markers (item 21) ----------------
   One sidebar tab (sidebar.js registerSidebarTab, order 40, after Financials) built from
   js/news-model.js:
   - headlines for the chart symbol (the "Symbol" view) or, with "Watchlist", the headlines of the
     first 15 watchlist symbols merged and de-duplicated by uuid, newest first (the view is the
     pref `newsScope`, saved); each with its title (a link that opens the article in a new tab,
     rel="noopener noreferrer"), publisher, how long ago (the full time in the display zone on
     hover) and the related tickers as chips that load that symbol's chart;
   - headlines only: no article is fetched or shown;
   - no picture is loaded unless Settings > Data > News thumbnails (pref `newsThumbs`) is on: then
     Yahoo's own 140 px copy from https://s.yimg.com, the one image host the app's CSP allows
     (server/guards.py APP_CSP); off, no <img> exists at all;
   - an empty list, a ratio and an empty watchlist through item 45's shared empty state.
   Data: /api/news (item 8; the server caches each answer 5 minutes), NEWS_COUNT headlines per
   symbol (final audit NEWS: 50; the server falls back to 20 when Yahoo runs out of time on 50),
   one request per symbol (a coin by its name: news-model.js newsQuery). The Symbol view
   asks on the request channel "news" once the chart symbol has stayed SETTLE_MS (a walk down the
   watchlist asks for the row it stops on; a new symbol's request aborts the previous one's);
   the Watchlist view asks the symbols that are due NEWS_LANES at a time (channels "newsw1".."3").
   Answers are kept per symbol for the session, so going back to a symbol, or between the two
   views, asks nothing while they are fresh. Refresh: every NEWS_MAX_AGE (5 min; Slow 15, Manual
   none: then on opening the tab, switching, a catch-up or Refresh now) and ONLY while the tab is
   seen (shown, and the page visible): one timer of the tab's own, armed to the next due time or
   the next minute (the relative times), dropped when the tab is hidden or the page is; no
   interval. A failure (5xx, 408, 429, no answer, and a copy the server served stale because Yahoo
   did not answer) is asked again after RETRY_MS, never sooner; so is a first empty answer while
   no headlines are held (fix round 2: Yahoo sometimes answers none at once for a symbol that has
   some); a refusal (another 4xx) or a second empty answer is "no data" until the next refresh.
   Headlines held stay on screen whatever a refetch
   answers. An answer's time is its copy's (the server cache's X-CD-Age taken off), so "Updated"
   and the next refresh count from when Yahoo answered.
   N markers (the Indicators menu's "News", off by default): the chart symbol's headlines handed to
   the chart (chart.js setChartNews; events.js kind "news", over the bar, never thinned) from the
   same cache; with the tab not showing that symbol they are asked on the channel "newsmark" when a
   load or a live tick finds them older than the refresh age (no timer: a closed market's chart is
   not refreshed). Every network string is written with textContent; this module never sets HTML.
   Hot path: every text, attribute and tooltip is written only when it changed, rows and chips are
   built only when their count changes, so an unchanged repaint writes nothing. */
import { state } from "./state.js";
import { fetchNews, isAbortError } from "./api.js";
import { isFeedFailure } from "./staleness.js";
import { registerSidebarTab } from "./sidebar.js";
import { setPref } from "./toolbar.js";
import { registerSetting } from "./settings.js";
import { setTip } from "./tooltip.js";
import { heldQuote } from "./quote-store.js";
import { instrumentKind } from "./keystats-model.js";
import { normPrefs, PREF_DEFAULTS } from "./prefs.js";
import { normTz, zoneFor } from "./timezone.js";
import { mountEmptyState, clearEmptyState } from "./empty-state.js";
import { setSymbol } from "./loader.js";
import { activeChart, charts, forEachChart } from "./chart-instance.js";   // item 39: the markers are each chart's
import { showChartView } from "./layout.js";
import { isQuoteless } from "./userdata.js";
import { NEWS_COUNT, NEWS_MAX_AGE, RETRY_MS, SETTLE_MS, NEWS_LANES, TICK_MS,
         newsQuery, newsSymbols, newsPeriod, parseNews, newsModel, newsMarkItems, copyTime, takeNews } from "./news-model.js";

const K = s => String(s ?? "").trim().toUpperCase();
/** Item 39: the active chart's model (the chart symbol the News tab follows; the page's state before there is one). */
const am = () => activeChart()?.model ?? state;
/** The meta of a chart showing `sym` (any chart on the page), or null. */
const metaOf = sym => charts().map(c => c.model.meta).find(x => x && K(x.symbol) === sym)
                   ?? (state.meta && K(state.meta.symbol) === sym ? state.meta : null);
const pageHidden = () => typeof document !== "undefined" && !!document.hidden;
const pref = k => normPrefs(state.prefs)[k];
const scope = () => pref("newsScope");
const period = () => newsPeriod(pref("polling"));
/** Measurement hook (tests, the checker): requests, paints, row / chip rebuilds, timer wakes, marker hand-overs. */
export const newsStats = { asks: 0, renders: 0, rebuilds: 0, wakes: 0, marks: 0 };

/* ---------------- data ---------------- */
// SYM -> {items (news-model.js parseNews) | null, at (ms: the last answer), status "ok" | "nodata" |
// "recheck" | "failed" | null (the last answer's), inflight, tried (ms), q (what was asked)}
const entries = new Map();
const ENTRIES_MAX = 80;
let started = false, shown = false, tab = null;

/** What to ask for `sym`: a coin by its name (from its quote or chart meta, else the built-in one). */
function queryFor(sym){
  const meta = metaOf(sym);
  const q = heldQuote(sym)?.q || null;
  const name = q?.shortName || q?.longName || meta?.shortName || meta?.longName || "";
  return newsQuery(sym, instrumentKind(meta, q, sym), name);
}
/** Is `e` (an entry, or undefined) worth asking again at `now`? `maxAge` null: only a failure, a
    first empty answer or a symbol never answered (Manual polling's timer). Never sooner than
    RETRY_MS after a try. */
const retryNext = e => e.status === "failed" || e.status === "recheck";
function isDue(e, maxAge, now){
  if(!e) return true;
  if(e.inflight || now - e.tried < RETRY_MS) return false;
  // fix round 2: a first empty answer with no headlines held ("recheck", news-model.js takeNews)
  // is asked again after RETRY_MS like a failure, not after the refresh age (5 minutes of
  // "No news for SPY" when Yahoo's search had sent an empty list at once for it)
  if(retryNext(e)) return true;
  if(maxAge == null) return !e.items && e.status == null;
  return now - Math.max(e.at || 0, e.status === "nodata" ? e.tried : 0) >= maxAge;
}
function trim(keep){
  if(entries.size <= ENTRIES_MAX) return;
  const old = [...entries.entries()].filter(([k, e]) => !e.inflight && !keep.includes(k)).sort((a, b) => a[1].tried - b[1].tried);
  for(const [k] of old.slice(0, entries.size - ENTRIES_MAX)) entries.delete(k);
}
function ask(sym, channel, now = Date.now()){
  const e = entries.get(sym) || { items: null, at: 0, status: null, inflight: false, tried: -Infinity, q: null };
  entries.set(sym, e);
  const qy = queryFor(sym);
  if(!qy){ e.status = "nodata"; e.tried = now; return Promise.resolve(); }
  e.inflight = true; e.tried = now; e.q = qy.q;
  newsStats.asks++;
  trim(wantedSyms());
  return fetchNews(qy.q, NEWS_COUNT, { channel }).then(a => {
    // fix round 1: the copy's own time (a server cache hit is up to 5 minutes old, so "Updated"
    // and the next refresh count from when Yahoo answered, not from now), and a copy the server
    // served stale (Yahoo did not answer) is a failure, asked again after RETRY_MS with the
    // note; an empty or older answer never replaces the headlines shown (news-model.js takeNews)
    takeNews(e, parseNews(a?.data, { sym, filter: qy.filter }), copyTime(a, Date.now()), a?.cache === "stale");
  }).catch(err => {
    if(isAbortError(err)){ e.tried = -Infinity; return; }  // superseded (another symbol): not a try
    // a refusal (404, another 4xx) is "no data" until the next refresh; Yahoo throttling or timing
    // out (429, 408), a 5xx and no answer are failures, asked again after RETRY_MS (staleness.js)
    e.status = isFeedFailure(err) ? "failed" : "nodata";
  }).finally(() => {
    e.inflight = false;
    if(sym === K(am().symbol) || charts().some(c => K(c.model.symbol) === sym)) syncChartNews();
    scheduleRender("auto");
  });
}

/* ---------------- the chart symbol, once it has settled ---------------- */
let settleSym = null, settledSym = null, settleTimer = null;
/** The chart symbol when it has stayed SETTLE_MS, else null (the wait is started). */
function settledSymbol(){
  const sym = K(am().symbol);
  if(sym === settledSym){
    // fix round 1: back on the settled symbol within SETTLE_MS of leaving it (A, B, A): the wait
    // for the one passed through is dropped. Left running, its timer fired with A on the chart and
    // kept `settleSym` at B, so going to B later started no wait and B never settled (no request,
    // "Loading headlines…" for good, and a past due time that woke the tab every second)
    if(settleSym !== sym){
      if(settleTimer) clearTimeout(settleTimer);
      settleTimer = null; settleSym = sym;
    }
    return sym;
  }
  if(sym !== settleSym || !settleTimer){                  // no wait of this symbol running: start one
    settleSym = sym;
    if(settleTimer) clearTimeout(settleTimer);
    settleTimer = setTimeout(() => {
      settleTimer = null;
      if(K(am().symbol) !== settleSym){ settleSym = null; return; }   // moved on: the next call starts a new wait
      settledSym = settleSym;
      syncChartNews();
      if(shown) renderNews("user");
    }, SETTLE_MS);
  }
  return null;
}
/** The symbols the tab shows now. */
const wantedSyms = () => newsSymbols(scope(), am().symbol, state.watch);

/* ---------------- asking ---------------- */
const lanes = new Array(NEWS_LANES).fill(false);
/** Watchlist view: keep up to NEWS_LANES requests out for the symbols that are due, in list order. */
function pump(maxAge, now = Date.now()){
  if(!started || !shown || pageHidden() || scope() !== "watchlist") return;
  const syms = wantedSyms();
  for(let lane = 0; lane < NEWS_LANES; lane++){
    if(lanes[lane]) continue;
    const next = syms.find(s => isDue(entries.get(s), maxAge, now));
    if(!next) break;
    lanes[lane] = true;
    ask(next, "newsw" + (lane + 1), now).finally(() => { lanes[lane] = false; pump(maxAge); });
  }
}
/** Ask what the tab shows and is due. how "user" (the tab opened, a switch, a catch-up): headlines
    older than the refresh age (5 min in Manual too); "auto" (the timer, an answer, a tick): by
    the polling choice (Manual: only failures). */
function ensure(how, now){
  if(pageHidden()) return;
  const p = period(), maxAge = how === "user" ? (p ?? NEWS_MAX_AGE) : p;
  if(scope() === "watchlist"){ pump(maxAge, now); return; }
  const sym = settledSymbol();
  if(!sym || isQuoteless(sym)) return;
  if(isDue(entries.get(sym), maxAge, now)) ask(sym, "news", now);
}

/* ---------------- the chart's N markers ---------------- */
/* Item 39: what this module keeps for one chart: the symbol and the headlines last handed to it. */
const LAYER = Symbol("news");
const my = inst => inst.layer(LAYER, () => ({ sentSym: null, sentItems: undefined }));
/** Hand chart `inst` its symbol's headlines while its News markers are on (when they differ from what it has). */
function sendMarks(inst){
  const m = inst.model;
  if(!m.ind.news) return;
  const cs = K(m.symbol), L = my(inst);
  const e = entries.get(cs), items = e && e.items && e.items.length ? e.items : null;
  if(cs !== L.sentSym || items !== L.sentItems){
    L.sentSym = cs; L.sentItems = items;
    newsStats.marks++;
    inst.view.setNews(cs, items ? newsMarkItems(items) : null);
  }
}
/** Hand every chart its symbol's headlines while its News markers are on; ask for the active chart's when a
    load or a live tick finds them older than the refresh age (the tab asks itself while it shows
    that symbol). */
export function syncChartNews(now = Date.now()){
  if(!started) return;
  forEachChart(sendMarks);
  // item 39 part 2: a layout cell (not the active chart) with its News markers on asks for its loaded symbol's headlines
  // with the same rules (older than the refresh age), on a channel of that symbol's
  if(!pageHidden()) for(const c of charts()){
    const cm = c.model;
    if(c === activeChart() || !cm.ind?.news || cm.loadedSeq !== cm.loadSeq || !cm.candles?.length) continue;
    const s = K(cm.symbol), ce = entries.get(s);
    if(s && !isQuoteless(s) && !(shown && scope() === "symbol" && s === K(am().symbol)) && !ce?.inflight && isDue(ce, period() ?? NEWS_MAX_AGE, now))
      ask(s, "newsmark:" + s, now);
  }
  const m = am();
  if(!m.ind.news) return;
  const cs = K(m.symbol), e = entries.get(cs);
  if(isQuoteless(cs) || pageHidden()) return;
  const sym = settledSymbol();
  if(!sym) return;
  if(shown && scope() === "symbol") return;
  if(isDue(e, period() ?? NEWS_MAX_AGE, now)) ask(sym, "newsmark", now);
}
/** The Indicators menu's News toggle changed (toolbar.js). */
export function newsMarkersChanged(){ syncChartNews(); }

/* ---------------- what is shown ---------------- */
function source(now){
  const sc = scope(), sym = K(am().symbol);
  const meta = metaOf(sym);
  const q = heldQuote(sym)?.q || null;
  return { scope: sc, sym, name: q?.longName || meta?.longName || q?.shortName || meta?.shortName || "",
           syms: wantedSyms(), entries, watch: state.watch, zone: zoneFor(normTz(state.timezone), meta), now,
           thumbs: !!pref("newsThumbs"), settling: sc === "symbol" && settledSym !== sym };
}
let renderTimer = null, renderHow = null;
function scheduleRender(how = "auto"){
  if(!started || !shown) return;
  renderHow = renderHow === "user" || how === "user" ? "user" : "auto";
  if(renderTimer) return;
  renderTimer = setTimeout(() => { renderTimer = null; const h = renderHow; renderHow = null; renderNews(h); }, 0);
}
/** Paint the tab now (while it is shown) and ask what is due. */
export function renderNews(how = "auto"){
  if(!started || !shown || !dom) return;
  const now = Date.now();
  ensure(how, now);
  paint(newsModel(source(now)));
  armWake(now);
}
/* The tab's one timer, while it is seen: the next refresh or failure retry of what it shows, or
   the next minute (the relative times), whichever is first. */
let wakeTimer = null, wakeAt = Infinity;
function clearWake(){ if(wakeTimer){ clearTimeout(wakeTimer); wakeTimer = null; } wakeAt = Infinity; }
function armWake(now = Date.now()){
  let due = Infinity;
  if(shown && !pageHidden()){
    due = now + TICK_MS;
    const p = period();
    // fix round 1: while the chart symbol settles nothing of it is asked (the settle's own timer
    // repaints and asks), so its due time is left out: a past one would wake the tab every second
    const settling = scope() === "symbol" && settledSym !== K(am().symbol);
    for(const s of settling ? [] : wantedSyms()){
      const e = entries.get(s);
      if(!e || e.inflight) continue;
      const floor = e.tried + RETRY_MS;
      if(retryNext(e)) due = Math.min(due, floor);
      else if(p != null) due = Math.min(due, Math.max(floor, Math.max(e.at || 0, e.status === "nodata" ? e.tried : 0) + p));
    }
  }
  if(due === wakeAt && wakeTimer) return;
  clearWake();
  if(!Number.isFinite(due)) return;
  wakeAt = due;
  wakeTimer = setTimeout(() => { wakeTimer = null; wakeAt = Infinity; newsStats.wakes++; renderNews("auto"); }, Math.max(1000, due - now));
}
/** The loader's repaints (a symbol change, a load, a cached paint, a live tick): the settle starts,
    the markers follow, the tab repaints while it is shown. */
export function newsTick(){
  if(!started) return;
  settledSymbol();
  syncChartNews();
  if(shown) scheduleRender("auto");
}
/** feed.js catchUp (the page seen again, a wake, back online, Retry, Refresh now): what the tab
    shows is asked again when it is older than the refresh age (in Manual polling too). */
export function newsCatchUp(){
  if(!started) return;
  if(shown) scheduleRender("user");
}
/** Item 47's settings keys changed (here, in Settings, or in another tab: toolbar.js applyPrefs). */
export function newsPrefsChanged(changed){
  if(!started || !changed) return;
  if(changed.includes("newsScope")) syncControls();
  if(changed.includes("newsScope")) scheduleRender("user");
  else if(changed.includes("newsThumbs") || changed.includes("polling")) scheduleRender("auto");
}

/* ---------------- the DOM ---------------- */
let dom = null, emptySig = null;
const setText = (el, t) => { if(el && el.textContent !== t) el.textContent = t; };
const setAttr = (el, k, v) => { if(el && el.getAttribute(k) !== v) el.setAttribute(k, v); };
const setHidden = (el, h) => { if(el && el.hidden !== !!h) el.hidden = !!h; };
const el =(tag, cls, text) => { const e = document.createElement(tag); if(cls) e.className = cls; if(text != null) e.textContent = text; return e; };
/** `host` keeps exactly `n` children made by `make()` (built only when the count changes). */
function keepChildren(host, n, make){
  if(host.children.length === n) return false;
  while(host.children.length > n) host.lastElementChild.remove();
  while(host.children.length < n) host.append(make());
  newsStats.rebuilds++;
  return true;
}
const SCOPES = [{ id: "symbol", label: "Symbol", tip: "Headlines for the chart's symbol" },
                { id: "watchlist", label: "Watchlist", tip: "The headlines of the first 15 watchlist symbols, merged, newest first" }];
function mount(panel){
  panel.classList.add("dt-tab", "nw-tab");
  const head = el("div", "dt-head"); head.append(el("span", "t", "News"));
  const wins = el("div", "pf-win nw-scope"); wins.setAttribute("role", "group"); wins.setAttribute("aria-label", "Headlines for");
  const scopeBtns = new Map();
  for(const s of SCOPES){
    const b = el("button", "pf-wbtn", s.label); b.type = "button"; b.dataset.s = s.id;
    b.setAttribute("aria-pressed", "false");
    setTip(b, s.tip);
    b.addEventListener("click", () => setPref("newsScope", s.id));
    wins.append(b); scopeBtns.set(s.id, b);
  }
  head.append(wins);
  const scroll = el("div", "dt-scroll nw-scroll");
  scroll.setAttribute("role", "region"); scroll.setAttribute("aria-label", "Headlines"); scroll.tabIndex = 0;
  const title = el("div", "dt-title"), name = el("span", "dt-name"), sub = el("span", "dt-sub");
  title.append(name, sub);
  const note = el("p", "dt-note"); note.hidden = true;
  const loading = el("p", "fn-small nw-loading"); loading.hidden = true;
  const list = el("ul", "nw-list"); list.setAttribute("aria-label", "Headlines");
  const emptyHost = el("div", "nw-empty");
  scroll.append(title, note, loading, list, emptyHost);
  panel.append(head, scroll);
  dom = { panel, scopeBtns, name, sub, note, loading, list, emptyHost };
  syncControls();
}
function syncControls(){
  if(!dom) return;
  const sc = scope();
  for(const [id, b] of dom.scopeBtns) setAttr(b, "aria-pressed", id === sc ? "true" : "false");
}
function makeChip(){
  const b = el("button", "nw-chip num"); b.type = "button";
  b.addEventListener("click", () => {
    const sym = b._sym;
    if(!sym) return;
    if(K(am().symbol) !== sym) setSymbol(sym);
    showChartView();                                    // item 46: a phone shows the chart it loaded
  });
  return b;
}
function makeRow(){
  const li = el("li", "nw-item"), body = el("div", "nw-body");
  const a = el("a", "nw-title");
  a.setAttribute("target", "_blank"); a.setAttribute("rel", "noopener noreferrer");
  const meta = el("div", "nw-meta"), pub = el("span", "nw-pub"), when = el("time", "nw-time");
  meta.append(pub, when);
  const chips = el("div", "nw-chips"), list = el("span", "nw-chiplist"), more = el("span", "nw-more num");
  more.hidden = true;
  chips.append(list, more);
  body.append(a, meta, chips);
  li.append(body);
  li._r = { a, pub, when, chips, list, more, thumb: null };
  return li;
}
function paintRow(li, it){
  const r = li._r;
  // the picture only while Settings > Data > News thumbnails is on (none: no <img>, nothing loaded)
  if(it.thumb){
    if(!r.thumb){
      const img = el("img", "nw-thumb");
      img.setAttribute("alt", ""); img.setAttribute("width", "48"); img.setAttribute("height", "48");
      img.setAttribute("loading", "lazy"); img.setAttribute("decoding", "async"); img.setAttribute("referrerpolicy", "no-referrer");
      // no cookies sent to Yahoo's image host (it answers Access-Control-Allow-Origin: *, checked
      // 2026-11-22): a credential-less request, which Edge's tracking prevention does not flag
      img.setAttribute("crossorigin", "anonymous");
      li.insertBefore(img, li.firstChild);
      r.thumb = img;
    }
    setAttr(r.thumb, "src", it.thumb);
  } else if(r.thumb){ r.thumb.remove(); r.thumb = null; }
  setAttr(r.a, "href", it.link);
  setText(r.a, it.title);
  setText(r.pub, it.publisher);
  setText(r.when, it.when);
  setAttr(r.when, "datetime", it.datetime);
  setTip(r.when, it.whenTip);
  setHidden(r.chips, !it.chips.length && !it.more);
  keepChildren(r.list, it.chips.length, makeChip);
  it.chips.forEach((c, i) => {
    const b = r.list.children[i];
    b._sym = c.sym;
    setText(b, c.sym);
    setAttr(b, "aria-label", c.current ? `${c.sym}, the chart's symbol` : `Open the ${c.sym} chart`);
    if(c.current) setAttr(b, "aria-current", "true"); else if(b.getAttribute("aria-current") != null) b.removeAttribute("aria-current");
    setTip(b, c.current ? `${c.sym} is on the chart` : `Open ${c.sym}`);
  });
  setHidden(r.more, !it.more);
  setText(r.more, it.more ? `+${it.more}` : "");
  if(it.more) setAttr(r.more, "aria-label", `and ${it.more} more related symbol${it.more === 1 ? "" : "s"}`);
}
const EMPTY_ACTIONS = { watchlist: () => setPref("newsScope", "watchlist"), symbol: () => setPref("newsScope", "symbol") };
function paint(m){
  newsStats.renders++;
  const d = dom;
  setText(d.name, m.title);
  setText(d.sub, m.sub);
  setHidden(d.sub, !m.sub);
  const note = m.notes.join(" ");
  setHidden(d.note, !note); setText(d.note, note);
  setHidden(d.loading, !m.loading); setText(d.loading, m.loading);
  keepChildren(d.list, m.items.length, makeRow);
  m.items.forEach((it, i) => paintRow(d.list.children[i], it));
  setHidden(d.list, !m.items.length);
  const sig = m.empty ? JSON.stringify(m.empty) : null;
  if(sig !== emptySig){
    emptySig = sig;
    if(m.empty) mountEmptyState(d.emptyHost, m.empty.id, { vars: m.empty.vars, action: EMPTY_ACTIONS[m.empty.action] || null });
    else clearEmptyState(d.emptyHost);
  }
}

/* ---------------- wiring ---------------- */
const NEWS_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M5 4h12v16H6a2 2 0 0 1-2-2V5a1 1 0 0 1 1-1z"/><path d="M17 8h2a1 1 0 0 1 1 1v9a2 2 0 0 1-2 2"/><path d="M8 8h6M8 12h6M8 16h4"/></svg>';
/** Register the News tab and its Settings row (main.js boot, after Financials, before initSidebar). */
export function initNews(){
  if(started) return;
  started = true;
  tab = registerSidebarTab({
    id: "news", label: "News", icon: NEWS_ICON, order: 40,
    mount,
    onShow(){ shown = true; renderNews("user"); },
    onHide(){ shown = false; clearWake(); },
  });
  if(typeof document !== "undefined" && typeof document.addEventListener === "function")
    document.addEventListener("visibilitychange", () => { if(pageHidden()) clearWake(); else if(shown) scheduleRender("user"); });
  registerSetting({ section: "data", id: "newsThumbs", order: 70, label: "News thumbnails", kind: "toggle",
    hint: "A small picture beside each headline in the News tab, loaded from Yahoo's image server (s.yimg.com). Off: no picture is loaded from outside this computer",
    get: () => !!pref("newsThumbs"), set: v => setPref("newsThumbs", !!v), defaultValue: PREF_DEFAULTS.newsThumbs });
  settledSymbol();
}
/** What the tab shows now (tests, the checker). */
export function newsInfo(){
  const now = Date.now();
  return { shown, mounted: !!dom, scope: scope(), sym: K(am().symbol), settled: settledSym, wanted: wantedSyms(),
           model: started && shown ? newsModel(source(now)) : null, lanes: [...lanes],
           entries: [...entries.entries()].map(([k, e]) => ({ sym: k, q: e.q, status: e.status, items: e.items ? e.items.length : 0, at: e.at, tried: e.tried, inflight: e.inflight })),
           wakeAt: wakeTimer ? wakeAt : null, sentSym: activeChart() ? my(activeChart()).sentSym : null, tab: !!tab };
}
/** Tests: forget everything (a fresh page). */
export function resetNewsForTests(){
  entries.clear(); clearWake();
  started = false; shown = false; tab = null; dom = null; emptySig = null;
  settleSym = null; settledSym = null; forEachChart(inst => { const L = my(inst); L.sentSym = null; L.sentItems = undefined; });
  lanes.fill(false);
  if(settleTimer){ clearTimeout(settleTimer); settleTimer = null; }
  if(renderTimer){ clearTimeout(renderTimer); renderTimer = null; renderHow = null; }
  for(const k of Object.keys(newsStats)) newsStats[k] = 0;
}
