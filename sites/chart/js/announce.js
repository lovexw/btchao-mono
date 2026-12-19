/* ---------------- item 46: the app's live region ----------------
   One polite live region for everything a screen reader should hear without moving focus: item 7's
   #feedAnnounce (role="status", visually hidden) is reused. feed.js writes the data feed's state
   changes into it, the loader the chart views that land, load-ui.js the full-pane message, and
   later items their own news (item 30: an alert fired) through announce(). Toasts are a polite
   region of their own (#toasts, item 45), so a toast's text is not repeated here.
   The same text twice in a row is still spoken (it alternates a trailing no-break space, so the
   region's text changes). announceSoon(key, text) waits until `key` has been quiet for `ms`, so
   a burst (an arrow key held down the watchlist) speaks only the last view.
   Two different texts within MERGE_MS are joined, not replaced: a polite region read once for the
   later text would lose the first (seen live: the full pane's "ChartDesk's local server isn't
   running" was overwritten by the feed's "Data feed offline." a moment later). role="status" is
   aria-atomic, so the joined text is read whole. */
import { $ } from "./dom.js";

let flip = false, lastAt = -Infinity, lastText = "";
const NBSP = String.fromCharCode(0xa0);
export const MERGE_MS = 1500;
const timers = new Map();
/** The region's text for `text` arriving `dt` ms after `prev` was written (pure; tests). */
export function mergedAnnouncement(prev, text, dt){
  const t = String(text).trim();
  if(!(dt < MERGE_MS) || !prev) return t;
  const p = String(prev).trim();
  if(p === t || p.endsWith(t)) return t === p ? t : p;
  const both = `${p} ${t}`;
  return both.length > 320 ? t : both;           // a long run of news: the newest alone
}
/** Speak `text` now (polite). Returns the text written (tests), or "" when nothing was. */
export function announce(text){
  if(typeof document === "undefined" || !document || typeof document.querySelector !== "function") return "";
  const el = $("#feedAnnounce");
  if(!el || !text) return "";
  const now = Date.now();
  const body = mergedAnnouncement(lastText, text, now - lastAt);
  lastAt = now; lastText = body;
  flip = !flip;
  const t = flip ? body : body + NBSP;
  el.textContent = t;
  return t;
}
/** Speak `text` once `key` has had no newer text for `ms` (the latest wins). */
export function announceSoon(key, text, ms = 700){
  clearTimeout(timers.get(key));
  if(!text){ timers.delete(key); return; }
  // spoken on the page it was meant for (a test's fake page may be gone by then)
  const doc = typeof document !== "undefined" ? document : null;
  timers.set(key, setTimeout(() => { timers.delete(key); if(typeof document !== "undefined" && document === doc) announce(text); }, ms));
}
/** Tests: forget what was spoken last (no join with an earlier case's text). */
export function resetAnnounceForTests(){ lastAt = -Infinity; lastText = ""; }
/** Forget a pending announceSoon(key). */
export function cancelAnnounce(key){ clearTimeout(timers.get(key)); timers.delete(key); }
