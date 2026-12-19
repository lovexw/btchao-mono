import { HOUR, date, rangeLabel, num, usd, level } from './format.js';
import { strength, pressureZone } from './metrics.js';

const fmtBig = x => {
  if (x == null || !Number.isFinite(x)) return '—';
  if (x >= 1e8) return '$' + num(x / 1e8) + ' 亿';
  if (x >= 1e4) return '$' + num(x / 1e4) + ' 万';
  return '$' + num(x);
};
const fmtWall = x => (x ? '$' + usd(x.amount) : '—');
const wallLevel = w => (w ? '$' + usd(w.lo) + '–' + usd(w.hi) : '—');

function zoneOf(score) {
  if (score == null || !Number.isFinite(score)) return { title: '盘口覆盖不足，暂不评分', tone: 'na' };
  if (score >= 60) return { title: '买盘明显占优', tone: 'bid' };
  if (score >= 55) return { title: '买盘占优', tone: 'bid' };
  if (score >= 52) return { title: '买盘略占优', tone: 'bidsoft' };
  if (score > 48) return { title: '买卖盘大致均衡', tone: 'flat' };
  if (score > 45) return { title: '卖盘略占优', tone: 'asksoft' };
  if (score > 40) return { title: '卖盘占优', tone: 'ask' };
  return { title: '卖盘明显占优', tone: 'ask' };
}

const signed = (v, digits = 1) => (v > 0 ? '+' : v < 0 ? '−' : '±') + Math.abs(v).toFixed(digits);

export function initSummary(DATA) {
  const host = document.getElementById('summary');
  if (!host) return;
  const $ = id => document.getElementById(id);
  const rows = DATA.rows, lows = DATA.lows;

  host.innerHTML = `
    <div class="hero-main">
      <p class="hero-kicker">所选小时盘口速览<span id="smTime"></span></p>
      <h1 class="hero-headline" id="smHeadline">正在读取盘口…</h1>
      <p class="hero-sub" id="smSub"></p>
      <div class="hero-meter" aria-label="买卖强弱指数">
        <div class="hero-track"><span class="hero-zone-fill" id="smFill"></span><span class="hero-mid"></span><span class="hero-dot" id="smDot"></span></div>
        <div class="hero-scale"><span>0 · 卖盘极厚</span><span>50 · 均衡</span><span>100 · 买盘极厚</span></div>
        <p class="hero-delta" id="smDelta"></p>
      </div>
      <p class="hero-note">强弱指数 = 估计买单 ÷（买单 + 卖单），取各所收盘价上下 5% 内等距配对的可比挂单。只反映盘口挂单，不代表涨跌概率。</p>
    </div>
    <div class="hero-cards">
      <div class="hero-card bid">
        <span class="hc-label">最大买单墙 · 两所合计</span>
        <b class="hc-value" id="smBidWall">—</b>
        <small id="smBidWallNote"></small>
      </div>
      <div class="hero-card ask">
        <span class="hc-label">最大卖单墙 · 两所合计</span>
        <b class="hc-value" id="smAskWall">—</b>
        <small id="smAskWallNote"></small>
      </div>
      <div class="hero-card price">
        <span class="hc-label">Binance 小时收盘</span>
        <b class="hc-value" id="smClose">—</b>
        <small id="smCloseNote"></small>
      </div>
    </div>`;

  function render(t) {
    const row = rows.find(r => r.t === t) || rows[rows.length - 1];
    if (!row) return;
    const s = strength(row, 'all');
    const score = s.score;
    const zone = zoneOf(score);
    const prior = h => {
      const p = rows.find(r => r.t === row.t - h * HOUR);
      return p ? strength(p, 'all') : null;
    };
    const p4 = prior(4), p24 = prior(24);

    $('smTime').textContent = date(row.t) + ' ' + rangeLabel(row.t) + ' GMT+8';
    host.dataset.tone = zone.tone;

    if (score == null) {
      $('smHeadline').textContent = zone.title;
      $('smSub').textContent = '该小时双侧可比挂单不足，暂不计算强弱指数。';
      $('smDot').style.left = '50%';
      $('smFill').style.width = '50%';
    } else {
      const diff = s.sell > 0 ? s.buy / s.sell : Infinity;
      const bias = diff >= 1
        ? '买单比卖单多 ' + Math.round((diff - 1) * 100) + '%'
        : '卖单比买单多 ' + Math.round((1 / diff - 1) * 100) + '%';
      $('smHeadline').innerHTML = `<em class="zone-pill">${zone.title}</em> <span class="hero-bias">${bias}</span>`;
      $('smSub').textContent = `下方 5% 估计买单 ${fmtBig(s.buy)}，上方估计卖单 ${fmtBig(s.sell)} · 强弱指数 ${score.toFixed(1)}`;
      $('smDot').style.left = Math.max(0, Math.min(100, score)) + '%';
      $('smFill').style.width = Math.max(0, Math.min(100, score)) + '%';
      const parts = [];
      if (p4?.score != null) {
        const d = score - p4.score;
        parts.push('较 4 小时前 ' + signed(d) + (d > 0 ? '（买盘增强）' : d < 0 ? '（买盘减弱）' : ''));
      }
      if (p24?.score != null) {
        const d = score - p24.score;
        parts.push('24 小时前 ' + signed(d));
      }
      $('smDelta').textContent = parts.join(' · ') || '更早的小时缺少可比数据';
    }

    const bw = pressureZone(row, 0, 1, lows), aw = pressureZone(row, 2, 1, lows);
    $('smBidWall').textContent = wallLevel(bw);
    $('smBidWallNote').textContent = bw ? `约 ${fmtBig(bw.amount)}${bw.partial ? ' · 部分可见，实为下限' : ' · 500 美元一档'}` : '暂无可见买单档';
    $('smAskWall').textContent = wallLevel(aw);
    $('smAskWallNote').textContent = aw ? `约 ${fmtBig(aw.amount)}${aw.partial ? ' · 部分可见，实为下限' : ' · 500 美元一档'}` : '暂无可见卖单档';

    const close = row.bo[3];
    $('smClose').textContent = '$' + num(close);
    const old = rows.find(r => r.t === row.t - 24 * HOUR);
    let note = 'Coinbase 收盘 $' + num(row.co[3]);
    if (old) {
      const pct = (close / old.bo[3] - 1) * 100;
      const dir = pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat';
      note = `<span class="chg ${dir}">24h ${pct > 0 ? '+' : pct < 0 ? '−' : '±'}${Math.abs(pct).toFixed(1)}%</span> · ` + note;
    }
    $('smCloseNote').innerHTML = note;
  }

  document.addEventListener('depth:hour', e => render(e.detail.t));
  render(rows[rows.length - 1].t);
}
