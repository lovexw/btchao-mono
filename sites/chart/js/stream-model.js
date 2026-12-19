/* ---------------- item 26: real-time crypto ticks from Coinbase's public feed (pure: no DOM, no socket) ----------------
   Checked against Coinbase's own documentation on 2026-11-26 (docs.cdp.coinbase.com/exchange/websocket-feed/
   overview, channels, authentication, rate-limits, errors; fetched with curl) and one live connection:
   - The feed is "Coinbase Market Data", wss://ws-feed.exchange.coinbase.com, "available without authentication".
     The `ticker` channel ("real-time price updates every time a match happens") and the `heartbeat` channel (one
     message per product every second) need no key; only full, user, level2, level3 and RFQ matches do.
   - A `subscribe` message must come within 5 seconds of the connection or Coinbase disconnects:
     {"type":"subscribe","product_ids":["BTC-USD"],"channels":["ticker","heartbeat"]}. It answers with a
     `subscriptions` message listing the channels; a product it does not list gets
     {"type":"error","message":"Failed to subscribe","reason":"UNI7083-USD is not a valid product"} (seen live, twice)
     and an empty `subscriptions`, the socket staying open.
   - A ticker message: {type:"ticker", sequence, product_id, price:"60603.53", open_24h, volume_24h, low_24h, high_24h,
     best_bid, best_ask, side, time:"2026-11-27T00:48:05.326096Z", trade_id, last_size}; prices are strings, `time` is
     the trade's (microseconds, UTC). BTC-USD sent 46 in 5.5 s. A heartbeat: {type:"heartbeat", last_trade_id,
     product_id, sequence, time}. Sequence numbers rise per product; a lower one "can be ignored".
   - Limits: 8 connection requests a second per IP (20 in bursts), 100 messages a second from the client.
   This app opens at most one socket, for the chart symbol only, subscribes once and sends nothing else.

   Rules this module holds (js/stream.js wires them, js/loader.js applies the ticks):
   - Only a crypto pair (Yahoo's meta says CRYPTOCURRENCY) of the BASE-QUOTE form with a quote currency Coinbase
     trades in is asked for; whether Coinbase lists it is its own answer (an "is not a valid product" error): such a
     pair is not asked again in this page.
   - Ticks are folded onto the bars on screen at most every TICK_MIN_MS (4 times a second): each tick is placed on
     the interval's grid as Yahoo's live row is (candles.js liveRowStart, item 38): the forming bar widens and takes
     the price as its close, a tick past the bar's end opens the next bar (open = high = low = close = its price).
   - Volume: Coinbase's is one exchange's, so it is never added. The volume shown is Yahoo Finance's: a bar the stream
     opened has none until Yahoo's next poll brings its row (its OHLC is Yahoo's then, with the stream's later trades
     folded on top: overlayBar).
   - The stream's newest tick stands over an older Yahoo answer (held: the price, its trade time and the forming bar's
     range), so a poll never moves the header and the last bar back in time.
   - Fix round 1: a bar the stream closed (a trade opened the next one) is not final: Yahoo publishes a coin's volume
     per completed minute, so its row of that bar is complete only in an answer taken after the bar's end, which
     comes when the stream has already opened the next bar. Such a bar stays `live` until that answer's row replaced
     it (settleClosed), as the first poll after a bar's end replaced it before the stream; item 27's record never
     takes it for final meanwhile. */
import { IV_SECONDS, offsetFnFor, localDateStr, bucketStart, dayToEpoch } from "./time.js";
import { liveRowStart } from "./candles.js";
import { partStarts } from "./extended.js";
import { fmtAge, clockAt } from "./staleness.js";
import { barSeconds } from "./history-model.js";

/** The public market-data feed (no key). The page's Content-Security-Policy (server/guards.py APP_CSP, connect-src)
    allows this one host besides the app's own. */
export const COINBASE_WS = "wss://ws-feed.exchange.coinbase.com";
export const STREAM_NAME = "Coinbase stream";
/** At most one repaint per this many ms (4 a second). */
export const TICK_MIN_MS = 250;
/** No message at all (a heartbeat comes every second) for this long: the socket is taken for dead. */
export const STALL_MS = 10000;
/** The connection and Coinbase's `subscriptions` answer must come within this. */
export const CONNECT_MS = 10000;
/** Reconnect delays after the 1st, 2nd, ... failure in a row (each ±10%); the last one repeats. */
export const RETRY_STEPS = Object.freeze([2000, 5000, 15000, 30000, 60000]);
/** A socket that has delivered for this long ends the run of failures (the next one waits RETRY_STEPS[0] again). */
export const HEALTHY_MS = 60000;
/** Two sockets are never opened closer together than this (a fast hide / show, symbol toggling). */
export const OPEN_GAP_MS = 1000;
/** Fix round 1: a pair that just came on the chart is asked for once it stayed there this long, so a quick pass
    through the watchlist past a crypto row opens no socket (closing one that is still connecting makes Chrome warn
    in the console and costs a TLS handshake with Coinbase for nothing). The same pair again (the page seen again,
    the setting on again, a reconnect) does not wait. */
export const SETTLE_MS = 400;
/** While the stream delivers, the chart's Yahoo poll comes at most this often: it brings Yahoo's volume and its own
    bars; the price comes from the stream. Any socket error puts item 49's cadence back at once. */
export const STREAM_POLL_MS = 30000;
/** The stream's last tick stands over an older Yahoo answer for at most this long after it was received. */
export const HOLD_MS = 60000;
/** Quote currencies of Coinbase's spot pairs (a pair outside them is not asked for). */
export const QUOTE_CURRENCIES = Object.freeze(["USD", "USDC", "USDT", "EUR", "GBP", "BTC", "ETH", "DAI"]);

const fin = Number.isFinite;
const K = s => String(s ?? "").trim().toUpperCase();
const PAIR = /^([A-Z0-9]{1,15})-([A-Z]{3,5})$/;
const DAILY = ["1d", "1wk", "1mo"];

/** The Coinbase product id for the chart symbol `symbol` whose meta on screen is `meta`, or null: a crypto pair
    (Yahoo's instrumentType CRYPTOCURRENCY, the meta of that symbol) such as BTC-USD, ETH-USD, SOL-USD. Yahoo's and
    Coinbase's ids are the same text for these. */
export function productFor(symbol, meta){
  const s = K(symbol);
  if(!meta || K(meta.instrumentType) !== "CRYPTOCURRENCY") return null;
  if(meta.symbol != null && K(meta.symbol) !== s) return null;
  const m = PAIR.exec(s);
  return m && QUOTE_CURRENCIES.includes(m[2]) ? s : null;
}

/** The one message this app sends. */
export const subscribeMessage = product => ({ type: "subscribe", product_ids: [product], channels: ["ticker", "heartbeat"] });
/** Item 39 part 2: the message that ends a product's subscription on the socket (a layout cell's pair gone). */
export const unsubscribeMessage = product => ({ type: "unsubscribe", product_ids: [product], channels: ["ticker", "heartbeat"] });

const ISO = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?Z$/;
/** "2026-11-27T00:48:05.326096Z" -> epoch seconds with the fraction (microseconds kept), or NaN. */
export function isoSeconds(s){
  const m = ISO.exec(String(s ?? ""));
  if(!m) return NaN;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) / 1000 + (m[7] ? Number(m[7]) : 0);
}

/** A message from the feed (its text) -> one of
    {kind: "tick", product, price, ts (s, the trade's), seq} | {kind: "heartbeat", product, ts} |
    {kind: "subscribed", products (the ticker channel's)} | {kind: "unlisted", product, reason} |
    {kind: "error", message, reason} | {kind: "other", type} | {kind: "bad"} (not JSON, or a ticker without a price). */
export function parseMessage(data){
  let m;
  try{ m = typeof data === "string" ? JSON.parse(data) : null; }catch(e){ return { kind: "bad" }; }
  if(!m || typeof m !== "object") return { kind: "bad" };
  switch(m.type){
    case "ticker": {
      const price = Number(m.price), ts = isoSeconds(m.time);
      if(!(price > 0) || !fin(price) || !fin(ts) || typeof m.product_id !== "string") return { kind: "bad" };
      return { kind: "tick", product: K(m.product_id), price, ts, seq: fin(m.sequence) ? m.sequence : null };
    }
    case "heartbeat": return { kind: "heartbeat", product: K(m.product_id), ts: isoSeconds(m.time) };
    case "subscriptions": {
      const ch = Array.isArray(m.channels) ? m.channels : [];
      const t = ch.find(c => c && c.name === "ticker");
      return { kind: "subscribed", products: t && Array.isArray(t.product_ids) ? t.product_ids.map(K) : [] };
    }
    case "error": {
      const reason = String(m.reason ?? ""), message = String(m.message ?? "");
      const bad = /^(\S+) is not a valid product/i.exec(reason);
      return bad ? { kind: "unlisted", product: K(bad[1]), reason } : { kind: "error", message, reason };
    }
    default: return { kind: "other", type: String(m.type ?? "") };
  }
}

/** Is tick `seq` older than the last one taken (`last`)? Coinbase's sequence rises per product; a lower or equal one
    is out of order (or repeated) and is dropped. A tick without a sequence is always taken. */
export const outOfOrder = (seq, last) => fin(seq) && fin(last) && seq <= last;

/** Which bar trade time `ts` (s) belongs to, given the last bar on screen `last` ({time, ts}): {time, ts, same}
    (same: it is `last` itself), or null for a trade before it. Intraday: the interval's grid counted from the bar
    before, anew where a part of the day begins (candles.js liveRowStart, the rule Yahoo's live row follows);
    D / W / M: the trade's exchange-local day (a coin's is UTC), its week (Monday) or month. */
export function tickSlot(last, ts, interval, meta, offAt = offsetFnFor(meta)){
  if(!last || !fin(ts)) return null;
  const sec = Math.floor(ts);
  if(DAILY.includes(interval)){
    if(typeof last.time !== "string") return null;
    const time = bucketStart(localDateStr(sec, offAt), interval);
    if(time < last.time) return null;
    if(time === last.time) return { time, ts: last.ts, same: true };
    const mid = dayToEpoch(time);
    return { time, ts: mid - offAt(mid), same: false };
  }
  const step = IV_SECONDS[interval];
  if(!(step > 0) || !fin(last.ts) || typeof last.time !== "number" || sec < last.ts) return null;
  if(sec === last.ts) return { time: last.time, ts: last.ts, same: true };
  const at = liveRowStart(last.ts, sec, step, partStarts(meta)) ?? sec;
  if(at <= last.ts) return { time: last.time, ts: last.ts, same: true };
  const time = at + offAt(at);
  return time > last.time ? { time, ts: at, same: false } : null;
}

/** The ticks `ticks` ([{price, ts}] in arrival order) as `live` bars for candles.js mergeLive, onto the bars whose
    last one is `last`: one bar per grid slot touched, in order. A bar of `last`'s slot carries the ticks' range and
    the last price (mergeLive widens the bar on screen with it and keeps its open and volume); a later slot's bar
    opens at its first tick's price with no volume. -> {bars, last: the last tick placed (null: none, all older)}. */
export function foldTicks(last, ticks, interval, meta){
  const off = offsetFnFor(meta), bars = [];
  let ref = last, placed = null;
  for(const t of ticks || []){
    if(!t || !fin(t.price) || !(t.price > 0)) continue;
    const slot = tickSlot(ref, t.ts, interval, meta, off);
    if(!slot) continue;
    placed = t;
    const cur = bars[bars.length - 1];
    if(cur && cur.time === slot.time){
      cur.high = Math.max(cur.high, t.price); cur.low = Math.min(cur.low, t.price); cur.close = t.price;
      continue;
    }
    const b = { time: slot.time, open: t.price, high: t.price, low: t.price, close: t.price, volume: 0, ts: slot.ts, live: true };
    bars.push(b);
    if(!slot.same) ref = b;                 // the next tick's grid counts from the bar just opened
  }
  return { bars, last: placed };
}

/** The stream's state for the forming bar after `bars` (foldTicks') were merged: `held` ({id, time, high, low}) is
    widened while it is the same view and bar, else started from the last of them; then the last tick (price, its
    trade time ts, when it was received at) is noted. `id` names the view (symbol, interval, hours). */
export function holdTicks(held, id, bars, tick){
  const b = bars[bars.length - 1];
  if(!b || !tick) return held || null;
  const same = held && held.id === id && held.time === b.time;
  return { id, time: b.time, high: same ? Math.max(held.high, b.high) : b.high, low: same ? Math.min(held.low, b.low) : b.low,
           price: tick.price, ts: tick.ts, at: tick.at };
}
/** The held tick (holdTicks) when it still stands over a Yahoo answer for view `id` whose meta's regularMarketTime is
    `yahooTs` (s): its trade is later than Yahoo's last price (by whole seconds: the same second is Yahoo's), and it
    was received less than HOLD_MS before `now` (ms). Else null: the answer's own price and bar stand. */
export function heldOver(held, id, yahooTs, now){
  if(!held || held.id !== id || !fin(held.ts) || !fin(held.at) || now - held.at > HOLD_MS) return null;
  return !fin(yahooTs) || Math.floor(held.ts) > yahooTs ? held : null;
}
/** After a Yahoo answer was merged into the bars (its bar replaces the stream's), the `live` bar that folds the held
    stream range and price back onto the forming bar `last` (its open and volume stay Yahoo's), or null when the held
    tick is of another bar. */
export function overlayBar(last, held){
  if(!last || !held || held.time !== last.time) return null;
  return { time: last.time, open: held.price, high: held.high, low: held.low, close: held.price, volume: 0, ts: last.ts, live: true };
}

const sameBar = (a, b) => a.open === b.open && a.high === b.high && a.low === b.low && a.close === b.close
  && (a.volume || 0) === (b.volume || 0) && a.ts === b.ts;
/** Fix round 2: when bar `b` (followed on screen by `next`) is over (s): where `next` begins, or `b`'s ts plus `len`
    (one bar, history-model.js barSeconds) when that is sooner. M: the next month's 1st (barSeconds counts a month as
    31 days, its longest); D and W: the same either way; intraday: a quiet spell leaves the next bar later than one
    bar on. A `next` that does not begin after `b` is not taken. */
export function barEnd(b, next, len){
  const end = b.ts + len, at = next ? next.ts : NaN;
  return fin(at) && at > b.ts && at < end ? at : end;
}
/** Fix round 1: Yahoo's own rows onto the bars before the last one that are not Yahoo's yet, in place in `cs` (the
    bars on screen). Those are the run of `live` bars just before the last one: bars the stream closed (loader.js
    applyTicks marks them), or a bar of Yahoo's live row alone that a later bar followed. Each is replaced by the
    answer's row of it (`fresh`, parsed; Yahoo's live row or a W/M bar of one day is not one) once the answer was
    taken at or after the bar's end (`yahooTs`, its meta's regularMarketTime: Yahoo's clock, never this PC's), and is
    left as it is, no longer `live`, when a whole bar after that the answer still has no row of it (Yahoo has none).
    The end (barEnd) is where the next bar on screen begins, or the bar's ts plus one bar (history-model.js
    barSeconds) when that is sooner: fix round 2, a month there is 31 days, so a 30-day month waited a day past its
    end and February three; the next month's bar begins on the 1st. An answer of a moment inside the bar changes
    nothing: the stream knows it better. The last bar is not touched (mergeLive's).
    -> {from: the index of the first bar whose prices or volume changed (-1: none; else the chart draws the bars
    again), settled: how many are final now}. */
export function settleClosed(cs, fresh, yahooTs, interval){
  const out = { from: -1, settled: 0 }, n = cs ? cs.length : 0, rows = fresh || [];
  if(n < 2 || !fin(yahooTs)) return out;
  const len = barSeconds(interval);
  let j = rows.length - 1;
  for(let i = n - 2; i >= 0 && cs[i] && cs[i].live; i--){
    const b = cs[i];
    if(!fin(b.ts)) continue;
    const end = barEnd(b, cs[i + 1], len);
    if(yahooTs < end) continue;                                  // not over when Yahoo answered
    while(j >= 0 && rows[j].time > b.time) j--;
    const y = j >= 0 && rows[j].time === b.time && !rows[j].live && !rows[j].partial ? rows[j] : null;
    if(y){
      if(!sameBar(b, y)) out.from = i;
      cs[i] = "prevClose" in b ? { ...y, prevClose: b.prevClose } : { ...y };
      out.settled++;
    } else if(yahooTs >= end + len){
      const { live, ...rest } = b;                               // eslint-disable-line no-unused-vars
      cs[i] = rest; out.settled++;
    }
  }
  return out;
}

/** A gate that lets the buffered ticks through at most every `minMs`: add(tick); wait(now) -> ms until they may be
    taken (0: now; Infinity: nothing buffered; never more than minMs, so a clock set back does not hold them);
    take(now) -> the ticks (the gate then waits minMs from now). */
export function createTickGate(minMs = TICK_MIN_MS){
  let buf = [], last = -Infinity;
  return {
    add(t){ buf.push(t); },
    size: () => buf.length,
    wait(now){ return buf.length ? Math.min(minMs, Math.max(0, last + minMs - now)) : Infinity; },
    take(now){ const out = buf; buf = []; last = now; return out; },
    clear(){ buf = []; },
    lastAt: () => last,
  };
}

/** How long (ms) to wait before reconnecting after `failures` failures in a row (RETRY_STEPS, ±10% by `rand`). */
export function reconnectDelay(failures, rand = Math.random){
  const n = Math.max(1, Math.floor(failures) || 1), base = RETRY_STEPS[Math.min(n, RETRY_STEPS.length) - 1];
  return Math.round(base * (0.9 + 0.2 * Math.min(1, Math.max(0, rand()))));
}

/** Should a socket be open now, and for which product? -> {product: id | null, why} where why is "" (open it) or
    "off" (the setting), "manual" (polling is manual: nothing updates by itself), "hidden" (the page is not seen),
    "loading" (the chart symbol's bars are not on screen yet), "not-crypto", "unlisted" (Coinbase said so). */
export function streamWant({ symbol, meta, hasBars, hidden, enabled, manual, unlisted } = {}){
  if(!enabled) return { product: null, why: "off" };
  if(manual) return { product: null, why: "manual" };
  if(!hasBars || !meta || K(meta.symbol) !== K(symbol)) return { product: null, why: "loading" };
  const p = productFor(symbol, meta);
  if(!p) return { product: null, why: "not-crypto" };
  if(unlisted && unlisted.has(p)) return { product: null, why: "unlisted", unlisted: p };
  if(hidden) return { product: null, why: "hidden" };
  return { product: p, why: "" };
}

/** The tooltip line of the feed pill about the stream (info: js/stream.js streamInfo), or "" when it has nothing to
    say (not a crypto chart, the setting off). Live: the pair, the last trade's time and age, and which volume is shown. */
export function streamLine(info, now){
  if(!info) return "";
  const p = info.product || info.symbol || "";
  switch(info.status){
    case "live": {
      const t = info.lastTick, at = t && fin(t.at) ? t.at : null;
      return `Coinbase stream: ${p} trades${at != null ? `, last ${clockAt(at, now)} (${fmtAge(now - at)} ago)` : ""}`
        + ` · prices of the forming bar from Coinbase, volume from Yahoo Finance (polled every ${fmtAge(STREAM_POLL_MS)})`;
    }
    case "connecting": return info.subscribed ? `Coinbase stream: ${p} subscribed, waiting for its first trade` : `Coinbase stream: connecting to ${p}…`;
    case "waiting": return `Coinbase stream: ${info.why || "lost"}; polling Yahoo Finance${fin(info.retryIn) ? `, reconnecting in ${fmtAge(Math.max(0, info.retryIn))}` : ""}`;
    case "unlisted": return `Coinbase stream: Coinbase does not list ${info.unlisted || p}; polled from Yahoo Finance`;
    case "off":
      return info.why === "hidden" ? "Coinbase stream: closed while the page is hidden"
        : info.why === "manual" ? "Coinbase stream: off while polling is manual" : "";
    default: return "";
  }
}
