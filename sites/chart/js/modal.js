/* ---------------- item 46: modal layers (search, Settings, the desktop dialog, the phone's sheets) ----------------
   While a modal layer is open everything behind it is `inert`: no click, no focus, and a screen
   reader does not find it (aria-modal alone only asks the reader to ignore it). The layers stack:
   the desktop dialog opened from Settings > About makes Settings inert too, and closing it gives
   Settings back. Also the Tab trap the dialogs share (a radio group is one stop; disabled, hidden
   and tabindex="-1" elements are none). Every lookup is optional: the test pages have no #app. */
import { $ } from "./dom.js";

const stack = [];
const BEHIND = ["#app", "#welWrap"];
/** `el` (the layer's outermost element, outside #app) is open now: the rest becomes inert. */
export function modalOpened(el){
  if(!el) return;
  const i = stack.indexOf(el); if(i >= 0) stack.splice(i, 1);
  stack.push(el);
  apply();
}
/** `el` closed: the layer under it (or the page) takes input again. */
export function modalClosed(el){
  const i = stack.indexOf(el); if(i < 0) return;
  stack.splice(i, 1);
  apply();
}
export const topModal = () => stack[stack.length - 1] || null;
function apply(){
  // a layer no longer on the page (a test's page that went) is forgotten
  if(typeof document !== "undefined" && typeof document.contains === "function")
    for(let i = stack.length - 1; i >= 0; i--) if(!document.contains(stack[i])) stack.splice(i, 1);
  const top = topModal();
  // the page, and item 52's first-run welcome (#welWrap: a panel outside #app that is not modal; under every
  // modal layer, css/app.css): no click, no Tab stop and not read while a layer is open (fix round 1: the
  // welcome stayed focusable and clickable over a dialog opened while it was up)
  for(const sel of BEHIND){ const el = $(sel); if(el && el.inert !== !!top) el.inert = !!top; }
  for(const s of stack){ const v = s !== top; if(s.inert !== v) s.inert = v; if(v === false && s.removeAttribute) s.removeAttribute("inert"); }
}

/** The elements Tab stops at inside `root`, in order. */
export function tabbables(root){
  if(!root) return [];
  const all = [...root.querySelectorAll("button, input, select, textarea, a[href], [tabindex]")];
  return all.filter(x => {
    if(x.disabled || x.tabIndex < 0 || x.offsetParent === null) return false;
    if(x.type === "radio" && x.name){
      const group = all.filter(y => y.type === "radio" && y.name === x.name && !y.disabled);
      const checked = group.find(y => y.checked);
      return checked ? x === checked : x === group[0];
    }
    return true;
  });
}
/** Keep Tab / Shift+Tab inside `root` (a keydown handler's helper; true when it moved focus). */
export function trapTab(e, root){
  if(e.key !== "Tab" || !root) return false;
  const f = tabbables(root);
  const a = document.activeElement;
  if(!f.length){ e.preventDefault(); return true; }
  const first = f[0], last = f[f.length - 1];
  if(e.shiftKey && (a === first || !root.contains(a))){ last.focus(); e.preventDefault(); return true; }
  if(!e.shiftKey && (a === last || !root.contains(a))){ first.focus(); e.preventDefault(); return true; }
  return false;
}
