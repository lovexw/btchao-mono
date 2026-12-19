/* ---------------- item 40: what the command palette lists (pure, no DOM) ----------------
   paletteRows({ query, items, symbols, typed }) -> [{ head } | { id, item, sure, named, later } | { id, symbol }]
   - nothing typed: every item under its group's heading, in the order given;
   - something typed: the commands found by their name, then the ones found by their group, their keywords or inside
     a word ("related"), then the symbols the search answered with, then the weak matches (fuzzy.js).
   A text of one to five letters can be a ticker (fix rounds 1 and 2): ALL, BA, LOW and NOW also start a word of some
   command's label, and ADA is inside "intraday".
   - Where the search's answer holds the symbol the text names (names(): itself, or with Yahoo's marks: ADA-USD, ^VIX,
     GC=F, JPY=X), the symbols down to that one go over those commands, unless the text is what a command is called:
     its whole label ("notes"), the label without its numbers ("rsi" = RSI (14)) or the code typed for an interval
     ("5m", "D"). The symbols keep the search's own order, so Enter opens the same one as in the symbol search (btc:
     BTC-USD, not the ETF called BTC).
   - A command the text only sits inside a word of is under the symbols whatever they are.
   - Where the search found nothing (or failed) the text itself is offered as a symbol, over what is only related to
     its letters.
   `sure`: Enter may run the row before the symbol search has answered. A command found by its name, or with a ticker's
   letters one that is called exactly that. `later`: once it has answered, whatever it found (a text that can be no ticker
   and is in a command's keywords, "screenshot"). `named`: once it has answered with symbols, none of them the text's
   own (a ticker's letters that a command's name starts with, "zoom"). */
import { fuzzyScore, STRONG } from "./fuzzy.js";
import { typedCode } from "./shortcuts-model.js";

export const MAX_COMMANDS = 30, MAX_WEAK = 6, MAX_SYMBOLS = 10, BY_NAME = 70;
const rowOf = (item, more) => ({ id: "c:" + item.id, item, ...more });
const symRow = s => ({ id: "s:" + s.symbol, symbol: s });
/** Can the text be a US ticker? (One with a sign, "BRK-B", names no command anyway.) */
export const tickerLike = q => /^[a-z]{1,5}$/i.test(q);
const norm = s => String(s ?? "").trim().toLowerCase();
/** Is the text what the command is called? */
export function calls(q, item){
  const t = norm(q), label = norm(item.label);
  if(!t) return false;
  if(label === t || label.replace(/\s*(\([^)]*\)|[\d.,\s]+)$/, "") === t) return true;
  const code = typedCode(q);
  return !!code && (item.typed || []).some(c => typedCode(c) === code);
}
/** Is the text the symbol, or its letters inside the marks Yahoo gives a crypto pair (ADA-USD, UNI7083-USD), an index
    (^VIX), a future (GC=F) or a currency (JPY=X)? */
export function names(q, symbol){
  const t = norm(q), s = norm(symbol);
  return !!t && (s === t || /^\^?([a-z]+?)(?:\d*-usd|=[fx])?$/.exec(s)?.[1] === t);
}
/** Does the text start a word of the command's group or keywords? (Else a related one has it inside a word.) */
const startsKeyword = (q, item) => norm(`${item.group} ${item.keywords || ""}`).split(/[^\p{L}\p{N}]+/u).some(w => w.startsWith(norm(q)));

export function paletteRows({ query = "", items = [], symbols = null, typed = null } = {}){
  const q = String(query ?? "").trim();
  const out = [];
  const add = (head, rows) => { if(rows.length) out.push({ head }, ...rows); };
  if(!q){
    const groups = new Map();
    for(const x of items){ if(!groups.has(x.group)) groups.set(x.group, []); groups.get(x.group).push(x); }
    for(const [group, list] of groups) add(group, list.map(x => rowOf(x)));
    return out;
  }
  const like = tickerLike(q);
  const found = items.map((item, i) => ({ item, i, own: calls(q, item), s: fuzzyScore(q, item.label, `${item.group} ${item.keywords || ""}`) })).filter(x => x.own || x.s > 0)
    .sort((a, b) => b.own - a.own || b.s - a.s || a.i - b.i);
  const strong = found.filter(x => x.own || x.s >= STRONG).slice(0, MAX_COMMANDS);
  const rows = (list, more = {}) => list.map(x => rowOf(x.item, more));
  const own = rows(strong.filter(x => x.own), { sure: true }), named = rows(strong.filter(x => !x.own && x.s >= BY_NAME), like ? { named: true } : { sure: true });
  const rel = strong.filter(x => !x.own && x.s < BY_NAME), near = x => !like || startsKeyword(q, x.item);
  const related = rows(rel.filter(near), like ? {} : { later: true });
  const weak = [...rows(rel.filter(x => !near(x))), ...rows(found.filter(x => !x.own && x.s < STRONG).slice(0, MAX_WEAK))];
  const syms = (symbols || []).filter(s => s && s.symbol).slice(0, MAX_SYMBOLS).map(symRow);
  // the search has answered with nothing, or failed: the text as a symbol, where it can be one
  if(symbols && typed && !syms.length && !(like ? own.length : strong.length)){
    const n = named.length;
    add("Commands", named); add("Symbols", [symRow({ symbol: typed, name: "", typed: true })]); add(n ? "More commands" : "Commands", [...related, ...weak]);
    return out;
  }
  const at = syms.findIndex(r => names(q, r.symbol.symbol));
  if(like && at >= 0 && named.length && !own.length){
    add("Symbols", syms.slice(0, at + 1)); add("Commands", named); add("More symbols", syms.slice(at + 1)); add("More commands", [...related, ...weak]);
    return out;
  }
  const over = at < 0 ? [...own, ...named, ...related] : like ? own : [...own, ...named];
  const under = at < 0 ? weak : like ? [...named, ...related, ...weak] : [...related, ...weak];
  add("Commands", over); add("Symbols", syms); add(over.length ? "More commands" : "Commands", under);
  return out;
}
/** The rows that can be chosen. */
export const choices = rows => rows.filter(r => r.id);
/** The index (among the choices) of the row to select: the one the user moved to while it is still listed, else the first. */
export function selectionAfter(rows, id, moved){
  const c = choices(rows);
  if(!c.length) return -1;
  const i = moved && id ? c.findIndex(r => r.id === id) : -1;
  return i >= 0 ? i : 0;
}
/** Enter on row `r` while the symbol search for this text is still out: wait for its answer? A ticker typed fast must
    open its chart, not run a command its letters happen to match. */
export const waitsForSearch = (r, searching) => !!searching && !(r && r.sure);
/** That Enter, now the answer is here (`found`: it held a symbol): run row `r`? With a ticker's letters only a symbol or
    a command surely meant runs by itself, and one found by its name where the search found symbols but not that one: a
    search that found nothing, or failed, says nothing about the letters. One only related to them never does. */
export const runsAfterSearch = (r, found) => !!r && (!!r.symbol || !!r.sure || !!r.later || (!!found && !!r.named));
