/* Read-only suggestions for Change symbol. Watchlist names come from quotes
   already on screen. Deduplicate history across timeframes and sessions. */
import { SYMBOL_RE, parseFred } from "./userdata.js";
import { parseRatio } from "./compare-model.js";
import { fredTitle } from "./fred-model.js";

export function localSymbols(text, watch, names, entries = [], limit = 30){
  const key = String(text).trim().toUpperCase();
  const all = new Map();
  function include(sym, watched){
    const symbol = String(sym || "").trim().toUpperCase();
    if(!symbol) return;
    const fred = parseFred(symbol);
    if(!fred && !SYMBOL_RE.test(symbol) && !parseRatio(symbol)) return;
    const r = all.get(symbol);
    if(r){
      if(!watched) r.saved = true;
      return;
    }
    const shortname = (fred ? fredTitle(fred.id) : names?.(symbol)) || "";
    all.set(symbol,{symbol, shortname, watched, saved:!watched});
  }
  for(const sym of watch || []) include(sym,true);
  for(const entry of entries || []) include(entry.sym,false);
  const rank = r => !key ? 0 : r.symbol === key ? 0 : r.symbol.startsWith(key) ? 1 :
    r.symbol.includes(key) ? 2 : r.shortname.toUpperCase().includes(key) ? 3 : 4;
  return [...all.values()].filter(r=>rank(r)<4).sort((a,b)=>rank(a)-rank(b))
    .slice(0,limit).map(r=>({
      symbol:r.symbol, shortname:r.shortname, local:true,
      typeDisp:r.watched ? (r.saved ? "Watchlist + saved" : "Watchlist") : "Saved"
    }));
}
