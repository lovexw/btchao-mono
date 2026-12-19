/* ---------------- the Performance tab's words and figures (item 14), pure: no DOM ----------------
   perfModel(src) turns js/metrics.js computeMetrics()'s figures into what the tab shows: the
   returns table (period, total return, CAGR, the benchmark's return and the excess), the risk,
   benchmark and trend rows, the drawdown chart's points and the notes. Every missing figure is
   "n/a" (NA), never 0. Every string reaches the page as text (performance.js uses textContent). */
import { fmtDay, fmtNum } from "./format.js";
import { dayNum, PERIODS, RISK_WINDOWS } from "./metrics.js";

export const NA = "n/a";
const fin = v => typeof v === "number" && Number.isFinite(v);
/** A fraction as a percentage: "+12.34%", "-0.52%", "0.00%"; from 100% one decimal fewer
    ("+269.7%"), from 1,000% none ("+2,768%"), so the narrow table keeps its columns (judged on
    the rounded figure: 99.996% is "+100.0%", 999.96% "+1,000%"); n/a for null.
    `compact` (the returns table, fix round 1): from 10,000% in thousands or millions, no wider
    than "+12.34%" ("+13.1k%", "+349k%", "+1.2M%"); the row's tooltip keeps the whole figure. */
export const COMPACT_FROM = 10000;      // percent
export function pctText(v, { digits = 2, sign = true, compact = false } = {}){
  if(!fin(v)) return NA;
  const x = v * 100, ax = Math.abs(x);
  if(compact && ax >= COMPACT_FROM - 0.5){
    const [div, unit] = ax >= 1e6 - 500 ? [1e6, "M"] : [1e3, "k"];
    const q = ax / div, d = q >= 99.95 ? 0 : 1;
    return (x < 0 ? "-" : sign ? "+" : "") + fmtNum(Number(q.toFixed(d)), d) + unit + "%";
  }
  // fix round 2: the decimals follow the ROUNDED magnitude, so a value that rounds up across 100%
  // or 1,000% takes the shorter form ("+100.0%", "+1,000%"; were "+100.00%", "+1,000.0%")
  const decimals = a => a >= 1000 ? 0 : a >= 100 ? Math.min(digits, 1) : digits;
  let d = decimals(ax), r = Number(ax.toFixed(d));
  if(decimals(r) < d){ d = decimals(r); r = Number(ax.toFixed(d)); }
  const s = r === 0 ? "" : x < 0 ? "-" : sign ? "+" : "";
  return s + fmtNum(r, d) + "%";
}
/** A plain number with two decimals (beta, correlation, Sharpe), n/a for null. */
export const numText = (v, d = 2) => fin(v) ? (Math.abs(v) < 0.5 * 10 ** -d ? 0 : v).toFixed(d) : NA;
/** "YYYY-MM-DD" as "Nov 20, 2026" (n/a for null). */
export const dayText = s => { const n = dayNum(s); return Number.isFinite(n) ? fmtDay(n * 86400, { year: true }) : NA; };
/** Two days as "Oct 6 → Nov 20, 2026" (one year) or "Feb 19, 2020 → Mar 23, 2021". */
export function spanText(a, b){
  const na = dayNum(a), nb = dayNum(b);
  if(!Number.isFinite(na) || !Number.isFinite(nb)) return NA;
  return String(a).slice(0, 4) === String(b).slice(0, 4) ? `${fmtDay(na * 86400)} → ${dayText(b)}` : `${dayText(a)} → ${dayText(b)}`;
}
/** "up" | "down" | "" for a signed figure; "na" for a missing one. */
export const signCls = v => !fin(v) ? "na" : v > 0 ? "up" : v < 0 ? "down" : "";

export const RF_SOURCES = {
  irx: "13-week T-bill (^IRX)",
  "irx-fallback": "fallback: ^IRX unavailable",
  fixed: "fixed",
  zero: "none",
};
/** The risk-free line under the risk rows. */
export function rfText(rf){
  if(!rf || !fin(rf.rate)) return "";
  return `Risk-free rate ${pctText(rf.rate, { sign: false })} · ${RF_SOURCES[rf.source] || rf.source || ""}`;
}

const STATUS_NOTE = {
  idle: "",
  pending: "Loading the full daily history…",
  failed: "Daily history unavailable right now. ChartDesk tries again in a minute.",
  nodata: "Yahoo has no daily history for this symbol.",
};

/** Fix round 1: does a history's return include dividends? Yes when Yahoo's data carries a
    dividend factor (some bar's af is not 1: candles.js parseCandles) or the instrument is a stock
    or a fund (one that never paid out has nothing to reinvest); not for an index (^GSPC is a price
    index), crypto, FX or futures. `kind` = keystats-model.js instrumentKind. */
export function returnsWithDividends(bars, kind){
  if(kind === "equity" || kind === "etf" || kind === "fund") return true;
  return Array.isArray(bars) && bars.some(b => b && fin(b.af) && b.af !== 1);
}

/** The tab's model. src = {sym, name, bench, status, benchStatus, metrics, rf, window, dividends,
    benchDividends}: status / benchStatus "idle" | "pending" | "ok" | "failed" | "nodata"; metrics =
    computeMetrics() or null; rf = {rate, source}; window = the risk window id; dividends /
    benchDividends = returnsWithDividends of the symbol's / the benchmark's history (absent: true). */
export function perfModel(src = {}){
  const m = src.status === "ok" ? src.metrics : null;
  const bench = String(src.bench || "").toUpperCase(), sym = String(src.sym || "").toUpperCase();
  const withDiv = src.dividends !== false, benchWithDiv = src.benchDividends !== false;
  const retWord = withDiv ? "total return" : "price return";
  const win = RISK_WINDOWS.find(w => w.id === (m?.risk?.window || src.window)) || RISK_WINDOWS[0];
  const notes = [];
  const st = m ? "ok" : (src.status === "ok" ? "nodata" : src.status || "idle");
  if(STATUS_NOTE[st]) notes.push(st === "nodata" ? `Yahoo has no daily history for ${sym}.` : STATUS_NOTE[st]);
  if(m && bench && src.benchStatus !== "ok"){
    if(src.benchStatus === "pending") notes.push(`Loading ${bench}'s history…`);
    else if(src.benchStatus === "nodata") notes.push(`Yahoo has no daily history for the benchmark ${bench}.`);
    else if(src.benchStatus === "failed") notes.push(`${bench}'s history is unavailable right now.`);
  }
  const sub = m ? `${withDiv ? "Total return, dividends reinvested" : "Price return (no dividends in the data)"} · as of ${dayText(m.asOf)} · history from ${dayText(m.first)}` : "";

  const byId = new Map((m?.returns || []).map(r => [r.id, r]));
  const cell = v => pctText(v, { compact: true });        // the table's cells; the tooltip has the whole figure
  const rows = PERIODS.map(p => {
    const r = byId.get(p.id) || {};
    const tip = !m ? "" : r.ret == null ? `${p.label}: n/a (the history starts ${dayText(m.first)})`
      : [`${p.label}: ${dayText(r.start)} → ${dayText(r.end)}`, `${retWord} ${pctText(r.ret)}`,
         p.cagr ? `CAGR ${pctText(r.cagr)}` : null,
         bench ? `${bench} ${pctText(r.bench)}` : null,
         bench && r.excess != null ? `excess ${pctText(r.excess)}` : null].filter(Boolean).join(" · ");
    return {
      id: p.id, label: p.label, tip,
      ret: { text: m ? cell(r.ret) : "", cls: m ? signCls(r.ret) : "" },
      cagr: { text: m ? (p.cagr ? cell(r.cagr) : "") : "", cls: m && p.cagr && r.cagr == null ? "na" : "" },
      bench: { text: m ? cell(r.bench) : "", cls: m ? signCls(r.bench) : "" },
      excess: { text: m ? cell(r.excess) : "", cls: m ? signCls(r.excess) : "" },
    };
  });

  const rk = m?.risk || {}, dd = rk.maxDrawdown, cur = m?.current || {};
  const span = m && rk.start ? `${dayText(rk.start)} → ${dayText(m.asOf)} (${rk.days} trading days)` : "";
  const n = m?.perYear || 252;
  const risk = [
    { id: "vol", label: "Volatility (annualised)", value: m ? pctText(rk.volatility, { digits: 1, sign: false }) : "",
      tip: m ? `Standard deviation of daily log returns × √${n}${span ? ", " + span : ""}` : "" },
    { id: "mdd", label: "Max drawdown", value: m ? pctText(dd ? dd.depth : null, { digits: 1 }) : "", cls: m ? signCls(dd ? dd.depth : null) : "",
      tip: m && dd && dd.peak ? `From the close of ${dayText(dd.peak)} to ${dayText(dd.trough)}` : span },
    { id: "mddDates", label: "Peak → trough", value: m ? (dd && dd.peak ? spanText(dd.peak, dd.trough) : dd ? "none" : NA) : "" },
    { id: "recover", label: "Recovered", value: m ? (dd && dd.peak ? (dd.recovered ? `in ${dd.days} days` : "not yet") : NA) : "",
      tip: m && dd && dd.recovered ? `Back at the peak's close on ${dayText(dd.recovered)}, ${dd.days} calendar days after the trough` : "" },
    { id: "fromHigh", label: "From all-time high", value: m ? pctText(cur.fromHigh ? cur.fromHigh.value : null, { digits: 1 }) : "",
      cls: m ? signCls(cur.fromHigh ? cur.fromHigh.value : null) : "",
      tip: m && cur.fromHigh ? `Highest dividend-adjusted close: ${dayText(cur.fromHigh.high)}` : "" },
    { id: "from52", label: "From 52-week high", value: m ? pctText(cur.from52w ? cur.from52w.value : null, { digits: 1 }) : "",
      cls: m ? signCls(cur.from52w ? cur.from52w.value : null) : "",
      tip: m && cur.from52w ? `Highest dividend-adjusted close in the last 52 weeks: ${dayText(cur.from52w.high)}` : "" },
    { id: "sharpe", label: "Sharpe ratio", value: m ? numText(rk.sharpe) : "", tip: m ? `Annualised mean daily excess return ÷ its standard deviation (${rfText(src.rf) || "risk-free rate 4.00%"})` : "" },
    { id: "sortino", label: "Sortino ratio", value: m ? numText(rk.sortino) : "", tip: m ? "As Sharpe, over the downside deviation (the days below the risk-free rate)" : "" },
    { id: "best", label: "Best day", value: m ? (rk.best ? `${pctText(rk.best.r)} · ${dayText(rk.best.t)}` : NA) : "", cls: m && rk.best ? "up" : "" },
    { id: "worst", label: "Worst day", value: m ? (rk.worst ? `${pctText(rk.worst.r)} · ${dayText(rk.worst.t)}` : NA) : "", cls: m && rk.worst ? "down" : "" },
  ];

  const v = m?.vs || null;
  const vsRows = [
    { id: "beta", label: "Beta", value: m ? numText(v?.beta) : "", tip: m && v ? `On ${v.days} aligned daily returns` : "" },
    { id: "corr", label: "Correlation", value: m ? numText(v?.corr) : "" },
    { id: "up", label: "Up capture", value: m ? pctText(v?.up, { digits: 1, sign: false }) : "",
      tip: m ? `The symbol's mean daily return on ${bench}'s up days, as a share of ${bench}'s` : "" },
    { id: "down", label: "Down capture", value: m ? pctText(v?.down, { digits: 1, sign: false }) : "",
      tip: m ? `The same on ${bench}'s down days (under 100% falls less)` : "" },
  ];

  const tr = m?.trend || {};
  const cross = tr.cross;
  const crossText = !m ? "" : !cross ? NA
    : `${cross.state === "golden" ? "Golden" : "Death"} ${cross.since ? "since " + dayText(cross.since) : "since before " + dayText(cross.from)}`;
  const trend = [
    { id: "vs50", label: "vs 50-day average", value: m ? pctText(tr.vs50) : "", cls: m ? signCls(tr.vs50) : "",
      tip: m && fin(tr.sma50) ? `50-day average ${fmtNum(tr.sma50, 2)}` : "" },
    { id: "vs200", label: "vs 200-day average", value: m ? pctText(tr.vs200) : "", cls: m ? signCls(tr.vs200) : "",
      tip: m && fin(tr.sma200) ? `200-day average ${fmtNum(tr.sma200, 2)}` : "" },
    { id: "atr", label: "ATR 14 (% of price)", value: m ? pctText(tr.atrPct, { sign: false }) : "" },
    { id: "rsi", label: "RSI 14", value: m ? (fin(tr.rsi) ? tr.rsi.toFixed(1) : NA) : "" },
    { id: "cross", label: "50/200-day cross", value: crossText, cls: m && cross ? (cross.state === "golden" ? "up" : "down") : "",
      tip: m && cross ? (cross.state === "golden" ? "The 50-day average is above the 200-day average" : "The 50-day average is below the 200-day average")
        + (cross.since ? `; they crossed on ${dayText(cross.since)}` : `; no cross since the averages begin (${dayText(cross.from)})`) : "" },
  ];
  // every missing figure reads n/a in the quiet style
  for(const r of [...risk, ...vsRows, ...trend]) if(r.value === NA) r.cls = "na";

  const points = m ? m.drawdown : [];
  return {
    sym, bench, window: win.id, windowLabel: win.label, status: st, notes, sub,
    returns: { benchLabel: bench || "Bench", rows,
               caption: `${withDiv ? "Total" : "Price"} returns of ${sym} by period, with ${bench}'s over the same dates and the difference`,
               benchTip: `${bench}'s ${benchWithDiv ? "total return (dividends reinvested)" : "price return"} over the same dates` },
    risk, riskTitle: `Risk (${win.label})`, rf: rfText(src.rf),
    vs: { title: `Versus ${bench || "benchmark"} (${win.label})`, rows: vsRows },
    trend, trendTitle: "Trend (prices as traded)",
    drawdown: { title: `Drawdown (${win.label})`, points,
                empty: m && !points.length ? `n/a: the history starts ${dayText(m.first)}, inside the ${win.label} window` : "" },
  };
}
