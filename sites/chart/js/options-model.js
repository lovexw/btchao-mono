/* ---------------- item 24: the options snapshot (pure, no DOM) ----------------
   From one /api/options answer (Yahoo's v7 options: the underlying's quote, every expiration date and the
   chain of one of them) to what the Details tab's Options section and the chart's implied-move band show.
   Checked live 2026-11-24/25 (AAPL, SPY, overnight): `expirationDates` are midnight UTC of the expiry's
   date; once the market is closed most contracts come with bid 0, ask 0, open interest 0 and a placeholder
   impliedVolatility (0.00001, 0.0156, 0.0625, 0.125, 0.25 ...: Yahoo works it out from the quote), while
   lastPrice, volume and lastTradeDate are the last session's. ^GSPC and BTC-USD answer 200 without dates.
   The conventions:
   - Price ("spot"): the answer's own regularMarketPrice. Options trade in the regular session only, so it
     is never a pre-market or after-hours price. Its time gives the latest session's exchange-local day.
   - A two-sided quote: bid and ask both above zero and not crossed. Anything else is no quote: a zero is a
     dash, and so are both sides of a crossed quote.
   - A last price counts only when the contract traded on the latest session's day; an older one is stale
     and a dash, and so is its volume (Yahoo keeps the volume of the contract's own last day).
   - A contract's price: the middle of its two-sided quote, else its last price, else unknown.
   - At the money: the listed strike nearest the price (a tie: the lower one) whose call and put both have
     a price, among the ATM_TRIES nearest strikes that list both; none of them priced: unknown.
   - Implied move = the at-the-money straddle (call + put) in dollars, and divided by the price in percent;
     the range is the price ± the straddle.
   - ATM implied volatility: the mean of Yahoo's for the call and the put, from two-sided quotes only, and
     only of IV_MIN (1 %) at least: less is a placeholder, unknown like none. With neither (a closed market)
     it is worked out of the straddle itself (Black-Scholes without rates or dividends, calendar time from
     the price's time to 16:00 on the expiry day) and says so.
   - Put/call ratios: puts over calls, over the whole chain of the expiration; volume is the latest
     session's. Open interest counts as reported only when at least OI_SHARE of the contracts that traded
     in the latest session have any: overnight Yahoo sends zeros with a few exceptions, which would give a
     ratio and a max pain of nonsense. While none has traded in it (just after the open the price is today's
     and every last trade still yesterday's): OI_SHARE of the contracts listed near the price (the chain
     table's). Not reported: a dash.
   - Max pain: the listed strike where the options open now would be worth least in total at expiry (a tie:
     the one nearest the price, then the lower).
   - "The nearest four expirations": today's stays until EXPIRY_GRACE after 16:00 (ETF options trade to
     16:15). Holidays and early closes are not known. */
import { fmtPrice, fmtPct, fmtDay, fmtDayKey, DASH } from "./format.js";
import { barsAhead } from "./events.js";
import { hasExtendedPeriods } from "./extended.js";
import { IV_SECONDS } from "./time.js";

/** The kinds it is asked for (keystats-model.js instrumentKind). Crypto, indices, futures, FX, funds: never. */
export const OPTION_KINDS = ["equity", "etf"];
/** How many expirations are offered, and strikes either side of the price in the chain table. */
export const EXPIRIES = 4, SIDE_STRIKES = 10;
/** A symbol is asked once it has stayed this long; a failure again after RETRY_MS; a snapshot older than
    FRESH_MS is asked again when its section comes into view (never by a timer), and a symbol that has no
    options then too, NONE_MS after that answer. A snapshot taken while the market traded says its time on the
    chart's band from AGED_MS on. */
export const SETTLE_MS = 400, RETRY_MS = 60000, FRESH_MS = 5 * 60000, NONE_MS = 3600000, AGED_MS = 15 * 60000;
export const ATM_TRIES = 3, OI_SHARE = 0.25, IV_MIN = 0.01;
const DAY = 86400, CLOSE_S = 16 * 3600, EXPIRY_GRACE = 15 * 60;

const fin = v => typeof v === "number" && Number.isFinite(v);
const pos = v => fin(v) && v > 0 ? v : null;
const count = v => fin(v) && v >= 0 ? Math.round(v) : null;

/* ---------------- reading the answer ---------------- */
/** The exchange-local day number of instant `ts` (s). */
const dayNo = (ts, off) => Math.floor((ts + off) / DAY);
/** "2026-11-27" of an expiration (midnight UTC, s). */
export const expiryDay = e => new Date(e * 1000).toISOString().slice(0, 10);
/** When trading in an expiration ends (s): 16:00 exchange time on its day. */
export const expiryClose = (e, off) => e + CLOSE_S - off;
export const expired = (e, off, nowMs) => nowMs / 1000 >= expiryClose(e, off) + EXPIRY_GRACE;

function contract(c, sessionDay, off){
  if(!c || typeof c !== "object") return null;
  let bid = pos(c.bid), ask = pos(c.ask);
  if(bid != null && ask != null && bid > ask) bid = ask = null;                // crossed: no quote
  const two = bid != null && ask != null;
  const traded = fin(c.lastTradeDate) && sessionDay != null && dayNo(c.lastTradeDate, off) >= sessionDay;
  const last = traded ? pos(c.lastPrice) : null;
  return { bid, ask, last, iv: two && pos(c.impliedVolatility) >= IV_MIN ? c.impliedVolatility : null, oi: count(c.openInterest),
           vol: traded ? count(c.volume) : null,
           price: two ? (bid + ask) / 2 : last, src: two ? "mid" : last != null ? "last" : null };
}
/** One /api/options answer: {symbol, spot, spotAt (s), off (the exchange's UTC offset, s), closed, sessionDay
    ("2026-11-24"), expiries: [s], expiry (of this chain, s | null), rows: [{strike, call, put}] by strike},
    or null when it is not one (no result, no list of expirations: checked live, Yahoo answers an unknown
    symbol so). `expiries` empty: the symbol has no options (BRK-A, VOD.L). */
export function parseChain(data){
  const r = data?.optionChain?.result?.[0];
  if(!r || typeof r !== "object" || !Array.isArray(r.expirationDates)) return null;
  const q = r.quote && typeof r.quote === "object" ? r.quote : {};
  const off = fin(q.gmtOffSetMilliseconds) ? q.gmtOffSetMilliseconds / 1000 : -5 * 3600;
  const spot = pos(q.regularMarketPrice), spotAt = pos(q.regularMarketTime);
  const day = spotAt != null ? dayNo(spotAt, off) : null;
  const expiries = [...new Set(r.expirationDates.filter(e => pos(e) != null))].sort((a, b) => a - b);
  const o = Array.isArray(r.options) ? r.options[0] : null;
  const byStrike = new Map();
  for(const side of ["calls", "puts"]) for(const c of Array.isArray(o?.[side]) ? o[side] : []){
    const k = pos(c?.strike);
    // a mini or adjusted contract at a strike is not the ordinary one
    if(k == null || (c.contractSize != null && c.contractSize !== "REGULAR")) continue;
    const row = byStrike.get(k) || { strike: k, call: null, put: null }, f = side === "calls" ? "call" : "put";
    if(!row[f]) row[f] = contract(c, day, off);
    byStrike.set(k, row);
  }
  const state = typeof q.marketState === "string" ? q.marketState.toUpperCase() : null;
  return { symbol: String(r.underlyingSymbol || q.symbol || "").toUpperCase(), spot, spotAt, off,
           closed: state ? state !== "REGULAR" : null, sessionDay: day == null ? null : new Date(day * DAY * 1000).toISOString().slice(0, 10),
           expiries, expiry: pos(o?.expirationDate), rows: [...byStrike.values()].sort((a, b) => a.strike - b.strike) };
}
/** The nearest expirations that have not expired. */
export const nearest = (expiries, off, nowMs, n = EXPIRIES) => (expiries || []).filter(e => !expired(e, off, nowMs)).slice(0, n);

/* ---------------- the figures ---------------- */
/** The at-the-money row, or null. */
export function atmRow(rows, spot){
  if(pos(spot) == null) return null;
  const both = (rows || []).filter(r => r.call && r.put)
    .sort((a, b) => Math.abs(a.strike - spot) - Math.abs(b.strike - spot) || a.strike - b.strike).slice(0, ATM_TRIES);
  return both.find(r => r.call.price != null && r.put.price != null) || null;
}
/** Puts over calls: {oi, vol} (null: unknown), and oiKnown: whether open interest is reported. */
export function putCall(rows, spot = null){
  let co = 0, po = 0, cv = 0, pv = 0;
  const all = [], traded = [];
  for(const r of rows || []) for(const [c, put] of [[r.call, false], [r.put, true]]){
    if(!c) continue;
    const oi = c.oi || 0, vol = c.vol || 0;
    if(put){ po += oi; pv += vol; } else { co += oi; cv += vol; }
    all.push(c);
    if(vol > 0) traded.push(c);
  }
  const judged = traded.length ? traded : pos(spot) != null ? aroundSpot(rows || [], spot).flatMap(r => [r.call, r.put]).filter(Boolean) : all;
  const oiKnown = co + po > 0 && judged.filter(c => c.oi > 0).length >= judged.length * OI_SHARE;
  return { oi: oiKnown && co > 0 ? po / co : null, vol: cv > 0 ? pv / cv : null, oiKnown, callOi: co, putOi: po, callVol: cv, putVol: pv };
}
/** The strike where the open contracts would be worth least at expiry, or null without open interest. */
export function maxPain(rows, spot = null){
  const held = (rows || []).filter(r => (r.call?.oi || 0) + (r.put?.oi || 0) > 0);
  if(!held.length) return null;
  let best = null;
  for(const { strike: k } of rows){
    let pain = 0;
    for(const r of held) pain += (r.call?.oi || 0) * Math.max(0, k - r.strike) + (r.put?.oi || 0) * Math.max(0, r.strike - k);
    const d = spot == null ? 0 : Math.abs(k - spot);
    if(!best || pain < best.pain || (pain === best.pain && d < best.d)) best = { k, pain, d };
  }
  return best.k;
}
/* the standard normal distribution (Abramowitz and Stegun 26.2.17, error under 1e-7) */
function ncdf(x){
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const p = Math.exp(-x * x / 2) / Math.sqrt(2 * Math.PI) * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x >= 0 ? 1 - p : p;
}
/** A straddle's Black-Scholes price without rates or dividends; `v` = volatility × √years. */
export function straddleValue(spot, strike, v){
  const d1 = Math.log(spot / strike) / v + v / 2, call = spot * ncdf(d1) - strike * ncdf(d1 - v);
  return 2 * call - spot + strike;                         // put = call - spot + strike
}
/** The yearly volatility a straddle's price implies, or null (worth no more than its intrinsic value, no
    time left). */
export function straddleVol(spot, strike, straddle, years){
  if(!(spot > 0 && strike > 0 && years > 0) || !fin(straddle)) return null;
  let lo = 1e-4, hi = 4;
  if(straddle <= Math.abs(spot - strike) + 1e-9 || straddle >= straddleValue(spot, strike, hi) || straddle <= straddleValue(spot, strike, lo)) return null;
  for(let i = 0; i < 60; i++){ const m = (lo + hi) / 2; if(straddleValue(spot, strike, m) < straddle) lo = m; else hi = m; }
  return (lo + hi) / 2 / Math.sqrt(years);
}
/** Everything the section says about one chain (parseChain): {atm: {strike, call, put, last}, straddle, move:
    {abs, pct, lo, hi}, iv, ivEst, pc, pain}; what is not known is null. */
export function chainFigures(chain){
  const { rows, spot, spotAt, off, expiry } = chain, row = atmRow(rows, spot), pc = putCall(rows, spot);
  const atm = row ? { strike: row.strike, call: row.call.price, put: row.put.price, last: row.call.src === "last" || row.put.src === "last" } : null;
  const straddle = atm ? atm.call + atm.put : null;
  const move = straddle != null ? { abs: straddle, pct: straddle / spot, lo: Math.max(0, spot - straddle), hi: spot + straddle } : null;
  const ivs = row ? [row.call.iv, row.put.iv].filter(v => v != null) : [];
  let iv = ivs.length ? ivs.reduce((a, b) => a + b, 0) / ivs.length : null, ivEst = false;
  if(iv == null && atm && expiry != null && spotAt != null){
    const left = expiryClose(expiry, off) - spotAt;
    if(left >= 3600) iv = straddleVol(spot, atm.strike, straddle, left / (365 * DAY));
    ivEst = iv != null;
  }
  return { atm, straddle, move, iv, ivEst, pc, pain: pc.oiKnown ? maxPain(rows, spot) : null };
}
/** The rows of the chain table: SIDE_STRIKES strikes below the price and as many at or above it. */
export function aroundSpot(rows, spot, n = SIDE_STRIKES){
  if(pos(spot) == null) return [];
  const below = rows.filter(r => r.strike < spot), above = rows.filter(r => r.strike >= spot);
  return [...below.slice(-n), ...above.slice(0, n)];
}

/* ---------------- words ---------------- */
/** A strike with no more decimals than it has: 355, 352.5, 17.25. */
export const strikeText = k => fmtPrice(k, Math.round(k * 100) % 100 === 0 ? 0 : Math.round(k * 100) % 10 === 0 ? 1 : 2);
/** A count for a narrow column: 950, 4.6K, 46K, 1.2M; a dash when not known. */
export function countText(n){
  if(!fin(n)) return DASH;
  if(n < 1000) return String(n);
  const [x, u] = n < 999500 ? [n / 1000, "K"] : [n / 1e6, "M"];
  return (x < 9.95 ? x.toFixed(1) : String(Math.round(x))) + u;
}
const px = v => v == null ? DASH : fmtPrice(v, 2);
const ivText = v => v == null ? DASH : fmtPct(v, { digits: v < 0.995 ? 1 : 0 });
const ratioText = v => v == null ? DASH : v.toFixed(2);
/** Calendar days from now to an expiration, by the exchange's date. */
export const daysTo = (e, off, nowMs) => Math.round(e / DAY) - dayNo(nowMs / 1000, off);
export const inDays = n => n <= 0 ? "today" : n === 1 ? "tomorrow" : `in ${n} days`;
/** "Nov 27", with the year when it is another one ("Jan 15, 2027"). */
export function expiryText(e, off, nowMs){
  const other = expiryDay(e).slice(0, 4) !== new Date(nowMs + off * 1000).toISOString().slice(0, 4);
  return fmtDay(e, { year: other });
}
/** The move in words: "±4.59 (±1.30%)". */
export const moveText = m => m ? `±${px(m.abs)} (±${fmtPct(m.pct)})` : DASH;
/** Has a session opened since a snapshot was fetched (`at`)? `open`: the regular session's start on the chart's
    meta (ms), or null. */
export const openedSince = (at, open, now) => fin(at) && fin(open) && at < open && now >= open;
/** The section for a chain (null: `expiry` is chosen but its chain is not here yet) and its figures:
    {exps: [{id, label, tip, on}], when, rows: [{id, label, value, tip}], closed}. `prec`: the stock's; `opened`:
    openedSince; `session`: the market's state now ("pre" | "regular" | "post" | "closed"; null: the chain's). */
export function optionsModel({ expiries, off, expiry, chain = null, figures: f = null, now, prec = 2, opened = false, session = null }){
  const P = v => fmtPrice(v, prec);
  const exps = expiries.map(e => {
    return { id: e, label: fmtDay(e), tip: `Options expiring ${fmtDayKey(expiryDay(e), { year: true })} (${inDays(daysTo(e, off, now))})`, on: e === expiry };
  });
  const when = expiry == null ? "" : `Expiring ${fmtDayKey(expiryDay(expiry), { year: expiryText(expiry, off, now).includes(",") })} (${inDays(daysTo(expiry, off, now))})`;
  const a = f?.atm || null, at = a ? `the ${strikeText(a.strike)} strike, the nearest to the price ${P(chain.spot)}` : "";
  const noPrice = "The options nearest the price have no quote and did not trade in the last session";
  const noOi = "Yahoo reports no open interest right now, or next to none (it is missing outside market hours)";
  const c = f?.pc || null, wait = f ? null : "Not loaded yet";
  const rows = [
    { id: "straddle", label: a ? `Straddle at ${strikeText(a.strike)}` : "ATM straddle", value: px(f?.straddle ?? null),
      tip: wait || (a ? `Call ${px(a.call)} + put ${px(a.put)} at ${at}. ${a.last ? "Last trades, where there is no bid and ask" : "The middle of bid and ask"}` : noPrice) },
    { id: "move", label: "Implied move", value: moveText(f?.move), tip: wait || (a ? `What the at-the-money straddle costs, and as a share of the price ${P(chain.spot)}` : noPrice) },
    { id: "range", label: "Implied range", value: f?.move ? `${P(f.move.lo)} – ${P(f.move.hi)}` : DASH, tip: wait || (a ? `The price ${P(chain.spot)} less and plus the implied move` : noPrice) },
    { id: "iv", label: "ATM implied vol.", value: f?.iv != null ? ivText(f.iv) + (f.ivEst ? " est." : "") : DASH,
      tip: wait || (f.iv == null ? "Not known: no live quote at the money" : f.ivEst ? "Yearly, worked out from the straddle (Black-Scholes, no rates or dividends): Yahoo has none of its own now"
        : "Yearly implied volatility at the money: the mean of the call's and the put's (Yahoo)") },
    { id: "pcoi", label: "Put/call open interest", value: ratioText(c?.oi ?? null),
      tip: wait || (!c.oiKnown ? noOi : c.oi == null ? "No open calls in this expiration" : `${countText(c.putOi)} puts ÷ ${countText(c.callOi)} calls open in this expiration`) },
    { id: "pcvol", label: "Put/call volume", value: ratioText(c?.vol ?? null),
      tip: wait || (c.vol == null ? "No calls traded in the last session" : `${countText(c.putVol)} puts ÷ ${countText(c.callVol)} calls traded in the latest session`) },
    { id: "pain", label: "Max pain", value: f?.pain != null ? strikeText(f.pain) : DASH,
      tip: wait || (f.pain == null ? noOi : "The strike where the options open now would be worth least in total at expiry") },
  ];
  // the prices' session in words, unless it is the one trading now
  const shut = chain && (chain.closed || ["pre", "post", "closed"].includes(session)), day = chain?.sessionDay ? ` (${fmtDayKey(chain.sessionDay)})` : "";
  return { exps, when, rows, closed: !chain ? "" : opened ? `The prices are from before this session opened${day}: Refresh asks for new ones.`
    : shut ? `Market closed: the prices are from the last session${day}.` : "" };
}
/** The chain table of one side ("call" | "put"): {rows: [{strike, atm, cells: [bid, ask, last, IV, OI, volume]}],
    spotAfter: how many rows are below the price}. */
export function chainTable(chain, f, side){
  const list = aroundSpot(chain.rows, chain.spot), known = !!f?.pc?.oiKnown;
  return { spotAfter: list.filter(r => r.strike < chain.spot).length,
           rows: list.map(r => { const c = r[side];
             return { strike: strikeText(r.strike), atm: !!f?.atm && r.strike === f.atm.strike,
                      cells: [px(c?.bid ?? null), px(c?.ask ?? null), px(c?.last ?? null), ivText(c?.iv ?? null),
                              known && c ? countText(c.oi) : DASH, c && c.vol ? countText(c.vol) : DASH] }; }) };
}
/** Where the data is from: "Yahoo option chain, fetched Nov 24 22:16 PST. Quotes may be delayed. Information only." */
export const sourceText = when => `Yahoo option chain${when ? `, fetched ${when}` : ""}. Quotes may be delayed. Information only.`;

/* ---------------- asking ---------------- */
/** May a symbol of this kind be asked at all? */
export const optionsWanted = ({ kind, ratio = false } = {}) => !ratio && OPTION_KINDS.includes(kind);
/** The expiration shown for an entry {expiries, off, chosen}: the one chosen while it is among the nearest,
    else the nearest (null: none). */
export function shownExpiry(e, nowMs){
  const list = nearest(e?.expiries, e?.off ?? 0, nowMs);
  return list.includes(e?.chosen) ? e.chosen : list[0] ?? null;
}
/** What to ask for now for the entry {expiries, off, chosen, chains: Map(expiry -> {at}), tried, inflight,
    failed: expiry | "first" | "crumb" | null}: {date: s | null (the first, dateless request)}, or null (nothing). `visit`: the
    section has just come into view (its tab, the page, or the symbol under it changed): a snapshot older than
    FRESH_MS, and a "no options" older than NONE_MS, is asked again then, and only then. */
export function optionsDue(e, now, { visit = false } = {}){
  if(e?.inflight) return null;
  const wait = e && e.failed != null && now - (e.tried ?? -Infinity) < RETRY_MS;
  if(!e || !e.expiries) return wait ? null : { date: null };
  if(!e.expiries.length) return visit && now - (e.tried ?? -Infinity) >= NONE_MS ? { date: null } : null;   // answered: no options
  const want = shownExpiry(e, now), have = want == null ? null : e.chains.get(want);
  if(want == null) return visit && !wait ? { date: null } : null;       // every date known has expired
  if(wait && e.failed === want) return null;
  if(!have) return { date: want };
  return visit && now - have.at >= FRESH_MS ? { date: want } : null;
}

/* ---------------- the chart's band ---------------- */
/** What the chart draws for a chain: {spot, lo, hi, day, text} (chart.js setMove) or {why} (in words, for the
    switch's note). `open`: the regular session's start (ms) of the chart's day: a snapshot fetched before it
    is of an earlier session once it has passed, and is not drawn. `stamp`: when it was fetched, in words: part
    of the label once a snapshot taken while the market traded is AGED_MS old (the band keeps its prices while
    the bars move on; one taken after the close is the newest there is until the next open). */
export function moveBand({ chain, figures, at, now, open = null, stamp = "" }){
  const m = figures?.move;
  if(!m || chain?.expiry == null) return { why: "Not drawn: no implied move for this expiration." };
  if(expired(chain.expiry, chain.off, now)) return { why: "Not drawn: these options have expired." };
  if(openedSince(at, open, now)) return { why: "Not drawn: these prices are from before the session opened. Refresh them." };
  const aged = !!stamp && !chain.closed && now - at >= AGED_MS;
  return { spot: chain.spot, lo: m.lo, hi: m.hi, day: expiryDay(chain.expiry),
           text: `Implied ±${fmtPct(m.pct)} by ${expiryText(chain.expiry, chain.off, now)}${aged ? `, as of ${stamp}` : ""}` };
}
/** The parts of a trading day on the bars of chart meta `meta` (its currentTradingPeriod; the pre-market and
    after hours only where the bars have them: an includePrePost answer), in s after the exchange's midnight:
    {day: the day number it is of, own: [{kind: "pre" | "reg" | "post", from, to}] of that day, whole: those of
    an ordinary day (a close before 16:00 is an early one, that day's only)}, or null when the meta has none.
    Final audit A7 fix round 1: `interval`, the chart's: Yahoo's extended-hours bars of 5 minutes and longer end at
    00:00 UTC (19:00 New York in winter, where the meta says 20:00; 20:00 in summer), its 1m and 2m bars at the meta's
    end (drawing-model.js sessionHours, final audit A1 / A3), so the after-hours part ends there (was: 48 5m bars a
    winter evening where Yahoo sends 36, a later expiry's band 12 bars too far right for each evening it crossed).
    Without an interval: the meta's end. */
export function daySession(meta, interval = null){
  const c = meta?.currentTradingPeriod, r = c?.regular, ok = p => fin(p?.start) && fin(p?.end) && p.end > p.start;
  if(!ok(r)) return null;
  const off = fin(r.gmtoffset) ? r.gmtoffset : fin(meta.gmtoffset) ? meta.gmtoffset : 0, day = dayNo(r.start, off), ext = hasExtendedPeriods(meta);
  const at = t => t + off - day * DAY, open = at(r.start), close = at(r.end);
  const pre = ext && ok(c.pre) ? at(c.pre.start) : open, post = ext && ok(c.post) ? Math.max(0, c.post.end - r.end) : 0;
  // the next 00:00 UTC after the regular session's start, in the exchange's seconds of its day (none for 1m / 2m)
  const step = IV_SECONDS[interval] || 0, cap = step < 300 ? Infinity : at(Math.floor(r.start / DAY) * DAY + DAY);
  const parts = end => [["pre", pre, open], ["reg", open, end], ["post", end, Math.min(end + post, Math.max(end, cap))]]
    .filter(([, a, b]) => b > a).map(([kind, from, to]) => ({ kind, from, to }));
  return { day, own: parts(close), whole: parts(Math.max(close, CLOSE_S)) };
}
/** How many bars after the last one the close of `day` ("2026-11-27") would be. D, W, M: events.js barsAhead.
    Intraday: the bars still to come on the last bar's day, whole days between (weekends left out; holidays are
    not known), and the last day's up to its regular close. `session` (daySession) gives a day its length: a
    chart of one day so far (1D) cannot. How thickly a symbol trades comes from the bars: the fullest day loaded
    (with today's alone, each of its extended sessions that is over); `now` (exchange-local s): what it has
    passed is over, however early the last bar is. Without a session: the fullest day loaded counts. */
export function barsToExpiry(bars, interval, day, session = null, now = null){
  const n = bars?.length || 0;
  if(!n || typeof day !== "string") return null;
  const last = bars[n - 1];
  if(typeof last.time === "string") return barsAhead(last.time, day, interval);
  const dayOf = b => Math.floor(b.time / DAY), d0 = dayOf(last), d1 = Math.floor(Date.parse(day + "T00:00:00Z") / 1000 / DAY);
  const days = new Map(), kinds = ["pre", "reg", "post"], step = IV_SECONDS[interval] || 60;
  for(let i = n - 1; i >= 0 && d0 - dayOf(bars[i]) <= 10; i--){
    const d = dayOf(bars[i]), c = days.get(d) || { pre: 0, reg: 0, post: 0 };
    c[bars[i].ext || "reg"]++;
    days.set(d, c);
  }
  const today = days.get(d0), t = last.time - d0 * DAY, clock = now == null ? t : Math.max(t, now - d0 * DAY);
  const part = (list, k) => list.find(p => p.kind === k) || null, size = p => p ? Math.ceil((p.to - p.from) / step) : 0;
  const whole = {}, left = {};                       // per part: the bars of a whole day, those still to come on the last bar's
  for(const k of kinds){
    const fullest = Math.max(...[...days.values()].map(c => c[k]));
    if(!session){ whole[k] = fullest; left[k] = fullest - today[k]; continue; }
    const std = size(part(session.whole, k)), p = part(session.day === d0 ? session.own : session.whole, k), over = !p || clock >= p.to;
    whole[k] = days.size > 1 ? Math.min(fullest, std) : k !== "reg" && over ? Math.min(today[k], std) : std;
    const rest = over ? 0 : t < p.from ? size(p) : Math.ceil((p.to - t) / step) - 1;
    left[k] = std > 0 ? Math.round(rest * whole[k] / std) : 0;
  }
  const close = left.pre + left.reg;
  if(d1 <= d0) return d1 < d0 ? 0 : close;
  let between = 0;
  for(let d = d0 + 1; d < d1; d++){ const w = (d + 4) % 7; if(w !== 0 && w !== 6) between++; }    // 1970-01-01 was a Thursday
  return close + left.post + between * (whole.pre + whole.reg + whole.post) + whole.pre + whole.reg;
}
