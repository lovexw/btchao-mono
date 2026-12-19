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
  return iso ? new Date(iso).toLocaleString(undefined, { month:"short", day:"numeric", year:"numeric", hour:"numeric", minute:"2-digit", timeZoneName:"short" }) : "time unknown";
}
const intervalName = m => m.interval === "observations" ? "Observations" : ivLabel(m.interval) + (m.extended ? " · EXT" : "");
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
      toast(`Copied ${selection.rows.length} rows as TSV`, 2400, {id:"data-export"}); return;
    }catch{ mime = "text/tab-separated-values"; }
  }else if(format === "json"){
    text = jsonData(meta, selection); mime = "application/json";
  }else{
    text = csvText(selection); mime = "text/csv";
  }
  downloadBlob(new Blob([text], {type:mime + ";charset=utf-8"}), dataName(meta, selection, format));
  toast(format === "tsv" ? "Clipboard unavailable. Saved a TSV file." : `Exported ${selection.rows.length} rows as ${format.toUpperCase()}`, 2400, {id:"data-export"});
}

export const explorerOpen = () => drawerOpen() === ID;
export function toggleExplorer(){ if(explorerOpen()) closeDrawer(ID); else openExplorer(); }

export function openExplorer(mode = "chart"){
  showChartView();
  if(sidebarMode() === "overlay") setSidebarOpen(false, {save:false});
  const trigger = $("#dataBtn");
  let hint;
  const drawer = openDrawer({ id:ID, title:"Data explorer", mount:(body, api) => mount(body, api, mode),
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
  const active = button("Chart", "Take a new snapshot of the active chart", loadChart);
  const cache = button("Saved history", "Browse this browser’s cached history", browse);
  const file = button("File", "Open a CSV or TSV on this device", browseFile);
  const source = el("span", "dx-source");
  const actions = el("div", "dx-line dx-actions");
  let meta = null, table = null, selection = null, visible = null;
  let scope = "all", newest = true, page = 0, ticket = 0, plotting = false;
  const downloads = [
    button("Copy", "Copy selected rows as TSV, oldest first", () => deliver("tsv",meta,selection)),
    button("JSON", "Download selected rows as JSON, oldest first", () => deliver("json",meta,selection)),
    button("CSV", "Download selected rows as CSV, oldest first", () => deliver("csv",meta,selection), "primary")
  ];
  actions.append(...downloads);
  mode.append(active, cache, file, source, actions);
  const controls = el("div", "dx-line dx-controls");
  const view = button("In view", "Use the bars visible when the snapshot was taken", () => apply("view"));
  const all = button("All", "Use the entire loaded series", () => apply("all"));
  const from = field("date", "Start date, inclusive"), to = field("date", "End date, inclusive");
  for(const input of [from, to]) input.addEventListener("change", () => apply("dates"));
  const dates = el("div", "dx-line dx-dates");
  dates.append(from, el("span", null, "to"), to);
  const stats = el("div", "dx-line dx-stats num");
  controls.append(view, all, dates, stats);
  top.append(mode, controls);
  const work = el("div", "dx-work");
  const footer = el("div", "dx-line dx-footer");
  const plot = button("Plot", "Toggle between a line plot and table", () => {
    plotting = !plotting;
    work.scrollLeft = 0;
    refresh();
  });
  const column = el("select", "dx-field dx-column");
  column.setAttribute("aria-label","Column to plot");
  column.addEventListener("change",refresh);
  const order = button("Newest first", "Reverse preview order", () => { newest = !newest; page = 0; renderPage(); });
  const back = button("‹", "Previous page", () => { page--; renderPage(); });
  const forward = button("›", "Next page", () => { page++; renderPage(); });
  const count = el("span", "dx-count num"); count.setAttribute("role","status");
  const hint = el("span", "dx-hint", "Exports include all selected rows, oldest first.");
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
    api.setTitle("Data explorer");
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
    if(!capture.table) return message((capture.why || "Chart unavailable") + ". Choose Chart to try again or browse saved history.");
    const m = inst.model;
    const chart = { symbol:m.symbol, interval:m.interval, zone:zoneOf(m.meta), extended:!!m.shownView?.prepost,
      origin:"chart", captured:stamp(Date.now()) };
    const window = exportSpan(capture.table.rows.length, "view", inst.view.visibleLogicalRange());
    show(chart, capture.table, window, $("#srcTxt")?.textContent || "");
  }
  function browseFile(){
    reset("file");
    const drop = el("div","dx-drop"), input = field("file","Choose a CSV or TSV");
    input.accept = ".csv,.tsv,text/csv,text/tab-separated-values";
    const result = el("span","dx-file-status"); result.setAttribute("role","status");
    drop.append(el("strong",null,"Choose or drop a CSV or TSV file"),
      el("span",null,"Start with a date column (YYYY-MM-DD) and numeric columns such as close or value."),
      input, el("span",null,"Up to 8 MB and 100,000 rows. Stays in this panel until you switch sources or close it."), result);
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
      if(list.length !== 1){ result.textContent = "Choose one file at a time."; return; }
      const f = list[0];
      if(f.size > MAX_BYTES){ result.textContent = "Choose a file up to 8 MB."; return; }
      result.textContent = "Reading on this device…";
      let text;
      try{ text = new TextDecoder("utf-8",{fatal:true}).decode(await f.arrayBuffer()); }
      catch{ if(token === ticket) result.textContent = "Unable to read this file. Save it as UTF-8 CSV or TSV."; return; }
      if(!api.isOpen() || token !== ticket) return;
      let data;
      try{ data = localTable(text); }
      catch(e){ result.textContent = e.message; return; }
      file.focus();
      show({symbol:"Local", interval:"file", zone:data.zone, origin:"file", captured:stamp(Date.now())}, data, null);
      api.setTitle("Data explorer · " + f.name);
    }
  }
  async function browse(){
    const token = reset("cache");
    message("Reading local history…");
    const store = barStore();
    await savesIdle();
    const entries = await store?.inventory();
    if(!api.isOpen() || token !== ticket) return;
    if(!entries) return message("Saved history is unavailable in this browser.");
    if(!entries.length) return message("No saved history yet. Open a chart to keep its bars here.");
    const search = field("search","Find a saved symbol or series");
    search.placeholder = "Find a saved symbol";
    search.classList.add("dx-find");
    const list = el("div", "dx-library");
    const info = el("span", "dx-source", "Stored in this browser. Reading a copy makes no market data request.");
    source.replaceChildren(search);
    work.replaceChildren(info,list);
    function filter(){
      const q = search.value.trim().toUpperCase();
      const boxes = entries.filter(e => e.sym.includes(q)).map(entry => {
        const interval = intervalName({interval:entry.interval, extended:entry.ext});
        const name = entry.sym + " · " + interval;
        const b = button("", "Browse saved " + name, () => readSaved(entry), "dx-record");
        const bytes = Math.max(1, Math.round(entry.bytes / 1024));
        b.append(el("strong", null, entry.sym), el("span", null, interval),
          el("span", "num", bytes >= 1024 ? (bytes/1024).toFixed(1) + " MB" : bytes + " KB"));
        return b;
      });
      list.replaceChildren(...boxes);
      if(!boxes.length) list.append(el("span","dx-empty","No saved symbol matches."));
    }
    search.addEventListener("input",filter);
    filter();
    if(document.activeElement === cache) search.focus();
  }
  async function readSaved(entry){
    const token = reset("cache"), store = barStore();
    cache.focus();
    message("Opening local copy…");
    const record = entry.observations ? await store?.getFred(entry.key) : await store?.get(entry.key);
    if(!api.isOpen() || token !== ticket) return;
    const snapshot = savedTable(entry, record);
    if(!snapshot) return message("This copy is no longer available. Reopen Saved history to refresh the list.");
    show({ symbol:entry.sym, interval:entry.interval, extended:!!entry.ext,
      zone:entry.observations ? "Observation dates" : zoneOf(record.meta), origin:"cache",
      captured:stamp(record.at ?? record.dataAt ?? record.fetchedAt ?? record.savedAt) }, snapshot, null);
  }
  function show(details, data, window, feed = ""){
    meta = { ...details, status:feed || undefined }; table = data; visible = window;
    api.setTitle("Data explorer · " + title(meta));
    const local = meta.origin !== "chart";
    const zone = meta.zone === "Observation dates" ? meta.zone : "Rows in " + meta.zone;
    const desc = meta.origin === "file" ? "Local file" : local ? "Saved copy" : "Snapshot";
    source.textContent = [desc, timeLabel(meta.captured), zone, feed].filter(Boolean).join(" · ");
    setTip(source, source.textContent + (local ? "" : "\nChoose Chart to capture the current symbol and visible bars again."));
    column.replaceChildren(...table.header.slice(1).map((name,i) => {
      const option = el("option",null,name.replaceAll("_"," "));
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
    plot.textContent = plotting ? "Table" : "Plot";
    plot.setAttribute("aria-label",plotting ? "Table of selected rows" : "Plot a data column");
    order.hidden = back.hidden = forward.hidden = plotting;
    column.hidden = !plotting;
    hint.textContent = plotting ? "Equal spacing per observation. Use arrow keys on the plot." : "Exports include all selected rows, oldest first.";
    stats.replaceChildren();
    if(selection.rows.length){
      const r = rangeSummary(selection,col);
      const stat = (name, value, cls) => {
        const box = el("span"); box.append(el("span",null,name + " "),el("strong",cls,value)); stats.append(box);
      };
      const close = selection.header[col] === "close";
      if(!plotting && !close && selection.header[col] !== "value") stats.append(el("strong","dx-primary",selection.header[col]));
      stat(close ? "Low" : "Min",display(r.min)); stat(close ? "High" : "Max",display(r.max));
      const delta = r.percent == null ? r.delta : r.percent;
      if(delta != null){
        const amount = r.percent == null ? display(delta) : delta.toFixed(2) + "%";
        stat("Change", (delta>0?"+":"") + amount, delta>0?"up":delta<0?"down":"");
      }
      if(r.missing) stat("Missing",String(r.missing));
      setTip(stats,close ? "Selected rows · high and low across bars · first to last close, excluding dividends." :
        selection.header[col] + " · minimum, maximum and change from first to last observation, in the original units.");
    }
    if(plotting){
      count.textContent = selection.rows.length.toLocaleString()+" rows";
      work.removeAttribute("tabindex");
      work.setAttribute("aria-label","Data plot");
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
    order.textContent = newest ? "Newest first" : "Oldest first";
    count.textContent = selection.rows.length ? `${p.first}–${p.end} of ${selection.rows.length.toLocaleString()}` : "0 rows";
    if(selection.error) return message(selection.error);
    const t = el("table", "dx-table num"), head = el("thead"), h = el("tr"), rows = el("tbody");
    t.append(el("caption","sr-only",title(meta) + ", " + order.textContent));
    for(const name of selection.header){
      const th = el("th", null, name.replaceAll("_"," ")); th.scope = "col"; h.append(th);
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
    work.tabIndex = 0; work.setAttribute("role","region"); work.setAttribute("aria-label","Chart values");
    work.scrollTop = 0;
  }
  if(initial === "file") browseFile(); else if(initial === "cache") browse(); else loadChart();
}
