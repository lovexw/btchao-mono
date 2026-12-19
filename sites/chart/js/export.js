/* ---------------- item 27: Export CSV and Copy as TSV (the chart image menu, the command palette) ----------------
   The bars on screen (state.candles: every bar loaded, item 18's backfilled history included) or only those in view,
   with every indicator shown, as js/export-model.js lays them out. The CSV is downloaded through the chart image's own
   path (screenshot.js downloadBlob); the TSV goes to the clipboard (navigator.clipboard.writeText), and when the
   browser refuses it the same table is downloaded as a .tsv file instead (as the image's copy falls back to a save).
   Not while a load is out or failed (the bars would not be the chart's: shot-layout.js captureBlocker, as the image). */
import { $, toast } from "./dom.js";
import { state, ivLabel } from "./state.js";
import { activeChart } from "./chart-instance.js";   // item 39: the table is of a chart instance (the active one by default)
import { pricePrec } from "./format.js";
import { downloadBlob } from "./screenshot.js";
import { captureBlocker } from "./shot-layout.js";
import { exportTable, csvText, tsvText, exportFileName } from "./export-model.js";
import { isQuoteless } from "./userdata.js";
import { announceSoon } from "./announce.js";

/** The table of chart `inst` (default: the active chart) for `scope` ("view" | "all"), or {why} when there is none
    to give. */
export function chartTable(scope, inst = activeChart()){
  if(!inst || !inst.view.hasChart()) return { why: "No chart to export" };
  const m = inst.model;
  const why = captureBlocker(m, $("#errBox")?.classList.contains("show"));
  if(why) return { why: why.replace(/capture/i, "export") };
  const d = inst.view.hasSeries() ? inst.view.exportData() : null, bars = m.candles;
  if(!d || !bars.length) return { why: "No chart to export" };
  const last = bars[bars.length - 1];
  // fix round 1: prices to the digits they have (the chart's decimals at least), indicators to two decimals more
  const prec = Math.min(10, pricePrec(m.meta?.regularMarketPrice ?? last.close, m.meta?.priceHint));
  const t = exportTable({ bars, interval: d.interval || m.interval, scope, range: inst.view.visibleLogicalRange(),
                          oneValue: !!d.fred || !!d.oneValue || isQuoteless(m.symbol), indicators: d.indicators, tr: !!d.tr,
                          prec, decimals: prec + 2 });
  if(!t.rows.length) return { why: "No bars in view to export" };
  return { table: t };
}
const rowsWord = n => `${n.toLocaleString("en-US")} bar${n === 1 ? "" : "s"}`;

const shownModel = () => activeChart()?.model ?? state;
/** Menu / palette action: download the CSV of the active chart's bars in view ("view") or of every bar loaded ("all"). */
export function exportCsv(scope = "all"){
  const { table, why } = chartTable(scope);
  if(!table) return toast(why);
  const blob = new Blob([csvText(table)], { type: "text/csv;charset=utf-8" });
  downloadBlob(blob, exportFileName(shownModel().symbol, ivLabel(shownModel().interval), "csv"));
  const t = `Exported ${rowsWord(table.rows.length)} to CSV`;
  toast(t, 2600, { id: "export" }); announceSoon("export", t + ".", 200);
}
/** Menu / palette action: copy the same table as TSV (tab-separated) for pasting into a spreadsheet. */
export async function copyTsv(scope = "view"){
  const { table, why } = chartTable(scope);
  if(!table) return toast(why);
  const text = tsvText(table);
  try{
    if(!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
    await navigator.clipboard.writeText(text);
    const t = `Copied ${rowsWord(table.rows.length)}: paste into a spreadsheet`;
    toast(t, 2600, { id: "export" }); announceSoon("export", t + ".", 200);
  }catch(e){
    downloadBlob(new Blob([text], { type: "text/tab-separated-values;charset=utf-8" }), exportFileName(shownModel().symbol, ivLabel(shownModel().interval), "tsv"));
    toast("Couldn't copy, saved a TSV file instead", 3200, { id: "export" });
  }
}
