/* ---------------- the position-size and risk calculator (item 35) ----------------
   A dialog on the chart's symbol (the tool rail's calculator, the chart's right-click menu, a click on
   a position drawing): account size, risk per trade, entry, stop, optional target -> the shares to buy
   or sell short, the position's value and share of the account, the amount at risk, the reward-to-risk
   ratio and the break-even win rate. The maths is risk-model.js's, the same the drawing uses.
   - Account size: the portfolio's value (item 28: all accounts or one), or an amount typed here; the
     choice, the amount, the risk and the ATR multiple are saved (prefs.js size*), the levels are not
     (they are kept while the calculator is used on that symbol).
   - It is the chart's symbol's, always (fix round 1): everything it shows, title and levels, follows the
     chart when its symbol changes under the dialog or while a level is being picked (follow()); levels
     typed for the old symbol are dropped, with a line that says so. While the load of another symbol is
     out it is that symbol's already: levels can be typed, and what needs its bars (the price, the ATR,
     the contract, the share count, the drawing) comes with them.
   - The entry can be pulled from the current price, the stop from ATR 14 × n of the bars on screen, and
     each level from a click on the chart: the dialog goes away meanwhile (a modal layer would keep the
     chart from being clicked), a toast says what to click (its button, Escape or another tool gives up),
     and it comes back with the level filled in. A click within 6 px of a line drawn on the chart (a
     price line, an alert, a support / resistance level, the average cost) takes that line's price. The
     level is the price on the axis at that height, whichever bar is under the pointer: a level has no bar
     (fix round 1; "Draw on chart" anchors it at the last bar, levelFactor, so in total-return mode its
     line too falls where the click was).
   - A double click does what its first click does (fix round 2): its second press reaches nothing of what
     the calculator's coming or going has put under the pointer (plot-drag.js dropSecondPress).
   - "Draw on chart" adds the Long / Short position drawing (position-tool.js) with these levels; opened
     on a drawing, "Update the drawing" and "Delete the drawing" change that one.
   Sizes only: nothing here is an order, and there is no broker connection anywhere in the app. */
import { $, toast, dismissToast } from "./dom.js";
import { state, viewOnScreen, ivLabel } from "./state.js";
import { normPrefs } from "./prefs.js";
import { setPrefs } from "./toolbar.js";
import { setTip } from "./tooltip.js";
import { showChartView } from "./layout.js";
import { modalOpened, modalClosed, trapTab } from "./modal.js";
import { registerChartMenuItem } from "./chart-menu.js";
import { headerFigures } from "./quote.js";
import { fmtPrice, fmtNum, pricePrec } from "./format.js";
import { parseNumber } from "./portfolio-model.js";
import { activeColumn, activeChart } from "./chart-instance.js";      // item 39: the calculator is the active chart's
import { setTool, setToolHandler, symbolDrawings, drawingById, updateDrawing, removeDrawing, restoreDrawing, isViewReady } from "./drawings.js";
import { dropSecondPress, trackPresses } from "./plot-drag.js";
import { initSizing, accountNow, riskNow, chartUnit, wantAccount, onSizing } from "./sizing.js";
import { initPositionTool, setPositionOpener, addPosition, positionInView, levelFactor, atrNow, priceDec, POSITION } from "./position-tool.js";
import { ATR_N, ATR_MULT_MAX, DEFAULT_RR, sideOf, sideWord, sizePosition, sizeErrors, atrStop, mirrorLevels, roundTo, snapLevel,
         ratioText, pctWords, qtyWords, amountText } from "./risk-model.js";

const K = s => String(s ?? "").trim().toUpperCase();
const fin = v => typeof v === "number" && Number.isFinite(v);
const pref = k => normPrefs(state.prefs)[k];
const el = (tag, cls, text) => { const e = document.createElement(tag); if(cls) e.className = cls; if(text != null) e.textContent = text; return e; };
const setText = (e, t) => { if(e && e.textContent !== t) e.textContent = t; };
const LEVELS = ["entry", "stop", "target"];
/** How often an open dialog follows the price, the ATR and the account (ms). */
export const REFRESH_MS = 2000;
/** Item 39: the chart the calculator works on (the active one) and its model (the page's state before there is one). */
const chart = () => activeChart();
const cm = () => chart()?.model ?? state;
/** The chart's symbol (a ratio too), also while its load is out (its bars come in a moment). */
const chartSym = () => K(cm().symbol);
/** The symbol whose bars are on screen: another one while a load is out. */
const shownSym = () => { const m = cm(); return K(m.shownView?.symbol || m.meta?.symbol || m.symbol); };

let started = false, wrap = null, dlg = null, body = null, titleEl = null, opener = null, timer = null, ui = null;
/** The numbers as typed for the chart's symbol: {symbol, side, entry, stop, target (texts), entryTyped,
    drawing (the id of the drawing it was opened on, or null), from (the symbol whose typed levels the
    chart moved away from under the dialog, or "")}. */
let draft = null;
/** Another symbol's bars are still on screen: nothing of them (price, ATR, contract) is the draft's. */
const waiting = () => !!draft && shownSym() !== draft.symbol;
let picking = null;                              // the level a click on the chart will fill, or null
export const isRiskDialogOpen = () => !!wrap && !wrap.hidden;

/* ---------------- reading the fields ---------------- */
/** A typed number: null when empty, NaN when it is none. */
export function readNum(text){
  const t = String(text ?? "").trim();
  if(!t) return null;
  const v = parseNumber(t);
  return v == null ? NaN : v;
}
const numText = (v, d) => fin(v) ? String(roundTo(v, d)) : "";
const plain = v => fin(v) ? fmtNum(v, 2).replace(/\.00$/, "") : "";
/** The current price the header shows for `sym`, or null (another symbol's bars are on screen). */
function lastPrice(sym = draft?.symbol){
  if(sym && sym !== shownSym()) return null;
  const f = headerFigures();
  if(f && fin(f.price)) return f.price;
  const cs = cm().candles, c = cs[cs.length - 1];
  return c && fin(c.close) ? c.close : null;
}
const freshDraft = sym => { const p = lastPrice(sym); return { symbol: sym, side: "long", entry: p != null ? numText(p, priceDec(chart(), p)) : "", entryTyped: false, stop: "", target: "", drawing: null, from: "" }; };
/** The decimals of a price of the draft's symbol. */
const decOf = p => waiting() ? pricePrec(p) : priceDec(chart(), p);
const decNow = () => decOf(readNum(draft?.entry) || lastPrice());
const atr = () => waiting() ? null : atrNow(chart());
/** The draft is the chart's symbol's: numbers typed for another are never shown, sized or drawn for it.
    True when it was another's until now. */
function follow(){
  const sym = chartSym(), was = draft;
  if(was && was.symbol === sym) return false;
  startFor(sym);
  if(was && (was.entryTyped || was.stop || was.target)) draft.from = was.symbol;
  if(ui) fillLevels();
  return true;
}
/** What the numbers say now (the same function the drawing uses). */
function figuresNow(){
  const acc = ui.accountTyped ? readNum(ui.account.value) : accountNow().size;
  const riskMode = ui.riskMode, risk = readNum(ui.risk.value);
  const n = { account: acc, riskMode, risk, entry: readNum(draft.entry), stop: readNum(draft.stop), target: readNum(draft.target) };
  const unit = chartUnit(draft.symbol, fin(n.entry) ? n.entry : lastPrice()), wait = waiting();
  const f = sizePosition({ ...n, unit });
  // what one unit is comes with the symbol's bars: no count until then
  if(wait) Object.assign(f, { qty: null, value: null, valuePct: null, risk: null, riskPct: null, reward: null, over: false, tooSmall: false });
  return { ...n, unit, wait, f };
}

/* ---------------- the dialog ---------------- */
function buildDialog(){
  if(wrap && wrap.isConnected) return;
  wrap = el("div", "pfo-wrap rk-wrap"); wrap.id = "rkWrap"; wrap.hidden = true;
  dlg = el("div", "pfo-dlg rk-dlg"); dlg.id = "rkDlg";
  dlg.setAttribute("role", "dialog"); dlg.setAttribute("aria-modal", "true"); dlg.setAttribute("aria-labelledby", "rkTitle");
  const head = el("div", "dlg-head");
  titleEl = el("h2", null, ""); titleEl.id = "rkTitle";
  const x = el("button", "dlg-x", "✕"); x.type = "button"; x.setAttribute("aria-label", "Close"); setTip(x, "Close (Esc)");
  x.addEventListener("click", () => closeRiskDialog());
  head.append(titleEl, x);
  body = el("div", "dlg-body pfo-body");
  dlg.append(head, body);
  wrap.append(dlg);
  document.body.append(wrap);
  wrap.addEventListener("mousedown", e => { if(e.target === wrap){ e.preventDefault(); closeRiskDialog(); } });
  dlg.addEventListener("keydown", e => {
    if(e.key === "Escape"){ e.preventDefault(); e.stopPropagation(); closeRiskDialog(); return; }
    trapTab(e, dlg);
  });
}
let fid = 0;
function field(host, { id, label, input, hint = "" }){
  const row = el("div", "pfo-field"); row.dataset.f = id;
  const lab = el("label", "pfo-lab", label); lab.htmlFor = input.id = `rk-${id}-${++fid}`;
  const line = el("div", "rk-line");
  line.append(input);
  const acts = el("div", "rk-acts");
  const h = el("p", "pfo-hint", hint); h.id = input.id + "-hint";
  const err = el("p", "pfo-err"); err.id = input.id + "-err"; err.hidden = true;
  input.setAttribute("aria-describedby", h.id);
  row.append(lab, line, acts, h, err);
  host.append(row);
  return { row, lab, input, line, acts, hint: h, err };
}
function showErr(f, msg){
  setText(f.err, msg || "");
  if(f.err.hidden !== !msg) f.err.hidden = !msg;
  const by = msg ? `${f.err.id} ${f.hint.id}` : f.hint.id;
  if(f.input.getAttribute("aria-describedby") !== by) f.input.setAttribute("aria-describedby", by);
  if(!!msg !== f.input.hasAttribute("aria-invalid")){ if(msg) f.input.setAttribute("aria-invalid", "true"); else f.input.removeAttribute("aria-invalid"); }
}
const numIn = () => { const i = el("input", "pfo-in num"); i.type = "text"; i.inputMode = "decimal"; i.autocomplete = "off"; i.spellcheck = false; return i; };
function btn(text, cls, run, tip = ""){
  const b = el("button", cls || "btn rk-b", text); b.type = "button";
  if(tip) setTip(b, tip);
  b.addEventListener("click", run);
  return b;
}
/** A pair of toggle buttons (one pressed): -> {host, set(id)}. */
function pair(label, items, run){
  const host = el("div", "rk-seg"); host.setAttribute("role", "group"); host.setAttribute("aria-label", label);
  const bs = items.map(([id, text, name]) => { const b = btn(text, "pf-wbtn", () => run(id)); b.dataset.v = id; if(name) b.setAttribute("aria-label", name); host.append(b); return b; });
  return { host, set: id => { for(const b of bs){ const on = b.dataset.v === id ? "true" : "false"; if(b.getAttribute("aria-pressed") !== on) b.setAttribute("aria-pressed", on); } } };
}

function buildForm(){
  body.textContent = "";
  const form = el("form", "pfo-form rk-form"); form.noValidate = true;
  form.addEventListener("submit", e => { e.preventDefault(); saveSettings(); paint(); });   // Enter: nothing is drawn by it
  const u = ui = { riskMode: riskNow().riskMode, accountTyped: false };
  u.side = pair("Direction", [["long", "Long"], ["short", "Short"]], setSide);
  const top = el("div", "rk-top"); top.append(u.side.host);
  const grid = el("div", "pfo-grid rk-grid");

  // account size: the portfolio's value or an amount typed
  u.account = numIn(); u.fAccount = field(grid, { id: "size", label: "Account size", input: u.account });
  u.from = el("select", "pfo-in rk-from"); u.from.setAttribute("aria-label", "Account size from");
  u.fAccount.acts.append(u.from);
  u.account.addEventListener("input", () => { u.accountTyped = true; u.from.value = "typed"; paint(); });
  u.account.addEventListener("change", () => { saveSettings(); paint(); });
  u.from.addEventListener("change", () => {
    const size = accountNow().size, from = u.from.value;
    u.accountTyped = false;
    // the first amount typed starts from the one shown
    setPrefs({ sizeFrom: from, ...(from === "typed" && pref("sizeAccount") == null && size != null ? { sizeAccount: roundTo(size, 2) } : {}) });
    u.from.value = from;
    fillAccount(true); paint();
    if(u.from.value === "typed"){ u.account.focus(); u.account.select?.(); }
  });

  // risk per trade: a percentage of the account, or an amount
  u.risk = numIn(); u.fRisk = field(grid, { id: "risk", label: "Risk per trade", input: u.risk });
  u.mode = pair("Risk per trade as", [["pct", "%", "% of the account"], ["usd", "$", "$ amount"]], setRiskMode);
  u.fRisk.line.append(u.mode.host);
  u.risk.addEventListener("input", () => paint());
  u.risk.addEventListener("change", () => { saveSettings(); paint(); });

  // the levels
  u.f = {};
  for(const part of LEVELS){
    const i = numIn();
    u.f[part] = field(grid, { id: part, label: part === "entry" ? "Entry" : part === "stop" ? "Stop" : "Target (optional)", input: i });
    i.addEventListener("input", () => { draft[part] = i.value; if(part === "entry") draft.entryTyped = true; paint(); });
  }
  u.lastBtn = btn("", "btn rk-b", () => { const p = lastPrice(); if(p != null){ setLevel("entry", p); draft.entryTyped = false; } paint(); }, "Use the current price as the entry");
  u.f.entry.acts.append(u.lastBtn);
  u.atrBtn = btn("ATR stop", "btn rk-b", useAtr, "Put the stop this many ATRs from the entry");
  u.mult = numIn(); u.mult.classList.add("rk-mult"); u.mult.setAttribute("aria-label", "ATR multiple"); u.mult.maxLength = 6;
  u.mult.addEventListener("change", () => {
    const v = readNum(u.mult.value);
    if(fin(v) && v > 0 && v <= ATR_MULT_MAX) setPrefs({ sizeAtrMult: v });
    u.mult.value = numText(pref("sizeAtrMult"), 2);
    paint();
  });
  u.mult.addEventListener("input", () => paint());
  for(const part of LEVELS){
    const b = btn("Pick on chart", "btn rk-b rk-pick", () => startPick(part), `Click the ${part} on the chart`);
    b.setAttribute("aria-label", `Pick on chart: the ${part}`);
    u.f[part].acts.append(b);
  }
  const x = el("span", "rk-x", "×"); x.setAttribute("aria-hidden", "true");
  u.f.stop.acts.append(u.atrBtn, x, u.mult);

  // the result
  u.out = el("div", "rk-out");
  u.lead = el("p", "rk-lead"); u.lead.setAttribute("role", "status");
  u.dl = el("dl", "rk-dl");
  u.rows = {};
  for(const [id, label, tip] of [["value", "Position value"], ["risk", "At risk"], ["stop", "Stop distance"], ["target", "Target distance"],
                                 ["reward", "Profit at the target"], ["rr", "Reward to risk", "The target's distance from the entry ÷ the stop's"],
                                 ["even", "Break-even win rate", "The share of such trades that must win for the wins to pay for the losses, before costs"]]){
    const row = el("div", "rk-row"), dt = el("dt", null, label), dd = el("dd", "num", "—");
    row.dataset.r = id;
    if(tip) setTip(dt, tip);
    row.append(dt, dd); u.dl.append(row); u.rows[id] = { row, dt, dd };
  }
  u.notes = el("div", "rk-notes");
  u.out.append(u.lead, u.dl, u.notes);

  const acts = el("div", "pfo-acts");
  u.draw = btn("Draw on chart", "btn primary", drawOnChart);
  u.del = btn("Delete the drawing", "btn danger", deleteDrawing); u.del.hidden = true;
  acts.append(u.draw, u.del, btn("Close", "btn", () => closeRiskDialog()));
  const foot = el("p", "pfo-hint rk-foot", "Sizes only, before costs and slippage. ChartDesk never places orders.");
  form.append(top, grid, u.out, acts, foot);
  body.append(form);
}

/* ---------------- what the fields show ---------------- */
function fillAccount(force = false){
  const a = accountNow();
  const opts = [...a.accounts.map(x => [x.id, x.id === "all" ? (a.accounts.length > 1 ? "Portfolio value (all accounts)" : "Portfolio value") : `${x.name} (portfolio)`]), ["typed", "Amount typed here"]];
  const sig = JSON.stringify(opts);
  if(ui.from.dataset.sig !== sig){
    ui.from.dataset.sig = sig;
    ui.from.textContent = "";
    for(const [v, t] of opts){ const o = el("option", null, t); o.value = v; ui.from.append(o); }
  }
  if(ui.from.hidden !== !a.accounts.length) ui.from.hidden = !a.accounts.length;
  if(ui.accountTyped){ ui.from.value = "typed"; return; }          // being typed: not touched
  ui.from.value = a.from;
  const here = document.activeElement === ui.account;
  if(!force && here && ui.account.value) return;                   // under the cursor
  const t = a.size != null ? plain(a.size) : "";
  if(ui.account.value === t) return;
  ui.account.value = t;
  if(here) ui.account.select?.();                                  // opened before the portfolio's first prices: typing still replaces it
}
function fillRisk(){
  ui.riskMode = pref("sizeRiskMode");
  const v = ui.riskMode === "usd" ? pref("sizeRiskUsd") : pref("sizeRiskPct");
  ui.risk.value = fin(v) ? (ui.riskMode === "usd" ? plain(v) : numText(v, 4)) : "";
  ui.mode.set(ui.riskMode);
}
function fillLevels(){
  for(const part of LEVELS) if(ui.f[part].input.value !== draft[part]) ui.f[part].input.value = draft[part];
}
const cur = () => chartUnit(draft.symbol, readNum(draft.entry)).currency;
const money = (v, o) => amountText(v, cur(), { fmt: fmtNum, ...o });
function note(text, warn = false){ return { text, warn }; }
/** The lines under the figures: what the reader should know about them. */
function notesFor({ unit, f }){
  const out = [], a = accountNow(), one = unit.one;
  if(draft.from) out.push(note(`The chart is on ${draft.symbol} now: the levels typed for ${draft.from} are not used.`, true));
  if(!ui.accountTyped && a.unpriced) out.push(note(`${a.unpriced === 1 ? "1 position has" : a.unpriced + " positions have"} no price yet and ${a.unpriced === 1 ? "is" : "are"} not in the portfolio value.`, true));
  if(f.tooSmall && fin(f.perUnit)) out.push(note(unit.kind === "coin" ? "The risk is too small for a position." : `Too small a risk: one ${one} risks ${money(f.perUnit)}.`, true));
  if(f.over) out.push(note(`More than the account: at most ${qtyWords(f.maxQty, unit, fmtPrice)} without borrowing, risking ${money(f.maxRisk)}.`, true));
  if(unit.kind === "contract") out.push(note(unit.known ? `One contract is ${fmtPrice(unit.mult, unit.mult < 1 ? 1 : 0)} × the price; its value is notional (futures trade on margin).`
                                                        : "This contract's size is not known here: the figures are for 1 × the price."));
  else if(unit.kind === "fx") out.push(note(`Counted in ${unit.many}; its value is notional (currencies trade on margin).`));
  else if(unit.kind === "index") out.push(note("An index cannot be bought itself: use this as a guide for a fund or a future on it."));
  else if(unit.kind === "ratio") out.push(note("A ratio cannot be bought itself."));
  else if(unit.kind === "series") out.push(note("A FRED series cannot be bought: use this as a guide only."));      // item 25
  if(unit.currency !== "USD") out.push(note(`Prices are in ${unit.currency}: the account size and every amount are taken as ${unit.currency} (nothing is converted).`));
  return out;
}
function paintNotes(list){
  const sig = JSON.stringify(list);
  if(ui.notes.dataset.sig === sig) return;
  ui.notes.dataset.sig = sig;
  ui.notes.textContent = "";
  for(const n of list) ui.notes.append(el("p", "rk-note" + (n.warn ? " warn" : ""), n.text));
}
/** Everything the numbers decide, compare-first. */
function paint(){
  if(!isRiskDialogOpen() || !ui) return;
  follow();                                                         // the chart moved on (a load, another window's Import)
  setText(titleEl, `Position size · ${draft.symbol}`);            // with the figures: never another symbol's
  const n = figuresNow(), { f, unit, wait } = n, dec = decNow(), errs = f.errors;
  const side = f.side || draft.side;
  if(f.side && draft.side !== f.side) draft.side = f.side;
  ui.side.set(side);
  // fields
  showErr(ui.fAccount, errs.account); showErr(ui.fRisk, errs.risk);
  for(const part of LEVELS) showErr(ui.f[part], errs[part]);
  setText(ui.fAccount.hint, "");
  setText(ui.fRisk.hint, ui.riskMode === "pct" ? (fin(f.budget) ? `${money(f.budget)} of the account` : "Percent of the account")
                                               : fin(f.budget) && fin(n.account) && n.account > 0 && !errs.account ? `${pctWords(f.budget / n.account * 100, { sign: false })} of the account` : `Amount in ${unit.currency}`);
  const p = lastPrice();
  setText(ui.lastBtn, p != null ? `Last ${fmtPrice(p, decOf(p))}` : "Last price");
  if(ui.lastBtn.disabled !== (p == null)) ui.lastBtn.disabled = p == null;
  // the ATR of the bars on screen, at the chart's interval
  const av = atr(), mult = readNum(ui.mult.value), okMult = fin(mult) && mult > 0 && mult <= ATR_MULT_MAX;
  const iv = ivLabel(viewOnScreen(cm()).interval);
  const at = okMult ? atrStop({ entry: n.entry, atr: av, mult, side, dec }) : null;
  setText(ui.f.stop.hint, wait ? "The chart is still loading" : av == null ? `ATR ${ATR_N} needs ${ATR_N} bars on the chart` : !okMult ? `ATR multiple: above 0, at most ${ATR_MULT_MAX}`
                                      : `ATR ${ATR_N} (${iv} bars) ${fmtPrice(av, dec)}` + (at != null ? ` → ${fmtPrice(at, dec)}` : ""));
  if(ui.atrBtn.disabled !== (at == null)) ui.atrBtn.disabled = at == null;
  // the result
  const verb = side === "short" ? "to sell short" : "to buy";
  let lead = "";
  if(wait) lead = `Loading ${draft.symbol}…`;
  else if(fin(f.qty)) lead = `${qtyWords(f.qty, unit, fmtPrice)} ${unit.tradable ? verb : sideWord(side).toLowerCase()}`;
  else if(errs.account || errs.risk || errs.entry || errs.stop) lead = "Check the numbers above";
  else if(!fin(n.entry) || !fin(n.stop)) lead = "Enter the entry and the stop";
  else if(!fin(n.risk)) lead = "Enter the risk per trade";
  else lead = "Enter your account size";
  setText(ui.lead, lead);
  ui.lead.classList.toggle("ok", fin(f.qty) && !f.tooSmall);
  const row = (id, text, show = true) => { setText(ui.rows[id].dd, text); if(ui.rows[id].row.hidden !== !show) ui.rows[id].row.hidden = !show; };
  setText(ui.rows.value.dt, unit.margined ? "Position value (notional)" : "Position value");
  row("value", fin(f.value) ? money(f.value) + (fin(f.valuePct) ? ` · ${pctWords(f.valuePct, { sign: false, digits: 1 })} of the account` : "") : "—");
  row("risk", fin(f.risk) ? money(f.risk) + (fin(f.riskPct) ? ` · ${pctWords(f.riskPct, { sign: false })} of the account` : "") : "—");
  row("stop", fin(f.stopPct) ? `${fmtPrice(Math.abs(n.entry - n.stop), dec)} (${pctWords(f.stopPct)})` : "—");
  const hasT = fin(f.rr);
  row("target", hasT ? `${fmtPrice(Math.abs(n.target - n.entry), dec)} (${pctWords(f.targetPct)})` : "—", hasT);
  row("reward", fin(f.reward) ? money(f.reward) : "—", hasT && fin(f.reward));
  row("rr", hasT ? ratioText(f.rr) : "—");
  row("even", hasT ? pctWords(f.breakEven, { sign: false, digits: 1 }) : "—");
  paintNotes(notesFor({ ...n, f }));
  // the drawing
  const onDrawing = !!draft.drawing && !!chart() && !!drawingById(chart(), draft.drawing);
  setText(ui.draw, onDrawing ? "Update the drawing" : "Draw on chart");
  if(ui.del.hidden === onDrawing) ui.del.hidden = !onDrawing;
  const can = fin(f.stopPct) && !errs.target && !!chart() && isViewReady(chart());
  if(ui.draw.disabled !== !can) ui.draw.disabled = !can;
}
function refresh(){
  if(!isRiskDialogOpen()) return;
  if(!draft.entry && !draft.entryTyped && document.activeElement !== ui.f.entry.input){      // its first price came only now
    const p = lastPrice();
    if(p != null){ setLevel("entry", p); draft.entryTyped = false; }
  }
  fillAccount();
  paint();
}

/* ---------------- the fields' actions ---------------- */
function setLevel(part, price){
  const t = numText(price, decOf(price));
  draft[part] = t;
  if(part === "entry") draft.entryTyped = true;
  if(ui) ui.f[part].input.value = t;
}
/** Long / Short: the levels' own side decides; choosing the other mirrors the stop and the target. */
function setSide(side){
  const e = readNum(draft.entry), s = readNum(draft.stop), t = readNum(draft.target), has = sideOf(e, s);
  draft.side = side;
  if(has && has !== side){
    const m = mirrorLevels({ entry: e, stop: s, target: fin(t) ? t : null }, decNow());
    if(fin(m.stop) && m.stop > 0){ draft.stop = numText(m.stop, 8); if(fin(m.target)) draft.target = numText(m.target, 8); }
    fillLevels();
  }
  paint();
}
function setRiskMode(mode){
  if(mode === ui.riskMode) return;
  const { f } = figuresNow();
  const patch = { sizeRiskMode: mode };
  // an amount for the first time: what the percentage makes now
  if(mode === "usd" && pref("sizeRiskUsd") == null && fin(f.budget)) patch.sizeRiskUsd = roundTo(f.budget, 2);
  saveSettings();
  setPrefs(patch);
  fillRisk(); paint();
}
function useAtr(){
  const n = figuresNow(), mult = readNum(ui.mult.value);
  const p = atrStop({ entry: n.entry, atr: atr(), mult, side: draft.side, dec: decNow() });
  if(p != null){
    if(mult !== pref("sizeAtrMult")) setPrefs({ sizeAtrMult: mult });
    setLevel("stop", p);
  }
  paint();
}
/** The settings as typed, when they are numbers in range (the levels are not settings). */
function saveSettings(){
  if(!ui) return;
  const acc = readNum(ui.account.value), risk = readNum(ui.risk.value), errs = sizeErrors({ account: acc, riskMode: ui.riskMode, risk });
  const patch = {};
  if(ui.accountTyped && !errs.account){ patch.sizeFrom = "typed"; patch.sizeAccount = acc; }
  if(!errs.risk && fin(risk)) patch[ui.riskMode === "usd" ? "sizeRiskUsd" : "sizeRiskPct"] = risk;
  if(Object.keys(patch).length) setPrefs(patch);
  if(ui.accountTyped && !errs.account) ui.accountTyped = false;
}

/* ---------------- a level from the chart ---------------- */
function startPick(part){
  saveSettings();
  const inst = chart();
  if(!inst?.view.hasSeries() || !isViewReady(inst)){ toast("The chart is still loading"); return; }
  picking = part;
  hideDialog();
  showChartView();                                         // a phone: the chart's view
  setTool("risk-pick");
  toast(`Click the ${part} on the chart`, 0, { id: "risk-pick", sticky: true, dismissLabel: "Hide this message",
    action: { label: "Cancel", run: () => setTool("cross") } });
  activeColumn()?.focus?.({ preventScroll: true });
}
/** The click (drawings.js: one click, then the tool is put down): the level, snapped to a line drawn within 6 px. */
function picked(ctx){
  const part = picking; picking = null;
  dismissToast("risk-pick");
  follow();                                                // another symbol's bars were clicked: its levels
  const inst = ctx.chart || chart(), v = inst.view;                 // item 39: the chart clicked
  const y = p => (v.hasSeries() ? v.priceToY(p) : null);
  const lines = [...symbolDrawings(inst).filter(d => d.type === "hline").map(d => d.price), ...v.alertInfo().map(a => a.price),
                 ...v.levelInfo().map(l => l.price), ...v.refInfo().map(l => l.price), v.positionInfo()?.line?.price].filter(fin).map(price => ({ price, y: y(price) }));
  const snapped = snapLevel(ctx.y, lines);
  const price = (snapped ?? ctx.price) / levelFactor(inst, draft.drawing);       // total return: where its line is drawn
  if(fin(price) && price > 0) setLevel(part, price);
  reopen(part);
}
/** Put down without a click: Escape or the toast's Cancel brings the dialog back; another tool is used instead. */
function pickCancelled(next){
  const part = picking; picking = null;
  dismissToast("risk-pick");
  if(part && next === "cross") reopen(part);
}
function reopen(part){
  showDialog();
  const i = ui.f[part].input;
  i.focus(); i.select?.();
}

/* ---------------- the drawing ---------------- */
function drawOnChart(){
  saveSettings();
  if(follow()){ refresh(); return; }                       // the chart moved on a moment ago: these were another symbol's levels
  const n = figuresNow(), { f } = n, dec = decNow();
  const inst = chart();
  if(!f.side || f.errors.target || !inst || !isViewReady(inst)) return;
  const target = fin(n.target) ? n.target : roundTo(n.entry + (f.side === "short" ? -1 : 1) * Math.abs(n.entry - n.stop) * DEFAULT_RR, dec);
  const spec = { side: f.side, entry: n.entry, stop: n.stop, target };
  let id = draft.drawing && drawingById(inst, draft.drawing) ? draft.drawing : null;
  const update = !!id;
  if(update) updateDrawing(inst, id, spec);
  else id = addPosition(inst, spec);
  if(!id){ toast(target > 0 ? "The chart is still loading" : "A short's target must be above zero"); return; }
  const word = `${sideWord(f.side)} position`;
  closeRiskDialog({ toChart: true });
  const seen = positionInView(inst, id), done = `${word} ${update ? "updated" : "drawn"}`;
  toast(seen === "all" ? done : `${done}; ${seen === "part" ? "part of it" : "it"} is outside the prices in view (drag the price axis to see it)`, 6000, { id: "pos" });
}
function deleteDrawing(){
  if(follow()){ refresh(); return; }
  const inst = chart(), id = draft.drawing, d = id && inst ? drawingById(inst, id) : null, sym = cm().symbol;
  draft.drawing = null;
  if(d) removeDrawing(inst, id);
  closeRiskDialog({ toChart: true });
  draft = null;                                            // its numbers went with it
  if(d) toast(`${sideWord(d.side)} position deleted`, 8000, { id: "pos-del-" + id, action: { label: "Undo", run: () => restoreDrawing(sym, d) } });   // its own: the way back outlives the other messages
}

/* ---------------- opening and closing ---------------- */
function startFor(sym){ draft = freshDraft(sym); }
function showDialog(){
  buildDialog();
  buildForm();
  ui.mult.value = numText(pref("sizeAtrMult"), 2);
  fillRisk(); fillLevels();
  wrap.hidden = false;
  modalOpened(wrap);
  dropSecondPress(wrap);                                   // a double click on a line, on the chart while picking, on the rail's button: opened, no more
  wantAccount("dialog", true);
  fillAccount(true);
  paint();
  clearInterval(timer);
  timer = setInterval(refresh, REFRESH_MS);
}
function hideDialog(){
  if(!wrap || wrap.hidden) return;
  wrap.hidden = true;
  modalClosed(wrap);
  dropSecondPress(document);                               // a double click on "Pick on chart" arms the pick: it does not click the chart under it too
  clearInterval(timer); timer = null;
  wantAccount("dialog", false);
  body.textContent = ""; ui = null;
}
/** Open the calculator on the chart's symbol: `stop` (a level) filled in, or a position `drawing`'s levels. */
export function openRiskDialog({ stop = null, drawing = null } = {}){
  if(!started) return;
  if(!isRiskDialogOpen()) opener = document.activeElement;
  if(picking){ picking = null; setTool("cross"); }          // a level was being picked: not any more
  dismissToast("risk-pick"); dismissToast("pos");
  const sym = chartSym();
  // the numbers typed for this symbol are still there; a price nobody typed is today's again
  if(!draft || draft.symbol !== sym || drawing || (draft.drawing && !drawing)) startFor(sym);
  else if(!draft.entryTyped) draft.entry = freshDraft(sym).entry;
  draft.from = "";
  if(drawing && drawing.type === POSITION){
    Object.assign(draft, { side: drawing.side, entry: numText(drawing.entry, 8), stop: numText(drawing.stop, 8), target: numText(drawing.target, 8), entryTyped: true, drawing: drawing.id });
  }
  if(fin(stop) && stop > 0) draft.stop = numText(stop, decOf(stop));
  showDialog();
  // the first thing still to be said: the account, then the stop (the entry comes with the bars still loading)
  const first = accountNow().size == null && ui.riskMode === "pct" ? ui.account : draft.entry || waiting() ? ui.f.stop.input : ui.f.entry.input;
  first.focus(); first.select?.();
}
export function closeRiskDialog({ toChart = false } = {}){
  if(!isRiskDialogOpen()) return;
  saveSettings();
  hideDialog();
  const back = !toChart && opener && document.contains?.(opener) && opener !== document.body && opener.offsetParent !== null ? opener : activeColumn();
  opener = null;
  if(toChart) showChartView();
  back?.focus?.({ preventScroll: true });
}
/** Settings keys changed here or in another tab (toolbar.js applyPrefs, after sizing.js). */
export function riskPrefsChanged(changed){
  if(!isRiskDialogOpen() || !changed) return;
  if(changed.some(k => k === "sizeRiskMode" || k === "sizeRiskPct" || k === "sizeRiskUsd") && document.activeElement !== ui.risk) fillRisk();
  if(changed.includes("sizeAtrMult") && document.activeElement !== ui.mult) ui.mult.value = numText(pref("sizeAtrMult"), 2);
  fillAccount(); paint();
}
/** New bars on screen, or the view before a failed load put back (loader.js): an open dialog follows at once. */
export function riskTick(){ refresh(); }
/** Wired before the alert lines (main.js): a position line's end handles win over an alert line there. */
export function initRisk(){
  if(started) return;
  started = true;
  initSizing();
  initPositionTool();
  trackPresses();
  setPositionOpener(d => openRiskDialog({ drawing: d }));
  setToolHandler("risk-pick", picked, { needsBar: false, cancel: pickCancelled });
  onSizing(() => { if(isRiskDialogOpen()){ fillAccount(); paint(); } }, "risk");
  $("#riskBtn")?.addEventListener("click", () => openRiskDialog());
  registerChartMenuItem({ id: "risk", order: 30, label: ctx => `Position size with the stop at ${fmtPrice(ctx.price, priceDec(ctx.chart || chart(), ctx.price))}…`,
    run: ctx => {
      const sym = chartSym();
      if(ctx.symbol && K(ctx.symbol) !== sym) toast(`The chart is on ${sym} now`);      // another symbol's price
      else openRiskDialog({ stop: ctx.price });
    } });
}
/** What it shows now (tests, the checker). */
export const riskInfo = () => ({ open: isRiskDialogOpen(), picking, draft: draft ? { ...draft } : null, ...(isRiskDialogOpen() ? figuresNow() : {}),
  lead: ui?.lead?.textContent || "", rows: ui ? Object.fromEntries(Object.entries(ui.rows).filter(([, r]) => !r.row.hidden).map(([k, r]) => [k, r.dd.textContent])) : {},
  notes: ui ? [...ui.notes.children].map(p => p.textContent) : [] });
export function resetRiskForTests(){
  if(wrap && !wrap.hidden){ wrap.hidden = true; modalClosed(wrap); }
  clearInterval(timer); timer = null; started = false; wrap = dlg = body = titleEl = opener = ui = draft = picking = null;
  setToolHandler("risk-pick", null);
}
