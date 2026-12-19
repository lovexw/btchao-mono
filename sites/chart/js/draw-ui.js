/* ---------------- item 37 (part 1): the drawing engine's controls ----------------
   js/drawings.js draws, hit-tests and edits the drawings; this module is what the user works them with:
   - the FLOATING TOOLBAR (one per chart, in its main pane, at the plot's top right; at its bottom on a phone): shown
     while a drawing is selected: colour (the theme's own, or a swatch), width, line style, the timeframes it shows on
     (every one, or only the one it was drawn on: item 5's `tf`), lock, Edit (the position: its calculator), More (the
     drawing's menu) and Delete. A position has no colour, width or style of its own (its colours are the theme's
     reward and risk tokens);
   - the OBJECT LIST: the sidebar tab "Drawings" (order 95): every drawing of the active chart's symbol, newest first,
     with show / hide, lock and delete, a click on one selecting it on the chart (the keyboard's way to a drawing), and
     "Remove all" behind an inline confirm (no window.confirm in the app), undone like any action;
   - the right-click menu's entries (js/chart-menu.js): on the chart, "Draw horizontal line at …", "Copy price …",
     "Reset view", "Chart settings…"; on a drawing (scope "drawing"), Edit, Duplicate, Lock, Hide, its timeframes,
     "Add alert on this line…", Delete;
   - (the keys are js/commands.js's, item 40's registry: Ctrl+Z, Ctrl+Y / Ctrl+Shift+Z, Delete / Backspace and Ctrl+D
     with a drawing selected, Alt+T, Alt+H; Escape (main.js) puts the selection down);
   - the rail's Undo, Redo and Object list buttons.
   Item 37 part 2: every new kind on the same toolbar (a text label: its colour, its size and Edit; the ranges and the
   measure: no line style), list and menu; the TEXT EDITOR of a text label (one per chart, in its main pane at the label:
   Enter keeps it, Shift+Enter a new line, Escape gives it up; drawings.js setTextEditor); the notes pinned to bars in the
   list (item 34: show / hide, take off the chart, open; js/notes.js). The rail's groups are js/draw-rail.js's. */
import { $, toast } from "./dom.js";
import { activeChart, charts, onActiveChart } from "./chart-instance.js";
import { fmtPrice, pricePrec } from "./format.js";
import { registerChartMenuItem, setMenuTarget, openListMenu, openChartMenu, chartContextAt } from "./chart-menu.js";
import { closeMenus, isMenuOpen } from "./toolbar.js";
import { registerSidebarTab, selectTab, isTabShown } from "./sidebar.js";
import { mountEmptyState, clearEmptyState } from "./empty-state.js";
import { setTip } from "./tooltip.js";
import { announceSoon } from "./announce.js";
import { DRAW_COLOR, DRAW_WIDTHS, DRAW_STYLES, visibleOn, isThemeColor, cleanLabelText, TEXT_MAX, KIND_FORM } from "./drawing-store.js";
import { DRAW_SWATCHES, colorName, styleName, widthOf, inkOf, drawingTitle, trendSpan, KINDS, isLineKind, TEXT_SIZE_NAMES, textExcerpt } from "./drawing-model.js";
import { onDrawingsChange, selectedDrawing, selectDrawing, deselectDrawings, drawingAt, symbolDrawings, drawingById,
         styleDrawing, deleteDrawing, duplicateDrawing, undoDrawing, redoDrawing, clearDrawings, drawingName, drawingType,
         addDrawing, setTool, historyInfo, rebuildPriceLines, toastLastAction, editText, saveText, setTextEditor } from "./drawings.js";
import { TOOL_ICONS } from "./draw-icons.js";
import { pinnedNotes, setNoteHidden, unpinNote, showEntry, onPinsChange } from "./notes.js";   // item 37 part 2
import { T } from "./chart.js";
import { showRange } from "./history.js";
import { openSettings } from "./settings.js";
import { openAlertDialog } from "./alerts.js";
import { showChartView } from "./layout.js";

const IV_WORDS = { "1m": "1m", "5m": "5m", "15m": "15m", "30m": "30m", "60m": "1h", "1d": "D", "1wk": "W", "1mo": "M" };
const ivWord = iv => IV_WORDS[iv] || iv;
const lineKind = d => !!d && isLineKind(d.type);   // item 37 part 2: every line an alert can follow
/** Can drawing `d` have a colour, width and style of its own? */
const styled = d => !!d && drawingType(d.type)?.styles !== false;
/** Item 37 part 2: can it have a line style (a text label, the ranges and the measure cannot)? */
const dashed = d => !!d && (KINDS[d.type] ? !!KINDS[d.type].dash : styled(d));
const prec = (inst, p) => pricePrec(p, inst?.model.meta?.priceHint);
const el = (tag, cls, text) => { const e = document.createElement(tag); if(cls) e.className = cls; if(text != null) e.textContent = text; return e; };
const btn = (cls, label, tip) => { const b = el("button", cls); b.type = "button"; b.setAttribute("aria-label", label); if(tip) setTip(b, tip); return b; };
const svg = path => `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
const ICONS = Object.assign(Object.create(null), {   // (fix round 1: no prototype: a stored type is looked up here)
  lock: svg('<rect x="5" y="11" width="14" height="10" rx="2"></rect><path d="M8 11V7a4 4 0 0 1 8 0v4"></path>'),
  unlock: svg('<rect x="5" y="11" width="14" height="10" rx="2"></rect><path d="M8 11V7a4 4 0 0 1 7.5-1.9"></path>'),
  del: svg('<path d="M3 6h18M8 6V4h8v2m-9 0 1 14h8l1-14"></path>'),
  more: svg('<circle cx="5" cy="12" r="1.2"></circle><circle cx="12" cy="12" r="1.2"></circle><circle cx="19" cy="12" r="1.2"></circle>'),
  edit: svg('<path d="M4 20h4L19 9l-4-4L4 16v4z"></path><path d="m14 6 4 4"></path>'),
  eye: svg('<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"></path><circle cx="12" cy="12" r="3"></circle>'),
  eyeOff: svg('<path d="M3 3l18 18"></path><path d="M10.6 5.1A10 10 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4M6.6 6.6A17 17 0 0 0 2 12s3.6 7 10 7a9.8 9.8 0 0 0 5.4-1.6"></path>'),
  trend: svg('<circle cx="5" cy="19" r="2"></circle><circle cx="19" cy="5" r="2"></circle><path d="m6.6 17.4 10.8-10.8"></path>'),
  hline: svg('<path d="M3 12h18"></path>'),
  position: svg('<rect x="3" y="4" width="18" height="16" rx="1.5"></rect><path d="M3 11h18"></path>'),
});
const STYLE_ICON = { solid: svg('<path d="M3 12h18"></path>'), dashed: svg('<path d="M3 12h4m3 0h4m3 0h4"></path>'), dotted: svg('<path d="M3 12h.5m4 0h.5m4 0h.5m4 0h.5m4 0h.5"></path>') };
const widthIcon = w => `<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12h18" stroke="currentColor" stroke-width="${w * 1.5}" stroke-linecap="round"></path></svg>`;

/* ---------------- the floating toolbar ---------------- */
const LAYER = Symbol("draw-ui");
const rec = inst => inst.layer(LAYER, () => ({ bar: null, parts: null, sig: "", dispose(){ this.bar?.remove(); this.bar = null; } }));
let menuFrom = null;                  // the toolbar button whose list is open (a second press closes it)
function pick(b, list){
  if(isMenuOpen() && menuFrom === b){ closeMenus(); menuFrom = null; return; }
  menuFrom = b;
  openListMenu(list, b);
}
/** Make chart `inst`'s toolbar (once). */
function makeBar(inst){
  const R = rec(inst), pane = inst.host("main");
  if(R.bar && R.bar.parentNode === pane) return R;
  R.bar?.remove();
  const bar = el("div", "draw-bar"); bar.setAttribute("role", "toolbar"); bar.hidden = true;
  const color = btn("db-btn db-color", "颜色", "颜色"), sw = el("span", "db-sw"); sw.setAttribute("aria-hidden", "true"); color.append(sw);
  const width = btn("db-btn db-width", "线宽", "线宽"), style = btn("db-btn db-style", "线型", "线型");
  const tf = btn("db-btn db-tf", "周期", "显示该画线的周期"), tfTxt = el("span", "db-tft"); tf.append(tfTxt);
  const lock = btn("db-btn db-lock", "锁定", "已锁定：可选中，不可移动"); lock.setAttribute("aria-pressed", "false");
  const edit = btn("db-btn db-edit", "在仓位计算器中编辑", "在仓位计算器中编辑"); edit.innerHTML = ICONS.edit;
  const more = btn("db-btn db-more", "更多", "复制、隐藏、提醒…"); more.innerHTML = ICONS.more;
  const del = btn("db-btn db-del", "删除", "删除"); del.dataset.cmd = "draw.delete"; del.innerHTML = ICONS.del;
  for(const b of [color, width, style, tf, more]){ b.setAttribute("aria-haspopup", "menu"); b.setAttribute("aria-expanded", "false"); b.dataset.menubtn = ""; }
  style.innerHTML = STYLE_ICON.solid;
  bar.append(color, width, style, tf, lock, edit, more, del);
  pane.append(bar);
  R.bar = bar; R.parts = { color, sw, width, style, tf, tfTxt, lock, edit, more, del }; R.sig = "";
  const sel = () => { const s = selectedDrawing(); return s && s.chart === inst ? s : null; };
  color.addEventListener("click", () => { const s = sel(); if(s) pick(color, colorChoices(inst, s.d)); });
  // (item 37 part 2: a text label's width is its size)
  width.addEventListener("click", () => { const s = sel(); if(s) pick(width, DRAW_WIDTHS.map(w => s.d.type === "text"
    ? { label: TEXT_SIZE_NAMES[w], checked: widthOf(s.d) === w, run: () => styleDrawing(inst, s.id, { width: w }, "调整了大小") }
    : { label: `${w} px`, checked: widthOf(s.d) === w, run: () => styleDrawing(inst, s.id, { width: w }, "调整了宽度") })); });
  style.addEventListener("click", () => { const s = sel(); if(s) pick(style, DRAW_STYLES.map(x => ({ label: styleName(x), checked: (s.d.style || "solid") === x,
    run: () => styleDrawing(inst, s.id, { style: x === "solid" ? undefined : x }, "调整了样式") }))); });
  tf.addEventListener("click", () => { const s = sel(); if(s) pick(tf, tfChoices(inst, s.d)); });
  lock.addEventListener("click", () => { const s = sel(); if(s) toggleLock(inst, s.d); });
  edit.addEventListener("click", () => { const s = sel(); if(!s) return; if(s.d.type === "text") editText(inst, s.id); else drawingType(s.d.type)?.edit?.(inst, s.d); });
  more.addEventListener("click", () => {
    const s = sel(); if(!s) return;
    if(isMenuOpen() && menuFrom === more){ closeMenus(); menuFrom = null; return; }
    const r = more.getBoundingClientRect?.() || { left: 0, bottom: 0 };
    const ctx = chartContextAt(inst, r.left, r.bottom + 4) || { price: s.d.price ?? s.d.entry ?? 0, symbol: inst.model.symbol, x: 0, y: 0, chart: inst };
    ctx.drawing = s.id;
    menuFrom = more;
    openChartMenu(ctx, r.left, r.bottom + 10);
  });
  del.addEventListener("click", () => { const s = sel(); if(!s) return; deleteDrawing(inst, s.id); inst.host("col")?.focus?.({ preventScroll: true }); });
  // a press on the bar is no press on the chart (drawings.js leaves .draw-bar alone; the library never sees it)
  bar.addEventListener("pointerdown", e => e.stopPropagation(), { signal: inst.signal });
  bar.addEventListener("contextmenu", e => { e.preventDefault(); e.stopPropagation(); }, { signal: inst.signal });
  return R;
}
function colorChoices(inst, d){
  const own = isThemeColor(d.color) ? null : String(d.color).toLowerCase(), ink = T().draw;
  return [{ label: "跟随主题色", hint: "跟随主题", swatch: ink, checked: !own,
            run: () => styleDrawing(inst, d.id, { color: d.type === "hline" ? DRAW_COLOR : undefined }, "recoloured") },
          ...DRAW_SWATCHES.map(([name, hex]) => ({ label: name, swatch: hex, checked: own === hex.toLowerCase(),
            run: () => styleDrawing(inst, d.id, { color: hex }, "recoloured") }))];
}
function tfChoices(inst, d){
  const iv = inst.model.interval, only = typeof d.tf === "string" && d.tf.startsWith("this:");
  return [{ label: "所有周期", checked: !only, run: () => styleDrawing(inst, d.id, { tf: undefined }, "设为所有周期显示") },
          { label: `仅限 ${ivWord(only ? d.tf.slice(5) : iv)}`, hint: only ? "仅显示该画线的周期" : "当前图表周期", checked: only,
            run: () => styleDrawing(inst, d.id, { tf: "this:" + (only ? d.tf.slice(5) : iv) }, `仅保留于 ${ivWord(only ? d.tf.slice(5) : iv)}`) }];
}
function toggleLock(inst, d){
  styleDrawing(inst, d.id, { locked: d.locked ? undefined : true }, d.locked ? "unlocked" : "locked");
  announceSoon("draw", `${drawingTitle(d, ownWords(d, inst))} ${d.locked ? "unlocked" : "locked"}.`, 100);
}
const ownWords = (d, inst) => drawingType(d.type) ? drawingName(d, inst) : null;
/** Chart `inst`'s toolbar shown for its selected drawing (or hidden), its controls saying what it is. */
function syncBar(inst){
  const s = selectedDrawing(), d = s && s.chart === inst ? s.d : null;
  const R = rec(inst);
  if(!d){
    if(R.bar && !R.bar.hidden){
      const had = R.bar.contains(document.activeElement);
      R.bar.hidden = true; R.sig = "";
      if(had) inst.host("col")?.focus?.({ preventScroll: true });
    }
    return;
  }
  makeBar(inst);
  const P = R.parts, pane = inst.host("main"), plot = inst.view.plotSize?.() || null;
  const phone = (pane?.clientWidth || 999) < 520;
  const right = plot && pane?.clientWidth ? Math.max(4, pane.clientWidth - plot.width + 8) : 70;
  const where = phone ? `b|${plot ? Math.max(4, (pane.clientHeight || 0) - plot.height + 8) : 34}` : `t|${right}`;
  const sig = JSON.stringify([d, where, inst.model.interval, T().draw]);
  if(sig === R.sig && !R.bar.hidden) return;
  R.sig = sig;
  const name = drawingTitle(d, ownWords(d, inst));
  R.bar.setAttribute("aria-label", `${name}：画线工具`);
  const lines = styled(d), isText = d.type === "text";
  for(const b of [P.color, P.width]) b.hidden = !lines;
  P.style.hidden = !lines || !dashed(d);
  P.edit.hidden = !drawingType(d.type)?.edit && !isText;
  // item 37 part 2: a text label's Edit writes its text; its width is its size
  P.edit.setAttribute("aria-label", isText ? "编辑文字" : "在仓位计算器中编辑");
  setTip(P.edit, isText ? "编辑文字（或双击）" : "在仓位计算器中编辑");
  if(lines){
    const ink = inkOf(d, T().draw);
    P.sw.style.background = ink;
    P.color.setAttribute("aria-label", `颜色：${colorName(d.color)}`);
    P.width.innerHTML = widthIcon(widthOf(d));
    P.width.setAttribute("aria-label", isText ? `文字大小：${TEXT_SIZE_NAMES[widthOf(d)]}` : `线宽：${widthOf(d)} px`);
    setTip(P.width, isText ? "字号" : "线宽");
    if(!P.style.hidden){ P.style.innerHTML = STYLE_ICON[d.style || "solid"] || STYLE_ICON.solid; P.style.setAttribute("aria-label", `线型：${styleName(d.style)}`); }
  }
  const only = typeof d.tf === "string" && d.tf.startsWith("this:");
  P.tfTxt.textContent = only ? ivWord(d.tf.slice(5)) : "全部";
  P.tf.setAttribute("aria-label", only ? `仅显示于 ${ivWord(d.tf.slice(5))}` : "已在所有周期显示");
  P.lock.innerHTML = d.locked ? ICONS.lock : ICONS.unlock;
  P.lock.setAttribute("aria-pressed", d.locked ? "true" : "false");
  P.lock.setAttribute("aria-label", d.locked ? "已锁定（点击解锁）" : "锁定");
  P.lock.classList.toggle("on", !!d.locked);
  R.bar.classList.toggle("db-bottom", phone);
  R.bar.style.right = (phone ? "" : right + "px");
  R.bar.style.left = phone ? "50%" : "";
  R.bar.style.top = phone ? "" : "8px";
  R.bar.style.bottom = phone ? where.slice(2) + "px" : "";
  R.bar.hidden = false;
}
const syncBars = () => { for(const inst of charts()) syncBar(inst); };

/* ---------------- item 37 part 2: a text label's editor ----------------
   One per chart, in its main pane where the label is (or is to be): a text box; Enter keeps the text (a new label is
   made then: drawings.js saveText), Shift+Enter starts a new line, Escape gives it up, leaving it keeps it. Plain text
   (drawing-store.js cleanLabelText), at most TEXT_MAX characters; drawn on the canvas, so never markup. */
const TLAYER = Symbol("draw-text");
const trec = inst => inst.layer(TLAYER, () => ({ box: null, ta: null, job: null, dispose(){ this.box?.remove(); this.box = null; this.job = null; } }));
function openTextEditor(inst, job){
  const R = trec(inst), pane = inst.host("main"); if(!pane) return;
  if(R.job) finishText(inst, true, false);
  if(!R.box || R.box.parentNode !== pane){
    R.box?.remove();
    const box = el("div", "dt-edit"); box.setAttribute("role", "dialog"); box.setAttribute("aria-label", "文字标注"); box.hidden = true;
    const ta = document.createElement("textarea"); ta.className = "dt-ta"; ta.rows = 2; ta.maxLength = TEXT_MAX;
    ta.setAttribute("aria-label", "标注文字"); ta.placeholder = "文本";
    const hint = el("p", "dt-hint", "回车完成 · Shift+回车换行 · Esc 取消");
    box.append(ta, hint); pane.append(box);
    ta.addEventListener("keydown", e => {
      e.stopPropagation();                                   // neither the shortcuts nor the page's Escape
      if(e.key === "Enter" && !e.shiftKey && !e.isComposing){ e.preventDefault(); finishText(inst, true); }
      else if(e.key === "Escape"){ e.preventDefault(); finishText(inst, false); }
    });
    ta.addEventListener("blur", () => { if(R.job) finishText(inst, true, false); });
    box.addEventListener("pointerdown", e => e.stopPropagation(), { signal: inst.signal });
    box.addEventListener("contextmenu", e => e.stopPropagation(), { signal: inst.signal });
    R.box = box; R.ta = ta;
  }
  R.job = job;
  const plot = inst.view.plotSize?.(), W = plot?.width || pane.clientWidth || 300, H = plot?.height || pane.clientHeight || 200;
  R.box.style.left = Math.max(4, Math.min((job.x ?? 40) - 6, W - 232)) + "px";
  R.box.style.top = Math.max(4, Math.min((job.y ?? 40) - 18, H - 92)) + "px";
  R.ta.value = job.text || "";
  R.box.hidden = false;
  R.ta.focus?.({ preventScroll: true }); R.ta.select?.();
}
/** The editor of chart `inst` closed: its text kept (`save`) or given up; focus back on the chart (`focus`). */
function finishText(inst, save, focus = true){
  const R = trec(inst), job = R.job; if(!job) return;
  R.job = null;
  const text = cleanLabelText(R.ta?.value ?? "");
  if(R.box) R.box.hidden = true;
  if(save && text.trim()) saveText(inst, { ...job, text });
  if(focus) inst.host("col")?.focus?.({ preventScroll: true });
}
/** Item 37 part 2: the text editor shown now (tests, the checker): {id, text} | null. */
export function textEditorInfo(inst = activeChart()){ const R = inst ? trec(inst) : null; return R?.job ? { id: R.job.id, text: R.ta?.value ?? "" } : null; }
export function typeTextForTests(inst, text, key = "Enter"){
  const R = trec(inst); if(!R.job || !R.ta) return false;
  R.ta.value = text;
  finishText(inst, key === "Enter");
  return true;
}

/* ---------------- the object list (the sidebar tab "Drawings") ---------------- */
const LIST_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="5" cy="17" r="1.8"></circle><circle cx="11" cy="9" r="1.8"></circle><path d="m6.3 15.7 3.4-5.4"></path><path d="M15 7h6M15 12h6M15 17h6"></path></svg>';
let tab = null, dom = null, confirmOpen = false;
const listSig = () => { const c = activeChart(); return c ? JSON.stringify([c.model.symbol, c.model.interval, symbolDrawings(c), selectedDrawing()?.id ?? null, confirmOpen, pinnedNotes(c.model.symbol)]) : ""; };
let paintedSig = null;
function mount(panel){
  panel.classList.add("dt-tab", "dw-tab");
  const head = el("div", "dt-head"), title = el("span", "t", "画线");
  const all = el("button", "btn dw-all", "全部移除"); all.type = "button";
  setTip(all, "移除该标的的全部画线（所有周期）；撤销可恢复");
  all.addEventListener("click", () => { confirmOpen = true; paint(); dom.confirmNo.focus(); });
  head.append(title, all);
  const scroll = el("div", "dt-scroll dw-scroll"); scroll.setAttribute("role", "region"); scroll.setAttribute("aria-label", "画线"); scroll.tabIndex = 0;
  const note = el("p", "dt-note dw-note");
  const confirm = el("div", "dw-confirm"); confirm.setAttribute("role", "group"); confirm.hidden = true;
  const confirmTxt = el("p", "dw-confirm-t"), confirmYes = el("button", "btn danger dw-yes", "全部移除"), confirmNo = el("button", "btn dw-no", "取消");
  confirmYes.type = confirmNo.type = "button";
  confirm.append(confirmTxt, confirmYes, confirmNo);
  // (the list is empty then: its scroll region keeps the focus, the toast's Undo is Alt+N away)
  confirmYes.addEventListener("click", () => { confirmOpen = false; const c = activeChart(); if(c) clearDrawings(c); paint(); (dom.all.hidden ? scroll : dom.all).focus(); });
  confirmNo.addEventListener("click", () => { confirmOpen = false; paint(); dom.all.focus(); });
  confirm.addEventListener("keydown", e => { if(e.key === "Escape"){ e.preventDefault(); e.stopPropagation(); confirmOpen = false; paint(); dom.all.focus(); } });
  const list = el("ul", "dw-list"); list.setAttribute("aria-label", "当前图表标的的画线");
  // item 37 part 2: the notes pinned to bars (item 34), after the drawings
  const pinsHead = el("p", "dw-pins-h", "固定在K线上的笔记"); pinsHead.id = "dwPinsH"; pinsHead.hidden = true;
  const pins = el("ul", "dw-list dw-pins"); pins.setAttribute("aria-labelledby", "dwPinsH");
  const emptyHost = el("div", "dw-empty");
  scroll.append(note, confirm, list, pinsHead, pins, emptyHost);
  panel.append(head, scroll);
  dom = { panel, title, all, note, confirm, confirmTxt, confirmYes, confirmNo, list, pinsHead, pins, emptyHost };
  list.addEventListener("click", onListClick);
  pins.addEventListener("click", onPinClick);
  paint();
}
/** Item 37 part 2: a stored time's day (with its clock for an intraday time), as the list shows anchors. */
const dayOf = t => trendSpan({ t1: t, t2: t }).split(" → ")[0] || "";
/** The list's title of drawing `d`: a price line or a horizontal ray with its price, a text with its words. */
function kindTitle(inst, d, own){
  if(d.type === "hline") return `价格线 ${fmtPrice(d.price, prec(inst, d.price))}`;
  if(d.type === "hray") return `水平射线 ${fmtPrice(d.price, prec(inst, d.price))}`;
  if(d.type === "text") return `文字“${textExcerpt(d.text, 28)}”`;
  return drawingTitle(d, own);
}
/** A trend line's two points in words for its buttons' names: "from 2026-03-18 at 512.30 to 2026-06-17 at 560.10". */
function trendWords(inst, d){
  const [a, b] = trendSpan(d).split(" → "), p = x => Number.isFinite(x) ? fmtPrice(x, prec(inst, x)) : "";
  return `自 ${a} @ ${p(d.p1)} 至 ${b} @ ${p(d.p2)}`;
}
function rowFor(inst, d){
  const sel = selectedDrawing()?.id === d.id, here = visibleOn(d, inst.model.interval);
  const li = el("li", "dw-row" + (sel ? " sel" : "") + (d.hidden ? " off" : "") + (!here ? " away" : "")); li.dataset.id = d.id;
  const ic = el("span", "dw-ic"); ic.setAttribute("aria-hidden", "true"); ic.innerHTML = ICONS[d.type] || TOOL_ICONS[d.type] || ICONS.trend;
  if(styled(d)) ic.style.color = inkOf(d, T().draw);
  const own = ownWords(d, inst), title = kindTitle(inst, d, own), form = KIND_FORM[d.type];
  // item 37 part 2: a two-point kind's two days, a horizontal ray's / vertical line's / text's day
  const sub = [form === "two" || form === "channel" ? trendSpan(d) : form === "one" || form === "time" ? dayOf(d.t) : "",
               typeof d.tf === "string" && d.tf.startsWith("this:") ? `仅 ${ivWord(d.tf.slice(5))}` : "",
               d.locked ? "已锁定" : "", d.hidden ? "已隐藏" : ""].filter(Boolean).join(" · ");
  const name = el("button", "dw-name"); name.type = "button";
  name.append(el("span", "dw-t", title));
  if(sub) name.append(el("span", "dw-sub", sub));
  name.setAttribute("aria-pressed", sel ? "true" : "false");
  setTip(name, d.hidden ? "已隐藏：请先显示" : !here ? `仅绘制于 ${ivWord(d.tf.slice(5))} 仅此` : "在图表上选中它");
  // fix round 1: the row's buttons say which drawing they act on (a trend line by its two points: two lines of the same
  // days, a copy, still differ by their prices)
  const which = form === "two" || form === "channel" ? `${title} ${trendWords(inst, d)}` : form === "one" || form === "time" ? `${title} ${d.type === "hray" ? "from" : "at"} ${dayOf(d.t)}` : title;
  const eye = btn("pfo-ib dw-eye", `${d.hidden ? "Show" : "Hide"} ${which}`, d.hidden ? "显示" : "隐藏"); eye.innerHTML = d.hidden ? ICONS.eyeOff : ICONS.eye;
  eye.setAttribute("aria-pressed", d.hidden ? "true" : "false");
  const lock = btn("pfo-ib dw-lock", `${d.locked ? "Unlock" : "Lock"} ${which}`, d.locked ? "解锁" : "锁定（不可移动）"); lock.innerHTML = d.locked ? ICONS.lock : ICONS.unlock;
  lock.setAttribute("aria-pressed", d.locked ? "true" : "false");
  const del = btn("pfo-ib dw-del", `删除 ${which}`, "删除（撤销可恢复）"); del.textContent = "✕";
  li.append(ic, name, eye, lock, del);
  return li;
}
function paint(){
  if(!dom) return;
  const inst = activeChart();
  paintedSig = listSig();
  if(!inst){ dom.list.textContent = ""; return; }
  const sym = inst.model.symbol, all = symbolDrawings(inst);
  dom.title.textContent = all.length ? `画线 · ${sym} (${all.length})` : `画线 · ${sym}`;
  dom.all.hidden = !all.length;
  const away = all.filter(d => !visibleOn(d, inst.model.interval)).length, hidden = all.filter(d => d.hidden).length;
  dom.note.hidden = !(away || hidden);
  dom.note.textContent = [hidden ? `${hidden} 个已隐藏` : "", away ? `${away} 个仅保留在其他周期` : ""].filter(Boolean).join(" · ");
  if(confirmOpen && !all.length) confirmOpen = false;
  dom.confirm.hidden = !confirmOpen;
  dom.confirmTxt.textContent = `移除全部 ${all.length === 1 ? "1 drawing" : all.length + " drawings"} 在 ${sym}？撤销可恢复。`;
  const focused = document.activeElement, fRow = focused?.closest?.(".dw-row"), fId = fRow?.dataset.id, fCls = focused?.className;
  dom.list.textContent = "";
  for(const d of all.slice().reverse()) dom.list.append(rowFor(inst, d));
  const pinned = pinnedNotes(sym);
  dom.pinsHead.hidden = !pinned.length;
  dom.pins.textContent = "";
  for(const p of pinned.slice().reverse()) dom.pins.append(pinRow(p));
  if(all.length) clearEmptyState(dom.emptyHost);
  else mountEmptyState(dom.emptyHost, "drawings", { vars: { sym }, action: () => { showChartView(); setTool("trend"); } });
  // the focus stays on the row it was on (a re-render), else on the list's next row
  if(fId){ const r = dom.list.querySelector(`.dw-row[data-id="${fId}"]`), c = String(fCls || "").split(" ").find(x => x.startsWith("dw-") && x !== "dw-row");
    (r?.querySelector(c ? "." + c : ".dw-name") || dom.list.querySelector(".dw-name") || dom.all)?.focus?.({ preventScroll: true }); }
  // item 37 part 2: so does a note's row (its eye), else the next note's or the list's
  const fNote = fRow?.dataset.note;
  if(fNote){ const r = dom.pins.querySelector(`.dw-note[data-note="${fNote}"]`), c = String(fCls || "").split(" ").find(x => x.startsWith("dw-") && x !== "dw-row" && x !== "dw-note");
    (r?.querySelector(c ? "." + c : ".dw-name") || dom.pins.querySelector(".dw-name") || dom.list.querySelector(".dw-name") || dom.all)?.focus?.({ preventScroll: true }); }
}
const paintSoon = (() => { let q = false; return () => { if(q || !dom) return; q = true; queueMicrotask(() => { q = false; if(isTabShown("drawings") && listSig() !== paintedSig) paint(); }); }; })();
/** Item 37 part 2: a note pinned to a bar, as a row of the list: its name opens it, the eye hides its bubble, ✕ takes it
    off the chart (it stays in the journal). */
function pinRow(p){
  const li = el("li", "dw-row dw-note" + (p.hidden ? " off" : "")); li.dataset.note = p.id;
  const ic = el("span", "dw-ic"); ic.setAttribute("aria-hidden", "true"); ic.innerHTML = TOOL_ICONS.note;
  const name = el("button", "dw-name"); name.type = "button";
  name.append(el("span", "dw-t", `笔记 · ${p.when}`), el("span", "dw-sub", [textExcerpt(p.text, 40), p.hidden ? "hidden" : ""].filter(Boolean).join(" · ")));
  setTip(name, "在「笔记」标签中打开");
  const eye = btn("pfo-ib dw-eye", `${p.hidden ? "Show" : "Hide"} 的笔记 ${p.when}`, p.hidden ? "显示气泡" : "隐藏气泡"); eye.innerHTML = p.hidden ? ICONS.eyeOff : ICONS.eye;
  eye.setAttribute("aria-pressed", p.hidden ? "true" : "false");
  const del = btn("pfo-ib dw-del", `移除 ${p.when} 的图表笔记`, "从图表移除（仍保留在笔记中）"); del.textContent = "✕";
  li.append(ic, name, eye, del);
  return li;
}
function onPinClick(e){
  const row = e.target.closest?.(".dw-note"), inst = activeChart(); if(!row || !inst) return;
  const id = row.dataset.note, sym = inst.model.symbol, p = pinnedNotes(sym).find(x => x.id === id); if(!p) return;
  if(e.target.closest(".dw-del")){ unpinNote(sym, id); return; }
  if(e.target.closest(".dw-eye")){ setNoteHidden(sym, id, !p.hidden); return; }
  if(e.target.closest(".dw-name")) showEntry(sym, id);
}
function onListClick(e){
  const row = e.target.closest?.(".dw-row"), inst = activeChart(); if(!row || !inst) return;
  const id = row.dataset.id, d = drawingById(inst, id); if(!d) return;
  if(e.target.closest(".dw-del")){ deleteDrawing(inst, id); return; }
  if(e.target.closest(".dw-eye")){ if(!d.hidden && selectedDrawing()?.id === id) deselectDrawings(); styleDrawing(inst, id, { hidden: d.hidden ? undefined : true }, d.hidden ? "showed" : "hid"); return; }
  if(e.target.closest(".dw-lock")){ toggleLock(inst, d); return; }
  if(e.target.closest(".dw-name")){
    if(d.hidden){ toast("已隐藏：请先点眼睛图标显示"); return; }
    if(!visibleOn(d, inst.model.interval)){ toast(`仅在以下周期显示：${ivWord(d.tf.slice(5))}`); return; }
    if(selectedDrawing()?.id === id){ deselectDrawings(); return; }
    selectDrawing(inst, id);
    announceSoon("draw", `${drawingTitle(d, ownWords(d, inst))} 已选中：Delete 删除，Ctrl+D 复制。`, 100);
  }
}

/* ---------------- the right-click menu ---------------- */
function registerMenu(){
  const R = (spec) => registerChartMenuItem(spec);
  // the chart's own (no drawing under the pointer)
  R({ id: "draw-hline", order: 15, label: ctx => `在所选价位画水平线 ${fmtPrice(ctx.price, prec(ctx.chart, ctx.price))}`,
      run: ctx => { const inst = ctx.chart || activeChart(); if(!inst) return; const id = addDrawing(inst, { type: "hline", price: ctx.price, color: DRAW_COLOR }); rebuildPriceLines(inst); selectDrawing(inst, id); } });
  R({ id: "copy-price", order: 40, label: ctx => `复制价格 ${fmtPrice(ctx.price, prec(ctx.chart, ctx.price))}`,
      run: ctx => { const t = fmtPrice(ctx.price, prec(ctx.chart, ctx.price)).replace(/,/g, "");
        const ok = navigator.clipboard?.writeText ? navigator.clipboard.writeText(t).then(() => true, () => false) : Promise.resolve(false);
        ok.then(done => toast(done ? `已复制 ${t}` : "此处无法使用剪贴板")); } });
  R({ id: "reset-view", order: 50, label: () => "重置视图", hint: () => "回到该区间的窗口并适配价格轴",
      run: ctx => { const inst = ctx.chart || activeChart(); if(!inst) return; showRange(inst, inst.model.range); inst.view.fitPrice?.(); } });
  R({ id: "chart-settings", order: 60, label: () => "图表设置…", run: () => openSettings("chart") });
  // a drawing's own (ctx.drawing)
  const D = (id, order, label, run, more = {}) => R({ id: "dw-" + id, order, scope: "drawing", label: ctx => label(ctx, drawingById(ctx.chart, ctx.drawing)),
    run: ctx => { const d = drawingById(ctx.chart, ctx.drawing); if(d) run(ctx.chart, d, ctx); }, ...more });
  D("edit", 1, (ctx, d) => d && drawingType(d.type)?.edit ? "在计算器中编辑…" : d?.type === "text" ? "编辑文字…" : "编辑…", (inst, d) => {
    const own = drawingType(d.type);
    if(own?.edit){ own.edit(inst, d); return; }
    if(d.type === "text"){ editText(inst, d.id); return; }      // item 37 part 2
    selectDrawing(inst, d.id); syncBar(inst);
    rec(inst).parts?.color?.focus?.();                     // the toolbar's colour, width and style
  }, { hint: (ctx) => { const d = drawingById(ctx.chart, ctx.drawing); return d && drawingType(d.type)?.edit ? "" : "颜色、线宽与样式在工具条上设置"; } });
  D("dup", 10, () => "复制", (inst, d) => duplicateDrawing(inst, d.id), { hint: () => "Ctrl+D" });
  D("lock", 20, (ctx, d) => d?.locked ? "解锁" : "锁定", (inst, d) => toggleLock(inst, d));
  // fix round 2: its toast is its own (no other drawing toast closes it) and goes when the hiding is undone
  D("hide", 30, () => "隐藏", (inst, d) => { deselectDrawings(); styleDrawing(inst, d.id, { hidden: true }, "hid"); toastLastAction(inst, `已隐藏：可在「画线」标签重新显示`, 4000, { id: "draw-hide", action: { label: "显示", run: () => styleDrawing(inst, d.id, { hidden: undefined }, "showed") } }); });
  D("tf", 40, (ctx, d) => typeof d?.tf === "string" && d.tf.startsWith("this:") ? "在所有周期显示" : `仅在以下周期显示：${ivWord(ctx.chart.model.interval)}`,
    (inst, d) => { const only = typeof d.tf === "string" && d.tf.startsWith("this:"); styleDrawing(inst, d.id, { tf: only ? undefined : "this:" + inst.model.interval }, only ? "设为所有周期显示" : `仅保留于 ${ivWord(inst.model.interval)}`); });
  D("alert", 50, () => "为此线添加提醒…", (inst, d) => openAlertDialog({ symbol: inst.model.symbol, kind: "line", drawing: d.id }),
    { shown: ctx => lineKind(drawingById(ctx.chart, ctx.drawing)) });
  D("delete", 90, () => "删除", (inst, d) => deleteDrawing(inst, d.id), { hint: () => "Delete 键" });
}

/** The object list shown (the rail's button; the palette's "draw.list": js/commands.js). */
export function openList(){ selectTab("drawings", { open: true }); }

/* ---------------- wiring ---------------- */
let started = false;
const offs = [];
/** main.js boot (before initSidebar: the tab; after the chart instance exists). */
export function initDrawingUI(){
  if(started) return;
  started = true;
  tab = registerSidebarTab({ id: "drawings", label: "画线", icon: LIST_ICON, order: 95, mount, onShow(){ paint(); } });
  registerMenu();
  // a right click on a drawing is the drawing's menu (it is selected)
  setMenuTarget((inst, x, y) => drawingAt(inst, x, y)?.d?.id || null, (inst, id) => selectDrawing(inst, id));
  for(const off of offs.splice(0)) off();               // (a test page's second start: one listener each)
  offs.push(onDrawingsChange(() => { syncBars(); paintSoon(); paintRail(); }), onActiveChart(() => { paintSoon(); paintRail(); }), onPinsChange(paintSoon));
  setTextEditor(openTextEditor);                         // item 37 part 2
  $("#undoDraw")?.addEventListener("click", () => { const c = activeChart(); if(c) undoDrawing(c); });
  $("#redoDraw")?.addEventListener("click", () => { const c = activeChart(); if(c) redoDrawing(c); });
  $("#drawList")?.addEventListener("click", openList);
  paintRail();
}
/** The rail's Undo / Redo say what they would do (their tooltip). */
function paintRail(){
  const c = activeChart(), h = c ? historyInfo(c.model.symbol) : null;
  const u = $("#undoDraw"), r = $("#redoDraw");
  // (fix round 1: an empty history undoes nothing, the drawings of an earlier session stay)
  if(u) setTip(u, h?.next ? `撤销：${h.next}` : "撤销（无可撤销）");
  if(r) setTip(r, h?.nextRedo ? `重做：${h.nextRedo}` : "重做（无可重做）");
}
/** What the toolbar and the list show now (tests, the checker). */
export function drawUiInfo(){
  const s = selectedDrawing(), R = s ? rec(s.chart) : null;
  return { selected: s ? s.id : null, bar: R?.bar && !R.bar.hidden ? { label: R.bar.getAttribute("aria-label"), lock: R.parts.lock.getAttribute("aria-pressed"),
           tf: R.parts.tfTxt.textContent, color: R.parts.color.hidden ? null : R.parts.color.getAttribute("aria-label") } : null,
           rows: dom ? [...dom.list.querySelectorAll(".dw-row")].map(r => r.dataset.id) : null, tab: !!tab, shown: isTabShown("drawings") };
}
export function resetDrawUiForTests(){ started = false; tab = null; dom = null; confirmOpen = false; paintedSig = null; menuFrom = null; }
