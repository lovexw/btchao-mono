/* ---------------- key-stats strip, Details tab, extended-hours line (item 12) ----------------
   The strip (#keyStats, one 30 px row under the top bar) shows the chips that apply to the
   instrument (keystats-model.js STRIP_CHIPS) as far as they fit: the row wraps and its second line
   is clipped, so narrow windows keep the first chips (open, ranges, volume, ...) and the rest is
   in the Details tab (its button at the strip's end, and the sidebar rail). The Details tab is one
   sidebar tab (sidebar.js registerSidebarTab, order 10) with grouped tables.

   Data, all from answers the app gets with its existing polls (item 49), never a timer of its own:
   - the chart meta (state.meta): day range, 52-week range, volume and the last price, merged by
     every live tick, so those chips move with the chart;
   - the chart symbol's v7 quote, from the shared store (js/quote-store.js, item 13): the
     watchlist's quote poll (all due members plus the chart symbol when its quote is due) and the
     loader's delay quote are noted here (noteQuotes); when the one held is too old for the
     session (keystats-model.js quoteDue: a minute in pre/post market, five in the regular session,
     a session change at once) it is asked again on the "keyquote" channel, from a chart poll
     (keyStatsTick) or when the symbol is shown, so a closed market costs nothing; never while the
     watchlist's polls refresh it themselves (item 13 fix round 1: quote-store.js quoteCarried);
   - the v10 quoteSummary (/api/summary) once per symbol (again 30 min after it arrived; the server
     keeps it 1 h), for equities and funds, and for crypto while the Details tab is shown.
   A new symbol is asked for only after it has stayed on screen SETTLE_MS (a fast walk down the
   watchlist asks for the row it stops on). Without a crumb (503) the strip shows the chart meta's
   chips and the tab says "Fundamentals unavailable right now"; asked again after a minute.
   Every network string reaches the page through textContent (item 6); the one link (a company's
   website) is http(s) only (keystats-model.js safeUrl).
   Hot path (item 51): the strip is rendered with every quote repaint; elements are built once per
   chip set and each text, class, position and tooltip is written only when it changed. */
import { $ } from "./dom.js";
import { state } from "./state.js";
import { charts, activeChart } from "./chart-instance.js";    // item 39 part 2: the layout's other cells' summaries
import { fetchQuote, fetchSummary, channelBusy, isAbortError } from "./api.js";
import { answerAt, dataTime, sessions } from "./market.js";
import { setExtendedLine } from "./quote.js";
import { registerSidebarTab, selectTab } from "./sidebar.js";
import { setTip } from "./tooltip.js";
import { loadPaneShown, loadPaneView } from "./load-ui.js";
import { stripChips, detailsModel, extInfo, instrumentKind, summaryWanted, quoteDue, summaryDue, summaryEntry,
         SUMMARY_MODULES, SETTLE_MS, RETRY_MS } from "./keystats-model.js";
import { storeQuotes, heldQuote, clearQuotes, quotePending, markPending, quoteCarried, noteQuoteError, quoteSpeaks } from "./quote-store.js";

const K = s => String(s ?? "").toUpperCase();
// item 13: the quotes live in js/quote-store.js (shared with the watchlist rows and the header)
const quotes = { get: heldQuote, has: sym => !!heldQuote(sym) };
const summaries = new Map();       // SYM -> {data: modules | null, at, ok, dataAt (when Yahoo sent the data; item 33)}
const summaryListeners = new Set(); // item 16: fn(SYM) when a summary answer (or failure) is kept
const tried = { q: new Map(), s: new Map() };   // SYM -> when it was last asked (ms)
const failed = { q: new Set(), s: new Set() };  // SYM whose last answer failed (until one succeeds)
let crumblessUntil = 0;            // a 503 (no crumb, or no /api at all): ask nothing until then
let started = false, detailsShown = false, detailsTab = null;
/** Measurement hook (tests, the checker): requests asked and renders done. */
export const keyStatsStats = { quoteAsks: 0, summaryAsks: 0, renders: 0, rebuilds: 0, detailRebuilds: 0 };

const setText = (el, t) => { if(el && el.textContent !== t) el.textContent = t; };
const setCls = (el, c) => { if(el && el.className !== c) el.className = c; };
const el = (tag, cls, text) => { const e = document.createElement(tag); if(cls) e.className = cls; if(text != null) e.textContent = text; return e; };

/* ---------------- data ---------------- */
/** v7 quotes the app received (any symbols; `at` when received, `fetched` when fetched: answerAt,
    null for a copy the server served stale). The loader calls this with its delay quote. */
export function noteQuotes(list, at = Date.now(), fetched = at){
  if(!Array.isArray(list)) return;
  // item 13: kept in the shared store (never an older copy over a newer one; fix round 1:
  // Yahoo's placeholder pre/post fields keep the held move), which tells the watchlist rows too
  const keys = storeQuotes(list, at, fetched);
  let mine = false;
  for(const k of keys){
    failed.q.delete(k);
    if(k === K(state.symbol)) mine = true;
  }
  if(!started) return;
  if(mine) renderKeyStats();
  else scheduleEnsure();
}
/** The loader's delay quote for `symbols` failed (`err`): a 503 means no crumb, so the strip does
    not ask again for a minute (it would get the same answer). */
export function noteQuoteFailed(symbols, err){
  if(isAbortError(err)) return;
  const now = Date.now();
  noteQuoteError(err, now, symbols);          // item 13 fix round 2: quotes unavailable (quote-store.js quoteSpeaks); item 30: these are out
  for(const s of symbols || []){ const k = K(s); if(!quotes.has(k)){ failed.q.add(k); tried.q.set(k, now); } }
  if(crumbless(err)) crumblessUntil = now + RETRY_MS;
  if(started) renderKeyStats();
}
/* `stuck`: the symbol's chart could not load and nothing else is on screen (item 45's full pane:
   server down, Yahoo unreachable, no data). Nothing asks for its quote or summary then (ensure
   needs the chart meta; the loader asks its delay quote only after a load), so what is still
   missing is "failed", not "pending" (fix round 1), until a load puts its chart on screen. */
const quoteStatus = (k, now, stuck) => quotes.has(k) ? "ok" : failed.q.has(k) || now < crumblessUntil || stuck ? "failed" : "pending";
function summaryStatus(k, kind, now, stuck){
  if(!summaryWanted(kind, detailsShown)) return "none";
  const e = summaries.get(k);
  if(e && e.ok) return "ok";
  return e || failed.s.has(k) || now < crumblessUntil || stuck ? "failed" : "pending";
}
/** What the strip and the tab are built from, for the symbol on the button. The chart meta counts
    only when it is that symbol's (mid-load it is still the previous one's). */
function source(now = Date.now()){
  const sym = state.symbol, k = K(sym);
  const meta = state.meta && K(state.meta.symbol) === k ? state.meta : null;
  const qe = quotes.get(k), se = summaries.get(k);
  const kind = instrumentKind(meta, qe?.q, sym);
  const pane = !meta && loadPaneShown(), pv = pane ? loadPaneView() : null;
  const stuck = pane && (!pv || K(pv.symbol) === k);
  return { sym, meta, quote: qe?.q || null, summary: se && se.ok ? se.data : null,
           quoteStatus: quoteStatus(k, now, stuck), summaryStatus: summaryStatus(k, kind, now, stuck), now, kind, stuck };
}
const crumbless = e => !!e && (e.status === 503 || e.status === 401);
function askQuote(sym){
  const k = K(sym);
  tried.q.set(k, Date.now()); keyStatsStats.quoteAsks++;
  const settled = markPending([sym]);
  fetchQuote([sym], { channel: "keyquote" }).finally(settled).then(a => {
    const at = Date.now(), fetched = answerAt(a, at), list = a.data?.quoteResponse?.result || [];
    for(const q of list) sessions.noteQuote(q, at, fetched);
    if(!list.some(q => q && K(q.symbol) === k)){ failed.q.add(k); }   // Yahoo has no quote for it
    noteQuotes(list, at, fetched);
    if(K(state.symbol) === k) renderKeyStats();
  }).catch(e => {
    // superseded by the next symbol's request on this channel: not an answer, so not a try either
    if(isAbortError(e)){ tried.q.delete(k); return; }
    failed.q.add(k);
    noteQuoteError(e, Date.now(), [k]);                 // item 13 fix round 2
    if(crumbless(e)) crumblessUntil = Date.now() + RETRY_MS;
    if(K(state.symbol) === k) renderKeyStats();
  });
}
function askSummary(sym, channel = "summary"){
  const k = K(sym);
  tried.s.set(k, Date.now()); keyStatsStats.summaryAsks++;
  fetchSummary(sym, SUMMARY_MODULES, { channel }).then(a => {
    // fix round 1: its age counts from now (summaryEntry), not from the server's fetch: the
    // server keeps a copy for an hour and answers every re-ask with the same fetch time
    const now = Date.now(), e = { ...summaryEntry(a, now, answerAt(a, now)), dataAt: dataTime(a, now) };
    summaries.set(k, e);
    if(e.ok) failed.s.delete(k); else failed.s.add(k);
    if(K(state.symbol) === k) renderKeyStats();
    tellSummary(k);
  }).catch(e => {
    if(isAbortError(e)){ tried.s.delete(k); return; }
    failed.s.add(k);
    // the data kept is as old as it was (item 33 fix round 1: dataAt)
    const had = summaries.get(k);
    summaries.set(k, had?.ok ? { data: had.data, at: Date.now(), ok: true, dataAt: had.dataAt ?? null } : { data: null, at: Date.now(), ok: false, dataAt: null });
    if(crumbless(e)) crumblessUntil = Date.now() + RETRY_MS;
    if(K(state.symbol) === k) renderKeyStats();
    tellSummary(k);                    // item 15: the Financials tab says "unavailable" instead of "Loading…"
  });
}
/* ---- item 16: the summary for other modules (the chart's earnings markers; item 15's tab) ---- */
/** The quoteSummary modules held for `sym` (the last good answer, any age), or null. */
export function heldSummary(sym){ const e = summaries.get(K(sym)); return e && e.ok ? e.data : null; }
/** Item 33 fix round 1: when Yahoo sent the modules held for `sym` (ms; a request that failed since, or
    a copy the server served stale, does not make them newer), or null (none, not known). */
export function heldSummaryAt(sym){ const e = summaries.get(K(sym)); return e && e.ok ? e.dataAt ?? null : null; }
/** Item 15: the summary's status for `sym` as the strip sees it: "ok" | "pending" | "failed" |
    "none" (not wanted for its kind). The listeners hear a failure too (onSummary). */
export function summaryStatusFor(sym){
  const k = K(sym), now = Date.now();
  const meta = state.meta && K(state.meta.symbol) === k ? state.meta : null;
  const kind = instrumentKind(meta, quotes.get(k)?.q, sym);
  const pane = !meta && loadPaneShown(), pv = pane ? loadPaneView() : null;
  return summaryStatus(k, kind, now, pane && (!pv || K(pv.symbol) === k));
}
/** Call fn(SYM) whenever a summary answer for SYM is kept, or a request for it failed (item 15;
    one listener per id). */
const listenerIds = new Map();
export function onSummary(fn, id = fn){
  const was = listenerIds.get(id); if(was) summaryListeners.delete(was);
  listenerIds.set(id, fn); summaryListeners.add(fn);
}
function tellSummary(k){ for(const fn of [...summaryListeners]){ try{ fn(k); }catch(e){ /* a listener must not break the strip */ } } }

/** Ask for what the symbol on screen still needs (a quote too old for its session, the summary). */
function ensure(){
  if(!started || (typeof document !== "undefined" && document.hidden)) return;
  const sym = state.symbol; if(!sym) return;
  const k = K(sym), now = Date.now();
  if(now < crumblessUntil) return;
  const src = source(now);
  // only once this symbol's chart is on screen: the load asks for its quote itself, and a
  // symbol whose chart never loads needs nothing; item 25: Yahoo has nothing for a FRED series
  if(!src.meta || src.kind === "fred") return;
  const st = sessions.session(sym, now)?.state;
  // the loader's delay quote in flight usually carries this symbol (it is asked with every load);
  // its answer comes here through noteQuotes and decides again. Item 13: so does the watchlist's
  // quote poll, which carries the chart symbol whenever its quote is due. Fix round 1: a quote
  // held for a symbol the watchlist's polls refresh (a member, or the chart symbol riding their
  // call: quote-store.js quoteCarried) is left to them, whatever its age: their cadence (the
  // polling setting's, plus one poll of the stream) can run past QUOTE_MAX_AGE, and a second call
  // between two polls would only repeat theirs. Without a quote held the strip asks as before.
  const held = quotes.get(k) || null, carried = !!held && quoteCarried(sym, now);
  if(!carried && !channelBusy("quote") && !quotePending(sym) && quoteDue(held, tried.q.get(k) ?? null, st, now)) askQuote(sym);
  if(summaryWanted(src.kind, detailsShown) && summaryDue(summaries.get(k) || null, tried.s.get(k) ?? null, now)) askSummary(sym);
  ensureCells(k, now);
}
/** Item 39 part 2: another layout cell's stock, ETF or fund (its earnings markers and dividends come from its summary,
    chart-events.js): its summary too, once its bars are on screen, on a channel of its own (the active chart's ask never
    aborts it), with the same age rules. */
function ensureCells(activeK, now){
  const act = activeChart();
  for(const c of charts()){
    const m = c.model, ck = K(m.meta?.symbol || "");
    if(c === act || !ck || ck === activeK || m.loadedSeq !== m.loadSeq || K(m.symbol) !== ck) continue;
    const kind = instrumentKind(m.meta, quotes.get(ck)?.q || null, ck);
    if(summaryWanted(kind, false) && summaryDue(summaries.get(ck) || null, tried.s.get(ck) ?? null, now)) askSummary(ck, "summary:" + ck);
  }
}
let ensureSym = null, settleTimer = null, soonTimer = null;
/** A new symbol waits SETTLE_MS (the switch may go on); the same symbol decides right after the
    current task, so a load's own delay quote (loader.js refreshDelay, started just after the quote
    block is painted) is already in flight and is not asked twice. */
function scheduleEnsure(){
  const sym = state.symbol;
  if(sym !== ensureSym){
    ensureSym = sym;
    if(settleTimer) clearTimeout(settleTimer);
    settleTimer = setTimeout(() => { settleTimer = null; if(state.symbol === sym) ensure(); }, SETTLE_MS);
    return;
  }
  if(settleTimer || soonTimer) return;
  soonTimer = setTimeout(() => { soonTimer = null; ensure(); }, 0);
}
/** Item 49's chart poll ran (loader.js refreshLive, also when it brought nothing new): the quote
    may be due (the after-hours line moves while the bars do not). */
export function keyStatsTick(){ if(started) scheduleEnsure(); }

/* ---------------- the strip ---------------- */
let stripSig = null, chipRefs = [];
function buildChip(c){
  const root = el("div", "ks-chip");
  root.dataset.k = c.id;
  const label = el("span", "ks-l");
  root.append(label);
  const parts = c.parts.map(p => {
    if(p.t === "bar"){
      const b = el("span", "ks-bar"); b.setAttribute("aria-hidden", "true");
      const mark = el("i"); b.append(mark);
      const sr = el("span", "sr-only", " to ");
      root.append(b, sr);
      return { p: "bar", mark };
    }
    const e = el("span", p.t === "tag" ? "ks-tag" : p.t === "s" ? "ks-s num" : "ks-v num");
    root.append(e);
    return { p: p.t, e };
  });
  return { root, label, parts };
}
function paintChip(ref, c){
  setText(ref.label, c.label);
  c.parts.forEach((p, i) => {
    const r = ref.parts[i];
    if(p.t === "bar"){
      const hide = p.pos == null;
      if(r.mark.hidden !== hide) r.mark.hidden = hide;
      const left = hide ? "" : (p.pos * 100).toFixed(1) + "%";
      if(r.mark.style.left !== left) r.mark.style.left = left;
      return;
    }
    setText(r.e, p.text ?? "");
    if(p.t === "s") setCls(r.e, "ks-s num" + (p.cls ? " " + p.cls : ""));
  });
  setTip(ref.root, c.tip || "");
}
function renderStrip(chips){
  const host = $("#ksChips"); if(!host) return;
  const sig = chips.map(c => c.id + ":" + c.parts.map(p => p.t).join("")).join("|");
  if(sig !== stripSig){
    stripSig = sig; keyStatsStats.rebuilds++;
    chipRefs = chips.map(buildChip);
    host.textContent = "";
    for(const r of chipRefs) host.append(r.root);
  }
  chips.forEach((c, i) => paintChip(chipRefs[i], c));
}
let extKey = null;
function renderExt(src){
  // the extended-hours line under the price (item 43's hook): only for the quote of the symbol shown,
  // and (fix round 1) only once that symbol's chart meta is on screen: mid-load the price above it
  // and the meta that sets the time's zone are still the previous symbol's (after BTC-USD, AAPL's
  // 16:32 New York read 21:32, and stayed so: the line is written again only when it changes).
  // Item 13 fix round 2: only while that quote speaks (quote-store.js quoteSpeaks: while quotes are
  // unavailable, a quote fetched before then for 15 min), the rule of the chart symbol's watchlist
  // row, so an old session's after-hours line never stays under a new session's price
  const info = src.meta && src.quote && K(src.quote.symbol) === K(src.sym) && quoteSpeaks(heldQuote(src.sym), src.now)
    ? extInfo(src.quote) : null;
  const key = info ? JSON.stringify(info) : "";
  if(key === extKey) return;
  extKey = key;
  setExtendedLine(info);
}

/** Paint the strip (and the Details tab while it is shown) from what is known now. Called with
    every quote repaint (loader.js: a load, a cached paint, a live tick), on a symbol change and when
    a quote or the summary arrives. */
export function renderKeyStats(){
  if(!started) return;
  keyStatsStats.renders++;
  const src = source();
  renderStrip(stripChips(src));
  renderExt(src);
  if(detailsShown) renderDetails(src);
  scheduleEnsure();
}

/* ---------------- the Details tab ---------------- */
let dt = null;                 // {name, sub, note, groups, scroll}
let detailsSig = null, detailRefs = new Map(), descOpen = false, descSym = null;
let descRO = null;             // fix round 2: watches the description's box (a narrower sidebar wraps it to more lines)
function mountDetails(panel){
  panel.classList.add("dt-tab");
  const head = el("div", "dt-head"); head.append(el("span", "t", "Details"));
  const scroll = el("div", "dt-scroll");
  const title = el("div", "dt-title");
  const name = el("b", "dt-name"), sub = el("span", "dt-sub");
  title.append(name, sub);
  const note = el("p", "dt-note"); note.setAttribute("role", "status"); note.hidden = true;
  const groups = el("div", "dt-groups");
  // item 23: other modules' sections (registerDetailsSection), before or after the groups
  const pre = el("div", "dt-pre"), post = el("div", "dt-post");
  scroll.append(title, note, pre, groups, post);
  panel.append(head, scroll);
  dt = { name, sub, note, groups, scroll, pre, post };
  mountExtras();
}

/* ---- item 23: sections other modules add to the Details tab ----
   registerDetailsSection({id, order, where: "before" | "after", mount(host), paint(src), onShow()}): `host`
   is the section's own element, placed before the groups (where "before", the default: right
   under the name and the note) or after them, in `order`. mount(host) runs once the tab exists;
   paint(src) runs with every Details repaint (src as the strip's: {sym, meta, quote, summary,
   kind, now, ...}), so it must write compare-first. The groups' rebuilds never touch these hosts.
   Item 24: onShow() runs each time the tab comes into view, before its repaint. */
const extraSections = [];
export function registerDetailsSection(s){
  if(!s || !s.id) return;
  // one per id: a second registration replaces the first (its host leaves the tab)
  const i = extraSections.findIndex(x => x.id === s.id);
  if(i >= 0){ extraSections[i].host?.remove(); extraSections.splice(i, 1); }
  extraSections.push({ order: 100, where: "before", ...s, host: null });
  extraSections.sort((a, b) => a.order - b.order);
  if(dt) mountExtras();
}
function mountExtras(){
  if(!dt) return;
  for(const s of extraSections){
    if(!s.host){
      s.host = el("div", "dt-extra"); s.host.dataset.x = s.id;
      try{ s.mount?.(s.host); }catch(e){ /* a section must not break the tab */ }
    }
    (s.where === "after" ? dt.post : dt.pre).append(s.host);     // in order (append moves a host already there)
  }
}
/** Is the Details tab shown now (item 23: what a section's data is asked for)? */
export const detailsVisible = () => detailsShown;
function buildDetails(model){
  keyStatsStats.detailRebuilds++;
  detailRefs = new Map();
  if(descRO){ descRO.disconnect(); descRO = null; }
  dt.groups.textContent = "";
  for(const g of model.groups){
    const sec = el("section", "dt-group"); sec.dataset.g = g.id;
    const h = el("h3", null, g.title); h.id = "dtH-" + g.id;
    sec.setAttribute("aria-labelledby", h.id);
    const dl = el("dl", "dt-rows");
    for(const r of g.rows){
      const row = el("div", "dt-row"), dtl = el("dt"), dd = el("dd", "num");
      row.append(dtl, dd); dl.append(row);
      detailRefs.set(g.id + "/" + r.id, { row, dt: dtl, dd });
    }
    sec.append(h);
    if(g.rows.length) sec.append(dl);
    if(g.id === "profile" && model.profile){
      const p = model.profile;
      if(p.website){
        const wl = el("dl", "dt-rows"), row = el("div", "dt-row"), d1 = el("dt", null, "Website"), d2 = el("dd");
        const a = el("a", "dt-link"); a.target = "_blank"; a.rel = "noopener noreferrer";
        d2.append(a); row.append(d1, d2); wl.append(row); sec.append(wl);
        detailRefs.set("profile/website", { a });
      }
      if(p.description){
        const d = el("p", "dt-desc"); d.id = "dtDesc";
        const more = el("button", "dt-more", "More"); more.type = "button";
        more.setAttribute("aria-controls", d.id); more.setAttribute("aria-expanded", "false"); more.hidden = true;
        // measured at once: "Less" on a text that now fits (opened narrow, the sidebar widened since)
        // keeps the same box size, so the observer would not report it and a dead "More" would stay
        more.addEventListener("click", () => { descOpen = !descOpen; paintDesc(); measureDesc(); });
        sec.append(d, more);
        detailRefs.set("profile/desc", { d, more });
        // fix round 2: measured again whenever its box changes size (the sidebar dragged narrower or
        // wider, a window resize that changes the sidebar's presentation, the tab shown after being
        // hidden, the text opened or closed), not only when its text changes
        if(typeof ResizeObserver === "function"){ descRO = new ResizeObserver(measureDesc); descRO.observe(d); }
      }
    }
    dt.groups.append(sec);
  }
}
function paintDesc(){
  const r = detailRefs.get("profile/desc"); if(!r) return;
  r.d.classList.toggle("open", descOpen);
  setText(r.more, descOpen ? "Less" : "More");
  const ex = descOpen ? "true" : "false";
  if(r.more.getAttribute("aria-expanded") !== ex) r.more.setAttribute("aria-expanded", ex);
  // its own name (the top bar's "More" button is another thing); it keeps the visible word
  const name = descOpen ? "Less of the description" : "More of the description";
  if(r.more.getAttribute("aria-label") !== name) r.more.setAttribute("aria-label", name);
}
/** "More" only when the description is longer than its four clamped lines (or while it is open). */
function measureDesc(){
  const r = detailRefs.get("profile/desc"); if(!r) return;
  const over = !!r.d.isConnected && (r.d.scrollHeight || 0) > (r.d.clientHeight || 0) + 1;
  const hide = !(over || descOpen);
  if(r.more.hidden !== hide) r.more.hidden = hide;
}
function renderDetails(src){
  if(!dt) return;
  const model = detailsModel(src);
  const sig = [src.sym, model.kind, model.groups.map(g => g.id + ":" + g.rows.map(r => r.id).join(",")).join("|"),
               model.profile ? `${!!model.profile.website}${!!model.profile.description}` : "-"].join("#");
  if(sig !== detailsSig){
    const sameSym = detailsSig != null && detailsSig.split("#")[0] === src.sym;
    detailsSig = sig;
    buildDetails(model);
    if(!sameSym && dt.scroll.scrollTop) dt.scroll.scrollTop = 0;
  }
  setText(dt.name, model.title);
  setText(dt.sub, model.sub);
  if(dt.note.hidden !== !model.note) dt.note.hidden = !model.note;
  setText(dt.note, model.note);
  for(const g of model.groups) for(const r of g.rows){
    const ref = detailRefs.get(g.id + "/" + r.id); if(!ref) continue;
    setText(ref.dt, r.label); setText(ref.dd, r.value); setTip(ref.row, r.tip);
  }
  const p = model.profile;
  const w = detailRefs.get("profile/website");
  if(w && p?.website){ if(w.a.getAttribute("href") !== p.website) w.a.setAttribute("href", p.website); setText(w.a, p.websiteText); }
  const d = detailRefs.get("profile/desc");
  if(d && p?.description){
    if(descSym !== src.sym){ descSym = src.sym; descOpen = false; }
    const changed = d.d.textContent !== p.description;
    setText(d.d, p.description);
    paintDesc();
    // a new text in the same box may not change its (clamped) size, so the observer would not see it
    if(changed) requestAnimationFrame(measureDesc);
  }
  for(const s of extraSections) if(s.host){ try{ s.paint?.(src); }catch(e){ /* item 23: a section must not break the tab */ } }
}

/* ---------------- wiring ---------------- */
const DETAILS_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/></svg>';
/** Register the Details tab and wire the strip (main.js boot, before initSidebar). */
export function initKeyStats(){
  if(started) return;
  started = true;
  detailsTab = registerSidebarTab({
    id: "details", label: "Details", icon: DETAILS_ICON, order: 10,
    mount: mountDetails,
    onShow(){
      detailsShown = true;
      for(const s of extraSections){ try{ s.onShow?.(); }catch(e){ /* item 24: a section must not break the tab */ } }
      renderKeyStats();
    },
    onHide(){ detailsShown = false; },
  });
  $("#ksMore")?.addEventListener("click", () => selectTab("details"));
  renderKeyStats();
}
/** The figures on screen now (tests, the checker). */
export const keyStatsInfo = () => ({ ...source(), chips: stripChips(source()).map(c => c.id), detailsShown,
  quoteAt: quotes.get(K(state.symbol))?.at ?? null, summaryAt: summaries.get(K(state.symbol))?.at ?? null,
  summaryFetchedAt: summaries.get(K(state.symbol))?.fetched ?? null, crumblessUntil });
/** Tests: forget everything (a fresh page). */
export function resetKeyStatsForTests(){
  clearQuotes(); summaries.clear(); tried.q.clear(); tried.s.clear(); failed.q.clear(); failed.s.clear();
  crumblessUntil = 0; started = false; detailsShown = false; detailsTab = null; dt = null;
  detailsSig = null; detailRefs = new Map(); descOpen = false; descSym = null;
  for(const s of extraSections) s.host = null;      // item 23: mounted again with the next tab
  if(descRO){ descRO.disconnect(); descRO = null; }
  stripSig = null; chipRefs = []; extKey = null; ensureSym = null;
  if(settleTimer){ clearTimeout(settleTimer); settleTimer = null; }
  if(soonTimer){ clearTimeout(soonTimer); soonTimer = null; }
  for(const k of Object.keys(keyStatsStats)) keyStatsStats[k] = 0;
}
