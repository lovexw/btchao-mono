/* ---------------- item 36: an indicator instance's settings dialog ----------------
   Opened by the gear on its legend row or pane label (legend.js setIndicatorSettings), by a double click on its line
   (on the main pane: the overlay line under the pointer, chart.js indicatorAt; in a sub-pane: that pane's
   instance), or from the Indicators dialog's "On the chart" list. It edits ONE instance of one chart:
   - Inputs: the kind's parameters (number fields within their min / max; js/indicator-model.js clamps);
   - Style: a colour per slot (Theme = the theme's token, which follows the theme; 12 swatches; a custom colour),
     the line width (the kind's default, 1-4 px) and style (solid, dashed, dotted);
   - Show on: the interval groups (minutes, hours, days, weeks, months; at least one).
   Every change is drawn at once (live preview: the chart's instance is replaced and chart.js syncIndicators
   redraws it, in place for a look change); Cancel (Escape, the ✕, a press outside) puts the instance back as it
   was; OK keeps it and saves it; Defaults puts the kind's defaults in the form (still to be kept with OK).
   Item 46's modal rules: everything behind is inert (js/modal.js), Tab stays inside, focus goes back to the opener. */
import { persist, persistView, replaceInstance } from "./state.js";
import { activeChart, forEachChart } from "./chart-instance.js";
import { kindOf, instancesOf, instName, normInstance, normParams, clampParam, paramError, slotTone, pickedColor, SWATCHES, STYLES, WIDTHS, TF_GROUPS,
         defaultParams, anchorText } from "./indicator-model.js";
import { startAnchoring } from "./avwap-tool.js";                 // item 36 part 2: "Choose another bar"
import { modalOpened, modalClosed, trapTab } from "./modal.js";
import { setTip } from "./tooltip.js";
import { renderLegend, setIndicatorSettings } from "./legend.js";
import { isToolArmed, redrawDrawings } from "./drawings.js";
import { onPriceAxis } from "./scale.js";
import { chartPalette } from "./theme.js";
import { normColor } from "./color.js";

let wrap = null, dlg = null, titleEl = null, form = null, opener = null;
let cur = null;                      // {inst (the chart), id, orig (the instance as it was), draft, onClose}
let fields = [];                     // fix round 1: the parameter fields of the form now, each {inp, check}
const el = (tag, cls, text) => { const e = document.createElement(tag); if(cls) e.className = cls; if(text != null) e.textContent = text; return e; };
const clone = v => JSON.parse(JSON.stringify(v));
const opt = (text, value) => { const o = el("option", null, text); o.value = value; return o; };
export const isIndSettingsOpen = () => !!wrap && !wrap.hidden;

function build(){
  // on THIS page (the same as isConnected in a browser; a later test case's page is another document)
  if(wrap && document.contains(wrap)) return;
  wrap = el("div", "pfo-wrap is-wrap"); wrap.id = "isWrap"; wrap.hidden = true;
  dlg = el("div", "pfo-dlg is-dlg"); dlg.id = "isDlg";
  dlg.setAttribute("role", "dialog"); dlg.setAttribute("aria-modal", "true"); dlg.setAttribute("aria-labelledby", "isTitle");
  const head = el("div", "dlg-head"); titleEl = el("h2", null, "Settings"); titleEl.id = "isTitle";
  const x = el("button", "dlg-x", "✕"); x.type = "button"; x.setAttribute("aria-label", "Cancel and close"); setTip(x, "Cancel (Esc)");
  x.addEventListener("click", () => cancelIndSettings());
  head.append(titleEl, x);
  const body = el("div", "dlg-body pfo-body is-body");
  form = el("form", "pfo-form is-form"); form.noValidate = true;
  form.addEventListener("submit", e => { e.preventDefault(); okIndSettings(); });
  body.append(form); dlg.append(head, body); wrap.append(dlg);
  document.body.append(wrap);
  wrap.addEventListener("mousedown", e => { if(e.target === wrap){ e.preventDefault(); cancelIndSettings(); } });
  dlg.addEventListener("keydown", e => {
    if(e.key === "Escape"){ e.preventDefault(); e.stopPropagation(); cancelIndSettings(); return; }
    trapTab(e, dlg);
  });
}

/** The draft drawn on the chart now (the instance replaced in place; only what changed is redrawn). */
function preview(){
  const { inst, id, draft } = cur;
  const n = replaceInstance(inst.model, id, draft);
  if(!n) return;
  inst.view.syncIndicators();
  if(kindOf(n.kind)?.place === "canvas") redrawDrawings(inst);     // item 36 part 2: the volume profile (the overlay's) follows too
  renderLegend(inst, inst.model.candles[inst.model.candles.length - 1]);
  titleEl.textContent = `${instName(n)} settings`;
}

function field(label, input, hint){
  const f = el("div", "pfo-field"), lab = el("label", "pfo-lab", label);
  if(!input.id) input.id = "is-" + Math.random().toString(36).slice(2, 8);
  lab.htmlFor = input.id;
  f.append(lab, input);
  if(hint){ const h = el("p", "pfo-hint", hint); h.id = input.id + "-h"; input.setAttribute("aria-describedby", h.id); f.append(h); }
  return f;
}
function group(title){
  const g = el("fieldset", "is-group"), l = el("legend", "is-leg", title);
  g.append(l);
  return g;
}

/** The form for the draft (built again by Defaults). */
function render(){
  const { draft } = cur, k = kindOf(draft.kind);
  form.textContent = "";
  fields = [];
  // ---- inputs ----
  if(k.params.length){
    const g = group("Inputs"), grid = el("div", "pfo-grid is-grid");
    for(const p of k.params){
      // item 36 part 2: a choice (pivots' period, VWAP's bands) is a select; an anchor (anchored VWAP's bar) its date and
      // a button that closes the dialog (keeping the rest) and waits for a click on the bar to anchor at
      if(p.type === "select"){
        const sel = el("select", "pfo-in"); sel.id = "is-p-" + p.key; sel.dataset.param = p.key;
        for(const [v, label] of p.options) sel.append(opt(label, String(v)));
        sel.value = String(draft.params[p.key]);
        sel.addEventListener("change", () => { draft.params = normParams(draft.kind, { ...draft.params, [p.key]: clampParam(p, sel.value) }); preview(); });
        grid.append(field(p.label, sel));
        continue;
      }
      if(p.type === "anchor"){
        const out = el("output", "pfo-in is-anchor", anchorText(draft.params[p.key]) || "None"); out.id = "is-p-" + p.key;
        const pick = el("button", "btn is-pick", "Choose another bar"); pick.type = "button"; pick.id = "is-pick-" + p.key;
        setTip(pick, "Closes these settings (keeping them) and anchors at the next bar you click");
        pick.addEventListener("click", () => { const c = cur; if(okIndSettings()) startAnchoring(c.inst, c.id); });
        const f = el("div", "pfo-field is-anchor-f"), lab = el("span", "pfo-lab", p.label);
        f.append(lab, out, pick);
        grid.append(f);
        continue;
      }
      const inp = el("input", "pfo-in num"); inp.type = "number"; inp.inputMode = p.step < 1 ? "decimal" : "numeric";
      inp.min = String(p.min); inp.max = String(p.max); inp.step = String(p.step || 1); inp.value = String(draft.params[p.key]);
      inp.id = "is-p-" + p.key; inp.dataset.param = p.key;
      const err = el("p", "pfo-err"); err.id = inp.id + "-e"; err.hidden = true;
      const f = field(p.label, inp, `${p.min} to ${p.max}`); f.append(err);
      // fix round 1: a value off the field's step (Length 20.5) is an error too, as one outside min / max: what the
      // field shows is always what is drawn and saved (never a rounded or held value). -> the field is valid
      const check = () => {
        const msg = paramError(p, inp.value);
        err.hidden = !msg; err.textContent = msg || "";
        if(msg){ inp.setAttribute("aria-invalid", "true"); inp.setAttribute("aria-describedby", `${inp.id}-e ${inp.id}-h`); return false; }
        inp.removeAttribute("aria-invalid"); inp.setAttribute("aria-describedby", inp.id + "-h");
        return true;
      };
      fields.push({ inp, check });
      inp.addEventListener("input", () => {
        if(!check()) return;
        draft.params = normParams(draft.kind, { ...draft.params, [p.key]: clampParam(p, Number(inp.value.trim())) });
        preview();
      });
      grid.append(f);
    }
    g.append(grid); form.append(g);
  }
  // ---- style ----
  const t = chartPalette(cur.inst.model.theme, cur.inst.model.scheme);
  const g2 = group("Style");
  for(const s of k.slots){
    const row = el("div", "is-colors"), lab = el("span", "pfo-lab", s.label); lab.id = "is-c-" + s.id;
    const sw = el("div", "is-sw"); sw.setAttribute("role", "radiogroup"); sw.setAttribute("aria-labelledby", lab.id);
    const picked = () => pickedColor(draft, s.id);
    const btns = [];
    const mk = (color, label) => {
      const b = el("button", "is-chip"); b.type = "button"; b.dataset.color = color || "";
      b.setAttribute("role", "radio"); b.setAttribute("aria-label", label); setTip(b, label);
      if(color) b.style.setProperty("--chip", color); else { b.classList.add("theme"); b.style.setProperty("--chip", t.ind[slotTone(draft, s.id)] || t.line); }
      b.addEventListener("click", () => { choose(color); });
      btns.push(b); sw.append(b);
      return b;
    };
    mk(null, "Theme colour (follows the theme)");
    SWATCHES.forEach((c, i) => mk(c, `Colour ${i + 1}: ${c}`));
    const custom = el("input", "is-custom"); custom.type = "color"; custom.id = "is-cc-" + s.id;
    custom.setAttribute("aria-label", `${s.label}: a colour of your own`); setTip(custom, "A colour of your own");
    const now = picked() || normHex(t.ind[slotTone(draft, s.id)]) || "#2962ff";
    custom.value = now;
    custom.addEventListener("input", () => choose(custom.value.toLowerCase()));
    function choose(color){
      draft.colors = { ...(draft.colors || {}) };
      if(color) draft.colors[s.id] = color; else delete draft.colors[s.id];
      if(!Object.keys(draft.colors).length) delete draft.colors;
      mark(); preview();
    }
    function mark(){
      const p = picked();
      let any = false;
      for(const b of btns){ const on = (b.dataset.color || null) === p; if(on) any = true; b.setAttribute("aria-checked", on ? "true" : "false"); b.tabIndex = on ? 0 : -1; }
      custom.classList.toggle("on", !!p && !any);
      if(!any){ btns[0].tabIndex = 0; }
    }
    // a radio group's arrow keys
    sw.addEventListener("keydown", e => {
      const i = btns.indexOf(document.activeElement); if(i < 0) return;
      const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
      if(!d) return;
      e.preventDefault();
      const b = btns[(i + d + btns.length) % btns.length]; b.focus(); b.click();
    });
    mark();
    row.append(lab, sw, custom);
    g2.append(row);
  }
  const grid2 = el("div", "pfo-grid is-grid");
  const wSel = el("select", "pfo-in"); wSel.id = "is-width";
  const defW = kindOf(draft.kind).width;
  wSel.append(opt(`Default (${defW} px)`, ""));
  for(const w of WIDTHS) wSel.append(opt(`${w} px`, String(w)));
  wSel.value = draft.width ? String(draft.width) : "";
  wSel.addEventListener("change", () => { const w = Number(wSel.value); if(WIDTHS.includes(w)) draft.width = w; else delete draft.width; preview(); });
  const sSel = el("select", "pfo-in"); sSel.id = "is-style";
  for(const [id, label] of STYLES) sSel.append(opt(label, id));
  sSel.value = draft.style || "solid";
  sSel.addEventListener("change", () => { if(sSel.value && sSel.value !== "solid") draft.style = sSel.value; else delete draft.style; preview(); });
  grid2.append(field(k.plots.some(pl => pl.dots) ? "Dot size" : "Line width", wSel), field("Line style", sSel));
  if(k.place !== "canvas") g2.append(grid2);              // item 36 part 2: the volume profile has rows, not lines
  form.append(g2);
  // ---- show on ----
  const g3 = group("Show on"), boxes = el("div", "is-tf"), note = el("p", "pfo-hint", "");
  note.id = "is-tf-h";
  const checks = [];
  for(const [id, label] of TF_GROUPS){
    const lab = el("label", "is-check"), cb = el("input"); cb.type = "checkbox"; cb.dataset.tf = id;   // (no value: its label alone names it)
    cb.checked = !draft.tf || draft.tf.includes(id);
    cb.addEventListener("change", () => {
      const on = checks.filter(c => c.checked).map(c => c.dataset.tf);
      if(!on.length){ cb.checked = true; note.textContent = "It is shown on at least one kind of interval"; return; }
      note.textContent = "";
      if(on.length === TF_GROUPS.length) delete draft.tf; else draft.tf = on;
      preview();
    });
    checks.push(cb);
    lab.append(cb, " " + label); boxes.append(lab);
  }
  if(k.intradayOnly) note.textContent = `${k.short} is drawn on intraday bars only`;
  else if(k.tfs) note.textContent = `${k.short} is drawn on ${TF_GROUPS.filter(g => k.tfs.includes(g[0])).map(g => g[1].toLowerCase()).join(", ")} only`;
  g3.append(boxes, note); form.append(g3);
  // ---- actions ----
  const acts = el("div", "pfo-acts is-acts");
  const ok = el("button", "btn primary", "OK"); ok.type = "submit";     // Enter in a field submits the form: OK too
  ok.addEventListener("click", e => { e.preventDefault?.(); okIndSettings(); });
  const cancel = el("button", "btn", "Cancel"); cancel.type = "button"; cancel.addEventListener("click", () => cancelIndSettings());
  const defs = el("button", "btn is-defaults", "Defaults"); defs.type = "button"; setTip(defs, "The kind's own parameters, the theme's colours, the default width and style, every interval");
  defs.addEventListener("click", () => {
    // item 36 part 2: a new instance's parameters (VWAP with its bands); an anchor stays where it is
    const keep = Object.fromEntries(k.params.filter(s => s.type === "anchor").map(s => [s.key, draft.params[s.key]]));
    cur.draft = normInstance({ id: draft.id, kind: draft.kind, tone: draft.tone, params: { ...defaultParams(draft.kind), ...keep } });
    render(); preview();
    form.querySelector("input, select, button")?.focus();
  });
  acts.append(ok, cancel, defs);
  form.append(acts);
}
const normHex = c => { const n = normColor(c); const m = n && /rgba?\((\d+), (\d+), (\d+)/.exec(n); return m ? "#" + [m[1], m[2], m[3]].map(x => Number(x).toString(16).padStart(2, "0")).join("") : null; };

/** Open instance `id` of chart `inst` (default: the active chart) in the dialog. `from` gets the focus back. */
export function openIndicatorSettings(inst = activeChart(), id, from = null, { onClose = null } = {}){
  if(!inst) return false;
  const orig = instancesOf(inst.model).find(x => x.id === id);
  if(!orig) return false;
  if(isIndSettingsOpen()) cancelIndSettings();
  build();
  opener = from || document.activeElement;
  cur = { inst, id, orig: clone(orig), draft: clone(orig), onClose };
  titleEl.textContent = `${instName(orig)} settings`;
  render();
  wrap.hidden = false;
  modalOpened(wrap);
  (form.querySelector('input[type="number"]') || form.querySelector("button, input, select"))?.focus();
  return true;
}
function close(){
  if(!wrap || wrap.hidden) return;
  wrap.hidden = true;
  modalClosed(wrap);
  const c = cur; cur = null;
  // the opener, or (its legend row was built again: a new name) the same instance's gear now, or the chart. Final audit
  // A5 fix round 1: the gear or the pane label's "more" that is shown (on a phone the label's gear gives way to its "more":
  // focus on the hidden gear went nowhere, and the page had it)
  const shown = x => !!x && x.offsetParent !== null;
  const nowFor = c ? [...(c.inst.host("col")?.querySelectorAll?.(`.lg-btn[data-act="gear"][data-key="${c.id}"], .lg-btn[data-act="plmore"][data-key="${c.id}"]`) || [])].find(shown) : null;
  const back = opener && document.contains?.(opener) && opener !== document.body && shown(opener) ? opener : nowFor || c?.inst?.host("col");
  opener = null;
  back?.focus?.({ preventScroll: true });
  c?.onClose?.();
}
/** Cancel: the instance as it was before the dialog opened, drawn again. Fix round 2: and saved as it was: the
    preview is in the model's list, so a save while the dialog is open (a user load's answer: loader.js persistView)
    wrote the draft into the document, where it came back at the next reload and reached the other tabs. Saving
    the list again costs nothing when nothing was saved meanwhile (sync.js commit: the same content, no write). */
export function cancelIndSettings(){
  if(!cur) return close();
  const { inst, id, orig } = cur;
  if(replaceInstance(inst.model, id, orig)){
    inst.view.syncIndicators();
    if(kindOf(orig.kind)?.place === "canvas") redrawDrawings(inst);   // item 36 part 2: as in preview()
    renderLegend(inst, inst.model.candles[inst.model.candles.length - 1]);
    persist("ind");
  }
  close();
}
/** OK: the draft kept (it is drawn already) and saved. Fix round 1: not while a field shows an error (empty, outside
    min / max, off its step): the dialog stays open on the first such field, its error showing, and nothing is saved
    (the draft holds the last valid value, which the field no longer says). -> true when kept and closed. */
export function okIndSettings(){
  if(!cur){ close(); return false; }
  const bad = fields.find(f => !f.check());
  if(bad){ bad.inp.focus(); bad.inp.select?.(); return false; }
  preview();
  persistView();
  close();
  return true;
}
/** Test hook: the dialog's instance and draft now. */
export const indSettingsInfo = () => cur ? { id: cur.id, orig: clone(cur.orig), draft: clone(cur.draft), title: titleEl.textContent } : null;

/* ---- a double click on an indicator's line ---- */
/** Wire chart `inst`'s double clicks: on the main pane over an overlay line, on a sub-pane's plot: that instance's
    settings. Not while a drawing tool is armed, on a price axis (the library's own double click fits it), on a
    label's controls or on a pane separator (item 41 fix round 1). Every listener goes with the chart (inst.signal). */
export function attachIndicatorClicks(inst){
  const col = inst.host("col"); if(!col) return;
  col.addEventListener("dblclick", e => {
    if(isToolArmed() || e.target.closest?.(".pane-label, .lg-line, #indLegend, [data-h=\"indLegend\"], .pane-split, button")) return;   // item 39 part 2: a cell's legend
    const view = inst.view; if(!view.hasSeries()) return;
    // item 41 fix round 1: nor on the library's own separator (its drag zone reaches 4 px into the panes either side): its
    // double click resets the pane under it (js/panes.js, which also stops it first)
    if(view.separatorKey?.(e.target) != null) return;
    const main = inst.host("main");
    // item 41 part 2: the panes are one chart's, drawn inside the main pane's host: the pane is the one under the
    // pointer (the hosts are laid over the library's panes), not the element the event came from
    const at = view.paneAt ? view.paneAt(e.clientX, e.clientY) : (main && main.contains?.(e.target) ? "main" : null);
    let id = null;
    if(at === "main"){
      if(onPriceAxis(e, inst)) return;
      const r = main.getBoundingClientRect(), p = view.plotSize();
      const x = e.clientX - r.left, y = e.clientY - r.top;
      if(!p || x > p.width || y > p.height) return;
      id = view.indicatorAt("main", x, y, 6);
    } else {
      const key = at || view.paneOfElement(e.target); if(!key) return;
      const host = view.paneHostOf?.(key) || inst.paneHost?.(key), r = host?.getBoundingClientRect?.(), p = view.plotSizeOf?.(key);
      if(r && p && (e.clientX - r.left > p.width || e.clientY - r.top > p.height)) return;     // its price or time axis
      id = view.indicatorAt(key, 0, 0);
    }
    if(!id) return;
    e.preventDefault();
    openIndicatorSettings(inst, id, document.activeElement);
  }, { signal: inst.signal });
}
/** Boot: the gear of every legend row and pane label opens this dialog; every chart's double clicks. */
export function initIndSettings(){
  setIndicatorSettings((key, btn, inst) => {
    if(instancesOf(inst.model).some(x => x.id === key)) openIndicatorSettings(inst, key, btn);
  });
  forEachChart(attachIndicatorClicks);
}
