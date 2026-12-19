/* ---------------- localhost -> 127.0.0.1 settings carry-over (item 6), pure ----------------
   The server sends http://localhost:<port>/ to http://127.0.0.1:<port>/ so the app has one
   origin and one localStorage. Settings saved earlier under localhost would look lost, so the
   server's localhost page (localhost_move_page in start-server.py) puts its cd.* keys into the
   redirect's fragment on every visit: #cd-carry=<encodeURIComponent(JSON {v:1, keys:{...}})>.
   carry-boot.js applies them here (acceptCarry) before any module reads the store. The
   receiving side decides when the carry is done: CARRY_DONE is written only after a payload
   was accepted and applied, so a rejected or missed one is simply offered again next visit. */
export const CARRY_PREFIX = "#cd-carry=";
export const CARRY_FLAG = "cd.carriedTo127";       // legacy: an earlier build set it on the localhost side
export const CARRY_STASH = "cd.carryConflicts";    // localhost values of keys 127.0.0.1 already had
export const CARRY_DONE = "cd.carryDone";          // 127.0.0.1: ISO time a carry was applied

const CONTROL_KEYS = new Set([CARRY_FLAG, CARRY_STASH, CARRY_DONE]);

export const isCarryHash = hash => typeof hash === "string" && hash.startsWith(CARRY_PREFIX);

/** Decode a carry fragment. Accepted only when the page was opened by this port's localhost
    origin (document.referrer; nothing else can produce that referrer), so another site cannot
    plant settings through a crafted link. Returns {keys} (string values, cd.* keys only) or null. */
export function readCarry(hash, referrer, port){
  if(!isCarryHash(hash)) return null;
  let ref;
  try{ ref = new URL(referrer).origin; }catch{ return null; }
  if(ref !== "http://localhost" + (port ? ":" + port : "")) return null;
  let obj;
  try{ obj = JSON.parse(decodeURIComponent(hash.slice(CARRY_PREFIX.length))); }catch{ return null; }
  if(!obj || obj.v !== 1 || !obj.keys || typeof obj.keys !== "object" || Array.isArray(obj.keys)) return null;
  const keys = {};
  for(const [k, v] of Object.entries(obj.keys)){
    if(typeof k === "string" && k.startsWith("cd.") && !CONTROL_KEYS.has(k) && typeof v === "string") keys[k] = v;
  }
  return { keys };
}

/** Write each carried key the target storage does not have yet; never overwrite what is there.
    A key present on both sides with a different value is kept as is, and the localhost value
    is stashed under CARRY_STASH (item 10 can offer it in its migration/export).
    storage: {getItem, setItem}. Returns {written:[keys], kept:[keys]}. */
export function applyCarry(storage, keys, now = new Date()){
  const written = [], kept = [], stash = {};
  for(const [k, v] of Object.entries(keys || {})){
    const have = storage.getItem(k);
    if(have === null){ storage.setItem(k, v); written.push(k); }
    else if(have !== v){ stash[k] = v; kept.push(k); }
  }
  if(kept.length) storage.setItem(CARRY_STASH, JSON.stringify({ at: now.toISOString(), keys: stash }));
  return { written, kept };
}

/** The whole receiving step: ignore the payload once a carry is done, otherwise read it, apply
    it and only then mark the carry done. Returns applyCarry's result, or null when nothing was
    applied (already done, wrong referrer, malformed). If applying throws, CARRY_DONE stays
    unset and the next visit tries again (applyCarry never overwrites, so a repeat is safe). */
export function acceptCarry(storage, hash, referrer, port, now = new Date()){
  if(storage.getItem(CARRY_DONE) !== null) return null;
  const got = readCarry(hash, referrer, port);
  if(!got) return null;
  const result = applyCarry(storage, got.keys, now);
  storage.setItem(CARRY_DONE, now.toISOString());
  return result;
}
