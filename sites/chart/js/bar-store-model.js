/* ---------------- item 27: the local history cache, the pure part (no DOM, no IndexedDB) ----------------
   One record per symbol, interval and hours ("AAPL|1d", "AAPL|5m|ext": diskKey) holds every bar known of it, as
   parsed (candles.js: raw prices as traded, item 17's dividend factor `af` on each D/W/M bar, item 19's `ext` marks),
   with the meta and the dividends / splits of the answers they came from. Total return needs no record of its own:
   it is drawn from the same raw bars and their factors (total-return.js trBars), so the plan's "adjusted" part of the
   key is always the same and is left out; extended hours change the bars (pre-market and after-hours rows), so
   they are part of the key, on intraday intervals only (D/W/M bars are regular-session).
   - What a view paints from a record: the bars of its span (history-model.js loadSpan) counted back from the
     record's last bar (sliceForView), the first one carrying the close before it (`prevClose`), and a meta whose
     range fields say so (the close before the slice, the span); older bars stay on disk for the backfill
     (olderFromRecord: history.js asks the disk before the network).
   - What is asked after the paint: only the tail (tailPlan): from one bar before the last TAIL_BARS (5) bars, or
     before the first bar that may still have been forming when the record was written (formingFrom: a still-forming
     bar is never taken as final), to the end; the bar of overlap is the seam where the answer meets the record (its
     dividend-factor seam, and the split check: splitAfterTail). None (the whole span is asked) for a FRED series
     (its rows come whole), past Yahoo's intraday limits, or when the tail would be as long as the span.
   - A split since the record (an event in the tail answer newer than the record's data, or the bar of overlap on
     another price basis) asks the whole span again: the record's bars are never rescaled.
   - Writing (mergeRecord): the newest answer wins from its first bar on; the record's older bars stay in front when
     the two meet on a common bar on the same price basis (the factor seam is moved as item 18's joins do), else the
     newer bars alone (a split: the older ones come again from the network). A copy OLDER than the record (another
     tab wrote since) only extends it back in time, never replaces its newer bars.
   - Size: intraday records keep what Yahoo can give again (HISTORY_DAYS), every record at most MAX_RECORD_BARS;
     the cache keeps MAX_SYMBOLS symbols (least recently used first out) and about MAX_BYTES in all.
   Bars are stored by columns (packBars): typed arrays for the numbers, so IndexedDB copies a 10,000-bar history in
   one block; anything else a bar carries (partial, fill, live, prevClose, a later item's field) rides along as is. */
import { DAILY_INTERVALS } from "./state.js";
import { dateStr, dayToEpoch, bucketStart } from "./time.js";
import { HISTORY_DAYS, spanDays, barSeconds, addMonths, priceRatio, mergeEvents } from "./history-model.js";
import { seamRatio, scaleFactors } from "./total-return.js";
import { isFred } from "./userdata.js";

export const DB_NAME = "chartdesk-history";
export const DB_VERSION = 1;
/** The shape of a stored record; a record of another format is ignored (and dropped when written over). */
export const FORMAT = 1;
export const STORE_BARS = "bars", STORE_SYMS = "syms", STORE_FRED = "fred";
export const MAX_SYMBOLS = 60;
export const TAIL_BARS = 5;
export const MAX_RECORD_BARS = 40000;
export const MAX_BYTES = 200 * 1024 * 1024;
/** How long a user load waits for the disk before it asks the network for the whole span anyway. */
export const DISK_WAIT_MS = 300;
/** A tail asked of the network ends here (the same URL until the tail moves: the server's 4 s cache applies). */
export const TAIL_END = 9999999999;

const DAY_S = 86400;
const isDaily = iv => DAILY_INTERVALS.includes(iv);
const fin = v => typeof v === "number" && Number.isFinite(v);
const K = s => String(s ?? "").trim().toUpperCase();

/** The record key of a symbol, interval and hours. */
export function diskKey(symbol, interval, prepost = false){
  return `${K(symbol)}|${interval}` + (prepost && !isDaily(interval) ? "|ext" : "");
}
/** {sym, interval, ext} of a record key. */
export function parseDiskKey(key){
  const [sym, interval, ext] = String(key || "").split("|");
  return { sym: sym || "", interval: interval || "", ext: ext === "ext" };
}

/* ---- columns ---- */
const NUM = ["open", "high", "low", "close", "volume", "ts"];
const KNOWN = new Set(["time", ...NUM, "af", "ext"]);
const EXT_CODE = { pre: 1, post: 2 }, EXT_OF = [null, "pre", "post"];
/** Bars (ascending, as parsed) -> columns. A number column holds NaN where a bar had no finite number there (that
    bar's own value then rides in `extra`, so nothing is lost). */
export function packBars(bars){
  const list = Array.isArray(bars) ? bars : [], n = list.length;
  const numTime = n > 0 && list.every(b => fin(b.time));
  const p = { n, time: numTime ? new Float64Array(n) : new Array(n), af: null, ext: null, extra: null };
  for(const k of NUM) p[k] = new Float64Array(n);
  for(let i = 0; i < n; i++){
    const b = list[i];
    p.time[i] = b.time;
    let more = null;
    for(const k of NUM){
      const v = b[k];
      if(fin(v)) p[k][i] = v;
      else { p[k][i] = NaN; if(k in b) (more ||= {})[k] = v; }
    }
    if("af" in b){
      if(fin(b.af)){ if(!p.af){ p.af = new Float64Array(n); p.af.fill(NaN); } p.af[i] = b.af; }
      else (more ||= {}).af = b.af;
    }
    if("ext" in b){
      const c = EXT_CODE[b.ext];
      if(c){ if(!p.ext) p.ext = new Uint8Array(n); p.ext[i] = c; }
      else (more ||= {}).ext = b.ext;
    }
    for(const k of Object.keys(b)) if(!KNOWN.has(k)) (more ||= {})[k] = b[k];
    if(more) (p.extra ||= {})[i] = more;
  }
  return p;
}
/** Columns -> bars (new objects, in candles.js's field order). */
export function unpackBars(p){
  if(!p || !(p.n > 0)) return [];
  const out = new Array(p.n), ex = p.extra || null;
  for(let i = 0; i < p.n; i++){
    const b = { time: p.time[i] };
    for(const k of NUM){ const v = p[k][i]; if(!Number.isNaN(v)) b[k] = v; }
    if(p.af && !Number.isNaN(p.af[i])) b.af = p.af[i];
    if(p.ext && p.ext[i]) b.ext = EXT_OF[p.ext[i]];
    const more = ex && ex[i];
    if(more) Object.assign(b, more);
    out[i] = b;
  }
  return out;
}

/* ---- what is final ---- */
/** The index of the first bar that may still have been forming at UTC second `asOfS` (when the data was current):
    the bars from there to the end are asked again whatever else is asked. A bar is final when its whole period had
    passed (its ts plus a bar's length: history-model.js barSeconds, a month counted as 31 days) and it is neither
    Yahoo's live row nor a W/M bar of one day (`live`, `partial`). Without a time, the last bar. */
export function formingFrom(bars, interval, asOfS){
  const n = bars ? bars.length : 0;
  if(!n) return 0;
  if(!fin(asOfS)) return n - 1;
  const len = barSeconds(interval);
  let i = n - 1;
  while(i >= 0 && (bars[i].live || bars[i].partial || !fin(bars[i].ts) || bars[i].ts + len > asOfS)) i--;
  return i + 1;
}

/* ---- the window of a span, counted back from the last bar ---- */
const MONTHS = { mo: 1, y: 12 };
/** The index of the first bar of span `span` ("2d" = two sessions, "6mo", "2y", "max") over `bars` of `interval`,
    counted back from the last bar (0 when the bars do not reach further). */
export function spanStartIndex(bars, span, interval){
  const n = bars ? bars.length : 0;
  if(!n || span === "max") return 0;
  const m = /^(\d+)(d|mo|y)$/.exec(String(span || ""));
  if(!m) return 0;
  const k = +m[1];
  if(m[2] === "d"){
    if(isDaily(interval)) return Math.max(0, n - k);
    let days = 0, prev = null;
    for(let i = n - 1; i >= 0; i--){
      const d = dateStr(bars[i].time);
      if(d !== prev){ if(++days > k) return i + 1; prev = d; }
    }
    return 0;
  }
  const last = bars[n - 1], lastDay = isDaily(interval) ? String(last.time) : dateStr(last.time);
  const from = addMonths(lastDay, -k * MONTHS[m[2]]);
  const key = isDaily(interval) ? bucketStart(from, interval) : dayToEpoch(from);
  let lo = 0, hi = n;
  while(lo < hi){ const mid = (lo + hi) >> 1; if(bars[mid].time < key) lo = mid + 1; else hi = mid; }
  return lo;
}
/** Does a record of `bars` hold span `span` of `interval` (counted back from its last bar)? "max": only a record that
    reaches the start of the data (`atStart`). "Nd": N sessions (D: N bars). Months and years: a first bar no later
    than a week (W: two, M: two months) after the span's first day. */
export function coversSpan(bars, span, interval, atStart = false){
  const n = bars ? bars.length : 0;
  if(!n) return false;
  if(atStart) return true;
  if(span === "max") return false;
  const m = /^(\d+)(d|mo|y)$/.exec(String(span || ""));
  if(!m) return false;
  const k = +m[1];
  if(m[2] === "d"){
    if(isDaily(interval)) return n >= k;
    const days = new Set();
    for(let i = n - 1; i >= 0 && days.size < k; i--) days.add(dateStr(bars[i].time));
    return days.size >= k;
  }
  const last = bars[n - 1], lastDay = isDaily(interval) ? String(last.time) : dateStr(last.time);
  const fromTs = dayToEpoch(addMonths(lastDay, -k * MONTHS[m[2]]));
  const slack = interval === "1mo" ? 62 * DAY_S : interval === "1wk" ? 14 * DAY_S : 7 * DAY_S;
  const firstLocal = isDaily(interval) ? dayToEpoch(String(bars[0].time)) : bars[0].time;
  return fromTs != null && firstLocal != null && firstLocal <= fromTs + slack;
}

/** What view `view` ({symbol, interval, span}) paints from record bars `bars`: the span's bars (a new array; the
    first one a new object carrying `prevClose`, the close before it, null when the record starts there) and that
    close ({bars, from, prevClose}). */
export function sliceForView(bars, view){
  const n = bars ? bars.length : 0;
  if(!n) return { bars: [], from: 0, prevClose: null };
  const from = spanStartIndex(bars, view.span ?? "max", view.interval);
  const prevClose = from > 0 ? bars[from - 1].close : ("prevClose" in bars[0] ? bars[0].prevClose : null);
  const out = bars.slice(from);
  out[0] = { ...out[0], prevClose: fin(prevClose) && prevClose > 0 ? prevClose : null };
  return { bars: out, from, prevClose: out[0].prevClose };
}
/** The meta a sliced copy paints with: the record's, its range fields saying what is painted (the close before the
    first bar, the span: as Yahoo's own answer for that range would). */
export function sliceMeta(meta, view, prevClose){
  const m = { ...(meta || {}) };
  if(view.span && view.span !== "max") m.range = view.span;
  if(fin(prevClose)) m.chartPreviousClose = prevClose;
  m.dataGranularity = view.interval;
  return m;
}

/* ---- the tail ---- */
/** The network request that brings a record painted for `view` up to date, or null (ask the whole span):
    {period1, period2, overlap (the index of the bar of overlap in `bars`), overlapTime}. The bar of overlap is final
    (one before the first bar asked again: the last TAIL_BARS, or from the first that may have been forming). Null for
    a FRED series, a record too short, a window past Yahoo's intraday limit (1m: 7 days a request within 30; 5m-30m:
    60 days; 60m: 730), or a tail as long as most of the span (nothing saved). */
export function tailPlan(bars, view, { nowS, forming = null } = {}){
  const n = bars ? bars.length : 0;
  if(!view || isFred(view.symbol) || n < TAIL_BARS + 2 || !fin(nowS)) return null;
  const f = fin(forming) ? Math.max(0, Math.min(n - 1, forming)) : n - 1;
  const overlap = Math.min(n - TAIL_BARS, f) - 1;
  if(overlap < 0) return null;
  const p1 = bars[overlap].ts;
  if(!fin(p1)) return null;
  const iv = view.interval, lim = HISTORY_DAYS[iv];
  if(lim != null && p1 < nowS - lim * DAY_S + 3600) return null;
  if(iv === "1m" && nowS - p1 > 7 * DAY_S - 3600) return null;
  const span = view.span;
  if(span && span !== "max" && (nowS - p1) / DAY_S >= spanDays(span) * 0.8) return null;
  return { period1: Math.floor(p1), period2: TAIL_END, overlap, overlapTime: bars[overlap].time };
}
/** Did a split go ex since the record (painted bars `shown`, its data current at `dataAtMs`) was written, by the tail
    answer's parsed bars `tail` and its `events`? A split event dated after the record's data, or the tail's copy of
    the bar of overlap on another price basis (history-model.js priceRatio: closes more than 0.1% apart). Then the
    whole span is asked again (the record's older bars are never rescaled). */
export function splitAfterTail({ shown, tail, events, dataAtMs, overlapTime }){
  const sp = events && events.splits;
  if(sp && typeof sp === "object"){
    const after = fin(dataAtMs) ? dataAtMs / 1000 : -Infinity;
    for(const [k, s] of Object.entries(sp)){
      const d = fin(s?.date) ? s.date : +k;
      if(fin(d) && d > after) return true;
    }
  }
  if(!shown || !tail || !tail.length) return false;
  const a = shown.find(b => b.time === overlapTime), b = tail.find(x => x.time === overlapTime);
  if(!a || !b) return true;                     // they do not meet: nothing proves the same basis
  return priceRatio(a, b) !== 1;
}

/* ---- writing ---- */
/** Bars with nothing Yahoo cannot give again: an intraday record keeps its interval's limit (HISTORY_DAYS from
    `nowS`), every record its newest MAX_RECORD_BARS. */
export function trimBars(bars, interval, nowS, max = MAX_RECORD_BARS){
  let out = bars || [];
  const lim = HISTORY_DAYS[interval];
  if(lim != null && fin(nowS) && out.length){
    const cut = nowS - lim * DAY_S - DAY_S;
    if(out[0].ts < cut){ let i = 0; while(i < out.length && out[i].ts < cut) i++; out = out.slice(i); }
  }
  if(out.length > max) out = out.slice(out.length - max);
  return out;
}
/** Two runs of bars of one record meet: `older` (stored) in front of `newer` from newer's first bar, on newer's
    dividend-factor basis. Null when they do not meet on a common bar or that bar is on another price basis (a split
    between the two: the older bars are dropped, never rescaled). Bars of `older` after newer's first are replaced.
    Fix round 1: the common bar itself is older's copy (on newer's factor basis) when it is final there (a later bar
    follows it in `older`) and newer has more bars after it, as history-model.js joinHistory keeps the one shown: the
    first W/M bar of a range answer may be cut short to the days inside the range (W 5Y's range=10y starts its first
    week on the range's first day), where the stored copy is the whole period. Newer's copy when it is older's last
    bar (it may have been forming there) or newer's only one (a forming bar updating it). */
export function joinBars(older, newer){
  if(!older || !older.length || !newer || !newer.length) return null;
  const t0 = newer[0].time;
  if(!(older[0].time <= t0)) return null;
  let lo = 0, hi = older.length;
  while(lo < hi){ const m = (lo + hi) >> 1; if(older[m].time < t0) lo = m + 1; else hi = m; }
  if(lo >= older.length || older[lo].time !== t0) return null;
  // the seam bar: a final bar in both (newer's first bar is the oldest it has); a lone forming bar says nothing
  if(newer.length > 1 && priceRatio(older[lo], newer[0]) !== 1) return null;
  const keepSeam = newer.length > 1 && lo < older.length - 1;
  let head = older.slice(0, keepSeam ? lo + 1 : lo);
  if(!head.length) return newer.slice();
  const ratio = seamRatio(older.slice(0, lo + 1), newer);
  if(ratio != null && ratio !== 1) head = scaleFactors(head, ratio);
  return head.concat(keepSeam ? newer.slice(1) : newer);
}
/** Is copy `b` ({meta, bars}) at least as current as copy `a`? By the quote time of their metas (regularMarketTime)
    when both have one, and never with fewer periods (its last bar's `time` earlier); else by the last bar: a later
    period, or the same one with a `ts` not earlier. (Not the last bar's `ts` alone, as switching.js's memory cache
    compares: a W/M bar completed from its earlier days (item 18's fill) carries its first day's ts, earlier than the
    trailing row's it replaced.) */
export function notOlder(a, b){
  const x = a.bars[a.bars.length - 1], y = b.bars[b.bars.length - 1];
  if(y.time < x.time) return false;
  const ma = a.meta?.regularMarketTime, mb = b.meta?.regularMarketTime;
  if(fin(ma) && fin(mb)) return mb >= ma;
  if(y.time > x.time) return true;
  return !fin(x.ts) || !fin(y.ts) || y.ts >= x.ts || !!y.fill;
}
/** The record to store when `incoming` ({bars, meta, events, dataAt, fetchedAt, atStart}) is written over `existing`
    (a record with unpacked `bars`, or null), at UTC second `nowS`. Returns {bars, meta, events, dataAt, fetchedAt,
    atStart} or null (nothing to write: no bars, or an older copy that adds nothing). */
export function mergeRecord(existing, incoming, interval, nowS){
  const inc = incoming && Array.isArray(incoming.bars) ? incoming : null;
  if(!inc || !inc.bars.length) return null;
  const clean = bars => bars.filter(b => b && fin(b.ts) && b.time != null);
  const newBars = clean(inc.bars);
  if(!newBars.length) return null;
  const ex = existing && Array.isArray(existing.bars) && existing.bars.length ? existing : null;
  const base = { meta: inc.meta || {}, events: inc.events ?? null, dataAt: fin(inc.dataAt) ? inc.dataAt : null,
                 fetchedAt: fin(inc.fetchedAt) ? inc.fetchedAt : null, atStart: !!inc.atStart };
  if(!ex) return { ...base, bars: trimBars(newBars, interval, nowS) };
  const incCopy = { meta: inc.meta, bars: newBars };
  if(!notOlder(ex, incCopy)){
    // older than what is stored (another tab wrote since): it may only reach further back
    if(!(newBars[0].time < ex.bars[0].time)) return null;
    const joined = joinBars(newBars, ex.bars);
    if(!joined) return null;
    return { meta: ex.meta, events: mergeEvents(ex.events ?? null, inc.events ?? null), dataAt: ex.dataAt ?? null,
             fetchedAt: ex.fetchedAt ?? null, atStart: !!inc.atStart || !!ex.atStart, bars: trimBars(joined, interval, nowS) };
  }
  const joined = joinBars(ex.bars, newBars);
  const keepOld = !!joined && joined[0].time === ex.bars[0].time;          // the record still starts where it did
  const out = { ...base, bars: trimBars(joined || newBars, interval, nowS) };
  if(keepOld){
    out.events = mergeEvents(base.events, ex.events ?? null);
    out.atStart = !!ex.atStart || base.atStart;
  }
  // an equal copy keeps the later data time (switching.js createChartCache's rule)
  const equal = notOlder(incCopy, ex);
  if(equal && fin(ex.dataAt) && !(base.dataAt >= ex.dataAt)) out.dataAt = ex.dataAt;
  if(equal && fin(ex.fetchedAt) && !(out.fetchedAt >= ex.fetchedAt)) out.fetchedAt = ex.fetchedAt;
  return out;
}

/** The record's bars before UTC second `firstTs` (the first bar on screen) back to `fromTs` (a backfill chunk's
    period1), with the bar at `firstTs` itself as the bar of overlap (history-model.js prependBars uses it for the
    seams): {bars, prevClose (the close before the first of them; null when the record starts there), complete (the
    record holds the whole window: it reaches fromTs or the start of the data)}, or null when it has nothing older. */
export function olderFromRecord(bars, firstTs, fromTs, atStart = false){
  const n = bars ? bars.length : 0;
  if(!n || !fin(firstTs) || !(bars[0].ts < firstTs)) return null;
  let j = 0; while(j < n && bars[j].ts < firstTs) j++;
  if(j >= n || bars[j].ts !== firstTs) return null;            // no common bar: the network brings the seam
  let i = 0;
  if(fin(fromTs)) while(i < j && bars[i].ts < fromTs) i++;
  if(i >= j) return null;
  const prev = i > 0 ? bars[i - 1].close : ("prevClose" in bars[0] ? bars[0].prevClose : null);
  return { bars: bars.slice(i, j + 1), prevClose: fin(prev) && prev > 0 ? prev : null,
           complete: i > 0 || !!atStart || (fin(fromTs) && bars[0].ts <= fromTs) };
}

/* ---- size and eviction ---- */
/** About how many bytes a record takes (the columns, plus its meta, events and extras as JSON). */
export function recordBytes(packed, meta, events){
  const n = packed ? packed.n : 0;
  const cols = 6 + (packed?.af ? 1 : 0);
  const timeBytes = packed && packed.time instanceof Float64Array ? 8 : 24;
  let json = 0;
  try{ json = JSON.stringify([meta ?? null, events ?? null, packed?.extra ?? null]).length; }catch(e){ json = 0; }
  return n * (cols * 8 + timeBytes + (packed?.ext ? 1 : 0)) + json * 2 + 256;
}
/** Which symbols to drop (least recently used first) so that at most `max` stay and their bytes are at most
    `maxBytes`: `syms` [{sym, usedAt, bytes}]; `keep` a symbol never dropped (the one being written). */
export function evictPlan(syms, { max = MAX_SYMBOLS, maxBytes = MAX_BYTES, keep = null } = {}){
  const list = (syms || []).filter(s => s && s.sym).slice().sort((a, b) => (a.usedAt || 0) - (b.usedAt || 0));
  let count = list.length, bytes = list.reduce((t, s) => t + (s.bytes || 0), 0);
  const out = [];
  for(const s of list){
    if(count <= max && bytes <= maxBytes) break;
    if(s.sym === keep) continue;
    out.push(s.sym); count--; bytes -= s.bytes || 0;
  }
  return out;
}

/* ---- FRED rows ---- */
/** A FRED series' rows [{date, value | null}] -> {n, date: [...], value: Float64Array (NaN = null)} and back. */
export function packRows(rows){
  const list = Array.isArray(rows) ? rows : [], n = list.length, p = { n, date: new Array(n), value: new Float64Array(n) };
  for(let i = 0; i < n; i++){ p.date[i] = list[i].date; const v = list[i].value; p.value[i] = fin(v) ? v : NaN; }
  return p;
}
export function unpackRows(p){
  if(!p || !(p.n > 0)) return [];
  const out = new Array(p.n);
  for(let i = 0; i < p.n; i++){ const v = p.value[i]; out[i] = { date: p.date[i], value: Number.isNaN(v) ? null : v }; }
  return out;
}
