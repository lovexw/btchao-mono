import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { loadSnapshot, checkManifest, readPart, snapshot } from '../js/data.js';
import { strength, samePriceChange } from '../js/metrics.js';

const root = new URL('../data/', import.meta.url);
const manifestURL = new URL('manifest.json', root);
const manifest = JSON.parse(readFileSync(manifestURL, 'utf8'));

test('offline archive loads in order, reuses valid cached parts and replaces damaged bytes', async t => {
  const cache = new Map();
  const storage = {
    match: async url => cache.has(url.href) ? new Response(cache.get(url.href)) : undefined,
    put: async (url, res) => cache.set(url.href, await res.arrayBuffer()),
    delete: async url => cache.delete(url.href)
  };
  const original = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: { open: async () => storage } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'caches', original);
    else delete globalThis.caches;
  });
  const calls = [];
  const parts = manifest.parts.slice(0, -1);
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (url.href === manifestURL.href) {
      assert.equal(opts.cache, 'no-store');
      return Response.json({ ...manifest, parts });
    }
    assert.ok(url.href.startsWith(root.href + 'hours/'));
    calls.push(url.href);
    return new Response(readFileSync(url));
  });
  const first = await loadSnapshot();
  assert.equal(calls.length, parts.length);
  assert.equal(cache.size, parts.length);
  const oldPart = calls[0];
  parts.push(manifest.parts.at(-1));
  const { rows, target, generated } = await loadSnapshot();
  assert.equal(rows.length, first.rows.length + parts.at(-1).count);
  assert.ok(rows.length >= 301);
  assert.equal(target, rows.at(-1).t);
  assert.ok(target + 3600 <= generated);
  for (const [i, row] of rows.entries()) {
    assert.equal(row.t, parts[0].start + i * 3600);
    for (const cell of row.grid) {
      if (!cell) continue;
      const [bid, unknown, ask, binance, coinbase] = cell;
      assert.ok(Math.abs(bid + unknown + ask - binance - coinbase) < 1e-4);
    }
  }
  assert.equal(calls.length, parts.length);
  assert.equal(new Set(calls).size, parts.length);
  await loadSnapshot();
  assert.equal(calls.length, parts.length);
  cache.set(oldPart, 'corrupt');
  await loadSnapshot();
  assert.deepEqual(calls.slice(parts.length), [oldPart]);
  assert.ok(cache.get(oldPart) instanceof ArrayBuffer);
});

test('invalid manifest, altered data and mismatched hours are rejected', async t => {
  const part = manifest.parts[0];
  const bad = { ...part, start: part.start + (part.count + 1) * 3600 };
  for (const parts of [[], [part, part], [part, bad], [{ ...part, count: 25 }]]) {
    assert.throws(() => checkManifest({ ...manifest, parts }));
  }
  const end = part.start + part.count * 3600;
  assert.throws(() => checkManifest({ ...manifest, generated: end - 1, parts: [part] }), /Incomplete/);
  const bytes = JSON.stringify([{ t: part.start + 3600 }]);
  t.mock.method(globalThis, 'fetch', async () => new Response(bytes));
  await assert.rejects(readPart(part), /integrity/);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  await assert.rejects(readPart({ ...part, count: 1, sha256 }), /Hour mismatch/);
});

// Fixed candle and symmetric coverage make the paired index independently calculable.
function sample(bid = 30, missing = 0) {
  const bytes = Buffer.alloc(401 * 8);
  for (let i = 0; i <= 400; i++) {
    const amount = i < missing ? NaN : i < 199 ? bid : i > 201 ? 10 : 5;
    bytes.writeDoubleLE(amount, i * 8);
  }
  const book = bytes.toString('base64');
  const candle = [40000, 40000, 40000, 40000];
  return { t: 3600, bo: candle, co: candle, depth: [[38000, book], [38000, book]] };
}

test('500-dollar bands preserve both venue totals and ambiguous levels', () => {
  const row = sample();
  const { lows } = snapshot([row], 7200);
  assert.deepEqual(row.grid[lows.indexOf(38000)], [3000, 0, 0, 1500, 1500, 50, 50]);
  assert.deepEqual(row.grid[lows.indexOf(40000)], [0, 20, 960, 490, 490, 50, 50]);
  assert.deepEqual(strength(row, 'all'), { score: 75, buy: 11940, sell: 3980, pairs: 398, total: 398 });
  assert.throws(() => snapshot([sample(-1)], 7200), /Invalid depth value/);
});

test('insufficient depth is missing, and partial changes require 45 shared levels per venue', () => {
  const thin = sample();
  thin.depth[1] = sample(30, 50).depth[1];
  const { lows } = snapshot([thin], 7200);
  assert.equal(thin.grid[lows.indexOf(38000)], null);
  assert.equal(strength(thin, 'all').score, null);
  assert.equal(strength(thin, 'binance').score, 75);
  const change = (missing, allow) => samePriceChange(sample(40, missing), sample(), 38000, 0, 'all', allow);
  assert.equal(change(5, false), null);
  assert.equal(change(6, true), null);
  const { now, prev, delta, partial } = change(5, true);
  assert.deepEqual([now, prev, delta, partial], [3600, 2700, 900, true]);
});
