/* Drawer-local controls. The sidebar always shows the full list's breadth. Filtering
   changes neither the members that get quotes nor the user's saved sort and sections. */
import { PRESETS, SCREEN_METRICS, breadth, screenSymbols, screenTable } from "./screener-model.js";
import { tableOrder } from "./watch-table-model.js";
import { state } from "./state.js";
import { $, toast } from "./dom.js";
import { setTip } from "./tooltip.js";
import { exportFigures, onRowFigures } from "./watchlist.js";
import { activeOf, createList, flagOf } from "./watchlists-model.js";
import { selectList } from "./watchlists.js";
import { getDoc, commit } from "./sync.js";
import { csvText } from "./export-model.js";
import { listFileName } from "./watch-export-model.js";
import { downloadBlob } from "./screenshot.js";

function el(tag, cls, text){
  const e = document.createElement(tag);
  e.className = cls;
  if(text) e.textContent = text;
  return e;
}
const label = (e, name) => { e.setAttribute("aria-label", name); return e; };
const put = (e, text) => { if(e.textContent !== text) e.textContent = text; };
function button(text, name, run){
  const b = label(el("button", "scr-btn", text), name);
  b.type = "button";
  setTip(b, name);
  b.addEventListener("click", run);
  return b;
}
function select(name, options){
  const s = label(el("select", "scr-field"), name);
  for(const [value, text] of options){
    const o = el("option", "", text); o.value = value; s.append(o);
  }
  s.value = options[0][0];
  return s;
}
function field(name, hint, numeric = false){
  const n = label(el("input", "scr-field"), name);
  n.type = numeric ? "number" : "search";
  if(numeric){ n.step = "any"; n.inputMode = "decimal"; }
  else { n.maxLength = 80; n.spellcheck = false; }
  n.placeholder = hint;
  n.autocomplete = "off";
  return n;
}

/** A whole-list overview, drawn at most once a frame as the watchlist receives prices. */
export function initBreadth(toggle){
  const b = $("#wlBreadth");
  if(!b) return () => {};
  const up = el("span", "scr-up"), down = el("span", "scr-down"), flat = el("span", "scr-flat");
  const bar = el("span", "scr-trend"), gain = el("span", "scr-gain"), loss = el("span", "scr-loss");
  bar.append(gain, loss);
  b.append(el("span", "scr-title", "Screener"), up, flat, down, el("span", "scr-open", "›"), bar);
  b.addEventListener("click", toggle);
  let frame = 0, prior = "";
  function paint(){
    frame = 0;
    const d = breadth(state.watch, sym => exportFigures(sym)?.pct);
    const signature = [d.up, d.flat, d.down, d.missing].join("/");
    if(signature === prior) return;
    prior = signature;
    const n = d.total - d.missing;
    put(up, n ? "↑ " + d.up : "");
    put(down, n ? "↓ " + d.down : "");
    put(flat, !d.total ? "Empty list" : !n ? "No moves yet" : "– " + d.flat);
    bar.hidden = !n;
    gain.style.width = (n ? 100 * d.up / n : 0) + "%";
    loss.style.width = (n ? 100 * d.down / n : 0) + "%";
    const summary = `Today across ${d.total} symbols · ${d.up} up, ${d.flat} unchanged, ${d.down} down`
      + (d.missing ? `, ${d.missing} unavailable` : "");
    label(b, "Watchlist screener. " + summary);
    setTip(b, summary + "\nFilter this list, compare symbols or export matches");
  }
  const schedule = () => { if(!frame) frame = requestAnimationFrame(paint); };
  onRowFigures(schedule, "breadth");
  schedule();
  return schedule;
}

function saveMatches(syms){
  const doc = getDoc(), src = activeOf(doc);
  if(!src || !syms.length) return;
  const old = doc.activeWatchlist;
  const dest = createList(doc, src.name.slice(0, 32) + " screen");
  dest.sections[0].symbols = syms.slice();
  for(const s of syms){
    const f = flagOf(src, s);
    if(f) dest.flags[s] = f;
  }
  doc.activeWatchlist = old;
  commit();
  toast(`Saved ${syms.length} to “${dest.name}”`, 5500,
    { id: "screen-save", action: { label: "Open list", run: () => selectList(dest.id) } });
}

/** The drawer keeps the last painted rows and order for its actions, even during a quote refresh. */
export function mountScreen(bar, paint){
  const query = field("Find a symbol or company in this list", "Symbol or name");
  query.classList.add("scr-search");
  const preset = select("Quick screen", PRESETS);
  const metric = select("Filter by column", SCREEN_METRICS.map(m => [m.id, m.label]));
  const min = field("Minimum, inclusive", "Min", true), max = field("Maximum, inclusive", "Max", true);
  const controls = el("div", "scr-fields");
  const range = el("div", "scr-range");
  range.id = "screenRange";
  range.hidden = true;
  const extend = button("Range", "Set a minimum or maximum for a column", () => {
    range.hidden = !range.hidden;
    extend.setAttribute("aria-expanded", String(!range.hidden));
    if(!range.hidden) metric.focus();
  });
  extend.setAttribute("aria-controls", range.id);
  extend.setAttribute("aria-expanded", "false");
  const status = el("span", "scr-count num");
  status.setAttribute("role", "status");
  const reset = button("Reset", "Clear all filters", () => { clear(); paint(); query.focus(); });
  reset.classList.add("scr-clear");
  const empty = el("div", "scr-empty");
  empty.hidden = true;
  let shown = [], data = new Map(), sort = null, listId = null;
  const save = button("Save list", "Save matching symbols as a new watchlist", () => saveMatches(tableOrder(shown, data, sort)));
  const csv = button("CSV", "Export matches in table order as CSV", () => {
    if(!shown.length) return;
    const list = activeOf(getDoc());
    const blob = new Blob([csvText(screenTable(shown, data, sort))], { type: "text/csv;charset=utf-8" });
    downloadBlob(blob, listFileName((list?.name || "Watchlist") + "-screen", "csv"));
    toast(`Exported ${shown.length} ${shown.length === 1 ? "row" : "rows"} to CSV`);
  });
  csv.classList.add("scr-csv");
  const actions = el("div", "scr-actions");
  controls.append(query, preset, extend);
  actions.append(status, reset, save, csv);
  range.append(metric, min, max);
  bar.append(controls, actions, range);
  function clear(){
    query.value = min.value = max.value = "";
    preset.value = "all"; metric.value = "day";
    range.hidden = true; extend.setAttribute("aria-expanded", "false");
  }
  for(const input of [query, min, max]) input.addEventListener("input", paint);
  preset.addEventListener("change", paint);
  metric.addEventListener("change", () => { min.value = max.value = ""; paint(); });
  bar.addEventListener("keydown", e => {
    if(e.key === "Escape" && !reset.hidden){ e.preventDefault(); e.stopPropagation(); clear(); paint(); query.focus(); }
  });
  return { empty, query, update(symbols, rows, order, id){
    if(listId !== id){ listId = id; clear(); }
    const read = e => e.validity?.badInput ? NaN : e.value;
    const r = screenSymbols(symbols, rows, { query: query.value || "", preset: preset.value,
      metric: metric.value, min: read(min), max: read(max) });
    shown = r.matches; data = rows; sort = order;
    const count = shown.length;
    put(status, r.active ? `${count} / ${symbols.length}` : `${count} ${count === 1 ? "symbol" : "symbols"}`);
    const activeRange = min.value || max.value || r.error;
    const desc = activeRange ? `${SCREEN_METRICS.find(m => m.id === metric.value)?.label} ${min.value || "…"} to ${max.value || "…"}` : "Range";
    put(extend, range.hidden ? desc : "Range");
    extend.classList.toggle("active", !!activeRange);
    if(reset.hidden !== !r.active) reset.hidden = !r.active;
    if(empty.hidden !== !!count) empty.hidden = !!count;
    if(!count) put(empty, r.error || (symbols.length ? "No matches. Try a different range or reset the filters." : "Add a symbol to start screening."));
    if(save.disabled !== !count) save.disabled = csv.disabled = !count;
    return shown;
  }};
}
