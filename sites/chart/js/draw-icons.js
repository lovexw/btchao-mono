/* ---------------- item 37 part 2: the drawing tools' icons ----------------
   One 16 px line icon per tool (the rail of js/draw-rail.js, its fly-outs, the object list of js/draw-ui.js), in
   currentColor; constant markup (never data). */
const svg = (path, extra = "") => `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${extra}>${path}</svg>`;
export const TOOL_ICONS = Object.freeze(Object.assign(Object.create(null), {   // (fix round 1: no prototype)
  cross: svg('<path d="M12 3v7m0 4v7M3 12h7m4 0h7"/>'),
  trend: svg('<circle cx="5" cy="19" r="2"/><circle cx="19" cy="5" r="2"/><path d="m6.6 17.4 10.8-10.8"/>'),
  ray: svg('<circle cx="5" cy="19" r="2"/><circle cx="12" cy="12" r="2"/><path d="m6.4 17.6 4.2-4.2M13.4 10.6 21 3"/>'),
  extended: svg('<circle cx="9" cy="15" r="2"/><circle cx="15" cy="9" r="2"/><path d="m3 21 4.6-4.6M10.4 13.6l3.2-3.2M16.4 7.6 21 3"/>'),
  hline: svg('<path d="M3 12h18"/><circle cx="12" cy="12" r="2.4" fill="var(--surface-1)"/>'),
  hray: svg('<circle cx="5" cy="12" r="2"/><path d="M7 12h14"/><path d="m18 9 3 3-3 3"/>'),
  vline: svg('<path d="M12 3v18"/><circle cx="12" cy="12" r="2.4" fill="var(--surface-1)"/>'),
  channel: svg('<path d="M3 14 14 3M10 21 21 10"/><path d="M6.5 17.5l11-11" stroke-dasharray="2 3"/>'),
  fib: svg('<path d="M3 4h18M3 9.5h18M3 13.5h18M3 20h18"/><path d="M6 20 18 4" stroke-dasharray="2 3"/>'),
  rect: svg('<rect x="4" y="6" width="16" height="12" rx="1"/>'),
  arrow: svg('<path d="M5 19 19 5M10 5h9v9"/>'),
  text: svg('<path d="M5 7V5h14v2M12 5v14M9 19h6"/>'),
  note: svg('<path d="M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-6l-4 4v-4H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"/><path d="M8 9h8M8 12.5h5"/>'),
  prange: svg('<path d="M4 3h16M4 21h16M12 4v16M8.5 7.5 12 4l3.5 3.5M8.5 16.5 12 20l3.5-3.5"/>'),
  drange: svg('<path d="M3 4v16M21 4v16M4 12h16M7.5 8.5 4 12l3.5 3.5M16.5 8.5 20 12l-3.5 3.5"/>'),
  measure: svg('<rect x="3" y="3" width="18" height="18" rx="1.5"/><path d="M8 16 16 8M11 8h5v5"/>'),
  avwap: svg('<path d="M3 17c3 0 4-8 7-8s3 6 6 6 3-6 5-8"/><path d="M6 21v-6"/><circle cx="6" cy="14" r="1.6"/>'),
  long: svg('<rect x="3" y="3" width="18" height="11" rx="1.5"/><path d="M3 14v5.5A1.5 1.5 0 0 0 4.5 21h15a1.5 1.5 0 0 0 1.5-1.5V14"/><path d="M12 11.5v-5m-2.4 2.3L12 6.4l2.4 2.4"/>'),
  short: svg('<rect x="3" y="10" width="18" height="11" rx="1.5"/><path d="M3 10V4.5A1.5 1.5 0 0 1 4.5 3h15A1.5 1.5 0 0 1 21 4.5V10"/><path d="M12 12.5v5m-2.4-2.3 2.4 2.4 2.4-2.4"/>'),
  position: svg('<rect x="3" y="4" width="18" height="16" rx="1.5"/><path d="M3 11h18"/>'),
  magnet: svg('<path d="M6 3v8a6 6 0 0 0 12 0V3h-4v8a2 2 0 0 1-4 0V3z"/><path d="M6 7h4M14 7h4"/>'),
  stay: svg('<path d="M9 3h6l-1 6 3 3v2H7v-2l3-3z"/><path d="M12 14v7"/>'),
}));
/** The small corner mark of a rail button that has a fly-out of more tools. */
export const FLY_MARK = '<svg width="7" height="7" viewBox="0 0 7 7" aria-hidden="true"><path d="M7 0v7H0z" fill="currentColor"/></svg>';
