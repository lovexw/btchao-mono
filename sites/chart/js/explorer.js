/* Read-only snapshots. Looking at a saved series never changes the live symbol,
   advances a quote, or sends a request to a provider. */
import { $, toast } from "./dom.js";
import { ivLabel } from "./state.js";
import { activeChart } from "./chart-instance.js";
import { openDrawer, closeDrawer, drawerOpen } from "./drawer.js";
import { showChartView } from "./layout.js";
import { sidebarMode, setSidebarOpen } from "./sidebar.js";
import { setTip } from "./tooltip.js";
import { chartTable } from "./export.js";
import { barStore, savesIdle } from "./bar-cache.js";
import { exportSpan, csvText, tsvText, cellNum } from "./export-model.js";
import { pageOf, selectRows, rangeSummary, dayKey, savedTable, jsonData, dataName, primaryColumn } from "./explorer-model.js";
import { localTable, MAX_BYTES } from "./local-series.js";
import { renderPlot } from "./series-preview.js";
import { downloadBlob } from "./screenshot.js";

const ID = "explorer";
const DX_COL = { date: "日期", open: "开盘", high: "最高", low: "最低", close: "收盘", adj_close: "复权收盘", volume: "成交量", value: "数值", change: "涨跌", pct: "涨跌幅", dividend: "股息", split: "拆股" };
const colName = name => DX_COL[name] || name.replaceAll("_", " ").toUpperCase();
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if(cls) n.className = cls;
  if(text != null) n.textContent = text;
  return n;
};
function button(text, label, run, cls = ""){
  const b = el("button", "dx-btn " + cls, text);
  b.type = "button"; b.setAttribute("aria-label", label);
  setTip(b, label);
  b.addEventListener("click", run);
  return b;
}
function field(type, label){
  const input = el("input", "dx-field");
  input.type = type; input.autocomplete = "off";
  input.setAttribute("aria-label", label);
  return input;
}
const stamp = ms => Number.isFinite(ms) ? new Date(ms).toJSON() : null;
function timeLabel(iso){
  return iso ? new Date(iso).toLocaleString("zh-CN", { month:"short", day:"numeric", year:"numeric", hour:"numeric", minute:"2-digit", timeZoneName:"short" }) : "时间未知";
}
const intervalName = m => m.interval === "observations" ? "观测数" : ivLabel(m.interval) + (m.extended ? " · EXT" : "");
const display = v => v == null ? "—" : cellNum(v, 10);
const zoneOf = meta => meta?.fred ? "Observation dates" : meta?.exchangeTimezoneName || "Exchange time";
const title = m => [m.symbol, intervalName(m)].join(" · ");

/** Trigger the existing export path on the selected rows only. The table always
    exports oldest first, independently of the preview's pagination. */
async function deliver(format, meta, selection){
  if(!selection?.rows?.length) return;
  let text, mime;
  if(format === "tsv"){
    text = tsvText(selection);
    try{
      await navigator.clipboard.writeText(text);
      toast(`已复制 ${selection.rows.length} 行（TSV 格式）`, 2400, {id:"data-export"}); return;
    }catch{ mime = "text/tab-separated-values"; }
  }else if(format === "json"){
    text = jsonData(meta, selection); mime = "application/json";
  }else{
    text = csvText(selection); mime = "text/csv";
  }
  downloadBlob(new Blob([text], {type:mime + ";charset=utf-8"}), dataName(meta, selection, format));
  toast(format === "tsv" ? "剪贴板不可用，已保存为 TSV 文件。" : `已导出 ${selection.rows.length} 行（${format.toUpperCase()}）`, 2400, {id:"data-export"});
}

export const explorerOpen = () => drawerOpen() === ID;
export function toggleExplorer(){ if(explorerOpen()) closeDrawer(ID); else openExplorer(); }

export function openExplorer(mode = "chart"){
  showChartView();
  if(sidebarMode() === "overlay") setSidebarOpen(false, {save:false});
  const trigger = $("#dataBtn");
  let hint;
  const drawer = openDrawer({ id:ID, title:"数据浏览器", mount:(body, api) => mount(body, api, mode),
    onClose:() => { trigger?.setAttribute("aria-expanded","false"); setTip(trigger,hint); } });
  // The launcher sits directly below the plot and pagination buttons. On a
  // layout change the pointer can enter it again while those buttons are in use.
  hint = trigger?.dataset.tip;
  setTip(trigger,"");
  trigger?.setAttribute("aria-expanded","true");
  trigger?.setAttribute("aria-controls","drawer");
  if(mode !== "file") drawer.body.querySelector('.dx-btn[aria-pressed="true"]')?.focus();
}

function mount(body, api, initial){
  const top = el("div", "dx-top"), mode = el("div", "dx-line");
  const active = button("图表", "为当前图表拍摄新快照", loadChart);
  const cache = button("已保存的历史", "浏览此浏览器缓存的历史", browse);
  const file = button("文件", "打开本设备上的 CSV 或 TSV", browseFile);
  const source = el("span", "dx-source");
  const actions = el("div", "dx-line dx-actions");
  let meta = null, table = null, selection = null, visible = null;
  let scope = "all", newest = true, page = 0, ticket = 0, plotting = false;
  const downloads = [
    button("复制", "复制所选行为 TSV（最早在前）", () => deliver("tsv",meta,selection)),
    button("JSON", "下载所选行为 JSON（最早在前）", () => deliver("json",meta,selection)),
    button("CSV", "下载所选行为 CSV（最早在前）", () => deliver("csv",meta,selection), "primary")
  ];
  actions.append(...downloads);
  mode.append(active, cache, file, source, actions);
  const controls = el("div", "dx-line dx-controls");
  const view = button("可见范围", "使用拍摄快照时可见的K线", () => apply("view"));
  const all = button("全部", "使用全部已加载的序列", () => apply("all"));
  const from = field("date", "开始日期（含当天）"), to = field("date", "结束日期（含当天）");
  for(const input of [from, to]) input.addEventListener("change", () => apply("dates"));
  const dates = el("div", "dx-line dx-dates");
  dates.append(from, el("span", null, "至"), to);
  const stats = el("div", "dx-line dx-stats num");
  controls.append(view, all, dates, stats);
  top.append(mode, controls);
  const work = el("div", "dx-work");
  const footer = el("div", "dx-line dx-footer");
  const plot = button("图表", "在折线图与表格间切换", () => {
    plotting = !plotting;
    work.scrollLeft = 0;
    refresh();
  });
  const column = el("select", "dx-field dx-column");
  column.setAttribute("aria-label","绘制列");
  column.addEventListener("change",refresh);
  const order = button("最新在前", "反转预览顺序", () => { newest = !newest; page = 0; renderPage(); });
  const back = button("‹", "上一页", () => { page--; renderPage(); });
  const forward = button("›", "下一页", () => { page++; renderPage(); });
  const count = el("span", "dx-count num"); count.setAttribute("role","status");
  const hint = el("span", "dx-hint", "导出包含所有选中的行，最早在前。");
  footer.append(plot, column, order, hint, back, count, forward);
  body.append(top, work, footer);
  function reset(kind){
    ticket++;
    table = selection = meta = visible = null;
    plotting = false;
    active.setAttribute("aria-pressed", String(kind === "chart"));
    cache.setAttribute("aria-pressed", String(kind === "cache"));
    file.setAttribute("aria-pressed", String(kind === "file"));
    actions.hidden = controls.hidden = footer.hidden = true;
    api.setTitle("数据浏览器");
    source.textContent = "";
    setTip(source, "");
    for(const attr of ["tabindex","role","aria-label"]) work.removeAttribute(attr);
    work.replaceChildren(); work.scrollTop = work.scrollLeft = 0;
    return ticket;
  }
  function message(text){
    const node = el("div", "dx-empty", text);
    node.setAttribute("role","status"); work.replaceChildren(node);
  }
  function loadChart(){
    reset("chart");
    const inst = activeChart();
    const capture = chartTable("all", inst);
    if(!capture.table) return message((capture.why || "图表不可用") + "。请选择「图表」重试，或浏览已保存的历史。");
    const m = inst.model;
    const chart = { symbol:m.symbol, interval:m.interval, zone:zoneOf(m.meta), extended:!!m.shownView?.prepost,
      origin:"chart", captured:stamp(Date.now()) };
    const window = exportSpan(capture.table.rows.length, "view", inst.view.visibleLogicalRange());
    show(chart, capture.table, window, $("#srcTxt")?.textContent || "");
  }
  function browseFile(){
    reset("file");
    const drop = el("div","dx-drop"), input = field("file","选择 CSV 或 TSV 文件");
    input.accept = ".csv,.tsv,text/csv,text/tab-separated-values";
    const result = el("span","dx-file-status"); result.setAttribute("role","status");
    drop.append(el("strong",null,"选择或拖入 CSV / TSV 文件"),
      el("span",null,"第一列须为日期（YYYY-MM-DD），其余为数值列，如 close 或 value。"),
      input, el("span",null,"最大 8 MB、100,000 行。切换数据源或关闭面板前会一直保留。"), result);
    work.replaceChildren(drop);
    input.focus();
    input.addEventListener("change", () => { readFile(input.files); input.value = ""; });
    drop.addEventListener("dragover", e => { e.preventDefault(); drop.classList.add("over"); });
    drop.addEventListener("dragleave", () => drop.classList.remove("over"));
    drop.addEventListener("drop", e => {
      e.preventDefault(); drop.classList.remove("over"); readFile(e.dataTransfer.files);
    });
    async function readFile(list){
      const token = ++ticket;
      if(list.length !== 1){ result.textContent = "每次只能选择一个文件。"; return; }
      const f = list[0];
      if(f.size > MAX_BYTES){ result.textContent = "请选择不超过 8 MB 的文件。"; return; }
      result.textContent = "正在读取本设备文件…";
      let text;
      try{ text = new TextDecoder("utf-8",{fatal:true}).decode(await f.arrayBuffer()); }
      catch{ if(token === ticket) result.textContent = "无法读取该文件，请保存为 UTF-8 编码的 CSV 或 TSV。"; return; }
      if(!api.isOpen() || token !== ticket) return;
      let data;
      try{ data = localTable(text); }
      catch(e){ result.textContent = e.message; return; }
      file.focus();
      show({symbol:"本地", interval:"file", zone:data.zone, origin:"file", captured:stamp(Date.now())}, data, null);
      api.setTitle("数据浏览器 · " + f.name);
    }
  }
  async function browse(){
    const token = reset("cache");
    message("正在读取本地历史…");
    const store = barStore();
    await savesIdle();
    const entries = await store?.inventory();
    if(!api.isOpen() || token !== ticket) return;
    if(!entries) return message("此浏览器无法使用已保存的历史。");
    if(!entries.length) return message("暂无已保存的历史。打开图表后，其K线会保存在这里。");
    const search = field("search","查找已保存的标的或序列");
    search.placeholder = "查找已保存的标的";
    search.classList.add("dx-find");
    const list = el("div", "dx-library");
    const info = el("span", "dx-source", "保存在当前浏览器，读取副本不会请求行情。");
    source.replaceChildren(search);
    work.replaceChildren(info,list);
    function filter(){
      const q = search.value.trim().toUpperCase();
      const boxes = entries.filter(e => e.sym.includes(q)).map(entry => {
        const interval = intervalName({interval:entry.interval, extended:entry.ext});
        const name = entry.sym + " · " + interval;
        const b = button("", "浏览已保存的 " + name, () => readSaved(entry), "dx-record");
        const bytes = Math.max(1, Math.round(entry.bytes / 1024));
        b.append(el("strong", null, entry.sym), el("span", null, interval),
          el("span", "num", bytes >= 1024 ? (bytes/1024).toFixed(1) + " MB" : bytes + " KB"));
        return b;
      });
      list.replaceChildren(...boxes);
      if(!boxes.length) list.append(el("span","dx-empty","没有匹配的已保存标的。"));
    }
    search.addEventListener("input",filter);
    filter();
    if(document.activeElement === cache) search.focus();
  }
  async function readSaved(entry){
    const token = reset("cache"), store = barStore();
    cache.focus();
    message("正在打开本地副本…");
    const record = entry.observations ? await store?.getFred(entry.key) : await store?.get(entry.key);
    if(!api.isOpen() || token !== ticket) return;
    const snapshot = savedTable(entry, record);
    if(!snapshot) return message("该副本已失效，请重新打开「已保存的历史」刷新列表。");
    show({ symbol:entry.sym, interval:entry.interval, extended:!!entry.ext,
      zone:entry.observations ? "Observation dates" : zoneOf(record.meta), origin:"cache",
      captured:stamp(record.at ?? record.dataAt ?? record.fetchedAt ?? record.savedAt) }, snapshot, null);
  }
  function show(details, data, window, feed = ""){
    meta = { ...details, status:feed || undefined }; table = data; visible = window;
    api.setTitle("数据浏览器 · " + title(meta));
    const local = meta.origin !== "chart";
    const zone = meta.zone === "Observation dates" ? "观测日期" : "按 " + meta.zone;
    const desc = meta.origin === "file" ? "本地文件" : local ? "已保存的副本" : "快照";
    source.textContent = [desc, timeLabel(meta.captured), zone, feed].filter(Boolean).join(" · ");
    setTip(source, source.textContent + (local ? "" : "\n选择「图表」可重新抓取当前标的与可见K线。"));
    column.replaceChildren(...table.header.slice(1).map((name,i) => {
      const option = el("option",null,colName(name));
      option.value = String(i+1); return option;
    }));
    column.value = String(primaryColumn(table));
    actions.hidden = controls.hidden = footer.hidden = false;
    view.hidden = local;
    const first = dayKey(table.rows[0]), last = dayKey(table.rows.at(-1));
    for(const input of [from,to]){ input.min = first; input.max = last; }
    apply(window ? "view" : "all");
  }
  function apply(next){
    scope = next; page = 0;
    selection = selectRows(table, { scope, visible, from:from.value, to:to.value });
    if(scope !== "dates"){ from.value = dayKey(selection.rows[0]); to.value = dayKey(selection.rows.at(-1)); }
    view.setAttribute("aria-pressed",String(scope === "view"));
    all.setAttribute("aria-pressed",String(scope === "all"));
    for(const b of downloads) b.disabled = !selection.rows.length;
    refresh();
  }
  function refresh(){
    const col = plotting ? Number(column.value) : primaryColumn(selection);
    plot.textContent = plotting ? "表格" : "图表";
    plot.setAttribute("aria-label",plotting ? "所选行表格" : "绘制数据列");
    order.hidden = back.hidden = forward.hidden = plotting;
    column.hidden = !plotting;
    hint.textContent = plotting ? "每个观测点等距排列。可用方向键在图上看数值。" : "导出包含所有选中的行，最早在前。";
    stats.replaceChildren();
    if(selection.rows.length){
      const r = rangeSummary(selection,col);
      const stat = (name, value, cls) => {
        const box = el("span"); box.append(el("span",null,name + " "),el("strong",cls,value)); stats.append(box);
      };
      const close = selection.header[col] === "close";
      if(!plotting && !close && selection.header[col] !== "value") stats.append(el("strong","dx-primary",colName(selection.header[col])));
      stat(close ? "最低价" : "最小",display(r.min)); stat(close ? "最高价" : "最大",display(r.max));
      const delta = r.percent == null ? r.delta : r.percent;
      if(delta != null){
        const amount = r.percent == null ? display(delta) : delta.toFixed(2) + "%";
        stat("涨跌", (delta>0?"+":"") + amount, delta>0?"up":delta<0?"down":"");
      }
      if(r.missing) stat("缺失",String(r.missing));
      setTip(stats,close ? "所选行 · 区间最高最低 · 首根至末根收盘（不含股息）。" :
        colName(selection.header[col]) + " · 区间最低、最高及首尾变化，使用原始单位。");
    }
    if(plotting){
      count.textContent = selection.rows.length.toLocaleString()+" rows";
      work.removeAttribute("tabindex");
      work.setAttribute("aria-label","数据图");
      work.setAttribute("role","region");
      if(selection.error) message(selection.error);
      else renderPlot(work,selection,col);
      return;
    }
    renderPage();
  }
  function renderPage(){
    const p = pageOf(selection.rows, page, newest);
    page = p.index;
    back.disabled = page === 0; forward.disabled = page === p.pages-1;
    order.textContent = newest ? "最新在前" : "最早在前";
    count.textContent = selection.rows.length ? `${p.first}–${p.end}，共 ${selection.rows.length.toLocaleString()} 行` : "0 行";
    if(selection.error) return message(selection.error);
    const t = el("table", "dx-table num"), head = el("thead"), h = el("tr"), rows = el("tbody");
    t.append(el("caption","sr-only",title(meta) + ", " + order.textContent));
    for(const name of selection.header){
      const th = el("th", null, colName(name)); th.scope = "col"; h.append(th);
    }
    for(const row of p.items){
      const tr = el("tr");
      row.forEach((v,i) => {
        const td = el(i ? "td" : "th", v === "" ? "dx-null" : "", v === "" ? "—" : v);
        if(!i) td.scope = "row";
        tr.append(td);
      });
      rows.append(tr);
    }
    head.append(h); t.append(head,rows);
    work.replaceChildren(t);
    work.tabIndex = 0; work.setAttribute("role","region"); work.setAttribute("aria-label","图表数值");
    work.scrollTop = 0;
  }
  if(initial === "file") browseFile(); else if(initial === "cache") browse(); else loadChart();
}
