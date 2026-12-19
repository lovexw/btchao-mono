/* ---------------- item 38 fix round 1: the time by the data source's clock (pure, no DOM) ----------------
   A bar opens by the exchange's clock, and a PC's own can be a minute off (a Windows time service that
   is not running). The local server compares the PC's clock with the Date header of every answer it gets
   from Yahoo (server/upstream.py ClockOffset) and says so on each /api answer: X-CD-Clock, the seconds to
   add (0 when the clock is right as far as whole seconds tell). Without the header (an old server, the
   /yahoo/ passthrough) the PC's clock stands. Read by the bar countdown (scale.js) and, since the final
   audit (part A3), by everything that tells the time of the market: the session book (market.js: the open
   and the close are met on time, its times handed out on this PC's clock), the status bar's clock, the
   feed pill's times, the alerts' clock and the calendar's today; Settings > Data says when the PC's clock
   is off by CLOCK_SAY_MS or more. Ages and timers stay on the PC's clock (a difference of two of its
   readings is right whatever it is off by). */
let offset = 0;
/** An answer's X-CD-Clock (text; null or not a number: nothing is said, the last one stands). */
export function noteClock(text){
  if(text == null || String(text).trim() === "") return;
  const s = Number(text);
  if(Number.isFinite(s)) offset = Math.round(s * 1000);
}
/** `now` (ms, this PC's clock) by the data source's clock. */
export const sourceNow = (now = Date.now()) => now + offset;
/** Final audit A3: what to add to this PC's clock (ms) for the data source's (0: right, or nothing said yet). */
export const clockOffset = () => offset;
/** Final audit A3: from how far off (ms) Settings > Data says that the PC's clock is wrong. */
export const CLOCK_SAY_MS = 5000;
/** Final audit A3: "81 s slow", "2 min 5 s fast", for an offset `ms` (what sourceNow adds); null under CLOCK_SAY_MS. */
export function clockOffText(ms = offset){
  if(!Number.isFinite(ms) || Math.abs(ms) < CLOCK_SAY_MS) return null;
  const s = Math.round(Math.abs(ms) / 1000), m = Math.floor(s / 60), r = s % 60;
  const amount = s < 120 ? `${s} s` : r ? `${m} min ${r} s` : `${m} min`;
  return `${amount} ${ms > 0 ? "slow" : "fast"}`;
}
