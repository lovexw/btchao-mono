import { series } from './metrics.js';

const HOUR = 3600;
const ROOT = new URL('../data/', import.meta.url);

function check(ok, message) {
  if (!ok) throw new Error(message);
}

export function checkManifest(manifest) {
  const { format, generated, parts } = manifest;
  check(format === 1 && Number.isSafeInteger(generated) && Array.isArray(parts) && parts.length, 'Invalid manifest');
  let next;
  for (const {start, count, sha256} of parts) {
    check(Number.isSafeInteger(start) && start > 0 && start % HOUR === 0 &&
      (next === undefined || start === next) && Number.isInteger(count) && count > 0 && count <= 24 &&
      typeof sha256 === 'string' && /^[0-9a-f]{64}$/.test(sha256), 'Invalid or discontinuous hour range');
    next = start + count * HOUR;
  }
  check(next <= generated, 'Incomplete hour');
}

function aggregate(row) {
  const levels = new Map();
  check(Array.isArray(row.depth) && row.depth.length === 2, 'Expected both exchanges');
  for (const [venue, entry] of row.depth.entries()) {
    const [open, high, low, close] = venue ? row.co : row.bo;
    check([open,high,low,close].every(Number.isFinite) && low > 0 &&
      low <= Math.min(open, close) && high >= Math.max(open, close), 'Invalid candle');
    const start = entry[0], book = series(entry);
    check(Number.isInteger(start) && start > 0 && start % 10 === 0 &&
      book.byteLength % 8 === 0 && book.byteLength <= 128000 && start < low &&
      high < start + (book.byteLength/8 - 1)*10 && start + (book.byteLength/8 - 1)*10 <= 1e7, 'Invalid depth');
    for (let offset=0; offset<book.byteLength; offset+=8) {
      const amount = book.getFloat64(offset, true);
      if (Number.isNaN(amount)) continue;
      check(amount >= 0 && amount < 1e13, 'Invalid depth value');
      const price = start + (offset/8)*10;
      const band = price - price % 500;
      if (!levels.has(band)) levels.set(band, [[0,0,0,0], [0,0,0,0]]);
      const side = levels.get(band)[venue];
      side[price+10 < low ? 0 : price-10 > high ? 2 : 1] += amount;
      side[3]++;
    }
  }
  const grid = new Map();
  for (const [band, [a,b]] of levels) {
    if (!a[3] || !b[3]) continue;
    grid.set(band, [a[0]+b[0], a[1]+b[1], a[2]+b[2],
      a[0]+a[1]+a[2], b[0]+b[1]+b[2], a[3], b[3]]);
  }
  check(grid.size, 'No shared depth');
  return grid;
}

export function snapshot(rows, generated) {
  let first = 38000, last = 40500;
  for (const row of rows) {
    row.grid = aggregate(row);
    for (const price of row.grid.keys()) {
      first = Math.min(first, price);
      last = Math.max(last, price);
    }
  }
  const lows = Array.from({length: 1+(last-first)/500}, (_, i) => first + i*500);
  for (const row of rows) row.grid = lows.map(p => row.grid.get(p) ?? null);
  return { rows, lows, generated, target: rows.at(-1).t, budget: '',
    status: '@PhyrexNi · Glassnode 数据 · 小时缓存' };
}

async function request(url, cache) {
  const response = await fetch(url, {cache, mode:'same-origin', credentials:'omit',
    redirect:'error', signal:AbortSignal.timeout(30000)});
  check(response.ok, 'Data response ' + response.status);
  return response;
}

export async function readPart(part, storage) {
  const {start, count, sha256} = part;
  const url = new URL('hours/' + start + '-' + count + '-' + sha256.slice(0,16) + '.json', ROOT);
  // Cache only immutable, verified public batches. A missing/corrupt cache is disposable.
  let saved;
  try { saved = await storage?.match(url); } catch {}
  for (const cached of saved ? [saved, null] : [null]) {
    const response = cached || await request(url, 'default');
    const bytes = await response.arrayBuffer();
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const hex = Array.from(hash, x => x.toString(16).padStart(2, '0')).join('');
    if (cached && hex !== sha256) {
      try { await storage.delete(url); } catch {}
      continue;
    }
    check(hex === sha256, 'Data integrity mismatch');
    const rows = JSON.parse(new TextDecoder().decode(bytes));
    check(Array.isArray(rows) && rows.length === count &&
      rows.every((r,i) => r.t === start+i*HOUR), 'Hour mismatch');
    if (!cached && storage) {
      try { await storage.put(url, new Response(bytes)); } catch {}
    }
    return rows;
  }
}

export async function loadSnapshot(progress = () => {}, fresh = false) {
  const url = new URL('manifest.json', ROOT);
  if (fresh) url.searchParams.set('v', String(Math.floor(Date.now()/60000)));
  const manifest = await (await request(url, 'no-store')).json();
  checkManifest(manifest);
  const {parts, generated} = manifest;
  const groups = new Array(parts.length);
  let storage;
  try { storage = await globalThis.caches?.open('btc-spot-depth-public-v1'); } catch {}
  let cursor = 0, done = 0;
  async function worker() {
    while (cursor < parts.length) {
      const i = cursor++;
      groups[i] = await readPart(parts[i], storage);
      progress(++done, parts.length);
    }
  }
  await Promise.all(Array.from({length: Math.min(parts.length, 4)}, worker));
  return snapshot(groups.flat(), generated);
}
