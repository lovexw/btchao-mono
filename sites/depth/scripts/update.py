"""Offline, append-only publisher for the two hourly spot books. Python 3.10+."""
import argparse
import base64
import hashlib
import json
import math
import os
from pathlib import Path
import struct
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1] / 'data'
H = 3600


def require(ok, what):
    if not ok:
        raise ValueError(what)


def encode(obj):
    return (json.dumps(obj, separators=(',', ':'), allow_nan=False) + '\n').encode()


def identity(raw):
    return hashlib.sha256(raw).hexdigest()


def distinct(fields):
    result = dict(fields)
    require(len(result) == len(fields), 'duplicate JSON key')
    return result


def number(value):
    return type(value) in (float, int) and math.isfinite(value)


def bands(raw, bar):
    require(isinstance(bar, list) and len(bar) == 4 and all(map(number, bar)), 'OHLC')
    opening, high, low, close = bar
    require(0 < low <= min(opening, close) <= max(opening, close) <= high <= 1e7, 'OHLC range')
    start, blob = raw
    require(type(start) is int and start > 0 and start % 10 == 0, 'depth origin')
    buf = base64.b64decode(blob, validate=True)
    require(16 <= len(buf) <= 16000 * 8 and len(buf) % 8 == 0, 'depth length')
    require(start < low and high < start + (len(buf)//8 - 1)*10 <= 1e7, 'depth range')
    out = {}
    for i, (v,) in enumerate(struct.iter_unpack('<d', buf)):
        if math.isnan(v):
            continue
        require(0 <= v < 1e13, 'bad depth')
        p = start + 10*i
        acc = out.setdefault(p//500*500, [0., 0., 0., 0])
        acc[0 if p+10 < low else 2 if p-10 > high else 1] += v
        acc[3] += 1
    return out


def checked(row, lows=None):
    """Persist only UTC hour, candles and two depth arrays. Verify supplied display grid."""
    require(set(row) in ({'t','bo','co','depth'}, {'t','bo','co','depth','grid'}), 'row schema')
    t = row['t']
    require(type(t) is int and 0 < t and t % H == 0, 'not a UTC hour')
    require(type(row['depth']) is list and len(row['depth']) == 2, 'two venues required')
    a, b = [bands(d, row[k]) for k, d in zip(('bo', 'co'), row['depth'])]
    common = a.keys() & b.keys()
    require(bool(common), 'no common depth')
    if 'grid' in row:
        require(lows and len(row['grid']) == len(lows), 'grid dimensions')
        require(common == {p for p, v in zip(lows, row['grid']) if v is not None}, 'band coverage')
        for p, v in zip(lows, row['grid']):
            if v is None:
                continue
            x, y = a[p], b[p]
            expected = [x[i]+y[i] for i in range(3)] + [sum(x[:3]), sum(y[:3]), x[3], y[3]]
            require(len(v) == 7 and all(number(u) and u >= 0 and math.isclose(u, w, rel_tol=1e-12, abs_tol=1e-6)
                                        for u, w in zip(v, expected)), 'band totals')
    return {k: row[k] for k in ('t','bo','co','depth')}


def source(path):
    text = path.read_text(encoding='utf-8-sig')
    if text.lstrip().startswith('{'):
        return json.loads(text, object_pairs_hook=distinct)
    head, marker, body = text.partition('const DATA=')
    require(marker, 'expected snapshot JSON or legacy HTML')
    return json.JSONDecoder(object_pairs_hook=distinct).raw_decode(body)[0]


def batch_path(part):
    return 'hours/{}-{}-{}.json'.format(part['start'], part['count'], part['sha256'][:16])


def read_archive(root):
    manifest = json.loads((root/'manifest.json').read_bytes(), object_pairs_hook=distinct)
    require(set(manifest) == {'format','generated','parts'} and manifest['format'] == 1, 'manifest')
    rows = {}
    for part in manifest['parts']:
        require(set(part) == {'start','count','sha256'}, 'part schema')
        start, count = part['start'], part['count']
        require(type(start) is int and type(count) is int and 1 <= count <= 24, 'part range')
        digest = part['sha256']
        require(len(digest) == 64 and all(c in '0123456789abcdef' for c in digest), 'sha256')
        buf = (root/batch_path(part)).read_bytes()
        require(identity(buf) == digest, 'previous data changed')
        group = json.loads(buf, object_pairs_hook=distinct)
        require(len(group) == count, 'size mismatch')
        for i, r in enumerate(group):
            require(r['t'] == start + i*H and (not rows or r['t'] == next(reversed(rows))+H), 'archive gap')
            rows[r['t']] = checked(r)
    require(rows and type(manifest['generated']) is int and
            next(reversed(rows))+H <= manifest['generated'] <= time.time()+120, 'time mismatch')
    return manifest, rows


def atomic(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, suffix='.tmp', delete=False) as f:
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    os.replace(f.name, path)


def append(root, snapshot):
    """Fail before writing on revisions or gaps. Commit the index last."""
    dest = root/'manifest.json'
    if dest.exists():
        manifest, existing = read_archive(root)
    else:
        require(not (root/'hours').exists() or not any((root/'hours').glob('*.json')), 'missing manifest')
        manifest, existing = {'format': 1, 'parts': []}, {}
    stamp = snapshot['generated']
    require(type(stamp) is int and stamp <= time.time()+120, 'future generation time')
    lows = snapshot.get('lows')
    if lows is not None:
        require(isinstance(lows, list) and len(lows) > 0 and
                all(type(v) is int and v % 500 == 0 and v == lows[0]+500*i for i,v in enumerate(lows)), 'bands')
    new = []
    previous = 0
    end = next(reversed(existing)) + H if existing else None
    for row in snapshot['rows']:
        t = row['t']
        require(type(t) is int and previous < t and t+H <= stamp, 'incomplete, duplicate or unordered hour')
        previous = t
        item = checked(row, lows)
        if t in existing:
            require(existing[t] == item, 'revision at {} needs review'.format(t))
            continue
        require(end is None or t == end, 'gap or backfill at {}, expected {}'.format(t, end))
        new.append(item)
        end = t+H
    require(previous and previous+H == end, 'stale or empty input')
    if not new:
        return 0
    require(stamp >= manifest.get('generated', 0), 'older generation')
    for i in range(0, len(new), 24):
        chunk = new[i:i+24]
        raw = encode(chunk)
        part = dict(start=chunk[0]['t'], count=len(chunk), sha256=identity(raw))
        path = root/batch_path(part)
        if path.exists():
            require(path.read_bytes() == raw, 'immutable file differs')
        else:
            atomic(path, raw)
        manifest['parts'].append(part)
    manifest['generated'] = stamp
    atomic(dest, encode(manifest))
    return len(new)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('snapshot', type=Path, nargs='?', help='local snapshot file, omit to verify only')
    args = parser.parse_args()
    added = append(ROOT, source(args.snapshot)) if args.snapshot else 0
    manifest, rows = read_archive(ROOT)
    files = {batch_path(p) for p in manifest['parts']} | {'manifest.json'}
    require({p.relative_to(ROOT).as_posix() for p in ROOT.rglob('*') if p.is_file()} == files, 'unlisted file')
    print('Verified', len(rows), 'hours in', len(files)-1, 'parts. Added', added,
          'hours. End UTC', time.strftime('%Y-%m-%d %H:%M', time.gmtime(next(reversed(rows))+H)))


if __name__ == '__main__':
    main()
