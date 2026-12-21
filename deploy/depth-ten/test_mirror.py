import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import mirror  # noqa: E402

MS = mirror.INTERVAL
T0 = 1797696000000  # 2026-12-20 00:00 GMT+8, aligned to 10 minutes


def make_batch(rows, end=None):
    start = rows[0][0] if rows else end
    return {
        "version": 1,
        "interval": MS,
        "start": start,
        "end": end if end is not None else rows[-1][0] + MS,
        "venues": list(mirror.VENUES),
        "step": 500,
        "rows": rows,
    }


def row(t, n=10, val=1.0):
    depth = [0.01, [[val, val]] * 6]
    return [t, n, depth, [[45_000 + 500 * i, val, val] for i in range(6)] * 6]


class MirrorTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.state = root / "state"
        self.out = root / "www" / "ten" / "latest.json"
        self.patches = [
            mock.patch.object(mirror, "STATE_DIR", str(self.state)),
            mock.patch.object(mirror, "OUT_FILE", str(self.out)),
        ]
        for p in self.patches:
            p.start()
        self.archives = self.state / "archive"

    def tearDown(self):
        for p in self.patches:
            p.stop()
        self.tmp.cleanup()

    def test_seed_writes_window_meta_and_archive(self):
        seed = [row(T0), row(T0 + MS), row(T0 + 2 * MS)]
        with mock.patch.object(mirror, "fetch_json", return_value=make_batch(seed)) as fetch:
            rows, fresh = mirror.run()
        self.assertEqual((rows, fresh), (3, 3))
        self.assertEqual(fetch.call_args[0][0], mirror.ENDPOINT)
        payload = json.loads(self.out.read_text())
        self.assertEqual(payload["start"], T0)
        self.assertEqual(payload["end"], T0 + 3 * MS)
        self.assertEqual(payload["venues"], mirror.VENUES)
        self.assertEqual(payload["rows"], seed)
        meta = json.loads((self.state / "meta.json").read_text())
        self.assertEqual(meta["last_t"], T0 + 2 * MS)
        self.assertEqual(meta["rows"], 3)
        archived = list(self.archives.glob("rows-*.jsonl"))
        self.assertEqual(len(archived), 1)
        self.assertEqual(len(archived[0].read_text().strip().splitlines()), 3)

    def test_incremental_fetches_after_last_row_and_fills_gaps(self):
        seed = [row(T0), row(T0 + MS)]
        with mock.patch.object(mirror, "fetch_json", return_value=make_batch(seed)):
            mirror.run()
        # 上游只返回 t+3 之后的新段，中间 t+2 缺失 → 补 n=0 空行
        fresh = [row(T0 + 3 * MS), row(T0 + 4 * MS)]
        with mock.patch.object(mirror, "fetch_json", return_value=make_batch(fresh)) as fetch:
            rows, added = mirror.run()
        self.assertEqual(fetch.call_args[0][0], mirror.ENDPOINT + "?after=%d" % (T0 + 2 * MS))
        self.assertEqual(added, 2)
        payload = json.loads(self.out.read_text())
        got = payload["rows"]
        self.assertEqual([r[0] for r in got], [T0 + i * MS for i in range(5)])
        self.assertEqual(got[2], [T0 + 2 * MS, 0, None, None])
        self.assertEqual(got[3], fresh[0])
        self.assertEqual(payload["start"], T0)
        self.assertEqual(payload["end"], T0 + 5 * MS)
        # 归档只记真实观测行，补的空行不入档
        lines = list(self.archives.glob("rows-*.jsonl"))[0].read_text().strip().splitlines()
        self.assertEqual(len(lines), 4)

    def test_no_new_rows_does_not_rewrite_files(self):
        seed = [row(T0)]
        with mock.patch.object(mirror, "fetch_json", return_value=make_batch(seed)):
            mirror.run()
        before = self.out.read_bytes()
        mtime = os.stat(self.out).st_mtime_ns
        empty = make_batch([], end=T0 + MS)
        empty["start"] = T0 + MS
        with mock.patch.object(mirror, "fetch_json", return_value=empty):
            rows, added = mirror.run()
        self.assertEqual((rows, added), (0, 0))
        self.assertEqual(self.out.read_bytes(), before)
        self.assertEqual(os.stat(self.out).st_mtime_ns, mtime)

    def test_window_trims_to_1008_rows(self):
        seed = [row(T0 + i * MS, n=10, val=float(i)) for i in range(1008)]
        with mock.patch.object(mirror, "fetch_json", return_value=make_batch(seed)):
            mirror.run()
        fresh = [row(T0 + 1008 * MS, val=777.0)]
        with mock.patch.object(mirror, "fetch_json", return_value=make_batch(fresh)):
            rows, added = mirror.run()
        payload = json.loads(self.out.read_text())
        self.assertEqual(rows, 1008)
        self.assertEqual(added, 1)
        self.assertEqual(len(payload["rows"]), 1008)
        self.assertEqual(payload["rows"][0][0], T0 + MS)
        self.assertEqual(payload["rows"][-1][0], T0 + 1008 * MS)
        self.assertEqual(payload["end"] - payload["start"], 1008 * MS)

    def test_restores_output_from_local_tail_when_publish_dir_wiped(self):
        seed = [row(T0), row(T0 + MS)]
        with mock.patch.object(mirror, "fetch_json", return_value=make_batch(seed)):
            mirror.run()
        self.out.unlink()
        empty = make_batch([], end=T0 + 2 * MS)
        empty["start"] = T0 + 2 * MS
        with mock.patch.object(mirror, "fetch_json", return_value=empty):
            mirror.run()
        payload = json.loads(self.out.read_text())
        self.assertEqual(len(payload["rows"]), 2)
        self.assertEqual(payload["end"], T0 + 2 * MS)

    def test_validate_rejects_bad_payloads(self):
        good = make_batch([row(T0), row(T0 + MS)])
        self.assertEqual(len(mirror.validate(good)), 2)
        for mutate in (
            lambda q: q.update(venues=mirror.VENUES[:-1]),
            lambda q: q.update(interval=60_000),
            lambda q: q.update(version=2),
            lambda q: q["rows"][1].__setitem__(0, T0 + MS // 2),
            lambda q: q["rows"][0].pop(),
        ):
            bad = json.loads(json.dumps(good))
            mutate(bad)
            with self.assertRaises(ValueError):
                mirror.validate(bad)


if __name__ == "__main__":
    unittest.main()
