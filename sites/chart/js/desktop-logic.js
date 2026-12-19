/* ---------------- "Get the desktop app" (item 53): pure rules, Node-safe ----------------
   appWindowState()   is this page running as the desktop app? (installed window, or the
                      launcher's --app window, which opens /?app=1 once; the flag is then kept in
                      sessionStorage for that window and the parameter is taken out of the URL)
   detectBrowser()    which browser this is, from navigator.userAgentData brands and the UA string
   detectOs()         which desktop system, for the menu wording
   installHelp()      the exact menu path to install the app in the detected browser, for when the
                      browser offers no install prompt (Firefox, Safari, already installed, ...)
   shortcutError()    the sentence for a failed /api/desktop-shortcut answer
   createdText(), removedText(), existingText()  what the dialog says after each step
   shortcutCopy()     the words of choice 1 (and around it) for the server's platform: Windows and
                      Linux as item 53 wrote them; macOS (final audit, part MAC): "Add ChartDesk to
                      Applications" (ChartDesk.app in ~/Applications, and a link on the Desktop)
   pythonNote()       macOS: the one-line Python 3 prerequisite when the server runs on Apple's
                      built-in Python (Xcode's command line tools) or one older than 3.9
   macOS is told by the server's answers (`platform: "macos"`), never by the browser. */

export const APP_PARAM = "app";
export const APP_SESSION_KEY = "cd.appWindow";
export const PYTHON_MAC_URL = "https://www.python.org/downloads/macos/";

/** {inApp, via: "standalone"|"launcher"|null, remember, cleanSearch}
    search: location.search; sessionFlag: the sessionStorage flag was set; standalone: the page
    matches (display-mode: standalone|window-controls-overlay|minimal-ui) or navigator.standalone.
    remember: write the session flag now. cleanSearch: the search without app=1 (null: unchanged). */
export function appWindowState({ search = "", sessionFlag = false, standalone = false } = {}){
  const params = new URLSearchParams(search || "");
  const fromUrl = params.getAll(APP_PARAM).includes("1");
  let cleanSearch = null;
  if(params.has(APP_PARAM)){
    params.delete(APP_PARAM);
    const s = params.toString();
    cleanSearch = s ? "?" + s : "";
  }
  const launcher = fromUrl || !!sessionFlag;
  return {
    inApp: !!standalone || launcher,
    via: standalone ? "standalone" : launcher ? "launcher" : null,
    remember: fromUrl,
    cleanSearch,
  };
}

const hasBrand = (brands, re) => (brands || []).some(b => re.test(b && (b.brand || b)));

/** "edge" | "chrome" | "chromium" | "brave" | "opera" | "vivaldi" | "samsung" | "firefox" | "safari" | "other" */
export function detectBrowser({ ua = "", brands = [], brave = false } = {}){
  if(/\bEdg(e|A|iOS)?\//.test(ua) || hasBrand(brands, /^Microsoft Edge$/)) return "edge";
  if(/\b(OPR|Opera)\//.test(ua) || hasBrand(brands, /^Opera/)) return "opera";
  if(brave || hasBrand(brands, /^Brave/)) return "brave";
  if(/\bVivaldi\//.test(ua)) return "vivaldi";
  if(/\bSamsungBrowser\//.test(ua)) return "samsung";
  if(/\b(Firefox|FxiOS)\//.test(ua)) return "firefox";
  if(hasBrand(brands, /^Google Chrome$/) || /\b(Chrome|CriOS)\//.test(ua) && !hasBrand(brands, /^Chromium$/)) {
    return /\bChromium\//.test(ua) ? "chromium" : "chrome";
  }
  if(hasBrand(brands, /^Chromium$/) || /\bChromium\//.test(ua)) return "chromium";
  if(/\bSafari\//.test(ua) && /\bVersion\//.test(ua)) return "safari";
  return "other";
}

/** "windows" | "mac" | "linux" | "chromeos" | "ios" | "android" | "other" */
export function detectOs({ ua = "", platform = "" } = {}){
  const p = String(platform || "");
  if(/Windows/i.test(p) || /Windows NT/.test(ua)) return "windows";
  if(/iPhone|iPad|iPod/.test(ua)) return "ios";
  if(/Android/.test(ua) || /Android/i.test(p)) return "android";
  if(/CrOS/.test(ua) || /Chrome OS/i.test(p)) return "chromeos";
  if(/mac/i.test(p) || /Mac OS X|Macintosh/.test(ua)) return "mac";
  if(/Linux/i.test(p) || /Linux|X11/.test(ua)) return "linux";
  return "other";
}

export const BROWSER_NAMES = { edge: "Edge", chrome: "Chrome", chromium: "Chromium", brave: "Brave",
  opera: "Opera", vivaldi: "Vivaldi", samsung: "Samsung Internet", firefox: "Firefox", safari: "Safari", other: "this browser" };

/** {name, steps, can}: can = this browser can install ChartDesk from its own menu. */
export function installHelp(browser, os = "windows"){
  const name = BROWSER_NAMES[browser] || BROWSER_NAMES.other;
  const already = " If ChartDesk is already installed, that menu shows “Open in ChartDesk” instead.";
  switch(browser){
    case "edge":
      return { name, can: true, steps: "In Edge, click the “App available” install icon at the right end of the address bar, or open the … menu (Settings and more) > Apps > Install ChartDesk." + already };
    case "chrome":
    case "chromium":
      return { name, can: true, steps: `In ${name}, click the install icon at the right end of the address bar, or open the ⋮ menu > Cast, save, and share > Install ChartDesk… (called Install page as app… in some versions).` + already };
    case "brave":
      return { name, can: true, steps: "In Brave, click the install icon at the right end of the address bar, or open the ≡ menu and look for Install ChartDesk… (under Save and share in recent versions)." + already };
    case "vivaldi":
    case "opera":
    case "samsung":
      return { name, can: false, steps: `${name} may show an install icon in the address bar; if it does not, use Create desktop shortcut above, or open ChartDesk in Edge or Chrome to install it there.` };
    case "firefox":
      return { name, can: false, steps: "Firefox can't install ChartDesk as an app the way Edge and Chrome can. Use Create desktop shortcut above (it opens ChartDesk in its own Edge or Chrome window when one of them is installed), or open ChartDesk in Edge or Chrome to install it there." };
    case "safari":
      return os === "mac"
        ? { name, can: true, steps: "In Safari, choose File > Add to Dock… (macOS Sonoma or later). ChartDesk then opens from the Dock in its own window." }
        : { name, can: false, steps: "Use Create desktop shortcut above, or open ChartDesk in Edge or Chrome to install it there." };
    default:
      return { name, can: false, steps: "Look in your browser's menu for Install ChartDesk, Install app or Create shortcut. Edge and Chrome can install ChartDesk; Create desktop shortcut above works whatever browser you use." };
  }
}

const WHERE = { desktop: "Desktop", startMenu: "Start menu", applications: "Applications" };
const whereName = (w, menuLabel) => w === "startMenu" ? (menuLabel || WHERE.startMenu) : (WHERE[w] || w);
const fileOf = p => String(p || "").split(/[\\/]/).pop();
const isMac = x => !!x && x.platform === "macos";

/* ---------------- the words of choice 1, by the server's platform ---------------- */
const COPY = {
  other: {
    intro: "ChartDesk runs in this browser tab. As a desktop app it opens in its own window, with its own icon in the taskbar.",
    introApp: "ChartDesk is open in its own window. A desktop shortcut opens it like this next time.",
    title: "Create desktop shortcut",
    text: "Puts a ChartDesk icon on your desktop. Double-clicking it starts ChartDesk's local server if it isn't running, then opens the app in its own window (Edge or Chrome; otherwise your default browser). Nothing else is installed.",
    firstOpen: "",
    create: "Create shortcut", again: "Create it again", busy: "Creating…", remove: "Remove shortcut",
    createdToast: "Desktop shortcut created", removedToast: "Desktop shortcut removed",
    installText: "Your browser installs ChartDesk as an app with its own window. The local server must already be running when you open it (the desktop shortcut starts it for you).",
    promptHelp: "Your browser asks you to confirm, then adds ChartDesk to the Start menu and the desktop.",
    installedToast: "ChartDesk is installed. Open it from the Start menu, the desktop or the taskbar; start ChartDesk's server first (the desktop shortcut does that for you).",
    inApp: "You are using the ChartDesk desktop app. To open it again later, use its desktop shortcut or the Start menu.",
    tip: "Get the desktop app: a desktop shortcut, or install from the browser",
    about: "Open ChartDesk in its own window from a desktop shortcut, or install it from the browser.",
  },
  macos: {
    intro: "ChartDesk runs in this browser tab. As a desktop app it opens in its own window, from your Applications folder or the Desktop.",
    introApp: "ChartDesk is open in its own window. In your Applications folder it opens like this next time.",
    title: "Add ChartDesk to Applications",
    text: "Puts ChartDesk in your Applications folder, with a link to it on the Desktop. Double-clicking it starts ChartDesk's local server if it isn't running, then opens the app in its own window (Edge or Chrome; otherwise your default browser). Nothing else is installed.",
    firstOpen: "The first time you open it, macOS may ask once whether to open it: choose Open.",
    create: "Add to Applications", again: "Add it again", busy: "Adding…", remove: "Remove from Applications",
    createdToast: "ChartDesk added to Applications", removedToast: "ChartDesk removed from Applications",
    installText: "Your browser installs ChartDesk as an app with its own window. The local server must already be running when you open it (ChartDesk in Applications starts it for you).",
    promptHelp: "Your browser asks you to confirm, then adds ChartDesk to your Applications folder and Launchpad.",
    installedToast: "ChartDesk is installed. Open it from Launchpad or the Applications folder; start ChartDesk's server first (ChartDesk in Applications does that for you).",
    inApp: "You are using the ChartDesk desktop app. To open it again later, double-click ChartDesk in Applications or on the Desktop.",
    tip: "Get the desktop app: add ChartDesk to Applications, or install from the browser",
    about: "Open ChartDesk in its own window from your Applications folder or the Desktop, or install it from the browser.",
  },
};
/** The dialog's words for the server's platform ("windows" | "linux" | "macos" | ...): macOS has
    its own, every other platform keeps item 53's. Also the two ways into the dialog (MAC fix
    round 1): `tip`, the top-bar button's tooltip, and `about`, Settings > About's Desktop app row. */
export function shortcutCopy(platform){
  return { ...(platform === "macos" ? COPY.macos : COPY.other) };
}

/** macOS: the Python 3 prerequisite, one line, or null. The server's GET answer reports its own
    Python (`python`: {version, apple, tooOld, minimum}): Apple's (the /usr/bin/python3 shim of
    Xcode's command line tools) or one older than ChartDesk's floor gets the line, with the link to
    python.org's macOS download. {lead, link, href, tail, text}. */
export function pythonNote(status){
  if(!isMac(status) || !status.python) return null;
  const p = status.python, v = p.version || "?";
  let tail;
  if(p.tooOld) tail = ` first, then start ChartDesk with it: this server runs on Python ${v}, and ChartDesk needs ${p.minimum || "3.9"} or newer.`;
  else if(p.apple) tail = ` first, then start ChartDesk with it: this server runs on Apple's built-in Python ${v} (Xcode's command line tools), which the app should not rely on.`;
  else return null;
  const lead = "Install Python 3 for macOS from ", link = "python.org";
  return { lead, link, href: PYTHON_MAC_URL, tail, text: lead + link + tail };
}

/** "Created ChartDesk.lnk on the Desktop and in the Start menu." (+ "replaced" when one was there) */
export function createdText(reply, menuLabel){
  if(isMac(reply)) return macCreatedText(reply);
  const made = (reply && reply.created) || [];
  if(!made.length) return "Nothing was created.";
  const places = made.map(c => (c.where === "desktop" ? "on the " : "in the ") + whereName(c.where, menuLabel));
  const replaced = made.some(c => c.replaced) ? " (the old ChartDesk shortcut was replaced)" : "";
  const skipped = ((reply && reply.skipped) || []).map(s => ` No ${whereName(s.where, menuLabel)} shortcut: ${s.reason}.`).join("");
  return `Created ${fileOf(made[0].path)} ${joinAnd(places)}${replaced}. Double-click it to open ChartDesk in its own window; it starts the server when needed.${skipped}`;
}
/* macOS: "Added ChartDesk to Applications and the Desktop. …" (+ the old ChartDesk.command removed,
   a Desktop entry that could not be made) */
function macCreatedText(reply){
  const made = reply.created || [];
  if(!made.some(c => c.where === "applications")) return "Nothing was created.";
  const desk = made.some(c => c.where === "desktop");
  const replaced = made.some(c => c.where === "applications" && c.replaced) ? " (the old ChartDesk app was replaced)" : "";
  const retired = (reply.retired || []).length ? ` The old ${fileOf(reply.retired[0].path)} on the Desktop was removed.` : "";
  const skipped = (reply.skipped || []).filter(s => s.where === "desktop").map(s => ` No Desktop entry: ${s.reason}.`).join("");
  return `Added ChartDesk to Applications${desk ? " and the Desktop" : ""}${replaced}. Double-click it to open ChartDesk in its own window; it starts the server when needed. ${COPY.macos.firstOpen}${retired}${skipped}`;
}

export function removedText(reply, menuLabel){
  const gone = (reply && reply.removed) || [], kept = (reply && reply.kept) || [];
  const parts = [];
  if(isMac(reply)){
    const places = [...new Set(gone.map(r => r.where))].sort((a, b) => (a === "applications" ? -1 : b === "applications" ? 1 : 0));
    if(places.length) parts.push("Removed ChartDesk from " + joinAnd(places.map(w => w === "desktop" ? "the Desktop" : whereName(w))) + ".");
    else if(!kept.length) parts.push("ChartDesk was not in Applications or on the Desktop.");
    for(const k of kept) parts.push(`Left ${k.path} alone: ${k.reason}.`);
    return parts.join(" ");
  }
  if(gone.length) parts.push("Removed the ChartDesk shortcut from " + joinAnd(gone.map(r => "the " + whereName(r.where, menuLabel))) + ".");
  else if(!kept.length) parts.push("There was no ChartDesk shortcut to remove.");
  for(const k of kept) parts.push(`Left ${k.path} alone: ${k.reason}.`);
  return parts.join(" ");
}
/* GET gives each place {path, exists, ours}. Only `ours` (ChartDesk made it: the server's is_ours,
   the same test POST and DELETE use) counts as "a ChartDesk shortcut"; a file of the same name that
   ChartDesk did not make is described separately, because neither button can do anything with it.
   A server older than the page sends no `ours`: an existing file then counts as ChartDesk's. */
const PLACES = ["desktop", "startMenu"];
const isOurs = p => !!p && !!p.exists && p.ours !== false;
const isForeign = p => !!p && !!p.exists && p.ours === false;
const placeOf = (w, menuLabel) => (w === "desktop" ? "on the " : "in the ") + whereName(w, menuLabel);

/** What GET says is already there, or "": ChartDesk's own shortcut, then any foreign file in the way. */
export function existingText(status){
  if(!status || !status.supported) return "";
  if(isMac(status)) return macExistingText(status);
  const parts = [];
  const mine = PLACES.filter(w => isOurs(status[w]));
  if(mine.length) parts.push("A ChartDesk shortcut is already " + joinAnd(mine.map(w => placeOf(w, status.startMenuLabel))) + ".");
  for(const w of PLACES.filter(w => isForeign(status[w]))){
    const file = fileOf(status[w].path), where = placeOf(w, status.startMenuLabel);
    parts.push(w === "desktop"
      ? `A different ${file} that ChartDesk did not make is ${where} (it may be another program's shortcut). ChartDesk leaves it alone, so it cannot put its own shortcut there until that file is renamed.`
      : `A different ${file} that ChartDesk did not make is ${where}. ChartDesk leaves it alone` +
        (isForeign(status.desktop) ? "." : " and adds only the Desktop shortcut."));
  }
  return parts.join(" ");
}
/* macOS: ChartDesk.app in Applications (the place that must be made), its Desktop link, and an
   earlier version's ChartDesk.command on the Desktop */
function macExistingText(status){
  const parts = [];
  const app = status.applications, desk = status.desktop, legacy = status.legacy;
  if(isOurs(app)) parts.push(`ChartDesk is already in Applications${isOurs(desk) ? " and on the Desktop" : ""}.`);
  else if(isOurs(desk)) parts.push("A ChartDesk link is on the Desktop, but the app is no longer in Applications: add it again.");
  if(isForeign(app)) parts.push(`A different ${fileOf(app.path)} that ChartDesk did not make is in your Applications folder (it may be a web app that Safari or another browser added). ChartDesk leaves it alone, so it cannot add its own app until that one is renamed or moved.`);
  if(isForeign(desk) && !isForeign(app)) parts.push(`A different ${fileOf(desk.path)} that ChartDesk did not make is on the Desktop. ChartDesk leaves it alone and adds only the app in Applications.`);
  if(legacy && legacy.exists && legacy.ours) parts.push(`The ${fileOf(legacy.path)} an earlier ChartDesk put on the Desktop is replaced when you add the app.`);
  return parts.join(" ");
}

/** Where "Get the desktop app" is offered. mode: {inApp, via} (appWindowState); status: the
    server's GET /api/desktop-shortcut answer, or null while it is not in.
      entry:   Settings > About's row and the palette command (the way to Remove shortcut too)
      button:  the top-bar button
      install: the dialog's second choice, "Install from the browser"
    A browser tab has all three. A browser-installed app (standalone) has none: the browser manages
    it. The launcher's own window (every starter opens one) keeps the entry, and shows the button
    while the server says a shortcut can be made and none is there, so a first start can make one;
    it has no browser menu to install from. */
export function desktopOffer(mode, status){
  const m = mode || {};
  if(!m.inApp) return { entry: true, button: true, install: true };
  if(m.via !== "launcher") return { entry: false, button: false, install: false };
  return { entry: true, button: !!status && !!status.supported && !hasShortcut(status), install: false };
}

/** The create button says "again" (Create it again / Add it again): ChartDesk's own shortcut is
    there; on macOS, its app in Applications (an old .command or a lone link does not count). */
export function madeAlready(status){
  if(isMac(status)) return isOurs(status.applications);
  return hasShortcut(status);
}

/** A shortcut ChartDesk made is there (so Remove shortcut and "Create it again" apply). On macOS
    also the app in Applications, or an earlier version's ChartDesk.command. */
export function hasShortcut(status){
  if(!status) return false;
  if(isMac(status)) return isOurs(status.applications) || isOurs(status.desktop) || !!(status.legacy && status.legacy.exists && status.legacy.ours);
  return PLACES.some(w => isOurs(status[w]));
}

/** The sentence for an /api/desktop-shortcut answer that failed ({status, data}), or null when it did not. */
export function shortcutError(res){
  if(!res) return "The ChartDesk server is not answering.";
  if(res.status === 200) return null;
  const d = res.data || {};
  if(res.status === 409 && d.error === "not_ours") return d.detail || "A different file called ChartDesk is in the way.";
  if(res.status === 501) return d.detail || "ChartDesk cannot make shortcuts on this system. Use Install from the browser instead.";
  if(res.status === 404 || res.status === 405) return "This ChartDesk server is older than the page. Restart ChartDesk (close it and open it again), then try again.";
  if(res.status === 403) return "The server refused the request. Reload ChartDesk from http://127.0.0.1 and try again.";
  return (d.detail || d.error || `The server answered HTTP ${res.status}.`);
}

function joinAnd(list){
  if(list.length <= 1) return list.join("");
  return list.slice(0, -1).join(", ") + " and " + list[list.length - 1];
}
