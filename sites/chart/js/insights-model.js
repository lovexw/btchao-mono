/* ---------------- item 23: technical outlook, auto levels, analyst targets (pure) ----------------
   Two sources the app already reaches:
   - /api/insights (Yahoo's ws/insights, reduced by the server to instrumentInfo's four parts):
     Trading Central's technical outlook per term (`technicalEvents.shortTerm/midTerm/longTerm`:
     "up" | "down" | "NONE"; checked live 2026-11-22: AAPL down / down / NONE, MSFT down / down / up),
     its key levels (`keyTechnicals.support/resistance/stopLoss`), its valuation (`valuation.
     description` "Overvalued" | "Near Fair Value" | ..., `discount` "8%", `relativeValue`
     "Premium" | "Discount" | null) and Argus Research's rating (`recommendation.rating` "BUY",
     `targetPrice`). Stocks and ETFs have them (SPY: outlook and levels only); BTC-USD, ^GSPC, GC=F,
     EURUSD=X and an unknown symbol answer 200 with every part null.
   - the quoteSummary's financialData (asked once per symbol by the key-stats strip anyway):
     the analysts' targetLowPrice / targetMeanPrice / targetHighPrice.
   This module turns them into the Details tab's badge group (outlookModel) and the chart's dashed
   price lines (chartLevels), and holds the request rules (insightsWanted, insightsDue). */
import { fmtPrice } from "./format.js";

/** The server keeps an answer 6 h (server/api.py TTL_INSIGHTS); counted here from its arrival. */
export const INSIGHTS_MAX_AGE = 6 * 3600 * 1000;
/** A failed request (5xx, 408, 429, no answer, a copy served stale) is asked again after this. */
export const RETRY_MS = 60000;
/** A new symbol is asked for once it has stayed on screen this long (as the strip's summary). */
export const SETTLE_MS = 400;
/** The instrument kinds Yahoo has insights for (keystats-model.js instrumentKind): the others
    (crypto, index, futures, FX) answer empty, so they are never asked. */
export const INSIGHT_KINDS = ["equity", "etf", "fund"];
export const DISCLAIMER = "第三方观点，不构成建议。";
/** The Indicators menu's tooltips for the two toggles (toolbar.js). */
export const LEVEL_TIPS = {
  levels: "Trading Central 给出的该股票或 ETF 的支撑位、阻力位与止损位，以灰色虚线表示。" + DISCLAIMER,
  targets: "分析师对该股票的目标价下限、均值与上限（Yahoo），以灰色虚线表示。" + DISCLAIMER,
};

const fin = v => typeof v === "number" && Number.isFinite(v);
const str = v => typeof v === "string" && v.trim() ? v.trim() : null;
const pos = v => fin(v) && v > 0 ? v : null;
const obj = v => v && typeof v === "object" && !Array.isArray(v) ? v : null;
/** "Near Fair Value" -> "Near fair value"; "STRONG_BUY" -> "Strong buy". */
const sentence = s => { const t = String(s).replace(/_/g, " ").trim().toLowerCase(); return t ? t[0].toUpperCase() + t.slice(1) : t; };

/** The three terms (the answer's field names). Their horizons are Trading Central's and are not in
    the answer (Yahoo's quote page no longer shows them either, checked 2026-11-22), so none is stated. */
export const TERMS = [
  { id: "short", key: "shortTerm", label: "短期", long: "短期" },
  { id: "mid",   key: "midTerm",   label: "中期",   long: "中期" },
  { id: "long",  key: "longTerm",  label: "长期",  long: "长期" },
];
const DIR_WORD = { up: "up", down: "down", neutral: "neutral" };

/** One term's value as "up" | "down" | "neutral" (Yahoo's "NONE", "neutral", anything else), or
    null when there is no value at all. "Bullish" / "Bearish" (Yahoo's older wording) count too. */
export function direction(v){
  const s = str(v);
  if(s == null) return null;
  const l = s.toLowerCase();
  if(/^(up|bull)/.test(l)) return "up";
  if(/^(down|bear)/.test(l)) return "down";
  return "neutral";
}
/** The valuation's percentage as text: "8%" as it comes, a number as "8%", else null. */
function pctText(v){
  if(fin(v)) return `${Math.round(v * 10) / 10}%`;
  const s = str(v);
  return s && /^[+-]?\d+(\.\d+)?\s*%$/.test(s) ? s.replace(/\s+/g, "") : null;
}

/** The /api/insights answer as {outlook, levels, valuation, rating} (each null when Yahoo has
    none), or null when it has none of them (the symbol "has no insights"). */
export function parseInsights(data){
  const ii = obj(obj(data)?.instrumentInfo);
  if(!ii) return null;
  const te = obj(ii.technicalEvents), kt = obj(ii.keyTechnicals), va = obj(ii.valuation), rc = obj(ii.recommendation);
  let outlook = null;
  if(te){
    const dirs = TERMS.map(t => direction(te[t.key]));
    // a term without a value reads as neutral beside the others (no signal); none at all: no outlook
    if(dirs.some(d => d)) outlook = { provider: str(te.provider), terms: TERMS.map((t, i) => ({ id: t.id, dir: dirs[i] || "neutral" })) };
  }
  let levels = null;
  if(kt){
    const l = { support: pos(kt.support), resistance: pos(kt.resistance), stopLoss: pos(kt.stopLoss) };
    if(l.support != null || l.resistance != null || l.stopLoss != null) levels = { provider: str(kt.provider), ...l };
  }
  let valuation = null;
  if(va && str(va.description)){
    valuation = { provider: str(va.provider), description: str(va.description), discount: pctText(va.discount),
                  relative: str(va.relativeValue) };
  }
  let rating = null;
  if(rc){
    const word = str(rc.rating), target = pos(rc.targetPrice);
    if(word || target != null) rating = { provider: str(rc.provider), rating: word, target };
  }
  return outlook || levels || valuation || rating ? { outlook, levels, valuation, rating } : null;
}

/** "Overvalued, 8% premium" / "Undervalued, 12% discount" / "Near fair value". */
export function valuationText(v){
  if(!v || !v.description) return null;
  const base = sentence(v.description);
  return v.discount && v.relative ? `${base}, ${v.discount} ${v.relative.toLowerCase()}` : base;
}

const ARROWS = {
  up: '<svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="M6 1.5 10.5 7H7.5v3.5h-3V7H1.5z" fill="currentColor"></path></svg>',
  down: '<svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="M6 10.5 1.5 5h3V1.5h3V5h3z" fill="currentColor"></path></svg>',
  neutral: '<svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="M10.5 6 5 10.5v-3H1.5v-3H5v-3z" fill="currentColor"></path></svg>',
};
/** The arrow of a direction (constant markup; no network text). */
export const arrowSvg = dir => ARROWS[dir] || ARROWS.neutral;

/** The Details tab's badge group for parsed insights `p` (parseInsights), or null (nothing shown):
    {badges: [{id, label, dir, sr, tip}], rows: [{id, label, value, tip}], source, note}. `prec` is
    the symbol's price precision (format.js pricePrec). */
export function outlookModel(p, prec){
  if(!p) return null;
  const P = v => fmtPrice(v, prec);
  const tc = p.outlook?.provider || p.levels?.provider || p.valuation?.provider || "Trading Central";
  const badges = (p.outlook?.terms || []).map(t => {
    const term = TERMS.find(x => x.id === t.id);
    const word = DIR_WORD[t.dir] || "neutral";
    return { id: t.id, label: term.label, dir: t.dir, sr: ` 期限展望：${word}`,
             tip: `${term.long}展望：${word}${t.dir === "neutral" ? "（无明确信号）" : ""} · ${p.outlook.provider || tc}` };
  });
  const rows = [];
  const vt = valuationText(p.valuation);
  if(vt){
    const raw = [p.valuation.description, p.valuation.discount, p.valuation.relative].filter(Boolean).join(", ");
    rows.push({ id: "valuation", label: "估值", value: vt, tip: `${p.valuation.provider || tc}: ${raw}` });
  }
  const lv = p.levels;
  if(lv){
    const tip = `${lv.provider || tc} 给出的关键技术位。可在“指标 › 自动关键位”中画到图表上。`;
    if(lv.support != null) rows.push({ id: "support", label: "支撑位", value: P(lv.support), tip });
    if(lv.resistance != null) rows.push({ id: "resistance", label: "阻力位", value: P(lv.resistance), tip });
    if(lv.stopLoss != null) rows.push({ id: "stop", label: "止损位", value: P(lv.stopLoss), tip });
  }
  const rt = p.rating;
  if(rt){
    const value = [rt.rating ? sentence(rt.rating) : null, rt.target != null ? `目标价 ${P(rt.target)}` : null].filter(Boolean).join(" · ");
    rows.push({ id: "rating", label: rt.provider || "分析师评级", value,
                tip: `${rt.provider || "分析师"}评级${rt.target != null ? "与目标价" : ""}` });
  }
  if(!badges.length && !rows.length) return null;
  // the providers named, in the order their figures are shown
  const named = [];
  if(p.outlook || p.levels || p.valuation) named.push(tc);
  if(rt && rt.provider && !named.includes(rt.provider)) named.push(rt.provider);
  return { badges, rows, source: named.length ? `来源：${named.join(", ")}.` : "", note: DISCLAIMER };
}

/** The chart's third-party lines: Auto levels (insights `p`.levels, while `levelsOn`) and Analyst
    targets (the summary's financialData, while `targetsOn`; give it only for a stock): [{key,
    price, title, group: "levels" | "targets"}], in that order; missing figures are left out. */
export function chartLevels({ insights = null, summary = null, levelsOn = false, targetsOn = false } = {}){
  const out = [];
  const lv = levelsOn ? insights?.levels : null;
  if(lv){
    if(lv.support != null) out.push({ key: "support", price: lv.support, title: "支撑位", group: "levels" });
    if(lv.resistance != null) out.push({ key: "resistance", price: lv.resistance, title: "阻力位", group: "levels" });
    if(lv.stopLoss != null) out.push({ key: "stop", price: lv.stopLoss, title: "止损位", group: "levels" });
  }
  const fd = targetsOn ? obj(obj(summary)?.financialData) : null;
  if(fd){
    const t = [["tlow", fd.targetLowPrice, "目标价下限"], ["tmean", fd.targetMeanPrice, "目标价均值"], ["thigh", fd.targetHighPrice, "目标价上限"]];
    for(const [key, v, title] of t) if(pos(v) != null) out.push({ key, price: v, title, group: "targets" });
  }
  return out;
}

/** Is /api/insights worth asking for this symbol now? A stock, ETF or fund (not a ratio), while the
    Details tab is shown or Auto levels is on. */
export function insightsWanted({ kind, ratio = false, detailsShown = false, levelsOn = false } = {}){
  return !ratio && INSIGHT_KINDS.includes(kind) && (!!detailsShown || !!levelsOn);
}
/** Is the held entry ({data, at, tried, status: "ok" | "none" | "failed" | null, inflight}) due
    for another request at `now` (ms)? None held: yes. A failure: RETRY_MS after the try. An answer
    (insights or none): INSIGHTS_MAX_AGE after it arrived. Never while one is out. */
export function insightsDue(e, now){
  if(!e) return true;
  if(e.inflight) return false;
  if(e.status === "failed") return now - (e.tried ?? -Infinity) >= RETRY_MS;
  if(e.status !== "ok" && e.status !== "none") return true;          // asked, never answered (aborted)
  return now - (e.at ?? -Infinity) >= INSIGHTS_MAX_AGE;
}
