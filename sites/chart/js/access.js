/* ---------------- access token (security pass, 2026-12-05) ----------------
   The local server's private routes (/api/userdata*, /api/keys*, /api/desktop-shortcut,
   /api/shutdown) need a secret that only this copy's data folder holds, so another program or
   another user account on this computer cannot read or change the user's data (server/access.py
   has the whole story). This module is how a browser gets and keeps it:

   - the launcher opens the app at  ...#cd-ticket=<ticket>  (single use, short lived);
   - this module (imported by main.js right after carry-boot.js, before anything talks to the
     server) removes the fragment from the address bar and history at once, trades the ticket at
     POST /api/access/unlock for the token, and keeps the token in this browser's localStorage
     for this origin (127.0.0.1:<port>) under ACCESS_KEY;
   - every private request then carries it (storeHeaders, used by sync.js for all of them).

   ACCESS_KEY deliberately does not start with "cd.": it is never carried over from localhost
   (carry.js), never part of the user's data document and never in a backup.
   A browser without the token gets 401 {error: "locked"}; sync.js then says how to unlock. */
export const ACCESS_KEY = "chartdesk.access";
export const ACCESS_HEADER = "X-ChartDesk-Token";
export const TICKET_PREFIX = "#cd-ticket=";
export const UNLOCK_ROUTE = "/api/access/unlock";
export const LOCKED_TEXT = "This browser is not unlocked for this copy of ChartDesk, so nothing is read from or saved to "
  + "the data folder. Close this tab and start ChartDesk the usual way (its Start file or its shortcut): it opens unlocked.";

const TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;
const TICKET_RE = /^[A-Za-z0-9_-]{16,128}$/;

/** The headers of every private request. One shared object: the token is added to it when it
    is known, so code that spreads it at request time always sends the current one. */
export const storeHeaders = { "X-ChartDesk": "1" };

export const validToken = t => typeof t === "string" && TOKEN_RE.test(t);

/** The ticket in a location hash ("#cd-ticket=<ticket>"), or null. */
export function ticketOf(hash){
  if(typeof hash !== "string" || !hash.startsWith(TICKET_PREFIX)) return null;
  const t = hash.slice(TICKET_PREFIX.length);
  return TICKET_RE.test(t) ? t : null;
}

/** Is this answer the server's "this browser is locked"? ({status, data} as sync.js has it.) */
export const isLocked = r => !!r && r.status === 401 && r.data?.error === "locked";

function setToken(t){ if(validToken(t)) storeHeaders[ACCESS_HEADER] = t; else delete storeHeaders[ACCESS_HEADER]; }

/** Read the stored token, and when the address carries a ticket trade it for a fresh one.
    env: {storage, hash, clearHash(), fetch}. Resolves "ticket" | "stored" | "none". Never rejects. */
export async function unlock(env){
  let stored = null;
  try{ stored = env.storage?.getItem(ACCESS_KEY) ?? null; }catch{ stored = null; }
  setToken(stored);
  const hasTicket = typeof env.hash === "string" && env.hash.startsWith(TICKET_PREFIX);
  const ticket = ticketOf(env.hash);
  // always drop the fragment: it must not linger in the address bar, history or a bookmark
  if(hasTicket){ try{ env.clearHash(); }catch{} }
  if(ticket){
    try{
      const res = await env.fetch(UNLOCK_ROUTE, { method: "POST", cache: "no-store",
        headers: { "X-ChartDesk": "1", "Content-Type": "application/json" }, body: JSON.stringify({ ticket }) });
      const data = res.ok ? await res.json() : null;
      if(validToken(data?.token)){
        setToken(data.token);
        try{ env.storage?.setItem(ACCESS_KEY, data.token); }catch{}
        return "ticket";
      }
    }catch{}
  }
  return validToken(stored) ? "stored" : "none";
}

const inBrowser = typeof location !== "undefined" && typeof fetch === "function"
  && (location.protocol === "http:" || location.protocol === "https:");
const browserEnv = () => ({
  storage: (() => { try{ return window.localStorage; }catch{ return null; } })(),
  hash: location.hash,
  clearHash: () => history.replaceState(null, "", location.pathname + location.search),
  fetch: (u, o) => fetch(u, o),
});

/** A ticket that arrives while the app is already open (the launcher's address opened in a tab
    that shows ChartDesk: only the fragment changes, the page is not loaded again): trade it, and
    when that gave a token load the page afresh so everything is read with it. */
export function watchTickets(win, makeEnv = browserEnv){
  win.addEventListener("hashchange", async () => {
    if(!String(win.location.hash || "").startsWith(TICKET_PREFIX)) return;
    if(await unlock(makeEnv()) === "ticket") win.location.reload();
  });
}
if(inBrowser && typeof window !== "undefined" && typeof window.addEventListener === "function") watchTickets(window);

/** Settles once the token is known (or known to be missing). sync.js awaits it before its
    first request; it never rejects. Outside a browser (tests) it is already settled. */
export const accessReady = inBrowser ? unlock(browserEnv()) : Promise.resolve("none");
