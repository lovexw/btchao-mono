/* ---------------- sub-pane heights, separators and folds (item 44; item 41 part 2: the library's native panes) ----------------
   The chart column (#chartCol) stacks the main pane and its sub-panes (item 36: one per pane instance, any number, made by
   chart-instance.js columnPanes, and the relative strength's: any `.pane.sub` host with a `data-pane` key).
   Item 41 part 2: the panes are ONE lightweight-charts chart's (chart.js: its pane 0 the main pane, pane i + 1 the i-th
   sub-pane), drawn in a `.cd-stack` inside the main pane's host that is as tall as the whole column (--stack-h, written
   here). The hosts are the boxes laid over the library's panes (the legend, the labels, the drawing overlay, the corner
   mark): the main host as tall as the library's pane 0, then a 1 px separator, each sub-pane host as tall as its pane, the
   last open host also holding the time axis the library draws under its last pane. #41 fix round 1 (4.2.0's look): the
   axis is under the last pane that is not folded, as 4.2.0 drew it; the folded panes under that one (axisPlan's tail) lie
   below the chart (the stack is that much shorter), each its label's strip under the app's separator, their library
   panes at the library's least. #41 fix round 2 (a checker's finding: those least panes and their separators were a
   covered 3 px strip each between the last open pane's plot and the axis, where the price axis' border, the grid's
   vertical lines and the crosshair's stopped short): their rows of the library's table are collapsed (chart.js
   setCollapsed, app.css), so the axis lies right under that plot, and the app's separator over each strip takes their
   3 px (TAIL_SPLIT: 4 px, 4.2.0's splitter); a maximised pane's axis likewise, the panes under it collapsed and their
   hosts (2 px each, covered) under the axis. This module:
   - decides the panes' heights by item 44's rules (layout-model.js fitPaneHeights: main pane at least 160 px, #41 fix
     round 1: and the 3 px a separator the library's thinner separators leave over 4.2.0's, mainLeast; a sub-pane at
     least 60 px, a folded one 24 px: its label; a maximised one the whole room, the others the library's least), as
     4.2.0 fitted its hosts (#41 fix round 1: the time axis inside the last open pane's height, so every sub-pane is as tall
     as on 4.2.0 and a pane's kept height means what it meant there), hands them to the chart as its stretch factors
     (view.setPaneHeights: px, summing to the panes' room: the chart's height without its separators and time axis; the
     last open pane without the axis), and writes the hosts' heights (--pane-h);
   - follows what the library laid out (followPanes, at each paint of the chart: main.js painted): a drag of the library's
     OWN separators changes two panes' stretch factors, and the hosts (and the drawing overlay) follow in the same frame;
     when such a drag ends, its move goes through item 44's drag rule (layout-model.js dragSplit: only the two panes next
     to it change, each kept at the app's minimum; the library's own drag stops at 30 px), those two heights are kept as the
     panes' chosen heights (model.paneHeights, persist "view") and the column is laid out again (fix round 1); and the
     library's hover band is taken off any separator the pointer was not let go over (fix round 2: 5.3.0 leaves it on);
   - keeps a focusable 1 px `.pane-split` (role="separator") over each library separator for the keyboard (item 46):
     ArrowUp / ArrowDown move it 8 px (Shift 40), Enter resets the pane under it to 118 px; a double-click on the library's
     separator resets that pane too. A separator next to a folded pane cannot be dragged (item 44: fixed), and none while a
     pane is maximised (the chart's layout.panes.enableResize);
   - folds a sub-pane to its 24 px label (40 px under a finger: item 46 fix round 1) and back (the label's fold button,
     legend.js): its library pane is that tall and covered by the folded host (app.css; fix round 1: never the time axis
     under it, --axis-h), or (#41 fix round 1) under the last open pane, its strip below the chart's time axis; a separator
     next to a folded pane is marked fixed on the library's own cell (no drag zone);
   - lays the column out again whenever it changes size, a pane opens or closes, the stale banner comes and goes, or the
     library's time axis gets its height (the chosen heights themselves are kept, so a window made smaller and larger again
     shows them as chosen).
   Heights and folds are saved per pane key in view.paneHeights / view.paneFolded (persist "view").
   Item 39 (part 1): a column of panes is one chart instance's (js/chart-instance.js: its "col" host, its model's
   paneHeights / paneFolded, its view); what this module keeps for it (the splitters, the heights written, a drag) is the
   instance's record, and every function takes the instance. */
import { persist } from "./state.js";
import { PANE, fitPaneHeights, dragSplit, separatorStep, cleanPaneHeight } from "./layout-model.js";
import { forEachChart } from "./chart-instance.js";
import { syncOverlaySize } from "./drawings.js";
import { renderLegend } from "./legend.js";
import { setTip } from "./tooltip.js";
import { instancesOf, instName } from "./indicator-model.js";     // item 36

const NAMES = { rsi: "RSI", macd: "MACD", rs: "relative strength" };
/** Item 36: a pane's name for its splitter: its instance's ("RSI 14", "MACD 12 26 9"), else the old names. */
const nameOf = (key, inst = null) => { const x = inst ? instancesOf(inst.model).find(i => i.id === key) : null; return x ? instName(x) : NAMES[key] || key.toUpperCase(); };
/** Measurement hook: layouts run, height writes, library drags kept, follows of the library's layout. */
export const paneStats = { layouts: 0, writes: 0, syncs: 0, frames: 0, follows: 0, kept: 0 };
/** Item 41 part 2: the library's separator (1 px) and the least it lays a pane out at (2 px: a maximised pane's others). */
export const LIB_SEP = 1, LIB_MIN = 2;
/** #41 fix round 2: the app's separator over a folded pane's strip under the time axis: its own 1 px and the 3 px of that
    pane's library separator and least pane, whose rows are collapsed above the axis (4 px: 4.2.0's splitter). */
export const TAIL_SPLIT = LIB_SEP + LIB_SEP + LIB_MIN;

/* Item 39: what this module keeps for one chart's column. */
const LAYER = Symbol("panes");
const my = inst => inst.layer(LAYER, () => ({
  splits: new Map(),               // pane key -> its splitter element
  shownH: new Map(),               // host key ("main" or a pane key) -> the --pane-h last written (px)
  want: null,                      // the heights last handed to the chart ({main, key: px}) and the room and axis they were for
  libDrag: null,                   // a drag of the library's own separator in progress ({key, above, id})
  ro: null,
  dispose(){ this.ro?.disconnect(); this.ro = null; },
}));

const col = inst => inst.host("col");
const hostsNow = inst => { const c = col(inst); return c ? [...c.querySelectorAll(".pane.sub")] : []; };
const keyOf = host => host.dataset.pane;
const folded = (inst, key) => { const pf = inst.model.paneFolded; return !!(pf && pf[key]); };
const want = (inst, key) => inst.model.paneHeights && inst.model.paneHeights[key];
/** Item 46 fix round 1: a folded pane is as tall as its label's buttons: 24 px, 40 px under a
    finger (pointer: coarse; js/layout.js lays the column out again when the pointer kind changes). */
export function foldedHeight(){
  let coarse = false;
  try{ coarse = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches === true; }catch{}
  return coarse ? PANE.foldedTouch : PANE.folded;
}

function makeSplit(key){
  const s = document.createElement("div");
  s.className = "pane-split";
  s.dataset.for = key;
  s.setAttribute("role", "separator");
  s.setAttribute("aria-orientation", "horizontal");
  s.setAttribute("aria-valuemin", String(PANE.paneMin));
  s.tabIndex = 0;
  return s;
}
/** Item 36: the splitter's words name its pane (an instance's name follows its parameters). Item 41 part 2: the pointer
    drags the library's own separator under it; the keyboard moves this one. */
function nameSplit(s, name){
  if(s._cdName === name) return;
  s._cdName = name;
  s.setAttribute("aria-label", `Resize the ${name} pane`);
  setTip(s, `Drag to resize the ${name} pane; double-click (or Enter) to reset; arrow keys move it`);
}
/** A splitter right above every sub-pane host of chart `inst` (created once per key, moved back if a host moved).
    Item 36: a pane host that went (its instance removed) takes its splitter with it. */
function ensureSplits(inst){
  const c = col(inst); if(!c) return;
  const L = my(inst), splits = L.splits, hosts = hostsNow(inst), keys = new Set(hosts.map(keyOf));
  for(const [key, s] of [...splits]) if(!keys.has(key)){ s.remove?.(); splits.delete(key); L.shownH.delete(key); }
  for(const host of hosts){
    const key = keyOf(host); if(!key) continue;
    let s = splits.get(key);
    if(!s){ s = makeSplit(key); splits.set(key, s); }
    nameSplit(s, nameOf(key, inst));
    const kids = c.children, i = Array.prototype.indexOf.call(kids, host);
    if(kids[i - 1] !== s) c.insertBefore(s, host);
  }
}
const setAttr = (el, k, v) => { if(el.getAttribute(k) !== v) el.setAttribute(k, v); };

/** The column's height for the panes: without the stale banner while it is in the column. */
function availHeight(inst){
  const c = col(inst), banner = inst.host("banner");
  const bh = banner && !banner.hidden && c.contains?.(banner) !== false ? banner.offsetHeight || 0 : 0;
  return Math.max(0, (c.clientHeight || 0) - bh);
}
function writeHeight(inst, host, key, h){
  const shownH = my(inst).shownH;
  if(shownH.get(key) === h) return false;
  host.style.setProperty("--pane-h", h + "px");
  shownH.set(key, h); paneStats.writes++;
  return true;
}
const openHosts = inst => hostsNow(inst).filter(h => !h.hidden && keyOf(h));
const hostOf = (inst, key) => openHosts(inst).find(h => keyOf(h) === key);

/** Fix round 1: a length on element `el` (`a` px; 0 when none) as its custom property `prop`: --axis-h, the time axis'
    height (the host holding it; app.css's covers, a folded pane and the panes around a maximised one, leave it uncovered
    at the host's foot), and (#41 fix round 2) --split-h, the height of the app's separator over a folded strip under the
    axis (TAIL_SPLIT). Written only on a change (read back from the element's own style: it keeps it across a layout
    record reset). */
function writeLen(el, prop, a){
  const want = a > 0 ? Math.round(a) + "px" : "0px", cur = el.style.getPropertyValue(prop) || "0px";
  if(cur !== want) el.style.setProperty(prop, want);
}
const writeAxis = (host, a) => writeLen(host, "--axis-h", a);
/** #41 fix round 1 (4.2.0's look, a checker's finding): where the time axis goes. 4.2.0 drew it under the last pane that
    is not folded, with the folded panes under that one below it. So here: `last`, the last open pane not folded ("main"
    when every sub-pane is), holds the axis; the folded panes under it, the `tail`, are laid out below the chart (each its
    label's strip, under the app's own separator), their library panes at the library's least (2 px). While a pane is
    maximised (`max`): the axis under it (#41 fix round 2: was under the library's last pane, a 2 px pane and a separator
    between them), the others at the library's least, and no tail. `under`: the panes under `last`, whose library rows
    (each pane's and the separator above it) are collapsed (#41 fix round 2, chart.js setCollapsed), so the axis lies right
    under `last`'s plot as 4.2.0 drew it. `keys`: the open sub-panes, in order. */
function axisPlan(inst, keys){
  const max = inst.view.maximised?.() || null;
  if(max && keys.includes(max)) return { last: max, tail: [], under: keys.slice(keys.indexOf(max) + 1), max };
  let i = keys.length - 1;
  while(i >= 0 && folded(inst, keys[i])) i--;
  const tail = keys.slice(i + 1);
  return { last: i >= 0 ? keys[i] : "main", tail, under: tail, max: null };
}
/** #41 fix round 1 (4.2.0's heights): the main pane's least height with `n` separators above the open panes over the time
    axis: 4.2.0's 160 px and the 3 px a separator that the library's 1 px separators leave over 4.2.0's 4 px splitters. Item
    44's fit and drag rule hold the main pane at it, so every sub-pane is as tall as on 4.2.0 in every layout (also where
    the price pane is at its least, a 4-chart layout's cells) and the main pane is 3 px a separator taller. */
export const mainLeast = n => PANE.mainMin + Math.max(0, n) * (PANE.split - LIB_SEP);
/** The separators above the open panes over the time axis (`plan`, axisPlan): the panes not in its tail. */
const headCount = (plan, keys) => keys.length - plan.tail.length;
/** A pane's height as the app chooses and keeps it (item 44: its host's, as 4.2.0 had them: the time axis inside the
    pane it is under; a folded pane its label's strip) from the library's height of its pane `h`. */
const fitOfLib = (plan, key, h, axis, fh) => key === plan.last ? h + axis : plan.tail.includes(key) ? fh : h;
/** The hosts over the library's panes `heights` ({main, key: px}): each as tall as its pane; the last open one (`plan`,
    axisPlan) also holding the time axis (`axis` px, its --axis-h), right under its plot (#41 fix round 2: the rows of the
    panes under it collapsed, view.setCollapsed); a tail pane its folded strip under the chart, the app's separator above
    it TAIL_SPLIT tall (the collapsed rows' 3 px and its own line). True when the main host changed (the drawing overlay
    follows). */
function writeHosts(inst, heights, axis, plan = axisPlan(inst, openHosts(inst).map(keyOf))){
  const c = col(inst), L = my(inst), open = openHosts(inst), fh = foldedHeight();
  const hostH = (key, h) => key === plan.last ? h + axis : plan.tail.includes(key) ? fh : h;
  const m = inst.host("main");
  let mainMoved = false;
  if(m && Number.isFinite(heights.main)){
    mainMoved = writeHeight(inst, m, "main", Math.max(0, Math.round(hostH("main", heights.main))));
    writeAxis(m, plan.last === "main" ? axis : 0);
  }
  for(const host of open){
    const key = keyOf(host), h = heights[key];
    if(!Number.isFinite(h)) continue;
    writeHeight(inst, host, key, Math.max(0, Math.round(hostH(key, h))));
    writeAxis(host, key === plan.last ? axis : 0);
    const s = L.splits.get(key);
    if(s){
      setAttr(s, "aria-valuenow", String(Math.round(fitOfLib(plan, key, h, axis, fh))));
      // under the axis the library draws no separator: this one shows the line (app.css), in the room of the collapsed rows
      const under = plan.tail.includes(key);
      if(s.classList.contains("under-axis") !== under) s.classList.toggle("under-axis", under);
      writeLen(s, "--split-h", under ? TAIL_SPLIT : 0);
    }
  }
  if(!c.classList.contains("laid")) c.classList.add("laid");
  inst.view.setCollapsed?.(plan.under);
  markSeparators(inst);
  return mainMoved;
}
/** Chart `inst`'s overlay at its main pane's size now (the host was just made another height). */
function syncOverlay(inst){
  paneStats.syncs++;
  const m = inst.host("main");
  if(m) syncOverlaySize(inst, m.clientWidth, m.clientHeight);
}

/** Lay chart `inst`'s column out: splitters shown with their panes, folds, each pane's height fitted into the column,
    handed to the chart (its stretch factors) and written on the hosts. `sync`: the overlay at its new size in this frame
    (a fold, a reset, a pane shown or hidden). `given` (fix round 1: a separator dragged or moved by a key, applyDrag):
    these heights ({main, key: px}) as they are, instead of the fit, when they are every open pane's and fill the room.
    True when the overlay was redrawn here. */
export function layoutPanes(inst, { sync = false, given = null } = {}){
  const c = col(inst); if(!c) return;
  const L = my(inst), view = inst.view;
  paneStats.layouts++;
  ensureSplits(inst);
  const hosts = hostsNow(inst), open = hosts.filter(h => !h.hidden && keyOf(h));
  for(const host of hosts){
    const key = keyOf(host); if(!key) continue;
    const s = L.splits.get(key), f = folded(inst, key);
    if(s && s.hidden !== host.hidden) s.hidden = host.hidden;
    if(host.classList.contains("folded") !== f) host.classList.toggle("folded", f);
    if(s){
      if(s.classList.contains("fixed") !== f) s.classList.toggle("fixed", f);
      setAttr(s, "aria-disabled", f ? "true" : "false");
    }
  }
  // #41 fix round 1: the folded panes under the last open one (the tail, axisPlan) lie below the chart, each its strip and
  // the app's separator above it; #41 fix round 2: that separator TAIL_SPLIT tall, and the stack still holds the tail's
  // library rows (a separator and a least pane each), collapsed: the stack is the column less the strips and their
  // separators, plus those rows (the stack's foot, empty, lies under the separators). The library keeps its chart's size
  // even (a 701 px column gets a 700 px chart): the stack is made that tall
  const keys = open.map(keyOf), plan = axisPlan(inst, keys), fh = foldedHeight(), T = plan.tail.length;
  const full = Math.max(0, availHeight(inst) - T * (TAIL_SPLIT + fh) + T * (LIB_SEP + LIB_MIN)), stackH = full - (full % 2);
  if(c.style.getPropertyValue("--stack-h") !== stackH + "px") c.style.setProperty("--stack-h", stackH + "px");
  const lay = view.paneLayout ? view.paneLayout() : null;
  if(!lay){ c.classList.remove("laid"); L.want = null; view.applyPaneLayout?.(); return; }     // no chart yet: the main pane fills the column
  const axis = lay.axis || 0;
  let heights, fit;                      // the library's heights of its panes; the heights as the app chooses them (fitOfLib)
  if(plan.max){
    const room = Math.max(0, stackH - keys.length * LIB_SEP - axis);
    heights = { main: LIB_MIN };
    for(const k of keys) heights[k] = LIB_MIN;
    heights[plan.max] = Math.max(LIB_MIN, room - LIB_MIN * keys.length);
    fit = Object.fromEntries(Object.entries(heights).map(([k, h]) => [k, fitOfLib(plan, k, h, axis, fh)]));
  } else {
    // #41 fix round 1 (4.2.0's heights, a checker's finding: the price pane was 22 px shorter): the heights are fitted as
    // 4.2.0 fitted its hosts, the time axis inside the last open pane's (item 44's rules, layout-model.js fitPaneHeights,
    // over the room of the panes above the tail: the stack without their separators and the tail's collapsed 3 px a pane);
    // the library then lays that pane out without the axis. Every sub-pane is as tall as on 4.2.0; the main pane takes what
    // the library's 1 px separators above the axis leave over 4.2.0's 4 px splitters (3 px a separator; under the axis the
    // separators are 4.2.0's 4 px, TAIL_SPLIT), and it is held at 4.2.0's least plus those (mainLeast: so a 4-chart
    // layout's cells, the price pane at its least, fit their sub-panes as 4.2.0 did too)
    const head = keys.slice(0, keys.length - plan.tail.length);
    const room = Math.max(0, stackH - head.length * LIB_SEP - plan.tail.length * (LIB_SEP + LIB_MIN));
    if(given && ["main", ...head].every(k => given[k] > 0) && ["main", ...head].reduce((s, k) => s + given[k], 0) === room){
      fit = { main: given.main };
      for(const k of head) fit[k] = given[k];
    } else {
      const f = fitPaneHeights(room, head.map(k => ({ key: k, want: want(inst, k), folded: folded(inst, k) })), { folded: fh, mainMin: mainLeast(head.length) });
      fit = { main: f.main, ...f.heights };
    }
    for(const k of plan.tail) fit[k] = fh;
    heights = { ...fit };
    heights[plan.last] = Math.max(LIB_MIN, fit[plan.last] - axis);
    for(const k of plan.tail) heights[k] = LIB_MIN;
  }
  view.setPaneHeights(heights);
  L.want = { heights, fit, axis, stackH, plan };
  const least = mainLeast(headCount(plan, keys));
  for(const k of keys){ const s = L.splits.get(k); if(s) setAttr(s, "aria-valuemax", String(Math.max(PANE.paneMin, fit[k] + Math.max(0, fit.main - least)))); }
  const mainMoved = writeHosts(inst, heights, axis, plan);
  view.applyPaneLayout?.();                                 // the corner mark's place (above the axis or not)
  if(sync && mainMoved){ syncOverlay(inst); return true; }
  return false;
}

/** Item 41 part 2: the library painted chart `inst` (main.js painted, from inside its frame): the hosts follow the panes
    it laid out (its own separator dragged; anything else laid out otherwise), the overlay with the main pane. A time axis
    whose height the last layout did not know yet (the chart's first frame) lays the column out again. True when the
    overlay was redrawn here. */
export function followPanes(inst){
  const L = my(inst), view = inst.view, c = col(inst);
  if(!c || !L.want || !view.paneLayout) return false;
  const lay = view.paneLayout();
  if(!lay) return false;
  paneStats.follows++;
  if(lay.axis !== L.want.axis) return layoutPanes(inst, { sync: true });
  // a frame of a size the column is not (the library's own resize before the stack's new height reached it) is not followed
  if(lay.height > 0 && L.want.stackH > 0 && Math.abs(lay.height - L.want.stackH) > 1) return false;
  const moved = writeHosts(inst, lay.heights, lay.axis);
  if(moved){ syncOverlay(inst); return true; }
  return false;
}

/** The heights on screen at the start of a key press: {main, panes: [{key, h, folded}]}. */
function measure(inst, open){
  // the heights last handed to the library (fix round 1: what it lays out at its next frame, so a key pressed again before
  // that frame starts from them, not from the layout it is about to replace; every layout and every drag let go of hands
  // them in); before any, the library's, then what the host was given
  // #41 fix round 1: as the app chooses them (fitOfLib: the time axis inside the last open pane's height, as 4.2.0's)
  const lay = inst.view.paneLayout?.(), L = my(inst), hs = lay ? lay.heights : {}, asked = L.want?.fit || {};
  const plan = L.want?.plan || axisPlan(inst, open.map(keyOf)), axis = L.want?.axis ?? lay?.axis ?? 0, fh = foldedHeight();
  const h = (k, dom) => asked[k] > 0 ? asked[k] : hs[k] > 0 ? fitOfLib(plan, k, hs[k], axis, fh) : L.shownH.get(k) ?? dom;
  return { main: h("main", 0), panes: open.map(x => ({ key: keyOf(x), h: h(keyOf(x), x.clientHeight), folded: folded(inst, keyOf(x)) })) };
}
/** Keep `out` as chart `inst`'s panes' chosen heights (saved with the view). */
function keepHeights(inst, out){
  if(!Object.keys(out).length) return;
  const m = inst.model, ph = { ...(m.paneHeights || {}) };
  for(const [k, h] of Object.entries(out)) ph[k] = cleanPaneHeight(h);
  m.paneHeights = ph;
  persist("view");
}
/** Item 44's drag rule on chart `inst` (fix round 1: the library's separator let go of, and the keyboard's): from the
    heights `start` at its beginning (measure), the separator above open pane `idx` moved `dy` px (down = positive):
    the two panes next to it trade height, each kept at its minimum (layout-model.js dragSplit). They are kept as chosen
    and shown as dragged, every other pane as it was (also in a column too short for every choice, as item 44's drag
    did; the next layout fits the column again). False when nothing moved (a folded pane's separator). */
function applyDrag(inst, start, idx, dy){
  // #41 fix round 1: the main pane held at mainLeast, as the fit holds it (a sub-pane grows as far as on 4.2.0)
  const keys = start.panes.map(p => p.key), plan = my(inst).want?.plan || axisPlan(inst, keys);
  const out = dragSplit(start, idx, dy, { mainMin: mainLeast(headCount(plan, keys)) });
  if(!Object.keys(out).length) return false;
  keepHeights(inst, out);
  const heights = { main: start.main };
  for(const p of start.panes) heights[p.key] = p.h;
  let gave = 0;
  for(const [k, h] of Object.entries(out)){ gave += heights[k] - h; heights[k] = h; }
  heights.main += gave;                  // the main pane takes what it was given (0 unless it is next to the separator)
  layoutPanes(inst, { sync: true, given: heights });
  return true;
}

/* ---- the library's own separators: a drag kept, a double click resets ---- */
/** The two panes a library separator trades height between (the one under it is `key`), or null. */
function libPair(inst, key){
  const keys = ["main", ...openHosts(inst).map(keyOf)], i = keys.indexOf(key);
  return i > 0 ? { key, above: keys[i - 1] } : null;
}
/** A separator next to a folded pane (item 44: its splitter is fixed): it cannot be dragged. */
const sepFixed = (inst, pair) => folded(inst, pair.key) || (pair.above !== "main" && folded(inst, pair.above));
/** A separator that may not be dragged: a fixed one, or any while a pane is maximised (the chart has its separators off
    then; this is the belt to that). */
const libFixed = (inst, pair) => !!inst.view.maximised?.() || sepFixed(inst, pair);
/** Fix round 1: the library's separators next to a folded pane marked (data-cd-fixed on the library's cell: app.css shows
    no drag zone there, so no row-resize cursor or accent on a separator that cannot move, as item 44's fixed splitter, and
    no larger zone under a finger). The library makes a separator when a pane is added (in its own frame), so this runs at
    each layout and each paint followed; an attribute is written only when it changes. */
function markSeparators(inst){
  const seps = inst.view.separators?.();
  if(!seps) return;
  for(const { key, el } of seps){
    const pair = libPair(inst, key), fixed = !!pair && sepFixed(inst, pair);
    if(el && typeof el.hasAttribute === "function" && el.hasAttribute("data-cd-fixed") !== fixed){
      if(fixed) el.setAttribute("data-cd-fixed", ""); else el.removeAttribute("data-cd-fixed");
    }
  }
}
function onLibPress(inst, e){
  const key = inst.view.separatorKey?.(e.target);
  if(key == null) return;
  const pair = libPair(inst, key);
  if(!pair) return;
  if(libFixed(inst, pair)){ e.preventDefault(); e.stopPropagation(); return; }    // the library never sees the press
  if(e.type !== "pointerdown") return;
  // fix round 1: the heights at the press, for the app's own drag rule when it is let go of (endLibDrag)
  const open = openHosts(inst);
  my(inst).libDrag = { ...pair, id: e.pointerId, idx: open.findIndex(h => keyOf(h) === pair.key), start: measure(inst, open),
                       stretch: { ...(inst.view.paneLayout?.()?.stretch || {}) } };
}
/** A drag of a library separator let go of. Fix round 1: the library's own drag stops only at 30 px a pane, so what it
    did is taken as a move of the separator (the pane under it: its height at the press less the height the library left
    it at) and put through item 44's drag rule (applyDrag: from the heights at the press, the two panes next to the
    separator trade height, each kept at its minimum: a sub-pane 60 px, the main pane 160). Those two are kept as chosen
    and shown: no other pane changes, and no height that cannot be shown is saved.
    Fix round 2: `e` is the window's pointerup (or pointercancel; none for a blur). The library's hover band is taken off
    every separator the pointer was not let go over (view.clearSeparatorHover): 5.3.0 leaves it on when the drag ends
    with the pointer off the separator's zone (its floor reached), and nothing else would take it off. */
function endLibDrag(inst, e = null){
  const L = my(inst), d = L.libDrag;
  if(!d) return;
  L.libDrag = null;
  inst.view.clearSeparatorHover?.(e?.type === "pointerup" ? e.target : null);
  const lay = inst.view.paneLayout?.();
  if(!lay) return;
  // the heights the library lays the panes out at from their stretch factors now: a drag let go of in the frame of its last
  // move has its factors set and its layout still to come (the library shares the same room by the same total)
  const S = lay.keys.reduce((s, k) => s + (lay.stretch[k] || 0), 0), room = lay.keys.reduce((s, k) => s + (lay.heights[k] || 0), 0);
  const hOf = k => S > 0 && room > 0 && Number.isFinite(lay.stretch[k]) ? Math.round(lay.stretch[k] / S * room) : lay.heights[k];
  // only what the drag moved (a press let go of where it was keeps the chosen heights: a fit is never a choice)
  if(!lay.keys.some(k => lay.stretch[k] !== d.stretch[k])) return;
  // #41 fix round 1: the pane's height as the app keeps it (the axis inside the last open pane's: fitOfLib)
  const plan = L.want?.plan || axisPlan(inst, openHosts(inst).map(keyOf));
  const below = d.start?.panes?.[d.idx], lib = hOf(d.key), now = Number.isFinite(lib) ? fitOfLib(plan, d.key, lib, lay.axis || 0, foldedHeight()) : lib;
  // the separator moved down by what the pane under it lost
  if(below && below.key === d.key && Number.isFinite(now) && now > 0 && applyDrag(inst, d.start, d.idx, below.h - now)){ paneStats.kept++; return; }
  layoutPanes(inst, { sync: true });
}

/** Reset chart `inst`'s pane `key` to the default height (double-click or Enter on its separator). */
export function resetPaneHeight(inst, key){
  const m = inst.model, ph = { ...(m.paneHeights || {}) };
  ph[key] = PANE.def;
  m.paneHeights = ph;
  persist("view");
  layoutPanes(inst, { sync: true });
}
/** Fold chart `inst`'s sub-pane `key` to its label, or unfold it (its label's fold button). A maximised pane is
    restored first (folding it would leave nothing shown). */
export function setPaneFolded(inst, key, on){
  if(!!on === folded(inst, key)) return;
  if(on && inst.view.maximised()) inst.view.setMaximised(null);
  const m = inst.model, f = { ...(m.paneFolded || {}) };
  if(on) f[key] = true; else delete f[key];
  m.paneFolded = f;
  persist("view");
  layoutPanes(inst, { sync: true });
  renderLegend(inst, m.candles[m.candles.length - 1]);      // the label's fold button and class
}
export const togglePaneFolded = (inst, key) => setPaneFolded(inst, key, !folded(inst, key));
export const isPaneFolded = (inst, key) => folded(inst, key);

function onKey(inst, e){
  const s = e.target.closest?.(".pane-split"); if(!s) return;
  const key = s.dataset.for;
  if(e.key === "Enter"){ e.preventDefault(); resetPaneHeight(inst, key); return; }
  const dy = separatorStep(e.key, e.shiftKey, "horizontal");
  if(dy == null || inst.view.maximised()) return;
  e.preventDefault();
  const open = openHosts(inst), idx = open.findIndex(h => keyOf(h) === key);
  if(idx < 0) return;
  paneStats.frames++;
  applyDrag(inst, measure(inst, open), idx, dy);
}

/** Wire chart `inst`'s separators (delegated on its column) and follow its column's size. initPanes attaches the
    charts on the page; item 39 part 2, a new cell. Item 39 fix round 1: every listener goes with the chart
    (inst.signal), the window's too; its observer with its record. */
export function attachPanes(inst){
  const c = col(inst); if(!c || inst.disposed) return;      // fix round 1: no observer for a chart that is gone
  const L = my(inst), on = { signal: inst.signal };
  // item 41 part 2: a press on the library's separator (capture: before the library sees it)
  c.addEventListener("pointerdown", e => onLibPress(inst, e), { capture: true, signal: inst.signal });
  c.addEventListener("touchstart", e => onLibPress(inst, e), { capture: true, passive: false, signal: inst.signal });
  for(const t of ["pointerup", "pointercancel"]) globalThis.addEventListener?.(t, e => endLibDrag(inst, e), { capture: true, signal: inst.signal });
  globalThis.addEventListener?.("blur", () => endLibDrag(inst), on);
  // a double click on a separator resets the pane under it. Fix round 1: the library's separator is inside the main pane's
  // host and its drag zone reaches 4 px into the panes either side, so the double click is taken here first (capture) and
  // goes no further: no other double click of the chart's under it (an indicator's settings, ind-settings.js; the price
  // scale's fit, scale.js; a drawing's edit, drawings.js)
  c.addEventListener("dblclick", e => {
    const lib = inst.view.separatorKey?.(e.target);
    const key = lib ?? e.target.closest?.(".pane-split")?.dataset.for;
    if(key == null || !libPair(inst, key)) return;
    e.preventDefault();
    if(lib != null) e.stopPropagation();
    resetPaneHeight(inst, key);
  }, { capture: true, signal: inst.signal });
  c.addEventListener("keydown", e => onKey(inst, e), on);
  if(typeof ResizeObserver === "function"){
    L.ro = new ResizeObserver(() => { if(!L.libDrag) layoutPanes(inst); });
    L.ro.observe(c);
    const banner = inst.host("banner"); if(banner) L.ro.observe(banner);
  }
  layoutPanes(inst);
}
/** Wire every chart's separators (main.js boot). */
export function initPanes(){ forEachChart(attachPanes); }
/** Every chart's columns laid out (the pointer kind changed, js/layout.js). */
export function layoutAllPanes(opts){ forEachChart(inst => layoutPanes(inst, opts)); }
/** Item 36 / tests: forget what was written for chart `inst` (a host was replaced). */
export function resetPaneLayout(inst){ const L = my(inst); L.shownH.clear(); L.want = null; }
