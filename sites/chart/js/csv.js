/** Shared CSV reader. Portfolio files retain the forgiving broker import behavior.
    The data explorer enforces file limits and refuses ambiguous quoting. */
export function parseCsv(text, limits = null){
  let s = String(text ?? "");
  if(s.charCodeAt(0) === 0xFEFF) s = s.slice(1);
  const sample = (limits ? s.slice(0, 32768) : s).split(/\r?\n/).filter(l => l.trim()).slice(0, 10).join("\n");
  const count = ch => { let n = 0, q = false; for(const c of sample){ if(c === '"') q = !q; else if(!q && c === ch) n++; } return n; };
  const delim = [",", ";", "\t"].map(ch => [ch, count(ch)]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [], cell = "", q = false, ended = false, cells = 0;
  function push(){
    if(limits && cell.length > limits.length) throw Error("A field is too long. Check the file format.");
    if(limits && (row.length >= limits.cols || ++cells > limits.cells)) throw Error("Too many columns or cells. Try a smaller selection.");
    row.push(cell.trim()); cell = ""; ended = false;
  }
  function finish(){
    push();
    if(row.some(x => x !== "")){
      if(limits && rows.length >= limits.rows) throw Error("Too many records. Try a shorter date range.");
      rows.push(row);
    }
    row = [];
  }
  for(let i = 0; i < s.length; i++){
    const c = s[i];
    if(limits && cell.length > limits.length) throw Error("A field is too long. Check the file format.");
    if(q){
      if(c === '"'){
        if(s[i + 1] === '"'){ cell += '"'; i++; }
        else { q = false; ended = true; }
      }else cell += c;
      continue;
    }
    if(c === delim){ push(); continue; }
    if(c === "\n" || c === "\r"){
      if(c === "\r" && s[i + 1] === "\n") i++;
      finish();
      continue;
    }
    if(limits && ended && c.trim()) throw Error("Unexpected text after a closing quote.");
    if(c === '"'){
      if(cell.trim() === ""){ q = true; cell = ""; continue; }
      if(limits) throw Error("Unexpected quote inside a field.");
    }
    cell += c;
  }
  if(limits && q) throw Error("A quoted field is missing its closing quote.");
  // A final line ending already finished its record. Don't count a phantom cell
  // against the limit. A trailing delimiter still contributes an empty value.
  if(row.length || cell.length || ended) finish();
  return rows;
}
