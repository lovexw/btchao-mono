/* ---------------- the Portfolio tab's "Dividend income" section (item 29) ----------------
   Painted by js/portfolio.js after Allocation from js/dividends-model.js's dividendModel (rates
   from the held quotes / summaries, payment dates from the full daily histories the value chart
   already asks: no request of its own). Every text, class, attribute and bar height is written
   compare-first; a list is rebuilt only when what it shows changed, and the paying holdings'
   rows (whose yields follow every quote tick) are kept per symbol and updated in place.
   - Rows: projected annual income, portfolio yield, yield on cost, received this year and in all.
   - The next 12 months as bars (--div-bar, item 42's tokens), a hover tooltip per month and the
     whole list in the chart's accessible name; the tallest month's amount as the scale.
   - The paying holdings (income a year, yield, yield on cost; a row opens the chart).
   - Each payer's next ex-date (announced, or "est." projected) with what its shares would get.
   - Past ex-dates of the last 12 months that no dividend transaction records, each with "Add"
     (one click: the transaction goes in through item 28's save path, with Undo) and ✎ (the form,
     filled in, to change it first, e.g. the tax withheld); "Add all" for every one. One whose pay
     date is still to come says "not paid yet" (fix round 2: the broker's next export holds it).
   - Fix round 2: dividends recorded twice (one added here and a broker's row for the same
     ex-date), each with "Remove" for the one added here (Undo).
   Every element's visibility is decided once per paint (fix round 2: no hidden flip and back). */
import { setTip } from "./tooltip.js";
import { mountEmptyState, clearEmptyState } from "./empty-state.js";
import { money as perShareMoney } from "./events.js";
import { trimNum, cashOf } from "./portfolio-model.js";
import { RATE_WORDS, monthShort, monthLong, barHeights, OFFER_DAYS } from "./dividends-model.js";

export const OFFERS_SHOWN = 5;
export const FOCUS_WAIT_MS = 3000;
const FREQ_WORDS = { 12: "monthly", 4: "quarterly", 2: "每年两次", 1: "yearly" };
const pct = v => v == null ? "—" : (v * 100).toFixed(2) + "%";
/** Focus is nowhere the user can see: the page, a control just removed, or one inside an element
    this paint hid ("Add all" hides itself once nothing is left; the browser moves focus off it
    only later). */
function focusLost(){
  const a = document.activeElement;
  if(!a || a === document.body || a.isConnected === false) return true;
  for(let e = a; e; e = e.parentElement) if(e.hidden === true) return true;
  return false;
}

/** Build the section in `scroll` (after Allocation). `h` = portfolio.js's {el, group, rowsList}. */
export function mountDividends(scroll, h){
  const { el, group, rowsList } = h;
  const g = group(scroll, "pfo-div", "股息收入");
  const rows = rowsList(g.sec, [["income", "预计年度股息"], ["yield", "组合股息率"], ["yoc", "成本股息率"],
                                ["ytd", "今年已收到"], ["all", "历年已收到"]]);
  const chart = el("div", "pfo-dchart"); chart.setAttribute("role", "img");
  const max = el("span", "pfo-dmax"); max.setAttribute("aria-hidden", "true");
  const bars = el("ol", "pfo-dbars"); bars.setAttribute("aria-hidden", "true");
  const cols = [];
  for(let i = 0; i < 12; i++){
    const li = el("li", "pfo-dcol"), plot = el("span", "pfo-dplot"), bar = el("span", "pfo-dbar"), x = el("span", "pfo-dx");
    plot.append(bar); li.append(plot, x); bars.append(li);
    cols.push({ li, bar, x, h: "", key: "" });
  }
  chart.append(max, bars);
  const key = el("p", "pfo-key pfo-dkey");
  const note = el("p", "pf-rf pfo-dnote");
  g.sec.append(chart, key, note);
  // the paying holdings
  const ph = el("h4", "pfo-dsub", "分红持仓");
  const table = el("table", "pf-table pfo-dtab");
  const cap = el("caption", "sr-only", "有分红的持仓");
  const thead = el("thead"), hr = el("tr"), tbody = el("tbody");
  for(const [label, cls] of [["标的", "pf-p"], ["一年", null], ["收益率", null], ["按成本", null]]){ const th = el("th", cls, label); th.scope = "col"; hr.append(th); }
  thead.append(hr); table.append(cap, thead, tbody);
  // the next ex-dates
  const uh = el("h4", "pfo-dsub", "近期除息日");
  const up = el("ul", "pfo-dlist pfo-dup");
  const upNone = el("p", "pf-rf pfo-dupn");
  // past ex-dates not recorded
  const oh = el("h4", "pfo-dsub", "未记录");
  const oIntro = el("p", "pf-rf pfo-dointro", `最近 ${Math.round(OFFER_DAYS / 30.4)} 个月内持有股份但没有对应股息交易的除息日。`);
  const offers = el("ul", "pfo-dlist pfo-doff");
  const oBar = el("div", "pfo-dobar");
  const addAll = el("button", "btn pfo-dall", ""); addAll.type = "button";
  const more = el("button", "dt-more pfo-dmore", ""); more.type = "button";
  oBar.append(addAll, more);
  const oDone = el("p", "pf-rf pfo-ddone");
  // fix round 2: dividends recorded twice
  const wh = el("h4", "pfo-dsub", "重复记录");
  const wIntro = el("p", "pf-rf pfo-dwintro", "此处添加的股息若与另一笔交易记录了同一除息日（券商记在派息日的行），会在「已收到」中重复计算。");
  const twice = el("ul", "pfo-dlist pfo-dtwice");
  const empty = el("div", "pfo-empty");
  g.sec.append(ph, table, uh, up, upNone, oh, oIntro, offers, oBar, oDone, wh, wIntro, twice, empty);
  const D = { g, rows, dl: g.sec.querySelector(".dt-rows"), chart, max, cols, key, note, ph, table, tbody, uh, up, upNone, oh, oIntro, offers, oBar, addAll, more, oDone,
              wh, wIntro, twice, empty, all: false, sig: { up: "", offers: "", chart: "", twice: "" }, trows: new Map(), focus: null, h, list: [] };
  more.addEventListener("click", () => { D.all = !D.all; D.repaint?.(); });
  addAll.addEventListener("click", e => { if(repeatClick(e)) return; const list = D.list.slice(); if(list.length){ D.focus = { list: "offers", index: 0, at: Date.now() }; D.add?.(list); } });
  return D;
}
/** Fix round 2: the second click of a double-click (or a third) is not a click of its own: the first
    one's repaint has put the next offer in the clicked one's place by then, and it added a
    dividend nobody chose (and its toast took the first one's Undo away). A key press is detail 0. */
const repeatClick = e => !!e && e.detail > 1;

const showOwn = (e, on) => { if(e && e.hidden !== !on) e.hidden = !on; };

/** Paint `dm` (dividendModel's answer) into the section. `c` = {setText, setCls, setAttr, setShown
    (fix round 2: shows or hides, compare-first and counted as a write), fmtMoney, fmtMoneyShort,
    openSymbol(sym), add(list), remove(ids), edit(entry), accountName(id), many (accounts > 1),
    hasTxs, repaint(), sigExtra (the number format)}. */
export function paintDividends(D, dm, c){
  const { setText, setCls, setAttr, fmtMoney, fmtMoneyShort } = c;
  const show = c.setShown || showOwn;
  const { el } = D.h;
  D.add = c.add; D.remove = c.remove; D.repaint = c.repaint;
  const s = dm.summary, none = !c.hasTxs;
  // nothing at all yet: the empty state, nothing else. Fix round 2: every other element is shown or
  // hidden once below, by its own condition (was: all shown here, then some hidden again: two
  // hidden flips on every repaint, which the write counters did not see)
  if(none){
    for(const e of [D.dl, D.chart, D.key, D.note, D.ph, D.table, D.uh, D.up, D.upNone, D.oh, D.oIntro, D.offers, D.oBar, D.oDone, D.wh, D.wIntro, D.twice]) show(e, false);
    mountEmptyState(D.empty, "dividends", { compact: true });
    return;
  }
  clearEmptyState(D.empty);
  show(D.dl, true); show(D.key, true); show(D.note, true); show(D.upNone, true);
  const R = D.rows, payers = dm.rows.length > 0;
  setText(R.income.dd, fmtMoney(s.income));
  setText(R.yield.dd, s.yield != null ? pct(s.yield) : "—");
  setText(R.yoc.dd, s.yoc != null ? pct(s.yoc) : "—");
  setText(R.ytd.dt, `收到于 ${c.year}`);
  setText(R.ytd.dd, fmtMoney(s.receivedYTD));
  setText(R.all.dd, fmtMoney(s.receivedAll));
  if(R.income.row.dataset.tip == null){
    setTip(R.income.row, "每个持仓的股数 × 每股年度股息（优先 Yahoo 预期股息率，其次过去 12 个月股息率，最后按去年实际派息）");
    setTip(R.yield.row, "有报价持仓的预计年度股息 ÷ 全部有报价持仓的市值");
    setTip(R.yoc.row, "预计年度股息 ÷ 全部持仓成本（含费用的平均成本）");
    setTip(R.ytd.row, "今年的股息交易（税后）");
    setTip(R.all.row, "全部股息交易（税后）");
  }
  // the 12 months
  const hs = barHeights(dm.months), mx = Math.max(0, ...dm.months.map(m => m.total));
  const csig = JSON.stringify([c.sigExtra, dm.months.map(m => [m.key, m.total.toFixed(4), m.items.map(x => [x.sym, x.ex, x.pay, x.est, x.payKnown, x.payExact, x.amount.toFixed(4)])])]);
  if(csig !== D.sig.chart){
    D.sig.chart = csig;
    dm.months.forEach((m, i) => {
      const col = D.cols[i]; if(!col) return;
      const hv = hs[i].toFixed(2);
      if(col.h !== hv){ col.h = hv; col.bar.style.setProperty("--h", hv); }
      setText(col.x, monthShort(m.key).slice(0, 1));
      setCls(col.li, "pfo-dcol" + (m.key.endsWith("-01") ? " jan" : "") + (m.total > 0 ? "" : " zero"));
      const parts = m.items.map(x => `${x.sym} ${fmtMoney(x.amount)}（除息 ${x.ex}${x.est ? " est." : ""}${x.payKnown ? `, pays ${x.payExact ? "" : "~"}${x.pay}` : ""})`);
      setTip(col.li, `${monthLong(m.key)}: ${fmtMoney(m.total)}` + (parts.length ? " · " + parts.join(" · ") : ""));
    });
    setText(D.max, mx > 0 ? fmtMoneyShort(mx) : "");
    setAttr(D.chart, "aria-label", "各月预计派息：" + dm.months.map(m => `${monthLong(m.key)} ${fmtMoney(m.total)}`).join(", ")
      + `。未来 12 个月 ${fmtMoney(s.next12)}.`);
  }
  const first = dm.months[0]?.key, last = dm.months[dm.months.length - 1]?.key;
  show(D.chart, payers);
  // fix round 1: a projected pay date is one lag after the ex-date (Yahoo gives one pay date per
  // holding; KO's other quarters pay 2-5 days later than December's), so say a month can be off
  setText(D.key, !payers ? "" : `预计到 ${dm.lagKnown ? "pay date" : "pay date (the ex-date where none is known)"}, ${monthShort(first)} ${first?.slice(0, 4)} – ${monthShort(last)} ${last?.slice(0, 4)}: ${fmtMoney(s.next12)}. ` +
    "按各持仓最近一次派息估算；派息日带 ~ 的为估算值，月初月末附近的派息可能相差一个月。");
  // notes: rates still coming, no dates yet, the holdings that pay none
  const list = xs => xs.length <= 6 ? xs.join(", ") : xs.slice(0, 6).join(", ") + ` 与 ${xs.length - 6} 更多`;
  const notes = [];
  if(dm.pending.length) notes.push(`暂无股息率：${list(dm.pending)}.`);
  if(dm.noDates.length) notes.push(`暂无派息日期：${list(dm.noDates)}：不在所选月份内。`);
  if(!payers && !dm.pending.length) notes.push("你的持仓都没有分红。");
  else if(dm.nonPayers.length) notes.push(`${list(dm.nonPayers)} ${dm.nonPayers.length === 1 ? "pays" : "pay"} 无股息。`);
  setText(D.note, notes.join(" "));
  // the paying holdings: fix round 1, one row per symbol made once and written compare-first in
  // place (as the positions table does), moved only when the order changes; a quote tick changes
  // the yields, and a rebuild took the focus off a row's button (and a tooltip off its row)
  show(D.ph, payers); show(D.table, payers);
  D.openSymbol = c.openSymbol;
  const want = new Set(dm.rows.map(r => r.sym));
  for(const [sym, x] of D.trows) if(!want.has(sym)){ x.tr.remove(); D.trows.delete(sym); }
  dm.rows.forEach((r, i) => {
    let x = D.trows.get(r.sym);
    if(!x){
      const tr = el("tr"), th = el("th", "pf-p"); th.scope = "row";
      const open = el("button", "pfo-open"); open.type = "button";
      const sh = el("span", "pfo-sh");
      open.append(el("b", null, r.sym), sh);
      open.addEventListener("click", () => D.openSymbol?.(r.sym));
      th.append(open);
      const cells = [0, 1, 2].map(() => el("td", "num"));
      tr.append(th, ...cells);
      x = { tr, open, sh, cells };
      D.trows.set(r.sym, x);
    }
    if(D.tbody.children[i] !== x.tr) D.tbody.insertBefore(x.tr, D.tbody.children[i] || null);
    setText(x.sh, `${trimNum(r.shares, 4)} 股` + (r.freq ? " · " + FREQ_WORDS[r.freq] : ""));
    setText(x.cells[0], fmtMoneyShort(r.income)); setText(x.cells[1], pct(r.yield)); setText(x.cells[2], pct(r.yoc));
    const tip = `${r.sym}: ${trimNum(r.shares, 4)} 股 × ${perShareMoney(r.rate)}/年（${RATE_WORDS[r.source]}) = ${fmtMoney(r.income)}` +
      (r.freq ? `，已派 ${FREQ_WORDS[r.freq]}` : "") +
      (r.yield != null ? `；股息率 ${pct(r.yield)} @ ${trimNum(r.price, 4)}` : "") +
      (r.yoc != null ? `；成本股息率 ${pct(r.yoc)}（平均成本 ${trimNum(r.avgCost, 4)})` : "") +
      (r.received ? `；迄今已收 ${fmtMoney(r.received)}` : "");
    setAttr(x.open, "aria-label", tip + "。打开图表");
    setTip(x.tr, tip);
  });
  // the next ex-dates
  show(D.uh, payers);
  const usig = JSON.stringify([c.sigExtra, dm.upcoming.map(u => [u.sym, u.ex, u.est, u.pay, u.payKnown, u.payExact, u.shares, u.perShare])]);
  if(usig !== D.sig.up){
    D.sig.up = usig;
    D.up.textContent = "";
    for(const u of dm.upcoming){
      const li = el("li", "pfo-drow");
      const top = el("div", "pfo-dtop");
      top.append(el("span", "pfo-txd num", u.ex));
      if(u.est) top.append(el("span", "pfo-dest", "预计"));
      top.append(el("b", null, u.sym), el("span", "pfo-txa num", fmtMoney(u.amount)));
      const det = el("div", "pfo-txx", `${trimNum(u.shares, 4)} 股 × ${perShareMoney(u.perShare)}` + (u.payKnown && u.pay ? ` · 派息 ${u.payExact ? "" : "~"}${u.pay}` : ""));
      li.append(top, det);
      setTip(li, `${u.sym}: ${u.est ? "expected" : "announced"} 除息日 ${u.ex}${u.est ? " (projected from last year's)" : ""}; ` +
                 `您的 ${trimNum(u.shares, 4)} 股将获得 ${fmtMoney(u.amount)}` + (u.payKnown && u.pay ? `，已派 ${u.payExact ? "on " : "about "}${u.pay}` : ""));
      D.up.append(li);
    }
  }
  show(D.up, dm.upcoming.length > 0);
  setText(D.upNone, payers && !dm.upcoming.length ? "未来 12 个月没有预计的除息日。" : "");
  // past ex-dates not recorded
  const offers = dm.unrecorded, n = offers.length;
  const shownList = D.all ? offers : offers.slice(0, OFFERS_SHOWN);
  D.list = offers;
  show(D.oh, n > 0); show(D.oIntro, n > 0); show(D.offers, n > 0); show(D.oBar, n > 0);
  const osig = JSON.stringify([c.sigExtra, c.many, shownList.map(o => [o.sym, o.account, o.ex, o.shares, o.perShare, o.date, o.unpaid, o.paid, o.payDay, c.many ? c.accountName(o.account) : ""])]);
  if(osig !== D.sig.offers){
    D.sig.offers = osig;
    D.offers.textContent = "";
    shownList.forEach((o, i) => D.offers.append(offerRow(D, o, i, c)));
  }
  setText(D.addAll, `全部添加 ${n}`); show(D.addAll, n > 1);
  setAttr(D.addAll, "aria-label", `全部添加 ${n} 笔未记录的股息转为交易`);
  setText(D.more, D.all ? "收起" : `显示全部 ${n}`); show(D.more, n > OFFERS_SHOWN);
  setText(D.oDone, !n && dm.pastCount > 0 ? `最近 ${Math.round(OFFER_DAYS / 30.4)} 个月内每个除息日都已记录。` : "");
  show(D.oDone, !n && dm.pastCount > 0);
  // fix round 2: dividends recorded twice (the one added here and another for the same ex-date)
  const tw = dm.doubles || [], nt = tw.length;
  show(D.wh, nt > 0); show(D.wIntro, nt > 0); show(D.twice, nt > 0);
  const tsig = JSON.stringify([c.sigExtra, c.many, tw.map(x => [x.sym, x.account, x.ex, x.tx.id, x.tx.date, cashOf(x.tx), x.others.map(o => [o.id, o.date, cashOf(o)]),
                                                              c.many ? c.accountName(x.account) : ""])]);
  if(tsig !== D.sig.twice){
    D.sig.twice = tsig;
    D.twice.textContent = "";
    tw.forEach((x, i) => D.twice.append(twiceRow(D, x, i, c)));
  }
  restoreFocus(D, c);
}
/** A dividend recorded twice: the one added here, what else records its ex-date, and Remove. */
function twiceRow(D, x, i, c){
  const { el } = D.h, { fmtMoney } = c;
  const amt = fmtMoney(cashOf(x.tx)), where = c.many ? c.accountName(x.account) : "";
  const li = el("li", "pfo-drow pfo-doffer pfo-dtw"); li.dataset.k = `${x.sym}|${x.account}|${x.ex}|${x.tx.id}`;
  const main = el("div", "pfo-txm"), top = el("div", "pfo-dtop");
  top.append(el("span", "pfo-txd num", x.ex), el("b", null, x.sym), el("span", "pfo-txa num", amt));
  const also = x.others.map(o => `${o.date} ${fmtMoney(cashOf(o))}`).join(", ");
  main.append(top, el("div", "pfo-txx", [`此处添加 ${x.tx.date}`, `同时 ${also}`, where].filter(Boolean).join(" · ")));
  const acts = el("div", "pfo-txb");
  const rm = el("button", "btn pfo-drm", "移除"); rm.type = "button";
  rm.setAttribute("aria-label", `移除 ${x.sym} 股息（此处添加于 ${x.tx.date}, ${amt}：${x.others[0]?.date || ""} 的交易也记录了除息日 ${x.ex}` + (where ? `, in ${where}` : ""));
  setTip(rm, "移除此处添加的那笔（另一笔保留），可撤销");
  rm.addEventListener("click", e => { if(repeatClick(e)) return; D.focus = { list: "twice", index: i, at: Date.now() }; D.remove?.([x.tx.id]); });
  acts.append(rm);
  li.append(main, acts);
  return li;
}
function offerRow(D, o, i, c){
  const { el } = D.h, { fmtMoney } = c;
  const li = el("li", "pfo-drow pfo-doffer"); li.dataset.k = `${o.sym}|${o.account}|${o.ex}`;
  const main = el("div", "pfo-txm");
  const top = el("div", "pfo-dtop");
  top.append(el("span", "pfo-txd num", o.ex), el("b", null, o.sym), el("span", "pfo-txa num", fmtMoney(o.amount)));
  const where = c.many ? c.accountName(o.account) : "";
  // fix round 2: a pay date still to come says so (the broker's next export will hold that dividend)
  const unpaid = o.unpaid ? `尚未派发（派息日 ${o.paid || "~" + o.payDay})` : "";
  const det = el("div", "pfo-txx", [`${trimNum(o.shares, 4)} 股 × ${perShareMoney(o.perShare)}`, o.date !== o.ex ? `派发 ${o.date}` : "", unpaid, where].filter(Boolean).join(" · "));
  main.append(top, det);
  const acts = el("div", "pfo-txb");
  const what = `the ${o.sym} 股息 ${o.ex}: ${fmtMoney(o.amount)}` + (where ? ` in ${where}` : "");
  const add = el("button", "btn pfo-dadd", "添加"); add.type = "button";
  add.setAttribute("aria-label", `添加 ${what}`);
  setTip(add, `将其添加为股息交易，日期 ${o.date} (${trimNum(o.shares, 4)} 股 × ${perShareMoney(o.perShare)}），可撤销`);
  add.addEventListener("click", e => { if(repeatClick(e)) return; D.focus = { list: "offers", index: i, at: Date.now() }; D.add?.([o]); });
  const ed = el("button", "pfo-ib pfo-ded", "✎"); ed.type = "button";
  ed.setAttribute("aria-label", `添加 ${what}（先应用更改）`); ed.setAttribute("aria-haspopup", "dialog");
  setTip(ed, "打开已填好的表单（可修改金额或补填预扣税）");
  ed.addEventListener("click", () => c.edit(o));
  acts.append(add, ed);
  li.append(main, acts);
  return li;
}
/** After a one-click add (or a Remove) the row is gone: focus the Add (Remove) button now in its
    place (the last one when it was last), else `c.fallback` (the tab's Add transaction), only while
    focus is lost. */
function restoreFocus(D, c){
  const p = D.focus;
  if(!p) return;
  D.focus = null;
  if(Date.now() - p.at > FOCUS_WAIT_MS || !focusLost()) return;
  const twice = p.list === "twice";
  const btns = [...(twice ? D.twice : D.offers).children].map(li => li.querySelector(twice ? ".pfo-drm" : ".pfo-dadd")).filter(Boolean);
  const b = btns.length ? btns[Math.min(p.index, btns.length - 1)] : c.fallback;
  b?.focus?.();
}
