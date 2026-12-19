/* ---------------- final audit, part STOP: "Stop ChartDesk" (the owner's request, 2026-12-01) ----------------
   The words and the flow behind Settings > About's "Stop ChartDesk" and the palette command "Stop ChartDesk (shut
   down its local server)"; js/stop.js paints them. Pure: no DOM, no timers of its own. The outside world (the
   server, the save, the other windows, the painter) is passed in, so tests/stop.test.js drives the whole flow.
   - The question says once what stopping means (charts, live prices and the alerts checked in open windows stop
     until ChartDesk is started again; the data is saved) and how to start it again on THIS computer, from the
     server's own `platform` and `edition` (GET /api/health; this browser's guess only when the server did not
     say). Stop / Cancel.
   - Stop: the debounced save is sent first (sync.js flush, waited for at most FLUSH_WAIT_MS; a change still not
     saved then is said, and stays in this browser until the next start), then POST /api/shutdown. Its answer (or
     no answer at all: then it is not running anyway) turns the page AT ONCE into the "server isn't running"
     guidance (load-model.js SERVER_DOWN's title and reconnect line, with the start words), and the other ChartDesk
     windows of this browser are told (js/stop.js: a BroadcastChannel) and show the same at once; their own checks
     of /api/health then confirm it.
   - The owner-only background alert checker is a separate program the stop does not touch; the owner's question
     says so when that checker ran within a day, the guest edition never mentions it. */
import { SERVER_DOWN } from "./load-model.js";
import { detectOs } from "./desktop-logic.js";
import { isGuest } from "./welcome-model.js";

export const STOP_ROUTE = "/api/shutdown";
/** The BroadcastChannel the windows of this browser tell each other on (not sync.js's "chartdesk"). */
export const STOP_CHANNEL = "chartdesk-server";
export const STOP_LABEL = "Stop ChartDesk";
export const STOP_COMMAND = "Stop ChartDesk (shut down its local server)";
/** The save is waited for at most this long before the stop is asked for. */
export const FLUSH_WAIT_MS = 4000;
export const PLATFORMS = Object.freeze(["windows", "macos", "linux"]);

/** How to start ChartDesk again, per edition and platform: HTML (fixed text with <b> and <code>, never data). The
    owner's Windows words are the existing "server isn't running" guidance (load-model.js SERVER_DOWN,
    offline.html's), which the guest package's build rewrites to its own launchers; the guest's words are here, for
    a guest edition whose server said so. */
export const START_WORDS = Object.freeze({
  owner: Object.freeze({
    windows: SERVER_DOWN.howWindows,
    macos: "Open <b>ChartDesk</b> from your Applications folder or the Desktop, or start it from the ChartDesk folder: in Terminal, type <code>sh </code> and drag <code>Start ChartDesk (Mac).command</code> into the window.",
    linux: "Open ChartDesk from its <b>desktop shortcut</b>, or start it from the ChartDesk folder: run <code>python3 launch/launch.py</code> there.",
  }),
  guest: Object.freeze({
    windows: "Open ChartDesk from its <b>desktop shortcut</b>, or start it from the ChartDesk folder: double-click <code>Start ChartDesk (Windows).vbs</code>.",
    macos: "Open <b>ChartDesk</b> from your Applications folder if you added it there, or start it from the ChartDesk folder: in Terminal, type <code>sh </code> and drag <code>Start ChartDesk (Mac).command</code> into the window.",
    linux: "Open ChartDesk from its <b>desktop shortcut</b>, or start it from the ChartDesk folder: run <code>sh start.sh</code> there.",
  }),
});

/** The platform the words are for: the server's own (`info.platform`, from /api/health or the stop's answer) when
    it said one, else this browser's guess (`nav`: {ua, platform}); null when neither tells. */
export function stopPlatform(info, nav = {}){
  const p = info && info.platform;
  if(PLATFORMS.includes(p)) return p;
  const os = detectOs(nav || {});
  return os === "windows" ? "windows" : os === "mac" ? "macos" : os === "linux" || os === "chromeos" ? "linux" : null;
}
/** "guest" when the server said it is the guest edition, else "owner". */
export const stopEdition = info => isGuest(info) ? "guest" : "owner";
/** The start words for `platform` / `edition` (an unknown platform: Windows'). */
export function startWords(platform, edition = "owner"){
  const t = START_WORDS[edition === "guest" ? "guest" : "owner"];
  return t[PLATFORMS.includes(platform) ? platform : "windows"];
}
const lowerFirst = s => s ? s[0].toLowerCase() + s.slice(1) : s;
/** "To start it again, open ChartDesk from …" (HTML). */
export const startAgainHtml = (platform, edition) => "To start it again, " + lowerFirst(startWords(platform, edition));

/** The question. `dirty`: this window has a change the data folder does not have yet (it is saved first);
    `checker`: the owner's background alert checker ran within a day; `error`: the last try failed (its words);
    `status`: what is going on now; `busy`: the buttons are off (saving, stopping). */
export function stopQuestion({ platform = null, edition = "owner", dirty = false, checker = false, error = "", status = "", busy = false } = {}){
  const lines = [
    "This shuts down ChartDesk's local server on this computer. Until it is started again, charts, live prices and the alerts checked in open ChartDesk windows stop.",
    dirty ? "Your data is saved: the latest change first." : "Your data is saved.",
  ];
  if(checker && edition !== "guest") lines.push("The background alert checker is a separate program: it keeps running.");
  return { state: "ask", title: "Stop ChartDesk?", lines, how: startAgainHtml(platform, edition), note: "", error, status, busy,
           actions: [{ id: "stop", label: STOP_LABEL, primary: true, danger: true }, { id: "cancel", label: "Cancel" }] };
}

/** The page once it is stopped: the "server isn't running" guidance. `by`: "here" (this window stopped it),
    "elsewhere" (another ChartDesk window did), "gone" (the stop got no answer: it is not running);
    `unsaved`: this window still has changes the data folder does not have. */
export function stoppedPage({ platform = null, edition = "owner", by = "here", unsaved = false, status = "" } = {}){
  const who = by === "elsewhere" ? "It was stopped from another ChartDesk window."
            : by === "gone" ? "It is not answering."
            : "You stopped it with Stop ChartDesk.";
  const data = unsaved ? "Changes this window could not save yet are kept in this browser and saved when ChartDesk starts again."
                       : "Your data is saved.";
  return { state: "stopped", title: SERVER_DOWN.title, lines: [`${who} ${data}`], how: startAgainHtml(platform, edition),
           note: SERVER_DOWN.reconnect, error: "", status, busy: false, actions: [{ id: "retry", label: "Retry", primary: true }] };
}

/** Why a stop was refused, in a few words (`r`: {status, data}). */
export function stopRefusal(r){
  const d = r && r.data;
  const why = d && (d.detail || d.error);
  return `ChartDesk did not stop (HTTP ${r ? r.status : "?"}${why ? `: ${why}` : ""}).`;
}

/** The flow. deps (all optional but `paint`):
      known()   the server's last /api/health answer the app holds, or null
      health()  -> Promise of a fresh /api/health answer (or null)
      flush()   -> Promise: the debounced save, sent now (sync.js flush)
      dirty()   -> true while this window has changes the data folder does not have
      post()    -> Promise {status, data} of POST /api/shutdown; rejects when nothing answered
      send(msg) tell the other ChartDesk windows of this browser
      paint(view) show a view (stopQuestion / stoppedPage)
      checker() -> true when the owner's background alert checker ran within a day
      nav       {ua, platform}: this browser, for the guess when the server did not say
      wait(ms)  -> Promise that settles after ms (the cap on the save)
    -> {open, confirm, cancel, receive, state, view, info} */
export function createStopFlow(deps = {}){
  const d = { known: () => null, health: async () => null, flush: async () => {}, dirty: () => false,
              post: async () => { throw new Error("no server"); }, send: () => {}, paint: () => {}, checker: () => false,
              nav: {}, wait: ms => new Promise(r => setTimeout(r, ms)), ...deps };
  let state = "idle", info = null, view = null, busy = false;
  const merge = more => { if(more && typeof more === "object") info = { ...(info || {}), ...more }; };
  const where = () => stopPlatform(info, d.nav);
  const ask = (extra = {}) => stopQuestion({ platform: where(), edition: stopEdition(info), dirty: !!d.dirty(),
                                             checker: !!d.checker(), ...extra });
  const show = v => { view = v; d.paint(v); return v; };
  const stopped = (by, unsaved) => { state = "stopped"; busy = false;
    return show(stoppedPage({ platform: where(), edition: stopEdition(info), by, unsaved })); };
  return {
    state: () => state,
    view: () => view,
    info: () => info,
    /** The question (Settings > About, the palette). Painted at once with what the app knows, again with the
        server's own answer when it comes. */
    async open(){
      if(state === "stopped" || state === "ask") return view;
      state = "ask";
      merge(d.known());
      show(ask());
      let fresh = null;
      try{ fresh = await d.health(); }catch{ fresh = null; }
      if(state === "ask" && !busy && fresh){ merge(fresh); show(ask()); }
      return view;
    },
    /** Cancel (the button, Escape, a press outside it). Not while the stop is under way. */
    cancel(){
      if(state !== "ask" || busy) return false;
      state = "idle"; view = null;
      return true;
    },
    /** Stop: save, then ask the server to stop; the guidance at once after its answer. -> true once stopped. */
    async confirm(){
      if(state !== "ask" || busy) return false;
      busy = true;
      show(ask({ status: "Saving your changes…", busy: true }));
      try{ await Promise.race([Promise.resolve().then(() => d.flush()), d.wait(FLUSH_WAIT_MS)]); }catch{ /* said below */ }
      if(state !== "ask") return state === "stopped";            // another window stopped it meanwhile
      const unsaved = !!d.dirty();
      show(ask({ status: "Stopping ChartDesk…", busy: true }));
      let r = null;
      try{ r = await d.post(); }
      catch{
        if(state === "stopped") return true;
        stopped("gone", unsaved);                                  // nothing answered: it is not running
        return true;
      }
      if(state === "stopped") return true;
      const ok = r && (r.status === 200 || (r.status === 503 && r.data && r.data.error === "stopping"));
      if(!ok){ busy = false; show(ask({ error: stopRefusal(r) })); return false; }
      if(r.status === 200) merge({ platform: r.data && r.data.platform, edition: r.data && r.data.edition });
      stopped("here", unsaved);
      try{ d.send({ type: "stopped", platform: info && info.platform || null, edition: info && info.edition || null }); }catch{}
      return true;
    },
    /** Another ChartDesk window of this browser says it stopped the server: the same guidance, at once. */
    receive(msg){
      if(!msg || msg.type !== "stopped" || state === "stopped") return false;
      merge({ ...(PLATFORMS.includes(msg.platform) ? { platform: msg.platform } : {}),
              ...(msg.edition === "guest" || msg.edition === "owner" ? { edition: msg.edition } : {}) });
      stopped("elsewhere", !!d.dirty());
      return true;
    },
  };
}
