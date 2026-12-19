/* ---------------- item 46: an in-page accessibility checker ----------------
   axe-core is third-party code and cannot be added (no downloads, no new libraries), so this is a
   small checker for the rules that matter most here, run in the page it checks:
       const { auditPage } = await import("/js/a11y-check.js");
       const r = auditPage();            // or auditPage({ coarse: true }) for 40 px targets
       r.violations                      // [{rule, impact, where, message}]
   Final audit A5: it ends the page's transitions in progress first (settleAnimations), so it can be
   run in a background tab, where a fade-in never advances ({settle: false} measures them as they are).
   It is not loaded by the app (nothing imports it); the rule tables and the pure checks are in
   js/a11y-model.js (tested in tests/a11y.test.js). Rules (axe's names where there is one):
   - names (button-name, link-name, label, aria-*-name, aria-dialog-name, image-alt): every shown
     control, input, dialog, menu, listbox, tab panel and image has an accessible name
     (aria-labelledby, aria-label, its label / placeholder, its text, its title);
   - aria-roles, aria-required-parent, aria-required-children, aria-valid-attr-value (token values,
     id references that exist; aria-controls of a collapsed popup may name one made later);
   - aria-hidden-focus, nested-interactive, duplicate-id-aria;
   - color-contrast: each shown text's colour against the backgrounds under it, composited (text
     over the chart canvas is measured against --chart-bg, the canvas' own colour); disabled
     controls are exempt (WCAG 1.4.3);
   - tabindex (no positive tab index), bypass (a skip link first), focus order (a Tab step that
     jumps back up and to the left; final audit A5: each stop measured where focus puts it, scrolled
     into view in the lists around it, the stops reached in order: focusWalk), scrollable-region-focusable,
     target size (24 px; 40 px under a coarse pointer, the plan's rule; a target scrolled out of its
     list is measured too, its room judged among that list's targets; one partly scrolled out has its room judged on its
     visible part, fix round 2; one drawn that the pointer passes through, pointer-events: none, is no target, part A5b;
     one marked data-target-exception, a size the owner chose, is listed in `accepted` with its reason, not as a finding),
     document title and language, no title attributes left
     (item 46 replaced them with the custom tooltip), no horizontal page scroll.
   What a real axe scan would add is listed in docs/IMPLEMENTATION_LOG.md (#46). */
import { parseColor } from "./color.js";
import { ROLES, REQUIRED_CONTEXT, REQUIRED_OWNED, LEAF_ROLES, TOKEN_ATTRS, IDREF_ATTRS, badAriaValue,
         contrastNeed, textContrast, tabOrderJumps, targetTooSmall, focusWalk, visiblePart } from "./a11y-model.js";

const NAME_RULES = {
  button: ["button-name", "critical"], link: ["link-name", "serious"], img: ["image-alt", "critical"],
  checkbox: ["aria-toggle-field-name", "serious"], radio: ["aria-toggle-field-name", "serious"], switch: ["aria-toggle-field-name", "serious"],
  menuitemcheckbox: ["aria-toggle-field-name", "serious"], menuitemradio: ["aria-toggle-field-name", "serious"],
  tab: ["aria-command-name", "serious"], menuitem: ["aria-command-name", "serious"], option: ["aria-command-name", "serious"],
  textbox: ["label", "critical"], searchbox: ["label", "critical"], combobox: ["label", "critical"], spinbutton: ["label", "critical"],
  slider: ["aria-input-field-name", "serious"], listbox: ["aria-input-field-name", "serious"],
  dialog: ["aria-dialog-name", "serious"], alertdialog: ["aria-dialog-name", "serious"],
  menu: ["aria-menu-name (best practice)", "moderate"], tabpanel: ["aria-tabpanel-name (best practice)", "moderate"],
  tree: ["aria-input-field-name", "serious"], progressbar: ["aria-progressbar-name", "serious"],
};
const CONTENT_NAMED = new Set(["button", "link", "checkbox", "radio", "switch", "tab", "menuitem", "menuitemcheckbox", "menuitemradio",
                               "option", "treeitem", "heading", "cell", "columnheader", "rowheader", "tooltip"]);
const GENERIC = new Set(["", "generic", "none", "presentation"]);

/** The element's role: its role attribute's first token, else the HTML element's own. */
export function roleOf(el){
  const r = (el.getAttribute("role") || "").trim().split(/\s+/)[0];
  if(r) return r;
  const t = el.tagName;
  switch(t){
    case "BUTTON": return "button";
    case "A": return el.hasAttribute("href") ? "link" : "generic";
    case "INPUT": {
      const ty = (el.getAttribute("type") || "text").toLowerCase();
      return { checkbox: "checkbox", radio: "radio", range: "slider", number: "spinbutton", search: "searchbox", button: "button",
               submit: "button", reset: "button", image: "button", hidden: "none" }[ty] || "textbox";
    }
    case "SELECT": return el.multiple || el.size > 1 ? "listbox" : "combobox";
    case "TEXTAREA": return "textbox";
    case "IMG": return el.getAttribute("alt") === "" ? "presentation" : "img";
    case "净值（NAV）": return "navigation";
    case "MAIN": return "main";
    case "ASIDE": return "complementary";
    case "DIALOG": return "dialog";
    case "UL": case "OL": return "list";
    case "LI": return "listitem";
    case "TABLE": return "table";
    case "H1": case "H2": case "H3": case "H4": case "H5": case "H6": return "heading";
    case "SECTION": return el.hasAttribute("aria-label") || el.hasAttribute("aria-labelledby") ? "region" : "generic";
    default: return "generic";
  }
}
const isRendered = el => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
function hiddenFromAT(el){
  for(let x = el; x && x.nodeType === 1; x = x.parentElement){
    if(x.getAttribute("aria-hidden") === "true" || x.inert) return true;
  }
  return !isRendered(el);
}
const nativelyFocusable = el => (el.matches("button, input, select, textarea, summary, iframe") && !el.disabled)
                               || (el.tagName === "A" && el.hasAttribute("href")) || el.hasAttribute("tabindex") || el.isContentEditable;
const tabbable = el => nativelyFocusable(el) && el.tabIndex >= 0 && !el.disabled && !hiddenFromAT(el);

/** The visible-to-AT text of `node` (aria-hidden and unrendered parts left out). */
function textOf(node, root){
  if(node.nodeType === 3) return node.data;
  if(node.nodeType !== 1) return "";
  if(node.getAttribute("aria-hidden") === "true") return "";
  if(node !== root && !isRendered(node) && !node.classList.contains("sr-only")) return "";
  if(node !== root){ const al = node.getAttribute("aria-label"); if(al && al.trim()) return " " + al.trim() + " "; }
  if(node.tagName === "IMG") return node.getAttribute("alt") || "";
  if(node.tagName === "INPUT" || node.tagName === "SELECT" || node.tagName === "TEXTAREA") return node.value || "";
  return [...node.childNodes].map(n => textOf(n, root)).join("");
}
const clean = s => String(s || "").replace(/\s+/g, " ").trim();
/** A simplified accessible-name computation (accname 1.2's main steps). */
export function accessibleName(el){
  const lb = el.getAttribute("aria-labelledby");
  if(lb){
    // each referenced element by its own aria-label or its text (hidden ones count: accname 2B)
    const t = clean(lb.split(/\s+/).map(id => document.getElementById(id)).filter(Boolean)
      .map(x => clean(x.getAttribute("aria-label")) || textOf(x, x)).join(" "));
    if(t) return t;
  }
  const al = clean(el.getAttribute("aria-label")); if(al) return al;
  if(el.matches("input, select, textarea")){
    const ls = el.labels ? [...el.labels] : [];
    const t = clean(ls.map(l => textOf(l, l)).join(" ")); if(t) return t;
    const ph = clean(el.getAttribute("placeholder")); if(ph) return ph;
  }
  if(el.tagName === "IMG"){ const a = clean(el.getAttribute("alt")); if(a) return a; }
  if(CONTENT_NAMED.has(roleOf(el))){ const t = clean(textOf(el, el)); if(t) return t; }
  return clean(el.getAttribute("title"));
}
/** A short, readable locator for a report. */
export function where(el){
  if(!el || el.nodeType !== 1) return "";
  if(el.id) return "#" + el.id;
  const tag = el.tagName.toLowerCase();
  const cls = [...el.classList].slice(0, 2).map(c => "." + c).join("");
  const data = el.dataset?.sym ? `[data-sym="${el.dataset.sym}"]` : el.dataset?.act ? `[data-act="${el.dataset.act}"]`
             : el.dataset?.id ? `[data-id="${el.dataset.id}"]` : el.dataset?.tool ? `[data-tool="${el.dataset.tool}"]` : "";
  const p = el.parentElement && el.parentElement.closest("[id]");
  return (p ? "#" + p.id + " " : "") + tag + cls + data;
}

/** Final audit A5: end every CSS transition and finite animation in progress, so what is measured is what the page
    settles on. A tab that is not painted (a background tab) never advances them: a panel's fade-in (`@starting-style`,
    .side-tab) stays at opacity 0 there, and every text in it read as 1.00:1. Returns how many were ended. */
export function settleAnimations(doc = document){
  let n = 0;
  for(const a of doc.getAnimations?.() || []){
    if(a.playState !== "running" && a.playState !== "paused") continue;
    const end = a.effect?.getComputedTiming?.().endTime;
    if(!Number.isFinite(end)) continue;                    // a spinner's endless turn stays as it is
    try{ a.finish(); n++; }catch(e){ /* (an animation that cannot end: left) */ }
  }
  return n;
}
/** Final audit A5: the visible boxes of the scrolling boxes around `el`, innermost first (for focusWalk; `key` the box's
    element, fix round 1). Kept per element for one audit (`memo`). */
function scrollBoxes(el, memo = null){
  const out = [];
  for(let x = el.parentElement; x && x !== document.body && x !== document.documentElement; x = x.parentElement){
    let b = memo?.get(x);
    if(b === undefined){
      const s = getComputedStyle(x);
      const scrolls = (/(auto|scroll|hidden)/.test(s.overflowY) && x.scrollHeight > x.clientHeight + 1)
                   || (/(auto|scroll|hidden)/.test(s.overflowX) && x.scrollWidth > x.clientWidth + 1);
      b = null;
      if(scrolls){ const r = x.getBoundingClientRect(), l = r.left + x.clientLeft, t = r.top + x.clientTop;
                   b = { key: x, left: l, top: t, right: l + x.clientWidth, bottom: t + x.clientHeight }; }
      memo?.set(x, b);
    }
    if(b) out.push(b);
  }
  return out;
}
/** Fix round 1: the innermost scrolling box (its element) around `el` that `r` (el's rect) lies wholly outside of: the
    list it is scrolled out of; null when it is in view in each. */
const scrolledOutOf = (r, boxes) => boxes.find(b => r.bottom <= b.top || r.top >= b.bottom || r.right <= b.left || r.left >= b.right)?.key || null;
/** Final audit A5b: `el` is drawn but a pointer passes through it (pointer-events: none): no pointer target (WCAG's target
    is the area that accepts the pointer's action), a press there is whatever lies under it, measured as itself. A
    control drawn with no opacity at all (with its ancestors': the
    watchlist row's actions, given their pointer events back with their opacity by a hover or focus) is measured as it
    will be shown, as before. */
function passedThrough(el){
  if(getComputedStyle(el).pointerEvents !== "none") return false;
  for(let x = el; x && x.nodeType === 1; x = x.parentElement) if(Number(getComputedStyle(x).opacity) === 0) return false;
  return true;
}

/** Run the checks on the page (or under `root`). `coarse`: targets must be 40 px (else 24 px). `settle` (default):
    transitions in progress are ended first (settleAnimations). */
export function auditPage({ root = document.body, coarse = matchMedia("(pointer: coarse)").matches, settle = true } = {}){
  if(settle) settleAnimations(document);
  const v = [];
  const add = (rule, impact, el, message) => v.push({ rule, impact, where: where(el), message });
  const all = [...root.querySelectorAll("*")];
  const shown = all.filter(el => !hiddenFromAT(el));
  const ids = new Map();
  for(const el of document.querySelectorAll("[id]")) ids.set(el.id, (ids.get(el.id) || 0) + 1);

  // ---- roles and their context ----
  for(const el of shown){
    const raw = (el.getAttribute("role") || "").trim();
    const role = roleOf(el);
    if(raw && !ROLES.has(raw.split(/\s+/)[0])) add("aria-roles", "critical", el, `role="${raw}" is not an ARIA role`);
    if(REQUIRED_CONTEXT[role]){
      let ok = false;
      for(let x = el.parentElement; x; x = x.parentElement){ if(REQUIRED_CONTEXT[role].includes(roleOf(x))){ ok = true; break; } }
      if(!ok) add("aria-required-parent", "critical", el, `role ${role} needs a ${REQUIRED_CONTEXT[role].join(" / ")} around it`);
    }
    if(REQUIRED_OWNED[role] && el.getAttribute("aria-busy") !== "true"){
      const owned = [...el.querySelectorAll("*")].some(x => REQUIRED_OWNED[role].includes(roleOf(x)) && !hiddenFromAT(x));
      if(!owned) add("aria-required-children", "critical", el, `role ${role} owns no ${REQUIRED_OWNED[role].join(" / ")}`);
    }
    // ---- names ----
    const nr = NAME_RULES[role];
    if(nr && !accessibleName(el)) add(nr[0], nr[1], el, `a ${role} with no accessible name`);
    // ---- leaf roles with focusable content ----
    if(LEAF_ROLES.has(role)){
      const inner = [...el.querySelectorAll("*")].find(x => nativelyFocusable(x) && !hiddenFromAT(x));
      if(inner) add("nested-interactive", "serious", el, `focusable ${where(inner)} inside a ${role}`);
    }
  }
  // ---- attribute values (on every element: a hidden popup's attributes count too) ----
  for(const el of all){
    for(const a of el.getAttributeNames()){
      if(!(a in TOKEN_ATTRS) && !(a in IDREF_ATTRS) && !/^aria-value(now|min|max)$/.test(a)) continue;
      const collapsed = a === "aria-controls" && el.getAttribute("aria-expanded") === "false";
      const msg = badAriaValue(a, el.getAttribute(a), id => ids.has(id) || collapsed);
      if(msg) add("aria-valid-attr-value", "critical", el, msg);
      if(a in IDREF_ATTRS) for(const id of (el.getAttribute(a) || "").split(/\s+/).filter(Boolean))
        if((ids.get(id) || 0) > 1) add("duplicate-id-aria", "critical", el, `${a} names id "${id}", which is used ${ids.get(id)} times`);
    }
    if(el.getAttribute("aria-hidden") === "true"){
      const f = [...el.querySelectorAll("*")].find(x => nativelyFocusable(x) && x.tabIndex >= 0 && !x.disabled && isRendered(x));
      if(f && !el.inert) add("aria-hidden-focus", "serious", el, `aria-hidden content holds a Tab stop: ${where(f)}`);
    }
    // (final audit A9: the chart library's own markup is no longer left out: its one titled element was the TradingView
    // logo, off on every chart now, so a library logo shown again is reported here)
    if(el.hasAttribute("title") && el.closest("#app, #setWrap, #deskWrap, #modalWrap, .menu, #toasts"))
      add("title-attribute (item 46)", "minor", el, `title="${el.getAttribute("title")}" (use the custom tooltip, data-tip)`);
  }
  for(const [id, n] of ids) if(n > 1) add("duplicate-id", "minor", document.getElementById(id), `id "${id}" is used ${n} times`);

  // ---- contrast of every shown text ----
  const base = getComputedStyle(document.body).backgroundColor;
  const chartBg = getComputedStyle(document.documentElement).getPropertyValue("--chart-bg").trim();
  let texts = 0;
  for(const el of shown){
    const own = [...el.childNodes].some(n => n.nodeType === 3 && n.data.trim());
    if(!own) continue;
    const r = el.getBoundingClientRect();
    if(r.width <= 1 || r.height <= 1) continue;                     // visually hidden (sr-only)
    if(el.closest("button:disabled, [aria-disabled=\"true\"], .dis, input:disabled")) continue;   // inactive: exempt
    const cs = getComputedStyle(el);
    const fg = parseColor(cs.color); if(!fg) continue;
    let alpha = fg.a;
    const layers = [];
    let overChart = false;
    for(let x = el; x; x = x.parentElement){
      const s = getComputedStyle(x);
      if(Number(s.opacity) < 1) alpha *= Number(s.opacity);
      const bg = parseColor(s.backgroundColor);
      if(bg && bg.a > 0) layers.push(bg);
      if(bg && bg.a >= 1) break;
      if(x.classList.contains("pane")){ overChart = true; layers.push(parseColor(chartBg) || bg); break; }
    }
    texts++;
    const { ratio } = textContrast({ ...fg, a: alpha }, layers, base);
    const need = contrastNeed(parseFloat(cs.fontSize), cs.fontWeight);
    if(ratio != null && ratio + 0.005 < need)
      add("color-contrast", "serious", el, `${ratio.toFixed(2)}:1 (needs ${need}:1)${overChart ? " over the chart" : ""}: "${clean(el.textContent).slice(0, 40)}"`);
  }

  // ---- Tab order, bypass, targets, scrolling regions ----
  const order = [...document.querySelectorAll("a[href], button, input, select, textarea, [tabindex]")].filter(tabbable);
  for(const el of order) if(el.tabIndex > 0) add("tabindex", "serious", el, `tabindex="${el.getAttribute("tabindex")}" (positive)`);
  // final audit A5: each stop where it is once focused (scrolled into view in its lists), not where it lies scrolled out;
  // fix round 1: the stops reached in order, each list keeping the scroll the stops before gave it (focusWalk)
  const boxMemo = new Map();
  const seq = order.map(el => ({ el, rect: el.getBoundingClientRect(), boxes: scrollBoxes(el, boxMemo) }));
  focusWalk(seq).forEach((r, i) => { seq[i].rect = r; });
  for(const i of tabOrderJumps(seq)){
    const a = seq[i].el, b = seq[i + 1].el;
    // a skip link (fixed, at the top) and a dialog's or menu's own order are not reading-order jumps
    if(a.classList.contains("skip-link") || b.classList.contains("skip-link")) continue;
    add("focus-order", "moderate", b, `Tab from ${where(a)} jumps back up and left to ${where(b)}`);
  }
  const first = order[0];
  if(!first || !first.classList.contains("skip-link")) add("bypass", "serious", first || document.body, "the first Tab stop is not a skip link");
  const min = coarse ? 40 : 24;
  const targets = [], accepted = [];
  for(const el of shown){
    const role = roleOf(el);
    const interactive = ["button", "link", "checkbox", "radio", "switch", "tab", "menuitem", "menuitemradio", "menuitemcheckbox", "option", "combobox", "textbox", "searchbox"].includes(role);
    if(!interactive || el.closest("p")) continue;
    // WCAG 2.5.8's inline exception: a link inside a line of text takes the text's line height
    if(role === "link" && el.parentElement && [...el.parentElement.childNodes].some(n => n.nodeType === 3 && n.data.trim())) continue;
    if(el.classList.contains("skip-link")) continue;
    const box = el.matches("input[type=radio], input[type=checkbox]") && el.parentElement ? el.parentElement : el;
    const r = box.getBoundingClientRect();
    if(r.width === 0 && r.height === 0) continue;
    if(passedThrough(box)) continue;                      // final audit A5b: not pressed where it is drawn
    // The owner's choice (2026-11-30): a target whose size he chose (the drawing rail's 13 px fly-out corners, as on
    // TradingView; the group's button opens the same fly-out) is listed with its reason, never reported or dropped silently
    const why = el.getAttribute("data-target-exception");
    if(why && targetTooSmall(r, min)){ accepted.push({ where: where(el), size: `${Math.round(r.width)} x ${Math.round(r.height)} px`, reason: why }); continue; }
    // final audit A5: a target scrolled out of a list it is in is not pressable where it lies (a news chip far down the
    // list lay over the status bar's buttons, "crowded" by them). Fix round 1: its size is measured all the same (it does
    // not depend on the scroll; was: not measured at all); `out` the list it is scrolled out of, for its room below.
    // Fix round 2: one partly scrolled out is pressable on its visible part only (`vis`, visiblePart), where its room is
    // judged; its size is still its whole rect's
    const boxes = scrollBoxes(box, boxMemo), out = scrolledOutOf(r, boxes);
    targets.push({ el, r, vis: out ? r : visiblePart(r, boxes) || r, small: targetTooSmall(r, min), out });
  }
  // WCAG 2.5.8's spacing exception (the 24 px rule only; the plan's 40 px rule for a finger has none):
  // a 24 px circle on an undersized target's centre that touches no other target, nor another such circle.
  // Fix round 1: a target in view is judged among the targets in view; one scrolled out of a list among that list's
  // targets (they move with it, so their places beside it are as they will be once it is scrolled in), never among what
  // lies under it outside the list. Fix round 2: in view, each target is its visible part (a partly scrolled-out one's
  // clipped part, with whatever lies over it outside the list, is not beside anything)
  const centre = r => [(r.left + r.right) / 2, (r.top + r.bottom) / 2];
  const distTo = (p, r) => Math.hypot(Math.max(r.left - p[0], 0, p[0] - r.right), Math.max(r.top - p[1], 0, p[1] - r.bottom));
  for(const t of targets){
    if(!t.small) continue;
    if(!coarse){
      const at = o => t.out ? o.r : o.vis;              // as scrolled in (its list's targets with it), or as on screen
      const c = centre(at(t));
      const beside = t.out ? o => t.out.contains(o.el) : o => !o.out;
      const crowded = targets.some(o => o !== t && beside(o) && !o.el.contains(t.el) && !t.el.contains(o.el)
        && (o.small ? Math.hypot(c[0] - centre(at(o))[0], c[1] - centre(at(o))[1]) < 24 : distTo(c, at(o)) < 12));
      if(!crowded) continue;
    }
    add("target-size", coarse ? "serious" : "serious", t.el, `${Math.round(t.r.width)} x ${Math.round(t.r.height)} px (needs ${min}${coarse ? "" : ", or room around it"})`);
  }
  for(const el of shown){
    const s = getComputedStyle(el);
    const scrolls = (/(auto|scroll)/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 1)
                 || (/(auto|scroll)/.test(s.overflowX) && el.scrollWidth > el.clientWidth + 1);
    if(!scrolls || el === document.documentElement || el === document.body) continue;
    if(nativelyFocusable(el) || [...el.querySelectorAll("*")].some(tabbable)) continue;
    // a combobox's list scrolls with the option its input points at (aria-activedescendant): axe leaves it out too (item 40)
    if(el.id && document.querySelector(`[role="combobox"][aria-controls="${el.id}"]`)) continue;
    add("scrollable-region-focusable", "serious", el, "a scrolling region keyboard users cannot reach");
  }
  if(!clean(document.title)) add("document-title", "serious", document.documentElement, "no page title");
  if(!clean(document.documentElement.getAttribute("lang"))) add("html-has-lang", "serious", document.documentElement, "no lang on <html>");
  if(!document.querySelector('[role="main"], main')) add("landmark-one-main", "moderate", document.body, "no main landmark");
  const sw = document.documentElement.scrollWidth, vw = document.documentElement.clientWidth;
  if(sw > vw) add("horizontal-scroll (item 46)", "serious", document.documentElement, `the page is ${sw} px wide in a ${vw} px window`);

  const counts = { critical: 0, serious: 0, moderate: 0, minor: 0 };
  for(const x of v) counts[x.impact] = (counts[x.impact] || 0) + 1;
  return { violations: v, counts, accepted, checked: { elements: shown.length, texts, tabStops: order.length, targetMin: min },
           focusOrder: order.map(el => `${roleOf(el)} "${accessibleName(el).slice(0, 40)}"`) };
}
