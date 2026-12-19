/* ---------------- total-return price mode (item 17, pure, no DOM) ----------------
   Yahoo's v8 chart gives two closes per daily, weekly and monthly row: `close` (split-adjusted)
   and `indicators.adjclose` (split- and dividend-adjusted, backwards from the latest bar, whose
   adjclose equals its close). Their ratio is the row's dividend factor. parseCandles keeps it on
   the bar as `af` (only where it is not 1; intraday rows have no adjclose, so intraday bars never
   carry one). The bars in state.candles stay as traded: this mode is ONE pure transform applied at
   display time (chart.js), so the view cache (item 50) and live ticks (item 49) keep working on
   raw bars, and a later prepend (item 18) is a raw chunk too.
   In total-return mode each bar's O/H/L/C is multiplied by its factor: the series is what the
   price would have been with every dividend reinvested, ending at the latest close. Volume is
   not touched. Close-to-close changes are exact total returns; on W/M bars the factor is that of
   the period's last close, so a dividend shows as a gap at the period's open instead of a drop
   at the ex-date. */
import { DAILY_INTERVALS } from "./state.js";

export const TR_LABEL = "Total return (dividends reinvested)";
export const TR_NO_DIVIDENDS = "no dividends in this range";
export const TR_INTRADAY_TIP = "Total return: daily, weekly and monthly bars only (Yahoo adjusts no intraday bars for dividends)";
export const TR_INTRADAY_TOAST = "Total return needs D, W or M bars; intraday bars are shown as traded";
/** Relative difference under which two factors of the same bar count as equal. adjclose and close
    are float32-rounded: measured on SPY (2026-11-15) the factor of one day differs by up to 6e-7
    between the 1d and the 1mo answer, and by up to 7e-7 between days of one dividend period. The
    smallest dividend step in SPY's 10 years was 2.5e-3; a 0.1%-yield stock paying quarterly is 2.5e-4. */
export const FACTOR_TOL = 1e-5;

const ok = v => typeof v === "number" && Number.isFinite(v) && v > 0;

/** The dividend factor of one Yahoo row (adjclose / close), or null when it is 1 or unknown. */
export function adjFactor(adjclose, close){
  if(!ok(adjclose) || !ok(close)) return null;
  const f = adjclose / close;
  return f === 1 ? null : f;
}
/** A bar's factor: its `af`, else 1. */
export const trFactor = bar => (bar && ok(bar.af) ? bar.af : 1);
/** Whether total-return mode changes the bars of `interval` (on, and daily or longer). */
export const trApplies = (on, interval) => !!on && DAILY_INTERVALS.includes(interval);

/** One bar as shown in total-return mode: O/H/L/C times its factor. A bar whose factor is 1 (the
    latest bars, every bar of a symbol that pays nothing) is returned as is, the same object. */
export function trBar(b){
  const f = trFactor(b);
  if(f === 1) return b;
  return { ...b, open: b.open * f, high: b.high * f, low: b.low * f, close: b.close * f };
}
/** The bars shown in total-return mode (a new array; the raw bars are never changed). */
export const trBars = bars => (bars || []).map(trBar);
/** True when at least one bar has a factor other than 1 (else the mode shows the prices as traded). */
export const hasAdjustment = bars => (bars || []).some(b => trFactor(b) !== 1);
/** The legend's note for the mode: the label, plus a hint when nothing in range is adjusted. */
export const trNote = adjusted => adjusted ? TR_LABEL : `${TR_LABEL} · ${TR_NO_DIVIDENDS}`;

/** Two dividend factors that are the same within float noise (FACTOR_TOL, relative). Yahoo's
    adjclose of an unchanged bar varies by up to ~4e-7 between two requests while its close does
    not, so any comparison of two answers' factors must use this, never `===` (fix round 1). */
export const sameFactor = (a, b) => Math.abs(a / b - 1) <= FACTOR_TOL;
/** Two bars carry the same dividend factor (absent = 1), within float noise. */
export const sameBarFactor = (a, b) => sameFactor(trFactor(a), trFactor(b));

/** Seam check between two chunks of the same symbol and interval fetched at different times
    (item 18's prepend; a live answer). Factors are relative to the latest bar AT FETCH TIME, so a
    dividend that went ex between the two fetches scales one chunk's factors against the other's.
    Returns ref.af / chunk.af at the LATEST bar both hold (same time): 1 when they line up, null
    when they share no bar (no seam can be checked: fetch with one bar of overlap). */
export function seamRatio(chunk, ref){
  if(!chunk || !ref || !chunk.length || !ref.length) return null;
  const at = new Map(); for(const b of ref) at.set(b.time, b);
  for(let i = chunk.length - 1; i >= 0; i--){
    const r = at.get(chunk[i].time);
    if(r){ const q = trFactor(r) / trFactor(chunk[i]); return sameFactor(trFactor(r), trFactor(chunk[i])) ? 1 : q; }
  }
  return null;
}
/** `bars` with every factor multiplied by `ratio` (new bar objects where it changes; ratio 1 or
    null returns the same array). Use it to put a chunk on the basis of the bars it joins. */
export function scaleFactors(bars, ratio){
  if(!bars || ratio == null || ratio === 1) return bars;
  return bars.map(b => withFactor(b, trFactor(b) * ratio));
}
function withFactor(b, f){
  const out = { ...b };
  if(f === 1 || Math.abs(f - 1) <= FACTOR_TOL / 10) delete out.af; else out.af = f;
  return out;
}

/** A live answer `fresh` (the last few bars, fetched now) against the loaded bars `cs`. When a
    dividend went ex since `cs` was fetched, `fresh` carries the new factors for the bars it holds
    and every older bar needs the same rescale. In place, like mergeLive: each loaded bar inside
    `fresh`'s window takes fresh's factor; each older bar is multiplied by the ratio at the earliest
    bar both hold. Changed bars are replaced by new objects (never mutated). Returns the number of
    bars changed (0 when the factors line up, or when nothing overlaps). The bar mergeLive replaces
    next (the last one) is left to it. */
export function alignLiveFactors(cs, fresh){
  if(!cs || cs.length < 2 || !fresh || !fresh.length) return 0;
  const lastTime = cs[cs.length - 1].time;
  const byTime = new Map(); for(const b of fresh) if(b.time < lastTime) byTime.set(b.time, b);
  if(!byTime.size) return 0;
  // the loaded bars fresh also holds (scanned from the end: fresh is a few bars)
  const common = [];
  for(let i = cs.length - 2; i >= 0 && cs[i].time >= fresh[0].time; i--) if(byTime.has(cs[i].time)) common.push(i);
  if(!common.length) return 0;
  const first = common[common.length - 1];
  // older bars: the ratio fresh / loaded at the earliest common bar, read before anything is rewritten
  const ratio = trFactor(byTime.get(cs[first].time)) / trFactor(cs[first]);
  let changed = 0;
  for(const i of common){
    const f = trFactor(byTime.get(cs[i].time));
    if(!sameFactor(f, trFactor(cs[i]))){ cs[i] = withFactor(cs[i], f); changed++; }
  }
  if(!sameFactor(ratio, 1)) for(let i = 0; i < first; i++){ cs[i] = withFactor(cs[i], trFactor(cs[i]) * ratio); changed++; }
  return changed;
}
