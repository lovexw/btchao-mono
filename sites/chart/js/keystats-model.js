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
    case "POSTPOST": case "PREPRE": case "CLOSED": return "closed";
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
export const daysText = d => !fin(d) ? "" : d <= 0 ? "today" : d === 1 ? "tomorrow" : `${d}d`;
const daysLong = d => d <= 0 ? "today" : d === 1 ? "tomorrow" : `${d}`;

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
           tip: `${what} ${P(lo)} – ${P(hi)}` + (fin(f.price) ? ` · last ${P(f.price)}` : "") };
}
const one = (id, label, text, tip) => ({ id, label, parts: [{ t: "v", text }], tip });
function chip(id, f, P){
  switch(id){
    case "open": return one("open", "Open", P(f.open), "Today's open");
    case "day": return range("day", "Day", f.dayLo, f.dayHi, f, P, "Day's range");
    case "w52": return range("w52", "52W", f.w52Lo, f.w52Hi, f, P, "52-week range");
    case "vol": {
      if(!fin(f.vol) || f.vol <= 0) return null;
      const parts = [{ t: "v", text: fmtBig(f.vol) }];
      if(fin(f.relVol)) parts.push({ t: "s", text: fmtRatio(f.relVol), cls: rvolClass(f.relVol) });
      const tip = `${f.kind === "crypto" ? "Volume (24 h)" : "Volume"} ${fmtInt(f.vol)}` +
        (fin(f.relVol) ? ` · ${fmtRatio(f.relVol, 2)} the 3-month average daily volume (${fmtInt(f.avgVol)})` : "");
      return { id, label: f.kind === "crypto" ? "Vol 24h" : "Vol", parts, tip };
    }
    case "mcap": return one(id, "Mkt cap", fmtBig(f.mcap), "Market capitalisation");
    case "pe": {
      const parts = [{ t: "v", text: fin(f.pe) && f.pe > 0 ? fmtNum(f.pe) : DASH }];
      if(f.kind === "equity") parts.push({ t: "s", text: "fwd " + (fin(f.fpe) && f.fpe > 0 ? fmtNum(f.fpe) : DASH) });
      return { id, label: "P/E", parts, tip: f.kind === "equity" ? "Price / earnings: trailing 12 months, and forward (next year's estimate)" : "Price / earnings (trailing 12 months)" };
    }
    case "eps": return one(id, "EPS", fmtNum(f.eps), "Earnings per share, trailing 12 months");
    case "div": {
      const parts = [{ t: "v", text: fmtPct(f.divYield) }];
      // fix round 2: no "ex Apr 27" (1995) on a non-payer's 0.00%
      if(fin(f.divYield) && f.divPays && f.exDivRecent) parts.push({ t: "s", text: "ex " + fmtDay(f.exDiv) });
      const tip = !fin(f.divYield) ? "No dividend" :
        `Forward dividend ${fmtNum(f.divRate)} (${fmtPct(f.divYield)})` +
        (fin(f.exDiv) ? ` · ${f.exDivPast ? "last" : "next"} ex-dividend date ${fmtDay(f.exDiv, { year: true })}` : "") +
        (fin(f.divPay) ? ` · paid ${fmtDay(f.divPay, { year: true })}` : "");
      return { id, label: "Div", parts, tip };
    }
    case "yield": return one(id, "Yield", fmtPct(f.fundYield), "Distribution yield (trailing 12 months)");
    case "assets": return one(id, "Net assets", fmtBig(f.netAssets), "The fund's net assets");
    case "expense": return one(id, "Exp. ratio", fmtPct(f.expense), "Expense ratio (net)");
    case "beta": return one(id, "Beta", fmtNum(f.beta), f.kind === "equity" ? "Beta (5 years, monthly)" : "Beta (3 years)");
    case "earn": {
      if(!f.earn) return one(id, "Earnings", DASH, "Next earnings date: not announced");
      const e = f.earn, parts = [{ t: "v", text: fmtDay(e.ts, { zone: f.zone }) }, { t: "s", text: daysText(e.days) }];
      if(e.est) parts.push({ t: "tag", text: "est." });
      const span = e.end ? ` – ${fmtDay(e.end, { zone: f.zone, year: true })}` : "";
      return { id, label: "Earnings", parts,
               tip: `Next earnings ${fmtDay(e.ts, { zone: f.zone, year: true })}${span}${e.est ? " (estimated date)" : ""}` };
    }
    case "analyst": {
      const r = f.rating, t = f.target;
      if(!r && !t) return one(id, "Analysts", DASH, "No analyst coverage");
      const parts = [];
      if(r) parts.push({ t: "v", text: r.word || DASH }, ...(fin(r.score) ? [{ t: "s", text: r.score.toFixed(1) }] : []));
      if(t){ parts.push({ t: "v", text: P(t.mean) });
             if(fin(t.upside)){ const s = fmtPct(t.upside, { digits: 1, sign: true });
               parts.push({ t: "s", text: s, cls: s === "0.0%" ? "" : t.upside > 0 ? "up" : "down" }); } }
      const tip = [r ? `${fin(r.n) ? r.n + " analysts" : "Analysts"}: ${r.word || DASH}${fin(r.score) ? ` (${r.score.toFixed(1)} on a 1 to 5 scale, 1 = strong buy)` : ""}` : "",
                   t ? `mean price target ${P(t.mean)}${fin(t.lo) && fin(t.hi) ? ` (low ${P(t.lo)}, high ${P(t.hi)})` : ""}${fin(t.upside) ? `, ${fmtPct(t.upside, { digits: 1, sign: true })} from the last price` : ""}` : ""]
        .filter(Boolean).join(" · ");
      return { id, label: "Analysts", parts, tip };
    }
    case "supply": return one(id, "Circ. supply", fmtBig(f.circ), "Circulating supply");
    case "maxsupply": return one(id, "Max supply", fmtBig(f.maxSupply), "Maximum supply");
    case "oi": return one(id, "Open int.", fmtBig(f.oi), "Open interest (contracts)");
    case "fredDate": return f.fred ? one(id, "Latest", lastObs(f.fred), "The date of the latest observation") : null;      // item 25
    case "fredPrev": return f.fred?.prevDate ? { id, label: "Before", parts: [{ t: "v", text: P(f.prevClose) }, { t: "s", text: prevObs(f.fred) }], tip: "The observation before the latest" } : null;
    case "fredUnits": return f.fred ? one(id, "Units", f.fred.units || "see FRED", f.fred.units ? "The units of the values" : "FRED's page of the series has its units") : null;
    case "fredFreq": return f.fred?.freq ? one(id, "Published", f.fred.freq, "How often there is an observation") : null;
    case "expiry": return one(id, "Expires", fmtDay(f.expiry), fin(f.expiry) ? `Contract expires ${fmtDay(f.expiry, { year: true })}` : "Contract expiry");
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
  const note = unavailable || sFailed || (qFailed && src.summaryStatus !== "ok") ? "Fundamentals unavailable right now"
             : pending ? "Loading…" : "";
  const hasVol = fin(f.vol) && f.vol > 0;
  const crypto = f.kind === "crypto";
  const trading = [
    ROW("prev", "Previous close", P(f.prevClose)),
    ROW("open", "Open", P(f.open)),
    ROW("day", "Day's range", R(f.dayLo, f.dayHi)),
    ROW("w52", "52-week range", R(f.w52Lo, f.w52Hi)),
    ...(hasVol || fin(f.avgVol) && f.avgVol > 0 ? [
      ROW("vol", crypto ? "Volume (24 h)" : "Volume", fmtInt(f.vol)),
      ROW("avgvol", "Avg. volume (3 months)", fmtInt(f.avgVol)),
      ROW("rvol", "Relative volume", fmtRatio(f.relVol, 2), "Volume today / the 3-month average daily volume"),
    ] : []),
    ROW("avg50", "50-day average", P(f.avg50)),
    ROW("avg200", "200-day average", P(f.avg200)),
    ROW("w52chg", "52-week change", fmtPct(f.w52Chg, { sign: true })),
  ];
  if(f.kind === "equity") trading.push(ROW("beta", "Beta (5Y monthly)", fmtNum(f.beta)));
  if(crypto) trading.push(ROW("ath", "All-time high", P(f.ath)), ROW("atl", "All-time low", P(f.atl)));
  if(unavailable){
    // without the crumb: what the chart meta has
    const rows = [ROW("day", "Day's range", R(f.dayLo, f.dayHi)), ROW("w52", "52-week range", R(f.w52Lo, f.w52Hi))];
    if(hasVol) rows.push(ROW("vol", crypto ? "Volume (24 h)" : "Volume", fmtInt(f.vol)));
    return { kind: f.kind, title: f.name || src.sym || "", sub: subLine(src.sym, f), note, groups: [{ id: "trading", title: "Trading", rows }], profile: null };
  }
  const groups = [{ id: "trading", title: "Trading", rows: trading }];
  const g = (id, title, rows) => groups.push({ id, title, rows });
  if(f.kind === "equity"){
    const e = f.earn, r = f.rating, t = f.target;
    g("earnings", "Earnings and analysts", [
      ROW("eps", "EPS (TTM)", fmtNum(f.eps)),
      ROW("epsfwd", "EPS (forward)", fmtNum(f.epsFwd)),
      ROW("earn", "Next earnings", e ? `${fmtDay(e.ts, { zone: f.zone, year: true })}${e.est ? " (est.)" : ""}` : DASH,
          e && e.end ? `Expected between ${fmtDay(e.ts, { zone: f.zone, year: true })} and ${fmtDay(e.end, { zone: f.zone, year: true })}` : ""),
      ROW("earndays", "Days to earnings", e ? daysLong(e.days) : DASH),
      ROW("rating", "Analyst rating", r ? [r.word, fin(r.score) ? r.score.toFixed(1) : null, fin(r.n) ? `${r.n} analysts` : null].filter(Boolean).join(" · ") : DASH,
          "Yahoo's average rating: 1 = strong buy, 5 = strong sell"),
      ROW("target", "Price target (mean)", t ? P(t.mean) : DASH),
      ROW("trange", "Price target range", t ? R(t.lo, t.hi) : DASH),
      ROW("upside", "Upside to target", t ? fmtPct(t.upside, { digits: 1, sign: true }) : DASH),
    ]);
    g("valuation", "Valuation", [
      ROW("mcap", "Market cap", fmtBig(f.mcap)), ROW("ev", "Enterprise value", fmtBig(f.ev)),
      ROW("pe", "P/E (TTM)", fmtNum(f.pe)), ROW("fpe", "Forward P/E", fmtNum(f.fpe)),
      ROW("peg", "PEG", fmtNum(f.peg)), ROW("ps", "P/S (TTM)", fmtNum(f.ps)),
      ROW("pb", "P/B", fmtNum(f.pb)), ROW("evebitda", "EV/EBITDA", fmtNum(f.evEbitda)),
    ]);
    g("profit", "Profitability", [
      ROW("gross", "Gross margin", fmtPct(f.grossMargin)), ROW("opm", "Operating margin", fmtPct(f.opMargin)),
      ROW("pm", "Profit margin", fmtPct(f.profitMargin)), ROW("roe", "Return on equity", fmtPct(f.roe)),
      ROW("roa", "Return on assets", fmtPct(f.roa)),
    ]);
    g("growth", "Growth", [
      ROW("revg", "Revenue growth (YoY)", fmtPct(f.revGrowth, { sign: true }), "Latest quarter against the same quarter a year earlier"),
      ROW("earng", "Earnings growth (YoY)", fmtPct(f.earnGrowth, { sign: true }), "Latest quarter against the same quarter a year earlier"),
    ]);
    g("balance", "Balance sheet", [
      ROW("cash", "Total cash", fmtBig(f.cash)), ROW("debt", "Total debt", fmtBig(f.debt)),
      ROW("de", "Debt / equity", fmtPct(f.debtEquity)), ROW("cr", "Current ratio", fmtNum(f.currentRatio)),
    ]);
    g("dividend", "Dividend", [
      ROW("rate", "Forward rate", fmtNum(f.divRate)), ROW("yield", "Yield", fmtPct(f.divYield)),
      ROW("payout", "Payout ratio", fmtPct(f.payout)), ROW("y5", "5-year average yield", fmtPct(f.yield5y)),
      ROW("exdiv", f.exDivPast ? "Last ex-dividend date" : "Ex-dividend date", fmtDay(f.exDiv, { year: true })),
    ]);
    g("owners", "Ownership and short interest", [
      ROW("inst", "Institutions", fmtPct(f.instPct)), ROW("ins", "Insiders", fmtPct(f.insiderPct)),
      ROW("sf", "Short % of float", fmtPct(f.shortFloat)), ROW("sr", "Short ratio", fmtNum(f.shortRatio), "Days to cover: shares short / average daily volume"),
    ]);
    g("profile", "Profile", [
      ROW("sector", "Sector", f.sector || DASH), ROW("industry", "Industry", f.industry || DASH),
      ROW("emp", "Employees", fmtInt(f.employees)),
    ]);
  } else if(f.kind === "etf" || f.kind === "fund"){
    g("fund", "Fund", [
      ROW("assets", "Net assets", fmtBig(f.netAssets)), ROW("nav", "NAV", P(f.nav)),
      ROW("expense", "Expense ratio (net)", fmtPct(f.expense)), ROW("yield", "Yield", fmtPct(f.fundYield)),
      ROW("pe", "P/E (TTM)", fmtNum(f.pe)), ROW("beta", "Beta (3Y)", fmtNum(f.beta)),
      ROW("category", "Category", f.category || DASH), ROW("family", "Fund family", f.family || DASH),
      ROW("inception", "Inception date", fmtDay(f.inception, { year: true })),
      ROW("ytd", "YTD total return", fmtPct(f.ytd, { sign: true }), "Year to date, distributions reinvested"),
      ROW("r3", "3-year average return", fmtPct(f.ret3y, { sign: true })), ROW("r5", "5-year average return", fmtPct(f.ret5y, { sign: true })),
    ]);
    g("profile", "Profile", []);
  } else if(crypto){
    g("supply", "Supply", [
      ROW("mcap", "Market cap", fmtBig(f.mcap)), ROW("fdv", "Fully diluted value", fmtBig(f.fdv)),
      ROW("circ", "Circulating supply", fmtBig(f.circ)), ROW("max", "Max supply", fmtBig(f.maxSupply)),
      ROW("total", "Total supply", fmtBig(f.totalSupply)),
    ]);
    g("profile", "Profile", f.started ? [ROW("started", "Started", isoDay(f.started))] : []);
  } else if(f.kind === "future"){
    g("contract", "Contract", [
      ROW("oi", "Open interest", fmtInt(f.oi)), ROW("expiry", "Expiry", fmtDay(f.expiry, { year: true })),
      ROW("under", "Contract", f.underlying || DASH),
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
  if(!s) return { kind: "fred", title: src.sym || "", sub: "FRED", note: src.stuck ? "Not available right now" : "Loading…", groups: [], profile: null };
  return { kind: "fred", title: s.title, sub: [src.sym, s.units].filter(Boolean).join(" · "), note: "",
    groups: [
      { id: "series", title: "Series", rows: [
        ROW("last", "Latest value", P(f.price)), ROW("date", "Latest observation", lastObs(s)),
        ROW("prev", "Value before", s.prevDate ? P(f.prevClose) : DASH, s.prevDate ? prevObs(s) : ""),
        ROW("chg", "Change", s.prevDate ? fredChange(m, m.regularMarketChange, m.regularMarketChangePercent, f.prec) : DASH),
        ROW("units", "Units", s.units || "see FRED"), ROW("freq", "Published", s.freq || DASH), ROW("first", "Since", dayWords(s.first)),
      ] },
      { id: "profile", title: "Source", rows: [ROW("src", "Source", "FRED, St. Louis Fed")] },
    ],
    profile: { description: "Federal Reserve Economic Data (FRED) comes from the Federal Reserve Bank of St. Louis. ChartDesk uses public CSV or your optional API key and caches the series for six hours. Dates without a value have no bar. Weekly and monthly bars show the last value in the period.",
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
