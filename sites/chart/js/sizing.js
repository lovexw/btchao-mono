/* ---------------- position sizing: the account and the risk settings (item 35) ----------------
   One answer for the calculator (js/risk.js) and the position drawings (js/position-tool.js):
   - the account size: the portfolio's value (item 28; all accounts or one) when there are transactions,
     else the amount typed in the calculator (settings sizeFrom, sizeAccount);
   - the risk per trade (sizeRiskMode, sizeRiskPct, sizeRiskUsd) and the ATR multiple.
   While the calculator is open, or a position drawing that uses the portfolio's value is on the chart,
   the held symbols' quotes ride the watchlist's one call (addQuoteSymbols "sizing"); onSizing listeners
   hear, at most once a frame, that the account's value may have moved. */
import { state } from "./state.js";
import { activeChart, charts } from "./chart-instance.js";
import { normPrefs } from "./prefs.js";
import { portfolioAccounts, heldSymbols, onPortfolioChange } from "./portfolio.js";
import { addQuoteSymbols, quoteSymbolsChanged, onRowFigures } from "./watchlist.js";
import { onQuotes } from "./quote-store.js";
import { frameCoalescer } from "./frames.js";
import { sizingUnit, sizePosition } from "./risk-model.js";

const K = s => String(s ?? "").trim().toUpperCase();
const pref = k => normPrefs(state.prefs)[k];
/** The portfolio's value is worked out again at most this often without a change told (the chart's
    own ticks move a held chart symbol's price). */
export const ACCOUNT_AGE_MS = 1000;

let started = false, dirty = true;
let cache = { at: 0, prefs: null, val: null };
const wants = new Set();                         // "dialog", "chart": who uses the portfolio's value now
const listeners = new Map();
const tell = frameCoalescer(() => { for(const fn of [...listeners.values()]){ try{ fn(); }catch(e){ /* a listener must not stop the others */ } } });

/** The account size in force: {size (null: not known), from: "typed" | "all" | an account id, name,
    unpriced (positions not in the value), accounts: [{id, name, value, unpriced}] (the choices)}. */
export function accountNow(now = Date.now()){
  if(!dirty && cache.val && cache.prefs === state.prefs && now - cache.at < ACCOUNT_AGE_MS && now >= cache.at) return cache.val;
  const accounts = portfolioAccounts(), from = pref("sizeFrom"), typed = pref("sizeAccount");
  const a = from === "typed" ? null : accounts.find(x => x.id === from) || accounts[0] || null;
  let val;
  if(a && a.value > 0) val = { size: a.value, from: a.id, name: a.name, unpriced: a.unpriced, accounts };
  // nothing priced yet (the first seconds of a session): not known, rather than a typed amount from before
  else if(a && a.unpriced) val = { size: null, from: a.id, name: a.name, unpriced: a.unpriced, accounts };
  else val = { size: typed, from: "typed", name: "", unpriced: 0, accounts };
  cache = { at: now, prefs: state.prefs, val }; dirty = false;
  return val;
}
/** {riskMode, risk (the percent or the amount; null: no amount set)}. */
export function riskNow(){
  const p = normPrefs(state.prefs);
  return { riskMode: p.sizeRiskMode, risk: p.sizeRiskMode === "usd" ? p.sizeRiskUsd : p.sizeRiskPct };
}
/** How a position in `symbol` (default: the active chart's) is counted (risk-model.js sizingUnit); item 39: from the
    meta of a chart showing it. */
export function chartUnit(symbol = (activeChart()?.model ?? state).symbol, price = null){
  const m = charts().map(c => c.model.meta).find(x => x && K(x.symbol) === K(symbol))
         ?? (state.meta && K(state.meta.symbol) === K(symbol) ? state.meta : null);
  return sizingUnit(symbol, { type: m?.instrumentType || "", currency: m?.currency || "", price });
}
/** A position's figures with the settings in force (the drawing's, and the calculator's defaults). */
export function figuresFor({ entry, stop, target }, symbol = (activeChart()?.model ?? state).symbol){
  return sizePosition({ account: accountNow().size, ...riskNow(), entry, stop, target, unit: chartUnit(symbol, entry) });
}

/** `who` ("dialog" | "chart") uses the account's value now, or no longer. */
export function wantAccount(who, on){
  if(wants.has(who) === !!on) return;
  if(on) wants.add(who); else wants.delete(who);
  if(started) quoteSymbolsChanged();
}
const quoteSyms = () => wants.size && pref("sizeFrom") !== "typed" ? heldSymbols() : [];
/** fn() when the account's value may have moved. */
export function onSizing(fn, id = fn){
  listeners.set(id, fn);
  return () => { if(listeners.get(id) === fn) listeners.delete(id); };
}
function moved(){ dirty = true; if(wants.size) tell.push(); }
/** Settings keys changed (toolbar.js applyPrefs). */
export function sizingPrefsChanged(changed){
  if(!started || !changed || !changed.some(k => k.startsWith("size") || k === "privacy" || k === "thousands")) return;
  if(changed.includes("sizeFrom")) quoteSymbolsChanged();
  dirty = true;
  tell.push();
}
export function initSizing(){
  if(started) return;
  started = true;
  addQuoteSymbols("sizing", quoteSyms);
  const held = k => wants.size > 0 && heldSymbols().includes(K(k));
  onQuotes(keys => { if(keys.some(held)) moved(); }, "sizing");
  onRowFigures(sym => { if(held(sym)) moved(); }, "sizing");
  onPortfolioChange(() => { dirty = true; tell.push(); }, "sizing");
}
/** What it holds now (tests, the checker). */
export const sizingInfo = () => ({ account: accountNow(), ...riskNow(), wants: [...wants], quoteSyms: quoteSyms() });
export function resetSizingForTests(){
  started = false; dirty = true; cache = { at: 0, prefs: null, val: null };
  wants.clear(); listeners.clear(); addQuoteSymbols("sizing", null);
}
