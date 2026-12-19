/* ---------------- chart image: compose, save, copy (item 4) ----------------
   composeChartImage() returns one canvas holding, top to bottom: a header band (symbol, name,
   interval, exchange, as-of date, last price and change), the main pane (library screenshot +
   the #drawCanvas trend-line overlay + the legend text), every visible sub-pane with its label,
   and a small footer. It never saves anything itself, so it can be checked in the page.
   Layout and header strings come from the pure js/shot-layout.js. */
import { $, toast } from "./dom.js";
import { state, ivLabel } from "./state.js";
import { T } from "./chart.js";
import { activeChart } from "./chart-instance.js";   // item 39: the image is of a chart instance (the active one by default)
import { redrawDrawings, imageTaken } from "./drawings.js";
import { heldQuote } from "./quote-store.js";
import { renderLegend } from "./legend.js";
import { FRED_CREDITS, shotLayout, shotHeader, shotFileName, shotFooter, shotStamp, captureBlocker, ellipsize, overlayScale } from "./shot-layout.js";

const FONT = '-apple-system,"Segoe UI",system-ui,Roboto,Helvetica,Arial,sans-serif';
const cssVar = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const font = (weight, px) => `${weight} ${px}px ${FONT}`;

function transparent(color){
  if(!color || color === "transparent") return true;
  const m = color.match(/rgba?\(([^)]+)\)/);
  if(!m) return false;
  const parts = m[1].split(/[\s,/]+/).filter(Boolean);
  return parts.length === 4 && parseFloat(parts[3]) === 0;
}

/** Paint the text (and the small coloured swatches) of a DOM overlay such as #legend or a
    pane label onto ctx, at the positions the browser laid it out. (ox, oy) is the page
    position that maps to (dx, dy) on the canvas. Whatever the overlay shows is what the
    image gets (OHLC, indicator readouts, RSI/MACD values), so later legend changes carry over. */
function paintDomOverlay(ctx, root, ox, oy, dx, dy){
  if(!root || root.hidden) return;
  // item 43 fix round 1: the legend's controls are not part of the picture: no "+N more" /
  // "Show less" text or backing, no row or label buttons (their icons are SVG and never painted)
  const control = el => !!el.closest?.("button");
  // item 43: the legend's line backings (translucent, so the candles still show through; the
  // page's blur is not reproduced) under their text, as on screen
  for(const el of [root, ...root.querySelectorAll(".lg-line, .row, .pane-label")]){
    if(!el.matches(".lg-line, .row, .pane-label") || control(el)) continue;
    const cs = getComputedStyle(el);
    if(cs.display === "none" || cs.visibility === "hidden" || transparent(cs.backgroundColor)) continue;
    const r = el.getBoundingClientRect(); if(!r.width || !r.height) continue;
    ctx.fillStyle = cs.backgroundColor;
    const x = r.left - ox + dx, y = r.top - oy + dy, rad = parseFloat(cs.borderTopLeftRadius) || 0;
    if(ctx.roundRect){ ctx.beginPath(); ctx.roundRect(x, y, r.width, r.height, rad); ctx.fill(); }
    else ctx.fillRect(x, y, r.width, r.height);
  }
  // swatches: elements with a background and no text (legend .dot rows)
  for(const el of root.querySelectorAll("*")){
    if(el.textContent.trim() || control(el)) continue;
    const cs = getComputedStyle(el);
    if(cs.display === "none" || cs.visibility === "hidden" || transparent(cs.backgroundColor)) continue;
    const r = el.getBoundingClientRect(); if(!r.width || !r.height) continue;
    ctx.fillStyle = cs.backgroundColor;
    ctx.fillRect(r.left - ox + dx, r.top - oy + dy, r.width, r.height);
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  ctx.textBaseline = "alphabetic"; ctx.textAlign = "left";
  for(let n = walker.nextNode(); n; n = walker.nextNode()){
    const raw = n.nodeValue, start = raw.search(/\S/);
    if(start < 0) continue;
    const text = raw.slice(start).replace(/\s+/g, " ");
    const el = n.parentElement;
    if(control(el)) continue;
    const cs = getComputedStyle(el);
    if(cs.visibility === "hidden") continue;
    range.setStart(n, start); range.setEnd(n, raw.length);   // box starts at the first glyph
    const rects = range.getClientRects(); if(!rects.length) continue;
    const r = rects[0]; if(!r.width) continue;
    ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    if("letterSpacing" in ctx) ctx.letterSpacing = cs.letterSpacing === "normal" ? "0px" : cs.letterSpacing;
    ctx.fillStyle = cs.color;
    const m = ctx.measureText(text);
    const asc = m.fontBoundingBoxAscent ?? parseFloat(cs.fontSize) * 0.8;
    const desc = m.fontBoundingBoxDescent ?? parseFloat(cs.fontSize) * 0.2;
    const baseline = r.top - oy + dy + (r.height - (asc + desc)) / 2 + asc;
    // item 46 fix round 1: text in a box that cuts it (a pane label's name, squeezed on a narrow
    // pane) is cut there in the image too, instead of running over what follows it
    const cut = cs.overflowX && cs.overflowX !== "visible" ? el.getBoundingClientRect() : null;
    if(cut){ ctx.save(); ctx.beginPath(); ctx.rect(cut.left - ox + dx, cut.top - oy + dy, cut.width, cut.height); ctx.clip(); }
    ctx.fillText(text, r.left - ox + dx, baseline);
    if(cut) ctx.restore();
  }
  if("letterSpacing" in ctx) ctx.letterSpacing = "0px";
}

/* Bands and blits are done with the identity transform in device pixels (L is in device
   pixels); text and DOM overlays switch to a dpr scale anchored at a whole device pixel. */
const identity = ctx => ctx.setTransform(1, 0, 0, 1, 0, 0);
const cssAt = (ctx, dpr, yDev) => ctx.setTransform(dpr, 0, 0, dpr, 0, yDev);

function paintHeader(ctx, L, h){
  const dpr = L.dpr, Wd = L.width, y = L.header.y, H = L.header.h, line = Math.max(1, Math.round(dpr));
  const up = cssVar("--up-text") || T().up, down = cssVar("--down-text") || T().down;   // item 42: text colours
  identity(ctx);
  ctx.fillStyle = cssVar("--surface-1") || T().bg; ctx.fillRect(0, y, Wd, H);
  ctx.fillStyle = cssVar("--border") || T().border; ctx.fillRect(0, y + H - line, Wd, line);
  cssAt(ctx, dpr, y);
  const W = Wd / dpr, pad = 12, l1 = 22, l2 = 41;
  ctx.textBaseline = "alphabetic";
  // right block: price over change
  ctx.textAlign = "right";
  ctx.font = font(700, 17); const priceW = ctx.measureText(h.price).width;
  ctx.fillStyle = h.flat ? cssVar("--text") || T().text : h.up ? up : down; ctx.fillText(h.price, W - pad, l1);
  ctx.font = font(600, 12.5); const chgW = ctx.measureText(h.change).width;
  ctx.fillText(h.change, W - pad, l2);
  const rightW = Math.max(priceW, chgW) + 24;
  // left block: symbol + name, then the detail line
  ctx.textAlign = "left";
  ctx.font = font(700, 16); ctx.fillStyle = cssVar("--text") || T().text;
  const sym = ellipsize(h.symbol, W - pad - rightW - pad, s => ctx.measureText(s).width);
  ctx.fillText(sym, pad, l1);
  const symW = ctx.measureText(sym).width;
  ctx.font = font(400, 12.5); ctx.fillStyle = cssVar("--text-2") || T().text;
  const nameX = pad + symW + 10;
  ctx.fillText(ellipsize(h.name, W - nameX - rightW, s => ctx.measureText(s).width), nameX, l1);
  ctx.font = font(400, 11.5);
  ctx.fillText(ellipsize(h.detail, W - pad - rightW, s => ctx.measureText(s).width), pad, l2);
}

function paintFooter(ctx, L, now, m = state){
  const dpr = L.dpr, Wd = L.width, y = L.footer.y, line = Math.max(1, Math.round(dpr));
  identity(ctx);
  ctx.fillStyle = cssVar("--border") || T().border; ctx.fillRect(0, y, Wd, line);
  cssAt(ctx, dpr, y);
  const W = Wd / dpr, base = L.footer.h / dpr - 7;
  ctx.font = font(400, 10.5); ctx.fillStyle = cssVar("--text-2") || T().text; ctx.textBaseline = "alphabetic";
  const f = shotFooter(W, shotStamp(now), s => ctx.measureText(s).width, 12, 12, m.meta?.fred ? FRED_CREDITS : undefined);      // item 25
  ctx.textAlign = "left"; ctx.fillText(f.left, 12, base);
  if(f.right){ ctx.textAlign = "right"; ctx.fillText(f.right, W - 12, base); }
  ctx.textAlign = "left";
}

/** Why chart `inst` (default: the active chart) cannot be captured right now (load in flight, failed load, no
    bars), or null. */
export function shotBlockedReason(inst = activeChart()){
  if(!inst || !inst.view.hasChart()) return "No chart to capture";
  // item 43: a maximised sub-pane leaves the main pane 1 px tall; the image needs it back
  if(inst.view.maximised()) return "Restore the maximised pane to capture the chart";
  return captureBlocker(inst.model, $("#errBox")?.classList.contains("show"));
}

/** Compose the full chart image, or null when there is nothing valid to capture (see
    shotBlockedReason). Every library screenshot is copied 1:1 at its native bitmap size onto
    whole device pixels; the canvas is as wide as the widest screenshot. `canvas.shotLayout` is
    the device-pixel layout used (with its `dpr`). `dpr` (default: the window's) sizes the text
    bands and overlays; the screenshots carry the library's own device pixels. */
/* Item 28: the portfolio's privacy eye. With it on, the chart holds no personal data (js/portfolio.js
   hands it no average-cost line, no trade arrows, no legend P/L); the guard it registers is run
   first anyway, so an image never shows what the eye hides even if a repaint is still due. */
let shotGuard = null;
export function setShotGuard(fn){ shotGuard = typeof fn === "function" ? fn : null; }
export function composeChartImage({ chart: inst = activeChart(), dpr = window.devicePixelRatio || 1, now = new Date() } = {}){
  if(shotBlockedReason(inst)) return null;
  // item 37: the overlay is drawn for the image (no selection handles, no line being placed) until it is taken, the
  // library's own paints for its screenshots included; then the chart has them back
  try{ return compose(inst, dpr, now); }finally{ imageTaken(inst); }
}
function compose(inst, dpr, now){
  // Checked before touching the legend: mid-load the chart, candles and meta belong to the
  // previous symbol while the model's symbol already names the new one.
  if(shotBlockedReason(inst)) return null;
  const m = inst.model, view = inst.view;
  try{ shotGuard?.(); }catch(e){ /* the image is still made */ }
  // The image shows the latest bar, matching the header: the menu sits over the chart, so the
  // crosshair and legend would otherwise show whichever bar the pointer last crossed.
  view.clearCrosshairs();
  renderLegend(inst, m.candles[m.candles.length - 1]);
  redrawDrawings(inst, undefined, { flush: true });  // overlay at the current size, no half-drawn preview (item 36 part 2: the volume profile of the bars in view now)
  const host = inst.host("main");
  // item 41 part 2: the panes are one chart's: one screenshot, cut into the main pane and each sub-pane shown (chart.js)
  const shots = view.takePaneScreenshots ? view.takePaneScreenshots() : { main: view.takeMainScreenshot(), subs: view.takeSubPaneScreenshots() };
  const main = shots?.main; if(!main || !main.width) return null;
  const subs = shots.subs || [];
  // The library keeps each chart at an even CSS width (a 1125 px host gets a 1124 px chart), so
  // the width comes from the bitmaps, never from host.clientWidth; nothing is ever rescaled.
  const L = shotLayout({ width: Math.max(main.width, ...subs.map(s => s.canvas.width)), mainH: main.height,
                         panes: subs.map(s => ({ key: s.key, h: s.canvas.height })), dpr });
  const cv = document.createElement("canvas");
  cv.width = L.width; cv.height = L.height;
  const ctx = cv.getContext("2d");
  identity(ctx);
  ctx.fillStyle = T().bg; ctx.fillRect(0, 0, L.width, L.height);     // theme background
  paintHeader(ctx, L, shotHeader({ symbol: m.symbol, meta: m.meta, candles: m.candles,
                                   range: m.range, intervalLabel: ivLabel(m.interval),
                                   interval: m.interval, totalReturn: view.totalReturnInfo().shown,
                                   extended: view.extInfo().shown, timezone: m.timezone,   // item 43 fix round 1
                                   quote: heldQuote(m.symbol)?.q || null }));   // item 13: the header's figures
  // main pane: library screenshot 1:1, trend-line overlay clipped to it, legend
  identity(ctx);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(main, 0, L.main.y);
  const dc = inst.host("overlay");
  if(dc && dc.width && dc.height && host.clientWidth){
    ctx.save();
    ctx.beginPath(); ctx.rect(0, L.main.y, L.width, L.main.h); ctx.clip();
    const k = overlayScale(dpr, window.devicePixelRatio || 1);   // 1 unless a different dpr was asked for
    if(k === 1) ctx.drawImage(dc, 0, L.main.y);
    else{ ctx.imageSmoothingEnabled = true; ctx.drawImage(dc, 0, L.main.y, dc.width * k, dc.height * k); }
    ctx.restore();
  }
  ctx.imageSmoothingEnabled = true;
  const hr = host.getBoundingClientRect();
  cssAt(ctx, dpr, L.main.y);
  paintDomOverlay(ctx, inst.host("legend"), hr.left + host.clientLeft, hr.top + host.clientTop, 0, 0);
  // sub-panes, stacked in DOM order, each under a separator, with its label
  const border = cssVar("--border") || T().border;
  subs.forEach((s, i) => {
    const p = L.panes[i];
    identity(ctx);
    ctx.fillStyle = border; ctx.fillRect(0, p.sepY, L.width, p.y - p.sepY);
    ctx.drawImage(s.canvas, 0, p.y);
    const r = s.el.getBoundingClientRect();
    cssAt(ctx, dpr, p.y);
    paintDomOverlay(ctx, s.el.querySelector(".pane-label"), r.left + s.el.clientLeft, r.top + s.el.clientTop, 0, 0);
  });
  paintFooter(ctx, L, now, m);
  identity(ctx);
  cv.shotLayout = L;
  return cv;
}

const toBlob = cv => new Promise((res, rej) => cv.toBlob(b => b ? res(b) : rej(new Error("toBlob failed")), "image/png"));
const fileName = (now, inst = activeChart()) => { const m = inst?.model ?? state; return shotFileName(m.symbol, ivLabel(m.interval), now); };
function download(blob, name){
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name;
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
/** Item 27: the same download path for the CSV export (js/export.js). */
export const downloadBlob = download;

/** Menu action: compose and download the PNG. */
export async function saveChartImage(){
  const why = shotBlockedReason(); if(why) return toast(why);
  const now = new Date();                       // one clock for the footer stamp and the file name
  const cv = composeChartImage({ now }); if(!cv) return toast("No chart to capture");
  try{ download(await toBlob(cv), fileName(now)); }
  catch(e){ toast("Couldn't create the image"); }
}

/** Menu action: compose and copy to the clipboard; on any failure fall back to a download. */
export async function copyChartImage(){
  const why = shotBlockedReason(); if(why) return toast(why);
  const now = new Date();
  const cv = composeChartImage({ now }); if(!cv) return toast("No chart to capture");
  const blob = toBlob(cv);       // passed as a promise so the write starts inside the click gesture
  try{
    if(!navigator.clipboard?.write || typeof ClipboardItem === "undefined") throw new Error("clipboard unavailable");
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
    toast("Chart image copied to the clipboard");
  }catch(e){
    try{ download(await blob, fileName(now)); toast("Couldn't copy, saved the image instead"); }
    catch(e2){ toast("Couldn't create the image"); }
  }
}
