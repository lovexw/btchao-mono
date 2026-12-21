import test from 'node:test';
import assert from 'node:assert/strict';
import { ENDPOINT, RECENT, loadSnapshot, parseBatch, mergeBatch, nextTen } from '../js/data.js';
import { SLOT, VENUES, rangeLabel, spanLabel } from '../js/format.js';
import { stats, rankValue, samePriceChange, depthRanks, strength, pressureZone } from '../js/metrics.js';

const MS = 600000;
const start = Date.UTC(2024, 0, 1, 15, 50);
const venues = ['binance','coinbase','okx','mexc','kraken','upbit'];
// 分站改为同源自采地址，测试直接跟随 data.js 的常量
const endpoint = ENDPOINT;
const recent = RECENT;
assert.equal(endpoint, '/ten/latest.json');
assert.equal(recent, '/ten/recent.json');

// Wire times are milliseconds. The dashboard uses UTC seconds and $500 bins.
function batch(samples = [10], at = start) {
  const rows = samples.map((n, j) => {
    const t = at + j * MS;
    if (n < 8) return [t, n, null, null];
    const markets = [40240,40200,40280,40210,40250,40220].map((mid,i) => [
      mid, 39000, 41500,
      [[39500, 100, 0], [40000, 50 + i, 70], [40500, 0, 200]],
      [.005, .01, .02, .02].map(span => [span, 30 * (i+1), 35])
    ]);
    return [t, n, [.01, markets.map(m => m[4][1].slice(1))], markets];
  });
  return {version:1, interval:MS, step:500, venues:[...venues], start:at, end:at+rows.length*MS, rows};
}

test('closed ten-minute windows, six-venue median, mixed bins and GMT+8 midnight', () => {
  const data = mergeBatch(null, parseBatch(batch([8,7,10,0])));
  assert.equal(SLOT, 600);
  assert.deepEqual(VENUES, venues);
  assert.deepEqual(data.rows.map(r => r.t), [start/1000, start/1000+1200]);
  assert.equal(data.target, start/1000+1800);
  assert.equal(data.end, data.target+SLOT);
  assert.equal(rangeLabel(data.rows[0].t), '23:50–次日 00:00');
  assert.equal(spanLabel(1/6), '10 分钟');
  const [r] = data.rows;
  assert.equal(r.n, 8);
  assert.equal(r.mid, 40230);
  assert.deepEqual(r.markets.map(m => m.id), venues);
  assert.deepEqual(data.lows, [39000,39500,40000,40500,41000]);
  assert.deepEqual(r.grid[2], [315,0,420,6,6]);
  assert.deepEqual(r.grid[0], [0,0,0,6,6]);
  const z = stats(r,39500,40500);
  assert.deepEqual(z.side, [915,0,420]);
  assert.equal(z.all, 1335);
  assert.deepEqual(z.perVenue[5], [155,0,70]);
  assert.equal(z.fullCount, 6);
  assert.ok(stats(r,41500,42000).reason);
  assert.deepEqual(pressureZone(r,0,3,data.lows),
    {lo:39500,hi:40500,peak:39500,amount:600,partial:false});
  assert.equal(pressureZone(r,2,1,data.lows).peak, 40500);
});

test('invalid schemas, unfinished periods, malformed coverage and duplicate price bins fail closed', () => {
  const invalid = [
    q => q.version++, q => q.interval=3600000, q => q.step=10,
    q => q.venues.reverse(), q => q.venues.pop(), q => q.end++,
    q => q.rows[0][0]+=MS, q => q.rows[0][1]=7, q => q.rows[0][1]=11,
    q => q.rows[0][2][1].pop(), q => q.rows[0][3].pop(),
    q => q.rows[0][3][0][1]=40300, q => q.rows[0][3][1][3][0][1]=-1,
    q => q.rows[0][3][2][3][0][0]=39510, q => q.rows[0][3][3][3][0][0]=41500,
    q => q.rows[0][3][4][3].push([40000,2,3]), q => q.rows[0][3][5][4][0][0]=.006,
    q => q.rows[0][3][5][4][1][1]=Infinity
  ];
  for (const mutate of invalid) {
    const q = batch();
    mutate(q);
    assert.throws(() => parseBatch(q), /Invalid ten-minute depth/, String(mutate));
  }
  assert.throws(() => parseBatch(batch([10], Math.ceil(Date.now()/MS)*MS)));
  assert.throws(() => parseBatch(batch(Array(1009).fill(0))));
  assert.throws(() => mergeBatch(null, parseBatch(batch([0,7]))));
});

test('rolling seven days expire by time, overlapping corrections replace old rows, grid follows prices', () => {
  const original = mergeBatch(null, parseBatch(batch([10,8,9])));
  const correction = batch([0,10], start+2*MS);
  correction.rows[1][3][0][1] = 38800;
  correction.rows[1][3][0][3].push([38500,10,0]);
  const next = mergeBatch(original, parseBatch(correction));
  assert.deepEqual(next.rows.map(r=>r.t), [0,1,3].map(i=>start/1000+i*SLOT));
  assert.equal(next.lows[0], 38500);
  assert.equal(next.rows[0].grid[0], null);
  assert.deepEqual(next.rows.at(-1).grid[0], [10,0,0,0,1]);
  assert.equal(mergeBatch(next, parseBatch(batch())), null);
  const later = mergeBatch(next, parseBatch(batch([10],start+1008*MS)));
  assert.deepEqual(later.rows.map(r=>r.t), [1,3,1008].map(i=>start/1000+i*SLOT));
});

test('six-venue pressure weights amounts, requires common depth and handles missing tiers', () => {
  const [row] = parseBatch(batch()).rows;
  assert.deepEqual(strength(row), {score:75,buy:630,sell:210,pairs:6,total:6,span:.01});
  assert.equal(strength(row,'upbit').buy, 180);
  assert.equal(strength(row,'all',5).span, .02);
  row.markets[2].extra[1][0] = .009;
  assert.equal(strength(row).score, null);
  row.markets[2].extra[1] = null;
  assert.equal(strength(row).score, null);
  assert.equal(strength(row,'binance').pairs, 1);
  assert.equal(strength(undefined).score, null);
});

test('changes compare equal coverage only, retaining valid zeros and both sides of a mixed bin', () => {
  const q = batch([9,10]);
  const [, , , markets] = q.rows[1];
  markets[0][3][1] = [40000,0,100];
  markets[5][1] = 39900;
  markets[5][3][0][1] = 10;
  const {rows:[before,now]} = parseBatch(q);
  assert.equal(rankValue(now,39000,0,'upbit'), null);
  assert.deepEqual(rankValue(now,40000,0,'binance'), {value:0,partial:false});
  assert.equal(samePriceChange(now,before,40000,0,'all',false).delta, -50);
  assert.equal(samePriceChange(now,before,40000,2,'all',false).delta, 30);
  assert.equal(samePriceChange(now,before,39500,0,'all',false), null);
  const shared = samePriceChange(now,before,39500,0,'all',true);
  assert.equal(shared.partial, true);
  assert.deepEqual([shared.prev,shared.now,shared.delta], [500,500,0]);
  assert.equal(samePriceChange(now,before,39500,0,'upbit',true), null);
  const z = stats(now,39500,40000);
  assert.equal(z.fullCount, 5);
  assert.equal(z.seen, 6);
  assert.equal(z.all, 510);
});

test('ranking uses elapsed time and a missing window breaks wall duration', () => {
  const q = batch([9,7,10,8]);
  q.rows[3][3][0][3][0][1] = 140;
  const {rows,lows} = mergeBatch(null,parseBatch(q));
  const earlier = depthRanks(rows,lows,1,1/6,0,'all',550);
  assert.equal(earlier.hasBase,false);
  assert.equal(earlier.walls[0].hours,1);
  assert.equal(earlier.walls[0].limited,true);
  const current = depthRanks(rows,lows,2,1/6,0,'all',550);
  assert.equal(current.up[0].delta,40);
  assert.equal(current.walls[0].hours,2);
});

test('refresh reads the same-origin snapshot and recent files, appends deltas and preserves the last valid data on errors', async t => {
  t.mock.method(Date,'now',()=>start+5*MS);
  const replies = [batch(),batch([8,0],start+MS),batch([],start+3*MS),batch([9],start+3*MS),null];
  replies[3].rows[0][3].pop();
  const calls=[];
  t.mock.method(globalThis,'fetch',async (url,opts) => {
    calls.push(String(url));
    assert.equal(opts.credentials,'omit');
    assert.equal(opts.cache,'no-store');
    assert.equal(opts.redirect,'error');
    const q = replies.shift();
    return q ? Response.json(q) : new Response(null,{status:503});
  });
  const first = await loadSnapshot();
  const next = await nextTen(first);
  assert.deepEqual(next.rows.map(r=>r.t), [start/1000,start/1000+SLOT]);
  assert.equal(next.end, start/1000+3*SLOT);
  assert.equal(await nextTen(next), null);
  await assert.rejects(nextTen(next));
  await assert.rejects(nextTen(next));
  assert.equal(next.rows.length, 2);
  assert.deepEqual(calls, [endpoint, recent, recent, recent, recent]);
});
