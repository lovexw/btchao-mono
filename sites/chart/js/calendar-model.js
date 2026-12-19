/* ---------------- the earnings and dividend calendar (item 33), pure: no DOM, no fetch ----------------
   What the Calendar tab lists for the next CAL_DAYS days, for every symbol of every watchlist and
   every holding, from data the app holds (js/calendar.js gathers it):
   - earnings: the next report date exactly as the key-stats strip, the chart's "E in 12d" and the
     watchlist table find it (keystats-model.js keyFigures().earn: the v7 quote's earningsTimestamp*,
     else calendarEvents' earningsDate; item 16: report dates, never fiscal period ends), stocks only,
     on the exchange's day, with Yahoo's estimate flag, before / after the regular session when the
     timestamp is outside it (events.js sessionWord), and the EPS estimate while a quoteSummary with
     that report is held (calendarEvents.earnings: asked for held symbols only);
   - ex-dividend dates: announced (calendarEvents / summaryDetail exDividendDate, today or later; the
     v7 quote has none), else, for a holding whose dividend history is held, projected from last
     year's payments (item 29's dividendModel, the Portfolio tab's own figures): `est`;
   - pay dates: Yahoo's dividendDate (the v7 quote's, a date at midnight UTC), else, for a holding,
     item 29's projected ones where the pay lag is known: `est`.
   Amounts: a payment a share = the annual rate / payments a year (item 29), or the amount itself for a
   dividend that went ex already; the cash is that × the shares held now, or, once the ex-date has come
   (the day itself included), × the shares held at that ex-date's open (the user's transactions).
   A holding is a symbol held now; a dividend still owed on shares sold since its ex-date is one too
   (soldRecently, isMine), but of a symbol that is in no watchlist nothing else is listed.
   Days are calendar days "YYYY-MM-DD". "Today" is New York's (the US market calendar: the strip's
   "9d" counts the same days); the window is today to today + CAL_DAYS, the badge today to
   today + BADGE_DAYS. */
import { keyFigures } from "./keystats-model.js";
import { sessionWord, money as shareMoney } from "./events.js";
import { tzOffsetAt } from "./time.js";
import { kindOf } from "./market.js";
import { fmtDayKey, fmtNum } from "./format.js";
import { dayNum, dayStr } from "./metrics.js";
import { dividendModel, annualRate, paymentsPerYear, utcDay, PAY_LAG_MAX } from "./dividends-model.js";
import { createLedger, sortTxs, tradedFactor, isDay, money, trimNum } from "./portfolio-model.js";
import { dayReached, isReminder, normAlert } from "./alerts-model.js";

export const CAL_DAYS = 45;
export const BADGE_DAYS = 7;
export const MARKET_TZ = "America/New_York";
export const CAL_SCOPES = [
  { id: "all", label: "All watchlists", tip: "Every symbol in all your watchlists, and your holdings" },
  { id: "held", label: "Holdings only", tip: "Only the symbols you hold (the Portfolio tab's open positions), and dividends still owed on shares you sold" },
];
/** The quoteSummary modules the calendar asks of a held stock (all in server/api.py SUMMARY_MODULES):
    the dates and the EPS estimate (calendarEvents), the dividend rate, the last payment. */
export const CAL_MODULES = ["calendarEvents", "summaryDetail", "defaultKeyStatistics"];
/** A holding's dividend dates of the last two years, from a small chart answer (weekly bars). */
export const CAL_HISTORY = { interval: "1wk", range: "2y" };
/** Dates move rarely: a quote older than this is asked again (in the watchlist's batch call), a held
    symbol's summary and dividend history after CAL_MAX_AGE, a failed one after CAL_RETRY_MS. */
export const CAL_QUOTE_AGE = 6 * 3600 * 1000;
export const CAL_MAX_AGE = 12 * 3600 * 1000;
export const CAL_RETRY_MS = 5 * 60 * 1000;
export const CAL_DIVS_KEPT = 30;

const fin = v => typeof v === "number" && Number.isFinite(v);
const pos = v => fin(v) && v > 0;
const K = s => String(s ?? "").trim().toUpperCase();
const DAY = 86400;
const round6 = v => Math.round(v * 1e6) / 1e6;
const SYM_OK = /^[A-Za-z0-9^.=&\-]{1,20}$/;          // the server's /api symbol rule (no ratio)

/* ---------------- days ---------------- */
/** The exchange's calendar day at `now` (ms) in `zone`. */
export function marketToday(now = Date.now(), zone = MARKET_TZ){
  const ts = Math.floor(now / 1000);
  return dayStr(Math.floor((ts + (tzOffsetAt(ts, zone) ?? 0)) / DAY));
}
export const plusDays = (day, n) => dayStr(dayNum(day) + n);
/** The weekday before `day`: the trading day before it (a Monday's is the Friday; holidays are not known). */
export function tradingDayBefore(day){
  let n = dayNum(day) - 1;
  while(((n + 4) % 7 + 7) % 7 === 0 || ((n + 4) % 7 + 7) % 7 === 6) n--;   // 1970-01-01 was a Thursday; 0 = Sunday
  return dayStr(n);
}
/** "today" | "tomorrow" | "in 9 days". */
export const inDays = n => n <= 0 ? "today" : n === 1 ? "tomorrow" : `in ${n} days`;

/* ---------------- the symbols ---------------- */
/** Can `sym` have earnings or dividends? By Yahoo's type when known, else by its form. */
export function canHaveEvents(sym, quoteType = null){
  const t = String(quoteType || "").toUpperCase();
  if(t) return t === "EQUITY" || t === "ETF" || t === "MUTUALFUND";
  const k = K(sym);
  return SYM_OK.test(k) && !k.startsWith("^") && kindOf(null, k) == null;
}
/** The symbols of `lists` (arrays) that can have events, upper case, each once, in order. */
export function calendarSymbols(lists, typeOf = () => null){
  const out = [], seen = new Set();
  for(const list of lists || []) for(const s of list || []){
    const k = K(s);
    if(seen.has(k) || !SYM_OK.test(k)) continue;
    seen.add(k);
    if(canHaveEvents(k, typeOf(k))) out.push(k);
  }
  return out;
}
/** Does this quote's instrument pay dividends (a fund may, whatever its fields say)? */
export function paysDividends(q){
  const t = String(q?.quoteType || "").toUpperCase();
  if(t === "ETF" || t === "MUTUALFUND") return true;
  return t === "EQUITY" && (pos(q.dividendRate) || pos(q.trailingAnnualDividendRate) || pos(q.dividendYield));
}

/* ---------------- earnings ---------------- */
/** The next report of `sym` in [today, end], or null. `type`: Yahoo's quoteType as kept with the
    summary, for a symbol without a quote (no crumb): a stock's kept date is listed (fix round 1). */
export function earningsEvent({ sym, quote = null, summary = null, type = null, now, today, end }){
  if(!quote && !(type && summary)) return null;
  const f = keyFigures({ sym, meta: null, quote: quote || { quoteType: type }, summary, now });
  if(f.kind !== "equity" || !f.earn) return null;       // a fund's or an index's stray date is no report
  const local = f.earn.ts + (tzOffsetAt(f.earn.ts, f.zone) ?? 0), day = dayStr(Math.floor(local / DAY));
  if(day < today || day > end) return null;
  const e = { id: `${sym}|earnings|${day}`, type: "earnings", sym, day, est: f.earn.est === true, ts: f.earn.ts,
              session: f.earn.ts % DAY === 0 ? "" : sessionWord(local), endDay: null, eps: null };   // midnight UTC: a date without a time
  if(fin(f.earn.end)){
    const x = dayStr(Math.floor((f.earn.end + (tzOffsetAt(f.earn.end, f.zone) ?? 0)) / DAY));
    if(x > day) e.endDay = x;
  }
  // the EPS estimate belongs to the report calendarEvents dates (Yahoo keeps the last report's date
  // beside the next one's estimate until it has a new date: KO, 2026-11-23)
  const ce = summary?.calendarEvents?.earnings;
  if(ce && fin(ce.earningsAverage) && Array.isArray(ce.earningsDate) && ce.earningsDate.some(t => fin(t) && Math.abs(t - f.earn.ts) < 3 * DAY))
    e.eps = { avg: ce.earningsAverage, low: fin(ce.earningsLow) ? ce.earningsLow : null, high: fin(ce.earningsHigh) ? ce.earningsHigh : null };
  return e;
}

/* ---------------- dividends ---------------- */
/** One payment a share from the quote and the summary alone (no history): the annual rate over the
    payments a year its last payment gives (defaultKeyStatistics.lastDividendValue), else that last
    payment; {perShare, annual, last: {day, amount} | null}. */
export function paymentOf({ quote = null, summary = null, price = null, today }){
  const ks = summary?.defaultKeyStatistics || {};
  const day = utcDay(ks.lastDividendDate), amount = pos(ks.lastDividendValue) ? ks.lastDividendValue : null;
  const last = isDay(day) && amount != null ? { day, amount } : null;
  const r = annualRate({ quote, summary, price, today });
  const n = last ? paymentsPerYear([last], r?.rate ?? null) : null;
  return { perShare: r && n ? round6(r.rate / n) : last ? last.amount : null, annual: r ? r.rate : null, last };
}
/** Yahoo's own dates (no projection): {ex: [{day, perShare}], pay: [{day, perShare, ex | null}], annual}. */
export function announcedDividends({ quote = null, summary = null, price = null, today, end }){
  const ce = summary?.calendarEvents || {}, sd = summary?.summaryDetail || {};
  const p = paymentOf({ quote, summary, price, today });
  const annEx = utcDay(ce.exDividendDate ?? sd.exDividendDate), payDay = utcDay(quote?.dividendDate ?? ce.dividendDate);
  const out = { ex: [], pay: [], annual: p.annual };
  if(isDay(annEx) && annEx >= today && annEx <= end) out.ex.push({ day: annEx, perShare: p.perShare, est: false });
  if(isDay(payDay) && payDay >= today && payDay <= end){
    // the ex-date it pays: the latest known one at most PAY_LAG_MAX days before it
    const exs = [annEx, p.last?.day].filter(d => isDay(d) && d <= payDay && dayNum(payDay) - dayNum(d) <= PAY_LAG_MAX).sort();
    const ex = exs.length ? exs[exs.length - 1] : null;
    out.pay.push({ day: payDay, perShare: ex && p.last && ex === p.last.day ? p.last.amount : p.perShare, ex, est: false });
  }
  return out;
}
/** The shares of `sym` held at the open of `day` (all accounts; a split on it opens split), from the
    sorted transactions `sorted` (portfolio-model.js sortTxs). */
export function sharesBefore(sorted, sym, day){
  const L = createLedger();
  for(const t of sorted || []){
    if(t.symbol !== sym || (t.type !== "buy" && t.type !== "sell" && t.type !== "split")) continue;
    if(t.date < day || (t.type === "split" && t.date === day)) L.apply(t);
  }
  const n = L.shares(sym);
  return Math.abs(n) < 1e-9 ? 0 : n;
}
/** Holdings with a dividend history: item 29's model (dividends-model.js dividendModel, the
    Portfolio tab's own) read as dates: Map sym -> {ex: [{day, perShare, est}], pay: [{day, perShare,
    ex, est}]} in [today, end]. `infoOf(sym)` -> {quote, summary, divs, splits}. */
export function projectedDividends({ book, txs = [], infoOf, priceOf = () => null, today, end }){
  const out = new Map();
  const positions = (book?.positions || []).filter(p => infoOf(p.sym)?.divs?.length);
  if(!positions.length) return out;
  const own = new Set(positions.map(p => p.sym)), list = txs.filter(t => own.has(K(t?.symbol)));
  const m = dividendModel({ book: { positions, dividends: [] }, txs: list, accountIds: [...new Set(list.map(t => t.account || ""))],
                            infoOf, priceOf, today, year: today.slice(0, 4) });
  for(const r of m.rows){
    if(m.noDates.includes(r.sym)) continue;
    const info = infoOf(r.sym), payDay = utcDay(info.quote?.dividendDate ?? info.summary?.calendarEvents?.dividendDate);
    const d = { ex: [], pay: [], annual: r.rate };
    // the amount of a dividend already in the history is its own (as paid: Yahoo's are split-adjusted)
    const real = ex => { const x = info.divs.find(v => v.day === ex); return x ? round6(x.amount * tradedFactor(info.splits || [], ex)) : null; };
    for(const it of m.months.flatMap(x => x.items).filter(x => x.sym === r.sym)){
      const perShare = real(it.ex) ?? it.perShare;
      if(it.ex >= today && it.ex <= end) d.ex.push({ day: it.ex, perShare, est: it.est });
      if(it.payKnown && it.pay >= today && it.pay <= end) d.pay.push({ day: it.pay, perShare, ex: it.ex, est: it.pay !== payDay });
    }
    // Yahoo's own pay date stands for the projected one nearest to it (else it is one more)
    if(isDay(payDay) && payDay >= today && payDay <= end && !d.pay.some(x => x.day === payDay)){
      const half = 365 / (r.freq || 4) / 2;
      const near = d.pay.filter(x => x.est && Math.abs(dayNum(x.day) - dayNum(payDay)) < half).sort((a, b) => Math.abs(dayNum(a.day) - dayNum(payDay)) - Math.abs(dayNum(b.day) - dayNum(payDay)))[0];
      if(near){ near.day = payDay; near.est = false; if(near.ex > payDay) near.ex = null; }
      else d.pay.push({ ...announcedDividends({ quote: info.quote, summary: info.summary, today, end }).pay[0], perShare: r.perPayment });
    }
    d.ex.sort((a, b) => a.day < b.day ? -1 : 1);
    d.pay.sort((a, b) => a.day < b.day ? -1 : 1);
    out.set(r.sym, d);
  }
  return out;
}

/* ---------------- the calendar ---------------- */
const TYPE_ORDER = { earnings: 0, ex: 1, pay: 2 };
const SESSION_ORDER = { "before the open": 0, "": 1, "after the close": 2 };
export function eventOrder(a, b){
  if(a.day !== b.day) return a.day < b.day ? -1 : 1;
  return TYPE_ORDER[a.type] - TYPE_ORDER[b.type] || (SESSION_ORDER[a.session ?? ""] - SESSION_ORDER[b.session ?? ""]) || (a.sym < b.sym ? -1 : a.sym > b.sym ? 1 : 0);
}
/** Every event of `symbols` in the next `days` days, in order. infoOf(sym) -> {quote, summary, divs
    (a holding's dividend history, else null), splits, price, type (earningsEvent)}; `book` / `txs` the
    portfolio's (all accounts); `owedOnly` (a Set): symbols listed only for what is still owed on them
    (soldRecently's that are in no watchlist). Each event: {id, type "earnings" | "ex" | "pay", sym,
    name, day, days (from today), est, held, ...earnings: session, endDay, eps; dividends: perShare,
    annual, ex, shares (those that receive it), cash, currency}. */
export function buildCalendar({ symbols, book = null, txs = [], infoOf, owedOnly = null, now = Date.now(), days = CAL_DAYS, today = marketToday(now) }){
  const end = plusDays(today, days), events = [];
  const shares = new Map((book?.positions || []).map(p => [p.sym, p.shares]));
  const sorted = sortTxs(txs), traded = new Set(sorted.map(t => t.symbol));
  const memo = new Map(), info = s => { let x = memo.get(s); if(!x) memo.set(s, x = infoOf(s) || {}); return x; };
  const proj = projectedDividends({ book, txs, infoOf: info, priceOf: s => info(s).price ?? null, today, end });
  // the shares that receive the dividend of ex-date `ex`: what is held now while it is still to come;
  // from that day on those of its open (fix round 1: the day itself too; a trade on it changes nothing)
  const entitled = (sym, ex) => !ex || ex > today ? shares.get(sym) ?? 0 : traded.has(sym) ? sharesBefore(sorted, sym, ex) : 0;
  for(const sym of symbols){
    const x = info(sym), held = shares.has(sym), q = x.quote || null;
    const base = { sym, name: String(q?.shortName || q?.longName || ""), held };
    const e = earningsEvent({ sym, quote: q, summary: x.summary || null, type: x.type || null, now, today, end });
    if(e) events.push({ ...base, ...e });
    const d = proj.get(sym) || announcedDividends({ quote: q, summary: x.summary || null, price: x.price ?? null, today, end });
    const dated = { ...base, currency: String(q?.currency || "USD"), annual: d.annual };
    for(const v of d.ex){
      const n = entitled(sym, v.day);
      events.push({ ...dated, id: `${sym}|ex|${v.day}`, type: "ex", day: v.day, est: !!v.est, perShare: v.perShare, ex: v.day,
                    shares: n, cash: cashOf(n, v.perShare) });
    }
    for(const v of d.pay){
      const n = entitled(sym, v.ex);
      events.push({ ...dated, id: `${sym}|pay|${v.day}`, type: "pay", day: v.day, est: !!v.est, perShare: v.perShare, ex: v.ex || null,
                    shares: n, cash: cashOf(n, v.perShare) });
    }
  }
  const seen = new Set(), out = [];
  for(const e of events.sort(eventOrder)){
    if(seen.has(e.id) || (owedOnly?.has(e.sym) && !isMine(e))) continue;
    seen.add(e.id); out.push({ ...e, days: dayNum(e.day) - dayNum(today) });
  }
  return { today, end, days, events: out };
}
const cashOf = (n, per) => n > 0 && pos(per) ? Math.round(n * per * 100) / 100 : null;
/** A holding's event: held now, or a dividend owed on shares held at its ex-date and sold since. */
export const isMine = e => e.held || e.cash > 0;
/** The symbols not held any more of which shares were sold in the last PAY_LAG_MAX days: a dividend
    that went ex before the sale may still be paid on them (no pay date is further from its ex-date). */
export function soldRecently(txs, book, today){
  const held = new Set((book?.positions || []).map(p => p.sym)), since = plusDays(today, -PAY_LAG_MAX), out = new Set();
  for(const t of txs || []){
    const k = K(t?.symbol);
    if(k && t.type === "sell" && isDay(t.date) && t.date >= since && !held.has(k)) out.add(k);
  }
  return [...out];
}
/** The newer of a holding's two dividend histories (fix round 1): `full` (item 14 / 28's whole daily
    history, {divs, splits, at (when Yahoo sent it, ms; 0: not known)}) and `copy` (the calendar's own
    two years), each may be null. While the copy is not newer, the full one; else the copy's days with
    the full one's before them (a split since the full one came changed the basis of its amounts: the
    copy alone). Neither: null. */
export function newerHistory(full, copy){
  if(!full || !copy) return full || copy || null;
  if(!(copy.at > full.at) || !copy.divs.length) return full;
  if(copy.splits.some(s => !full.splits.some(x => x.day === s.day))) return copy;
  return { divs: [...full.divs.filter(d => d.day < copy.divs[0].day), ...copy.divs], splits: full.splits, at: copy.at };
}
/** The filter chips: scope "all" | "held", earnings and dividends on or off. */
export const filterEvents = (events, { scope = "all", earnings = true, dividends = true } = {}) =>
  events.filter(e => (scope !== "held" || isMine(e)) && (e.type === "earnings" ? earnings : dividends));
/** The events of the next `n` days (today included): the badge. */
export const countWithin = (events, n = BADGE_DAYS) => events.filter(e => e.days >= 0 && e.days <= n).length;
/** [{day, days, when ("today" | "tomorrow" | "in 9 days"), words ("Wed, Dec 2"), items}] in order. */
export function groupByDay(events){
  const out = [];
  for(const e of events){
    let g = out[out.length - 1];
    if(!g || g.day !== e.day) out.push(g = { day: e.day, days: e.days, when: inDays(e.days), words: fmtDayKey(e.day), items: [] });
    g.items.push(e);
  }
  return out;
}

/* ---------------- words ---------------- */
export const TYPE_LETTER = { earnings: "E", ex: "D", pay: "P" };
export const TYPE_WORDS = { earnings: "Earnings", ex: "Ex-dividend", pay: "Dividend paid" };
const two = v => v.toFixed(2);
const cashWords = (v, currency) => String(currency || "USD").toUpperCase() === "USD" ? money(v, { fmt: (x, d) => fmtNum(x, d) }) : `${fmtNum(v, 2)} ${currency}`;
/** A row's words: {title ("Earnings after the close"), parts (what follows, " · " between), est,
    cash ("$53.00" | ""), tip (more detail, one sentence each), aria}. */
export function eventWords(e){
  const parts = [], tip = [];
  let title = TYPE_WORDS[e.type], cash = "";
  if(e.type === "earnings"){
    if(e.session) title += " " + e.session;
    if(e.endDay) parts.push(`by ${fmtDayKey(e.endDay)}`);
    if(e.eps) parts.push(`EPS est ${two(e.eps.avg)}`);
    tip.push(`Earnings ${fmtDayKey(e.day, { year: true })}${e.endDay ? ` to ${fmtDayKey(e.endDay, { year: true })}` : ""}${e.session ? `, ${e.session}` : ""}.`);
    if(e.eps) tip.push(`EPS estimate ${two(e.eps.avg)}${e.eps.low != null && e.eps.high != null ? ` (${two(e.eps.low)} to ${two(e.eps.high)})` : ""}.`);
    if(e.est) tip.push("The date is Yahoo's estimate; it is not announced yet.");
  } else {
    if(pos(e.perShare)) parts.push(`${shareMoney(e.perShare, e.currency)} a share`);
    else if(pos(e.annual)) parts.push(`${shareMoney(e.annual, e.currency)} a year`);
    if(e.cash != null){
      cash = cashWords(e.cash, e.currency);
      parts.push(`${e.type === "ex" && e.days > 0 ? "you would get" : "you get"} ${cash} (${trimNum(e.shares, 4)} sh)`);
    }
    tip.push(`${e.type === "ex" ? "Ex-dividend date" : "Dividend pay date"} ${fmtDayKey(e.day, { year: true })}.`);
    if(e.type === "ex" && e.cash != null) tip.push(`${e.days > 0 ? "The shares you hold would receive" : "The shares you held before today receive"} ${cash}.`);
    if(e.type === "pay" && e.ex) tip.push(`For the ex-dividend date ${fmtDayKey(e.ex, { year: true })}.`);
    if(e.type === "pay" && e.cash != null) tip.push(`${e.ex && dayNum(e.day) - e.days >= dayNum(e.ex) ? "The shares you held then receive" : "Your shares would receive"} ${cash}.`);
    if(e.est) tip.push("The date is projected from last year's payments; it is not announced yet.");
  }
  const name = e.name ? `${e.sym}, ${e.name}` : e.sym;
  const aria = `${name}: ${title[0].toLowerCase() + title.slice(1)}${e.est ? ", estimated date" : ""}${parts.length ? ", " + parts.join(", ") : ""}`;
  return { title, parts, est: !!e.est, cash, tip: tip.join(" "), aria };
}
/** The reminder "one day before" an event: {day (the trading day before it), ok, why} at `clock`
    ({today, minute}: alerts-model.js clockAt). */
export function reminderFor(e, clock){
  const day = tradingDayBefore(e.day);
  if(dayReached("date", day, clock)) return { day, ok: false, why: e.days <= 0 ? "It is today" : "The day before it has come" };
  return { day, ok: true, why: "" };
}
/** The note a reminder starts with. */
export function reminderNote(e){
  const w = eventWords({ ...e, cash: null });
  return [w.title + (e.est ? " (estimated date)" : ""), ...w.parts].join(" · ");
}
const NOTE_FORM = Object.fromEntries(Object.entries(TYPE_WORDS).map(([type, title]) => [type, new RegExp("^" + title + (type === "earnings"
  ? "( before the open| after the close)?( \\(estimated date\\))?( · by \\w{3}, \\w{3} \\d{1,2})?( · EPS est -?\\d+\\.\\d\\d)?"
  : "( \\(estimated date\\))?( · (\\$[\\d.]+|[\\d.]+ [A-Z]+) a (share|year))?") + "$")]));
/** Is `note` still exactly one reminderNote made for an event of this type (nothing added or changed)? */
export const isOwnNote = (note, type) => !!NOTE_FORM[type]?.test(String(note ?? "").trim());
/** Fix round 1: how far (days) an event can have moved for a reminder of its old day still to be its
    own: less than half the time between two of its kind (a monthly payer's dates are 4 weeks apart). */
export const MOVED_MAX = { earnings: 45, ex: 14, pay: 14 };
/** The enabled reminder of each event among `events` (the whole calendar, whatever the chips show):
    Map event id -> {alert (normalised), moved}. `moved`: the event the reminder names is no longer
    listed (its date moved, or the estimate gave way to the announced date); it stands on the nearest
    event of its symbol and kind at most MOVED_MAX days away that has none of its own. A reminder of a
    day before `today`, or of no event, is nobody's. */
export function remindersOf(events, alerts, today){
  const out = new Map(), left = [], ids = new Set((events || []).map(e => e.id));
  for(const raw of alerts || []){
    if(!isReminder(raw) || raw.enabled === false) continue;
    const a = normAlert(raw), { event, eventDay } = a.params;
    if(!event || !eventDay) continue;
    const id = `${a.symbol}|${event}|${eventDay}`;
    if(!ids.has(id)){ if(eventDay >= today) left.push(a); }
    else if(!out.has(id)) out.set(id, { alert: a, moved: false });
  }
  for(const a of left){
    const { event, eventDay } = a.params, far = e => Math.abs(dayNum(e.day) - dayNum(eventDay));
    const near = events.filter(e => e.sym === a.symbol && e.type === event && !out.has(e.id) && far(e) <= MOVED_MAX[event]).sort((x, y) => far(x) - far(y))[0];
    if(near) out.set(near.id, { alert: a, moved: true });
  }
  return out;
}

/** What an event's bell opens in item 30's dialog (openAlertDialog's argument; null: nothing, it is too
    late): the reminder it has (`have`, remindersOf's), to change it, with the new date filled in when it
    was made for the old one and the day before is still to come (fix round 2: and the note it started
    with written again, which spoke of the old date's session and estimate; a note the user wrote or
    added to stays); else a new one a day before. */
export function bellOpens(e, have, clock){
  const r = reminderFor(e, clock), about = { day: r.day, event: e.type, eventDay: e.day, est: e.est === true };
  if(have && !(have.moved && r.ok)) return { alert: have.alert };
  if(have) return { alert: have.alert, ...about, ...(isOwnNote(have.alert.note, e.type) ? { note: reminderNote(e) } : {}) };
  return r.ok ? { symbol: e.sym, kind: "date", ...about, note: reminderNote(e) } : null;
}

/* ---------------- what is kept on this device (cd.calendar) ----------------
   Held symbols (and the ones sold recently) only: {SYM: {at, ce, type, hAt, divs: [[day, amount]],
   splits: [[day, ratio]]}}: the trimmed summary Yahoo sent `at` (ms) and the quoteType known with it,
   the dividends of the last two years it sent `hAt`. So a reload asks nothing and the badge is right at
   once; never user data (userdata.js DEVICE_KEYS). */
const numField = (o, ks) => { const r = {}; for(const k of ks) if(fin(o?.[k])) r[k] = o[k]; return r; };
/** The fields of a quoteSummary answer the calendar (and the dividend model) reads. */
export function trimSummary(mods){
  const m = mods && typeof mods === "object" ? mods : {};
  const ce = m.calendarEvents && typeof m.calendarEvents === "object" ? m.calendarEvents : null, ee = ce?.earnings;
  return {
    calendarEvents: ce ? { ...numField(ce, ["exDividendDate", "dividendDate"]),
      ...(ee && typeof ee === "object" ? { earnings: { earningsDate: (Array.isArray(ee.earningsDate) ? ee.earningsDate : []).filter(fin).slice(0, 4),
        ...(typeof ee.isEarningsDateEstimate === "boolean" ? { isEarningsDateEstimate: ee.isEarningsDateEstimate } : {}),
        ...numField(ee, ["earningsAverage", "earningsLow", "earningsHigh"]) } } : {}) } : null,
    summaryDetail: numField(m.summaryDetail, ["exDividendDate", "dividendRate", "dividendYield", "trailingAnnualDividendRate"]),
    defaultKeyStatistics: numField(m.defaultKeyStatistics, ["lastDividendDate", "lastDividendValue"]),
  };
}
const pairs = a => (Array.isArray(a) ? a : []).filter(x => Array.isArray(x) && isDay(x[0]) && fin(x[1])).slice(-CAL_DIVS_KEPT);
/** The stored text as Map SYM -> entry (anything broken: left out). */
export function readStore(text, now = Date.now()){
  const out = new Map();
  let o = null;
  try{ o = JSON.parse(text || "null"); }catch{ o = null; }
  if(!o || o.v !== 1 || !o.s || typeof o.s !== "object") return out;
  for(const [k, e] of Object.entries(o.s)){
    if(!SYM_OK.test(k) || !e || typeof e !== "object") continue;
    out.set(K(k), { at: fin(e.at) && e.at <= now ? e.at : 0, ce: e.ce && typeof e.ce === "object" ? trimSummary(e.ce) : null, type: typeof e.type === "string" ? e.type.slice(0, 20) : null,
                    hAt: fin(e.hAt) && e.hAt <= now ? e.hAt : 0, divs: Array.isArray(e.divs) ? pairs(e.divs) : null, splits: pairs(e.splits) });
  }
  return out;
}
/** The text to store for the symbols `keep` of `entries`. */
export function storeText(entries, keep){
  const s = {};
  for(const k of keep) { const e = entries.get(k); if(e) s[k] = { at: e.at || 0, ce: e.ce || null, type: e.type || null, hAt: e.hAt || 0, divs: e.divs || null, splits: e.splits || [] }; }
  return JSON.stringify({ v: 1, s });
}
/** The entry's dividends and splits as item 29 reads them ([{day, amount}], [{day, ratio}]). */
export const entryDivs = e => e && e.divs ? e.divs.map(([day, amount]) => ({ day, amount })) : null;
export const entrySplits = e => e && e.splits ? e.splits.map(([day, ratio]) => ({ day, ratio })) : [];
/** What to ask next (one request at a time): {sym, what: "summary" | "history"} or null. Summaries
    first (stocks: an ETF's has no dates), then the dividend histories of the payers the app holds no
    fresh history of. `mine`: the held symbols, and those sold recently (`sold`, a Set: only a summary,
    and only while the quote names a pay date in the window). ctx: {now, quoteOf(sym) -> v7 quote |
    null (its type unknown: waits), hasHistory(sym), sold, noSummary (quoteSummary unavailable: no
    crumb)}. An entry's `none` / `hNone`: when Yahoo last said it has nothing (404). */
export function nextAsk(mine, entryOf, { now, quoteOf, hasHistory = () => false, sold = null, noSummary = false }){
  const due = (at, none, tried) => now - Math.max(at || 0, none || 0) >= CAL_MAX_AGE && now - (tried || 0) >= CAL_RETRY_MS;
  const today = marketToday(now), end = plusDays(today, CAL_DAYS);
  const owing = q => { const d = utcDay(q?.dividendDate); return isDay(d) && d >= today && d <= end; };
  if(!noSummary) for(const sym of mine){
    const e = entryOf(sym), q = quoteOf(sym);
    if(String(q?.quoteType || "").toUpperCase() !== "EQUITY" || (sold?.has(sym) && !owing(q))) continue;
    if(due(e?.at, e?.none, e?.tried)) return { sym, what: "summary" };
  }
  for(const sym of mine){
    const e = entryOf(sym), q = quoteOf(sym);
    if(q && !sold?.has(sym) && paysDividends(q) && !hasHistory(sym) && due(e?.hAt, e?.hNone, e?.hTried)) return { sym, what: "history" };
  }
  return null;
}
