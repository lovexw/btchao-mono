/* Item 6: apply a localhost -> 127.0.0.1 settings carry-over (see carry.js).
   This module is deliberately the FIRST import of main.js and imports only carry.js, so its
   body runs before state.js / api.js read localStorage at evaluation time. It is the one
   module besides main.js with top-level side effects; it calls nothing in other app modules. */
import { isCarryHash, acceptCarry } from "./carry.js";

/** {written, kept} when settings were carried over on this load, else null (main.js toasts it). */
export let carryResult = null;

if((location.protocol === "http:" || location.protocol === "https:") && isCarryHash(location.hash)){
  const hash = location.hash;
  // always drop the fragment: it must not linger in the address bar, history or a bookmark
  try{ history.replaceState(null, "", location.pathname + location.search); }catch{}
  try{ carryResult = acceptCarry(window.localStorage, hash, document.referrer, location.port); }
  catch{ carryResult = null; }
}
