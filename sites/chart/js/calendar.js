/* ---------------- the Calendar tab (item 33) ----------------
   One sidebar tab (sidebar.js registerSidebarTab, order 70, after Alerts) built from
   js/calendar-model.js: the next 45 days' earnings, ex-dividend and dividend pay dates of every
   symbol in all watchlists and of the holdings, grouped by day; filter chips (All watchlists /
   Holdings only, Earnings, Dividends: the prefs calScope, calEarnings, calDividends, saved); a row
   opens its symbol's chart, its bell makes a reminder one (trading) day before (item 30's dialog,
   kind `date`). The rail's badge counts the listed events of the next 7 days, also while the tab is
   not shown.
   Data, nothing polled per symbol:
   - dates come from the v7 quotes the app holds (quote-store.js). The active list is polled anyway;
     the other lists' and the held symbols are asked in the watchlist's own batch call (item 22's
     addQuoteSymbols) only while their quote is missing or older than CAL_QUOTE_AGE (6 h): once a
     quote is in, its symbol leaves the registry again;
   - held symbols: calendarEvents and the dividend history (js/calendar-data.js), each at most every
     12 h, one at a time, at once while the tab is seen, else spaced (for the badge) and only on a
     visible page, never in Manual polling. Symbols sold in the last PAY_LAG_MAX days (fix round 1): a
     dividend may still be owed on them, so their quote and (while it names a pay date to come) their
     calendarEvents too; one that is in no watchlist is listed for that payment alone.
   Without a crumb the tab says that the dates are unavailable and lists what it still knows.
   Hot path: the events are built again only when an input changed (calSig); rows are keyed, and
   every text, class and attribute is written only when it differs, so a quote tick writes nothing.
   Every network string is written with textContent. */
import { state } from "./state.js";
import { getDoc, onCommit } from "./sync.js";
import { flatSymbols } from "./userdata.js";
import { registerSidebarTab, selectTab } from "./sidebar.js";
import { setPrefs } from "./toolbar.js";
import { setTip } from "./tooltip.js";
import { normPrefs } from "./prefs.js";
import { feedHealth } from "./api.js";
import { heldQuote, onQuotes } from "./quote-store.js";
import { heldSummary, heldSummaryAt, onSummary } from "./keystats.js";
import { onDailyHistory } from "./performance.js";
import { addQuoteSymbols, quoteSymbolsChanged, isWatchMember, watchPriceSource, watchNoData, onRowFigures } from "./watchlist.js";
import { setSymbol } from "./loader.js";
import { showChartView } from "./layout.js";
import { mountEmptyState, clearEmptyState } from "./empty-state.js";
import { heldSymbols, portfolioBook } from "./portfolio.js";
import { openAlertDialog } from "./alerts.js";
import { clockAt as clockOn, clockWords, ALERT_RULES, EVENT_WORDS } from "./alerts-model.js";
import { sourceNow } from "./clock.js";
/** Final audit A3: the day and minute by the data source's clock (clock.js), as the alerts judge a reminder. */
const clockAt = () => clockOn(sourceNow());
import { fmtDayKey } from "./format.js";
import { calEntry, newestSummary, newestHistory, noteCalSummary, askNext, calRetryAt, onCalData } from "./calendar-data.js";
import { CAL_DAYS, BADGE_DAYS, CAL_SCOPES, CAL_QUOTE_AGE, buildCalendar, calendarSymbols, canHaveEvents, countWithin, soldRecently,
         filterEvents, groupByDay, eventWords, marketToday, reminderFor, remindersOf, bellOpens, TYPE_LETTER } from "./calendar-model.js";

const K = s => String(s ?? "").trim().toUpperCase();
const pageHidden = () => typeof document !== "undefined" && !!document.hidden;
const pref = k => normPrefs(state.prefs)[k];
/** While the tab is not shown: the first look at the held symbols after a load, and between two requests. */
export const BOOT_MS = 15000, GAP_MS = 2000;
/** Repaints are gathered for this long (the badge while the tab is not shown). */
const SOON_MS = 60, BADGE_MS = 500;
/** Measurement hook (tests, the checker): builds of the events, paints, DOM writes. */
export const calendarStats = { builds: 0, paints: 0, writes: 0 };

let started = false, shown = false, tab = null, dom = null;

/* ---------------- what is held ---------------- */
const quoteOf = sym => heldQuote(sym)?.q || null;
const typeOf = sym => quoteOf(sym)?.quoteType || null;
const lists = () => (getDoc()?.watchlists || []).map(flatSymbols);
const txsNow = () => getDoc()?.portfolio?.transactions || [];
/** The symbols sold recently (calendar-model.js soldRecently), worked out again for a new book or day. */
let sold = { book: null, today: null, list: [] };
function soldNow(){
  const book = portfolioBook("all"), today = marketToday();
  if(sold.book !== book || sold.today !== today) sold = { book, today, list: soldRecently(txsNow(), book, today) };
  return sold.list;
}
/** The symbols whose own answers are kept: the holdings and those sold recently. */
const mineNow = () => [...heldSymbols(), ...soldNow()];
/** Every symbol of every watchlist and every holding (and those sold recently) that can have events. */
const symbolsNow = () => calendarSymbols([...lists(), mineNow()], typeOf);
/** The symbols the watchlist's call should carry for the calendar now (see the header): the ones it
    does not poll anyway whose quote is missing or old. None while quotes are unavailable (a spark
    close has no dates), none Yahoo has no data for. */
function quoteSyms(){
  if(!started || watchPriceSource() === "spark") return [];
  const now = Date.now();
  return symbolsNow().filter(k => {
    if(isWatchMember(k) || watchNoData(k)) return false;
    const h = heldQuote(k);
    return !h || now - h.at >= CAL_QUOTE_AGE;
  });
}
/** `held`: held now; `mine`: held, or sold recently. A dividend history is read for holdings only (any
    other symbol has Yahoo's own dates alone). */
function infoOf(sym, held, mine){
  const q = quoteOf(sym), h = held ? newestHistory(sym) : null;
  return { quote: q, summary: mine ? newestSummary(sym) : heldSummary(sym), type: mine ? calEntry(sym)?.type ?? null : null, price: q?.regularMarketPrice ?? null,
           divs: h ? h.divs : null, splits: h ? h.splits : [] };
}

/* ---------------- the events (built again only when an input changed) ---------------- */
let version = 0, lastBook = null, model = null, modelSig = null;
const QUOTE_FIELDS = ["earningsTimestamp", "earningsTimestampStart", "earningsTimestampEnd", "isEarningsDateEstimate", "dividendDate", "dividendRate",
                      "trailingAnnualDividendRate", "dividendYield", "quoteType", "shortName", "currency"];
function calSig(today, syms, book, owed){
  if(book !== lastBook){ lastBook = book; version++; }      // portfolio.js hands out a new book after an edit
  return `${today}|${version}|${owed.join()}|` + syms.map(s => { const q = quoteOf(s); return s + (q ? ":" + QUOTE_FIELDS.map(f => q[f] ?? "").join(",") : ""); }).join(";");
}
/** The calendar now (cached). */
function calendar(){
  const now = sourceNow(), today = marketToday(now), syms = symbolsNow(), book = portfolioBook("all");   // final audit A3: the data source's clock
  const watched = new Set(lists().flat().map(K)), owed = soldNow().filter(s => !watched.has(s));
  const sig = calSig(today, syms, book, owed);
  if(sig !== modelSig){
    const held = new Set(book.positions.map(p => p.sym)), mine = new Set(mineNow());
    modelSig = sig;
    model = { ...buildCalendar({ symbols: syms, book, txs: txsNow(), infoOf: s => infoOf(s, held.has(s), mine.has(s)), owedOnly: new Set(owed), now, today }), symbols: syms, held: [...held] };
    calendarStats.builds++;
  }
  return model;
}
const filters = () => ({ scope: pref("calScope"), earnings: pref("calEarnings"), dividends: pref("calDividends") });

/* ---------------- the held symbols' own answers ---------------- */
let loadTimer = null;
function armLoader(ms){ if(!started || loadTimer) return; loadTimer = setTimeout(() => { loadTimer = null; look(); }, ms); }
function look(){
  if(!started || pageHidden() || (!shown && pref("polling") === "manual")) return;
  askNext(mineNow(), { quoteOf, sold: new Set(soldNow()) }).then(r => {
    if(r) armLoader(shown ? 0 : GAP_MS);                // the next one (nothing while a failure's wait lasts)
    else { const at = calRetryAt(); if(at) armLoader(Math.max(GAP_MS, at - Date.now())); }
  }).catch(() => {});
}
/** Look now (the tab opened): not at the spaced pace. */
function lookNow(){ clearTimeout(loadTimer); loadTimer = null; look(); }

/* ---------------- what changed ---------------- */
let renderTimer = null;
function changed(ms = shown ? SOON_MS : BADGE_MS){
  if(!started || renderTimer) return;
  renderTimer = setTimeout(() => { renderTimer = null; renderCalendar(); }, ms);
}
/** Paint the badge, and the tab while it is shown. */
export function renderCalendar(){
  if(!started) return;
  clearTimeout(renderTimer); renderTimer = null;       // a repaint waiting (the badge's, slower) is this one
  const cal = calendar(), listed = filterEvents(cal.events, filters());
  tab?.setBadge(countWithin(listed) || null);
  if(shown && dom) paint(cal, listed);
}
/** Item 47's settings keys changed (here, in Settings, in another tab: toolbar.js applyPrefs). */
export function calendarPrefsChanged(keys){
  if(!started || !keys) return;
  if(keys.some(k => k === "calScope" || k === "calEarnings" || k === "calDividends" || k === "thousands")){
    renderCalendar();
  }
}
/** The document changed elsewhere (another tab or browser, Import / Reset: main.js applyRemote). */
export function calendarRemote(){ if(started){ version++; quoteSymbolsChanged(); changed(); } }
/** feed.js catchUp (the page seen again, a wake, back online, Refresh now). */
export function calendarCatchUp(){ if(started){ changed(); armLoader(shown ? 0 : GAP_MS); } }

/* ---------------- the DOM ---------------- */
const el = (tag, cls, text) => { const e = document.createElement(tag); if(cls) e.className = cls; if(text != null) e.textContent = text; return e; };
const wrote = () => { calendarStats.writes++; };
const setText = (e, t) => { if(e && e.textContent !== t){ e.textContent = t; wrote(); } };
const setAttr = (e, k, v) => { if(e && e.getAttribute(k) !== v){ e.setAttribute(k, v); wrote(); } };
const setHidden = (e, h) => { if(e && e.hidden !== !!h){ e.hidden = !!h; wrote(); } };
const setCls = (e, c) => { if(e && e.className !== c){ e.className = c; wrote(); } };
const BELL = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true" focusable="false"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>';
function openSymbol(sym){
  if(!sym) return;
  if(K(state.symbol) !== sym) setSymbol(sym);
  showChartView();                                  // item 46: a phone shows the chart it opened
}
const showAll = () => setPrefs({ calEarnings: true, calDividends: true });
function mount(panel){
  panel.classList.add("dt-tab", "cal-tab");
  const head = el("div", "dt-head"); head.append(el("span", "t", "Calendar"));
  const scroll = el("div", "dt-scroll cal-scroll");
  scroll.setAttribute("role", "region"); scroll.setAttribute("aria-label", "Earnings and dividend calendar"); scroll.tabIndex = 0;
  const bar = el("div", "cal-bar");
  const chips = new Map();
  const group = (label, items) => {
    const g = el("div", "pf-win cal-chips"); g.setAttribute("role", "group"); g.setAttribute("aria-label", label);
    for(const x of items){
      const b = el("button", "pf-wbtn", x.label); b.type = "button"; b.setAttribute("aria-pressed", "false"); setTip(b, x.tip);
      b.addEventListener("click", x.run);
      g.append(b); chips.set(x.id, b);
    }
    bar.append(g);
  };
  group("Symbols", CAL_SCOPES.map(s => ({ id: s.id, label: s.label, tip: s.tip, run: () => setPrefs({ calScope: s.id }) })));
  group("Events", [
    { id: "earnings", label: "Earnings", tip: "Show or hide the earnings dates", run: () => setPrefs({ calEarnings: !pref("calEarnings") }) },
    { id: "dividends", label: "Dividends", tip: "Show or hide the ex-dividend and pay dates", run: () => setPrefs({ calDividends: !pref("calDividends") }) },
  ]);
  const sub = el("p", "fn-small cal-sub");
  const note = el("p", "dt-note cal-note"); note.setAttribute("role", "status"); note.hidden = true;
  const loading = el("p", "fn-small cal-loading", "Loading…"); loading.hidden = true;
  const list = el("div", "cal-list"); list.setAttribute("data-tip-beside", "");    // the rows' tooltips open beside the list, not over the next row
  const emptyHost = el("div", "cal-empty");
  const foot = el("p", "pf-rf cal-foot", "Dates from Yahoo Finance. “est.” is an estimate: Yahoo's own for an earnings date, projected from last year's payments for a holding's dividend. "
    + "Ex-dividend dates and EPS estimates show for your holdings, and for another symbol once its chart was opened.");
  scroll.append(bar, sub, note, loading, list, emptyHost, foot);
  panel.append(head, scroll);
  list.addEventListener("click", onClick);
  dom = { panel, scroll, chips, sub, note, loading, list, emptyHost, foot, groups: new Map(), rows: new Map() };
  emptySig = null;
}
function onClick(e){
  const li = e.target.closest?.(".cal-row"); if(!li) return;
  const ev = li._ev; if(!ev) return;
  if(e.target.closest(".cal-bell")){ remind(ev); return; }
  if(e.target.closest(".cal-open")) openSymbol(ev.sym);
}
/** The bell: the reminder there is, else a new one (calendar-model.js bellOpens), in item 30's dialog. */
function remind(ev){
  const cal = calendar(), what = bellOpens(ev, remindersOf(cal.events, getDoc()?.alerts, cal.today).get(ev.id) || null, clockAt());
  if(what) openAlertDialog(what);
}
function makeGroup(){
  const sec = el("section", "cal-day"), h = el("h3"), words = el("span", "cal-dw"), when = el("span", "cal-when"), ul = el("ul", "cal-rows");
  h.id = "calDay" + (++groupSeq); sec.setAttribute("aria-labelledby", h.id);
  h.append(words, document.createTextNode(" "), when);
  sec.append(h, ul);
  return { sec, words, when, ul };
}
let groupSeq = 0;
function makeRow(){
  const li = el("li", "cal-row");
  const open = el("button", "cal-open"); open.type = "button";
  const mark = el("span", "cal-mark"), main = el("span", "cal-main"), l1 = el("span", "cal-l1"), l2 = el("span", "cal-l2");
  const sym = el("span", "cal-sym"), name = el("span", "cal-name"), title = el("span", "cal-title"), est = el("span", "cal-est", "est."), rest = el("span", "cal-rest");
  mark.setAttribute("aria-hidden", "true");
  l1.append(sym, name); l2.append(title, est, rest);
  main.append(l1, l2); open.append(mark, main);
  const bell = el("button", "cal-bell"); bell.type = "button"; bell.innerHTML = BELL; bell.setAttribute("aria-haspopup", "dialog");
  li.append(open, bell);
  return { li, open, mark, sym, name, title, est, rest, bell };
}
function paintRow(r, ev, clock, current, rem){
  r.li._ev = ev;
  const w = eventWords(ev);
  setText(r.mark, TYPE_LETTER[ev.type]); setAttr(r.mark, "data-t", ev.type);
  setText(r.sym, ev.sym); setText(r.name, ev.name);
  setText(r.title, w.title); setHidden(r.est, !w.est); setText(r.rest, w.parts.length ? w.parts.join(" · ") : "");
  setAttr(r.open, "aria-label", w.aria + (current ? ", on the chart" : ""));
  if(current) setAttr(r.open, "aria-current", "true"); else if(r.open.getAttribute("aria-current") != null){ r.open.removeAttribute("aria-current"); wrote(); }
  if(r.tip !== w.tip){ r.tip = w.tip; setTip(r.open, w.tip); wrote(); }
  // the reminder: made (on; for its old date: moved), possible, or too late
  const have = rem?.alert || null, moved = !!rem?.moved, can = have ? null : reminderFor(ev, clock), off = !have && !can.ok;
  const what = `${ev.sym} ${EVENT_WORDS[ev.type].noun}`, old = moved ? fmtDayKey(have.params.eventDay) : "";
  const label = moved ? `Reminder for ${what} on ${fmtDayKey(have.params.day)} was set for the old date, ${old}: change it`
    : have ? `Reminder for ${what} on ${fmtDayKey(have.params.day)}: change it`
    : can.ok ? `Add alert one day before ${what} (${fmtDayKey(can.day)})` : `${can.why}: no alert one day before ${what}`;
  setCls(r.bell, "cal-bell" + (moved ? " on moved" : have ? " on" : ""));
  if(r.bell.getAttribute("aria-disabled") !== (off ? "true" : null)){ if(off) r.bell.setAttribute("aria-disabled", "true"); else r.bell.removeAttribute("aria-disabled"); wrote(); }
  if(r.label !== label){
    r.label = label;
    setAttr(r.bell, "aria-label", label);
    setTip(r.bell, moved ? `Reminder set for the old date, ${old} (${fmtDayKey(have.params.day)}, ${clockWords(ALERT_RULES.kinds.date.fromMin)}): change it`
      : have ? `Reminder set for ${fmtDayKey(have.params.day)}, ${clockWords(ALERT_RULES.kinds.date.fromMin)}`
      : can.ok ? `Add alert one day before: ${fmtDayKey(can.day)}, ${clockWords(ALERT_RULES.kinds.date.fromMin)}` : can.why);
  }
}
/** Which symbols' dates are not known yet: {pending (a quote still to come), out (it cannot be had: no
    crumb, or the watchlist's call is failing)}. */
function missing(cal, scope){
  const held = new Set(cal.held), down = watchPriceSource() === "spark" || feedHealth.stream("watch").failures > 0;
  const miss = cal.symbols.filter(s => (scope !== "held" || held.has(s)) && canHaveEvents(s, typeOf(s)) && !quoteOf(s) && !watchNoData(s));
  return { pending: down ? 0 : miss.length, out: down ? miss.length : 0 };
}
let emptySig = null;
function paint(cal, listed){
  calendarStats.paints++;
  const d = dom, f = filters(), clock = clockAt(), cur = K(state.symbol), rem = remindersOf(cal.events, getDoc()?.alerts, cal.today);
  for(const s of CAL_SCOPES) setAttr(d.chips.get(s.id), "aria-pressed", f.scope === s.id ? "true" : "false");
  setAttr(d.chips.get("earnings"), "aria-pressed", f.earnings ? "true" : "false");
  setAttr(d.chips.get("dividends"), "aria-pressed", f.dividends ? "true" : "false");
  const n = countWithin(listed), m = missing(cal, f.scope);
  setText(d.sub, listed.length ? `${n ? n : "No"} event${n === 1 ? "" : "s"} in the next ${BADGE_DAYS} days, ${listed.length} by ${fmtDayKey(cal.end)}` : "");
  setHidden(d.sub, !listed.length);
  const note = m.out ? `Yahoo's quotes are unavailable right now, so ${listed.length ? "some dates are missing" : "no dates are known"}.` : "";
  setText(d.note, note); setHidden(d.note, !note);
  // focus inside the list survives a repaint (rows are keyed); a focused row that goes hands it on
  const a = document.activeElement, had = !!a && d.list.contains(a);
  // days and rows, keyed
  const groups = groupByDay(listed);
  const days = new Set(groups.map(g => g.day)), ids = new Set(listed.map(e => e.id));
  for(const [day, g] of d.groups) if(!days.has(day)){ g.sec.remove(); d.groups.delete(day); wrote(); }
  for(const [id, r] of d.rows) if(!ids.has(id)){ r.li.remove(); d.rows.delete(id); wrote(); }
  groups.forEach((g, i) => {
    let x = d.groups.get(g.day);
    if(!x){ x = makeGroup(); d.groups.set(g.day, x); }
    if(d.list.children[i] !== x.sec){ d.list.insertBefore(x.sec, d.list.children[i] || null); wrote(); }
    setText(x.words, g.words); setText(x.when, g.when);
    g.items.forEach((ev, j) => {
      let r = d.rows.get(ev.id);
      if(!r){ r = makeRow(); d.rows.set(ev.id, r); }
      if(x.ul.children[j] !== r.li){ x.ul.insertBefore(r.li, x.ul.children[j] || null); wrote(); }
      paintRow(r, ev, clock, ev.sym === cur, rem.get(ev.id) || null);
    });
  });
  setHidden(d.list, !listed.length);
  setHidden(d.foot, !listed.length);
  if(had && !d.list.contains(document.activeElement)) d.scroll.focus({ preventScroll: true });
  paintEmpty(cal, listed, f, m);
}
/** Nothing listed: why, with the way out (item 45's shared empty states). */
function paintEmpty(cal, listed, f, m){
  const d = dom, other = !listed.length ? filterEvents(cal.events, { scope: f.scope }).length : 0;
  const wait = !listed.length && m.pending > 0 && cal.symbols.length > 0 && !(f.scope === "held" && !cal.held.length);
  setHidden(d.loading, !wait);
  let id = null, vars = {}, action = null;
  if(!listed.length && !wait && !m.out){
    if(f.scope === "held" && !cal.held.length){ id = "calendarHeld"; action = () => selectTab("portfolio", { focus: true }); }
    else if(!lists().some(l => l.length) && !cal.symbols.length){ id = "calendarNone"; action = () => selectTab("watch", { focus: true }); }
    else if(!f.earnings && !f.dividends){ id = "calendarOff"; action = showAll; }
    else if(other){ id = "calendarKind"; vars = { kind: f.earnings ? "earnings" : "dividend dates", n: CAL_DAYS }; action = showAll; }
    else { id = "calendar"; vars = { n: CAL_DAYS }; }
  }
  const sig = id ? JSON.stringify([id, vars]) : null;
  if(sig === emptySig) return;
  emptySig = sig;
  if(id) mountEmptyState(d.emptyHost, id, { vars, action: action ? () => { action(); } : null });
  else {
    const a = document.activeElement, had = !!a && d.emptyHost.contains(a);
    clearEmptyState(d.emptyHost);
    if(had) (d.list.querySelector(".cal-open") || d.scroll).focus();
  }
}

/* ---------------- wiring ---------------- */
const ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/><path d="M8 14h2M14 14h2M8 17.5h2"/></svg>';
/** Register the Calendar tab (main.js boot, after Alerts, before initSidebar). */
export function initCalendar(){
  if(started) return;
  started = true;
  tab = registerSidebarTab({ id: "calendar", label: "Calendar", icon: ICON, order: 70, mount,
    onShow(){ shown = true; quoteSymbolsChanged(); renderCalendar(); lookNow(); },
    onHide(){ shown = false; } });
  addQuoteSymbols("calendar", quoteSyms);
  quoteSymbolsChanged({ ask: false });                 // the boot refresh asks every symbol
  onQuotes(() => { changed(); armLoader(shown ? 0 : GAP_MS); }, "calendar");
  onSummary(k => { if(!started) return; noteCalSummary(k, heldSummary(k), heldSummaryAt(k), { keep: mineNow(), type: typeOf(k) }); version++; changed(); }, "calendar");
  onDailyHistory(() => { version++; changed(); }, "calendar");
  onCalData(() => { version++; changed(); }, "calendar");
  // an edit here: the lists are read again (calSig), a new book follows an edited transaction, a
  // reminder made or fired shows on its row
  onCommit(() => { quoteSymbolsChanged(); changed(); armLoader(shown ? 0 : GAP_MS); }, "calendar");
  let curSym = null;                                   // the chart's symbol is marked in its rows
  onRowFigures(() => { if(shown && K(state.symbol) !== curSym){ curSym = K(state.symbol); changed(); } }, "calendar");
  if(typeof document !== "undefined" && typeof document.addEventListener === "function")
    document.addEventListener("visibilitychange", () => { if(!pageHidden()) calendarCatchUp(); });
  armLoader(BOOT_MS);
}
/** What the calendar shows now (tests, the checker). */
export function calendarInfo(){
  const cal = started ? calendar() : null, f = filters(), listed = cal ? filterEvents(cal.events, f) : [];
  return { started, shown, mounted: !!dom, filters: f, today: cal?.today || null, end: cal?.end || null, symbols: cal?.symbols || [], held: cal?.held || [],
           sold: started ? soldNow() : [], events: cal?.events || [], listed: listed.length, badge: countWithin(listed), quoteSyms: quoteSyms(), missing: cal ? missing(cal, f.scope) : null,
           loaderArmed: !!loadTimer, stats: { ...calendarStats } };
}
/** Tests: forget everything (a fresh page). */
export function resetCalendarForTests(){
  started = false; shown = false; tab = null; dom = null; model = null; modelSig = null; lastBook = null; version = 0; emptySig = null;
  sold = { book: null, today: null, list: [] };
  clearTimeout(loadTimer); loadTimer = null; clearTimeout(renderTimer); renderTimer = null;
  addQuoteSymbols("calendar", null);
  for(const k of Object.keys(calendarStats)) calendarStats[k] = 0;
}
