/* ---------------- item 16: the chart's earnings and the event tooltip ----------------
   Wiring between data the app already holds and the chart view's event markers (js/chart.js):
   - The earnings of the symbol on screen come from its quoteSummary, which the key-stats strip
     asks for once per symbol anyway (keystats.js; SUMMARY_MODULES carries `earnings` and
     `earningsHistory` since item 16): no request of its own. The next date is the strip's own
     (keystats-model.js keyFigures().earn: the quote's earningsTimestamp* and calendarEvents), so
     the chart's "E in 12d" and the strip's "12d" agree; without a summary (no crumb yet) the
     quote alone gives the next date. Stocks only. Pushed to the chart (setChartEarnings) when the
     bars on screen change (loader.js afterShown: a load, a cached paint, a full revalidation),
     when a summary arrives and when the symbol's quote does; sent only when it changed.
   - The hover tooltip (#evTip, made inside #paneMain on first use): every crosshair frame on the
     main pane (legend.js) asks chart.js chartEventHit; the tooltip's words are written only when
     they change, its place (a transform) only when it moves. It is for the pointer (a long press
     with a finger shows the crosshair too); the same facts are in the Details tab (dividend,
     earnings) for keyboard and screen-reader users.
   Item 39 (part 1): each chart instance (js/chart-instance.js) gets its own symbol's earnings (syncChartEarnings(inst):
   what was last sent to it is its record) and its own tooltip inside its own main pane. */
import { state } from "./state.js";
import { charts, forEachChart, activeChart } from "./chart-instance.js";
import { heldSummary, onSummary } from "./keystats.js";
import { heldQuote, onQuotes } from "./quote-store.js";
import { keyFigures } from "./keystats-model.js";
import { earningsModel } from "./events.js";

const K = s => String(s ?? "").toUpperCase();
/** Measurement hook (tests, the checker): syncs asked, earnings sent to the chart, tooltip text writes. */
export const chartEventStats = { syncs: 0, sent: 0, tipWrites: 0 };

/** The symbol whose bars chart model `m` shows (their meta's; mid-load still the previous one's). */
const shownSymbol = m => K(m.meta?.symbol || m.symbol);
/* Item 39: what this module keeps for one chart: the earnings last sent, its tooltip and the pointer's hand. */
const LAYER = Symbol("chart-events");
const my = inst => inst.layer(LAYER, () => ({ sentKey: null, tipEl: null, tipText: null, tipSize: null, tipPos: "", lastP: null, lastSrc: null, hand: false }));

/** The earnings model of `sym` from what is held for it (events.js earningsModel), or null. */
export function earningsFor(sym, now = Date.now()){
  const summary = heldSummary(sym), q = heldQuote(sym)?.q || null;
  if(!summary && !q) return null;
  // the meta of a chart showing it (item 39: any chart on the page; the page's own before there is one)
  const meta = charts().map(c => c.model.meta).find(x => x && K(x.symbol) === K(sym))
            ?? (state.meta && K(state.meta.symbol) === K(sym) ? state.meta : null);
  const f = keyFigures({ sym, meta, quote: q, summary, now });
  // earnings are a company's: an ETF's, an index's or a coin's quote may still carry a stray date
  return f.kind === "equity" ? earningsModel(summary, f.earn, f.divRate) : earningsModel(null, null, f.divRate);
}

/** Hand chart `inst` the earnings of the symbol on its screen (when they differ from what it has). */
export function syncChartEarnings(inst){
  chartEventStats.syncs++;
  const sym = shownSymbol(inst.model);
  if(!sym) return;
  const m = earningsFor(sym);
  const key = sym + "|" + JSON.stringify(m), L = my(inst);
  if(key === L.sentKey) return;
  L.sentKey = key; chartEventStats.sent++;
  inst.view.setEarnings(sym, m);
}

/* ---------------- the tooltip ---------------- */
/* Item 34: the pointer is on a note's bubble (a click opens it: js/notes.js): a hand, not the crosshair. */
function setHand(inst, on){ const L = my(inst); if(on !== L.hand){ L.hand = on; inst.host("main")?.classList.toggle("nt-hover", on); } }
function ensureTip(inst){
  const L = my(inst);
  if(L.tipEl && L.tipEl.isConnected) return L.tipEl;
  const host = inst.host("main");
  if(!host || typeof document === "undefined") return null;
  const el = L.tipEl = document.createElement("div");
  if(inst.id === "main") el.id = "evTip";             // the page chart's (ids are the page's; a cell's has none)
  el.className = "ev-tip"; el.hidden = true;
  el.setAttribute("aria-hidden", "true");        // pointer-only; see the header
  host.append(el);
  L.tipText = null; L.tipSize = null; L.tipPos = "";
  return el;
}
function hide(inst){ const el = my(inst).tipEl; if(el && !el.hidden) el.hidden = true; }
/** Chart `inst`'s tooltip for crosshair event `p` from its pane `src` ("main" | a sub-pane key): shown beside the
    pointer while it is on an event marker or the next earnings date's line / label, else hidden. */
export function renderEventTip(inst, p, src){
  const L = my(inst);
  L.lastP = p; L.lastSrc = src;
  const hit = src === "main" && p && p.point ? inst.view.eventHit(p) : null;
  setHand(inst, !!hit && hit.note === true);
  if(!hit){ hide(inst); return; }
  const el = ensureTip(inst);
  if(!el) return;
  const text = hit.lines.map(l => l.main + "\u0001" + (l.sub || "")).join("\u0002");
  if(text !== L.tipText){
    L.tipText = text; L.tipSize = null; chartEventStats.tipWrites++;
    el.textContent = "";
    for(const l of hit.lines){
      const row = document.createElement("div"); row.className = "ev-l";
      const m = document.createElement("span"); m.className = "m"; m.textContent = l.main;
      row.append(m);
      if(l.sub){ const s = document.createElement("span"); s.className = "s"; s.textContent = l.sub; row.append(s); }
      el.append(row);
    }
  }
  if(el.hidden) el.hidden = false;
  if(!L.tipSize) L.tipSize = { w: el.offsetWidth || 0, h: el.offsetHeight || 0 };
  const host = el.parentElement, W = host?.clientWidth || 0, H = host?.clientHeight || 0;
  const { w, h } = L.tipSize, x = p.point.x, y = p.point.y;
  let left = x + 14, top = y + 18;
  if(W && left + w > W - 4) left = x - w - 14;
  if(H && top + h > H - 4) top = y - h - 12;
  left = Math.max(4, Math.round(left)); top = Math.max(4, Math.round(top));
  const pos = `translate(${left}px, ${top}px)`;
  if(pos !== L.tipPos){ L.tipPos = pos; el.style.transform = pos; }
}
/** Chart `inst`'s markers changed under a resting pointer (a toggle, new bars, the thinning): ask again. */
export function refreshEventTip(inst){ const L = my(inst); if(L.lastP) renderEventTip(inst, L.lastP, L.lastSrc); else hide(inst); }
/** Chart `inst`'s (default: the active chart's) tooltip on screen ({lines} | null; tests, the checker). */
export const eventTipShown = (inst = activeChart()) => { const el = inst ? my(inst).tipEl : null;
  return el && !el.hidden && el.isConnected ? { lines: [...el.querySelectorAll(".ev-l")].map(r => r.textContent) } : null; };

/** Boot (main.js): every chart follows the summaries and quotes of the symbol on its screen. */
export function initChartEvents(){
  onSummary(k => { forEachChart(inst => { if(k === shownSymbol(inst.model)) syncChartEarnings(inst); }); }, "chart-events");
  onQuotes(keys => { forEachChart(inst => { if(keys.includes(shownSymbol(inst.model))) syncChartEarnings(inst); }); }, "chart-events");
}
