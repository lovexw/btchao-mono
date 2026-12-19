/* ---------------- item 47: the Settings dialog's registry (pure, no DOM) ----------------
   The dialog (js/settings.js) is built from what is registered here, so a later item adds its own
   section or rows without touching the dialog:
     section {id, label, order = 100, intro?, onShow?(), render?(host), restore?()}
       intro: a line under the section title; onShow: called each time the section is shown (the
       dialog opened on it, or its tab chosen: refresh what it reads from the server); render(host):
       custom content appended after the rows (Data & backup, Keys, About); restore(): extra work
       for "Restore defaults" (the rows' defaults are restored by the registry itself).
     row {section, id, order = 100, label, hint?, kind, get(), set(v), defaultValue?, enabled?(),
          visible?(), options?, min?, max?, step?, unit?, placeholder?, validate?(v), run?(),
          action?, render?(host, row), sync?(el)}
       kind  "choice"  a row of radio buttons; options [{id, label, hint?, swatch?}] or a function
                       returning them (swatch: "theme" | "scheme", drawn with that theme's tokens)
             "select"  a drop-down; options as for choice
             "toggle"  a switch; get/set booleans
             "number"  an integer input within [min, max] (step, unit text)
             "text"    a text input, set on change; validate(v) -> error text | "" before set
             "action"  a button: action = its label, run() what it does (no value, no default)
             "custom"  render(host, row) builds the control; sync(el) repaints it
       defaultValue  the value "Restore defaults" puts back (or a function returning it); rows
                     without one are left alone. enabled() false: shown dimmed. visible() false:
                     not shown.
   Section ids in use: appearance 10, chart 20, data 30, backup 60, keys 70, about 80. Reserved for
   later items: alerts 40 (item 30: sound, desktop notifications, title flash), strip 50 (item 22:
   the market strip's symbols); item 14 adds its benchmark and risk-free rows to "data". */

export const ROW_KINDS = ["choice", "select", "toggle", "number", "text", "action", "custom"];
const ID_RE = /^[a-z][\w-]{0,40}$/i;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function createSettingsRegistry(){
  const sections = new Map(), rows = new Map();
  let seq = 0, version = 0;
  const byOrder = (a, b) => (a.order - b.order) || (a.seq - b.seq);
  return {
    /** Add (or replace, by id) a section. Returns the stored spec. */
    addSection(spec){
      if(!spec || !ID_RE.test(spec.id || "")) throw new Error("settings: a section needs an id");
      if(typeof spec.label !== "string" || !spec.label) throw new Error(`settings: section ${spec.id} needs a label`);
      const prev = sections.get(spec.id);
      const s = { order: 100, ...spec, seq: prev ? prev.seq : seq++ };
      sections.set(s.id, s); version++;
      return s;
    },
    /** Add (or replace, by section + id) a row. Rows may come before their section: they are
        listed once it exists. Returns the stored spec. */
    addRow(spec){
      if(!spec || !ID_RE.test(spec.id || "") || !ID_RE.test(spec.section || "")) throw new Error("settings: a row needs a section and an id");
      if(!ROW_KINDS.includes(spec.kind)) throw new Error(`settings: row ${spec.id} has an unknown kind ${spec.kind}`);
      if(typeof spec.label !== "string" || !spec.label) throw new Error(`settings: row ${spec.id} needs a label`);
      if(spec.kind === "action"){ if(typeof spec.run !== "function") throw new Error(`settings: action ${spec.id} needs run()`); }
      else if(spec.kind === "custom"){ if(typeof spec.render !== "function") throw new Error(`settings: custom row ${spec.id} needs render()`); }
      else if(typeof spec.get !== "function" || typeof spec.set !== "function") throw new Error(`settings: row ${spec.id} needs get() and set()`);
      if((spec.kind === "choice" || spec.kind === "select") && !spec.options) throw new Error(`settings: row ${spec.id} needs options`);
      const key = spec.section + "/" + spec.id, prev = rows.get(key);
      const r = { order: 100, ...spec, key, seq: prev ? prev.seq : seq++ };
      rows.set(key, r); version++;
      return r;
    },
    section: id => sections.get(id) || null,
    /** The sections in display order. */
    sections: () => [...sections.values()].sort(byOrder),
    /** The rows of a section in display order (those whose visible() is false left out). */
    rowsOf(id, { all = false } = {}){
      return [...rows.values()].filter(r => r.section === id && (all || !r.visible || r.visible() !== false)).sort(byOrder);
    },
    /** The rows of a section "Restore defaults" acts on, with their default values. */
    defaultsOf(id){
      return this.rowsOf(id, { all: true }).filter(r => r.defaultValue !== undefined && r.kind !== "action")
        .map(r => ({ row: r, value: typeof r.defaultValue === "function" ? r.defaultValue() : r.defaultValue }));
    },
    /** Does the section have anything to restore? */
    hasDefaults(id){ return this.defaultsOf(id).length > 0 || typeof sections.get(id)?.restore === "function"; },
    /** Restore a section's defaults: each row whose value differs is set to its default, in order
        (a row's set may change what a later row allows, e.g. the default interval and its range),
        then the section's own restore(). Returns the ids of the rows that were changed. */
    restore(id){
      const changed = [];
      for(const { row, value } of this.defaultsOf(id)){
        if(!same(row.get(), value)){ row.set(value); changed.push(row.id); }
      }
      sections.get(id)?.restore?.();
      return changed;
    },
    /** Rows whose current value is not their default (for a "changed" mark or a test). */
    changedFromDefault(id){
      return this.defaultsOf(id).filter(({ row, value }) => !same(row.get(), value)).map(({ row }) => row.id);
    },
    /** Bumped by every add: the dialog rebuilds when it changed. */
    version: () => version,
  };
}
/** A choice row's options, whether given as a list or a function. */
export const optionsOf = row => typeof row.options === "function" ? row.options() || [] : row.options || [];

/* ---------------- Data & backup: the server health readout (GET /api/health) ---------------- */
const fmtBytes = n => !Number.isFinite(n) ? "" : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`;
const SESSION_TEXT = {
  ok: "Connected: quotes, watchlist prices and fundamentals available",
  acquiring: "Connecting…",
  none: "Not connected yet (it connects at the first quote)",
};
/** The readout's rows [[label, text, warn?]] from a /api/health answer (null: the server did not
    answer). Pure; every value goes into the page as text. */
export function healthRows(h){
  if(!h || h.ok !== true) return [["Server", "Not answering: ChartDesk's local server isn't running. Open ChartDesk from its desktop shortcut to start it.", true]];
  const rows = [["Server", `Running${h.version ? ` · version ${h.version}` : ""}${h.edition === "guest" ? " · guest edition" : ""}`]];
  const st = h.crumbState;
  if(st === "crumbless"){
    const why = h.crumbReason ? ` (${h.crumbReason})` : "";
    const again = h.crumbRetryIn ? `; trying again in ${h.crumbRetryIn} s` : "";
    rows.push(["Yahoo session", `Not available${why}${again}. Charts work; quotes and fundamentals are limited.`, true]);
  } else rows.push(["Yahoo session", SESSION_TEXT[st] || (h.crumb ? SESSION_TEXT.ok : SESSION_TEXT.none)]);
  if(Number.isFinite(h.cacheEntries)) rows.push(["Cache", `${h.cacheEntries} answer${h.cacheEntries === 1 ? "" : "s"}${Number.isFinite(h.cacheBytes) ? ` · ${fmtBytes(h.cacheBytes)}` : ""}`]);
  if(Number.isFinite(h.upstreamCalls)) rows.push(["Calls to Yahoo", `${h.upstreamCalls} since the server started${Number.isFinite(h.lastUpstreamMs) ? ` · the last took ${Math.round(h.lastUpstreamMs)} ms` : ""}`]);
  if(h.http) rows.push(["Connection library", h.http === "requests" ? "requests (connections reused)" : h.http]);
  rows.push(["Data folder", h.userdata === false ? "Off: this server was started without a data folder, so nothing is saved" : "On", h.userdata === false]);
  if(h.testMode) rows.push(["Test mode", String(h.testMode), true]);
  return rows;
}
