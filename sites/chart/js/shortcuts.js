/* ---------------- item 40: the app's shortcuts: one registry, its keys, its tooltips ----------------
   registerCommand(spec) (the spec: js/shortcuts-model.js) adds a command; js/commands.js registers the app's.
   A later item adds its own the same way, and it is at once a key, a tooltip's hint (data-cmd="<id>" on the
   control), a row of the help overlay and an entry of the palette. registerPaletteSource(id, fn) adds entries
   the palette makes when it opens (watchlists; item 39's layouts): fn() -> [{ id, label, group, run, ... }].

   The keys (onShortcutKey, called by main.js for every key no dialog took):
   - none while the focus is in an input, select, textarea or contenteditable, none while a dialog, a menu or
     the More panel is open (they have their own), none that a component already took (preventDefault), and
     the arrows / Home / End not where they scroll the panel that has the focus;
   - a held key's auto-repeat runs only commands that say `repeat`;
   - any other letter, digit or "^" starts the symbol search with it, as before. A letter key (L, F, T) is
     both: the app waits LETTER_WAIT_MS for the next key. Typing on is the search ("TSLA"), Enter searches the
     one letter (T = AT&T), Escape (or Backspace, as in the search's box) forgets it, nothing more: the command runs.
     A small note says so meanwhile.
     With Settings > Chart > "Single-letter shortcuts" off every letter is the search at once.
   - a digit (or D, W, M) starts the search too, where an interval's code is the first result: "5, Enter". */
import { $, toast } from "./dom.js";
import { state } from "./state.js";
import { normPrefs } from "./prefs.js";
import { createRegistry, isTyping, isLetterKey, scrollsHere, keysText, ariaKeys } from "./shortcuts-model.js";
import { setTipKeys } from "./tooltip.js";

export const LETTER_WAIT_MS = 600;
const registry = createRegistry();
const sources = new Map();
export const registerCommand = spec => registry.register(spec);
export const unregisterCommand = id => registry.unregister(id);
export const commandOf = id => registry.get(id);
/** The registry itself (the overlay, tests). */
export const shortcutRegistry = registry;
export function registerPaletteSource(id, fn){ if(id && typeof fn === "function") sources.set(id, fn); else sources.delete(id); }
/** What the palette lists now: the registered commands, then each source's entries. */
export function paletteItems(){
  const out = registry.runnable().map(c => ({ id: c.id, label: c.label, group: c.group, keywords: c.keywords || "", keys: lettersOn() || !c.parsed.some(isLetterKey) ? c.keys : [],
                                              typed: c.typed, checked: c.checked ? c.checked() : null, run: () => runCommand(c.id, { from: "palette" }) }));
  for(const [, fn] of sources){
    try{ for(const x of fn() || []) if(x && x.id && x.label && typeof x.run === "function") out.push({ keywords: "", keys: [], typed: [], checked: null, ...x }); }
    catch(e){ console.error(e); }
  }
  return out;
}
/** Run command `id`: its why() is said instead when it has one. False when it cannot run. */
export function runCommand(id, ctx = {}){
  const c = registry.get(id);
  if(!c || !c.run || (c.when && c.when() === false)) return false;
  const why = c.why ? c.why() : "";
  if(why){ toast(why); return false; }
  c.run(ctx);
  return true;
}
const lettersOn = () => normPrefs(state.prefs).letterKeys;

/* ---- tooltips and aria-keyshortcuts ---- */
const shownKeys = c => c && (lettersOn() || !c.parsed.some(isLetterKey)) ? keysText(c) : "";
function tipKeys(el){
  const k = shownKeys(registry.get(el.dataset.tipCmd || el.dataset.cmd));       // tipCmd: the tooltip is about another command just now
  return k && el.dataset.cmdNote ? `${k}: ${el.dataset.cmdNote}` : k;
}
/** aria-keyshortcuts on every control that names a command (data-cmd): after a command is added, or the rail's
    tabs are made. A typed code ("5 then Enter") is a sequence, which that attribute cannot say. */
export function paintKeyAttrs(root = document){
  for(const el of root.querySelectorAll("[data-cmd]")){
    const c = registry.get(el.dataset.cmd), v = c && shownKeys(c) ? ariaKeys(c) : "";
    if((el.getAttribute("aria-keyshortcuts") || "") === v) continue;
    if(v) el.setAttribute("aria-keyshortcuts", v); else el.removeAttribute("aria-keyshortcuts");
  }
}
/** Settings keys changed (toolbar.js applyPrefs: the Settings dialog, another tab). */
export function shortcutPrefsChanged(changed){
  if(!changed.includes("letterKeys")) return;
  cancelLetter();
  if(typeof document !== "undefined" && document.querySelectorAll) paintKeyAttrs();
}

/* ---- the letter that waits ---- */
let wait = null;                 // { ch, cmd, timer }
let hintEl = null;
function showHint(ch, cmd){
  if(!hintEl || !hintEl.isConnected){
    hintEl = document.createElement("div"); hintEl.id = "keyHint"; hintEl.setAttribute("aria-hidden", "true");
    document.body.append(hintEl);
  }
  hintEl.textContent = "";
  const k = document.createElement("kbd"); k.textContent = ch;
  const s = document.createElement("span"); s.textContent = `${cmd.label} · keep typing for a symbol`;
  hintEl.append(k, s);
  hintEl.hidden = false;
}
const hideHint = () => { if(hintEl) hintEl.hidden = true; };
function endWait(){ if(!wait) return null; clearTimeout(wait.timer); const w = wait; wait = null; hideHint(); return w; }
/** Forget a waiting letter key (Escape, a press, the window left). True when one was waiting. */
export const cancelLetter = () => !!endWait();
export const letterWaiting = () => wait ? wait.ch : null;
function waitLetter(ch, cmd, e){
  endWait();
  wait = { ch, cmd, timer: setTimeout(() => { const w = endWait(); if(w && !env.blocked()) runCommand(w.cmd.id, { event: e, from: "key" }); }, LETTER_WAIT_MS) };
  showHint(ch, cmd);
}

/* ---- the keys ---- */
let env = { blocked: () => false, search: () => {} };
let started = false;
/** main.js boot. blocked(): a dialog, a menu or the More panel is open; search(text, enterEvent): the symbol
    search opens with `text` typed (enterEvent: Enter was pressed on it too). */
export function initShortcuts({ blocked, search }){
  env = { blocked, search };
  setTipKeys(tipKeys);
  if(started) return;
  started = true;
  // while a letter waits its next key is the app's before any component's (a watchlist row takes Enter itself)
  document.addEventListener("keydown", e => { if(wait && takeWaiting(e)) e.stopPropagation(); }, true);
  // a press anywhere, or leaving the window, is no pause after a letter
  document.addEventListener("pointerdown", cancelLetter, true);
  if(typeof window !== "undefined" && typeof window.addEventListener === "function") window.addEventListener("blur", cancelLetter);
}
const styleOf = el => typeof getComputedStyle === "function" ? getComputedStyle(el) : null;
const MODIFIER = new Set(["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock"]);
/** The character a key types for the symbol search (upper case), or null. */
const typedChar = e => !e.ctrlKey && !e.altKey && !e.metaKey && /^[a-zA-Z0-9^=-]$/.test(e.key) ? e.key.toUpperCase() : null;
/** Keys that take the waiting letter back and do nothing else. Backspace corrects it, as it did in the box the letter
    opened (a watchlist row would remove its symbol on it, and on Delete). */
const TAKES_BACK = new Set(["Escape", "Backspace", "Delete"]);
/** The key after a waiting letter: the search (typed on, or Enter), taken back (Escape, Backspace), or a key of its own
    (the letter is forgotten and the key goes on). True when it was used. */
function takeWaiting(e){
  if(e.isComposing || MODIFIER.has(e.key)) return false;
  if(isTyping(e.target) || env.blocked()){ cancelLetter(); return false; }
  const ch = typedChar(e);
  if(ch && e.repeat && ch === wait.ch){ e.preventDefault(); return true; }      // the same press, still held
  const w = endWait();
  const enter = e.key === "Enter" && !e.ctrlKey && !e.altKey && !e.metaKey;
  if(!ch && !enter && !TAKES_BACK.has(e.key)) return false;
  e.preventDefault();
  if(ch || enter) env.search(w.ch + (ch || ""), enter ? e : null);
  return true;
}
/** A keydown no dialog took (main.js). True when it was used. */
export function onShortcutKey(e){
  if(e.isComposing || MODIFIER.has(e.key)) return false;
  if(wait && takeWaiting(e)) return true;
  if(e.defaultPrevented || isTyping(e.target) || env.blocked()) return false;
  const ch = typedChar(e);
  const cmd = registry.find(e);
  if(cmd && !scrollsHere(e.target, e.key, styleOf)){
    e.preventDefault();
    if(!e.repeat || cmd.repeat) runCommand(cmd.id, { event: e, from: "key" });
    return true;
  }
  if(!ch) return false;
  e.preventDefault();
  const own = !e.shiftKey && lettersOn() ? registry.letterFor(ch) : null;
  if(own){ if(!e.repeat) waitLetter(ch, own, e); }
  else env.search(ch, null);
  return true;
}
/** Tests: forget the wiring (a fresh page). */
export function resetShortcutsForTests(){ endWait(); hintEl = null; started = false; env = { blocked: () => false, search: () => {} }; }
