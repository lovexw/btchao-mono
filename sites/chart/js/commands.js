/* ---------------- item 40: the app's commands ----------------
   Every shortcut, and what the palette lists besides (js/shortcuts.js; the spec: js/shortcuts-model.js). An
   item that adds a feature registers its commands here or in its own module. Item 39 part 2: the layouts (Alt+L,
   Alt+. / Alt+, and the palette's "layouts" source: js/cells.js). Item 18: G (go to a date), Home (the start of the data).
   The entries without run() are what a component takes itself while it has the focus, and the gestures: they
   are in the help overlay and take part in the collision check of their own scope. */
import { $, toast, focusNewestToast } from "./dom.js";
import { state, INTERVALS, RANGES, viewOnScreen } from "./state.js";
import { registerCommand, registerPaletteSource, runCommand, shortcutRegistry, paintKeyAttrs } from "./shortcuts.js";
import { openPalette } from "./palette.js";
import { openHelp } from "./help-overlay.js";
import { openSearch, setTypedPick } from "./search.js";
import { IND_DEFS } from "./chart.js";
import { activeColumn, activeChart } from "./chart-instance.js";   // item 39: the keys and the palette act on the active chart
import { TYPES } from "./chart-types.js";
import { LINE_SETS } from "./price-lines.js";
import { THEMES, SCHEMES, normTheme, normScheme } from "./theme.js";
import { TZ_MODES, normTz } from "./timezone.js";
import { normPrefs, PREF_DEFAULTS } from "./prefs.js";
import { chooseInterval, chooseRange, isRange, chooseType, toggleIndicator, nextTheme, setTheme, setScheme, setTimezone, setPref, RANGE_WORDS,
         addIndicator, removeIndicatorById, applyIndicatorTemplate } from "./toolbar.js";
import { instancesOf, instName, kindIds, kindOf, allTemplates, TOGGLE_IDS } from "./indicator-model.js";   // item 36
import { openIndicatorSettings } from "./ind-settings.js";
import { scaleModeNow, setScaleMode, setScaleInvert, setScaleLock, SCALE_MODES } from "./scale.js";
import { saveChartImage, copyChartImage } from "./screenshot.js";
import { exportCsv, copyTsv } from "./export.js";                       // item 27
import { openExplorer } from "./explorer.js";
import { stepWatchSymbol, watchReadOnly } from "./watchlist.js";
import { selectList } from "./watchlists.js";
import { toggleWatchTable, isWatchTableOpen } from "./watch-table.js";
import { activeOf } from "./watchlists-model.js";
import { toggleSidebar, isSidebarOpenNow, sidebarMode, sidebarReturn, selectTab, selectedTab, allSidebarTabs, onSidebarTabsChange } from "./sidebar.js";
import { openMore, showChartView } from "./layout.js";
import { setTool, undoDrawing, redoDrawing, clearDrawings, deleteDrawing, duplicateDrawing, selectedDrawing, armedTool } from "./drawings.js";
import { chooseTool, allTools } from "./draw-rail.js";   // item 37 part 2
import { openAlertDialog } from "./alerts.js";
import { openNoteDialog } from "./notes.js";
import { openRiskDialog } from "./risk.js";
import { openTxDialog } from "./portfolio.js";
import { clearCompares } from "./compare.js";
import { registerSetting, openSettings, settingsRegistry, clearCachedHistory } from "./settings.js";
import { openDesktopDialog, desktopOffered } from "./desktop.js";
import { refreshNow } from "./feed.js";
import { openGoto, goToStart } from "./history.js";    // item 18
import { getDoc } from "./sync.js";
import { announceSoon } from "./announce.js";
import { stepCell, saveLayoutImage, layoutPaletteItems, cellsShown } from "./cells.js";   // item 39 part 2

const pref = k => normPrefs(state.prefs)[k];
const say = t => announceSoon("command", t, 150);
/** Press a control of the bars (a compact bar's: its More panel first, so its menu opens beside it). */
function press(sel){
  const b = $(sel); if(!b) return;
  if(b.offsetParent === null && b.closest?.("#moreSheet")) openMore();
  b.focus?.({ preventScroll: true });
  b.click?.();
}
/* Where the focus is after a shortcut of the sidebar (fix round 1): where it was while that can still be seen, so the
   arrows, Home and End go on moving the chart; never on the rail, whose arrows change the tab (and open the sidebar
   again), unless it was there. The overlay (a narrower window) covers the chart: it takes the focus into its
   panel, so Escape closes it. */
const within = (sel, x) => { const p = $(sel); return !!p && !!x && p.contains(x); };
const onScreen = x => !!x && x.isConnected !== false && x.offsetParent !== null;
/** Focus into the shown tab's panel: the watchlist's row, what scrolls in it (the arrows scroll it then), or the panel itself. */
function focusPanel(){
  const tab = $("#sideTab-" + selectedTab()), panel = tab && $("#" + tab.getAttribute("aria-controls")); if(!panel) return;
  const scrolls = x => x.scrollHeight - x.clientHeight > 1 && typeof getComputedStyle === "function" && /auto|scroll/.test(getComputedStyle(x).overflowY);
  const to = panel.querySelector(".wrow[tabindex=\"0\"]") || [...panel.querySelectorAll("div,section")].find(scrolls) || panel;
  if(!to.hasAttribute("tabindex")){
    to.setAttribute("tabindex", "-1");                       // only while it has it: a click beside its controls takes no focus
    to.addEventListener("blur", () => to.removeAttribute("tabindex"), { once: true });
  }
  to.focus({ preventScroll: true });
}
/** The overlay just opened, or shows another tab: the focus into it, unless it is in it already. */
function overlayFocus(){
  const a = document.activeElement;
  if(sidebarMode() !== "overlay" || !isSidebarOpenNow() || (within("#side", a) && onScreen(a))) return false;
  focusPanel();
  return true;
}
/** The sidebar's panel shown or hidden. Hidden with the focus in the sidebar (a row, the rail): back to where it was when
    the overlay opened, else to the chart (sidebar.js sidebarReturn: never the rail). */
function toggleSide(){
  const inside = within("#side", document.activeElement);
  toggleSidebar();
  if(!isSidebarOpenNow()){ if(inside) sidebarReturn()?.focus?.(); }
  else overlayFocus();
}
/** A tab shown by its key (or the palette). On the rail the focus goes along; what was focused in the tab shown before
    is gone with it: to the chart. `label`: what is said ("": nothing, it has been). */
function showTab({ id, label }){
  const a = document.activeElement, rail = within("#sideTablist", a);
  selectTab(id, { focus: rail });
  if(rail || overlayFocus()) return;
  if(within("#sidePanel", a) && !onScreen(a) && sidebarMode() === "docked") activeColumn()?.focus?.();
  if(label) say(`${label}.`);
}
function toggleLog(){
  const log = scaleModeNow() === "log";
  setScaleMode(log ? "auto" : "log");
  say(log ? "常规价格轴。" : "对数价格轴。");
}
const IV_NAMES = { "1m": "1分钟K线", "5m": "5分钟K线", "15m": "15分钟K线", "30m": "30分钟K线", "60m": "1小时K线",
                   "1d": "日线", "1wk": "周线", "1mo": "月线" };
/** The codes typed for an interval, the one shown first. */
const IV_CODES = { "1m": ["1", "1m"], "5m": ["5", "5m"], "15m": ["15", "15m"], "30m": ["30", "30m"], "60m": ["60", "60m", "1h"],
                   "1d": ["D", "1D"], "1wk": ["W", "1W", "1wk"], "1mo": ["M", "1M", "1mo"] };

/** The keys that move the chart: not from the drawer over it, and up, down, Home and End not from the sidebar's panel
    (the watchlist, a tab's list), which they belong to. */
/* Item 39: the chart the keys and the palette act on (the active one), and its model. */
const chart = () => activeChart();
const cm = () => chart()?.model ?? state;
const onActive = fn => { const c = chart(); return c ? fn(c) : false; };
function onChart(e){
  const t = e && e.target;
  if(!t || typeof t.closest !== "function") return true;
  return !t.closest("#drawer") && !(/^(ArrowUp|ArrowDown|Home|End)$/.test(e.key) && t.closest("#sidePanel"));
}

function registerKeys(){
  const C = registerCommand;
  /* Everywhere */
  C({ id: "palette.open", label: "命令面板：所有操作、指标、自选与标的", group: "全局", keys: ["Ctrl+K"], palette: false, run: () => openPalette() });
  C({ id: "help.open", label: "键盘快捷键与手势", group: "全局", keys: ["?"], keywords: "help keys hotkeys", run: openHelp });
  C({ id: "toast.focus", label: "跳到最新通知的按钮（撤销、重试）", group: "全局", keys: ["Alt+N"], palette: false, run: () => { focusNewestToast(); } });
  C({ id: "esc", label: "关闭已打开的内容；放下画线工具；结束拖动；取消选中画线", group: "全局", keys: ["Escape"] });
  /* Symbol */
  C({ id: "search.type", label: "标的搜索（或点击标的按钮）", group: "标的", gesture: "输入任意字母" });
  C({ id: "watch.prev", label: "自选中的上一个标的", group: "标的", keys: [","], repeat: true, run: c => step(-1, c) });
  C({ id: "watch.next", label: "自选中的下一个标的", group: "标的", keys: ["."], repeat: true, run: c => step(1, c) });
  /* Interval */
  INTERVALS.forEach(([label, iv]) => C({ id: "interval." + iv, label: IV_NAMES[iv] || `${label} 根K线`, group: "周期", keywords: `interval ${label}`,
    typed: IV_CODES[iv] || [], checked: () => cm().interval === iv, run: () => { showChartView(); chooseInterval(iv); } }));
  /* Chart */
  const pan = (id, label, keys, n, opts) => C({ id, label, group: "图表", keys, repeat: true, when: onChart, run: () => { onActive(c => c.view.panBars(n, opts)); } });
  pan("chart.back", "向后平移一根K线", ["ArrowLeft"], -1);
  pan("chart.forward", "向前平移一根K线", ["ArrowRight"], 1);
  pan("chart.pageBack", "向后平移一页", ["Ctrl+ArrowLeft"], -1, { page: true });
  pan("chart.pageForward", "向前平移一页", ["Ctrl+ArrowRight"], 1, { page: true });
  C({ id: "chart.zoomIn", label: "放大", group: "图表", keys: ["ArrowUp"], repeat: true, when: onChart, run: () => { onActive(c => c.view.zoomBars(1)); } });
  C({ id: "chart.zoomOut", label: "缩小", group: "图表", keys: ["ArrowDown"], repeat: true, when: onChart, run: () => { onActive(c => c.view.zoomBars(-1)); } });
  // item 18: Home goes to the start of available data (older bars asked first), not only of the bars loaded
  C({ id: "chart.first", label: "跳到数据起点（先加载更早的K线）", group: "图表", keys: ["Home"], keywords: "oldest start first bar history", when: onChart, run: () => { onActive(c => goToStart(c)); } });
  C({ id: "chart.last", label: "跳到最新K线", group: "图表", keys: ["End"], keywords: "latest newest now", when: onChart, run: () => { onActive(c => c.view.jumpTo("last")); } });
  C({ id: "chart.goto", label: "跳转到日期", group: "图表", keys: ["G"], keywords: "date jump history centre", when: onChart, run: () => { showChartView(); openGoto(); } });   // item 18
  C({ id: "indicators.menu", label: "指标", group: "图表", keys: ["Alt+I"], keywords: "menu studies", run: () => press("#indBtn") });
  C({ id: "alert.new", label: "按最新价设置提醒", group: "图表", keys: ["Alt+A"], keywords: "new add alarm notification", run: () => openAlertDialog() });
  C({ id: "risk.open", label: "仓位计算器", group: "图表", keys: ["Alt+P"], keywords: "risk stop target shares", run: () => openRiskDialog() });
  C({ id: "image.save", label: "保存图表图片", group: "图表", keys: ["Alt+S"], keywords: "screenshot png picture download", run: () => { saveChartImage(); } });
  C({ id: "scale.log", label: "对数坐标", group: "图表", keys: ["L"], keywords: "logarithmic price scale", checked: () => scaleModeNow() === "log", run: toggleLog });
  // item 39 part 2: the layout menu (1 to 4 charts, sync, saved layouts) and the active chart of the layout
  C({ id: "layout.menu", label: "图表布局：1 到 4 张图表、联动、已保存的布局", group: "图表", keys: ["Alt+L"], keywords: "layout grid multi split charts timeframes",
      run: () => press("#layoutBtn") });
  C({ id: "cell.next", label: "布局中的下一张图表（工具栏与快捷键随之切换）", group: "图表", keys: ["Alt+."], keywords: "layout cell active chart",
      when: () => cellsShown() > 1, run: () => { stepCell(1); } });
  C({ id: "cell.prev", label: "布局中的上一张图表", group: "图表", keys: ["Alt+,"], keywords: "layout cell active chart",
      when: () => cellsShown() > 1, run: () => { stepCell(-1); } });
  /* View */
  C({ id: "sidebar.toggle", label: "显示或隐藏侧边栏", group: "视图", keys: ["Alt+W"], keywords: "panel watchlist", run: toggleSide });
  C({ id: "theme.next", label: "下一个主题", group: "视图", keys: ["T"], keywords: "dark light midnight gold colours", run: () => { say(`主题：${nextTheme().label}。`); } });
  C({ id: "fullscreen", label: "全屏", group: "视图", keys: ["F"], run: () => { $("#fsBtn")?.click?.(); } });
  /* what components take while they have the focus, and gestures */
  const I = (id, group, label, spec) => C({ id, group, label, ...spec });
  const W = (id, label, keys) => I(id, "自选", label, { scope: "watchlist", keys });
  W("wl.open", "逐个打开标的，沿列表上下移动", ["ArrowUp", "ArrowDown"]);
  W("wl.ends", "首个和最后一个标的", ["Home", "End"]);
  W("wl.next", "下一个标的，循环", [" "]);
  W("wl.prev", "上一个标的，循环", ["Shift+ "]);
  W("wl.enter", "打开该行的标的（在添加行上：添加一个）", ["Enter"]);
  W("wl.move", "上下移动标的，可跨分组（排序状态下不可用）", ["Alt+ArrowUp", "Alt+ArrowDown"]);
  W("wl.menu", "标的的菜单", ["Shift+F10", "ContextMenu"]);
  W("wl.remove", "移除标的（可撤销）", ["Delete", "Backspace"]);
  I("notes.save", "笔记", "保存正在填写的条目；保存笔记对话框", { scope: "notes", keys: ["Ctrl+Enter"] });
  const M = (id, label, keys) => I(id, "菜单与对话框", label, { scope: "menus", keys });
  M("menu.move", "在菜单或列表中移动", ["ArrowUp", "ArrowDown"]);
  M("menu.ends", "第一项和最后一项", ["Home", "End"]);
  I("menu.letter", "菜单与对话框", "下一个以该字母开头的条目", { scope: "menus", gesture: "一个字母" });
  M("menu.choose", "选择", ["Enter", " "]);
  M("menu.close", "关闭，焦点回到按钮", ["Escape"]);
  const G = (id, gesture, label) => I(id, "鼠标与触屏", label, { gesture });
  G("g.wheel", "滚轮", "缩放时间轴");
  G("g.pan", "拖动图表", "平移（横向滚动也可以）");
  G("g.price", "拖动价格轴", "拉伸它；双击重新适配");
  G("g.time", "拖动时间轴", "缩放；双击恢复当前区间的窗口");
  G("g.goto", "点击时间轴", "跳转到日期");                                   // item 18
  G("g.back", "滚动或拖动到最左端", "会自动加载更早的K线，直到数据起点");
  G("g.menu", "右键点击图表", "右键菜单：提醒、水平线、笔记、该价位仓位计算、复制价格、重置视图");
  G("g.scale", "右键点击价格轴", "右键菜单：对数、百分比、反转、锁定、价格线、倒计时");
  G("g.alert", "Alt+click the chart", "立即在该价位添加提醒");
  G("g.alertdrag", "拖动提醒线", "移动它（点击可编辑；Esc 结束拖动）");
  G("g.pos", "点击仓位的线", "仓位计算器；拖动止损、目标或入场线可调整（Esc 放下）");
  G("g.pick", "在计算器中点选图表位置", "点击图表填入价位（Esc 返回计算器）");
  G("g.split", "拖动两个副图之间的分隔条", "拖动调整；双击恢复默认高度");
  G("g.side", "拖动侧边栏边缘", "拖动调整；双击恢复默认");
  G("g.row", "拖动行的拖柄", "调整自选顺序");
  G("g.hold", "长按（触屏）", "十字光标与数值");
  /* item 37: the drawings (js/drawings.js; the toolbar, the list and the menu: js/draw-ui.js). Ctrl+Z and Ctrl+Y never
     reach a text box (onShortcutKey leaves typing alone: the box undoes its own text); Delete / Backspace and Ctrl+D only
     with a drawing selected (a watchlist row takes its Delete itself first; Ctrl+D is the browser's bookmark otherwise).
     Alt+F is the browser's menu: part 2's Fibonacci tool takes Alt+B. Item 37 part 2: Alt+R the rectangle; the magnet and
     stay-in-tool switches in the palette; Shift+drag (the measure) and Ctrl (the magnet the other way) as gestures. */
  const sel = () => selectedDrawing();
  C({ id: "draw.undo", label: "撤销上一次画线操作", group: "画线", keys: ["Ctrl+Z"], keywords: "undo drawing back", run: () => { onActive(undoDrawing); } });
  C({ id: "draw.redo", label: "重做被撤销的画线操作", group: "画线", keys: ["Ctrl+Y", "Ctrl+Shift+Z"], keywords: "redo drawing", run: () => { onActive(redoDrawing); } });
  C({ id: "draw.delete", label: "删除选中的画线", group: "画线", keys: ["Delete", "Backspace"], palette: false, when: () => !!sel(),
      run: () => { const s = sel(); if(s) deleteDrawing(s.chart, s.id); } });
  C({ id: "draw.duplicate", label: "复制选中的画线", group: "画线", keys: ["Ctrl+D"], palette: false, when: () => !!sel(),
      run: () => { const s = sel(); if(s) duplicateDrawing(s.chart, s.id); } });
  C({ id: "tool.trend.key", label: "趋势线工具", group: "画线", keys: ["Alt+T"], palette: false, run: () => { showChartView(); setTool("trend"); } });
  C({ id: "tool.hline.key", label: "水平线工具", group: "画线", keys: ["Alt+H"], palette: false, run: () => { showChartView(); setTool("hline"); } });
  C({ id: "tool.rect.key", label: "矩形工具", group: "画线", keys: ["Alt+R"], palette: false, run: () => { showChartView(); setTool("rect"); } });
  C({ id: "tool.fib.key", label: "斐波那契回撤工具", group: "画线", keys: ["Alt+B"], palette: false, run: () => { showChartView(); setTool("fib"); } });
  G("g.measure", "在图表上 Shift+拖拽", "测量：价差、涨跌幅、K线数与天数（无需选工具；再点一下或按 Esc 清除）");
  G("g.magnet", "画线时按住 Ctrl", "磁吸反向：吸附到K线的开、高、低、收（若已开启则不吸附）");
  G("g.dtext", "双击文字标注", "编辑文字");
  G("g.dnote", "拖动笔记气泡", "把笔记固定到另一根K线");
  G("g.dsel", "点击画线", "选中它：显示控制点与工具条（颜色、线宽、样式、适用周期、锁定、删除）");
  G("g.ddrag", "拖动画线或控制点", "移动它或该控制点（触屏需先选中）；Esc 结束拖动");
  G("g.dmenu", "右键点击画线", "右键菜单：编辑、复制、锁定、隐藏、适用周期、提醒、删除");
}
function step(dir, { event = null } = {}){
  // (a held key says it once, and a newer press takes the older message's place)
  if(stepWatchSymbol(dir, { t0: event?.timeStamp, repeat: !!event?.repeat }) == null && !event?.repeat)
    toast(state.watch.length ? "没有其他标的可切换" : "自选为空", 2600, { id: "watch-step" });
}

/* Alt+1 ... Alt+9, Alt+0: the sidebar's tabs in rail order. A tab keeps its digit while it is off the rail
   (Financials for an index): the key then says so. */
let tabSig = "";
function syncTabs(){
  const tabs = allSidebarTabs(), sig = tabs.map(t => t.id).join();
  if(sig !== tabSig){
    tabSig = sig;
    tabs.forEach((t, i) => registerCommand({ id: "tab." + t.id, label: t.label, group: "侧边栏标签", keywords: "tab panel", keys: i < 10 ? [`Alt+${(i + 1) % 10}`] : [],
      why: () => allSidebarTabs().find(x => x.id === t.id)?.hidden ? `${t.label} 没有 ${viewOnScreen(state).symbol} 的内容` : "",
      run: () => showTab(t) }));
  }
  paintKeyAttrs();
}

/* what the palette lists without a key of its own */
function registerPalette(){
  const C = (id, group, label, run, more = {}) => registerCommand({ id, group, label, run, order: 200, ...more });
  C("chart.focus", "图表", "聚焦图表", () => { showChartView(); activeColumn()?.focus?.(); }, { keywords: "keyboard" });
  C("search.open", "标的", "更换标的", () => openSearch("set"), { keywords: "open ticker" });
  C("search.local", "标的", "搜索自选与已保存的标的", () => openSearch("set","@"), { keywords:"local cache offline ticker find recently viewed" });
  C("watch.add", "标的", "添加标的到自选", () => openSearch("add"), { when: () => !watchReadOnly() });
  C("compare.add", "图表", "与标的对比", () => openSearch("compare"), { keywords: "overlay ratio" });
  C("compare.clear", "图表", "移除所有对比标的", () => clearCompares(), { when: () => cm().compares.length > 0 });
  C("image.copy", "图表", "复制图表图片", () => { copyChartImage(); }, { keywords: "screenshot clipboard png" });
  // item 39 part 2: every chart of the layout in one image (with one chart: the image of the chart)
  C("image.layout", "图表", "保存整个布局的图片", () => { saveLayoutImage(); }, { keywords: "screenshot png picture layout grid charts",
    when: () => cellsShown() > 1 });
  // item 27: the bars and the indicators shown as a table (no keys of their own)
  C("data.explore", "数据", "打开数据浏览器", () => openExplorer(), { keywords: "inspect prices history date range indicators table ohlc csv tsv json" });
  C("data.history", "数据", "浏览已保存的历史", () => openExplorer("cache"), { keywords: "cache offline saved prices local FRED series" });
  C("data.file", "数据", "打开本地 CSV 或 TSV", () => openExplorer("file"), { keywords:"plot table data explorer history file import" });
  C("export.csvView", "数据", "导出 CSV：可见K线", () => exportCsv("view"), { keywords: "download spreadsheet excel csv data table ohlc" });
  C("export.csvAll", "数据", "导出 CSV：全部已加载K线", () => exportCsv("all"), { keywords: "download spreadsheet excel csv data table ohlc history" });
  C("export.tsvView", "数据", "复制为 TSV：可见K线", () => { copyTsv("view"); }, { keywords: "clipboard spreadsheet paste excel sheets data table" });
  C("export.tsvAll", "数据", "复制为 TSV：全部已加载K线", () => { copyTsv("all"); }, { keywords: "clipboard spreadsheet paste excel sheets data table" });
  C("cache.clear", "数据", "清除缓存历史", () => { clearCachedHistory(); }, { keywords: "indexeddb offline storage bars disk" });
  C("scale.fit", "价格轴", "让价格轴适配可见K线", () => { onActive(c => c.view.fitPrice()); }, { keywords: "auto reset" });
  C("scale.invert", "价格轴", "反转价格轴", () => setScaleInvert(!cm().scaleInvert), { checked: () => !!cm().scaleInvert });
  C("scale.lock", "价格轴", "锁定价距比例", () => setScaleLock(!cm().scaleLock), { checked: () => !!cm().scaleLock });
  C("scale.menu", "价格轴", "价格轴选项", () => press("#scaleBtn"));
  C("tr", "图表", "总回报（股息再投资）", () => $("#trBtn")?.click?.(), { checked: () => !!cm().totalReturn });
  C("ext", "图表", "盘前盘后", () => $("#extBtn")?.click?.(), { checked: () => !!cm().prepost, keywords: "pre-market after hours ext" });
  C("note.new", "笔记", "在该标的上添加笔记", () => openNoteDialog(), { keywords: "journal thesis write" });
  C("note.journal", "笔记", "搜索笔记", () => { setPref("notesScope", "journal"); selectTab("notes"); requestAnimationFrame(() => $("#ntQ")?.focus?.()); }, { keywords: "notes find" });
  C("tx.new", "组合", "添加交易", () => openTxDialog(), { keywords: "buy sell portfolio" });
  C("privacy", "组合", "在图表上隐藏个人数据", () => setPref("privacy", !pref("privacy")), { checked: () => pref("privacy"), keywords: "eye privacy" });
  C("wl.table", "视图", "自选筛选 · 表格与热力图", toggleWatchTable, { checked: isWatchTableOpen });
  C("strip", "视图", "行情条", () => setPref("stripOn", !pref("stripOn")), { checked: () => pref("stripOn") });
  C("refresh", "数据", "立即刷新", refreshNow, { keywords: "update fetch reload" });
  C("desktop", "视图", "获取桌面版", openDesktopDialog, { when: () => desktopOffered().entry, keywords: "install shortcut" });
  // item 37: the object list (the Drawings tab of js/draw-ui.js) and Clear; undo / redo have keys (registerKeys)
  C("draw.list", "画线", "该标的的画线（对象列表）", () => selectTab("drawings", { open: true }), { keywords: "object list tree drawings hide lock" });
  C("draw.clear", "画线", "清除该标的的全部画线", () => { onActive(clearDrawings); });
  // item 37 part 2: the rail's two switches (the settings drawMagnet / drawStay)
  C("draw.magnet", "画线", "画线吸附：吸附到K线的开盘、最高、最低或收盘价", () => setPref("drawMagnet", !pref("drawMagnet")), { checked: () => pref("drawMagnet"), keywords: "snap ohlc magnet" });
  C("draw.stay", "画线", "连续画线（可连续画多个）", () => setPref("drawStay", !pref("drawStay")), { checked: () => pref("drawStay"), keywords: "keep tool repeat" });

  // item 36: the indicators: add any kind (its defaults), the chart's instances (their settings, their removal), the
  // fixed toggles (checked), the templates
  registerPaletteSource("indicators", () => {
    const list = instancesOf(cm());
    return [
      // (the dialog itself is the command "Indicators", Alt+I: the top bar's button)
      // its label starts with the short name ("RSI (add: Relative strength index)"), so typing RSI names it (palette-model.js calls)
      ...kindIds().map(kindOf).map(k => ({ id: "ind.add." + k.id, label: k.name === k.short ? `${k.short}（添加）` : `${k.short}（添加：${k.name.replace(/[()]/g, "")}）`, group: "指标",
        keywords: `indicator add ${k.keywords}`, run: () => { const n = addIndicator(k.id); if(n) say(`已添加 ${instName(n)}。`); } })),
      ...list.map(x => ({ id: "ind.set." + x.id, label: `${instName(x)}：设置`, group: "指标", keywords: "indicator settings edit colour length",
        run: () => openIndicatorSettings(activeChart(), x.id) })),
      ...list.map(x => ({ id: "ind.rm." + x.id, label: `移除 ${instName(x)}`, group: "指标", keywords: "indicator remove delete",
        run: () => { if(removeIndicatorById(x.id)) say(`${instName(x)} 已移除。`); } })),
      ...IND_DEFS.filter(d => TOGGLE_IDS.includes(d.key)).map(d => ({ id: "ind." + d.key, label: d.name, group: "指标", keywords: "indicator add remove overlay pane",
        checked: !!cm().ind[d.key], run: () => { const on = toggleIndicator(d.key); say(`${d.name} ${on ? "on" : "off"}.`); } })),
      ...allTemplates(state.indTemplates).map(t => ({ id: "tpl." + t.id, label: `指标模板：${t.name}`, group: "指标", keywords: "template set apply indicators",
        run: () => { const done = applyIndicatorTemplate(t.id); if(done) say(`已应用模板 ${done.name}。`); } })),
    ];
  });
  registerPaletteSource("watchlists", () => {
    const d = getDoc(); if(!d || !Array.isArray(d.watchlists)) return [];
    const cur = activeOf(d);
    return d.watchlists.map(w => ({ id: "list." + w.id, label: w.name || "自选", group: "自选列表", keywords: "watchlist list switch", checked: w === cur,
      // (the tab as by its own key: the focus too; another list says its name itself)
      run: () => { const other = selectList(w.id); showTab({ id: "watch", label: other ? "" : w.name || "自选" }); } }));
  });
  registerPaletteSource("types", () => TYPES.map(t => ({ id: "type." + t.id, label: t.name, group: "图表类型", keywords: "chart type style", checked: cm().type === t.id, run: () => chooseType(t.id) })));
  // (item 37 fix round 1: a tool with a key (Alt+T, Alt+H: the command its rail button names) lists it)
  // item 37 part 2: every tool of the rail's groups (js/draw-rail.js TOOLS), those in a fly-out too
  registerPaletteSource("tools", () => allTools().map(t => ({ id: "tool." + t.id, label: t.name, group: "画线", keywords: "draw tool", keys: t.keys,
    checked: armedTool() === t.id, run: () => { showChartView(); if(t.id === "cross") setTool("cross"); else chooseTool(t.id); } })));
  registerPaletteSource("ranges", () => RANGES.map(([label, r, iv]) => ({ id: `range.${r}.${iv}`, label: `区间：${RANGE_WORDS[r] || label}`, group: "区间", keywords: label,
    checked: isRange(r, iv), run: () => { showChartView(); chooseRange(r, iv); } })));
  registerPaletteSource("scale", () => [
    ...SCALE_MODES.filter(m => m.id !== "log").map(m => ({ id: "scale." + m.id, label: `${m.name}坐标`, group: "价格轴", keywords: "price axis", checked: scaleModeNow() === m.id, run: () => setScaleMode(m.id) })),
    ...LINE_SETS.map(s => ({ id: "line." + s.id, label: `${s.label}：价格线`, group: "价格轴", keywords: "价格线", checked: pref(s.pref), run: () => setPref(s.pref, !pref(s.pref)) })),
    { id: "line.countdown", label: "K线收盘倒计时", group: "价格轴", checked: pref("countdown"), run: () => setPref("countdown", !pref("countdown")) } ]);
  registerPaletteSource("themes", () => [
    ...THEMES.map(t => ({ id: "theme." + t.id, label: `${t.label}主题`, group: "主题", keywords: "theme colours", checked: normTheme(state.theme) === t.id, run: () => setTheme(t.id) })),
    ...SCHEMES.map(x => ({ id: "scheme." + x.id, label: `${x.label}涨跌配色`, group: "主题", keywords: "up down scheme", checked: normScheme(state.scheme) === x.id, run: () => setScheme(x.id) })) ]);
  registerPaletteSource("zones", () => TZ_MODES.map(m => ({ id: "tz." + m.id, label: `${m.label}时区`, group: "时区", keywords: "time zone clock", checked: normTz(state.timezone) === m.id, run: () => setTimezone(m.id) })));
  registerPaletteSource("settings", () => settingsRegistry.sections().map(s => ({ id: "set." + s.id, label: `设置：${s.label}`, group: "设置", keywords: "preferences options", run: () => openSettings(s.id) })));
  // item 39 part 2: the layouts (the arrangements, the sync switches, the saved layouts and Multi-timeframe, Save as)
  registerPaletteSource("layouts", layoutPaletteItems);
}

/** Register everything and hand the search its lookup (main.js boot, once the sidebar's tabs and the settings
    sections exist). */
let started = false;
export function initCommands(){
  registerKeys();
  registerPalette();
  // "5", "60", "D" typed on the chart: the interval, before any symbol (a letter may be a symbol too)
  setTypedPick(text => {
    const c = shortcutRegistry.typedFor(text);
    return c ? { symbol: c.typed[0], name: c.label, run: () => runCommand(c.id, { from: "typed" }), only: /^\d/.test(String(text).trim()) } : null;
  });
  syncTabs();
  registerSetting({ section: "about", id: "shortcuts", order: 10, label: "键盘快捷键与手势", kind: "action", hint: "在图表上按 ? 也可以；Ctrl+K 列出全部命令",
    action: "显示", run: openHelp });
  registerSetting({ section: "chart", id: "letterKeys", order: 120, label: "单字母快捷键", kind: "toggle", hint: "单独按 G、L、F、T 生效（打字会进入标的搜索）。关闭后：任一字母都直接开始搜索",
    get: () => pref("letterKeys"), set: v => setPref("letterKeys", v), defaultValue: PREF_DEFAULTS.letterKeys });
  $("#palBtn")?.addEventListener("click", () => openPalette());
  if(!started) onSidebarTabsChange(syncTabs);
  started = true;
  for(const p of shortcutRegistry.problems()) console.error("shortcuts:", p);
}
