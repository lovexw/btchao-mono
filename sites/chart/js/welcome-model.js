/* ---------------- item 52: the first-run welcome and the guest edition (pure) ----------------
   The edition comes from /api/health ("owner" | "guest"; the guest build writes edition.txt).
   The welcome's own state is one setting of the saved document, settings.welcome:
     absent     never shown (an owner's existing data: it stays closed unless asked for)
     "pending"  a start with no saved data marked it: it opens at every start until closed
     "done"     closed once (any step's close, or Done): it opens again only from Settings > About
   A guest edition shows it at every start until it is closed, whatever its data. */
export const WELCOME_SETTING = "welcome";
export const WELCOME_STATES = ["pending", "done"];

/** The guest edition's default watchlist: the generic seed list (index ETFs, the largest US stocks,
    the two largest coins). The owner's edition keeps state.js DEFAULT_WATCH, whose futures, FX and
    rates are the owner's own instruments. */
export const GUEST_WATCH = Object.freeze(["BTC-USD", "ETH-USD", "SOL-USD", "IBIT", "MSTR", "COIN", "QQQ", "SPY", "GLD", "^TNX"]);

export const isGuest = info => !!info && typeof info === "object" && info.edition === "guest";

/** The stored state of the welcome (anything else reads as absent). */
export function welcomeState(doc){
  const v = doc && doc.settings && typeof doc.settings === "object" ? doc.settings[WELCOME_SETTING] : undefined;
  return WELCOME_STATES.includes(v) ? v : null;
}

/** Does the welcome open by itself at this start? `fresh`: the start found no saved data anywhere. */
export function welcomeDue({ state = null, fresh = false, guest = false } = {}){
  if(state === "done") return false;
  return state === "pending" || !!fresh || !!guest;
}

/** A start with no saved data: what the document gets before the app reads it (mutates `doc`).
    Marks the welcome pending, and a guest's untouched default list becomes the generic seed list.
    -> the setting keys changed ([] when nothing was). */
export function prepareFreshDoc(doc, { fresh = false, guest = false, defaultWatch = null } = {}){
  if(!doc || typeof doc !== "object" || !fresh) return [];
  const out = [];
  if(!doc.settings || typeof doc.settings !== "object") doc.settings = {};
  if(welcomeState(doc) == null){ doc.settings[WELCOME_SETTING] = "pending"; out.push(WELCOME_SETTING); }
  const lists = Array.isArray(doc.watchlists) ? doc.watchlists : [];
  const sec = lists.length === 1 && Array.isArray(lists[0].sections) && lists[0].sections.length === 1 ? lists[0].sections[0] : null;
  const untouched = sec && Array.isArray(sec.symbols) && Array.isArray(defaultWatch)
    && sec.symbols.length === defaultWatch.length && sec.symbols.every((s, i) => s === defaultWatch[i]);
  if(guest && untouched){ sec.symbols = [...GUEST_WATCH]; out.push("watchlists"); }
  return out;
}

/** The three steps (plan 52): what ChartDesk is and where its data comes from; optional keys
    ("Skip, I'll do this later" is the primary button); the desktop app (item 53). */
export const WELCOME_STEPS = Object.freeze([
  { id: "about", title: "欢迎使用 ChartDesk 看盘台",
    lines: ["btchao.com 在线版：免注册、免安装，打开就能看行情和划线。自选、画线、组合与笔记只保存在当前浏览器里。",
            "行情来自 Yahoo Finance 的免费接口（部分交易所延迟 15 分钟）；BTC 等加密货币的逐笔成交来自 Coinbase，宏观数据来自 FRED。",
            "支持 29 种技术指标、18 种划线工具、四图联动与 200 条条件提醒。仅供学习研究，不构成投资建议。"],
    primary: "下一步", secondary: null },
  { id: "tips", title: "几个上手指引",
    lines: ["改标的：点左上角的 BTC-USD，或直接键盘输入代码（BTC-USD、IBIT、MSTR、SPY、GC=F…）。",
            "画线：左侧工具栏有斜线、水平线、斐波那契、矩形、做多/做空仓位等；右侧栏切换自选、选股、组合、提醒与笔记。",
            "刚打开时默认是 BTC-USD 日线，自选列表也是比特币相关标的，都可以在自选里直接改。"],
    primary: "开始使用", secondary: "上一步" },
]);

/** The step after `i` in direction `dir` (+1 / -1), or null past either end. */
export function stepAfter(i, dir){
  const n = i + (dir < 0 ? -1 : 1);
  return n >= 0 && n < WELCOME_STEPS.length ? n : null;
}
