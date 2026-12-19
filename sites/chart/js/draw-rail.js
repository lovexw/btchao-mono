/* ---------------- item 37 part 2: the drawing tool rail ----------------
   The left rail (#tools in index.html) holds the tools in GROUPS, as TradingView's does: each group is one button
   that arms the group's tool used last (its icon, name, tooltip and key follow it), and a small fly-out button in its
   corner that lists the whole group (#chartMenu, js/chart-menu.js openListMenu: beside the rail, under the button in
   the phone's More view, where js/layout.js moves the rail's children). A right click / long press on a group's button,
   or ArrowRight / ArrowDown on it, opens its fly-out too. The corner is clicked or tapped as on TradingView (the owner's
   choice, 2026-11-30, after final audit A5b had made it pass the pointer to the button): 13 px (18 under a finger), below
   WCAG 2.5.8's size by that choice (index.html data-target-exception); the rest of the group's box is the button's
   (app.css `#tools .tool-group > .tool::after`, as the corner overhangs a mouse's 32 px button); the button's tooltip
   says "Right-click for …" (flyHint), after the tool's key.
   Choosing a tool there arms it (anchored VWAP: its anchoring,
   js/avwap-tool.js startAnchoring) and makes it the group's; arming one by its key or the palette does too. Each group's
   last tool is a convenience of this browser (localStorage cd.drawTools, userdata.js DEVICE_KEYS).
   The rail also has the MAGNET and STAY IN TOOL switches (the settings drawMagnet / drawStay of prefs.js, also in
   Settings > Chart), handed to the engine (js/drawings.js setDrawOptions). TOOLS is every tool's words, for the
   palette (js/commands.js) too. */
import { $ } from "./dom.js";
import { state, store } from "./state.js";
import { normPrefs, PREF_DEFAULTS } from "./prefs.js";
import { TOOL_ICONS } from "./draw-icons.js";
import { setTool, armedTool, onToolChange, setDrawOptions } from "./drawings.js";
import { openListMenu } from "./chart-menu.js";
import { setPref, closeMenus, isMenuOpen } from "./toolbar.js";
import { closeMore, isMoreOpen, showChartView } from "./layout.js";
import { startAnchoring } from "./avwap-tool.js";
import { activeColumn, activeChart } from "./chart-instance.js";
import { setTip } from "./tooltip.js";
import { paintKeyAttrs, shortcutRegistry } from "./shortcuts.js";
import { registerSetting } from "./settings.js";
import { comboText } from "./shortcuts-model.js";

/** Every tool of the rail: its name (aria-label, the palette), its tooltip, its short label (the More view) and the
    command that holds its key (js/commands.js), if it has one. */
export const TOOLS = Object.freeze({
  trend: { name: "趋势线", tip: "趋势线（在图表上点两下）", lbl: "趋势线", cmd: "tool.trend.key" },
  ray: { name: "射线", tip: "射线：从一个点穿过第二个点延伸至边缘（点两下）", lbl: "射线" },
  extended: { name: "延长线", tip: "延长线：经过两点向两端延长（点两下）", lbl: "延长线" },
  hray: { name: "水平射线", tip: "水平射线：从K线价格向右延伸（点一下）", lbl: "水平射线" },
  vline: { name: "垂直线", tip: "在某根K线上画垂直线（点一下）", lbl: "垂直线" },
  hline: { name: "水平价格线", tip: "水平价格线（在图表上点一下）", lbl: "价格线", cmd: "tool.hline.key" },
  fib: { name: "斐波那契回撤", tip: "斐波那契回撤：先点波段起点，再点终点", lbl: "斐波那契", cmd: "tool.fib.key" },
  channel: { name: "平行通道", tip: "平行通道：点两下定方向线，第三下定宽度", lbl: "通道" },
  rect: { name: "矩形", tip: "矩形：点两个对角位置", lbl: "矩形", cmd: "tool.rect.key" },
  arrow: { name: "箭头", tip: "箭头：点两下，起点到终点", lbl: "箭头" },
  text: { name: "文本", tip: "文字标注：点一下即可输入（回车完成）", lbl: "文本" },
  note: { name: "文字笔记", tip: "文字笔记（点击某根K线）", lbl: "文字笔记" },
  measure: { name: "测量", tip: "测量：两点之间的价差、涨跌幅、K线数与天数（或按 Shift 拖拽，无需选工具）", lbl: "测量" },
  prange: { name: "价格区间", tip: "价格区间：两个价格之间的价差与涨跌幅（点两下）", lbl: "价格区间" },
  drange: { name: "日期区间", tip: "日期区间：两根K线之间的K线数与天数（点两下）", lbl: "日期区间" },
  avwap: { name: "锚定 VWAP", tip: "锚定 VWAP：点击K线确定锚点（它是指标，设置在其图例行）", lbl: "锚定 VWAP" },
  long: { name: "多头仓位", tip: "多头仓位（先点入场位，再拖动止损与目标）", lbl: "多头仓位" },
  short: { name: "空头仓位", tip: "空头仓位（先点入场位，再拖动止损与目标）", lbl: "空头仓位" },
});
/** The rail's groups in its order (index.html has a .tool-group[data-group] for each; its first tool is the default). */
export const GROUPS = Object.freeze([
  { id: "lines", label: "线条", more: "更多线条工具", tools: ["trend", "ray", "extended", "hray", "vline"] },
  { id: "fib", label: "斐波那契与通道", more: "斐波那契与通道工具", tools: ["fib", "channel"] },
  { id: "shapes", label: "Shapes", more: "形状工具", tools: ["rect", "arrow"] },
  { id: "text", label: "文本", more: "文字工具", tools: ["text", "note"] },
  { id: "measure", label: "测量", more: "测量工具与锚定 VWAP", tools: ["measure", "prange", "drange", "avwap"] },
  { id: "pos", label: "仓位", more: "仓位工具", tools: ["long", "short"] },
]);
export const groupOf = tool => GROUPS.find(g => g.tools.includes(tool)) || null;
/** The palette's list of tools: [{id, name, keys}] (js/commands.js). */
export const allTools = () => [["cross", { name: "十字光标" }], ...Object.entries(TOOLS)].map(([id, t]) => ({ id, name: t.name, keys: t.cmd ? shortcutRegistry.get(t.cmd)?.keys || [] : [] }));

const KEY = "drawTools";                                   // localStorage cd.drawTools: {group: tool}
let current = {};
const toolOf = g => g.tools.includes(current[g.id]) ? current[g.id] : g.tools[0];
const pref = k => normPrefs(state.prefs)[k];

/** Arm `id` (its group's fly-out, the palette): back to the chart first (the phone's More view, the tablet's panel). */
export function chooseTool(id){
  const g = groupOf(id);
  if(g && current[g.id] !== id){ current[g.id] = id; store.set(KEY, current); paintGroup(g); }
  // from the More panel: back to the chart, which takes the focus (its fly-out's button is hidden with the panel)
  const fromMore = isMoreOpen() || !!document.activeElement?.closest?.("#moreSheet");
  if(isMoreOpen()) closeMore({ focus: false });
  showChartView();
  if(fromMore) activeColumn()?.focus?.({ preventScroll: true });
  if(id === "avwap"){ startAnchoring(activeChart()); return; }
  setTool(id);
}
/** Final audit A5b: the button's tooltip says how its fly-out opens from the button itself, the larger target beside the
    corner: "Right-click for more line tools" (fix round 1: tooltip.js shows it after the tool's key, setTip's `after`, so
    "(Alt+T)" stays the tool's). */
export const flyHint = g => "右键打开 " + (g.id === "fib" ? g.more : g.more[0].toLowerCase() + g.more.slice(1));
/** A group's button shows its current tool (and the fly-out button its group's words). */
function paintGroup(g){
  const box = document.querySelector(`.tool-group[data-group="${g.id}"]`); if(!box) return;
  const b = box.querySelector(".tool[data-tool]"), id = toolOf(g), t = TOOLS[id];
  if(!b || !t) return;
  if(b.dataset.tool !== id){
    b.dataset.tool = id;
    b.setAttribute("aria-label", t.name);
    b.innerHTML = TOOL_ICONS[id];                          // (constant markup)
    const lbl = document.createElement("span"); lbl.className = "tool-lbl"; lbl.textContent = t.lbl || t.name;
    b.append(lbl);
    if(t.cmd) b.dataset.cmd = t.cmd; else delete b.dataset.cmd;
    b.removeAttribute("aria-keyshortcuts");
    paintKeyAttrs(box);                                    // fix round 1: the new tool's key (Alt+R), whichever path chose it
  }
  setTip(b, t.tip, flyHint(g));                            // fix round 1: the hint after the tool's key (tooltip.js tipOf)
  const on = armedTool() === id;
  b.classList.toggle("on", on); b.setAttribute("aria-pressed", on ? "true" : "false");
}
const paintGroups = () => { for(const g of GROUPS) paintGroup(g); paintKeyAttrs(document); };
/** The fly-out of group `g`, opened from `btn` (beside the rail; under the button in the More panel). */
function openFly(g, btn){
  if(isMenuOpen() && btn.getAttribute("aria-expanded") === "true"){ closeMenus(); return; }
  const armed = armedTool();
  const list = g.tools.map(id => {
    const t = TOOLS[id], keys = t.cmd ? shortcutRegistry.get(t.cmd)?.keys || [] : [];
    return { label: t.name, hint: keys.length ? comboText(keys[0]) : "", icon: TOOL_ICONS[id], checked: armed === id, run: () => chooseTool(id) };
  });
  openListMenu(list, btn, { side: btn.closest("#moreSheet") ? "below" : "right" });
  btn.setAttribute("aria-expanded", "true");
}
/** The magnet's and stay-in-tool's switches say what they are; the engine gets them. */
function paintSwitches(){
  const magnet = pref("drawMagnet"), stay = pref("drawStay");
  setDrawOptions({ magnet, stay });
  for(const [sel, on] of [["#drawMagnet", magnet], ["#drawStay", stay]]){
    const b = $(sel); if(!b) continue;
    b.classList.toggle("on", on); b.setAttribute("aria-pressed", on ? "true" : "false");
  }
}
/** toolbar.js applyPrefs: the settings changed (here, in Settings, in another tab). */
export function drawPrefsChanged(keys){
  if(started && keys && (keys.includes("drawMagnet") || keys.includes("drawStay"))) paintSwitches();
}

let started = false;
/** Wire the rail (main.js boot, after the tools' own listeners: a group's button arms its tool by main.js's; here its
    fly-out, its right click and keys, anchored VWAP, the switches). */
export function initDrawRail(){
  if(started) return;
  started = true;
  const saved = store.get(KEY, {});
  current = saved && typeof saved === "object" ? Object.fromEntries(Object.entries(saved).filter(([g, t]) => GROUPS.some(x => x.id === g && x.tools.includes(t)))) : {};
  for(const g of GROUPS){
    const box = document.querySelector(`.tool-group[data-group="${g.id}"]`); if(!box) continue;
    const b = box.querySelector(".tool[data-tool]"), fly = box.querySelector(".tool-fly");
    // (anchored VWAP is armed by its own module: main.js's listener has armed the bare click tool, this one anchors)
    b?.addEventListener("click", () => { if(b.dataset.tool === "avwap") chooseTool("avwap"); });
    b?.addEventListener("contextmenu", e => { e.preventDefault(); openFly(g, fly || b); });
    b?.addEventListener("keydown", e => { if(e.key === "ArrowRight" || e.key === "ArrowDown"){ e.preventDefault(); openFly(g, fly || b); } });
    if(fly){
      fly.addEventListener("click", () => openFly(g, fly));
      fly.addEventListener("keydown", e => { if(e.key === "ArrowRight" || e.key === "ArrowDown"){ e.preventDefault(); if(fly.getAttribute("aria-expanded") !== "true") openFly(g, fly); } });
    }
  }
  // a tool armed by its key or the palette becomes its group's
  onToolChange(t => {
    const g = groupOf(t);
    if(g && toolOf(g) !== t){ current[g.id] = t; store.set(KEY, current); paintGroup(g); }
  });
  $("#drawMagnet")?.addEventListener("click", () => setPref("drawMagnet", !pref("drawMagnet")));
  $("#drawStay")?.addEventListener("click", () => setPref("drawStay", !pref("drawStay")));
  registerSetting({ section: "chart", id: "drawMagnet", order: 130, label: "画线磁吸", kind: "toggle",
    hint: "画线节点吸附到指针所在K线的开、高、低、收（按住 Ctrl 则反向）",
    get: () => pref("drawMagnet"), set: v => setPref("drawMagnet", v), defaultValue: PREF_DEFAULTS.drawMagnet });
  registerSetting({ section: "chart", id: "drawStay", order: 131, label: "连续画线", kind: "toggle",
    hint: "画线工具画完后仍保持选中，可连续画多个（Esc 退出）",
    get: () => pref("drawStay"), set: v => setPref("drawStay", v), defaultValue: PREF_DEFAULTS.drawStay });
  paintGroups();
  paintSwitches();
}
/** What the rail shows (tests, the checker): {groups: {id: tool}, magnet, stay}. */
export const railInfo = () => ({ groups: Object.fromEntries(GROUPS.map(g => [g.id, toolOf(g)])), magnet: !!pref("drawMagnet"), stay: !!pref("drawStay") });
export function resetDrawRailForTests(){ started = false; current = {}; }
