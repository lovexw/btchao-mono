import importlib.util
import json
import math
import tempfile
import time
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("collect", Path(__file__).resolve().parent / "collect.py")
collect = importlib.util.module_from_spec(spec)
spec.loader.exec_module(collect)

MS = collect.INTERVAL
T0 = 1_797_868_800_000  # 2026-12-21 16:00 UTC, a multiple of 10 minutes


def book(mid=1000.0, width=300, step=10.0, qty=1.0, n=10):
    """构造一本价格间隔 step、数量 qty 的对称盘口。"""
    bids = [(mid - i * step, qty) for i in range(1, int(width / step) + 1)]
    asks = [(mid + i * step, qty) for i in range(1, int(width / step) + 1)]
    return bids, asks


def obs_for(minutes, per_venue):
    """per_venue: list of (bids, asks)，返回按 VENUES 顺序的观测列表。"""
    return [[collect.make_obs(*per_venue[i]) for i in range(len(collect.VENUES))] for _ in minutes]


class ExtractTest(unittest.TestCase):
    def test_extract_shapes_for_each_venue(self):
        b, a = collect.extract("binance", {"bids": [["100", "2"], ["99", "1"]], "asks": [["101", "3"]]})
        self.assertEqual(b, [(100.0, 2.0), (99.0, 1.0)])
        self.assertEqual(a, [(101.0, 3.0)])
        b, a = collect.extract("mexc", {"bids": [["100", "2"], ["0", "1"]], "asks": [["101", "x"]]})
        self.assertEqual(b, [(100.0, 2.0)])
        self.assertEqual(a, [])
        b, a = collect.extract("coinbase", {"bids": [["100", "2", 3]], "asks": [["101", "3", 1]]})
        self.assertEqual(a, [(101.0, 3.0)])
        b, a = collect.extract("okx", {"code": "0", "data": [{"bids": [["100", "2", "0", "1"]], "asks": [["101", "3", "0", "1"]]}]})
        self.assertEqual(b, [(100.0, 2.0)])
        b, a = collect.extract("kraken", {"error": [], "result": {"XXBTZUSD": {"bids": [["100", "2", 1]], "asks": [["101", "3", 1]]}}})
        self.assertEqual(a, [(101.0, 3.0)])
        u = {"orderbook_units": [{"bid_price": 100, "bid_size": 2, "ask_price": 101, "ask_size": 3}]}
        b, a = collect.extract("upbit", [u])
        self.assertEqual(b, [(100.0, 2.0)])
        self.assertEqual(a, [(101.0, 3.0)])
        with self.assertRaises(Exception):
            collect.extract("okx", {"code": "51000", "msg": "Parameter sz error."})
        with self.assertRaises(Exception):
            collect.extract("kraken", {"error": ["EQuery:Unknown asset pair"]})


class ObservationTest(unittest.TestCase):
    def test_make_obs_trims_far_levels_and_aggregates_usd(self):
        bids = [(1000.0, 2.0), (990.0, 1.0), (700.0, 99.0)]   # 700 在 ±20% 之外
        asks = [(1002.0, 1.0), (1010.0, 3.0), (1300.0, 99.0)]
        o = collect.make_obs(bids, asks)
        self.assertEqual(o["mid"], 1001.0)
        self.assertEqual(o["lo"], 990.0)
        self.assertEqual(o["hi"], 1010.0)
        self.assertEqual(o["b"][1000], 2000.0)
        self.assertEqual(o["b"][990], 990.0)
        self.assertNotIn(700, o["b"])
        self.assertEqual(o["a"][1010], 3030.0)
        self.assertNotIn(1300, o["a"])

    def test_make_obs_rejects_crossed_or_empty_books(self):
        with self.assertRaises(ValueError):
            collect.make_obs([(1000.0, 1.0)], [(999.0, 1.0)])
        with self.assertRaises(ValueError):
            collect.make_obs([], [(1000.0, 1.0)])


class SlotTest(unittest.TestCase):
    def test_under_eight_observations_is_a_gap_row(self):
        self.assertEqual(collect.aggregate_slot(T0, []), [T0, 0, None, None])
        obs = obs_for(range(7), [book() for _ in collect.VENUES])
        self.assertEqual(collect.aggregate_slot(T0, obs), [T0, 7, None, None])

    def test_aggregate_averages_bins_and_caps_common_windows(self):
        # 前五所深度宽（中间价 1000 附近 ±300），第六所很窄：全局覆盖由它决定
        wide = book(mid=1000.0, width=300, qty=1.0)
        narrow = ([(990.0, 1.0), (985.0, 1.0)], [(1005.0, 1.0), (1010.0, 1.0)])
        week = [wide] * 5 + [narrow]
        week2 = [book(mid=1010.0, width=300, qty=1.0)] * 5 + [narrow]
        observations = obs_for(range(4), week) + obs_for(range(6), week2)
        row = collect.aggregate_slot(T0, observations)

        self.assertEqual(len(row), 4)
        t, n, depth, entries = row
        self.assertEqual((t, n), (T0, 10))
        self.assertEqual(len(entries), 6)
        self.assertEqual(len(depth[1]), 6)

        # 第一所：均值 = (4*1000 + 6*1010)/10 = 1006；可见范围取交集
        # 第 1 分钟 lo=800 hi=1200；第 2 分钟 lo=810 hi=1210 → lo=810, hi=1200
        mid, lo, hi, bins, extra = entries[0]
        self.assertEqual((mid, lo, hi), (1006.0, 810, 1200))
        self.assertEqual(bins[0][0], 500)
        self.assertTrue(all(cell[0] % 500 == 0 and cell[1] >= 0 and cell[2] >= 0 for cell in bins))
        self.assertEqual([c[0] for c in bins], list(range(bins[0][0], bins[-1][0] + 500, 500)))

        # 第六所（窄盘）：mid=997.5，四舍五入到 10 后的覆盖 ±12.5 → ratio≈0.01253
        spans = [e[0] for e in entries[5][4]]
        self.assertEqual(spans[0], 0.005)
        self.assertEqual(spans[1], 0.01)
        self.assertGreater(spans[2], 0.01)
        self.assertLess(spans[2], 0.02)
        self.assertEqual(spans[2], spans[3])
        for e in entries:
            self.assertEqual([x[0] for x in e[4]], spans, "all venues share the same capped ratios")
            for k, x in enumerate(e[4]):
                self.assertLessEqual(x[0], collect.TARGETS[k] + 1e-8)
                self.assertGreater(x[1], 0)
                self.assertGreater(x[2], 0)
        self.assertEqual(depth[0], 0.01)
        for i, pair in enumerate(depth[1]):
            self.assertEqual(pair, entries[i][4][1][1:], "depth pair equals 1% window when coverage >= 1%")

    def test_thin_coverage_reduces_depth_ratio(self):
        thin = ([(49999.0, 1.0)], [(50001.0, 1.0)])  # 取整到 10 后 cap = 10/50000 = 0.0002
        obs = obs_for(range(8), [thin] * 6)
        row = collect.aggregate_slot(T0, obs)
        depth = row[2]
        self.assertAlmostEqual(depth[0], 0.0002, places=9)
        self.assertLessEqual(depth[0], 0.01000001)
        for e in row[3]:
            self.assertAlmostEqual(e[4][0][0], 0.0002, places=9)
            self.assertAlmostEqual(e[4][3][0], 0.0002, places=9)

    def test_row_passes_frontend_numeric_bounds(self):
        row = collect.aggregate_slot(T0, obs_for(range(10), [book(mid=45000.0, width=9000.0, step=10.0) for _ in collect.VENUES]))
        t, n, depth, entries = row
        for entry in entries:
            mid, lo, hi, bins, extra = entry
            self.assertTrue(0 < lo < mid < hi and lo % 10 == 0 and hi % 10 == 0 and hi - lo <= 160000)
            self.assertLessEqual(len(bins), 322)
            self.assertEqual(len(extra), 4)
            for p, b, a in bins:
                self.assertTrue(p % 500 == 0 and p < hi and p + 500 > lo)
                self.assertTrue(math.isfinite(b) and math.isfinite(a) and b >= 0 and a >= 0)


class HistoryTest(unittest.TestCase):
    TEMPLATE = None

    @classmethod
    def valid_row(cls, t):
        if cls.TEMPLATE is None:
            cls.TEMPLATE = collect.aggregate_slot(T0, obs_for(range(8), [book() for _ in collect.VENUES]))
        return [t, cls.TEMPLATE[1], cls.TEMPLATE[2], cls.TEMPLATE[3]]

    def test_merge_fills_gaps_and_trims_window(self):
        rows = []
        rows = collect.merge_history(rows, self.valid_row(T0))
        rows = collect.merge_history(rows, self.valid_row(T0 + 3 * MS))
        self.assertEqual([r[0] for r in rows], [T0, T0 + MS, T0 + 2 * MS, T0 + 3 * MS])
        self.assertIsNone(rows[1][3])
        self.assertEqual(rows[1][1], 0)
        # 重复或倒序的行被忽略
        self.assertEqual(len(collect.merge_history(rows, self.valid_row(T0))), 4)
        # 超过 1008 段裁掉最旧
        for k in range(4, 4 + collect.WINDOW + 5):
            rows = collect.merge_history(rows, self.valid_row(T0 + k * MS))
        self.assertEqual(len(rows), collect.WINDOW)
        self.assertEqual(rows[-1][0], T0 + (4 + collect.WINDOW + 4) * MS)

    def test_payload_drops_leading_gaps_and_recent_keeps_tail(self):
        self.assertIsNone(collect.make_payload([]))
        self.assertIsNone(collect.make_payload([collect.gap_row(T0), collect.gap_row(T0 + MS)]))
        rows = [collect.gap_row(T0), collect.gap_row(T0 + MS), self.valid_row(T0 + 2 * MS), self.valid_row(T0 + 3 * MS)]
        full = collect.make_payload(rows)
        self.assertEqual(full["start"], T0 + 2 * MS)
        self.assertEqual(full["end"], T0 + 4 * MS)
        self.assertEqual(full["venues"], collect.VENUES)
        self.assertEqual(full["interval"], MS)
        self.assertEqual(full["step"], 500)
        self.assertEqual(len(full["rows"]) * MS, full["end"] - full["start"])
        recent = collect.recent_payload(full, k=1)
        self.assertEqual(recent["start"], T0 + 3 * MS)
        self.assertEqual(recent["end"], full["end"])
        self.assertEqual(recent["rows"], [full["rows"][-1]])

    def test_publish_writes_three_files_and_load_history_restores(self):
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp) / "state"
            out = Path(tmp) / "www" / "ten" / "latest.json"
            rows = [self.valid_row(T0 + i * MS) for i in range(2)]
            full = collect.publish(rows, str(state), str(out))
            self.assertIsNotNone(full)
            latest = json.loads(out.read_text())
            recent = json.loads((out.parent / "recent.json").read_text())
            self.assertEqual(latest["rows"], full["rows"])
            self.assertEqual(recent["end"], latest["end"])
            self.assertEqual(len(recent["rows"]), 2)
            self.assertEqual(collect.load_history(str(state)), rows)
            # 仅空行不发布
            out2 = Path(tmp) / "www2" / "ten" / "latest.json"
            self.assertIsNone(collect.publish([collect.gap_row(T0)], str(state), str(out2)))
            self.assertFalse(out2.exists())
        # 损坏/过期历史被忽略
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / "history.json").write_text("{not json")
            self.assertEqual(collect.load_history(tmp), [])
            stale_t = T0 - 8 * 86400 * 1000
            old = [self.valid_row(stale_t)]
            (Path(tmp) / "history.json").write_text(json.dumps({
                "version": 1, "interval": MS, "venues": collect.VENUES, "rows": old, "start": stale_t, "end": stale_t + MS,
            }))
            self.assertEqual(collect.load_history(tmp), [])


if __name__ == "__main__":
    unittest.main()
