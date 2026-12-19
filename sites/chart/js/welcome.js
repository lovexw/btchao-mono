/* ---------------- item 52: the first-run welcome ----------------
   Three short steps (js/welcome-model.js WELCOME_STEPS): what ChartDesk is and where its data comes
   from; optional keys (item 10's key cards, settings.js mountKeyCards, with "Skip, I'll do this
   later" as the primary button); the desktop app (item 53's choices, desktop.js
   renderDesktopChoices). It NEVER blocks the app: a panel in the corner (a bottom sheet on a phone),
   not a modal: no backdrop, nothing inert behind it, no focus trap; Escape (inside it) or its ✕
   closes it. Fix round 1: it sits under every layer the app opens (menus, the More view, every
   dialog: css/app.css z-index 34) and is inert with the page while a modal layer is open (modal.js),
   and on a phone above the tab bar. Fix round 2: so opened by the user it closes the More panel /
   view first (openWelcome), or Settings > About's row, reached inside More, showed it under More.
   It opens by itself when the start found no saved data (sync.js freshStart: the
   document is marked settings.welcome = "pending" until it is closed) and at every start of a
   guest edition until it is closed once; Settings > About "Show the welcome again" and the
   command palette open it any time.
   main.js: prepareWelcome(doc) before adoptDoc (a fresh guest start gets the generic seed list),
   initWelcome() once the app is up. */
import { $ } from "./dom.js";
import { getDoc, commit, freshStart } from "./sync.js";
import { serverInfo, serverHealth } from "./api.js";
import { DEFAULT_WATCH } from "./state.js";
import { registerSetting, closeSettings, isSettingsOpen, mountKeyCards } from "./settings.js";
import { registerCommand, runCommand } from "./shortcuts.js";
import { openWatchTable } from "./watch-table.js";
import { renderDesktopChoices } from "./desktop.js";
import { isMoreOpen, closeMore } from "./layout.js";       // fix round 2: the More panel / view closes first
import { WELCOME_SETTING, WELCOME_STEPS, welcomeState, welcomeDue, prepareFreshDoc, stepAfter, isGuest } from "./welcome-model.js";

const HEALTH_MS = 2500;
let info = null;              // the /api/health answer this module read (edition)
let step = 0;
let opener = null;
let wired = false;
/** Test / checker hook. */
export const welcomeStats = { shown: 0, closed: 0, auto: false, edition: null };

/** The server's /api/health answer (edition), asked once: the app's own probe may not have run yet. Item 41 part 3
    (section 7.8's network check): through the data source's probe (api.js serverHealth), which this joins while it is in
    flight; it was a fetch of its own, a second GET of /api/health at the same moment as the probe at every boot whose
    welcome was not done. Given up after HEALTH_MS as before. */
export async function editionInfo(){
  if(info) return info;
  const known = serverInfo();
  if(known && known.edition){ info = known; return info; }
  let t = null;
  const late = new Promise(r => { t = setTimeout(() => r(null), HEALTH_MS); });
  try{
    const d = await Promise.race([serverHealth(), late]);
    if(d && typeof d === "object") info = d;
  }catch{}
  finally{ clearTimeout(t); }
  welcomeStats.edition = info ? info.edition || null : null;
  return info;
}
/** Is this the guest edition (as far as the server said)? */
export const guestEdition = () => isGuest(info || serverInfo());

/** Before the app reads the document (main.js boot): a start with no saved data marks the welcome
    pending, and a guest's default list becomes the generic seed list. */
export async function prepareWelcome(doc){
  if(!freshStart()) return;
  const guest = isGuest(await editionInfo());
  if(prepareFreshDoc(doc, { fresh: true, guest, defaultWatch: DEFAULT_WATCH }).length) commit();
}

/** After boot: the About row, the command, and the welcome when it is due. */
export async function initWelcome(){
  if(!wired){
    wired = true;
    registerSetting({ section: "about", id: "welcome", order: 20, label: "Welcome", kind: "action", action: "Show the welcome again",
      hint: "上手指引：btchao 在线版说明与常用操作",
      run: () => { if(isSettingsOpen()) closeSettings(); openWelcome(); } });
    registerCommand({ id: "app.welcome", group: "View", label: "Show the welcome again", keywords: "first run start intro keys desktop app",
                      run: () => openWelcome(), order: 200 });
    $("#welClose")?.addEventListener("click", () => closeWelcome());
    $("#welDlg")?.addEventListener("keydown", e => { if(e.key === "Escape"){ e.stopPropagation(); closeWelcome(); } });
  }
  const state = welcomeState(getDoc());
  if(state === "done") return;
  const guest = isGuest(await editionInfo());
  if(welcomeDue({ state, fresh: freshStart(), guest }) && !isWelcomeOpen()){
    welcomeStats.auto = true;
    openWelcome({ focus: false });       // opened by itself: the page keeps its focus
  }
}

export const isWelcomeOpen = () => !!$("#welWrap") && !$("#welWrap").hidden;

export function openWelcome({ focus = true, at = 0 } = {}){
  const wrap = $("#welWrap"); if(!wrap) return;
  // fix round 2: asked for (Settings > About, the palette), it first closes the More panel / the
  // phone's More view, as palette.js choose() does. The welcome sits under them (z-index 34), and
  // below 900 px Settings is reached from inside More, which stays open under Settings: opened
  // then, it was hidden behind More with focus on its covered button. Focus goes back to what
  // opened More (closeMore), which becomes the welcome's opener. Opened by itself (focus false) it
  // leaves a More the user opened alone: it shows when More closes.
  if(focus && isMoreOpen()) closeMore();
  if(focus) opener = document.activeElement;
  wrap.hidden = false;
  welcomeStats.shown++;
  show(at);
  if(focus) $("#welPrimary")?.focus();
}

/** Close it (✕, Escape, Done): it does not open by itself again. */
export function closeWelcome(){
  const wrap = $("#welWrap"); if(!wrap || wrap.hidden) return;
  const hadFocus = wrap.contains(document.activeElement);
  wrap.hidden = true;
  $("#welBody")?.replaceChildren();              // the desktop step's status request ends with it
  welcomeStats.closed++;
  const d = getDoc();
  if(d && welcomeState(d) !== "done"){
    if(!d.settings || typeof d.settings !== "object") d.settings = {};
    d.settings[WELCOME_SETTING] = "done";
    commit();
  }
  if(hadFocus){
    if(opener && opener !== document.body && opener.focus && document.contains(opener)) opener.focus();
    if(wrap.contains(document.activeElement)) document.activeElement.blur();   // never left on a hidden button
  }
  opener = null;
}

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

function quickStart(){
  const route = (label, description, open) =>
    el("button", {type:"button", class:"wel-route", onclick:() => { closeWelcome(); open(); }},
      el("span",{},el("strong",{},label),el("span",{},description)),
      el("span",{"aria-hidden":"true"},"→"));
  return el("div",{class:"wel-routes",role:"group","aria-label":"Start using ChartDesk"},
    route("Find a symbol","Search by name, ticker or @ for a local match", () => runCommand("search.open")),
    route("Screen your watchlist","Filter symbols and compare them in a heatmap",openWatchTable),
    route("Explore data","Inspect chart values, saved history or a CSV file", () => runCommand("data.explore")));
}

function show(i){
  const hadFocus = $("#welWrap").contains(document.activeElement);
  step = i;
  const s = WELCOME_STEPS[i];
  const body = $("#welBody"), title = $("#welTitle"), dots = $("#welSteps");
  title.textContent = s.title;
  dots.replaceChildren(...WELCOME_STEPS.map((x, j) => el("li", { class: j === i ? "on" : null, "aria-current": j === i ? "step" : null },
    el("span", { class: "sr-only" }, `Step ${j + 1} of ${WELCOME_STEPS.length}: `), x.title)));
  const kids = s.lines.map(t => el("p", {}, t));
  if(s.id === "about"){
    kids.splice(1,0,quickStart());
    if(guestEdition()) kids.push(el("p", {class:"wel-edition"}, "btchao.com 在线版"));
  }
  let extra = null;
  if(s.id === "keys") extra = el("div", { id: "welKeys", class: "wel-keys" });
  if(s.id === "desktop") extra = el("div", { id: "welDesktop", class: "wel-desktop" });
  body.replaceChildren(...kids.filter(k => k.textContent !== ""), ...(extra ? [extra] : []));   // (a null would be the text "null")
  body.scrollTop = 0;
  if(s.id === "keys") mountKeyCards(extra);
  if(s.id === "desktop") renderDesktopChoices(extra);
  const foot = $("#welFoot");
  const primary = el("button", { class: "btn primary", id: "welPrimary", type: "button",
    onclick: () => { const n = stepAfter(step, 1); if(n == null) closeWelcome(); else show(n); } }, s.primary);
  const back = s.secondary ? el("button", { class: "btn", id: "welBack", type: "button", onclick: () => { const n = stepAfter(step, -1); if(n != null){ show(n); $("#welPrimary")?.focus(); } } }, s.secondary) : null;
  const skip = s.id === "about" ? el("button", { class: "btn", id: "welSkipAll", type: "button", onclick: () => closeWelcome() }, "Close the welcome") : null;
  foot.replaceChildren(...[skip, back, primary].filter(Boolean));
  if(hadFocus) primary.focus();             // a step's button was pressed: focus stays in the panel
}
