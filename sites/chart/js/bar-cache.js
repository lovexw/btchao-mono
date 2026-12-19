/* ---------------- item 27: the local history cache, as the app uses it ----------------
   The app's one store (js/bar-store.js over IndexedDB, opened by main.js at boot before anything awaits; none under
   Node or without IndexedDB: every function here then answers null and writes nothing) and what each feature asks of it:
   - the chart (chartDiskTier, plugged into loader.js setDiskTier, under item 50's memory cache): get(key, view) the
     view's span from its record, with the tail to ask (bar-store-model.js tailPlan); put(entry) when a view is left
     or its bars changed (a load, a revalidation, a backfill chunk: loader.js persistShown); older(view, firstTs,
     fromTs) the bars before those on screen for item 18's backfill (history.js asks the disk before the network);
   - the full daily histories of the Performance and Portfolio tabs (item 14 / 28 / 29: dailyRecord / saveDaily), the
     compare lines and the RS benchmark (item 20: compareRecord / saveCompare) and the FRED series' rows (item 25:
     fredDisk): the same records, so a symbol seen anywhere paints everywhere;
   - Settings > Data: cacheSize() and clearCache().
   Writes wait for a quiet moment (WRITE_DELAY_MS, then an idle callback of at most IDLE_WAIT_MS), one per record (the
   latest copy wins). Fix round 1: that moment is short, because a write cannot be left to the page's exit: a reload or
   a closed tab aborts the IndexedDB transaction started at pagehide before it commits (its read of the record must
   come back before the merged record is put). The page going hidden (another tab, minimised) still writes at once
   (flushSaves on visibilitychange: the page is alive then); pagehide tries too. */
import { createBarStore } from "./bar-store.js";
import { diskKey, sliceForView, sliceMeta, coversSpan, tailPlan, olderFromRecord } from "./bar-store-model.js";
import { cacheEntry } from "./switching.js";
import { atDataStart } from "./history-model.js";

/** Fix round 1: 250 ms (was 1.5 s: a view opened in the last 1.5 s before a reload or a close was never written).
    A burst of switches still writes each view left once; a write is one record (a typed-array copy, a few ms). */
export const WRITE_DELAY_MS = 250;
/** The idle callback after WRITE_DELAY_MS waits at most this long (was 4 s). */
export const IDLE_WAIT_MS = 750;
const MEMO_MS = 15000;                    // a record read for the backfill is kept this long (Home asks up to 6 chunks)
const nowS = () => Date.now() / 1000;

let store = null;
/** Tests: use this store (or none). */
export function installBarStore(s){ store = s || null; memo = null; pending.clear(); }
/** The store in use, or null. */
export const barStore = () => store;
/** Open the browser's store (main.js boot, before anything awaits, so the first chart can paint from it); null without
    IndexedDB. `beforeFlush()` runs when the page is hidden or closed, before what waits is written (loader.js
    persistShown: the view on screen as it is then). */
export function startBarCache({ beforeFlush = null } = {}){
  if(store) return store;
  let idb = null;
  try{ idb = typeof indexedDB !== "undefined" ? indexedDB : null; }catch(e){ idb = null; }   // a blocked storage throws on access
  if(!idb) return null;
  store = createBarStore({ idb });
  store.open().catch(() => {});
  const away = () => { try{ beforeFlush?.(); }catch(e){ /* never in the way of leaving */ } flushSaves(); };
  if(typeof window !== "undefined" && window.addEventListener){
    window.addEventListener("pagehide", away);
    document.addEventListener?.("visibilitychange", () => { if(document.hidden) away(); });
  }
  return store;
}

/* ---- reads (one record kept a moment for the backfill) ---- */
let memo = null;                          // {key, rec, at}
/** Record `key` (bars unpacked), or null. `reuse`: the copy read a moment ago may serve (the backfill's chunks, one
    after another); else it is read again (another tab may have written since). */
async function record(key, reuse = false){
  if(!store) return null;
  if(reuse && memo && memo.key === key && Date.now() - memo.at < MEMO_MS && !pending.has(key)) return memo.rec;
  const rec = await store.get(key);
  memo = rec ? { key, rec, at: Date.now() } : null;
  return rec;
}

/* ---- writes, after a quiet moment ---- */
const pending = new Map();                // record key -> () => incoming (read when written: the latest bars)
let timer = null, idleId = null;
function arm(ms){
  if(timer || idleId != null) return;
  timer = setTimeout(() => {
    timer = null;
    const ric = typeof requestIdleCallback === "function" ? requestIdleCallback : null;
    if(ric) idleId = ric(() => { idleId = null; flushSaves(); }, { timeout: IDLE_WAIT_MS });
    else flushSaves();
  }, ms);
}
/** Write `make()`'s copy into record `key` soon (a later call for the same key replaces it). */
export function saveLater(key, make, ms = WRITE_DELAY_MS){
  if(!store || !key || typeof make !== "function") return;
  pending.set(key, make);
  if(memo && memo.key === key) memo = null;
  arm(ms);
}
/** Write everything waiting now (the page is hidden or going away; tests). */
export function flushSaves(){
  if(timer){ clearTimeout(timer); timer = null; }
  if(idleId != null && typeof cancelIdleCallback === "function"){ cancelIdleCallback(idleId); idleId = null; }
  if(!store){ pending.clear(); return; }
  const jobs = [...pending]; pending.clear();
  for(const [key, make] of jobs){
    let inc = null;
    try{ inc = make(); }catch(e){ inc = null; }
    if(inc) store.put(key, inc).catch(() => {});
  }
}
/** Tests: everything written. */
export async function savesIdle(){ flushSaves(); await store?.idle?.(); }

/** True when bars `bars` of `interval` start at the start of what Yahoo has (D/W/M: its first trade date; intraday:
    the interval's limit), or the view loaded everything there is (`span` "max"). */
function startsData(bars, interval, meta, span){
  if(span === "max") return true;
  const b = bars && bars[0];
  return !!b && atDataStart({ interval, firstTs: b.ts, nowS: nowS(), firstTrade: meta?.firstTradeDate ?? null });
}

/* ---- the chart (loader.js setDiskTier) ---- */
export const chartDiskTier = {
  /** The view's copy as a switching.js cacheEntry (its span from the record), with `disk` = {tail (the request that
      brings it up to date, or null: ask the whole span), dataAt, fetchedAt, covered}; null when there is none.
      Fix round 1: a record that does not hold the view's span (a 2y record from a 1Y visit, the view at 5Y loading
      10y; Max without the start of the data) is not that view's copy: painted, it set the window over the copy's bars,
      the span's answer kept that width (two years shown under 5Y), and its edge asked older bars at once while the
      span was out; the view loads from the network as before item 27. Fix round 2: such a record still comes back,
      whole, with `covered` false and no tail: loader.js never paints it while the span is asked, only when that
      request finds no answer (the server stopped), so a symbol seen before still displays offline. */
  async get(key, view){
    if(!store || !view || !view.symbol) return null;
    const rec = await record(diskKey(view.symbol, view.interval, view.prepost));
    if(!rec || !rec.bars || !rec.bars.length) return null;
    const covered = coversSpan(rec.bars, view.span, view.interval, rec.atStart);
    const { bars, from, prevClose } = sliceForView(rec.bars, covered ? view : { ...view, span: "max" });
    if(!bars.length) return null;
    const e = cacheEntry(view, sliceMeta(rec.meta, covered ? view : { ...view, span: null }, prevClose), bars, rec.events, rec.dataAt);
    e.disk = { tail: covered ? tailPlan(bars, view, { nowS: nowS(), forming: rec.forming - from }) : null,
               dataAt: rec.dataAt, fetchedAt: rec.fetchedAt, covered };
    return e;
  },
  /** A view's bars as they are on screen (switching.js cacheEntry), written soon. */
  put(entry){
    const v = entry && entry.view;
    if(!store || !v || !v.symbol || !entry.candles || !entry.candles.length) return;
    saveLater(diskKey(v.symbol, v.interval, v.prepost), () => ({
      bars: entry.candles, meta: entry.meta, events: entry.events, dataAt: entry.dataAt, fetchedAt: entry.dataAt,
      atStart: startsData(entry.candles, v.interval, entry.meta, v.span),
    }));
  },
  /** The record's bars before UTC second `firstTs` back to `fromTs` (history.js loadOlder), with its events: {bars,
      prevClose, complete, first (the record's first bar is among them), atStart, events} or null. */
  async older(view, firstTs, fromTs){
    if(!store || !view) return null;
    const rec = await record(diskKey(view.symbol, view.interval, view.prepost), true);
    if(!rec) return null;
    const o = olderFromRecord(rec.bars, firstTs, fromTs, rec.atStart);
    if(!o) return null;
    return { ...o, first: o.bars[0].ts === rec.bars[0].ts, atStart: rec.atStart, events: rec.events };
  },
};

/* ---- item 14 / 28 / 29: full daily histories ---- */
/** The full daily history of `sym` on disk: {bars, meta, events, dataAt, fetchedAt, forming, atStart} or null (none, or
    one that does not reach the start of the data). Final audit A10b: `any`, also one that does not (a D chart's 2y
    record): the days it holds where Yahoo's answer is empty are kept under a full answer (performance.js). */
export async function dailyRecord(sym, any = false){
  const rec = await record(diskKey(sym, "1d", false));
  if(!rec || !(rec.atStart || (any && rec.bars?.length))) return null;
  return rec;
}
/** Keep a full daily history (`h` = {bars, meta, events, fetchedAt}) of `sym`. */
export function saveDaily(sym, h){
  if(!h || !h.bars || !h.bars.length) return;
  saveLater(diskKey(sym, "1d", false), () => ({ bars: h.bars, meta: h.meta, events: h.events ?? null,
    dataAt: h.fetchedAt ?? h.at ?? null, fetchedAt: h.fetchedAt ?? null, atStart: true }));
}

/* ---- item 20: compare lines and the RS benchmark ---- */
/** `sym`'s record at the view's interval and hours: {bars (all of them), meta, events, dataAt, tail} or null. */
export async function compareRecord(sym, view){
  const rec = await record(diskKey(sym, view.interval, view.prepost));
  if(!rec) return null;
  const covered = coversSpan(rec.bars, view.span, view.interval, rec.atStart);
  return { ...rec, covered, tail: covered ? tailPlan(rec.bars, { symbol: sym, interval: view.interval, span: view.span }, { nowS: nowS(), forming: rec.forming }) : null };
}
/** Keep a compare symbol's bars (all it holds) with the meta and events of its last answer. */
export function saveCompare(sym, view, c){
  if(!c || !c.bars || !c.bars.length) return;
  saveLater(diskKey(sym, view.interval, view.prepost), () => ({ bars: c.bars, meta: c.meta || {}, events: c.events ?? null,
    dataAt: c.at ?? null, fetchedAt: c.at ?? null, atStart: startsData(c.bars, view.interval, c.meta, null) }));
}

/* ---- item 25: FRED rows ---- */
/** For fred-model.js createFredStore's `disk` hook. */
export const fredDisk = {
  available: () => !!store,
  get: id => store ? store.getFred(id) : Promise.resolve(null),
  put: (id, v) => { if(store) store.putFred(id, v).catch(() => {}); },
};

/* ---- Settings > Data ---- */
/** {symbols, records, bytes, fred} or null (no cache in this browser). */
export async function cacheSize(){ return store ? store.size() : null; }
/** Clear every cached bar (what is on screen stays; it is written again when it changes). */
export async function clearCache(){ pending.clear(); memo = null; return store ? store.clear() : false; }
/** "12 symbols · 31 charts · 4.2 MB" (or why there is none). */
export function sizeText(s){
  if(!s) return "Not available in this browser (the charts load from the network)";
  if(!s.symbols && !s.fred) return "Empty";
  const mb = s.bytes / (1024 * 1024);
  const size = mb >= 10 ? `${Math.round(mb)} MB` : mb >= 0.1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(s.bytes / 1024))} KB`;
  const parts = [`${s.symbols} symbol${s.symbols === 1 ? "" : "s"}`, `${s.records} chart${s.records === 1 ? "" : "s"}`];
  if(s.fred) parts.push(`${s.fred} FRED series`);
  return `${parts.join(" · ")} · about ${size}`;
}
