/* ---------------- the News tab's model (item 21; pure, no DOM, no requests) ----------------
   Headlines come from the server's /api/news (item 8: Yahoo's v1 search with quotesCount=0, cached
   5 minutes). Checked live on 2026-11-22 through a scratch server: AAPL count=20 gave 19 items, each
   {uuid, title, publisher, link (https://finance.yahoo.com/...), providerPublishTime (epoch s),
   type "STORY", thumbnail {resolutions: [{url, width, height, tag}]}, relatedTickers [...]}. The
   thumbnail has two resolutions: the "original" on media.zenfs.com (3,840 px wide, a third-party
   host) and a "140x140" copy on Yahoo's own image resizer, https://s.yimg.com/lo/mysterio/... (a
   9 KB JPEG, served there with no redirect). ^GSPC, GC=F and EURUSD=X answer 20 headlines each.
   BTC-USD and ETH-USD answer NONE by symbol (asked twice, counts 20 and 10), while the coin's name
   ("Bitcoin") answers headlines tagged BTC-USD: a crypto pair is asked by its name and only the
   headlines whose related tickers include the pair are kept (newsQuery).
   Everything a headline carries is text from the network: it is cleaned here (cleanText) and the
   tab writes it with textContent; a link is kept only when it is http(s) (safeLink); a thumbnail
   only from https://s.yimg.com (thumbUrl), and only drawn while Settings > Data > News thumbnails
   is on (the app's CSP allows that one image host, server/guards.py APP_CSP).
   Final audit NEWS (the owner's request 2026-12-01: "ask for 50 headlines instead of 20"): there is
   no time cut-off; Yahoo answers the newest NEWS_COUNT headlines, so the span depends on how busy
   the name is. Measured 2026-12-01 about 21:30 New York: AAPL count=20 gave 18 headlines over 8.7
   hours, count=50 gave 48 over 17.3 hours (436 ms against Yahoo's 600 ms news budget); CAT count=50
   gave 50 over 198 hours. When an ask for 50 runs out of Yahoo's time (an empty answer), the server
   asks once more for 20 and serves that (server/api.py NEWS_FALLBACK_COUNT). */
import { SYMBOL_RE, isRatio, isFred, isQuoteless } from "./userdata.js";

/** Headlines asked per symbol (the server takes 1-50; one count everywhere, so the symbol view,
    the watchlist view and the chart's N markers share the server's cached copy of a symbol).
    Final audit NEWS: 50 (was 20). */
export const NEWS_COUNT = 50;
/** The tab refreshes what it shows after this long (plan: every 5 minutes while the tab is open);
    Settings > Data > Updates "Slow" stretches it to NEWS_SLOW_AGE, "Manual" stops it. */
export const NEWS_MAX_AGE = 5 * 60 * 1000;
export const NEWS_SLOW_AGE = 15 * 60 * 1000;
/** A failed request (5xx, 408, 429, no answer) is asked again after this long, never sooner. */
export const RETRY_MS = 60 * 1000;
/** The chart symbol must stay this long before its headlines are asked (a walk down the
    watchlist asks for the row it stops on). */
export const SETTLE_MS = 400;
/** Watchlist news: the first this many watchlist symbols (plan). */
export const WATCH_NEWS_MAX = 15;
/** ...asked this many at a time (one request channel each). */
export const NEWS_LANES = 3;
/** The merged watchlist list shows at most this many headlines (newest first); the symbol view shows
    all of its symbol's (NEWS_COUNT, fewer than this). Final audit NEWS: 150 (was 60). */
export const NEWS_SHOWN_MAX = 150;
/** Related-ticker chips per headline (the rest as "+N"). */
export const CHIPS_MAX = 5;
/** The one host thumbnails are loaded from (Yahoo's image resizer), and the size asked for. */
export const THUMB_HOST = "s.yimg.com";
export const THUMB_PX = 140;
/** The relative times are repainted this often while the tab is seen (no request). */
export const TICK_MS = 60 * 1000;
const TITLE_MAX = 300, PUB_MAX = 80;

const fin = v => typeof v === "number" && Number.isFinite(v);
const K = s => String(s ?? "").trim().toUpperCase();

/** A network string as one line of plain text: control characters and runs of whitespace become
    one space, trimmed, cut to `max` characters (an ellipsis when cut). Not a string: "". */
export function cleanText(s, max = TITLE_MAX){
  if(typeof s !== "string") return "";
  // eslint-disable-next-line no-control-regex
  const t = s.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1).trimEnd() + "…" : t;
}
/** `u` when it is an absolute http(s) URL (the link a headline opens), else null: a
    "javascript:", "data:" or relative link is never put in an href. */
export function safeLink(u){
  if(typeof u !== "string" || u.length > 2048) return null;
  let p;
  try{ p = new URL(u.trim()); }catch(e){ return null; }
  if((p.protocol !== "https:" && p.protocol !== "http:") || !p.hostname || p.username || p.password) return null;
  return p.href;
}
/** The thumbnail to draw for a headline: the https://s.yimg.com resolution nearest THUMB_PX
    (Yahoo's own 140 x 140 copy), never the original on its third-party host; else null. */
export function thumbUrl(thumbnail){
  const list = Array.isArray(thumbnail?.resolutions) ? thumbnail.resolutions : [];
  let best = null;
  for(const r of list){
    const u = safeLink(r?.url);
    if(!u) continue;
    const p = new URL(u);
    if(p.protocol !== "https:" || p.hostname !== THUMB_HOST) continue;
    const w = fin(r.width) ? r.width : THUMB_PX;
    if(!best || Math.abs(w - THUMB_PX) < Math.abs(best.w - THUMB_PX)) best = { u, w };
  }
  return best ? best.u : null;
}
/** Related tickers as chart symbols: upper case, the server's symbol rule, no repeats, without
    Yahoo's private-company pages ("OPAI.PVT": they have no chart). */
export function tickerList(arr){
  const out = [];
  for(const t of Array.isArray(arr) ? arr : []){
    if(typeof t !== "string") continue;
    const s = t.trim().toUpperCase();
    if(!SYMBOL_RE.test(s) || /\.PVT$/.test(s) || out.includes(s)) continue;
    out.push(s);
  }
  return out;
}

/* ---------------- what is asked ---------------- */
/** Coins whose name is not known from a quote or chart meta (no crumb, never loaded), by base. */
export const CRYPTO_NAMES = Object.freeze({ BTC: "Bitcoin", ETH: "Ethereum", SOL: "Solana", XRP: "XRP", DOGE: "Dogecoin",
  ADA: "Cardano", LTC: "Litecoin", AVAX: "Avalanche", DOT: "Polkadot", LINK: "Chainlink", BNB: "BNB", TRX: "TRON" });
const CRYPTO_RE = /^([A-Z0-9]{2,12})-(USD|USDT|USDC|EUR|GBP|JPY|CAD|AUD|BTC|ETH)$/;
/** The query word for a crypto pair: the first word of its name ("Bitcoin USD" -> "Bitcoin"),
    else the built-in name of its base, else null (asked by symbol). */
export function cryptoWord(sym, name){
  const m = CRYPTO_RE.exec(K(sym));
  const first = cleanText(name || "", 60).split(" ")[0];
  if(first && SYMBOL_RE.test(first) && !CRYPTO_RE.test(first.toUpperCase())) return first;
  return m ? CRYPTO_NAMES[m[1]] || null : null;
}
/** What to ask /api/news for a symbol: {q, filter}. A crypto pair (kind "crypto") is asked by its
    name and only headlines tagged with the pair are kept (`filter`; Yahoo answers none by the
    pair's symbol); anything else by its symbol. null for a ratio ("AAPL/SPY": no news of its own),
    a FRED series (item 25) or an empty symbol. */
export function newsQuery(sym, kind = null, name = null){
  const s = K(sym);
  if(!s || isQuoteless(s) || !SYMBOL_RE.test(s)) return null;
  if(kind === "crypto" || (kind == null && CRYPTO_RE.test(s))){
    const w = cryptoWord(s, name);
    if(w) return { q: w, filter: s };
  }
  return { q: s, filter: null };
}
/** The symbols the tab shows headlines for: the chart symbol ("symbol"; none for a ratio), or the
    first WATCH_NEWS_MAX watchlist symbols ("watchlist"; ratios left out, no repeats). */
export function newsSymbols(scope, chartSym, watch){
  if(scope === "watchlist"){
    const out = [];
    for(const s of Array.isArray(watch) ? watch : []){
      const k = K(s);
      if(!k || isQuoteless(k) || out.includes(k)) continue;
      out.push(k);
      if(out.length >= WATCH_NEWS_MAX) break;
    }
    return out;
  }
  const k = K(chartSym);
  return k && !isQuoteless(k) ? [k] : [];
}
/** How old the headlines on screen may get before the tab asks again, by Settings > Data >
    Updates (prefs.js POLL_MODES): null for "manual" (asked again only when you open the tab,
    switch, come back to the window or press Refresh now). */
export function newsPeriod(polling){
  if(polling === "manual") return null;
  return polling === "slow" ? NEWS_SLOW_AGE : NEWS_MAX_AGE;
}

/* ---------------- answers ---------------- */
/** The headlines of one /api/news answer (Yahoo's v1 search JSON), newest first: [{uuid, title,
    publisher, link, ts, tickers, thumb, from}]. `sym` is the symbol it was asked for (`from`:
    [sym]); `filter`, when set, keeps only headlines tagged with that symbol (a coin asked by its
    name). Items without a title, a valid link or a time are left out; repeats of a uuid too. */
export function parseNews(json, { sym = null, filter = null } = {}){
  const list = Array.isArray(json?.news) ? json.news : [];
  const out = [], seen = new Set(), from = sym ? [K(sym)] : [], want = filter ? K(filter) : null;
  for(const n of list){
    if(!n || typeof n !== "object") continue;
    const title = cleanText(n.title), link = safeLink(n.link), ts = n.providerPublishTime;
    if(!title || !link || !fin(ts) || ts <= 0) continue;
    const uuid = typeof n.uuid === "string" && n.uuid.trim() ? n.uuid.trim().slice(0, 80) : link;
    if(seen.has(uuid)) continue;
    const tickers = tickerList(n.relatedTickers);
    if(want && !tickers.includes(want)) continue;
    seen.add(uuid);
    out.push({ uuid, title, publisher: cleanText(n.publisher, PUB_MAX), link, ts: Math.floor(ts), tickers,
               thumb: thumbUrl(n.thumbnail), from: [...from] });
  }
  return sortNews(out);
}
/** Fix round 1: when an answer's copy was fetched from Yahoo (ms): `got` (when it was received)
    less the server cache's age (api.js `age`, X-CD-Age seconds: a cache hit up to 5 minutes old,
    a copy served stale of any age); `got` itself when no age came. */
export function copyTime(ans, got){
  const age = fin(ans?.age) && ans.age > 0 ? ans.age : 0;
  return got - age * 1000;
}
/** Fix round 1: fold one /api/news answer into a symbol's entry ({items, at, status}). `items` its
    parsed headlines, `at` when its copy was fetched (copyTime), `stale` the server sent its last
    good copy because Yahoo did not answer (X-CD-Cache: stale). Headlines held are replaced only by
    a copy with headlines that is not older; `at` stays the time of the headlines kept (the
    "Updated" words and the next refresh count from it). The status is the answer's own: "ok" or
    "nodata" by what it carried, and "failed" for a stale copy (asked again after RETRY_MS, with
    the tab's note, as any failure; the copy's headlines are still shown when nothing newer is).
    Fix round 2: an empty answer while no headlines are held is "recheck" the first time: Yahoo's
    search sometimes answers an empty list at once for a symbol that has headlines (SPY and AMZN
    in one watchlist fill: none in ~40 ms, 19 each a minute later), and its body cannot be told
    from a real none. A "recheck" is asked again after RETRY_MS (the server keeps an empty answer
    30 s only, server/api.py TTL_NEWS_EMPTY) and is "nodata" ("No news") only when the next answer
    is empty too. An empty refetch while headlines are held stays "nodata" (they stay shown).
    Final audit NEWS fix round 1: a newer answer with fewer headlines than are held (the server's fallback to 20)
    keeps the held ones older than it (keepOlder), so a refresh never shortens the list. */
export function takeNews(e, items, at, stale = false){
  const list = Array.isArray(items) ? items : [];
  const held = !!(e.items && e.items.length);
  if(list.length ? !held || !((e.at || 0) > at) : !e.items){ e.items = held ? keepOlder(e.items, list) : list; e.at = at; }
  e.status = stale ? "failed" : list.length ? "ok"
    : held || e.status === "recheck" || e.status === "nodata" ? "nodata" : "recheck";
  return e;
}
/** Final audit NEWS fix round 1: the headlines a newer answer `list` leaves when `held` has more. The server answers
    an ask for NEWS_COUNT that ran out of Yahoo's time with its ask for 20 (server/api.py NEWS_FALLBACK_COUNT: AAPL
    18 headlines over 8.7 hours instead of 48 over 17.3), and that answer used to replace the 48: the list fell to
    18 rows (the rows after them removed, with a link focused there and the scroll place), the chart's N markers lost
    the older 30, until the next good refresh. Now an answer with FEWER headlines than are held keeps the held ones
    OLDER than its own oldest (and not in it), newest first, up to the count held: the answer is the truth for the
    span it covers (from its oldest headline on: a held headline in that span and not in the answer is dropped), the
    held list for the span before it. Only when the two spans meet (the held newest is not older than the answer's
    oldest): a held list from before a gap is replaced as before, so no hole hides inside the list. An answer with
    as many headlines as are held, or more, replaces them as before (a full answer is never added to). */
export function keepOlder(held, list){
  if(!Array.isArray(held) || !held.length || !list.length || list.length >= held.length) return list;
  let oldest = Infinity, newestHeld = -Infinity;
  for(const x of list) if(x.ts < oldest) oldest = x.ts;
  for(const x of held) if(x && x.ts > newestHeld) newestHeld = x.ts;
  if(!(newestHeld >= oldest)) return list;
  const have = new Set(list.map(x => x.uuid));
  const older = held.filter(x => x && !have.has(x.uuid) && x.ts <= oldest);
  return older.length ? sortNews([...list, ...older]).slice(0, held.length) : list;
}
/** Newest first (ties: by uuid, so a merge always gives the same order). */
export const sortNews = items => items.sort((a, b) => b.ts - a.ts || (a.uuid < b.uuid ? -1 : a.uuid > b.uuid ? 1 : 0));
/** Merge several symbols' headlines: one entry per uuid (the first copy, `from` listing every
    symbol it came with), newest first, at most `max`. */
export function mergeNews(lists, max = NEWS_SHOWN_MAX){
  const by = new Map();
  for(const list of lists || []) for(const x of list || []){
    if(!x || !x.uuid) continue;
    const had = by.get(x.uuid);
    if(!had){ by.set(x.uuid, { ...x, from: [...(x.from || [])] }); continue; }
    for(const f of x.from || []) if(!had.from.includes(f)) had.from.push(f);
  }
  return sortNews([...by.values()]).slice(0, max);
}

/* ---------------- words ---------------- */
const fmts = new Map();
function partsIn(zone, ms){
  const key = zone || "";
  let f = fmts.get(key);
  if(!f){
    const opt = { timeZone: zone || undefined, hourCycle: "h23", weekday: "short", day: "numeric", month: "short", year: "numeric",
                  hour: "2-digit", minute: "2-digit", timeZoneName: "short" };
    try{ f = new Intl.DateTimeFormat("en-US", opt); }catch(e){ f = new Intl.DateTimeFormat("en-US", { ...opt, timeZone: "UTC" }); }
    fmts.set(key, f);
  }
  const p = {};
  for(const x of f.formatToParts(new Date(ms))) p[x.type] = x.value;
  return p;
}
/** How long ago a headline came out (`ts` epoch s, `nowMs`): "just now", "5m ago", "3h ago",
    "2d ago", then the date ("Nov 3", "Nov 3, 2025" in another year) in `zone`. */
export function relTime(ts, nowMs, zone = "UTC"){
  if(!fin(ts)) return "";
  const s = Math.floor((nowMs - ts * 1000) / 1000);
  if(s < 60) return "just now";
  if(s < 3600) return `${Math.floor(s / 60)}m ago`;
  if(s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if(s < 7 * 86400) return `${Math.floor(s / 86400)}d ago`;
  const p = partsIn(zone, ts * 1000), n = partsIn(zone, nowMs);
  return `${p.month} ${p.day}` + (p.year !== n.year ? `, ${p.year}` : "");
}
/** The full time of a headline in `zone`: "Sat 21 Nov 2026 19:30 EST". */
export function absTime(ts, zone = "UTC"){
  if(!fin(ts)) return "";
  const p = partsIn(zone, ts * 1000);
  return `${p.weekday} ${p.day} ${p.month} ${p.year} ${p.hour === "24" ? "00" : p.hour}:${p.minute} ${p.timeZoneName || ""}`.trim();
}
/** ISO 8601 for <time datetime>. */
export const isoTime = ts => fin(ts) ? new Date(ts * 1000).toISOString().replace(/\.\d{3}Z$/, "Z") : "";
/** "Updated 3m ago" / "Updated just now" for the moment the list was last fetched (ms). */
export function updatedText(at, nowMs){
  if(!fin(at) || at <= 0) return "";
  const r = relTime(Math.floor(at / 1000), nowMs);
  return r === "just now" ? "Updated just now" : `Updated ${r}`;
}

/** A headline's chips: [{sym, current}] (at most CHIPS_MAX) and `more` (the rest). In the symbol
    view the chart symbol itself is left out (every headline is about it); in the watchlist view
    the watchlist's own symbols come first and the chart symbol's chip is marked current. */
export function chipsFor(item, { scope = "symbol", chartSym = "", watch = [] } = {}){
  const cs = K(chartSym), inList = new Set((watch || []).map(K));
  let syms = (item?.tickers || []).slice();
  if(scope !== "watchlist") syms = syms.filter(s => s !== cs);
  else syms = [...syms.filter(s => inList.has(s)), ...syms.filter(s => !inList.has(s))];
  const shown = syms.slice(0, CHIPS_MAX).map(sym => ({ sym, current: sym === cs }));
  return { chips: shown, more: Math.max(0, syms.length - shown.length) };
}

/* ---------------- the chart's N markers (events.js kind "news") ---------------- */
/** The chart symbol's headlines as marker items: [{kind: "news", ts, title, publisher, uuid}]
    (events.js placeOnBars puts each on the bar holding its time; chart.js adds `local`). */
export function newsMarkItems(items){
  return (items || []).filter(x => x && fin(x.ts)).map(x => ({ kind: "news", ts: x.ts, title: x.title, publisher: x.publisher, uuid: x.uuid }));
}

/* ---------------- the tab ---------------- */
/** The status of one symbol's entry ({items, at, status, inflight} | undefined): "ok" (headlines
    held, whatever a refetch answered), "pending", "failed", "nodata", "recheck" (fix round 2: one
    empty answer, asked again after RETRY_MS before it counts as no news; takeNews). */
export function entryStatus(e){
  if(!e) return "pending";
  if(e.items && e.items.length) return "ok";
  if(e.inflight) return "pending";
  return e.status || "pending";
}
const FAIL_NOTE = "Headlines unavailable right now; tries again in a minute.";
const RECHECK_LINE = "No headlines yet; tries again in a minute.";
/** What the tab paints. src = {scope, sym (chart symbol), name, syms (newsSymbols), entries
    (Map SYM -> entry), watch, zone, now, thumbs, settling, waiting}. ->
    {title, sub, status: "ok" | "pending" | "failed" | "empty" | "waiting", notes, loading,
     empty: {id, vars, action} | null, items: [{uuid, title, link, publisher, when, whenTip,
     datetime, chips, more, thumb}], count, at}. */
export function newsModel(src){
  const { scope = "symbol", sym = "", name = "", syms = [], entries = new Map(), watch = [], zone = "UTC",
          now = Date.now(), thumbs = false, settling = false, waiting = false } = src || {};
  const S = K(sym);
  const watchView = scope === "watchlist";
  const title = watchView ? `Watchlist · ${syms.length} symbol${syms.length === 1 ? "" : "s"}` : (name ? `${S} · ${name}` : S);
  const out = { title, sub: "", status: "pending", notes: [], loading: "", empty: null, items: [], count: 0, at: 0 };
  if(!watchView && isFred(S)){                               // item 25
    out.status = "empty"; out.empty = { id: "newsFred", vars: { sym: S }, action: "watchlist" };
    return out;
  }
  if(!watchView && isRatio(S)){
    out.status = "empty"; out.empty = { id: "newsRatio", vars: { sym: S }, action: "watchlist" };
    return out;
  }
  if(watchView && !syms.length){
    out.status = "empty"; out.empty = { id: "newsWatchEmpty", vars: { sym: S }, action: S && !isQuoteless(S) ? "symbol" : null };
    return out;
  }
  if(!watchView && !S){ out.status = "empty"; out.empty = { id: "news", vars: { sym: "this symbol" } }; return out; }
  const list = syms.map(s => entries.get(s));
  const st = list.map(entryStatus);
  const held = list.filter(e => e && e.items && e.items.length);
  const items = watchView ? mergeNews(held.map(e => e.items)) : (held[0]?.items || []).slice(0, NEWS_SHOWN_MAX);
  // fix round 2: a "recheck" symbol has answered (the watchlist's progress counts it) but is not
  // "no news" yet: with no headlines on screen the tab says it asks again, not "No news"
  const recheck = st.filter(x => x === "recheck").length;
  const done = st.filter(x => x === "ok" || x === "nodata").length + recheck, failed = st.filter(x => x === "failed").length;
  const pending = st.length - done - failed;
  // fix round 1: the notes count the symbols whose LAST answer failed (a stale copy included),
  // headlines held or not; entryStatus says "ok" for held headlines, so it never counted those
  const lastFailed = list.filter(e => e && e.status === "failed").length;
  out.at = held.length ? Math.max(...held.map(e => e.at || 0)) : 0;
  if(items.length){
    out.status = "ok";
    out.sub = [updatedText(out.at, now), "Yahoo Finance"].filter(Boolean).join(" · ");
    if(watchView && pending && !settling) out.loading = `Loading ${done + failed} of ${syms.length} symbols…`;
    if(watchView && lastFailed) out.notes.push(`Headlines for ${lastFailed} of ${syms.length} symbols could not be read; tries again in a minute.`);
    else if(!watchView && lastFailed) out.notes.push("Could not refresh the headlines; tries again in a minute.");
  } else if(waiting){
    out.status = "waiting"; out.notes.push("Waiting for the chart to load.");
  } else if(pending || settling){
    out.status = "pending"; out.loading = watchView && done + failed ? `Loading ${done + failed} of ${syms.length} symbols…` : "Loading headlines…";
  } else if(failed){
    out.status = "failed"; out.notes.push(FAIL_NOTE);
  } else if(recheck){
    out.status = "pending"; out.loading = RECHECK_LINE;
  } else {
    out.status = "empty";
    out.empty = watchView ? { id: "newsWatch", vars: { n: syms.length } } : { id: "news", vars: { sym: S }, action: "watchlist" };
  }
  const opt = { scope, chartSym: S, watch };
  out.items = items.map(x => {
    const c = chipsFor(x, opt);
    return { uuid: x.uuid, title: x.title, link: x.link, publisher: x.publisher || "Yahoo Finance",
             when: relTime(x.ts, now, zone), whenTip: absTime(x.ts, zone), datetime: isoTime(x.ts),
             chips: c.chips, more: c.more, thumb: thumbs ? x.thumb : null };
  });
  out.count = out.items.length;
  return out;
}
