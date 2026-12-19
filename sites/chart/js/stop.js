/* ---------------- final audit, part STOP: "Stop ChartDesk" on the page ----------------
   Paints js/stop-model.js's flow in #stopWrap / #stopDlg (index.html):
   - Settings > About's row "Stop ChartDesk" and the palette command "Stop ChartDesk (shut down its local server)"
     open the question: a small modal dialog (over Settings too); Escape, a press outside it and Cancel close it and
     give focus back to the opener. Cancel has the focus first, so the Enter that chose the palette command cannot
     stop the server by itself.
   - The server's answer turns the same layer AT ONCE into the "server isn't running" guidance, opaque over the app
     (offline.html's look), with how to start it again on this computer and Retry. Like offline.html it checks
     /api/health every HEALTH_PROBE_MS while the window is visible (at once when it is shown again, or on Retry), and
     reloads the page as soon as the server answers.
   - The other ChartDesk windows of this browser hear it on the BroadcastChannel STOP_CHANNEL and show the same
     guidance at once; their own checks of /api/health then confirm it. A server still winding down answers 503,
     never 200, so it is not taken for one that is back.
   An installed app window reloaded while the server is down gets sw.js's offline page (item 53), as before. */
import { $ } from "./dom.js";
import { serverInfo, serverAnswers } from "./api.js";
import { flush, syncStatus, STORE_HEADERS } from "./sync.js";
import { registerSetting } from "./settings.js";
import { registerCommand } from "./shortcuts.js";
import { modalOpened, modalClosed, trapTab } from "./modal.js";
import { announce } from "./announce.js";
import { backgroundCheckerKnown } from "./alerts.js";
import { SERVER_DOWN, stillDownText, HEALTH_PROBE_MS } from "./load-model.js";
import { createStopFlow, STOP_ROUTE, STOP_CHANNEL, STOP_LABEL, STOP_COMMAND } from "./stop-model.js";

const HEALTH_MS = 2500, POST_MS = 8000;
/** Test / checker hooks: what happened, and the probe's period and the reload (a test page replaces them). */
export const stopStats = { opened: 0, stopped: 0, received: 0, probes: 0, reloads: 0 };
export const stopConfig = { probeMs: HEALTH_PROBE_MS, reload: () => location.reload() };

let flow = null, chan = null, opener = null, wired = false;
let probeTimer = null, probing = false;

async function timed(url, init, ms){
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const t = ctrl ? setTimeout(() => ctrl.abort(), ms) : null;
  try{ return await fetch(url, { cache: "no-store", ...init, signal: ctrl ? ctrl.signal : undefined }); }
  finally{ if(t) clearTimeout(t); }
}
async function readHealth(){
  try{
    const r = await timed("/api/health", {}, HEALTH_MS);
    if(!r.ok) return null;
    const d = await r.json();
    return d && typeof d === "object" ? d : null;
  }catch{ return null; }
}
async function postStop(){
  const r = await timed(STOP_ROUTE, { method: "POST", headers: { ...STORE_HEADERS } }, POST_MS);   // rejects: nothing answered
  let data = null;
  try{ data = await r.json(); }catch{ data = null; }
  return { status: r.status, data };
}
const send = msg => { try{ chan?.postMessage(msg); }catch{} };
const browserNav = () => typeof navigator === "undefined" ? {}
  : { ua: navigator.userAgent || "", platform: (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || "" };

/* ---- painting ---- */
const show = (el, on) => { if(el && el.hidden === on) el.hidden = !on; };
const text = (el, t) => { if(el && el.textContent !== t) el.textContent = t; };
function paint(v){
  const wrap = $("#stopWrap"), dlg = $("#stopDlg");
  if(!wrap || !dlg || !v) return;
  const stopped = v.state === "stopped";
  wrap.classList.toggle("stopped", stopped);
  dlg.setAttribute("role", stopped ? "dialog" : "alertdialog");
  text($("#stopTitle"), v.title);
  const why = $("#stopWhy");
  if(why){
    const ps = v.lines.map(t => { const p = document.createElement("p"); p.className = "why"; p.textContent = t; return p; });
    why.replaceChildren(...ps);
  }
  const how = $("#stopHow");
  if(how && how.innerHTML !== v.how) how.innerHTML = v.how;      // fixed text from stop-model.js (<b>, <code>), never data
  text($("#stopNote"), v.note || ""); show($("#stopNote"), !!v.note);
  text($("#stopErr"), v.error || ""); show($("#stopErr"), !!v.error);
  text($("#stopState"), v.status || "");
  const ids = v.actions.map(a => a.id);
  for(const [id, sel] of [["stop", "#stopGo"], ["cancel", "#stopCancel"], ["retry", "#stopRetry"]]){
    const b = $(sel); if(!b) continue;
    show(b, ids.includes(id));
    if(b.disabled !== !!v.busy) b.disabled = !!v.busy;
  }
  if(wrap.hidden){ wrap.hidden = false; modalOpened(wrap); }
}
function setStatus(t){ text($("#stopState"), t); }
const clock = () => new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

/* ---- the question ---- */
export const isStopOpen = () => !!$("#stopWrap") && !$("#stopWrap").hidden;
export const stopState = () => flow ? flow.state() : "idle";
/** Open the question (Settings > About, the palette). */
export function openStopDialog(){
  if(!flow) return;
  if(flow.state() === "stopped"){ $("#stopRetry")?.focus(); return; }
  if(flow.state() !== "ask") opener = document.activeElement;
  stopStats.opened++;
  const p = flow.open();
  $("#stopCancel")?.focus();
  return p;
}
/** Close the question (Cancel, Escape, a press outside it); not while the stop is under way, never once stopped. */
export function closeStopDialog(){
  if(!flow || !flow.cancel()) return false;
  const wrap = $("#stopWrap");
  wrap.hidden = true;
  modalClosed(wrap);
  if(opener && opener.focus && document.contains(opener)) opener.focus();
  opener = null;
  return true;
}
async function confirmStop(){
  if(!flow) return;
  const done = await flow.confirm();
  if(done) stoppedNow("here");
  else if(flow.state() === "ask") $("#stopCancel")?.focus();
}

/* ---- stopped: the guidance, and the checks until the server is back ---- */
function stoppedNow(how){
  if(how === "here") stopStats.stopped++; else stopStats.received++;
  const v = flow.view();
  announce(`${v.title}. ${v.lines.join(" ")}`);
  $("#stopRetry")?.focus();
  scheduleProbe();
}
const visible = () => typeof document !== "undefined" && document.visibilityState === "visible";
function clearProbe(){ if(probeTimer != null){ clearTimeout(probeTimer); probeTimer = null; } }
function scheduleProbe(){
  clearProbe();
  if(flow && flow.state() === "stopped" && visible()) probeTimer = setTimeout(probe, stopConfig.probeMs);
}
async function probe(){
  clearProbe();
  if(probing || !flow || flow.state() !== "stopped") return;
  probing = true; stopStats.probes++;
  setStatus(SERVER_DOWN.checking);
  let ok = false;
  try{ ok = await serverAnswers(); }finally{ probing = false; }
  if(ok){ setStatus(SERVER_DOWN.back); stopStats.reloads++; stopConfig.reload(); return; }
  setStatus(stillDownText(clock()));
  scheduleProbe();
}

/** Wire the dialog, Settings > About's row, the palette command and the channel (main.js boot, once). */
export function initStop(){
  if(wired) return;
  wired = true;
  flow = createStopFlow({ known: serverInfo, health: readHealth, flush, dirty: () => !!syncStatus().dirty, post: postStop,
                          send, paint, checker: backgroundCheckerKnown, nav: browserNav() });
  // btchao 在线版：服务端托管，不提供「Stop ChartDesk」（/api/shutdown 已屏蔽）
  $("#stopGo")?.addEventListener("click", confirmStop);
  $("#stopCancel")?.addEventListener("click", closeStopDialog);
  $("#stopRetry")?.addEventListener("click", () => { probe(); });
  // a press outside the question cancels it (preventDefault: the press must not move focus to the page first)
  $("#stopWrap")?.addEventListener("mousedown", e => { if(e.target.id === "stopWrap" && flow.state() === "ask"){ e.preventDefault(); closeStopDialog(); } });
  $("#stopDlg")?.addEventListener("keydown", e => {
    if(e.key === "Escape"){ e.stopPropagation(); e.preventDefault(); closeStopDialog(); return; }
    trapTab(e, $("#stopDlg"));
  });
  document.addEventListener("visibilitychange", () => {
    if(!flow || flow.state() !== "stopped") return;
    if(visible()) probe(); else clearProbe();
  });
  if(typeof BroadcastChannel === "function"){
    try{
      chan = new BroadcastChannel(STOP_CHANNEL);
      chan.onmessage = e => { if(flow.receive(e.data)) stoppedNow("elsewhere"); };
    }catch{ chan = null; }
  }
}
