/* ---------------- price and indicator alerts (item 30), pure: no DOM, no fetch ----------------
   An alert is one stored rule (schema-2 `alerts`, item 10's document; one merge unit per alert id,
   userdata.js) plus the little state it needs to fire on a CROSSING only:
     user fields   id, symbol, kind, value, params {dir, ...}, note, enabled, repeat ("once" |
                   "daily" | "every"), cooldownMin, immediate (fire at once when already true),
                   createdAt, updatedAt (ms)
     state fields  zone (where the last evaluation found the condition: "above" | "below" for a
                   crossing, "in" | "out" otherwise; null = not evaluated yet), zoneAt (fix round
                   1: the time of the data that zone was measured on, ms: a quote's fetched time;
                   null = unknown), zoneDay / zoneBase (fix round 2; the kinds whose measure
                   restarts each session: the session that zone was measured in), armed,
                   lastFiredAt (ms), firedDay (the session day of the last firing, "daily"),
                   fireCount, stateAt
   The kinds, their inputs, parameters and limits are one JSON-described table (ALERT_RULES, plain
   data: item 31 ports the evaluator to Python from it, with the cases of tests/alert-cases.js).
   Evaluation is two steps, both pure:
     measure(alert, inputs) -> {ok, zone, input, ref, why}   what the condition is now
     stepAlert(alert, m, {now, day, at, session}) -> {fire, patch}   whether that is a firing, and the state
   Semantics (plan item 30): fire when the zone ENTERS a target zone from outside it (the previous
   evaluation on the other side), not when it is already there, unless `immediate` (then a first
   evaluation inside fires). After a firing "once" turns the alert off, "daily" re-arms at the next
   session (the symbol's exchange-local day changed), "every" re-arms once the condition has been
   false again and the cooldown has passed (in either order: fix round 2). A crossing in either
   direction ("either") re-arms after the cooldown alone.
   Fix round 1: data never older than the state it is compared with. stepAlert's ctx.at is the
   time of the data measured (a quote's fetched time); data not newer than the stored zone's
   (zoneAt; for an alert stored before it, stateAt) is skipped, so a tab holding an old quote (one
   that was hidden, now taking over the evaluation) never reads an old price against a zone
   another tab measured since as a crossing.
   Fix round 2: a kind whose measure restarts each session (the day's change, the day's volume, the
   52-week high / low before today) counts a zone measured in an earlier session as "out", so a gap
   open beyond the threshold is a crossing (sessionRestarted); which price is read is pickSource's
   choice (the quote, or the spark close / the chart's tick while quotes are unavailable); a copy
   of the daily closes fetched before its last day was over is never used on a later day
   (createHistoryQueue).
   Item 33: a kind that reads no price, `date` (a reminder: the Calendar tab's "one day before", or
   any day): true from the rule's `fromMin` (8:00 AM) of params.day by the computer's own clock
   (inputs today, minute), fired once when it becomes true, also when ChartDesk is opened later.
   Item 31: ALERT_RULES and CHECKER are exported as JSON (tools/export_alert_cases.mjs ->
   scripts/alert_rules.json) for the Python port of measure / stepAlert, which runs the same cases
   (tests/alert-cases.json, the JS evaluator's own answers to them); a Node test fails when either
   file is not what this file and tests/alert-cases.js give today. */
import { track } from "./indicators.js";
import { fmtPrice, pricePrec, fmtDayKey } from "./format.js";
import { isDay } from "./portfolio-model.js";            // item 33: a valid "YYYY-MM-DD"
import { usMarketHolidays, isUsMarketHoliday, holidayCalendar, IV_SECONDS, usEarlyCloses } from "./time.js";   // item 37 fix round 1: lineClock
import { cleanDrawnOn } from "./drawing-store.js";     // item 37 fix round 2: what a line was drawn on

/** The server's /api symbol rule (= userdata.js SYMBOL_RE; a test checks they agree). No ratios. */
export const ALERT_SYMBOL_RE = /^[A-Za-z0-9^.=&\-]{1,20}$/;
export const ALERT_LOG_MAX = 200;
export const NOTE_MAX = 200;
export const COOLDOWN_MAX = 1440;
export const ALERT_MAX = 200;                 // per document (a safety cap; the dialog says so)

/* ---------------- the rule table (plain JSON data) ----------------
   kinds.<id>:
     label        the dialog's words for it
     needs        the inputs it reads: "quote" (price, day change %, volume, 3-month average volume),
                  "daily" (the symbol's daily closes with today's live price as the last close),
                  "drawing" (one of the user's drawn lines on the symbol), "clock" (item 33: today
                  "YYYY-MM-DD" and the minute of the day by the computer's clock; nothing is fetched)
     input        the measured value: price | changePct | rsi | volume
     ref          what it is compared with: value (the alert's number) | ma | high52 | low52 |
                  avgVolume (times value) | line (a drawn line's price now)
     test         cross   zone "above" when input >= ref (dir below: "below" when input <= ref)
                  band    zone "in" when changePct >= value (up), <= -value (down), |.| >= value (either)
                  beyond  zone "in" when price > the prior 52-week high (dir high) / < its low (dir low)
                  ratio   zone "in" when volume >= value x avgVolume
                  near    zone "in" when |price - line| / line x 100 <= value
                  date    zone "in" from minute `fromMin` of the day params.day on
     session      true: what it measures starts again with each session, so a zone measured in an
                  earlier session counts as "out" (sessionRestarted; fix round 2)
     dirs         the directions it can take (params.dir), the first is the default
     value        {label, min, max, def, unit} of the alert's number (null: none)
     repeats      the repeats it can have (all of them when not given)
     immediate    true: always "fire immediately if already true" (a date reached while closed fires)
     params       {name: {min, max, def} | {choices, def} | {date: true} (a "YYYY-MM-DD" day) | {flag: true}
                  (true or false)} besides dir */
export const ALERT_RULES = Object.freeze({
  version: 1,
  repeats: ["once", "daily", "every"],
  cooldown: { min: 0, max: COOLDOWN_MAX, def: 15 },
  kinds: {
    price:  { label: "Price crosses a level", needs: ["quote"], input: "price", ref: "value", test: "cross",
              dirs: ["above", "below"], value: { label: "Level", min: 0, max: null, def: null, unit: "price" }, params: {} },
    change: { label: "Day change beyond ±x%", needs: ["quote"], input: "changePct", ref: "value", test: "band", session: true,
              dirs: ["either", "up", "down"], value: { label: "Change", min: 0.1, max: 100, def: 3, unit: "%" }, params: {} },
    ma:     { label: "Price crosses a moving average", needs: ["quote", "daily"], input: "price", ref: "ma", test: "cross",
              dirs: ["above", "below", "either"], value: null,
              params: { type: { choices: ["sma", "ema"], def: "sma" }, n: { min: 2, max: 200, def: 50 } } },
    rsi:    { label: "RSI crosses a level", needs: ["quote", "daily"], input: "rsi", ref: "value", test: "cross",
              dirs: ["above", "below"], value: { label: "RSI level", min: 1, max: 99, def: 70, unit: "" },
              params: { n: { min: 2, max: 50, def: 14 } } },
    hilo:   { label: "New 52-week high or low", needs: ["quote", "daily"], input: "price", ref: "high52|low52", test: "beyond", session: true,
              dirs: ["high", "low"], value: null, params: {} },
    volume: { label: "Volume above x× average", needs: ["quote"], input: "volume", ref: "avgVolume", test: "ratio", session: true,
              dirs: ["above"], value: { label: "Times the average", min: 1.1, max: 50, def: 2, unit: "×" }, params: {} },
    line:   { label: "Price within x% of a drawn line", needs: ["quote", "drawing"], input: "price", ref: "line", test: "near",
              dirs: ["near"], value: { label: "Within", min: 0.05, max: 20, def: 0.5, unit: "%" },
              params: { drawing: { id: true } } },
    // item 33: event / eventDay name what the reminder is for (the Calendar tab's); day is when it fires;
    // est (fix round 1): eventDay was an estimate when it was set
    date:   { label: "On a date (a reminder)", needs: ["clock"], input: "today", ref: "day", test: "date", fromMin: 480,
              dirs: ["on"], repeats: ["once"], immediate: true, value: null,
              params: { day: { date: true }, event: { choices: ["", "earnings", "ex", "pay"], def: "" }, eventDay: { date: true, optional: true },
                        est: { flag: true } } },
  },
});
export const KIND_IDS = Object.keys(ALERT_RULES.kinds);
export const REPEATS = [
  { id: "once", label: "Once", hint: "Then the alert turns itself off" },
  { id: "daily", label: "Once per session", hint: "At most once a trading day; it re-arms at the next session" },
  { id: "every", label: "Every time", hint: "Each crossing, once the condition was false again and the cooldown has passed" },
];
export const DIR_LABELS = { above: "Crosses above", below: "Crosses below", either: "Crosses either way", up: "Up", down: "Down",
                            high: "New 52-week high", low: "New 52-week low", near: "Near", on: "On the day" };
export const MA_LABELS = { sma: "SMA", ema: "EMA" };
/** The zones a firing enters, by kind and direction. */
export function targetZones(kind, dir){
  const r = ALERT_RULES.kinds[kind];
  if(!r) return [];
  if(r.test === "cross") return dir === "either" ? ["above", "below"] : [dir === "below" ? "below" : "above"];
  return ["in"];
}
/** A crossing either way: every change of side is a firing (re-armed by the cooldown alone). */
export const bidirectional = a => !!a && ALERT_RULES.kinds[a.kind]?.test === "cross" && a.params?.dir === "either";

/* ---------------- normalising and checking ---------------- */
const fin = v => typeof v === "number" && Number.isFinite(v);
const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);
const K = s => String(s ?? "").trim().toUpperCase();
const numOr = (v, d) => { const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v; return fin(n) ? n : d; };
/** Item 33: how often alerts of `kind` can repeat. */
export const repeatsOf = kind => ALERT_RULES.kinds[kind]?.repeats || ALERT_RULES.repeats;
/** A param's default value for `kind`. */
function paramDefault(kind, name){
  const p = ALERT_RULES.kinds[kind]?.params?.[name];
  return p ? (p.def ?? null) : null;
}
/** A stored alert with every field present (unknown fields kept; bad values: the defaults). */
export function normAlert(raw){
  const a = isObj(raw) ? { ...raw } : {};
  a.id = typeof a.id === "string" && a.id ? a.id : null;
  a.symbol = K(a.symbol);
  a.kind = KIND_IDS.includes(a.kind) ? a.kind : "price";
  const rule = ALERT_RULES.kinds[a.kind];
  const p = isObj(a.params) ? { ...a.params } : {};
  p.dir = rule.dirs.includes(p.dir) ? p.dir : rule.dirs[0];
  for(const [name, spec] of Object.entries(rule.params)){
    if(spec.choices) p[name] = spec.choices.includes(p[name]) ? p[name] : spec.def;
    else if(spec.min != null) p[name] = Math.round(numOr(p[name], spec.def));
    else if(spec.id) p[name] = typeof p[name] === "string" ? p[name] : null;
    else if(spec.date) p[name] = isDay(p[name]) ? p[name] : null;
    else if(spec.flag) p[name] = p[name] === true;
  }
  a.params = p;
  a.value = rule.value ? numOr(a.value, rule.value.def) : null;
  a.note = typeof a.note === "string" ? a.note.slice(0, NOTE_MAX) : "";
  a.enabled = a.enabled !== false;
  a.repeat = repeatsOf(a.kind).includes(a.repeat) ? a.repeat : "once";
  a.cooldownMin = Math.max(0, Math.min(COOLDOWN_MAX, Math.round(numOr(a.cooldownMin, ALERT_RULES.cooldown.def))));
  a.immediate = rule.immediate === true || a.immediate === true;
  a.createdAt = fin(a.createdAt) ? a.createdAt : 0;
  a.updatedAt = fin(a.updatedAt) ? a.updatedAt : a.createdAt;
  a.zone = ["above", "below", "in", "out"].includes(a.zone) ? a.zone : null;
  a.zoneAt = fin(a.zoneAt) ? a.zoneAt : null;
  a.zoneDay = typeof a.zoneDay === "string" ? a.zoneDay : null;
  a.zoneBase = fin(a.zoneBase) ? a.zoneBase : null;
  a.armed = a.armed !== false;
  a.lastFiredAt = fin(a.lastFiredAt) ? a.lastFiredAt : null;
  a.firedDay = typeof a.firedDay === "string" ? a.firedDay : null;
  a.fireCount = fin(a.fireCount) && a.fireCount > 0 ? Math.floor(a.fireCount) : 0;
  a.stateAt = fin(a.stateAt) ? a.stateAt : a.updatedAt;
  return a;
}
/** Item 10's document: the `alerts` list cleaned for the merge (pure, idempotent): objects only,
    each with a unique string id (one is given when missing: "a<n>"), in a canonical order
    (createdAt, then id), so two copies with the same alerts are equal. Other fields as they are. */
export function cleanAlertList(arr){
  const out = [], ids = new Set();
  for(const x of Array.isArray(arr) ? arr : []){
    if(!isObj(x)) continue;
    let id = typeof x.id === "string" && x.id && !ids.has(x.id) ? x.id : null;
    for(let n = 1; !id; n++) if(!ids.has("a" + n)) id = "a" + n;
    ids.add(id);
    out.push({ ...x, id });
  }
  return out.sort(alertOrder);
}
export function alertOrder(a, b){
  const x = fin(a.createdAt) ? a.createdAt : 0, y = fin(b.createdAt) ? b.createdAt : 0;
  return x - y || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
/** Fix round 3: a history entry's identity (item 10's merge keeps one unit per entry) and the log's
    canonical order: by time, then alert, so two copies with the same entries are equal. */
export const logKey = e => `${e?.alertId ?? ""}:${e?.at}`;
export function logOrder(a, b){
  const x = logKey(a), y = logKey(b);
  return a.at - b.at || (x < y ? -1 : x > y ? 1 : 0);
}
/** The history log cleaned: entries with a time, newest last (logOrder), at most ALERT_LOG_MAX. */
export function cleanAlertLog(arr){
  const out = (Array.isArray(arr) ? arr : []).filter(e => isObj(e) && fin(e.at)).sort(logOrder);
  return out.length > ALERT_LOG_MAX ? out.slice(out.length - ALERT_LOG_MAX) : out;
}
/** `log` with `entries` added (in logOrder), the oldest dropped beyond `max`. New array. */
export function appendLog(log, entries, max = ALERT_LOG_MAX){
  const out = [...(Array.isArray(log) ? log : []), ...entries].sort(logOrder);
  return out.length > max ? out.slice(out.length - max) : out;
}

/* ---------------- two copies of one alert (fix round 3) ----------------
   An alert is its rule (what the user set) and its state (what evaluating it, or the user's on / off
   switch, wrote). Two tabs or browsers may both have moved the state of one alert: no conflict, the
   two states are joined; a rule is the copy's that the user edited last. */
export const STATE_FIELDS = ["zone", "zoneAt", "zoneDay", "zoneBase", "armed", "enabled", "lastFiredAt", "firedDay", "fireCount", "stateAt"];
/** {rule, state}: the fields of `a` in two objects. */
export function alertParts(a){
  const rule = {}, state = {};
  for(const [k, v] of Object.entries(a || {})) (STATE_FIELDS.includes(k) ? state : rule)[k] = v;
  return { rule, state };
}
const num0 = v => fin(v) ? v : 0;
/** The firings both copies know of, on `out` (the copy kept): the latest time, the larger count. */
function withFirings(out, other){
  if(num0(other.lastFiredAt) > num0(out.lastFiredAt)) out.lastFiredAt = other.lastFiredAt;
  if(num0(other.fireCount) > num0(out.fireCount)) out.fireCount = other.fireCount;
  return out;
}
/** Two copies with the same rule: the later state (stateAt), and a firing only the other copy knows
    of, so it is not fired a second time. `wasOn`: the switch in the version both started from, when
    known (the copy that differs from it is the one that changed it); else the later firing's, or
    the later state's. A copy of `a` / `b` (neither is changed). */
export function joinState(a, b, wasOn = null){
  const newer = num0(a.stateAt) >= num0(b.stateAt) ? a : b, older = newer === a ? b : a;
  const fired = num0(older.lastFiredAt) > num0(newer.lastFiredAt);
  const out = { ...newer };
  if(fired){ out.armed = older.armed; out.firedDay = older.firedDay ?? null; }
  if((a.enabled !== false) !== (b.enabled !== false)) out.enabled = wasOn != null ? !wasOn : (fired ? older : newer).enabled !== false;
  return withFirings(out, older);
}
/** Two copies with different rules, `kept`'s the one to keep: its state belongs to it. */
export const joinRule = (kept, other) => withFirings({ ...kept }, other);
/** A new alert id ("al" + time + 4 random base-36 digits), not one of `taken`. */
export function newAlertId(taken = [], now = Date.now(), rnd = Math.random){
  const have = new Set(taken);
  for(;;){
    const id = "al" + now.toString(36) + Math.floor(rnd() * 36 ** 4).toString(36).padStart(4, "0");
    if(!have.has(id)) return id;
    now++;
  }
}

/** The errors of alert `a` (normalised or as typed) as {field: message}; empty when it can be saved.
    ctx.drawings: the symbol's drawings ([{id, type}]), for a drawn-line alert; ctx.today / ctx.minute
    (item 33): the computer's day and minute, so a reminder's day is still to come (not checked
    without them). */
export function alertErrors(a, { drawings = [], today = null, minute = 0 } = {}){
  const e = {};
  const sym = K(a?.symbol);
  if(!sym) e.symbol = "Type a symbol, e.g. AAPL or BTC-USD.";
  else if(/^FRED:/.test(sym)) e.symbol = "Alerts need a live quote: not for a FRED series.";      // item 25
  else if(sym.includes("/")) e.symbol = "Alerts work on one symbol, not a ratio.";
  else if(!ALERT_SYMBOL_RE.test(sym)) e.symbol = "Letters, digits and ^ . = & - only, up to 20 characters.";
  const rule = ALERT_RULES.kinds[a?.kind];
  if(!rule){ e.kind = "Choose a condition."; return e; }
  const p = a.params || {};
  if(!rule.dirs.includes(p.dir)) e.dir = "Choose a direction.";
  if(rule.value){
    const v = typeof a.value === "string" && a.value.trim() !== "" ? Number(a.value) : a.value;
    const lim = rule.value;
    if(!fin(v)) e.value = `Type a number for “${lim.label}”.`;
    else if(lim.unit === "price" && !(v > 0)) e.value = "The level must be above 0.";
    else if(lim.min != null && v < lim.min) e.value = `At least ${lim.min}${lim.unit === "%" ? "%" : lim.unit === "×" ? "×" : ""}.`;
    else if(lim.max != null && v > lim.max) e.value = `At most ${lim.max}${lim.unit === "%" ? "%" : lim.unit === "×" ? "×" : ""}.`;
  }
  for(const [name, spec] of Object.entries(rule.params)){
    const v = p[name];
    if(spec.choices && !spec.choices.includes(v)) e[name] = "Choose one.";
    else if(spec.min != null){
      const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
      if(!fin(n) || Math.round(n) !== n) e[name] = "A whole number.";
      else if(n < spec.min || n > spec.max) e[name] = `From ${spec.min} to ${spec.max}.`;
    } else if(spec.id){
      if(!v) e[name] = "Draw a line on the chart first (the price line or the trend line tool).";
      else if(!drawings.some(d => d && d.id === v && ALERT_LINE_TYPES.includes(d.type))) e[name] = "That line is no longer on the chart.";
    } else if(spec.date && !spec.optional){
      if(!isDay(v)) e[name] = "Choose a day.";
      else if(today && dayReached(a.kind, v, { today, minute })) e[name] = v < today ? "That day has passed." : `It is past ${clockWords(rule.fromMin)} on that day: choose a later one.`;
    }
  }
  const cd = typeof a.cooldownMin === "string" && a.cooldownMin.trim() !== "" ? Number(a.cooldownMin) : a.cooldownMin;
  if(a.repeat === "every" && (!fin(cd) || cd < 0 || cd > COOLDOWN_MAX || Math.round(cd) !== cd)) e.cooldownMin = `Whole minutes from 0 to ${COOLDOWN_MAX}.`;
  if(!repeatsOf(a.kind).includes(a.repeat)) e.repeat = "Choose how often.";
  if(typeof a.note === "string" && a.note.length > NOTE_MAX) e.note = `At most ${NOTE_MAX} characters.`;
  return e;
}

/* ---------------- the inputs ---------------- */
/** "YYYY-MM-DD" of epoch seconds `ts` shifted by `offsetSec` (the exchange's offset at ts). */
export function dayKeyOf(ts, offsetSec = 0){
  if(!fin(ts)) return null;
  const d = new Date((ts + (fin(offsetSec) ? offsetSec : 0)) * 1000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}
/** Daily bars (time "YYYY-MM-DD", oldest first) with today's live figures as the last bar: the bar
    of `live.day` gets the live price as its close (high / low widened, the live volume), or a new
    bar is appended for a later day. A copy; `bars` is not changed. Without a live price: the bars. */
export function liveBars(bars, live){
  const src = Array.isArray(bars) ? bars : [];
  if(!live || !fin(live.price)) return src.slice();
  const out = src.slice(), last = out[out.length - 1];
  const px = live.price;
  if(last && (!live.day || live.day === last.time || live.day < last.time)){
    out[out.length - 1] = { ...last, close: px, high: Math.max(last.high ?? px, px, fin(live.high) ? live.high : -Infinity),
                            low: Math.min(last.low ?? px, px, fin(live.low) ? live.low : Infinity),
                            volume: fin(live.volume) ? live.volume : last.volume };
  } else {
    out.push({ time: live.day, open: fin(live.open) ? live.open : px, high: Math.max(px, fin(live.high) ? live.high : px),
               low: Math.min(px, fin(live.low) ? live.low : px), close: px, volume: fin(live.volume) ? live.volume : 0 });
  }
  return out;
}
/** The value of moving average `type` ("sma" | "ema") of `n` closes at the last bar, or null. */
export function lastMa(bars, type, n){
  if(!Array.isArray(bars) || bars.length < n) return null;
  const tr = track(type === "ema" ? "ema" : "sma", bars, { n });
  const v = tr.vals[bars.length - 1];
  return fin(v) ? v : null;
}
/** Wilder RSI(n) of the closes at the last bar (indicators.js, the chart's own), or null. */
export function lastRsi(bars, n){
  if(!Array.isArray(bars) || bars.length < n + 1) return null;
  const v = track("rsi", bars, { n }).vals[bars.length - 1];
  return fin(v) ? v : null;
}
/** A price within this share of the old 52-week high / low only equals it (32-bit float bars). */
export const HILO_EPS = 1e-6;
const dayNum = s => Date.parse(s + "T00:00:00Z") / 864e5;
/** The highest high and lowest low of the bars in the 52 weeks before the last bar (the last bar
    itself left out: "new" means beyond them): {high, low, bars} or null with fewer than 20 bars. */
export function prior52(bars){
  if(!Array.isArray(bars) || bars.length < 21) return null;
  const last = bars[bars.length - 1], end = typeof last.time === "string" ? dayNum(last.time) : null;
  let hi = -Infinity, lo = Infinity, n = 0;
  for(let i = bars.length - 2; i >= 0; i--){
    const b = bars[i];
    if(end != null && typeof b.time === "string" && end - dayNum(b.time) > 364) break;
    if(fin(b.high)) hi = Math.max(hi, b.high);
    if(fin(b.low)) lo = Math.min(lo, b.low);
    n++;
  }
  return n >= 20 && fin(hi) && fin(lo) ? { high: hi, low: lo, bars: n } : null;
}
/** Item 33: the computer's own day "YYYY-MM-DD" and minute of the day at `now` (ms). */
export function clockAt(now = Date.now()){
  const d = new Date(now), p = n => String(n).padStart(2, "0");
  return { today: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, minute: d.getHours() * 60 + d.getMinutes() };
}
/** Minute 480 -> "8:00 AM". */
export const clockWords = min => `${Math.floor(min / 60) % 12 || 12}:${String(min % 60).padStart(2, "0")} ${min < 720 ? "AM" : "PM"}`;
/** True once `kind`'s reminder for `day` is due at clock {today, minute}. */
export const dayReached = (kind, day, { today, minute }) => today > day || (today === day && minute >= (ALERT_RULES.kinds[kind]?.fromMin ?? 0));
/** Item 37 part 2: the drawings an alert can follow ("near a drawn line"; = drawing-model.js LINE_KINDS, a test checks). */
export const ALERT_LINE_TYPES = Object.freeze(["trend", "ray", "extended", "hline", "hray"]);

/* Item 37 fix round 1: a sloped line's price follows TRADING time, as the chart draws it. The chart draws a trend line,
   a ray or an extended line straight through two points placed on BARS (drawing-model.js anchorIndex: off the loaded
   bars by trading days, or by session bars intraday), so the line the user sees climbs by bars, never over a night, a
   weekend or a holiday; in calendar seconds an AAPL 5m ray of +1 an hour read 224.00 the next morning where the chart
   showed 206.50. lineCalendar says which days and hours trade, lineClock places a time on that clock.
   Fix round 2: the clock counts BARS of the interval the line was drawn on, as that chart counts them (the line stores
   what it was drawn on: drawing-store.js drawnOn):
   - D: trading days, "now" today's bar (the last trading day's on a weekend or a holiday); W: weeks (Monday's), M:
     months, "now" the bar of this week / month (fix round 1 counted trading days on W and M too);
   - intraday: the bars a trading day holds (`slots`, from its first bar, `open`) times the trading days between, plus
     the place in the day (before the first bar: its start; after the last one: the day's end). A US stock, ETF or
     index takes the day its chart showed (its own hours: ^TNX's 07:20-14:00 Chicago; the extended hours with EXT on);
     a 1h chart's day is 7 bars (the 15:30 bar is one), not 6.5 hours; an early close (the day after Thanksgiving,
     July 3 and Christmas Eve from Monday to Thursday: time.js usEarlyCloses) ends the stocks' day 3 hours early (42 5m
     bars, 4 1h bars; ^TNX's own hours keep the bond market's day). A future's day is its trade date: 23 hours from
     18:00 New York the evening before (17:00-18:00 has no bars; Sunday evening is Monday's), with the US exchange
     holidays out (Yahoo has no futures bars of them: CL=F on Labor Day and Thanksgiving); FX every weekday all day;
     crypto every day all day (calendar time);
   - an anchor is never moved into a session (fix round 1 clamped a pre-market anchor to the open: two of them made one
     point): a line drawn before this fix (no drawnOn: D when both anchors are at local midnight, else session seconds)
     takes the extended hours when an anchor lies outside the regular ones, and a day wide enough for both anchors.
   The price: straight in price between the two anchors (in log price when drawn on a log scale), each anchor times the
   dividend factor it was drawn with (total-return bars). A calendar of null keeps calendar seconds. */
const DAY_S = 86400, WEEK_S = 7 * DAY_S, MONDAY_S = 4 * DAY_S;      // 1970-01-05 was a Monday
const CRYPTO_FORM = /^[A-Z0-9]{2,12}-(USD|USDT|USDC|EUR|GBP|JPY|CAD|AUD|BTC|ETH)$/;
/** The US zones' default sessions (seconds after local midnight): regular open / close, extended pre / post. */
const byZone = o => Object.freeze(Object.assign(Object.create(null), o));      // (a zone named like a prototype member is none)
const ZONE_SESSIONS = byZone({ "America/New_York": { open: 34200, close: 57600, pre: 14400, post: 72000 },
                               "America/Chicago": { open: 30600, close: 54000, pre: 10800, post: 68400 } });
/** Final audit A3: the zone's local time of 00:00 UTC in winter and in summer (US daylight saving time), where Yahoo's
    extended-hours bars of 5 minutes and longer end (SPY 60m: 04:00-19:00 EDT, 17 bars; 04:00-18:00 EST, 16 bars). */
const UTC_END = byZone({ "America/New_York": [68400, 72000], "America/Chicago": [64800, 68400] });
/** When an American future's session of the next trade date opens (local seconds; = time.js FUTURES_OPEN_NY), and its
    length (to the 17:00 New York break). */
const FUTURES_OPEN = byZone({ "America/New_York": 64800, "America/Chicago": 61200 });
const FUTURES_LEN = 82800;
/** Final audit A3: an American future's half day as Yahoo's bars show it (CL=F, GC=F, ES=F and NQ=F alike, on Fri
    2026-11-27, Fri 2025-11-28, Wed 2025-12-24 and Thu 2025-07-03: the US exchanges' early closes, time.js usEarlyCloses):
    its bars run from 09:30 to the one stamped 13:00 New York (local seconds `from`, `last`), whatever CME's own close of
    the product (ES / NQ traded to 13:15, CL / GC to 14:45). */
const FUTURES_HALF = byZone({ "America/New_York": { from: 34200, last: 46800 }, "America/Chicago": { from: 30600, last: 43200 } });
/** The trading calendar a drawn line of `symbol` follows: {kind ("stock" | "future" | "fx" | "crypto"), weekends (every
    day trades), holidays ("us" | null), open (when a trade date's session opens, seconds after its local midnight;
    negative: the evening before), len (its length, s), ext ({open, len}: a US stock's extended hours, or null), early
    (the US exchanges' early closes end its days 3 hours early: a US stock on the zone's session), roll (a Saturday or
    Sunday belongs to Monday: W / M bars, time.js rollsWeekend)}. `type`: Yahoo's quoteType /
    instrumentType (null: unknown, the symbol's form then); `tz`: its exchange zone; `hours`: its regular session's
    {open, close} when known (the chart meta's currentTradingPeriod, a spark's start / end), taken over the zone's
    default unless they look like an early close (the zone's open, an earlier close: a half day is not every day).
    Final audit A3: an American future's calendar has `half` (FUTURES_HALF: its half days' bars, from 09:30 to the one
    stamped 13:00 New York) and its trade dates lose their evening session after a holiday (Yahoo has no
    bars then); a US stock's has `utcEnd` (UTC_END: where its extended-hours day ends in winter and in summer). */
export function lineCalendar({ symbol = "", type = null, tz = null, hours = null } = {}){
  const s = String(symbol || "").toUpperCase();
  if(type === "CRYPTOCURRENCY" || (!type && CRYPTO_FORM.test(s))) return { kind: "crypto", weekends: true, holidays: null, open: 0, len: DAY_S, ext: null, early: false, roll: false };
  const fut = type === "FUTURE" || (!type && /=F$/.test(s));
  if(fut || type === "CURRENCY" || (!type && /=X$/.test(s))){
    const at = fut ? FUTURES_OPEN[tz || "America/New_York"] : undefined;
    return at != null ? { kind: "future", weekends: false, holidays: "us", open: at - DAY_S, len: FUTURES_LEN, ext: null, early: false, roll: true,
                          half: { ...FUTURES_HALF[tz || "America/New_York"] } }
                      : { kind: fut ? "future" : "fx", weekends: false, holidays: null, open: 0, len: DAY_S, ext: null, early: false, roll: true };
  }
  const holidays = holidayCalendar({ instrumentType: type, exchangeTimezoneName: tz }), zone = ZONE_SESSIONS[tz] || null;
  const okHours = h => !!h && fin(h.open) && fin(h.close) && h.open >= 0 && h.close <= DAY_S && h.close > h.open;
  const reg = okHours(hours) && !(zone && hours.open === zone.open && hours.close < zone.close) ? hours : zone;
  const cal = { kind: "stock", weekends: false, holidays, open: reg ? reg.open : 0, len: reg ? reg.close - reg.open : DAY_S,
                ext: zone ? { open: zone.pre, len: zone.post - zone.pre } : null,
                early: holidays === "us" && !!zone && reg.open === zone.open && reg.close === zone.close, roll: false };
  if(zone) cal.utcEnd = [...UTC_END[tz]];
  return cal;
}
const weekdayOf = day => new Date(day * 1000).getUTCDay();
const isWeekday = day => { const w = weekdayOf(day); return w !== 0 && w !== 6; };
const tradesOn = (day, cal) => cal.weekends || (isWeekday(day) && !(cal.holidays === "us" && isUsMarketHoliday(day)));
const monthOf = day => { const d = new Date(day * 1000); return d.getUTCFullYear() * 12 + d.getUTCMonth(); };
/** The trading days of calendar `cal` in [o, d) (local midnights, o <= d). */
function tradingDays(o, d, cal){
  const whole = Math.round((d - o) / DAY_S);
  if(cal.weekends) return whole;
  let n = Math.floor(whole / 7) * 5;
  for(let k = Math.floor(whole / 7) * 7; k < whole; k++) if(isWeekday(o + k * DAY_S)) n++;
  if(cal.holidays === "us"){
    for(let y = new Date(o * 1000).getUTCFullYear(), y1 = new Date(d * 1000).getUTCFullYear(); y <= y1; y++)
      for(const h of usMarketHolidays(y)) if(h >= o && h < d) n--;
  }
  return n;
}
const EARLY_CUT = 10800;                                   // an early close: 3 hours less
const yearOf = day => new Date(day * 1000).getUTCFullYear();
/** The days of the yearly sets `setOf(y)` (local midnights) in [o, d). */
function daysIn(setOf, o, d){
  const out = [];
  for(let y = yearOf(o), y1 = yearOf(d); y <= y1; y++) for(const e of setOf(y)) if(e >= o && e < d) out.push(e);
  return out;
}
const isEarly = day => usEarlyCloses(yearOf(day)).has(day);
/** Final audit A3: the trade dates of US summer time in year `y`: [the second Sunday of March, the first Sunday of
    November) as local midnights (the rule since 2007). */
const summerYears = new Map();
function usSummer(y){
  let r = summerYears.get(y);
  if(r) return r;
  const sunday = (m, n) => { const first = new Date(Date.UTC(y, m, 1)).getUTCDay(); return Date.UTC(y, m, 1 + ((7 - first) % 7) + (n - 1) * 7) / 1000; };
  r = [sunday(2, 2), sunday(10, 1)];
  summerYears.set(y, r);
  return r;
}
const isSummer = day => { const [a, b] = usSummer(yearOf(day)); return day >= a && day < b; };
/** Final audit A3 fix round 1: is local midnight `day` a trade date of US summer time? (drawing-model.js dayShape
    measures a chart's extended-hours day on one season's days.) */
export const isUsSummer = isSummer;
/** Final audit A3: the trading days of calendar `cal` in [o, d) that are in US summer time. */
function summerDays(o, d, cal){
  let n = 0;
  for(let y = yearOf(o), y1 = yearOf(d); y <= y1; y++){
    const [a, b] = usSummer(y), lo = Math.max(o, a), hi = Math.min(d, b);
    if(lo < hi) n += tradingDays(lo, hi, cal);
  }
  return n;
}
/** Final audit A3: a future's half days: the US exchanges' early closes (Yahoo's futures bars run 09:30-13:00 on them). */
const isHalf = (day, cal) => !!cal.half && isEarly(day);
/** Final audit A3: a future's trade date `day` without its evening session (the day before it was a holiday: Yahoo has
    no bars from the evening before, CL=F's Fri 2025-12-26 opens at 00:00, the Tuesday after Labor Day too; the day after
    a half day is always a holiday or a Saturday, so it needs no rule of its own). */
const eveGone = (day, cal) => !!cal.half && isUsMarketHoliday(day - DAY_S);
/** The trade date (local midnight) exchange-local time `t` is a time of: its day; a future's evening session (from
    cal.open, the evening before) the next day's. */
const tradeDate = (t, cal) => Math.floor((t - Math.min(0, cal.open)) / DAY_S) * DAY_S;
/** How line `d` counts bars on calendar `cal`: {unit: "d" | "w" | "m"} or {unit: "i", step (s), open, slots, cap (the
    bars an early close's day holds; = slots: no early close)}. Final audit A1: a chart's day holds `slots` bars (what
    its full days held: Yahoo's extended hours have 177-180 5m bars from 04:00 to 18:55, not 192 to 20:00), placed by
    the clock from `open` (a bar Yahoo leaves out is one place less at the end of the day), and spans `len` seconds
    (drawnOn.len; slots x step when absent); an early close's day ends 3 hours early (at 17:00 when it shows the
    extended hours: Yahoo's bars then end at 16:55, two hours before their usual end), its bars that much fewer. */
export function lineUnit(d, cal){
  const on = cleanDrawnOn(d?.drawnOn), iv = on ? on.iv : null;
  if(iv === "1wk") return { unit: "w" };
  if(iv === "1mo") return { unit: "m" };
  if(iv === "1d" || (!iv && d.t1 % DAY_S === 0 && d.t2 % DAY_S === 0)) return { unit: "d" };
  const step = iv ? IV_SECONDS[iv] : 1;
  if(cal.kind === "stock" && on && on.slots) return dayUnit(step, on.open, on.slots, on.len || on.slots * step, cal, on.grid, true);   // the chart's day
  let open = cal.open, len = cal.len;
  if(cal.kind === "stock"){
    const tods = [d.t1, d.t2].map(t => t - Math.floor(t / DAY_S) * DAY_S);
    if(cal.ext && tods.some(x => x < open || x >= open + len)){ open = cal.ext.open; len = cal.ext.len; }
    for(const x of tods){ if(x < open){ len += open - x; open = x; } if(x >= open + len) len = x - open + step; }
  }
  const slots = Math.ceil(len / step);
  return dayUnit(step, open, slots, slots * step, cal);
}
/** lineUnit's intraday unit: a day of `slots` bars spanning `len` seconds from `open` on calendar `cal`, its bars where
    `grid` (drawnOn.grid) puts them (null: one a step from `open`). `measured`: the day is a chart's (drawnOn.slots).
    Final audit A3: `dst` ({summer, winter}: the bars a day of that season holds more) when a chart's extended-hours day
    of 5 minutes or longer ends at 00:00 UTC (calendar utcEnd), as Yahoo's do: one hour longer in summer than in
    winter, whichever season the line was drawn in; `fut` ({eve: the evening session's bars, core: the half day's runs})
    for an American future (calendar `half`), whose half days and evenings lost are days of their own (futGrid). */
function dayUnit(step, open, slots, len, cal, grid = null, measured = false){
  const u = { unit: "i", step, open, slots, cap: slots, grid: Array.isArray(grid) && grid.length > 1 ? grid : null };
  if(cal.early){
    // the day ends 3 hours early: its own end, or the extended hours' (20:00, so 17:00) when it shows them (it opens
    // before the regular session and ends after it); the bars after that end are the ones it does not hold
    const ext = !!cal.ext && open < cal.open && open + len > cal.open + cal.len;
    const end = (ext ? cal.ext.open + cal.ext.len : open + len) - EARLY_CUT;
    const total = u.grid ? u.grid.reduce((n, r) => n + r[1], 0) : len / step;
    if(end > open && end < open + len) u.cap = Math.max(0, slots - Math.ceil(total - placeOf(u, end) - 1e-9));
  }
  if(measured && Array.isArray(cal.utcEnd) && step >= 300 && 3600 % step === 0 && open + len > cal.open + cal.len){
    const end = open + len, k = 3600 / step;
    if(end === cal.utcEnd[0]) u.dst = { summer: k, winter: 0 };
    else if(end === cal.utcEnd[1]) u.dst = { summer: 0, winter: -k };
  }
  if(cal.half && open < 0 && Number.isInteger(-open / step)){
    const { from, last } = cal.half, run = Math.ceil((last - from) / step), stub = (last - from) % step !== 0;
    // 5m: 09:30-13:00 is 43 bars; 1h: 09:30, 10:30, 11:30, 12:30 and the one stamped 13:00
    u.fut = { eve: -open / step, core: stub ? [[from, run], [last, 1]] : [[from, run + 1]] };
  }
  return u;
}
/** Final audit A3: the bars a day of the season of `day` holds more than `u.slots` (0 without `u.dst`). */
const seasonExtra = (u, day) => !u.dst ? 0 : isSummer(day) ? u.dst.summer : u.dst.winter;
/** Final audit A3: where a future's trade date `day` has its bars when it is not a plain one, as runs [start, bars]
    (seconds after its midnight; the evening session before it from `u.open`, negative), else null: a half day's run
    from 09:30 to 13:00 (with the evening session before it, unless the day before was a holiday), or a
    trade date that lost its evening session (its bars from midnight). */
function futGrid(u, cal, day){
  if(!u.fut) return null;
  const gone = eveGone(day, cal), half = isHalf(day, cal);
  if(!gone && !half) return null;
  if(!half) return [[0, u.slots - u.fut.eve]];
  return gone ? u.fut.core : [[u.open, u.fut.eve], ...u.fut.core];
}
/** Final audit A3: unit `u` as trade date `day` of calendar `cal` holds its bars (a future's day of its own: futGrid). */
const onDay = (u, cal, day) => { const g = futGrid(u, cal, day); return g ? { ...u, grid: g } : u; };
/** The bars of intraday unit `u` the trade date `day` of calendar `cal` holds (0: no trading; an early close's cap;
    final audit A3: a future's half day or lost evening, and the season's day). */
function dayCap(day, cal, u){
  if(!tradesOn(day, cal)) return 0;
  const g = futGrid(u, cal, day);
  if(g) return g.reduce((n, r) => n + r[1], 0);
  if(u.cap < u.slots && isEarly(day)) return u.cap;
  return u.slots + seasonExtra(u, day);
}
/** The bars of intraday unit `u` the trade dates of calendar `cal` in [o, D) hold: `slots` a trading day, each season's
    day (final audit A3), and the days of their own (an early close; a future's half days and lost evenings). */
function barsBefore(o, D, cal, u){
  const n = tradingDays(o, D, cal);
  let b = n * u.slots;
  if(u.dst){ const s = summerDays(o, D, cal); b += s * u.dst.summer + (n - s) * u.dst.winter; }
  const own = new Set();
  if(u.cap < u.slots || u.fut) for(const e of daysIn(usEarlyCloses, o, D)) own.add(e);
  if(u.fut) for(const x of daysIn(usMarketHolidays, o - DAY_S, D - DAY_S)) own.add(x + DAY_S);
  for(const x of own) if(tradesOn(x, cal)) b += dayCap(x, cal, u) - (u.slots + seasonExtra(u, x));
  return b;
}
/** Final audit A1 fix round 1: the place of time of day `tod` (seconds after the trade date's midnight) in a day of
    intraday unit `u`: the bars of its grid before it (inside a bar, a fraction of it; in a gap, the next run's first
    bar), without a grid one a step from `open`; not clamped before the first bar or after the last run (lineClock
    clamps). So an anchor on either side of a gap every day has (SPY's 09:15-09:25 on 5m with the extended hours, 1h's
    09:00 then 09:30) is as many bars from the other as the chart counts. */
function placeOf(u, tod){
  const g = u.grid;
  if(!g) return (tod - u.open) / u.step;
  if(tod < g[0][0]) return (tod - g[0][0]) / u.step;
  let base = 0, k = 0;
  while(k + 1 < g.length && g[k + 1][0] <= tod){ base += g[k][1]; k++; }
  const x = (tod - g[k][0]) / u.step;
  return base + (k + 1 < g.length ? Math.min(g[k][1], x) : x);
}
/** placeOf's inverse: the time of day of place `p` in a day of unit `u`. */
function timeOfPlace(u, p){
  const g = u.grid;
  if(!g) return u.open + p * u.step;
  let base = 0, k = 0;
  while(k + 1 < g.length && p >= base + g[k][1]){ base += g[k][1]; k++; }
  return g[k][0] + (p - base) * u.step;
}
/** Where exchange-local time `t` is in bars of `u` (lineUnit) on calendar `cal`, counted from local midnight `o` (<= the
    day of every time placed): D: the trading day whose bar it is on (an anchor on a day without trading: the next one,
    as time.js projectAnchor puts it; "now" (`now`): the last one, the D chart's last bar); W / M: the week's / month's
    bar (an anchor of a future or FX on a weekend: Monday's); intraday: bars of the trading days before its day plus its
    place in its day (0 .. slots, an early close's cap; a day without trading is all over). */
export function lineClock(t, o, cal, u, now = false){
  const D = tradeDate(t, cal);
  if(u.unit === "d") return now ? tradingDays(o, D + DAY_S, cal) - 1 : tradingDays(o, D, cal);
  if(u.unit === "w" || u.unit === "m"){
    let day = D;
    if(!now && cal.roll){ const w = weekdayOf(day); if(w === 6) day += 2 * DAY_S; else if(w === 0) day += DAY_S; }
    return u.unit === "w" ? Math.floor((day - MONDAY_S) / WEEK_S) - Math.floor((o - MONDAY_S) / WEEK_S) : monthOf(day) - monthOf(o);
  }
  const base = barsBefore(o, D, cal, u);
  if(!tradesOn(D, cal)) return base;
  return base + Math.max(0, Math.min(dayCap(D, cal, u), placeOf(onDay(u, cal, D), t - D)));
}
/** Final audit A1 fix round 1 (the chart's projection past its loaded bars: drawing-model.js anchorIndex): the bars from
    loaded bar time `last` to a later time `t` on intraday unit `u`, calendar `cal`: lineClock's count, except that the
    day of `last` ends one bar after it at the earliest: a loaded bar the clock places at or past its day's end (bars
    Yahoo left out earlier that day, a half day's 13:00 bar) is followed by the next day's first bar, not by itself. */
export function lineBarsAfter(last, t, cal, u){
  const o = Math.floor(last / DAY_S) * DAY_S, d = lineClock(t, o, cal, u) - lineClock(last, o, cal, u), D = tradeDate(last, cal);
  if(u.unit !== "i" || tradeDate(t, cal) <= D) return d;
  const c0 = dayCap(D, cal, u);
  if(!c0) return d;
  return d + Math.max(0, Math.floor(Math.max(0, Math.min(c0, placeOf(onDay(u, cal, D), last - D)))) + 1 - c0);
}
/** Final audit A1 (the chart's projection past its loaded bars: drawing-model.js indexTime): the exchange-local time
    `by` bars of intraday unit `u` (lineUnit) on calendar `cal` after loaded bar time `from` (by < 0: before it), as
    lineClock counts them: whole trading days of `slots` bars (an early close's `cap`), the rest a place in the day
    (lineBarsAfter's inverse after `from`: its day ends one bar after it at the earliest). */
export function lineTimeAfter(from, by, cal, u){
  let D = tradeDate(from, cal);
  const capOf = day => dayCap(day, cal, u), c0 = capOf(D), p = c0 ? Math.max(0, Math.min(c0, placeOf(onDay(u, cal, D), from - D))) : 0;
  let at = p + by;
  if(by > 0 && c0){ const end = Math.max(c0, Math.floor(p) + 1); if(at >= end){ at -= end; D += DAY_S; } }
  for(let k = 0; at >= capOf(D) && k < 40000; k++){ at -= capOf(D); D += DAY_S; }
  for(let k = 0; at < 0 && k < 40000; k++){ D -= DAY_S; at += capOf(D); }
  return D + timeOfPlace(onDay(u, cal, D), at);
}
/** Final audit A1 (total return): the factor the day a line's dividend factors were read (drawnOn.fd, "YYYY-MM-DD") has
    on daily bars `bars` (ascending, `time` "YYYY-MM-DD", `af` its factor: absent 1): the dividends gone ex since, as the
    chart draws the line now; null when the bars do not reach back to that day. */
export function factorSince(bars, fd){
  if(!Array.isArray(bars) || !bars.length || typeof fd !== "string") return null;
  let i = 0, j = bars.length - 1, at = -1;               // the last bar on or before fd
  while(i <= j){ const m = (i + j) >> 1; if(String(bars[m]?.time) <= fd){ at = m; i = m + 1; } else j = m - 1; }
  if(at < 0) return null;
  const f = bars[at]?.af;
  return fin(f) && f > 0 ? f : 1;
}
/** Final audit A1 fix round 2: what each anchor of total-return line `d` (drawnOn.fd) has gained since its factors were
    read, on its symbol's daily bars `bars` (factorSince): an anchor on or before that day the day's factor (the
    dividends gone ex since); one after it (placed past the last bar then, stored with the last bar's factor) its own
    day's (the dividends gone ex after it: 1 while its day is past the bars, as the chart draws it with the last bar's
    factor). [g1, g2] (a horizontal ray: [g1]), or null (not such a line, or the bars do not reach back to that day). */
export function lineGains(d, bars){
  const fd = cleanDrawnOn(d?.drawnOn)?.fd;
  if(!fd) return null;
  const g = factorSince(bars, fd);
  if(g == null) return null;
  return (d.type === "hray" ? [d.t] : [d.t1, d.t2]).map(t => {
    const day = fin(t) ? dayKeyOf(t, 0) : null;
    return day && day > fd ? factorSince(bars, day) ?? 1 : g;
  });
}
/** The dividend factors line `d` is measured with: {f1, f2} = drawnOn's times `g` (1 when unknown): one factor for both
    anchors (factorSince), or one per anchor ([g1, g2]: lineGains); only a line that says when its factors were read
    (drawnOn.fd) is moved. */
export function lineFactors(d, g = 1){
  const on = cleanDrawnOn(d?.drawnOn);
  const k = j => { const v = Array.isArray(g) ? g[j] ?? g[0] : g; return fin(v) && v > 0 && on?.fd ? v : 1; };
  return { f1: (on?.f1 || 1) * k(0), f2: (on?.f2 || 1) * k(1) };
}
/** Final audit A1 fix round 2: clock place `c` of a two-point line (its anchors at clock places c1 and c2) as the bars of
    the chart it was drawn on count from its first anchor (drawnOn.n bars to its second): between the anchors in
    proportion, beyond either one bar a place. So the line's slope is the chart's even where Yahoo left bars out on some
    days only (AAPL's scattered pre-market and post-market: a ray across them climbed up to 1% a week off), and only the
    bars after the anchors are counted by the clock. */
function chartPlace(c, c1, c2, n){
  const s = Math.sign(n);
  if((c - c2) * s >= 0) return n + (c - c2);
  if((c1 - c) * s >= 0) return c - c1;
  return n * (c - c1) / (c2 - c1);
}
/** A drawn line's price at exchange-local epoch second `tLocal`: a horizontal line its price, a
    trend line on the straight line through its two anchors (extended beyond them). null when the
    drawing is not a line. Item 37 part 2: an extended line as a trend line; a ray from its first anchor on (null
    before it); a horizontal ray its price from its bar on (null before it). Fix round 1: with calendar `cal`
    (lineCalendar) the sloped lines follow trading time, as the chart draws them (see lineClock). Fix round 2: as it was
    drawn (drawnOn): bars of its interval, in log price on a log scale, its anchors times their dividend factors. `bars`
    ({i1, i2, iLast, tLast}: drawings.js lineOnBars, a chart on screen showing the bars it was drawn on, kept current by
    its polling): its anchors' logical indexes on those bars, and "now" in the last bar (its place in it by the clock, at
    most its end: no bar after it yet is no trade yet), as the chart draws the line next to the last candle (Yahoo
    leaves out bars no trade made: a thin stock's extended hours, a future's holiday sessions). Final audit A1: `g`, the
    factor the day its factors were read (drawnOn.fd) has now (factorSince: the dividends gone ex since), as the chart
    draws a total-return line after a later ex-date (1: none known; fix round 2: or one per anchor, lineGains). Fix
    round 2: off the chart, a line that stores the chart's bars between its anchors (drawnOn.n) climbs by them
    (chartPlace), the clock counting only the bars beyond the anchors. */
export function linePriceAt(d, tLocal, cal = null, bars = null, g = 1){
  if(!d) return null;
  const on = cleanDrawnOn(d.drawnOn), f = lineFactors(d, g);
  if(d.type === "hline") return fin(d.price) ? d.price : null;
  if(d.type === "hray") return fin(d.price) && fin(d.t) && fin(tLocal) && tLocal >= d.t ? d.price * f.f1 : null;
  if((d.type === "trend" || d.type === "extended" || d.type === "ray") && fin(d.t1) && fin(d.t2) && fin(d.p1) && fin(d.p2) && fin(tLocal)){
    if(d.type === "ray" && (d.t2 >= d.t1 ? tLocal < d.t1 : tLocal > d.t1)) return null;
    const P1 = d.p1 * f.f1, P2 = d.p2 * f.f2;
    if(d.t2 === d.t1) return P2;
    let i1 = d.t1, i2 = d.t2, i = tLocal;
    if(cal){
      const real = !!bars && [bars.i1, bars.i2, bars.iLast, bars.tLast].every(fin);
      const u = lineUnit(d, cal), o = Math.floor(Math.min(d.t1, d.t2, tLocal, real ? bars.tLast : Infinity) / DAY_S) * DAY_S;
      if(real){ i1 = bars.i1; i2 = bars.i2; i = bars.iLast + Math.min(1, Math.max(0, lineClock(tLocal, o, cal, u, true) - lineClock(bars.tLast, o, cal, u))); }
      else { i1 = lineClock(d.t1, o, cal, u); i2 = lineClock(d.t2, o, cal, u); i = lineClock(tLocal, o, cal, u, true); }
      // fix round 2: the chart's bars between the anchors (drawnOn.n), the clock's only beyond them. Final audit A2:
      // also where the clock puts both anchors on one place (it clamps a bar's place in the day at its slots, so two
      // bars in the post-market tail of a day longer than the stored one, or that tail and the next pre-market open,
      // share a place): n decides, its sign the anchors' order in time
      const way = i2 === i1 ? Math.sign(d.t2 - d.t1) : Math.sign(i2 - i1);
      if(!real && fin(on?.n) && Math.sign(on.n) === way){ i = chartPlace(i, i1, i2, on.n); i1 = 0; i2 = on.n; }
      else if(i2 === i1) return P2;                       // both anchors on one bar (a weekend's, after one close)
    }
    if(on?.log && P1 > 0 && P2 > 0) return P1 * Math.pow(P2 / P1, (i - i1) / (i2 - i1));
    return P1 + (P2 - P1) * (i - i1) / (i2 - i1);
  }
  return null;
}

/** Item 37 fix round 2: which line an alert follows, in the alert dialog's words ("as drawn on 5m, log scale, total
    return"), or "" (a line drawn before drawnOn, a horizontal line). */
const IV_SHORT = { "60m": "1h", "1h": "1h", "1d": "D", "1wk": "W", "1mo": "M" };
export function lineAsDrawn(d){
  const on = d && d.type !== "hline" ? cleanDrawnOn(d.drawnOn) : null;
  if(!on) return "";
  return `as drawn on ${IV_SHORT[on.iv] || on.iv}${on.log ? ", log scale" : ""}${on.f1 || on.f2 || on.fd ? ", total return" : ""}`;   // fix round 1: fd alone too
}

/* Fix round 2: which figures an alert reads. A quote is only as good as its last answer: while
   quotes are unavailable (no crumb) the one held stays for good, so the newest of what the app
   fetches instead speaks, on one scale (when the server fetched it, ms). */
export const SPARK_BAR_S = 300;              // the spark's bars are 5 minutes
export const CHART_LEAD_MS = 60000;          // the chart's own tick is kept over a spark fetched at most this much later
/** The source to read (pure): "quote" | "spark" | "chart" | "stream" | null (nothing held).
    held   {q (v7 quote), at (fetched, ms)} or null (quote-store.js heldQuote)
    spark  {price, at (its last bar's start, s), fetched (ms)} or null: the last spark close fetched
           as a price because quotes were unavailable
    chart  {price, at (Yahoo's time of it, s), fetched (ms)} or null: the chart symbol's own price,
           given only while quotes are unavailable
    A quote gives way to a price fetched after it whose data is newer by Yahoo's times: a spark bar
    that had not ended at the quote's trade (after the close the official close stands), a tick
    traded later. The chart's tick, the price the user sees, is kept over the spark's close until
    the spark was fetched CHART_LEAD_MS after it (a chart that stopped ticking).
    Item 26: stream {price, at (its trade's time, whole s), fetched (ms)} or null: the chart symbol's
    last Coinbase trade while its socket delivers (js/stream.js streamTick). Its time is a trade's, as
    the quote's is, so it is read whenever it traded later than the quote (fetched before or after
    it): the price the header shows then (quote.js headerFigures: the same second is the quote's). */
export function pickSource({ held = null, spark = null, chart = null, stream = null } = {}){
  const q = held && held.q && fin(held.q.regularMarketPrice) ? held.q : null;
  const qt = q && fin(q.regularMarketTime) ? q.regularMarketTime : null;
  if(stream && fin(stream.price) && fin(stream.at) && fin(stream.fetched) && (qt == null || stream.at > qt)) return "stream";
  const later = (x, end) => !!x && fin(x.price) && fin(x.fetched)
    && (!q || (x.fetched > held.at && (qt == null || (fin(x.at) && x.at + end > qt))));
  const sparkOk = later(spark, SPARK_BAR_S), chartOk = later(chart, 0);
  if(chartOk && (!sparkOk || chart.fetched >= spark.fetched - CHART_LEAD_MS)) return "chart";
  if(sparkOk) return "spark";
  return q ? "quote" : null;
}

/** What alert `a` (normalised) finds now. `inp`: {price, changePct, volume, avgVolume, bars (daily,
    live: liveBars), line (the drawn line's price now, or undefined when the drawing is gone), today,
    minute (item 33: clockAt)}.
    -> {ok: true, zone, input, ref} | {ok: false, why} */
export function measure(a, inp = {}){
  const rule = ALERT_RULES.kinds[a?.kind];
  if(!rule) return { ok: false, why: "unknown condition" };
  const dir = a.params?.dir;
  const price = inp.price;
  const cross = (x, ref) => {
    if(!fin(x) || !fin(ref)) return null;
    if(dir === "below") return x <= ref ? "below" : "above";
    return x >= ref ? "above" : "below";
  };
  switch(a.kind){
    case "price": {
      if(!fin(price)) return { ok: false, why: "no price yet" };
      return { ok: true, zone: cross(price, a.value), input: price, ref: a.value };
    }
    case "change": {
      const c = inp.changePct;
      if(!fin(c)) return { ok: false, why: "no day change yet" };
      const x = a.value, hit = dir === "up" ? c >= x : dir === "down" ? c <= -x : Math.abs(c) >= x;
      return { ok: true, zone: hit ? "in" : "out", input: c, ref: dir === "down" ? -x : x };
    }
    case "ma": {
      if(!fin(price)) return { ok: false, why: "no price yet" };
      if(!Array.isArray(inp.bars)) return { ok: false, why: "waiting for daily closes" };
      const ma = lastMa(inp.bars, a.params.type, a.params.n);
      if(ma == null) return { ok: false, why: `fewer than ${a.params.n} daily closes` };
      return { ok: true, zone: cross(price, ma), input: price, ref: ma };
    }
    case "rsi": {
      if(!Array.isArray(inp.bars)) return { ok: false, why: "waiting for daily closes" };
      const r = lastRsi(inp.bars, a.params.n);
      if(r == null) return { ok: false, why: `fewer than ${a.params.n + 1} daily closes` };
      return { ok: true, zone: cross(r, a.value), input: r, ref: a.value };
    }
    case "hilo": {
      if(!fin(price)) return { ok: false, why: "no price yet" };
      if(!Array.isArray(inp.bars)) return { ok: false, why: "waiting for daily closes" };
      const p = prior52(inp.bars);
      if(!p) return { ok: false, why: "not enough daily history" };
      const ref = dir === "low" ? p.low : p.high;
      // beyond it, not at it: the bars are 32-bit floats (360.83 arrives as 360.82998657), so a
      // difference within 1e-6 of it is the same price (fix round 2)
      const hit = dir === "low" ? price < ref * (1 - HILO_EPS) : price > ref * (1 + HILO_EPS);
      return { ok: true, zone: hit ? "in" : "out", input: price, ref };
    }
    case "volume": {
      const v = inp.volume, avg = inp.avgVolume;
      if(!fin(v)) return { ok: false, why: "no volume for this symbol" };
      if(!fin(avg) || avg <= 0) return { ok: false, why: "no average volume for this symbol" };
      return { ok: true, zone: v >= a.value * avg ? "in" : "out", input: v, ref: a.value * avg, ratio: v / avg };
    }
    case "line": {
      if(!fin(price)) return { ok: false, why: "no price yet" };
      if(inp.line === undefined) return { ok: false, why: "the drawn line is gone" };
      if(!fin(inp.line) || inp.line <= 0) return { ok: false, why: "the line has no price now" };
      const dist = Math.abs(price - inp.line) / inp.line * 100;
      return { ok: true, zone: dist <= a.value ? "in" : "out", input: price, ref: inp.line, dist };
    }
    case "date": {
      const day = a.params?.day;
      if(!isDay(day)) return { ok: false, why: "no day set" };
      if(!isDay(inp.today) || !fin(inp.minute)) return { ok: false, why: "no clock" };
      return { ok: true, zone: dayReached("date", day, inp) ? "in" : "out", input: null, ref: null, days: dayNum(day) - dayNum(inp.today) };
    }
  }
  return { ok: false, why: "unknown condition" };
}

/** The time the stored zone of alert `a` (normalised) stands for: zoneAt, else (an alert stored
    before fix round 1, with a zone) stateAt, which is never earlier than its data; null when no
    zone is stored (nothing to compare with: any data may be evaluated). */
export const zoneTime = a => !a || a.zone == null ? null : fin(a.zoneAt) ? a.zoneAt : fin(a.stateAt) ? a.stateAt : null;
/** True when data of time `at` (ms) is not newer than the zone alert `a` holds: it must not be
    evaluated against it (an older price read against a newer zone is no crossing). */
export function staleInput(a, at){
  const t = zoneTime(a);
  return fin(at) && t != null && at <= t;
}
/** Fix round 2: true when alert `a` (normalised) holds a zone measured in an earlier session of its
    symbol, for a kind whose measure starts again with each session (ALERT_RULES `session`: the
    day's change, the day's volume, the highs before today). `session` = {day (exchange-local
    "YYYY-MM-DD" of the data), base (the previous close the day is measured from, or null)} or null
    (unknown, or a measure that never restarts: a crypto's rolling 24 h volume). Both must have
    moved on when both are known: a futures session crosses midnight with the same previous close,
    and at a crypto's midnight Yahoo's change may still be the old day's for a moment. */
export function sessionRestarted(a, session){
  if(!ALERT_RULES.kinds[a?.kind]?.session || !session || !session.day || a.zone == null || !a.zoneDay) return false;
  if(session.day <= a.zoneDay) return false;
  if(fin(session.base) && fin(a.zoneBase)) return Math.abs(session.base - a.zoneBase) > 1e-6 * Math.abs(a.zoneBase);
  return true;
}
/** The session fields stored with a zone of kind `kind` measured in `session` (none for the kinds
    that do not restart). */
function sessionFields(kind, session){
  if(!ALERT_RULES.kinds[kind]?.session) return {};
  return { zoneDay: session?.day || null, zoneBase: fin(session?.base) ? session.base : null };
}
/** One evaluation of alert `a` (normalised) with measurement `m` at ctx {now (ms), day (the
    symbol's exchange-local "YYYY-MM-DD" now, for "daily"), at (the measured data's time, ms: a
    quote's fetched time; null = unknown), session ({day, base}: sessionRestarted)}. -> {fire, patch,
    stale}: `patch` holds the state fields that change (null: none), to be stored BEFORE the firing
    is delivered; `stale` true when the data was not newer than the stored zone (staleInput: nothing
    evaluated, nothing changes). */
export function stepAlert(a, m, { now = Date.now(), day = null, at = null, session = null } = {}){
  if(!a || !a.enabled || !m || !m.ok || m.zone == null) return { fire: false, patch: null };
  if(staleInput(a, at)) return { fire: false, patch: null, stale: true };
  const target = targetZones(a.kind, a.params?.dir), both = bidirectional(a);
  const z = m.zone;
  // the previous zone: an earlier session's "in" says nothing about this one (fix round 2)
  const restart = target.includes(a.zone) && sessionRestarted(a, session);
  const prev = restart ? "out" : a.zone;
  let armed = a.armed !== false;
  const patch = {}, ctx = { now, day, at, session, restart, target, both };
  if(!armed){
    const cooled = a.lastFiredAt == null || now - a.lastFiredAt >= (a.cooldownMin || 0) * 60000;
    if(a.repeat === "daily" && day && a.firedDay && day !== a.firedDay) armed = true;
    // "every": false now, or false at the last evaluation (it went false while it cooled down: the
    // crossing back is this one; fix round 2)
    else if(a.repeat === "every" && cooled && (both || !target.includes(z) || (prev != null && !target.includes(prev)))) armed = true;
    if(armed){
      patch.armed = true;
      // "daily" with "fire immediately if already true": a new session that opens already inside fires
      if(a.repeat === "daily" && a.immediate && target.includes(z) && !both){
        patch.zone = null;
        return finish(a, { ...a, ...patch }, m, patch, ctx);
      }
    }
  }
  return finish(a, { ...a, armed, zone: prev }, m, patch, ctx);
}
function finish(orig, a, m, patch, { now, day, at, session, restart, target, both }){
  const prev = a.zone, z = m.zone;
  let fire = false;
  if(a.armed && target.includes(z)){
    if(both) fire = prev != null && prev !== z;
    else fire = prev == null ? !!a.immediate : !target.includes(prev);
  }
  if(z !== orig.zone) patch.zone = z; else delete patch.zone;
  if(fire){
    patch.lastFiredAt = now;
    patch.fireCount = (orig.fireCount || 0) + 1;
    patch.armed = false;
    if(orig.repeat === "once") patch.enabled = false;
    if(orig.repeat === "daily") patch.firedDay = day || null;
  }
  // the stored zone's data time goes with it (unknown: null, and stateAt stands for it), and the
  // session it was measured in (a zone stored before fix round 2 learns its session once)
  if("zone" in patch || fire || restart) patch.zoneAt = fin(at) ? at : null;
  if("zone" in patch || fire || restart || (orig.zoneDay == null && session?.day && target.includes(z))) Object.assign(patch, sessionFields(orig.kind, session));
  for(const k of Object.keys(patch)) if(patch[k] === orig[k]) delete patch[k];
  if(Object.keys(patch).length) patch.stateAt = now;
  return { fire, patch: Object.keys(patch).length ? patch : null };
}
/** The state a new or edited alert starts from: on, armed, never fired, and its zone now (`m`, the
    measurement at that moment, on data of time `at` in `session`) so only a later crossing fires;
    with `immediate` no zone, so a first evaluation that finds it already true fires. */
export function armedState(a, m, now = Date.now(), at = null, session = null){
  const zone = a.immediate || !m || !m.ok ? null : m.zone;
  return { enabled: true, armed: true, zone, zoneAt: zone != null && fin(at) ? at : null, zoneDay: null, zoneBase: null,
           ...(zone != null ? sessionFields(a.kind, session) : {}), firedDay: null, stateAt: now };
}

/* ---------------- words ---------------- */
const pct = (v, d = 2) => (v >= 0 ? "+" : "") + v.toFixed(d) + "%";
const trimN = (v, d = 2) => { const s = v.toFixed(d); return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s; };
/** Item 33: what a reminder of the Calendar tab is for. */
export const EVENT_WORDS = {
  earnings: { noun: "earnings", verb: "reports earnings on" },
  ex: { noun: "ex-dividend date", verb: "goes ex-dividend on" },
  pay: { noun: "dividend payment", verb: "pays its dividend on" },
};
/** The condition in words, without the symbol ("Crosses above 63,100.00"). `prec`: the price's
    decimals; `lineName(drawingId)`: a drawn line's words. */
export function condText(a, { prec = null, lineName = null } = {}){
  const p = a.params || {}, P = v => fmtPrice(v, prec ?? pricePrec(v, null));
  switch(a.kind){
    case "price": return `${p.dir === "below" ? "Crosses below" : "Crosses above"} ${P(a.value)}`;
    case "change": return p.dir === "up" ? `Day change ≥ +${trimN(a.value)}%` : p.dir === "down" ? `Day change ≤ −${trimN(a.value)}%` : `Day change beyond ±${trimN(a.value)}%`;
    case "ma": return `${DIR_LABELS[p.dir] || "Crosses"} ${MA_LABELS[p.type] || "SMA"} ${p.n} (daily)`;
    case "rsi": return `RSI ${p.n} ${p.dir === "below" ? "crosses below" : "crosses above"} ${trimN(a.value)} (daily)`;
    case "hilo": return p.dir === "low" ? "New 52-week low" : "New 52-week high";
    case "volume": return `Volume ≥ ${trimN(a.value)}× its 3-month average`;
    case "line": return `Within ${trimN(a.value)}% of ${lineName ? lineName(p.drawing) || "a drawn line" : "a drawn line"}`;
    case "date": return `Reminder on ${fmtDayKey(p.day, { year: true })}` + (p.event && p.eventDay ? `: ${EVENT_WORDS[p.event].noun} ${fmtDayKey(p.eventDay)}${p.est ? " (est.)" : ""}` : "");
  }
  return "Alert";
}
/** What happened, for the toast, the notification, the log and the live region:
    "BTC-USD crossed above 63,100.00 (63,112.40)". */
export function firedText(a, m, { prec = null, lineName = null } = {}){
  const p = a.params || {}, s = a.symbol, P = v => fmtPrice(v, prec ?? pricePrec(v, null));
  const at = m && fin(m.input) ? m.input : null;
  switch(a.kind){
    case "price": return `${s} crossed ${p.dir === "below" ? "below" : "above"} ${P(a.value)}${at != null ? ` (${P(at)})` : ""}`;
    case "change": return `${s} day change ${at != null ? pct(at) : ""} is beyond ${p.dir === "down" ? "−" : p.dir === "up" ? "+" : "±"}${trimN(a.value)}%`.replace("  ", " ");
    case "ma": {
      const side = m && m.zone === "below" ? "below" : "above";
      return `${s} crossed ${side} its ${MA_LABELS[p.type] || "SMA"} ${p.n}${m && fin(m.ref) ? ` (${P(m.ref)})` : ""}${at != null ? ` at ${P(at)}` : ""}`;
    }
    case "rsi": return `${s} RSI ${p.n} crossed ${p.dir === "below" ? "below" : "above"} ${trimN(a.value)}${at != null ? ` (${at.toFixed(1)})` : ""}`;
    case "hilo": return `${s} made a new 52-week ${p.dir === "low" ? "low" : "high"}${at != null ? ` at ${P(at)}` : ""}${m && fin(m.ref) ? ` (${p.dir === "low" ? "below" : "above"} ${P(m.ref)})` : ""}`;
    case "volume": return `${s} volume is ${m && fin(m.ratio) ? trimN(m.ratio, 1) : "?"}× its 3-month average (alert at ${trimN(a.value)}×)`;
    case "line": return `${s} is within ${trimN(a.value)}% of ${lineName ? lineName(p.drawing) || "a drawn line" : "a drawn line"}${at != null ? ` (${P(at)})` : ""}`;
    case "date": return p.event && p.eventDay ? `${s} ${EVENT_WORDS[p.event].verb} ${fmtDayKey(p.eventDay, { year: true })}${p.est ? " (an estimated date when set)" : ""}` : `${s} reminder for ${fmtDayKey(p.day, { year: true })}`;
  }
  return `${s} alert`;
}
/** Where the measured value is now, in a few words for an alert's row ("RSI 46.4", "SMA 50 341.81",
    "0.20% from the line"), or "" (a price alert's row says its distance itself; no measurement). */
export function nowWords(a, m, { prec = null } = {}){
  if(!a || !m || !m.ok) return m && m.why ? m.why : "";
  const P = v => fmtPrice(v, prec ?? pricePrec(v, null)), p = a.params || {};
  switch(a.kind){
    case "change": return `day ${pct(m.input)}`;
    case "ma": return `${MA_LABELS[p.type] || "SMA"} ${p.n} ${P(m.ref)}`;
    case "rsi": return `RSI ${m.input.toFixed(1)}`;
    case "hilo": return `52-week ${p.dir === "low" ? "low" : "high"} ${P(m.ref)}`;
    case "volume": return `volume ${trimN(m.ratio, 2)}× average`;
    case "line": return `${m.dist.toFixed(2)}% from the line`;
    case "date": return m.days > 1 ? `in ${m.days} days` : m.days === 1 ? "tomorrow" : m.days === 0 ? "today" : "";
  }
  return "";
}
/** The alert's state in a few words for its row ({text, kind: "on" | "wait" | "off"}). */
export function statusOf(a, now = Date.now()){
  if(!a.enabled) return { text: a.repeat === "once" && a.lastFiredAt ? "Fired · off" : "Off", kind: "off" };
  if(a.armed === false){
    if(a.repeat === "daily") return { text: "Fired · re-arms next session", kind: "wait" };
    const left = a.lastFiredAt != null ? a.lastFiredAt + (a.cooldownMin || 0) * 60000 - now : 0;
    if(left > 0) return { text: `Fired · re-arms in ${Math.ceil(left / 60000)} min`, kind: "wait" };
    // false again and cooled: the next crossing fires (fix round 2; stepAlert re-arms it on that evaluation)
    if(!bidirectional(a) && a.zone != null && !targetZones(a.kind, a.params?.dir).includes(a.zone)) return { text: "Active", kind: "on" };
    return { text: bidirectional(a) ? "Fired · waiting for the next cross" : "Fired · re-arms when false", kind: "wait" };
  }
  return { text: "Active", kind: "on" };
}
/** Words for a drawn line ("price line 342.10", "trend line"). Final audit A1: a horizontal ray is named at the level
    the alert measures (rayLevel: as drawn under total return, `g` the dividends since: linePriceAt's). */
export function lineWords(d, prec = null, g = 1){
  if(!d) return null;
  if(d.type === "hline") return `the price line at ${fmtPrice(d.price, prec ?? pricePrec(d.price, null))}`;
  if(d.type === "trend") return "the trend line";
  if(d.type === "ray") return "the ray";                                   // item 37 part 2
  if(d.type === "extended") return "the extended line";
  if(d.type === "hray"){ const v = rayLevel(d, g); return `the horizontal ray at ${fmtPrice(v, prec ?? pricePrec(v, null))}`; }
  return null;
}
/** Final audit A1: the price a horizontal ray's alert measures (its price as traded times the dividend factor it is
    drawn with: linePriceAt's), or its price when it has none. */
export const rayLevel = (d, g = 1) => fin(d?.price) ? d.price * lineFactors(d, g).f1 : d?.price;

/* ---------------- the chart's alert lines ---------------- */
export const BELL = "🔔";
/** The price lines the chart draws for `sym`: its alerts with a price level ("price" kind) that
    are on, [{id, price, dir, title}]. */
export function alertLines(alerts, sym){
  const k = K(sym), out = [];
  for(const a of alerts || []){
    if(!a || !a.enabled || a.kind !== "price" || K(a.symbol) !== k || !fin(a.value) || a.value <= 0) continue;
    out.push({ id: a.id, price: a.value, dir: a.params?.dir === "below" ? "below" : "above",
               title: `${BELL} ${a.params?.dir === "below" ? "below" : "above"}` });
  }
  return out;
}
/** The alert a click at `price` makes at once (Alt+click, the chart menu's quick item): a price
    level crossed from where the price is now (`last`: above it -> "crosses above"), once. */
export function quickAlert({ symbol, level, last, now = Date.now(), id = null }){
  const dir = fin(last) && level < last ? "below" : "above";
  return normAlert({ id, symbol, kind: "price", value: level, params: { dir }, repeat: "once", enabled: true,
                     createdAt: now, updatedAt: now });
}
/** The distance of the current price to an alert's level, in % of the price (signed: level above
    the price is positive), or null. */
export function distancePct(a, price){
  if(!a || a.kind !== "price" || !fin(price) || price <= 0 || !fin(a.value)) return null;
  return (a.value - price) / price * 100;
}
/** One history entry for a firing (the log keeps ALERT_LOG_MAX). */
export function logEntry(a, m, text, now = Date.now()){
  return { at: now, alertId: a.id, symbol: a.symbol, kind: a.kind, text,
           price: m && fin(m.input) && (a.kind === "price" || a.kind === "ma" || a.kind === "hilo" || a.kind === "line") ? m.input : null,
           value: m && fin(m.input) ? m.input : null, note: a.note || "" };
}

/* ---------------- polling ---------------- */
/** Item 33: an alert of a kind that reads only the clock. */
export const isReminder = a => !!ALERT_RULES.kinds[a?.kind]?.needs.includes("clock");
/** The symbols whose prices the enabled alerts watch (upper case, each once; item 33: a reminder
    reads none). */
export function alertSymbols(alerts){
  const out = [];
  for(const a of alerts || []) if(a && a.enabled !== false && !isReminder(a)){ const s = K(a.symbol); if(ALERT_SYMBOL_RE.test(s) && !out.includes(s)) out.push(s); }
  return out;
}
/** Symbols whose enabled alerts need daily closes. */
export function dailySymbols(alerts){
  const out = [];
  for(const a of alerts || []){
    if(!a || a.enabled === false || !ALERT_RULES.kinds[a.kind]?.needs.includes("daily")) continue;
    const s = K(a.symbol); if(!out.includes(s)) out.push(s);
  }
  return out;
}
/* ---------------- item 31: taking turns with the background checker ----------------
   An optional program checks the alerts while ChartDesk is closed (scripts/ in the owner's edition),
   from the same data folder and by the same rules (its port of measure / stepAlert runs this file's
   cases). The two must never both deliver one crossing, so they take turns through the folder: the
   evaluating tab says it is watching (POST /api/userdata/alerts-heartbeat, stored under the folder's
   lock) at least every `heartbeatMs`, hidden too; the checker leaves alone what a heartbeat newer
   than `freshMs` covers (the reminders: any heartbeat; price and indicator alerts: one that said
   `prices`, from a tab that polls them, i.e. not in Manual). A tab that could not say so for `gapMs`
   (frozen, asleep, just taken over, a failed heartbeat) may have been replaced by the checker
   meanwhile, which then recorded its firings in the folder: before it evaluates anything it says so
   again and reads the data folder, so it never fires on a state older than the checker's. gapMs is
   below freshMs by more than the longest wait for the folder's lock (10 s), so a heartbeat sent
   before a checker's write and stored after it is never taken for a recent one. A checker that ran
   within `knownMs` is named in the Alerts tab. */
export const CHECKER = Object.freeze({ heartbeatMs: 45000, freshMs: 180000, gapMs: 150000, knownMs: 24 * 3600000 });
const since = (now, t) => fin(t) && now - t >= 0 ? now - t : Infinity;        // a time ahead of the clock (set back) counts as long ago
/** What the evaluating tab does before it evaluates `scope` ("prices" | "clock") at `now`.
    cover = {ack (ms): when the last heartbeat the folder stored was sent, pricesAck: the same for one
    that said prices, pending: one is under way}.
    -> "go" (covered), "wait" (a heartbeat is under way: it evaluates when that is done) or "renew"
    (send one and read the data folder first). A heartbeat the folder could not store covers nothing:
    the tab then reads the folder before each evaluation (after an outage the checker may have fired
    meanwhile), and evaluates what it holds when the folder cannot be read either. */
export function coverStep(cover, scope, now){
  if(!cover || cover.pending) return "wait";
  return since(now, scope === "prices" ? cover.pricesAck : cover.ack) <= CHECKER.gapMs ? "go" : "renew";
}
/** The heartbeat the tab's 15 s check sends at `now` (`prices`: it polls the prices): null (none
    due yet), "plain" (its last one was stored lately: the checker cannot have run since) or
    "renew" (send one, then read the data folder and evaluate). */
export function heartbeatStep(cover, prices, now){
  if(!cover || cover.pending || since(now, cover.sentAt) < CHECKER.heartbeatMs) return null;
  return since(now, prices ? cover.pricesAck : cover.ack) <= CHECKER.gapMs ? "plain" : "renew";
}
/** The checker the heartbeat's answer names, while it counts as installed (it ran within knownMs). */
export function knownChecker(checker, now){
  return checker && fin(checker.lastRun) && since(now, checker.lastRun) <= CHECKER.knownMs ? checker : null;
}

/** Item 30: a symbol's daily history is asked again only when the day it was fetched for is over
    and at most once per HISTORY_MIN_MS (the plan's "at most every 5 minutes per symbol"). */
export const HISTORY_MIN_MS = 5 * 60000;
export const HISTORY_MAX_MS = 6 * 3600000;
export function historyDue(entry, { now = Date.now(), day = null } = {}){
  if(!entry) return true;
  if(entry.inflight || entry.queued) return false;
  if(now - (entry.tried ?? 0) < HISTORY_MIN_MS) return false;
  if(!entry.bars) return true;
  if(day && entry.day && day !== entry.day) return true;
  return now - (entry.at ?? 0) >= HISTORY_MAX_MS;
}
/** Fix round 1: the indicator alerts' daily histories, asked ONE symbol at a time (pure: the
    request is injected). Every symbol's request shares one request channel, where a new request
    would abort the one in flight; asked one after another, none ever supersedes another. Each
    request started is a try (`tried`), an aborted one too, so a symbol is asked at most once per
    HISTORY_MIN_MS whatever happens to its answer.
    deps: ask(sym) -> Promise<{bars, day, stale} | {nodata: true}>; isAbort(err); now() (ms);
          onSettled(sym, status): "ok" | "nodata" | "failed" | "aborted" | "replaced" (a copy put in
          place meanwhile, adopt).
    want(sym, day) -> the entry holding bars for `sym` ({bars, day, at, ...}) or null; queues a
          request when historyDue says it is due (a symbol is queued once). Fix round 2: null too
          while the copy held ends on an earlier day than `day` (its last bar may be that day's
          part, and days may be missing after it: a machine that slept), until an answer asked for
          `day` is in; a request that failed leaves it null until the next try. Fix round 3: an
          answer `stale` (Yahoo did not answer and the server sent its last good copy, of any age:
          perhaps yesterday's, with yesterday's part as its last bar) is such an answer only when it
          ends on the day it was asked for; otherwise the request failed.
    adopt(sym, entry): a copy from elsewhere (item 14's full history) replaces the entry.
    entry(sym), list() -> [[sym, entry]], pending() -> the symbols queued or in flight. */
export function createHistoryQueue({ ask, isAbort = () => false, now = () => Date.now(), onSettled = () => {} } = {}){
  const entries = new Map(), queue = [];
  let busy = false;
  const blank = () => ({ bars: null, day: null, at: 0, tried: 0, inflight: false, queued: false, status: null, wanted: null, forDay: null });
  function pump(){
    while(!busy && queue.length){
      const k = queue.shift(), e = entries.get(k);
      if(!e || !e.queued) continue;                    // replaced meanwhile (adopt)
      e.queued = false; e.inflight = true; e.tried = now();
      const asked = e.wanted;                          // the day it is asked on: the earlier days are over
      busy = true;
      let status = "failed";
      Promise.resolve().then(() => ask(k)).then(r => {
        if(entries.get(k) !== e){ status = "replaced"; return; }
        if(!r || !Array.isArray(r.bars) || !r.bars.length){ e.status = status = "nodata"; return; }
        if(r.stale && !(asked != null && r.day != null && r.day >= asked)){ e.status = status = "failed"; return; }   // fix round 3
        e.bars = r.bars; e.day = r.day ?? null; e.forDay = asked; e.at = now(); e.status = status = "ok";
      }, err => {
        if(isAbort(err)){ status = "aborted"; return; }  // a try all the same: e.tried stands
        if(entries.get(k) !== e){ status = "replaced"; return; }
        e.status = status = err && err.status === 404 ? "nodata" : "failed";
      }).then(() => {
        e.inflight = false; busy = false;
        try{ onSettled(k, status); }catch(err){ /* a listener must not stop the queue */ }
        pump();
      });
    }
  }
  return {
    want(k, day = null){
      let e = entries.get(k);
      if(historyDue(e, { now: now(), day })){
        if(!e){ e = blank(); entries.set(k, e); }
        e.wanted = day; e.queued = true; queue.push(k);
        pump();
      }
      if(!e || !e.bars) return null;
      const earlier = day != null && e.day != null && e.day < day && !(e.forDay != null && e.forDay >= day);
      return earlier ? null : e;
    },
    adopt(k, entry){ entries.set(k, { ...blank(), ...entry, inflight: false, queued: false }); },
    entry: k => entries.get(k) || null,
    list: () => [...entries.entries()],
    pending: () => [...entries.entries()].filter(([, e]) => e.queued || e.inflight).map(([k]) => k),
  };
}
