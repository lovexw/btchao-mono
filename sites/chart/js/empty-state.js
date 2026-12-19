/* ---------------- empty states: one helper for every list that can be empty (item 45) ----------------
   A list with nothing in it shows a short title, one line of guidance and, where there is one, the
   action that fills it, all in the same style (app.css .empty-state). Later items mount theirs
   with the same call and take their words from EMPTY_STATES (add an entry, or adjust one to the
   finished UI):
     mountEmptyState(host, "alerts", { action: () => openAlertDialog() })   // shows it in `host`
     clearEmptyState(host)                                                  // the list has rows again
   The text goes in as text (never HTML), so a value from the network or the user (a search query)
   is safe in `vars`. `host` keeps its own children; the empty state is one extra child, re-used. */
import { $ } from "./dom.js";

/** id -> {title, text, action?}: `{q}`, `{sym}` in them are filled from `vars`.
    watchlist and search exist now (js/watchlist.js, js/search.js); the others are for the items
    that build those lists: drawings (item 37's object list), alerts (30), transactions (28). News (21) is in use: news, newsWatch, newsWatchEmpty, newsRatio (js/news.js). */
export const EMPTY_STATES = Object.freeze({
  watchlist:    { title: "你的自选还是空的", text: "添加你关注的标的，这里会显示每个标的的价格与当日涨跌。", action: "添加标的" },
  // item 32 fix round 1: a flat list whose every row the flag filter (List options > Show) hides
  watchFiltered: { title: "该列表中没有标记为{flag}的标的", text: "当前仅显示标记为{flag}的标的；可在标的的菜单中标记，或显示全部。",
                  action: "显示全部" },
  searchSet:    { title: "没有匹配“{q}”的结果", text: "按回车仍以 {sym} 作为标的打开，或试试公司名称。" },
  searchAdd:    { title: "没有匹配“{q}”的结果", text: "按回车仍将 {sym} 加入自选，或试试公司名称。" },
  searchFailed: { title: "搜索服务无响应", text: "按回车直接以 {sym} 作为标的打开，或稍后再试。" },
  searchFailedAdd: { title: "搜索服务无响应", text: "按回车仍将 {sym} 加入自选，或稍后再试。" },
  // item 20: the search in compare mode ("+ Compare")
  searchCompare: { title: "没有匹配“{q}”的结果", text: "按回车仍对比 {sym}，或试试公司名称。" },
  searchFailedCompare: { title: "搜索服务无响应", text: "按回车仍对比 {sym}，或稍后再试。" },
  // item 37: the Drawings tab (js/draw-ui.js), the object list of the chart's symbol
  drawings:     { title: "{sym} 暂无画线", text: "在左侧工具栏选择趋势线或价格线，然后在图表上点击（Alt+T、Alt+H）。",
                  action: "画一条趋势线" },
  // item 30: the Alerts tab (js/alerts.js); also Alt+click or right-click on the chart, or a row's bell
  alerts:       { title: "还没有提醒", text: "创建一条提醒，在价格或指标穿越水平时通知你；按住 Alt 点击图表即可快速创建。",
                  action: "创建提醒" },
  transactions: { title: "暂无交易记录", text: "添加一笔买入或卖出，或导入券商导出的 CSV。", action: "添加交易" },
  // item 28: the Portfolio tab's other lists, the Holdings watchlist and its search mode
  positions:    { title: "暂无持仓", text: "买入的股份已全部卖出，下方交易记录仍会保留。" },
  holdings:     { title: "暂无持仓", text: "该列表跟随你的持仓；请在「组合」标签添加买入记录。", action: "打开「组合」标签" },
  // item 29: the Portfolio tab's Dividend income section before there is any transaction
  dividends:    { title: "暂无股息收入", text: "你持仓的股息会显示在这里：年度股息收入、派息月份与除息日。" },
  searchTx:     { title: "没有匹配“{q}”的结果", text: "按回车仍以 {sym} 作为标的，或试试公司名称。" },
  searchFailedTx: { title: "搜索服务无响应", text: "按回车仍以 {sym} 作为标的，或稍后再试。" },
  // item 34: the Notes tab (js/notes.js): no entries for the chart symbol, none at all, none that match the search
  notes:        { title: "{sym} 暂无笔记", text: "记下你的判断或提醒；每条笔记都会保留写下时的价格。",
                  action: "写笔记" },
  journal:      { title: "你的笔记还是空的", text: "为任意标的写的笔记都会显示在这里，最新的在前；可用「文字笔记」工具把笔记固定到某根K线。",
                  action: "写第一条" },
  journalSearch: { title: "没有匹配“{q}”的条目", text: "搜索会同时匹配标的、条目与笔记中的每个词。", action: "清除搜索" },
  // item 21: the News tab (js/news.js): the chart symbol's headlines, or the watchlist's merged
  news:         { title: "{sym} 暂无新闻", text: "Yahoo Finance 暂无该标的的近期新闻，有更新时会自动补上。",
                  action: "查看自选新闻" },
  newsWatch:    { title: "自选没有新闻", text: "Yahoo Finance 暂无前 {n} 个标的的近期新闻，有更新时会自动补上。" },
  newsWatchEmpty: { title: "你的自选还是空的", text: "自选新闻汇总前 15 个标的的标题；添加标的后会显示在这里。",
                  action: "查看 {sym} 的新闻" },
  newsRatio:    { title: "比值图没有新闻", text: "{sym} 是两个标的的比值，请打开其中一个，或查看自选新闻。",
                  action: "查看自选新闻" },
  newsFred:     { title: "FRED 序列没有新闻", text: "{sym} 是一组数据序列，请改看自选新闻。",
                  action: "查看自选新闻" },
  // item 25: the Performance tab on a FRED series; the Macro tab with nothing to show
  perfFred:     { title: "FRED 序列没有回报数据", text: "{sym} 是一组数值序列，不是价格：没有收益率、回撤或贝塔。" },
  macro:        { title: "宏观数据不可用", text: "FRED（圣路易斯联储）或 ChartDesk 服务未响应，一分钟后重试。",
                  action: "重试" },
  // item 22: the Markets tab (js/markets.js): one of Yahoo's movers lists answered empty
  movers:       { title: "{list} 目前没有内容", text: "Yahoo Finance 返回了空列表，下次刷新时会重新获取。",
                  action: "立即刷新" },
  // item 33: the Calendar tab (js/calendar.js): nothing in the window, every kind filtered out, no holdings, no symbols
  calendar:     { title: "未来 {n} 天内没有事件", text: "这些标的暂无已知的财报或股息日期，公布后会显示在这里。" },
  calendarKind: { title: "未来 {n} 天内没有{kind}", text: "另一类已被筛选掉；两类都打开即可看到所有日期。", action: "显示全部事件" },
  calendarOff:  { title: "财报与股息显示均已关闭", text: "打开上方的某一类，或显示全部事件。", action: "显示全部事件" },
  calendarHeld: { title: "暂无持仓", text: "在「组合」标签添加买入记录，这里会显示买入日期与可获股息。",
                  action: "打开「组合」标签" },
  calendarNone: { title: "你的自选列表还是空的", text: "你关注的标的的财报与股息日期会显示在这里。", action: "打开自选" },
});

const fill = (s, vars) => String(s ?? "").replace(/\{(\w+)\}/g, (m, k) => vars && vars[k] != null ? String(vars[k]) : m);
/** The words of empty state `id` (or a spec object {title, text, action}) with `vars` filled in:
    {id, title, text, action: label | null}. Pure. */
export function emptyStateModel(id, vars = {}){
  const spec = typeof id === "string" ? EMPTY_STATES[id] : id;
  if(!spec) throw new Error("empty state: unknown id " + id);
  return { id: typeof id === "string" ? id : spec.id ?? null, title: fill(spec.title, vars), text: fill(spec.text, vars),
           action: spec.action ? fill(spec.action, vars) : null };
}

const ICON = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M8 13h8M8 16h5"/></svg>';
/** Show empty state `id` in `host` (an element or a selector): `opts.vars` fill its words,
    `opts.action` is the function its button runs (no function: no button), `opts.compact` a
    smaller version (inside a short list). Re-uses the one it showed before. -> the element, or
    null when `host` is not on the page. */
export function mountEmptyState(host, id, { vars = {}, action = null, compact = false } = {}){
  const h = typeof host === "string" ? $(host) : host;
  if(!h) return null;
  const m = emptyStateModel(id, vars);
  let el = h.querySelector(".empty-state");
  if(!el){
    el = document.createElement("div");
    el.className = "empty-state";
    el.innerHTML = `<span class="es-ic">${ICON}</span><p class="es-title"></p><p class="es-text"></p><button class="btn es-act" type="button"></button>`;
    el.querySelector(".es-act").addEventListener("click", () => { const f = el._action; if(typeof f === "function") f(); });
    h.append(el);
  }
  if(el.dataset.id !== String(m.id)) el.dataset.id = String(m.id);
  el.classList.toggle("compact", !!compact);
  const set = (sel, t) => { const x = el.querySelector(sel); if(x && x.textContent !== t) x.textContent = t; };
  set(".es-title", m.title); set(".es-text", m.text);
  const btn = el.querySelector(".es-act");
  el._action = action;
  const showBtn = !!(m.action && typeof action === "function");
  if(btn){ set(".es-act", showBtn ? m.action : ""); if(btn.hidden !== !showBtn) btn.hidden = !showBtn; }
  if(el.hidden) el.hidden = false;
  return el;
}
/** The list has something in it again: its empty state goes (kept hidden for the next time). */
export function clearEmptyState(host){
  const h = typeof host === "string" ? $(host) : host;
  const el = h && h.querySelector(".empty-state");
  if(el && !el.hidden) el.hidden = true;
}
