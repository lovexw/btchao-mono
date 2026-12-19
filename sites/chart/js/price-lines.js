/* ---------------- item 38: the chart's optional price lines, and the labels of lines (pure, no DOM) ----------------
   1. chartLines: previous close, the day's high and low, the pre-market's, the 52-week's, bid and
      ask, from data the app already holds: the chart meta, the held quote (quote-store.js, through
      keystats-model.js keyFigures, so the lines and the key-stats strip never disagree) and the bars
      on screen. Nothing here asks for anything.
   2. The labels. lightweight-charts 4.2 aligns the price axis' labels in two halves (above and
      below the axis' middle), each pushed apart on its own, so two labels within a label's height on
      either side of the middle cover each other, a dozen lines make a pile, and it knows nothing of a
      label it did not make (the bar countdown). (Item 41: 5.3.0 splits them at the main series' own
      label instead and leaves labels with a fixed coordinate out: libAligned.) The library therefore labels only the last price (and
      the compares'); every price line's label is laid out by the app: lines at the same price share
      one label, the rest are stacked away from the last price and its countdown. One without room is
      left out (its line stays), but never a label of the user's own (a line, an alert, the average
      cost). js/chart.js draws them (createAxisPrimitive). */
import { keyFigures } from "./keystats-model.js";
import { localDateStr, offsetFnFor } from "./time.js";

const fin = v => typeof v === "number" && Number.isFinite(v);
const K = s => String(s ?? "").toUpperCase();

/** The line sets the scale menu offers: id, the setting that turns it on, its name there. */
export const LINE_SETS = Object.freeze([
  { id: "prev",   pref: "linePrev",   label: "Previous close" },
  { id: "day",    pref: "lineDay",    label: "Day high and low" },
  { id: "pre",    pref: "linePre",    label: "Pre-market high and low" },
  { id: "year",   pref: "lineYear",   label: "52-week high and low" },
  { id: "bidask", pref: "lineBidAsk", label: "Bid and ask" },
].map(Object.freeze));
export const LINE_PREFS = Object.freeze(LINE_SETS.map(s => s.pref));

const dayOf = b => typeof b.time === "string" ? b.time : Math.floor(b.time / 86400);
/** The close of the day before the last bar's, from the bars themselves (no quote: crumbless). Daily
    bars: only while the last one is the latest trading day's (`rmtDay`); W / M: none. */
export function prevDayClose(bars, interval, rmtDay = null){
  const n = bars.length;
  if(!n || interval === "1wk" || interval === "1mo") return null;
  if(interval === "1d") return n > 1 && rmtDay && bars[n - 1].time === rmtDay ? bars[n - 2].close : null;
  const today = dayOf(bars[n - 1]);
  for(let i = n - 1; i >= 0; i--) if(dayOf(bars[i]) !== today && !bars[i].ext) return bars[i].close;
  return null;
}
/** The high and low of the pre-market bars of the last bar's day ({hi, lo} or null). They are on
    screen only with extended hours on (item 19). */
export function preMarketRange(bars){
  const n = bars.length;
  if(!n || typeof bars[n - 1].time !== "number") return null;
  const today = dayOf(bars[n - 1]);
  let hi = -Infinity, lo = Infinity;
  for(let i = n - 1; i >= 0 && dayOf(bars[i]) === today; i--) if(bars[i].ext === "pre"){
    if(bars[i].high > hi) hi = bars[i].high;
    if(bars[i].low < lo) lo = bars[i].low;
  }
  return hi >= lo ? { hi, lo } : null;
}
/** The optional lines to draw: [{key, set, price, title}] in LINE_SETS order.
    on: which sets ({prev: true, ...}); sym, meta: the symbol and meta on screen; quote: its held v7
    quote or null; live: that quote speaks for a trading moment (bid and ask are of now); bars: the
    bars on screen as traded; interval: theirs; now (ms). */
export function chartLines({ on, sym, meta, quote = null, live = false, bars = [], interval, now = Date.now() }){
  if(!on || !LINE_SETS.some(s => on[s.id]) || meta?.fred) return [];      // item 25: a FRED series has no session
  const f = keyFigures({ sym, meta, quote, summary: null, now });
  const out = [];
  const add = (set, key, price, title) => { if(on[set] && fin(price) && price !== 0) out.push({ key, set, price, title }); };
  // the chart meta's previousClose is the close before its whole range: right on a one-day range only
  let prev = quote && fin(quote.regularMarketPreviousClose) ? quote.regularMarketPreviousClose : meta?.range === "1d" ? meta.previousClose : null;
  if(on.prev && !fin(prev)){
    const rmt = meta?.regularMarketTime;
    prev = prevDayClose(bars, interval, fin(rmt) ? localDateStr(rmt, offsetFnFor(meta)) : null);
  }
  add("prev", "prev", prev, "Prev close");
  add("day", "dayHi", f.dayHi, "Day high"); add("day", "dayLo", f.dayLo, "Day low");
  const pre = on.pre ? preMarketRange(bars) : null;
  if(pre){ add("pre", "preHi", pre.hi, "Pre high"); add("pre", "preLo", pre.lo, "Pre low"); }
  add("year", "yrHi", f.w52Hi, "52W high"); add("year", "yrLo", f.w52Lo, "52W low");
  if(live && quote && K(quote.symbol) === K(sym)){
    if(quote.bid > 0) add("bidask", "bid", quote.bid, "Bid");
    if(quote.ask > 0) add("bidask", "ask", quote.ask, "Ask");
  }
  return out;
}
/** Why a set draws nothing now (the menu's hint). extends: the symbol has extended hours at all; live: its
    quote is of a trading moment (and has no bid or ask then). */
export function lineWhy(id, { intraday = false, ext = false, extends: hasExt = true, live = false, isRatio = false, isFred = false } = {}){
  if(isFred) return "Not for a FRED series";                // item 25
  if(isRatio) return "Not for a ratio";
  if(id === "pre") return !hasExt ? "Not for this symbol" : !intraday ? "On an intraday chart with extended hours (EXT)" : !ext ? "Needs extended hours (EXT)" : "No pre-market bars today";
  if(id === "bidask") return live ? "Not known for this symbol" : "Shown while the market trades";
  return "Not known for this symbol";
}

/* ---- labels ---- */
/** A price-axis label's height (px, 11 px text): the library's own, one a primitive gives it, and the room
    one takes in a stack (half of each, rounded up). */
export const LIB_LABEL_H = 11 + 2 * (2.5 / 12 * 11), OWN_LABEL_H = LIB_LABEL_H + 2 * (2 / 12 * 11), LABEL_H = 18;

/* one half of the library's alignment (4.2, its function behind alignLabels; item 41: 5.3.0's is the same code): the
   labels from the middle outwards (dir 1 = upwards), each pushed clear of the one before it; what runs over the edge
   moves the whole run back by the room left before it (the room is still counted from the axis' middle in 5.3.0) */
function pushHalf(p, dir, H, h){
  if(!p.length) return;
  let e = 0, room = Math.max(0, dir === 1 ? H / 2 - (p[0].at - h / 2) : p[0].at - h / 2 - H / 2);
  for(let r = 1; r < p.length; r++){
    const cur = p[r], prev = p[r - 1];
    if(dir === 1 ? cur.at > prev.at - h : cur.at < prev.at + h){
      cur.at = prev.at - h * dir;
      const edge = cur.at - dir * h / 2;
      if((dir === 1 ? edge < 0 : edge > H) && room > 0){
        const by = Math.min(dir === 1 ? -1 - edge : edge - H, room);
        for(let n = e; n < p.length; n++) p[n].at += dir * by;
        room -= by;
      }
    } else { e = r; room = dir === 1 ? prev.at - h - cur.at : cur.at - (prev.at + h); }
  }
}
/** Where the library's alignment puts its own labels: `ys` (their prices' y, in the order it meets
    them) on an axis `H` px high -> their final y, in the same order.
    Item 41: lightweight-charts 5.3.0's alignment (its price axis' label pass, read in the vendored build): the
    labels are split at `split`, the y of the scale's first series' own last-value label (the main series': its
    last bar in view, drawn as the series draws it, whether its label shows or not; the axis' middle when it has
    none), not at the axis' middle as 4.2 split them; those at or over it are pushed upwards, those under it
    downwards, and the nearest one at or over it heads the lower run too, so the main series' label stays at its
    price and the others give way (on 4.2 two labels near each other both moved, the upper one up: compare mode's
    last price sat a label's height over its price). Only labels without a fixed coordinate take part: the app's
    own (the axis primitive's, fixedCoordinate) are drawn where it says and move none of these. */
export function libAligned(ys, H, h = LIB_LABEL_H, split = null){
  const all = ys.map(y => ({ y, at: y })), mid = fin(split) ? split : H / 2, t = Math.floor(h / 2);
  const up = all.filter(x => x.y <= mid).sort((a, b) => b.y - a.y), dn = all.filter(x => x.y > mid);
  if(up.length && dn.length) dn.push(up[0]);
  dn.sort((a, b) => a.y - b.y);
  for(const x of all){ if(x.y > -t && x.y < t) x.at = t; if(x.y > H - t && x.y < H + t) x.at = H - t; }
  pushHalf(up, 1, H, h); pushHalf(dn, -1, H, h);
  return all.map(x => x.at);
}
/** Lay out the app's own labels on an axis `H` px high.
    labels: [{key, y, text, title, tone?, keep?}] (y = the line's; a line off the pane has no label; tone:
    labels of another tone are never joined; keep: the user's own, always shown); taken: the y of the
    labels already there (the first is the last price's, which the stacks grow away from).
    -> [{keys, at, y, text, title, tone}]: labels at the same y with the same text and tone become one, titles
    joined in the order given; `at` is where it is drawn. One that finds no room within `maxShift` px of
    its line is left out (a kept one is drawn at its line then). */
export function layoutLabels(labels, taken, H, h = LABEL_H, maxShift = 90){
  const merged = [];
  for(const l of labels){
    if(!fin(l.y) || l.y < 0 || l.y > H) continue;
    const m = merged.find(x => x.text === l.text && x.tone === l.tone && Math.abs(x.y - l.y) < 1.5);
    if(m){ m.keys.push(l.key); m.keep = m.keep || !!l.keep; if(l.title && !m.titles.includes(l.title)) m.titles.push(l.title); }
    else merged.push({ keys: [l.key], y: l.y, text: l.text, titles: l.title ? [l.title] : [], tone: l.tone, keep: !!l.keep });
  }
  const anchor = fin(taken[0]) ? taken[0] : H / 2, half = h / 2, used = taken.filter(fin);
  merged.sort((a, b) => Math.abs(a.y - anchor) - Math.abs(b.y - anchor));
  const inside = y => Math.min(H - half, Math.max(half, y));
  /* the nearest free place from `y` going `dir` (-1 up), or null past the edge */
  const slide = (y, dir) => {
    let at = inside(y);
    for(let k = 0; k <= used.length; k++){
      const hit = used.find(u => Math.abs(u - at) < h - 0.01);
      if(hit === undefined) return at;
      at = hit + dir * h;
      if(at < half - 0.01 || at > H - half + 0.01) return null;
    }
    return null;
  };
  const out = [];
  for(const m of merged){
    const dir = m.y <= anchor ? -1 : 1, near = at => at != null && (m.keep || Math.abs(at - m.y) <= maxShift);
    let at = slide(m.y, dir);
    if(!near(at)) at = slide(m.y, -dir);
    if(!near(at)){ if(!m.keep) continue; at = inside(m.y); }
    used.push(at);
    out.push({ keys: m.keys, at, y: m.y, text: m.text, title: m.titles.join(" · "), tone: m.tone });
  }
  return out;
}
/** Where the bar countdown goes on an axis `H` px high. at: where the library puts its own labels
    (libAligned), the last price's first, then the compares'. Against the last price's: under it, or over it
    where the axis ends or a compare's label is in the way; between two compares' labels it goes to the
    nearest free place. null: no room at all. (It takes part in the library's alignment, though it is
    drawn where it says: clear of every label as here, it moves none of them.) */
export function countdownAt(at, H){
  const d = (LIB_LABEL_H + OWN_LABEL_H) / 2, half = OWN_LABEL_H / 2;
  let best = null;
  for(const y of at.flatMap(a => [a + d, a - d])){
    if(y - half < 0 || y + half > H || at.some(a => Math.abs(a - y) < d - 0.01)) continue;
    if(best == null || Math.abs(y - at[0]) < Math.abs(best - at[0]) - 0.01) best = y;
  }
  return best;
}

/** The axis text of price `p` as the library writes it on the main scale: mode "normal" | "log" | "pct"
    | "idx", `base` = the value the percent and indexed scales count from, `prec` decimals. */
export function axisText(p, mode, base, prec){
  const sign = s => s.replace("-", "−");
  if(mode === "pct") return fin(base) && base !== 0 ? sign((100 * (p - base) / Math.abs(base)).toFixed(2)) + "%" : "";
  if(mode === "idx") return fin(base) && base !== 0 ? sign((100 * (p - base) / Math.abs(base) + 100).toFixed(2)) : "";
  return sign(p.toFixed(prec));
}
