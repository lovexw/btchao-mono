/* ---------------- quote block in the top bar ----------------
   Item 43: the price in a larger weight; the change as a tinted pill (the up/down colour at 15%
   behind its text colour); a session badge with a dot (Open / Pre / After / Closed, from item 49's
   classification, the full wording in its tooltip); an extended-hours line under the price, empty
   until item 12 fills it from the quote feed (setExtendedLine); the "as of" time of the last price
   on hover, in the display time zone. The symbol button's exchange and type badges come from the
   same meta. Every element but the price, the change and the badge is optional (the test pages
   have none), and each is written only when its text changes. */
import { $ } from "./dom.js";
import { state } from "./state.js";
import { fmtPrice, figuresChange, changeTone, quoteFigures } from "./format.js";
import { lastObs, prevObs } from "./fred-model.js";     // item 25
import { parseFred } from "./userdata.js";
import { classifySession, infoFromMeta, sessions } from "./market.js";
import { sourceNow } from "./clock.js";                    // final audit A3
import { symbolBadges, sessionBadge, extLine } from "./topbar-model.js";
import { zoneFor, asOfText, hhmmText } from "./timezone.js";
import { setTip } from "./tooltip.js";
import { heldQuote } from "./quote-store.js";

let lastShownPrice = null, flashAlt = false;
export function resetLastShownPrice(){ lastShownPrice = null; }

const setText = (el, t) => { if(el && el.textContent !== t) el.textContent = t; };
// item 46: the custom tooltip (data-tip) instead of a title attribute
const setTitle = (el, t) => setTip(el, t);

/** Item 13: the figures the header shows (and the chart symbol's watchlist row with it): the chart
    meta and the v7 quote held for the symbol, whichever is newer (format.js quoteFigures). */
// item 18: the range LOADED (the meta's own: a span such as "2d"), not the window in view: chartPreviousClose is the
// close before the loaded range, a day reference only when that range is one day
export const headerFigures = () => quoteFigures(state.meta || {}, state.candles, state.meta?.range ?? null, heldQuote(state.symbol)?.q || null);
export function renderQuote(){
  const m = state.meta || {};
  renderSymbolBadges();
  const q = headerFigures();
  if(!q) return;
  const { price, abs, prec } = q;
  const el = $("#qPrice");
  el.textContent = fmtPrice(price, prec);
  const cls = changeTone(m, abs, prec);
  el.className = "num " + cls;
  if(lastShownPrice!=null && price!==lastShownPrice){
    // item 49: alternate between two identical animations (flash-up / flash-up2): a new animation
    // name restarts the flash without forcing a synchronous layout (`void el.offsetWidth` cost
    // about 1 ms of every live tick)
    flashAlt = !flashAlt;
    el.classList.add((price>lastShownPrice ? "flash-up" : "flash-dn") + (flashAlt ? "2" : ""));
  }
  lastShownPrice = price;
  const chg = $("#qChg");
  // item 46: the change and the percent in their own spans, so a phone can show the percent alone
  // (app.css); the text read is the same "+1.20 (+0.44%)"
  const txt = figuresChange(m, q), cut = txt.indexOf(" (");        // item 25: "-0.12 pp" for a rate of FRED's
  if(chg.textContent !== txt){
    chg.textContent = "";
    if(cut > 0){
      const a = document.createElement("span"); a.className = "abs"; a.textContent = txt.slice(0, cut + 1);
      const p = document.createElement("span"); p.className = "pct"; p.textContent = txt.slice(cut + 1);
      chg.append(a, p);
    } else chg.textContent = txt;
  }
  // item 43: a tinted pill (app.css .chg-pill.up / .down); empty when the change is not known
  chg.className = "num chg-pill " + (abs == null ? "none" : cls);
  renderMarketState();
  renderAsOf();
  document.title = `${fmtPrice(price,prec)} ${{ up: "▲ ", down: "▼ ", flat: "" }[cls]}${state.symbol} · ChartDesk`;
}
/** Item 39 part 2 fix round 2: the active chart has none of its own view's bars on screen (a layout cell whose load
    failed, or one whose load is still out, just made the active one): the header shows nothing of another chart's
    (the cell left's price, change, session word, "as of" and the tab's title stayed beside this one's symbol): the
    price "—" (the markup's, as before a first load), no change, no session word, the title the symbol's. Its bars'
    renderQuote fills them in. */
export function renderNoQuote(){
  renderSymbolBadges();
  const el = $("#qPrice");
  if(el){ setText(el, "—"); if(el.className !== "num") el.className = "num"; }
  const chg = $("#qChg");
  if(chg){ setText(chg, ""); if(chg.className !== "num chg-pill none") chg.className = "num chg-pill none"; }
  const st = $("#qState");
  if(st){ if(st.className !== "sess closed") st.className = "sess closed"; setTitle(st, ""); }
  setText($("#qStateTxt"), "—");
  const box = $("#quoteBox"); if(box) setTitle(box, "");
  lastShownPrice = null;                        // (no flash from the other chart's price when this one's comes)
  const t = `${state.symbol} · ChartDesk`;
  if(document.title !== t) document.title = t;
}
/** The session label (#qState) for the chart's meta at `now`; the DOM is written only when it
    changes. Item 49: feed.js also calls it every heartbeat, because the label must move at an open
    or a close even when no tick repaints the quote (a closed market is not polled, and a tick that
    brought nothing new is skipped). Item 43: the badge shows the short word, the tooltip the
    full label. */
export function renderMarketState(now = Date.now()){
  if(!state.meta) return;                       // before the first load: keep the markup's "—"
  // fix round 1: the poller's own session for the symbol this meta was loaded for (the book also
  // knows when it was last checked, i.e. holidays, and the week its bars show)
  const st = marketStatus(state.meta, now, sessions.sessionOfMeta(state.meta, now));
  const b = sessionBadge(st);
  const el = $("#qState"), tx = $("#qStateTxt");
  const cls = "sess " + b.cls + (state.meta.fred ? " fred" : "") + (b.text ? "" : " off");      // item 25: a date, left out of a narrow bar
  if(el.className !== cls) el.className = cls;
  if(tx.textContent !== b.text) tx.textContent = b.text;
  setTitle(el, b.title);
}
/** The session label in the header. Item 49: the same classification the poller uses
    (market.js classifySession), so the header and the polling agree: e.g. GC=F on a Sunday morning
    reads "Market closed" although Yahoo's own period for it says "today 00:00-23:59".
    `session`: the session book's classification for the meta's symbol (renderMarketState passes
    it); without one the meta alone is classified. */
export function marketStatus(m, now = Date.now(), session = null){
  if(!m || !m.instrumentType) return {label:"—", cls:"closed"};
  if(m.instrumentType==="CRYPTOCURRENCY") return {label:"Open 24/7", cls:"open"};
  // item 25: no market to be open or closed: the date of the latest observation
  if(m.fred) return {label:`Latest observation: ${lastObs(m.fred)}`, short:lastObs(m.fred), cls:"closed"};
  const s = session || classifySession(infoFromMeta(m), sourceNow(now), m.symbol);       // final audit A3: the data source's clock
  switch(s.state){
    case "regular": return {label:"Market open", cls:"open"};
    case "pre":     return {label:"Pre-market", cls:"pre"};
    case "post":    return {label:"After hours", cls:"post"};
    case "closed":  return {label:"Market closed", cls:"closed"};
    default:        return {label:"", cls:"closed"};
  }
}

/** Item 25: "FRED:" of a FRED series in a span of its own, which a phone leaves out. */
function setSymbolText(el, t){
  if(!el || el.textContent === t) return;
  const f = parseFred(t);
  el.textContent = f ? "" : t;
  if(!f) return;
  const pre = document.createElement("span"); pre.className = "sym-pre"; pre.textContent = "FRED:";
  el.append(pre, f.id);
}
/** Item 43 fix round 1: the symbol button shows state.symbol: its text, and the badges and
    tooltip of that symbol's meta, or none while the meta on screen is another symbol's (a load
    in flight, or one that failed). Every place that puts a symbol on the button calls this
    (loader.js setSymbol, main.js boot and applyRemote); renderQuote refreshes the badges once the
    new meta is on screen. */
export function renderSymbolButton(){
  setSymbolText($("#symBtnTxt"), String(state.symbol ?? ""));
  renderSymbolBadges();
}
/** Item 43: the exchange and type badges beside the symbol (only for the meta of the symbol shown). */
export function renderSymbolBadges(){
  const b = symbolBadges(state.meta, state.symbol);
  const ex = $("#symExch"), ty = $("#symType"), btn = $("#symBtn");
  setText(ex, b.exch); setText(ty, b.type);
  if(ex) ex.hidden = !b.exch;
  if(ty) ty.hidden = !b.type;
  setTitle(btn, (b.title ? b.title + "\n" : "") + "Change symbol: click, or just start typing");
}
/** Item 43: "as of" on hover over the quote block: the last price's time (meta.regularMarketTime)
    in the display time zone. Also called when the zone changes. */
export function renderAsOf(){
  const box = $("#quoteBox"); if(!box) return;
  const m = state.meta || {};
  // item 13: the time of the price shown (a newer quote's when it gives the price)
  if(m.fred){ setTitle(box, `${m.fred.title}: latest observation ${lastObs(m.fred)}${m.fred.prevDate ? `, the change is from ${prevObs(m.fred)}` : ""}`); return; }   // item 25: a date, no time of day
  const at = headerFigures()?.at, ts = Number.isFinite(at) ? at : m.regularMarketTime;
  setTitle(box, Number.isFinite(ts) ? `Last price as of ${asOfText(ts, zoneFor(state.timezone, m))}` : "");
}

/** Item 43 hook for item 12: the extended-hours line under the price.
    `info` = {session: "pre" | "post", price, change, changePct, time (epoch s)} from the quote
    feed's preMarket* / postMarket* fields (marketState PRE, POST or POSTPOST), or null to hide it.
    Its time is shown in the display time zone. */
let extInfoShown = null;
export function setExtendedLine(info){
  extInfoShown = info || null;
  const box = $("#qExt"); if(!box) return;
  const zone = zoneFor(state.timezone, state.meta);
  const l = extLine(extInfoShown, ts => hhmmText(ts, zone));
  box.hidden = !l;
  if(!l){ setText(box, ""); return; }
  box.textContent = "";
  const span = (cls, text) => { const s = document.createElement("span"); s.className = cls; s.textContent = text; return s; };
  // item 12 fix round 1: the label's long and short words and the change's two parts in their own
  // spans, so the phone's narrower quote block shows "After 343.50 (+0.27%) 16:09" (app.css), as
  // its change above shows the percent alone; the desktop's text is unchanged
  const lab = span("lbl", ""); lab.append(span("lbl-l", l.label), span("lbl-s", l.short || l.label));
  const p = document.createElement("b"); p.className = "num"; p.textContent = l.price;
  const c = span("num " + l.cls, ""), cut = l.chg.indexOf(" (");
  if(cut > 0) c.append(span("abs", l.chg.slice(0, cut + 1)), span("pct", l.chg.slice(cut + 1)));
  else c.textContent = l.chg;
  const t = span("num t", l.time);
  box.append(lab, p, c, t);
}
/** Item 43: the display time zone changed: the "as of" tooltip and the extended-hours line follow. */
export function refreshQuoteTimes(){ renderAsOf(); if(extInfoShown) setExtendedLine(extInfoShown); }
