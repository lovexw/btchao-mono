/* ---------------- item 46: accessibility decisions (pure, tested) ----------------
   - tipPlacement: where the custom tooltip (js/tooltip.js) goes next to its control;
   - loadAnnouncement / paneAnnouncement: what the live region says when a chart view lands or the
     full-pane message appears;
   - the rule tables and checks of the in-page accessibility checker (js/a11y-check.js): ARIA roles
     and the context they need, attribute values, contrast targets, tab-order jumps, target sizes.
   No DOM here: the checker feeds these with what it reads from the page. */
import { parseColor, composite, contrast } from "./color.js";

/* ---------------- the tooltip ---------------- */
/** Where a tooltip of `size` {width, height} goes for a control at `anchor` {left, top, right,
    bottom} in a `viewport` {width, height}: centred below it (`gap` px), above it when there is no
    room below, and moved sideways to stay `margin` px inside the window. {left, top, side}. `beside`
    (item 33 fix round 1; a rect {left}): left of it, level with the control, while there is room: the
    tip of a row in a list of rows that are all click targets never lies on the next row. */
export function tipPlacement(anchor, size, viewport, { gap = 6, margin = 8, beside = null } = {}){
  const W = Math.max(0, viewport.width), H = Math.max(0, viewport.height);
  const w = Math.max(0, size.width), h = Math.max(0, size.height);
  if(beside && beside.left - gap - w >= margin)
    return { left: Math.round(beside.left - gap - w), top: Math.round(Math.max(margin, Math.min(anchor.top, H - margin - h))), side: "left" };
  const cx = (anchor.left + anchor.right) / 2;
  let left = Math.round(cx - w / 2);
  left = Math.max(margin, Math.min(left, W - margin - w));
  if(left < margin) left = margin;                    // wider than the window: pinned at the margin
  const below = anchor.bottom + gap, above = anchor.top - gap - h;
  const fitsBelow = below + h <= H - margin, fitsAbove = above >= margin;
  const side = fitsBelow || !fitsAbove ? "below" : "above";
  let top = Math.round(side === "below" ? below : above);
  if(side === "below" && !fitsBelow) top = Math.max(margin, Math.min(top, H - margin - h));
  return { left, top, side };
}

/* ---------------- the live region ---------------- */
const RANGE_WORDS = { "1d": "1 day", "5d": "5 days", "1mo": "1 month", "3mo": "3 months", "6mo": "6 months",
                      ytd: "year to date", "1y": "1 year", "2y": "2 years", "3y": "3 years", "5y": "5 years", "10y": "10 years", max: "all history" };
const IV_WORDS = { "1m": "1-minute", "5m": "5-minute", "15m": "15-minute", "30m": "30-minute", "60m": "1-hour",
                   "1d": "daily", "1wk": "weekly", "1mo": "monthly" };
/** "AAPL, daily bars, 1 year, extended hours. Last 271.23, up 1.20 (0.44%)." for a view that
    landed on screen. `q` = {price, chg} as written in the quote block (format.js), or null; the
    direction is said in words, so the sign is not the only signal. */
export function loadAnnouncement(view, q = null){
  if(!view || !view.symbol) return "";
  const iv = IV_WORDS[view.interval] || view.interval, rg = RANGE_WORDS[view.range] || view.range;
  let s = `${view.symbol}, ${iv} bars, ${rg}${view.prepost ? ", extended hours" : ""}.`;
  if(q && q.price && q.price !== "—"){
    s += ` Last ${q.price}`;
    const c = String(q.chg || "").trim();
    if(c){
      const down = c.startsWith("-") || c.startsWith("−");
      s += `, ${down ? "down" : "up"} ${c.replace(/^[+\-−]/, "").replace(/\(\s*[+\-−]/, "(")}`;
    }
    s += ".";
  }
  return s;
}
/** What the live region says when the full-pane message appears (nothing to show): its title and
    first line. */
export function paneAnnouncement(model){
  if(!model) return "";
  const first = (model.lines || [])[0] || "";
  return [model.title, first].filter(Boolean).join(". ").replace(/\.\./g, ".");
}

/* ---------------- the checker's rule tables ---------------- */
/** The ARIA 1.2 roles (non-abstract). A role outside this set is a violation. */
export const ROLES = new Set(("alert alertdialog application article banner blockquote button caption cell checkbox code columnheader "
  + "combobox complementary contentinfo definition deletion dialog directory document emphasis feed figure form generic grid "
  + "gridcell group heading img insertion link list listbox listitem log main marquee math menu menubar menuitem "
  + "menuitemcheckbox menuitemradio meter navigation none note option paragraph presentation progressbar radio radiogroup "
  + "region row rowgroup rowheader scrollbar search searchbox separator slider spinbutton status strong subscript "
  + "superscript switch tab table tablist tabpanel term textbox time timer toolbar tooltip tree treegrid treeitem").split(" "));
/** A role -> the roles one of its ancestors must have (aria-required-parent). */
export const REQUIRED_CONTEXT = {
  tab: ["tablist"],
  option: ["listbox", "group"],
  menuitem: ["menu", "menubar", "group"],
  menuitemradio: ["menu", "menubar", "group"],
  menuitemcheckbox: ["menu", "menubar", "group"],
  treeitem: ["tree", "group"],
  listitem: ["list", "directory"],
};
/** A role -> the roles its owned elements may have (aria-required-children: at least one, when not busy). */
export const REQUIRED_OWNED = {
  tablist: ["tab"],
  listbox: ["option", "group"],
  menu: ["menuitem", "menuitemradio", "menuitemcheckbox", "group"],
  menubar: ["menuitem", "menuitemradio", "menuitemcheckbox", "group"],
  radiogroup: ["radio"],
  tree: ["treeitem", "group"],
};
/** Roles whose children are presentational: a focusable descendant inside is lost (nested-interactive). */
export const LEAF_ROLES = new Set(["button", "checkbox", "img", "menuitemcheckbox", "menuitemradio", "meter", "option",
  "progressbar", "radio", "scrollbar", "separator", "slider", "switch", "tab"]);
/** Roles a control needs a name for (button-name, aria-command-name, aria-input-field-name, ...). */
export const NAMED_ROLES = new Set(["button", "link", "checkbox", "radio", "switch", "tab", "menuitem", "menuitemradio",
  "menuitemcheckbox", "option", "combobox", "textbox", "searchbox", "listbox", "slider", "spinbutton", "dialog", "alertdialog",
  "tabpanel", "progressbar", "meter", "tree", "treeitem", "menu", "radiogroup", "img", "region", "separator"]);
/** Attributes with a fixed set of values. */
export const TOKEN_ATTRS = {
  "aria-pressed": ["true", "false", "mixed"],
  "aria-expanded": ["true", "false"],
  "aria-selected": ["true", "false"],
  "aria-checked": ["true", "false", "mixed"],
  "aria-hidden": ["true", "false"],
  "aria-modal": ["true", "false"],
  "aria-disabled": ["true", "false"],
  "aria-busy": ["true", "false"],
  "aria-haspopup": ["true", "false", "menu", "listbox", "tree", "grid", "dialog"],
  "aria-orientation": ["horizontal", "vertical", "undefined"],
  "aria-live": ["off", "polite", "assertive"],
  "aria-current": ["page", "step", "location", "date", "time", "true", "false"],
  "aria-autocomplete": ["inline", "list", "both", "none"],
};
/** Attributes holding element ids (one, or a space-separated list). */
export const IDREF_ATTRS = { "aria-controls": "list", "aria-labelledby": "list", "aria-describedby": "list",
                             "aria-owns": "list", "aria-activedescendant": "one" };
/** A problem with `value` for `attr` (null when fine); `idExists(id)` says whether the page has the id. */
export function badAriaValue(attr, value, idExists = () => true){
  const v = String(value ?? "").trim();
  if(TOKEN_ATTRS[attr]){
    if(!TOKEN_ATTRS[attr].includes(v)) return `${attr}="${v}" is not one of ${TOKEN_ATTRS[attr].join(" / ")}`;
    return null;
  }
  if(IDREF_ATTRS[attr]){
    if(!v) return attr === "aria-activedescendant" ? null : `${attr} is empty`;
    const ids = IDREF_ATTRS[attr] === "one" ? [v] : v.split(/\s+/);
    if(IDREF_ATTRS[attr] === "one" && /\s/.test(v)) return `${attr} takes one id`;
    const missing = ids.filter(id => !idExists(id));
    // aria-controls may name a popup that is created later (axe accepts a missing one when the
    // control is collapsed); the checker passes idExists accordingly
    return missing.length ? `${attr} names no element: ${missing.join(", ")}` : null;
  }
  if(/^aria-value(now|min|max)$/.test(attr)) return Number.isFinite(Number(v)) && v !== "" ? null : `${attr}="${v}" is not a number`;
  return null;
}

/** WCAG 2.x 1.4.3: large text (24 px, or 18.66 px bold) needs 3:1, anything else 4.5:1. */
export function contrastNeed(fontPx, weight){
  const px = Number(fontPx) || 0, bold = Number(weight) >= 700 || weight === "bold";
  return px >= 24 || (bold && px >= 18.66) ? 3 : 4.5;
}
/** The contrast of text colour `fg` over `layers` (backgrounds from the element outward; the
    first opaque one ends the stack; translucent ones are composited over what is under them; the
    page's own background `base` is under all). {ratio, bg}. */
export function textContrast(fg, layers, base = "#ffffff"){
  let bg = parseColor(base) || { r: 255, g: 255, b: 255, a: 1 };
  const stack = [];
  for(const l of layers || []){
    const c = typeof l === "string" ? parseColor(l) : l;
    if(!c || c.a === 0) continue;
    stack.push(c);
    if(c.a >= 1) break;
  }
  for(let i = stack.length - 1; i >= 0; i--) bg = composite(stack[i], bg);
  const F = typeof fg === "string" ? parseColor(fg) : fg;
  if(!F) return { ratio: null, bg };
  return { ratio: contrast(F, bg), bg };
}

/** Tab-order jumps against reading order: consecutive tab stops where the next one sits above
    the previous one's row AND to its left (a jump back up-left; moving down a column or across
    to the right is reading order). `seq` = [{rect: {left, top, right, bottom}, ...}] in tab order.
    Returns the indexes i where seq[i] -> seq[i + 1] jumps back. */
export function tabOrderJumps(seq, tol = 4){
  const out = [];
  for(let i = 0; i + 1 < seq.length; i++){
    const a = seq[i].rect, b = seq[i + 1].rect;
    if(!a || !b) continue;
    const up = b.bottom <= a.top + tol, left = b.right <= a.left + tol;
    if(up && left) out.push(i);
  }
  return out;
}
/** Final audit A5: where a Tab stop is once it has the focus. Focus scrolls it into view in every scrolling box around it
    (as scrollIntoView's "nearest": a stop below a box's visible part comes to its bottom edge, one above it to its top
    edge, one taller or wider than the box to its start), so the last link of a long scrolled list is measured at the
    list's foot, where it is when reached, not far below the window (the checker's old "focus-order" artefact: that link
    then the footer under the list read as a jump back up). `rect` {left, top, right, bottom}; `boxes` the visible boxes
    of its scrolling ancestors, innermost first. Returns the moved rect. Pure. */
export function rectWhenFocused(rect, boxes = []){
  return rect ? focusWalk([{ rect, boxes }])[0] : rect;
}
/** Final audit A5 fix round 1: the Tab stops of `seq` reached one after another, each where it is once it has the focus.
    A scrolling box keeps the scroll the stops before gave it: a stop is moved into view (as rectWhenFocused) only when
    it lies outside a box as that box is scrolled by then (was: each stop from the scroll of now, so every stop below a
    list's visible part came to the same bottom edge, and a real jump back up and left among them was not seen). `seq`
    [{rect, boxes}] in Tab order, `boxes` each stop's scrolling boxes as they are now, innermost first, the same box
    named by the same `key` (or the same object); the content of a box, and any box inside it, moves with its scroll.
    Returns the rects, in order. Pure. */
export function focusWalk(seq){
  const shift = (lo, hi, bLo, bHi) => hi - lo > bHi - bLo ? bLo - lo : hi > bHi ? bHi - hi : lo < bLo ? bLo - lo : 0;
  const off = new Map(), keyOf = b => b.key ?? b;          // a box -> how far its content has moved {dx, dy}
  const moved = (boxes, from) => {                         // the shift of what lies inside boxes[from …]
    let dx = 0, dy = 0;
    for(let k = from; k < boxes.length; k++){ const o = off.get(keyOf(boxes[k])); if(o){ dx += o.dx; dy += o.dy; } }
    return { dx, dy };
  };
  return (seq || []).map(s => {
    if(!s?.rect) return s?.rect ?? null;
    const boxes = (s.boxes || []).filter(Boolean), m = moved(boxes, 0);
    let left = s.rect.left + m.dx, top = s.rect.top + m.dy, right = s.rect.right + m.dx, bottom = s.rect.bottom + m.dy;
    boxes.forEach((b, k) => {
      const o = moved(boxes, k + 1);                      // the box itself moved with the boxes around it
      const dy = shift(top, bottom, b.top + o.dy, b.bottom + o.dy), dx = shift(left, right, b.left + o.dx, b.right + o.dx);
      if(!dx && !dy) return;
      const cur = off.get(keyOf(b)) || { dx: 0, dy: 0 };
      off.set(keyOf(b), { dx: cur.dx + dx, dy: cur.dy + dy });
      top += dy; bottom += dy; left += dx; right += dx;
    });
    return { left, top, right, bottom, width: right - left, height: bottom - top };
  });
}
/** Final audit A5 fix round 2: the part of `rect` that shows through every scrolling box around it (`boxes`, as
    focusWalk's: their visible boxes), where a target partly scrolled out of a list can be pressed. A target is judged
    beside the others on that part: what lies over its clipped part outside the list is not beside it (was: its whole
    rect, so the watchlist table's last header, half under the drawer's edge, was "crowded" by the rail tab over its
    hidden half). Null when nothing of it shows (wholly scrolled out). Pure. */
export function visiblePart(rect, boxes = []){
  if(!rect) return null;
  let { left, top, right, bottom } = rect;
  for(const b of boxes || []){
    if(!b) continue;
    left = Math.max(left, b.left); top = Math.max(top, b.top); right = Math.min(right, b.right); bottom = Math.min(bottom, b.bottom);
  }
  return right > left && bottom > top ? { left, top, right, bottom, width: right - left, height: bottom - top } : null;
}
/** WCAG 2.2 2.5.8 (AA, 24 px) / the plan's 40 px under a coarse pointer: is a target too small? */
export function targetTooSmall(rect, min){
  return !!rect && (rect.width + 0.5 < min || rect.height + 0.5 < min);
}
