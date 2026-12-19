/* ---------------- colour maths (item 42), pure: no DOM ----------------
   The app's colours live in css/tokens.css as CSS custom properties (one set per theme). The
   chart library needs concrete colour strings, and the contrast check (tools/contrast.mjs,
   tests/tokens.test.js) needs numbers, so this module parses the forms the tokens use and
   formats colours the way lightweight-charts 4.2 parses them: "rgb(r, g, b)" / "rgba(r, g, b, a)"
   with whole-number channels (its parser has no #rrggbbaa alpha, no color(), no color-mix()).
   Contrast is WCAG 2.x: relative luminance of sRGB, (L1 + 0.05) / (L2 + 0.05). */

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const NAMED = { transparent: [0, 0, 0, 0], black: [0, 0, 0, 1], white: [255, 255, 255, 1] };

/** {r, g, b, a} (r, g, b 0-255, a 0-1) from "#rgb", "#rgba", "#rrggbb", "#rrggbbaa", "rgb()" /
    "rgba()" (comma or space syntax, % or numbers, "/ a"), "color(srgb r g b / a)" (0-1 channels:
    how Chromium serialises a color-mix() result) and the names transparent / black / white.
    Returns null for anything else. */
export function parseColor(str){
  if(str == null) return null;
  const s = String(str).trim().toLowerCase();
  if(!s) return null;
  if(NAMED[s]){ const [r, g, b, a] = NAMED[s]; return { r, g, b, a }; }
  let m = /^#([0-9a-f]{3,8})$/.exec(s);
  if(m){
    const h = m[1];
    if(h.length === 3 || h.length === 4){
      const v = [...h].map(c => parseInt(c + c, 16));
      return { r: v[0], g: v[1], b: v[2], a: h.length === 4 ? v[3] / 255 : 1 };
    }
    if(h.length === 6 || h.length === 8){
      const v = [0, 2, 4, 6].slice(0, h.length / 2).map(i => parseInt(h.slice(i, i + 2), 16));
      return { r: v[0], g: v[1], b: v[2], a: h.length === 8 ? v[3] / 255 : 1 };
    }
    return null;
  }
  m = /^rgba?\(([^)]*)\)$/.exec(s);
  if(m){
    const parts = m[1].split(/[\s,/]+/).filter(Boolean);
    if(parts.length !== 3 && parts.length !== 4) return null;
    const ch = p => p.endsWith("%") ? parseFloat(p) * 2.55 : parseFloat(p);
    const al = p => p == null ? 1 : p.endsWith("%") ? parseFloat(p) / 100 : parseFloat(p);
    const v = [ch(parts[0]), ch(parts[1]), ch(parts[2]), al(parts[3])];
    if(v.some(x => !Number.isFinite(x))) return null;
    return { r: clamp(v[0], 0, 255), g: clamp(v[1], 0, 255), b: clamp(v[2], 0, 255), a: clamp(v[3], 0, 1) };
  }
  m = /^color\(srgb\s+([^)]*)\)$/.exec(s);
  if(m){
    const parts = m[1].split(/[\s/]+/).filter(Boolean);
    if(parts.length !== 3 && parts.length !== 4) return null;
    const v = parts.map(p => p.endsWith("%") ? parseFloat(p) / 100 : parseFloat(p));
    if(v.some(x => !Number.isFinite(x))) return null;
    return { r: clamp(v[0] * 255, 0, 255), g: clamp(v[1] * 255, 0, 255), b: clamp(v[2] * 255, 0, 255),
             a: v.length === 4 ? clamp(v[3], 0, 1) : 1 };
  }
  return null;
}

const round3 = x => Math.round(x * 1000) / 1000;
/** The form lightweight-charts 4.2 parses: "rgb(r, g, b)" when opaque, else "rgba(r, g, b, a)". */
export function formatColor(c){
  if(!c) return null;
  const r = Math.round(c.r), g = Math.round(c.g), b = Math.round(c.b), a = c.a == null ? 1 : round3(c.a);
  return a >= 1 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${a})`;
}
/** Any parseable colour string -> the library's form (null when it cannot be parsed). */
export const normColor = str => formatColor(parseColor(str));
/** The colour at opacity `a` (multiplied with its own alpha), in the library's form. */
export function withAlpha(str, a){
  const c = parseColor(str);
  return c ? formatColor({ ...c, a: clamp((c.a ?? 1) * a, 0, 1) }) : null;
}
/** color-mix(in srgb, A p, B) with p in 0-1 (premultiplied alpha, as CSS Color 4 mixes). */
export function mixColors(a, b, p){
  const A = typeof a === "string" ? parseColor(a) : a, B = typeof b === "string" ? parseColor(b) : b;
  if(!A || !B) return null;
  const wa = clamp(p, 0, 1), wb = 1 - wa;
  const alpha = A.a * wa + B.a * wb;
  if(alpha <= 0) return { r: 0, g: 0, b: 0, a: 0 };
  const ch = k => (A[k] * A.a * wa + B[k] * B.a * wb) / alpha;
  return { r: ch("r"), g: ch("g"), b: ch("b"), a: alpha };
}
/** A (possibly translucent) colour painted over an opaque one: the colour you see. */
export function composite(fg, bg){
  const F = typeof fg === "string" ? parseColor(fg) : fg, B = typeof bg === "string" ? parseColor(bg) : bg;
  if(!F || !B) return null;
  const a = F.a ?? 1;
  return { r: F.r * a + B.r * (1 - a), g: F.g * a + B.g * (1 - a), b: F.b * a + B.b * (1 - a), a: 1 };
}
/** WCAG 2.x relative luminance of an opaque sRGB colour. */
export function luminance(c){
  const C = typeof c === "string" ? parseColor(c) : c;
  const lin = v => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
  return 0.2126 * lin(C.r) + 0.7152 * lin(C.g) + 0.0722 * lin(C.b);
}
/** WCAG contrast ratio of `fg` on `bg` (a translucent fg is first painted over bg; bg must be opaque). */
export function contrast(fg, bg){
  const B = typeof bg === "string" ? parseColor(bg) : bg;
  const F = composite(fg, B);
  const l1 = luminance(F), l2 = luminance(B);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}
/** Item 36: `color` as text that reads at least `target`:1 on the opaque `bg` (a colour the user picked for an
    indicator: its legend values): itself when it does, else mixed towards white (a dark bg) or black (a light one)
    in 5% steps until it does. In the library's form. */
export function readableOn(color, bg, target = 4.5){
  const C = parseColor(color), B = parseColor(bg);
  if(!C || !B) return normColor(color);
  const toward = luminance(B) < 0.5 ? { r: 255, g: 255, b: 255, a: 1 } : { r: 0, g: 0, b: 0, a: 1 };
  const solid = { ...C, a: 1 };
  for(let p = 0; p <= 1.0001; p += 0.05){
    const c = mixColors(toward, solid, p);
    if(contrast(c, B) >= target) return formatColor(c);
  }
  return formatColor(toward);
}
/** The label text lightweight-charts 4.2 puts on a coloured label (crosshair, last price): black
    when .199 r + .687 g + .114 b > 160, else white (its own rule, read in the vendored build). */
export function libLabelText(bg){
  const c = typeof bg === "string" ? parseColor(bg) : bg;
  return 0.199 * c.r + 0.687 * c.g + 0.114 * c.b > 160 ? "black" : "white";
}
