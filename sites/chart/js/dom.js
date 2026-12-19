/* ---------------- tiny DOM helpers ---------------- */
export const $ = s => document.querySelector(s);
/** Item 51: fn(dpr) whenever window.devicePixelRatio changes (the window moved to a screen with
    another scale, or the browser zoom changed): canvases sized in device pixels are resized then,
    and only then. One media query for the current ratio, re-armed after every change.
    -> unsubscribe (item 39 fix round 1: a chart's overlay stops listening when the chart is disposed). */
export function onDprChange(fn){
  if(typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  let mq = null, off = false;
  const fire = () => { if(off) return; arm(); fn(window.devicePixelRatio || 1); };
  const arm = () => {
    if(mq) mq.removeEventListener("change", fire);
    mq = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    mq.addEventListener("change", fire);
  };
  arm();
  return () => { off = true; if(mq) mq.removeEventListener("change", fire); mq = null; };
}
/** A short message at the bottom of the screen; `ms` keeps longer ones (a backup file name) readable.
    Item 45: `opts.action` = {label, run} adds a button (a failed load's Retry): the toast then takes
    clicks, stays while the pointer or keyboard focus is on it, and goes when its button is used.
    `opts.id` names it: a new toast with the same id replaces the one still shown (dismissToast(id)
    removes it). #toasts is a polite live region (index.html), so every toast is read out.
    Item 30: `opts.sticky` keeps it until it is dismissed (its ✕, `opts.dismissLabel` its name) or
    its button is used: a fired alert's toast; `opts.cls` adds a class; `opts.silent` (fix round 2)
    takes it out of the live region, for a message its caller speaks itself (announce.js). */
export function toast(msg, ms = 2600, opts = null){
  const t = document.createElement("div"); t.className = "toast";
  if(!opts){ t.textContent = msg; $("#toasts").appendChild(t); setTimeout(()=>t.remove(), ms); return t; }
  if(opts.id) dismissToast(opts.id);
  if(opts.silent) t.setAttribute("aria-live", "off");      // before it is put in #toasts
  const s = document.createElement("span"); s.className = "toast-msg"; s.textContent = msg;
  t.append(s);
  let timer = null;
  const sticky = !!opts.sticky;
  const arm = d => { clearTimeout(timer); if(!sticky) timer = setTimeout(() => t.remove(), d); };
  if(opts.action){
    t.className = "toast act";
    const b = document.createElement("button"); b.type = "button"; b.className = "toast-btn"; b.textContent = opts.action.label;
    // item 46: Alt+N reaches it from anywhere (main.js), so keyboard users need not Tab to the end of
    // the page; the live region reads the hint with the message
    b.setAttribute("aria-keyshortcuts", "Alt+N");
    b.dataset.tip = `${opts.action.label} (Alt+N)`;
    b.addEventListener("click", () => {
      clearTimeout(timer);
      // reached with Alt+N: focus goes back to where it was then (fix round 1: kept on this toast,
      // so a click on another toast's button never sends focus to a place saved for an older one)
      const back = t.contains(document.activeElement) ? t._returnTo : null;
      t._returnTo = null;
      t.remove(); opts.action.run();
      // unless the action put focus somewhere itself (Undo: on the row it brought back)
      const a = document.activeElement;
      const lost = !a || a === document.body || a.isConnected === false;
      if(lost && back && back.isConnected && back.focus) back.focus();
    });
    const hint = document.createElement("span"); hint.className = "sr-only"; hint.textContent = ` Alt+N: ${opts.action.label}.`;
    t.append(hint, b);
    // held while it is being reached for or read
    t.addEventListener("pointerenter", () => clearTimeout(timer));
    t.addEventListener("pointerleave", () => arm(2500));
    t.addEventListener("focusin", () => clearTimeout(timer));
    t.addEventListener("focusout", () => arm(2500));
  }
  if(sticky){
    t.classList.add("sticky");
    const x = document.createElement("button"); x.type = "button"; x.className = "toast-x"; x.textContent = "✕";
    x.setAttribute("aria-label", opts.dismissLabel || "Dismiss");
    x.dataset.tip = opts.dismissLabel || "Dismiss";
    x.addEventListener("click", () => {
      const back = t.contains(document.activeElement) ? t._returnTo : null;
      t.remove();
      if(back && back.isConnected && back.focus) back.focus();
    });
    t.append(x);
  }
  if(opts.cls) t.classList.add(...String(opts.cls).split(/\s+/).filter(Boolean));
  if(opts.id) t.dataset.toast = opts.id;
  $("#toasts").appendChild(t);
  arm(ms);
  return t;
}
/** Item 46 (Alt+N): focus the newest toast's button (a failed load's Retry, an Undo); its click
    gives focus back to where it was. False when no toast has a button.
    Fix round 1: where focus goes back to is kept on that toast (`_returnTo`, gone with it). Alt+N
    pressed again while focus is already in a toast keeps the place it came from (never the toast's
    own button, which goes when it is used). */
export function focusNewestToast(){
  const host = $("#toasts");
  const b = host ? [...host.querySelectorAll(".toast-btn")].pop() : null;
  if(!b) return false;
  const t = b.closest(".toast") || b;
  const a = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
  const from = a && host.contains(a) ? a.closest(".toast") : null;      // Alt+N from inside a toast
  if(from !== t) t._returnTo = from ? (from._returnTo || null) : a;
  b.focus();
  return true;
}
/** Remove the toast named `id` (toast opts.id) if one is shown. */
export function dismissToast(id){
  const host = $("#toasts");
  const old = host && host.querySelector(`[data-toast="${id}"]`);
  if(old) old.remove();
}
