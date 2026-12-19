/* ---------------- dividend income (item 29), pure: no DOM, no fetch ----------------
   What the Portfolio tab's "Dividend income" section shows, from data the app already holds:
   - the annual rate of each holding: Yahoo's forward rate (v7 quote / summaryDetail
     `dividendRate`), else its trailing rate (`trailingAnnualDividendRate`), else the last year's
     regular payments in the full daily history (item 14 / 28's cache, its chart
     `events.dividends`; the no-crumb case: historyRate), else Yahoo's yield × the price. Zero counts as
     missing (Yahoo sends trailingAnnualDividendRate 0 for SCHD since its 2024 split, checked
     2026-11-22, while its yield is 2.95%); a trailing rate more than TRAILING_STALE below the
     history's is stale and gives way to it (fix round 1: SPY 5.662 against 7.583).
   - projected annual income = shares × rate; portfolio yield = the priced payers' income over the
     market value of the priced positions; yield on cost = rate / average cost (all positions'
     income over all positions' cost for the portfolio).
   - the next 12 months by month: each holding's payment "slots" are its last `freq` regular
     ex-dates in the history (freq = payments a year from the median gap, events.js payFrequency;
     an extra dividend, over SPECIAL_DIV × the median amount and off the schedule, is not a slot), each moved on by whole
     years to its first payment in the window, at rate / freq a share, so the twelve bars add up to
     the projected annual income. A payment's month is its pay date: the slot plus the
     holding's pay lag, a whole number of years on (fix round 2, payOccurrence: in the same month
     every year, on a weekday of it), the lag read from Yahoo's pay date (quote / calendarEvents `dividendDate`, a
     date-only field at midnight UTC) and the ex-date it belongs to (the latest one at most
     PAY_LAG_MAX days before it); a slot whose real pay date the user's own dividend transaction
     gives (a broker's row on the pay date) keeps that lag (fix round 1, slotLags; without Yahoo's,
     the other slots take their median); with neither, the ex-date's month (said in the key). An announced next ex-date
     (calendarEvents.exDividendDate, today or later) replaces the projection nearest to it.
   - upcoming ex-dates: each payer's next one (announced, else projected: "est."), with what the
     current shares would receive.
   - past ex-dates (the last OFFER_DAYS days, specials included) on which an account held shares
     and no `dividend` transaction of that account and symbol records them: the cash it would
     have received (shares held at the ex-date's open, as traded, × the amount as paid: Yahoo's
     amounts are split-adjusted like its closes, so × portfolio-model.js tradedFactor; a
     transaction records the ex-date its note names, else the latest one on or before its date:
     matchDividends), offered as
     a transaction dated that dividend's own pay date when Yahoo gives it and it has passed
     (payPair's exact pair), else its ex-date (an estimated pay date is never written).
   Amounts are in the instrument's currency (the tab adds them as dollars, as item 28 does). */
import { dayNum, dayStr, addMonths } from "./metrics.js";
import { payFrequency, SPECIAL_DIV } from "./events.js";
import { createLedger, sortTxs, tradedFactor, isDay } from "./portfolio-model.js";

export const OFFER_DAYS = 365;
export const PAY_LAG_MAX = 75;
export const RECENT_N = 12;
export const MONTHS_AHEAD = 12;
/** Matching a recorded dividend to its ex-date (fix round 1, exDateFor): the latest ex-date on or
    before the transaction's date, at most PAY_LAG_MAX days earlier; with none, one at most
    MATCH_BEFORE days after it (a row dated a little early). */
export const MATCH_BEFORE = 5;
/** Fix round 1: Yahoo's trailing rate this far below the history's last year of regular payments
    is stale (SPY 5.662 against 7.583, 2026-11-22): the payments are used. Never the other way: a
    trailing rate above them may hold an extra dividend the history leaves out on purpose. */
export const TRAILING_STALE = 0.15;
/** Fix round 2, tests: how often the transactions were sorted (sortTxs) and a symbol's dividend
    transactions matched (one sort per dividendModel, one match per symbol). */
export const divStats = { sorts: 0, matches: 0 };
const sorted = txs => { divStats.sorts++; return sortTxs(txs); };
/** The app's own dividend transactions name their ex-date in the note (dividendTx). */
const NOTE_EX = /^Ex-date (\d{4}-\d{2}-\d{2})\b/;
export const RATE_WORDS = {
  forward: "Yahoo's forward rate",
  trailing: "Yahoo's trailing 12-month rate",
  history: "the last year's payments",
  yield: "Yahoo's yield × the price",
};
const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const EPS = 1e-9;
const fin = v => typeof v === "number" && Number.isFinite(v);
const pos = v => fin(v) && v > 0 ? v : null;
const K = s => String(s ?? "").trim().toUpperCase();
const median = xs => { const s = xs.filter(fin).sort((a, b) => a - b); return s.length ? s[s.length >> 1] : null; };
const plusDays = (day, n) => dayStr(dayNum(day) + n);
const round6 = v => Math.round(v * 1e6) / 1e6;
/** A date-only Yahoo field (midnight UTC, epoch seconds) as "YYYY-MM-DD". */
export const utcDay = ts => fin(ts) ? dayStr(Math.floor(ts / 86400)) : null;
/** "2026-11" -> "Nov" / "November 2026". */
export const monthShort = key => MONTH_SHORT[Number(String(key).slice(5, 7)) - 1] || "";
export const monthLong = key => `${MONTH_LONG[Number(String(key).slice(5, 7)) - 1] || ""} ${String(key).slice(0, 4)}`;

/** The dividends of a v8 chart answer's `events` as [{day, amount}] in day order (the day being
    the exchange-local ex-date, `dayOf(ts)`; amounts as Yahoo gives them: split-adjusted). */
export function dividendDays(events, dayOf){
  const dv = events && events.dividends && typeof events.dividends === "object" ? Object.values(events.dividends) : [];
  const out = [];
  for(const d of dv){
    if(!d || !fin(d.date) || !(fin(d.amount) && d.amount > 0)) continue;
    const day = dayOf(d.date);
    if(isDay(day)) out.push({ day, amount: d.amount });
  }
  return out.sort((a, b) => a.day < b.day ? -1 : a.day > b.day ? 1 : 0);
}
/** The regular payments among the last RECENT_N dividends: an extra one left out, that is one over
    SPECIAL_DIV times their median amount that is also off the payer's schedule (fix round 1: the
    schedule has no hole without it: the payments either side of it are at most 1.5 median gaps
    apart, or, first or last, it is under 0.75 of a gap from its neighbour; COST's specials between
    two regular ones). A large payment on the schedule is regular: DIA's quarterly ones among its
    monthly ones (June 2026: 1.405 against a median of 0.546) were left out, which made a slot up
    and left June without its payment. */
export function regularDivs(divs){
  const recent = (divs || []).filter(d => d && isDay(d.day) && pos(d.amount)).slice(-RECENT_N);
  const med = median(recent.map(d => d.amount));
  if(!med) return recent;
  const gap = medianGap(recent), at = i => dayNum(recent[i].day), last = recent.length - 1;
  return recent.filter((d, i) => {
    if(d.amount <= SPECIAL_DIV * med || gap == null) return true;
    const extra = i > 0 && i < last ? at(i + 1) - at(i - 1) <= 1.5 * gap
                                    : (i > 0 ? at(i) - at(i - 1) : at(1) - at(0)) < 0.75 * gap;
    return !extra;
  });
}
/** The median gap in days between the regular payments (null with fewer than two). */
export function medianGap(reg){
  const gaps = [];
  for(let i = 1; i < reg.length; i++) gaps.push(dayNum(reg[i].day) - dayNum(reg[i - 1].day));
  return median(gaps.slice(-8));
}
/** Payments a year (12, 4, 2 or 1): from the median gap; with one payment, the rate over its
    amount rounded to the nearest of them (else 1); null without a payment. */
export function paymentsPerYear(reg, rate = null){
  if(!reg || !reg.length) return null;
  const g = medianGap(reg);
  if(g != null) return payFrequency(g);
  const k = pos(rate) && pos(reg[reg.length - 1].amount) ? rate / reg[reg.length - 1].amount : null;
  if(k == null) return 1;
  return [1, 2, 4, 12].reduce((b, f) => Math.abs(Math.log(f / k)) < Math.abs(Math.log(b / k)) ? f : b, 1);
}
/** The last year's regular payments a share from the history: the last `freq` of them added up
    (fewer: their mean × freq), while the latest is not overdue (at most 1.5 gaps and a month
    old); null otherwise (no history, no payment, a dividend that stopped). */
export function historyRate(divs, today){
  if(!divs || !isDay(today)) return null;
  const reg = regularDivs(divs.filter(d => d && d.day <= today));
  const f = paymentsPerYear(reg);
  if(!f) return null;
  const last = reg[reg.length - 1];
  if(dayNum(today) - dayNum(last.day) > 365 / f * 1.5 + 31) return null;
  const use = reg.slice(-f), s = use.reduce((t, d) => t + d.amount, 0) * f / use.length;
  return s > EPS ? round6(s) : null;
}
/** The annual dividend a share: {rate, source} (RATE_WORDS) or null. `quote` the v7 quote (its
    dividendYield in percent), `summary` the quoteSummary modules (summaryDetail), `divs` the
    history's dividends (null: not loaded), `price` the live price, `today` "YYYY-MM-DD".
    Fix round 1: a trailing rate more than TRAILING_STALE below the history's (historyRate) gives
    way to it. */
export function annualRate({ quote = null, summary = null, divs = null, price = null, today } = {}){
  const q = quote || {}, sd = summary?.summaryDetail || {};
  let r = pos(q.dividendRate) ?? pos(sd.dividendRate);
  if(r != null) return { rate: r, source: "forward" };
  r = pos(q.trailingAnnualDividendRate) ?? pos(sd.trailingAnnualDividendRate);
  const h = historyRate(divs, today);
  if(r != null && !(h != null && r < h * (1 - TRAILING_STALE))) return { rate: r, source: "trailing" };
  if(h != null) return { rate: h, source: "history" };
  const y = pos(q.dividendYield) != null ? q.dividendYield / 100 : pos(sd.dividendYield);
  if(y != null && pos(price)) return { rate: round6(y * price), source: "yield" };
  return null;
}
/** A holding's payment slots: its last `freq` regular ex-dates (a short history is filled in
    12 / freq months apart before its first). */
export function yearSlots(reg, freq){
  if(!reg || !reg.length || !(freq > 0)) return [];
  const out = reg.slice(-freq).map(d => d.day);
  const step = Math.round(12 / freq);
  while(out.length < freq) out.unshift(addMonths(out[0], -step));
  return out;
}
/** A projected date on a weekday of its own month (ex-dates and pay dates are business days; last
    year's date a year on can be a weekend): a Saturday is the Friday before, a Sunday the Monday
    after, except where that would leave the month (fix round 2): a Saturday the 1st is Monday the
    3rd (KO pays on the 1st: Sat 2023-04-01 was paid Mon 04-03), a Sunday the month's last day the
    Friday before (a month-end payer's last business day: O's Fri 2027-04-30 a year on is Sun
    2028-04-30, so Fri 04-28; it was Mon 2028-05-01, out of the 12 months shown in May 2027). */
export function toWeekday(day){
  const n = dayNum(day), dow = ((n + 4) % 7 + 7) % 7;           // 1970-01-01 was a Thursday; 0 = Sunday
  if(dow !== 6 && dow !== 0) return day;
  const near = dayStr(dow === 6 ? n - 1 : n + 1);
  if(near.slice(0, 7) === String(day).slice(0, 7)) return near;
  return dayStr(dow === 6 ? n + 2 : n - 2);
}
/** Slot `s` in year `k` from it: itself (an ex-date in the history) or `k` years on (a weekday). */
export const occurrence = (s, k) => k === 0 ? s : toWeekday(addMonths(s, 12 * k));
/** The pay date of slot `s`'s payment `k` years on when it pays `L` days after the slot in its own
    year (fix round 2): k 0 is s + L (a real ex-date's pay date), later years are that date a whole
    number of years on, on a weekday of its month. So a slot pays in the same month every year and
    has exactly one payment in any 12 whole months (the bars add up to the income), and a learned
    pay date is projected as itself: KO's 2026-03-13 paid 2026-04-01 pays 2027-04-01 (it was the
    weekday-moved ex-date plus the lag: Fri 2027-03-12 + 19 = 03-31, March). L null: the ex-date. */
export const payOccurrence = (s, k, L) => L == null ? occurrence(s, k) : k === 0 ? plusDays(s, L) : toWeekday(addMonths(plusDays(s, L), 12 * k));
/** `day` moved on by whole years until it is on or after `from` ({day, years}). */
export function onOrAfter(day, from){
  let d = day, k = 0;
  while(d < from && k < 400) d = occurrence(day, ++k);
  return { day: d, years: k };
}
/** The pay lag in days: Yahoo's pay date `payDay` less the latest of `exDays` at most
    PAY_LAG_MAX days before it (null when none is). */
export function payLag(exDays, payDay){
  if(!isDay(payDay)) return null;
  const p = dayNum(payDay);
  let best = null;
  for(const e of exDays || []){
    if(!isDay(e)) continue;
    const d = p - dayNum(e);
    if(d >= 0 && d <= PAY_LAG_MAX && (best == null || d < best)) best = d;
  }
  return best;
}
/** Yahoo's pay date `payDay` and the ex-date it pays: {lag, exact: {ex, pay} | null}.
    exact: a real ex-date (in the history, or announced) at most PAY_LAG_MAX days and less than one
    gap between payments (`gap` days) before it: no other payment can lie between, so that dividend
    is paid that day (AAPL ex 2026-11-12, paid 2026-11-16; MSFT ex 2026-11-19, paid 2026-12-10).
    Else the lag to the projected next ex-date `projected` (an estimate: a monthly payer's next pay
    date is weeks after its last real ex-date, which a later one pays). lag null when neither pairs. */
export function payPair(exDays, payDay, { gap = null, projected = null } = {}){
  if(!isDay(payDay)) return { lag: null, exact: null };
  const lim = Math.min(PAY_LAG_MAX, gap != null ? gap - 1 : PAY_LAG_MAX);
  const real = payLag(exDays, payDay);
  if(real != null && real <= lim) return { lag: real, exact: { ex: plusDays(payDay, -real), pay: payDay } };
  const est = payLag(projected ? [projected] : [], payDay);
  return { lag: est, exact: null };
}
/** The payments of one holding in the window [from, from + months) ("YYYY-MM-01"): each slot's
    first occurrence (by whole years) whose pay date (payOccurrence: the slot's pay date in its
    own year a whole number of years on; the ex-date without a lag) is in it, at `perShare`.
    `announced` (an ex-date "YYYY-MM-DD" or null) replaces the occurrence nearest to it. `lags`
    (fix round 1: {slot: days after the slot}, slotLags) gives a slot a lag of its own; the others
    take `lag`. The announced date takes `announcedLag` (Yahoo's pay date pairs it), else the lag
    of the slot it replaces. [{ex, pay, perShare, est (a projected date), payKnown}] by pay date. */
export function projectPayments(slots, { perShare, lag = null, lags = null, from, months = MONTHS_AHEAD, announced = null, announcedLag = null }){
  const end = addMonths(from, months);
  const lagOf = s => lags && fin(lags[s]) ? lags[s] : lag;
  const out = [];
  for(const s of slots || []){
    const own = lagOf(s);
    let k = 0;
    while(payOccurrence(s, k, own) < from && k < 400) k++;
    const ex = occurrence(s, k), pay = payOccurrence(s, k, own);
    out.push({ slot: s, ex, pay: pay < ex ? ex : pay, perShare, est: k > 0, payKnown: own != null });
  }
  if(isDay(announced) && out.length){
    let bi = 0;
    out.forEach((x, i) => { if(Math.abs(dayNum(x.ex) - dayNum(announced)) < Math.abs(dayNum(out[bi].ex) - dayNum(announced))) bi = i; });
    const own = announcedLag ?? lagOf(out[bi].slot);
    out[bi] = { ex: announced, pay: plusDays(announced, own ?? 0), perShare, est: false, payKnown: own != null };
  }
  return out.map(({ slot, ...x }) => x).filter(x => x.pay >= from && x.pay < end).sort((a, b) => a.pay < b.pay ? -1 : a.pay > b.pay ? 1 : 0);
}
/** A holding's next ex-date on or after `today`: the announced one, else the slots' soonest
    occurrence ({ex, est}); null without either. */
export function nextExDate(slots, today, announced = null){
  if(isDay(announced) && announced >= today) return { ex: announced, est: false };
  let best = null;
  for(const s of slots || []){
    const o = onOrAfter(s, today);
    if(!best || o.day < best.ex) best = { ex: o.day, est: o.years > 0 };
  }
  return best;
}
/** The 12 month keys from `today`'s month ("2026-11", …). */
export function monthKeys(today, n = MONTHS_AHEAD){
  const first = String(today).slice(0, 7) + "-01", out = [];
  for(let i = 0; i < n; i++) out.push(addMonths(first, i).slice(0, 7));
  return out;
}

/* ---------------- past ex-dates and the transactions that record them ---------------- */
/** The ex-date a dividend transaction dated `day` records, among `exDays` (sorted "YYYY-MM-DD",
    the symbol's ex-dates up to today): the latest on or before it at most PAY_LAG_MAX days
    earlier (a dividend is paid on or after its ex-date and, for every US payer, before the next
    one: so any pay lag shorter than the gap between payments, known or not: DIA's ~3 weeks on a
    monthly gap, SPY's 46-47 days on a quarterly one); with none, one at most MATCH_BEFORE days
    after it (a row dated a little early); else null. Fix round 1 (was a window from each ex-date
    to its expected pay date + half a gap, oldest first: a lag over half a gap matched nothing, and
    a monthly payer's window reached the next ex-date). */
export function exDateFor(exDays, day){
  if(!isDay(day)) return null;
  const xs = exDays || [];
  // fix round 2: a binary search (the full history of a monthly payer holds hundreds of ex-dates)
  let lo = 0, hi = xs.length;
  while(lo < hi){ const mid = (lo + hi) >> 1; if(xs[mid] <= day) lo = mid + 1; else hi = mid; }
  const prev = lo > 0 ? xs[lo - 1] : null, next = lo < xs.length ? xs[lo] : null;
  const n = dayNum(day);
  if(prev && n - dayNum(prev) <= PAY_LAG_MAX) return prev;
  if(next && dayNum(next) - n <= MATCH_BEFORE) return next;
  return null;
}
/** The ex-dates of `divs` up to `today`, sorted and unique. */
const exDaysOf = (divs, today) => [...new Set((divs || []).filter(d => d && isDay(d.day) && (!today || d.day <= today)).map(d => d.day))].sort();
/** The ex-date a transaction's note names ("Ex-date YYYY-MM-DD": the app's own, dividendTx), or null. */
const namedEx = t => { const m = NOTE_EX.exec(String(t?.note || "").trim()); return m ? m[1] : null; };
/** The ex-date the note names when it is one of `known` and the transaction's date is near it
    (MATCH_BEFORE days before .. PAY_LAG_MAX after; a date far from it is matched by its date). */
function noteEx(t, known){
  const ex = namedEx(t);
  if(!ex || !known.has(ex)) return null;
  const d = dayNum(t.date) - dayNum(ex);
  return d < -MATCH_BEFORE || d > PAY_LAG_MAX ? null : ex;
}
/** Group sorted transactions (sortTxs) by symbol: Map sym -> [tx] (fix round 2: dividendModel
    sorts once, not three times per symbol). */
function bySymbol(list){
  const m = new Map();
  for(const t of list){ if(!t.symbol) continue; let l = m.get(t.symbol); if(!l) m.set(t.symbol, l = []); l.push(t); }
  return m;
}
/** matchDividends' work on one symbol's sorted dividend transactions `recs` and its ex-dates:
    {got: Map account -> Map(ex -> tx), left: Map account -> [{ex, tx}]}, `left` holding the
    transactions that record an ex-date another one already records (fix round 2: doublesOf). */
function matchSorted(recs, exDays, accounts){
  divStats.matches++;
  const known = new Set(exDays), got = new Map(), left = new Map();
  for(const a of accounts){
    const mine = recs.filter(t => (t.account || "") === a), g = new Map(), used = new Set(), l = [];
    for(const t of mine){
      const ex = noteEx(t, known);
      if(!ex || g.has(ex)) continue;
      g.set(ex, t); used.add(t);
    }
    for(const t of mine){
      if(used.has(t)) continue;
      const ex = exDateFor(exDays, t.date);
      if(!ex) continue;
      if(g.has(ex)) l.push({ ex, tx: t }); else { g.set(ex, t); used.add(t); }
    }
    got.set(a, g); left.set(a, l);
  }
  return { got, left };
}
/** The dividend transactions of `sym` matched to the ex-dates they record, per account: Map
    account -> Map(ex -> transaction). One transaction records one ex-date and an ex-date takes one
    transaction (a second one for it is left over, never moved onto another ex-date). First every
    transaction whose note names its ex-date ("Ex-date YYYY-MM-DD": the one-click Add's, dated
    that ex-date or Yahoo's exact pay date) takes that one, then the rest, in date order, take
    exDateFor their date. `divs` every dividend of the history (specials too). */
export function matchDividends(txs, sym, divs, { accounts = [], today = null } = {}){
  const S = K(sym);
  return matchSorted(sorted(txs).filter(t => t.symbol === S && t.type === "dividend"), exDaysOf(divs, today), accounts).got;
}
/** Fix round 2: the dividends recorded twice. An ex-date that a dividend added here (its note
    names that ex-date: the one-click Add or its ✎ form) and another transaction of the same
    account both record: the one added here is counted twice in Received (a broker's CSV imported
    later holds the same dividend on its pay date). Two broker rows for one ex-date are not
    doubles (a qualified and a non-qualified part of one payment). `match` = matchSorted's answer.
    [{sym, account, ex, tx (the one to remove: the one added here; of two added here, the later),
    others: [tx] (what else records it)}]. */
function doublesOf(sym, match){
  const out = [];
  for(const [a, l] of match.left){
    const byEx = new Map();
    for(const { ex, tx } of l){ let g = byEx.get(ex); if(!g) byEx.set(ex, g = [match.got.get(a).get(ex)]); g.push(tx); }
    for(const [ex, group] of byEx){
      const app = group.filter(t => namedEx(t) === ex);
      if(!app.length) continue;
      const extra = group.some(t => namedEx(t) !== ex) ? app : app.slice(1);
      for(const tx of extra) out.push({ sym, account: a, ex, tx, others: group.filter(t => t !== tx) });
    }
  }
  return out;
}
/** Fix round 2, the import preview (portfolio-forms.js): for each `incoming` transaction, null or
    {ex, by} when it is a dividend whose ex-date (the one its note names, else exDateFor its date)
    a dividend added here (`by`, its note naming that ex-date) of the same account and symbol in
    `existing` already records: the same dividend, which importing would count twice (the
    one-click Add records a past ex-date, often before it is paid; the broker's next export has it
    on its pay date). `divsOf(sym)` the history's dividends ([{day, amount}], null while not in:
    nothing is said). Final audit A3: `replace` is true when the row is the broker's (its note does not
    name the ex-date): the row is the real receipt (its pay date, and its amount: net of a withholding,
    another share count), so importing the row replaces the one added here (dated its ex-date when the
    pay date was not known or still to come: in another month, or year, its income was in the wrong
    one); fix round 1: in the same month too (before, the one added here stood there and hid the
    receipt's day and amount). A row that is the app's own (its note names the ex-date: an export of
    these records) is not imported (Recorded), as before. */
export function recordedBefore(existing, incoming, divsOf, { today = null } = {}){
  const list = incoming || [], out = list.map(() => null), want = new Map();
  list.forEach((t, i) => { if(t && t.type === "dividend" && t.symbol && isDay(t.date)){ const s = K(t.symbol); let l = want.get(s); if(!l) want.set(s, l = []); l.push(i); } });
  if(!want.size) return out;
  const groups = bySymbol(sorted(existing));
  for(const [s, idx] of want){
    const divs = divsOf(s);
    if(!divs || !divs.length) continue;
    const exDays = exDaysOf(divs, today), known = new Set(exDays);
    const accounts = [...new Set(idx.map(i => list[i].account || ""))];
    const { got } = matchSorted((groups.get(s) || []).filter(t => t.type === "dividend"), exDays, accounts);
    for(const i of idx){
      const t = list[i], ex = noteEx(t, known) ?? exDateFor(exDays, t.date);
      const by = ex ? got.get(t.account || "")?.get(ex) : null;
      if(by && namedEx(by) === ex) out[i] = { ex, by, replace: namedEx(t) !== ex };
    }
  }
  return out;
}
/** Fix round 1: each slot's own pay lag where a real pay date of that dividend is known: the
    dividend transactions matched to it (matchDividends' Map) dated after the ex-date, at most
    PAY_LAG_MAX days (a broker's row is dated the pay date; one dated the ex-date itself says
    nothing: the one-click Add writes the ex-date when Yahoo gives no pay date). KO pays 16-19
    days after three of its ex-dates and 14 after December's, which is all Yahoo's one pay date
    tells. {slot: days} (the median when accounts differ). */
export function slotLags(slots, matched){
  const out = {};
  for(const s of slots || []){
    const ls = [];
    for(const m of matched?.values?.() || []){
      const t = m.get(s);
      const d = t ? dayNum(t.date) - dayNum(s) : 0;
      if(d > 0 && d <= PAY_LAG_MAX) ls.push(d);
    }
    if(ls.length) out[s] = median(ls);
  }
  return out;
}
/** The dividends of `sym` that accounts held shares for, ex-date in [since, today]:
    [{sym, account, ex, shares (held at the ex-date's open, as traded), perShare (as paid),
    amount, payDay (expected: ex + lag, null without a lag), paid (Yahoo's own pay date of that
    dividend, payPair's `exact`, or null), date (the transaction's: `paid` when it is not after
    today, else the ex-date: an estimated pay date is never written), recorded (the id of the
    dividend transaction matchDividends gives it, or null), unpaid (fix round 2: its pay date,
    exact or expected, is after today: the broker's next export will hold it)}], oldest first.
    `accounts`: the account ids to look at. `divs` every dividend (specials too: they are paid);
    `splits` the history's [{day, ratio}]. */
export function pastDividends(txs, sym, divs, { splits = [], accounts = [], since, today, lag = null, exact = null } = {}){
  const S = K(sym);
  const own = sorted(txs).filter(t => t.symbol === S);
  return pastOf(own, S, divs, { splits, accounts, since, today, lag, exact },
                matchSorted(own.filter(t => t.type === "dividend"), exDaysOf(divs, today), accounts).got);
}
/** pastDividends on the symbol's own sorted transactions `own`, `matched` matchSorted's `got`. */
function pastOf(own, S, divs, { splits = [], accounts = [], since, today, lag = null, exact = null }, matched){
  const trades = own.filter(t => t.type === "buy" || t.type === "sell" || t.type === "split");
  const L = createLedger();
  let ti = 0;
  const out = [];
  for(const d of divs || []){
    if(!d || !isDay(d.day) || d.day > today) continue;
    // the shares at the ex-date's open: trades before it, and a split on it (it opens split)
    while(ti < trades.length && (trades[ti].date < d.day || (trades[ti].type === "split" && trades[ti].date === d.day))) L.apply(trades[ti++]);
    if(d.day < since) continue;
    const perShare = round6(d.amount * tradedFactor(splits, d.day));
    for(const a of accounts){
      const sh = L.shares(S, a);
      if(!(sh > EPS)) continue;
      const payDay = lag != null ? plusDays(d.day, lag) : null;
      const paid = exact && exact.ex === d.day ? exact.pay : null;
      const due = paid ?? payDay;
      out.push({ sym: S, account: a, ex: d.day, shares: Math.round(sh * 1e9) / 1e9, perShare, amount: Math.round(sh * perShare * 100) / 100,
                 payDay, paid, date: paid && paid <= today ? paid : d.day, recorded: null, unpaid: !!due && due > today });
    }
  }
  // the dividend transactions that record them (fix round 1: matchDividends)
  for(const c of out){ const t = matched.get(c.account)?.get(c.ex); if(t) c.recorded = t.id; }
  return out;
}
/** The transaction that records `c` (pastDividends' entry): cash = shares × the amount as paid. */
export function dividendTx(c){
  return { date: c.date, type: "dividend", symbol: c.sym, qty: c.shares, price: c.perShare, fees: 0, account: c.account,
           note: `Ex-date ${c.ex}` };
}

/* ---------------- the section ---------------- */
/** Everything the section shows.
    book: portfolio-model.js buildBook (one account or all); txs: the transactions of the same
    filter; accountIds: the account ids of the filter; infoOf(sym) -> {divs ([{day, amount}] or
    null while the history is not in), splits, quote, summary} | null; priceOf(sym) -> number | null;
    today "YYYY-MM-DD"; year "2026".
    Returns {rows (payers by income, largest first: {sym, shares, rate, source, freq, perPayment,
    income, price, yield, yoc, avgCost, lag (Yahoo's pay date's), lags ({slot: days}: each slot's
    own, fix round 1), lagsKnown (every slot has one), exact (payPair's), next: {ex, est, pay,
    payKnown, payExact, perShare, amount} | null, received}), pending: [sym] (no rate yet: the quote and
    the history still coming), nonPayers: [sym], noDates: [sym] (a rate but no payment dates yet),
    summary: {income, yield, yoc, value, cost, receivedYTD, receivedAll, next12, payers}, months:
    [{key, total, items: [{sym, ex, pay, shares, perShare, amount, est, payKnown, payExact}]}],
    upcoming (by ex-date), unrecorded (pastDividends' entries no transaction records, newest
    first), pastCount (all of them, recorded too), lagKnown (every dated payer's slots have a lag),
    doubles (fix round 2: doublesOf's entries, newest ex-date first)}. Rows also carry baseLag (the
    lag of a slot without its own: Yahoo's, else the median of the slots'). */
export function dividendModel({ book, txs = [], accountIds = [], infoOf = () => null, priceOf = () => null, today, year = null }){
  const positions = book?.positions || [];
  const keys = monthKeys(today);
  const from = keys[0] + "-01";
  const months = keys.map(key => ({ key, total: 0, items: [] }));
  const rows = [], pending = [], nonPayers = [], noDates = [];
  let value = 0, cost = 0, incomePriced = 0, income = 0;
  // fix round 2: the transactions sorted once and grouped by symbol, each symbol's dividend
  // transactions matched once (its slots' lags, its past ex-dates and its doubles all use it):
  // was three sorts of every transaction per held symbol on every repaint (2.5x the first commit)
  const groups = bySymbol(sorted(txs)), memo = new Map();
  const symData = (s, divs) => {
    let d = memo.get(s);
    if(!d){
      const own = groups.get(s) || [], have = new Set(own.map(t => t.account || ""));
      const accounts = accountIds.filter(a => have.has(a));
      d = { own, accounts, match: matchSorted(own.filter(t => t.type === "dividend"), exDaysOf(divs, today), accounts) };
      memo.set(s, d);
    }
    return d;
  };
  for(const p of positions){
    cost += p.cost;
    const info = infoOf(p.sym) || {};
    const price = priceOf(p.sym);
    if(fin(price)) value += p.shares * price;
    const r = annualRate({ quote: info.quote, summary: info.summary, divs: info.divs, price, today });
    if(!r){ (info.divs == null && !info.quote ? pending : nonPayers).push(p.sym); continue; }
    const reg = regularDivs(info.divs || []);
    const freq = paymentsPerYear(reg, r.rate);
    const slots = yearSlots(reg, freq);
    const ce = info.summary?.calendarEvents || {}, sd = info.summary?.summaryDetail || {};
    const annEx = utcDay(ce.exDividendDate ?? sd.exDividendDate);
    const announced = annEx && annEx >= today ? annEx : null;
    const payDay = utcDay(info.quote?.dividendDate ?? ce.dividendDate);
    // the lag: Yahoo's pay date against the ex-date it pays (a real one: exact; else the projected next)
    const nx0 = nextExDate(slots, today, announced);
    const pp = payPair([...reg.map(d => d.day), ...(announced ? [announced] : [])], payDay,
                       { gap: medianGap(reg), projected: nx0 && nx0.est ? nx0.ex : null });
    const lag = pp.lag, exact = pp.exact;
    // fix round 1: a slot's own lag where the user's dividend transactions give its real pay date
    // (slotLags); Yahoo's pay date stays the lag of the payment it pairs (exact, or the projected next)
    const lags = slotLags(slots, symData(p.sym, info.divs || []).match.got);
    // the slot the next ex-date is a year on from (the announced date: the one nearest to it)
    const nxSlot = !nx0 || !slots.length ? null : announced
      ? slots.reduce((b, s) => Math.abs(dayNum(onOrAfter(s, today).day) - dayNum(announced)) < Math.abs(dayNum(onOrAfter(b, today).day) - dayNum(announced)) ? s : b)
      : slots.find(s => onOrAfter(s, today).day === nx0.ex) ?? null;
    const ySlot = exact ? (slots.includes(exact.ex) ? exact.ex : null) : nx0 && nx0.est && !announced ? nxSlot : null;
    // fix round 2: a slot's lag counts from the slot in its own year (payOccurrence), so Yahoo's pay
    // date paired with a projection k years on is moved back k years first (O: the projected Fri
    // 2026-11-27 is Sat 11-28 a year on from 2025-11-28; paid 2026-12-15 = 2025-12-15 + a year,
    // 17 days after the slot, though 18 after the weekday it moved to)
    if(lag != null && ySlot){
      const yrs = exact ? 0 : onOrAfter(ySlot, today).years;
      lags[ySlot] = Math.max(0, dayNum(addMonths(payDay, -12 * yrs)) - dayNum(ySlot));
    }
    // without a pay date from Yahoo (ETFs) the other slots take the median of the slots' own lags
    const learned = Object.values(lags);
    const base = lag ?? (learned.length ? median(learned) : null);
    const lagOf = s => s != null && fin(lags[s]) ? lags[s] : base;
    const perPayment = freq ? r.rate / freq : null;
    const inc = p.shares * r.rate;
    income += inc;
    if(fin(price)) incomePriced += inc;
    let next = null;
    if(nx0 && perPayment != null){
      // an announced ex-date pays its own lag after it; a projected one as the bars do (fix round 2)
      const nl = announced && lag != null ? lag : lagOf(nxSlot);
      let pay = nl == null ? null : announced || !nxSlot ? plusDays(nx0.ex, nl) : payOccurrence(nxSlot, onOrAfter(nxSlot, today).years, nl);
      if(pay && pay < nx0.ex) pay = nx0.ex;
      next = { ex: nx0.ex, est: nx0.est, pay, payKnown: nl != null, payExact: !!exact && exact.ex === nx0.ex, perShare: perPayment, amount: p.shares * perPayment };
    }
    if(slots.length && perPayment != null){
      for(const x of projectPayments(slots, { perShare: perPayment, lag: base, lags, from, announced, announcedLag: lag })){
        const m = months.find(mm => mm.key === x.pay.slice(0, 7));
        if(!m) continue;
        const amount = p.shares * x.perShare;
        m.items.push({ sym: p.sym, ex: x.ex, pay: x.pay, shares: p.shares, perShare: x.perShare, amount, est: x.est, payKnown: x.payKnown,
                       payExact: !!exact && exact.ex === x.ex });
        m.total += amount;
      }
    } else noDates.push(p.sym);
    rows.push({ sym: p.sym, shares: p.shares, rate: r.rate, source: r.source, freq, perPayment, income: inc, price: fin(price) ? price : null,
                yield: fin(price) && price > 0 ? r.rate / price : null, yoc: p.avgCost > 0 ? r.rate / p.avgCost : null, avgCost: p.avgCost,
                lag, lags, baseLag: base, lagsKnown: slots.length > 0 && slots.every(s => lagOf(s) != null), exact, next, received: p.dividends || 0 });
  }
  rows.sort((a, b) => b.income - a.income || (a.sym < b.sym ? -1 : 1));
  for(const m of months) m.items.sort((a, b) => a.pay < b.pay ? -1 : a.pay > b.pay ? 1 : a.sym < b.sym ? -1 : 1);
  const upcoming = rows.filter(r => r.next && dayNum(r.next.ex) - dayNum(today) <= 366)
    .map(r => ({ sym: r.sym, ...r.next, shares: r.shares }))
    .sort((a, b) => a.ex < b.ex ? -1 : a.ex > b.ex ? 1 : a.sym < b.sym ? -1 : 1);
  // past ex-dates not recorded: every symbol bought in the filter (closed positions too)
  const since = plusDays(today, -OFFER_DAYS);
  const unrecorded = [], doubles = [];
  let pastCount = 0;
  for(const [s, own] of groups){
    const info = infoOf(s);
    if(!info || !info.divs || !info.divs.length) continue;
    const d = symData(s, info.divs);
    // fix round 2: a dividend recorded twice (the one-click Add, then the broker's row)
    doubles.push(...doublesOf(s, d.match));
    if(!own.some(t => t.type === "buy")) continue;              // every symbol bought in the filter (closed positions too)
    const reg = regularDivs(info.divs);
    const row = rows.find(r => r.sym === s);
    // the expected pay date (to say "not paid yet"): Yahoo's lag, else the one the user's records give
    const pp = row ? { lag: row.lag ?? row.baseLag, exact: row.exact }
                   : payPair(reg.map(x => x.day), utcDay(info.quote?.dividendDate ?? info.summary?.calendarEvents?.dividendDate), { gap: medianGap(reg) });
    for(const c of pastOf(own, s, info.divs, { splits: info.splits || [], accounts: d.accounts, since, today, lag: pp.lag, exact: pp.exact }, d.match.got)){
      pastCount++;
      if(!c.recorded) unrecorded.push(c);
    }
  }
  unrecorded.sort((a, b) => a.ex > b.ex ? -1 : a.ex < b.ex ? 1 : a.sym < b.sym ? -1 : a.sym > b.sym ? 1 : a.account < b.account ? -1 : 1);
  doubles.sort((a, b) => a.ex > b.ex ? -1 : a.ex < b.ex ? 1 : a.sym < b.sym ? -1 : a.sym > b.sym ? 1 : a.tx.date < b.tx.date ? -1 : 1);
  let ytd = 0, all = 0;
  for(const d of book?.dividends || []){ all += d.amount; if(year && d.date.slice(0, 4) === String(year)) ytd += d.amount; }
  const next12 = months.reduce((s, m) => s + m.total, 0);
  const dated = rows.filter(r => !noDates.includes(r.sym));
  return { rows, pending, nonPayers, noDates, months, upcoming, unrecorded, pastCount, doubles,
           lagKnown: dated.length > 0 && dated.every(r => r.lagsKnown),
           summary: { income, yield: value > 0 ? incomePriced / value : null, yoc: cost > 0 ? income / cost : null, value, cost,
                      receivedYTD: ytd, receivedAll: all, next12, payers: rows.length } };
}
/** The bars' heights in % of the tallest month (0 for an empty month). */
export const barHeights = months => { const mx = Math.max(0, ...months.map(m => m.total)); return months.map(m => mx > 0 ? m.total / mx * 100 : 0); };
