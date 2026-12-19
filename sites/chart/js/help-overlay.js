/* ---------------- item 40: the help overlay ("?") ----------------
   Every shortcut and mouse gesture of the registry (js/shortcuts.js; shortcuts-model.js help()), one table per
   group: the keys, what they do. Built each time it opens, so it lists what is registered then. A modal dialog
   (js/modal.js): the list scrolls (it has the focus, so the arrow keys scroll it), Escape, "?", the ✕ or the
   backdrop close it, and focus goes back. It opens over Settings (About) too. */
import { $ } from "./dom.js";
import { state } from "./state.js";
import { normPrefs } from "./prefs.js";
import { shortcutRegistry } from "./shortcuts.js";
import { isLetterKey } from "./shortcuts-model.js";
import { keyCaps } from "./palette.js";
import { modalOpened, modalClosed, trapTab } from "./modal.js";
import { activeColumn } from "./chart-instance.js";   // item 39 part 2: focus goes back to the active chart's column

let wrap = null, body = null, opener = null;
export const isHelpOpen = () => !!wrap && !wrap.hidden;
function el(tag, cls, text){ const e = document.createElement(tag); if(cls) e.className = cls; if(text != null) e.textContent = text; return e; }

function build(){
  if(wrap && wrap.isConnected) return;
  wrap = el("div", "hlp-wrap"); wrap.id = "helpWrap"; wrap.hidden = true;
  const dlg = el("div", "hlp-dlg"); dlg.id = "helpDlg";
  dlg.setAttribute("role", "dialog"); dlg.setAttribute("aria-modal", "true"); dlg.setAttribute("aria-labelledby", "helpTitle");
  const head = el("div", "dlg-head"), h = el("h2", null, "Keyboard shortcuts and gestures"); h.id = "helpTitle";
  const x = el("button", "dlg-x", "✕"); x.type = "button"; x.setAttribute("aria-label", "Close"); x.dataset.tip = "Close (Esc)";
  x.addEventListener("click", () => closeHelp());
  head.append(h, x);
  body = el("div", "hlp-body"); body.id = "helpBody";
  body.tabIndex = 0; body.setAttribute("role", "region"); body.setAttribute("aria-labelledby", "helpTitle");
  dlg.append(head, body);
  wrap.append(dlg);
  document.body.append(wrap);
  wrap.addEventListener("mousedown", e => { if(e.target === wrap){ e.preventDefault(); closeHelp(); } });
  dlg.addEventListener("keydown", e => {
    // "?" again (not the press that opened it, still held)
    if(e.key === "Escape" || e.key === "?"){ e.preventDefault(); e.stopPropagation(); if(e.key === "Escape" || !e.repeat) closeHelp(); return; }
    trapTab(e, dlg);
  });
}
/** A row's keys: "Ctrl+←", "T" or "Shift+Space", "5 then Enter", or a gesture's words. */
function keysCell(r){
  const td = el("th", "hlp-k"); td.setAttribute("scope", "row");
  if(r.gesture) td.append(el("span", "hlp-g", r.gesture));
  r.caps.forEach((parts, i) => { if(i || r.gesture) td.append(el("span", "kplus", "or")); td.append(keyCaps(parts)); });
  r.typed.forEach(code => { const c = keyCaps([code]); c.append(el("span", "kplus", "then")); keyCaps(["Enter"], c); td.append(c); });
  return td;
}
function fill(){
  body.textContent = "";
  const cols = el("div", "hlp-cols");
  for(const g of shortcutRegistry.help()){
    const t = el("table", "hlp-t"), cap = el("caption", null, g.group), tb = el("tbody");
    for(const r of g.rows){
      const tr = el("tr"); tr.dataset.id = r.id;
      tr.append(keysCell(r), el("td", null, r.label));
      tb.append(tr);
    }
    t.append(cap, tb);
    cols.append(t);
  }
  body.append(cols);
  const letters = shortcutRegistry.list().filter(c => c.run && c.parsed.some(isLetterKey)).map(c => c.keys[0]);
  if(letters.length) body.append(el("p", "hlp-note", normPrefs(state.prefs).letterKeys
    ? `${letters.join(", ")}: press and pause; typing on searches for a symbol instead (T then Enter opens T). Settings > Chart turns them off.`
    : `${letters.join(", ")} are off (Settings > Chart, "Single-letter shortcuts"): every letter starts the symbol search.`));
  body.append(el("p", "hlp-note", "No shortcut works while you type in a box or a note, or while a dialog or a menu is open."));
}
export function openHelp(){
  build();
  if(isHelpOpen()) return;
  opener = document.activeElement;
  fill();
  wrap.hidden = false;
  body.scrollTop = 0;
  modalOpened(wrap);
  body.focus({ preventScroll: true });
}
export function closeHelp(){
  if(!isHelpOpen()) return;
  wrap.hidden = true;
  modalClosed(wrap);
  const back = opener && opener !== document.body && document.contains?.(opener) ? opener : activeColumn();
  opener = null;
  back?.focus?.({ preventScroll: true });
}
