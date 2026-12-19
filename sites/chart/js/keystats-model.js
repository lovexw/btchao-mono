/* ---------------- key-stats strip and Details tab: the model (item 12), pure: no DOM ----------------
   What the strip under the top bar and the Details tab show, from three sources:
     meta     the chart meta of the symbol on screen (live: every tick merges the market fields), for
              the day range, the 52-week range, the volume and the last price; works without a crumb;
     quote    the v7 quote (/api/quote, crumb): open, averages, market cap, P/E, EPS, dividend,
              earnings date, analyst rating, the pre/post-market fields, fund and crypto fields;
     summary  the v10 quoteSummary (/api/summary, crumb; values flattened by the server): beta,
              ex-dividend date, price targets, margins, balance sheet, ownership, profile.
   Each source has a status: "ok", "pending" (asked, or about to be), "failed" (crumbless, Yahoo
   refused, offline) or, for the summary, "none" (not wanted for this kind). Chips that need a
   source that failed are left out, so without a crumb the strip shows what the chart meta has
   (day range, 52-week range, volume) and the Details tab says "Fundamentals unavailable right now".
   Which chips apply is decided by the instrument kind (STRIP_CHIPS): an index shows only its
   ranges and volume, crypto its supply and no valuation, an ETF its yield and costs but no EPS or
   earnings, futures their open interest and expiry, FX only its open and ranges.
   Tested in tests/keystats.test.js. */
import { DASH, fmtBig, fmtPct, fmtRatio, fmtNum, fmtInt, fmtPrice, pricePrec, fmtDay, fredChange } from "./format.js";
import { dayWords, lastObs, prevObs, fredPage } from "./fred-model.js";         // item 25
import { kindOf } from "./market.js";
import { tzOffsetAt } from "./time.js";

/** The quoteSummary modules asked for (every one must be in server/api.py SUMMARY_MODULES; the
    server refuses others with a 400: tests/server_test.py checks this list). Item 16: `earnings`
    (earningsChart.quarterly: the last four reports with their report dates) and `earningsHistory`
    (the same quarters' EPS by fiscal period end) for the earnings markers on the chart, in the same
    one request per symbol (js/chart-events.js reads them through keystats.js heldSummary). Item 15:
    `recommendationTrend` (the last four months' analyst counts) and `upgradeDowngradeHistory` (the
    server keeps its newest 20 entries) for the Financials tab, which reads the same answer. */
export const SUMMARY_MODULES = ["summaryDetail", "defaultKeyStatistics", "financialData", "calendarEvents", "assetProfile", "fundProfile",
                                "earnings", "earningsHistory", "recommendationTrend", "upgradeDowngradeHistory"];

/* ---- how old a quote may be before the strip asks again (ms), by the session the poller sees ----
   The strip refreshes with the chart's own polls (loader.js refreshLive calls keyStatsTick), never
   on a timer of its own: closed markets are not polled at all, so a closed symbol's quote is asked
   again only when it is shown and older than `closed`. Pre/post market: the extended-hours line
   moves, so once a minute; the regular session moves only market cap and P/E, which follow the
   live price anyway (scaled), and the open after the bell (a session change asks at once). */
export const QUOTE_MAX_AGE = { regular: 5 * 60000, unknown: 5 * 60000, pre: 60000, post: 60000, closed: 30 * 60000 };
/** Never ask for the same symbol's quote (or after a failure) more often than this. */
export const QUOTE_MIN_GAP = 60000;
/** The summary (fundamentals) changes at most daily; the server caches it for 1 h. Counted from
    when the answer arrived here, not from when the server fetched it (fix round 1: a copy the
    server had held for over 30 min was due again at once, so it was asked every minute until the
    server's hour ran out). */
export const SUMMARY_MAX_AGE = 30 * 60000;
/** How long the extended-hours line keeps a real pre/post-market move over Yahoo's placeholder
    copy (the regular close with a change of exactly 0; keepExtended), by Yahoo's own times. */
export const EXT_HOLD_MAX = 10 * 60;
/** A failed summary (or quote) is asked again after this long, when it is wanted again. */
export const RETRY_MS = 60000;
/** A new symbol's quote and summary are asked once it has stayed on screen this long (a fast walk
    down the watchlist asks only for the row it stops on). */
export const SETTLE_MS = 400;
/** Relative volume colours: amber above WARN, red above DANGER (plan item 12). */
export const RVOL = { warn: 1.5, danger: 3 };
/** Fix round 2: the Div chip prints the ex-dividend date (without its year) only for a stock that
    pays a forward dividend, and only when the date is not older than this (about 13 months, in
    seconds). Yahoo keeps a non-payer's last ex-date for decades: AMD, 0.00% and Apr 27, 1995. The
    chip's tooltip and the Details tab keep the full dated figure. */
export const EX_DIV_RECENT = 400 * 86400;

const fin = v => typeof v === "number" && Number.isFinite(v);
const first = (...vs) => { for(const v of vs) if(fin(v)) return v; return null; };
const str = v => typeof v === "string" && v.trim() ? v.trim() : null;
const pct100 = v => fin(v) ? v / 100 : null;          // Yahoo's "in percent" fields -> a fraction
const pos = v => fin(v) && v > 0 ? v : null;           // Yahoo's 0 for "none" (a coin's maxSupply) -> missing
const DAY = 86400;

/** Instrument kind for the strip and the Details tab:
    equity | etf | fund | index | crypto | future | fx | fred (item 25) | other. */
const TYPE_KIND = { EQUITY: "equity", ETF: "etf", MUTUALFUND: "fund", MONEYMARKET: "fund", INDEX: "index",
                    CRYPTOCURRENCY: "crypto", FUTURE: "future", CURRENCY: "fx", FRED: "fred" };
export function instrumentKind(meta, quote, sym){
  const t = String(quote?.quoteType || meta?.instrumentType || "").toUpperCase();
  if(TYPE_KIND[t]) return TYPE_KIND[t];
  if(t) return "other";
  const k = kindOf(null, sym);
  return k === "future" || k === "fx" || k === "crypto" || k === "fred" ? k : "other";
}
/** Is the summary worth a request for this kind? The strip needs it for equities and funds (beta,
    ex-dividend date, price target, expense ratio); the Details tab also for crypto (its profile).
    Indices, futures and FX get everything from the quote. */
export function summaryWanted(kind, detailsShown){
  return kind === "equity" || kind === "etf" || kind === "fund" || (kind === "crypto" && !!detailsShown);
}

/** Yahoo's marketState as the poller's session word (market.js classifySession states). */
export function sessionOfMarketState(ms){
  switch(String(ms || "").toUpperCase()){
    case "PRE": return "pre";
    case "REGULAR": return "regular";
    case "POST": return "post";
    case "POSTPOST": case "PREPRE": case "已收盘": return "closed";
    default: return null;
  }
}
/** Should the strip ask for a fresh quote now? `entry` = {at (fetched, ms), q} or null,
    `tried` = when it was last asked (ms; null: never), `state` = the poller's session state now.
    Asked when there is none, when it is older than QUOTE_MAX_AGE for the session, or when the
    session has moved on since it was fetched (pre -> regular: the open; regular -> post: the
    after-hours line); never twice within QUOTE_MIN_GAP. */
export function quoteDue(entry, tried, state, now){
  if(fin(tried) && now - tried < QUOTE_MIN_GAP) return false;
  if(!entry) return true;
  const age = now - (fin(entry.at) ? entry.at : -Infinity);
  const st = state || "unknown";
  if(age >= (QUOTE_MAX_AGE[st] ?? QUOTE_MAX_AGE.unknown)) return true;
  const was = sessionOfMarketState(entry.q?.marketState);
  return age >= QUOTE_MIN_GAP && !!was && st !== "unknown" && was !== st;
}
/** Should the summary be asked now? `entry` = {at (when the answer arrived here, ms), ok} or
    null (summaryEntry); `tried` as above. */
export function summaryDue(entry, tried, now){
  if(fin(tried) && now - tried < (entry && entry.ok ? QUOTE_MIN_GAP : RETRY_MS)) return false;
  if(!entry) return true;
  return now - entry.at >= (entry.ok ? SUMMARY_MAX_AGE : RETRY_MS);
}
/** What keystats.js keeps of a /api/summary answer `a` ({data, cache, age}) that arrived at `now`:
    {data: modules | null, at: now, fetched: when the server fetched it (market.js answerAt; null
    for a stale copy), ok}. `at` is the arrival, which summaryDue counts from. */
export function summaryEntry(a, now, fetched = null){
  const mods = a && a.data && typeof a.data.modules === "object" && a.data.modules ? a.data.modules : null;
  const ok = !!mods && Object.keys(mods).length > 0;
  return { data: ok ? mods : null, at: now, fetched, ok };
}

/** "pre" | "post" | null: which extended session's fields the line shows for this marketState. */
function extSession(q){
  const ms = String(q?.marketState || "").toUpperCase();
  return ms === "PRE" ? "pre" : ms === "POST" || ms === "POSTPOST" || ms === "PREPRE" ? "post" : null;
}
/** The extended-hours line (quote.js setExtendedLine) from a v7 quote: pre-market while
    marketState is PRE, after hours while it is POST or POSTPOST (and PREPRE, the night before the
    next pre-market, which still shows the last after-hours trade, as Yahoo's page does); only
    when that price is later than the regular session's. null otherwise (the line is hidden). */
export function extInfo(q){
  if(!q) return null;
  const s = extSession(q);
  if(!s) return null;
  const pre = s === "pre";
  const p = pre ? "preMarket" : "postMarket";
  const price = q[p + "Price"], time = q[p + "Time"];
  if(!fin(price)) return null;
  if(fin(time) && fin(q.regularMarketTime) && time < q.regularMarketTime) return null;
  return { session: pre ? "pre" : "post", price, change: fin(q[p + "Change"]) ? q[p + "Change"] : null,
           changePct: fin(q[p + "ChangePercent"]) ? q[p + "ChangePercent"] : null, time: fin(time) ? time : null,
           hint: Number.isInteger(q.priceHint) ? q.priceHint : null };
}
/** The quote to hold for a symbol when `next` arrives and `prev` is held (fix round 1). For the
    first minutes after the close Yahoo's v7 quote alternates with a copy whose post-market fields
    are a placeholder: the regular close as the price and a change of exactly 0 (AAPL 2026-11-20
    16:07 ET: 342.56 / 0, then 343.44 / +0.88 five seconds later), so the line flipped to
    "+0.00 (+0.00%)". Such a copy keeps the held quote's pre/post fields when they are a real move
    of this session (their time later than this session's regular price); a flat price is
    taken once it is more than EXT_HOLD_MAX after the held move (by Yahoo's times: a real trade at
    the close price). Everything else in `next` is used as it is. */
export function keepExtended(prev, next){
  const s = extSession(next);
  if(!prev || !s) return next;
  const p = s === "pre" ? "preMarket" : "postMarket";
  const P = p + "Price", C = p + "Change", T = p + "Time";
  if(!(next[C] === 0 && fin(next[P]) && next[P] === next.regularMarketPrice)) return next;
  if(!fin(prev[P]) || !fin(prev[C]) || prev[C] === 0) return next;
  if(fin(next.regularMarketTime) && (!fin(prev[T]) || prev[T] < next.regularMarketTime)) return next;  // another session's move
  if(fin(next[T]) && fin(prev[T]) && next[T] - prev[T] > EXT_HOLD_MAX) return next;
  return { ...next, [P]: prev[P], [C]: prev[C], [p + "ChangePercent"]: prev[p + "ChangePercent"], [T]: prev[T] };
}

/** The local calendar day number of `ts` (epoch s) in zone `tz`. */
function localDay(ts, tz){ const o = tz ? tzOffsetAt(ts, tz) : 0; return Math.floor((ts + (o ?? 0)) / DAY); }
/** "Buy" from "strong_buy"-style keys: words capitalised. */
const words = s => s.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase());
/** A web address safe to put in a link: http(s) only, else null. */
export function safeUrl(u){
  const s = str(u);
  if(!s || !/^https?:\/\/[^\s"'<>]+$/i.test(s)) return null;
  try{ const x = new URL(s); return x.protocol === "http:" || x.protocol === "https:" ? x.href : null; }catch(e){ return null; }
}
/** The address without its scheme and "www." for display ("apple.com"). */
export function urlLabel(u){ return String(u).replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/$/, ""); }

/** Every figure the strip and the Details tab show, from src = {sym, meta, quote, summary, now (ms)}.
    meta, quote and summary may each be null. Prices are in the instrument's precision (`prec`). */
export function keyFigures(src){
  const m = src.meta || {}, q = src.quote || {}, S = src.summary || {};
  const sd = S.summaryDetail || {}, ks = S.defaultKeyStatistics || {}, fd = S.financialData || {},
        ce = S.calendarEvents || {}, ap = S.assetProfile || {}, fp = S.fundProfile || {};
  const kind = instrumentKind(src.meta, src.quote, src.sym);
  const price = first(m.regularMarketPrice, q.regularMarketPrice, fd.currentPrice);
  const hint = m.fred ? m.priceHint : [m.priceHint, q.priceHint, sd.priceHint].find(Number.isInteger);
  const prec = pricePrec(price, hint);
  // market cap and P/E follow the live price (the quote's are as of its own price)
  const qp = q.regularMarketPrice;
  const live = v => !fin(v) ? null : fin(price) && fin(qp) && qp > 0 ? v * price / qp : v;
  const zone = str(q.exchangeTimezoneName) || str(m.exchangeTimezoneName) || "America/New_York";
  const nowS = Math.floor((fin(src.now) ? src.now : Date.now()) / 1000);
  const vol = first(m.regularMarketVolume, q.regularMarketVolume, sd.regularMarketVolume, sd.volume);
  const avgVol = first(q.averageDailyVolume3Month, sd.averageVolume);
  // the next earnings date: the first of Yahoo's from today on (exchange calendar), the quote's before
  // the summary's (item 33 fix round 1). Was the earliest of both: the quote is polled, a summary is
  // asked once per chart view and kept at any age, so a report that moved to a later day stayed on its
  // old one wherever both are read (the calendar, the watchlist table) until the chart was opened again
  const today = localDay(nowS, zone);
  const ahead = list => list.filter(t => fin(t) && localDay(t, zone) >= today).sort((a, b) => a - b)[0] ?? null;
  const qTs = ahead([q.earningsTimestampStart, q.earningsTimestamp]);
  const eTs = qTs ?? ahead(Array.isArray(ce.earnings?.earningsDate) ? ce.earnings.earningsDate : []);
  // item 33: Yahoo's `earningsTimestamp` is the latest report's once it has moved Start..End on to the
  // next one (AAPL 2026-11-23: 2026-11-02, and Start 2027-01-28 with the estimate flag): on the
  // report's own day that date is the one shown, and the next one's window and flag are not its
  const ofReport = eTs != null && eTs === q.earningsTimestamp && fin(q.earningsTimestampStart) && localDay(q.earningsTimestampStart, zone) > localDay(eTs, zone);
  const eEnd = !ofReport && fin(q.earningsTimestampEnd) && eTs != null && localDay(q.earningsTimestampEnd, zone) > localDay(eTs, zone) ? q.earningsTimestampEnd : null;
  // the estimate flag is the date's own source's (the summary's date beside a quote of the last report)
  const flags = [q.isEarningsDateEstimate, ce.earnings?.isEarningsDateEstimate];
  const eEst = ofReport ? false : (qTs != null ? flags : flags.reverse()).find(v => typeof v === "boolean") ?? null;
  // analysts: Yahoo's "2.2 - Buy" (quote), else the summary's mean and key
  let score = null, word = null;
  const ar = str(q.averageAnalystRating);
  if(ar){ const mm = /^\s*(\d+(?:\.\d+)?)\s*-\s*(.+)$/.exec(ar); if(mm){ score = Number(mm[1]); word = mm[2].trim(); } else word = ar; }
  if(!word && str(fd.recommendationKey) && fd.recommendationKey !== "none") word = words(fd.recommendationKey);
  if(score == null && fin(fd.recommendationMean)) score = fd.recommendationMean;
  const tMean = first(fd.targetMeanPrice);
  const exDiv = first(ce.exDividendDate, sd.exDividendDate);
  const divRate = first(q.dividendRate, sd.dividendRate), divYield = first(pct100(q.dividendYield), sd.dividendYield);
  return {
    kind, prec, price, zone,
    name: str(q.longName) || str(m.longName) || str(q.shortName) || str(m.shortName) || str(ap.name),
    exchange: str(q.fullExchangeName) || str(m.fullExchangeName), currency: str(q.currency) || str(m.currency),
    open: first(q.regularMarketOpen, sd.regularMarketOpen, sd.open),
    prevClose: first(q.regularMarketPreviousClose, m.previousClose, sd.regularMarketPreviousClose, sd.previousClose),
    dayLo: first(m.regularMarketDayLow, q.regularMarketDayLow, sd.dayLow), dayHi: first(m.regularMarketDayHigh, q.regularMarketDayHigh, sd.dayHigh),
    w52Lo: first(m.fiftyTwoWeekLow, q.fiftyTwoWeekLow, sd.fiftyTwoWeekLow), w52Hi: first(m.fiftyTwoWeekHigh, q.fiftyTwoWeekHigh, sd.fiftyTwoWeekHigh),
    w52Chg: first(pct100(q.fiftyTwoWeekChangePercent), ks["52WeekChange"]),
    vol, avgVol, avgVol10: first(q.averageDailyVolume10Day, sd.averageDailyVolume10Day),
    relVol: fin(vol) && fin(avgVol) && avgVol > 0 && vol > 0 ? vol / avgVol : null,
    avg50: first(q.fiftyDayAverage, sd.fiftyDayAverage), avg200: first(q.twoHundredDayAverage, sd.twoHundredDayAverage),
    mcap: first(live(q.marketCap), sd.marketCap), ev: first(ks.enterpriseValue),
    pe: first(live(q.trailingPE), sd.trailingPE), fpe: first(live(q.forwardPE), ks.forwardPE, sd.forwardPE),
    peg: first(ks.pegRatio), ps: first(sd.priceToSalesTrailing12Months, ks.priceToSalesTrailing12Months),
    pb: first(q.priceToBook, ks.priceToBook), evEbitda: first(ks.enterpriseToEbitda),
    eps: first(q.epsTrailingTwelveMonths, ks.trailingEps), epsFwd: first(q.epsForward, ks.forwardEps),
    grossMargin: first(fd.grossMargins), opMargin: first(fd.operatingMargins), profitMargin: first(fd.profitMargins, ks.profitMargins),
    roe: first(fd.returnOnEquity), roa: first(fd.returnOnAssets),
    revGrowth: first(fd.revenueGrowth), earnGrowth: first(fd.earningsGrowth, ks.earningsQuarterlyGrowth),
    cash: first(fd.totalCash), debt: first(fd.totalDebt), debtEquity: pct100(fd.debtToEquity), currentRatio: first(fd.currentRatio),
    divRate, divYield,
    exDiv, divPay: first(ce.dividendDate, q.dividendDate), payout: first(sd.payoutRatio), yield5y: pct100(sd.fiveYearAvgDividendYield),
    exDivPast: fin(exDiv) ? exDiv < nowS - DAY : null,
    // fix round 2: a forward dividend (rate or yield above 0), and an ex-date recent enough to print without its year
    divPays: (fin(divYield) && divYield > 0) || (fin(divRate) && divRate > 0),
    exDivRecent: fin(exDiv) ? exDiv >= nowS - EX_DIV_RECENT : null,
    instPct: first(ks.heldPercentInstitutions), insiderPct: first(ks.heldPercentInsiders),
    shortFloat: first(ks.shortPercentOfFloat), shortRatio: first(ks.shortRatio),
    beta: first(sd.beta, ks.beta, ks.beta3Year),
    earn: eTs == null ? null : { ts: eTs, end: eEnd, est: eEst, days: localDay(eTs, zone) - today },
    rating: word || score != null ? { word, score, n: first(fd.numberOfAnalystOpinions) } : null,
    target: tMean == null ? null : { mean: tMean, lo: first(fd.targetLowPrice), hi: first(fd.targetHighPrice),
                                     upside: fin(price) && price > 0 ? tMean / price - 1 : null },
    netAssets: first(q.netAssets, sd.totalAssets, ks.totalAssets), nav: first(sd.navPrice),
    expense: first(pct100(q.netExpenseRatio), fp.feesExpensesInvestment?.annualReportExpenseRatio, ks.annualReportExpenseRatio),
    fundYield: first(pct100(q.dividendYield), sd.yield, ks.yield, q.trailingAnnualDividendYield),
    category: str(fp.categoryName) || str(ks.category), family: str(fp.family) || str(ks.fundFamily),
    // Yahoo's page shows the summary's ytdReturn as "YTD Daily Total Return" (SPY 7.92% when the
    // quote's own ytdReturn read 11.69, 2026-11-20)
    inception: first(ks.fundInceptionDate), ytd: first(ks.ytdReturn, pct100(q.ytdReturn)),
    ath: first(sd.allTimeHigh), atl: first(sd.allTimeLow),
    ret3y: first(ks.threeYearAverageReturn), ret5y: first(ks.fiveYearAverageReturn),
    // fix round 1: Yahoo sends maxSupply 0 for a coin without one (ETH-USD, SOL-USD; its page: "--")
    circ: first(pos(q.circulatingSupply), pos(sd.circulatingSupply)), maxSupply: first(pos(q.maxSupply), pos(sd.maxSupply)),
    totalSupply: first(pos(q.totalSupply), pos(sd.totalSupply)), fdv: first(pos(sd.fullyDilutedValue)),
    oi: first(q.openInterest, sd.openInterest), expiry: first(q.expireDate, sd.expireDate),
    underlying: str(q.underlyingSymbol),
    sector: str(ap.sectorDisp) || str(ap.sector), industry: str(ap.industryDisp) || str(ap.industry),
    employees: first(ap.fullTimeEmployees), website: safeUrl(ap.website), started: str(ap.startDate),
    description: str(ap.longBusinessSummary) || str(ap.description),
  };
}

/* ---- the strip ---- */
/** The chips each kind shows, in order (the strip shows as many as fit, from the left). */
export const STRIP_CHIPS = {
  equity: ["open", "day", "w52", "vol", "mcap", "pe", "eps", "div", "beta", "earn", "analyst"],
  etf:    ["open", "day", "w52", "vol", "assets", "pe", "yield", "expense", "beta"],
  fund:   ["day", "w52", "assets", "yield", "expense"],
  index:  ["day", "w52", "vol"],
  crypto: ["open", "day", "w52", "vol", "mcap", "supply", "maxsupply"],
  future: ["open", "day", "w52", "vol", "oi", "expiry"],
  fx:     ["open", "day", "w52"],
  other:  ["open", "day", "w52", "vol"],
  fred:   ["fredDate", "fredPrev", "fredUnits", "fredFreq"],      // item 25
};
/** Which source each chip needs: "meta" (always), "quote" (shown while the quote is ok or still
    coming; some fall back to the summary), "summary" (only the summary has it). */
const NEEDS = { day: "meta", w52: "meta", vol: "meta", beta: "summary", fredDate: "meta", fredPrev: "meta", fredUnits: "meta", fredFreq: "meta" };
/** Relative volume -> "" | "warn" | "danger". */
export const rvolClass = r => !fin(r) ? "" : r > RVOL.danger ? "danger" : r > RVOL.warn ? "warn" : "";
/** Where the marker sits on a range bar (0..1), or null when the range is unknown or empty. */
export function rangePos(lo, hi, at){
  if(!fin(lo) || !fin(hi) || !fin(at) || hi <= lo) return null;
  return Math.min(1, Math.max(0, (at - lo) / (hi - lo)));
}
/** Days until a date: "69d", "today", "tomorrow". */
export const daysText = d => !fin(d) ? "" : d <= 0 ? "今天" : d === 1 ? "明天" : `${d} 天`;
const daysLong = d => d <= 0 ? "今天" : d === 1 ? "明天" : `${d}`;

/** The chips of the strip: [{id, label, parts: [{t: "v"|"s"|"bar"|"tag", text?, cls?, pos?}], tip}].
    src as keyFigures, plus quoteStatus / summaryStatus ("ok" | "pending" | "failed" | "none"). */
export function stripChips(src){
  // fix round 1: nothing known about the symbol yet (before its first chart, or a chart that never
  // loads): no chip at all, rather than a guessed kind's "Open —" held for a quote nobody asks for
  if(!src.meta && !src.quote && !src.summary) return [];
  const f = keyFigures(src);
  if(f.kind === "fred") f.fred = src.meta?.fred || null;
  const qOk = src.quoteStatus === "ok" || src.quoteStatus === "pending";
  const sOk = src.summaryStatus === "ok" || (src.summaryStatus === "pending" && qOk);
  const P = v => fmtPrice(v, f.prec);
  const out = [];
  for(const id of STRIP_CHIPS[f.kind] || STRIP_CHIPS.other){
    const need = NEEDS[id] || "quote";
    if(need === "quote" && !qOk && src.summaryStatus !== "ok") continue;
    if(need === "summary" && !sOk) continue;
    const c = chip(id, f, P);
    if(c) out.push(c);
  }
  return out;
}
function range(id, label, lo, hi, f, P, what){
  if(!fin(lo) || !fin(hi)) return null;
  const pos = rangePos(lo, hi, f.price);
  return { id, label, parts: [{ t: "v", text: P(lo) }, { t: "bar", pos }, { t: "v", text: P(hi) }],
           tip: `${what} ${P(lo)} – ${P(hi)}` + (fin(f.price) ? ` · 最新 ${P(f.price)}` : "") };
}
const one = (id, label, text, tip) => ({ id, label, parts: [{ t: "v", text }], tip });
function chip(id, f, P){
  switch(id){
    case "open": return one("open", "开盘价", P(f.open), "今日开盘");
    case "day": return range("day", "当日", f.dayLo, f.dayHi, f, P, "当日区间");
    case "w52": return range("w52", "52周", f.w52Lo, f.w52Hi, f, P, "52 周区间");
    case "vol": {
      if(!fin(f.vol) || f.vol <= 0) return null;
      const parts = [{ t: "v", text: fmtBig(f.vol) }];
      if(fin(f.relVol)) parts.push({ t: "s", text: fmtRatio(f.relVol), cls: rvolClass(f.relVol) });
      const tip = `${f.kind === "crypto" ? "成交量（24 小时）" : "成交量"} ${fmtInt(f.vol)}` +
        (fin(f.relVol) ? ` · 为 3 个月日均成交量（${fmtInt(f.avgVol)}）的 ${fmtRatio(f.relVol, 2)} 倍` : "");
      return { id, label: f.kind === "crypto" ? "24 小时成交量" : "成交量", parts, tip };
    }
    case "mcap": return one(id, "市值", fmtBig(f.mcap), "市值");
    case "pe": {
      const parts = [{ t: "v", text: fin(f.pe) && f.pe > 0 ? fmtNum(f.pe) : DASH }];
      if(f.kind === "equity") parts.push({ t: "s", text: "fwd " + (fin(f.fpe) && f.fpe > 0 ? fmtNum(f.fpe) : DASH) });
      return { id, label: "P/E", parts, tip: f.kind === "equity" ? "市盈率：过去 12 个月及预期（明年的预估）" : "市盈率（过去 12 个月）" };
    }
    case "eps": return one(id, "EPS", fmtNum(f.eps), "每股收益（过去 12 个月）");
    case "div": {
      const parts = [{ t: "v", text: fmtPct(f.divYield) }];
      // fix round 2: no "ex Apr 27" (1995) on a non-payer's 0.00%
      if(fin(f.divYield) && f.divPays && f.exDivRecent) parts.push({ t: "s", text: "ex " + fmtDay(f.exDiv) });
      const tip = !fin(f.divYield) ? "无股息" :
        `远期股息 ${fmtNum(f.divRate)} (${fmtPct(f.divYield)})` +
        (fin(f.exDiv) ? ` · ${f.exDivPast ? "last" : "next"} 除息日 ${fmtDay(f.exDiv, { year: true })}` : "") +
        (fin(f.divPay) ? ` · 支付日 ${fmtDay(f.divPay, { year: true })}` : "");
      return { id, label: "股息", parts, tip };
    }
    case "yield": return one(id, "收益率", fmtPct(f.fundYield), "分配率（过去 12 个月）");
    case "assets": return one(id, "净资产", fmtBig(f.netAssets), "基金净资产");
    case "expense": return one(id, "费率", fmtPct(f.expense), "管理费率（净）");
    case "beta": return one(id, "Beta", fmtNum(f.beta), f.kind === "equity" ? "Beta（5 年，月度）" : "Beta（3 年）");
    case "earn": {
      if(!f.earn) return one(id, "财报", DASH, "下次财报日期：尚未公布");
      const e = f.earn, parts = [{ t: "v", text: fmtDay(e.ts, { zone: f.zone }) }, { t: "s", text: daysText(e.days) }];
      if(e.est) parts.push({ t: "tag", text: "预计" });
      const span = e.end ? ` – ${fmtDay(e.end, { zone: f.zone, year: true })}` : "";
      return { id, label: "财报", parts,
               tip: `下次财报 ${fmtDay(e.ts, { zone: f.zone, year: true })}${span}${e.est ? " (estimated date)" : ""}` };
    }
    case "analyst": {
      const r = f.rating, t = f.target;
      if(!r && !t) return one(id, "分析师", DASH, "无分析师覆盖");
      const parts = [];
      if(r) parts.push({ t: "v", text: r.word || DASH }, ...(fin(r.score) ? [{ t: "s", text: r.score.toFixed(1) }] : []));
      if(t){ parts.push({ t: "v", text: P(t.mean) });
             if(fin(t.upside)){ const s = fmtPct(t.upside, { digits: 1, sign: true });
               parts.push({ t: "s", text: s, cls: s === "0.0%" ? "" : t.upside > 0 ? "up" : "down" }); } }
      const tip = [r ? `${fin(r.n) ? r.n + " analysts" : "Analysts"}: ${r.word || DASH}${fin(r.score) ? ` (${r.score.toFixed(1)} on a 1 to 5 scale, 1 = strong buy)` : ""}` : "",
                   t ? `平均目标价 ${P(t.mean)}${fin(t.lo) && fin(t.hi) ? ` (low ${P(t.lo)}, high ${P(t.hi)})` : ""}${fin(t.upside) ? `, ${fmtPct(t.upside, { digits: 1, sign: true })} from the last price` : ""}` : ""]
        .filter(Boolean).join(" · ");
      return { id, label: "分析师", parts, tip };
    }
    case "supply": return one(id, "流通供应量", fmtBig(f.circ), "流通供应量");
    case "maxsupply": return one(id, "最大供应量", fmtBig(f.maxSupply), "最大供应量");
    case "oi": return one(id, "持仓量", fmtBig(f.oi), "未平仓合约数（张）");
    case "fredDate": return f.fred ? one(id, "最新", lastObs(f.fred), "最新观测的日期") : null;      // item 25
    case "fredPrev": return f.fred?.prevDate ? { id, label: "盘前", parts: [{ t: "v", text: P(f.prevClose) }, { t: "s", text: prevObs(f.fred) }], tip: "上一次观测值" } : null;
    case "fredUnits": return f.fred ? one(id, "单位", f.fred.units || "见 FRED", f.fred.units ? "数值单位" : "FRED 对应序列的页面有单位说明") : null;
    case "fredFreq": return f.fred?.freq ? one(id, "公布时间", f.fred.freq, "观测频率") : null;
    case "expiry": return one(id, "到期日", fmtDay(f.expiry), fin(f.expiry) ? `合约到期日 ${fmtDay(f.expiry, { year: true })}` : "合约到期");
    default: return null;
  }
}

/* ---- the Details tab ---- */
const ROW = (id, label, value, tip) => ({ id, label, value, tip: tip || "" });
/** The Details tab's content: {title, sub, note, groups: [{id, title, rows: [{id, label, value, tip}]}],
    profile: {description, website, websiteText} | null}. src as stripChips. */
export function detailsModel(src){
  const f = keyFigures(src);
  if(f.kind === "fred") return fredDetails(src, f);          // item 25
  const P = v => fmtPrice(v, f.prec);
  const R = (lo, hi) => fin(lo) && fin(hi) ? `${P(lo)} – ${P(hi)}` : DASH;
  const qFailed = src.quoteStatus === "failed";
  const sWanted = src.summaryStatus !== "none";
  const sFailed = sWanted && src.summaryStatus === "failed";
  const pending = src.quoteStatus === "pending" || (sWanted && src.summaryStatus === "pending");
  const unavailable = qFailed && (sFailed || !sWanted);
  const note = unavailable || sFailed || (qFailed && src.summaryStatus !== "ok") ? "基本面数据暂时不可用"
             : pending ? "加载中…" : "";
  const hasVol = fin(f.vol) && f.vol > 0;
  const crypto = f.kind === "crypto";
  const trading = [
    ROW("prev", "昨收", P(f.prevClose)),
    ROW("open", "开盘价", P(f.open)),
    ROW("day", "当日区间", R(f.dayLo, f.dayHi)),
    ROW("w52", "52 周区间", R(f.w52Lo, f.w52Hi)),
    ...(hasVol || fin(f.avgVol) && f.avgVol > 0 ? [
      ROW("vol", crypto ? "成交量（24 小时）" : "成交量", fmtInt(f.vol)),
      ROW("avgvol", "平均成交量（3 个月）", fmtInt(f.avgVol)),
      ROW("rvol", "相对成交量", fmtRatio(f.relVol, 2), "今日成交量 / 3 个月日均成交量"),
    ] : []),
    ROW("avg50", "50 日均线", P(f.avg50)),
    ROW("avg200", "200 日均线", P(f.avg200)),
    ROW("w52chg", "52 周涨跌", fmtPct(f.w52Chg, { sign: true })),
  ];
  if(f.kind === "equity") trading.push(ROW("beta", "Beta（5 年，月度）", fmtNum(f.beta)));
  if(crypto) trading.push(ROW("ath", "历史最高", P(f.ath)), ROW("atl", "历史最低", P(f.atl)));
  if(unavailable){
    // without the crumb: what the chart meta has
    const rows = [ROW("day", "当日区间", R(f.dayLo, f.dayHi)), ROW("w52", "52 周区间", R(f.w52Lo, f.w52Hi))];
    if(hasVol) rows.push(ROW("vol", crypto ? "成交量（24 小时）" : "成交量", fmtInt(f.vol)));
    return { kind: f.kind, title: f.name || src.sym || "", sub: subLine(src.sym, f), note, groups: [{ id: "trading", title: "交易中", rows }], profile: null };
  }
  const groups = [{ id: "trading", title: "交易中", rows: trading }];
  const g = (id, title, rows) => groups.push({ id, title, rows });
  if(f.kind === "equity"){
    const e = f.earn, r = f.rating, t = f.target;
    g("earnings", "财报与分析师", [
      ROW("eps", "EPS（TTM）", fmtNum(f.eps)),
      ROW("epsfwd", "EPS（预期）", fmtNum(f.epsFwd)),
      ROW("earn", "下次财报", e ? `${fmtDay(e.ts, { zone: f.zone, year: true })}${e.est ? " (est.)" : ""}` : DASH,
          e && e.end ? `预计日期在 ${fmtDay(e.ts, { zone: f.zone, year: true })} 与 ${fmtDay(e.end, { zone: f.zone, year: true })}` : ""),
      ROW("earndays", "距下次财报", e ? daysLong(e.days) : DASH),
      ROW("rating", "分析师评级", r ? [r.word, fin(r.score) ? r.score.toFixed(1) : null, fin(r.n) ? `${r.n} 位分析师` : null].filter(Boolean).join(" · ") : DASH,
          "Yahoo 平均评级：1 = 强力买入，5 = 强力卖出"),
      ROW("target", "目标价（均值）", t ? P(t.mean) : DASH),
      ROW("trange", "目标价区间", t ? R(t.lo, t.hi) : DASH),
      ROW("upside", "距目标价涨幅", t ? fmtPct(t.upside, { digits: 1, sign: true }) : DASH),
    ]);
    g("valuation", "估值", [
      ROW("mcap", "市值", fmtBig(f.mcap)), ROW("ev", "企业价值", fmtBig(f.ev)),
      ROW("pe", "市盈率（TTM）", fmtNum(f.pe)), ROW("fpe", "预期市盈率", fmtNum(f.fpe)),
      ROW("peg", "PEG", fmtNum(f.peg)), ROW("ps", "市销率（TTM）", fmtNum(f.ps)),
      ROW("pb", "P/B", fmtNum(f.pb)), ROW("evebitda", "EV/EBITDA", fmtNum(f.evEbitda)),
    ]);
    g("profit", "盈利能力", [
      ROW("gross", "毛利率", fmtPct(f.grossMargin)), ROW("opm", "营业利润率", fmtPct(f.opMargin)),
      ROW("pm", "净利率", fmtPct(f.profitMargin)), ROW("roe", "净资产收益率", fmtPct(f.roe)),
      ROW("roa", "总资产收益率", fmtPct(f.roa)),
    ]);
    g("growth", "增长", [
      ROW("revg", "营收增长（同比）", fmtPct(f.revGrowth, { sign: true }), "最新季度对比去年同季"),
      ROW("earng", "盈利增长（同比）", fmtPct(f.earnGrowth, { sign: true }), "最新季度对比去年同季"),
    ]);
    g("balance", "资产负债表", [
      ROW("cash", "现金总额", fmtBig(f.cash)), ROW("debt", "总负债", fmtBig(f.debt)),
      ROW("de", "负债权益比", fmtPct(f.debtEquity)), ROW("cr", "流动比率", fmtNum(f.currentRatio)),
    ]);
    g("dividend", "股息", [
      ROW("rate", "预期股息率", fmtNum(f.divRate)), ROW("yield", "收益率", fmtPct(f.divYield)),
      ROW("payout", "派息率", fmtPct(f.payout)), ROW("y5", "5 年平均收益率", fmtPct(f.yield5y)),
      ROW("exdiv", f.exDivPast ? "最近除息日" : "除息日", fmtDay(f.exDiv, { year: true })),
    ]);
    g("owners", "持股与做空", [
      ROW("inst", "机构持股", fmtPct(f.instPct)), ROW("ins", "内部人持股", fmtPct(f.insiderPct)),
      ROW("sf", "做空占流通股比", fmtPct(f.shortFloat)), ROW("sr", "空头回补天数", fmtNum(f.shortRatio), "回补天数：空头股数 / 日均成交量"),
    ]);
    g("profile", "公司简介", [
      ROW("sector", "板块", f.sector || DASH), ROW("industry", "行业", f.industry || DASH),
      ROW("emp", "员工数", fmtInt(f.employees)),
    ]);
  } else if(f.kind === "etf" || f.kind === "fund"){
    g("fund", "基金", [
      ROW("assets", "净资产", fmtBig(f.netAssets)), ROW("nav", "净值（NAV）", P(f.nav)),
      ROW("expense", "管理费率（净）", fmtPct(f.expense)), ROW("yield", "收益率", fmtPct(f.fundYield)),
      ROW("pe", "市盈率（TTM）", fmtNum(f.pe)), ROW("beta", "Beta（3 年）", fmtNum(f.beta)),
      ROW("category", "类别", f.category || DASH), ROW("family", "基金公司", f.family || DASH),
      ROW("inception", "成立日期", fmtDay(f.inception, { year: true })),
      ROW("ytd", "年初至今总回报", fmtPct(f.ytd, { sign: true }), "年初至今（分配再投资）"),
      ROW("r3", "3-year average return", fmtPct(f.ret3y, { sign: true })), ROW("r5", "5-year average return", fmtPct(f.ret5y, { sign: true })),
    ]);
    g("profile", "公司简介", []);
  } else if(crypto){
    g("supply", "供应量", [
      ROW("mcap", "市值", fmtBig(f.mcap)), ROW("fdv", "完全稀释市值", fmtBig(f.fdv)),
      ROW("circ", "流通供应量", fmtBig(f.circ)), ROW("max", "最大供应量", fmtBig(f.maxSupply)),
      ROW("total", "总供应量", fmtBig(f.totalSupply)),
    ]);
    g("profile", "公司简介", f.started ? [ROW("started", "开始", isoDay(f.started))] : []);
  } else if(f.kind === "future"){
    g("contract", "合约", [
      ROW("oi", "未平仓量", fmtInt(f.oi)), ROW("expiry", "到期日", fmtDay(f.expiry, { year: true })),
      ROW("under", "合约", f.underlying || DASH),
    ]);
  }
  const prof = groups.find(x => x.id === "profile");
  const profile = prof && (f.description || f.website) ? { description: f.description, website: f.website, websiteText: f.website ? urlLabel(f.website) : "" } : null;
  if(prof && !prof.rows.length && !profile) groups.splice(groups.indexOf(prof), 1);
  return { kind: f.kind, title: f.name || src.sym || "", sub: subLine(src.sym, f), note, groups, profile };
}
/** Item 25: the Details tab of a FRED series: what it is, its latest values, where it comes from. */
function fredDetails(src, f){
  const m = src.meta, s = m?.fred || null, P = v => fmtPrice(v, f.prec);
  // (fix round 1: stuck: its load failed, the full pane says why: nothing will come, so no "Loading…")
  if(!s) return { kind: "fred", title: src.sym || "", sub: "FRED", note: src.stuck ? "暂时不可用" : "加载中…", groups: [], profile: null };
  return { kind: "fred", title: s.title, sub: [src.sym, s.units].filter(Boolean).join(" · "), note: "",
    groups: [
      { id: "series", title: "序列", rows: [
        ROW("last", "最新值", P(f.price)), ROW("date", "最新观测", lastObs(s)),
        ROW("prev", "前值", s.prevDate ? P(f.prevClose) : DASH, s.prevDate ? prevObs(s) : ""),
        ROW("chg", "涨跌", s.prevDate ? fredChange(m, m.regularMarketChange, m.regularMarketChangePercent, f.prec) : DASH),
        ROW("units", "单位", s.units || "见 FRED"), ROW("freq", "公布时间", s.freq || DASH), ROW("first", "自", dayWords(s.first)),
      ] },
      { id: "profile", title: "来源", rows: [ROW("src", "来源", "FRED，圣路易斯联储")] },
    ],
    profile: { description: "美联储经济数据（FRED）来自圣路易斯联储。ChartDesk 使用公开 CSV 或可选的 API 密钥，并将序列缓存 6 小时。没有数值的日期不画K线；周线与月线取该周期内的最后一个值。",
               website: fredPage(s.id), websiteText: `fred.stlouisfed.org/series/${s.id}` } };
}
/** The line under the name: symbol · exchange · currency (the exchange as the symbol button's
    badge names it: none for crypto "CCC" and FX "CCY", "S&P" for "SNP"). */
function subLine(sym, f){
  const ex = f.exchange === "SNP" ? "S&P" : f.exchange && !/^(CCC|CCY)$/.test(f.exchange) ? f.exchange : null;
  return [sym, ex, f.currency].filter(Boolean).join(" · ");
}
/** "2010-07-13" (assetProfile.startDate) -> "Jul 13, 2010"; anything else as it is. */
function isoDay(s){
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  return m ? fmtDay(Date.UTC(+m[1], +m[2] - 1, +m[3]) / 1000, { year: true }) : s;
}
