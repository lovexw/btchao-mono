/* ---------------- display time zone (item 43), pure: no DOM ----------------
   The status bar's selector picks the zone the time axis, the crosshair label, the legend's bar
   time, the quote's "as of" and the clock are shown in: Exchange (the default: the exchange's own
   clock, as every chart showed before), Local (this computer's zone) or UTC. Saved in schema 2 as
   settings.timezone.

   It is a DISPLAY conversion only. Intraday bar times stay exchange-local shifted epochs (item 2:
   time = ts + exchange offset at ts; VWAP days, extended-hours bands, drawings, caches and live
   merges all rely on them) and daily bars stay "YYYY-MM-DD" trading days (a date, not an instant:
   never converted). chart.js formats each intraday bar from its real instant (bar.ts) through the
   library's formatter hooks; the bars themselves are never shifted again, so a zone whose clocks
   repeat an hour (Local on a fall-back night with crypto on 5m) cannot produce non-ascending times.
   Known limit: the library places its tick marks by the bar times it holds (exchange-local), so in
   Local or UTC a "new day" tick sits at the start of the exchange's day, not at the display zone's
   midnight. Fix rounds 1-2: where exchange days run over midnights of the display zone (a 24-hour
   market such as BTC-USD, whose UTC day starts at 16:00 in Seattle), a date tick with bars of its
   date on its left, or whose own day runs into the next date, says the date and the time it marks
   ("16 16:00"; a month tick "Nov 30 16:00", dayTimeTick), and the time-zone button's tooltip says
   where the dates sit; an exchange day inside one display date (US stocks) keeps its date alone. */
const pad2 = n => String(n).padStart(2, "0");

export const TZ_MODES = [
  { id: "exchange", label: "Exchange", hint: "the exchange's own clock" },
  { id: "local", label: "Local", hint: "this computer's time zone" },
  { id: "utc", label: "UTC", hint: "Coordinated Universal Time" },
];
export const TZ_IDS = TZ_MODES.map(m => m.id);
export const DEFAULT_TZ = "exchange";
/** A saved or chosen mode, or the default for anything else. */
export const normTz = v => TZ_IDS.includes(v) ? v : DEFAULT_TZ;

/** This browser's IANA zone name (null when the runtime does not say); read once (the clock asks
    every second). */
let zoneCache;
export function browserZone(){
  if(zoneCache === undefined){
    try{ zoneCache = Intl.DateTimeFormat().resolvedOptions().timeZone || null; }catch(e){ zoneCache = null; }
  }
  return zoneCache;
}
/** The browser's own offset (seconds, local minus UTC) at instant ts: exact, no Intl. */
export const browserOffset = ts => -new Date(ts * 1000).getTimezoneOffset() * 60;

/** The IANA zone a mode shows for the chart's meta: exchange = meta.exchangeTimezoneName (or
    `fallback` before any data: New York, the reference session clock); local = the browser's
    (undefined when unknown: Intl then uses the runtime's default, which is the same zone);
    utc = "UTC". */
export function zoneFor(mode, meta, { local = browserZone(), fallback = "America/New_York" } = {}){
  const m = normTz(mode);
  if(m === "utc") return "UTC";
  if(m === "local") return local || undefined;
  return (meta && meta.exchangeTimezoneName) || fallback;
}

/** The wall-clock seconds of instant `ts` in `mode` (an epoch to read with UTC getters, as the
    library reads bar times): utc = ts, local = ts + the browser's offset at ts. Exchange is not
    handled here: an intraday bar's own time already IS its exchange wall clock. */
export function wallAt(ts, mode, localOffset = browserOffset){
  return mode === "local" ? ts + localOffset(ts) : ts;
}
/** Item 43: does `mode` change how intraday bar times read? (Exchange: no, the bar time is shown.) */
export const convertsBars = mode => mode === "local" || mode === "utc";

/** The real instant of an intraday bar time `t` that is not a bar on screen (no bar.ts to read):
    t = ts + off(ts), solved by two steps from off(t) (exact away from a clock change). */
export function instantOf(t, exchangeOffset){
  if(typeof exchangeOffset !== "function") return t;
  const a = t - (exchangeOffset(t) || 0);
  return t - (exchangeOffset(a) || 0);
}

/** "YYYY-MM-DD HH:MM" of a wall-clock epoch (as format.js fmtTime prints a bar time). */
export function wallText(wall){
  const d = new Date(wall * 1000);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
}
/** The legend's time of a bar in `mode`: a daily bar's date as it is; an intraday bar's own
    (exchange) time in Exchange mode, else its instant (bar.ts) in UTC or Local. */
export function barTimeText(bar, mode, localOffset = browserOffset){
  const t = bar.time;
  if(typeof t === "string") return t;
  if(!convertsBars(mode) || !Number.isFinite(bar.ts)) return wallText(t);
  return wallText(wallAt(bar.ts, mode, localOffset));
}

/* ---- the library's own label formats, re-created (lightweight-charts 4.2.0, vendored; item 41: 5.3.0's are the same:
   its dateFormat is still "dd MMM 'yy", and its tick labels are the same Intl strings, formatted in UTC
   (`timeZone: "UTC"`) where 4.2 built a local Date of the same fields: one string for every time a bar can have) ----
   Its crosshair time label is `dateFormat` "dd MMM 'yy" plus, with timeVisible, three spaces and
   "HH:mm"; MMM is new Date(y, m, 1).toLocaleString(locale, {month: "short"}). A custom
   localization.timeFormatter replaces it entirely (it cannot fall back), so Exchange mode must
   print exactly what the library would. Its tick marks are Intl strings per tick type; a custom
   tickMarkFormatter may return null for the library's own (used in Exchange mode and for dates). */
const monthShort = (y, m, locale) => new Date(y, m, 1).toLocaleString(locale, { month: "short" });
/** The crosshair label of a time: a "YYYY-MM-DD" bar date, or a wall-clock epoch with its time. */
export function crossLabel(timeOrWall, intraday, locale){
  let y, mo, d, hh = 0, mi = 0;
  if(typeof timeOrWall === "string"){
    [y, mo, d] = timeOrWall.split("-").map(Number); mo -= 1;
  } else if(timeOrWall && typeof timeOrWall === "object"){            // a BusinessDay {year, month, day}
    y = timeOrWall.year; mo = timeOrWall.month - 1; d = timeOrWall.day;
  } else {
    const x = new Date(timeOrWall * 1000);
    y = x.getUTCFullYear(); mo = x.getUTCMonth(); d = x.getUTCDate(); hh = x.getUTCHours(); mi = x.getUTCMinutes();
  }
  const date = `${pad2(d)} ${monthShort(y, mo, locale)} '${pad2(y % 100)}`;
  return intraday ? `${date}   ${pad2(hh)}:${pad2(mi)}` : date;
}
/** A tick-mark label of a wall-clock epoch, as the library formats tick type `type`
    (0 year, 1 month, 2 day of month, 3 time, 4 time with seconds). */
export function tickLabel(wall, type, locale){
  const o = {};
  if(type === 0) o.year = "numeric";
  else if(type === 1) o.month = "short";
  else if(type === 2) o.day = "numeric";
  else if(type === 3){ o.hour12 = false; o.hour = "2-digit"; o.minute = "2-digit"; }
  else { o.hour12 = false; o.hour = "2-digit"; o.minute = "2-digit"; o.second = "2-digit"; }
  const x = new Date(wall * 1000);
  return new Date(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate(), x.getUTCHours(), x.getUTCMinutes(), x.getUTCSeconds())
    .toLocaleString(locale, o);
}
/** Fix round 1: do two wall-clock epochs fall on the same date (of the zone they were read in)? */
export const sameWallDay = (a, b) => Math.floor(a / 86400) === Math.floor(b / 86400);
/** Fix rounds 1-2: the label of a date tick (type 0 year, 1 month, 2 day) in Local / UTC that
    does not sit where its display date's bars begin: bars of that date lie on its left (the
    exchange day before ran over the display midnight: a 24-hour market such as BTC-USD, whose UTC
    day starts at 16:00 in Seattle, or CL=F's New York day at 21:00), or its own exchange day runs
    over the next midnight. It gives the date AND the time it marks, so no bar reads as the wrong
    date: a day tick "16 16:00" (8 characters, the width the library spaces its ticks for); a month
    or year tick keeps naming the month, "Nov 30 16:00" (12 characters, but 64 px, 68 bold, at the
    chart's 11 px font, under the 75 px the library keeps between ticks with its default
    tickMarkMaxCharacterLength of 8, so it is left as it is). A date tick at the start of its
    display date's bars keeps the date alone (tickLabel; US stocks: "17" at 06:30 Local). */
export function dayTimeTick(wall, locale, type = 2){
  if(type >= 2) return `${tickLabel(wall, 2, locale)} ${tickLabel(wall, 3, locale)}`;
  const x = new Date(wall * 1000);
  const md = new Date(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate()).toLocaleString(locale, { month: "short", day: "numeric" });
  return `${md} ${tickLabel(wall, 3, locale)}`;
}
/** Fix rounds 1-2: what the time-zone button's tooltip adds in Local / UTC. */
export const TZ_DATE_NOTE = "Dates on the time axis mark where the exchange's trading days start. A date alone is where that date's bars begin; where trading days run over midnight in this zone (24-hour markets), the mark gives the date and the time it falls on";

/* ---- the clock and the quote's "as of" (Intl, one cached formatter per zone) ---- */
const fmts = new Map();
function fmt(kind, zone){
  const key = kind + "|" + (zone || "");
  let f = fmts.get(key);
  if(f === undefined){
    const base = { timeZone: zone || undefined, hourCycle: "h23", hour: "2-digit", minute: "2-digit", second: "2-digit", timeZoneName: "short" };
    const opt = kind === "asof" ? { ...base, weekday: "short", day: "numeric", month: "short" } : base;
    try{ f = new Intl.DateTimeFormat("en-US", opt); }
    catch(e){ f = new Intl.DateTimeFormat("en-US", { ...opt, timeZone: "UTC" }); }
    fmts.set(key, f);
  }
  return f;
}
const partsOf = (f, ms) => { const p = {}; for(const x of f.formatToParts(new Date(ms))) p[x.type] = x.value; return p; };
/** The status-bar clock at `nowMs` in `zone`: "14:05:09 EST" (zone abbreviation as Intl gives it). */
export function clockText(nowMs, zone){
  const p = partsOf(fmt("clock", zone), nowMs);
  return `${p.hour}:${p.minute}:${p.second} ${p.timeZoneName || ""}`.trim();
}
/** The quote's "as of" for an instant `ts` (seconds) in `zone`: "Fri 13 Nov 16:00:00 EST". */
export function asOfText(ts, zone){
  if(!Number.isFinite(ts)) return "";
  const p = partsOf(fmt("asof", zone), ts * 1000);
  return `${p.weekday} ${p.day} ${p.month} ${p.hour}:${p.minute}:${p.second} ${p.timeZoneName || ""}`.trim();
}
/** "HH:MM" of an instant `ts` (seconds) in `zone` (the extended-hours line's time). */
export function hhmmText(ts, zone){
  if(!Number.isFinite(ts)) return "";
  const p = partsOf(fmt("clock", zone), ts * 1000);
  return `${p.hour}:${p.minute}`;
}
/** The zone's abbreviation at `nowMs` ("EST", "GMT+9", "UTC"). */
export function zoneAbbrev(zone, nowMs = Date.now()){
  return partsOf(fmt("clock", zone), nowMs).timeZoneName || "";
}
