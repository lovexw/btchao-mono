/* Display only. Export and cursor access always use the complete, ordered table.
   The x axis is observation number, so a weekend or a holiday adds no invented bars. */
const num = v => v == null || v === "" ? null : Number(v);
const fmt = n => n == null ? "—" : n.toLocaleString(undefined, { maximumSignificantDigits:8 });

/** Keep extremes in their original order within each screen bucket. A missing value
    always breaks the path, even when many observations share a pixel. */
export function plotData(rows, col, buckets = 700){
  const points = [];
  let min = Infinity, max = -Infinity, start = true, pending = null;
  const flush = () => {
    if(!pending) return;
    const { first, last, low, high } = pending;
    for(const i of new Set([first, Math.min(low,high), Math.max(low,high), last])){
      points.push({i, v:num(rows[i][col]), start});
      start = false;
    }
    pending = null;
  };
  for(let i=0; i<rows.length; i++){
    const v = num(rows[i][col]);
    if(!Number.isFinite(v)){ flush(); start = true; continue; }
    min = Math.min(min, v); max = Math.max(max, v);
    const k = Math.floor(i * buckets / rows.length);
    if(pending?.k !== k){ flush(); pending = { k, first:i, last:i, low:i, high:i }; }
    pending.last = i;
    if(v < Number(rows[pending.low][col])) pending.low = i;
    if(v > Number(rows[pending.high][col])) pending.high = i;
  }
  flush();
  const x = i => rows.length < 2 ? 500 : 1000*i/(rows.length-1);
  const y = v => min === max ? 50 : 96-92*(v-min)/(max-min);
  const path = points.map(p => (p.start ? "M" : "L")+x(p.i).toFixed(2)+" "+y(p.v).toFixed(3)+(p.start ? "l0 0" : "")).join("");
  return { path, x, y, min:points.length ? min : null, max:points.length ? max : null };
}

function node(tag, cls, text){
  const e = document.createElement(tag);
  e.className = cls;
  if(text != null) e.textContent = text;
  return e;
}

export function renderPlot(work, table, col){
  const rows = table.rows, label = table.header[col].replaceAll("_"," ");
  const data = plotData(rows,col);
  const plot = node("div", "dx-plot num");
  if(!data.path){
    work.replaceChildren(node("div","dx-empty","No values for this column in the selected dates."));
    return;
  }
  const head = node("div", "dx-line dx-readout");
  const stamp = node("span",""), value = node("strong","");
  head.append(stamp, value);
  const pad = node("div","dx-canvas");
  const svg = document.createElementNS("http://www.w3.org/2000/svg","svg");
  svg.setAttribute("viewBox","0 0 1000 100");
  svg.setAttribute("aria-hidden","true");
  svg.setAttribute("preserveAspectRatio","none");
  const line = document.createElementNS(svg.namespaceURI,"path");
  line.setAttribute("d",data.path);
  line.setAttribute("vector-effect","non-scaling-stroke");
  svg.append(line);
  const cursor = node("div","dx-cursor"), point = node("span","dx-point");
  cursor.append(point);
  const slider = node("input","dx-slider");
  slider.type = "range"; slider.min = "0"; slider.max = String(rows.length-1);
  slider.value = slider.max;
  slider.setAttribute("aria-label",label+" by observation, oldest to newest. Use arrow keys to inspect values.");
  const read = () => {
    const i = Number(slider.value), row = rows[i], n = num(row[col]);
    cursor.style.left = data.x(i)/10+"%";
    point.hidden = n == null;
    if(!point.hidden) point.style.top = data.y(n)+"%";
    value.textContent = row[col] || "Missing";
    stamp.textContent = row[0];
    slider.setAttribute("aria-valuetext",row[0]+", "+label+" "+value.textContent);
  };
  slider.addEventListener("input",read);
  slider.addEventListener("pointermove",e => {
    if(e.pointerType !== "mouse" || e.buttons) return;
    const rect = slider.getBoundingClientRect();
    slider.value = String(Math.round((e.clientX - rect.left)/rect.width*(rows.length-1)));
    read();
  });
  pad.append(svg,cursor,slider);
  const scale = node("div","dx-axis");
  scale.append(node("span","",fmt(data.max)),node("span","",fmt(data.min)));
  const dates = node("div","dx-line dx-axis-dates");
  dates.append(node("span","",rows[0][0]),node("span","",rows.at(-1)[0]));
  plot.append(head,pad,scale,dates);
  work.replaceChildren(plot);
  read();
}
