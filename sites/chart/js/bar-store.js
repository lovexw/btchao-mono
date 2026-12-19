/* ---------------- item 27: the local history cache, the IndexedDB part ----------------
   createBarStore({idb, name, version, now}) keeps js/bar-store-model.js's records in one IndexedDB database
   ("chartdesk-history"): object store "bars" (one record per symbol, interval and hours, keyPath "key"), "syms"
   (one row per symbol: when it was last used, its records and their sizes: the least recently used symbols go first
   once there are more than MAX_SYMBOLS or more than MAX_BYTES in all) and "fred" (FRED series' rows, item 25).
   Everything here fails quietly: no IndexedDB (a private window may have none), an open that is blocked by an older
   tab or refused (VersionError: another tab upgraded the database), a write over the quota (the oldest third of the
   symbols is dropped and the write tried once more), a transaction that aborts: the caller is answered null / false
   and goes to the network, as it would with no cache at all.
   - Schema upgrades: onupgradeneeded creates what this version needs; records of another FORMAT are ignored when read
     and replaced when written. A newer tab asking for a higher version makes this tab close its connection at once
     (onversionchange), so the upgrade is never blocked by it; this tab then works without the cache.
   - Two tabs: every write is a read-merge-write of one record in one transaction (bar-store-model.js mergeRecord),
     so a write never loses what another tab added; the "syms" rows are read inside the same transaction.
   - Writes are queued one at a time; a second write of the same key while one waits replaces it (the later copy of a
     view holds the earlier one). */
import { DB_NAME, DB_VERSION, FORMAT, STORE_BARS, STORE_SYMS, STORE_FRED, MAX_SYMBOLS, MAX_BYTES,
         packBars, unpackBars, packRows, unpackRows, mergeRecord, recordBytes, evictPlan, formingFrom, parseDiskKey } from "./bar-store-model.js";

const FRED_MAX = 40;
const fin = v => typeof v === "number" && Number.isFinite(v);

/** The store. `idb`: an IDBFactory (window.indexedDB; tests pass a fake), or null/undefined: no cache. */
export function createBarStore({ idb = typeof indexedDB !== "undefined" ? indexedDB : null, name = DB_NAME, version = DB_VERSION,
                                 now = () => Date.now(), maxSymbols = MAX_SYMBOLS, maxBytes = MAX_BYTES } = {}){
  let db = null, opening = null, failed = !idb, blocked = false;
  const stats = { reads: 0, hits: 0, writes: 0, writeFails: 0, quota: 0, evicted: 0, opens: 0, versionChanges: 0, lastError: null };
  const note = e => { stats.lastError = e ? String(e.name || e.message || e) : null; };
  const listeners = new Set();
  const changed = () => { for(const fn of listeners){ try{ fn(); }catch(e){ /* a listener must not stop the others */ } } };

  function open(){
    if(db) return Promise.resolve(true);
    if(failed) return Promise.resolve(false);
    if(opening) return opening;
    opening = new Promise(resolve => {
      let req;
      try{ req = idb.open(name, version); }catch(e){ note(e); failed = true; opening = null; resolve(false); return; }
      stats.opens++;
      req.onupgradeneeded = ev => {
        const d = req.result, old = ev.oldVersion || 0;
        // version 1: the three stores. A later version adds its steps here (old < 2 ...); a store whose records can no
        // longer be read is dropped and made again (it is a cache: the network has it all)
        const want = [[STORE_BARS, "key"], [STORE_SYMS, "sym"], [STORE_FRED, "key"]];
        if(old < 1) for(const [s] of want) if(d.objectStoreNames.contains(s)) d.deleteObjectStore(s);
        for(const [s, keyPath] of want) if(!d.objectStoreNames.contains(s)) d.createObjectStore(s, { keyPath });
      };
      req.onblocked = () => { blocked = true; resolve(false); };        // an older tab holds it: the network meanwhile
      req.onerror = ev => { note(req.error); failed = true; opening = null; ev?.preventDefault?.(); resolve(false); };
      req.onsuccess = () => {
        const d = req.result;
        blocked = false;
        d.onversionchange = () => { stats.versionChanges++; try{ d.close(); }catch(e){} if(db === d) db = null; opening = null; };
        d.onclose = () => { if(db === d) db = null; opening = null; };
        db = d;
        resolve(true);
      };
    });
    return opening;
  }
  /** Run fn(tx) in a transaction over `stores`; resolves fn's result once the transaction completed, or rejects. */
  async function tx(stores, mode, fn){
    if(!(await open()) || !db) throw new Error("no cache");
    return new Promise((resolve, reject) => {
      let t, result;
      try{ t = db.transaction(stores, mode); }catch(e){ reject(e); return; }
      t.oncomplete = () => resolve(result);
      t.onabort = () => reject(t.error || new Error("aborted"));
      t.onerror = ev => { ev?.preventDefault?.(); };                     // onabort follows with the transaction's error
      try{ fn(t, v => { result = v; }); }catch(e){ try{ t.abort(); }catch(x){} reject(e); }
    });
  }
  const reqP = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = ev => { ev?.preventDefault?.(); rej(r.error); }; });

  /** A stored record with its bars unpacked, or null. */
  function readRecord(raw){
    if(!raw || raw.format !== FORMAT || !raw.bars) return null;
    const bars = unpackBars(raw.bars);
    if(!bars.length) return null;
    return { key: raw.key, sym: raw.sym, interval: raw.interval, ext: !!raw.ext, bars, meta: raw.meta || {}, events: raw.events ?? null,
             dataAt: raw.dataAt ?? null, fetchedAt: raw.fetchedAt ?? null, atStart: !!raw.atStart, forming: raw.forming ?? bars.length - 1,
             savedAt: raw.savedAt ?? null, bytes: raw.bytes ?? 0 };
  }

  /* ---- reads ---- */
  const touched = new Map();          // sym -> usedAt, written with the next write (or after TOUCH_MS)
  let touchTimer = null;
  const TOUCH_MS = 5000;
  function touch(sym){
    touched.set(sym, now());
    if(!touchTimer){ touchTimer = setTimeout(() => { touchTimer = null; if(!queue.length && !busy) enqueue({ touchOnly: true }); }, TOUCH_MS); touchTimer?.unref?.(); }
  }
  async function get(key){
    stats.reads++;
    try{
      const raw = await tx([STORE_BARS], "readonly", (t, set) => { reqP(t.objectStore(STORE_BARS).get(key)).then(set, () => set(null)); });
      const rec = readRecord(raw);
      if(rec){ stats.hits++; touch(rec.sym); }
      return rec;
    }catch(e){ note(e); return null; }
  }

  /* ---- writes: one at a time ---- */
  const queue = [];                    // chart, FRED, usage update or clear, in submission order
  let busy = false;
  function enqueue(job){
    if(job.key){
      const same = queue.find(j => j.key === job.key && !j.touchOnly);
      if(same){ const r = same.resolve; same.incoming = job.incoming; same.resolve = v => { r(v); job.resolve(v); }; return; }
    }
    queue.push(job);
    pump();
  }
  async function pump(){
    if(busy) return;
    busy = true;
    try{
      while(queue.length){
        const job = queue.shift();
        let ok = false;
        try{ ok = await run(job); }
        catch(e){
          note(e); stats.writeFails++;
          if(e && e.name === "QuotaExceededError" && job.key){
            stats.quota++;
            try{ await dropOldest(1 / 3, parseDiskKey(job.key).sym); ok = await run(job); }catch(e2){ note(e2); ok = false; }
          }
        }
        job.resolve?.(ok);
      }
    } finally { busy = false; }
  }
  /** One write: the record merged with what is stored, its symbol's row, and the eviction, in one transaction. */
  function run(job){
    if(job.clear) return clearDisk();
    if(job.fred) return writeFred(job.fred, job.incoming);
    if(job.touchOnly) return writeTouches();
    const { key, incoming } = job, info = parseDiskKey(key), t0 = now();
    return tx([STORE_BARS, STORE_SYMS], "readwrite", (t, set) => {
      const bars = t.objectStore(STORE_BARS), syms = t.objectStore(STORE_SYMS);
      Promise.all([reqP(bars.get(key)), reqP(syms.getAll())]).then(([raw, rows]) => {
        const merged = mergeRecord(readRecord(raw), incoming, info.interval, t0 / 1000);
        if(!merged){ set(false); return; }
        const packed = packBars(merged.bars);
        const asOf = fin(merged.dataAt) ? merged.dataAt / 1000 : merged.meta?.regularMarketTime;
        const rec = { key, format: FORMAT, sym: info.sym, interval: info.interval, ext: info.ext, bars: packed, n: packed.n,
                      firstTs: merged.bars[0].ts, lastTs: merged.bars[merged.bars.length - 1].ts,
                      forming: formingFrom(merged.bars, info.interval, asOf), meta: merged.meta, events: merged.events,
                      dataAt: merged.dataAt, fetchedAt: merged.fetchedAt, atStart: merged.atStart, savedAt: t0, usedAt: t0 };
        rec.bytes = recordBytes(packed, merged.meta, merged.events);
        bars.put(rec);
        // the symbol's row, every other touched symbol's use, then the least recently used out
        const byS = new Map((rows || []).map(r => [r.sym, r]));
        for(const [s, at] of touched){ const r = byS.get(s); if(r && !(r.usedAt >= at)) r.usedAt = at; }
        touched.clear();
        const mine = byS.get(info.sym) || { sym: info.sym, usedAt: t0, keys: {}, bytes: 0 };
        mine.keys = { ...(mine.keys || {}), [key]: rec.bytes };
        mine.bytes = Object.values(mine.keys).reduce((a, b) => a + (b || 0), 0);
        mine.usedAt = t0;
        byS.set(info.sym, mine);
        const drop = evictPlan([...byS.values()], { max: maxSymbols, maxBytes, keep: info.sym });
        for(const s of drop){ const r = byS.get(s); for(const k of Object.keys(r?.keys || {})) bars.delete(k); syms.delete(s); byS.delete(s); stats.evicted++; }
        for(const r of byS.values()) syms.put(r);
        stats.writes++;
        set(true);
      }, () => set(false));
    }).then(v => { changed(); return v; });
  }
  function writeTouches(){
    if(!touched.size) return Promise.resolve(true);
    const list = [...touched]; touched.clear();
    return tx([STORE_SYMS], "readwrite", (t, set) => {
      const syms = t.objectStore(STORE_SYMS);
      for(const [s, at] of list) reqP(syms.get(s)).then(r => { if(r && !(r.usedAt >= at)){ r.usedAt = at; syms.put(r); } }, () => {});
      set(true);
    }).catch(e => { note(e); return false; });
  }
  /** Drop the least recently used `share` of the symbols (never `keep`): after a QuotaExceededError. */
  function dropOldest(share, keep){
    return tx([STORE_BARS, STORE_SYMS], "readwrite", (t, set) => {
      const bars = t.objectStore(STORE_BARS), syms = t.objectStore(STORE_SYMS);
      reqP(syms.getAll()).then(rows => {
        const list = (rows || []).filter(r => r.sym !== keep).sort((a, b) => (a.usedAt || 0) - (b.usedAt || 0));
        const n = Math.max(1, Math.ceil(list.length * share));
        for(const r of list.slice(0, n)){ for(const k of Object.keys(r.keys || {})) bars.delete(k); syms.delete(r.sym); stats.evicted++; }
        set(true);
      }, () => set(false));
    });
  }
  /** Write `incoming` ({bars, meta, events, dataAt, fetchedAt, atStart}) into record `key`: resolves true when stored. */
  function put(key, incoming){
    if(failed || !key || !incoming || !Array.isArray(incoming.bars) || !incoming.bars.length) return Promise.resolve(false);
    return new Promise(resolve => enqueue({ key, incoming, resolve }));
  }

  /* ---- FRED rows ---- */
  async function getFred(id){
    try{
      const raw = await tx([STORE_FRED], "readonly", (t, set) => { reqP(t.objectStore(STORE_FRED).get(String(id).toUpperCase())).then(set, () => set(null)); });
      if(!raw || raw.format !== FORMAT || !raw.rows) return null;
      const rows = unpackRows(raw.rows);
      return rows.length ? { rows, at: raw.at ?? null } : null;
    }catch(e){ note(e); return null; }
  }
  function putFred(id, incoming){
    if(!id || !incoming) return Promise.resolve(false);
    return new Promise(resolve => enqueue({ fred: id, incoming, resolve }));
  }
  async function writeFred(id, { rows, at }){
    if(failed || !Array.isArray(rows) || !rows.length) return false;
    const key = String(id).toUpperCase(), t0 = now();
    try{
      return await tx([STORE_FRED], "readwrite", (t, set) => {
        const st = t.objectStore(STORE_FRED);
        reqP(st.getAll()).then(list => {
          const old = (list || []).find(r => r.key === key);
          if(old && fin(old.at) && fin(at) && old.at > at){ set(false); return; }       // a newer copy is there
          st.put({ key, format: FORMAT, rows: packRows(rows), at: fin(at) ? at : t0, savedAt: t0 });
          const others = (list || []).filter(r => r.key !== key).sort((a, b) => (a.savedAt || 0) - (b.savedAt || 0));
          for(const r of others.slice(0, Math.max(0, others.length + 1 - FRED_MAX))) st.delete(r.key);
          set(true);
        }, () => set(false));
      }).then(v => { changed(); return v; });
    }catch(e){ note(e); return false; }
  }

  /* ---- the Settings rows ---- */
  /** The data explorer reads the small symbol index, then fetches only the selected
      chart. Avoid loading up to 200 MB of bar records just to populate a list. */
  async function inventory(){
    try{
      return await tx([STORE_SYMS, STORE_FRED], "readonly", (t, set) => {
        Promise.all([reqP(t.objectStore(STORE_SYMS).getAll()), reqP(t.objectStore(STORE_FRED).getAll())])
          .then(([symbols, series]) => {
            const entries = [];
            for(const r of symbols || []){
              for(const [key, bytes] of Object.entries(r.keys || {})){
                entries.push({ key, ...parseDiskKey(key), bytes, usedAt: r.usedAt });
              }
            }
            for(const f of series || []) if(f.format === FORMAT && f.rows?.n){
              entries.push({ key: f.key, sym: "FRED:" + f.key, observations: true,
                interval: "observations", bytes: f.rows.n * 32 + 128, usedAt: f.savedAt });
            }
            set(entries.sort((a, b) => b.usedAt - a.usedAt || a.key.localeCompare(b.key)));
          }, () => set(null));
      });
    }catch(e){ note(e); return null; }
  }
  /** {symbols, records, bytes, fred} or null (no cache). */
  async function size(){
    try{
      return await tx([STORE_SYMS, STORE_FRED], "readonly", (t, set) => {
        Promise.all([reqP(t.objectStore(STORE_SYMS).getAll()), reqP(t.objectStore(STORE_FRED).getAll())]).then(([rows, fred]) => {
          let records = 0, bytes = 0;
          for(const r of rows || []){ records += Object.keys(r.keys || {}).length; bytes += r.bytes || 0; }
          for(const f of fred || []) bytes += (f.rows?.n || 0) * 32 + 128;
          set({ symbols: (rows || []).length, records, bytes, fred: (fred || []).length });
        }, () => set(null));
      });
    }catch(e){ note(e); return null; }
  }
  /** Delete every record (Settings > Data > Clear cached history). */
  function clear(){
    // A superseded write still has one or more callers waiting for its result.
    for(const job of queue.splice(0)) job.resolve?.(false);
    touched.clear();
    // Finish any write already in progress, including quota recovery, before deleting.
    return new Promise(resolve => enqueue({ clear: true, resolve }));
  }
  async function clearDisk(){
    try{
      const ok = await tx([STORE_BARS, STORE_SYMS, STORE_FRED], "readwrite", (t, set) => {
        for(const s of [STORE_BARS, STORE_SYMS, STORE_FRED]) t.objectStore(s).clear();
        set(true);
      });
      changed();
      return ok;
    }catch(e){ note(e); return false; }
  }
  /** Wait until every queued write is done (tests; the page going away starts them anyway). */
  async function idle(){ for(let i = 0; i < 400 && (busy || queue.length); i++) await new Promise(r => setTimeout(r, 5)); }

  return {
    open, get, put, getFred, putFred, inventory, size, clear, idle,
    /** True while the database is open (false: no IndexedDB, refused, blocked, or closed for another tab's upgrade). */
    available: () => !!db,
    state: () => ({ open: !!db, failed, blocked, queued: queue.length, busy }),
    onChange(fn){ listeners.add(fn); return () => listeners.delete(fn); },
    close(){ try{ db?.close(); }catch(e){} db = null; opening = null; },
    stats,
  };
}
