/* ---------------- the portfolio (item 28), pure: no DOM, no fetch ----------------
   Transactions are the only thing stored (schema-2 `portfolio.transactions`, item 10's document on
   disk); positions, lots, cash, realised gains, the equity curve and its returns are derived here.
   A transaction is {id, date "YYYY-MM-DD", symbol, type, qty, price, fees, account, note}:
     buy / sell   qty shares at `price` each; `fees` added to the cost of a buy, taken from the
                  proceeds of a sell
     dividend     cash received: qty × price when qty > 0 (shares × per share), else `price` is the
                  amount; `fees` = tax withheld (taken off)
     split        qty = new shares per old share (4 for 4:1, 0.5 for 1:2); every open lot of the
                  symbol in that account gets qty × ratio, its cost unchanged
     deposit /    `price` is the amount (qty 0), `fees` taken off
     withdrawal
   Rules:
   - FIFO lots per account and symbol. A sell takes the oldest shares first; its proceeds are shared
     out by share, so each lot's gain is its share of the proceeds less its cost (fees included).
     A gain is long-term when the sale is after the lot's one-year anniversary (a one-year holding
     period; TAX_NOTE: informational, not tax advice). A sell of more than was held is matched as
     far as it goes and flagged (no short positions).
   - Cash per account: deposits, sells and dividends add to it, buys, withdrawals and fees take from
     it. A buy for more than the cash recorded counts the shortfall as money paid in on that day
     (an "implicit deposit"), so an account kept as buys and sells only never shows negative cash,
     and its cash flows (for the time-weighted and money-weighted returns and the benchmark) are
     the money that went in.
   - Within one day: splits first (the ex-date's open), then deposits, buys, sells, dividends,
     withdrawals, each in the order entered.
   - The day change of a position is shares × the day change of one share (the v7 quote's change,
     or the price less the price over 1 + its percent); the portfolio's is their sum.
   - Yahoo's daily closes are split-adjusted (checked 2026-11-22: AAPL closed 124.81 on 2020-08-28 in
     the answer, 499.23 as traded, before its 4:1 split of 2020-08-31), so the equity curve turns
     them back into prices as traded with the answer's split events (asTraded) before multiplying
     by the shares the transactions give, which are as traded too.
   CSV import: parseCsv (comma, semicolon or tab; quotes), guessMapping (column names), mapRows
   (each row to a transaction or a reason it was skipped) and markDuplicates (a row equal to one
   already stored, counted as a multiset, is a duplicate: importing the same file twice adds
   nothing the second time). The file's text is data: it is never put into HTML. */
import { dayNum, dayStr, addMonths } from "./metrics.js";

export const TX_TYPES = ["buy", "sell", "dividend", "split", "deposit", "withdrawal"];
export const TX_LABEL = { buy: "Buy", sell: "Sell", dividend: "Dividend", split: "Split", deposit: "Deposit", withdrawal: "Withdrawal" };
/** Types that belong to a symbol (the others are cash only). */
export const SYMBOL_TYPES = new Set(["buy", "sell", "dividend", "split"]);
/** The order of the types within one day (see the header). */
const DAY_ORDER = { split: 0, deposit: 1, buy: 2, sell: 3, dividend: 4, withdrawal: 5 };
export const TAX_NOTE = "Informational, check your broker's 1099";
export const NOTE_MAX = 500;
export const MAPPINGS_MAX = 10;
/** The server's /api symbol rule (= userdata.js SYMBOL_RE; a test checks). */
export const TX_SYMBOL_RE = /^[A-Za-z0-9^.=&\-]{1,20}$/;
const EPS = 1e-9;
const fin = v => typeof v === "number" && Number.isFinite(v);
const K = s => String(s ?? "").trim().toUpperCase();
const num = v => fin(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null;
const round = (v, d) => { const f = 10 ** d; return Math.round(v * f) / f; };
/** A valid calendar day "YYYY-MM-DD" (2026-02-31 is not one). */
export const isDay = s => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && dayStr(dayNum(s)) === s;

/* ---------------- transactions ---------------- */
/** A transaction with its fields in their types (symbol upper case, numbers as numbers, missing
    numbers 0, note at most NOTE_MAX characters). Unknown fields are kept. */
export function normTx(raw){
  const t = raw && typeof raw === "object" ? raw : {};
  const type = TX_TYPES.includes(t.type) ? t.type : null;
  return { ...t, id: typeof t.id === "string" ? t.id : "", date: typeof t.date === "string" ? t.date.trim() : "",
           symbol: type && SYMBOL_TYPES.has(type) ? K(t.symbol) : "", type,
           qty: num(t.qty) ?? 0, price: num(t.price) ?? 0, fees: num(t.fees) ?? 0,
           account: typeof t.account === "string" ? t.account : "", note: typeof t.note === "string" ? t.note.slice(0, NOTE_MAX) : "" };
}
/** What is wrong with a transaction: [{field, msg}] (empty when it can be saved). `today` is the
    last day allowed ("YYYY-MM-DD"; a transaction cannot be in the future). */
export function txErrors(raw, { today = null, accounts = null } = {}){
  const t = normTx(raw), out = [];
  const bad = (field, msg) => out.push({ field, msg });
  if(!t.type) bad("type", "Choose a type");
  if(!isDay(t.date)) bad("date", "A date such as 2026-03-02");
  else if(today && t.date > today) bad("date", "Not after today");
  if(t.type && SYMBOL_TYPES.has(t.type)){
    if(!t.symbol) bad("symbol", "A symbol is needed");
    else if(!TX_SYMBOL_RE.test(t.symbol)) bad("symbol", "Letters, digits and ^ . = & - only, at most 20");
  }
  const raws = raw && typeof raw === "object" ? raw : {};
  const given = k => raws[k] !== undefined && raws[k] !== null && raws[k] !== "";
  for(const k of ["qty", "price", "fees"]) if(given(k) && num(raws[k]) == null) bad(k, "A number");
  if(t.fees < 0) bad("fees", "Not below 0");
  switch(t.type){
    case "buy": case "sell":
      if(!(t.qty > 0)) bad("qty", "More than 0 shares");
      if(t.price < 0) bad("price", "Not below 0");
      break;
    case "dividend":
      if(t.qty < 0) bad("qty", "Not below 0");
      if(!(t.price > 0)) bad("price", t.qty > 0 ? "More than 0 per share" : "More than 0");
      break;
    case "split":
      if(!(t.qty > 0)) bad("qty", "A ratio such as 4 (for 4:1) or 0.5 (for 1:2)");
      else if(Math.abs(t.qty - 1) < EPS) bad("qty", "A ratio other than 1");
      break;
    case "deposit": case "withdrawal":
      if(!(t.price > 0)) bad("price", "More than 0");
      break;
  }
  if(accounts && t.account && !accounts.some(a => a.id === t.account)) bad("account", "Not one of the accounts");
  return out;
}
/** The cash a transaction moves into its account (negative: out), fees included. */
export function cashOf(tx){
  const t = normTx(tx);
  switch(t.type){
    case "buy": return -(t.qty * t.price + t.fees);
    case "sell": return t.qty * t.price - t.fees;
    case "dividend": return (t.qty > 0 ? t.qty * t.price : t.price) - t.fees;
    case "deposit": return t.price - t.fees;
    case "withdrawal": return -(t.price + t.fees);
    default: return 0;
  }
}
/** Transactions in the order they are applied (date, then DAY_ORDER, then as entered). */
export function sortTxs(txs){
  return (Array.isArray(txs) ? txs : []).map((tx, i) => ({ tx: normTx(tx), i }))
    .filter(x => x.tx.type && isDay(x.tx.date))
    .sort((a, b) => a.tx.date < b.tx.date ? -1 : a.tx.date > b.tx.date ? 1 : (DAY_ORDER[a.tx.type] - DAY_ORDER[b.tx.type]) || a.i - b.i)
    .map(x => x.tx);
}
/** The transactions of one account ("all": every one). */
export const txsOf = (txs, account = "all") => (Array.isArray(txs) ? txs : []).filter(t => account === "all" || !account || t.account === account);
/** An account's name as it is stored: trimmed, at most ACCOUNT_NAME_MAX characters, trimmed again
    (fix round 2: cut first and trimmed after, so a long name whose 40th character is a space is
    stored without it). `sameAccount(a, b)` compares two names this way, ignoring case. Every place
    that makes, renames or looks up an account by name uses these two (portfolio.js addAccount and
    the Settings rename, portfolio-forms.js accountFor): they cut in opposite orders before, so a
    CSV's long name never matched the account its first import had made. */
export const ACCOUNT_NAME_MAX = 40;
export const cleanAccountName = s => String(s ?? "").trim().slice(0, ACCOUNT_NAME_MAX).trim();
export const sameAccount = (a, b) => cleanAccountName(a).toLowerCase() === cleanAccountName(b).toLowerCase();
/** A new id not among `ids` ("t1", "t2", …). */
export function newId(prefix, ids){
  const have = new Set(ids);
  let n = ids.length + 1;
  while(have.has(prefix + n)) n++;
  return prefix + n;
}
/** True when `day` is after the one-year anniversary of `bought` (a long-term holding). */
export function isLongTerm(bought, day){
  const anniv = addMonths(bought, 12);
  return !!anniv && day > anniv;
}

/* ---------------- the ledger: applying transactions in order ---------------- */
/** A ledger that applies sorted transactions one by one (buildBook runs it over all of them, the
    equity curve day by day, so both follow exactly the same rules). */
export function createLedger(){
  const lots = new Map();        // "account|SYM" -> [{date, qty, cost, txId}]
  const cash = new Map();        // account -> amount
  const realized = [];           // {txId, date, sym, account, qty, proceeds, cost, gain, st, lt}
  const dividends = [];          // {txId, date, sym, account, amount}
  const flows = [];              // {date, amount, account, implicit, txId}: money paid in (+) or taken out (-)
  const issues = new Map();      // txId -> text
  // "account|SYM" -> {price, seq}: the account's latest buy / sell price of SYM (a fallback before
  // any close), divided by that account's own splits after it. Fix round 2: was one per symbol, so
  // a split recorded in each account that held it (as missingSplits asks) divided it once per
  // account: NVDA bought at 480 in two accounts read 4.80 after its 10:1 split, not 48.
  const lastPrice = new Map();
  let seq = 0;
  const key = (a, s) => a + "|" + s;
  const notePrice = (a, s, p) => { if(p > 0) lastPrice.set(key(a, s), { price: p, seq: ++seq }); };
  const addCash = (a, v) => cash.set(a, (cash.get(a) || 0) + v);
  function apply(tx){
    const t = normTx(tx), a = t.account || "", s = t.symbol;
    switch(t.type){
      case "deposit": { const v = cashOf(t); addCash(a, v); flows.push({ date: t.date, amount: v, account: a, implicit: false, txId: t.id }); break; }
      case "withdrawal": { const v = cashOf(t); addCash(a, v); flows.push({ date: t.date, amount: v, account: a, implicit: false, txId: t.id }); break; }
      case "buy": {
        const cost = t.qty * t.price + t.fees, have = Math.max(0, cash.get(a) || 0);
        if(cost > have + EPS){
          const paid = cost - have;
          flows.push({ date: t.date, amount: paid, account: a, implicit: true, txId: t.id });
          addCash(a, paid);
        }
        addCash(a, -cost);
        if(Math.abs(cash.get(a)) < EPS) cash.set(a, 0);
        const k = key(a, s); if(!lots.has(k)) lots.set(k, []);
        lots.get(k).push({ date: t.date, qty: t.qty, cost, txId: t.id });
        notePrice(a, s, t.price);
        break;
      }
      case "sell": {
        const proceeds = t.qty * t.price - t.fees;
        addCash(a, proceeds);
        const list = lots.get(key(a, s)) || [];
        let left = t.qty, cost = 0, gain = 0, st = 0, lt = 0, matched = 0;
        while(left > EPS && list.length){
          const lot = list[0], take = Math.min(lot.qty, left);
          const c = lot.cost * (take / lot.qty), p = proceeds * (take / t.qty), g = p - c;
          cost += c; gain += g; matched += take;
          if(isLongTerm(lot.date, t.date)) lt += g; else st += g;
          lot.cost -= c; lot.qty -= take; left -= take;
          if(lot.qty <= EPS) list.shift();
        }
        if(left > EPS) issues.set(t.id, `Sells ${trimNum(left)} more ${s} than the account held on ${t.date}; only ${trimNum(matched)} counted`);
        realized.push({ txId: t.id, date: t.date, sym: s, account: a, qty: matched, proceeds: proceeds * (matched / t.qty), cost, gain, st, lt });
        notePrice(a, s, t.price);
        break;
      }
      case "dividend": {
        const v = cashOf(t); addCash(a, v);
        dividends.push({ txId: t.id, date: t.date, sym: s, account: a, amount: v });
        break;
      }
      case "split": {
        const list = lots.get(key(a, s)) || [];
        if(!list.length) issues.set(t.id, `No ${s} held in the account on ${t.date}: nothing to split`);
        for(const lot of list) lot.qty *= t.qty;
        const lp = lastPrice.get(key(a, s)); if(lp) lp.price /= t.qty;          // this account's only
        break;
      }
    }
  }
  /** Shares of `sym` held now, all accounts the ledger saw (or one account). */
  function shares(sym, account = null){
    let n = 0;
    for(const [k, list] of lots){
      const [a, s] = splitKey(k);
      if(s !== sym || (account != null && a !== account)) continue;
      for(const l of list) n += l.qty;
    }
    return n;
  }
  function totalCash(){ let c = 0; for(const v of cash.values()) c += v; return Math.abs(c) < EPS ? 0 : c; }
  /** The last trade price of `sym`: the account's own (an account given), else the latest of any
      account (also for an account whose only trades had no price). null when there is none. */
  function lastPriceOf(sym, account = null){
    if(account != null){ const own = lastPrice.get(key(account, sym)); if(own) return own.price; }
    let best = null;
    for(const [k, v] of lastPrice) if(splitKey(k)[1] === sym && (!best || v.seq > best.seq)) best = v;
    return best ? best.price : null;
  }
  /** The shares of `sym` held now at their last trade price, each account's at its own (so its
      shares and that price are on one basis, its own splits applied once): the equity curve's
      value of a symbol without a close. 0 when none is held or priced. */
  function valueAtLastPrice(sym){
    let v = 0;
    for(const [k, list] of lots){
      const [a, s] = splitKey(k);
      if(s !== sym) continue;
      let n = 0; for(const l of list) n += l.qty;
      const px = n > EPS ? lastPriceOf(sym, a) : null;
      if(px != null) v += n * px;
    }
    return v;
  }
  /** SYM -> its latest trade price (lastPriceOf without an account). */
  const lastPrices = () => new Map([...new Set([...lastPrice.keys()].map(k => splitKey(k)[1]))].map(s => [s, lastPriceOf(s)]));
  return { apply, lots, cash, realized, dividends, flows, issues, lastPriceOf, valueAtLastPrice, lastPrices, shares, totalCash };
}
const splitKey = k => { const i = k.indexOf("|"); return [k.slice(0, i), k.slice(i + 1)]; };
/** A share count without float noise ("12", "0.5", "1.333333"). */
export function trimNum(v, d = 6){
  if(!fin(v)) return "—";
  const r = round(v, d);
  return String(Math.abs(r) < EPS ? 0 : r);
}

/** Positions, cash and realised gains of `txs` (one account, or "all"):
    {positions: [{sym, shares, cost, avgCost, lots, accounts, firstDate, realized, dividends}] (open
    ones, by symbol), closed: [syms fully sold], cash, cashByAccount, realized: [...], dividends,
    flows, issues: Map txId -> text, count}. */
export function buildBook(txs, { account = "all" } = {}){
  const sorted = sortTxs(txsOf(txs, account));
  const L = createLedger();
  for(const t of sorted) L.apply(t);
  const bySym = new Map();
  for(const [k, list] of L.lots){
    const [a, s] = splitKey(k);
    let p = bySym.get(s);
    if(!p){ p = { sym: s, shares: 0, cost: 0, lots: [], accounts: [], firstDate: null }; bySym.set(s, p); }
    for(const l of list){
      if(l.qty <= EPS) continue;
      p.shares += l.qty; p.cost += l.cost; p.lots.push({ ...l, account: a });
      if(!p.firstDate || l.date < p.firstDate) p.firstDate = l.date;
      if(!p.accounts.includes(a)) p.accounts.push(a);
    }
  }
  const realizedBy = new Map(), divBy = new Map();
  for(const r of L.realized) realizedBy.set(r.sym, (realizedBy.get(r.sym) || 0) + r.gain);
  for(const d of L.dividends) divBy.set(d.sym, (divBy.get(d.sym) || 0) + d.amount);
  const positions = [], closed = [];
  for(const p of [...bySym.values()].sort((a, b) => a.sym < b.sym ? -1 : 1)){
    if(p.shares <= EPS){ closed.push(p.sym); continue; }
    p.shares = round(p.shares, 9);
    p.avgCost = p.cost / p.shares;
    p.lots.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
    p.realized = realizedBy.get(p.sym) || 0;
    p.dividends = divBy.get(p.sym) || 0;
    positions.push(p);
  }
  for(const s of realizedBy.keys()) if(!bySym.has(s) && !closed.includes(s)) closed.push(s);
  const cashByAccount = Object.fromEntries([...L.cash.entries()].map(([a, v]) => [a, Math.abs(v) < EPS ? 0 : v]));
  return { positions, closed, cash: L.totalCash(), cashByAccount, realized: L.realized, dividends: L.dividends,
           flows: L.flows, issues: L.issues, count: sorted.length, lastPrice: L.lastPrices() };
}
/** The symbols with open shares in any account (the Holdings watchlist), in order. */
export const openSymbols = txs => buildBook(txs).positions.map(p => p.sym);

/* ---------------- live figures ---------------- */
/** The day change of one share from row figures {price, chg (percent)} (watch-model.js rows), or
    the v7 quote's own change when given (`change`). null when unknown. */
export function dayChangeOf(fig){
  if(!fig || !fin(fig.price)) return null;
  if(fin(fig.change)) return fig.change;
  if(!fin(fig.chg) || fig.chg <= -100) return null;
  return fig.price - fig.price / (1 + fig.chg / 100);
}
/** The positions with live figures, and the summary header's figures.
    `figOf(sym)` -> {price, chg, change?, name?} | null. Rows: {sym, shares, avgCost, cost, last,
    value, dayChange, dayPL, dayPct, totalPL, totalPct, weight, lots, priced}. Summary: {value
    (positions + cash), invested (positions' market value), cash, dayPL, dayPct, unrealized,
    unrealizedPct, cost, realizedYTD, realizedYTDst, realizedYTDlt, realizedAll, dividendsYTD,
    unpriced (count without a price), positions (count)}. `year` the current year ("2026"). */
export function portfolioView(book, figOf, { year = null } = {}){
  const rows = book.positions.map(p => {
    const fig = figOf ? figOf(p.sym) : null;
    const last = fig && fin(fig.price) ? fig.price : null;
    const value = last != null ? p.shares * last : null;
    const dc = last != null ? dayChangeOf(fig) : null;
    const dayPL = dc != null ? p.shares * dc : null;
    const prev = value != null && dayPL != null ? value - dayPL : null;
    const totalPL = value != null ? value - p.cost : null;
    return { sym: p.sym, shares: p.shares, avgCost: p.avgCost, cost: p.cost, last, value, dayChange: dc, dayPL,
             dayPct: prev ? dayPL / prev * 100 : null, totalPL, totalPct: totalPL != null && p.cost > 0 ? totalPL / p.cost * 100 : null,
             weight: null, lots: p.lots, priced: last != null, name: fig?.name || "", firstDate: p.firstDate, realized: p.realized };
  });
  let invested = 0, dayPL = 0, unrealized = 0, costPriced = 0, unpriced = 0, dayKnown = 0, prevValue = 0;
  for(const r of rows){
    if(r.value == null){ unpriced++; continue; }
    invested += r.value; unrealized += r.totalPL; costPriced += r.cost;
    if(r.dayPL != null){ dayPL += r.dayPL; dayKnown++; prevValue += r.value - r.dayPL; }
    else prevValue += r.value;
  }
  const cash = book.cash, total = invested + cash;
  const base = invested + Math.max(0, cash);
  for(const r of rows) r.weight = r.value != null && base > 0 ? r.value / base * 100 : null;
  const prev = prevValue + cash;
  let ytd = 0, st = 0, lt = 0, all = 0;
  for(const g of book.realized){
    all += g.gain;
    if(year && g.date.slice(0, 4) === String(year)){ ytd += g.gain; st += g.st; lt += g.lt; }
  }
  let divYtd = 0;
  for(const d of book.dividends) if(year && d.date.slice(0, 4) === String(year)) divYtd += d.amount;
  return { rows, summary: { value: total, invested, cash, dayPL: dayKnown ? dayPL : null, dayPct: dayKnown && prev > 0 ? dayPL / prev * 100 : null,
           unrealized: rows.length && unpriced < rows.length ? unrealized : null, unrealizedPct: costPriced > 0 ? unrealized / costPriced * 100 : null,
           cost: book.positions.reduce((s, p) => s + p.cost, 0), realizedYTD: ytd, realizedYTDst: st, realizedYTDlt: lt,
           realizedAll: all, dividendsYTD: divYtd, unpriced, positions: rows.length } };
}
/** The sortable columns of the positions table: id -> {label, value(row), text?}. */
export const POSITION_COLUMNS = [
  { id: "sym", label: "Symbol" }, { id: "shares", label: "Shares" }, { id: "avgCost", label: "Avg cost" },
  { id: "last", label: "Last" }, { id: "value", label: "Market value" }, { id: "dayPL", label: "Day P/L" },
  { id: "totalPL", label: "Total P/L" }, { id: "totalPct", label: "Total P/L %" }, { id: "weight", label: "Weight" },
  { id: "spark", label: "30 days", sort: false },
];
export const SORT_IDS = POSITION_COLUMNS.filter(c => c.sort !== false).map(c => c.id);
/** "value:desc" -> {key, dir}; anything else the default (market value, largest first). */
export function parseSort(s){
  const [k, d] = String(s || "").split(":");
  return SORT_IDS.includes(k) ? { key: k, dir: d === "asc" ? "asc" : "desc" } : { key: "value", dir: "desc" };
}
/** The next sort after a click on column `key` (a new column: its natural order; the same: reversed). */
export function nextSort(cur, key){
  const c = parseSort(cur);
  if(c.key === key) return `${key}:${c.dir === "asc" ? "desc" : "asc"}`;
  return `${key}:${key === "sym" ? "asc" : "desc"}`;
}
/** Rows in the sort's order; unknown values (no price yet) always last; ties by symbol. */
export function sortRows(rows, sort){
  const { key, dir } = parseSort(sort), m = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    if(key === "sym") return m * (a.sym < b.sym ? -1 : a.sym > b.sym ? 1 : 0);
    const x = a[key], y = b[key];
    if(!fin(x) && !fin(y)) return a.sym < b.sym ? -1 : 1;
    if(!fin(x)) return 1; if(!fin(y)) return -1;
    return m * (x - y) || (a.sym < b.sym ? -1 : 1);
  });
}

/* ---------------- allocation ---------------- */
export const ALLOC_VIEWS = [{ id: "position", label: "Position" }, { id: "type", label: "Type" }, { id: "sector", label: "Sector" }];
const TYPE_WORDS = { EQUITY: "Stocks", ETF: "ETFs", MUTUALFUND: "Funds", CRYPTOCURRENCY: "Crypto", FUTURE: "Futures",
                     CURRENCY: "FX", INDEX: "Indices", OPTION: "Options" };
/** A v7 quoteType in words ("Stocks", "ETFs", "Crypto"…); "Other" for one not known. */
export const typeWord = qt => TYPE_WORDS[String(qt || "").toUpperCase()] || "Other";
export const ALLOC_MAX = 8;
/** The donut's slices: [{label, value, pct, key}] largest first, at most ALLOC_MAX (the smallest
    beyond that summed as "Other"), plus Cash when there is some. Rows without a price are left out.
    `by`: "position" | "type" (typeOf(sym) -> quoteType) | "sector" (sectorOf(sym) -> sector name,
    or null: a non-stock goes under its type, a stock not known yet under "Sector not known"). */
export function allocation(rows, cash, by = "position", { typeOf = () => null, sectorOf = () => null } = {}){
  const groups = new Map();
  for(const r of rows){
    if(!fin(r.value) || r.value <= 0) continue;
    let label = r.sym;
    if(by === "type") label = typeWord(typeOf(r.sym));
    else if(by === "sector"){
      const qt = String(typeOf(r.sym) || "").toUpperCase();
      const sec = sectorOf(r.sym);
      label = sec ? String(sec) : qt && qt !== "EQUITY" ? typeWord(qt) : "Sector not known";
    }
    groups.set(label, (groups.get(label) || 0) + r.value);
  }
  let list = [...groups.entries()].map(([label, value]) => ({ label, value, key: label })).sort((a, b) => b.value - a.value || (a.label < b.label ? -1 : 1));
  if(list.length > ALLOC_MAX){
    const keep = list.slice(0, ALLOC_MAX - 1), rest = list.slice(ALLOC_MAX - 1);
    list = [...keep, { label: `Other (${rest.length})`, value: rest.reduce((s, x) => s + x.value, 0), key: "__other" }];
  }
  if(fin(cash) && cash > EPS) list.push({ label: "Cash", value: cash, key: "__cash" });
  const total = list.reduce((s, x) => s + x.value, 0);
  for(const x of list) x.pct = total > 0 ? x.value / total * 100 : 0;
  return list;
}
/** SVG path data for the donut's slices (centre cx, cy; radii r, ri): [{d, key}] in slice order,
    starting at 12 o'clock, clockwise. One slice of the whole is a full ring (two half arcs). */
export function donutPaths(slices, { cx = 50, cy = 50, r = 48, ri = 30 } = {}){
  const total = slices.reduce((s, x) => s + (x.value > 0 ? x.value : 0), 0);
  if(!(total > 0)) return [];
  const pt = (rad, a) => [cx + rad * Math.sin(a), cy - rad * Math.cos(a)];
  const f = v => round(v, 3);
  const out = [];
  let a0 = 0;
  for(const s of slices){
    if(!(s.value > 0)) continue;
    const frac = s.value / total;
    if(frac >= 0.99999){
      const ring = (rad, sweep) => `M${f(cx)} ${f(cy - rad)}A${rad} ${rad} 0 1 ${sweep} ${f(cx)} ${f(cy + rad)}A${rad} ${rad} 0 1 ${sweep} ${f(cx)} ${f(cy - rad)}Z`;
      out.push({ d: ring(r, 1) + ring(ri, 0), key: s.key });
      break;
    }
    const a1 = a0 + frac * 2 * Math.PI, large = frac > 0.5 ? 1 : 0;
    const [x0, y0] = pt(r, a0), [x1, y1] = pt(r, a1), [x2, y2] = pt(ri, a1), [x3, y3] = pt(ri, a0);
    out.push({ d: `M${f(x0)} ${f(y0)}A${r} ${r} 0 ${large} 1 ${f(x1)} ${f(y1)}L${f(x2)} ${f(y2)}A${ri} ${ri} 0 ${large} 0 ${f(x3)} ${f(y3)}Z`, key: s.key });
    a0 = a1;
  }
  return out;
}

/* ---------------- prices as traded, the equity curve, TWR, XIRR ---------------- */
/** Yahoo's split events of a chart answer (`events.splits`) as [{day, ratio}] in day order, the
    day being the exchange-local date (`dayOf(ts)`). */
export function splitDays(events, dayOf){
  const sp = events && events.splits && typeof events.splits === "object" ? Object.values(events.splits) : [];
  const out = [];
  for(const s of sp){
    const n = num(s?.numerator), d = num(s?.denominator);
    if(!fin(s?.date) || !(n > 0) || !(d > 0)) continue;
    out.push({ day: dayOf(s.date), ratio: n / d });
  }
  return out.filter(x => isDay(x.day)).sort((a, b) => a.day < b.day ? -1 : a.day > b.day ? 1 : 0);
}
/** The factor that turns a split-adjusted close of `day` into the price as traded that day: the
    product of the ratios of the splits after it (a split's own day already trades split). */
export function tradedFactor(splits, day){
  let f = 1;
  for(const s of splits || []) if(s.day > day) f *= s.ratio;
  return f;
}
/** Splits Yahoo knows of while shares of a symbol were held that no split transaction records:
    [{sym, day, ratio, account}] (the tab offers to add each). `splitsOf(sym)` -> [{day, ratio}].
    Fix round 1: per account, as the ledger applies a split (to its own account's lots only): a
    symbol held in two accounts needs a split transaction in each, so one recorded in the first
    account no longer hides the second's, and each hint names the account to add it to. */
export function missingSplits(txs, splitsOf){
  const sorted = sortTxs(txs), out = [];
  const keys = [...new Set(sorted.filter(t => t.type === "buy").map(t => (t.account || "") + "|" + t.symbol))];
  for(const key of keys){
    const [account, sym] = splitKey(key);
    const own = sorted.filter(t => t.symbol === sym && (t.account || "") === account);
    for(const sp of splitsOf(sym) || []){
      if(own.some(t => t.type === "split" && Math.abs(dayNum(t.date) - dayNum(sp.day)) <= 3)) continue;
      // held at the open of the split day: the shares bought before it, less those sold before it
      let held = 0;
      for(const t of own){
        if(t.date >= sp.day) break;
        if(t.type === "buy") held += t.qty; else if(t.type === "sell") held -= t.qty; else if(t.type === "split") held *= t.qty;
      }
      if(held > EPS) out.push({ sym, day: sp.day, ratio: sp.ratio, account });
    }
  }
  return out;
}
/** XIRR: the rate r with sum(cf_i / (1 + r)^(t_i)) = 0, t_i in units of `days` days from the
    first flow: 365 (the default) gives the yearly rate; the span of the flows gives the rate over
    the whole period (fix round 1: the money-weighted return of a history under a year, which a
    yearly rate blows up: +3% in two weeks is +116%/yr). flows: [{date "YYYY-MM-DD", amount}]
    (negative = paid in by the investor). null when it has no answer (all flows one sign, fewer
    than two, no root in -99.99%..+10,000%: fix round 1 holds Newton's answer to that range too). */
export const XIRR_MIN = -0.9999, XIRR_MAX = 100;
export function xirr(flows, { days = 365 } = {}){
  const fl = (flows || []).filter(f => fin(f.amount) && Math.abs(f.amount) > EPS && isDay(f.date));
  if(!(days > 0) || fl.length < 2 || !fl.some(f => f.amount > 0) || !fl.some(f => f.amount < 0)) return null;
  const d0 = Math.min(...fl.map(f => dayNum(f.date)));
  const ts = fl.map(f => (dayNum(f.date) - d0) / days);
  const npv = r => fl.reduce((s, f, i) => s + f.amount / Math.pow(1 + r, ts[i]), 0);
  const dnpv = r => fl.reduce((s, f, i) => s - ts[i] * f.amount / Math.pow(1 + r, ts[i] + 1), 0);
  let r = 0.1;
  for(let k = 0; k < 60; k++){
    const v = npv(r), d = dnpv(r);
    if(!fin(v) || !fin(d) || d === 0) break;
    const nr = r - v / d;
    if(!fin(nr) || nr <= XIRR_MIN){ r = NaN; break; }
    if(Math.abs(nr - r) < 1e-10){
      r = nr;
      return r <= XIRR_MAX && Math.abs(npv(r)) < 1e-6 * Math.max(1, ...fl.map(f => Math.abs(f.amount))) ? r : bisect(npv);
    }
    r = nr;
  }
  return bisect(npv);
}
function bisect(f){
  let lo = XIRR_MIN, hi = XIRR_MAX, flo = f(lo), fhi = f(hi);
  if(!fin(flo) || !fin(fhi) || flo * fhi > 0) return null;
  for(let k = 0; k < 200; k++){
    const mid = (lo + hi) / 2, fm = f(mid);
    if(!fin(fm)) return null;
    if(Math.abs(fm) < 1e-9 || hi - lo < 1e-12) return mid;
    if(flo * fm < 0){ hi = mid; fhi = fm; } else { lo = mid; flo = fm; }
  }
  return (lo + hi) / 2;
}
/** The time-weighted return of daily values with flows: each day's factor V_t / (V_{t-1} + F_t)
    (money paid in at the start of the day it came in), chained; a day whose start is not positive
    is skipped. points: [{time, value}], flowsByDay: Map day -> amount. -> fraction | null. */
export function twr(points, flowsByDay){
  let prev = 0, g = 1, n = 0;
  for(const p of points){
    const f = flowsByDay.get(p.time) || 0, start = prev + f;
    if(start > EPS && fin(p.value)){ g *= p.value / start; n++; }
    prev = p.value;
  }
  return n ? g - 1 : null;
}
/** A return over `days` calendar days per year (null below MIN_ANNUAL_DAYS: a few weeks' return
    raised to a year says nothing). */
export const MIN_ANNUAL_DAYS = 365;
export const annualised = (ret, days) => fin(ret) && days >= MIN_ANNUAL_DAYS && ret > -1 ? Math.pow(1 + ret, 365.25 / days) - 1 : null;

/** The daily equity curve of `txs` (one account or "all") from each symbol's daily bars:
    prices: Map SYM -> {bars: [{time, close}], splits: [{day, ratio}]}; bench: {sym, bars: [{time,
    close, af}]} | null (its total-return closes: close × af); live: Map SYM -> price (today's last
    price, the day after the bars: `today`). Returns null with no transaction, else {points:
    [{time, value}], bench: [{time, value}] | null, flows: [{date, amount}], start, end, days, twr,
    twrAnnual, xirr, benchXirr, paidIn, missing: [symbols with no bars]}. Each day's value is the
    shares held (as traded) × the close as traded (carried over days without a bar; before a
    symbol's first bar, or with no bars, each account's shares at that account's own last trade
    price: ledger valueAtLastPrice, fix round 2) + cash. The benchmark buys and sells its units
    with the same money on the same days (the portfolio's flows) at its total-return close. */
export function equityCurve(txs, { account = "all", prices = new Map(), bench = null, live = new Map(), today = null } = {}){
  const sorted = sortTxs(txsOf(txs, account));
  if(!sorted.length) return null;
  const start = sorted[0].date;
  const syms = [...new Set(sorted.filter(t => SYMBOL_TYPES.has(t.type) && t.type !== "dividend").map(t => t.symbol))];
  const days = new Set(sorted.map(t => t.date));
  const missing = [];
  for(const s of syms){
    const p = prices.get(s);
    if(!p || !p.bars || !p.bars.length){ missing.push(s); continue; }
    for(const b of p.bars) if(b.time >= start) days.add(b.time);
  }
  const bb = bench && bench.bars && bench.bars.length ? bench.bars : null;
  if(bb) for(const b of bb) if(b.time >= start) days.add(b.time);
  const lastDay = [...days].sort().pop();
  if(today && isDay(today) && today > lastDay && live && live.size) days.add(today);
  const grid = [...days].sort();
  // per-symbol cursors into its bars; the close as traded carried forward
  const cur = new Map(syms.map(s => [s, { i: -1, px: null }]));
  const L = createLedger();
  let ti = 0;
  const points = [], flowsByDay = new Map();
  for(const day of grid){
    const f0 = L.flows.length;
    while(ti < sorted.length && sorted[ti].date <= day) L.apply(sorted[ti++]);
    let flow = 0;
    for(let k = f0; k < L.flows.length; k++) flow += L.flows[k].amount;
    if(Math.abs(flow) > EPS) flowsByDay.set(day, flow);
    let value = L.totalCash();
    for(const s of syms){
      const c = cur.get(s), p = prices.get(s);
      if(p && p.bars) while(c.i + 1 < p.bars.length && p.bars[c.i + 1].time <= day){
        c.i++; const b = p.bars[c.i];
        if(fin(b.close)) c.px = b.close * tradedFactor(p.splits, b.time);
      }
      let px = c.px;
      if(day === today && live && fin(live.get(s))) px = live.get(s);
      if(px != null){ const n = L.shares(s); if(n > EPS) value += n * px; }
      else value += L.valueAtLastPrice(s);          // fix round 2: each account at its own last trade price
    }
    points.push({ time: day, value });
  }
  // the benchmark: the same money in and out on the same days, in units bought and sold at its
  // total-return close (flows from before its first bar are bought at its first price)
  const benchPts = [];
  if(bb){
    const c = { i: -1, px: null };
    let units = 0, waiting = 0;
    for(const day of grid){
      while(c.i + 1 < bb.length && bb[c.i + 1].time <= day){
        c.i++; const b = bb[c.i];
        if(fin(b.close)) c.px = b.close * (fin(b.af) ? b.af : 1);
      }
      let bp = c.px;
      if(day === today && live && bench.sym && fin(live.get(bench.sym))){
        const lb = bb[bb.length - 1];
        bp = live.get(bench.sym) * (fin(lb.af) ? lb.af : 1);     // on the basis of the last bar
      }
      const flow = flowsByDay.get(day) || 0;
      if(bp == null || !(bp > 0)){ waiting += flow; continue; }
      units += (waiting + flow) / bp; waiting = 0;
      benchPts.push({ time: day, value: units * bp });
    }
  }
  const end = grid[grid.length - 1];
  const span = dayNum(end) - dayNum(start);
  const last = points[points.length - 1];
  const flows = [...flowsByDay.entries()].map(([date, amount]) => ({ date, amount }));
  const xf = [...flows.map(f => ({ date: f.date, amount: -f.amount })), { date: end, amount: last.value }];
  const benchEnd = benchPts.length ? benchPts[benchPts.length - 1] : null;
  const bxf = benchEnd ? [...flows.map(f => ({ date: f.date, amount: -f.amount })), { date: end, amount: benchEnd.value }] : null;
  const tw = twr(points, flowsByDay);
  // fix round 1: the money-weighted return over the whole period (the XIRR in units of the span
  // from the first flow), shown instead of the yearly rate while the history is under a year
  const mwDays = flows.length ? dayNum(end) - dayNum(flows[0].date) : 0;
  return { points, bench: bb ? benchPts : null, benchSym: bench?.sym || null, flows, start, end, days: span,
           twr: tw, twrAnnual: annualised(tw, span), xirr: xirr(xf), benchXirr: bxf ? xirr(bxf) : null,
           mwr: mwDays > 0 ? xirr(xf, { days: mwDays }) : null, benchMwr: bxf && mwDays > 0 ? xirr(bxf, { days: mwDays }) : null,
           yearly: span >= MIN_ANNUAL_DAYS, paidIn: flows.reduce((s, f) => s + f.amount, 0), missing };
}

/* ---------------- the chart: trade arrows, the average-cost line, the legend ---------------- */
/** The buy / sell markers of `sym` (events.js items, kind "buy" | "sell"): `local` = the date's
    exchange-local midnight (a D/W/M bar holds its day; intraday, the day's first bar), plus qty,
    price, fees and the account's name. */
export function tradeItems(txs, sym, { accountName = id => id } = {}){
  const s = K(sym), out = [];
  for(const t of sortTxs(txs)){
    if(t.symbol !== s || (t.type !== "buy" && t.type !== "sell")) continue;
    const local = dayNum(t.date) * 86400;
    out.push({ kind: t.type, local, ts: local, day: t.date, qty: t.qty, price: t.price, fees: t.fees,
               account: accountName(t.account) || "", id: t.id });
  }
  return out;
}
/** "Bought 10 AAPL @ 310.25 · 2026-03-02" with "Fees 1.00 · Brokerage" under it. `fmt` formats the
    price (the chart's precision), `feeFmt` the fees: money, two decimals (fix round 1: they went
    through the price's formatter, so $0.50 read "0.5000"). */
export function tradeTip(x, fmt = v => String(v), feeFmt = v => v.toFixed(2)){
  const verb = x.kind === "buy" ? "Bought" : "Sold";
  const main = `${verb} ${trimNum(x.qty)} @ ${fmt(x.price)} · ${x.day}`;
  const sub = [x.fees > 0 ? `Fees ${feeFmt(x.fees)}` : "", x.account || ""].filter(Boolean).join(" · ");
  return { main, sub };
}
/** A signed percentage with one decimal ("+14.8%", "-3.0%", "0.0%"). */
export function signedPct(v, digits = 1){
  if(!fin(v)) return "—";
  const r = Math.abs(v).toFixed(digits);
  return (Number(r) === 0 ? "" : v > 0 ? "+" : "-") + r + "%";
}
/** The average-cost price line of a position: {price, title: "Avg cost 310.25 · +14.8%"}, or null. */
export function avgCostLine(pos, last, fmt = v => String(v)){
  if(!pos || !fin(pos.avgCost) || !(pos.shares > 0)) return null;
  const pct = fin(last) && pos.avgCost > 0 ? (last - pos.avgCost) / pos.avgCost * 100 : null;
  return { price: pos.avgCost, title: `Avg cost ${fmt(pos.avgCost)}` + (pct != null ? ` · ${signedPct(pct)}` : "") };
}
/** A money amount: "$1,234.56", "-$12.00", "+$3.10" with `sign`. `fmt` groups the digits. */
export function money(v, { sign = false, fmt = (x, d) => x.toFixed(d), digits = 2 } = {}){
  if(!fin(v)) return "—";
  const a = Math.abs(v), r = fmt(a, digits);
  const zero = Number(a.toFixed(digits)) === 0;
  return (v < 0 && !zero ? "-" : sign && v > 0 && !zero ? "+" : "") + "$" + r;
}
/** The legend's line for a held symbol: {lead: "Position 13 sh · avg 96.97 ·", pl: "P/L +$169.40
    (+13.4%)", cls: "up" | "down" | "", text: the whole line}, or null. */
export function positionReadout(pos, last, { fmt = (x, d) => x.toFixed(d), prec = 2 } = {}){
  if(!pos || !(pos.shares > 0)) return null;
  const lead = `Position ${trimNum(pos.shares, 4)} sh · avg ${fmt(pos.avgCost, prec)}`;
  if(!fin(last)) return { lead, pl: "", cls: "", text: lead };
  const v = pos.shares * last - pos.cost, pct = pos.cost > 0 ? v / pos.cost * 100 : null;
  const pl = `P/L ${money(v, { sign: true, fmt })} (${signedPct(pct)})`;
  const r = Number(Math.abs(v).toFixed(2));
  return { lead: lead + " ·", pl, cls: r === 0 ? "" : v > 0 ? "up" : "down", text: `${lead} · ${pl}` };
}

/* ---------------- CSV import ---------------- */
export { parseCsv } from "./csv.js";
/** The fields a column can be mapped to (date, symbol, action, quantity and price are the plan's;
    amount, account and note are optional). */
export const IMPORT_FIELDS = [
  { id: "date", label: "Date", need: true },
  { id: "symbol", label: "Symbol" },
  { id: "action", label: "Action", need: true },
  { id: "qty", label: "Quantity" },
  { id: "price", label: "Price" },
  { id: "fees", label: "Fees" },
  { id: "amount", label: "Amount" },
  { id: "account", label: "Account" },
  { id: "note", label: "Note" },
];
const FIELD_NAMES = {
  date: [/^(trade |transaction |settlement |run |activity |process )?date( \(.*\))?$/, /^date ?time$/, /^when$/],
  symbol: [/^(symbol|ticker|ticker symbol|security symbol|instrument|code)$/],
  action: [/^(action|type|transaction type|transaction|activity|activity type|side|buy ?\/ ?sell|trans(action)? code)$/],
  qty: [/^(quantity|qty|shares|units|no\.? of shares|share quantity|amount of shares)$/],
  price: [/^(price|unit price|price per share|share price|cost per share|trade price|execution price|price \(.*\))$/],
  fees: [/^(fees?|commissions?|fees? (and|&) commissions?|commission (and|&) fees?|fee amount)$/],
  amount: [/^(amount|net amount|total|total amount|value|net value|proceeds|amount \(.*\))$/],
  account: [/^(account|account name|account number|portfolio)$/],
  note: [/^(note|notes|description|memo|comment|details)$/],
};
/** The column index for each field from the header names ({field: index | -1}); a column is used
    once, by the first field that names it. */
export function guessMapping(headers){
  // "Price ($)", "Commission (USD)", "Qty." -> "price", "commission", "qty"
  const h = (headers || []).map(x => String(x || "").trim().toLowerCase().replace(/\s+/g, " ").replace(/\s*\([^)]*\)\s*$/, "").replace(/[.:#$]+$/, "").trim());
  const used = new Set(), out = {};
  for(const f of IMPORT_FIELDS){
    out[f.id] = -1;
    const res = FIELD_NAMES[f.id] || [];
    const i = h.findIndex((x, k) => !used.has(k) && res.some(re => re.test(x)));
    if(i >= 0){ out[f.id] = i; used.add(i); }
  }
  return out;
}
/** A mapping's signature (the header names, lower case), to remember it per file layout. */
export const headerSig = headers => (headers || []).map(x => String(x || "").trim().toLowerCase()).join("|");
/** A number from CSV text: "$1,234.56", "1,000" (thousands), "(12.00)" (negative), "-3",
    "1.234,56" and "1.234.567" (dots grouping, a decimal comma), "0,125" and "12,5" (a decimal
    comma), "12 %" -> 12. null for an empty or unreadable cell.
    Fix round 1: "1,000" and "1.000" each read two ways; the US reading wins (the owner's brokers
    write 1,000 for a thousand): a comma before groups of exactly three digits groups thousands
    (unless the first group is 0: "0,125"), and a lone dot is a decimal point. Was: "1,000" read
    as 1 and "$1,234" as 1.234, so a "1,000"-share buy imported as 1 share. */
export function parseNumber(s){
  let t = String(s ?? "").trim();
  if(!t || t === "-" || t === "--") return null;
  let neg = false;
  if(/^\(.*\)$/.test(t)){ neg = true; t = t.slice(1, -1); }
  t = t.replace(/[$€£¥\s%]|USD|EUR|GBP/gi, "");
  if(/^[-+]/.test(t)){ neg = neg !== (t[0] === "-"); t = t.slice(1); }
  if(/^[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(t)) t = t.replace(/,/g, "");                  // 1,000  1,234,567.89
  else if(/^\d{1,3}(\.\d{3})+,\d+$/.test(t) || /^[1-9]\d{0,2}(\.\d{3}){2,}$/.test(t))
    t = t.replace(/\./g, "").replace(",", ".");                                            // 1.234,56  1.234.567
  else if(/^\d+,\d+$/.test(t)) t = t.replace(",", ".");                                   // 0,125  12,5  1,2345
  else t = t.replace(/,/g, "");
  if(!/^(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t)) return null;
  const v = Number(t);
  return fin(v) ? (neg ? -v : v) : null;
}
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const pad2 = n => String(n).padStart(2, "0");
const mk = (y, m, d) => { if(y < 100) y += 2000; const s = `${y}-${pad2(m)}-${pad2(d)}`; return isDay(s) ? s : null; };
export const DATE_FORMATS = [{ id: "auto", label: "Detect" }, { id: "mdy", label: "Month/day/year" }, { id: "dmy", label: "Day/month/year" }, { id: "ymd", label: "Year-month-day" }];
/** A day "YYYY-MM-DD" from CSV text, or null. fmt "mdy" | "dmy" | "ymd" decides numeric dates with
    slashes or dots; ISO dates (with a time after them), "20260302", "Mar 2, 2026" and "2 Mar 2026"
    are read whatever it is. */
export function parseDateText(s, fmt = "mdy"){
  const t = String(s ?? "").trim().replace(/^"|"$/g, "");
  if(!t) return null;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/.exec(t);
  if(m) return mk(+m[1], +m[2], +m[3]);
  m = /^(\d{4})(\d{2})(\d{2})$/.exec(t);
  if(m) return mk(+m[1], +m[2], +m[3]);
  m = /^(\d{1,4})[/.\-](\d{1,2})[/.\-](\d{1,4})(?:[ T,].*)?$/.exec(t);
  if(m){
    const a = +m[1], b = +m[2], c = +m[3];
    if(m[1].length === 4 || fmt === "ymd") return mk(a, b, c);
    return fmt === "dmy" ? mk(c, b, a) : mk(c, a, b);
  }
  m = /^([A-Za-z]{3,9})\.? (\d{1,2}),? (\d{4})/.exec(t);
  if(m && monthOf(m[1])) return mk(+m[3], monthOf(m[1]), +m[2]);
  m = /^(\d{1,2})[ \-]([A-Za-z]{3,9})\.?,?[ \-](\d{4})/.exec(t);
  if(m && monthOf(m[2])) return mk(+m[3], monthOf(m[2]), +m[1]);
  return null;
}
const monthOf = name => { const s = String(name).toLowerCase(); return MONTHS[s.slice(0, 4)] || MONTHS[s.slice(0, 3)] || null; };
/** The numeric date order a column's values use: "dmy" when a first part above 12 is seen, else
    "mdy" (also when nothing tells them apart: the US order). */
export function guessDateFormat(values){
  let dmy = false, mdy = false;
  for(const v of values || []){
    const m = /^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2,4})/.exec(String(v ?? "").trim());
    if(!m) continue;
    if(+m[1] > 12) dmy = true;
    if(+m[2] > 12) mdy = true;
  }
  return dmy && !mdy ? "dmy" : "mdy";
}
/** A transaction type from a broker's action text, or null. Reinvested dividends are buys (the
    cash part is a separate dividend row in broker exports). */
export function actionOf(text){
  const t = String(text ?? "").trim().toLowerCase();
  if(!t) return null;
  if(/\b(stock )?split\b/.test(t)) return "split";
  if(/\b(sell|sold|sale|sell to close|sell short|sld)\b/.test(t)) return "sell";
  if(/\b(buy|bought|purchase|purchased|buy to open|reinvest|reinvestment|reinvested|bot)\b/.test(t)) return "buy";
  if(/\b(dividend|div|qualified dividend|cash dividend|ordinary dividend|cap(ital)? gain(s)? distribution)\b/.test(t)) return "dividend";
  if(/\b(deposit|contribution|transfer in|ach in|wire in|cash in|funds received|incoming)\b/.test(t)) return "deposit";
  if(/\b(withdrawal|withdraw|transfer out|ach out|wire out|cash out|disbursement|outgoing)\b/.test(t)) return "withdrawal";
  return null;
}
/** Each CSV row (after the header) as {line, tx | null, error}: `mapping` {field: column index},
    `dateFormat` ("auto": guessed from the column), `account` (the account id every row goes to,
    unless an Account column names one: `accountFor(name)` -> id). Numbers are taken as their
    absolute values (brokers sign them by direction; the action says which). */
export function mapRows(rows, mapping, { dateFormat = "auto", account = "", accountFor = null, header = 0 } = {}){
  const data = (rows || []).slice(header + 1);
  const col = (r, f) => mapping[f] >= 0 ? String(r[mapping[f]] ?? "").trim() : "";
  const fmt = dateFormat === "auto" ? guessDateFormat(data.map(r => col(r, "date"))) : dateFormat;
  return data.map((r, k) => {
    const line = header + k + 2;
    const skip = error => ({ line, tx: null, error });
    const date = parseDateText(col(r, "date"), fmt);
    if(!date) return skip(col(r, "date") ? `Date not read: ${col(r, "date").slice(0, 30)}` : "No date");
    const actText = col(r, "action");
    let type = actionOf(actText);
    const qRaw = parseNumber(col(r, "qty")), pRaw = parseNumber(col(r, "price")), aRaw = parseNumber(col(r, "amount"));
    const fRaw = parseNumber(col(r, "fees"));
    if(!type && mapping.action < 0 && qRaw != null) type = qRaw < 0 ? "sell" : "buy";
    if(!type) return skip(actText ? `Action not a transaction type here: ${actText.slice(0, 30)}` : "No action");
    const qty = qRaw != null ? Math.abs(qRaw) : 0, fees = fRaw != null ? Math.abs(fRaw) : 0;
    let price = pRaw != null ? Math.abs(pRaw) : null;
    const amount = aRaw != null ? Math.abs(aRaw) : null;
    if(type === "buy" || type === "sell"){
      if(price == null && amount != null && qty > 0) price = type === "buy" ? Math.max(0, (amount - fees) / qty) : (amount + fees) / qty;
    } else if(type === "dividend" || type === "deposit" || type === "withdrawal"){
      if(type !== "dividend" || !(qty > 0 && price != null)){ price = amount != null ? amount : price; }
    }
    const tx = { date, symbol: SYMBOL_TYPES.has(type) ? K(col(r, "symbol")) : "", type,
                 qty: type === "deposit" || type === "withdrawal" ? 0 : type === "dividend" && !(qty > 0 && pRaw != null) ? 0 : qty,
                 price: price ?? 0, fees, account: account || "", note: col(r, "note").slice(0, NOTE_MAX) };
    if(type === "split" && !(tx.qty > 0)){
      // "4:1" or "4 for 1" in the action or note
      const m = /(\d+(?:\.\d+)?)\s*(?::|for|-for-|\/)\s*(\d+(?:\.\d+)?)/i.exec(actText + " " + tx.note);
      if(m) tx.qty = Number(m[1]) / Number(m[2]);
    }
    const an = col(r, "account");
    if(an && typeof accountFor === "function") tx.account = accountFor(an) || tx.account;
    const errs = txErrors(tx);
    if(errs.length) return { line, tx: null, error: errs.map(e => `${fieldWord(e.field)}: ${e.msg.toLowerCase()}`).join("; ") };
    return { line, tx: normTx(tx), error: null };
  });
}
const fieldWord = f => ({ type: "Type", date: "Date", symbol: "Symbol", qty: "Quantity", price: "Price", fees: "Fees", account: "Account" }[f] || f);
/** What makes two transactions the same for duplicate detection (the note is not part of it). */
export function txKey(tx){
  const t = normTx(tx);
  return [t.date, t.symbol, t.type, round(t.qty, 6), round(t.price, 6), round(t.fees, 4), t.account].join("|");
}
/** `incoming` transactions each marked `dup: true` when it equals one already stored: counted as a
    multiset, so two equal rows in a file are both new the first time and both duplicates the
    second, and a row equal to one stored once is a duplicate once. */
export function markDuplicates(existing, incoming){
  const have = new Map();
  for(const t of existing || []){ const k = txKey(t); have.set(k, (have.get(k) || 0) + 1); }
  return (incoming || []).map(t => {
    const k = txKey(t), n = have.get(k) || 0;
    if(n > 0){ have.set(k, n - 1); return { ...t, dup: true }; }
    return { ...t, dup: false };
  });
}
/** Remember the mapping for a header layout (newest first, at most MAPPINGS_MAX). Mutates `list`. */
export function rememberMapping(list, sig, entry){
  const i = list.findIndex(m => m && m.sig === sig);
  if(i >= 0) list.splice(i, 1);
  list.unshift({ sig, ...entry });
  if(list.length > MAPPINGS_MAX) list.length = MAPPINGS_MAX;
  return list;
}
