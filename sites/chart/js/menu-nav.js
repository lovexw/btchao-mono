/* ---------------- menu keyboard navigation (pure; item 42's theme menu, item 46's menus) ---------------- */
/** The index of the item to focus after `key` from item `i` (-1: none focused) of `n` items, or
    null when the key is not a move: ArrowDown / ArrowUp wrap, Home / End go to the ends. */
export function menuMove(i, n, key){
  if(!n) return null;
  switch(key){
    case "ArrowDown": return i < 0 ? 0 : (i + 1) % n;
    case "ArrowUp":   return i < 0 ? n - 1 : (i - 1 + n) % n;
    case "Home":      return 0;
    case "End":       return n - 1;
    default:          return null;
  }
}
/** Item 42 fix round 1: first-letter type-ahead (the WAI-ARIA menu pattern). The index of the
    next item after `i` (-1: none focused), wrapping, whose label starts with the character `ch`
    (case-insensitive), or null when no label does. Pressing the same letter again cycles through
    the items that start with it. */
export function menuTypeahead(labels, i, ch){
  const n = labels.length, c = String(ch ?? "").toLowerCase();
  if(!n || c.length !== 1 || !c.trim()) return null;
  for(let k = 1; k <= n; k++){
    const j = ((i < 0 ? -1 : i) + k) % n;
    if(String(labels[j] ?? "").trim().toLowerCase().startsWith(c)) return j;
  }
  return null;
}
/** Item 42 fix round 1: a key a menu takes as type-ahead: one printable character (not Space,
    which activates the item) without Ctrl, Alt or Meta. A menu stops it there, so it never
    reaches the page's type-to-search (main.js), which would open the symbol search over the menu. */
export const isTypeaheadKey = e => typeof e.key === "string" && e.key.length === 1 && e.key !== " "
  && !e.ctrlKey && !e.altKey && !e.metaKey;
