/* ---------------- "Get the desktop app" (item 53) ----------------
   ChartDesk opens as an ordinary browser tab. From inside it the user can make it a desktop app:
   1. Create desktop shortcut (recommended): POST /api/desktop-shortcut makes the local server put
      a ChartDesk shortcut on the Desktop (and in the Start menu when ticked). It runs the hidden
      launcher (launch/ChartDesk.vbs), which starts the server when it is not running and opens
      the app in its own Edge or Chrome window (--app=...?app=1). Remove shortcut undoes it.
   2. Install from the browser: the captured beforeinstallprompt event's prompt() (Chromium), or
      the exact menu path for the detected browser when there is no such event.
   Where it is offered is desktop-logic.js desktopOffer: nowhere in a browser-installed window
   (display-mode standalone). The launcher's --app window (?app=1, remembered in sessionStorage for
   that window) is what every starter opens, so it keeps Settings > About's row and the palette
   command, shows the top-bar button while no shortcut exists (initDesktop asks the server once)
   and offers choice 1 only. sw.js (registered here, on 127.0.0.1 only) shows offline.html when the server is down.

   main.js calls captureInstallPrompt() and initAppMode() at load (the browser fires
   beforeinstallprompt early), then initDesktop() during boot and registerOfflineWorker() after it.
   renderDesktopChoices(host) builds both choices into any element (item 52's welcome step);
   openDesktopDialog() is what the top-bar button, Settings > About and the welcome flow call.
   On a Mac (final audit, part MAC; told by the server's GET answer, platform "macos") choice 1 is
   "Add ChartDesk to Applications": the server makes ~/Applications/ChartDesk.app and a link to it
   on the Desktop; its words, the first-open note and the Python 3 line come from
   desktop-logic.js shortcutCopy / pythonNote. Until the answer is in, the browser's own OS is
   the guess (so a Mac does not flash the Windows words). MAC fix round 1: the two ways in, the
   top-bar button's tooltip and Settings > About's row (desktopCopy(), repainted through
   onDesktopWords), take their words from the same place. */
import { $, toast } from "./dom.js";
import { setTip } from "./tooltip.js";
import { storeApi } from "./sync.js";
import { modalOpened, modalClosed, trapTab } from "./modal.js";
import { appWindowState, APP_SESSION_KEY, detectBrowser, detectOs, installHelp, createdText,
         removedText, existingText, hasShortcut, madeAlready, shortcutError, shortcutCopy, pythonNote,
         desktopOffer } from "./desktop-logic.js";

const ROUTE = "/api/desktop-shortcut";
const STANDALONE_QUERIES = ["(display-mode: standalone)", "(display-mode: window-controls-overlay)",
                            "(display-mode: minimal-ui)"];
let installEvent = null;      // the deferred beforeinstallprompt event (usable once)
let mode = { inApp: false, via: null };
let opener = null;
let lastStatus = null;        // GET /api/desktop-shortcut answer
const paintFns = new Set();   // every mounted set of choices repaints on install-state changes

/* ---------------- app-window mode ---------------- */
function session(){
  try{ return window.sessionStorage; }catch{ return null; }
}
function standaloneNow(){
  try{
    if(navigator.standalone === true) return true;
    return STANDALONE_QUERIES.some(q => window.matchMedia && window.matchMedia(q).matches);
  }catch{ return false; }
}
/** Work out whether this page is the desktop app; take ?app=1 out of the address (remembered for
    this window in sessionStorage, so a reload keeps it). Call once, at load. */
export function initAppMode(){
  const ss = session();
  let flag = false;
  try{ flag = !!ss && ss.getItem(APP_SESSION_KEY) === "1"; }catch{}
  const st = appWindowState({ search: location.search, sessionFlag: flag, standalone: standaloneNow() });
  if(st.remember){ try{ ss && ss.setItem(APP_SESSION_KEY, "1"); }catch{} }
  if(st.cleanSearch !== null){
    try{ history.replaceState(history.state, "", location.pathname + st.cleanSearch + location.hash); }catch{}
  }
  setMode(st);
  try{
    for(const q of STANDALONE_QUERIES){
      const m = window.matchMedia && window.matchMedia(q);
      if(m && m.addEventListener) m.addEventListener("change", () => setMode(appWindowState({
        search: "", sessionFlag: mode.via === "launcher", standalone: standaloneNow() })));
    }
  }catch{}
  return mode;
}
function setMode(st){
  mode = { inApp: st.inApp, via: st.via };
  document.documentElement.toggleAttribute("data-app-window", mode.inApp);
  repaint();
}
/** {inApp, via}: via "standalone" (installed) | "launcher" (--app window) | null (a browser tab). */
export const appMode = () => ({ ...mode });
/** {entry, button, install}: where "Get the desktop app" is offered now (desktop-logic.js desktopOffer). */
export const desktopOffered = () => desktopOffer(mode, lastStatus);

/* ---------------- install prompt ---------------- */
/** Listen for the browser's install offer before it fires (main.js, at load). */
export function captureInstallPrompt(){
  window.addEventListener("beforeinstallprompt", e => {
    e.preventDefault();                 // shown from our button instead of the browser's mini bar
    installEvent = e;
    repaint();
  });
  window.addEventListener("appinstalled", () => {
    installEvent = null;
    toast(copyNow().installedToast, 8000);
    repaint();
  });
}
async function runInstallPrompt(btn){
  const e = installEvent;
  if(!e) return;
  installEvent = null;                  // an event can prompt only once
  if(btn) btn.disabled = true;
  try{
    await e.prompt();
    const choice = await e.userChoice;
    if(choice && choice.outcome === "dismissed") toast("Install cancelled. You can install ChartDesk later from the browser menu.", 5000);
  }catch(err){
    toast("The browser did not open its install dialog: " + (err && err.message || err), 6000);
  }
  repaint();
}

/* ---------------- the dialog ---------------- */
export const isDesktopOpen = () => !!$("#deskWrap") && !$("#deskWrap").hidden;
export function openDesktopDialog(){
  opener = document.activeElement;
  $("#deskWrap").hidden = false;
  modalOpened($("#deskWrap"));           // item 46: the page (and Settings, when opened from About) inert behind it
  renderDesktopChoices($("#deskBody"));
  $("#deskClose").focus();
}
export function closeDesktopDialog(){
  $("#deskWrap").hidden = true;
  modalClosed($("#deskWrap"));
  if(opener && opener.focus && document.contains(opener)) opener.focus();
  opener = null;
}
/** Wire the top-bar button and the dialog (main.js boot). */
export function initDesktop(){
  const b = $("#desktopBtn");
  paintEntries();                        // shown or not; the tooltip in this platform's words (macOS: Applications)
  // the launcher's window shows the button only while no shortcut exists: ask the server once
  if(mode.via === "launcher") refreshStatus();
  b.addEventListener("click", () => isDesktopOpen() ? closeDesktopDialog() : openDesktopDialog());
  $("#deskClose").addEventListener("click", closeDesktopDialog);
  // item 46 (item 47's fix applied here too): preventDefault, so the press's own default (focus to
  // the backdrop, i.e. the body) does not undo the focus closeDesktopDialog gives back to the opener
  $("#deskWrap").addEventListener("mousedown", e => { if(e.target.id === "deskWrap"){ e.preventDefault(); closeDesktopDialog(); } });
  $("#deskDlg").addEventListener("keydown", e => {
    if(e.key === "Escape"){ e.stopPropagation(); closeDesktopDialog(); return; }
    trapTab(e, $("#deskDlg"));           // item 46: the shared trap (also brings focus back from outside)
  });
}

/** el("div", {class: "x", onclick: fn}, "text", child, ...) */
function el(tag, attrs = {}, ...kids){
  const e = document.createElement(tag);
  for(const [k, v] of Object.entries(attrs)){
    if(v == null || v === false) continue;
    if(k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if(k === "class") e.className = v;
    else e.setAttribute(k, v === true ? "" : v);
  }
  for(const c of kids.flat()) if(c != null && c !== false) e.append(c instanceof Node ? c : String(c));
  return e;
}

function repaint(){
  paintEntries();
  for(const fn of paintFns){ try{ fn(); }catch{} }
}

/* The two ways into the dialog say the platform's words too (MAC fix round 1): the top-bar
   button's tooltip here, Settings > About's row through its onDesktopWords painter. They follow
   the dialog's rule (platformNow), and are painted again when the server's answer comes in. */
const wordFns = new Set();
/** The words for this computer's platform (desktop-logic.js shortcutCopy): `about` for Settings. */
export const desktopCopy = () => copyNow();
/** Call `fn` whenever those words may have changed (the server's answer, the app-window mode). */
export function onDesktopWords(fn){ if(typeof fn === "function") wordFns.add(fn); }
function paintEntries(){
  const b = document.getElementById("desktopBtn");
  if(b){ b.hidden = !desktopOffered().button; setTip(b, copyNow().tip); }
  for(const fn of wordFns){ try{ fn(); }catch{} }
}

function browserInfo(){
  const nav = window.navigator || {};
  const brands = (nav.userAgentData && nav.userAgentData.brands) || [];
  const browser = detectBrowser({ ua: nav.userAgent || "", brands, brave: !!nav.brave });
  const os = detectOs({ ua: nav.userAgent || "", platform: (nav.userAgentData && nav.userAgentData.platform) || nav.platform || "" });
  return { browser, os };
}

/** The server's platform once its GET answer is in; until then the browser's OS as a guess. */
function platformNow(){
  if(lastStatus && lastStatus.platform) return lastStatus.platform;
  return browserInfo().os === "mac" ? "macos" : null;
}
const copyNow = () => shortcutCopy(platformNow());

/** Both choices, built into `host` (the dialog body, or item 52's welcome step). */
export function renderDesktopChoices(host){
  if(!desktopOffered().entry){
    host.replaceChildren(el("p", { class: "set-note desk-inapp" }, copyNow().inApp));
    return;
  }
  const copy = copyNow();
  const result = el("p", { class: "desk-result", id: "deskResult", role: "status" });
  const menuChk = el("input", { type: "checkbox", id: "deskStartMenu", checked: true });
  const menuLbl = el("label", { class: "set-chk", id: "deskStartMenuLbl" }, menuChk, el("span", {}, "Also add it to the Start menu"));
  const createBtn = el("button", { class: "btn primary", id: "deskCreate", type: "button", onclick: () => createShortcut(createBtn, menuChk.checked, result, removeBtn) }, copy.create);
  const removeBtn = el("button", { class: "btn danger", id: "deskRemove", type: "button", hidden: true, onclick: () => removeShortcut(removeBtn, result, createBtn) }, copy.remove);
  const installBtn = el("button", { class: "btn", id: "deskInstallBtn", type: "button", hidden: true, onclick: () => runInstallPrompt(installBtn) }, "Install ChartDesk");
  const help = el("p", { class: "set-note", id: "deskInstallHelp" });
  const intro = el("p", { class: "set-note", id: "deskIntro" });
  const title = el("b", { id: "deskShortcutTitle" });
  const text = el("p", { id: "deskShortcutText" });
  const firstOpen = el("p", { id: "deskFirstOpen", hidden: true });
  const python = el("p", { class: "desk-python", id: "deskPython", hidden: true });
  const installText = el("p", { id: "deskInstallText" });

  const installCard = el("div", { class: "desk-card", id: "deskInstallCard" },
    el("div", { class: "dh" }, el("span", { class: "num" }, "2"), el("b", {}, "Install from the browser")),
    installText,
    el("div", { class: "acts" }, installBtn),
    help);
  const num1 = el("span", { class: "num" }, "1");
  host.replaceChildren(
    intro,
    el("div", { class: "desk-card", id: "deskShortcutCard" },
      el("div", { class: "dh" }, num1, title, el("span", { class: "chip ok" }, "Recommended")),
      text, firstOpen, python,
      menuLbl,
      el("div", { class: "acts" }, createBtn, removeBtn),
      result),
    installCard);

  // the words that depend on the platform: painted now (the guess) and again with the GET answer
  const paintWords = () => {
    const c = copyNow(), offer = desktopOffered();
    intro.textContent = offer.install ? c.intro : c.introApp;
    installCard.hidden = !offer.install;      // the launcher's window: the shortcut is the one choice
    num1.hidden = !offer.install;
    title.textContent = c.title;
    text.textContent = c.text;
    firstOpen.textContent = c.firstOpen;
    firstOpen.hidden = !c.firstOpen;
    installText.textContent = c.installText;
    removeBtn.textContent = c.remove;
    const n = pythonNote(lastStatus);
    python.hidden = !n;
    python.replaceChildren(...(n ? [n.lead, el("a", { href: n.href, target: "_blank", rel: "noopener noreferrer" }, n.link), n.tail] : []));
  };
  const paintInstall = () => {
    if(!installBtn.isConnected){ paintFns.delete(paintInstall); return; }   // host was rebuilt
    if(!desktopOffered().entry){ paintFns.delete(paintInstall); renderDesktopChoices(host); return; }
    paintWords();
    installBtn.hidden = !installEvent;
    installBtn.disabled = false;
    const { browser, os } = browserInfo();
    const h = installHelp(browser, os);
    help.textContent = installEvent ? copyNow().promptHelp : h.steps;
  };
  if(host._deskPaint) paintFns.delete(host._deskPaint);
  host._deskPaint = paintInstall;
  paintFns.add(paintInstall);
  paintInstall();
  loadStatus(createBtn, removeBtn, menuChk, menuLbl, result);
}

async function shortcutApi(method, body){
  try{
    return await storeApi(method, ROUTE, { body: body === undefined ? undefined : JSON.stringify(body), timeout: 70000 });
  }catch{ return null; }
}

/** The server's answer again, for the top-bar button's rule (the launcher's window at start; after
    a shortcut is made or removed). A failed request leaves what is held. */
async function refreshStatus(){
  const res = await shortcutApi("GET");
  if(shortcutError(res)) return;
  lastStatus = res.data;
  repaint();
}

async function loadStatus(createBtn, removeBtn, menuChk, menuLbl, result){
  createBtn.disabled = true;
  const res = await shortcutApi("GET");
  const err = shortcutError(res);
  if(err){
    result.textContent = err;
    result.classList.add("set-err");
    createBtn.disabled = !!(res && (res.status === 404 || res.status === 405 || res.status === 501));
    menuLbl.hidden = true;
    return;
  }
  lastStatus = res.data;
  repaint();                             // the platform's words (macOS: Applications), the Python line
  createBtn.disabled = !lastStatus.supported;
  if(!lastStatus.supported){
    result.textContent = "ChartDesk cannot make shortcuts on this system. Use Install from the browser below.";
    menuLbl.hidden = true;
    return;
  }
  if(lastStatus.startMenu){
    menuLbl.hidden = false;
    menuLbl.querySelector("span").textContent = `Also add it to the ${lastStatus.startMenuLabel || "Start menu"}`;
  }else{
    menuLbl.hidden = true;
    menuChk.checked = false;
  }
  const copy = copyNow();
  removeBtn.hidden = !hasShortcut(lastStatus);
  createBtn.textContent = madeAlready(lastStatus) ? copy.again : copy.create;
  result.classList.remove("set-err");
  result.textContent = existingText(lastStatus);
}

async function createShortcut(btn, startMenu, result, removeBtn){
  btn.disabled = true;
  const label = btn.textContent, copy = copyNow();
  btn.textContent = copy.busy;
  result.classList.remove("set-err");
  result.textContent = "";
  const menuLabel = lastStatus && lastStatus.startMenuLabel;
  const res = await shortcutApi("POST", { startMenu: !!startMenu && !!(lastStatus && lastStatus.startMenu) });
  btn.disabled = false;
  const err = shortcutError(res);
  if(err){
    btn.textContent = label;
    result.classList.add("set-err");
    result.textContent = err;
    return;
  }
  const text = createdText(res.data, menuLabel);
  result.textContent = text;
  btn.textContent = copy.again;
  removeBtn.hidden = false;
  toast(copy.createdToast, 3000);
  refreshStatus();                       // the launcher's window: the top-bar button goes
}

async function removeShortcut(btn, result, createBtn){
  btn.disabled = true;
  result.classList.remove("set-err");
  const res = await shortcutApi("DELETE");
  btn.disabled = false;
  const err = shortcutError(res);
  if(err){
    result.classList.add("set-err");
    result.textContent = err;
    return;
  }
  result.textContent = removedText(res.data, lastStatus && lastStatus.startMenuLabel);
  // a 200 means every shortcut ChartDesk made is gone; `kept` lists only files it did not make,
  // which this button can never remove, so it goes away either way
  btn.hidden = true;
  const copy = copyNow();
  createBtn.textContent = copy.create;
  if((res.data.removed || []).length) toast(copy.removedToast, 3000);
  refreshStatus();                       // the launcher's window: the top-bar button is back
}

/* ---------------- offline page (sw.js) ---------------- */
/** Register sw.js: only on 127.0.0.1 over http (the app's own origin; never on localhost, where
    item 6's carry-over page lives), after the page has loaded so it never competes with it.
    A browser that cannot run service workers simply has no offline page; the app is unaffected.
    The outcome is on window.__cdOfflineWorker ("registered" or the error text) for diagnosis. */
export function registerOfflineWorker(){
  if(!("serviceWorker" in navigator) || location.protocol !== "http:" || location.hostname !== "127.0.0.1") return;
  const go = () => navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" })
    .then(() => { window.__cdOfflineWorker = "registered"; },
          e => { window.__cdOfflineWorker = String(e && e.message || e); });
  if(document.readyState === "complete") go();
  else window.addEventListener("load", go, { once: true });
}
