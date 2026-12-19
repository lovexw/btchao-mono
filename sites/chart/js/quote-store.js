/* ---------------- the v7 quotes the app holds (item 13) ----------------
   One store for every /api/quote answer, whoever asked: the watchlist's poll (all its due members
   plus the chart symbol, in one call), the loader's delay quote and the key-stats strip's own
   refresh (keystats.js, for a chart symbol the watchlist does not carry). The header, the
   watchlist rows, the strip and the extended-hours lines all read the quote held here, so they
   can never show two different quotes of one symbol.
   Rules (from item 12's keystats.js, which kept this map before):
   - a copy is kept unless a copy fetched later is held (`fetched` = when the server fetched it:
     market.js answerAt; a copy the server served stale counts as QUOTE_MAX_AGE.closed old);
   - Yahoo's placeholder pre/post fields right after a close keep the held move
     (keystats-model.js keepExtended).
   Listeners (onQuotes) hear the symbols whose quote was stored, after the store is updated.
   `pending` marks the symbols of a quote request in flight, so a second request for the same
   symbol (the loader's delay quote, the strip's refresh) waits for that answer instead; the
   carrier (setQuoteCarrier, fix round 1) says which symbols the watchlist's polls keep fresh.
   Fix round 2: when quotes were last reported unavailable (noteQuoteError), so that an old quote's
   time-bound figures are left out everywhere at once (quoteSpeaks).
   Item 30 fix round 3: when a symbol's quote was last asked and could not be had fresh, whatever
   the reason (quoteOut), so the alerts read the newest price the app has instead. */
import { keepExtended, QUOTE_MAX_AGE } from "./keystats-model.js";
import { MARKET_STATE_MS } from "./market.js";
import { isFeedFailure, isNoAnswer } from "./staleness.js";

const K = s => String(s ?? "").toUpperCase();
const quotes = new Map();          // SYM -> {q, at: fetched (ms), stale: true for a copy served stale}
const listeners = new Map();       // id -> fn
const pending = new Map();         // SYM -> number of requests in flight that carry it

/** Keep the quotes of `list` (v7 quote objects) received at `at` and fetched at `fetched` (null:
    a stale copy). Returns the symbols (upper case) stored; listeners hear them. */
export function storeQuotes(list, at = Date.now(), fetched = at){
  if(!Array.isArray(list)) return [];
  const keys = [];
  for(const q of list){
    if(!q || !q.symbol) continue;
    const k = K(q.symbol), when = fetched ?? at - QUOTE_MAX_AGE.closed;   // a stale copy counts as old
    const had = quotes.get(k);
    if(fetched == null) outAt.set(k, at);                                  // item 30 fix round 3: not fresh (quoteOut)
    if(had && had.at > when) continue;                                     // never an older copy over a newer one
    quotes.set(k, fetched == null ? { q: keepExtended(had?.q, q), at: when, stale: true } : { q: keepExtended(had?.q, q), at: when });
    keys.push(k);
  }
  if(keys.length) for(const fn of [...listeners.values()]){ try{ fn(keys); }catch(e){ /* a listener must not stop the others */ } }
  return keys;
}
/** The quote held for `sym`: {q, at (fetched, ms)} or null. */
export const heldQuote = sym => quotes.get(K(sym)) || null;
/** Call fn(symbols) after quotes were stored. `id` names the listener: registering the same id
    again replaces it (the watchlist registers each time it renders its rows, so of several copies
    of the module, as the tests' fresh imports make, only the one drawing the page listens).
    Returns the unsubscribe function. */
export function onQuotes(fn, id = fn){
  listeners.set(id, fn);
  return () => { if(listeners.get(id) === fn) listeners.delete(id); };
}

/** A quote request for `symbols` is out; call the returned function when it settled. */
export function markPending(symbols){
  const ks = [...new Set((symbols || []).map(K))];
  for(const k of ks) pending.set(k, (pending.get(k) || 0) + 1);
  let done = false;
  return () => {
    if(done) return;
    done = true;
    for(const k of ks){ const n = (pending.get(k) || 0) - 1; if(n > 0) pending.set(k, n); else pending.delete(k); }
  };
}
/** True while a quote request carrying `sym` is in flight. */
export const quotePending = sym => pending.has(K(sym));

/* Fix round 1: who refreshes a quote on a schedule of its own. The watchlist registers
   carrier(sym, now) -> true while its polls ask for `sym`'s quote again as it ages (a member, or
   the chart symbol riding its call), so the key-stats strip (keystats.js ensure) leaves that
   quote to them instead of asking a second time between two of their polls. Registering again
   replaces it (the watchlist does so each time it draws, as onQuotes). */
let carrier = null;
export function setQuoteCarrier(fn){ carrier = typeof fn === "function" ? fn : null; }
/** True when a registered carrier refreshes `sym`'s quote itself at `now` (ms). */
export function quoteCarried(sym, now = Date.now()){
  try{ return !!carrier && !!carrier(String(sym ?? ""), now); }catch(e){ return false; }
}

/* Fix round 2: whether a held quote still speaks for its time-bound figures (the pre/post move,
   the day range and volume, the after-hours trade). While quotes can be had, polls keep it
   current, so always. Once a request was told they are unavailable (quoteRouteDown: 503, no
   crumb or no /api; 404, a server without the route), a quote fetched before that is no longer
   refreshed, so it speaks only while it is recent (QUOTE_RECENT_MS, the same 15 min as beside a
   spark price: watch-model.js sparkUpdate, tipQuote). The chart symbol's row, its tooltip and the
   header's extended-hours line (keystats.js renderExt) all use this rule, so they drop an old
   session's move together with every other row, and only a fresh quote of that symbol (fetched
   after the last report) brings it back. Every requester's failure is reported here: the
   watchlist's poll and the loader's delay quote through keystats.js noteQuoteFailed, and the
   strip's own refresh. */
export const QUOTE_RECENT_MS = MARKET_STATE_MS;            // = watch-model.js QUOTE_RECENT_MS
let downAt = null;                                         // when quotes were last reported unavailable (ms)
/** True when a quote request's error says quotes are unavailable (not the feed down). */
export const quoteRouteDown = e => !!e && (e.status === 503 || e.status === 404);
/** A quote request for `symbols` failed with `err` at `at` (ms): noted when it says quotes are
    unavailable (and, for the alerts, when Yahoo did not answer it: quoteOut). Returns whether it
    said they are unavailable. */
export function noteQuoteError(err, at = Date.now(), symbols = []){
  if(quotesFailed(err)) for(const s of symbols || []) outAt.set(K(s), at);
  if(!quoteRouteDown(err)) return false;
  downAt = at;
  return true;
}

/* Item 30 fix round 3: a symbol's quote "is out" while the last word on it is that it cannot be had
   fresh: quotes unavailable (503 / 404), a copy the server served stale (a long-running server
   answers a list it has answered before with its last good body, of any age, as 200 "stale"
   when the crumb is lost or Yahoo fails), or a failed request (429, 5xx, a timeout). A quote of
   that symbol fetched since ends it. The alerts then read the newest price the app has (a spark
   close, the chart's tick) instead of the quote held from before. Not for the rows and the strip:
   quoteSpeaks is their rule. */
const outAt = new Map();                                   // SYM -> when it was last asked and not had fresh (ms)
/** True when a quote request's error says Yahoo's quotes cannot be had now: the route is down
    (quoteRouteDown) or Yahoo did not answer; not a refused request (400), nor the local server not
    answering at all (then nothing else can be asked either). */
export const quotesFailed = e => quoteRouteDown(e) || (isFeedFailure(e) && !isNoAnswer(e));
/** True while `sym`'s quote cannot be had fresh. */
export function quoteOut(sym){
  const k = K(sym), own = outAt.get(k) ?? null, h = quotes.get(k);
  const at = own == null ? downAt : downAt == null ? own : Math.max(own, downAt);
  return at != null && !(h && h.at >= at);                 // a copy served stale is never that recent
}
/** When quotes were last reported unavailable (ms), or null. */
export const quotesDownAt = () => downAt;
/** True when `held` ({q, at}: heldQuote) speaks for its time-bound figures at `now` (ms), with
    quotes last reported unavailable at `down` (default: the store's). */
export function quoteSpeaks(held, now = Date.now(), down = downAt){
  if(!held) return false;
  return down == null || held.at >= down || now - held.at < QUOTE_RECENT_MS;
}

/** Tests: forget everything (a fresh page). */
export function clearQuotes(){ quotes.clear(); pending.clear(); carrier = null; downAt = null; outAt.clear(); }
