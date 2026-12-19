/* ---------------- what the calendar asks for the held symbols (item 33) ----------------
   Two small answers per held symbol, each at most once per CAL_MAX_AGE (12 h), one request at a time:
   - a held stock's quoteSummary (CAL_MODULES: the next report with its EPS estimate, the announced
     ex-dividend and pay dates); the key-stats strip's own answer for a held symbol counts as one;
   - a held payer's dividends of the last two years (weekly bars, about 10 KB), unless the app holds
     its full daily history, fetched in the last CAL_MAX_AGE (item 14 / 28's cache): Yahoo announces no
     dividend dates for ETFs (SPY's calendarEvents is empty), so item 29's projection needs them.
   Fix round 1: also the summary of a stock whose shares were sold recently (calendar-model.js
   soldRecently) while its quote names a pay date to come: what is owed on them is the calendar's too.
   Kept on this device (localStorage cd.calendar, never user data), so a reload asks nothing. Nothing
   is asked for any other symbol, and nothing on a timer: js/calendar.js says when to look.
   Fix round 1: several copies of one fact can be held, and the newer speaks, by when Yahoo sent it
   (market.js dataTime, never when a copy arrived or a request failed): newestSummary (the strip's or
   the one kept here), newestHistory (the full daily history or the one kept here). The Portfolio
   tab's dividend section reads the same two, so both tabs show the same next ex-date. */
import { fetchSummary, fetchChart, isAbortError } from "./api.js";
import { dataTime } from "./market.js";
import { localDateStr, offsetFnFor } from "./time.js";
import { dividendDays } from "./dividends-model.js";
import { splitDays } from "./portfolio-model.js";
import { heldSummary, heldSummaryAt } from "./keystats.js";
import { dailyHistory, warmDailyHistory } from "./performance.js";
import { CAL_MODULES, CAL_HISTORY, CAL_MAX_AGE, CAL_RETRY_MS, CAL_DIVS_KEPT, trimSummary, readStore, storeText, nextAsk, newerHistory, entryDivs, entrySplits } from "./calendar-model.js";

export const LS_CAL = "cd.calendar";
const K = s => String(s ?? "").trim().toUpperCase();
/** Measurement hook (tests, the checker): requests asked. */
export const calDataStats = { summaryAsks: 0, historyAsks: 0 };

const entries = new Map();        // SYM -> {at, ce, type, none, tried, hAt, divs, splits, hNone, hTried}
const listeners = new Map();
let read = false, busy = null, noSummaryUntil = 0, pausedUntil = 0;
const tell = sym => { for(const fn of [...listeners.values()]){ try{ fn(sym); }catch(e){ /* a listener must not stop the others */ } } };
/** Call fn(SYM) when an answer arrived (one listener per id). */
export function onCalData(fn, id = fn){ listeners.set(id, fn); }

function storage(){ try{ return window.localStorage; }catch{ return null; } }
/** Take what is stored (this tab's last load, another tab's newer answers); never an older copy.
    Returns the symbols whose entry changed (another tab's answers: the caller tells the listeners,
    fix round 2). */
function load(now = Date.now()){
  read = true;
  const took = new Set();
  let text = null;
  try{ text = storage()?.getItem(LS_CAL) ?? null; }catch{ text = null; }
  for(const [k, e] of readStore(text, now)){
    const mine = entries.get(k);
    if(!mine){ entries.set(k, { ...e, none: 0, tried: 0, hNone: 0, hTried: 0 }); took.add(k); continue; }
    if(e.at > (mine.at || 0)){ mine.at = e.at; mine.ce = e.ce; mine.type = e.type || mine.type; took.add(k); }
    if(e.hAt > (mine.hAt || 0)){ mine.hAt = e.hAt; mine.divs = e.divs; mine.splits = e.splits; took.add(k); }
  }
  return [...took];
}
/** Another tab's newer answers, taken and told: what is shown from the old ones is built again. */
const loadTold = now => { for(const k of load(now)) tell(k); };
function save(keep){ try{ storage()?.setItem(LS_CAL, storeText(entries, keep)); }catch{ /* full or blocked: asked again after a reload */ } }
const entryFor = sym => { const k = K(sym); let e = entries.get(k); if(!e) entries.set(k, e = { at: 0, ce: null, type: null, none: 0, tried: 0, hAt: 0, divs: null, splits: [], hNone: 0, hTried: 0 }); return e; };
/** What is kept for `sym` ({at, ce, type, hAt, divs, splits}), or null. */
export function calEntry(sym){ if(!read) load(); return entries.get(K(sym)) || null; }
/** The newest quoteSummary modules held for `sym` (the dates, the dividend rate and the last payment):
    the key-stats strip's (asked while its chart is shown, then kept at any age) or the one kept here
    (trimSummary), or null. */
export function newestSummary(sym){
  const own = heldSummary(sym), e = calEntry(sym);
  if(!own || !e?.ce) return own || e?.ce || null;
  return (e.at || 0) > (heldSummaryAt(sym) ?? 0) ? e.ce : own;
}
/** Is the full daily history of `sym` held, and fetched in the last CAL_MAX_AGE? (nothing to ask) */
export function freshHistory(sym, now = Date.now()){
  const h = dailyHistory(sym);
  return !!h?.dividends && now - (h.fetchedAt ?? 0) < CAL_MAX_AGE;
}
/** The newest dividends and splits held for `sym`: {divs: [{day, amount}], splits: [{day, ratio}]},
    from the full daily history and the two years kept here (calendar-model.js newerHistory); none
    when Yahoo has no data for it; null while neither is in. */
export function newestHistory(sym){
  const h = dailyHistory(sym), e = calEntry(sym);
  const full = h?.dividends ? { divs: h.dividends, splits: h.splits, at: h.fetchedAt ?? 0 } : null;
  const copy = e?.divs ? { divs: entryDivs(e), splits: entrySplits(e), at: e.hAt || 0 } : null;
  return newerHistory(full, copy) || (h?.status === "nodata" ? { divs: [], splits: [], at: 0 } : null);
}
/** The key-stats strip's own quoteSummary of `sym` (one of `keep`, its quoteType `type`), which Yahoo
    sent at `at` (heldSummaryAt): the same facts, no request. Not when the copy kept is as new: the
    strip tells of a failed request too, and of a copy the server served stale. */
export function noteCalSummary(sym, mods, at, { keep, type = null, now = Date.now() }){
  if(!mods || at == null || !keep.includes(K(sym))) return;
  loadTold(now);                                       // another tab's newer answers: all of them are saved
  const e = entryFor(sym);
  if(e.ce && !(at > (e.at || 0))) return;
  e.ce = trimSummary(mods); e.at = at; e.type = type || e.type;
  save(keep);
}

/** Ask the next thing due for `mine` (nextAsk: the held symbols and the ones sold recently, `sold`), if
    nothing is out. Resolves "asked" when its answer is in, "failed" when it did not come, null when
    there is nothing to ask now. Without a crumb (503) only the summaries wait (CAL_RETRY_MS); when
    Yahoo or the server does not answer everything does (a minute): calRetryAt says until when (ms;
    null: nothing waits). */
export async function askNext(mine, { quoteOf, sold = null }){
  if(busy) return null;
  // item 27: the full daily histories kept on disk are held too (their fetchedAt: when Yahoo sent them), so a symbol
  // whose history was fetched in the last CAL_MAX_AGE asks nothing here (freshHistory); nothing awaited without a cache
  const warm = warmDailyHistory(mine);
  if(warm){ await warm; if(busy) return null; }
  const now = Date.now();
  if(!read) load(now);
  if(now < pausedUntil) return null;
  const due = () => nextAsk(mine, k => entries.get(k) || null, { now, quoteOf, sold, hasHistory: s => freshHistory(s, now), noSummary: now < noSummaryUntil });
  if(!due()) return null;
  loadTold(now);                                       // another tab may have asked it since
  const nx = due();
  if(!nx) return "asked";                              // it has: look again for the next
  const e = entryFor(nx.sym);
  busy = nx;
  try{
    // an answer older than the copy kept (the server's stale one) does not replace it; asked again
    // after CAL_RETRY_MS, as what is kept is still due
    if(nx.what === "summary"){
      e.tried = now; calDataStats.summaryAsks++;
      const a = await fetchSummary(nx.sym, CAL_MODULES, { channel: "calendar" }), at = dataTime(a, Date.now()) ?? 0;
      if(!e.ce || at > (e.at || 0)){ e.ce = trimSummary(a?.data?.modules); e.at = at; e.type = quoteOf(nx.sym)?.quoteType || e.type; }
    } else {
      e.hTried = now; calDataStats.historyAsks++;
      const a = await fetchChart({ symbol: nx.sym, ...CAL_HISTORY }, { channel: "calendar" }), at = dataTime(a, Date.now()) ?? 0;
      const r = a?.data?.chart?.result?.[0];
      if(!e.divs || at > (e.hAt || 0)){
        if(r){
          const dayOf = ts => localDateStr(ts, offsetFnFor(r.meta || {}, [ts]));
          e.divs = dividendDays(r.events, dayOf).slice(-CAL_DIVS_KEPT).map(d => [d.day, d.amount]);
          e.splits = splitDays(r.events, dayOf).map(s => [s.day, s.ratio]);
        }
        e.hAt = at;
      }
    }
    save(mine);
    tell(nx.sym);
    return "asked";
  }catch(err){
    if(isAbortError(err)) return "failed";
    if(err && err.status === 404){                       // Yahoo has none for it: an answer (what is kept stays, as old as it is)
      const at = Date.now();
      if(nx.what === "summary"){ if(e.ce) e.none = at; else e.at = at; }
      else if(e.divs) e.hNone = at; else { e.hAt = at; e.divs = []; }
      save(mine); tell(nx.sym);
      return "asked";
    }
    // no crumb (503, 401): summaries wait; anything else (Yahoo or the server not answering): all do
    if(nx.what === "summary" && err && (err.status === 503 || err.status === 401)) noSummaryUntil = Date.now() + CAL_RETRY_MS;
    else pausedUntil = Date.now() + 60000;
    return "failed";
  }finally{ busy = null; }
}
export const calAsking = () => busy;
export function calRetryAt(now = Date.now()){
  const t = Math.max(noSummaryUntil, pausedUntil);
  return t > now ? t : null;
}
/** Tests: forget everything (a fresh page). */
export function resetCalendarDataForTests(){
  entries.clear(); listeners.clear(); read = false; busy = null; noSummaryUntil = 0; pausedUntil = 0;
  calDataStats.summaryAsks = 0; calDataStats.historyAsks = 0;
}
/** What is held (tests, the checker). */
export const calDataInfo = () => ({ entries: [...entries.entries()].map(([sym, e]) => ({ sym, at: e.at, type: e.type, hAt: e.hAt, divs: e.divs ? e.divs.length : null, ce: e.ce })),
  busy, noSummaryUntil, pausedUntil, stats: { ...calDataStats } });
