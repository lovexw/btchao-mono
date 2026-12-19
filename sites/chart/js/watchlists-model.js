/* ---------------- watchlists: lists, sections, order, flags, sort (item 32), pure: no DOM ----------------
   The data lives in item 10's schema-2 document: doc.watchlists = [{id, name, sections: [{id, name,
   symbols, collapsed, kind?}], sort, flags, column, seeded?, flagFilter?}], doc.activeWatchlist.
   watchlist.js draws the active list; js/watchlists.js edits the document (these functions mutate
   the list or document they are given, then the caller commits). Every rule here is tested in
   tests/watchlists.test.js.

   - A list with ONE section that has no name is "flat": drawn without a section header (the shape
     item 10 migrated the old single list into, and the shape of a new list).
   - Seeding (the deferred piece of item 10): a flat list that was never seeded is split once into
     Indices / Stocks / Crypto / Futures & FX by each symbol's quoteType (seedKind; the pattern of
     the symbol when no quote says it), in the list's order. A list whose symbols are all of one
     kind stays flat. `seeded: true` marks it done, so a list the user made flat again stays so.
   - Each symbol is in one section of a list at most (flatSymbols in userdata.js drops repeats).
   - Sorting is a view of the list (list.sort = {key, dir} or null = "Custom", the order the user
     made); it sorts inside each section, unknown values last whatever the direction, ties in the
     custom order. The stored order never changes by sorting.
   - Flags: list.flags = {SYM: colour id} (five colours, FLAGS), list.flagFilter = a colour id or
     null (all). */
import { SYMBOL_RE } from "./userdata.js";
import { fromTradingView, isTradingViewSpelling } from "./tv-symbols.js";   // final audit TVSYM

const fin = v => typeof v === "number" && Number.isFinite(v);
const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);
const K = s => String(s ?? "").toUpperCase();

/* ---------------- sections seeded from the quote type ---------------- */
export const SECTION_SEEDS = Object.freeze([
  { kind: "indices", name: "Indices" },
  { kind: "stocks", name: "Stocks" },
  { kind: "crypto", name: "Crypto" },
  { kind: "futures-fx", name: "Futures & FX" },
]);
/** The seed section a symbol belongs in: from Yahoo's quoteType when known (INDEX, ETF and
    MUTUALFUND: Indices, as plan 4.3's example lists SPY and QQQ there; EQUITY: Stocks;
    CRYPTOCURRENCY: Crypto; FUTURE and CURRENCY: Futures & FX), else from the symbol's form
    (^ an index, =F a future, =X a currency pair, COIN-USD a coin, .NYB an ICE index). */
export function seedKind(sym, quoteType = null){
  const t = K(quoteType);
  if(t === "INDEX" || t === "ETF" || t === "MUTUALFUND") return "indices";
  if(t === "EQUITY") return "stocks";
  if(t === "CRYPTOCURRENCY") return "crypto";
  if(t === "FUTURE" || t === "CURRENCY") return "futures-fx";
  const s = K(sym);
  if(s.startsWith("^") || /\.NYB$/.test(s)) return "indices";
  if(/=F$/.test(s) || /=X$/.test(s)) return "futures-fx";
  if(/^[A-Z0-9]{2,12}-(USD|USDT|USDC|EUR|GBP|JPY|BTC|ETH)$/.test(s)) return "crypto";
  return "stocks";
}
export const isFlat = list => !!list && Array.isArray(list.sections) && list.sections.length === 1 && !list.sections[0].name;
/** True for a list the first-run split applies to: flat, symbols in it, never seeded. */
export const needsSeed = list => isFlat(list) && !list.seeded && list.sections[0].symbols.length > 0;
/** Split a flat list into the seed sections (kindOf(sym) -> a seed kind), in the list's order; a
    list of one kind stays flat. Marks it seeded. Returns true when sections were made. */
export function seedSections(list, kindOf){
  if(!needsSeed(list)) return false;
  list.seeded = true;
  const syms = list.sections[0].symbols, by = new Map(SECTION_SEEDS.map(s => [s.kind, []]));
  for(const s of syms){ const k = by.has(kindOf(s)) ? kindOf(s) : "stocks"; by.get(k).push(s); }
  const used = SECTION_SEEDS.filter(s => by.get(s.kind).length);
  if(used.length < 2) return false;
  list.sections = used.map((s, i) => ({ id: "s" + (i + 1), name: s.name, kind: s.kind, symbols: by.get(s.kind), collapsed: false }));
  return true;
}

/* ---------------- ids and names ---------------- */
/** The first `prefix + n` (n = 1, 2, ...) not in `taken`. */
export function newId(prefix, taken){
  const t = taken instanceof Set ? taken : new Set(taken);
  for(let n = 1; ; n++) if(!t.has(prefix + n)) return prefix + n;
}
export const NAME_MAX = 40;
/** A list or section name as typed: whitespace collapsed, at most NAME_MAX characters ("" when blank). */
export const cleanName = s => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, NAME_MAX);
/** `base` made unique among `names` (case-insensitive): "Main", "Main 2", "Main 3", ... */
export function uniqueName(base, names){
  const have = new Set([...names].map(n => String(n).toLowerCase()));
  const b = cleanName(base) || "List";
  if(!have.has(b.toLowerCase())) return b;
  for(let n = 2; ; n++){ const c = `${b.slice(0, NAME_MAX - 4)} ${n}`; if(!have.has(c.toLowerCase())) return c; }
}
const blankSection = () => ({ id: "s1", name: "", symbols: [], collapsed: false });

/* ---------------- lists ---------------- */
export const listOf = (doc, id) => (doc?.watchlists || []).find(w => w.id === id) || null;
export const activeOf = doc => listOf(doc, doc?.activeWatchlist) || doc?.watchlists?.[0] || null;
/** A new empty list named `name` (made unique), appended and made active. Returns it. */
export function createList(doc, name){
  const id = newId("w", doc.watchlists.map(w => w.id));
  const list = { id, name: uniqueName(name || "New list", doc.watchlists.map(w => w.name)), sections: [blankSection()],
                 sort: null, flags: {}, column: null, seeded: true };
  doc.watchlists.push(list);
  doc.activeWatchlist = id;
  return list;
}
/** A copy of list `id` (sections, order, flags, sort, column) named "<name> copy", after it, made active. */
export function duplicateList(doc, id){
  const src = listOf(doc, id); if(!src) return null;
  const copy = JSON.parse(JSON.stringify(src));
  copy.id = newId("w", doc.watchlists.map(w => w.id));
  copy.name = uniqueName(`${src.name} copy`, doc.watchlists.map(w => w.name));
  copy.seeded = true;
  delete copy.auto;                      // item 28: a copy of Holdings is an ordinary list
  doc.watchlists.splice(doc.watchlists.indexOf(src) + 1, 0, copy);
  doc.activeWatchlist = copy.id;
  return copy;
}
/** Item 28: the read-only "Holdings" list kept equal to the open positions' symbols (portfolio-model.js
    openSymbols): made (after the others, `auto: "holdings"`) the first time there is one, its one
    section's symbols replaced when they differ; never made for none. Returns true when `doc`
    changed. The list is never renamed, deleted, edited or seeded (watchlist.js / watchlists.js). */
export const HOLDINGS_ID = "holdings";
export function syncHoldingsList(doc, symbols){
  const syms = [...new Set((symbols || []).map(s => String(s).toUpperCase()))];
  let list = doc.watchlists.find(w => w.auto === "holdings");
  if(!list){
    if(!syms.length) return false;
    const ids = doc.watchlists.map(w => w.id);
    const id = ids.includes(HOLDINGS_ID) ? newId("w", ids) : HOLDINGS_ID;
    list = { id, name: uniqueName("Holdings", doc.watchlists.map(w => w.name)), auto: "holdings",
             sections: [blankSection()], sort: null, flags: {}, column: null, seeded: true };
    list.sections[0].symbols = syms;
    doc.watchlists.push(list);
    return true;
  }
  const sec = list.sections[0];
  if(list.sections.length === 1 && !sec.name && sec.symbols.join() === syms.join()) return false;
  list.sections = [{ ...(sec || blankSection()), name: "", symbols: syms, collapsed: false }];
  for(const f of Object.keys(list.flags || {})) if(!syms.includes(f)) delete list.flags[f];
  return true;
}
/** Rename list `id`; a blank name is refused (false). The name is made unique among the others. */
export function renameList(doc, id, name){
  const list = listOf(doc, id), n = cleanName(name);
  if(!list || !n || list.auto) return false;
  if(n === list.name) return false;
  list.name = uniqueName(n, doc.watchlists.filter(w => w !== list).map(w => w.name));
  return true;
}
/** Delete list `id`, never the last one. The list after it (else before it) becomes active when it
    was. Returns {list, index} of what was removed (for Undo), or null. */
export function deleteList(doc, id){
  if(doc.watchlists.length < 2) return null;
  const i = doc.watchlists.findIndex(w => w.id === id);
  if(i < 0 || doc.watchlists[i].auto) return null;      // item 28: Holdings is never deleted
  const [list] = doc.watchlists.splice(i, 1);
  if(doc.activeWatchlist === id) doc.activeWatchlist = (doc.watchlists[i] || doc.watchlists[i - 1]).id;
  return { list, index: i };
}
/** Put a deleted list back at its place (Undo), made active. */
export function restoreList(doc, { list, index }){
  if(!list || listOf(doc, list.id)) return false;
  doc.watchlists.splice(Math.min(index, doc.watchlists.length), 0, list);
  doc.activeWatchlist = list.id;
  return true;
}

/* ---------------- symbols in sections ---------------- */
/** Where `sym` is in `list`: {sec (the section object), index} or null. */
export function findSymbol(list, sym){
  for(const sec of list?.sections || []){ const i = sec.symbols.indexOf(sym); if(i >= 0) return { sec, index: i }; }
  return null;
}
export const sectionOf = (list, id) => (list?.sections || []).find(s => s.id === id) || null;
/** Take `sym` out of `list`: {secId, index} where it was, or null. */
export function removeSymbol(list, sym){
  const at = findSymbol(list, sym); if(!at) return null;
  at.sec.symbols.splice(at.index, 1);
  return { secId: at.sec.id, index: at.index };
}
/** Put `sym` into section `secId` at `index` (clamped; a missing section: the last). False when it is
    already in the list. */
export function insertSymbol(list, sym, secId, index = Infinity){
  if(findSymbol(list, sym)) return false;
  const sec = sectionOf(list, secId) || list.sections[list.sections.length - 1];
  sec.symbols.splice(Math.max(0, Math.min(index, sec.symbols.length)), 0, sym);
  return true;
}
/** The section a new symbol of seed kind `kind` joins: the section seeded for that kind, else the last. */
export function sectionForKind(list, kind){
  const secs = list?.sections || [];
  return (kind && secs.find(s => s.kind === kind)) || secs[secs.length - 1] || null;
}
/** Add `sym` (upper case, the server's symbol rule) to `list`: into `secId` when given, else the
    section of its kind (sectionForKind), at the end. Returns the section id, or null when it is not a
    symbol or is listed already. */
export function addSymbol(list, sym, { kind = null, secId = null } = {}){
  const s = K(sym).trim();
  if(!SYMBOL_RE.test(s) || findSymbol(list, s)) return null;
  const sec = (secId && sectionOf(list, secId)) || sectionForKind(list, kind);
  if(!sec) return null;
  sec.symbols.push(s);
  return sec.id;
}
/** Move `sym` into section `toSecId`, before `beforeSym` (null: at the end). Returns true when the
    list changed (dropping a symbol where it already is changes nothing). */
export function moveSymbol(list, sym, toSecId, beforeSym = null){
  const at = findSymbol(list, sym), to = sectionOf(list, toSecId);
  if(!at || !to || beforeSym === sym) return false;
  const before = JSON.stringify(list.sections.map(s => s.symbols));
  at.sec.symbols.splice(at.index, 1);
  let i = beforeSym == null ? -1 : to.symbols.indexOf(beforeSym);
  if(i < 0) i = to.symbols.length;
  to.symbols.splice(i, 0, sym);
  return JSON.stringify(list.sections.map(s => s.symbols)) !== before;
}
/** Alt+ArrowUp / Alt+ArrowDown on `sym` (dir -1 / +1) over the rows shown (`shown` = [{id, syms,
    all?}] per section: the visible symbols in order, and all its members in order): one place
    within its section, or past the section's edge into the neighbouring section (its end going up,
    its start going down). Returns the target {secId, before} or null at the list's ends.
    Fix round 1: a section that shows no row (folded, or every row hidden by the flag filter) still
    has a start: going down, the row goes before its first member (`all`), not after its last. */
export function stepTarget(shown, sym, dir){
  const si = shown.findIndex(s => s.syms.includes(sym));
  if(si < 0) return null;
  const syms = shown[si].syms, i = syms.indexOf(sym);
  if(dir < 0){
    if(i > 0) return { secId: shown[si].id, before: syms[i - 1] };
    if(si === 0) return null;
    return { secId: shown[si - 1].id, before: null };
  }
  if(i < syms.length - 1) return { secId: shown[si].id, before: syms[i + 2] ?? null, after: syms[i + 1] };
  if(si === shown.length - 1) return null;
  const next = shown[si + 1], first = next.syms.length ? next.syms[0] : (next.all || [])[0];
  return { secId: next.id, before: first ?? null };
}

/* ---------------- sections ---------------- */
/** A new section named `name` (made unique), at the end. A flat list's own section gets a name
    first ("Symbols"), so no unnamed section sits beside a named one. Returns it. */
export function addSection(list, name){
  if(isFlat(list)) list.sections[0].name = "Symbols";
  const sec = { id: newId("s", list.sections.map(s => s.id)), name: uniqueName(name || "New section", list.sections.map(s => s.name)),
                symbols: [], collapsed: false };
  list.sections.push(sec);
  list.seeded = true;
  return sec;
}
export function renameSection(list, id, name){
  const sec = sectionOf(list, id), n = cleanName(name);
  if(!sec || !n || n === sec.name) return false;
  sec.name = uniqueName(n, list.sections.filter(s => s !== sec).map(s => s.name));
  return true;
}
/** Remove section `id`; its symbols join the section above it (the first one's: the one below), at
    its end. The last section is never removed. Returns true when it went. */
export function removeSection(list, id){
  if(!list || list.sections.length < 2) return false;
  const i = list.sections.findIndex(s => s.id === id);
  if(i < 0) return false;
  const [sec] = list.sections.splice(i, 1);
  const into = list.sections[i - 1] || list.sections[0];
  if(i === 0) into.symbols.unshift(...sec.symbols); else into.symbols.push(...sec.symbols);
  return true;
}
/** Collapse (true) or expand (false) section `id`; returns true when it changed. */
export function setCollapsed(list, id, on){
  const sec = sectionOf(list, id);
  if(!sec || !!sec.collapsed === !!on) return false;
  sec.collapsed = !!on;
  return true;
}

/* ---------------- what is drawn ---------------- */
/** The list as drawn for the members `watch` (state.watch): {flat, sections: [{id, name, kind,
    collapsed, syms}]}. A flat list (or no list) shows `watch` in its own order; otherwise each
    section shows its members in the section's order and a member no section holds goes into the
    last one. */
export function listLayout(list, watch){
  const members = [...new Set(watch || [])];
  if(!list || !Array.isArray(list.sections) || !list.sections.length || isFlat(list)){
    const s = list?.sections?.[0];
    return { flat: true, sections: [{ id: s?.id || "s1", name: "", kind: null, collapsed: false, syms: members }] };
  }
  const want = new Set(members), placed = new Set();
  const sections = list.sections.map(s => {
    const syms = [];
    for(const x of s.symbols) if(want.has(x) && !placed.has(x)){ placed.add(x); syms.push(x); }
    return { id: s.id, name: s.name || "", kind: s.kind || null, collapsed: !!s.collapsed, syms };
  });
  const rest = members.filter(x => !placed.has(x));
  if(rest.length) sections[sections.length - 1].syms.push(...rest);
  return { flat: false, sections };
}

/* ---------------- sorting ---------------- */
/** The watchlist's fourth column choices (list.column; null = none). */
export const FOURTH = Object.freeze([
  { id: "vol", label: "Vol", long: "Volume" },
  { id: "rvol", label: "RVol", long: "Relative volume" },
  { id: "ext", label: "Ext %", long: "Extended-hours change" },
  { id: "w52", label: "52W", long: "52-week position" },
  { id: "mcap", label: "Mkt cap", long: "Market cap" },
]);
export const FOURTH_IDS = FOURTH.map(c => c.id);
export const normColumn = v => FOURTH_IDS.includes(v) ? v : null;
/** The sort keys of the list's header: symbol, last, change %, and the fourth column's. */
export const SORT_KEYS = Object.freeze(["sym", "last", "chg", ...FOURTH_IDS]);
export const SORT_LABELS = Object.freeze({ sym: "Symbol", last: "Last", chg: "Change %",
  ...Object.fromEntries(FOURTH.map(c => [c.id, c.long])) });
/** list.sort cleaned: {key, dir: "asc" | "desc"} or null (Custom). */
export function normSort(v){
  if(!isObj(v) || !SORT_KEYS.includes(v.key)) return null;
  return { key: v.key, dir: v.dir === "asc" ? "asc" : "desc" };
}
/** A click on column `key`'s header: a new column sorts ascending for the symbol and descending
    for numbers; the same column again reverses it. */
export function nextSort(cur, key){
  const c = normSort(cur);
  if(!c || c.key !== key) return { key, dir: key === "sym" ? "asc" : "desc" };
  return { key, dir: c.dir === "asc" ? "desc" : "asc" };
}
/** `syms` sorted by `sort` ({key, dir}; null: as they are) with valueOf(sym, key) -> a number, a
    string or null. Unknown values (null, NaN) go last in both directions; ties keep the order given. */
export function sortSymbols(syms, sort, valueOf){
  // any key the caller's valueOf knows (the list's header keys, the table's column ids)
  const s = sort && typeof sort.key === "string" && sort.key ? { key: sort.key, dir: sort.dir === "asc" ? "asc" : "desc" } : null;
  if(!s) return syms.slice();
  const dir = s.dir === "asc" ? 1 : -1, pos = new Map(syms.map((x, i) => [x, i]));
  const vals = new Map(syms.map(x => { const v = valueOf(x, s.key); return [x, v == null || (typeof v === "number" && !Number.isFinite(v)) ? null : v]; }));
  return syms.slice().sort((a, b) => {
    const va = vals.get(a), vb = vals.get(b);
    if(va == null || vb == null) return va == null && vb == null ? pos.get(a) - pos.get(b) : va == null ? 1 : -1;
    const c = typeof va === "string" || typeof vb === "string" ? String(va).localeCompare(String(vb)) : va - vb;
    return c ? c * dir : pos.get(a) - pos.get(b);
  });
}
/** The sections as shown: each section's members filtered by the flag filter, sorted, and none
    while it is collapsed. Returns [{id, name, kind, collapsed, syms (all members), matched (after
    the filter, sorted), shown (what is drawn as rows)}]. */
export function shownSections(layout, { sort = null, valueOf = () => null, flagOf = () => null, filter = null } = {}){
  return layout.sections.map(s => {
    let m = filter ? s.syms.filter(x => flagOf(x) === filter) : s.syms.slice();
    m = sortSymbols(m, sort, valueOf);
    return { ...s, matched: m, shown: s.collapsed ? [] : m };
  });
}

/* ---------------- flags ---------------- */
export const FLAGS = Object.freeze([
  { id: "red", label: "Red" }, { id: "orange", label: "Orange" }, { id: "green", label: "Green" },
  { id: "blue", label: "Blue" }, { id: "purple", label: "Purple" },
]);
export const FLAG_IDS = FLAGS.map(f => f.id);
export const normFlag = v => FLAG_IDS.includes(v) ? v : null;
export const flagOf = (list, sym) => normFlag(isObj(list?.flags) ? list.flags[sym] : null);
/** Flag `sym` with colour `id` (null / unknown: no flag). Returns true when it changed. */
export function setFlag(list, sym, id){
  if(!isObj(list.flags)) list.flags = {};
  const f = normFlag(id), was = flagOf(list, sym);
  if(f === was) return false;
  if(f) list.flags[sym] = f; else delete list.flags[sym];
  return true;
}
export const flagLabel = id => FLAGS.find(f => f.id === id)?.label || "";

/* ---------------- drag and drop ---------------- */
/** The insertion point nearest to `y` among `slots` ([{y, secId, before}]; `before` null = the
    section's end), or null when there is none. */
export function nearestSlot(slots, y){
  let best = null, d = Infinity;
  for(const s of slots){ const x = Math.abs(s.y - y); if(x < d){ d = x; best = s; } }
  return best;
}

/* ---------------- pasting many symbols ---------------- */
const TOKEN = /^\$?[A-Z0-9^.=&\-]{1,20}$/;
/** Final audit TVSYM: a word typed in TradingView's spelling (upper case, as typed) that reads back as a symbol. */
const tvWord = x => /^[A-Z0-9^.=&\-:!_]+$/.test(x) && isTradingViewSpelling(x) && SYMBOL_RE.test(fromTradingView(x));
/** True when `text` typed or pasted into the add box is a list of tickers rather than one search:
    it has a comma, semicolon, tab or line break, or two or more words that all look like tickers
    as typed (upper case: "AAPL MSFT"; "apple inc" is a search). Final audit TVSYM: a ticker in
    TradingView's spelling counts as one ("SP:SPX TVC:TNX"), and so does ONE such ticker alone when
    it has an EXCHANGE: prefix or is a "1!" future ("TVC:TNX", the text Copy symbols gives for a
    one-symbol list), which Yahoo's search would not find: it becomes the one "Add 1 symbol" result.
    A bare word alone ("EURUSD", "SPX", "BRK.B") is still a search, as before. */
export function looksLikeList(text){
  const t = String(text ?? "").trim();
  if(!t) return false;
  if(/[,;\t\r\n]/.test(t)) return t.split(/[,;\s]+/).filter(Boolean).length > 1;
  const w = t.split(/\s+/);
  if(w.length === 1) return /[:!]/.test(w[0]) && tvWord(w[0]);
  return w.every(x => TOKEN.test(x) || tvWord(x));
}
/** The tickers in `text` (split at commas, semicolons and whitespace; a leading "$" dropped; upper
    case; each once, in order) and the pieces that cannot be symbols. Final audit NEWS: a piece that
    starts with "###" (up to the next comma, semicolon, tab or line break) is a section marker of
    TradingView's plain-text watchlist, which the list menu's "Export list as text" writes
    ("###Futures & FX,GC=F,..."): it is skipped (its name is in `sections`), so its words never read
    as symbols ("&" and "FX" are both of the server's symbol rule) and that text pasted back adds the
    same symbols; they join the list as any pasted symbol does (the section of their kind).
    Fix round 1: only in TradingView's shape, a marker with its comma right after it ("###Tech,AAPL"), or the last
    piece with text with a comma right before it ("...,AAPL,###Empty", an empty section at the end; a line end may
    follow, as in a saved file; listText always writes that comma): any other "###" piece (ended by a semicolon, a
    tab or a line break, or the last line of hand-written text) is hand-written text and is split at whitespace as
    any piece ("### Tech: AAPL MSFT" on a line of its own, first or last, adds AAPL and MSFT and reports "###" and
    "Tech:" as not symbols, as before this part; it had swallowed the two symbols without a word).
    Final audit TVSYM: each piece in TradingView's spelling is read back into Yahoo's (tv-symbols.js
    fromTradingView: "TVC:TNX" and "TNX" -> ^TNX, "COMEX:GC1!" and "GC1!" -> GC=F, "FX_IDC:EURUSD" and
    "EURUSD" -> EURUSD=X, "CRYPTO:BTCUSD" -> BTC-USD, "NYSE:BRK.B" and "BRK.B" -> BRK-B), the export's
    own and TradingView's; a Yahoo spelling is never changed, and one spelling of either kind of the
    same symbol is added once. */
export function parseTickers(text){
  const symbols = [], invalid = [], sections = [];
  const parts = String(text ?? "").split(/([,;\t\r\n]+)/);       // piece, separator, piece, ..., piece
  let last = parts.length - 1;
  while(last > 0 && !parts[last].trim()) last -= 2;               // the last piece with text in it
  for(let i = 0; i < parts.length; i += 2){
    const p = parts[i].trim(), after = parts[i + 1] || "", before = i ? parts[i - 1] : "";
    if(p.startsWith("###") && (after[0] === "," || (i >= last && before.endsWith(",")))){
      const n = p.slice(3).trim(); if(n && !sections.includes(n)) sections.push(n); continue;
    }
    for(const raw of p.split(/\s+/)){
      const x = fromTradingView(raw.trim().replace(/^\$/, "").toUpperCase());
      if(!x) continue;
      if(SYMBOL_RE.test(x)){ if(!symbols.includes(x)) symbols.push(x); }
      else if(!invalid.includes(raw.trim())) invalid.push(raw.trim());
    }
  }
  return { symbols, invalid, sections };
}
/** Whether a search answer confirms ticker `sym`: one of its quotes has exactly that symbol. */
export const searchConfirms = (answer, sym) => (answer?.quotes || []).find(q => K(q?.symbol) === K(sym)) || null;
/** The words of the report after adding many: "Added 3: AAPL, MSFT, NVDA. Already listed: SPY. Not found: XYZQ." */
export function bulkReport({ added = [], listed = [], missing = [], invalid = [], failed = [] }){
  const names = xs => xs.length > 6 ? `${xs.slice(0, 6).join(", ")} and ${xs.length - 6} more` : xs.join(", ");
  const parts = [];
  parts.push(added.length ? `Added ${added.length}: ${names(added)}.` : "Nothing added.");
  if(listed.length) parts.push(`Already listed: ${names(listed)}.`);
  if(missing.length) parts.push(`Not found: ${names(missing)}.`);
  if(invalid.length) parts.push(`Not symbols: ${names(invalid)}.`);
  // fix round 1: the search not answering, or its empty answer not confirmed by a quote either way
  if(failed.length) parts.push(`Could not check: ${names(failed)}.`);
  return parts.join(" ");
}

/* ---------------- the document's list cleaned for drawing ---------------- */
/** The list's view settings read for drawing: sort, fourth column, flag filter (each cleaned). */
export function listView(list){
  return { sort: normSort(list?.sort), column: normColumn(list?.column), filter: normFlag(list?.flagFilter) };
}
export { fin as isFiniteNumber };
