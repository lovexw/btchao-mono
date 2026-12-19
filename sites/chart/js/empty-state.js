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
  watchlist:    { title: "Your watchlist is empty", text: "Add the symbols you follow; each one shows its price and today's move here.", action: "Add a symbol" },
  // item 32 fix round 1: a flat list whose every row the flag filter (List options > Show) hides
  watchFiltered: { title: "No {flag} flags in this list", text: "Only the symbols flagged {flag} are shown; flag one from its menu, or show them all.",
                  action: "Show all" },
  searchSet:    { title: "No matches for “{q}”", text: "Press Enter to open {sym} as a symbol anyway, or try a company name." },
  searchAdd:    { title: "No matches for “{q}”", text: "Press Enter to add {sym} to the watchlist anyway, or try a company name." },
  searchFailed: { title: "Search isn't answering", text: "Press Enter to open {sym} as a symbol directly, or try again in a moment." },
  searchFailedAdd: { title: "Search isn't answering", text: "Press Enter to add {sym} to the watchlist anyway, or try again in a moment." },
  // item 20: the search in compare mode ("+ Compare")
  searchCompare: { title: "No matches for “{q}”", text: "Press Enter to compare {sym} anyway, or try a company name." },
  searchFailedCompare: { title: "Search isn't answering", text: "Press Enter to compare {sym} anyway, or try again in a moment." },
  // item 37: the Drawings tab (js/draw-ui.js), the object list of the chart's symbol
  drawings:     { title: "No drawings on {sym}", text: "Pick the trend line or the price line in the tool rail, then click on the chart (Alt+T, Alt+H).",
                  action: "Draw a trend line" },
  // item 30: the Alerts tab (js/alerts.js); also Alt+click or right-click on the chart, or a row's bell
  alerts:       { title: "No alerts yet", text: "Create one to hear when a price or an indicator crosses a level; Alt+click the chart.",
                  action: "Create an alert" },
  transactions: { title: "No transactions yet", text: "Add a buy or a sell, or import the CSV your broker exports.", action: "Add a transaction" },
  // item 28: the Portfolio tab's other lists, the Holdings watchlist and its search mode
  positions:    { title: "No open positions", text: "Every share bought has been sold; the transactions below are kept." },
  holdings:     { title: "No holdings yet", text: "This list follows your open positions; add a buy in the Portfolio tab.", action: "Open the Portfolio tab" },
  // item 29: the Portfolio tab's Dividend income section before there is any transaction
  dividends:    { title: "No dividend income yet", text: "Your holdings' dividends show here: the income a year, the months it pays and the ex-dates." },
  searchTx:     { title: "No matches for “{q}”", text: "Press Enter to use {sym} as the symbol anyway, or try a company name." },
  searchFailedTx: { title: "Search isn't answering", text: "Press Enter to use {sym} as the symbol anyway, or try again in a moment." },
  // item 34: the Notes tab (js/notes.js): no entries for the chart symbol, none at all, none that match the search
  notes:        { title: "No notes for {sym}", text: "Write down a thesis or a reminder; each note keeps the price at the moment it was written.",
                  action: "Write a note" },
  journal:      { title: "Your journal is empty", text: "Entries you write for any symbol show here, newest first; pin one to a bar with the Text note tool.",
                  action: "Write the first one" },
  journalSearch: { title: "No entries match “{q}”", text: "The search looks for every word in the symbols, the entries and the theses.", action: "Clear the search" },
  // item 21: the News tab (js/news.js): the chart symbol's headlines, or the watchlist's merged
  news:         { title: "No news for {sym}", text: "Yahoo Finance has no recent headlines for it; this list fills in when there are some.",
                  action: "Show watchlist news" },
  newsWatch:    { title: "No news for your watchlist", text: "Yahoo Finance has no recent headlines for its first {n} symbols; this list fills in when there are some." },
  newsWatchEmpty: { title: "Your watchlist is empty", text: "Watchlist news merges the headlines of its first 15 symbols; add some to see them here.",
                  action: "Show {sym} news" },
  newsRatio:    { title: "No news for a ratio", text: "{sym} is two symbols divided; open one of them, or show your watchlist's headlines.",
                  action: "Show watchlist news" },
  newsFred:     { title: "No news for a FRED series", text: "{sym} is a series of figures; show your watchlist's headlines instead.",
                  action: "Show watchlist news" },
  // item 25: the Performance tab on a FRED series; the Macro tab with nothing to show
  perfFred:     { title: "No returns for a FRED series", text: "{sym} is a series of figures, not a price: it has no return, drawdown or beta." },
  macro:        { title: "Macro data isn't available", text: "FRED (the St. Louis Fed), or ChartDesk's own server, did not answer; tried again in a minute.",
                  action: "Try again" },
  // item 22: the Markets tab (js/markets.js): one of Yahoo's movers lists answered empty
  movers:       { title: "Nothing in {list} right now", text: "Yahoo Finance sent an empty list; it fills in again at the next refresh.",
                  action: "Refresh now" },
  // item 33: the Calendar tab (js/calendar.js): nothing in the window, every kind filtered out, no holdings, no symbols
  calendar:     { title: "Nothing in the next {n} days", text: "No earnings or dividend dates are known for these symbols; dates show here once announced." },
  calendarKind: { title: "No {kind} in the next {n} days", text: "The other kind is filtered out; show both to see every date.", action: "Show all events" },
  calendarOff:  { title: "Earnings and dividends are both off", text: "Turn one on above, or show every event.", action: "Show all events" },
  calendarHeld: { title: "No holdings yet", text: "Add your buys in the Portfolio tab to see their dates and the dividends you would receive.",
                  action: "Open the Portfolio tab" },
  calendarNone: { title: "Your watchlists are empty", text: "Earnings and dividend dates of the symbols you follow show here.", action: "Open the watchlist" },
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
