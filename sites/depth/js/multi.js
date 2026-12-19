// Multi-exchange spot orderbook snapshot panel (reads same-origin data/multi/latest.json).
const URL_LATEST = new URL('../data/multi/latest.json', import.meta.url);

const money = x => {
  if (x == null || !Number.isFinite(x)) return '—';
  if (x >= 1e8) return '$' + (x / 1e8).toFixed(2) + ' 亿';
  if (x >= 1e4) return '$' + Math.round(x / 1e4).toLocaleString('en-US') + ' 万';
  return '$' + Math.round(x).toLocaleString('en-US');
};
const usd0 = x => '$' + Math.round(x).toLocaleString('en-US');
const price = x => {
  if (x == null) return '—';
  return '$' + x.toLocaleString('en-US', { maximumFractionDigits: 0 });
};
const pct = v => (v > 0 ? '+' : v < 0 ? '−' : '±') + Math.abs(v).toFixed(1) + '%';
const timeStr = t => {
  const d = new Date((t + 8 * 3600) * 1000);
  return d.toISOString().slice(5, 16).replace('T', ' ');
};

function biasOf(imb) {
  if (imb == null) return { text: '盘口均衡', tone: 'flat' };
  if (imb >= 58) return { text: '买盘明显更厚', tone: 'bid' };
  if (imb >= 52) return { text: '买盘略厚', tone: 'bid' };
  if (imb > 48) return { text: '买卖大致均衡', tone: 'flat' };
  if (imb > 42) return { text: '卖盘略厚', tone: 'ask' };
  return { text: '卖盘明显更厚', tone: 'ask' };
}

export async function initMulti() {
  const host = document.getElementById('multi');
  if (!host) return;
  let data;
  try {
    const res = await fetch(URL_LATEST, { cache: 'no-store', credentials: 'omit', mode: 'same-origin', signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    data = await res.json();
  } catch (err) {
    console.warn('multi snapshot unavailable', err);
    host.hidden = true;
    return;
  }
  const venues = (data.venues || []).filter(v => v.w && v.w['005']);
  if (!venues.length) { host.hidden = true; return; }

  const core = venues.filter(v => v.w['005'].full[0] && v.w['005'].full[1]);
  const use = core.length >= 2 ? core : venues;
  const totB = use.reduce((s, v) => s + v.w['005'].b, 0);
  const totA = use.reduce((s, v) => s + v.w['005'].a, 0);
  const imb = totB + totA > 0 ? (100 * totB / (totB + totA)) : null;
  const bias = biasOf(imb);
  const avgMid = use.reduce((s, v) => s + v.mid, 0) / use.length;
  const span = Math.round(avgMid * (data.windows?.['005'] ?? 0.0005));
  const bidCount = use.filter(v => v.w['005'].imb != null && v.w['005'].imb > 50).length;
  const skippedNames = Object.keys(data.skipped || {}).map(k => ({ bybit: 'Bybit', coinbase: 'Coinbase', binance: 'Binance', okx: 'OKX', kraken: 'Kraken', bitget: 'Bitget' }[k] || k));

  host.hidden = false;
  host.innerHTML = `
    <div class="section-head">
      <h2>多所盘口快照 <span class="tag">现货 · 每小时</span></h2>
      <p id="multiMeta"></p>
    </div>
    <div class="multi-summary" id="multiSummary"></div>
    <div class="multi-list" id="multiRows"></div>
    <p class="multi-note" id="multiNote"></p>`;

  document.getElementById('multiMeta').textContent =
    `${timeStr(data.generated)} GMT+8 更新 · ${venues.length} 家交易所公开订单簿直读` +
    (skippedNames.length ? ` · 本次未返回：${skippedNames.join('、')}` : '');

  document.getElementById('multiSummary').innerHTML =
    `<em class="zone-pill ${bias.tone}">${bias.text}</em>` +
    `<span>核心窗口内买盘 <b class="bid">${money(totB)}</b>、卖盘 <b class="ask">${money(totA)}</b>，买盘占比 <b>${imb == null ? '—' : imb.toFixed(1) + '%'}</b></span>` +
    `<span class="multi-count">${bidCount} / ${use.length} 家买盘占优</span>`;

  const rowsEl = document.getElementById('multiRows');
  rowsEl.innerHTML = venues.map(v => {
    const w = v.w['005'];
    const share = (w.b + w.a) > 0 ? 100 * w.b / (w.b + w.a) : 50;
    const tone = w.imb == null ? 'flat' : w.imb > 52 ? 'bid' : w.imb < 48 ? 'ask' : 'flat';
    const full = w.full[0] && w.full[1];
    return `<div class="mv-row ${tone}">
      <div class="mv-name"><b>${v.name}</b><small>${v.pair}${full ? '' : ' · 盘口覆盖不足'}</small></div>
      <div class="mv-depth">
        <div class="mv-bar" aria-hidden="true"><i class="mv-bid" style="width:${share.toFixed(1)}%"></i><i class="mv-ask" style="width:${(100 - share).toFixed(1)}%"></i></div>
        <div class="mv-nums"><span class="bid">买 ${money(w.b)}</span><span class="ask">卖 ${money(w.a)}</span></div>
      </div>
      <div class="mv-imb"><b>${w.imb == null ? '—' : w.imb.toFixed(1) + '%'}</b><small>买盘占比</small></div>
      <div class="mv-wall bid"><small>最大买单档</small><b>${price(v.bidWall?.p)}</b><span>${v.bidWall ? money(v.bidWall.usd) : '—'}</span></div>
      <div class="mv-wall ask"><small>最大卖单档</small><b>${price(v.askWall?.p)}</b><span>${v.askWall ? money(v.askWall.usd) : '—'}</span></div>
    </div>`;
  }).join('');

  document.getElementById('multiNote').textContent =
    `口径：取各所公开现货订单簿，按中间价 ±${((data.windows?.['005'] ?? 0.0005) * 100).toFixed(2)}%（约 ±$${span}）统计买卖挂单名义金额；` +
    `最大挂单档取 ±${((data.wallRange ?? 0.02) * 100).toFixed(0)}% 内单一价位金额。USDT 与 USD 按 1:1 估算。` +
    `各所接口返回深度不同（Bitget 约 ±0.1%、OKX 约 ±0.3%、Kraken/Binance 约 ±2% 以上），仅核心窗口内各所完整覆盖。`;
}
