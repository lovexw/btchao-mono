/* ---------------- item 40: the shortcut registry (pure, no DOM) ----------------
   One list of commands drives the key handler (js/shortcuts.js), the tooltips (js/tooltip.js asks for
   an element's keys by its data-cmd), the help overlay (js/help-overlay.js) and the command palette
   (js/palette.js), so they cannot disagree. A command:
     { id, label, group, order = 100,
       keys:  ["Alt+I", "Ctrl+ArrowLeft", "L", "?", ","]   key combinations (below)
       typed: ["5", "5m"]                                  typed on the chart, then Enter
       run({ event, from }), when?(event) -> bool (false: the key does nothing; the palette, which asks without an
       event, leaves it out),
       why?() -> "" | text (the key says it in a toast, the palette leaves the command out),
       repeat: true (a held key runs it again), checked?() -> bool (palette: ticked),
       keywords?: more words the palette finds it by, palette: false (not listed there),
       gesture?: what the help overlay shows instead of keys ("Scroll wheel"), scope = "page" }
   An entry without run() only documents: keys a component takes itself while it has the focus (a
   watchlist row, a menu), named by its `scope`, and mouse gestures. The help overlay lists them all.

   Key combinations: modifiers in this order, Ctrl+Alt+Shift, then the key as KeyboardEvent.key names it
   (a letter in either case). A single letter without modifiers is a "letter key": typing a letter is
   also the symbol search, so js/shortcuts.js waits a moment for the next letter before it runs one. */

/** Keys the app never takes: the browser (or Windows) keeps them, or a menu / the address bar is on
    them in Edge and Chrome. A registered one is a problem (tests). */
export const RESERVED = Object.freeze([
  "Ctrl+W", "Ctrl+T", "Ctrl+N", "Ctrl+L", "Ctrl+Tab", "Ctrl+Shift+W", "Ctrl+Shift+T", "Ctrl+Shift+N", "Ctrl+Shift+Tab",
  "Ctrl+R", "Ctrl+Shift+R", "Ctrl+P", "Ctrl+F", "Ctrl+H", "Ctrl+J", "Ctrl+S", "Ctrl+O", "Ctrl+U", "Ctrl+C", "Ctrl+V", "Ctrl+X", "Ctrl+A",
  "Ctrl+1", "Ctrl+2", "Ctrl+3", "Ctrl+4", "Ctrl+5", "Ctrl+6", "Ctrl+7", "Ctrl+8", "Ctrl+9", "Ctrl+0", "Ctrl++", "Ctrl+-", "Ctrl+=",
  "Alt+F", "Alt+E", "Alt+D", "Alt+ArrowLeft", "Alt+ArrowRight", "Alt+Home", "Alt+F4", "Alt+Tab", "Alt+Escape", "Alt+ ", "Alt+Enter",
  "F1", "F3", "F5", "F6", "F7", "F10", "F11", "F12", "Tab", "Shift+Tab", "Enter", " ",
]);
/** The help overlay's groups, in its order (a group not listed comes after them). */
export const GROUPS = Object.freeze(["Everywhere", "Symbol", "Interval", "Chart", "Drawings", "View", "Sidebar tabs", "Watchlist", "Notes", "Menus and dialogs", "Mouse and touch"]);   // item 37: Drawings

const MODS = ["Ctrl", "Alt", "Shift"];
/** "Ctrl+ArrowLeft" -> { ctrl, alt, shift, key }, or null when it is not a combination. */
export function parseCombo(text){
  const out = { ctrl: false, alt: false, shift: false, key: "" };
  let s = String(text ?? "");
  for(const m of MODS) if(s.startsWith(m + "+") && s.length > m.length + 1){ out[m.toLowerCase()] = true; s = s.slice(m.length + 1); }
  if(!s || (s.length > 1 && s.includes("+"))) return null;
  out.key = s;
  return out;
}
const letter = k => /^[a-z]$/i.test(k);
const digit = k => /^[0-9]$/.test(k);
/** One text per combination, however it is written (what two commands collide on). */
export function comboId(c){
  const p = typeof c === "string" ? parseCombo(c) : c;
  if(!p) return "";
  return MODS.filter(m => p[m.toLowerCase()]).map(m => m + "+").join("") + (letter(p.key) ? p.key.toUpperCase() : p.key);
}
const RESERVED_IDS = new Set(RESERVED.map(comboId));
/** A letter key: one letter, no modifier (the symbol search starts with the same press). */
export const isLetterKey = c => { const p = typeof c === "string" ? parseCombo(c) : c; return !!p && letter(p.key) && !p.ctrl && !p.alt && !p.shift; };

/** Does keyboard event `e` press `c` (parsed or text)? The modifiers must match exactly; a letter or digit
    with a modifier is compared by what the key types, or by its place where it types something else
    (Alt+I types "ˆ" on some layouts); Alt with the number pad never matches (Windows types characters with
    it). A sign ("?", ",") already says whether Shift is held. */
export function matchCombo(c, e){
  const p = typeof c === "string" ? parseCombo(c) : c;
  if(!p || !e || typeof e.key !== "string") return false;
  if(e.metaKey || !!e.ctrlKey !== p.ctrl || !!e.altKey !== p.alt) return false;
  const named = p.key.length > 1, sign = !named && !letter(p.key) && !digit(p.key) && p.key !== " ";
  if(!sign && !!e.shiftKey !== p.shift) return false;
  if(named || sign) return e.key === p.key;
  const code = String(e.code || "");
  if(letter(p.key)){
    if(letter(e.key)) return e.key.toLowerCase() === p.key.toLowerCase();
    return (p.ctrl || p.alt) && code === "Key" + p.key.toUpperCase();
  }
  if(digit(p.key)){
    if(p.alt && code.startsWith("Numpad")) return false;
    return e.key === p.key || ((p.ctrl || p.alt) && code === "Digit" + p.key);
  }
  return e.key === p.key;
}

const NAMES = { ArrowLeft: "←", ArrowRight: "→", ArrowUp: "↑", ArrowDown: "↓", Escape: "Esc", Delete: "Del", " ": "Space", ContextMenu: "Menu key" };
/** The key caps of a combination: ["Ctrl", "←"]. */
export function comboParts(c){
  const p = typeof c === "string" ? parseCombo(c) : c;
  if(!p) return [];
  return [...MODS.filter(m => p[m.toLowerCase()]), NAMES[p.key] || (letter(p.key) ? p.key.toUpperCase() : p.key)];
}
export const comboText = c => comboParts(c).join("+");
/** How a screen reader should hear a key cap it would say wrongly, or "". */
export const CAP_WORDS = Object.freeze({ "←": "Left arrow", "→": "Right arrow", "↑": "Up arrow", "↓": "Down arrow", ",": "Comma", ".": "Full stop", "?": "Question mark",
                                         Esc: "Escape", Del: "Delete", Ctrl: "Control" });
/** The aria-keyshortcuts value of a command's keys ("" when it has none: a typed code is a sequence,
    which that attribute cannot say). */
export const ariaKeys = cmd => (cmd?.keys || []).map(k => { const p = parseCombo(k); return p ? (p.ctrl ? "Control+" : "") + (p.alt ? "Alt+" : "") + (p.shift ? "Shift+" : "") + (letter(p.key) ? p.key.toUpperCase() : p.key === " " ? "Space" : p.key) : ""; }).filter(Boolean).join(" ");
export const typedText = code => `${code} then Enter`;
/** A command's keys in words, as a tooltip shows them: "Alt+I", "5 then Enter" ("" when it has none).
    Each command's first one: a tooltip is short. */
export const keysText = cmd => !cmd ? "" : cmd.keys && cmd.keys.length ? comboText(cmd.keys[0]) : cmd.typed && cmd.typed.length ? typedText(cmd.typed[0]) : "";

/* ---- typed codes (intervals) ---- */
/** The code a text typed on the chart stands for, in one spelling: "5", "5m" stay (a minute); "1M" and a
    lone M are the month; D, W the day and week ("" when the text cannot be a code). */
export function typedCode(text){
  const s = String(text ?? "").trim();
  if(!s || s.length > 4 || !/^(\d{1,3}[a-z]{0,2}|[a-z])$/i.test(s)) return "";
  if(s === "1M") return "1mo";
  const low = s.toLowerCase();
  if(low === "m") return "1mo";
  if(low === "d") return "1d";
  if(low === "w") return "1w";
  return low;
}

/* ---- the registry ---- */
const ID_RE = /^[a-z][\w.-]{0,60}$/i;
export function createRegistry(){
  const cmds = new Map();
  let seq = 0, version = 0;
  const all = () => [...cmds.values()];
  const open = (c, e) => !c.when || c.when(e) !== false;
  return {
    /** Add (or replace, by id) a command. Returns it as stored. Throws on a broken spec. */
    register(spec){
      if(!spec || !ID_RE.test(spec.id || "")) throw new Error("shortcuts: a command needs an id");
      if(typeof spec.label !== "string" || !spec.label || typeof spec.group !== "string" || !spec.group) throw new Error(`shortcuts: ${spec.id} needs a label and a group`);
      if(spec.run != null && typeof spec.run !== "function") throw new Error(`shortcuts: ${spec.id}: run() is not a function`);
      for(const k of spec.keys || []) if(!parseCombo(k)) throw new Error(`shortcuts: ${spec.id}: "${k}" is not a key`);
      const prev = cmds.get(spec.id);
      const c = { order: 100, scope: "page", keys: [], typed: [], ...spec, seq: prev ? prev.seq : seq++ };
      c.parsed = c.keys.map(parseCombo);
      cmds.set(c.id, c); version++;
      return c;
    },
    unregister(id){ if(cmds.delete(id)) version++; },
    get: id => cmds.get(id) || null,
    /** Every command, in the order registered (`order` first). */
    list: () => all().sort((a, b) => a.order - b.order || a.seq - b.seq),
    version: () => version,
    /** The page's command that event `e` presses (letter keys apart: letterFor), or null. */
    find(e){
      return all().find(c => c.run && c.scope === "page" && c.parsed.some(p => !isLetterKey(p) && matchCombo(p, e)) && open(c, e)) || null;
    },
    /** The command on the letter key `ch`, or null. */
    letterFor(ch){
      const id = letter(String(ch ?? "")) ? comboId(ch) : "";
      return (id && all().find(c => c.run && c.scope === "page" && c.parsed.some(p => isLetterKey(p) && comboId(p) === id) && open(c))) || null;
    },
    /** The command a text typed on the chart names (an interval's code), or null. */
    typedFor(text){
      const code = typedCode(text);
      return (code && all().find(c => c.run && c.typed.some(t => typedCode(t) === code) && open(c))) || null;
    },
    /** What the palette lists: the commands that can run now, in order. */
    runnable(){ return this.list().filter(c => c.run && c.palette !== false && open(c) && !(c.why && c.why())); },
    /** Collisions and keys the browser keeps, in words ([] = none). A scoped entry's keys shadow the page's
        on purpose (a watchlist row's arrows); within one scope two entries never share one. */
    problems(){
      const out = [], seen = new Map(), codes = new Map();
      for(const c of this.list()){
        for(const p of c.parsed){
          const id = comboId(p), at = `${c.scope}|${id}`;
          if(c.scope === "page" && RESERVED_IDS.has(id)) out.push(`${c.id}: ${id} is the browser's`);
          if(seen.has(at)) out.push(`${c.id} and ${seen.get(at)} both take ${id}`);
          else seen.set(at, c.id);
        }
        for(const t of c.typed){
          const code = typedCode(t);
          if(!code) out.push(`${c.id}: "${t}" is not a code`);
          else if(codes.has(code) && codes.get(code) !== c.id) out.push(`${c.id} and ${codes.get(code)} both take the code ${t}`);
          else codes.set(code, c.id);
        }
      }
      for(const c of this.list()) for(const p of c.parsed)
        if(c.scope === "page" && isLetterKey(p) && codes.has(typedCode(p.key))) out.push(`${c.id}: the letter ${p.key} is ${codes.get(typedCode(p.key))}'s code`);
      return out;
    },
    /** The help overlay: [{ group, rows: [{ id, label, caps: [[cap, ...], ...], typed: [code], gesture }] }]. */
    help(){
      const groups = new Map();
      for(const c of this.list()){
        if(!c.keys.length && !c.typed.length && !c.gesture) continue;
        if(!groups.has(c.group)) groups.set(c.group, []);
        groups.get(c.group).push({ id: c.id, label: c.help || c.label, caps: c.keys.map(comboParts), typed: c.typed.slice(0, 1), gesture: c.gesture || "" });
      }
      const at = g => { const i = GROUPS.indexOf(g); return i < 0 ? GROUPS.length : i; };
      return [...groups].sort((a, b) => at(a[0]) - at(b[0])).map(([group, rows]) => ({ group, rows }));
    },
  };
}

/* ---- where a key belongs to what has the focus ---- */
const TYPING = new Set(["INPUT", "SELECT", "TEXTAREA"]);
/** Is the user typing (or choosing) in this element? No shortcut fires then. */
export const isTyping = t => !!t && (TYPING.has(t.tagName) || t.isContentEditable === true);
const SCROLLS = { ArrowUp: "y", ArrowDown: "y", Home: "y", End: "y", ArrowLeft: "x", ArrowRight: "x" };
/** Does `key` scroll what has the focus (a panel's text taller than it)? `styleOf(el)` -> its computed style. */
export function scrollsHere(t, key, styleOf){
  const axis = SCROLLS[key];
  if(!axis || typeof styleOf !== "function") return false;
  for(let x = t; x && x.nodeType === 1 && x.tagName !== "BODY" && x.tagName !== "HTML"; x = x.parentElement){
    const over = axis === "y" ? x.scrollHeight - x.clientHeight : x.scrollWidth - x.clientWidth;
    if(!(over > 1)) continue;
    const st = styleOf(x) || {}, o = axis === "y" ? st.overflowY : st.overflowX;
    if(o === "auto" || o === "scroll") return true;
  }
  return false;
}
