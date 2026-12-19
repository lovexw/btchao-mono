/* ---------------- symbol search ---------------- */
import { $, toast } from "./dom.js";
import { fetchSearch, fetchQuote } from "./api.js";
import { pickQuote } from "./api-routes.js";
import { createSymbolSearch, SEARCH_DEBOUNCE_MS, TYPE_LABEL } from "./symbol-search.js";   // item 40
import { escapeHtml } from "./format.js";
import { setSymbol } from "./loader.js";
import { addToWatch, isWatchMember, refreshWatchlist, wlData } from "./watchlist.js";
import { state } from "./state.js";
import { barStore } from "./bar-cache.js";
import { localSymbols } from "./local-search.js";
import { looksLikeList, parseTickers, searchConfirms, bulkReport, seedKind } from "./watchlists-model.js";   // item 32
import { SYMBOL_RE } from "./userdata.js";
import { mountEmptyState } from "./empty-state.js";
import { modalOpened, modalClosed } from "./modal.js";
import { announceSoon, cancelAnnounce } from "./announce.js";
import { showChartView } from "./layout.js";
import { parseRatio, ratioQuery, ratioResult, ratioResults } from "./compare-model.js";
import { parseFred } from "./userdata.js";              // item 25
import { fredResults } from "./fred-model.js";

/* Item 20: other modes the search opens in (js/compare.js: "compare"), each {title, pick(sym),
   ratio: a typed "AAPL/SPY" is offered too}. "set" (Change symbol) offers ratios as well; "add"
   (the watchlist) never: a watchlist row is one symbol. */
const modes = new Map();
export function registerSearchMode(mode, spec){ if(mode && spec) modes.set(mode, spec); }
const ratioOk = () => searchMode === "set" || !!modes.get(searchMode)?.ratio;

/* Item 46: the search is a modal dialog (#modal: role="dialog", aria-modal; the page behind it is
   inert, js/modal.js). Its input is a combobox over the results list (role="listbox"; each result
   an option, aria-selected; the input's aria-activedescendant follows the arrow keys), so focus
   stays in the input and Tab has nowhere else to go (it is kept there). Closing it, however
   (Escape, a click on the backdrop, a pick), puts focus back where it was when it opened. The
   number of results, or the empty state's words, are spoken through the live region. */
let opener = null;
let searchMode = "set", searchSel = 0, searchResults = [];
/* Item 40: opened by typing on the chart (not from the symbol button): a text that is an interval's code
   ("5", "60", "D") has that interval as its first result, so "5 then Enter" changes the interval; every
   other text is the symbol search as before. js/commands.js hands in the lookup: text -> {symbol: the code,
   name, run(), only: no symbol is asked for too} or null. */
let typedOpen = false, typedPick = null;
export function setTypedPick(fn){ typedPick = typeof fn === "function" ? fn : null; }
/* Item 32: the section an add goes into (a section header's +), null: the one of its kind. */
let addSection = null;
/* Item 45 fix round 1: what the list on screen answers, and an Enter that came before its answer.
   - shownQuery: the query whose answer is on screen (its results, "no matches", or the search
     failing); null while none is (nothing typed, or the first answer not back yet). searchResults
     may still hold an older query's rows while a newer one is waiting: Enter never picks those.
   - askedQuery: the query whose request is out (past the debounce), null otherwise.
   - enterFor: Enter was pressed for this query before its answer came: it acts when that answer
     lands (its top result; with no match, or the search failing, the typed text as a symbol).
     Typing on, clearing the box or closing the search forgets it. */
let shownQuery = null, askedQuery = null, enterFor = null;
let revision = 0, inventory = null;
const search = createSymbolSearch("search");
export const isSearchOpen = () => $("#modalWrap").classList.contains("open");
export function openSearch(mode, prefill, { section = null, select = false, typed = false } = {}){
  searchMode = mode || "set";
  typedOpen = typed && searchMode === "set";
  addSection = searchMode === "add" ? section : null;
  const wrap = $("#modalWrap");
  if(!wrap.classList.contains("open")) opener = document.activeElement;
  wrap.classList.add("open");
  modalOpened(wrap);
  const inp = $("#searchInput"); inp.value = prefill || ""; inp.focus();
  // item 28 fix round 1: `select`: a prefill the user did not type (the transaction form's symbol)
  // is selected, so typing replaces it; a typed first letter keeps the caret after it
  if(select && inp.value) inp.select?.();
  const label = $("#modalTitle");
  if(label) label.textContent = modes.get(searchMode)?.title || (searchMode === "add" ? "Add symbols to the watchlist (one, or paste several)" : typedOpen ? "Change symbol or interval" : "Change symbol");
  runSearch();
}
/** Stop any pending or in-flight search so its response can never render (closed modal, empty box,
    newer text); an Enter waiting for it is forgotten with it. */
function cancelSearch(){
  revision++;
  search.cancel();
  askedQuery = null; enterFor = null;
}
/** Closing forgets the results too: the list is gone from the screen, so Enter or an arrow key
    on the next open must not pick or repaint the previous query's rows. */
export function closeSearch(){
  cancelSearch();
  inventory = null;
  searchHint("");
  cancelAnnounce("search");
  searchResults = []; searchSel = 0; shownQuery = null;
  const wrap = $("#modalWrap");
  const was = wrap.classList.contains("open");
  wrap.classList.remove("open"); $("#results").innerHTML="";
  paintCombo();
  modalClosed(wrap);
  // item 46: focus goes back to where it was (the symbol button, a watchlist row, the + button)
  if(was){
    const back = opener && document.contains?.(opener) && opener !== document.body ? opener : $("#symBtn");
    opener = null;
    back?.focus?.();
  }
}
/** The input's combobox state: expanded while results are listed, the selected one active. */
function paintCombo(){
  const inp = $("#searchInput"); if(!inp) return;
  const n = searchResults.length && isSearchOpen() ? searchResults.length : 0;
  inp.setAttribute("aria-expanded", n ? "true" : "false");
  if(n && searchResults[searchSel]) inp.setAttribute("aria-activedescendant", "res-" + searchSel);
  else inp.removeAttribute?.("aria-activedescendant");
}
/** Item 45: the typed text as a symbol (upper case), when it can be one (the server's symbol rule). */
export function typedSymbol(q, ratio = false, fred = false){
  const s = String(q ?? "").trim().toUpperCase();
  if(fred && parseFred(s)) return parseFred(s).symbol;      // item 25
  // item 20: "AAPL/SPY" (fix round 2: a ratio whatever it reads like; a typed ratio is always listed,
  // and a share class comes first only once Yahoo's search names it: startSearch)
  if(ratio){ const r = parseRatio(s); if(r) return r.symbol; }
  return SYMBOL_RE.test(s) ? s : null;
}
/** Item 45: the list is empty: the shared empty state, with what Enter does now (open or add the
    typed text as a symbol anyway, when it can be one). `failed`: the search itself did not answer. */
function showNoMatches(q, failed){
  const box = $("#resEmpty"); box.style.display = "block";
  const sym = typedSymbol(q, ratioOk());
  const fred = /^\s*FRED\s*:/i.test(q);                    // item 25: a FRED series is a chart of its own
  // fix round 1: in add mode Enter adds the symbol, also when the search failed; item 20: compare mode
  const cmp = searchMode === "compare";
  const own = modes.get(searchMode);                    // item 28: a mode may name its own words
  const id = own && own.empty ? (failed ? own.emptyFailed || own.empty : own.empty)
           : failed ? (searchMode === "add" ? "searchFailedAdd" : cmp ? "searchFailedCompare" : "searchFailed")
                    : searchMode === "add" ? "searchAdd" : cmp ? "searchCompare" : "searchSet";
  const el = mountEmptyState(box, id, { vars: { q, sym: sym || q }, compact: true });
  // without a usable symbol there is nothing Enter can do: the guidance says to try a name
  if(el && !sym){ const t = el.querySelector(".es-text"); if(t) t.textContent = fred ? (searchMode === "set" ? "A FRED series is FRED: and its id, letters, digits and _ only: FRED:DGS10." : "A FRED series opens on the chart: type it in Change symbol.") : failed ? "Try again in a moment." : "Try a company name or another symbol."; }
}
/** Search for the text in the box, after the debounce (the input event; any argument is ignored). */
export function runSearch(){ startSearch(SEARCH_DEBOUNCE_MS); }
function searchHint(text){
  const hint = $("#searchLocal");
  if(hint){ hint.textContent = text; hint.hidden = !text; }
}
/** Empty queries show the current list. Only the explicit @ search reads
    the cache. Neither path calls the remote symbol search. */
function showLocal(q, entries){
  const query = q.slice(1).trim();
  searchResults = localSymbols(query,state.watch,sym => wlData[sym]?.name,entries,q ? 30 : 8);
  searchSel = q ? 0 : -1;
  shownQuery = q; askedQuery = null;
  const title = !q ? "Watchlist · Type @ to search your list and saved history" :
    entries == null ? "Watchlist only · Saved history unavailable" : "On this device · Opening a chart refreshes its data";
  searchHint(title);
  if(searchResults.length){
    renderResults();
    if(q) speakResults(false);
  }else{
    $("#results").innerHTML = ""; paintCombo();
    const box = $("#resEmpty");
    box.style.display = "block";
    box.textContent = q ? "No local matches. Remove @ to search the market." : "Type a ticker, a company name or FRED: followed by a series ID.";
    announceSoon("search",box.textContent,500);
  }
  if(enterFor === q){ enterFor = null; pickEnter(); }
}
function startSearch(delay){
  cancelSearch();
  searchHint("");
  const q = $("#searchInput").value.trim();
  searchResults = []; shownQuery = null; searchSel = 0;
  $("#results").innerHTML=""; $("#resEmpty").style.display="none"; paintCombo();
  if(!q){ if(searchMode === "set") showLocal("",[]); return; }
  if(searchMode === "set" && q.startsWith("@")){
    const token = revision;
    askedQuery = q;
    searchHint("Looking in the watchlist and saved history…");
    inventory ??= Promise.resolve(barStore()?.inventory?.()).catch(()=>null);
    inventory.then(entries => { if(token === revision && isSearchOpen()) showLocal(q,entries); });
    return;
  }
  // item 32: several tickers typed or pasted into the add box are one result: "Add 3 symbols"
  // (each is checked through the search when it is picked); no request now
  if(searchMode === "add" && looksLikeList(q)){
    searchResults = [bulkResult(parseTickers(q))]; searchSel = 0; shownQuery = q;
    renderResults(); speakResults(false);
    return;
  }
  // item 25: "FRED:…" in Change symbol: the series as typed and the usual ones, at once (Yahoo knows none); elsewhere
  // (the watchlist, compare mode, the portfolio) it is no symbol, and nothing is asked for it
  const fred = fredResults(q);
  if(fred){
    searchResults = searchMode === "set" ? fred : []; searchSel = 0; shownQuery = q;
    if(!searchResults.length) $("#results").innerHTML = "";
    renderResults(); speakResults(false);
    return;
  }
  // item 40: an interval's code typed on the chart: the interval first, at once; a letter (D, W, M) may be
  // a symbol too, so that is searched as well, under it
  const pick = typedOpen && typedPick ? typedPick(q) : null;
  const own = pick ? { symbol: pick.symbol, shortname: pick.name, quoteType: "INTERVAL", exchDisp: "", run: pick.run } : null;
  if(own){
    searchResults = [own]; searchSel = 0; shownQuery = q;
    renderResults();
    if(pick.only){ speakResults(false); return; }
  }
  // item 20: a typed ratio ("AAPL/SPY") is its own one result, at once and with no request. Fix
  // round 2: also one that may be a share class ("BRK/B": compare-model.js shareClassLike); that
  // one asks Yahoo's search for the hyphenated spelling ("BRK-B") too, and Enter waits for the
  // answer (shownQuery stays unset): the class comes first only when Yahoo lists exactly it, else
  // the ratio stays alone (GM/F, AAPL/V). Fix round 1 offered a made-up "GM-F" first.
  const rq = ratioOk() ? ratioQuery(q) : { ratio: null, cls: null }, { ratio, cls } = rq;
  if(ratio){
    searchResults = [ratioResult(ratio)]; searchSel = 0; shownQuery = cls ? null : q;
    renderResults();
    if(!cls){ speakResults(false); return; }
  }
  // channel "search": a newer query aborts this one; a reply that still lands late is dropped (symbol-search.js)
  search.ask(cls || q, delay, {
    sent: () => { askedQuery = q; },
    answer: quotes => {
      askedQuery = null;
      searchResults = ratio ? ratioResults(rq, quotes) : quotes;      // fix round 2: the share class first where Yahoo knows it
      if(own) searchResults = [own, ...searchResults];     // item 40 (the one selected since: the list grew under it)
      searchSel = 0; shownQuery = q;
      renderResults();
      speakResults(false);
    },
    failed: () => {
      askedQuery = null;
      if(ratio || own){                                    // fix round 2: no check: the ratio stays the result
        searchResults = [own || ratioResult(ratio)]; searchSel = 0; shownQuery = q;
        renderResults(); speakResults(false);
      } else {
        searchResults = []; shownQuery = q;
        $("#results").innerHTML=""; showNoMatches(q, true);
        paintCombo(); speakResults(true);
      }
    },
    // fix round 1: an Enter pressed for this text before its answer came acts on it now
    done: () => { if(enterFor === q){ enterFor = null; pickEnter(); } },
  });
}
function renderResults(){
  const host = $("#results"); host.innerHTML = "";
  if(searchResults.length) $("#resEmpty").style.display = "none";
  else showNoMatches(shownQuery ?? "", false);
  searchResults.forEach((r,i)=>{
    const b = document.createElement("button"); b.className = "res" + (r.local ? " res-local" : "") + (i===searchSel?" sel":"");
    // item 46: an option of the results listbox (the input keeps focus: aria-activedescendant)
    b.type = "button"; b.id = "res-" + i; b.tabIndex = -1;
    b.setAttribute("role", "option"); b.setAttribute("aria-selected", i === searchSel ? "true" : "false");
    // every field is a search-response string: escaped (item 6)
    b.innerHTML = `<span class="rsym">${escapeHtml(r.symbol)}</span><span class="rname">${escapeHtml(r.shortname||r.longname||"")}</span>
      <span class="rtype">${escapeHtml(TYPE_LABEL[r.quoteType]||r.typeDisp||r.quoteType||"")}</span><span class="rexch">${escapeHtml(r.exchDisp||r.exchange||"")}</span>`;
    b.addEventListener("click", ()=>pickResult(i));
    host.appendChild(b);
  });
  paintCombo();
  host.querySelector?.(".res.sel")?.scrollIntoView?.({ block: "nearest" });
}
/** Item 46: what a screen reader hears when a search answers (once the typing rests). */
function speakResults(failed){
  const n = searchResults.length, box = $("#resEmpty");
  const first = searchResults[0];
  const t = failed ? "Search isn't answering." : first?.quoteType === "INTERVAL" ? `${first.shortname}. Enter to switch${n > 1 ? `, or the arrow keys for ${n - 1} symbol${n === 2 ? "" : "s"}` : ""}.` : n ? `${n} result${n === 1 ? "" : "s"}. Arrow keys to choose, Enter to ${searchMode === "add" ? "add" : "open"}.`
          : (box?.querySelector(".es-title")?.textContent || "No matches") + ". " + (box?.querySelector(".es-text")?.textContent || "");
  announceSoon("search", t, 500);
}
function pickResult(i){
  const r = searchResults[i]; if(!r) return;
  if(r.bulk){ const sec = addSection; closeSearch(); addMany(r.bulk, sec); return; }   // item 32
  if(typeof r.run === "function"){ closeSearch(); showChartView(); r.run(); return; }    // item 40: an interval
  pickSymbol(r.symbol, r.quoteType);
}
/** Item 32: the one result for a list of tickers. */
function bulkResult(p){
  const n = p.symbols.length;
  const names = p.symbols.length > 8 ? `${p.symbols.slice(0, 8).join(", ")} …` : p.symbols.join(", ");
  return { symbol: n ? `Add ${n} symbol${n === 1 ? "" : "s"}` : "No symbols", shortname: (names || "—") + (p.invalid.length ? ` · not symbols: ${p.invalid.join(", ")}` : ""),
           quoteType: "", typeDisp: "Paste", exchDisp: "", bulk: p };
}
/** Item 32: paste a comma- or line-separated list into the add box. The browser would drop the line
    breaks of a pasted list (an input holds one line), so the paste is taken here and put in the box
    as a comma-separated list, which the search above lists as one "Add n symbols" result. */
export function onSearchPaste(e){
  if(searchMode !== "add") return;
  const text = e.clipboardData?.getData?.("text") ?? "";
  if(!looksLikeList(text)) return;
  e.preventDefault();
  const p = parseTickers(text);
  $("#searchInput").value = [...p.symbols, ...p.invalid].join(", ");
  startSearch(0);
}
/** The most symbols one paste adds (each is checked through the search, three at a time). */
export const ADD_MANY_MAX = 50;
/** Item 32: add the pasted symbols that the search confirms (one /api/search each, three at a time;
    fix round 1: the ones it does not confirm are asked once more in ONE /api/quote call), then all
    added in the order given into the section asked for or each one's kind's; report the others:
    already listed, not found (neither confirms it), not symbols, not checked (no answer). */
export async function addMany({ symbols, invalid = [] }, section = null){
  const todo = [], listed = [];
  for(const s of symbols.slice(0, ADD_MANY_MAX)) (isWatchMember(s) ? listed : todo).push(s);
  const extra = symbols.slice(ADD_MANY_MAX);
  if(todo.length > 1) toast(`Checking ${todo.length} symbols…`, 2500, { id: "add-many" });
  const found = new Map(), missing = [], failed = [];
  let next = 0;
  const worker = async () => {
    while(next < todo.length){
      const s = todo[next++];
      try{
        const a = await fetchSearch(s, {});
        const hit = searchConfirms(a.data, s);
        if(hit) found.set(s, hit); else missing.push(s);
      }catch(e){ failed.push(s); }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  // fix round 1: Yahoo's search sometimes answers a real ticker with nothing (MSFT once, live), so
  // before any is called "Not found", ONE quote call asks for all of them: a quote with a quoteType
  // means the symbol exists (its kind files it). No answer (no crumb, the server down): they could
  // not be checked, which is what the report then says.
  if(missing.length){
    const ask = missing.splice(0);
    try{
      const ans = await fetchQuote(ask, {});
      for(const s of ask){ const q = pickQuote(ans.data, s); if(q && q.quoteType) found.set(s, q); else missing.push(s); }
    }catch(e){ failed.push(...ask); }
  }
  const added = [];
  for(const s of todo){
    const hit = found.get(s);
    if(hit && addToWatch(s, { kind: seedKind(s, hit.quoteType), secId: section, refresh: false })) added.push(s);
  }
  if(added.length) refreshWatchlist({ listChanged: true });
  const order = xs => todo.filter(s => xs.includes(s));
  const msg = bulkReport({ added, listed, missing: order(missing), invalid: [...invalid, ...extra.map(s => s + " (over " + ADD_MANY_MAX + ")")], failed: order(failed) });
  toast(msg, 9000, { id: "add-many" });
  announceSoon("search", msg, 400);
  return { added, listed, missing, failed };
}
function pickSymbol(sym, quoteType = null){
  const mode = modes.get(searchMode);                   // item 20: compare mode
  // item 28: a mode with `stay` (the portfolio's transaction form) keeps the view it was opened
  // from (no chart view on a phone) and hears the result's quoteType too
  if(mode){ closeSearch(); mode.pick(sym, quoteType); if(!mode.stay) showChartView(); return; }
  if(searchMode==="add"){
    // item 32: into the section asked for (a section header's +), else the one of its kind
    const sec = addSection;
    const added = addToWatch(sym, { kind: quoteType ? seedKind(sym, quoteType) : null, secId: sec });
    toast(added ? `${sym} added to watchlist` : isWatchMember(sym) ? `${sym} is already in the watchlist` : `${sym} can't be added to the watchlist`);
    closeSearch();
  } else { closeSearch(); setSymbol(sym); showChartView(); }   // item 46: on a phone, its chart is shown
}
/** Enter with the answer for the text in the box on screen: the selected result; with none (no
    match, or the search failed) the typed text as a symbol, when it can be one. */
function pickEnter(){
  if(searchResults[searchSel]) return pickResult(searchSel);
  const sym = typedSymbol(shownQuery, ratioOk(), searchMode === "set");
  if(sym) pickSymbol(sym);
}
/** Keyboard handling while the modal is open: arrows move the selection, Enter picks. Item 45:
    with no result to pick, Enter opens (or adds) the typed text as a symbol: a symbol the search
    does not know still loads, or fails with a clear toast. Fix round 1: only once the search for
    exactly that text has answered. Before that (the debounce, or its request still out) Enter asks
    for it at once and acts when it lands, so a company name typed fast and Enter picks its top
    result, never the name as a ticker, nor a result of the shorter text typed before. */
export function onSearchKey(e){
  // item 46: the dialog's one stop is its input (the results are options of it): Tab stays there
  if(e.key === "Tab"){ e.preventDefault(); $("#searchInput")?.focus(); return; }
  if((e.key === "Home" || e.key === "End") && searchResults.length && e.ctrlKey){
    e.preventDefault(); searchSel = e.key === "Home" ? 0 : searchResults.length - 1; renderResults(); return;
  }
  if(e.key==="ArrowDown" || e.key==="ArrowUp"){
    e.preventDefault();
    if(!searchResults.length) return;                       // no rows: nothing to move (searchSel stays 0)
    searchSel = e.key==="ArrowDown" ? Math.min(searchSel+1, searchResults.length-1) : Math.max(searchSel-1, 0);
    renderResults();
  }
  if(e.key==="Enter"){
    // item 46: closing gives focus back to the opener (a button): without this, the same Enter's
    // keypress would then press that button and open the search again
    e.preventDefault?.();
    const q = $("#searchInput").value.trim();
    if(!q){
      if(shownQuery === "" && searchSel >= 0 && searchResults[searchSel]?.local) pickResult(searchSel);
      return;
    }
    if(shownQuery === q) return pickEnter();
    if(askedQuery !== q) startSearch(0);                    // still in the debounce: ask now
    enterFor = q;
  }
}
