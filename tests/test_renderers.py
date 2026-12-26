"""What the published AIS tables say about things nobody measured."""
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src"))

import stats_report  # noqa: E402
from ship_types import SHIP_TYPE_RANGES  # noqa: E402


def label(code):
    return next((v for r, v in SHIP_TYPE_RANGES.items() if code in r), "Unknown")


class ShipTypeTest(unittest.TestCase):
    def test_yachts_are_not_warships(self):
        self.assertEqual([label(c) for c in (30, 34, 35, 36, 37, 38, 39)],
                         ["Fish/Tow", "Fish/Tow", "Military", "Sail/Pleasure",
                          "Sail/Pleasure", "Other", "Other"])

    def test_no_renderer_keeps_its_own_short_table(self):
        for name in ("heatmap", "stats_report", "transit_report"):
            source = (ROOT / "src" / f"{name}.py").read_text(encoding="utf-8")
            self.assertIn("from ship_types import SHIP_TYPE_RANGES", source)
            self.assertNotIn("range(36,", source)

    def test_no_published_image_writes_a_fixed_transit_count(self):
        source = (ROOT / "src" / "heatmap.py").read_text(encoding="utf-8")
        self.assertNotIn("TRANSIT: 0", source)


class CrossingsTest(unittest.TestCase):
    def report(self, with_table):
        with tempfile.TemporaryDirectory() as d:
            db, out = f"{d}/ais.db", f"{d}/STATS.md"
            conn = sqlite3.connect(db)
            conn.execute("CREATE TABLE positions (mmsi, timestamp, latitude, longitude, speed, "
                         "course, heading, ship_name, ship_type, destination, draught, length, "
                         "width, flag, received_at)")
            for t in ("2026-12-22T23:00:00", "2026-12-23T03:00:00"):
                conn.execute("INSERT INTO positions (mmsi, timestamp, latitude, longitude, speed, "
                             "ship_name, ship_type, flag, received_at) VALUES (1, ?, 25, 55, 1, 'A', 37, 'AE', ?)", (t, t))
            if with_table:
                conn.execute("CREATE TABLE transit_events (mmsi, gate_name, direction, crossed_at)")
            conn.commit()
            conn.close()
            stats_report.generate_stats(db, out)
            return Path(out).read_text(encoding="utf-8")

    def test_without_the_engine_the_count_is_absent_not_zero(self):
        text = self.report(with_table=False)
        self.assertIn("| Strait of Hormuz transits | not computed |", text)
        self.assertIn("Sail/Pleasure", text)

    def test_the_daily_average_is_over_days_not_hours(self):
        """Two positions four hours apart are not twelve a day."""
        self.assertIn("| Avg positions per day with data | 1 |", self.report(with_table=False))

    def test_with_the_engine_a_zero_is_a_zero(self):
        self.assertIn("| Strait of Hormuz transits | 0 |", self.report(with_table=True))


class SnapshotTest(unittest.TestCase):
    """The picture in the README, on the days nothing was received."""

    def draw(self, rows, hours="48"):
        with tempfile.TemporaryDirectory() as d:
            conn = sqlite3.connect(f"{d}/ais.db")
            conn.execute("CREATE TABLE positions (id INTEGER PRIMARY KEY, mmsi, timestamp, latitude, "
                         "longitude, speed, course, ship_name, ship_type, destination, flag, received_at)")
            conn.executemany("INSERT INTO positions (mmsi, timestamp, latitude, longitude, speed, "
                             "ship_type, received_at) VALUES (?, ?, ?, ?, 1, 80, ?)",
                             [(m, t, la, 55.0, t) for m, t, la in rows])
            conn.commit()
            conn.close()
            # Its settings are read at import, and the words are drawn, not returned.
            code = ("import sys, matplotlib.figure as f, matplotlib.axes as a\n"
                    "said = []\n"
                    "for c in (f.Figure, a.Axes):\n"
                    "    def text(self, x, y, s, *r, _t=c.text, **k):\n"
                    "        said.append(str(s)); return _t(self, x, y, s, *r, **k)\n"
                    "    c.text = text\n"
                    "import snapshot\nfrom pathlib import Path\n"
                    "snapshot.generate_snapshot(sys.argv[1] + '/ais.db', Path(sys.argv[1]))\n"
                    "print('SAID', ' '.join(said).replace(chr(10), ' '))\n"
                    "print('LAT', [v['lat'] for v in snapshot.query_latest_positions(sys.argv[1] + '/ais.db')])\n")
            env = {**os.environ, "PYTHONPATH": str(ROOT / "src"), "AIS_SNAPSHOT_HOURS": hours,
                   "AIS_WINDOW_ORIGIN": "2026-12-25T18:41:00"}
            r = subprocess.run([sys.executable, "-c", code, d], env=env, capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, r.stderr)
            return r.stdout

    def test_nothing_received_is_said_to_be_unknown(self):
        said = self.draw([(1, "2026-12-20T03:00:00", 25.3)])
        self.assertIn("0 VESSELS HEARD IN 48 H", said)
        self.assertIn("unknown, not an empty sea", said)
        self.assertNotIn("ACTIVE", said)

    def test_each_vessel_is_drawn_once_where_it_was_last_heard(self):
        """The later row may have the smaller id: files are not loaded in order of time."""
        said = self.draw([(1, "2026-12-25T03:00:00", 25.5), (1, "2026-12-24T03:00:00", 25.3)])
        self.assertIn("LAT [25.5]", said)
        self.assertIn("1 VESSELS HEARD IN 48 H", said)
        self.assertNotIn("not an empty sea", said)


if __name__ == "__main__":
    unittest.main()
