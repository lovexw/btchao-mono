/* ---------------- notes and the thesis journal (item 34): the pure part (no DOM, no fetch) ----------------
   Stored in item 10's schema-2 document, per symbol (upper case; a ratio "AAPL/SPY" too):
     notes  {SYM: [entry, ...]}   the journal, oldest first (noteOrder), each entry
            {id, ts (epoch s it was written), text, price (the price then, or null), prec (that price's
             decimals), ext? ("pre" | "post": that price is an extended-hours one), edited? (epoch s of
             the last edit), pin? {t}}
            `pin.t` = the bar the note is pinned to on the chart, in exchange-local epoch seconds (plan
            4.3's convention for drawings: an intraday bar's shifted time, a daily bar's local midnight)
     theses {SYM: {text (why I own or watch it), target, exit, updatedAt (epoch s)}}
   Every entry is a merge unit of its own (userdata.js), so entries written in two windows at once
   both stay; a thesis is one unit per symbol.
   Text is plain text with line breaks: cleanText drops control characters and normalises the line
   ends; the page writes it with textContent only (js/notes.js). */
import { dateStr, dayToEpoch } from "./time.js";
import { fmtDay } from "./format.js";

/** The longest journal entry, pinned note typed on the chart, thesis field and target (characters). */
export const NOTE_MAX = 4000, PIN_MAX = 280, THESIS_MAX = 4000, TARGET_MAX = 200;
/** Entries listed at first, and added by each "Show more". */
export const NOTE_PAGE = 50;
/** The thesis fields, in order: their key, label and placeholder. */
export const THESIS_FIELDS = [
  { key: "text", label: "Why I own or watch it", placeholder: "The thesis: what has to be true", max: THESIS_MAX, rows: 3 },
  { key: "target", label: "Target", placeholder: "A price, a date, an event", max: TARGET_MAX, rows: 1 },
  { key: "exit", label: "Exit conditions", placeholder: "What would make me sell, or stop watching", max: THESIS_MAX, rows: 2 },
];

/** What a price of an extended session is called after it ("at 195.00 after hours"). */
export const EXT_WORDS = { pre: "pre-market", post: "after hours" };
const extOf = v => v === "pre" || v === "post" ? v : null;

const DAY = 86400;
const fin = v => typeof v === "number" && Number.isFinite(v);
const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);
/** A symbol's key: upper case, trimmed. */
export const noteSym = s => String(s ?? "").trim().toUpperCase();
/* control characters except the tab and the line feed */
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
/** Plain text as stored: "\n" line ends, no control characters, no blank lines before it and no space
    after it, at most `max` characters (never half a surrogate pair). */
export function cleanText(s, max = NOTE_MAX){
  let t = String(s ?? "").replace(/\r\n?|[\u2028\u2029]/g, "\n").replace(CONTROL, "");
  t = t.replace(/^(?:[^\S\n]*\n)+/, "").trimEnd();
  if(t.length > max){
    t = t.slice(0, max);
    const c = t.charCodeAt(t.length - 1);
    if(c >= 0xd800 && c <= 0xdbff) t = t.slice(0, -1);
    t = t.trimEnd();
  }
  return t;
}

/* ---------------- the stored form ---------------- */
/** The journal's stored order: oldest first; equal times by id. */
export const noteOrder = (a, b) => a.ts - b.ts || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
function cleanEntry(e, i){
  const x = JSON.parse(JSON.stringify(e));                    // (a field a later version adds is kept)
  x.ts = fin(e.ts) ? e.ts : 0;
  x.id = typeof e.id === "string" && e.id ? e.id : `x${x.ts}-${i}`;
  x.text = typeof e.text === "string" ? e.text : "";
  x.price = fin(e.price) ? e.price : null;
  if(!(Number.isInteger(e.prec) && e.prec >= 0 && e.prec <= 8)) delete x.prec;
  if(!fin(e.price) || !extOf(e.ext)) delete x.ext;
  if(!fin(e.edited)) delete x.edited;
  if(isObj(e.pin) && fin(e.pin.t)) x.pin = { ...x.pin }; else delete x.pin;
  return x;
}
/** `notes` of a document, complete: upper-case keys, every entry with its own id, in order; a symbol
    without entries is left out, what is not an entry is dropped. Idempotent. */
export function cleanNotes(raw){
  const out = {};
  if(!isObj(raw)) return out;
  for(const key of Object.keys(raw)){
    const sym = noteSym(key);
    if(!sym || !Array.isArray(raw[key])) continue;
    raw[key].forEach((e, i) => { if(isObj(e)) (out[sym] || (out[sym] = [])).push(cleanEntry(e, i)); });
  }
  for(const list of Object.values(out)){
    const ids = new Set();
    for(const e of list){ while(ids.has(e.id)) e.id += "~"; ids.add(e.id); }
    list.sort(noteOrder);
  }
  return out;
}
/** `theses` of a document, complete; one without any words is left out. Idempotent. */
export function cleanTheses(raw){
  const out = {};
  if(!isObj(raw)) return out;
  for(const key of Object.keys(raw)){
    const sym = noteSym(key), v = raw[key];
    if(!sym || !isObj(v)) continue;
    const x = JSON.parse(JSON.stringify(v));
    for(const f of THESIS_FIELDS) x[f.key] = typeof v[f.key] === "string" ? v[f.key] : "";
    x.updatedAt = fin(v.updatedAt) ? v.updatedAt : null;
    if(THESIS_FIELDS.some(f => x[f.key].trim())) out[sym] = x;
  }
  return out;
}

/* ---------------- reading and changing a document (its sections are changed in place) ---------------- */
const notesOf = doc => isObj(doc?.notes) ? doc.notes : {};
const thesesOf = doc => isObj(doc?.theses) ? doc.theses : {};
/** A symbol's entries, newest first (a copy of the list). */
export function entriesOf(doc, sym){
  const l = notesOf(doc)[noteSym(sym)];
  return Array.isArray(l) ? [...l].sort(noteOrder).reverse() : [];
}
export function findEntry(doc, sym, id){
  const l = notesOf(doc)[noteSym(sym)];
  return Array.isArray(l) ? l.find(e => e && e.id === id) || null : null;
}
/** A new entry written at `now` (epoch s): its text cleaned (null when there is none), the price then
    (`ext` "pre" | "post": an extended-hours one). */
export function makeEntry({ text, price = null, prec = null, ext = null, now, pin = null, max = NOTE_MAX, rand = Math.random }){
  const t = cleanText(text, max);
  if(!t.trim()) return null;
  const e = { id: `n${Math.floor(now * 1000).toString(36)}${Math.floor(rand() * 46656).toString(36).padStart(3, "0")}`,
              ts: Math.floor(now), text: t, price: fin(price) ? price : null };
  if(fin(price) && Number.isInteger(prec)) e.prec = prec;
  if(fin(price) && extOf(ext)) e.ext = ext;
  if(pin && fin(pin.t)) e.pin = { t: Math.floor(pin.t) };
  return e;
}
/** Give an entry the price {price, ext} (its quote answered after it was written). False when it has it. */
export function setEntryPrice(e, { price, ext = null }, prec){
  if(!e || !fin(price)) return false;
  const x = extOf(ext);
  if(e.price === price && (e.ext ?? null) === x && Number.isInteger(e.prec)) return false;
  e.price = price;
  if(Number.isInteger(prec)) e.prec = prec; else delete e.prec;
  if(x) e.ext = x; else delete e.ext;
  return true;
}
/** Put `entry` into the symbol's journal (an entry with its id is replaced). */
export function putEntry(doc, sym, entry){
  const k = noteSym(sym);
  if(!k || !entry) return false;
  if(!isObj(doc.notes)) doc.notes = {};
  const list = (Array.isArray(doc.notes[k]) ? doc.notes[k] : []).filter(e => e && e.id !== entry.id);
  list.push(entry);
  doc.notes[k] = list.sort(noteOrder);
  return true;
}
/** Take an entry out: the entry, or null when it is not there. */
export function removeEntry(doc, sym, id){
  const k = noteSym(sym), e = findEntry(doc, k, id);
  if(!e) return null;
  doc.notes[k] = doc.notes[k].filter(x => x !== e);
  if(!doc.notes[k].length) delete doc.notes[k];
  return e;
}
/** Change an entry's text and / or its pin ({t} | null = not pinned) at `now` (epoch s). Its time and
    price stay those it was written with. False when nothing changed or it is not there. */
export function editEntry(doc, sym, id, { text, pin, now, max = NOTE_MAX }){
  const e = findEntry(doc, sym, id);
  if(!e) return false;
  let changed = false;
  if(text !== undefined){
    const t = cleanText(text, max);
    if(!t.trim()) return false;
    if(t !== e.text){ e.text = t; changed = true; }
  }
  if(pin !== undefined){
    const p = pin && fin(pin.t) ? Math.floor(pin.t) : null, was = e.pin && fin(e.pin.t) ? e.pin.t : null;
    // (item 37 part 2: a hidden bubble moved to another day stays hidden)
    if(p !== was){ if(p == null) delete e.pin; else e.pin = e.pin?.hidden === true ? { t: p, hidden: true } : { t: p }; changed = true; }
  }
  if(changed) e.edited = Math.floor(now);
  return changed;
}
/** A symbol's thesis: {text, target, exit, updatedAt} ("" and null when there is none). */
export function thesisOf(doc, sym){
  const v = thesesOf(doc)[noteSym(sym)];
  const out = { updatedAt: v && fin(v.updatedAt) ? v.updatedAt : null };
  for(const f of THESIS_FIELDS) out[f.key] = v && typeof v[f.key] === "string" ? v[f.key] : "";
  return out;
}
export const hasThesis = t => !!t && THESIS_FIELDS.some(f => !!t[f.key] && !!t[f.key].trim());
/** Change fields of a symbol's thesis at `now` (epoch s); one left without any words is taken out.
    False when nothing changed. */
export function setThesis(doc, sym, patch, now){
  const k = noteSym(sym), was = thesisOf(doc, k);
  if(!k) return false;
  let changed = false;
  const next = { ...(thesesOf(doc)[k] || {}) };
  for(const f of THESIS_FIELDS){
    const v = patch[f.key] === undefined ? was[f.key] : cleanText(patch[f.key], f.max);
    if(v !== was[f.key]) changed = true;
    next[f.key] = v;
  }
  if(!changed) return false;
  next.updatedAt = Math.floor(now);
  if(!isObj(doc.theses)) doc.theses = {};
  if(hasThesis(next)) doc.theses[k] = next; else delete doc.theses[k];
  return true;
}

/* ---------------- what is shown ---------------- */
/** How much a symbol has, in words ("3 notes", "A thesis", "A thesis and 1 note"); "" for nothing. */
export function noteWords(doc, sym){
  const k = noteSym(sym), l = notesOf(doc)[k], n = Array.isArray(l) ? l.length : 0, th = hasThesis(thesesOf(doc)[k]);
  const notes = n ? `${n} note${n === 1 ? "" : "s"}` : "";
  return th ? "A thesis" + (n ? ` and ${notes}` : "") : notes;
}
/** The journal of every symbol, newest first, filtered by `q` (every word of it in the symbol or the
    text, any case): {entries: [{sym, entry}], total (all of them), theses: [{sym, thesis}] (those that
    match, only while there is a query)}. */
export function journalView(doc, q = ""){
  const words = String(q || "").toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (sym, text) => { const hay = (sym + "\n" + text).toLowerCase(); return words.every(w => hay.includes(w)); };
  const all = [];
  for(const sym of Object.keys(notesOf(doc))){
    const l = notesOf(doc)[sym];
    if(Array.isArray(l)) for(const entry of l) all.push({ sym, entry });
  }
  all.sort((a, b) => noteOrder(b.entry, a.entry) || (a.sym < b.sym ? -1 : 1));
  const theses = [];
  if(words.length) for(const sym of Object.keys(thesesOf(doc)).sort()){
    const thesis = thesisOf(doc, sym);
    if(hasThesis(thesis) && hit(sym, THESIS_FIELDS.map(f => thesis[f.key]).join("\n"))) theses.push({ sym, thesis });
  }
  return { entries: words.length ? all.filter(x => hit(x.sym, x.entry.text)) : all, total: all.length, theses };
}
/** A thesis as one text: each field that has words, the target and exit after their labels. */
export function thesisText(t){
  return THESIS_FIELDS.filter(f => t[f.key] && t[f.key].trim())
    .map(f => f.key === "text" ? t[f.key] : `${f.label}: ${t[f.key]}`).join("\n");
}
/* when an entry was written, by this computer's clock and zone */
let whenFmt = null;
/** "Nov 23, 2026, 2:41 PM" (epoch s); "Date unknown" for an entry without a time. */
export function whenText(ts){
  if(!fin(ts) || ts <= 0) return "Date unknown";
  if(!whenFmt) whenFmt = new Intl.DateTimeFormat("en-US", { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return whenFmt.format(new Date(ts * 1000)).replace(/\u202f/g, " ");
}
/** Is the pin `t` an intraday bar's (it has a time of day)? */
export const pinTimed = t => fin(t) && ((t % DAY) + DAY) % DAY !== 0;
/** The bar a note is pinned to: "Aug 10, 2026", an intraday bar's with its time: "Aug 10, 2026, 09:30".
    `wall` = what the clock of the display time zone read at an intraday pin (item 43; default: the
    exchange's); a day is a date, never converted. */
export function pinText(t, wall = t){
  if(!fin(t)) return "";
  if(!pinTimed(t)) return fmtDay(t, { year: true });
  const w = fin(wall) ? wall : t, s = ((w % DAY) + DAY) % DAY, p = n => String(n).padStart(2, "0");
  return fmtDay(w, { year: true }) + `, ${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}`;
}
/** The pin a date box (its value "YYYY-MM-DD", "" = not pinned) stands for, with the pin it opened
    with (`was`: kept, time and all, while its day was not changed): {pin: {t} | null} or {error}.
    `today` = the latest day it may be. */
export function pinFrom(value, was, today){
  const v = String(value || "").trim();
  if(!v) return { pin: null };
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  const t = m ? dayToEpoch(v) : NaN;
  if(!fin(t) || dateStr(t) !== v || v < "1900-01-01") return { error: "Choose a date" };
  if(was && fin(was.t) && dateStr(was.t) === v) return { pin: { t: was.t } };
  if(today && v > today) return { error: "That day has not come yet" };
  return { pin: { t } };
}
/** The events.js items (kind "note") of a symbol's pinned entries, oldest first. Item 37 part 2: not the hidden ones
    (`pin.hidden`: the Drawings tab's eye). */
export const pinItems = list => (list || []).filter(e => e && e.pin && fin(e.pin.t) && e.pin.hidden !== true)
  .map(e => ({ kind: "note", id: e.id, ts: e.ts, local: e.pin.t, text: e.text }));
/** Item 37 part 2: a symbol's pinned entries for the Drawings tab (hidden ones too), oldest first: [{id, t, text, hidden}]. */
export const pinnedEntries = list => (list || []).filter(e => e && e.pin && fin(e.pin.t))
  .map(e => ({ id: e.id, t: e.pin.t, text: e.text, hidden: e.pin.hidden === true }));
/** Item 37 part 2: entry `id`'s bubble hidden (true) or shown again; its pin's day stays. False when nothing changed. */
export function setPinHidden(doc, sym, id, hidden){
  const e = findEntry(doc, sym, id);
  if(!e || !e.pin || !fin(e.pin.t) || (e.pin.hidden === true) === !!hidden) return false;
  if(hidden) e.pin = { ...e.pin, hidden: true }; else { const { hidden: _, ...rest } = e.pin; void _; e.pin = rest; }
  return true;
}

/** Device-local drafts of entries not added yet ({SYM: text}): cleaned, at most 50 of them. */
export function cleanDrafts(raw){
  const out = {};
  if(!isObj(raw)) return out;
  for(const k of Object.keys(raw)){
    const sym = noteSym(k);
    if(sym && typeof raw[k] === "string" && raw[k].trim() && Object.keys(out).length < 50) out[sym] = raw[k].slice(0, NOTE_MAX);
  }
  return out;
}
/** The drafts of every window of this browser: those stored now (another window may have written or
    added some) with the symbols this window changed (`dirty`) as it has them (`mine`; none = added or
    emptied). This window's come first, so they are the ones kept at the limit. */
export function mergeDrafts(stored, mine, dirty){
  const out = {}, s = cleanDrafts(stored);
  for(const k of dirty) if(mine[k]) out[k] = mine[k];
  for(const k of Object.keys(s)) if(!dirty.has(k)) out[k] = s[k];
  return cleanDrafts(out);
}
