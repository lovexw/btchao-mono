/* ---------------- item 46: the layout for the window's width and pointer (pure) ----------------
   Three layouts (the plan's breakpoints), plus one step the measurements asked for:
   - full    (>= 1,100 px): everything as on a desktop: the top bar's groups, the tool rail, the
             sidebar docked beside the chart (item 44: open or collapsed as saved).
   - tablet  (700-1,099 px): the sidebar is collapsed to its icon rail whenever the window enters
             this width and opens as an overlay over the chart with a scrim (a click on the scrim,
             Escape or the rail's selected tab closes it); the saved docked state is kept for the
             full layout. Below 900 px the top bar is the compact one (see below), because the full
             bar needs about 840 px even with every label hidden (measured: item 46's entry).
   - phone   (< 700 px): one column: the compact top bar, the chart, the status bar (ranges as a
             dropdown, clock and feed pill) and a bottom tab bar (Chart, one tab per sidebar tab
             registered through item 44's tab host, More); each tab is a full-screen view over the
             chart (the chart stays laid out under it, so its size and bar spacing never change).
   The compact top bar is: symbol, the interval as a dropdown, the quote, and "More" (…), a panel
   that holds the top bar's chart and app groups; on a phone also the drawing tools and the status
   bar's display controls (time zone, log / %, TR, EXT). Later items' buttons come along: the
   panel takes every child of #tbChart, #tbTools and #tbApp, not a fixed list.
   Under `pointer: coarse` every control is at least 40 px (app.css); with 40 px range buttons the
   status bar no longer fits below 900 px, so the ranges become a dropdown there too.
   A finger's 40 px controls make the full top bar wider (fix round 1, measured with CL=F, GC=F,
   BTC-USD, ETH-USD, AAPL, SPY, ^TNX, EURUSD=X): every label shown it needs up to 1,385 px, with the
   chart group's labels, the logo's text and the exchange badge hidden (icons, as a mouse has them
   below 1,140 px) up to 1,185 px. So with a finger the compact bar applies below 1,240 px
   (`touchCompact`) and the icons-only bar below 1,440 px (`touchIcons`, app.css), each with 55 px
   to spare; the sidebar's overlay stays below 1,100 px for both pointers. */

export const BREAKPOINTS = Object.freeze({ phone: 700, compact: 900, full: 1100, touchCompact: 1240, touchIcons: 1440, rangeMenu: 1024 });
/** The media queries app.css uses for the same widths (a fraction below each breakpoint, so a
    window exactly 700 / 900 / 1,100 px wide is in the wider layout, as the CSS). */
export const MEDIA = Object.freeze({
  phone: "(max-width: 699.98px)",
  compact: "(max-width: 899.98px)",
  overlay: "(max-width: 1099.98px)",
  touchCompact: "(max-width: 1239.98px)",
  touchIcons: "(max-width: 1439.98px)",
  rangeMenu: "(max-width: 1023.98px)",   // item 18: twelve range buttons fit the status bar from 1,024 px with a mouse
  coarse: "(pointer: coarse)",
});

/** The layout for a window `width` px wide (`coarse`: the primary pointer is a finger).
    { name: "full" | "tablet" | "phone", phone, compact, overlay, coarse,
      sidebar: "docked" | "overlay" | "view", tabBar, rangeMenu, more: [groups] } */
export function layoutMode(width, coarse = false){
  const w = Number(width);
  const ok = Number.isFinite(w) && w > 0;
  const c = !!coarse;
  const phone = ok && w < BREAKPOINTS.phone, overlay = ok && w < BREAKPOINTS.full;
  // a finger's 40 px controls need the compact bar below 1,240 px (the icons-only full bar needs up
  // to 1,185 px; fix round 1: it was below 1,100 and the bar ran past the window at 1,100-1,365 px),
  // a mouse's below 900 px
  const compact = ok && (w < BREAKPOINTS.compact || (c && w < BREAKPOINTS.touchCompact));
  return {
    name: phone ? "phone" : overlay ? "tablet" : "full",
    phone, compact, overlay, coarse: c,
    sidebar: phone ? "view" : overlay ? "overlay" : "docked",
    tabBar: phone,
    // item 18: twelve ranges (2Y, 3Y, Max) need the status bar to 1,024 px with a mouse (narrower buttons below
    // 1,280 px: app.css), to 1,240 px as a finger's 40 px buttons
    rangeMenu: phone || (ok && w < BREAKPOINTS.rangeMenu) || (c && ok && w < BREAKPOINTS.touchCompact),
    more: moreGroups({ phone, compact }),
  };
}
/** The media query list app.css uses for the compact top bar (the same rule as layoutMode). */
export const COMPACT_QUERY = `${MEDIA.compact}, ${MEDIA.touchCompact} and ${MEDIA.coarse}`;
/** Fix round 1: the media query list under which the full top bar shows its icons only (the
    chart group's labels, the logo's text and the exchange badge hidden): a mouse below 1,290 px
    (item 43: 1,140; item 30's alert bell made the bar wider: 1,250; item 36's templates button: the full bar
    with CL=F needs 1,272 px; item 39 part 2's layout button: 1,297 px, so 1,330), a finger below 1,440 px. app.css has
    the same list (and hides the logo's text alone below 1,425 px). */
export const ICONS_QUERY = `(max-width: 1330px), ${MEDIA.touchIcons} and ${MEDIA.coarse}`;

/** Final audit A5: the top bar's measured fallback (js/topbar-fit.js, app.css `#topbar[data-fit~="n"]`): the steps by
    which the bar gives way when it is still wider than the window, in the breakpoints' own order (1 the logo's text,
    2 the chart group's labels and the exchange badge, 3 the type badge, 4 the logo's mark, 5 the dividers' margins,
    6 the session's word). */
export const FIT_STEPS = 6;
/** The fewest steps (0 … max) at which the bar fits: `overflowsAt(n)` says whether it is still wider with n steps taken
    (tried in order from 0, so the parts come back when there is room). `max` when even that does not fit. */
export function fitLevel(overflowsAt, max = FIT_STEPS){
  for(let n = 0; n < max; n++) if(!overflowsAt(n)) return n;
  return max;
}
/** The data-fit value for `n` steps: "1 2 … n" ("" for none: app.css matches each step as a word). */
export const fitTokens = n => Array.from({ length: Math.max(0, Math.min(FIT_STEPS, Math.floor(n) || 0)) }, (_, i) => String(i + 1)).join(" ");

/** What the "More" panel holds in a layout: [{id, label, from: [selectors whose children move in]}].
    Nothing in the full layout (no More button). The order is the panel's. */
export function moreGroups({ phone, compact }){
  if(!compact) return [];
  const g = [{ id: "chart", label: "Chart", from: ["#tbChart", "#tbTools"] }];
  if(phone){
    g.push({ id: "draw", label: "Drawing", from: ["#tools"] });
    g.push({ id: "display", label: "Display", from: ["#tzBtn", "#scaleSeg", "#fitBtn", "#scaleBtn", "#trBtn", "#extBtn"], self: true });   // item 38: fit, the scale's menu
  }
  g.push({ id: "app", label: phone ? "App" : "App and view", from: ["#tbApp"] });
  return g;
}

/** The phone's bottom tab bar: Chart, each sidebar tab on the rail (sidebar.js listSidebarTabs:
    only tabs whose feature exists), More. `view`: "chart" | "side" | "more"; `tab`: the sidebar
    tab selected. [{id, label, icon, badge, current}]; a sidebar tab's id is "side:<tab id>". */
export function tabBarItems(sideTabs, { view = "chart", tab = null, max = Infinity } = {}){
  const out = [{ id: "chart", label: "Chart", icon: "chart", badge: null, current: view === "chart" }];
  const { bar, over } = splitTabs(sideTabs, max);
  for(const t of bar) out.push(sideItem(t, view, tab));
  // item 22: a tab shown from the More view's list (it had no room in the bar) keeps More marked
  out.push({ id: "more", label: "More", icon: "more", badge: null,
             current: view === "more" || (view === "side" && over.some(t => t.id === tab)) });
  return out;
}
/* Item 22 (item 46's deferred piece "the phone's bottom tab bar is full"): the bar holds at most
   `max` buttons (tabBarBudget), Chart and More included; the sidebar tabs beyond it are listed at
   the top of the More view instead (tabBarOverflow), in rail order. */
const validTab = t => !!t && typeof t.id === "string";
const sideItem = (t, view, tab) => ({ id: "side:" + t.id, label: String(t.label || t.id), icon: t.icon || "", badge: t.badge ?? null,
                                      current: view === "side" && tab === t.id });
function splitTabs(sideTabs, max){
  const side = (sideTabs || []).filter(validTab);
  const room = Number.isFinite(max) ? Math.max(0, Math.floor(max) - 2) : side.length;
  return { bar: side.slice(0, room), over: side.slice(room) };
}
/** The sidebar tabs the bar of `max` buttons has no room for: [{id: "side:<tab id>", label, icon, badge, current}]. */
export function tabBarOverflow(sideTabs, { view = "chart", tab = null, max = Infinity } = {}){
  return splitTabs(sideTabs, max).over.map(t => sideItem(t, view, tab));
}
/** Each button of the phone's tab bar needs this many px for its longest label ("Performance",
    64 px of 11 px text, plus its 2 px side padding) not to be cut. */
export const TABBAR_BTN_MIN = 68;
/** How many buttons the tab bar holds at `width` px (at least 5: Chart, three tabs, More). */
export const tabBarBudget = width => Math.max(5, Math.floor((Number.isFinite(width) && width > 0 ? width : 375) / TABBAR_BTN_MIN));
/** A tab bar id -> {view, tab} ("side:watch" -> {view: "side", tab: "watch"}). */
export function tabTarget(id){
  const s = String(id || "");
  if(s.startsWith("side:")) return { view: "side", tab: s.slice(5) };
  return { view: s === "more" ? "more" : "chart", tab: null };
}
