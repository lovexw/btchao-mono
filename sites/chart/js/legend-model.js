/* ---------------- legend content (pure, no DOM) ----------------
   Item 51: legend.js builds the legend's elements once per indicator set (legendLayout) and, on
   every crosshair frame, only writes the strings legendReadout returns for one bar index. Every
   value is one array read: `vals(key)` gives indicators.js aligned values (vals[i] = bar i). */
import { pricePrec, fmtPrice, fmtVol, fmtChg, fmtTime, fredChange, changeTone } from "./format.js";
import { barWords } from "./fred-model.js";           // item 25
import { trNote } from "./total-return.js";
import { EXT_LABELS } from "./extended.js";
import { legacyInstance, kindOf, instName, argsText, slotTone } from "./indicator-model.js";     // item 36

/** The rows the legend has for a shown indicator set ({overlays, panes, vol, items}, chart.js
    shownIndicators): one row per line overlay in drawing order, then the band ones (Bollinger), plus
    whether the volume cell is live and one label per sub-pane. `sig` changes exactly when the set does
    (the DOM is rebuilt then and only then). Item 42: a row's colour is its tone's theme token
    (legend.js data-ind); item 36: or the colour the user picked (`color`), in the signature too.
    Item 36: the overlays and panes are instance ids; `shown.items` gives each one's facts ({name, short,
    args, band, tone, color, values: [{part, tone, color, dec}]}); a key without them is one of the old
    toggle ids (`defs` = chart.js IND_DEFS is no longer needed: indicator-model.js knows them).
    Returns {sig, vol, lines: [{key, name, tone, color, band}] (line rows, then band rows), panes:
    [{key, name, short, args, values}] (the instance panes in stacking order), rs (item 20)}. */
export function legendLayout(shown, defs = null){
  const overlays = (shown && shown.overlays) || [], panes = (shown && shown.panes) || [], items = (shown && shown.items) || {};
  const canvas = (shown && shown.canvas) || [];
  const fact = key => items[key] || legacyFact(key);
  // item 36 part 2: an overlay with several values (Ichimoku, pivots, the previous day's lines) shows each in its colour
  // (`values`, `multi`); the volume profile (`canvas`) its point of control and value area for the bars in view
  const rows = [...overlays, ...canvas].map(key => ({ key, ...pick(fact(key)) }));
  const lines = [...rows.filter(r => !r.band), ...rows.filter(r => r.band)];
  const paneRows = panes.filter(k => k !== "rs").map(key => { const f = fact(key); return { key, name: f.name, short: f.short, args: f.args, values: f.values || [] }; });
  const look = r => `${r.key}:${r.name}:${r.color || r.tone || ""}` + (r.multi ? ":" + r.values.map(v => v.color || v.tone).join("/") : "") + (r.canvas ? ":vp" : "");
  return {
    sig: `${overlays.join(",")}|${panes.join(",")}|${shown && shown.vol ? "vol" : ""}|${lines.map(look).join(",")}|`
         + paneRows.map(p => `${p.key}:${p.name}:${p.values.map(v => v.color || v.tone).join("/")}`).join(","),
    vol: !!(shown && shown.vol), lines, panes: paneRows,
    rs: panes.includes("rs"),                             // item 20: relative strength
  };
}
const pick = f => {
  const values = f.values || [], out = { name: f.name, tone: f.tone, color: f.color || null, band: !!f.band };
  if(f.canvas) out.canvas = true;
  else if(!f.band && values.length > 1){ out.multi = true; out.values = values; }
  else if(!f.band && values.length === 1 && (values[0].part || values[0].label)) out.values = values;   // one value of a keyed tracker (VWAP's mid)
  return out;
};
/** Item 36 part 2: an indicator's value as its legend shows it: "price" in the symbol's decimals, "vol" as volumes are
    (1.2M), else its own decimals; with its label before it ("R1 231.10"). */
const fmtValue = (y, x, prec) => (x.label ? x.label + " " : "") + (x.fmt === "vol" ? fmtVol(y) : x.fmt === "price" || x.dec == null ? fmtPrice(y, prec) : y.toFixed(x.dec));
/** Item 36: the facts of an old toggle id ("sma20", "bb", "rsi" ...), as its instance's. */
function legacyFact(key){
  const n = legacyInstance(key), k = n && kindOf(n.kind);
  if(!k) return { name: key, short: key, args: "", band: false, tone: key, color: null, values: [{ part: "", tone: key, color: null, dec: 2 }] };
  return { name: instName(n), short: k.short, args: argsText(n), band: !!k.band, tone: slotTone(n, "main"), color: null,
           values: k.plots.filter(p => (p.type || "line") === "line").map(p => ({ part: p.part, tone: slotTone(n, p.slot), color: null, dec: p.dec ?? null })) };
}

/** Item 43: how many indicator rows the legend shows before "+N more" (plan: fold after six).
    `n` = the rows shown at the bar (fix round 1: a row whose indicator has no value there is not
    shown and is not counted; legend.js counts the shown rows in order).
    Returns {limit, more, fold}: shown rows at position >= limit are folded away; `more` = how many rows
    are past the first `max` (0: no button); `fold` = they are folded now (the button reads
    "+N more"; expanded, it reads "Show less"). */
export const LEGEND_ROWS = 6;
export function legendFold(n, expanded, max = LEGEND_ROWS){
  if(n <= max) return { limit: n, more: 0, fold: false };
  return expanded ? { limit: n, more: n - max, fold: false } : { limit: max, more: n - max, fold: true };
}

/** The legend title: symbol, name (cut to 42 characters) and "interval · exchange · currency".
    Item 17: `tr` = chart.js totalReturnInfo() of the bars on screen; while total-return bars are
    shown the title carries total-return.js trNote ("Total return (dividends reinvested)"), else "". */
export function legendTitle(symbol, meta, intervalLabel, tr = null, ext = null){
  const m = meta || {};
  // item 25: a FRED series: "W · FRED · Percent · the last value of each week"
  const fred = m.fred ? [intervalLabel, "FRED", m.fred.units, barWords(m.dataGranularity)].filter(Boolean).join(" · ") : null;
  // item 19: `ext` = chart.js extInfo(): while extended-hours bars are on screen the detail says so
  return { sym: String(symbol ?? ""), name: String(m.shortName || m.longName || "").slice(0, 42),
           // item 20: a part with no value is left out (a ratio has no currency: "D · Ratio")
           detail: fred ?? (m.currency === "" ? `${intervalLabel} · ${m.fullExchangeName || m.exchangeName || ""}` + (ext && ext.shown ? ` · ${EXT_TITLE}` : "")
                 : `${intervalLabel} · ${m.fullExchangeName || m.exchangeName || ""} · ${m.currency || ""}`
                   + (ext && ext.shown ? ` · ${EXT_TITLE}` : "")),
           tr: tr && tr.shown ? trNote(!!tr.adjusted) : "" };
}
/** Item 19: the legend title's note while extended-hours bars are shown. */
export const EXT_TITLE = "Extended hours";

/** The legend's strings for `bar`, which is bar `i` on screen (i = -1: a bar that is not on
    screen, which has no indicator values); `prevBar` is the bar before it (none for the first).
    The change is against the previous bar's close; for the first bar, against the range's
    previous close (item 18: its own `prevClose` when the backfill put it there), else its own open. Each line row and the Bollinger row read null where the
    indicator has no value yet (the row is hidden); the pane labels read "—" there.
    Item 17: `prevScale` multiplies the range's previous close (a raw price) for the first bar, so
    in total-return mode it is compared on the same basis as the bar (chart.js priceFactorAt).
    Item 43: `timeText(bar)` prints the bar's time (timezone.js barTimeText in the display zone);
    by default its own time as format.js fmtTime prints it (the exchange's clock).
    Item 38: `ha` = the Heikin-Ashi bar drawn for this bar (chart.js drawnBarAt), else null: its close
    joins the real O H L C as "HA" (`ha`, and its direction `haCls`; "" without).
    Returns null when there is no bar. */
export function legendReadout(bar, prevBar, i, meta, layout, vals, prevScale = 1, timeText = b => fmtTime(b.time), ha = null){
  if(!bar) return null;
  const m = meta || {};
  const prec = pricePrec(m.regularMarketPrice ?? bar.close, m.priceHint);   // item 12: Yahoo's priceHint (FX: 4)
  // item 18 fix round 1: a first bar put in front by the backfill (or kept in front of a fresh answer) carries the close
  // before it (`prevClose`, null when unknown: its own open); the meta's is the close before the span loaded, years later
  const before = "prevClose" in bar ? bar.prevClose : m.chartPreviousClose;
  const prev = prevBar ? prevBar.close : (before != null ? before * prevScale : bar.open);
  const chg = bar.close - prev, pct = prev ? chg / prev * 100 : 0;
  const fred = m.fred || null;                             // item 25: one value per date, a change in its own steps
  const at = arr => (i >= 0 && arr ? arr[i] ?? null : null);
  const out = {
    cls: changeTone(m, chg, prec),
    o: fmtPrice(bar.open, prec), h: fmtPrice(bar.high, prec), l: fmtPrice(bar.low, prec), c: fmtPrice(bar.close, prec),
    one: !!fred,
    chg: fred ? fredChange(m, chg, prev > 0 ? pct : null, prec) : fmtChg(chg, pct, prec), vol: fmtVol(bar.volume),
    // item 19: a pre-market / after-hours bar says which ("2026-11-13 18:45 · After hours")
    time: bar.ext && EXT_LABELS[bar.ext] ? `${timeText(bar)} · ${EXT_LABELS[bar.ext]}` : timeText(bar),
    ha: ha ? fmtPrice(ha.close, prec) : "", haCls: ha ? (ha.close >= ha.open ? "up" : "down") : "",      // item 38
    lines: {}, panes: {}, rsLine: "—", rsAvg: "—",
  };
  // item 36: a line row's price, a band row's "lower – upper" (null where it has no value: the row is hidden)
  for(const r of layout.lines || []){
    if(r.canvas){
      // item 36 part 2: the volume profile of the bars in view (the same at every bar): {poc, vaLo, vaHi} or null
      const v = vals(r.key);
      out.lines[r.key] = v && v.poc != null ? `POC ${fmtPrice(v.poc, prec)} · VA ${fmtPrice(v.vaLo, prec)} – ${fmtPrice(v.vaHi, prec)}` : null;
    } else if(r.band){
      const b = vals(r.key), u = at(b && b.up), lo = at(b && b.lo);
      out.lines[r.key] = u == null ? null : `${fmtPrice(lo, prec)} – ${fmtPrice(u, prec)}`;
    } else if(r.multi){
      // item 36 part 2: one text per value (null where it has none: that value is not shown), null when none has one
      const v = vals(r.key), texts = r.values.map(x => { const y = at(x.part ? v && v[x.part] : v); return y == null ? null : fmtValue(y, x, prec); });
      out.lines[r.key] = texts.some(t => t != null) ? texts : null;
    } else if(r.values){
      const x = r.values[0], v = vals(r.key), y = at(x.part ? v && v[x.part] : v);
      out.lines[r.key] = y == null ? null : fmtValue(y, { ...x, fmt: x.fmt || "price" }, prec);
    } else { const v = at(vals(r.key)); out.lines[r.key] = v == null ? null : fmtPrice(v, prec); }
  }
  // item 36: each pane label's values ("—" where there is none), in its kind's decimals (RSI 2, MACD 3); item 36 part 2:
  // a volume ("vol") or a price ("price": ATR in the symbol's decimals), with its label
  for(const p of layout.panes || []){
    const v = vals(p.key);
    out.panes[p.key] = p.values.map(x => { const y = at(x.part ? v && v[x.part] : v); return y == null ? "—" : x.fmt || x.label ? fmtValue(y, x, prec) : y.toFixed(x.dec ?? 2); });
  }
  // item 20: the relative strength rebased to 100 at the first bar in view, and its average
  if(layout.rs){
    const rv = vals("rs"), ln = at(rv && rv.line), av = at(rv && rv.avg);
    if(ln != null) out.rsLine = ln.toFixed(2);
    if(av != null) out.rsAvg = av.toFixed(2);
  }
  return out;
}
