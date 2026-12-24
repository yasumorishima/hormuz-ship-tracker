"""What the published AIS tables say about things nobody measured."""
import sqlite3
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


if __name__ == "__main__":
    unittest.main()
