/* ---------------- item 40: the command palette's matching (pure, no DOM) ----------------
   fuzzyScore(query, text, more): how well the words typed name `text` (a command's label), or the words in
   `more` (its group, its keywords) a little less well. Every word typed must match; 0 = no match.
   A word matches, from best to worst: the whole label, the label's start, the start of a word, the first
   letters of consecutive words ("tr" = "Total return"), any place inside a word (two letters or more), and an
   abbreviation, each letter either right after the one before it or at the start of a word ("bband" = Bollinger
   bands). The last one is a WEAK match: a ticker typed for a symbol ("AAPL") can abbreviate a command by
   accident, so the palette lists weak matches under the symbols and never runs one before the symbol search
   has answered. */

export const STRONG = 40;
const norm = s => String(s ?? "").toLowerCase();
const isWordChar = c => /[\p{L}\p{N}]/u.test(c);
/** The indexes at which a word starts in `s`. */
function starts(s){
  const out = [];
  for(let i = 0; i < s.length; i++) if(isWordChar(s[i]) && (i === 0 || !isWordChar(s[i - 1]))) out.push(i);
  return out;
}
/** "bband" in "bollinger bands": each letter right after the last one matched, or at a word's start. */
function abbreviates(q, s, at){
  const ok = new Set(at);
  const walk = (i, prev) => {
    if(i === q.length) return true;
    for(let j = prev + 1; j < s.length; j++){
      if(s[j] !== q[i] || !(j === prev + 1 && prev >= 0 || ok.has(j))) continue;
      if(walk(i + 1, j)) return true;
    }
    return false;
  };
  return walk(0, -1);
}
function wordScore(q, s){
  if(!q || !s) return 0;
  if(s === q) return 100;
  if(s.startsWith(q)) return 92;
  const at = starts(s);
  const w = at.findIndex(i => s.startsWith(q, i));
  if(w > 0) return 82 - Math.min(w, 6);
  if(q.length >= 2){
    const initials = at.map(i => s[i]).join("");
    if(initials.startsWith(q)) return 70;
    if(s.includes(q)) return q.length >= 3 ? 55 : 42;
    if(q.length <= 8 && abbreviates(q, s, at)) return 20;
  }
  return 0;
}
/** 0 (no match) to 100; under STRONG it is a weak match (the header). */
export function fuzzyScore(query, text, more = ""){
  const words = norm(query).split(/\s+/).filter(Boolean);
  if(!words.length) return 0;
  const label = norm(text).trim(), extra = norm(more).trim();
  const whole = words.length > 1 ? wordScore(words.join(" "), label) : 0;       // "log sc" = "Log scale"
  let sum = 0, weak = false;
  for(const w of words){
    const a = wordScore(w, label), b = extra ? wordScore(w, extra) : 0;
    const s = Math.max(a, b >= 70 ? b * 0.7 : 0);              // a keyword from its start only
    if(!s) return whole >= STRONG ? whole : 0;
    if(s < STRONG) weak = true;
    sum += s;
  }
  let score = sum / words.length;
  if(weak) score = Math.min(score, STRONG - 1);                // one word that only abbreviates: weak as a whole
  score = Math.max(score, whole);
  return Math.max(1, score - Math.min(label.length, 60) / 60);  // of two alike, the shorter label
}
