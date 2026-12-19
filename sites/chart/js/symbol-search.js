/* ---------------- the symbol search's request (item 40: shared by js/search.js and js/palette.js) ----------------
   One /api/search per pause in the typing: a newer text (or cancel()) aborts the one that is out on this
   `channel`, and an answer that lands late anyway is dropped. */
import { fetchSearch, abortChannel, isAbortError } from "./api.js";
import { createLatest } from "./requests.js";

/** Keystrokes closer than this make one request (the last one). */
export const SEARCH_DEBOUNCE_MS = 280;
export const TYPE_LABEL = {EQUITY:"股票", ETF:"ETF", INDEX:"指数", CRYPTOCURRENCY:"加密货币", FUTURE:"期货", CURRENCY:"外汇", MUTUALFUND:"基金", OPTION:"期权",
                           RATIO:"比值",            // item 20
                           FRED:"宏观",             // item 25
                           INTERVAL:"周期"};     // item 40

/** { ask(q, delay, { sent, answer(quotes), failed, done }), cancel() }. `sent` when the request goes out;
    then `answer` or `failed`, and `done` after either. Nothing is called for a text that is no longer wanted. */
export function createSymbolSearch(channel){
  const seq = createLatest();
  let timer = null;
  const cancel = () => { clearTimeout(timer); timer = null; seq.cancel(); abortChannel(channel); };
  return {
    cancel,
    ask(q, delay, { sent = null, answer, failed, done = null }){
      cancel();
      timer = setTimeout(async () => {
        timer = null;
        const token = seq.next();
        sent?.();
        let quotes;
        try{ quotes = ((await fetchSearch(q, { channel })).data.quotes || []).filter(r => r.symbol); }      // a stale copy of a search is fine
        catch(e){
          if(isAbortError(e) || !seq.isLatest(token)) return;
          failed();
          done?.();
          return;
        }
        if(!seq.isLatest(token)) return;
        answer(quotes);
        done?.();
      }, delay);
    },
  };
}
