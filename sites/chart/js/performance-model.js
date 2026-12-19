/* ---------------- the Performance tab's words and figures (item 14), pure: no DOM ----------------
   perfModel(src) turns js/metrics.js computeMetrics()'s figures into what the tab shows: the
   returns table (period, total return, CAGR, the benchmark's return and the excess), the risk,
   benchmark and trend rows, the drawdown chart's points and the notes. Every missing figure is
   "n/a" (NA), never 0. Every string reaches the page as text (performance.js uses textContent). */
import { fmtDay, fmtNum } from "./format.js";
import { dayNum, PERIODS, RISK_WINDOWS } from "./metrics.js";

export const NA = "不适用";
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
  irx: "13 周期国库券（^IRX）",
  "irx-fallback": "备用：^IRX 不可用",
  fixed: "fixed",
  zero: "none",
};
/** The risk-free line under the risk rows. */
export function rfText(rf){
  if(!rf || !fin(rf.rate)) return "";
  return `无风险利率 ${pctText(rf.rate, { sign: false })} · ${RF_SOURCES[rf.source] || rf.source || ""}`;
}

const STATUS_NOTE = {
  idle: "",
  pending: "正在加载全部日线历史…",
  failed: "日线历史暂时不可用，ChartDesk 会在一分钟后重试。",
  nodata: "Yahoo 没有该标的的日线历史。",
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
  if(STATUS_NOTE[st]) notes.push(st === "nodata" ? `Yahoo 没有以下标的的日线历史：${sym}.` : STATUS_NOTE[st]);
  if(m && bench && src.benchStatus !== "ok"){
    if(src.benchStatus === "pending") notes.push(`正在加载 ${bench} 的历史…`);
    else if(src.benchStatus === "nodata") notes.push(`Yahoo 没有基准的日线历史：${bench}.`);
    else if(src.benchStatus === "failed") notes.push(`${bench} 的历史暂时无法获取。`);
  }
  const sub = m ? `${withDiv ? "总回报（股息再投资）" : "价格回报（不含股息）"} · 截至 ${dayText(m.asOf)} · 历史起始 ${dayText(m.first)}` : "";

  const byId = new Map((m?.returns || []).map(r => [r.id, r]));
  const cell = v => pctText(v, { compact: true });        // the table's cells; the tooltip has the whole figure
  const rows = PERIODS.map(p => {
    const r = byId.get(p.id) || {};
    const tip = !m ? "" : r.ret == null ? `${p.label}：不适用（历史始于 ${dayText(m.first)})`
      : [`${p.label}: ${dayText(r.start)} → ${dayText(r.end)}`, `${retWord} ${pctText(r.ret)}`,
         p.cagr ? `年化收益 ${pctText(r.cagr)}` : null,
         bench ? `${bench} ${pctText(r.bench)}` : null,
         bench && r.excess != null ? `超额 ${pctText(r.excess)}` : null].filter(Boolean).join(" · ");
    return {
      id: p.id, label: p.label, tip,
      ret: { text: m ? cell(r.ret) : "", cls: m ? signCls(r.ret) : "" },
      cagr: { text: m ? (p.cagr ? cell(r.cagr) : "") : "", cls: m && p.cagr && r.cagr == null ? "na" : "" },
      bench: { text: m ? cell(r.bench) : "", cls: m ? signCls(r.bench) : "" },
      excess: { text: m ? cell(r.excess) : "", cls: m ? signCls(r.excess) : "" },
    };
  });

  const rk = m?.risk || {}, dd = rk.maxDrawdown, cur = m?.current || {};
  const span = m && rk.start ? `${dayText(rk.start)} → ${dayText(m.asOf)} (${rk.days} 个交易日）` : "";
  const n = m?.perYear || 252;
  const risk = [
    { id: "vol", label: "波动率（年化）", value: m ? pctText(rk.volatility, { digits: 1, sign: false }) : "",
      tip: m ? `日对数收益率标准差 × √${n}${span ? ", " + span : ""}` : "" },
    { id: "mdd", label: "最大回撤", value: m ? pctText(dd ? dd.depth : null, { digits: 1 }) : "", cls: m ? signCls(dd ? dd.depth : null) : "",
      tip: m && dd && dd.peak ? `自收盘 ${dayText(dd.peak)} 至 ${dayText(dd.trough)}` : span },
    { id: "mddDates", label: "峰值 → 谷底", value: m ? (dd && dd.peak ? spanText(dd.peak, dd.trough) : dd ? "无" : NA) : "" },
    { id: "recover", label: "已修复", value: m ? (dd && dd.peak ? (dd.recovered ? `${dd.days} 天后` : "尚未") : NA) : "",
      tip: m && dd && dd.recovered ? `回到前高收盘 ${dayText(dd.recovered)}, ${dd.days} 个自然日后（自谷底）` : "" },
    { id: "fromHigh", label: "距历史高点", value: m ? pctText(cur.fromHigh ? cur.fromHigh.value : null, { digits: 1 }) : "",
      cls: m ? signCls(cur.fromHigh ? cur.fromHigh.value : null) : "",
      tip: m && cur.fromHigh ? `最高股息调整收盘：${dayText(cur.fromHigh.high)}` : "" },
    { id: "from52", label: "距 52 周高点", value: m ? pctText(cur.from52w ? cur.from52w.value : null, { digits: 1 }) : "",
      cls: m ? signCls(cur.from52w ? cur.from52w.value : null) : "",
      tip: m && cur.from52w ? `近 52 周最高股息调整收盘：${dayText(cur.from52w.high)}` : "" },
    { id: "sharpe", label: "夏普比率", value: m ? numText(rk.sharpe) : "", tip: m ? `年化日均超额收益 ÷ 其标准差（${rfText(src.rf) || "risk-free rate 4.00%"})` : "" },
    { id: "sortino", label: "索提诺比率", value: m ? numText(rk.sortino) : "", tip: m ? "类似夏普比率，但以下行偏差（低于无风险利率的交易日）计算" : "" },
    { id: "best", label: "最佳单日", value: m ? (rk.best ? `${pctText(rk.best.r)} · ${dayText(rk.best.t)}` : NA) : "", cls: m && rk.best ? "up" : "" },
    { id: "worst", label: "最差单日", value: m ? (rk.worst ? `${pctText(rk.worst.r)} · ${dayText(rk.worst.t)}` : NA) : "", cls: m && rk.worst ? "down" : "" },
  ];

  const v = m?.vs || null;
  const vsRows = [
    { id: "beta", label: "Beta", value: m ? numText(v?.beta) : "", tip: m && v ? `在 ${v.days} 个对齐交易日` : "" },
    { id: "corr", label: "相关性", value: m ? numText(v?.corr) : "" },
    { id: "up", label: "上涨捕获率", value: m ? pctText(v?.up, { digits: 1, sign: false }) : "",
      tip: m ? `该标的在 ${bench} 上涨日的平均日回报，占 ${bench}'s` : "" },
    { id: "down", label: "下跌捕获率", value: m ? pctText(v?.down, { digits: 1, sign: false }) : "",
      tip: m ? `同一指标在 ${bench} 下跌日的同一指标（低于 100% 表示跌得较少）` : "" },
  ];

  const tr = m?.trend || {};
  const cross = tr.cross;
  const crossText = !m ? "" : !cross ? NA
    : `${cross.state === "golden" ? "金叉" : "死叉"} ${cross.since ? "始于 " + dayText(cross.since) : "早于 " + dayText(cross.from)}`;
  const trend = [
    { id: "vs50", label: "相对 50 日均线", value: m ? pctText(tr.vs50) : "", cls: m ? signCls(tr.vs50) : "",
      tip: m && fin(tr.sma50) ? `50 日均线 ${fmtNum(tr.sma50, 2)}` : "" },
    { id: "vs200", label: "相对 200 日均线", value: m ? pctText(tr.vs200) : "", cls: m ? signCls(tr.vs200) : "",
      tip: m && fin(tr.sma200) ? `200 日均线 ${fmtNum(tr.sma200, 2)}` : "" },
    { id: "atr", label: "ATR 14（占价格 %）", value: m ? pctText(tr.atrPct, { sign: false }) : "" },
    { id: "rsi", label: "RSI 14", value: m ? (fin(tr.rsi) ? tr.rsi.toFixed(1) : NA) : "" },
    { id: "cross", label: "50/200 日均线交叉", value: crossText, cls: m && cross ? (cross.state === "golden" ? "up" : "down") : "",
      tip: m && cross ? (cross.state === "golden" ? "50 日均线在 200 日均线上方" : "50 日均线在 200 日均线下方")
        + (cross.since ? `；交叉日期 ${dayText(cross.since)}` : `；均线起始以来未交叉（${dayText(cross.from)})`) : "" },
  ];
  // every missing figure reads n/a in the quiet style
  for(const r of [...risk, ...vsRows, ...trend]) if(r.value === NA) r.cls = "na";

  const points = m ? m.drawdown : [];
  return {
    sym, bench, window: win.id, windowLabel: win.label, status: st, notes, sub,
    returns: { benchLabel: bench || "基准", rows,
               caption: `${withDiv ? "总回报" : "价格回报"}收益率：${sym}，按周期，对比 ${bench} 在相同日期的表现及差值`,
               benchTip: `${bench}'s ${benchWithDiv ? "total return (dividends reinvested)" : "price return"}（相同日期）` },
    risk, riskTitle: `风险（${win.label})`, rf: rfText(src.rf),
    vs: { title: `对比 ${bench || "benchmark"} (${win.label})`, rows: vsRows },
    trend, trendTitle: "趋势（按未复权价格）",
    drawdown: { title: `回撤（${win.label})`, points,
                empty: m && !points.length ? `不适用：历史始于 ${dayText(m.first)}，位于 ${win.label} 窗口内` : "" },
  };
}
