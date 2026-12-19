/* ---------------- loading, empty and error states: the decisions (item 45) ----------------
   Pure: no DOM, no timers of its own (createLoadIndicator takes them). js/load-ui.js paints what
   these decide; js/loader.js asks them when a load starts, ends or fails.
   - While a load of new bars is out the chart on screen stays as it is (never dimmed, never torn
     down): a 2 px indeterminate bar runs under the top bar at once, and a spinner joins it only
     when the load has taken longer than SPINNER_DELAY_MS. A view painted from the memory cache
     (item 50) shows neither. Before the first bars ever, the chart pane holds a skeleton.
   - A failed load of another view (symbol, interval, range, EXT) while bars are on screen keeps
     those bars, puts the view back to theirs and says so in a toast with Retry
     ("Couldn't load XYZ: reason"). Only with nothing to show at all does the full-pane message
     appear. A failed refresh of the view on screen is item 7's banner alone (loader.js keeps it
     silent).
   - The full-pane message for "the local server is not answering" says what offline.html (item
     53's page, shown by sw.js for a navigation while the server is down) says, word for word
     (tests/states.test.js compares them). */
import { ivLabel, RANGES, DAILY_INTERVALS } from "./state.js";
import { isNoAnswer, RETRY_HINT } from "./staleness.js";

/** The spinner waits this long before it joins the bar (a load that answers sooner shows none). */
export const SPINNER_DELAY_MS = 400;
/** How long a failed-load toast stays (it has a Retry button; hovering or focusing it holds it). */
export const FAIL_TOAST_MS = 8000;
/** While the full pane says the server is not answering, /api/health is asked this often (as
    offline.html does), so the chart comes back within seconds of the server, not at the next step
    of item 7's backoff (up to 2 minutes). Only while the page is visible. */
export const HEALTH_PROBE_MS = 5000;

/** offline.html's words (item 53), shared by the in-app full-pane message. `how*` are HTML (fixed
    text, no data in them): the same markup offline.html has. */
export const SERVER_DOWN = Object.freeze({
  title: "ChartDesk's local server isn't running",
  intro: "ChartDesk gets its charts from a small server on this computer, and it is not answering.",
  howWindows: "Open ChartDesk from its <b>desktop shortcut</b>, or start it from the ChartDesk folder: double-click <code>Start ChartDesk (Windows).vbs</code>.",
  howPosix: "Open ChartDesk from its <b>desktop shortcut</b> (on a Mac, <b>ChartDesk</b> in Applications), or start it from the ChartDesk folder: on a Mac, in Terminal, type <code>sh </code> and drag <code>Start ChartDesk (Mac).command</code> into the window; on Linux, run <code>sh start.sh</code> there.",
  reconnect: "This window reconnects by itself as soon as the server is back.",
  checking: "Checking…",
  back: "The server is back. Loading the chart…",
});
/** offline.html's status line after a failed check (its own wording; `clock` = the local time). */
export const stillDownText = clock => `Still not running (checked ${clock}). Trying again every few seconds.`;
/** offline.html's rule for the launcher sentence: macOS, Linux and ChromeOS get howPosix (the Mac's
    starter by its Terminal steps, as the manual says; Linux runs launch.py). */
export const posixLauncher = ua => /Mac OS X|Macintosh/.test(ua) || /Linux|X11|CrOS/.test(ua) && !/Windows/.test(ua);

/* ---- what went wrong ---- */
/** A load's error as one of:
      "server"   nothing answered at all (the fetch TypeError: the local server is not running);
      "upstream" the server answered for Yahoo Finance, which did not answer (502 upstream_unreachable,
                 another 5xx, 408, 429) or answered too slowly (the browser's timeout);
      "nodata"   Yahoo Finance has nothing for it (404; a 200 with chart.error or no bars, which
                 loader.js marks `noData`);
      "invalid"  the server refused the request (400: not a symbol it can ask for);
      "other"    anything else (its message is shown as it is), including any error once the
                 request was `answered` (a fault after the answer is not the feed's: a TypeError
                 there must not read as "the server is not running"). */
export function loadFailKind(e, answered = false){
  if(e && e.noData) return "nodata";
  if(answered) return "other";
  if(isNoAnswer(e)) return "server";
  if(e && e.timeout) return "upstream";
  const s = e && typeof e.status === "number" ? e.status : null;
  if(s === 404) return "nodata";
  // Yahoo's own refusal with its words (a 422 "1m data not available for ..."): it has nothing for it
  if(s != null && s >= 400 && s < 500 && s !== 408 && s !== 429 && e.description) return "nodata";
  if(s === 400) return "invalid";
  if(s === 408 || s === 429 || (s != null && s >= 500 && s < 600)) return "upstream";
  return "other";
}
const lowerFirst = s => s ? s[0].toLowerCase() + s.slice(1) : s;
const upperFirst = s => s ? s[0].toUpperCase() + s.slice(1) : s;
/** Yahoo's own words for a chart error ("No data found, symbol may be delisted"), cleaned: one
    line, at most 120 characters, no final full stop, lower-case start (it follows a colon). */
export function yahooWords(text){
  const t = String(text ?? "").replace(/\s+/g, " ").trim().replace(/[.\s]+$/, "");
  return t ? lowerFirst(t.length > 120 ? t.slice(0, 119) + "…" : t) : "";
}
/** The reason in a failed load's toast, after "Couldn't load XYZ: ". `symbolChanged`: the load
    was of another symbol (else of another interval / range of the same one). Item 25: `fred`: it
    was a FRED series', which FRED answers (or does not), not Yahoo Finance. */
export function loadFailReason(kind, e, { symbolChanged = true, fred = false } = {}){
  const who = fred ? "FRED" : "Yahoo Finance";
  switch(kind){
    case "server": return "the local ChartDesk server is not answering";
    case "upstream":
      if(e?.timeout) return `${who} did not answer in time`;
      if(e?.status === 429) return `${who} is limiting requests; try again in a minute`;
      if(e?.code === "upstream_unreachable") return `the ChartDesk server cannot reach ${who} (is this computer online?)`;
      return `${who} answered with an error (HTTP ${e?.status ?? "?"})`;
    case "nodata": {
      if(fred && (e?.status === 404 || e?.description)) return e.status === 404 ? "FRED has no series with this id" : String(e.description);
      if(e?.noBars) return "Yahoo Finance has no bars for this interval and range";
      // a 404 is Yahoo's "No data found, symbol may be delisted": said plainly; any other refusal
      // (a 422, a 200 with chart.error) in Yahoo's own words
      const said = e?.status === 404 ? "" : yahooWords(e?.description);
      if(said) return said;
      return symbolChanged ? "Yahoo Finance has no data for this symbol" : "Yahoo Finance has no data for this interval and range";
    }
    case "invalid": return "it is not a symbol ChartDesk can look up";
    default: return String(e?.message || e || "unknown error");
  }
}

/* ---- what failed, and the view to go back to ---- */
/** The range's button label ("5D", "1Y"), or the range itself. */
export const rangeLabel = range => (RANGES.find(r => r[1] === range) || [range])[0];
/** What the toast names: the symbol when it changed, else what changed on the same symbol
    ("AAPL 1m", "AAPL 5D", "AAPL 5m · 5D", "AAPL with extended hours"). */
export function failLabel(attempted, shown){
  const sym = String(attempted?.symbol ?? "");
  if(!shown || shown.symbol !== sym) return sym;
  const iv = shown.interval !== attempted.interval, rg = shown.range !== attempted.range;
  if(iv && rg) return `${sym} ${ivLabel(attempted.interval)} · ${rangeLabel(attempted.range)}`;
  if(iv) return `${sym} ${ivLabel(attempted.interval)}`;
  if(rg) return `${sym} ${rangeLabel(attempted.range)}`;
  if(!!shown.prepost !== !!attempted.prepost) return `${sym} ${attempted.prepost ? "with" : "without"} extended hours`;
  return sym;
}
/** "Couldn't load XYZ: reason" */
export const failToastText = (label, reason) => `Couldn't load ${label}: ${reason}`;
const isIntradayIv = iv => !DAILY_INTERVALS.includes(iv);
/** After a failed load of `attempted` while `shown` stays on screen: the state's view goes back to
    the one on screen ({symbol, interval, range, prepost}). `prepost` is the EXT toggle now
    (state.prepost). An intraday view on screen takes its own flag back, whatever else changed with
    the toggle (fix round 1: EXT on, then another symbol before that load landed, the second load
    failing: the bars on screen are regular hours, so the toggle must say so, or the live ticks
    would ask for extended hours and merge them onto those bars). A D/W/M view on screen has no
    flag of its own (EXT applies to intraday only): the toggle stays, a choice for the next
    intraday view. */
export function revertPlan(attempted, shown, prepost){
  const back = { symbol: shown.symbol, interval: shown.interval, range: shown.range, prepost: !!prepost };
  if(isIntradayIv(shown.interval)) back.prepost = !!shown.prepost;
  return back;
}
/** The toast's Retry: the state's view becomes the failed one again (its EXT flag only when it is
    an intraday view: a D/W/M view keeps the saved toggle). */
export function retryState(attempted, prepost){
  return { symbol: attempted.symbol, interval: attempted.interval, range: attempted.range,
           prepost: isIntradayIv(attempted.interval) ? !!attempted.prepost : !!prepost };
}

/* ---- the full-pane message (nothing on screen at all) ---- */
/** The message for a load of `symbol` (or `label`) that failed with `kind`, when there are no bars
    to keep. -> {kind, title, lines: [text], how: HTML | null, note, status, actions: ["search"?,
    "retry"], primary: "retry" | "search"}. `checked`: the clock time of a retry that failed again
    (the status line says when the last try was). */
export function failPane(kind, { label = "", reason = "", e = null, posix = false, checked = null, fred = false } = {}){
  const who = fred ? "FRED" : "Yahoo Finance";             // item 25
  if(kind === "server")
    return { kind, title: SERVER_DOWN.title, lines: [SERVER_DOWN.intro], how: posix ? SERVER_DOWN.howPosix : SERVER_DOWN.howWindows,
             note: SERVER_DOWN.reconnect, status: checked ? stillDownText(checked) : "", actions: ["retry"], primary: "retry" };
  if(kind === "upstream"){
    const unreachable = e?.code === "upstream_unreachable";
    const line = unreachable ? `The ChartDesk server on this computer is running, but it cannot reach ${who}. Check this computer's internet connection.`
      : e?.status === 429 ? `${who} is limiting requests from this computer for a while.`
      : e?.timeout ? `The ChartDesk server on this computer is running, but ${who} did not answer in time.`
      : `The ChartDesk server on this computer is running, but ${who} answered with an error (HTTP ${e?.status ?? "?"}).`;
    return { kind, title: unreachable ? `ChartDesk can't reach ${who}` : `${who} isn't answering`, lines: [line], how: null,
             note: `The chart loads by itself as soon as ${who} answers.`,
             status: checked ? `${RETRY_HINT} Last try ${checked}.` : RETRY_HINT, actions: ["retry"], primary: "retry" };
  }
  const lines = [`${upperFirst(reason)}.`];
  if(kind === "nodata" || kind === "invalid") lines.push("Pick another symbol: click the symbol at the top left, or just start typing.");
  return { kind, title: `Couldn't load ${label}`, lines, how: null, note: "", status: "", actions: ["search", "retry"],
           primary: kind === "other" ? "retry" : "search" };
}

/* ---- what the chart area shows ---- */
/** From the load in flight (busy: a user's network load; slow: it has run past SPINNER_DELAY_MS),
    whether bars are on screen and whether a full-pane message is up:
      bar      the 2 px indeterminate bar under the top bar (any load in flight);
      blocker  a transparent layer over the chart while it shows the previous view's bars (no
               crosshair, pan or drawing on bars that are about to go; cursor "progress");
      spinner  the centred spinner (only once the load is slow; never under the pane);
      skeleton grey candles and axis lines, until the first bars (not under the pane);
      pane     the full-pane message: only when there are no bars at all. */
export function chartAreaState({ busy = false, slow = false, hasBars = false, pane = false } = {}){
  const paneOn = !!pane && !hasBars;
  return { bar: !!busy, blocker: !!busy && !paneOn, spinner: !!busy && !!slow && !paneOn,
           skeleton: !hasBars && !paneOn, pane: paneOn };
}
/** The load indicator's clock: start(token) when a load of new bars begins, stop(token) when it
    ends (stop() with no token: whatever is shown, e.g. a cached paint landed). A newer start takes
    over (an older load's stop is then ignored); the spinner is due SPINNER_DELAY_MS after a start,
    and once shown it stays through a newer start (no flicker while the user keeps switching on a
    slow feed). `paint({busy, slow})` runs on every change. */
export function createLoadIndicator({ paint = () => {}, delay = SPINNER_DELAY_MS,
                                      setTimer = (f, ms) => setTimeout(f, ms), clearTimer = id => clearTimeout(id) } = {}){
  let token = null, slow = false, timer = null;
  const emit = () => paint({ busy: token != null, slow });
  const clear = () => { if(timer != null){ clearTimer(timer); timer = null; } };
  return {
    start(t){
      token = t;
      if(!slow){
        clear();
        timer = setTimer(() => { timer = null; if(token === t){ slow = true; emit(); } }, delay);
      }
      emit();
    },
    stop(t){
      if(t !== undefined && t !== token) return false;
      clear();
      const was = token != null || slow;
      token = null; slow = false;
      if(was) emit();
      return was;
    },
    busy: () => token != null,
    slow: () => slow,
    token: () => token,
  };
}
