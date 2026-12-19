/* ---------------- position size and risk (item 35): the maths (pure, no DOM) ----------------
   One set of rules for the position-size calculator (js/risk.js) and the Long / Short position
   drawing (js/position-tool.js), so the two always show the same numbers:
     risk budget   = account × risk % (or a fixed amount)
     shares        = risk budget ÷ (|entry − stop| × contract size), rounded DOWN to what can be
                     bought (whole shares, contracts; a fraction of a coin), so the amount at risk
                     never exceeds the budget
     value         = shares × entry × contract size; % of account = value ÷ account
     reward : risk = |target − entry| ÷ |entry − stop|
     break-even win rate = 1 ÷ (1 + reward : risk)
   Prices and the account are in the instrument's own currency (nothing is converted; the calculator
   says so when that is not the US dollar). Nothing here places or suggests an order.

   A position drawing is stored with the other drawings of its symbol (drawing-store.js):
     {id, type: "position", side: "long" | "short", t, t1, t2, entry, stop, target}
   t = the bar it was entered on, t1 / t2 = the box's edges (exchange-local epoch seconds, as a trend
   line's anchors); the three levels are prices as traded. Long: stop < entry < target. */

const fin = v => typeof v === "number" && Number.isFinite(v);
const K = s => String(s ?? "").trim().toUpperCase();

/** The ATR's period (the plan's "ATR × n"; Wilder, indicators.js). */
export const ATR_N = 14;
/** The target a position without one is drawn with, as a multiple of its risk. */
export const DEFAULT_RR = 2;
export const SIDES = ["long", "short"];
export const sideWord = side => side === "short" ? "Short" : "Long";

/* ---------------- the settings (prefs.js: sizeFrom, sizeAccount, ...) ---------------- */
export const RISK_MODES = ["pct", "usd"];
export const ATR_MULT_MAX = 20;
/** A saved number within (0, max], or `d`. */
export const posNum = (v, d, max = 1e15) => fin(v) && v > 0 && v <= max ? v : d;

/* ---------------- what one unit is ---------------- */
/** The dollars one point of a futures contract is worth (its contract size; the grains, quoted in
    cents, per cent of price). Only the common US contracts; an unknown one counts as 1. */
export const FUTURE_POINT = Object.freeze({
  "GC=F": 100, "MGC=F": 10, "SI=F": 5000, "SIL=F": 1000, "HG=F": 25000, "PL=F": 50, "PA=F": 100,
  "CL=F": 1000, "MCL=F": 100, "BZ=F": 1000, "NG=F": 10000, "RB=F": 42000, "HO=F": 42000,
  "ES=F": 50, "MES=F": 5, "NQ=F": 20, "MNQ=F": 2, "YM=F": 5, "MYM=F": 0.5, "RTY=F": 50, "M2K=F": 5,
  "ZB=F": 1000, "UB=F": 1000, "ZN=F": 1000, "ZF=F": 1000, "ZT=F": 2000,
  "ZC=F": 50, "ZS=F": 50, "ZW=F": 50, "KE=F": 50, "ZL=F": 600, "ZM=F": 100, "LE=F": 400, "HE=F": 400, "GF=F": 500,
  "KC=F": 375, "SB=F": 1120, "CT=F": 500, "CC=F": 10, "BTC=F": 5, "MBT=F": 0.1, "ETH=F": 50, "MET=F": 0.1,
});
/** How a position in `symbol` is counted: {kind, one, many (its unit in words), dec (decimals of a
    quantity), mult (what one unit's price is multiplied by), known (the contract size is known),
    margined, tradable, currency}. `type`: Yahoo's instrumentType / quoteType. */
export function sizingUnit(symbol, { type = "", currency = "", price = null } = {}){
  const s = K(symbol), t = K(type), cur = String(currency || "").trim() || "USD";
  const base = { kind: "share", one: "share", many: "shares", short: "sh", dec: 0, mult: 1, known: true, margined: false, tradable: true, currency: cur };
  if(/^FRED:/.test(s)) return { ...base, kind: "series", one: "unit", many: "units", short: "units", tradable: false };   // item 25
  if(s.includes("/")) return { ...base, kind: "ratio", one: "unit", many: "units", short: "units", tradable: false };   // item 20's ratios
  if(t === "CRYPTOCURRENCY"){
    const coin = s.replace(/-[A-Z]+$/, "") || s;
    // a step worth under a dime: BTC 6 decimals at 60,000, DOGE 1 at 0.15
    const dec = fin(price) && price > 0 ? Math.min(8, Math.max(0, Math.ceil(Math.log10(price)) + 1)) : 6;
    return { ...base, kind: "coin", one: coin, many: coin, short: coin, dec };
  }
  if(t === "FUTURE" || /=F$/.test(s)){
    const pt = FUTURE_POINT[s];
    return { ...base, kind: "contract", one: "contract", many: "contracts", short: "contracts", mult: pt || 1, known: !!pt, margined: true,
             currency: cur === "USX" ? "USD" : cur };
  }
  if(t === "CURRENCY" || /=X$/.test(s)){
    const m = /^([A-Z]{3})([A-Z]{3})=X$/.exec(s), one = m ? m[1] : /^[A-Z]{3}=X$/.test(s) ? "USD" : "unit", many = one === "unit" ? "units" : one;
    return { ...base, kind: "fx", one, many, short: many, margined: true };
  }
  if(t === "INDEX" || s.startsWith("^")) return { ...base, kind: "index", one: "unit", many: "units", short: "units", tradable: false };
  return base;
}

/* ---------------- sizing ---------------- */
/** q rounded down to `dec` decimals (a hair under a whole step, from floating point, is that step). */
export function floorTo(q, dec = 0){
  if(!fin(q)) return null;
  const f = 10 ** dec, x = q * f;
  return Math.floor(x + 1e-9 * Math.max(1, Math.abs(x))) / f;
}
export const roundTo = (v, d) => fin(v) ? Number(v.toFixed(Math.min(8, Math.max(0, d)))) : v;

/** The side the levels say: the stop under the entry is a long, over it a short; null without both. */
export const sideOf = (entry, stop) => fin(entry) && fin(stop) && entry !== stop ? (stop < entry ? "long" : "short") : null;

/** What is wrong with the numbers: {account?, risk?, entry?, stop?, target?} (texts). Missing ones
    (null) are no error here: `sizePosition` says what can be worked out without them. NaN is text
    that is no number. */
export function sizeErrors({ account = null, riskMode = "pct", risk = null, entry = null, stop = null, target = null } = {}){
  const e = {}, bad = v => v != null && !fin(v);
  if(bad(account)) e.account = "Enter an amount.";
  else if(account != null && account <= 0) e.account = "Enter an amount above zero.";
  if(bad(risk)) e.risk = riskMode === "usd" ? "Enter an amount." : "Enter a percentage.";
  else if(risk != null && risk <= 0) e.risk = "Enter a risk above zero.";
  else if(risk != null && riskMode === "pct" && risk > 100) e.risk = "At most 100%.";
  else if(risk != null && riskMode === "usd" && fin(account) && account > 0 && risk > account) e.risk = "More than the account size.";
  if(bad(entry)) e.entry = "Enter a price.";
  else if(entry != null && entry <= 0) e.entry = "Enter a price above zero.";
  if(bad(stop)) e.stop = "Enter a price.";
  else if(stop != null && stop <= 0) e.stop = "Enter a price above zero.";
  else if(fin(entry) && fin(stop) && entry === stop) e.stop = "The stop is the entry price.";
  if(bad(target)) e.target = "Enter a price.";
  else if(target != null && target <= 0) e.target = "Enter a price above zero.";
  else if(fin(target) && fin(entry) && fin(stop) && entry !== stop && (target - entry) * (entry - stop) <= 0)
    e.target = stop < entry ? "The stop is below the entry: the target goes above it." : "The stop is above the entry: the target goes below it.";
  return e;
}

/** Every figure of a position. account and target may be missing; `risk` = the percent of the account
    (riskMode "pct") or the amount ("usd"). Fields that cannot be worked out are null.
    -> {side, perUnit, budget, qty, value, valuePct, risk, riskPct, stopPct, targetPct, reward, rr,
        breakEven, maxQty, maxRisk, over (the value is more than the account), tooSmall (under one unit)} */
export function sizePosition({ account = null, riskMode = "pct", risk = null, entry = null, stop = null, target = null, unit = null } = {}){
  const u = unit || sizingUnit("");
  const err = sizeErrors({ account, riskMode, risk, entry, stop, target });
  const acc = fin(account) && !err.account ? account : null;
  const E = fin(entry) && !err.entry ? entry : null, S = E != null && fin(stop) && !err.stop ? stop : null;
  const T = S != null && fin(target) && !err.target ? target : null;
  const out = { side: sideOf(E, S), perUnit: null, budget: null, qty: null, value: null, valuePct: null, risk: null, riskPct: null,
                stopPct: null, targetPct: null, reward: null, rr: null, breakEven: null, maxQty: null, maxRisk: null, over: false, tooSmall: false, errors: err };
  if(!err.risk && fin(risk)) out.budget = riskMode === "usd" ? risk : acc != null ? acc * risk / 100 : null;
  if(E != null && acc != null && u.tradable && !u.margined) out.maxQty = floorTo(acc / (E * u.mult), u.dec);
  if(S == null) return out;
  const dist = Math.abs(E - S);
  out.perUnit = dist * u.mult;
  out.stopPct = (S - E) / E * 100;
  if(T != null){
    out.targetPct = (T - E) / E * 100;
    out.rr = Math.abs(T - E) / dist;
    out.breakEven = 100 / (1 + out.rr);
  }
  if(out.budget == null) return out;
  out.qty = floorTo(out.budget / out.perUnit, u.dec);
  out.tooSmall = !(out.qty > 0);
  out.value = out.qty * E * u.mult;
  out.risk = out.qty * out.perUnit;
  if(T != null) out.reward = out.qty * Math.abs(T - E) * u.mult;
  if(acc != null){
    out.valuePct = out.value / acc * 100;
    out.riskPct = out.risk / acc * 100;
    out.over = !u.margined && u.tradable && out.value > acc * (1 + 1e-9);
    if(out.maxQty != null) out.maxRisk = out.maxQty * out.perUnit;
  }
  return out;
}

/* ---------------- levels ---------------- */
/** A stop `mult` ATRs from the entry on the losing side, rounded to `dec`; null when it is not a price. */
export function atrStop({ entry, atr, mult, side = "long", dec = 2 }){
  if(!fin(entry) || !fin(atr) || !fin(mult) || !(atr > 0) || !(mult > 0)) return null;
  const p = roundTo(side === "short" ? entry + atr * mult : entry - atr * mult, dec);
  return p > 0 && p !== entry ? p : null;
}
/** The same distances on the other side of the entry (Long <-> Short): {stop, target}. */
export function mirrorLevels({ entry, stop, target }, dec = 2){
  const flip = v => fin(v) && fin(entry) ? roundTo(2 * entry - v, dec) : v;
  return { stop: flip(stop), target: flip(target) };
}
const tickOf = dec => 10 ** -Math.min(8, Math.max(0, dec));
/** Do the three levels make a position of `side`? */
export const levelsOk = (side, entry, stop, target) => fin(entry) && fin(stop) && fin(target) && entry > 0 && stop > 0 && target > 0
  && (side === "long" ? stop < entry && entry < target : side === "short" ? target < entry && entry < stop : false);
/** Level `part` ("entry" | "stop" | "target") of a position dragged to `price`: the levels that
    change. The stop and the target stay at least one tick on their own side of the entry; the entry
    takes the other two with it (the same distances). null when nothing can change. */
export function moveLevel(d, part, price, dec = 2){
  if(!d || !fin(price)) return null;
  const tick = tickOf(dec), long = d.side !== "short", p = roundTo(price, dec);
  if(part === "stop" || part === "target"){
    const above = part === "stop" ? !long : long;                      // the side of the entry it is on
    if(above) return { [part]: Math.max(p, roundTo(d.entry + tick, dec)) };
    const top = roundTo(d.entry - tick, dec);
    return top > 0 ? { [part]: Math.min(top, Math.max(roundTo(tick, dec), p)) } : null;
  }
  if(part !== "entry") return null;
  const low = Math.min(d.stop, d.target, d.entry);
  const delta = Math.max(p - d.entry, tick - low);                     // no level at or under zero
  return { entry: roundTo(d.entry + delta, dec), stop: roundTo(d.stop + delta, dec), target: roundTo(d.target + delta, dec) };
}
/** Where a new position's stop and target start for an entry at `entry`: the stop `mult` ATRs away
    (2% of the price without an ATR), the target DEFAULT_RR times that the other way. */
export function defaultLevels({ side = "long", entry, atr = null, mult = 2, dec = 2 }){
  const k = side === "short" ? -1 : 1;
  const stop0 = atrStop({ entry, atr, mult, side, dec });
  const dist = stop0 != null ? Math.abs(entry - stop0) : Math.max(tickOf(dec), roundTo(entry * 0.02, dec));
  // a long's stop and a short's target stay above zero
  const cap = Math.max(tickOf(dec), roundTo(entry / (side === "short" ? 2 * DEFAULT_RR : 2), dec));
  const d = Math.min(dist, cap);
  return { stop: roundTo(entry - k * d, dec), target: roundTo(entry + k * d * DEFAULT_RR, dec) };
}

/* ---------------- the stored drawing ---------------- */
/** A clean copy of a stored position drawing, or null when it is unusable. */
export function cleanPosition(d){
  if(!d || d.type !== "position" || !SIDES.includes(d.side)) return null;
  if(!fin(d.t1) || !fin(d.t2) || !levelsOk(d.side, d.entry, d.stop, d.target)) return null;
  return { ...d, t: fin(d.t) ? d.t : d.t1 };
}
/** The bars a new box spans, as indexes into the `n` bars on screen: `w` bars from the clicked one to
    the right, moved left where the data ends (so it is never left without width at the last bar). */
export function boxSpan(i, n, w){
  if(!(n > 0)) return null;
  const last = n - 1, at = Math.min(last, Math.max(0, Math.round(i)));
  const from = Math.max(0, Math.min(at, last - w));
  return { from, to: Math.min(last, from + w) };
}
/** A new box's width in bars: 15% of the bars in view, at least 8, at most 80. */
export const boxWidth = visible => Math.min(80, Math.max(8, Math.round((fin(visible) ? visible : 60) * 0.15)));

/* ---------------- words ---------------- */
/** The reward-to-risk ratio with one decimal ("3.0"). */
export const ratioText = rr => fin(rr) ? rr.toFixed(1) : "—";
export function pctWords(v, { sign = true, digits = 2 } = {}){
  if(!fin(v)) return "—";
  const r = Math.abs(v).toFixed(digits), zero = Number(r) === 0;
  return (v < 0 && !zero ? "-" : sign && v > 0 && !zero ? "+" : "") + r + "%";
}
/** "100", "0.25", "1,234" (fmt(v, d) groups the digits as the app does; no trailing zeros). */
export function qtyText(q, unit, fmt = (v, d) => v.toFixed(d)){
  if(!fin(q)) return "—";
  const t = fmt(q, unit?.dec ?? 0);
  return /\.\d*0+$/.test(t) ? t.replace(/\.?0+$/, "") : t;
}
/** "100 shares", "1 share", "0.25 BTC", "100,000 EUR"; short: "100 sh". A short form that is the plural
    word itself ("contracts", "units") has its singular for 1; an abbreviation ("sh") stays. */
export function qtyWords(q, unit, fmt, { short = false } = {}){
  const u = unit || sizingUnit(""), many = short ? u.short : u.many;
  return `${qtyText(q, u, fmt)} ${q === 1 && many === u.many ? u.one : many}`;
}
/** An amount in the instrument's currency: "$500.00", "-$500.00"; "500.00 JPY" for another. */
export function amountText(v, currency = "USD", { sign = false, fmt = (x, d) => x.toFixed(d) } = {}){
  if(!fin(v)) return "—";
  const r = fmt(Math.abs(v), 2), zero = Number(Math.abs(v).toFixed(2)) === 0;
  const s = v < 0 && !zero ? "-" : sign && v > 0 && !zero ? "+" : "";
  return !currency || currency === "USD" ? `${s}$${r}` : `${s}${r} ${currency}`;
}
/** The drawing's three labels from its figures: {target, entry, stop}. `priv` (the privacy eye): the
    prices, percentages and the ratio only, nothing that tells the account (shares, amounts). */
export function positionLabels(d, f, { unit = null, dec = 2, fmt = (v, n) => v.toFixed(n), priv = false } = {}){
  const u = unit || sizingUnit("");
  const money = !priv && fin(f.qty) && !f.tooSmall;
  const amount = (v, sign) => amountText(v, u.currency, { sign, fmt });
  const entry = [`${sideWord(d.side)} ${fmt(d.entry, dec)}`, `R:R ${ratioText(f.rr)}`];
  if(money) entry.push(qtyWords(f.qty, u, fmt, { short: true }), `risk ${amount(f.risk)}`);
  else if(!priv && f.tooSmall) entry.push(`risk under 1 ${u.one}`);
  return {
    target: `Target ${fmt(d.target, dec)} (${pctWords(f.targetPct)})` + (money ? ` · ${amount(f.reward, true)}` : ""),
    entry: entry.join(" · "),
    stop: `Stop ${fmt(d.stop, dec)} (${pctWords(f.stopPct)})` + (money ? ` · ${amount(-f.risk)}` : ""),
  };
}

/* ---------------- geometry ---------------- */
/** Labels stacked without overlapping: the wanted top of each (px, any order), the height of one, the
    room [lo, hi]; returns the tops in the order given. Each is moved as little as it must. */
export function stackLabels(tops, h, lo, hi, gap = 2){
  const order = tops.map((y, i) => [y, i]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const y = [];
  let prev = -Infinity;
  for(const [want] of order){ const v = Math.max(lo, want, prev + h + gap); y.push(v); prev = v; }
  let next = Infinity;
  for(let k = y.length - 1; k >= 0; k--){ const v = Math.min(y[k], hi - h, next - h - gap); y[k] = Math.max(lo, v); next = y[k]; }
  const out = [];
  order.forEach(([, i], k) => { out[i] = y[k]; });
  return out;
}
/** Which level of a drawn box (position-tool.js geometry {x1, x2, entry, stop, target (their y)}) is
    at (x, y): {part, d (distance, px), dot (an end's handle)} or null. `tol`: px to a level's line;
    `dotTol`: px to a handle. The nearest wins; a tie goes to the stop and the target. */
export function hitLevel(box, x, y, tol, dotTol = tol){
  if(!box || !fin(x) || !fin(y)) return null;
  let best = null;
  for(const part of ["stop", "target", "entry"]){
    const ly = box[part];
    if(!fin(ly)) continue;
    const dy = Math.abs(ly - y);
    const dot = [box.x1, box.x2].some(dx => Math.hypot(dx - x, ly - y) <= dotTol);
    const on = dy <= tol && x >= box.x1 - 2 && x <= box.x2 + 2;
    if(!dot && !on) continue;
    if(!best || dy < best.d) best = { part, d: dy, dot };
  }
  return best;
}
/** The level among `levels` ([{price, y}]) nearest to y within `tol` px, or null. */
export function snapLevel(y, levels, tol = 6){
  let best = null;
  for(const l of levels || []){
    if(!l || !fin(l.price) || !fin(l.y)) continue;
    const d = Math.abs(l.y - y);
    if(d <= tol && (!best || d < best.d)) best = { price: l.price, d };
  }
  return best ? best.price : null;
}
