/* ---------------- item 24: the options snapshot ----------------
   A section of the Details tab (keystats.js registerDetailsSection, after the groups) for a stock or an ETF
   that has options: the nearest four expirations, and for the one chosen the at-the-money straddle, the
   implied move (± dollars and percent) and range, the ATM implied volatility, the put/call ratios of open
   interest and volume, the max-pain strike, and a chain table (ten strikes either side of the price; "Show
   chain"). A switch draws the implied move on the chart, off by default (the setting optMove): a hatched band
   from the last bar out to the expiry's close (chart.js setMove; no drawing, never saved with them), in the
   chart image as everything the library draws. The figures and their conventions: options-model.js.
   Information only: nothing here trades.
   Data: /api/options (item 8; needs the crumb; the server keeps an answer 60 s) on the "options" channel (not a
   feed stream: never moves the pill). Asked only for a stock or an ETF whose chart is on screen, only while the
   Details tab is shown, once the symbol has stayed SETTLE_MS; again when another expiration is chosen, when
   Refresh is pressed, and when the section comes into view (its tab, or the page) with a snapshot older than
   FRESH_MS. Never by a timer. A failure (an answer that cannot be read is one) is asked again after RETRY_MS at
   the earliest, riding a repaint of the tab. Without a crumb, and for a symbol without options (asked again when
   it comes into view NONE_MS later), the section is hidden. Held per symbol for the session. Every network
   string reaches the page through textContent. */
import { state } from "./state.js";
import { fetchOptions, isAbortError } from "./api.js";
import { isFeedFailure } from "./staleness.js";
import { dataTime, sessions } from "./market.js";
import { activeChart, charts, forEachChart } from "./chart-instance.js";   // item 39: each chart draws its symbol's band
import { redrawDrawings } from "./drawings.js";
import { registerDetailsSection, detailsVisible, renderKeyStats } from "./keystats.js";
import { heldQuote } from "./quote-store.js";
import { instrumentKind } from "./keystats-model.js";
import { isQuoteless } from "./userdata.js";
import { normPrefs } from "./prefs.js";
import { setPref } from "./toolbar.js";
import { pricePrec, groupsDigits, fmtDay, fmtPrice } from "./format.js";
import { zoneFor, hhmmText, zoneAbbrev } from "./timezone.js";
import { setTip } from "./tooltip.js";
import { parseChain, chainFigures, nearest, shownExpiry, optionsWanted, optionsDue, optionsModel, chainTable, moveBand, openedSince,
         sourceText, EXPIRIES, SETTLE_MS, RETRY_MS } from "./options-model.js";

const K = s => String(s ?? "").trim().toUpperCase();
const pageHidden = () => typeof document !== "undefined" && !!document.hidden;
const bandOn = () => !!normPrefs(state.prefs).optMove;
const ENTRIES_MAX = 60;
/** SYM -> {expiries: [s] | null (not answered), off, chosen, chains: Map(expiry -> {chain, figures, at (fetched, ms)}),
    tried, inflight, asking, failed: "first" | expiry | "crumb" | null, token} */
const entries = new Map();
let started = false, crumblessUntil = 0;
/** Measurement hook (tests, the checker): requests asked, bands sent to the chart, text writes, tables built. */
export const optionsStats = { asks: 0, sent: 0, writes: 0, tables: 0 };

/** Item 39: the active chart's model (the chart symbol the Details tab follows; the page's state before there is one). */
const am = () => activeChart()?.model ?? state;
/** The symbol whose bars chart model `m` shows (their meta's; mid-load still the previous one's). */
const shownSymbol = (m = am()) => K(m.meta?.symbol || m.symbol);
/** The meta of a chart showing `sym` (any chart on the page), or null. */
const metaOf = sym => charts().map(c => c.model.meta).find(x => x && K(x.symbol) === sym)
                   ?? (state.meta && K(state.meta.symbol) === sym ? state.meta : null);
/** The kind of `sym` once its chart meta is on screen (null before: nothing is asked then). */
function kindOf(sym){
  const meta = metaOf(sym);
  return meta ? instrumentKind(meta, heldQuote(sym)?.q || null, sym) : null;
}

/* ---------------- the chart symbol, once it has settled (as insights.js) ---------------- */
let settleSym = null, settledSym = null, settleTimer = null;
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
      ensure();
    }, SETTLE_MS);
  }
  return null;
}

/* ---------------- asking ---------------- */
function trim(){
  const keep = new Set([K(am().symbol), shownSymbol(), ...charts().map(c => shownSymbol(c.model))]);
  for(const k of entries.keys()){ if(entries.size <= ENTRIES_MAX) break; if(!keep.has(k) && !entries.get(k).inflight) entries.delete(k); }
}
const blank = () => ({ expiries: null, off: 0, chosen: null, chains: new Map(), tried: null, inflight: false, asking: null, failed: null, token: null });
/** One request: the chain of expiration `date` (s; null: the nearest). It takes the place of one still out. */
function ask(sym, date){
  let e = entries.get(sym);
  if(!e){ e = blank(); entries.set(sym, e); trim(); }
  const token = e.token = {}, was = e.tried;
  e.inflight = true; e.asking = date; e.tried = Date.now();
  optionsStats.asks++;
  return fetchOptions(sym, date, { channel: "options" }).then(a => {
    const now = Date.now(), c = parseChain(a?.data);
    if(!c || !c.expiries.length){
      // an answer without expirations: no options at all. A list held from before stays (the chain asked for has
      // failed), and what cannot be read has failed too
      if(!c || e.expiries?.length) e.failed = date ?? "first"; else { e.expiries = []; e.failed = null; }
      return;
    }
    e.expiries = c.expiries; e.off = c.off;
    if(c.expiry != null) e.chains.set(c.expiry, { chain: c, figures: chainFigures(c), at: dataTime(a, now) ?? now });
    for(const k of e.chains.keys()) if(!c.expiries.includes(k)) e.chains.delete(k);
    // Yahoo sent another expiration than the one asked for: that one is not to be had now
    e.failed = date != null && c.expiry !== date ? date : null;
  }).catch(err => {
    if(isAbortError(err)){ if(e.token === token) e.tried = was; return; }     // superseded: not a try
    if(err?.status === 503 || err?.status === 401){ crumblessUntil = Date.now() + RETRY_MS; e.failed = "crumb"; }
    else if(isFeedFailure(err) || e.expiries?.length) e.failed = date ?? "first";
    else { e.expiries = []; e.failed = null; }                                // refused: no options
  }).finally(() => {
    if(e.token === token){ e.inflight = false; e.asking = null; }
    changed(sym);
    settleReveal(sym);
  });
}
let visited = null;           // the symbol the section has come into view with
/** Ask for what the section needs now (see the header). */
function ensure(){
  if(!started || pageHidden() || !detailsVisible()) return;
  const sym = settled();
  if(!sym) return;
  const kind = kindOf(sym), now = Date.now();
  if(!kind || now < crumblessUntil) return;
  const visit = visited !== sym;
  visited = sym;
  if(!optionsWanted({ kind, ratio: isQuoteless(sym) })) return;
  const due = optionsDue(entries.get(sym) || null, now, { visit });
  if(due) ask(sym, due.date);
}
/** An answer (or a failure) for `sym` was kept: the section and the band follow. */
function changed(sym){
  if(sym === K(am().symbol) && detailsVisible()) renderKeyStats();
  else if(charts().some(c => sym === shownSymbol(c.model))) syncBand();
}
/** The view moves for the band only as the answer to what the user just did: not for one drawn later. */
const settleReveal = sym => { if(reveal === sym && !entries.get(sym)?.inflight) reveal = null; };
/** Another expiration. */
function choose(expiry){
  const sym = K(am().symbol), e = entries.get(sym);
  if(!e?.expiries?.includes(expiry) || (e.chosen === expiry && shownExpiry(e, Date.now()) === expiry)) return;
  e.chosen = expiry;
  reveal = bandOn() ? sym : null;
  const held = e.chains.get(expiry), now = Date.now();
  if(e.inflight && e.asking !== expiry && !held) ask(sym, expiry);            // in the place of the one out
  else if(!e.inflight){ const due = optionsDue({ ...e, failed: null }, now, { visit: true }); if(due) ask(sym, due.date); }
  renderKeyStats();
  settleReveal(sym);
}
function refresh(){
  const sym = K(am().symbol), e = entries.get(sym);
  if(!e || e.inflight) return;
  ask(sym, e.expiries ? shownExpiry(e, Date.now()) : null);
  renderKeyStats();
}

/** The start (ms) of the regular session on the chart's meta, or null. */
const openOf = sym => { const s = metaOf(sym)?.currentTradingPeriod?.regular?.start; return Number.isFinite(s) ? s * 1000 : null; };
/* ---------------- the chart's band ---------------- */
/** When a chain was fetched, short, in the zone the chart's times are in: "09:35", on another day "Nov 24 09:35". */
function stampOf(at, sym, now){
  const zone = zoneFor(state.timezone, metaOf(sym)), day = fmtDay(at / 1000, { zone });
  return (day === fmtDay(now / 1000, { zone }) ? "" : day + " ") + hhmmText(at / 1000, zone);
}
/** What the chart draws for the symbol on screen: moveBand's answer, or null (the switch is off, no data). */
function bandFor(sym, now = Date.now()){
  const e = entries.get(sym), x = e?.expiries?.length ? shownExpiry(e, now) : null, c = x == null ? null : e.chains.get(x);
  if(!c) return null;
  return moveBand({ ...c, now, open: openOf(sym), stamp: stampOf(c.at, sym, now) });
}
let reveal = null;                     // reveal: the symbol whose band the user just asked for: its end is brought into view (on the active chart)
/* Item 39: what this module keeps for one chart: the band last handed to it. */
const LAYER = Symbol("options");
const my = inst => inst.layer(LAYER, () => ({ sentKey: "" }));
/** Chart `inst`'s band of the symbol on its screen (when it differs from what it has). */
function syncBandOf(inst){
  const sym = shownSymbol(inst.model), b = bandOn() ? bandFor(sym) : null, spec = b && !b.why ? b : null;
  const key = spec ? sym + "|" + JSON.stringify(spec) : "", L = my(inst);
  if(key !== L.sentKey){
    L.sentKey = key; optionsStats.sent++;
    if(inst.view.setMove(sym, spec)) redrawSoon(inst);
  }
  if(spec && reveal === sym && inst === activeChart()){ reveal = null; if(inst.view.revealMove()) redrawSoon(inst); }
}
function syncBand(){
  if(!started) return;
  forEachChart(syncBandOf);
}
/* the band enters the auto-scale: what is drawn from its coordinates follows once the library has re-fitted */
const redrawSoon = inst => {
  if(typeof requestAnimationFrame === "function") requestAnimationFrame(() => requestAnimationFrame(() => redrawDrawings(inst)));
};
/** The loader's repaints: the band follows the bars on screen (nothing is asked from here). */
export function optionsTick(){ syncBand(); }
/** A setting changed (toolbar.js applyPrefs: here or in another tab), or the display time zone. */
export function optionsPrefsChanged(changed){
  if(!started || !changed) return;
  if(!changed.some(k => k === "optMove" || k === "timezone")) return;
  syncBand();
  if(detailsVisible()) renderKeyStats();
}

/* ---------------- the section ---------------- */
let dom = null, tableSig = "", chainOpen = false, side = "call";
const setText = (el, t) => { if(el && el.textContent !== t){ el.textContent = t; optionsStats.writes++; } };
const setHidden = (el, h) => { if(el && el.hidden !== h) el.hidden = h; };
const setAttr = (el, k, v) => { if(el && el.getAttribute(k) !== v) el.setAttribute(k, v); };
const mk = (tag, cls, text) => { const e = document.createElement(tag); if(cls) e.className = cls; if(text != null) e.textContent = text; return e; };
const mkBtn = (cls, text, run) => { const b = mk("button", cls, text); b.type = "button"; b.addEventListener("click", run); return b; };
const SIDES = [["call", "Calls"], ["put", "Puts"]];
const COLUMNS = ["Strike", "Bid", "Ask", "Last", "IV", "OI", "Vol"];
const COL_TIPS = { IV: "Implied volatility, from a live quote only", OI: "Open interest", Vol: "Volume of the latest session", Last: "Last trade of the latest session" };
function mountSection(host){
  const sec = mk("section", "dt-group dt-options"); sec.dataset.g = "options"; sec.hidden = true;
  const h = mk("h3", null, "Options"); h.id = "dtH-options";
  sec.setAttribute("aria-labelledby", h.id);
  const head = mk("div", "pf-gh"), again = mkBtn("dt-more op-again", "Refresh", refresh);
  again.setAttribute("aria-label", "Refresh the options");
  head.append(h, again);
  const exps = mk("div", "pf-win op-exps"); exps.setAttribute("role", "group"); exps.setAttribute("aria-label", "Expiration");
  const expBtns = [];
  for(let i = 0; i < EXPIRIES; i++){
    const b = mkBtn("pf-wbtn num", "", () => choose(b._exp));
    b.setAttribute("aria-pressed", "false"); b._exp = null; b.hidden = true;
    exps.append(b); expBtns.push(b);
  }
  const when = mk("p", "op-when"), note = mk("p", "op-note"), closed = mk("p", "op-closed");
  note.setAttribute("role", "status");
  const dl = mk("dl", "dt-rows op-rows"), rows = new Map();
  for(const r of optionsModel({ expiries: [], off: 0, expiry: null, now: 0 }).rows){
    const row = mk("div", "dt-row"), d1 = mk("dt", null, r.label), d2 = mk("dd", "num");
    row.dataset.r = r.id; row.append(d1, d2); dl.append(row);
    rows.set(r.id, { row, dt: d1, dd: d2 });
  }
  const check = mk("label", "set-chk op-check"), box = mk("input"); box.type = "checkbox";
  box.addEventListener("change", () => {
    const sym = K(am().symbol);
    reveal = box.checked ? sym : null;
    setPref("optMove", !!box.checked);
    settleReveal(sym);
  });
  check.append(box, mk("span", null, "Show the implied range on the chart"));
  const why = mk("p", "op-note op-why");
  const toggle = mkBtn("dt-more op-toggle", "Show chain", () => { chainOpen = !chainOpen; renderKeyStats(); });
  toggle.setAttribute("aria-controls", "opChain"); toggle.setAttribute("aria-expanded", "false");
  const chain = mk("div", "op-chain"); chain.id = "opChain"; chain.hidden = true;
  const sides = mk("div", "pf-win op-sides"); sides.setAttribute("role", "group"); sides.setAttribute("aria-label", "Side");
  const sideBtns = new Map();
  for(const [id, label] of SIDES){
    const b = mkBtn("pf-wbtn", label, () => { side = id; renderKeyStats(); });
    b.setAttribute("aria-pressed", "false"); sides.append(b); sideBtns.set(id, b);
  }
  const wrap = mk("div", "op-wrap"); wrap.setAttribute("role", "region"); wrap.tabIndex = 0;
  const table = mk("table", "op-table"), cap = mk("caption", "sr-only"), thead = mk("thead"), tr = mk("tr"), tbody = mk("tbody");
  for(const c of COLUMNS){
    const th = mk("th", null, c); th.setAttribute("scope", "col");
    if(COL_TIPS[c]){ setTip(th, COL_TIPS[c]); th.setAttribute("aria-label", COL_TIPS[c]); }
    tr.append(th);
  }
  thead.append(tr); table.append(cap, thead, tbody); wrap.append(table);
  chain.append(sides, wrap);
  const src = mk("p", "ol-src op-src");
  sec.append(head, exps, when, note, closed, dl, check, why, toggle, chain, src);
  host.append(sec);
  dom = { sec, again, exps, expBtns, when, note, closed, rows, dl, check, box, why, toggle, chain, sides, sideBtns, wrap, cap, tbody, src };
  tableSig = "";
}
function paintChain(sym, c, prec){
  setHidden(dom.toggle, !c);
  setText(dom.toggle, chainOpen ? "Hide chain" : "Show chain");
  setAttr(dom.toggle, "aria-expanded", chainOpen ? "true" : "false");
  const open = chainOpen && !!c;
  setHidden(dom.chain, !open);
  if(!open) return;
  for(const [id, b] of dom.sideBtns) setAttr(b, "aria-pressed", id === side ? "true" : "false");
  const sig = [sym, c.chain.expiry, c.at, side, prec, groupsDigits()].join("|");
  if(sig === tableSig) return;
  tableSig = sig; optionsStats.tables++;
  const word = side === "call" ? "Calls" : "Puts", day = fmtDay(c.chain.expiry), t = chainTable(c.chain, c.figures, side);
  setText(dom.cap, `${word} expiring ${day}, by strike`);
  setAttr(dom.wrap, "aria-label", `${word} expiring ${day}`);
  dom.tbody.textContent = "";
  const spotRow = () => {
    const r = mk("tr", "op-spot"), d = mk("td", "num", `Price ${fmtPrice(c.chain.spot, prec)}`);
    d.setAttribute("colspan", String(COLUMNS.length)); r.append(d);
    return r;
  };
  t.rows.forEach((r, i) => {
    if(i === t.spotAfter) dom.tbody.append(spotRow());
    const row = mk("tr", r.atm ? "op-atm" : null), k = mk("th", "num", r.strike); k.setAttribute("scope", "row");
    row.append(k, ...r.cells.map(v => mk("td", "num", v)));
    dom.tbody.append(row);
  });
  if(t.rows.length && t.spotAfter === t.rows.length) dom.tbody.append(spotRow());
}
/** keystats.js renderDetails: paint the section for the symbol on the button (compare-first). */
function paintSection(src){
  if(!dom) return;
  const sym = K(src.sym);
  ensure();
  syncBand();
  const e = entries.get(sym) || null, meta = src.meta || null, now = Date.now();
  const list = e?.expiries?.length ? nearest(e.expiries, e.off, now) : [];
  // a failure with nothing held says so (not a missing crumb: hidden); the first answer is waited for unseen
  const lost = !!e && !e.expiries && e.failed != null && e.failed !== "crumb";
  const show = !!meta && optionsWanted({ kind: src.kind, ratio: isQuoteless(sym) }) && (list.length > 0 || lost);
  setHidden(dom.sec, !show);
  if(!show) return;
  const prec = pricePrec(meta.regularMarketPrice, meta.priceHint);
  const x = list.length ? shownExpiry(e, now) : null, c = x == null ? null : e.chains.get(x) || null;
  const m = optionsModel({ expiries: list, off: e.off, expiry: x, chain: c?.chain || null, figures: c?.figures || null, now, prec,
                           opened: !!c && openedSince(c.at, openOf(sym), now), session: sessions.sessionOfMeta(meta, now)?.state ?? null });
  dom.expBtns.forEach((b, i) => {
    const it = m.exps[i] || null;
    setHidden(b, !it);
    b._exp = it ? it.id : null;
    if(!it) return;
    setText(b, it.label); setTip(b, it.tip); setAttr(b, "aria-pressed", it.on ? "true" : "false");
  });
  setHidden(dom.exps, !m.exps.length);
  setText(dom.when, m.when); setHidden(dom.when, !m.when);
  const busy = e.inflight && (!c || e.asking === x);
  const note = busy ? (c ? "Refreshing…" : "Loading…") : lost ? "The option chain could not be loaded. Refresh tries again."
    : e.failed == null || x == null ? "" : !c ? "This expiration could not be loaded. Refresh tries again." : e.failed === x || e.failed === "crumb" ? "The last refresh failed: these are the figures from before." : "";
  setText(dom.note, note); setHidden(dom.note, !note);
  setAttr(dom.sec, "aria-busy", busy ? "true" : "false");
  setText(dom.closed, m.closed); setHidden(dom.closed, !m.closed);
  setHidden(dom.dl, !list.length); setHidden(dom.check, !list.length);
  for(const r of m.rows){ const ref = dom.rows.get(r.id); setText(ref.dt, r.label); setText(ref.dd, r.value); setTip(ref.row, r.tip); }
  if(dom.box.checked !== bandOn()) dom.box.checked = bandOn();
  const why = bandOn() && sym === shownSymbol() ? bandFor(sym, now)?.why || "" : "";
  setText(dom.why, why); setHidden(dom.why, !why);
  paintChain(sym, c, prec);
  const zone = zoneFor(state.timezone, meta);
  setText(dom.src, c ? sourceText(`${fmtDay(c.at / 1000, { zone })} ${hhmmText(c.at / 1000, zone)} ${zoneAbbrev(zone, c.at)}`) : sourceText(""));
}

/** Boot (main.js, after initKeyStats and before initSidebar). */
export function initOptions(){
  if(started) return;
  started = true;
  registerDetailsSection({ id: "options", order: 10, where: "after", mount: mountSection, paint: paintSection, onShow(){ visited = null; } });
  // nothing is asked while the page is hidden; seen again, the section has come into view again
  if(typeof document !== "undefined" && typeof document.addEventListener === "function")
    document.addEventListener("visibilitychange", () => { if(started && !pageHidden()){ visited = null; ensure(); syncBand(); } });
}
/** What is held and shown now (tests, the checker). */
export const optionsInfo = (sym = K(am().symbol)) => {
  const e = entries.get(K(sym)), now = Date.now(), x = e?.expiries?.length ? shownExpiry(e, now) : null, c = x == null ? null : e.chains.get(x) || null;
  return { sym: K(sym), expiries: e?.expiries ?? null, shown: x, at: c?.at ?? null, figures: c?.figures ?? null, chains: e ? [...e.chains.keys()] : [],
           inflight: !!e?.inflight, failed: e?.failed ?? null, crumblessUntil, band: bandFor(K(sym)), sectionShown: !!dom && !dom.sec.hidden, settled: settledSym };
};
/** Tests: forget everything (a fresh page). */
export function resetOptionsForTests(){
  entries.clear(); started = false; crumblessUntil = 0; dom = null; tableSig = ""; chainOpen = false; side = "call"; forEachChart(inst => { my(inst).sentKey = ""; }); reveal = null; visited = null;
  settleSym = null; settledSym = null;
  if(settleTimer){ clearTimeout(settleTimer); settleTimer = null; }
  for(const k of Object.keys(optionsStats)) optionsStats[k] = 0;
}
