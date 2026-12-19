/* ---------------- item 25: the Macro tab's figures and words (pure: no DOM, no request) ----------------
   Everything is made of FRED series as fred-model.js hands them over: ascending rows {date, value | null}, null for a
   date FRED has no value for. A missing value is never zero, never the value before it and never a guess: the line has
   a gap there (chartPoints) and a figure that needs it is unknown.
   - The yield curve (curveModel): the Treasury's constant-maturity yields by maturity, on one date for all of them
     (the latest every one of them has; a series a week or more behind the others is left out), against the latest date
     with values at or before one month and one year earlier.
   - CPI year over year (yearOverYear): each month against the same month a year earlier; a month without its base has none. */
import { addMonths, addDays, lastTwo, lastValue, obsWords, HOLD_MS, RETRY_MS } from "./fred-model.js";

const fin = v => typeof v === "number" && Number.isFinite(v);

/** The curve's maturities, short to long: [series, label on the axis, in words]. */
export const CURVE = Object.freeze([
  ["DGS1MO", "1M", "1 month"], ["DGS3MO", "3M", "3 months"], ["DGS6MO", "6M", "6 months"], ["DGS1", "1Y", "1 year"], ["DGS2", "2Y", "2 years"],
  ["DGS5", "5Y", "5 years"], ["DGS10", "10Y", "10 years"], ["DGS30", "30Y", "30 years"],
].map(Object.freeze));
/** The curve's three dates: key, the words of its column, whole months back. */
export const CURVE_DATES = Object.freeze([["now", "Latest", 0], ["m1", "1M ago", 1], ["y1", "1Y ago", 12]].map(Object.freeze));
/** The charts over time. unit "%" or "pp" (percentage points); digits its decimals; freq how its dates read. */
export const MACRO_CHARTS = Object.freeze([
  { id: "spread", series: "T10Y2Y", title: "10Y–2Y spread", unit: "pp", digits: 2, freq: "daily", zero: true, tip: "The 10-year Treasury yield less the 2-year" },
  { id: "ff", series: "DFF", title: "Fed funds rate", unit: "%", digits: 2, freq: "daily", tip: "The effective federal funds rate" },
  { id: "cpi", series: "CPIAUCSL", title: "CPI, year over year", unit: "%", digits: 1, freq: "monthly", yoy: true,
    tip: "The consumer price index (CPI-U, seasonally adjusted) against the same month a year earlier, worked out here from the index" },
  { id: "unrate", series: "UNRATE", title: "Unemployment rate", unit: "%", digits: 1, freq: "monthly", tip: "Of the civilian labor force, seasonally adjusted" },
].map(Object.freeze));
/** Every series the tab asks for, in the order they are asked. */
export const MACRO_IDS = Object.freeze([...CURVE.map(x => x[0]), ...MACRO_CHARTS.map(c => c.series)]);
/** How far back the charts over time go. */
export const MACRO_RANGES = Object.freeze([
  { id: "1y", label: "1Y", months: 12, words: "1 year" }, { id: "5y", label: "5Y", months: 60, words: "5 years" },
  { id: "10y", label: "10Y", months: 120, words: "10 years" }, { id: "max", label: "Max", months: null, words: "everything" },
].map(Object.freeze));

/* ---------------- figures ---------------- */
/** The index of the last row at or before `day`, or -1. */
function indexAt(rows, day){
  let lo = 0, hi = rows.length - 1, at = -1;
  while(lo <= hi){ const m = (lo + hi) >> 1; if(rows[m].date <= day){ at = m; lo = m + 1; } else hi = m - 1; }
  return at;
}
/** The value on exactly `day`, or null. */
export function valueOn(rows, day){
  const i = rows ? indexAt(rows, day) : -1;
  return i >= 0 && rows[i].date === day ? rows[i].value : null;
}
/** The latest date at or before `day`, at most `back` days earlier, on which the rows have a value; or null. */
export function lastDayWithValue(rows, day, back = 10){
  const from = addDays(day, -back);
  for(let i = rows ? indexAt(rows, day) : -1; i >= 0 && rows[i].date >= from; i--) if(rows[i].value != null) return rows[i].date;
  return null;
}
/** The yield curve from rowsById (a Map or an object of series id -> rows; series still missing: none):
    {date, dates: {now, m1, y1} (each a day or null), points: [{id, label, words, now, m1, y1}] for every maturity
    (null: no value on that date), have: how many series there are}; null with no series at all. */
export function curveModel(rowsById){
  const get = id => (rowsById instanceof Map ? rowsById.get(id) : rowsById?.[id]) || null;
  const list = CURVE.map(([id]) => ({ id, rows: get(id) })).map(x => ({ ...x, last: x.rows ? lastValue(x.rows)?.date ?? null : null })).filter(x => x.last);
  if(!list.length) return null;
  const newest = list.reduce((d, x) => x.last > d ? x.last : d, ""), behind = addDays(newest, -7);
  const used = list.filter(x => x.last > behind);
  const now = used.reduce((d, x) => x.last < d ? x.last : d, newest);
  const ago = months => used.map(x => lastDayWithValue(x.rows, addMonths(now, -months))).reduce((d, x) => x && (!d || x > d) ? x : d, null);
  const dates = { now, m1: ago(1), y1: ago(12) };
  const on = (x, day) => x && day ? valueOn(x.rows, day) : null;
  const points = CURVE.map(([id, label, words]) => {
    const x = used.find(u => u.id === id);
    return { id, label, words, now: on(x, dates.now), m1: on(x, dates.m1), y1: on(x, dates.y1) };
  });
  return { date: now, dates, points, have: list.length };
}
/** Percent change of each monthly row against the same month a year earlier, as rows of the same dates ({date, value
    | null}; null where either month has no value, or the base is not above zero), from the first month that has a
    month a year earlier in the series. */
export function yearOverYear(rows){
  const by = new Map((rows || []).map(r => [r.date, r.value]));
  return (rows || []).filter(r => by.has(addMonths(r.date, -12))).map(r => {
    const base = by.get(addMonths(r.date, -12));
    return { date: r.date, value: fin(r.value) && fin(base) && base > 0 ? (r.value / base - 1) * 100 : null };
  });
}
/** The rows of `range` ("1y" … "max"), counted back from the last value. */
export function cutRange(rows, range){
  const months = MACRO_RANGES.find(r => r.id === range)?.months ?? null, last = lastValue(rows);
  if(!last || months == null) return rows || [];
  const from = addMonths(last.date, -months);
  return rows.filter(r => r.date >= from);
}
/** A line's points: {time, value}, and for a date without a value {time} alone, with `gap` on the point before it (the
    line stops there: chart.js draws nothing from it to the next one). Dates before the first value and after the last
    are left out. */
export function chartPoints(rows){
  const list = rows || [];
  let a = 0, b = list.length - 1;
  while(a <= b && list[a].value == null) a++;
  while(b >= a && list[b].value == null) b--;
  const out = [];
  for(let i = a; i <= b; i++){
    const r = list[i];
    if(r.value == null){ out.push({ time: r.date }); continue; }
    out.push(i < b && list[i + 1].value == null ? { time: r.date, value: r.value, gap: true } : { time: r.date, value: r.value });
  }
  return out;
}

/* ---------------- words ---------------- */
/** 4.9 -> "4.90", -0.004 -> "0.00"; "—" for no value. */
export function figure(v, digits = 2){
  if(!fin(v)) return "—";
  const r = Math.abs(v).toFixed(digits);
  return (v < 0 && Number(r) !== 0 ? "-" : "") + r;
}
const withUnit = (v, c) => fin(v) ? figure(v, c.digits) + (c.unit === "%" ? "%" : " " + c.unit) : "—";
/** "+0.02 pp" (a change of a rate is in percentage points). */
export function stepText(d, digits){
  const t = figure(Math.abs(d), digits);
  return (Number(t) === 0 ? "" : d > 0 ? "+" : "-") + t + " pp";
}
const WHY = { loading: "Loading…", failed: "Not available right now; tries again in a minute.", nodata: "FRED has no such series." };
/** A series' state for the words: entry = {rows, status: "ok" | "failed" | "nodata" | null}. */
export const stateOf = e => e?.rows ? "ok" : e?.status === "failed" || e?.status === "nodata" ? e.status : "loading";
/** What a chart over time shows: {status, value, date, change, changeTip, note, points, aria}. c: one of MACRO_CHARTS;
    e: its series' entry; range: a MACRO_RANGES id. */
export function chartModel(c, e, range){
  const status = stateOf(e);
  const none = { status, value: "", date: "", change: "", changeTip: "", note: WHY[status] || "", points: [], aria: `${c.title}: ${status === "loading" ? "loading" : "no data"}` };
  if(status !== "ok") return none;
  const rows = c.yoy ? yearOverYear(e.rows) : e.rows, { last, prev } = lastTwo(rows);
  if(!last) return { ...none, status: "nodata", note: "FRED has no values for it." };
  const words = d => obsWords(d, c.freq);
  const cut = cutRange(rows, range), points = chartPoints(cut), vals = cut.filter(r => r.value != null).map(r => r.value);
  const raw = lastValue(e.rows), notes = [];
  // a month that is out, whose month a year earlier is not: no figure for it
  if(c.yoy && raw && raw.date > last.date) notes.push(`${words(raw.date)} has no year-over-year figure: FRED has no value for ${words(addMonths(raw.date, -12))}.`);
  if(c.zero && last.value < 0 && Number(last.value.toFixed(c.digits)) !== 0) notes.push("Inverted: the 2-year yields more than the 10-year.");
  return {
    status, value: withUnit(last.value, c), date: words(last.date),
    change: prev ? stepText(last.value - prev.value, c.digits) : "", changeTip: prev ? `From ${withUnit(prev.value, c)} (${words(prev.date)})` : "",
    note: notes.join(" "), points,
    aria: `${c.title}: ${withUnit(last.value, c)} (${words(last.date)}); from ${words(points[0].time)}, low ${withUnit(Math.min(...vals), c)}, high ${withUnit(Math.max(...vals), c)}`,
  };
}
/** What the curve shows: {status, date, legend: [{key, label, text}], rows: [{id, label, words, now, m1, y1}] as text,
    lines: {now, m1, y1} (values by maturity), labels, note, aria}. entries: Map id -> entry. */
export function curveView(entries){
  const rows = new Map(CURVE.map(([id]) => [id, entries.get(id)?.rows || null]).filter(([, r]) => r));
  const m = curveModel(rows);
  const states = CURVE.map(([id]) => stateOf(entries.get(id)));
  const missing = CURVE.filter((x, i) => states[i] === "failed" || states[i] === "nodata").map(x => x[1]);
  const waiting = states.includes("loading");
  if(!m) return { status: waiting ? "loading" : "failed", date: "", legend: [], rows: [], lines: null, labels: [], note: waiting ? WHY.loading : WHY.failed, aria: "Treasury yield curve: no data" };
  const words = d => d ? obsWords(d, "daily") : "—";
  const ten = m.points.find(p => p.id === "DGS10"), two = m.points.find(p => p.id === "DGS2");
  return {
    status: "ok", date: words(m.date), labels: m.points.map(p => p.label),
    legend: CURVE_DATES.map(([key, label]) => ({ key, label, text: words(m.dates[key]) })),
    rows: m.points.map(p => ({ id: p.id, label: p.label, words: p.words, now: figure(p.now), m1: figure(p.m1), y1: figure(p.y1) })),
    lines: Object.fromEntries(CURVE_DATES.map(([key]) => [key, m.points.map(p => p[key])])),
    note: missing.length ? `No ${missing.join(", ")} yield right now; tries again in a minute.` : "",
    aria: `Treasury yield curve on ${words(m.date)}: 2 years ${figure(two.now)}%, 10 years ${figure(ten.now)}%, against ${words(m.dates.m1)} and ${words(m.dates.y1)}`,
  };
}

/* ---------------- what to ask next ---------------- */
/** One series at a time, this long apart; after FAIL_MAX failures in a row the round waits for the next minute. */
export const GAP_MS = 250, FAIL_MAX = 2;
/** When series `e` ({tried (ms), status, at}) is due, `fresh`: it is held (ms; -Infinity: now). */
function dueAt(e, fresh, now){
  if(!e || e.tried == null) return -Infinity;
  if(e.status === "failed") return e.tried + RETRY_MS;
  if(e.status === "nodata") return e.tried + HOLD_MS;
  return fresh ? Math.max(e.tried + RETRY_MS, (e.at ?? e.tried) + HOLD_MS) : Math.max(now, e.tried + RETRY_MS);
}
/** The series to ask now (of the due ones the one never asked, else the one asked longest ago, so that an outage's few
    requests go round) and when the next one is due: {id: string | null, wake: ms}. entryOf(id), freshOf(id). */
export function nextAsk(ids, entryOf, freshOf, now){
  let wake = Infinity, id = null, oldest = Infinity;
  for(const x of ids){
    const e = entryOf(x);
    if(e && e.inflight) continue;
    const at = dueAt(e, freshOf(x), now), tried = e?.tried ?? -Infinity;
    if(at > now){ if(at < wake) wake = at; }
    else if(id == null || tried < oldest){ id = x; oldest = tried; }
  }
  return { id, wake: id == null ? wake : now };
}
/** Nothing to show: no series is here and FAIL_MAX of them have failed (the round has ended). */
export const noneHere = entries => {
  const states = MACRO_IDS.map(id => stateOf(entries.get(id)));
  return !states.includes("ok") && states.filter(s => s !== "loading").length >= FAIL_MAX;
};
