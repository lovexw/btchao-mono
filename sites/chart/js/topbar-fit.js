/* ---------------- final audit A5: the top bar never runs past the window ----------------
   app.css hides the bar's parts at breakpoints measured with the default watchlist's symbols (the logo's text below
   1,425 px, the chart group's labels and the exchange badge below 1,330, the type badge below 1,210, ...). A symbol's
   texts can still be longer than those measures: ^TNX's "Cboe Indices" badge and four-decimal change ran the bar 5 px
   past the window at 1,426-1,430 px. So the bar is measured too: while #topbar is wider than its box, it gives way one
   more step (data-fit="1 2 …" on #topbar; app.css; the steps are responsive.js FIT_STEPS), in the breakpoints' own
   order, until it fits. Each fix starts again from no step, so a wider window or shorter texts give the parts back.
   A ResizeObserver on the bar and on each of its parts (the window's width, the quote's and the badges' texts, a part
   shown or hidden, the controls the layout moves into More, the fonts once they are in) reads the bar after the
   browser's own layout, so a check while it fits costs nothing and writes nothing; only a bar that is too wide, or one
   that has taken steps, is fixed, in the next frame (a change made inside the observer's callback would be a resize
   loop).
   Fix round 1: a bar that has taken steps is not fixed again at every report while nothing could change the answer (a
   live price's text changing width reported about 1.3 times a second, each fix writing data-fit up to level + 1 times,
   each with a forced layout). A fix notes what giving its last step back needs: that step's width, beyond the room the
   bar spares now (the spacer's width over its minimum), and what it was measured with (the bar's width, the texts the
   steps hide, the pointer). A later report fixes again only when the bar no longer fits, when that room is there, or
   when one of those changed (the fonts coming in count as one); otherwise it reads three things and writes nothing. A
   bar that does not fit with every step taken is left so (fewer steps are wider still). */
import { $ } from "./dom.js";
import { fitLevel, fitTokens, FIT_STEPS } from "./responsive.js";

let level = 0, queued = false, started = false, ro = null, last = null;
/** Measurement hook: observer checks, fixes run, probes (one per step tried), checks that needed no fix with steps taken
    (fix round 1), and how many steps the bar takes now. */
export const topbarFitStats = { checks: 0, fixes: 0, probes: 0, skips: 0, get level(){ return level; } };

const fits = bar => bar.scrollWidth <= bar.clientWidth;
function put(bar, n){
  const v = fitTokens(n);
  if(v){ if(bar.getAttribute("data-fit") !== v) bar.setAttribute("data-fit", v); }
  else if(bar.getAttribute("data-fit") !== null) bar.removeAttribute("data-fit");
}
/** Fix round 1: the room the bar spares now: its spacer's width over the spacer's minimum (app.css .tb-spacer: flex
    1 1 0, min-width 8 px); null without a spacer on show. */
function spare(bar){
  const sp = [...bar.children].find(x => x.classList?.contains("tb-spacer"));
  if(!sp) return null;
  const w = sp.getBoundingClientRect().width, min = parseFloat(globalThis.getComputedStyle?.(sp)?.minWidth) || 0;
  return w > 0 && w + 0.5 >= min ? w - min : null;
}
/** Fix round 1: what a step's width depends on besides the window: the texts the steps hide (the logo's, the chart
    group's labels, the badges, the session's word) and the pointer (a finger's controls are 40 px). */
const sigOf = bar => [...bar.querySelectorAll(".logo-txt, .tb-lbl, .sym-badge, #qStateTxt")].map(x => x.textContent).join("|")
                     + (globalThis.matchMedia?.("(pointer: coarse)")?.matches ? "|coarse" : "");
/** Take the fewest steps the bar needs now (measured; each step tried in order from none). Returns the steps taken. */
export function fitTopbar(){
  const bar = $("#topbar"); if(!bar) return level;
  topbarFitStats.fixes++;
  const wide = [];                                         // the bar's scrollWidth with n steps taken (each probe)
  level = fitLevel(n => { topbarFitStats.probes++; put(bar, n); wide[n] = bar.scrollWidth; return !fits(bar); }, FIT_STEPS);
  put(bar, level);
  // fix round 1: giving the last step back needs the bar to spare its width (level - 1's overflow, plus the room it
  // spares now); kept with what it was measured with
  const room = level > 0 ? spare(bar) : null;
  last = room != null && Number.isFinite(wide[level - 1]) ? { width: bar.clientWidth, sig: sigOf(bar), need: wide[level - 1] - bar.clientWidth + room } : null;
  return level;
}
/** The observer's check: nothing while the bar fits with no step taken; else a fix in the next frame (fix round 1: with
    steps taken, only when it could change the answer). */
function check(){
  const bar = $("#topbar"); if(!bar) return;
  topbarFitStats.checks++;
  if(level === 0 && fits(bar)) return;
  if(level >= FIT_STEPS && !fits(bar)){ topbarFitStats.skips++; return; }      // (every step taken and still too wide)
  if(level > 0 && last && fits(bar) && bar.clientWidth === last.width && sigOf(bar) === last.sig){
    const room = spare(bar);
    if(room != null && room + 0.5 < last.need){ topbarFitStats.skips++; return; }
  }
  if(queued) return;
  queued = true;
  requestAnimationFrame(() => { queued = false; fitTopbar(); });
}
/** Watch the bar (main.js boot, after the layout is applied). */
export function initTopbarFit(){
  const bar = $("#topbar"); if(!bar || started) return;
  started = true;
  // fix round 1: the fonts coming in change every step's width: measured again then
  globalThis.document?.fonts?.ready?.then?.(() => { last = null; check(); }).catch?.(() => {});
  if(typeof ResizeObserver !== "function"){ fitTopbar(); return; }
  ro = new ResizeObserver(check);
  for(const x of [bar, ...bar.children]) ro.observe(x);
}
/** Tests: a fresh start on another page. */
export function resetTopbarFitForTests(){ ro?.disconnect?.(); ro = null; level = 0; queued = false; started = false; last = null;
  topbarFitStats.checks = 0; topbarFitStats.fixes = 0; topbarFitStats.probes = 0; topbarFitStats.skips = 0; }
