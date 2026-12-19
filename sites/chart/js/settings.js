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
const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;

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
          onclick: () => restoreSection(sec.id) }, "Restore defaults") : null;
    const panel = el("section", { class: "set-panel", role: "tabpanel", id: panelId, "aria-labelledby": tabId, "data-sec": sec.id, hidden: true },
      el("div", { class: "set-head" }, el("h3", { id: "setH-" + sec.id }, sec.label), restore));
    if(sec.intro) panel.append(el("p", { class: "set-note set-intro" }, sec.intro));
    const syncs = [];
    for(const row of registry.rowsOf(sec.id)){ const r = buildRow(row); panel.append(r.el); syncs.push(r.sync); }
    if(typeof sec.render === "function"){
      const box = el("div", { class: "set-custom" });
      panel.append(box);
      try{ sec.render(box); }catch(e){ console.error(e); box.append(el("p", { class: "set-err" }, "This section could not be shown.")); }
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
  toast(changed.length ? `${sec.label}: defaults restored` : `${sec.label}: already at the defaults`);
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
  registerSettingsSection({ id: "appearance", label: "Appearance", order: 10 });
  const A = (id, order, spec) => registerSetting({ section: "appearance", id, order, ...spec });
  A("theme", 10, { label: "Theme", kind: "choice", hint: () => hintOf(THEMES, normTheme(state.theme)),
    options: THEMES.map(t => ({ ...t, swatch: "theme" })), get: () => normTheme(state.theme), set: setTheme,
    defaultValue: () => systemTheme() });       // a first run's rule: the system's light or dark
  A("scheme", 20, { label: "Up / down colours", kind: "choice", hint: () => hintOf(SCHEMES, normScheme(state.scheme)),
    options: SCHEMES.map(s => ({ ...s, swatch: "scheme" })), get: () => normScheme(state.scheme), set: setScheme, defaultValue: DEFAULT_SCHEME });
  A("density", 30, { label: "Watchlist rows", kind: "choice", hint: () => hintOf(DENSITIES, normDensity(state.density)),
    options: DENSITIES, get: () => normDensity(state.density), set: setDensity, defaultValue: "comfortable" });
  A("changeStyle", 40, { label: "Watchlist change", kind: "choice", options: CHANGE_STYLES,
    get: () => normChangeStyle(state.changeStyle), set: setChangeStyle, defaultValue: "text" });
  A("watermark", 50, { label: "Watermark", kind: "choice", hint: "The symbol drawn faintly behind the bars (and in the chart image)",
    options: WATERMARKS, get: () => pref("watermark"), set: v => setPref("watermark", v), defaultValue: PREF_DEFAULTS.watermark });
  A("grid", 60, { label: "Grid lines", kind: "choice", options: GRIDS, get: () => pref("grid"), set: v => setPref("grid", v),
    defaultValue: PREF_DEFAULTS.grid });
  A("candleWicks", 70, { label: "Candle wicks", kind: "toggle", hint: "The high-low line of each candle",
    get: () => pref("candleWicks"), set: v => setPref("candleWicks", v), defaultValue: PREF_DEFAULTS.candleWicks });
  A("candleBorders", 80, { label: "Candle borders", kind: "toggle",
    hint: () => normScheme(state.scheme) === "mono" ? "Always drawn with Monochrome: its up candles are hollow" : "An outline in the candle's colour",
    get: () => pref("candleBorders"), set: v => setPref("candleBorders", v), defaultValue: PREF_DEFAULTS.candleBorders });
  A("thousands", 90, { label: "Thousands separators", kind: "toggle",
    hint: () => pref("thousands") ? "Prices read 65,178.32 (the price axis never groups digits)" : "Prices read 65178.32",
    get: () => pref("thousands"), set: v => setPref("thousands", v), defaultValue: PREF_DEFAULTS.thousands });

  /* Chart */
  registerSettingsSection({ id: "chart", label: "Chart", order: 20 });
  const C = (id, order, spec) => registerSetting({ section: "chart", id, order, ...spec });
  const fromDefault = () => pref("openWith") === "default";
  C("openWith", 10, { label: "When ChartDesk starts, open", kind: "choice", hint: () => hintOf(OPEN_WITH, pref("openWith")),
    options: OPEN_WITH, get: () => pref("openWith"), set: v => setPref("openWith", v), defaultValue: PREF_DEFAULTS.openWith });
  // a new interval comes with its own default range, as the interval buttons do (state.js IV_DEFAULT_RANGE)
  C("defaultInterval", 20, { label: "Default interval", kind: "select", hint: "Used from the next start", enabled: fromDefault,
    options: intervalChoices, get: () => pref("defaultInterval"),
    set: v => setPrefs({ defaultInterval: v, defaultRange: IV_DEFAULT_RANGE[v] }), defaultValue: PREF_DEFAULTS.defaultInterval });
  C("defaultRange", 30, { label: "Default range", kind: "select", enabled: fromDefault,
    options: () => rangesFor(pref("defaultInterval")), get: () => pref("defaultRange"), set: v => setPref("defaultRange", v),
    defaultValue: PREF_DEFAULTS.defaultRange });
  C("timezone", 40, { label: "Time zone", kind: "choice", hint: "Of the time axis, crosshair, legend and clock (also in the status bar)",
    options: TZ_MODES, get: () => normTz(state.timezone), set: setTimezone, defaultValue: DEFAULT_TZ });
  C("rightOffset", 50, { label: "Space right of the last bar", kind: "number", min: LIMITS.rightOffset[0], max: LIMITS.rightOffset[1], unit: "bars",
    get: () => pref("rightOffset"), set: v => setPref("rightOffset", v), defaultValue: PREF_DEFAULTS.rightOffset });
  C("crosshair", 60, { label: "Crosshair", kind: "choice", hint: () => hintOf(CROSSHAIRS, pref("crosshair")),
    options: CROSSHAIRS, get: () => pref("crosshair"), set: v => setPref("crosshair", v), defaultValue: PREF_DEFAULTS.crosshair });
  C("scaleTop", 70, { label: "Space above the highest price", kind: "number", min: LIMITS.scaleTop[0], max: LIMITS.scaleTop[1], unit: "%",
    hint: "Of the main pane's height", get: () => pref("scaleTop"), set: v => setPref("scaleTop", v), defaultValue: PREF_DEFAULTS.scaleTop });
  C("scaleBottom", 80, { label: "Space below the lowest price", kind: "number", min: LIMITS.scaleBottom[0], max: LIMITS.scaleBottom[1], unit: "%",
    hint: "Of the main pane's height (volume is drawn in its bottom fifth)", get: () => pref("scaleBottom"), set: v => setPref("scaleBottom", v),
    defaultValue: PREF_DEFAULTS.scaleBottom });

  /* Data */
  registerSettingsSection({ id: "data", label: "Data", order: 30 });
  const D = (id, order, spec) => registerSetting({ section: "data", id, order, ...spec });
  D("polling", 10, { label: "Updates", kind: "choice", hint: () => hintOf(POLL_MODES, pref("polling")),
    options: POLL_MODES, get: () => pref("polling"), set: v => setPref("polling", v), defaultValue: PREF_DEFAULTS.polling });
  D("refresh", 20, { label: "Refresh now", kind: "action", action: "Refresh now",
    hint: "Fetch the chart and the watchlist now (the feed pill in the status bar does the same)", run: refreshNow });
  // final audit A3: this PC's clock, said only while it is CLOCK_SAY_MS or more off the data source's (the server
  // measures it against Yahoo's: clock.js); the row is shown or hidden at each sync (an answer can tell it later)
  D("pcClock", 25, { label: "This computer's clock", kind: "custom",
    hint: "ChartDesk times the clock, the sessions, the bar countdown and the alerts by the data source's clock instead. Set the computer's time to fix it (Windows: Settings, Time & language, Sync now)",
    render: ctl => { const out = el("span", { class: "set-readout", id: "setPcClock", role: "status" }, ""); ctl.append(out); return out; },
    sync: out => { if(!out) return; const t = clockOffText(), row = out.parentNode?.parentNode;
      const say = t ? `${t[0].toUpperCase()}${t.slice(1)} (by the data source's clock)` : "";
      if(out.textContent !== say) out.textContent = say;
      if(row && row.hidden !== !t) row.hidden = !t; } });
  D("prepost", 30, { label: "Extended hours", kind: "toggle",
    hint: "Pre-market and after-hours bars on intraday charts of stocks and ETFs (the EXT button)",
    get: () => !!activeChartModel().prepost, set: setExtended, defaultValue: false });
  // item 39 fix round 1: both rows read the active chart's model, the one their set (the toolbar's) changes
  D("totalReturn", 40, { label: "Total return", kind: "toggle",
    hint: "Prices with dividends reinvested on D, W and M charts (the TR button)",
    get: () => !!activeChartModel().totalReturn, set: setTotalReturn, defaultValue: false });
  // item 27: the local history cache (IndexedDB): its size, and a way to empty it
  D("cacheSize", 90, { label: "Cached history", kind: "custom",
    hint: `Bars kept in this browser, so a chart seen before paints at once, asks only its newest bars, and still shows while the server is stopped (the ${MAX_SYMBOLS} symbols used last)`,
    render: ctl => { const out = el("span", { class: "set-readout", id: "setCacheSize", role: "status" }, "…"); ctl.append(out); return out; },
    sync: out => { paintCacheSize(out); } });
  D("cacheClear", 95, { label: "Clear cached history", kind: "action", action: "Clear",
    hint: "Delete the cached bars (what is on screen stays; charts load from the network again)", run: clearCachedHistory });

  /* Data & backup, Keys & connections, About */
  registerSettingsSection({ id: "backup", label: "Data & backup", order: 60,
    render: host => { const data = el("div"), health = el("div", { class: "set-health-box" }); host.append(data, health);
      renderDataSection(data, { heading: false }); renderHealthSection(health); },
    onShow: () => { refreshDataInfo(); loadHealth(); } });
  // btchao 在线版：/api/keys 不开放，隐藏「Keys & connections」分区
  registerSettingsSection({ id: "about", label: "About", order: 80,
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
  toast(ok ? "Cached history cleared" : "There is no cached history in this browser", 2600, { id: "cache" });
  cacheAsked = 0;
  paintCacheSize($("#setCacheSize"));
}

/* ---------------- Data & backup ---------------- */
export function renderDataSection(host, { heading = true } = {}){
  fill(host,
    heading ? el("h3", { id: "setDataH" }, "Data") : null,
    el("p", { class: "set-note", id: "setWhere" }, "Your watchlist, drawings and settings are saved in a data folder on this computer."),
    el("p", { class: "set-status", id: "setSync", role: "status" }),
    row("Export backup", "Download everything as one JSON file.",
        el("label", { class: "set-chk" }, el("input", { type: "checkbox", id: "setExportKeys" }), "Include keys"),
        el("button", { class: "btn", id: "setExport", type: "button", onclick: doExport }, "Export")),
    row("Import backup", "Replace your data with a backup file. What is there now is kept as a backup first.",
        el("button", { class: "btn", id: "setImport", type: "button", onclick: () => $("#setImportFile").click() }, "Import…"),
        el("input", { type: "file", id: "setImportFile", accept: ".json,application/json", hidden: true, onchange: onImportFile })),
    el("div", { id: "setImportBox" }),
    row("Reset", "Start again with the default watchlist and settings. Keys are not touched.",
        el("button", { class: "btn danger", id: "setReset", type: "button", onclick: askReset }, "Reset…")),
    el("div", { id: "setResetBox" }),
  );
  paintStatus(syncStatus());
}
function row(title, text, ...actions){
  return el("div", { class: "set-row" }, el("div", { class: "txt" }, el("b", {}, title), el("span", {}, text)), ...actions);
}
function paintStatus(s){
  const p = $("#setSync"); if(!p) return;
  const t = s.state === "saved" ? "All changes are saved." + (s.savedAt ? ` Last saved ${fmtTime(s.savedAt)}.` : "")
          : s.state === "pending" || s.state === "saving" ? "Saving…"
          : s.state === "loading" ? "Loading…"
          : s.error || "Not saved.";
  p.textContent = t;
  p.classList.toggle("set-err", ["offline", "local", "error"].includes(s.state));
}
async function refreshDataInfo(){
  paintStatus(syncStatus());
  try{
    const r = await storeApi("GET", "/api/userdata/info");
    if(r.status !== 200) return;
    const i = r.data;
    $("#setWhere")?.replaceChildren("Saved on this computer in ", el("code", {}, i.file),
      i.backupCount ? ` · ${plural(i.backupCount, "backup")} in ` : "", i.backupCount ? el("code", {}, i.backupDir) : "");
  }catch{ /* server not answering: the status line says so */ }
}

/* the server health readout (item 47): what GET /api/health says, on demand */
let health = null, healthAt = null, healthBusy = false;
function renderHealthSection(host){
  host.replaceChildren(
    el("div", { class: "set-row set-health-head" }, el("div", { class: "txt" }, el("b", {}, "Server health"),
      el("span", { id: "setHealthAt" }, "Not checked yet")),
      el("button", { class: "btn", id: "setHealthBtn", type: "button", onclick: () => loadHealth(true) }, "Check again")),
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
  const at = $("#setHealthAt"); if(at) at.textContent = `Checked ${fmtTime(healthAt)}`;
}

async function doExport(){
  const withKeys = $("#setExportKeys").checked;
  const b = $("#setExport"); b.disabled = true;
  try{
    const r = await exportBackup(withKeys);
    toast(`Saved ${r.name}` + (withKeys ? " (it contains your keys: keep it private)" : ""), withKeys ? 6000 : 3500);
  }catch(e){ toast(e.message || String(e), 6000); }
  finally{ b.disabled = false; }
}

/** What a document holds (userdata.js summaryOf), a line each: the Import and Reset questions. */
const summaryLines = s => [
  `${plural(s.lists, "watchlist")} with ${plural(s.symbols, "symbol")}`,
  s.drawings ? `${plural(s.drawings, "drawing")} on ${plural(s.drawingSymbols, "symbol")}` : null,
  s.transactions ? plural(s.transactions, "portfolio transaction") : null,
  s.alerts ? plural(s.alerts, "alert") : null,
  s.notes ? plural(s.notes, "note") : null,
  s.theses ? plural(s.theses, "thesis", "theses") : null,      // item 34
  s.layouts ? plural(s.layouts, "layout") : null,
].filter(Boolean);
async function onImportFile(e){
  const f = e.target.files && e.target.files[0];
  e.target.value = "";
  const box = $("#setImportBox");
  if(!f) return;
  const fail = msg => box.replaceChildren(el("div", { class: "set-confirm", role: "alert" },
    el("p", { class: "set-err" }, msg), el("div", { class: "acts" },
      el("button", { class: "btn", type: "button", onclick: () => box.replaceChildren() }, "OK"))));
  if(f.size > IMPORT_MAX_BYTES) return fail("This file is too large to be a ChartDesk backup.");
  let obj;
  try{ obj = JSON.parse(await f.text()); }catch{ return fail(`${f.name} is not valid JSON, so it is not a ChartDesk backup. Nothing was changed.`); }
  const res = checkBackup(obj);
  if(!res.ok) return fail(res.error + " Nothing was changed.");
  const s = res.summary;
  const lines = [s.updatedAt ? `Saved ${fmtWhen(s.updatedAt)}` : null, ...summaryLines(s)].filter(Boolean);
  if(!s.drawings) lines.splice(s.updatedAt ? 2 : 1, 0, "No drawings");
  const keyIds = res.keys ? Object.keys(res.keys) : [];
  const keyNames = keyIds.map(id => keyProviders.find(p => p.id === id)?.name || id);
  const chk = keyIds.length ? el("input", { type: "checkbox", id: "setImportKeys" }) : null;
  box.replaceChildren(el("div", { class: "set-confirm", role: "alertdialog", "aria-labelledby": "setImpQ" },
    el("b", { id: "setImpQ" }, `Replace all your data with ${f.name}?`),
    el("ul", {}, lines.map(t => el("li", {}, t))),
    chk ? el("label", { class: "set-chk" }, chk, `Also restore the keys in this file (${keyNames.join(", ")})`) : null,
    el("p", {}, "Your current data is kept in the data folder as a backup first."),
    el("div", { class: "acts" },
      el("button", { class: "btn primary", id: "setImportGo", type: "button", onclick: async ev => {
        ev.currentTarget.disabled = true;
        await runImport(res, chk && chk.checked ? keyIds : []);
      } }, "Replace my data"),
      el("button", { class: "btn", type: "button", onclick: () => box.replaceChildren() }, "Cancel"))));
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
    toast("Backup imported." + keptNote(reply)
      + (failed.length ? ` These keys were not restored: ${failed.join(", ")}.` : ""), 8000);
    refreshDataInfo();
    if(keyIds.length) loadKeys();
  }catch(e){
    box.replaceChildren(el("div", { class: "set-confirm", role: "alert" }, el("p", { class: "set-err" }, e.message || String(e)),
      el("div", { class: "acts" }, el("button", { class: "btn", type: "button", onclick: () => box.replaceChildren() }, "OK"))));
  }
}

/** " Your previous data was kept as backups/x." (+ the browser copy of unsaved changes, when one was made) */
function keptNote(reply){
  return (reply?.backup ? ` Your previous data was kept as backups/${reply.backup}.` : "")
    + (reply?.unsaved ? ` Changes not yet saved to the data folder were kept as backups/${reply.unsaved}.` : "");
}
/** What Reset puts in place (item 52 fix round 1): the defaults of this edition: a guest's list is
    the generic seed list, as on a fresh guest start (`info`: the server's /api/health answer). */
export const resetDoc = (info = health || serverInfo()) => defaultDoc({ guest: isGuest(info) });
function askReset(){
  const box = $("#setResetBox"), unsent = draftCount();
  box.replaceChildren(el("div", { class: "set-confirm", role: "alertdialog", "aria-labelledby": "setResetQ" },
    el("b", { id: "setResetQ" }, "Reset watchlists, drawings, indicators, settings, the portfolio, alerts and notes to the defaults?"),
    // item 34 fix round 1: what there is to lose, as the Import question says what comes; the words typed and
    // not added yet (this browser's only: no backup has them) are dropped too
    el("p", {}, "This replaces:"),
    el("ul", {}, [...summaryLines(summaryOf(getDoc())), unsent ? `${plural(unsent, "unfinished note")} (not in the backup)` : null]
      .filter(Boolean).map(t => el("li", {}, t))),
    el("p", {}, "Keys are not touched. Your current data is kept in the data folder as a backup first."),
    el("div", { class: "acts" },
      el("button", { class: "btn danger primary", id: "setResetGo", type: "button", onclick: async ev => {
        ev.currentTarget.disabled = true;
        try{
          if(!health && !serverInfo()) await loadHealth(true);        // the edition not known yet: ask once
          const reply = await replaceAll(resetDoc(), "before-reset");
          dropDrafts();                                          // item 34
          box.replaceChildren();
          toast("Reset to the defaults." + keptNote(reply), 8000);
          refreshDataInfo();
        }catch(e){ box.replaceChildren(el("p", { class: "set-err", role: "alert" }, e.message || String(e))); }
      } }, "Reset everything"),
      el("button", { class: "btn", type: "button", onclick: () => box.replaceChildren() }, "Cancel"))));
  $("#setResetGo").focus();
}

/* ---------------- About (item 53's desktop app; item 47's version, sources and credits) ---------------- */
export function renderAboutSection(host, { heading = true } = {}){
  fill(host,
    heading ? el("h3", { id: "setAboutH" }, "About") : null,
    el("p", { class: "set-about-name", id: "setVersion" }, "ChartDesk"),
    el("p", { class: "set-note" }, "Market data from Yahoo Finance (unofficial, free feed; some exchanges are delayed); the trades of a crypto pair on the chart from Coinbase's public feed (Settings, Data). Not financial advice. ChartDesk is not affiliated with Yahoo, Coinbase or TradingView."),
    el("div", { class: "set-row" }, el("div", { class: "txt" }, el("b", {}, "btchao.com 在线版"),
      el("span", {}, "由 btchao.com 部署并适配，修改后的源码见 ", el("a", { href: "https://github.com/lovexw/btchao-mono/tree/main/sites/chart", target: "_blank", rel: "noopener noreferrer" }, "lovexw/btchao-mono · sites/chart"),
        "。自选、画线、组合、提醒与笔记只保存在当前浏览器（localStorage），不上传服务器；点击状态栏的 ₿ btchao 可回到主站并查看赞助信息。"))),
    el("div", { class: "set-row" }, el("div", { class: "txt" }, el("b", {}, "Credits"),
      el("span", {}, "Charts drawn with ", el("a", { href: "https://www.tradingview.com/", target: "_blank", rel: "noopener noreferrer" }, "TradingView Lightweight Charts™"),
        " 5.3.0, © TradingView, Inc., Apache License 2.0. The server is Python's standard library. ChartDesk is by 0xh0ll0w (", el("a", { href: "https://github.com/0xh0ll0w/ChartDesk", target: "_blank", rel: "noopener noreferrer" }, "github.com/0xh0ll0w/ChartDesk"), ") and free software under the GNU Affero General Public License, version 3 (LICENSE.txt in its folder), with no warranty."))),
    el("div", { id: "setDesktopRow", hidden: true }));
  paintAbout();
}
function paintAbout(){
  const v = $("#setVersion"), host = $("#setDesktopRow");
  if(!v || !host) return;
  const i = health || serverInfo();
  v.textContent = "ChartDesk" + (i && i.version ? ` · server ${i.version}` : "") + (i && i.edition === "guest" ? " · btchao 在线版" : "");
  if(!desktopOffered().entry){              // a browser-installed window: the browser manages it
    host.replaceChildren(el("div", { class: "set-row" }, el("div", { class: "txt" }, el("b", {}, "Desktop app"),
      el("span", {}, "You are using ChartDesk in its own window."))));
    return;
  }
  const r = row("Desktop app", desktopCopy().about,     // MAC fix round 1: this platform's words (macOS: Applications)
    el("button", { class: "btn", id: "setDesktop", type: "button", onclick: openDesktopDialog }, "Get the desktop app"));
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
    heading ? el("h3", { id: "setKeysH" }, "Keys & connections") : null,
    el("p", { class: "set-note" }, "ChartDesk works without any keys. Keys you add stay in a file on this computer and are only sent to the service they belong to."),
    el("div", { id: "setKeys", class: "key-list" }, el("p", { class: "set-note" }, "Loading…")));
}
/** Item 52: the same cards in another element (the first-run welcome's keys step). Every mounted
    list (.key-list) shows the same cards: a change in one repaints the others. */
export function mountKeyCards(host){
  host.classList.add("key-list");
  host.replaceChildren(el("p", { class: "set-note" }, "Loading…"));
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
    for(const host of hosts) host.replaceChildren(el("p", { class: "set-note set-err" }, "Keys need the ChartDesk server with a data folder: " + (e.message || e)));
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
const STATUS = { unset: ["Not set", ""], ok: ["Connected", "ok"], error: ["Error", "err"], untested: ["Not tested", "warn"] };
function keyCard(p){
  const [label, cls] = STATUS[p.status] || STATUS.unset;
  const card = el("div", { class: "key-card", "data-provider": p.id });
  const msg = p.test && p.test.message
    ? el("p", { class: p.test.ok ? "" : "set-err" }, `Last test${p.test.at ? " " + fmtWhen(p.test.at) : ""}: ${p.test.message}`) : null;
  const vals = p.fields.filter(f => f.set).map(f => el("span", { class: "kv" }, `${f.label} ${f.masked}`));
  const help = /^https:\/\//.test(p.help || "") ? el("a", { href: p.help, target: "_blank", rel: "noopener noreferrer" }, "How to get one") : null;
  card.append(...[        // (append() would write a null as the text "null")
    el("div", { class: "kh" }, el("b", {}, p.name), el("span", { class: "chip " + cls }, label)),
    el("p", {}, p.unlocks),
    el("p", {}, p.helpText || "", " ", help),
    vals.length ? el("p", { class: "kvs" }, ...vals.flatMap((v, i) => i ? [" · ", v] : [v])) : null,
    msg,
    el("div", { class: "acts" },
      el("button", { class: "btn", type: "button", onclick: () => showKeyForm(card, p) }, p.configured ? "Change" : "Set"),
      el("button", { class: "btn", type: "button", disabled: !p.configured, "data-tip": p.testDoes, onclick: ev => testKey(p, ev.currentTarget) }, "Test"),
      el("button", { class: "btn danger", type: "button", disabled: !p.configured, onclick: () => askRemove(card, p) }, "Remove")),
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
    spellcheck: "false", placeholder: f.set ? `Keep ${f.masked}` : f.hint, "aria-label": f.label }));
  const err = el("p", { class: "set-err", role: "alert" });
  const form = el("form", { class: "key-form", onsubmit: async ev => {
    ev.preventDefault();
    const body = {};
    inputs.forEach((inp, i) => { const v = inp.value.trim(); if(v) body[p.fields[i].id] = v; });
    if(!Object.keys(body).length){ err.textContent = "Type a value first."; return; }
    const btn = form.querySelector("button[type=submit]"); btn.disabled = true;
    try{
      const r = await storeApi("PUT", "/api/keys/" + encodeURIComponent(p.id), { body: JSON.stringify(body) });
      inputs.forEach(inp => { inp.value = ""; });                 // never left in the page
      if(r.status !== 200){ err.textContent = r.data?.detail || r.data?.error || "HTTP " + r.status; btn.disabled = false; return; }
      const fresh = replaceCard(r.data, card);
      testKey(r.data, fresh.querySelectorAll(".acts .btn")[1]);   // check it straight away
    }catch(e2){ err.textContent = "The ChartDesk server is not answering."; btn.disabled = false; }
  } },
    ...p.fields.map((f, i) => el("label", {}, `${f.label}${f.set ? " (leave empty to keep it)" : ""}`, inputs[i], el("small", {}, f.hint))),
    err,
    el("div", { class: "acts" },
      el("button", { class: "btn primary", type: "submit" }, "Save"),
      el("button", { class: "btn", type: "button", onclick: () => extra.replaceChildren() }, "Cancel")));
  extra.replaceChildren(form);
  inputs[0].focus();
}
async function testKey(p, btn){
  if(btn){ btn.disabled = true; btn.textContent = "Testing…"; }
  try{
    const r = await storeApi("POST", "/api/keys/" + encodeURIComponent(p.id) + "/test", { timeout: 15000 });
    if(r.status === 200 && r.data?.provider){
      const m = String(r.data.message || "");
      replaceCard(r.data.provider);
      toast(m.startsWith(p.name.split(" ")[0]) ? m : `${p.name}: ${m}`, 5000);   // failures already name the service
      return;
    }
    toast(`${p.name}: ${r.data?.detail || "test failed (HTTP " + r.status + ")"}`, 5000);
  }catch{ toast(`${p.name}: the ChartDesk server is not answering`, 5000); }
  if(btn){ btn.disabled = false; btn.textContent = "Test"; }
}
function askRemove(card, p){
  const extra = card.querySelector(".key-extra");
  extra.replaceChildren(el("div", { class: "set-confirm" },
    el("b", {}, `Remove the ${p.name} key from this computer?`),
    el("div", { class: "acts" },
      el("button", { class: "btn danger primary", type: "button", onclick: async () => {
        try{
          const r = await storeApi("DELETE", "/api/keys/" + encodeURIComponent(p.id));
          if(r.status === 200){ replaceCard(r.data.provider); toast(`${p.name} key removed`); }
          else toast(`${p.name}: ${r.data?.detail || "HTTP " + r.status}`, 5000);
        }catch{ toast("The ChartDesk server is not answering", 5000); }
      } }, "Remove"),
      el("button", { class: "btn", type: "button", onclick: () => extra.replaceChildren() }, "Cancel"))));
}
