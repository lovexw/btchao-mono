/* ---------------- item 26: the Coinbase stream for the chart's crypto pair ----------------
   One WebSocket at most, to Coinbase's public market-data feed (stream-model.js COINBASE_WS: no key, no account),
   subscribed to the ticker and heartbeat channels of the chart symbol's pair while:
   - the chart shows a crypto pair's bars (Yahoo's meta: CRYPTOCURRENCY; BTC-USD, ETH-USD, SOL-USD...) that Coinbase
     lists (its own answer: a pair it calls "not a valid product" is not asked again in this page);
   - the page is seen (hidden: the socket is closed; shown again: opened again);
   - Settings > Data > "Real-time crypto (Coinbase)" is on (the default) and polling is not manual.
   The symbol changes: the socket is closed at once (loader.js setSymbol), and opened for the next pair once its bars
   are on screen (loader.js afterShown) and it stayed on the chart SETTLE_MS (fix round 1: a quick pass through the
   watchlist past a crypto row opens nothing); an interval change keeps it (the ticks fold onto the new bars). Fix
   round 1: a socket we close while it is still connecting is closed the moment it connects instead (closing it under
   its handshake makes Chrome warn in the console), and the next one waits for that: never two at once.
   Ticks are buffered and handed to the loader at most 4 times a second (stream-model.js createTickGate): the loader
   folds them onto the forming bar through the chart's incremental path (mergeLive + applyLiveBars, item 49) and
   repaints the header and that symbol's watchlist row together (item 13), the legend and the countdown.
   Any error, a close we did not ask for, no answer within CONNECT_MS or no message for STALL_MS: the socket is closed,
   the chart's Yahoo polling is item 49's again at once (feed.js chartPlan asks streamLive), and a new socket is tried
   after a backoff (2 s, 5 s, 15 s, 30 s, then every 60 s; reset once a socket delivered for a minute).
   While the stream delivers the feed pill reads "LIVE · Coinbase stream" (feed.js, staleness.js feedView), and the
   chart's Yahoo poll comes every 30 s (STREAM_POLL_MS) for Yahoo's volume and its own bars.
   Item 39 part 2 (layouts): still ONE socket for the page. Its first pair (the "primary": `st.product`) is the active
   chart's, with the lifecycle above; the other cells' crypto pairs ride on the same socket as "extras", each
   subscribed (and unsubscribed when no cell shows it any more) with a message of its own, so a pair Coinbase does not
   list fails alone (remembered for the page, whichever cell asked). Each pair's ticks have their own order check and
   4-a-second gate and go to every chart showing that pair (loader.js streamSink). With no crypto pair on the active
   chart, the first other cell's pair is the primary. A cell made active whose pair is already on the socket swaps
   roles with no new connection.
   Tests: setSocketFactory (a fake socket), streamInfo / streamStats, resetStreamForTests. */
import { state } from "./state.js";
import { activeChart } from "./chart-instance.js";
/** Item 39: the symbol the stream follows is the active chart's (the page's state before there is a chart). */
const chartSymbol = () => (activeChart()?.model ?? state).symbol;
import { normPrefs, PREF_DEFAULTS } from "./prefs.js";
import { registerSetting } from "./settings.js";
import { setPref } from "./toolbar.js";
import { COINBASE_WS, TICK_MIN_MS, STALL_MS, CONNECT_MS, HEALTHY_MS, OPEN_GAP_MS, SETTLE_MS, subscribeMessage, unsubscribeMessage, parseMessage, outOfOrder,
         createTickGate, reconnectDelay, streamWant, streamLine } from "./stream-model.js";

const K = s => String(s ?? "").trim().toUpperCase();
const pageHidden = () => typeof document !== "undefined" && !!document.hidden;
/* The page's own WebSocket (window.WebSocket): none outside a browser page (Node's test pages have none, so a test never
   reaches the network), and then the stream is simply not used. */
const defaultSocket = url => {
  const WS = typeof window !== "undefined" && window ? window.WebSocket : undefined;
  return typeof WS === "function" ? new WS(url) : null;
};
let makeSocket = defaultSocket;
/** Tests: the socket constructor (url -> an object with send, close and the four on* handlers, or null: no
    WebSocket); null: the page's. */
export function setSocketFactory(fn){ makeSocket = typeof fn === "function" ? fn : defaultSocket; st.unsupported = false; }

/* The loader (registered at its import, the last copy imported wins as the quote store's listeners do):
   apply(symbol, ticks, placed) -> true when the ticks went onto the bars on screen (placed(tick): the trade it put on
   them, called before the header and the row are repainted); shown() -> {meta, hasBars}. */
let sink = null;
export function setStreamSink(s){ sink = s && typeof s.apply === "function" ? s : null; }
const listeners = new Map();
/** fn() after the stream's status changed (feed.js repaints the pill). Registering the same id replaces it. */
export function onStreamChange(fn, id = fn){ listeners.set(id, fn); return () => { if(listeners.get(id) === fn) listeners.delete(id); }; }
function changed(){ for(const fn of [...listeners.values()]){ try{ fn(); }catch(e){ /* one listener must not stop the others */ } } }

/** Counters (tests, the checker): sockets opened / closed, the most open at once, failures, ticks received, flushes
    (each a repaint of at most 4 a second), applied / dropped flushes and the shortest gap between two flushes (ms). */
export const streamStats = { opened: 0, closed: 0, open: 0, maxOpen: 0, failures: 0, ticks: 0, ordered: 0, flushes: 0, applied: 0,
                             dropped: 0, minGap: Infinity, lastFlushAt: null, unlisted: 0 };
const st = {
  sock: null, product: null, symbol: null,
  status: "off",           // off | connecting | live | waiting (backoff) | unlisted
  why: "",                 // off: why not open; waiting: what failed
  subscribed: false, failures: 0, retryAt: null, retryTimer: null, gapTimer: null,
  stallTimer: null, connectTimer: null, flushTimer: null,
  settleTimer: null, settled: null,  // fix round 1: the chart symbol that stayed SETTLE_MS (null: none yet)
  leaving: null, leaveTimer: null,   // fix round 1: our socket closed by us while it was still connecting (shutSocket)
  openedAt: null, liveSince: null, lastMsgAt: null, lastTick: null, lastSeq: null, lastOpenAt: -Infinity,
  gate: createTickGate(TICK_MIN_MS), unlisted: new Set(), unlistedShown: null, unsupported: false,
  // item 39 part 2: the other cells' pairs on this socket: product -> {symbol, gate, timer, lastSeq, lastTick, liveSince}
  extras: new Map(),
};
const clear = k => { if(st[k] != null){ clearTimeout(st[k]); st[k] = null; } };
const prefs = () => normPrefs(state.prefs);

/** What should be open now (stream-model.js streamWant) for the bars the loader shows. Item 39 part 2: also the other
    layout cells' pairs (`extras`: [{product, symbol}]); with none on the active chart, the first of them is the one the
    socket opens for (`symbol` the symbol of the primary). */
function want(){
  const v = sink && typeof sink.shown === "function" ? sink.shown() : null, p = prefs();
  const base = { hidden: pageHidden(), enabled: p.cryptoStream !== false, manual: p.polling === "manual", unlisted: st.unlisted };
  const w = { ...streamWant({ symbol: chartSymbol(), meta: v?.meta || null, hasBars: !!v?.hasBars, ...base }), symbol: K(chartSymbol()) };
  const extras = [];
  for(const c of typeof sink?.all === "function" ? sink.all() || [] : []){
    if(c.active) continue;
    const x = streamWant({ symbol: c.symbol, meta: c.meta || null, hasBars: !!c.hasBars, ...base });
    if(x.product && x.product !== w.product && !extras.some(e => e.product === x.product)) extras.push({ product: x.product, symbol: K(c.symbol) });
  }
  if(!w.product && extras.length && (w.why === "not-crypto" || w.why === "loading" || w.why === "unlisted")){
    const f = extras.shift();
    return { product: f.product, why: "", symbol: f.symbol, extras };
  }
  return { ...w, extras: w.product ? extras : [] };
}

/** Bring the socket in line with what the chart shows (cheap; called on every view change, every heartbeat of
    feed.js, on visibility and setting changes). */
export function streamFollow(){
  const w = want(), p = w.product, sym = w.symbol;
  if(st.settled !== sym) st.settled = null;                      // another symbol on the chart: it settles anew
  // item 39 part 2: the pair made the primary is already on the socket (another cell's): the two swap roles
  if(st.sock && p && st.product !== p && st.extras.has(p)) swapPrimary(p, sym);
  if(st.sock && st.product !== p) shut(w.why || "symbol");
  if(st.sock) followExtras(w.extras);
  if(!p){
    clear("settleTimer");                                        // passed by: nothing opened for it
    if(st.retryTimer || st.gapTimer){ clear("retryTimer"); clear("gapTimer"); st.retryAt = null; }
    const status = w.why === "unlisted" ? "unlisted" : "off";
    if(st.status !== status || st.why !== w.why){ st.status = status; st.why = w.why; st.unlistedShown = w.unlisted || null; changed(); }
    if(w.why !== "hidden" && w.why !== "manual" && w.why !== "loading") st.failures = 0;   // another symbol, the setting off: a fresh start
    return;
  }
  if(st.sock) return;                                            // open (or opening) for it
  if(st.unsupported) return;                                     // no WebSocket in this page
  if(st.product !== p){ st.failures = 0; clear("retryTimer"); st.retryAt = null; }   // another pair: no backoff of the last one's
  if(st.retryTimer) return;                                      // waiting to reconnect
  if(st.gapTimer) return;
  // fix round 1: a pair that just came on the chart is asked for once it stayed there SETTLE_MS (a quick pass through
  // the watchlist never starts a handshake it would close while connecting); the same pair again does not wait
  if(st.settled !== sym){
    if(!st.settleTimer) st.settleTimer = setTimeout(() => { st.settleTimer = null; if(want().symbol === sym) st.settled = sym; streamFollow(); }, SETTLE_MS);
    return;
  }
  if(st.leaving) return;                                         // the last one still connecting: this one once it is closed
  const gap = Math.min(OPEN_GAP_MS, st.lastOpenAt + OPEN_GAP_MS - Date.now());   // (a clock set back never holds it longer)
  if(gap > 0){ st.gapTimer = setTimeout(() => { st.gapTimer = null; streamFollow(); }, gap); return; }
  open(p, sym);
  followExtras(w.extras);
}

/* ---- item 39 part 2: the other cells' pairs on the same socket ---- */
const sendOn = msg => { const ws = st.sock; if(ws && ws.readyState === 1){ try{ ws.send(JSON.stringify(msg)); }catch(e){ /* the socket's own error ends it */ } } };
/** The extras on the socket become `list` ([{product, symbol}]): new ones subscribed (each in a message of its own: one
    Coinbase does not list fails alone), gone ones unsubscribed. While the socket connects they are sent on its open. */
function followExtras(list){
  const want = new Map((list || []).filter(x => x.product && x.product !== st.product && !st.unlisted.has(x.product)).map(x => [x.product, x.symbol]));
  for(const [p, x] of [...st.extras]) if(!want.has(p)){ dropExtra(p, x); sendOn(unsubscribeMessage(p)); }
  for(const [p, symbol] of want){
    const x = st.extras.get(p);
    if(x){ x.symbol = symbol; continue; }
    st.extras.set(p, { symbol, gate: createTickGate(TICK_MIN_MS), timer: null, lastSeq: null, lastTick: null, liveSince: null });
    sendOn(subscribeMessage(p));
  }
}
function dropExtra(p, x = st.extras.get(p)){ if(x?.timer != null) clearTimeout(x.timer); st.extras.delete(p); }
function clearExtras(){ for(const [p, x] of [...st.extras]) dropExtra(p, x); }
/** Pair `p`, an extra on the socket, becomes the primary (its cell is the active one now); the primary becomes an
    extra while a cell still shows it (followExtras right after drops it otherwise). */
function swapPrimary(p, symbol){
  const x = st.extras.get(p), was = st.product;
  dropExtra(p, x);
  if(was) st.extras.set(was, { symbol: st.symbol, gate: createTickGate(TICK_MIN_MS), timer: null, lastSeq: st.lastSeq, lastTick: st.lastTick, liveSince: st.liveSince });
  clear("flushTimer"); st.gate.clear();
  st.product = p; st.symbol = symbol; st.lastSeq = x?.lastSeq ?? null; st.lastTick = x?.lastTick ?? null;
  if(x?.liveSince != null){ st.liveSince = x.liveSince; if(st.status !== "live"){ st.status = "live"; st.why = ""; } }
  else if(st.status === "live"){ st.status = "connecting"; st.liveSince = null; }
  changed();
}

function open(p, sym = K(chartSymbol())){
  shutSocket();                                                  // never two
  st.product = p; st.symbol = sym; st.subscribed = false; st.lastSeq = null; st.liveSince = null; st.lastTick = null;
  st.openedAt = st.lastOpenAt = Date.now();
  let ws;
  try{ ws = makeSocket(COINBASE_WS); }
  catch(e){ fail("the browser refused the connection"); return; }
  if(!ws){                                                       // no WebSocket here: polled as before, never asked again
    st.unsupported = true; st.status = "off"; st.why = "unsupported"; changed();
    return;
  }
  st.sock = ws;
  streamStats.opened++; streamStats.open++; streamStats.maxOpen = Math.max(streamStats.maxOpen, streamStats.open);
  st.status = "connecting"; st.why = "";
  ws.onopen = () => {
    if(st.sock !== ws) return;
    try{ ws.send(JSON.stringify(subscribeMessage(p))); }catch(e){ fail("could not subscribe"); return; }
    // item 39 part 2: the other cells' pairs, each in a message of its own
    for(const x of st.extras.keys()){ try{ ws.send(JSON.stringify(subscribeMessage(x))); }catch(e){ /* the socket's own error ends it */ } }
  };
  ws.onmessage = e => { if(st.sock === ws) onMessage(e?.data); };
  ws.onerror = () => { if(st.sock === ws) fail("connection error"); };
  ws.onclose = e => { if(st.sock === ws) fail(`connection closed${e && e.code ? ` (${e.code})` : ""}`); };
  st.connectTimer = setTimeout(() => { st.connectTimer = null; if(st.sock === ws && !st.subscribed) fail("no answer from Coinbase"); }, CONNECT_MS);
  armStall();
  changed();
}
/** Close the socket (handlers detached first, so its own close event is not a failure). Fix round 1: our own close
    (`own`: a symbol change, the page hidden, the setting off) of a socket that is still connecting does not close it
    under its handshake (Chrome warns "closed before the connection is established" for that): it is closed the
    moment it connects, or ended by its own failure, at the latest after CONNECT_MS (leave), and no other socket is
    opened meanwhile (streamFollow waits for it), so there is still never more than one. A failure closes at once. */
function shutSocket(own = false){
  clear("stallTimer"); clear("connectTimer"); clear("flushTimer");
  st.gate.clear();
  clearExtras();                                                 // item 39 part 2: their subscriptions end with the socket
  const ws = st.sock;
  if(!ws) return;
  st.sock = null;
  ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
  if(own && ws.readyState === 0){ leave(ws); return; }          // 0: CONNECTING
  try{ ws.close(1000); }catch(e){ /* already closing */ }
  gone();
}
const gone = () => { streamStats.closed++; streamStats.open = Math.max(0, streamStats.open - 1); };
/** A socket of ours still connecting, no longer wanted: closed once it connects (nothing is sent on it) or ended by
    its failure; then the socket wanted now, if any, is opened. */
function leave(ws){
  st.leaving = ws;
  const done = close => {
    if(st.leaving !== ws) return;
    st.leaving = null; clear("leaveTimer");
    ws.onopen = ws.onerror = ws.onclose = null;
    if(close){ try{ ws.close(1000); }catch(e){ /* already closing */ } }
    gone();
    streamFollow();
  };
  ws.onopen = () => done(true);
  ws.onerror = ws.onclose = () => done(false);
  st.leaveTimer = setTimeout(() => done(true), CONNECT_MS);
}
/** Our own close (symbol change, page hidden, setting off): no failure, no reconnect timer. */
function shut(why){
  shutSocket(true);
  clear("retryTimer"); clear("gapTimer"); st.retryAt = null;
  st.status = "off"; st.why = why; st.liveSince = null; st.lastTick = null;
  changed();
}
/** The socket failed: closed, polling takes over (feed.js), a new one after the backoff. */
function fail(why){
  shutSocket();
  st.failures++; streamStats.failures++;
  st.status = "waiting"; st.why = why; st.liveSince = null; st.lastTick = null;
  const delay = reconnectDelay(st.failures);
  st.retryAt = Date.now() + delay;
  clear("retryTimer");
  st.retryTimer = setTimeout(() => { st.retryTimer = null; st.retryAt = null; streamFollow(); }, delay);
  changed();
}
function armStall(){
  clear("stallTimer");
  const ws = st.sock;
  st.stallTimer = setTimeout(() => { st.stallTimer = null; if(st.sock === ws && ws) fail(`no data for ${Math.round(STALL_MS / 1000)} s`); }, STALL_MS);
}

function onMessage(data){
  const m = parseMessage(data), now = Date.now();
  st.lastMsgAt = now;
  armStall();
  switch(m.kind){
    case "subscribed":
      if(m.products.includes(st.product)){ st.subscribed = true; clear("connectTimer"); }
      return;
    case "unlisted":
      // item 39 part 2: another cell's pair Coinbase does not list: never asked again in this page; the socket stays
      if(m.product !== st.product){
        if(st.extras.has(m.product)){ st.unlisted.add(m.product); streamStats.unlisted++; dropExtra(m.product); changed(); }
        return;
      }
      // Coinbase does not list it: no socket for it again in this page; the chart is polled as before
      st.unlisted.add(st.product); streamStats.unlisted++;
      shutSocket(); clear("retryTimer"); st.retryAt = null; st.failures = 0;
      st.status = "unlisted"; st.why = "unlisted"; st.unlistedShown = st.product;
      changed();
      return;
    case "error":
      fail(`Coinbase: ${m.reason || m.message || "error"}`);
      return;
    case "tick":
      if(m.product !== st.product){ extraTick(m, now); return; }   // item 39 part 2: another cell's pair
      if(outOfOrder(m.seq, st.lastSeq)){ streamStats.ordered++; return; }
      if(m.seq != null) st.lastSeq = m.seq;
      streamStats.ticks++;
      st.subscribed = true; clear("connectTimer");
      st.gate.add({ price: m.price, ts: m.ts, at: now });
      scheduleFlush(now);
      return;
    default: return;                                             // heartbeats keep the socket alive (armStall above)
  }
}
function scheduleFlush(now){
  if(st.flushTimer) return;
  const w = st.gate.wait(now);
  if(w <= 0) flush();
  else if(Number.isFinite(w)) st.flushTimer = setTimeout(() => { st.flushTimer = null; flush(); }, w);
}
/** Hand the buffered ticks to the loader (at most every TICK_MIN_MS). */
function flush(){
  const now = Date.now(), ticks = st.gate.take(now);
  if(!ticks.length || !st.sock) return;
  if(streamStats.lastFlushAt != null) streamStats.minGap = Math.min(streamStats.minGap, now - streamStats.lastFlushAt);
  streamStats.lastFlushAt = now; streamStats.flushes++;
  // the loader calls placed(tick) with the trade it put on the bars, before it repaints the header and the row: the
  // alerts evaluated by that repaint read this trade (streamTick) as the price the header shows
  let ok = false, became = false;
  const placed = t => {
    if(!t) return;
    st.lastTick = { price: t.price, ts: t.ts, at: t.at };
    if(st.status !== "live"){ st.status = "live"; st.why = ""; st.liveSince = now; became = true; }
  };
  try{ ok = !!sink && sink.apply(st.symbol, ticks, placed) === true; }catch(e){ ok = false; }
  if(became) changed();
  if(!ok){ streamStats.dropped++; return; }                      // a load in flight: its answer brings the bars
  streamStats.applied++;
  if(!became && st.failures && now - st.liveSince >= HEALTHY_MS) st.failures = 0;
}

/* ---- item 39 part 2: another cell's pair's ticks ---- */
function extraTick(m, now){
  const x = st.extras.get(m.product);
  if(!x) return;
  if(outOfOrder(m.seq, x.lastSeq)){ streamStats.ordered++; return; }
  if(m.seq != null) x.lastSeq = m.seq;
  streamStats.ticks++;
  x.gate.add({ price: m.price, ts: m.ts, at: now });
  if(x.timer != null) return;
  const w = x.gate.wait(now);
  if(w <= 0) flushExtra(m.product);
  else if(Number.isFinite(w)) x.timer = setTimeout(() => { x.timer = null; flushExtra(m.product); }, w);
}
function flushExtra(p){
  const x = st.extras.get(p), now = Date.now();
  if(!x || !st.sock) return;
  const ticks = x.gate.take(now);
  if(!ticks.length) return;
  streamStats.flushes++;
  let became = false;
  const placed = t => { if(!t) return; x.lastTick = { price: t.price, ts: t.ts, at: t.at }; if(x.liveSince == null){ x.liveSince = now; became = true; } };
  let ok = false;
  try{ ok = !!sink && sink.apply(x.symbol, ticks, placed) === true; }catch(e){ ok = false; }
  if(became) changed();
  if(ok) streamStats.applied++; else streamStats.dropped++;
}
const extraOf = sym => { const k = K(sym); for(const x of st.extras.values()) if(x.symbol === k) return x; return null; };

/** True while the stream delivers ticks for `sym` (feed.js: the chart's Yahoo poll slows to STREAM_POLL_MS). Item 39
    part 2: the primary pair's, or another cell's pair that has delivered on the socket. */
export const streamLive = sym => (st.status === "live" && !!st.sock && st.symbol === K(sym))
  || (!!st.sock && st.status !== "waiting" && extraOf(sym)?.liveSince != null);
/** The last tick handed to the chart for `sym` while the stream delivers ({price, ts: the trade's (s), at: when it
    came (ms)}), else null (alerts.js reads it as the chart symbol's newest price). */
export const streamTick = sym => {
  if(!streamLive(sym)) return null;
  const t = st.symbol === K(sym) ? st.lastTick : extraOf(sym)?.lastTick;
  return t ? { ...t } : null;
};
/** Where the stream is (the pill's tooltip, tests). */
export function streamInfo(now = Date.now()){
  return { status: st.status, why: st.why, product: st.product, symbol: st.symbol, open: !!st.sock, subscribed: st.subscribed,
           settling: !!st.settleTimer, leaving: !!st.leaving,
           failures: st.failures, retryIn: st.retryAt != null ? st.retryAt - now : null, lastTick: st.lastTick ? { ...st.lastTick } : null,
           lastMsgAt: st.lastMsgAt, liveSince: st.liveSince, unlisted: st.unlistedShown, unlistedAll: [...st.unlisted],
           // item 39 part 2: the other cells' pairs on this socket
           extras: [...st.extras].map(([product, x]) => ({ product, symbol: x.symbol, live: x.liveSince != null, lastTick: x.lastTick ? { ...x.lastTick } : null })) };
}
/** What the feed pill shows of the stream: {live: "LIVE · Coinbase stream" applies, line: the tooltip's line}. */
export function streamView(now = Date.now()){
  const info = streamInfo(now);
  return { live: streamLive(chartSymbol()), line: streamLine(info, now) };
}

/* ---------------- the setting ---------------- */
export function streamPrefsChanged(changedKeys){
  if(changedKeys && changedKeys.some(k => k === "cryptoStream" || k === "polling")) streamFollow();
}
let started = false;
export function initStream(){
  if(started) return;
  started = true;
  registerSetting({ section: "data", id: "cryptoStream", order: 35, label: "Real-time crypto (Coinbase)", kind: "toggle",
    hint: "Crypto pairs Coinbase lists (BTC-USD, ETH-USD, SOL-USD…) move with every trade from Coinbase's public feed (no key). The volume stays Yahoo Finance's. Off: polled from Yahoo Finance like everything else",
    get: () => prefs().cryptoStream !== false, set: v => setPref("cryptoStream", !!v), defaultValue: PREF_DEFAULTS.cryptoStream });
  if(typeof document !== "undefined" && typeof document.addEventListener === "function")
    document.addEventListener("visibilitychange", () => streamFollow());
  streamFollow();
}
/** Tests: forget everything (a fresh page: initStream may run again on it); the socket factory goes back to the page's. */
export function resetStreamForTests(){
  started = false;
  shutSocket();
  clearExtras();
  if(st.leaving){ const ws = st.leaving; st.leaving = null; ws.onopen = ws.onerror = ws.onclose = null; try{ ws.close(1000); }catch(e){ /* closing */ } }
  for(const k of ["retryTimer", "gapTimer", "settleTimer", "leaveTimer"]) clear(k);
  Object.assign(st, { product: null, symbol: null, status: "off", why: "", subscribed: false, failures: 0, retryAt: null, openedAt: null, settled: null,
                      liveSince: null, lastMsgAt: null, lastTick: null, lastSeq: null, lastOpenAt: -Infinity, unlistedShown: null, unsupported: false });
  st.unlisted.clear(); st.gate = createTickGate(TICK_MIN_MS);
  for(const k of Object.keys(streamStats)) streamStats[k] = k === "minGap" ? Infinity : k === "lastFlushAt" ? null : 0;
  makeSocket = defaultSocket;
}
