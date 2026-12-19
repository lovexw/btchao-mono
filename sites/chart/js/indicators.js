/* ---------------- indicator math (pure, no DOM) ----------------
   Inputs are candle arrays [{time, open, high, low, close, volume}].
   Outputs are [{time, value}] series ready for lightweight-charts (Bollinger: {up, mid, lo} of
   such series; MACD: {line, signal, hist}).

   Item 49: every indicator is a *tracker*. track(kind, bars, params) computes the whole series
   (tracker.out, the same shape the xxxOf functions return) and keeps the small state the tail
   needs; updateLast(tracker, bar) then takes a live tick in O(1):
     - a bar with the last bar's time replaces it: the last value is recomputed from the state
       after the bar before it (never by undoing the old last bar, which would drift);
     - a later bar is appended: the old last bar is final, its state becomes the base.
   The full functions (smaOf, emaOf, ...) run the very same step code over every bar, so an
   incremental tail equals a full recompute (tests/indicators.test.js asserts it over a long
   seeded random walk of ticks). updateLast returns null when it cannot take the bar (an older
   bar, another time kind, no bars yet, or a value that disappeared): the caller then recomputes
   in full, as it does whenever history is prepended (item 18) or the bars were replaced.

   Item 51: every tracker also keeps its output ALIGNED to the bars: tracker.vals[i] is bar i's
   value (null while warming up), an array exactly as long as the bars (Bollinger / MACD: {up,
   mid, lo} / {line, signal, hist} of such arrays). The crosshair reads a value with one index
   (chart.js keeps the bar time -> index map) instead of scanning the series; updateLast keeps
   vals in step (the same index is replaced, an appended bar appends). `out` stays the
   whitespace-free {time, value} series the chart's setData wants. */

/* Each tracker class keeps `b*` fields (the state after every bar but the last: the base) and the
   same fields without the prefix (the state after the last bar). commit() makes the current state
   the base; step(i, bar) computes the current state from the base for bar i; value(i, bar) is the
   output for bar i (null while warming up). `closes` holds every bar's close (index = bar index). */
class Tracker {
  constructor(p){ this.p = p; this.closes = []; this.count = 0; this.lastTime = null; this.keys = null; this.vals = []; this.reset(); }
  init(cs){
    this.reset();
    this.closes = new Array(cs.length);
    this.vals = this.keys ? Object.fromEntries(this.keys.map(k => [k, []])) : [];
    for(let i = 0; i < cs.length; i++){
      const b = cs[i];
      this.closes[i] = b.close;
      this.commit();
      this.step(i, b);
      const v = this.value(i, b);
      putVal(this.vals, this.keys, i, v);
      if(v != null) writeOut(this.out, this.keys, b.time, v, false);
    }
    this.count = cs.length;
    this.lastTime = cs.length ? cs[cs.length - 1].time : null;
    return this;
  }
}

class SMA extends Tracker {
  reset(){ this.bs = 0; this.s = 0; this.out = []; }
  commit(){ this.bs = this.s; }
  step(i){ const n = this.p.n; let s = this.bs + this.closes[i]; if(i >= n) s -= this.closes[i - n]; this.s = s; }
  value(i){ return i >= this.p.n - 1 ? this.s / this.p.n : null; }
}
/* EMA seeded with the first close (emaArr). "No previous value" is bar 0 (the base is the initial
   state only there); numeric fields stay unboxed doubles (an `undefined` sentinel would make V8
   allocate a heap number on every step: MACD took 13 ms at 10,000 bars that way). */
class EMA extends Tracker {
  reset(){ this.k = 2 / (this.p.n + 1); this.be = 0; this.e = 0; this.out = []; }
  commit(){ this.be = this.e; }
  step(i){ const v = this.closes[i], k = this.k; this.e = i === 0 ? v : v*k + this.be*(1-k); }
  value(i){ return i >= this.p.n - 1 ? this.e : null; }
}
/* Bollinger Bands: population standard deviation over a running sum and sum of squares. */
class BB extends Tracker {
  reset(){ this.keys = ["up", "mid", "lo"]; this.bs = 0; this.bs2 = 0; this.s = 0; this.s2 = 0; this.out = { up: [], mid: [], lo: [] }; }
  commit(){ this.bs = this.s; this.bs2 = this.s2; }
  step(i){
    const n = this.p.n, v = this.closes[i];
    let s = this.bs + v, s2 = this.bs2 + v*v;
    if(i >= n){ const o = this.closes[i - n]; s -= o; s2 -= o*o; }
    this.s = s; this.s2 = s2;
  }
  value(i){
    const n = this.p.n; if(i < n - 1) return null;
    const m = this.s / n, sd = Math.sqrt(Math.max(0, this.s2/n - m*m)), k = this.p.mult;
    return { up: m + k*sd, mid: m, lo: m - k*sd };
  }
}
/* VWAP resets at each exchange-local day. Intraday bar times are already ts + the DST-aware
   offset from parseCandles (item 2), so reading them in UTC gives the local date. `p.key` can
   replace the reset key.
   Item 19: with extended hours shown, VWAP still resets at the REGULAR open, not at the pre-market
   open: the default key (vwapSessionKey) is VWAP_CARRY for a pre-market bar (candles.js marks it
   ext "pre"), which never resets; the day's first regular bar has a new day and resets; after-hours
   bars (ext "post") have their regular session's day and continue its VWAP. So a pre-market bar
   continues the previous session's VWAP (in Yahoo's data extended-hours volume is mostly 0, so the
   line runs on flat), and regular-only bars reset exactly as before. */
export const vwapDayKey = c => typeof c.time === "string" ? c.time : Math.floor(c.time / 86400);   // = the UTC date of dateStr()
/** A key value that never resets the VWAP (the bar joins the running one). */
export const VWAP_CARRY = Symbol("vwap carry");
/** Item 19: the VWAP reset key that resets at the regular open (see above). */
export const vwapSessionKey = c => c.ext === "pre" ? VWAP_CARRY : vwapDayKey(c);
/** Final audit A6: the reset key of a VWAP tracker's parameters: `p.key` when given; else, with `p.rule` (time.js
    tradeDateRule: futures, FX; the chart passes it through calcParams) the bar's TRADE date (periodKey), so a future's
    session VWAP starts at the session's open (CL=F: 18:00 New York the evening before), not at midnight six hours into
    it, and its Sunday evening is Monday's; else item 19's key (calendar days, from the regular open). */
export const vwapKeyOf = p => p.key || (p.rule ? (c => c.ext === "pre" ? VWAP_CARRY : periodKey(c.time, "day", p.rule)) : vwapSessionKey);
class VWAP extends Tracker {
  reset(){ this.kf = vwapKeyOf(this.p); this.bday = null; this.bcpv = 0; this.bcv = 0; this.day = null; this.cpv = 0; this.cv = 0; this.out = []; }
  commit(){ this.bday = this.day; this.bcpv = this.cpv; this.bcv = this.cv; }
  step(i, c){
    const d = this.kf(c);
    let day = this.bday, cpv = this.bcpv, cv = this.bcv;
    if(d !== VWAP_CARRY && d !== day){ day = d; cpv = 0; cv = 0; }
    const tp = (c.high + c.low + c.close) / 3, v = c.volume || 0;
    cpv += tp*v; cv += v;
    this.day = day; this.cpv = cpv; this.cv = cv;
  }
  value(){ return this.cv > 0 ? this.cpv / this.cv : null; }
}
/* RSI with Wilder smoothing: the first average is the mean of the first n changes. */
class RSI extends Tracker {
  reset(){ this.bag = 0; this.bal = 0; this.ag = 0; this.al = 0; this.out = []; }
  commit(){ this.bag = this.ag; this.bal = this.al; }
  step(i){
    const n = this.p.n;
    let ag = this.bag, al = this.bal;
    if(i >= 1){
      const ch = this.closes[i] - this.closes[i - 1], g = Math.max(ch, 0), l = Math.max(-ch, 0);
      if(i <= n){ ag += g; al += l; if(i === n){ ag /= n; al /= n; } }
      else { ag = (ag*(n-1) + g)/n; al = (al*(n-1) + l)/n; }
    }
    this.ag = ag; this.al = al;
  }
  value(i){ if(i < this.p.n) return null; return this.al === 0 ? 100 : 100 - 100/(1 + this.ag/this.al); }
}
/* MACD: EMA(f) − EMA(s) of the closes (each seeded with the first close), signal = EMA(sig) of
   that line (seeded with its first value), histogram = line − signal. Emitted from bar s−1. */
class MACD extends Tracker {
  reset(){
    const { f, s, sig } = this.p;
    this.keys = ["line", "signal", "hist"];
    this.kf = 2/(f+1); this.ks = 2/(s+1); this.kg = 2/(sig+1);
    this.bef = this.ef = 0; this.bes = this.es = 0; this.bsg = this.sg = 0; this.m = 0;
    this.out = { line: [], signal: [], hist: [] };
  }
  commit(){ this.bef = this.ef; this.bes = this.es; this.bsg = this.sg; }
  step(i){
    const v = this.closes[i], first = i === 0;          // every EMA is seeded at bar 0 (see EMA)
    const ef = first ? v : v*this.kf + this.bef*(1-this.kf);
    const es = first ? v : v*this.ks + this.bes*(1-this.ks);
    const m = ef - es;
    this.sg = first ? m : m*this.kg + this.bsg*(1-this.kg);
    this.ef = ef; this.es = es; this.m = m;
  }
  value(i){
    if(i < this.p.s - 1) return null;
    const h = this.m - this.sg;
    return { line: this.m, signal: this.sg, hist: h };      // item 42: chart.js colours the bars (histPoint)
  }
}
/* Average true range, Wilder smoothing (TradingView's ta.atr = rma(tr, n)): the first bar's true
   range is high − low, the first ATR (bar n−1) is the mean of the first n true ranges. */
class ATR extends Tracker {
  reset(){ this.bsum = 0; this.batr = 0; this.sum = 0; this.atr = 0; this.out = []; }   // atr is read from bar n-1 on
  commit(){ this.bsum = this.sum; this.batr = this.atr; }
  step(i, c){
    const n = this.p.n, pc = i ? this.closes[i - 1] : null;
    const tr = i === 0 ? c.high - c.low : Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
    let sum = this.bsum, atr = this.batr;
    if(i < n){ sum += tr; if(i === n - 1) atr = sum / n; }
    else atr = (atr*(n-1) + tr)/n;
    this.sum = sum; this.atr = atr;
  }
  value(i){ return i >= this.p.n - 1 ? this.atr : null; }
}

/* ---------------- item 36 part 2: the rest of the library ----------------
   These trackers keep the state after EVERY bar in arrays (index = bar index): step(i, bar) reads only indexes
   below i (final bars) and writes index i, so a replaced last bar is recomputed from the same base and commit()
   has nothing to do. Window aggregates (highest, lowest, sums, deviations) are summed over the window each time:
   exact (no running-sum drift) and O(window) per bar. The conventions are TradingView's published Pine
   definitions (ta.rma for RSI / ATR / ADX / Supertrend: the first value the mean of the first N inputs, then
   (x + (N - 1) * prev) / N; ta.stdev biased; ta.tr(true) for ATR, ta.tr for the DMI: no true range at bar 0; a
   division by zero is no value). */
class Arr extends Tracker { commit(){} }
const hlc3 = c => (c.high + c.low + c.close) / 3;
function hiOf(a, from, to){ let m = -Infinity; for(let j = from; j <= to; j++) if(a[j] > m) m = a[j]; return m; }
function loOf(a, from, to){ let m = Infinity; for(let j = from; j <= to; j++) if(a[j] < m) m = a[j]; return m; }
/** The mean of a[i - n + 1 .. i], or null (fewer than n entries, or one of them has no value: Pine's ta.sma of na). */
function smaAt(a, i, n){
  if(i - n + 1 < 0) return null;
  let s = 0;
  for(let j = i - n + 1; j <= i; j++){ const v = a[j]; if(v == null) return null; s += v; }
  return s / n;
}
/** Pine's ta.rma at bar i: `prev` its value at bar i - 1 (null: none yet: the mean of the last n inputs). */
function rmaAt(prev, src, i, n){
  if(prev == null) return smaAt(src, i, n);
  const v = src[i];
  return v == null ? null : (v + (n - 1) * prev) / n;
}
/** The true range of bar c after the close `pc` (null: the first bar: its high - low, ta.tr(true)). */
const trueRange = (c, pc) => pc == null ? c.high - c.low : Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
/** Days since 1970-01-01 of a bar time (fractional for intraday). */
const dayNumOf = t => typeof t === "string" ? Date.UTC(+t.slice(0, 4), +t.slice(5, 7) - 1, +t.slice(8, 10)) / 86400000 : t / 86400;
/** The calendar period (day, week from Monday, month, year) a bar time belongs to, as a comparable key (the same kind of
    key for every bar of one series). An intraday day's date is made once per day (memo), not once per bar.
    Fix round 1: with `rule` (time.js tradeDateRule: futures, FX) the period of the bar's TRADE date: an intraday bar at or
    after `rule.open` (exchange-local seconds of the day: CL=F's 18:00) is the next day's, and with `rule.roll` a
    Saturday or Sunday is Monday's (CL=F's Sunday-evening session is Monday's trade date, so its week and month too). */
let memoDay = NaN, memoYmd = "";
const ymdOfDay = n => n === memoDay ? memoYmd : (memoDay = n, memoYmd = new Date(n * 86400000).toISOString().slice(0, 10));
export function periodKey(t, per, rule = null){
  let n = Math.floor(dayNumOf(t));
  if(rule){
    if(rule.open != null && typeof t === "number" && t - n * 86400 >= rule.open) n += 1;
    if(rule.roll){ const dow = ((n + 4) % 7 + 7) % 7; if(dow === 6) n += 2; else if(dow === 0) n += 1; }   // 0 = Sunday
  }
  if(per === "week") return n - (((n + 3) % 7) + 7) % 7;       // 1970-01-01 was a Thursday: (n + 3) mod 7 = 0 on a Monday
  const own = typeof t === "string" && !rule;                  // the bar's own date is the key's
  if(per !== "month" && per !== "year") return own ? t.slice(0, 10) : n;
  const d = own ? t : ymdOfDay(n);
  return per === "month" ? d.slice(0, 7) : d.slice(0, 4);
}

/* Overlays */
/** Weighted moving average (ta.wma): the last N closes weighted N, N - 1, ... 1 (the latest the most). */
class WMA extends Arr {
  reset(){ this.out = []; }
  step(){}
  value(i){
    const n = this.p.n; if(i < n - 1) return null;
    let s = 0;
    for(let k = 0; k < n; k++) s += (n - k) * this.closes[i - k];
    return s / (n * (n + 1) / 2);
  }
}
/** Keltner Channels (TradingView's: basis = EMA(n) of the closes, bands = basis ± mult × ATR(atr), Wilder). The EMA
    is this app's (started at the first close, from bar n - 1, as the EMA kind: the same line as an EMA of length n). */
class KC extends Arr {
  reset(){ this.keys = ["up", "mid", "lo"]; this.k = 2 / (this.p.n + 1); this.e = []; this.tr = []; this.atr = []; this.out = { up: [], mid: [], lo: [] }; }
  step(i, c){
    const v = this.closes[i], k = this.k;
    this.e[i] = i === 0 ? v : v * k + this.e[i - 1] * (1 - k);
    this.tr[i] = trueRange(c, i ? this.closes[i - 1] : null);
    this.atr[i] = rmaAt(i ? this.atr[i - 1] : null, this.tr, i, this.p.atr);
  }
  value(i){
    const a = this.atr[i]; if(i < this.p.n - 1 || a == null) return null;
    const m = this.e[i], d = this.p.mult * a;
    return { up: m + d, mid: m, lo: m - d };
  }
}
/** Donchian Channels: the highest high and the lowest low of the last N bars (this one included), and their mean. */
class DC extends Arr {
  reset(){ this.keys = ["up", "mid", "lo"]; this.h = []; this.l = []; this.out = { up: [], mid: [], lo: [] }; }
  step(i, c){ this.h[i] = c.high; this.l[i] = c.low; }
  value(i){
    const n = this.p.n; if(i < n - 1) return null;
    const up = hiOf(this.h, i - n + 1, i), lo = loOf(this.l, i - n + 1, i);
    return { up, mid: (up + lo) / 2, lo };
  }
}
/** Ichimoku (TradingView's: conversion = the mean of the highest high and lowest low of `conv` bars, base the same of
    `base` bars, leading span A = (conversion + base) / 2 and B = the same mean of `spanB` bars, both drawn disp - 1 bars
    AHEAD (into the future past the last bar), the lagging span = the close drawn disp - 1 bars BACK).
    vals.a[i] / vals.b[i] are the spans drawn AT bar i (computed disp - 1 bars before it); vals.lag[i] the close of bar
    i + disp - 1 (null for the last disp - 1 bars). The spans past the last bar and the lagging span are drawn by
    chart.js' overlay primitive from `shiftedOf(part)` ({arr, shift}: the value at logical index j is arr[j - shift]). */
const donch = (h, l, i, n) => i < n - 1 ? null : (hiOf(h, i - n + 1, i) + loOf(l, i - n + 1, i)) / 2;
class ICHI extends Arr {
  reset(){
    this.keys = ["conv", "base", "a", "b", "lag"]; this.shift = Math.max(0, this.p.disp - 1);
    this.h = []; this.l = []; this.cv = []; this.bv = []; this.l1 = []; this.l2 = [];
    this.out = { conv: [], base: [], a: [], b: [], lag: [] };
  }
  step(i, c){
    const p = this.p;
    this.h[i] = c.high; this.l[i] = c.low;
    const cv = this.cv[i] = donch(this.h, this.l, i, p.conv), bv = this.bv[i] = donch(this.h, this.l, i, p.base);
    this.l1[i] = cv == null || bv == null ? null : (cv + bv) / 2;
    this.l2[i] = donch(this.h, this.l, i, p.spanB);
    if(i - this.shift >= 0 && this.shift > 0) this.vals.lag[i - this.shift] = this.closes[i];     // the lagging span of an earlier bar
  }
  value(i){
    const s = this.shift, a = i >= s ? this.l1[i - s] : null, b = i >= s ? this.l2[i - s] : null, conv = this.cv[i], base = this.bv[i];
    if(conv == null && base == null && a == null && b == null) return null;
    return { conv, base, a, b, lag: s === 0 ? this.closes[i] : null };
  }
  shiftedOf(part){
    if(part === "a") return { arr: this.l1, shift: this.shift };
    if(part === "b") return { arr: this.l2, shift: this.shift };
    if(part === "lag") return { arr: this.closes, shift: -this.shift };
    return null;
  }
}
/** Parabolic SAR: TradingView's ta.sar(start, inc, max), its published Pine reference ported step by step (the
    trend set at bar 1 by close > previous close; from bar 1 on). */
class PSAR extends Arr {
  reset(){ this.out = []; this.h = []; this.l = []; this.res = []; this.mm = []; this.acc = []; this.bel = []; }
  step(i, c){
    this.h[i] = c.high; this.l[i] = c.low;
    if(i === 0){ this.res[0] = this.mm[0] = this.acc[0] = this.bel[0] = null; return; }
    const { start, inc, max } = this.p;
    let result = this.res[i - 1], maxMin = this.mm[i - 1], acc = this.acc[i - 1], below = this.bel[i - 1], first = false;
    if(i === 1){
      if(this.closes[1] > this.closes[0]){ below = true; maxMin = c.high; result = this.l[0]; }
      else { below = false; maxMin = c.low; result = this.h[0]; }
      first = true; acc = start;
    }
    result = result + acc * (maxMin - result);
    if(below){ if(result > c.low){ first = true; below = false; result = Math.max(c.high, maxMin); maxMin = c.low; acc = start; } }
    else if(result < c.high){ first = true; below = true; result = Math.min(c.low, maxMin); maxMin = c.high; acc = start; }
    if(!first){
      if(below){ if(c.high > maxMin){ maxMin = c.high; acc = Math.min(acc + inc, max); } }
      else if(c.low < maxMin){ maxMin = c.low; acc = Math.min(acc + inc, max); }
    }
    if(below){ result = Math.min(result, this.l[i - 1]); if(i > 1) result = Math.min(result, this.l[i - 2]); }
    else { result = Math.max(result, this.h[i - 1]); if(i > 1) result = Math.max(result, this.h[i - 2]); }
    this.res[i] = result; this.mm[i] = maxMin; this.acc[i] = acc; this.bel[i] = below;
  }
  value(i){ return i >= 1 ? this.res[i] : null; }
}
/** Supertrend: TradingView's ta.supertrend(factor, atrPeriod) (hl2 ± factor × ATR, Wilder; the bands only tighten while
    the trend holds; direction -1 = up: the line is the lower band). Two parts, one of them empty at each bar: `up` (an
    uptrend's line, under the price) and `dn` (a downtrend's, over it), so each trend is its own line with a break. */
class ST extends Arr {
  reset(){ this.keys = ["up", "dn"]; this.tr = []; this.atr = []; this.ub = []; this.lb = []; this.st = []; this.dir = []; this.out = { up: [], dn: [] }; }
  step(i, c){
    const n = this.p.n, f = this.p.factor, pc = i ? this.closes[i - 1] : null;
    this.tr[i] = trueRange(c, pc);
    const atr = this.atr[i] = rmaAt(i ? this.atr[i - 1] : null, this.tr, i, n);
    if(atr == null){ this.ub[i] = this.lb[i] = this.st[i] = this.dir[i] = null; return; }
    const src = (c.high + c.low) / 2;
    let up = src + f * atr, lo = src - f * atr;
    const pLo = i ? this.lb[i - 1] ?? 0 : 0, pUp = i ? this.ub[i - 1] ?? 0 : 0;          // nz(band[1])
    lo = lo > pLo || (pc != null && pc < pLo) ? lo : pLo;
    up = up < pUp || (pc != null && pc > pUp) ? up : pUp;
    let d;
    if(!i || this.atr[i - 1] == null) d = 1;
    else if(this.st[i - 1] === pUp) d = c.close > up ? -1 : 1;
    else d = c.close < lo ? 1 : -1;
    this.ub[i] = up; this.lb[i] = lo; this.dir[i] = d; this.st[i] = d === -1 ? lo : up;
  }
  value(i){
    const s = this.st[i]; if(s == null) return null;
    return this.dir[i] < 0 ? { up: s, dn: null } : { up: null, dn: s };
  }
}
/** VWAP with standard-deviation bands (TradingView's ta.vwap(hlc3, anchor, mult): the volume-weighted deviation,
    sqrt(Σ v·tp² / Σ v − vwap²)); the same session reset as the VWAP tracker (item 19: at the regular open; final audit
    A6: a future's at its session's open, vwapKeyOf). */
class VWAPB extends Arr {
  reset(){ this.kf = vwapKeyOf(this.p); this.keys = ["mid", "up1", "lo1", "up2", "lo2"]; this.day = []; this.cpv = []; this.cv = []; this.c2 = []; this.out = { mid: [], up1: [], lo1: [], up2: [], lo2: [] }; }
  step(i, c){
    const d = this.kf(c);
    let day = i ? this.day[i - 1] : null, cpv = i ? this.cpv[i - 1] : 0, cv = i ? this.cv[i - 1] : 0, c2 = i ? this.c2[i - 1] : 0;
    if(d !== VWAP_CARRY && d !== day){ day = d; cpv = 0; cv = 0; c2 = 0; }
    const tp = hlc3(c), v = c.volume || 0;
    cpv += tp * v; cv += v; c2 += tp * tp * v;
    this.day[i] = day; this.cpv[i] = cpv; this.cv[i] = cv; this.c2[i] = c2;
  }
  value(i){
    const cv = this.cv[i]; if(!(cv > 0)) return null;
    const m = this.cpv[i] / cv, sd = Math.sqrt(Math.max(0, this.c2[i] / cv - m * m)), k1 = this.p.m1, k2 = this.p.m2;
    return { mid: m, up1: m + k1 * sd, lo1: m - k1 * sd, up2: m + k2 * sd, lo2: m - k2 * sd };
  }
}
/** Anchored VWAP: hlc3 weighted by volume from the anchor bar on (`from`: its chart time, chart.js projects the stored
    anchor onto the bars on screen; null: not in them, nothing drawn). */
class AVWAP extends Arr {
  reset(){ this.cpv = []; this.cv = []; this.out = []; }
  on(c){ const f = this.p.from; return f != null && typeof c.time === typeof f && c.time >= f; }
  step(i, c){
    if(!this.on(c)){ this.cpv[i] = 0; this.cv[i] = 0; return; }
    const v = c.volume || 0;
    this.cpv[i] = (i ? this.cpv[i - 1] : 0) + hlc3(c) * v; this.cv[i] = (i ? this.cv[i - 1] : 0) + v;
  }
  value(i, c){ return this.on(c) && this.cv[i] > 0 ? this.cpv[i] / this.cv[i] : null; }
}
/** The high, low and close of the PREVIOUS calendar period (`per`: day, week, month, year) at every bar: the regular
    session's bars only (item 19: a pre-market bar shows the last complete period before its own, an after-hours bar
    its session's), so on daily bars and `per` day: the bar before's. Subclasses turn them into their outputs.
    Fix round 1: `rule` (time.js tradeDateRule, from the chart's meta) makes the periods trade dates: a future's day runs
    from 18:00 the evening before to 17:00, a weekend bar is Monday's (periodKey).
    Final audit A6: with `ref` (periodLookup over the daily bars of an intraday chart, the monthly bars of a weekly one,
    which the chart hands in once the loader has them) a bar shows the prior period of the HIGHER-TIMEFRAME bars, as
    TradingView's pivots read request.security of the daily bar: the official close (not the last 5-minute bar's), a
    future's settlement (not its last trade before 17:00), the daily bar's own extremes (Yahoo's 5-minute crypto bars
    miss some), and on W the month / year of the monthly bars (a week across a year's end no longer takes its January
    days into the old year). The chart's own bars stand in where the lookup has no final period for it (not loaded
    yet, offline, the newest daily bar still forming), and where it LACKS the period the chart's own bars hold before
    this one (a daily row Yahoo has not filled yet: BTC-USD's on 11-30 was null; `lack[i]`), except a day the exchange
    folds into the next trade date (`ref.folds`: a future's US-holiday session, Thanksgiving's evening at CME).
    Fix round 1: "lacks" is judged by the period's LAST unit (day; month on W), not only its key: the rows' period must
    run as late as the chart's own bars of it (`ref.prev(Q).last` >= the own bars' last unit of that period), and hold
    no empty row (`gap`). A week whose Sunday row Yahoo sent empty (BTC-USD's 11-29) is otherwise whole by its key and
    closed on Saturday's close: now the chart's own week stands, lacking, until the row is filled. */
class PHLC extends Arr {
  reset(){ this.key = []; this.cu = []; this.pu = []; this.ch = []; this.cl = []; this.cc = []; this.ph = []; this.pl = []; this.pc = []; this.sh = []; this.sl = []; this.sc = []; this.lack = []; this.out = this.keys ? Object.fromEntries(this.keys.map(k => [k, []])) : []; }
  step(i, c){
    const j = i - 1, ref = this.p.ref, rule = this.p.rule || null;
    let key = i ? this.key[j] : undefined, ch = i ? this.ch[j] : null, cl = i ? this.cl[j] : null, cc = i ? this.cc[j] : null;
    let ph = i ? this.ph[j] : null, pl = i ? this.pl[j] : null, pc = i ? this.pc[j] : null;
    // cu / pu: the last unit (the rows' own: a day, or on W a month) of the chart's own current / previous period
    let cu = i ? this.cu[j] : undefined, pu = i ? this.pu[j] : undefined;
    const k = periodKey(c.time, this.p.per || "day", rule);
    let show, su;                                    // su: the last unit of the period the chart's own bars show
    if(c.ext === "pre" || c.ext === "post"){
      const fresh = c.ext === "pre" && key !== undefined && k !== key;
      show = fresh ? [ch, cl, cc] : [ph, pl, pc]; su = fresh ? cu : pu;
    } else {
      if(k !== key){ if(key !== undefined){ ph = ch; pl = cl; pc = cc; pu = cu; } key = k; ch = c.high; cl = c.low; }
      else { ch = Math.max(ch, c.high); cl = Math.min(cl, c.low); }
      cc = c.close;
      if(ref) cu = periodKey(c.time, ref.unit, rule);
      show = [ph, pl, pc]; su = pu;
    }
    let lack = false;
    if(ref){
      const r = ref.prev(k);
      if(r && (su === undefined || (!r.gap && (r.last >= su || ref.folds(su))))) show = [r.h, r.l, r.c];
      else if(r) lack = true;
    }
    this.key[i] = key; this.cu[i] = cu; this.pu[i] = pu; this.ch[i] = ch; this.cl[i] = cl; this.cc[i] = cc; this.ph[i] = ph; this.pl[i] = pl; this.pc[i] = pc;
    this.sh[i] = show[0]; this.sl[i] = show[1]; this.sc[i] = show[2]; this.lack[i] = lack;
  }
  /** Final audit A6: the last bar's prior period came from the chart's own bars because the lookup lacks one they hold. */
  lacking(){ return this.count > 0 && !!this.lack[this.count - 1]; }
}
/** Final audit A6: the prior periods' high, low and close from higher-timeframe bars `rows` (ascending, times
    "YYYY-MM-DD": the daily bars for an intraday chart, the monthly bars for a weekly one), for PHLC's `ref`. `per`:
    the period (day / week / month / year; no finer than `unit`, the rows' own: "day" or "month"; week is no whole
    number of months); `rule`: the chart's trade-date rule (periodKey: a future's Sunday row is Monday's). A row is
    final once a later row exists or its unit is before `asOf` (the chart's newest unit when the rows were asked:
    that unit had begun, so every one before it had ended); a period counts once its last row is final, and never
    the first period of the rows (it may begin before them). `folds(dayKey)`: a day the exchange folds into the next
    trade date (rows of unit "day"). -> {prev(Q): the period before the chart's period Q ({h, l, c, key, last: its last
    row's unit key, gap: a row in it came without values}) or null, newest: the last period's key, unit, folds} or null
    (no rows, or a period the rows cannot give). Fix round 1: `last` and `gap` let PHLC tell a period the rows hold
    whole from one they lack a day of (a daily row Yahoo sent empty inside a week, a month or a year). */
const PER_RANK = { day: 0, week: 1, month: 2, year: 3 };
export function periodLookup(rows, { per = "day", unit = "day", rule = null, asOf = null, folds = null } = {}){
  if(!(PER_RANK[per] >= PER_RANK[unit]) || (unit === "month" && per === "week")) return null;
  const keys = [], hs = [], ls = [], cs = [], lastG = [], gaps = [];
  let newestG = null, gapK;                                    // gapK: the period of an empty row not yet begun
  const fin = v => typeof v === "number" && Number.isFinite(v);
  for(const b of rows || []){
    if(!b || typeof b.time !== "string") continue;
    const t = dayNumOf(b.time) * 86400, k = periodKey(t, per, rule), j = keys.length - 1;
    if(j >= 0 && k < keys[j]) continue;                        // out of order: never a period back in time
    if(!fin(b.high) || !fin(b.low) || !fin(b.close)){          // an empty row: its period is not whole
      if(j >= 0 && keys[j] === k) gaps[j] = true; else gapK = k;
      continue;
    }
    const g = periodKey(t, unit, rule);
    if(j >= 0 && keys[j] === k){ if(b.high > hs[j]) hs[j] = b.high; if(b.low < ls[j]) ls[j] = b.low; cs[j] = b.close; lastG[j] = g; }
    else { keys.push(k); hs.push(b.high); ls.push(b.low); cs.push(b.close); lastG.push(g); gaps.push(gapK === k); }
    newestG = g;
  }
  if(!keys.length) return null;
  const upTo = asOf != null && asOf > newestG ? asOf : newestG;    // a row of a unit before this is final
  const fold = unit === "day" && typeof folds === "function" ? folds : () => false;
  let memoQ, memoR = null;
  return {
    newest: keys[keys.length - 1],
    unit,
    folds: fold,
    prev(Q){
      if(Q === memoQ) return memoR;
      let lo = 0, hi = keys.length - 1, at = -1;
      while(lo <= hi){ const m = (lo + hi) >> 1; if(keys[m] < Q){ at = m; lo = m + 1; } else hi = m - 1; }
      memoQ = Q;
      return memoR = at >= 1 && lastG[at] < upTo ? { h: hs[at], l: ls[at], c: cs[at], key: keys[at], last: lastG[at], gap: !!gaps[at] } : null;
    },
  };
}
/** Previous day's high, low and close as lines. */
class PDL extends PHLC {
  reset(){ this.keys = ["h", "l", "c"]; super.reset(); }
  value(i){ const h = this.sh[i]; return h == null ? null : { h, l: this.sl[i], c: this.sc[i] }; }
}
/** Classic pivot points of the prior period: P = (H + L + C) / 3, R1 = 2P − L, S1 = 2P − H, R2 = P + (H − L),
    S2 = P − (H − L), R3 = P + 2(H − L), S3 = P − 2(H − L) (TradingView's "Classic" type). */
class PIV extends PHLC {
  reset(){ this.keys = ["p", "r1", "s1", "r2", "s2", "r3", "s3"]; super.reset(); }
  value(i){
    const H = this.sh[i]; if(H == null) return null;
    const L = this.sl[i], C = this.sc[i], P = (H + L + C) / 3, R = H - L;
    return { p: P, r1: 2 * P - L, s1: 2 * P - H, r2: P + R, s2: P - R, r3: P + 2 * R, s3: P - 2 * R };
  }
}
/** The 52-week high and low (the highest high, lowest low of the bars of the last 364 days, this one included), only
    where the bars go back at least that far (a shorter history would give a "52-week" value of a few months). */
export const WEEKS52_DAYS = 364;
/* A year of hourly bars is a window of thousands: the highest / lowest are read from blocks of BLK bars (each block's
   own, recomputed for the block the last bar is in), so a bar costs O(BLK + window / BLK), not O(window). */
const BLK = 64;
class HL52 extends Arr {
  reset(){ this.keys = ["h", "l"]; this.h = []; this.l = []; this.dn = []; this.st = []; this.bh = []; this.bl = []; this.out = { h: [], l: [] }; }
  step(i, c){
    this.h[i] = c.high; this.l[i] = c.low; this.dn[i] = dayNumOf(c.time);
    const b = (i / BLK) | 0;
    this.bh[b] = hiOf(this.h, b * BLK, i); this.bl[b] = loOf(this.l, b * BLK, i);
    let s = i ? this.st[i - 1] : 0;
    while(s < i && this.dn[s] <= this.dn[i] - WEEKS52_DAYS) s++;
    this.st[i] = s;
  }
  /** max (sign 1) / min (-1) of a[from..to] through the blocks. */
  span(a, blocks, from, to, hi){
    let m = hi ? -Infinity : Infinity, j = from;
    const better = v => hi ? v > m : v < m;
    for(; j <= to && j % BLK; j++) if(better(a[j])) m = a[j];
    for(; j + BLK - 1 <= to; j += BLK){ const v = blocks[j / BLK]; if(better(v)) m = v; }
    for(; j <= to; j++) if(better(a[j])) m = a[j];
    return m;
  }
  value(i){
    if(this.dn[0] > this.dn[i] - WEEKS52_DAYS) return null;
    return { h: this.span(this.h, this.bh, this.st[i], i, true), l: this.span(this.l, this.bl, this.st[i], i, false) };
  }
}

/* Panes */
/** Stochastic (TradingView's: %K = SMA(smooth) of 100 × (close − lowest low) / (highest high − lowest low) over k
    bars, %D = SMA(d) of %K; a flat range has no value). */
class STOCH extends Arr {
  reset(){ this.keys = ["k", "d"]; this.h = []; this.l = []; this.raw = []; this.kk = []; this.out = { k: [], d: [] }; }
  step(i, c){
    const n = this.p.k;
    this.h[i] = c.high; this.l[i] = c.low;
    let r = null;
    if(i >= n - 1){ const hh = hiOf(this.h, i - n + 1, i), ll = loOf(this.l, i - n + 1, i); r = hh === ll ? null : 100 * (c.close - ll) / (hh - ll); }
    this.raw[i] = r;
    this.kk[i] = smaAt(this.raw, i, this.p.smooth);
  }
  value(i){ const k = this.kk[i]; return k == null ? null : { k, d: smaAt(this.kk, i, this.p.d) }; }
}
/** Wilder's RSI at every bar into arrays (the RSI tracker's arithmetic), for the kinds built on it. */
function rsiStep(t, i, n){
  let ag = i ? t.ag[i - 1] : 0, al = i ? t.al[i - 1] : 0;
  if(i >= 1){
    const ch = t.closes[i] - t.closes[i - 1], g = Math.max(ch, 0), l = Math.max(-ch, 0);
    if(i <= n){ ag += g; al += l; if(i === n){ ag /= n; al /= n; } }
    else { ag = (ag * (n - 1) + g) / n; al = (al * (n - 1) + l) / n; }
  }
  t.ag[i] = ag; t.al[i] = al;
  return i < n ? null : al === 0 ? 100 : 100 - 100 / (1 + ag / al);
}
/** Stochastic RSI (TradingView's: the stochastic of RSI(rsi) over `stoch` bars, smoothed by SMA(k) = %K, then
    SMA(d) of %K = %D). */
class SRSI extends Arr {
  reset(){ this.keys = ["k", "d"]; this.ag = []; this.al = []; this.r = []; this.raw = []; this.kk = []; this.out = { k: [], d: [] }; }
  step(i){
    const n = this.p.stoch;
    this.r[i] = rsiStep(this, i, this.p.rsi);
    let raw = null;
    if(i - n + 1 >= this.p.rsi){ const hh = hiOf(this.r, i - n + 1, i), ll = loOf(this.r, i - n + 1, i); raw = hh === ll ? null : 100 * (this.r[i] - ll) / (hh - ll); }
    this.raw[i] = raw;
    this.kk[i] = smaAt(this.raw, i, this.p.k);
  }
  value(i){ const k = this.kk[i]; return k == null ? null : { k, d: smaAt(this.kk, i, this.p.d) }; }
}
/** ADX with ±DI (TradingView's "Directional Movement Index": +DM / −DM and the true range from bar 1, each Wilder-
    smoothed over `di`; ±DI = 100 × smoothed DM / smoothed TR (the last value kept where it has none: fixnan);
    ADX = 100 × RMA(adx) of |+DI − −DI| / (+DI + −DI)). */
class ADX extends Arr {
  reset(){ this.keys = ["adx", "plus", "minus"]; this.h = []; this.l = []; this.tr = []; this.pdm = []; this.mdm = []; this.str = []; this.sp = []; this.sm = [];
           this.pl = []; this.mi = []; this.ratio = []; this.ax = []; this.out = { adx: [], plus: [], minus: [] }; }
  step(i, c){
    const n = this.p.di;
    this.h[i] = c.high; this.l[i] = c.low;
    if(i === 0){ this.tr[0] = this.pdm[0] = this.mdm[0] = null; }
    else {
      const up = c.high - this.h[i - 1], dn = this.l[i - 1] - c.low;
      this.pdm[i] = up > dn && up > 0 ? up : 0; this.mdm[i] = dn > up && dn > 0 ? dn : 0;
      this.tr[i] = trueRange(c, this.closes[i - 1]);
    }
    const prev = a => i ? a[i - 1] : null;
    const str = this.str[i] = rmaAt(prev(this.str), this.tr, i, n);
    const sp = this.sp[i] = rmaAt(prev(this.sp), this.pdm, i, n), sm = this.sm[i] = rmaAt(prev(this.sm), this.mdm, i, n);
    const ok = str != null && str !== 0;
    const plus = this.pl[i] = ok && sp != null ? 100 * sp / str : prev(this.pl), minus = this.mi[i] = ok && sm != null ? 100 * sm / str : prev(this.mi);
    const sum = plus == null || minus == null ? null : plus + minus;
    this.ratio[i] = sum == null ? null : Math.abs(plus - minus) / (sum === 0 ? 1 : sum);
    this.ax[i] = rmaAt(prev(this.ax), this.ratio, i, this.p.adx);
  }
  value(i){
    const plus = this.pl[i]; if(plus == null) return null;
    const a = this.ax[i];
    return { adx: a == null ? null : 100 * a, plus, minus: this.mi[i] };
  }
}
/** On-balance volume (ta.obv): the running sum of ± volume by the close's direction, from bar 1 (counted from the first
    bar loaded: its level depends on where the history starts, its moves do not). */
class OBV extends Arr {
  reset(){ this.o = []; this.out = []; }
  step(i, c){
    if(i === 0){ this.o[0] = null; return; }
    const ch = this.closes[i] - this.closes[i - 1];
    this.o[i] = (this.o[i - 1] ?? 0) + Math.sign(ch) * (c.volume || 0);
  }
  value(i){ return this.o[i]; }
}
/** Commodity channel index (TradingView's: (hlc3 − SMA(n)) / (0.015 × the mean absolute deviation over n)). */
class CCI extends Arr {
  reset(){ this.tp = []; this.out = []; }
  step(i, c){ this.tp[i] = hlc3(c); }
  value(i){
    const n = this.p.n; if(i < n - 1) return null;
    let s = 0; for(let j = i - n + 1; j <= i; j++) s += this.tp[j];
    const m = s / n;
    let d = 0; for(let j = i - n + 1; j <= i; j++) d += Math.abs(this.tp[j] - m);
    d /= n;
    return d === 0 ? null : (this.tp[i] - m) / (0.015 * d);
  }
}
/** Williams %R: 100 × (close − highest high) / (highest high − lowest low) over n bars (0 to −100). */
class WPR extends Arr {
  reset(){ this.h = []; this.l = []; this.out = []; }
  step(i, c){ this.h[i] = c.high; this.l[i] = c.low; }
  value(i){
    const n = this.p.n; if(i < n - 1) return null;
    const hh = hiOf(this.h, i - n + 1, i), ll = loOf(this.l, i - n + 1, i);
    return hh === ll ? null : 100 * (this.closes[i] - hh) / (hh - ll);
  }
}
/** Money flow index (ta.mfi(hlc3, n)): 100 − 100 / (1 + Σ rising money flow / Σ falling) over n bars; bar 0, which
    has no change, counts on both sides as in Pine. */
class MFI extends Arr {
  reset(){ this.tp = []; this.pos = []; this.neg = []; this.out = []; }
  step(i, c){
    const tp = this.tp[i] = hlc3(c), mf = tp * (c.volume || 0), ch = i ? tp - this.tp[i - 1] : null;
    this.pos[i] = ch == null || ch > 0 ? mf : 0; this.neg[i] = ch == null || ch < 0 ? mf : 0;
  }
  value(i){
    const n = this.p.n; if(i < n - 1) return null;
    let up = 0, dn = 0; for(let j = i - n + 1; j <= i; j++){ up += this.pos[j]; dn += this.neg[j]; }
    if(dn === 0) return up === 0 ? null : 100;
    return 100 - 100 / (1 + up / dn);
  }
}
/** Rate of change: 100 × (close − the close n bars ago) / that close. */
class ROC extends Arr {
  reset(){ this.out = []; }
  step(){}
  value(i){ const n = this.p.n; if(i < n) return null; const b = this.closes[i - n]; return b === 0 ? null : 100 * (this.closes[i] - b) / b; }
}
/** Volume with its moving average (SMA n) and the relative volume (volume / average: chart.js colours the bars). */
class VOLMA extends Arr {
  reset(){ this.keys = ["vol", "ma", "rv"]; this.v = []; this.out = { vol: [], ma: [], rv: [] }; }
  step(i, c){ this.v[i] = c.volume || 0; }
  value(i){ const ma = smaAt(this.v, i, this.p.n); return { vol: this.v[i], ma, rv: ma > 0 ? this.v[i] / ma : null }; }
}
/** Rolling volatility: the sample standard deviation of the last n log returns, annualised (× `ann`: the square root
    of the bars in a year, chart.js passes it for the bars on screen), in percent. */
class HV extends Arr {
  reset(){ this.lr = []; this.out = []; }
  step(i){ const a = i ? this.closes[i - 1] : 0, b = this.closes[i]; this.lr[i] = i && a > 0 && b > 0 ? Math.log(b / a) : null; }
  value(i){
    const n = this.p.n; if(i < n) return null;
    let s = 0; for(let j = i - n + 1; j <= i; j++){ const v = this.lr[j]; if(v == null) return null; s += v; }
    const m = s / n;
    let q = 0; for(let j = i - n + 1; j <= i; j++) q += (this.lr[j] - m) ** 2;
    return 100 * Math.sqrt(q / (n - 1)) * (this.p.ann || 1);
  }
}
/** Drawdown from the peak: 100 × (close / the highest close so far − 1) (0 at a new high), from the first bar loaded. */
class DD extends Arr {
  reset(){ this.pk = []; this.out = []; }
  step(i){ const c = this.closes[i]; this.pk[i] = i ? Math.max(this.pk[i - 1], c) : c; }
  value(i){ const p = this.pk[i]; return p > 0 ? 100 * (this.closes[i] / p - 1) : null; }
}

const KINDS = { sma: SMA, ema: EMA, bb: BB, vwap: VWAP, rsi: RSI, macd: MACD, atr: ATR,
                wma: WMA, kc: KC, dc: DC, ichimoku: ICHI, psar: PSAR, supertrend: ST, vwapb: VWAPB, avwap: AVWAP,
                pdl: PDL, pivots: PIV, hl52: HL52, stoch: STOCH, srsi: SRSI, adx: ADX, obv: OBV, cci: CCI, wpr: WPR,
                mfi: MFI, roc: ROC, volma: VOLMA, hv: HV, dd: DD };
const DEFAULTS = { sma: { n: 20 }, ema: { n: 9 }, bb: { n: 20, mult: 2 }, vwap: {}, rsi: { n: 14 },
                   macd: { f: 12, s: 26, sig: 9 }, atr: { n: 14 },
                   wma: { n: 9 }, kc: { n: 20, mult: 2, atr: 10 }, dc: { n: 20 }, ichimoku: { conv: 9, base: 26, spanB: 52, disp: 26 },
                   psar: { start: 0.02, inc: 0.02, max: 0.2 }, supertrend: { n: 10, factor: 3 }, vwapb: { m1: 1, m2: 2 }, avwap: { from: null },
                   pdl: { per: "day" }, pivots: { per: "day" }, hl52: {}, stoch: { k: 14, smooth: 1, d: 3 }, srsi: { rsi: 14, stoch: 14, k: 3, d: 3 },
                   adx: { di: 14, adx: 14 }, obv: {}, cci: { n: 20 }, wpr: { n: 14 }, mfi: { n: 14 }, roc: { n: 9 }, volma: { n: 20 },
                   hv: { n: 20, ann: 1 }, dd: {} };
/** Indicator kinds a tracker exists for. */
export const TRACKED = Object.keys(KINDS);

/** Write the output point(s) for `time` (replace the last point or push a new one). Item 36 part 2: a part without a
    value at this bar (a Supertrend's other direction, a span not started yet) is a whitespace point {time}. */
function writeOut(out, keys, time, v, replace){
  if(!keys){
    const pt = { time, value: v };
    if(replace) out[out.length - 1] = pt; else out.push(pt);
    return pt;
  }
  const pt = {};
  for(const k of keys){
    const x = v[k], p = x == null ? { time } : { time, value: x };
    pt[k] = p;
    if(replace) out[k][out[k].length - 1] = p; else out[k].push(p);
  }
  return pt;
}
/** Item 51: bar i's value into the aligned arrays (null while warming up). i is at most their
    length, so an appended bar extends them by one. */
function putVal(vals, keys, i, v){
  if(!keys){ vals[i] = v == null ? null : v; return; }
  for(const k of keys) vals[k][i] = v == null ? null : v[k];
}
const lastOutTime = (out, keys) => { const a = keys ? out[keys[0]] : out; return a.length ? a[a.length - 1].time : undefined; };

/** A tracker over `cs` for `kind` (sma, ema, bb, vwap, rsi, macd, atr) with `params` (defaults:
    sma/ema n, bb n+mult, rsi/atr n, macd f+s+sig). Its `out` is the full output series, its
    `vals` the same values aligned to `cs` (item 51: vals[i] for bar i, null while warming up). */
export function track(kind, cs, params = {}){
  const C = KINDS[kind];
  if(!C) throw new Error("no tracker for indicator " + kind);
  return new C({ ...DEFAULTS[kind], ...params }).init(cs || []);
}

/** A live tick for tracker `tr`: `bar` replaces the last bar (same time) or is appended (later
    time). Updates tr.out in place and returns {point}: the new last output point(s) (one
    {time, value}; Bollinger {up, mid, lo}; MACD {line, signal, hist}) or null while the indicator
    is still warming up. Returns null when the bar cannot be taken incrementally (no bars yet,
    another time kind, an older bar, or a value that existed and is now gone): recompute in full. */
export function updateLast(tr, bar){
  if(!tr || !bar || tr.lastTime == null) return null;
  if(typeof bar.time !== typeof tr.lastTime || bar.time < tr.lastTime) return null;
  let i;
  if(bar.time === tr.lastTime) i = tr.count - 1;
  else { i = tr.count; tr.commit(); tr.count++; tr.lastTime = bar.time; }
  tr.closes[i] = bar.close;
  tr.step(i, bar);
  const v = tr.value(i, bar);
  putVal(tr.vals, tr.keys, i, v);                    // item 51: the aligned output stays as long as the bars
  const had = lastOutTime(tr.out, tr.keys) === bar.time;
  if(v == null) return had ? null : { point: null };
  return { point: writeOut(tr.out, tr.keys, bar.time, v, had) };
}

/* ---- full series (the same step code as the trackers) ---- */
export const smaOf = (cs, n) => track("sma", cs, { n }).out;
export function emaArr(vals, n){ const out=new Array(vals.length); const k=2/(n+1); let e;
  for(let i=0;i<vals.length;i++){ const v=vals[i]; e = e===undefined ? v : v*k + e*(1-k); out[i]=e; } return out; }
export const emaOf = (cs, n) => track("ema", cs, { n }).out;
export const bbOf = (cs, n = 20, mult = 2) => track("bb", cs, { n, mult }).out;
export const vwapOf = cs => track("vwap", cs).out;
export const rsiOf = (cs, n = 14) => track("rsi", cs, { n }).out;
export const macdOf = (cs, f = 12, s = 26, sig = 9) => track("macd", cs, { f, s, sig }).out;
export const atrOf = (cs, n = 14) => track("atr", cs, { n }).out;

/* ---------------- item 36 part 2: the volume profile of the bars in view ----------------
   volumeProfile(bars, from, to, rows, vaPct): the volume of bars[from..to] by price. The price range (lowest low to
   highest high of those bars) is cut into `rows` equal rows; each bar's volume is spread evenly over its own low-high
   range (a row gets the share its overlap is of the bar's range; a bar with no range puts it all in its close's row).
   The point of control is the row with the most volume (the lower one on a tie); the value area grows from it one row
   at a time, taking the neighbour with more volume (both on a tie), until it holds vaPct % of the volume. `up` is the
   part of a row's volume from bars that closed at or above their open. Null when the bars hold no volume. */
export function volumeProfile(bars, from, to, rows = 24, vaPct = 70){
  const a = Math.max(0, from | 0), b = Math.min((bars?.length ?? 0) - 1, to | 0);
  if(!(b >= a) || !(rows >= 1)) return null;
  let lo = Infinity, hi = -Infinity;
  for(let i = a; i <= b; i++){ const c = bars[i]; if(!((c.volume || 0) > 0)) continue; if(c.low < lo) lo = c.low; if(c.high > hi) hi = c.high; }
  if(!(hi >= lo) || !Number.isFinite(lo) || !Number.isFinite(hi)) return null;
  const n = rows | 0, flat = hi === lo, step = flat ? 1 : (hi - lo) / n;
  const vol = new Array(n).fill(0), up = new Array(n).fill(0);
  const rowOf = p => flat ? 0 : Math.min(n - 1, Math.max(0, Math.floor((p - lo) / step)));
  let total = 0;
  for(let i = a; i <= b; i++){
    const c = bars[i], v = c.volume || 0; if(!(v > 0)) continue;
    const isUp = c.close >= c.open;
    total += v;
    if(flat || !(c.high > c.low)){ const r = rowOf(flat ? lo : c.close); vol[r] += v; if(isUp) up[r] += v; continue; }
    const r0 = rowOf(c.low), r1 = rowOf(c.high), span = c.high - c.low;
    for(let r = r0; r <= r1; r++){
      const share = v * (Math.min(c.high, lo + (r + 1) * step) - Math.max(c.low, lo + r * step)) / span;
      if(share > 0){ vol[r] += share; if(isUp) up[r] += share; }
    }
  }
  if(!(total > 0)) return null;
  let poc = 0;
  for(let r = 1; r < n; r++) if(vol[r] > vol[poc]) poc = r;
  let vaLo = poc, vaHi = poc, acc = vol[poc];
  const want = total * Math.min(100, Math.max(0, vaPct)) / 100;
  while(acc < want - 1e-12 * total && (vaLo > 0 || vaHi < n - 1)){
    const below = vaLo > 0 ? vol[vaLo - 1] : -1, above = vaHi < n - 1 ? vol[vaHi + 1] : -1;
    if(above > below){ vaHi++; acc += above; }
    else if(below > above){ vaLo--; acc += below; }
    else { vaHi++; vaLo--; acc += above + below; }          // a tie (both rows there): both join
  }
  const out = [];
  for(let r = 0; r < n; r++) out.push({ lo: lo + r * step, hi: flat ? hi : lo + (r + 1) * step, vol: vol[r], up: up[r] });
  return { lo, hi: flat ? hi : lo + n * step, step: flat ? 0 : step, rows: out, poc, vaLo, vaHi, total, vaVol: acc,
           pocPrice: flat ? lo : lo + (poc + 0.5) * step, vaLowPrice: out[vaLo].lo, vaHighPrice: out[vaHi].hi, from: a, to: b };
}
