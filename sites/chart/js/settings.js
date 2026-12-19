/* ---------------- the Settings dialog (item 10; item 47's full dialog) ----------------
   One dialog (#setWrap > #setDlg, role="dialog", aria-modal), its sections listed on the left
   (#setNav, a vertical tablist; a sideways strip on a phone) and the chosen one on the right
   (#setPanels, one tabpanel per section). Built from the registry (js/settings-registry.js), so a
   later item adds its own section or rows with registerSettingsSection / registerSetting and the
   dialog lays them out: label, hint, control, "Restore defaults" for the section. Every change
   applies at once and is saved through the feature's own setter (no Save button); a value that
   changed in another tab shows the next time the dialog is open, or at once when it is
   (refreshSettings, from main.js applyRemote).
   Built-in sections (ids and orders, see the registry header for the reserved ones):
     appearance 10  theme, up/down colours, watchlist rows, change style, watermark, grid lines,
                    candle wicks and borders, thousands separators
     chart 20       what a start opens (the last chart, or a default interval and range), time
                    zone, right offset, crosshair mode, price scale margins
     data 30        polling (Auto / Fast / Slow / Manual), Refresh now, extended hours, total return
     backup 60      item 10's Data section (where the data lives, Export / Import / Reset) and the
                    server health readout (/api/health)
     keys 70        item 52's Keys & connections (masked values only: GET /api/keys never sends a key)
     about 80       version, edition, data source, licence credits, item 53's desktop app
   Keyboard: the dialog opens on the section shown last with focus on its tab; Up / Down (and
   Left / Right) / Home / End move between sections; Tab stays inside the dialog (focus trap);
   Escape closes it (its own keydown; main.js's when focus is outside it) and focus goes back to
   the control that opened it, as it does after the ✕ and a click on the backdrop.
   Something else that changes a value the dialog shows while it is open (another tab, a failed
   load putting the view back: loader.js renderViewControls) calls refreshSettings.
   The sections of item 10 keep their own render functions (renderDataSection / renderKeysSection
   / renderAboutSection), which item 52's welcome flow can mount on their own.
   Every string from the server or a file goes in with textContent. */
import { $, toast } from "./dom.js";
import { state, store, IV_DEFAULT_RANGE } from "./state.js";
import { exportBackup, replaceAll, syncStatus, onSyncStatus, storeApi, getDoc } from "./sync.js";
import { checkBackup, defaultDoc, summaryOf } from "./userdata.js";
import { serverInfo } from "./api.js";
import { isGuest } from "./welcome-model.js";           // item 52 fix round 1: Reset's defaults by edition
import { desktopOffered, openDesktopDialog, desktopCopy, onDesktopWords } from "./desktop.js";
import { createSettingsRegistry, optionsOf, healthRows } from "./settings-registry.js";
import { THEMES, SCHEMES, normTheme, normScheme, systemTheme, DEFAULT_SCHEME } from "./theme.js";
import { DENSITIES, CHANGE_STYLES, normDensity, normChangeStyle } from "./watch-model.js";
import { TZ_MODES, normTz, DEFAULT_TZ } from "./timezone.js";
import { normPrefs, PREF_DEFAULTS, WATERMARKS, GRIDS, CROSSHAIRS, OPEN_WITH, POLL_MODES, LIMITS,
         intervalChoices, rangesFor } from "./prefs.js";
import { setTheme, setScheme, setTimezone, setPref, setPrefs, setExtended, setTotalReturn, activeChartModel } from "./toolbar.js";
import { setDensity, setChangeStyle } from "./watchlist.js";
import { refreshNow } from "./feed.js";
import { draftCount, dropDrafts } from "./notes.js";       // item 34
import { menuMove } from "./menu-nav.js";
import { cacheSize, clearCache, sizeText } from "./bar-cache.js";        // item 27
import { MAX_SYMBOLS } from "./bar-store-model.js";
import { modalOpened, modalClosed } from "./modal.js";
import { clockOffText } from "./clock.js";                 // final audit A3

const IMPORT_MAX_BYTES = 12 * 1024 * 1024;
let opener = null;
let keyProviders = [];

/** el("div", {class: "x", onclick: fn}, "text", child, ...) */
/** host.replaceChildren(...kids) without the null / false ones (replaceChildren writes them as text). */
const fill = (host, ...kids) => host.replaceChildren(...kids.filter(k => k != null && k !== false));
function el(tag, attrs = {}, ...kids){
  const e = document.createElement(tag);
  for(const [k, v] of Object.entries(attrs)){
    if(v == null || v === false) continue;
    if(k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if(k === "class") e.className = v;
    else e.setAttribute(k, v === true ? "" : v);
  }
  for(const c of kids.flat()) if(c != null && c !== false) e.append(c instanceof Node ? c : String(c));
  return e;
}
const fmtTime = ms => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const fmtWhen = isoText => { const d = new Date(isoText); return isNaN(d) ? "" : d.toLocaleString([], { dateStyle: "medium", timeStyle: "short" }); };
const plural = (n, one) => `${n} ${one}`;

/* ---------------- the registry: what the dialog shows ---------------- */
const registry = createSettingsRegistry();
/** Add a section to the dialog (spec: see js/settings-registry.js). A later item calls it at its
    own start-up; the dialog is laid out again when it is next opened (or at once while open). */
export function registerSettingsSection(spec){ const s = registry.addSection(spec); layoutChanged(); return s; }
/** Add a row to a section (spec: see js/settings-registry.js): label, hint, kind and the
    feature's own get / set; defaultValue makes it part of the section's "Restore defaults". */
export function registerSetting(spec){ const r = registry.addRow(spec); layoutChanged(); return r; }
/** The registry itself (tests, and items that want to list what is registered). */
export const settingsRegistry = registry;

/* ---------------- the dialog ---------------- */
let builtVersion = -1, current = null;
const views = new Map();                 // section id -> {tab, panel, syncs: [fn], restore}
const SECTION_KEY = "settingsSection";   // device-local (store): the section shown last
export const isSettingsOpen = () => !!$("#setWrap") && !$("#setWrap").hidden;
/** Open the dialog, on section `id` (default: the one shown last, else the first). */
export function openSettings(id = null){
  const wasOpen = isSettingsOpen();
  if(!wasOpen) opener = document.activeElement;
  if(builtVersion !== registry.version()) build();
  $("#setWrap").hidden = false;
  modalOpened($("#setWrap"));            // item 46: the page behind it is inert while it is open
  syncAll();
  const pick = [id, current, store.get(SECTION_KEY, null)].find(x => x && views.has(x)) || registry.sections()[0]?.id;
  selectSection(pick, { focus: true, save: !!id });
}
export function closeSettings(){
  $("#setWrap").hidden = true;
  modalClosed($("#setWrap"));
  for(const id of ["#setImportBox", "#setResetBox"]){ const b = $(id); if(b) b.replaceChildren(); }
  if(opener && opener.focus && document.contains(opener)) opener.focus();
  opener = null;
}
/** Show the values in force (another tab changed one, main.js applyRemote; or any code that set a
    setting while the dialog is open). Nothing to do while it is closed: opening syncs. */
export function refreshSettings(){ if(isSettingsOpen() && builtVersion === registry.version()) syncAll(); }
function layoutChanged(){
  if(!isSettingsOpen()) return;          // laid out at the next open
  const keep = current;
  build(); syncAll();
  if(keep && views.has(keep)) selectSection(keep, { focus: false, save: false });
}

/** Wire the gear button, register the built-in sections and lay the dialog out (main.js boot). */
export function initSettings(){
  registerBuiltIns();
  $("#setBtn").addEventListener("click", () => isSettingsOpen() ? closeSettings() : openSettings());
  $("#setClose").addEventListener("click", closeSettings);
  // fix round 1: a click on the backdrop closes it with focus back on the opener; without
  // preventDefault the mousedown's own default (focus to the non-focusable backdrop: the body)
  // ran after closeSettings and took that focus away
  $("#setWrap").addEventListener("mousedown", e => { if(e.target.id === "setWrap"){ e.preventDefault(); closeSettings(); } });
  $("#setDlg").addEventListener("keydown", onDlgKey);
  $("#setNav").addEventListener("keydown", onNavKey);
  onSyncStatus(paintStatus);
  onDesktopWords(paintAboutWords);       // MAC fix round 1: the About row follows the server's platform
  build();
}

function build(){
  const nav = $("#setNav"), host = $("#setPanels");
  nav.replaceChildren(); host.replaceChildren(); views.clear();
  for(const sec of registry.sections()){
    const tabId = "setTab-" + sec.id, panelId = "setPanel-" + sec.id;
    const tab = el("button", { type: "button", class: "set-tab", role: "tab", id: tabId, "aria-controls": panelId,
      "aria-selected": "false", tabindex: "-1", "data-sec": sec.id, onclick: () => selectSection(sec.id, { focus: false }) }, sec.label);
    nav.append(tab);
    const restore = registry.hasDefaults(sec.id)
      ? el("button", { type: "button", class: "btn set-restore", "aria-describedby": "setH-" + sec.id,
          onclick: () => restoreSection(sec.id) }, "恢复默认") : null;
    const panel = el("section", { class: "set-panel", role: "tabpanel", id: panelId, "aria-labelledby": tabId, "data-sec": sec.id, hidden: true },
      el("div", { class: "set-head" }, el("h3", { id: "setH-" + sec.id }, sec.label), restore));
    if(sec.intro) panel.append(el("p", { class: "set-note set-intro" }, sec.intro));
    const syncs = [];
    for(const row of registry.rowsOf(sec.id)){ const r = buildRow(row); panel.append(r.el); syncs.push(r.sync); }
    if(typeof sec.render === "function"){
      const box = el("div", { class: "set-custom" });
      panel.append(box);
      try{ sec.render(box); }catch(e){ console.error(e); box.append(el("p", { class: "set-err" }, "无法显示该分区。")); }
    }
    host.append(panel);
    views.set(sec.id, { tab, panel, syncs, restore });
  }
  builtVersion = registry.version();
  if(current && !views.has(current)) current = null;
}
function selectSection(id, { focus = false, save = true } = {}){
  if(!views.has(id)) return;
  const changed = id !== current;
  current = id;
  for(const [k, v] of views){
    const on = k === id;
    v.tab.setAttribute("aria-selected", on ? "true" : "false");
    v.tab.tabIndex = on ? 0 : -1;
    v.panel.hidden = !on;
  }
  if(save) store.set(SECTION_KEY, id);
  if(changed){ const p = $("#setPanels"); if(p) p.scrollTop = 0; }
  // on a phone the section list is a sideways strip: keep the chosen tab in view
  try{ views.get(id).tab.scrollIntoView?.({ block: "nearest", inline: "nearest" }); }catch{}
  const sec = registry.section(id);
  try{ sec?.onShow?.(); }catch(e){ console.error(e); }
  if(focus) views.get(id).tab.focus();
}
/** The section list's keys: Up / Down (Left / Right on the phone strip) move and show, Home / End. */
function onNavKey(e){
  const tabs = [...views.values()].map(v => v.tab), i = tabs.indexOf(document.activeElement);
  if(i < 0) return;
  const key = e.key === "ArrowRight" ? "ArrowDown" : e.key === "ArrowLeft" ? "ArrowUp" : e.key;
  const j = menuMove(i, tabs.length, key);
  if(j == null) return;
  e.preventDefault();
  selectSection(tabs[j].dataset.sec, { focus: true });
}
function syncAll(){ for(const v of views.values()) for(const s of v.syncs){ try{ s(); }catch(e){ console.error(e); } } }
function restoreSection(id){
  const sec = registry.section(id), changed = registry.restore(id);
  syncAll();
  toast(changed.length ? `${sec.label}：已恢复默认值` : `${sec.label}：已是默认值`);
}

/* Tab and Shift+Tab stay in the dialog. A radio group is one stop (its checked radio), a disabled
   or hidden control and a tabindex="-1" element (the unselected section tabs) are none. */
function tabbables(root){
  const all = [...root.querySelectorAll("button, input, select, textarea, a[href], [tabindex]")];
  return all.filter(x => {
    if(x.disabled || x.tabIndex < 0 || x.offsetParent === null) return false;
    if(x.type === "radio" && x.name){
      const group = all.filter(y => y.type === "radio" && y.name === x.name && !y.disabled);
      const checked = group.find(y => y.checked);
      return checked ? x === checked : x === group[0];
    }
    return true;
  });
}
/** The dialog's own keys: Escape closes it (the same as main.js's document handler, which also
    covers focus outside the dialog), Tab is trapped. */
function onDlgKey(e){
  if(e.key === "Escape"){ e.stopPropagation(); e.preventDefault(); closeSettings(); return; }
  trapFocus(e);
}
function trapFocus(e){
  if(e.key !== "Tab") return;
  const dlg = $("#setDlg"), f = tabbables(dlg);
  if(!f.length) return;
  const first = f[0], last = f[f.length - 1], a = document.activeElement;
  if(e.shiftKey && (a === first || !dlg.contains(a))){ last.focus(); e.preventDefault(); }
  else if(!e.shiftKey && (a === last || !dlg.contains(a))){ first.focus(); e.preventDefault(); }
}

/* ---------------- rows ---------------- */
let rowSeq = 0;
/** One row: its label and hint on the left, its control on the right (below on a phone). */
function buildRow(row){
  const uid = "setR" + (++rowSeq), labelId = uid + "L", hintId = uid + "H";
  const hint = el("span", { id: hintId, class: "set-hint" });
  // fix round 1: the kind's class has its own prefix ("set-k-text"): "set-" + kind gave a text
  // row the class of its own input (.set-text: 150 px wide, bordered), and could meet any other
  // control's class the same way
  const wrap = el("div", { class: "set-row set-k-" + row.kind, "data-row": row.id },
    el("div", { class: "txt" }, el("b", { id: labelId }, row.label), hint));
  const ctl = el("div", { class: "set-ctl" });
  wrap.append(ctl);
  const label = { "aria-labelledby": labelId, "aria-describedby": hintId };
  const commit = v => { try{ row.set(v); }catch(e){ console.error(e); toast(String(e && e.message || e), 5000); } syncAll(); };
  let paint = () => {};
  if(row.kind === "choice"){
    const group = el("div", { class: "set-seg", role: "radiogroup", ...label });
    const name = uid + "-r";
    let sig = null;
    const draw = opts => {
      group.replaceChildren(...opts.map(o => {
        const inp = el("input", { type: "radio", name, value: o.id });
        inp.addEventListener("change", () => { if(inp.checked) commit(o.id); });
        return el("label", { class: "set-opt", "data-tip": o.hint || null }, inp, el("span", {}, swatch(o), o.label));   // item 46: the custom tooltip
      }));
    };
    paint = en => {
      const opts = optionsOf(row), s = opts.map(o => o.id + ":" + o.label).join("|");
      if(s !== sig){ sig = s; draw(opts); }
      const v = String(row.get());
      for(const inp of group.querySelectorAll("input")){ inp.checked = inp.value === v; inp.disabled = !en; }
      // the swatches show each theme in the scheme in force, and each scheme in the theme in force
      for(const sw of group.querySelectorAll(".theme-sw")) sw.dataset.scheme = normScheme(state.scheme);
      for(const sw of group.querySelectorAll(".scheme-sw")) sw.dataset.theme = normTheme(state.theme);
    };
    ctl.append(group);
  } else if(row.kind === "select"){
    const sel = el("select", { class: "set-sel", ...label });
    sel.addEventListener("change", () => commit(sel.value));
    let sig = null;
    paint = en => {
      const opts = optionsOf(row), s = opts.map(o => o.id + ":" + o.label).join("|");
      if(s !== sig){ sig = s; sel.replaceChildren(...opts.map(o => el("option", { value: o.id }, o.label))); }
      sel.value = String(row.get()); sel.disabled = !en;
    };
    ctl.append(sel);
  } else if(row.kind === "toggle"){
    const inp = el("input", { type: "checkbox", role: "switch", ...label });
    inp.addEventListener("change", () => commit(inp.checked));
    paint = en => { inp.checked = !!row.get(); inp.disabled = !en; };
    ctl.append(el("label", { class: "set-switch" }, inp, el("span", { class: "track", "aria-hidden": "true" })));
  } else if(row.kind === "number"){
    const min = row.min ?? 0, max = row.max ?? 100;
    const inp = el("input", { type: "number", class: "set-num", min, max, step: row.step || 1, inputmode: "numeric", ...label });
    const clamp = n => Math.min(max, Math.max(min, Math.round(n)));
    // live while typing a valid value; on leaving (or Enter) a value out of range is put in range
    inp.addEventListener("input", () => { const n = Number(inp.value); if(inp.value !== "" && Number.isFinite(n) && n >= min && n <= max) commit(clamp(n)); });
    inp.addEventListener("change", () => { const n = Number(inp.value); commit(inp.value === "" || !Number.isFinite(n) ? row.get() : clamp(n)); inp.value = String(row.get()); });
    paint = en => { if(document.activeElement !== inp) inp.value = String(row.get()); inp.disabled = !en; };
    ctl.append(inp);
    if(row.unit) ctl.append(el("span", { class: "set-unit", "aria-hidden": "true" }, row.unit));
  } else if(row.kind === "text"){
    const inp = el("input", { type: "text", class: "set-text", spellcheck: "false", autocomplete: "off", placeholder: row.placeholder || null, ...label });
    const err = el("small", { class: "set-err", role: "alert" });
    inp.addEventListener("change", () => {
      const v = inp.value.trim(), msg = row.validate ? row.validate(v) || "" : "";
      err.textContent = msg;
      if(!msg) commit(v);
    });
    paint = en => { if(document.activeElement !== inp) inp.value = row.get() ?? ""; inp.disabled = !en; };
    ctl.append(inp, err);
  } else if(row.kind === "action"){
    const b = el("button", { type: "button", class: "btn", "aria-describedby": hintId }, row.action || row.label);
    b.addEventListener("click", () => { try{ row.run(); }catch(e){ console.error(e); } syncAll(); });
    paint = en => { b.disabled = !en; };
    ctl.append(b);
  } else if(row.kind === "custom"){
    let c = null;
    try{ c = row.render(ctl, row); }catch(e){ console.error(e); }
    paint = en => row.sync?.(c, en);
  }
  const sync = () => {
    const en = !row.enabled || row.enabled() !== false;
    const h = typeof row.hint === "function" ? row.hint() : row.hint || "";
    if(hint.textContent !== h) hint.textContent = h;
    hint.hidden = !h;
    wrap.classList.toggle("dis", !en);
    paint(en);
  };
  return { el: wrap, sync };
}
/** The swatch of a choice option: a theme drawn with its own tokens, or an up/down pair. */
function swatch(o){
  if(o.swatch === "theme") return el("span", { class: "theme-sw", "data-theme": o.id, "data-scheme": normScheme(state.scheme), "aria-hidden": "true" });
  if(o.swatch === "scheme") return el("span", { class: "scheme-sw", "data-scheme": o.id, "data-theme": normTheme(state.theme), "aria-hidden": "true" },
    el("i", { class: "u" }), el("i", { class: "d" }));
  return null;
}

/* ---------------- the built-in sections ---------------- */
const pref = k => normPrefs(state.prefs)[k];
const hintOf = (list, id) => list.find(x => x.id === id)?.hint || "";
/** The built-in sections and rows (initSettings; exported for tests/hotpath-dom.test.js, which
    drives the rows' get / set and "Restore defaults" through the registry without a dialog). */
export function registerBuiltIns(){
  /* Appearance */
  registerSettingsSection({ id: "appearance", label: "外观", order: 10 });
  const A = (id, order, spec) => registerSetting({ section: "appearance", id, order, ...spec });
  A("theme", 10, { label: "主题", kind: "choice", hint: () => hintOf(THEMES, normTheme(state.theme)),
    options: THEMES.map(t => ({ ...t, swatch: "theme" })), get: () => normTheme(state.theme), set: setTheme,
    defaultValue: () => systemTheme() });       // a first run's rule: the system's light or dark
  A("scheme", 20, { label: "涨跌颜色", kind: "choice", hint: () => hintOf(SCHEMES, normScheme(state.scheme)),
    options: SCHEMES.map(s => ({ ...s, swatch: "scheme" })), get: () => normScheme(state.scheme), set: setScheme, defaultValue: DEFAULT_SCHEME });
  A("density", 30, { label: "自选行", kind: "choice", hint: () => hintOf(DENSITIES, normDensity(state.density)),
    options: DENSITIES, get: () => normDensity(state.density), set: setDensity, defaultValue: "comfortable" });
  A("changeStyle", 40, { label: "自选涨跌", kind: "choice", options: CHANGE_STYLES,
    get: () => normChangeStyle(state.changeStyle), set: setChangeStyle, defaultValue: "text" });
  A("watermark", 50, { label: "水印", kind: "choice", hint: "在K线后方淡淡显示标的代码（图表图片同）",
    options: WATERMARKS, get: () => pref("watermark"), set: v => setPref("watermark", v), defaultValue: PREF_DEFAULTS.watermark });
  A("grid", 60, { label: "网格线", kind: "choice", options: GRIDS, get: () => pref("grid"), set: v => setPref("grid", v),
    defaultValue: PREF_DEFAULTS.grid });
  A("candleWicks", 70, { label: "K线影线", kind: "toggle", hint: "每根K线的最高最低线（影线）",
    get: () => pref("candleWicks"), set: v => setPref("candleWicks", v), defaultValue: PREF_DEFAULTS.candleWicks });
  A("candleBorders", 80, { label: "K线边框", kind: "toggle",
    hint: () => normScheme(state.scheme) === "mono" ? "单色主题下始终如此：上涨K线为空心" : "以K线颜色的描边",
    get: () => pref("candleBorders"), set: v => setPref("candleBorders", v), defaultValue: PREF_DEFAULTS.candleBorders });
  A("thousands", 90, { label: "千位分隔符", kind: "toggle",
    hint: () => pref("thousands") ? "价格显示为 65,178.32（价格轴从不用千位分隔）" : "价格显示为 65178.32",
    get: () => pref("thousands"), set: v => setPref("thousands", v), defaultValue: PREF_DEFAULTS.thousands });

  /* Chart */
  registerSettingsSection({ id: "chart", label: "图表", order: 20 });
  const C = (id, order, spec) => registerSetting({ section: "chart", id, order, ...spec });
  const fromDefault = () => pref("openWith") === "default";
  C("openWith", 10, { label: "启动 ChartDesk 时打开", kind: "choice", hint: () => hintOf(OPEN_WITH, pref("openWith")),
    options: OPEN_WITH, get: () => pref("openWith"), set: v => setPref("openWith", v), defaultValue: PREF_DEFAULTS.openWith });
  // a new interval comes with its own default range, as the interval buttons do (state.js IV_DEFAULT_RANGE)
  C("defaultInterval", 20, { label: "默认周期", kind: "select", hint: "下次启动时生效", enabled: fromDefault,
    options: intervalChoices, get: () => pref("defaultInterval"),
    set: v => setPrefs({ defaultInterval: v, defaultRange: IV_DEFAULT_RANGE[v] }), defaultValue: PREF_DEFAULTS.defaultInterval });
  C("defaultRange", 30, { label: "默认区间", kind: "select", enabled: fromDefault,
    options: () => rangesFor(pref("defaultInterval")), get: () => pref("defaultRange"), set: v => setPref("defaultRange", v),
    defaultValue: PREF_DEFAULTS.defaultRange });
  C("timezone", 40, { label: "时区", kind: "choice", hint: "时间轴、十字光标、图例与时钟使用的时区（状态栏同）",
    options: TZ_MODES, get: () => normTz(state.timezone), set: setTimezone, defaultValue: DEFAULT_TZ });
  C("rightOffset", 50, { label: "最后一根K线右侧的留白", kind: "number", min: LIMITS.rightOffset[0], max: LIMITS.rightOffset[1], unit: "bars",
    get: () => pref("rightOffset"), set: v => setPref("rightOffset", v), defaultValue: PREF_DEFAULTS.rightOffset });
  C("crosshair", 60, { label: "十字光标", kind: "choice", hint: () => hintOf(CROSSHAIRS, pref("crosshair")),
    options: CROSSHAIRS, get: () => pref("crosshair"), set: v => setPref("crosshair", v), defaultValue: PREF_DEFAULTS.crosshair });
  C("scaleTop", 70, { label: "最高价上方的留白", kind: "number", min: LIMITS.scaleTop[0], max: LIMITS.scaleTop[1], unit: "%",
    hint: "主图高度的比例", get: () => pref("scaleTop"), set: v => setPref("scaleTop", v), defaultValue: PREF_DEFAULTS.scaleTop });
  C("scaleBottom", 80, { label: "最低价下方的留白", kind: "number", min: LIMITS.scaleBottom[0], max: LIMITS.scaleBottom[1], unit: "%",
    hint: "主图高度的比例（成交量画在底部五分之一）", get: () => pref("scaleBottom"), set: v => setPref("scaleBottom", v),
    defaultValue: PREF_DEFAULTS.scaleBottom });

  /* Data */
  registerSettingsSection({ id: "data", label: "数据", order: 30 });
  const D = (id, order, spec) => registerSetting({ section: "data", id, order, ...spec });
  D("polling", 10, { label: "更新", kind: "choice", hint: () => hintOf(POLL_MODES, pref("polling")),
    options: POLL_MODES, get: () => pref("polling"), set: v => setPref("polling", v), defaultValue: PREF_DEFAULTS.polling });
  D("refresh", 20, { label: "立即刷新", kind: "action", action: "立即刷新",
    hint: "立即获取图表与自选数据（点击状态栏的行情标识效果相同）", run: refreshNow });
  // final audit A3: this PC's clock, said only while it is CLOCK_SAY_MS or more off the data source's (the server
  // measures it against Yahoo's: clock.js); the row is shown or hidden at each sync (an answer can tell it later)
  D("pcClock", 25, { label: "本机时钟", kind: "custom",
    hint: "ChartDesk 的时钟、交易时段、K线倒计时与提醒以数据源的时钟为准。若要修正，请校准电脑时间（Windows：设置 > 时间和语言 > 立即同步）",
    render: ctl => { const out = el("span", { class: "set-readout", id: "setPcClock", role: "status" }, ""); ctl.append(out); return out; },
    sync: out => { if(!out) return; const t = clockOffText(), row = out.parentNode?.parentNode;
      const say = t ? `${t[0].toUpperCase()}${t.slice(1)}（按数据源时钟）` : "";
      if(out.textContent !== say) out.textContent = say;
      if(row && row.hidden !== !t) row.hidden = !t; } });
  D("prepost", 30, { label: "盘前盘后", kind: "toggle",
    hint: "股票与 ETF 的分钟级图表显示盘前盘后K线（状态栏「盘前盘后」按钮）",
    get: () => !!activeChartModel().prepost, set: setExtended, defaultValue: false });
  // item 39 fix round 1: both rows read the active chart's model, the one their set (the toolbar's) changes
  D("totalReturn", 40, { label: "总回报", kind: "toggle",
    hint: "日、周、月线显示股息再投资后的价格（状态栏「总回报」按钮）",
    get: () => !!activeChartModel().totalReturn, set: setTotalReturn, defaultValue: false });
  // item 27: the local history cache (IndexedDB): its size, and a way to empty it
  D("cacheSize", 90, { label: "已缓存历史", kind: "custom",
    hint: `K 线缓存在此浏览器中：看过的图表可立即显示、只请求最新的 K 线，服务停止时也能继续显示（保留最近使用的 ${MAX_SYMBOLS} 个标的）`,
    render: ctl => { const out = el("span", { class: "set-readout", id: "setCacheSize", role: "status" }, "…"); ctl.append(out); return out; },
    sync: out => { paintCacheSize(out); } });
  D("cacheClear", 95, { label: "清除缓存历史", kind: "action", action: "清除",
    hint: "删除缓存的K线（屏幕上的内容保留，图表将重新从网络加载）", run: clearCachedHistory });

  /* Data & backup, Keys & connections, About */
  registerSettingsSection({ id: "backup", label: "数据与备份", order: 60,
    render: host => { const data = el("div"), health = el("div", { class: "set-health-box" }); host.append(data, health);
      renderDataSection(data, { heading: false }); renderHealthSection(health); },
    onShow: () => { refreshDataInfo(); loadHealth(); } });
  // btchao 在线版：/api/keys 不开放，隐藏「Keys & connections」分区
  registerSettingsSection({ id: "about", label: "关于", order: 80,
    render: host => renderAboutSection(host, { heading: false }), onShow: () => { paintAbout(); loadHealth(); } });
}

/* ---------------- item 27: the history cache rows ---------------- */
let cacheAsked = 0;
/** Ask the cache's size (at most once a second) and write it into `out` when it comes. */
function paintCacheSize(out){
  if(!out || Date.now() - cacheAsked < 1000) return;
  cacheAsked = Date.now();
  cacheSize().then(s => { const t = sizeText(s); if(out.textContent !== t) out.textContent = t; }, () => {});
}
/** Settings > Data > Clear cached history (and the palette's command): every cached bar deleted, said in a toast. */
export async function clearCachedHistory(){
  const ok = await clearCache();
  toast(ok ? "缓存历史已清除" : "此浏览器中没有缓存历史", 2600, { id: "cache" });
  cacheAsked = 0;
  paintCacheSize($("#setCacheSize"));
}

/* ---------------- Data & backup ---------------- */
export function renderDataSection(host, { heading = true } = {}){
  fill(host,
    heading ? el("h3", { id: "setDataH" }, "数据") : null,
    el("p", { class: "set-note", id: "setWhere" }, "自选、画线与设置保存在本机的数据目录中。"),
    el("p", { class: "set-status", id: "setSync", role: "status" }),
    row("导出备份", "将所有数据下载为单个 JSON 文件。",
        el("label", { class: "set-chk" }, el("input", { type: "checkbox", id: "setExportKeys" }), "包含密钥"),
        el("button", { class: "btn", id: "setExport", type: "button", onclick: doExport }, "导出")),
    row("导入备份", "用备份文件替换你的数据。现有数据会先保留一份备份。",
        el("button", { class: "btn", id: "setImport", type: "button", onclick: () => $("#setImportFile").click() }, "导入…"),
        el("input", { type: "file", id: "setImportFile", accept: ".json,application/json", hidden: true, onchange: onImportFile })),
    el("div", { id: "setImportBox" }),
    row("重置", "以默认自选和设置重新开始。密钥不受影响。",
        el("button", { class: "btn danger", id: "setReset", type: "button", onclick: askReset }, "重置…")),
    el("div", { id: "setResetBox" }),
  );
  paintStatus(syncStatus());
}
function row(title, text, ...actions){
  return el("div", { class: "set-row" }, el("div", { class: "txt" }, el("b", {}, title), el("span", {}, text)), ...actions);
}
function paintStatus(s){
  const p = $("#setSync"); if(!p) return;
  const t = s.state === "saved" ? "所有修改已保存。" + (s.savedAt ? ` 上次保存 ${fmtTime(s.savedAt)}.` : "")
          : s.state === "pending" || s.state === "saving" ? "保存中…"
          : s.state === "loading" ? "加载中…"
          : s.error || "未保存。";
  p.textContent = t;
  p.classList.toggle("set-err", ["offline", "local", "error"].includes(s.state));
}
async function refreshDataInfo(){
  paintStatus(syncStatus());
  try{
    const r = await storeApi("GET", "/api/userdata/info");
    if(r.status !== 200) return;
    const i = r.data;
    $("#setWhere")?.replaceChildren("已保存在本机 ", el("code", {}, i.file),
      i.backupCount ? ` · ${i.backupCount} 份备份，位于 ` : "", i.backupCount ? el("code", {}, i.backupDir) : "");
  }catch{ /* server not answering: the status line says so */ }
}

/* the server health readout (item 47): what GET /api/health says, on demand */
let health = null, healthAt = null, healthBusy = false;
function renderHealthSection(host){
  host.replaceChildren(
    el("div", { class: "set-row set-health-head" }, el("div", { class: "txt" }, el("b", {}, "服务状态"),
      el("span", { id: "setHealthAt" }, "尚未检查")),
      el("button", { class: "btn", id: "setHealthBtn", type: "button", onclick: () => loadHealth(true) }, "重新检查")),
    el("dl", { class: "set-health", id: "setHealth" }));
  paintHealth();
}
async function loadHealth(force = false){
  if(healthBusy || (!force && healthAt && Date.now() - healthAt < 2000)) return;
  healthBusy = true;
  const b = $("#setHealthBtn"); if(b) b.disabled = true;
  try{
    const r = await fetch("/api/health", { cache: "no-store" });
    health = r.ok ? await r.json() : null;
  }catch{ health = null; }
  finally{ healthBusy = false; healthAt = Date.now(); if(b) b.disabled = false; }
  paintHealth(); paintAbout();
}
function paintHealth(){
  const dl = $("#setHealth"); if(!dl) return;
  if(!healthAt){ dl.replaceChildren(); return; }
  dl.replaceChildren(...healthRows(health).flatMap(([k, v, warn]) => [el("dt", {}, k), el("dd", { class: warn ? "warn" : null }, v)]));
  const at = $("#setHealthAt"); if(at) at.textContent = `已检查 ${fmtTime(healthAt)}`;
}

async function doExport(){
  const withKeys = $("#setExportKeys").checked;
  const b = $("#setExport"); b.disabled = true;
  try{
    const r = await exportBackup(withKeys);
    toast(`已保存 ${r.name}` + (withKeys ? "（含密钥，请勿外传）" : ""), withKeys ? 6000 : 3500);
  }catch(e){ toast(e.message || String(e), 6000); }
  finally{ b.disabled = false; }
}

/** What a document holds (userdata.js summaryOf), a line each: the Import and Reset questions. */
const summaryLines = s => [
  `${plural(s.lists, "个自选列表")}，使用 ${plural(s.symbols, "个标的")}`,
  s.drawings ? `${plural(s.drawings, "条画线")} 在 ${plural(s.drawingSymbols, "个标的")}` : null,
  s.transactions ? plural(s.transactions, "笔组合交易") : null,
  s.alerts ? plural(s.alerts, "条提醒") : null,
  s.notes ? plural(s.notes, "条笔记") : null,
  s.theses ? plural(s.theses, "条投资逻辑") : null,      // item 34
  s.layouts ? plural(s.layouts, "个布局") : null,
].filter(Boolean);
async function onImportFile(e){
  const f = e.target.files && e.target.files[0];
  e.target.value = "";
  const box = $("#setImportBox");
  if(!f) return;
  const fail = msg => box.replaceChildren(el("div", { class: "set-confirm", role: "alert" },
    el("p", { class: "set-err" }, msg), el("div", { class: "acts" },
      el("button", { class: "btn", type: "button", onclick: () => box.replaceChildren() }, "正常"))));
  if(f.size > IMPORT_MAX_BYTES) return fail("该文件过大，不是有效的 ChartDesk 备份。");
  let obj;
  try{ obj = JSON.parse(await f.text()); }catch{ return fail(`${f.name} 不是有效的 JSON，不是 ChartDesk 备份。未做任何更改。`); }
  const res = checkBackup(obj);
  if(!res.ok) return fail(res.error + " 未做任何更改。");
  const s = res.summary;
  const lines = [s.updatedAt ? `已保存 ${fmtWhen(s.updatedAt)}` : null, ...summaryLines(s)].filter(Boolean);
  if(!s.drawings) lines.splice(s.updatedAt ? 2 : 1, 0, "没有画线");
  const keyIds = res.keys ? Object.keys(res.keys) : [];
  const keyNames = keyIds.map(id => keyProviders.find(p => p.id === id)?.name || id);
  const chk = keyIds.length ? el("input", { type: "checkbox", id: "setImportKeys" }) : null;
  box.replaceChildren(el("div", { class: "set-confirm", role: "alertdialog", "aria-labelledby": "setImpQ" },
    el("b", { id: "setImpQ" }, `用以下文件替换全部数据：${f.name}?`),
    el("ul", {}, lines.map(t => el("li", {}, t))),
    chk ? el("label", { class: "set-chk" }, chk, `同时恢复文件中的密钥（${keyNames.join(", ")})`) : null,
    el("p", {}, "当前数据会先备份到数据目录。"),
    el("div", { class: "acts" },
      el("button", { class: "btn primary", id: "setImportGo", type: "button", onclick: async ev => {
        ev.currentTarget.disabled = true;
        await runImport(res, chk && chk.checked ? keyIds : []);
      } }, "替换我的数据"),
      el("button", { class: "btn", type: "button", onclick: () => box.replaceChildren() }, "取消"))));
  $("#setImportGo").focus();
}
async function runImport(res, keyIds){
  const box = $("#setImportBox");
  try{
    const reply = await replaceAll(res.doc, "before-import");
    const failed = [];
    for(const id of keyIds){
      try{
        const r = await storeApi("PUT", "/api/keys/" + encodeURIComponent(id), { body: JSON.stringify(res.keys[id]) });
        if(r.status !== 200) failed.push(id);
      }catch{ failed.push(id); }
    }
    box.replaceChildren();
    toast("备份已导入。" + keptNote(reply)
      + (failed.length ? ` 以下密钥未恢复：${failed.join(", ")}.` : ""), 8000);
    refreshDataInfo();
    if(keyIds.length) loadKeys();
  }catch(e){
    box.replaceChildren(el("div", { class: "set-confirm", role: "alert" }, el("p", { class: "set-err" }, e.message || String(e)),
      el("div", { class: "acts" }, el("button", { class: "btn", type: "button", onclick: () => box.replaceChildren() }, "正常"))));
  }
}

/** " Your previous data was kept as backups/x." (+ the browser copy of unsaved changes, when one was made) */
function keptNote(reply){
  return (reply?.backup ? ` 原有数据已备份至 backups/${reply.backup}.` : "")
    + (reply?.unsaved ? ` 尚未保存到数据文件夹的更改已备份至 backups/${reply.unsaved}.` : "");
}
/** What Reset puts in place (item 52 fix round 1): the defaults of this edition: a guest's list is
    the generic seed list, as on a fresh guest start (`info`: the server's /api/health answer). */
export const resetDoc = (info = health || serverInfo()) => defaultDoc({ guest: isGuest(info) });
function askReset(){
  const box = $("#setResetBox"), unsent = draftCount();
  box.replaceChildren(el("div", { class: "set-confirm", role: "alertdialog", "aria-labelledby": "setResetQ" },
    el("b", { id: "setResetQ" }, "将自选、画线、指标、设置、组合、提醒与笔记全部恢复默认？"),
    // item 34 fix round 1: what there is to lose, as the Import question says what comes; the words typed and
    // not added yet (this browser's only: no backup has them) are dropped too
    el("p", {}, "将替换："),
    el("ul", {}, [...summaryLines(summaryOf(getDoc())), unsent ? `${plural(unsent, "条未完成的笔记")}（不在备份中）` : null]
      .filter(Boolean).map(t => el("li", {}, t))),
    el("p", {}, "密钥不受影响。当前数据会先备份到数据目录。"),
    el("div", { class: "acts" },
      el("button", { class: "btn danger primary", id: "setResetGo", type: "button", onclick: async ev => {
        ev.currentTarget.disabled = true;
        try{
          if(!health && !serverInfo()) await loadHealth(true);        // the edition not known yet: ask once
          const reply = await replaceAll(resetDoc(), "before-reset");
          dropDrafts();                                          // item 34
          box.replaceChildren();
          toast("恢复为默认值。" + keptNote(reply), 8000);
          refreshDataInfo();
        }catch(e){ box.replaceChildren(el("p", { class: "set-err", role: "alert" }, e.message || String(e))); }
      } }, "重置全部"),
      el("button", { class: "btn", type: "button", onclick: () => box.replaceChildren() }, "取消"))));
  $("#setResetGo").focus();
}

/* ---------------- About (item 53's desktop app; item 47's version, sources and credits) ---------------- */
export function renderAboutSection(host, { heading = true } = {}){
  fill(host,
    heading ? el("h3", { id: "setAboutH" }, "关于") : null,
    el("p", { class: "set-about-name", id: "setVersion" }, "ChartDesk"),
    el("p", { class: "set-note" }, "行情来自 Yahoo Finance（非官方免费接口，部分交易所延迟）；图表中加密交易对的逐笔成交来自 Coinbase 公开推送（设置 > 数据）。不构成投资建议。ChartDesk 与 Yahoo、Coinbase、TradingView 均无隶属关系。"),
    el("div", { class: "set-row" }, el("div", { class: "txt" }, el("b", {}, "btchao.com 在线版"),
      el("span", {}, "由 btchao.com 部署并适配，修改后的源码见 ", el("a", { href: "https://github.com/lovexw/btchao-mono/tree/main/sites/chart", target: "_blank", rel: "noopener noreferrer" }, "lovexw/btchao-mono · sites/chart"),
        "。自选、画线、组合、提醒与笔记只保存在当前浏览器（localStorage），不上传服务器；点击状态栏的 ₿ btchao 可回到主站并查看赞助信息。"))),
    el("div", { class: "set-row" }, el("div", { class: "txt" }, el("b", {}, "致谢"),
      el("span", {}, "图表绘制使用 ", el("a", { href: "https://www.tradingview.com/", target: "_blank", rel: "noopener noreferrer" }, "TradingView Lightweight Charts™"),
        " 5.3.0，© TradingView, Inc.，Apache License 2.0。服务端基于 Python 标准库。ChartDesk 由 0xh0ll0w（", el("a", { href: "https://github.com/0xh0ll0w/ChartDesk", target: "_blank", rel: "noopener noreferrer" }, "github.com/0xh0ll0w/ChartDesk"), "）开发，是采用 GNU Affero 通用公共许可证第 3 版（许可证见其文件夹中的 LICENSE.txt）的自由软件，不作任何担保。"))),
    el("div", { id: "setDesktopRow", hidden: true }));
  paintAbout();
}
function paintAbout(){
  const v = $("#setVersion"), host = $("#setDesktopRow");
  if(!v || !host) return;
  const i = health || serverInfo();
  v.textContent = "ChartDesk" + (i && i.version ? ` · 服务端 ${i.version}` : "") + (i && i.edition === "guest" ? " · btchao 在线版" : "");
  if(!desktopOffered().entry){              // a browser-installed window: the browser manages it
    host.replaceChildren(el("div", { class: "set-row" }, el("div", { class: "txt" }, el("b", {}, "桌面应用"),
      el("span", {}, "你正在独立窗口中运行 ChartDesk。"))));
    return;
  }
  const r = row("桌面应用", desktopCopy().about,     // MAC fix round 1: this platform's words (macOS: Applications)
    el("button", { class: "btn", id: "setDesktop", type: "button", onclick: openDesktopDialog }, "获取桌面版"));
  r.querySelector(".txt span").id = "setDesktopText";
  host.replaceChildren(r);
}
/* MAC fix round 1: the server's answer (the dialog's GET) can change the platform while the dialog,
   opened from this row, is up: only the words are rewritten, so the row's button (the dialog's
   opener, which gets focus back on close) stays the same element. */
function paintAboutWords(){
  const s = $("#setDesktopText");
  if(!s) return;
  const t = desktopCopy().about;
  if(s.textContent !== t) s.textContent = t;
}

/* ---------------- Keys & connections ---------------- */
export function renderKeysSection(host, { heading = true } = {}){
  fill(host,
    heading ? el("h3", { id: "setKeysH" }, "密钥与连接") : null,
    el("p", { class: "set-note" }, "ChartDesk 无需任何密钥即可使用。添加的密钥只保存在本机，且只发送给对应服务。"),
    el("div", { id: "setKeys", class: "key-list" }, el("p", { class: "set-note" }, "加载中…")));
}
/** Item 52: the same cards in another element (the first-run welcome's keys step). Every mounted
    list (.key-list) shows the same cards: a change in one repaints the others. */
export function mountKeyCards(host){
  host.classList.add("key-list");
  host.replaceChildren(el("p", { class: "set-note" }, "加载中…"));
  return loadKeys();
}
/** Item 52: GET /api/keys's providers as last read (alerts.js: is Telegram set?). */
export const knownKeyProviders = () => keyProviders.slice();
const keyFns = new Set();
/** Item 52: call fn(providers) whenever the cards are read or one changes. */
export function onKeysChange(fn){ keyFns.add(fn); return () => keyFns.delete(fn); }
function keysChanged(){ for(const fn of keyFns){ try{ fn(keyProviders.slice()); }catch(e){ console.error(e); } } }
async function loadKeys(){
  const hosts = [...document.querySelectorAll(".key-list")];
  try{
    const r = await storeApi("GET", "/api/keys");
    if(r.status !== 200) throw new Error(r.data?.detail || "HTTP " + r.status);
    keyProviders = r.data.providers || [];
    for(const host of hosts) if(host.isConnected) host.replaceChildren(...keyProviders.map(keyCard));
    keysChanged();
  }catch(e){
    for(const host of hosts) host.replaceChildren(el("p", { class: "set-note set-err" }, "密钥功能需要带数据目录的 ChartDesk 服务：" + (e.message || e)));
  }
}
/** Item 52: read the providers (no cards needed): alerts.js's Telegram row. */
export async function readKeyProviders(){
  try{
    const r = await storeApi("GET", "/api/keys");
    if(r.status === 200 && Array.isArray(r.data?.providers)){ keyProviders = r.data.providers; keysChanged(); }
  }catch{}
  return keyProviders.slice();
}
const STATUS = { unset: ["未设置", ""], ok: ["已连接", "ok"], error: ["错误", "err"], untested: ["未测试", "warn"] };
function keyCard(p){
  const [label, cls] = STATUS[p.status] || STATUS.unset;
  const card = el("div", { class: "key-card", "data-provider": p.id });
  const msg = p.test && p.test.message
    ? el("p", { class: p.test.ok ? "" : "set-err" }, `上次测试${p.test.at ? " " + fmtWhen(p.test.at) : ""}: ${p.test.message}`) : null;
  const vals = p.fields.filter(f => f.set).map(f => el("span", { class: "kv" }, `${f.label} ${f.masked}`));
  const help = /^https:\/\//.test(p.help || "") ? el("a", { href: p.help, target: "_blank", rel: "noopener noreferrer" }, "如何获取") : null;
  card.append(...[        // (append() would write a null as the text "null")
    el("div", { class: "kh" }, el("b", {}, p.name), el("span", { class: "chip " + cls }, label)),
    el("p", {}, p.unlocks),
    el("p", {}, p.helpText || "", " ", help),
    vals.length ? el("p", { class: "kvs" }, ...vals.flatMap((v, i) => i ? [" · ", v] : [v])) : null,
    msg,
    el("div", { class: "acts" },
      el("button", { class: "btn", type: "button", onclick: () => showKeyForm(card, p) }, p.configured ? "更改" : "设置"),
      el("button", { class: "btn", type: "button", disabled: !p.configured, "data-tip": p.testDoes, onclick: ev => testKey(p, ev.currentTarget) }, "测试"),
      el("button", { class: "btn danger", type: "button", disabled: !p.configured, onclick: () => askRemove(card, p) }, "移除")),
    el("div", { class: "key-extra" })].filter(Boolean));
  return card;
}
/* item 52: every mounted copy of the card (Settings and the welcome); -> the one that replaced `near` */
function replaceCard(p, near = null){
  const i = keyProviders.findIndex(x => x.id === p.id);
  if(i >= 0) keyProviders[i] = p;
  let mine = null;
  for(const old of document.querySelectorAll(`.key-card[data-provider="${CSS.escape(p.id)}"]`)){
    const fresh = keyCard(p);
    old.replaceWith(fresh);
    if(old === near || !mine) mine = fresh;          // near's own replacement wins; else the first
  }
  keysChanged();
  return mine || keyCard(p);
}
function showKeyForm(card, p){
  const extra = card.querySelector(".key-extra");
  const inputs = p.fields.map(f => el("input", { type: f.secret ? "password" : "text", name: f.id, autocomplete: "off",
    spellcheck: "false", placeholder: f.set ? `保留 ${f.masked}` : f.hint, "aria-label": f.label }));
  const err = el("p", { class: "set-err", role: "alert" });
  const form = el("form", { class: "key-form", onsubmit: async ev => {
    ev.preventDefault();
    const body = {};
    inputs.forEach((inp, i) => { const v = inp.value.trim(); if(v) body[p.fields[i].id] = v; });
    if(!Object.keys(body).length){ err.textContent = "请先输入数值。"; return; }
    const btn = form.querySelector("button[type=submit]"); btn.disabled = true;
    try{
      const r = await storeApi("PUT", "/api/keys/" + encodeURIComponent(p.id), { body: JSON.stringify(body) });
      inputs.forEach(inp => { inp.value = ""; });                 // never left in the page
      if(r.status !== 200){ err.textContent = r.data?.detail || r.data?.error || "HTTP " + r.status; btn.disabled = false; return; }
      const fresh = replaceCard(r.data, card);
      testKey(r.data, fresh.querySelectorAll(".acts .btn")[1]);   // check it straight away
    }catch(e2){ err.textContent = "ChartDesk 服务没有响应。"; btn.disabled = false; }
  } },
    ...p.fields.map((f, i) => el("label", {}, `${f.label}${f.set ? " (leave empty to keep it)" : ""}`, inputs[i], el("small", {}, f.hint))),
    err,
    el("div", { class: "acts" },
      el("button", { class: "btn primary", type: "submit" }, "保存"),
      el("button", { class: "btn", type: "button", onclick: () => extra.replaceChildren() }, "取消")));
  extra.replaceChildren(form);
  inputs[0].focus();
}
async function testKey(p, btn){
  if(btn){ btn.disabled = true; btn.textContent = "测试中…"; }
  try{
    const r = await storeApi("POST", "/api/keys/" + encodeURIComponent(p.id) + "/test", { timeout: 15000 });
    if(r.status === 200 && r.data?.provider){
      const m = String(r.data.message || "");
      replaceCard(r.data.provider);
      toast(m.startsWith(p.name.split(" ")[0]) ? m : `${p.name}: ${m}`, 5000);   // failures already name the service
      return;
    }
    toast(`${p.name}: ${r.data?.detail || "test failed (HTTP " + r.status + ")"}`, 5000);
  }catch{ toast(`${p.name}：ChartDesk 服务无响应`, 5000); }
  if(btn){ btn.disabled = false; btn.textContent = "测试"; }
}
function askRemove(card, p){
  const extra = card.querySelector(".key-extra");
  extra.replaceChildren(el("div", { class: "set-confirm" },
    el("b", {}, `移除 ${p.name} 从这个电脑上移除该密钥？`),
    el("div", { class: "acts" },
      el("button", { class: "btn danger primary", type: "button", onclick: async () => {
        try{
          const r = await storeApi("DELETE", "/api/keys/" + encodeURIComponent(p.id));
          if(r.status === 200){ replaceCard(r.data.provider); toast(`${p.name} 密钥已移除`); }
          else toast(`${p.name}: ${r.data?.detail || "HTTP " + r.status}`, 5000);
        }catch{ toast("ChartDesk 服务没有响应", 5000); }
      } }, "移除"),
      el("button", { class: "btn", type: "button", onclick: () => extra.replaceChildren() }, "取消"))));
}
