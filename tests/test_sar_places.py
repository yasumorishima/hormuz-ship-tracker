"""Tests for the places table behind the map's "recurs here" flag.

The rule is docs/sar_recur_flag.md: the map's default layer, linked at 100 m,
flagged at 10 passes from 2 or more slots, if that is a fifth of the passes
that could have seen the spot.
"""

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src"))

try:
    import pandas as pd

    import sar_places
except ImportError:          # pragma: no cover - the runner treats a skip as red
    pd = None


def scene_id(day: int, hh: str, platform: str = "S1C") -> str:
    # Same layout as a Planetary Computer item id: start time at [17:32].
    return f"{platform}_IW_GRDH_1SDV_202610{day:02d}T{hh}0000_202610{day:02d}T{hh}0030_000000_000000"


def tables(points):
    """points: (day, slot 'HH', lon, lat, snr, dist_km, vessel_sized)."""
    det, scenes = [], {}
    for day, hh, lon, lat, snr, dist, vs in points:
        sid = scene_id(day, hh)
        scenes[sid] = {"scene_id": sid, "status": "ok",
                       "acq_time": f"2026-10-{day:02d}T{hh}:{'14' if hh == '02' else '24'}:00Z"}
        det.append({"scene_id": sid, "longitude": lon, "latitude": lat, "snr": snr,
                    "dist_to_land_km": dist, "vessel_sized": vs})
    return pd.DataFrame(det), pd.DataFrame(scenes.values())


@unittest.skipIf(pd is None, "pandas not installed")
class PlacesTest(unittest.TestCase):
    LON, LAT = 56.0, 26.3

    def test_a_spot_seen_in_ten_passes_from_two_slots_is_flagged(self):
        pts = [(d, "02" if d % 2 else "14", self.LON + 0.0002 * (d % 3), self.LAT, 50, 20, True)
               for d in range(1, 11)]
        places = sar_places.build(*tables(pts))
        self.assertEqual(len(places), 1)
        self.assertEqual(int(places.n_passes[0]), 10)
        self.assertEqual(int(places.n_slots[0]), 2)
        self.assertTrue(bool(places.recurring[0]))

    def test_nine_passes_is_not_enough(self):
        pts = [(d, "02" if d % 2 else "14", self.LON, self.LAT, 50, 20, True) for d in range(1, 10)]
        self.assertFalse(bool(sar_places.build(*tables(pts)).recurring[0]))

    def test_ten_passes_out_of_very_many_is_not_enough(self):
        """A fixed count is reached by chance as passes add up."""
        seen = [(d, "02" if d % 2 else "14", self.LON, self.LAT, 50, 20, True) for d in range(1, 11)]
        det, scenes = tables(seen)
        # The same slots looked 45 more times and found nothing there.
        more = pd.DataFrame([{"scene_id": scene_id(d % 28 + 1, hh, p), "status": "ok",
                              "acq_time": f"2026-11-01T{hh}:{'14' if hh == '02' else '24'}:00Z"}
                             for d in range(23) for hh in ("02", "14") for p in ("S1A",)])
        out = sar_places.build(det, pd.concat([scenes, more]))
        self.assertEqual((int(out.n_passes[0]), int(out.n_looks[0])), (10, 56))
        self.assertFalse(bool(out.recurring[0]))
        out = sar_places.build(det, pd.concat([scenes, more[:30]]))
        self.assertEqual(int(out.n_looks[0]), 40)
        self.assertTrue(bool(out.recurring[0]))

    def test_a_chain_of_neighbours_is_not_one_spot(self):
        """An anchorage: a different berth each pass, each within the link of
        the next. Joined end to end, but no one spot keeps being hit."""
        step = 0.09 / sar_places.KM_PER_DEG_LON
        pts = [(d, "02" if d % 2 else "14", self.LON + d * step, self.LAT, 50, 20, True)
               for d in range(1, 21)]
        out = sar_places.build(*tables(pts))
        self.assertEqual(len(out), 1)
        self.assertLess(int(out.n_passes[0]), 4)
        self.assertFalse(bool(out.recurring[0]))

    def test_one_slot_only_is_never_flagged_however_often(self):
        """Slot-bound recurrence has no known cause; it must not be called a
        structure (docs/sar_recur_flag.md)."""
        pts = [(d, "02", self.LON, self.LAT, 50, 20, True) for d in range(1, 21)]
        places = sar_places.build(*tables(pts))
        self.assertEqual(int(places.n_passes[0]), 20)
        self.assertFalse(bool(places.recurring[0]))

    def test_only_the_maps_default_layer_counts(self):
        weak = [(d, "02" if d % 2 else "14", self.LON, self.LAT, 15, 20, True) for d in range(1, 12)]
        near = [(d, "02" if d % 2 else "14", self.LON, self.LAT, 50, 2.0, True) for d in range(1, 12)]
        odd = [(d, "02" if d % 2 else "14", self.LON, self.LAT, 50, 20, False) for d in range(1, 12)]
        for pts in (weak, near, odd):
            self.assertEqual(len(sar_places.build(*tables(pts))), 0)

    def test_two_detections_in_one_pass_count_as_one_pass(self):
        pts = [(1, "02", self.LON, self.LAT, 50, 20, True),
                (1, "02", self.LON + 0.0003, self.LAT, 50, 20, True),
                (3, "14", self.LON, self.LAT, 50, 20, True)]
        places = sar_places.build(*tables(pts))
        self.assertEqual(int(places.n_passes[0]), 2)
        self.assertEqual(int(places.n_detections[0]), 3)

    def test_spots_further_apart_than_the_link_are_separate_places(self):
        far = 0.3 / sar_places.KM_PER_DEG_LON        # 300 m east
        pts = [(d, "02" if d % 2 else "14", self.LON + (far if d > 5 else 0), self.LAT, 50, 20, True)
               for d in range(1, 11)]
        self.assertEqual(len(sar_places.build(*tables(pts))), 2)

    def test_a_scene_that_did_not_look_contributes_nothing(self):
        det, scenes = tables([(d, "02" if d % 2 else "14", self.LON, self.LAT, 50, 20, True)
                              for d in range(1, 11)])
        scenes.loc[0, "status"] = "no_overlap"
        self.assertEqual(int(sar_places.build(det, scenes).n_passes[0]), 9)

    def test_the_chance_check_scatters_a_fixed_spot(self):
        pts = [(d, "02" if d % 2 else "14", self.LON, self.LAT, 50, 20, True) for d in range(1, 21)]
        det, scenes = tables(pts)
        self.assertTrue(bool(sar_places.build(det, scenes).recurring[0]))
        ctrl = sar_places.chance(det, scenes)
        self.assertFalse(bool(ctrl.recurring.any()) if len(ctrl) else False)


@unittest.skipIf(pd is None, "pandas not installed")
class PassesTest(unittest.TestCase):
    """The map's history: one row per pass, counting what the map draws."""

    def build(self, points, extra_scenes=()):
        det, scenes = tables(points)
        for col, v in (("platform", "S1C"), ("orbit_state", "descending"),
                       ("aoi_covered_frac", 0.3), ("scored_water_km2", 7000.0),
                       ("sea_median_dn", 50.0)):
            scenes[col] = v
        scenes = pd.concat([scenes, pd.DataFrame(extra_scenes)], ignore_index=True)
        return sar_places.build_passes(det, scenes)

    def test_only_the_maps_default_layer_is_counted(self):
        out = self.build([(1, "02", 56.0, 26.3, 50, 5, True), (1, "02", 56.1, 26.3, 50, 5, True),
                          (1, "02", 56.2, 26.3, 15, 5, True), (1, "02", 56.3, 26.3, 50, 1, True),
                          (1, "02", 56.4, 26.3, 50, 5, False)])
        self.assertEqual(out.n_strong.tolist(), [2])
        self.assertEqual(list(out.columns), sar_places.PASS_COLUMNS)

    def test_a_pass_with_nothing_strong_is_a_zero_and_not_a_gap(self):
        out = self.build([(3, "14", 56.0, 26.3, 12, 5, True), (1, "02", 56.0, 26.3, 50, 5, True)])
        self.assertEqual(out.n_strong.tolist(), [1, 0])
        self.assertEqual(out.slot.tolist(), ["02:1", "14:2"])

    def test_slices_of_one_pass_are_one_row_and_a_clipped_slice_is_left_out(self):
        a = scene_id(1, "02")
        row = {"status": "ok", "platform": "S1C", "orbit_state": "descending",
               "aoi_covered_frac": 0.25, "scored_water_km2": 5000.0, "sea_median_dn": 60.0}
        b = a.replace("T020000", "T020030", 1)
        c = a.replace("T020000", "T020100", 1)
        out = self.build([(1, "02", 56.0, 26.3, 50, 5, True)], [
            {**row, "scene_id": b, "acq_time": "2026-10-01T02:14:25Z"},
            {**row, "scene_id": c, "acq_time": "2026-10-01T02:14:50Z", "status": "no_overlap"}])
        self.assertEqual(len(out), 1)
        self.assertEqual(out.scene_ids[0], f"{a},{b}")
        self.assertAlmostEqual(float(out.aoi_covered_frac[0]), 0.55, places=5)
        self.assertEqual(float(out.scored_water_km2[0]), 12000.0)


if __name__ == "__main__":
    unittest.main()
