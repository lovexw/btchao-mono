/* ---------------- the portfolio's dialogs: a transaction, a CSV import (item 28) ----------------
   One modal layer (#pfoWrap, role="dialog", aria-modal; js/modal.js makes the page inert behind it)
   that shows either form:
   - Add / edit a transaction: type, date, symbol (typed, or picked with the app's own search in its
     "portfolio" mode, which keeps this dialog and the view it was opened from), quantity, price,
     fees, account (or a new one), note. The fields follow the type (a dividend's amount or its
     shares × per share, a split's ratio, a deposit's amount). Errors are shown under their field
     (portfolio-model.js txErrors) and nothing is saved until there are none.
   - Import CSV: a file (or pasted text) -> the column for each field (guessed from the header names,
     remembered per header layout in portfolio.importMappings), the date order, the account -> a
     preview of every row: New, Duplicate (already stored: portfolio-model.js markDuplicates),
     Recorded (item 29 fix round 2: a dividend whose ex-date one added from the Dividend income
     section records, the row being the app's own: dividends-model.js recordedBefore), Replaces (final
     audit A3: the broker's row of such a dividend, the real receipt: imported in place of the one
     added there; fix round 1: in the same month too) or Skipped with the reason -> Import adds the new ones. No broker presets (none without a real sample file from the owner, the plan's rule). The file's text is untrusted: it only ever goes
     into the page as textContent, and is parsed as data.
   Escape closes (the search over it first), Tab stays inside, focus goes back to the opener.
   The saving itself is js/portfolio.js's (the callbacks given to initPortfolioForms). */
import { $, toast } from "./dom.js";
import { modalOpened, modalClosed, trapTab } from "./modal.js";
import { openSearch, registerSearchMode, isSearchOpen } from "./search.js";
import { setTip } from "./tooltip.js";
import { TX_TYPES, TX_LABEL, SYMBOL_TYPES, normTx, txErrors, parseNumber, parseCsv, guessMapping, headerSig, mapRows,
         markDuplicates, IMPORT_FIELDS, DATE_FORMATS, trimNum, cashOf, money, cleanAccountName, sameAccount, ACCOUNT_NAME_MAX } from "./portfolio-model.js";
import { fmtNum } from "./format.js";

let cb = null;                 // {save(tx, editId) -> bool, importTxs(txs, memo) -> n, accounts(), addAccount(name) -> id, existing(), mappings(), today(),
                               //  dividendCheck(txs) -> [null | {ex, by, replace}] (item 29 fix round 2; final audit A3: memo.replace = the
                               //  ids of the dividends added here that the imported rows replace)}
let wrap = null, dlg = null, body = null, titleEl = null, opener = null, mode = null;
const IMPORT_PREVIEW_MAX = 500;
/** Test hook. */
export const formStats = { opened: 0, saved: 0, imported: 0 };

const el = (tag, cls, text) => { const e = document.createElement(tag); if(cls) e.className = cls; if(text != null) e.textContent = text; return e; };
let uid = 0;
const nextId = p => `${p}${++uid}`;

function build(){
  if(wrap && wrap.isConnected) return;
  wrap = el("div", "pfo-wrap"); wrap.id = "pfoWrap"; wrap.hidden = true;
  dlg = el("div", "pfo-dlg"); dlg.id = "pfoDlg";
  dlg.setAttribute("role", "dialog"); dlg.setAttribute("aria-modal", "true"); dlg.setAttribute("aria-labelledby", "pfoTitle");
  const head = el("div", "dlg-head");
  titleEl = el("h2", null, ""); titleEl.id = "pfoTitle";
  const x = el("button", "dlg-x", "✕"); x.type = "button"; x.setAttribute("aria-label", "关闭"); setTip(x, "关闭（Esc）");
  x.addEventListener("click", () => closePortfolioDialog());
  head.append(titleEl, x);
  body = el("div", "dlg-body pfo-body");
  dlg.append(head, body);
  wrap.append(dlg);
  document.body.append(wrap);
  // a press on the backdrop closes (preventDefault: focus goes back to the opener, not the body)
  wrap.addEventListener("mousedown", e => { if(e.target === wrap){ e.preventDefault(); closePortfolioDialog(); } });
  dlg.addEventListener("keydown", e => {
    if(isSearchOpen()) return;                 // the symbol search over it has the keys
    if(e.key === "Escape"){ e.preventDefault(); e.stopPropagation(); closePortfolioDialog(); return; }
    trapTab(e, dlg);
  });
}
export const isPortfolioDialogOpen = () => !!wrap && !wrap.hidden;
function open(title, kind){
  build();
  if(wrap.hidden) opener = document.activeElement;
  mode = kind;
  titleEl.textContent = title;
  body.textContent = "";
  wrap.hidden = false;
  modalOpened(wrap);
  formStats.opened++;
}
export function closePortfolioDialog(){
  if(!wrap || wrap.hidden) return;
  wrap.hidden = true; mode = null;
  modalClosed(wrap);
  body.textContent = "";
  const back = opener && document.contains?.(opener) && opener !== document.body ? opener : null;
  opener = null;
  back?.focus?.();
}

/* ---------------- a field ---------------- */
function field(host, { id, label, input, hint = "" }){
  const row = el("div", "pfo-field"); row.dataset.f = id;
  const lab = el("label", "pfo-lab", label); lab.htmlFor = input.id = input.id || nextId("pfo-" + id + "-");
  const err = el("p", "pfo-err"); err.id = input.id + "-err"; err.hidden = true;
  row.append(lab, input);
  if(hint){ const h = el("p", "pfo-hint", hint); h.id = input.id + "-hint"; row.append(h); input.setAttribute("aria-describedby", h.id); }
  row.append(err);
  host.append(row);
  return { row, lab, input, err };
}
function showErr(f, msg){
  if(!f) return;
  f.err.textContent = msg || ""; f.err.hidden = !msg;
  if(msg){ f.input.setAttribute("aria-invalid", "true"); f.input.setAttribute("aria-describedby", [f.err.id, f.input.getAttribute("aria-describedby")].filter(Boolean).join(" ")); }
  else { f.input.removeAttribute("aria-invalid"); const d = (f.input.getAttribute("aria-describedby") || "").split(" ").filter(x => x && x !== f.err.id); if(d.length) f.input.setAttribute("aria-describedby", d.join(" ")); else f.input.removeAttribute("aria-describedby"); }
}
const textInput = (cls = "pfo-in", mode = "text") => { const i = el("input", cls); i.type = "text"; i.autocomplete = "off"; i.spellcheck = false; if(mode !== "text") i.inputMode = mode; return i; };
const numText = v => v == null || v === "" || !Number.isFinite(v) ? "" : trimNum(v, 8);

/* ---------------- add / edit a transaction ---------------- */
/** Open the transaction form: a new one (`tx` null, `prefill` its starting fields) or `tx` to edit. */
export function openTxDialog({ tx = null, prefill = {} } = {}){
  if(!cb) return;
  const edit = !!tx;
  open(edit ? "编辑交易" : "添加交易", "tx");
  const t = normTx(edit ? tx : { type: "buy", date: cb.today(), ...prefill });
  const form = el("form", "pfo-form"); form.noValidate = true;
  const grid = el("div", "pfo-grid");
  const type = el("select", "pfo-in");
  for(const k of TX_TYPES){ const o = el("option", null, TX_LABEL[k]); o.value = k; type.append(o); }
  type.value = t.type || "buy";
  const fType = field(grid, { id: "type", label: "类型", input: type });
  const date = el("input", "pfo-in"); date.type = "date"; date.max = cb.today(); date.value = t.date || cb.today(); date.required = true;
  const fDate = field(grid, { id: "date", label: "日期", input: date });
  // symbol: typed, or picked with the search (the app's own: its results and its Enter rule)
  const symWrap = el("div", "pfo-sym");
  const sym = textInput("pfo-in pfo-symin"); sym.value = t.symbol || ""; sym.maxLength = 20; sym.placeholder = "AAPL";
  const find = el("button", "btn pfo-find", "搜索…"); find.type = "button"; find.setAttribute("aria-haspopup", "dialog");
  setTip(find, "用搜索查找标的（也可以搜名称）");
  symWrap.append(sym, find);
  const fSym = field(grid, { id: "symbol", label: "标的", input: sym });
  fSym.row.querySelector(".pfo-lab").after(symWrap); symWrap.prepend(sym);
  sym.addEventListener("input", () => { const u = sym.value.toUpperCase(); if(u !== sym.value){ const p = sym.selectionStart; sym.value = u; try{ sym.setSelectionRange(p, p); }catch(e){} } });
  // fix round 1: the symbol in the box comes along selected, so a typed name replaces it (was
  // appended: "AAPL" + "microsoft" put AAPLMICROSOFT in the form on Enter)
  find.addEventListener("click", () => openSearch("portfolio", sym.value.trim(), { select: true }));
  pickTarget = s => { sym.value = s; showErr(fSym, ""); (qty.offsetParent ? qty : price).focus(); };
  const qty = textInput("pfo-in num", "decimal"); qty.value = numText(t.qty || null);
  const fQty = field(grid, { id: "qty", label: "股数", input: qty });
  // a split's ratio: [new] for [old]
  const ratioBox = el("div", "pfo-ratio");
  const rNew = textInput("pfo-in num", "decimal"), rOld = textInput("pfo-in num", "decimal");
  rNew.setAttribute("aria-label", "新股数"); rOld.setAttribute("aria-label", "对应这么多旧股");
  if(t.type === "split" && t.qty > 0){ if(t.qty >= 1){ rNew.value = numText(t.qty); rOld.value = "1"; } else { rNew.value = "1"; rOld.value = numText(1 / t.qty); } }
  else { rNew.value = ""; rOld.value = "1"; }
  ratioBox.append(rNew, el("span", "pfo-for", "for"), rOld);
  const fRatio = field(grid, { id: "ratio", label: "拆股比例", input: ratioBox, hint: "每 1 股旧股换得的新股数：1 拆 4 填 4，10 合 1（反向拆股）填 0.1" });
  ratioBox.removeAttribute("id");
  fRatio.lab.htmlFor = rNew.id = nextId("pfo-rnew-"); rNew.setAttribute("aria-describedby", fRatio.row.querySelector(".pfo-hint").id);
  fRatio.err.id = rNew.id + "-err"; fRatio.input = rNew;          // its error is told on the first box
  const price = textInput("pfo-in num", "decimal"); price.value = numText(edit || prefill.price != null ? t.price : null);
  const fPrice = field(grid, { id: "price", label: "价格", input: price });
  const fees = textInput("pfo-in num", "decimal"); fees.value = numText(t.fees || null); fees.placeholder = "0";
  const fFees = field(grid, { id: "fees", label: "费用", input: fees });
  // account: the list, and "New account…" with its name box
  const acctBox = el("div", "pfo-acct");
  const acct = el("select", "pfo-in");
  const newName = textInput("pfo-in"); newName.placeholder = "账户名称"; newName.maxLength = ACCOUNT_NAME_MAX; newName.hidden = true;
  newName.setAttribute("aria-label", "新账户名称");
  const fillAccounts = sel => {
    acct.textContent = "";
    const list = cb.accounts();
    for(const a of list){ const o = el("option", null, a.name); o.value = a.id; acct.append(o); }
    const o = el("option", null, list.length ? "新账户…" : "券商（新账户）"); o.value = "__new"; acct.append(o);
    acct.value = sel && list.some(a => a.id === sel) ? sel : list[0]?.id || "__new";
    newName.hidden = acct.value !== "__new" || !list.length;
  };
  fillAccounts(t.account || cb.lastAccount?.());
  acct.addEventListener("change", () => { newName.hidden = acct.value !== "__new" || !cb.accounts().length; if(!newName.hidden) newName.focus(); });
  acctBox.append(acct, newName);
  const fAcct = field(grid, { id: "account", label: "账户", input: acctBox });
  acctBox.removeAttribute("id");
  fAcct.lab.htmlFor = acct.id = nextId("pfo-acct-");
  fAcct.err.id = acct.id + "-err"; fAcct.input = acct;
  const note = el("textarea", "pfo-in pfo-note"); note.rows = 2; note.maxLength = 500; note.value = t.note || "";
  const fNote = field(grid, { id: "note", label: "备注", input: note });
  const preview = el("p", "pfo-sum"); preview.setAttribute("aria-live", "polite");
  const acts = el("div", "pfo-acts");
  const save = el("button", "btn primary", edit ? "保存修改" : "添加"); save.type = "submit";
  const cancel = el("button", "btn", "取消"); cancel.type = "button"; cancel.addEventListener("click", () => closePortfolioDialog());
  acts.append(save, cancel);
  form.append(grid, preview, acts);
  body.append(form);
  const fields = { type: fType, date: fDate, symbol: fSym, qty: fQty, price: fPrice, fees: fFees, account: fAcct, note: fNote, ratio: fRatio };

  /** The fields the type has, and their words. */
  function layout(){
    const k = type.value;
    const show = (f, on) => { if(f.row.hidden !== !on) f.row.hidden = !on; };
    show(fSym, SYMBOL_TYPES.has(k));
    show(fQty, k === "buy" || k === "sell" || k === "dividend");
    show(fRatio, k === "split");
    show(fPrice, k !== "split");
    show(fFees, k !== "split");
    fQty.lab.textContent = k === "dividend" ? "股数（可选）" : "股数";
    const perShare = k === "dividend" && parseNumber(qty.value) > 0;
    fPrice.lab.textContent = k === "buy" || k === "sell" ? "每股价格" : k === "dividend" ? (perShare ? "每股股息" : "到账金额") : "金额";
    fFees.lab.textContent = k === "dividend" ? "预扣税" : "费用";
    summary();
  }
  /** The transaction the fields describe now (the type's fields only). */
  function read(){
    const k = type.value;
    const n = v => { const x = parseNumber(v); return x == null ? (String(v).trim() ? NaN : null) : x; };
    const out = { type: k, date: date.value, symbol: SYMBOL_TYPES.has(k) ? sym.value.trim().toUpperCase() : "",
                  qty: 0, price: 0, fees: 0, account: acct.value, note: note.value.trim().slice(0, 500) };
    if(k === "buy" || k === "sell" || k === "dividend") out.qty = n(qty.value);
    if(k === "split"){ const a = n(rNew.value), b = n(rOld.value); out.qty = a > 0 && b > 0 ? a / b : a == null ? null : NaN; }
    if(k !== "split"){ out.price = n(price.value); out.fees = n(fees.value); }
    for(const f of ["qty", "price", "fees"]) if(out[f] == null) out[f] = 0;
    return out;
  }
  function summary(){
    const x = read();
    if([x.qty, x.price, x.fees].some(v => Number.isNaN(v))){ preview.textContent = ""; return; }
    const c = cashOf(x);
    const fmt = (v, d) => fmtNum(v, d);
    let text = "";
    if(x.type === "buy" && x.qty > 0) text = `扣款 ${money(-c, { fmt })} (${trimNum(x.qty)} × ${fmtNum(x.price, 2)}${x.fees ? ` + ${fmtNum(x.fees, 2)} fees` : ""})`;
    else if(x.type === "sell" && x.qty > 0) text = `带入 ${money(c, { fmt })}`;
    else if(x.type === "dividend" && x.price > 0) text = `带入 ${money(c, { fmt })}`;
    else if(x.type === "deposit" && x.price > 0) text = `入账 ${money(c, { fmt })} 现金`;
    else if(x.type === "withdrawal" && x.price > 0) text = `取出 ${money(-c, { fmt })}`;
    else if(x.type === "split" && x.qty > 0 && x.qty !== 1) text = `每股变为 ${trimNum(x.qty, 6)}`;
    if(preview.textContent !== text) preview.textContent = text;
  }
  type.addEventListener("change", layout);
  qty.addEventListener("input", layout);
  for(const i of [price, fees, rNew, rOld]) i.addEventListener("input", summary);
  layout();
  form.addEventListener("submit", e => {
    e.preventDefault();
    const x = read();
    for(const f of Object.values(fields)) showErr(f, "");
    const errs = [];
    for(const k of ["qty", "price", "fees"]) if(Number.isNaN(x[k])) errs.push({ field: k, msg: "数字，例如 12.5" });
    let accountId = acct.value;
    if(accountId === "__new"){
      const name = (newName.hidden ? "券商" : newName.value).trim();
      if(!name) errs.push({ field: "account", msg: "输入新账户名称" });
    }
    const check = { ...x, account: accountId === "__new" ? "" : accountId };
    // every field's error at once: the model's rules on the numbers that could be read
    const flagged = new Set(errs.map(er => er.field));
    const readable = { ...check }; for(const k of ["qty", "price", "fees"]) if(Number.isNaN(readable[k])) readable[k] = 0;
    errs.push(...txErrors(readable, { today: cb.today() }).filter(er => !flagged.has(er.field)));
    if(errs.length){
      const ORDER = ["type", "date", "symbol", "qty", "price", "fees", "account", "note"];
      errs.sort((p, q) => ORDER.indexOf(p.field) - ORDER.indexOf(q.field));
      let first = null;
      for(const er of errs){
        const f = fields[er.field === "qty" && x.type === "split" ? "ratio" : er.field];
        if(!f) continue;
        if(!f.err.hidden) continue;
        showErr(f, er.msg);
        first = first || f;
      }
      (first?.row.querySelector("input, select, textarea") || type).focus();
      return;
    }
    if(accountId === "__new") accountId = cb.addAccount((newName.hidden ? "券商" : newName.value).trim());
    const ok = cb.save({ ...check, account: accountId }, edit ? tx.id : null);
    if(ok === false) return;
    formStats.saved++;
    closePortfolioDialog();
  });
  (edit ? type : SYMBOL_TYPES.has(t.type) && !t.symbol ? sym : date).focus();
}
let pickTarget = null;

/* ---------------- import a CSV ---------------- */
/** Open the import dialog (step 1: a file or pasted text). */
export function openImportDialog(){
  if(!cb) return;
  open("导入交易（CSV）", "import");
  const intro = el("p", "pfo-intro", "来自券商或表格的 CSV 文件：每行一笔交易，含日期、类型（buy 买入、sell 卖出、dividend 股息、split 拆股、deposit 入金、withdrawal 出金）、标的、数量和价格。组合中已有的行会自动识别并跳过。");
  const pick = el("div", "pfo-pick");
  const file = el("input", "pfo-file"); file.type = "file"; file.accept = ".csv,.txt,text/csv,text/plain"; file.id = nextId("pfo-file-");
  const fl = el("label", "pfo-lab", "CSV 文件"); fl.htmlFor = file.id;
  const or = el("span", "pfo-or", "或粘贴其文本：");
  pick.append(fl, file, or);
  const paste = el("textarea", "pfo-in pfo-paste"); paste.rows = 5; paste.spellcheck = false;
  paste.setAttribute("aria-label", "CSV 文本"); paste.placeholder = "Date,Action,Symbol,Quantity,Price,Fees\n2026-03-02,Buy,AAPL,10,310.25,0";
  const next = el("button", "btn", "下一步：列映射"); next.type = "button";
  const status = el("p", "pfo-err"); status.hidden = true; status.setAttribute("role", "alert");
  const acts = el("div", "pfo-acts"); acts.append(next);
  body.append(intro, pick, paste, status, acts);
  const go = text => {
    const rows = parseCsv(text);
    if(rows.length < 2){ status.textContent = "没有可导入的内容：文本需要一行表头及至少一行数据。"; status.hidden = false; return; }
    mappingStep(rows);
  };
  file.addEventListener("change", () => {
    const f = file.files && file.files[0];
    if(!f) return;
    if(f.size > 5 * 1024 * 1024){ status.textContent = "该文件超过 5 MB，确定是它吗？"; status.hidden = false; return; }
    f.text().then(go, () => { status.textContent = "无法读取该文件。"; status.hidden = false; });
  });
  next.addEventListener("click", () => go(paste.value));
  file.focus();
}
/** Step 2: the column of each field, the date order, the account; step 3 under it: the preview. */
function mappingStep(rows){
  body.textContent = "";
  // the header: the first row with at least two cells filled (a preamble line above it is skipped)
  let header = rows.findIndex(r => r.filter(x => x).length >= 2);
  if(header < 0) header = 0;
  const heads = rows[header].map((h, i) => h || `第 ${i + 1}`);
  const sig = headerSig(rows[header]);
  const memo = (cb.mappings() || []).find(m => m && m.sig === sig) || null;
  const map = { ...guessMapping(rows[header]), ...(memo?.mapping || {}) };
  const intro = el("p", "pfo-intro", `${rows.length - header - 1} 行${rows.length - header - 1 === 1 ? "" : "s"} 行位于表头下。请为每个字段选择对应列${memo ? " (as last time for this layout)" : ""}；下方预览会同步更新。`);
  const grid = el("div", "pfo-grid pfo-map");
  const sels = {};
  for(const f of IMPORT_FIELDS){
    const s = el("select", "pfo-in");
    const none = el("option", null, f.need ? "选择…" : "无"); none.value = "-1"; s.append(none);
    heads.forEach((h, i) => { const o = el("option", null, h.slice(0, 40)); o.value = String(i); s.append(o); });
    s.value = String(map[f.id] ?? -1);
    field(grid, { id: "map-" + f.id, label: f.label + (f.need ? "" : "（可选）"), input: s });
    sels[f.id] = s;
  }
  const dfmt = el("select", "pfo-in");
  for(const d of DATE_FORMATS){ const o = el("option", null, d.label); o.value = d.id; dfmt.append(o); }
  dfmt.value = memo?.dateFormat || "auto";
  field(grid, { id: "map-datefmt", label: "日期顺序", input: dfmt, hint: "适用于 03/02/2026 这类日期" });
  const acct = el("select", "pfo-in");
  const list = cb.accounts();
  for(const a of list){ const o = el("option", null, a.name); o.value = a.id; acct.append(o); }
  if(!list.length){ const o = el("option", null, "券商（新账户）"); o.value = "__new"; acct.append(o); }
  acct.value = memo?.account && list.some(a => a.id === memo.account) ? memo.account : (list[0]?.id || "__new");
  field(grid, { id: "map-account", label: "计入账户", input: acct, hint: "含 Account 列的行归入同名账户（不存在时新建）" });
  const sum = el("p", "pfo-sum"); sum.setAttribute("aria-live", "polite");
  const tableBox = el("div", "pfo-prev");
  const acts = el("div", "pfo-acts");
  const doIt = el("button", "btn primary", "导入"); doIt.type = "button";
  const back = el("button", "btn", "上一步"); back.type = "button"; back.addEventListener("click", () => openImportDialog());
  acts.append(doIt, back);
  body.append(intro, grid, sum, tableBox, acts);
  let marked = [];
  const mapping = () => Object.fromEntries(IMPORT_FIELDS.map(f => [f.id, Number(sels[f.id].value)]));
  const newAccounts = new Map();         // name (lower case) -> a placeholder id until the import makes it
  function refresh(){
    const m = mapping();
    const missing = IMPORT_FIELDS.filter(f => f.need && m[f.id] < 0).map(f => f.label);
    tableBox.textContent = "";
    // fix round 1: the names of this preview only (a column mapped by mistake, then set back, kept
    // its cells' names and the import made an empty account of each)
    newAccounts.clear();
    if(missing.length){
      sum.textContent = `选择对应列：${missing.join(", ")}.`;
      doIt.disabled = true; marked = []; return;
    }
    const accounts = cb.accounts();
    const target = acct.value === "__new" ? "__new" : acct.value;
    // fix round 1: an account's name is stored cut to 40 characters (portfolio.js addAccount), so a
    // longer name in the file is matched by its first 40 (was: never matched, its rows New again
    // on every import and added twice to the account addAccount found by that name); fix round 2:
    // both through portfolio-model.js cleanAccountName / sameAccount (a 40th character that is a space
    // was kept here and trimmed off there, so such a name still never matched)
    const accountFor = name => {
      const n = cleanAccountName(name);
      if(!n) return null;
      const a = accounts.find(x => sameAccount(x.name, n));
      if(a) return a.id;
      const k = "__name:" + n.toLowerCase();
      if(!newAccounts.has(k)) newAccounts.set(k, n);
      return k;
    };
    const mapped = mapRows(rows, m, { dateFormat: dfmt.value, account: target, accountFor, header });
    const ok = mapped.filter(r => r.tx);
    const dups = markDuplicates(cb.existing(), ok.map(r => r.tx));
    ok.forEach((r, i) => { r.dup = dups[i].dup; });
    // item 29 fix round 2: a dividend row whose ex-date a dividend added from the Portfolio tab's
    // Dividend income section already records is that same dividend (its one-click Add records a
    // past ex-date, often before the pay date this row is on): not imported, or Received counted it
    // twice (dividends-model.js recordedBefore; nothing is said while a symbol's history is not in)
    const recs = cb.dividendCheck ? cb.dividendCheck(ok.map(r => r.dup ? null : r.tx)) : [];
    // final audit A3: the broker's row of a dividend added here is the real receipt (its pay date and amount): imported,
    // and the one added here goes (`rep`; fix round 1: in the same month too); a row that is the app's own (its note
    // names the ex-date) is not imported (`rec`)
    ok.forEach((r, i) => { const x = !r.dup && recs[i] ? recs[i] : null; r.rep = x && x.replace ? x : null; r.rec = x && !x.replace ? x : null; });
    marked = mapped;
    const nRec = ok.filter(r => r.rec).length, nRep = ok.filter(r => r.rep).length, nNew = ok.filter(r => !r.dup && !r.rec && !r.rep).length;
    const nDup = ok.length - nNew - nRec - nRep, nSkip = mapped.length - ok.length, nIn = nNew + nRep;
    sum.textContent = `${nNew} 新增 · ` + (nRep ? `${nRep} 替换 ${nRep === 1 ? "a dividend" : "dividends"} 此处添加 · ` : "") + `${nDup} 已在组合中 · `
                      + (nRec ? `${nRec} 股息${nRec === 1 ? "" : "s"} 已记录 · ` : "") + `${nSkip} 已跳过`;
    doIt.disabled = !nIn;
    doIt.textContent = nIn ? `导入 ${nIn} 交易${nIn === 1 ? "" : "s"}` : "没有可导入的新内容";
    const t = el("table", "wt pfo-ptable");
    const cap = el("caption", "sr-only", "行预览"); t.append(cap);
    const hr = el("tr");
    for(const h of ["行", "状态", "日期", "类型", "标的", "数量", "价格", "费用"]){ const th = el("th", null, h); th.scope = "col"; hr.append(th); }
    const th = el("thead"); th.append(hr); t.append(th);
    const tb = el("tbody");
    for(const r of mapped.slice(0, IMPORT_PREVIEW_MAX)){
      const tr = el("tr", r.tx ? (r.dup || r.rec ? "dup" : "new") : "skip");
      const st = r.tx ? (r.dup ? "重复" : r.rec ? "已记录" : r.rep ? "替换" : "新增") : "已跳过";
      tr.append(el("td", "num", String(r.line)));
      const sc = el("td", "pfo-st", st); if(!r.tx) setTip(sc, r.error || "已跳过");
      if(r.rec) setTip(sc, `${r.tx.symbol} 的股息（除息日 ${r.rec.ex} 已由“股息收入”部分添加的记录登记` +
                           `（${r.rec.by.date}，${money(cashOf(r.rec.by), { fmt: (v, d) => fmtNum(v, d) })}）：不导入，以免重复计算。请先删除那条记录，再导入本行。`);
      if(r.rep) setTip(sc, `${r.tx.symbol} 的股息（除息日 ${r.rep.ex} 由“股息收入”部分添加，日期为 ${r.rep.by.date} ` +
                           `（${money(cashOf(r.rep.by), { fmt: (v, d) => fmtNum(v, d) })}）：本行是实际收到的付款（日期与金额），因此导入并替换那条记录（只计一次，按支付时计）。`);
      tr.append(sc);
      if(r.tx){
        for(const v of [r.tx.date, TX_LABEL[r.tx.type], r.tx.symbol || "—", trimNum(r.tx.qty), fmtNum(r.tx.price, 2), fmtNum(r.tx.fees, 2)]) tr.append(el("td", null, v));
      } else {
        const why = el("td", "pfo-why", r.error || ""); why.colSpan = 6; tr.append(why);
      }
      tb.append(tr);
    }
    t.append(tb); tableBox.append(t);
    if(mapped.length > IMPORT_PREVIEW_MAX) tableBox.append(el("p", "pfo-hint", `前 ${IMPORT_PREVIEW_MAX} 的 ${mapped.length} 行已显示；全部都会导入。`));
  }
  for(const s of [...Object.values(sels), dfmt, acct]) s.addEventListener("change", refresh);
  doIt.addEventListener("click", () => {
    const list = marked.filter(r => r.tx && !r.dup && !r.rec).map(r => r.tx);
    if(!list.length) return;
    const replace = [...new Set(marked.filter(r => r.tx && r.rep).map(r => r.rep.by.id))];       // final audit A3
    const n = cb.importTxs(list, { sig, mapping: mapping(), dateFormat: dfmt.value, account: acct.value === "__new" ? null : acct.value, names: Object.fromEntries(newAccounts), replace });
    formStats.imported += n;
    closePortfolioDialog();
  });
  refresh();
  sels.date.focus();
}

/* ---------------- wiring ---------------- */
/** Register the callbacks (js/portfolio.js) and the search's "portfolio" mode. */
export function initPortfolioForms(callbacks){
  cb = callbacks;
  registerSearchMode("portfolio", { title: "查找交易的标的", stay: true, empty: "searchTx", emptyFailed: "searchFailedTx",
    pick: s => { if(pickTarget && isPortfolioDialogOpen()) pickTarget(String(s).toUpperCase()); } });
}
/** Tests. */
export function resetPortfolioFormsForTests(){ if(wrap){ wrap.remove(); } wrap = dlg = body = titleEl = null; opener = null; mode = null; cb = null; pickTarget = null; }
