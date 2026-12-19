"""Offline tests for the hourly importer. Every write goes to a temporary archive."""
import base64
import json
from pathlib import Path
import struct
import sys
from tempfile import TemporaryDirectory
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import update

H = 3600
START = 1704067200


def hour(i, price=40000, bid=30):
    # Five levels per venue. Only the outer two are unambiguously sided.
    blob = base64.b64encode(struct.pack('<5d', bid, 2, 3, 4, 10)).decode()
    return dict(t=START+i*H, bo=[price]*4, co=[price]*4,
                depth=[[price-20, blob], [price-20, blob]])


def sample(*rows):
    return dict(generated=START+48*H, rows=list(rows))


class HourlyUpdate(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name) / 'data'
        self.assertEqual(update.append(self.root, sample(hour(0), hour(1))), 2)

    def files(self):
        return {p.relative_to(self.root): p.read_bytes()
                for p in self.root.rglob('*') if p.is_file()}

    def reject(self, payload):
        before = self.files()
        with self.assertRaises(ValueError):
            update.append(self.root, payload)
        self.assertEqual(self.files(), before)

    def test_overlap_new_range_duplicate_and_batch_limit(self):
        original = self.files()
        added = hour(2, price=45000)
        with patch.object(update, 'atomic', wraps=update.atomic) as write:
            self.assertEqual(update.append(self.root, sample(hour(1), added)), 1)
            self.assertEqual(write.call_count, 2)
            self.assertEqual(write.call_args.args[0], self.root / 'manifest.json')
            write.reset_mock()
            self.assertEqual(update.append(self.root, sample(added)), 0)
            write.assert_not_called()
        self.assertEqual(update.append(self.root, sample(*(hour(i) for i in range(3, 28)))), 25)
        manifest, records = update.read_archive(self.root)
        self.assertEqual([part['count'] for part in manifest['parts']], [2, 1, 24, 1])
        self.assertEqual(len(records), 28)
        self.assertEqual(records[added['t']], added)
        for name, value in original.items():
            if name.parent.name == 'hours':
                self.assertEqual((self.root/name).read_bytes(), value)

    def test_reject_revisions_gaps_and_timing_errors_before_writing(self):
        for payload in (
            sample(hour(1, bid=99), hour(2)), sample(hour(2), hour(4)),
            sample(hour(0)), sample(hour(2), hour(2)), sample(hour(2), hour(1)),
            sample(dict(hour(2), t=START+2*H+1)),
            dict(sample(hour(2)), generated=START+3*H-1),
            dict(sample(hour(2)), generated=int(time.time())+H),
        ):
            with self.subTest(payload=payload):
                self.reject(payload)

    def test_only_valid_hourly_fields_and_consistent_display_values(self):
        row = hour(2)
        self.reject(sample(hour(2, bid=-1)))
        self.reject(sample(dict(row, data='unexpected')))
        self.reject(sample(dict(row, depth=row['depth'][:1])))
        self.reject(sample(dict(row, co=[40000, 40000, 41000, 40000])))
        row['grid'] = [[60, 4, 0, 32, 32, 2, 2], [0, 14, 20, 17, 17, 3, 3]]
        payload = dict(sample(row), lows=[39500, 40000], status='not public metadata')
        bad = dict(row, grid=[None, row['grid'][1]])
        self.reject(dict(payload, rows=[bad]))
        src = self.root.parent / 'snapshot.html'
        src.write_text('<script>const DATA='+json.dumps(payload)+';</script>', encoding='utf8')
        self.assertEqual(update.append(self.root, update.source(src)), 1)
        manifest, records = update.read_archive(self.root)
        self.assertNotIn('status', manifest)
        self.assertEqual(records[row['t']], hour(2))

    def test_corrupt_old_bytes_stop_append(self):
        part = next((self.root / 'hours').glob('*.json'))
        part.write_bytes(part.read_bytes() + b' ')
        self.reject(sample(hour(2)))

    def test_reject_duplicate_input_keys(self):
        src = self.root.parent / 'bad.json'
        src.write_text('{"rows":[],"rows":[]}', encoding='utf8')
        with self.assertRaises(ValueError):
            update.source(src)


if __name__ == '__main__':
    unittest.main()
