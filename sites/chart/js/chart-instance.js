/* ---------------- item 39 (part 1 of 2): chart instances ----------------
   One chart on the page is one INSTANCE, the unit item 39's layouts are built from:
   - `model`  the chart's model, shaped like state.js `state` (symbol, interval, range, type, ind, indHidden, candles,
              meta, loadSeq, loadedSeq, shownView, the scale fields, totalReturn, prepost, compares, paneFolded ...).
              Item 39 part 2: the page's chart ("main", the first layout cell) has state.js `pageModel`, every other cell
              a model of its own (state.js createChartModel); `state`'s chart fields are the ACTIVE chart's model's.
   - `host(name)`  the chart's DOM, looked up at call time (a test page or a cell can replace its elements): "col"
              (the column holding the panes), "main", "rs" (the relative strength's pane), "overlay" (the drawing
              canvas), "legend", "legendTop", "ohlc", "indLegend", "legendMore", "legendPos", "rsLabel", "cmpLegend"
              (the compare rows), "histNote" (the backfill's note), "banner" (the stale banner whose height the column
              shares). Part 2: a cell answers from its own subtree. Item 36: the indicator sub-panes are made in the
              column by columnPanes (one per pane instance, any number; `inst.paneLabel(key)` is a pane's label);
              a test's host("rsi") / host("macd") still serve as fixed hosts of those ids.
   - `view`   chart.js createChartView over those hosts and that model: the ONLY owner of lightweight-charts objects
              (charts, series, price lines, primitives, subscriptions). Every layer draws through it.
   - `layer(key, make)`  what one layer module keeps for THIS chart (a drawing being placed, the overlay's size, the
              legend's elements, the markers last sent, the backfill's state, the loader's view on screen ...): made by
              make(inst) on first use and kept on the instance, so no module holds a chart or a chart's state at module
              level. Modules key their record with a Symbol of their own (a test's fresh copy of a module gets its own).
   - `handlers`  what the view reports (crosshair, click, rangeChange, panesChanged, sizeObserved, scaleChanged,
              painted, marksChanged, periodsWanted (final audit A6)), each called as fn(inst, ...args) so the app's wiring knows which chart spoke;
              read at call time (they can be set or replaced after creation).
   - `signal` / `onDispose(fn)`  the chart's teardown (fix round 1): every listener the wiring of a chart adds (the
              attach* functions, observePaneSize), on its hosts or on document / window, is added with
              `{ signal: inst.signal }`, which dispose() aborts; what has no signal (a media query's unsubscribe) is
              handed to onDispose. So a disposed chart leaves nothing on the page that still reaches it (or its bars).
   The registry lists the instances on the page and which one is ACTIVE: the toolbar, the keys and the palette, the
   watchlist's clicks, the screenshot and the export act on the active chart; data that belongs to a symbol (alerts,
   notes, positions, levels, headlines, earnings, the options band) is handed to every chart (forEachChart), each
   drawing what is its own symbol's. Part 1 has exactly one instance, "main", made by main.js at boot. */
import { $ } from "./dom.js";
import { pageModel, setChartFocus } from "./state.js";
import { createChartView } from "./chart.js";

/** What a view reports (chart.js createChartView opts.handlers); an instance passes itself first. */
export const HANDLER_KEYS = Object.freeze(["crosshair", "click", "rangeChange", "panesChanged", "sizeObserved", "scaleChanged",
                                           "painted", "marksChanged", "periodsWanted"]);      // final audit A6: periodsWanted
/** The page chart's hosts: host name -> element id (index.html). Item 36: the indicator sub-panes are no fixed
    hosts: columnPanes makes one per pane instance in the column (the relative strength's stays fixed). */
export const PAGE_HOSTS = Object.freeze({
  col: "chartCol", main: "paneMain", rs: "paneRS", overlay: "drawCanvas",
  legend: "legend", legendTop: "legendTop", ohlc: "legendOHLC", indLegend: "indLegend", legendMore: "legendMore",
  legendPos: "legendPos", rsLabel: "rsLabel", histNote: "histNote", banner: "feedBanner", cmpLegend: "cmpLegend",
  msg: "cellMsg",            // item 39 part 2: the note of a layout cell's load that found nothing (js/cells.js)
});
/** The page chart's host `name`, looked up now (null when the page has none). Item 39 part 2: the stale banner is the
    chart column's only while it is in it (index.html puts it above the layout's cells, beside no column). */
export const pageHost = name => {
  const el = (PAGE_HOSTS[name] ? $("#" + PAGE_HOSTS[name]) : null) || null;
  if(el && name === "banner"){ const col = $("#" + PAGE_HOSTS.col); if(col && typeof col.contains === "function" && col.contains(el) === false && el.parentNode?.id === "chartArea") return null; }
  return el;
};

/** Item 36: the sub-pane hosts of one chart's column, made on demand (chart.js createChartView's hosts.pane /
    order / release, and the legend's labels). A pane `key` (an instance id) is `<div class="pane sub"
    data-pane=key id="pane-<key>" hidden><div class="pane-label" id="<key>Label"></div></div>`, placed in
    the column before `anchor()` (the relative strength's fixed pane, which stays the last), or before the first
    element after the panes; without a column (a test page), in the document's body. js/panes.js gives each
    its splitter, height and fold; the view shows it, draws in it and asks for it to go. */
export function columnPanes(col, anchor = () => null, idSuffix = ""){
  const made = new Map();
  const doc = () => globalThis.document;
  const parent = () => col() || doc()?.body || null;
  const kids = p => p ? [...p.children] : [];
  // a host no longer on the page (a test's page that went) is forgotten, and made again when asked for
  const live = key => {
    const m = made.get(key), d = doc();
    if(m && (m.isConnected === false || (d && typeof d.contains === "function" && !d.contains(m)))){ made.delete(key); return null; }
    return m || null;
  };
  const find = key => live(key) || kids(col()).find(el => el.dataset?.pane === key && el.classList?.contains("sub")) || null;
  /** What a new pane goes before: the anchor when it is in the parent, else the first non-pane after the panes. */
  function before(p){
    const a = anchor();
    if(a && a.parentNode === p) return a;
    const k = kids(p);
    let last = -1;
    k.forEach((el, i) => { if(el.classList?.contains("pane")) last = i; });
    // after the last pane (and the splitter js/panes.js put before it): the next element, if any
    return last >= 0 && last + 1 < k.length ? k[last + 1] : null;
  }
  return {
    make(key){
      let el = find(key);
      if(el){ made.set(key, el); return el; }
      const d = doc(), p = parent(); if(!d || !p) return null;
      el = d.createElement("div");
      // item 39 part 2: a layout cell's ids end in its own suffix ("-c2"), so no two cells share one
      el.className = "pane sub"; el.dataset.pane = key; el.id = "pane-" + key + idSuffix; el.hidden = true;
      const lab = d.createElement("div"); lab.className = "pane-label"; lab.id = key + "Label" + idSuffix;
      el.append(lab);
      p.insertBefore(el, before(p));
      made.set(key, el);
      return el;
    },
    /** The label element of pane `key` (null: no such pane). */
    label(key){ const el = find(key); return el ? kids(el).find(x => x.classList?.contains("pane-label")) || null : null; },
    /** The made hosts in the stacking order of `keys` (moved only when they are not in it already). */
    order(keys){
      const p = parent(); if(!p) return;
      const want = keys.filter(k => made.has(k)).map(k => made.get(k)).filter(el => el.parentNode === p);
      const now = kids(p).filter(el => want.includes(el));
      if(now.length === want.length && now.every((el, i) => el === want[i])) return;
      const ref = before(p);
      for(const el of want) p.insertBefore(el, ref && !want.includes(ref) ? ref : null);
    },
    release(key){ const el = made.get(key); if(el){ el.remove?.(); made.delete(key); } },
    keys: () => [...made.keys()],
  };
}

/** A chart instance (see the header). opts: {id, model (required), host(name), handlers {key: fn(inst, ...)}, and
    for the view: lwc, raf, palette, now (chart.js createChartView's own options)}. */
export function createChartInstance({ id = "main", model, host = () => null, handlers = {}, lwc = null, raf = null, palette, now, panes = null } = {}){
  if(!model || typeof model !== "object") throw new Error("createChartInstance: a model is required");
  // item 36: its sub-pane hosts (opts.panes: a columnPanes-shaped object; by default made in its "col" host)
  const paneHosts = panes || columnPanes(() => host("col"), () => host("rs"));
  const layers = new Map();
  const own = { ...handlers };
  const teardown = new AbortController(), gone = [];
  let disposed = false;
  const inst = {
    id, model, host, handlers: own, view: null,
    /** Aborted by dispose(): add each listener of this chart's wiring with `{ signal: inst.signal }`. */
    signal: teardown.signal,
    /** fn() once, when the chart is disposed (at once if it already is): a teardown no signal can do. */
    onDispose(fn){
      if(typeof fn !== "function") return;
      if(disposed){ try{ fn(); }catch(e){ /* a teardown must never throw at its caller */ } }
      else gone.push(fn);
    },
    /** The record layer module `key` keeps for this chart, made by make(inst) the first time. */
    layer(key, make){
      if(layers.has(key)) return layers.get(key);
      const rec = make(inst);
      layers.set(key, rec);
      return rec;
    },
    /** That record if it was made, else undefined (nothing is made). */
    peekLayer: key => layers.get(key),
    /** Item 36: the label element of sub-pane `key` (an instance pane's own, the relative strength's "rsLabel" host,
        or a host named "<key>Label"), or null. */
    paneLabel: key => (key === "rs" ? host("rsLabel") : paneHosts.label(key) || host(key + "Label")) || null,
    /** Item 36: sub-pane `key`'s host element, or null. */
    paneHost: key => (key === "rs" ? host("rs") : host(key) || (paneHosts.keys().includes(key) ? paneHosts.make(key) : null)) || null,
    /** The chart is gone: its wiring's listeners removed (the signal) and its onDispose teardowns run, then every
        layer's dispose(), then the view's (unsubscribes everything, removes the charts). */
    dispose(){
      if(disposed) return;
      disposed = true;
      teardown.abort();
      for(const fn of gone.splice(0)){ try{ fn(); }catch(e){ /* a teardown must never stop the others */ } }
      for(const rec of layers.values()){ try{ rec?.dispose?.(); }catch(e){ /* a layer must never stop the teardown */ } }
      layers.clear();
      inst.view?.dispose();
    },
    get disposed(){ return disposed; },
  };
  const viewHandlers = {};
  for(const k of HANDLER_KEYS) viewHandlers[k] = (...a) => { const f = own[k]; if(typeof f === "function") return f(inst, ...a); };
  const viewHosts = () => {
    const h = { main: host("main"), rs: host("rs"), col: host("col"),
                pane: key => paneHosts.make(key), order: keys => paneHosts.order(keys), release: key => paneHosts.release(key) };
    // a test's fixed hosts of the old panes (host("rsi") / host("macd")): the view draws there
    for(const k of ["rsi", "macd"]){ const el = host(k); if(el) h[k] = el; }
    return h;
  };
  const makeView = () => createChartView({ hosts: viewHosts(), model, handlers: viewHandlers, lwc, raf, palette, now });
  inst.view = makeView();
  viewMakers.set(inst, makeView);
  return inst;
}
const viewMakers = new WeakMap();
/** Tests: put view `v` in instance `inst`'s place (null: a new view over the same hosts and model, whose charts its
    first setData creates, as at boot); returns the view it replaced (not disposed). */
export function swapViewForTests(inst, v = null){
  const was = inst.view;
  inst.view = v || viewMakers.get(inst)();
  return was;
}

/* ---------------- the registry: the charts on the page, and the active one ---------------- */
const list = [];
let active = null;
const activeListeners = new Set();
const K = s => String(s ?? "").toUpperCase();

/** Put `inst` on the page's list (opts.activate: make it the active chart; by default when none is). -> inst. */
export function addChart(inst, { activate = !active } = {}){
  if(!list.includes(inst)) list.push(inst);
  if(activate) setActiveChart(inst);
  return inst;
}
/** Take `inst` off the list (not disposed); the first other chart becomes active if it was. */
export function removeChart(inst){
  const i = list.indexOf(inst);
  if(i >= 0) list.splice(i, 1);
  if(active === inst) setActiveChart(list[0] || null);
}
/** The charts on the page, in the order they were added (a copy). */
export const charts = () => list.slice();
/** fn(inst) for every chart on the page (fn gets the instance only). */
export function forEachChart(fn){ for(const c of list.slice()) fn(c); }
/** The active chart (the toolbar's, the keys', the watchlist's), or null before main.js made the page's. */
export const activeChart = () => active;
export function setActiveChart(inst){
  if(inst === active) return;
  active = inst || null;
  for(const f of [...activeListeners]){ try{ f(active); }catch(e){ /* a listener must never stop the switch */ } }
}
/** fn(inst) when another chart becomes active. -> unsubscribe. */
export function onActiveChart(fn){ activeListeners.add(fn); return () => activeListeners.delete(fn); }
export const chartById = id => list.find(c => c.id === id) || null;
/** The charts whose model shows `sym` now. */
export const chartsShowing = sym => list.filter(c => K(c.model.symbol) === K(sym));

/** The page's own chart: model state.js `pageModel`, the hosts of index.html (PAGE_HOSTS), put on the list as the active chart.
    opts: createChartInstance's (handlers, and lwc / raf / palette / now for tests). */
export function createPageChart(opts = {}){
  return addChart(createChartInstance({ id: "main", model: pageModel, host: pageHost, ...opts }), { activate: true });
}
/** A request channel of chart `inst` (requests.js: a newer request on a channel aborts the older one): the page
    chart keeps the plain name ("history"), any other chart has its own ("history:c2"). */
export const channelOf = (inst, name) => !inst || inst.id === "main" ? name : `${name}:${inst.id}`;
/** Tests: the registry emptied (the instances are not disposed). */
export function clearChartsForTests(){ list.length = 0; active = null; }
/* Item 39 part 2: `state`'s chart fields are the active chart's model's (state.js focusModel). */
setChartFocus(() => active ? active.model : null);
/* Item 39 part 2: the layout's sync switches (js/cells.js sets the rule: fn(kind) -> on). */
let syncRule = () => false;
export function setSyncRule(fn){ syncRule = typeof fn === "function" ? fn : () => false; }
/** Is sync `kind` ("symbol", "interval", "crosshair", "time", "drawings") on while more than one chart is on the page? */
export const syncOn = kind => list.length > 1 && !!syncRule(kind);
/** The other charts that take a change of chart `inst` for sync `kind` ([] while it is off). */
export const linkedCharts = (kind, inst) => syncOn(kind) ? list.filter(c => c !== inst) : [];
/* Final audit A4: js/cells.js hears of every choice a sync spreads, before it is spread: a newer choice supersedes what the
   cells that could not take the last one say (each cell takes the new one, or fails it and says so again). */
let spreadHeard = null;
export function setSpreadListener(fn){ spreadHeard = typeof fn === "function" ? fn : null; }
/** linkedCharts for a choice of chart `inst` being spread now (loader.js setSymbol, toolbar.js chooseInterval /
    chooseRange): the layout hears of it first (fn(kind, inst)). */
export function spreadTo(kind, inst){
  const out = linkedCharts(kind, inst);
  if(out.length) spreadHeard?.(kind, inst);
  return out;
}
/** Item 39 part 2: the active chart's column (where focus goes back to after a dialog; the page's #chartCol before
    there is a chart). */
export const activeColumn = () => active?.host("col") || $("#chartCol") || null;
