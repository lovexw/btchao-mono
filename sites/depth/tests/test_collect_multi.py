import importlib.util
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("collect_multi", Path(__file__).resolve().parents[1] / "scripts" / "collect_multi.py")
cm = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cm)


class CollectMultiTest(unittest.TestCase):
    def test_window_sums_imbalance_and_coverage(self):
        bids = [(99.99, 2.0), (99.9, 5.0), (99.0, 1.0), (50.0, 999.0)]   # +/-0.05% keeps only 99.99*2
        asks = [(100.01, 1.0), (100.2, 5.0), (101.0, 1.0), (150.0, 9.0)]  # keeps only 100.01*1
        out = cm.measure(bids, asks)
        self.assertEqual(out["mid"], 100.0)
        w = out["w"]["005"]
        self.assertEqual(w["b"], 200)
        self.assertEqual(w["a"], 100)
        self.assertEqual(w["imb"], 66.7)
        self.assertEqual(w["full"], [True, True])
        self.assertAlmostEqual(out["range"]["bid"], 50.0)
        self.assertAlmostEqual(out["range"]["ask"], 50.0)

    def test_short_book_is_marked_incomplete(self):
        mid = 1000.0
        bids = [(999.8, 1.0)]  # ends at -0.02% -> inside 0.05% window
        asks = [(1000.2, 1.0)]
        out = cm.measure(bids, asks)
        self.assertEqual(out["w"]["005"]["full"], [False, False])
        self.assertEqual(out["w"]["025"]["full"], [False, False])

    def test_wall_within_two_percent_only(self):
        mid = 1000.0
        bids = [(999.0, 1.0), (990.0, 5.0), (900.0, 1000.0)]  # 900 is outside +/-2%
        asks = [(1002.0, 3.0), (1005.0, 1.0)]
        out = cm.measure(bids, asks)
        self.assertEqual(out["bidWall"], {"p": 990.0, "usd": 4950})
        self.assertEqual(out["askWall"], {"p": 1002.0, "usd": 3006})

    def test_levels_normalize_and_sort(self):
        bids = cm.levels([["99.5", "2"], ["100", "1"]], "bid")
        asks = cm.levels([{"price": "101", "amount": "1.5"}, {"price": "100.5", "amount": "2"}], "ask")
        self.assertEqual(bids, [(100.0, 1.0), (99.5, 2.0)])
        self.assertEqual(asks, [(100.5, 2.0), (101.0, 1.5)])


if __name__ == "__main__":
    unittest.main()
