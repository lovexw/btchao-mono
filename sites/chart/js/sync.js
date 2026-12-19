/* ---------------- user data on disk: load, save and sync (item 10) ----------------
   The document (js/userdata.js) lives in the server's data folder (GET/PUT /api/userdata) and in
   localStorage ("cd.userdata", written on every change, so nothing waits on the network).
   - Boot (initUserData): the local copy, else the old per-key cd.* data migrated to schema 2;
     then the server's copy, and reconcile() decides. The old per-key data is first stored
     verbatim as backups/browser-<date>-<n>.json in the data folder, then removed from
     localStorage. A browser copy that never agreed with the server and differs from it is kept
     the same way before the server's copy replaces it (a toast names the file). Nothing is
     dropped without a copy on disk.
   - Every change: commit() -> localStorage now, PUT 800 ms after the last change, with
     If-Match: the server version this tab last agreed with. A 412 (another tab or browser saved
     meanwhile) brings the server's copy: three-way merge, this tab's version wins a unit both
     changed. The server's version is first stored as backups/conflict-<date>-<n>.json (POST
     /backup?kind=conflict), before this tab moves on from it: the PUT that replaces it may fail
     (network, timeout, 5xx, the tab closing), and the retry then sees the unit as changed here
     only. If that copy cannot be stored, nothing is replaced yet.
   - Other tabs: BroadcastChannel("chartdesk") says "saved <etag>"; a tab whose copy differs then
     asks the server. Focus / tab visible again: GET with If-None-Match (304 when nothing changed),
     so a change made in another browser arrives when this one is used again. A change from
     elsewhere updates watchlist, drawings, theme and indicators live; the chart view (symbol,
     interval, ...) is taken only at boot, so two tabs can show different charts.
   - Server down: changes stay in localStorage, saving is retried (2 s ... 60 s) by asking the
     server first (never a blind overwrite), also on focus and "online".
   - Site data blocked (reading window.localStorage throws): the app runs from the data folder's
     copy alone; nothing is kept in the browser.
   Every request carries X-ChartDesk: 1 (the server refuses /api/userdata and /api/keys without it).
   Tested under Node with a fake data folder, storage and clock: tests/sync.test.js. */
import { normalizeDoc, migrateLocal, reconcile, unitsOf, contentHash, defaultDoc, writeStateToDoc,
         readLegacy, localhostVariant, sameContent, backupFileName, NONE_ETAG, LS_DOC, LS_SYNC,
         LS_PEER, MAX_DOC_BYTES, SCHEMA } from "./userdata.js";
import { pageModel, setPersistHook, persistWriters } from "./state.js";
import { toast } from "./dom.js";
import { storeHeaders, accessReady, isLocked, LOCKED_TEXT } from "./access.js";   // security pass: the access token

const API = "/api/userdata";
/* X-ChartDesk: 1 plus, once access.js knows it, the data folder's access token (one shared object). */
export const STORE_HEADERS = storeHeaders;
const DEBOUNCE_MS = 800;
const RETRY_MS = [2000, 5000, 15000, 30000, 60000];
const BOOT_TIMEOUT_MS = 2500, REQ_TIMEOUT_MS = 10000, CHECK_GAP_MS = 1000, KEEPALIVE_MAX = 60000;
const NEWER = "The data folder was saved by a newer ChartDesk. Changes made here are not saved to it.";

const tabId = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
let doc = null;            // the live document (normalized)
let base = null;           // {etag, units, hash}: the server version this tab last agreed with
let committed = null;      // content hash last written to localStorage
let serverOk = null;       // null: not asked yet; true: the data folder answers; false: not answering
let localOnly = false;     // this server has no /api/userdata (older build or no data folder)
let readOnly = false;      // the server's copy is a newer schema: never overwrite it
let legacy = null;         // the old per-key data, until its verbatim backup is stored
let carryPending = false;  // item 6 carried localhost settings in on this load: say what became of them
let seenLocalHash = null;  // the cd.sync docHash this tab last read or wrote
let timer = null, retryTimer = null, retryIdx = 0, lastCheck = 0, offlineToasted = false;
let chain = Promise.resolve();
let status = { state: "loading", error: null, savedAt: null };
let chan = null;
let bootEmpty = null;      // item 52: the data folder answered the boot read with no file (or there is none)
let fresh = false;         // item 52: this start found no saved data anywhere (the first-run welcome)
const remoteFns = new Set(), statusFns = new Set();

const q = tag => `"${tag}"`;
const parseTag = v => (v ? v.replace(/^W\//, "").replace(/"/g, "").trim() : "") || null;
const iso = () => new Date().toISOString();
const isNewerSchema = raw => !!raw && typeof raw === "object" && typeof raw.schema === "number" && raw.schema > SCHEMA;
/** Run `fn` after every earlier sync step settled: one request at a time per tab. */
function serial(fn){ const p = chain.then(fn, fn); chain = p.catch(() => {}); return p; }

/** One request to the data folder routes. -> {status, data, etag, headers}; throws when nothing answered. */
async function api(method, path, { body, headers = {}, timeout = REQ_TIMEOUT_MS } = {}){
  await accessReady;                     // security pass: the token (or its absence) is known first
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeout);
  try{
    const res = await fetch(path, { method, cache: "no-store", signal: ctrl.signal, body,
      headers: { ...STORE_HEADERS, ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers } });
    let data = null;
    if(res.status !== 304){
      const text = await res.text();
      if(text){ try{ data = JSON.parse(text); }catch{ data = null; } }
    }
    return { status: res.status, data, etag: parseTag(res.headers.get("ETag")), headers: res.headers };
  }finally{ clearTimeout(t); }
}
/** For the settings dialog's key cards (same headers and timeout rules). */
export const storeApi = api;

/* ---------------- status ---------------- */
function setStatus(st, error = null){
  status = { ...status, state: st, error };
  if(st === "saved") status.savedAt = Date.now();
  for(const fn of statusFns){ try{ fn(syncStatus()); }catch{} }
}
const dirty = () => !!doc && (!base || base.hash == null || base.hash !== contentHash(doc));
/** {state: loading|saved|pending|saving|offline|local|error, error, savedAt, dirty, serverOk, localOnly, readOnly} */
export function syncStatus(){ return { ...status, dirty: dirty(), serverOk, localOnly, readOnly }; }
export function onSyncStatus(fn){ statusFns.add(fn); return () => statusFns.delete(fn); }
/** fn(prev, next, {full}) after the document was replaced by a change made elsewhere (another
    tab or browser: full false) or by Import / Reset (full true: apply the chart view too). */
export function onRemoteChange(fn){ remoteFns.add(fn); return () => remoteFns.delete(fn); }
function notifyRemote(prev, next, full){ for(const fn of remoteFns){ try{ fn(prev, next, { full }); }catch(e){ console.error(e); } } }
/** The live document. Sections may be changed in place; call commit() afterwards. Note: a merge of
    another window's save (mergeFrom) or a save (push) replaces it with a new object, so code that
    waits for the user (a name box, a confirm) must call getDoc() again when it acts. */
export const getDoc = () => doc;
/** Tests (item 32 fix round 1): replace the live document by `next` as a merge does (a new object,
    taken as agreed with the data folder: nothing to save). */
export function replaceDocForTests(next){ doc = next; committed = contentHash(doc); }

/* ---------------- localStorage copy ---------------- */
/* A browser that blocks site data for this origin throws SecurityError as soon as
   window.localStorage is read. Every access goes through ls(): when storage is unavailable it is a
   stand-in that keeps nothing, so the app still runs from the data folder's copy. */
const NO_STORAGE = { getItem: () => null, setItem(){}, removeItem(){} };
let storage = null;
function ls(){
  if(!storage){ try{ storage = window.localStorage || NO_STORAGE; }catch{ storage = NO_STORAGE; } }
  return storage;
}
function readLocal(){
  let d = null, s = null;
  try{ const raw = ls().getItem(LS_DOC); if(raw) d = normalizeDoc(JSON.parse(raw)); }catch{ d = null; }
  try{ const raw = ls().getItem(LS_SYNC); if(raw) s = JSON.parse(raw); }catch{ s = null; }
  return { doc: d, sync: s && typeof s === "object" ? s : null };
}
function saveLocal(){
  if(!doc) return;
  const docHash = contentHash(doc);
  try{
    if(serverOk === false){
      // the server is down and another tab of this browser wrote a copy with changes it could not
      // send yet: park it (cd.userdataPeer) instead of overwriting it; it goes to backups/ later
      const prev = JSON.parse(ls().getItem(LS_SYNC) || "null");
      if(prev && prev.tab && prev.tab !== tabId && prev.docHash && prev.docHash !== prev.hash
         && prev.docHash !== seenLocalHash && prev.docHash !== docHash){
        const other = ls().getItem(LS_DOC);
        if(other) ls().setItem(LS_PEER, other);
      }
    }
    ls().setItem(LS_DOC, JSON.stringify(doc));
    ls().setItem(LS_SYNC, JSON.stringify({ etag: base?.etag ?? null, units: base?.units ?? null,
      hash: base?.hash ?? null, tab: tabId, docHash }));
    seenLocalHash = docHash;
  }catch(e){ /* storage full or blocked: the data folder copy is still saved */ }
}

/** Item 33: fn() after each commit that changed the document here (any list, transaction, alert or
    setting edited in this tab). A change from elsewhere is onRemoteChange's. One per id. */
const commitFns = new Map();
export function onCommit(fn, id = fn){ commitFns.set(id, fn); return () => { if(commitFns.get(id) === fn) commitFns.delete(id); }; }
/** The document changed (a section was edited in place or replaced): save it. */
export function commit(){
  if(!doc) return;
  const h = contentHash(doc);
  if(h === committed) return;                  // nothing really changed (e.g. a remote value re-applied)
  committed = h;
  if(commitFns.size) Promise.resolve().then(() => { for(const fn of [...commitFns.values()]){ try{ fn(); }catch(e){ console.error(e); } } });
  doc.updatedAt = iso();
  saveLocal();
  if(localOnly) return setStatus("local", status.error);
  if(readOnly) return setStatus("error", NEWER);
  if(serverOk === false){ setStatus("offline", status.error); scheduleRetry(); return; }
  schedulePush(DEBOUNCE_MS);
}
function schedulePush(ms){
  clearTimeout(timer);
  timer = setTimeout(() => { timer = null; serial(() => push()); }, ms);
  if(status.state !== "saving") setStatus("pending");
}

/* ---------------- talking to the data folder ---------------- */
function offline(e){
  serverOk = false;
  setStatus("offline", "The ChartDesk server is not answering. Changes are kept in this browser and saved to the data folder when it answers again.");
  if(!offlineToasted && dirty()){
    offlineToasted = true;
    toast("Couldn't save to the data folder. Your changes are kept in this browser until the server answers.", 6000);
  }
  scheduleRetry();
}
/** Security pass: the server answered 401 "locked" (this browser has no access token for this data
    folder, js/access.js). Nothing is lost: changes stay in this browser. Say how to unlock, once. */
let lockedToasted = false;
function locked(){
  setStatus("error", LOCKED_TEXT);
  if(!lockedToasted){ lockedToasted = true; toast(LOCKED_TEXT, 12000); }
}
function online(){ serverOk = true; retryIdx = 0; offlineToasted = false; clearTimeout(retryTimer); retryTimer = null; }
function scheduleRetry(){
  if(retryTimer || localOnly || readOnly || !(dirty() || legacy || hasPeer())) return;
  const ms = RETRY_MS[Math.min(retryIdx++, RETRY_MS.length - 1)];
  retryTimer = setTimeout(() => { retryTimer = null; serial(() => syncWithServer("retry")); }, ms);
}
function goLocalOnly(){
  localOnly = true;
  setStatus("local", "This ChartDesk server does not save data to disk (an older version, or no data folder). Changes are kept in this browser only.");
}
function broadcast(msg){ try{ chan?.postMessage({ ...msg, tab: tabId }); }catch{} }

/** PUT the document (If-Match: the version this tab agreed with). -> the server's reply or null. */
async function push(depth = 0){
  clearTimeout(timer); timer = null;
  if(!doc || readOnly || localOnly || serverOk === false) return null;
  if(!dirty()){ setStatus("saved"); return null; }
  const body = JSON.stringify(doc);
  if(body.length > MAX_DOC_BYTES){ setStatus("error", "Your data is larger than 5 MB, so it cannot be saved to the data folder."); return null; }
  const units = unitsOf(doc), hash = contentHash(doc);
  setStatus("saving");
  let r;
  try{ r = await api("PUT", API, { body, headers: { "If-Match": q(base?.etag ?? NONE_ETAG) } }); }
  catch(e){ offline(e); return null; }
  if(r.status === 200){
    online();
    base = { etag: r.etag || r.data?.etag, units, hash };
    saveLocal();
    broadcast({ type: "saved", etag: base.etag, hash });
    if(dirty()) schedulePush(DEBOUNCE_MS); else setStatus("saved");
    return r.data;
  }
  // 412: another save landed first: merge its copy (a unit both changed is kept on disk there)
  if(r.status === 412 && depth < 4){
    online();
    return mergeFrom(r.data?.doc ?? null, r.data?.etag ?? NONE_ETAG, depth + 1);
  }
  // other saves keep landing first: ask again shortly (a GET first, then the same merge)
  if(r.status === 412){ setStatus("pending"); scheduleRetry(); return null; }
  if(r.status === 404 || (r.status === 503 && r.data?.error === "no_userdata")){ goLocalOnly(); return null; }
  if(r.status >= 500 || r.status === 429 || r.status === 408){ offline(new Error("HTTP " + r.status)); return null; }
  if(isLocked(r)){ locked(); return null; }
  setStatus("error", "The data folder refused the save: " + (r.data?.detail || r.data?.error || "HTTP " + r.status));
  return null;
}

/** Store a copy in backups/ (kind "browser": this browser's copy; "conflict": the server's version
    of units this tab is about to replace). -> its file name, or null when it could not be stored. */
async function postBackup(body, kind = "browser"){
  try{
    const r = await api("POST", API + "/backup?kind=" + kind, { body: JSON.stringify(body) });
    if(r.status === 200 && r.data?.name) return r.data.name;
    if(r.status >= 500 || r.status === 429 || r.status === 408) offline(new Error("HTTP " + r.status));
    else setStatus("error", "The data folder refused a backup: " + (r.data?.detail || "HTTP " + r.status));
  }catch(e){ offline(e); }
  return null;
}
const backupOf = (d, reason, extra = {}, kind = "browser") => ({ ...d, backup: { kind, at: iso(), reason, ...extra } });

function hasPeer(){ try{ return ls().getItem(LS_PEER) !== null; }catch{ return false; } }
/** Another tab's copy parked while the server was down: kept in backups/ unless it adds nothing. */
async function settlePeer(){
  let peer = null;
  try{ peer = normalizeDoc(JSON.parse(ls().getItem(LS_PEER))); }catch{ peer = null; }
  if(peer && !sameContent(peer, doc) && !sameContent(peer, defaultDoc())){
    const name = await postBackup(backupOf(peer, "another tab's copy, saved while the ChartDesk server was not answering"));
    if(!name) return false;
    toast(`A copy another tab saved while the server was down was kept as backups/${name}.`, 8000);
  }
  try{ ls().removeItem(LS_PEER); }catch{}
  return true;
}
/** The old per-key cd.* data: stored verbatim in backups/ (under backup.legacy, next to its schema-2
    form), then removed from localStorage. -> {snapshot, hostName, fromLegacy, differs} or null. */
async function settleLegacy(){
  const L = legacy;
  const snapshot = await postBackup(backupOf(L.doc,
    "this browser's data from before ChartDesk saved to disk; the original cd.* values are under backup.legacy",
    { legacy: L.raw }));
  if(!snapshot) return null;
  let hostName = null;
  if(L.localhost && !sameContent(L.localhost, L.doc)){
    hostName = await postBackup(backupOf(L.localhost, "settings saved under localhost that item 6's carry-over could not apply (cd.carryConflicts)"));
    if(!hostName) return null;
  }
  for(const k of Object.keys(L.raw)){ try{ ls().removeItem(k); }catch{} }
  legacy = null;
  return { snapshot, hostName, fromLegacy: L.fromLegacy, doc: L.doc,
           differs: !L.fromLegacy && !sameContent(L.doc, doc) };
}

/** Merge the server's copy into this tab's (reconcile), save, tell the app, upload when needed. */
async function mergeFrom(raw, etag, depth = 0, mig = null){
  if(isNewerSchema(raw)){ readOnly = true; setStatus("error", NEWER); return null; }
  const server = etag === NONE_ETAG || !raw || typeof raw !== "object" || !Object.keys(raw).length ? null : normalizeDoc(raw);
  const prev = doc;
  const res = reconcile({ local: doc, server, base: base?.units ?? null });
  let kept = null, conflictCopy = null;
  if(res.keepLocal){
    // this browser's copy is about to be replaced: it must be on disk first (the legacy snapshot
    // already is, unless it was edited since, e.g. while the server was not answering)
    kept = mig?.fromLegacy && sameContent(doc, mig.doc) ? mig.snapshot
      : await postBackup(backupOf(doc, "this browser's copy differed from the data folder and was replaced by it"));
    if(!kept) return null;                     // could not keep it: replace nothing yet (retried)
  }
  if(res.conflicts.length){
    // this tab's version of these units wins and the server's is replaced by the PUT below. Keep the
    // server's version on disk now: once base moves to it, a retry (after that PUT failed, or after
    // a reload) sees these units as changed by this tab only and would replace them with no copy.
    conflictCopy = await postBackup(backupOf(raw,
      "the data folder's version, where another window changed the same data at the same time; this browser's version replaced it",
      { units: res.conflicts }, "conflict"), "conflict");
    if(!conflictCopy) return null;             // could not keep it: replace nothing yet (retried)
  }
  doc = res.doc;
  if(res.action === "adopt") base = { etag, units: unitsOf(server), hash: contentHash(server) };
  else if(res.action === "none") base = { etag, units: unitsOf(doc), hash: contentHash(doc) };
  else{ base = { etag, units: server ? unitsOf(server) : null, hash: server ? contentHash(server) : null }; doc.updatedAt = iso(); }
  committed = contentHash(doc);
  saveLocal();
  if(prev && contentHash(prev) !== committed) notifyRemote(prev, doc, false);
  // the old per-key data of this load came (at least partly) from item 6's localhost carry-over:
  // say what really became of it (applied, or only kept as a backup), in one message
  const carried = !!mig && carryPending;
  if(carried) carryPending = false;
  const uploaded = !!mig?.fromLegacy && res.action === "upload";
  if(kept) toast(carried && mig.fromLegacy
    ? `Settings saved under localhost were kept as backups/${kept}, because the data folder already had different saved data. That is what is shown.`
    : `This browser had different saved data. It was kept in the data folder as backups/${kept}; the data folder's copy is shown.`, 9000);
  else if(uploaded) toast(carried
    ? "Settings saved under localhost were brought over and are now saved in the data folder on this computer."
    : "Your watchlist, drawings and settings are now saved in the data folder on this computer.", 6000);
  if(mig?.differs) toast(carried                      // (only when this browser already had a document)
    ? `Settings saved under localhost were not applied, because this browser already had saved data. They were kept as backups/${mig.snapshot}.`
    : `Older settings found in this browser were kept as backups/${mig.snapshot}.`, 8000);
  else if(carried && !kept && !uploaded && sameContent(mig.doc, doc)) toast("Settings saved under localhost were brought over.");
  if(mig?.hostName) toast(`Settings saved under localhost were kept as backups/${mig.hostName}.`, 8000);
  if(conflictCopy) toast(`Another window changed the same data at the same time. Its version was kept as backups/${conflictCopy}.`, 9000);
  if(res.action !== "upload"){ setStatus("saved"); return null; }
  return push(depth);
}

/** GET the server's copy (304 when it is still the one this tab agreed with) and reconcile. */
async function syncWithServer(reason){
  const conditional = !!base?.etag && !legacy && !hasPeer();
  let r;
  try{
    r = await api("GET", API, { headers: conditional ? { "If-None-Match": q(base.etag) } : {},
                               timeout: reason === "boot" ? BOOT_TIMEOUT_MS : REQ_TIMEOUT_MS });
  }catch(e){ offline(e); return; }
  if(r.status === 404 || (r.status === 503 && r.data?.error === "no_userdata")){ if(reason === "boot") bootEmpty = true; return goLocalOnly(); }
  if(r.status === 304){ online(); if(dirty()) await push(); else setStatus("saved"); return; }
  if(r.status !== 200){
    if(r.status >= 500) return offline(new Error("HTTP " + r.status));
    if(isLocked(r)) return locked();
    return setStatus("error", "The data folder refused the request: " + (r.data?.detail || r.data?.error || "HTTP " + r.status));
  }
  online();
  const recovered = r.headers.get("X-CD-Recovered");
  if(recovered) toast(`The data file could not be read, so it was set aside as backups/${recovered} (nothing in it was deleted).`, 9000);
  if(isNewerSchema(r.data)){ readOnly = true; setStatus("error", NEWER); return; }
  const etag = r.etag || NONE_ETAG;
  if(reason === "boot") bootEmpty = etag === NONE_ETAG;
  let mig = null;
  if(legacy){ mig = await settleLegacy(); if(!mig) return; }
  if(hasPeer() && !(await settlePeer())) return;
  if(!mig && base && etag === base.etag && !dirty()) return setStatus("saved");
  await mergeFrom(r.data, etag, 0, mig);
}

/** Test / checker hook (final audit A2): the asks checkServer got, per reason, counted where they
    are made (before the gates below, so a page without a data folder counts them too): how many,
    and how many of them forced. */
export const syncStats = { checks: {} };
/** Ask the server whether another tab or browser saved a newer copy (focus, tab shown, broadcast). */
export function checkServer(reason = "focus", force = false){
  const c = syncStats.checks[reason] ||= { asked: 0, forced: 0 };
  c.asked++; if(force) c.forced++;
  if(!doc || readOnly || localOnly) return Promise.resolve();
  const now = Date.now();
  if(!force && now - lastCheck < CHECK_GAP_MS) return Promise.resolve();
  lastCheck = now;
  clearTimeout(retryTimer); retryTimer = null;           // this check is the retry
  return serial(() => syncWithServer(reason));
}
function onMessage(e){
  const m = e.data;
  if(!m || m.tab === tabId || !doc || m.type !== "saved" || m.etag === base?.etag) return;
  if(m.hash === contentHash(doc)){                        // already this content: just note the version
    base = { etag: m.etag, units: unitsOf(doc), hash: m.hash };
    saveLocal();
    if(!timer) setStatus("saved");
    return;
  }
  checkServer("broadcast", true);
}
function flushOnExit(){
  // a save still waiting for its 800 ms: send it with keepalive (small documents only; a larger one
  // stays in localStorage and goes up at the next start, where it is merged like any other change)
  if(!doc || !dirty() || serverOk !== true || readOnly || localOnly) return;
  const body = JSON.stringify(doc);
  if(body.length > KEEPALIVE_MAX) return;
  try{
    fetch(API, { method: "PUT", keepalive: true, cache: "no-store", body,
      headers: { ...STORE_HEADERS, "Content-Type": "application/json", "If-Match": q(base?.etag ?? NONE_ETAG) } });
  }catch{}
}

/** Load the user's data (main.js boot, awaited before anything is drawn). Resolves the document.
    carried: item 6's localhost carry-over wrote old per-key settings into this browser on this
    load (carry-boot.js); the message about them is given here, once their fate is known. */
export async function initUserData({ carried = false } = {}){
  // item 39 part 2: the document's view and indicators are the page chart's (the layout's first cell: pageModel, whose
  // page fields are state's); the layout's other cells are written by the writers js/cells.js adds (persistWriters)
  setPersistHook(parts => { if(!doc) return; writeStateToDoc(doc, pageModel, parts); for(const w of persistWriters()) w(doc, parts); commit(); });
  if(typeof BroadcastChannel === "function"){ try{ chan = new BroadcastChannel("chartdesk"); chan.onmessage = onMessage; }catch{ chan = null; } }
  window.addEventListener("focus", () => checkServer("focus"));
  document.addEventListener("visibilitychange", () => { if(!document.hidden) checkServer("visible"); });
  window.addEventListener("online", () => checkServer("online", true));
  window.addEventListener("pagehide", flushOnExit);
  const L = readLegacy(ls());
  const { doc: localDoc, sync } = readLocal();
  seenLocalHash = sync?.docHash ?? null;
  doc = localDoc;
  base = localDoc && sync?.etag ? { etag: sync.etag, units: sync.units ?? null, hash: sync.hash ?? null } : null;
  if(L.present){
    const ldoc = migrateLocal(L.get);
    legacy = { raw: L.raw, doc: ldoc, fromLegacy: !localDoc, localhost: localhostVariant(L) };
    if(!localDoc) doc = ldoc;                              // never agreed with a server version: base null
    carryPending = !!carried;
  } else if(L.raw["cd.proxyIdx"] !== undefined){ try{ ls().removeItem("cd.proxyIdx"); }catch{} }   // item 7 leftover, not data
  committed = doc ? contentHash(doc) : null;
  lastCheck = Date.now();                                // the focus event of the page load is not another check
  await serial(() => syncWithServer("boot"));
  if(carryPending && legacy?.fromLegacy){
    // the data folder did not answer (or this server has none): the carried settings are what is shown
    carryPending = false;
    toast("Settings saved under localhost were brought over.");
  }
  if(!doc){ doc = defaultDoc(); committed = contentHash(doc); }   // server not answering, nothing local
  fresh = !localDoc && !L.present && bootEmpty === true;
  return doc;
}
/** Item 52: did this start find no saved data at all (no data file, no copy in this browser, no old
    per-key data)? A server that did not answer is not "no data": the welcome waits for a start that knows. */
export const freshStart = () => fresh;

/** Save now (the Export button waits for it). */
export function flush(){ clearTimeout(timer); timer = null; return serial(() => push()); }

/** Import / Reset: replace everything with `newDoc`. The version in the data folder is kept first
    as backups/<kind>-<date>-<n>.json (kind "before-import" | "before-reset"); whatever is there
    now is replaced (the user confirmed it). Changes of this browser the data folder does not have
    yet (a save still waiting, or not sent during an outage) are sent first, or else kept as
    backups/browser-<date>-<n>.json; when neither works nothing is replaced.
    -> the server's reply {backup, unsaved: name of that browser copy or null, ...}. */
export function replaceAll(newDoc, kind){
  return serial(async () => {
    if(localOnly) throw new Error("This server does not save data to disk, so nothing was replaced.");
    clearTimeout(timer); timer = null;
    const next = normalizeDoc(newDoc);
    next.updatedAt = iso();
    const body = JSON.stringify(next);
    if(body.length > MAX_DOC_BYTES) throw new Error("This backup is larger than 5 MB.");
    let unsaved = null;
    if(dirty() && serverOk !== false && !readOnly) await push();       // a save still waiting: send it now
    if(dirty()){
      unsaved = await postBackup(backupOf(doc, kind === "before-reset"
        ? "this browser's unsaved changes, replaced by Reset" : "this browser's unsaved changes, replaced by Import"));
      if(!unsaved) throw new Error("Your latest changes are not in the data folder yet and could not be kept as a backup, so nothing was replaced.");
    }
    let etag = base?.etag ?? NONE_ETAG, r = null;
    for(let i = 0; i < 3; i++){
      try{ r = await api("PUT", API, { body, headers: { "If-Match": q(etag), "X-CD-Backup": kind } }); }
      catch(e){ offline(e); throw new Error("The ChartDesk server is not answering, so nothing was replaced."); }
      if(r.status !== 412) break;
      etag = r.data?.etag ?? NONE_ETAG;
    }
    if(r.status !== 200) throw new Error("The data folder refused it: " + (r.data?.detail || r.data?.error || "HTTP " + r.status));
    online(); readOnly = false;
    const prev = doc;
    doc = next;
    base = { etag: r.etag || r.data.etag, units: unitsOf(next), hash: contentHash(next) };
    committed = base.hash;
    saveLocal();
    broadcast({ type: "saved", etag: base.etag, hash: base.hash });
    setStatus("saved");
    notifyRemote(prev, doc, true);
    return { ...r.data, unsaved };
  });
}

function saveBlob(blob, name){
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
/** Export backup: the data folder's copy as a download (with the keys only when asked). The
    browser's copy is used when the server cannot give it (it is the newest then). */
export async function exportBackup(includeKeys){
  await flush();
  const name = backupFileName(new Date(), includeKeys);
  if(!localOnly && !dirty()){
    let res = null;
    await accessReady;
    try{ res = await fetch(API + "/export?keys=" + (includeKeys ? 1 : 0), { headers: STORE_HEADERS, cache: "no-store" }); }
    catch{ res = null; }
    if(res && res.ok){ const blob = await res.blob(); saveBlob(blob, name); return { name, source: "server", bytes: blob.size }; }
    if(includeKeys && !(res && res.status === 404))
      throw new Error("Keys can only be exported while the ChartDesk server is running.");
  }
  if(includeKeys) throw new Error(dirty() ? "Your latest changes are not saved to the data folder yet, so the keys cannot be added. Try again when the server answers."
                                          : "Nothing is saved in the data folder yet. Change something first, then export with keys.");
  const blob = new Blob([JSON.stringify(doc, null, 1)], { type: "application/json" });
  saveBlob(blob, name);
  return { name, source: "browser", bytes: blob.size };
}
