import { HOUR, NAMES, date, rangeLabel, num } from './format.js?v=53';
import { strength, pressureZone } from './metrics.js?v=53';

const fmtBig = x => {
  if (x == null || !Number.isFinite(x)) return '—';
  if (x >= 1e8) return '$' + num(x / 1e8) + ' 亿';
  if (x >= 1e4) return '$' + num(x / 1e4) + ' 万';
  return '$' + num(x);
};
export const signed = (v, d = 1) => { const r = Number(v.toFixed(d)); return (r > 0 ? '+' : r < 0 ? '−' : '±') + Math.abs(r).toFixed(d); };
const clamp = v => Math.max(0, Math.min(100, v));

// 强弱分档与措辞（50 为买卖均衡，60 以上买盘明显更厚）
export function zoneOf(score) {
  if (score == null || !Number.isFinite(score)) return { title: '盘口覆盖不足，暂不评分', tone: 'na' };
  if (score >= 60) return { title: '买盘明显占优', tone: 'bid' };
  if (score >= 55) return { title: '买盘占优', tone: 'bid' };
  if (score >= 52) return { title: '买盘略占优', tone: 'bidsoft' };
  if (score > 48) return { title: '买卖盘大致均衡', tone: 'flat' };
  if (score > 45) return { title: '卖盘略占优', tone: 'asksoft' };
  if (score > 40) return { title: '卖盘占优', tone: 'ask' };
  return { title: '卖盘明显占优', tone: 'ask' };
}

// 一句话说清多空差多少：以较少的一侧为基数，四舍五入到整数百分比
export function biasText(buy, sell) {
  if (!(buy > 0) && !(sell > 0)) return '暂无可见挂单';
  if (!(sell > 0)) return '只有买单，卖单未见挂单';
  if (!(buy > 0)) return '只有卖单，买单未见挂单';
  if (buy >= sell) return '买单比卖单多 ' + Math.round((buy / sell - 1) * 100) + '%';
  return '卖单比买单多 ' + Math.round((sell / buy - 1) * 100) + '%';
}

export function initSummary(DATA) {
  const host = document.getElementById('summary');
  if (!host) return;
  const $ = id => document.getElementById(id);
  const rows = DATA.rows, lows = DATA.lows;

  host.innerHTML = `
    <div class="hero-main">
      <p class="hero-kicker">所选时段盘口速览<span id="smTime"></span></p>
      <h2 class="hero-headline" id="smHeadline">正在读取盘口…</h2>
      <p class="hero-sub" id="smSub"></p>
      <div class="hero-meter" aria-label="买卖强弱指数，0 到 100，50 为均衡">
        <div class="hero-track"><span class="hero-zone-fill" id="smFill"></span><span class="hero-mid"></span><span class="hero-dot" id="smDot"></span></div>
        <div class="hero-scale"><span>0 · 卖盘极厚</span><span>50 · 均衡</span><span>100 · 买盘极厚</span></div>
      </div>
      <div class="hero-deltas" id="smDeltas"></div>
      <p class="hero-note">强弱指数 = 买单金额 ÷ 买卖挂单合计，按六所中间价上下最多 1% 的共同可见范围统计。只反映盘口挂单，不代表上涨概率。</p>
    </div>
    <div class="hero-cards">
      <div class="hero-card bid">
        <span class="hc-label">最大买单墙 · 六所单档</span>
        <b class="hc-value" id="smBidWall">—</b>
        <small id="smBidNote"></small>
      </div>
      <div class="hero-card ask">
        <span class="hc-label">最大卖单墙 · 六所单档</span>
        <b class="hc-value" id="smAskWall">—</b>
        <small id="smAskNote"></small>
      </div>
      <div class="hero-card price">
        <span class="hc-label">六所中间价中位数</span>
        <b class="hc-value" id="smMid">—</b>
        <small id="smMidNote"></small>
      </div>
      <div class="hero-card stat">
        <span class="hc-label">同步样本</span>
        <b class="hc-value" id="smSample">—</b>
        <small id="smSampleNote"></small>
      </div>
    </div>
    <div class="hero-venues" id="smVenues" aria-label="各所中间价与强弱指数"></div>`;

  function priorScore(row, hours) {
    const p = rows.find(r => r.t === row.t - Math.round(hours * HOUR));
    return p ? strength(p, 'all', 1) : null;
  }

  function render(t) {
    const row = rows.find(r => r.t === t) || rows[rows.length - 1];
    if (!row) return;
    const s = strength(row, 'all', 1);
    const score = s.score;
    const zone = zoneOf(score);

    $('smTime').textContent = date(row.t) + ' ' + rangeLabel(row.t) + ' GMT+8';
    host.dataset.tone = zone.tone;

    if (score == null) {
      $('smHeadline').innerHTML = `<em class="zone-pill">${zone.title}</em>`;
      $('smSub').textContent = `本段六所共同可见的挂单不足（同步样本 ${row.n}/10），暂不计算强弱指数。`;
      $('smDot').style.left = '50%';
      $('smFill').style.width = '50%';
      $('smDeltas').innerHTML = '';
    } else {
      const bias = biasText(s.buy, s.sell);
      $('smHeadline').innerHTML = `<em class="zone-pill">${zone.title}</em> <span class="hero-bias">${bias} · 强弱指数 ${score.toFixed(1)}</span>`;
      const spanTxt = s.span != null ? `，共同可见范围 ±${(s.span * 100).toFixed(1)}%` : '';
      $('smSub').textContent = `买单 ${fmtBig(s.buy)} · 卖单 ${fmtBig(s.sell)}${spanTxt}`;
      $('smDot').style.left = clamp(score) + '%';
      $('smFill').style.width = clamp(score) + '%';

      const items = [];
      for (const [label, hours] of [['10 分钟前', 1 / 6], ['1 小时前', 1], ['4 小时前', 4], ['24 小时前', 24]]) {
        const p = priorScore(row, hours);
        if (p?.score == null || p.span !== s.span) continue;
        const d = score - p.score;
        items.push(`<span class="hd-item"><i>${label}</i><b>${signed(d)}</b></span>`);
      }
      $('smDeltas').innerHTML = items.length
        ? `<span class="hd-lead">强弱较此前</span>${items.join('')}`
        : '<span class="hd-lead">更早时段缺少可比数据</span>';
    }

    const bw = pressureZone(row, 0, 1, lows), aw = pressureZone(row, 2, 1, lows);
    const wall = (w, side) => {
      if (!w) return ['—', `暂无可见${side}单档`];
      return ['$' + w.lo.toLocaleString('en-US') + '–' + (w.hi).toLocaleString('en-US'),
        `${fmtBig(w.amount)}${w.partial ? ' 可见下限' : ''} · 六所合计`];
    };
    const [bwTxt, bwNote] = wall(bw, '买'), [awTxt, awNote] = wall(aw, '卖');
    $('smBidWall').textContent = bwTxt; $('smBidNote').textContent = bwNote;
    $('smAskWall').textContent = awTxt; $('smAskNote').textContent = awNote;

    $('smMid').textContent = '$' + num(row.mid);
    const old = rows.find(r => r.t === row.t - 24 * HOUR);
    if (old) {
      const pct = (row.mid / old.mid - 1) * 100;
      const dir = pct > 0.005 ? 'up' : pct < -0.005 ? 'down' : 'flat';
      $('smMidNote').innerHTML = `<span class="chg ${dir}">24h ${pct > 0 ? '+' : pct < 0 ? '−' : '±'}${Math.abs(pct).toFixed(1)}%</span> · 对比 24 小时前`;
    } else {
      $('smMidNote').textContent = '对比 24 小时前暂无数据';
    }

    $('smSample').textContent = row.n + '/10';
    $('smSampleNote').textContent = row.n >= 8 ? '六所同步采样次数' : '样本偏少';

    $('smVenues').innerHTML = row.markets.map((m, i) => {
      const vs = strength(row, m.id);
      const sc = vs.score;
      const tone = sc == null ? 'na' : sc > 50.5 ? 'bid' : sc < 49.5 ? 'ask' : 'flat';
      const scoreTxt = sc == null ? '—' : sc.toFixed(1);
      return `<div class="hv-item" data-tone="${tone}" title="${m.id} 中间价 $${num(m.mid)}，强弱指数 ${scoreTxt}">
        <span class="hv-name">${NAMES[i]}</span>
        <b class="hv-score">${scoreTxt}</b>
        <span class="hv-mid">$${num(m.mid)}</span>
        <span class="hv-bar"><i style="width:${sc == null ? 0 : clamp(sc)}%"></i></span>
      </div>`;
    }).join('');
  }

  document.addEventListener('depth:slot', e => render(e.detail.t));
  render(rows[rows.length - 1].t);
}
