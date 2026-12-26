"""Which scenes a run takes.

The first real run found five scenes, took the newest four, and the fifth aged
out of the window before the next run: a gap nothing would ever fill. These
pin the order that prevents it.
"""

import os
import sys
import unittest
from datetime import datetime, timedelta, timezone
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

import sar_collect  # noqa: E402


def scene(day, hhmm):
    return {"scene_id": f"S1D_{day}{hhmm}", "acq_time": f"2026-09-{day}T{hhmm[:2]}:{hhmm[2:]}:00Z"}


class SelectTest(unittest.TestCase):
    def setUp(self):
        # newest first, as the search returns them
        self.scenes = [scene("16", "0206"), scene("16", "0207"),
                       scene("15", "0215"), scene("15", "0214"), scene("15", "0213")]

    def test_the_oldest_is_taken_first(self):
        """The oldest is the one about to leave the window."""
        todo = sar_collect.select(self.scenes, set(), 4)
        self.assertEqual([s["scene_id"] for s in todo],
                         ["S1D_150213", "S1D_150214", "S1D_150215", "S1D_160206"])

    def test_what_is_done_is_skipped_before_the_cap(self):
        done = {"S1D_150213", "S1D_150214"}
        todo = sar_collect.select(self.scenes, done, 2)
        self.assertEqual([s["scene_id"] for s in todo], ["S1D_150215", "S1D_160206"])

    def test_the_window_outlasts_a_long_outage(self):
        """Two weeks down must still heal by itself."""
        self.assertGreaterEqual(sar_collect.DEFAULT_HOURS, 14 * 24)
        # about 1.4 scenes a day reach the AOI; a run must take more than a day's worth
        self.assertGreater(sar_collect.DEFAULT_MAX_SCENES, 3)


class PlacesRefreshTest(unittest.TestCase):
    """The map's "recurs here" table is rebuilt after a run that wrote a scene;
    a failed rebuild is a failed run, because a stale table flags old places."""

    def run_main(self, refresh, argv=()):
        row = {k: 0 for k in ("scene_id", "acq_time", "orbit_state", "aoi_covered_frac",
                              "scored_water_km2", "sea_median_dn", "n_candidates",
                              "n_vessel_sized", "runtime_s", "status")}
        with mock.patch.object(sar_collect.sar_scene, "search", return_value=[scene("16", "0206")]), \
                mock.patch.object(sar_collect.sar_store, "list_files", return_value=[]), \
                mock.patch.object(sar_collect.sar_scene, "load_land_mask", return_value=None), \
                mock.patch.object(sar_collect, "process", return_value=row), \
                mock.patch.object(sar_collect.sar_places, "refresh", refresh), \
                mock.patch("builtins.print"):
            return sar_collect.main(list(argv))

    def test_a_run_that_wrote_a_scene_rebuilds_the_table(self):
        refresh = mock.Mock(return_value={"places": 1, "recurring": 0, "passes": 1})
        self.assertEqual(self.run_main(refresh), 0)
        refresh.assert_called_once()

    def test_a_failed_rebuild_turns_the_run_red(self):
        self.assertEqual(self.run_main(mock.Mock(side_effect=OSError("hub down"))), 1)

    def run_idle(self, files, argv=()):
        refresh = mock.Mock(return_value={})
        with mock.patch.object(sar_collect.sar_scene, "search", return_value=[]), \
                mock.patch.object(sar_collect.sar_store, "list_files", return_value=files), \
                mock.patch.object(sar_collect.sar_places, "refresh", refresh), \
                mock.patch("builtins.print"):
            self.assertEqual(sar_collect.main(list(argv)), 0)
        return refresh.call_count

    def test_a_missing_table_is_built_without_waiting_for_a_scene(self):
        both = [sar_collect.sar_places.PLACES_PATH, sar_collect.sar_places.PASSES_PATH]
        self.assertEqual(self.run_idle(both), 0)
        self.assertEqual(self.run_idle(both[:1]), 1)
        self.assertEqual(self.run_idle([], ["--dry-run"]), 0)

    def run_backfill(self, files, n, process):
        """A detector version with `files` on the Hub meets `n` old scenes."""
        scenes = [{"scene_id": f"S{i:03}", "acq_time": f"2026-10-01T00:{i // 60:02}:{i % 60:02}Z"}
                  for i in range(n)]
        refresh = mock.Mock(return_value={})
        with mock.patch.object(sar_collect.sar_scene, "search", return_value=scenes) as search, \
                mock.patch.object(sar_collect.sar_store, "list_files", return_value=files), \
                mock.patch.object(sar_collect.sar_scene, "load_land_mask", return_value=None), \
                mock.patch.object(sar_collect, "process", side_effect=process) as p, \
                mock.patch.object(sar_collect.sar_places, "refresh", refresh), \
                mock.patch("builtins.print"):
            sar_collect.main([])
        return search.call_args.args[0], p.call_count, refresh.call_count

    def test_a_new_version_goes_back_to_the_start_and_switches_when_whole(self):
        def fine(scene, land, **_):
            return mock.MagicMock()

        def outage(scene, land, **_):
            raise OSError("down")

        more = sar_collect.BACKFILL_SCENES + 1
        start, done, tables = self.run_backfill([], more, fine)
        self.assertTrue(start.startswith("2026-09-09"), start)
        # One is left, so the map must not be given the new tables yet.
        self.assertEqual((done, tables), (more - 1, 0))
        self.assertEqual(self.run_backfill([], 5, fine)[1:], (5, 1))
        self.assertEqual(self.run_backfill([], 5, outage)[1:], (5, 0))
        # One unreadable file does not hold it up.
        self.assertEqual(self.run_backfill([], 1, outage)[1:], (1, 1))

    def test_an_ordinary_run_keeps_its_window_and_cap(self):
        both = [sar_collect.sar_places.PLACES_PATH, sar_collect.sar_places.PASSES_PATH]
        start, done, _ = self.run_backfill(both, 20, lambda *a, **k: mock.MagicMock())
        self.assertFalse(start.startswith("2026-09-09"), start)
        self.assertEqual(done, sar_collect.DEFAULT_MAX_SCENES)

    def test_a_dry_run_writes_no_table(self):
        refresh = mock.Mock()
        self.assertEqual(self.run_main(refresh, ["--dry-run"]), 0)
        refresh.assert_not_called()


class UnreadableSceneTest(unittest.TestCase):
    """One broken file must not keep the daily run red for three weeks, and
    must not be lost in silence either."""

    NOW = datetime(2026, 12, 22, 12, tzinfo=timezone.utc)

    def red(self, days, hours=sar_collect.DEFAULT_HOURS):
        acq = (self.NOW - timedelta(days=days)).isoformat().replace("+00:00", "Z")
        return sar_collect.failure_is_red(acq, self.NOW, hours)

    def test_new_is_red_old_is_quiet_and_the_last_days_are_red_again(self):
        self.assertEqual([self.red(d) for d in (0.5, 4.9, 5.1, 12, 18.9, 19.1, 20.9)],
                         [True, True, False, False, False, True, True])

    def test_a_short_window_or_an_unknown_date_is_always_red(self):
        self.assertTrue(all(self.red(d, hours=72) for d in (0.5, 1.5, 2.9)))
        for bad in (None, "", "yesterday", "2026-12-20T02:14:16"):
            self.assertTrue(sar_collect.failure_is_red(bad, self.NOW, 504), bad)

    def run_main(self, ages, process):
        now = datetime.now(timezone.utc)
        scenes = [{"scene_id": f"S{a}", "acq_time": (now - timedelta(days=a)).isoformat()}
                  for a in ages]
        with mock.patch.object(sar_collect.sar_scene, "search", return_value=scenes), \
                mock.patch.object(sar_collect.sar_store, "list_files", return_value=[]), \
                mock.patch.object(sar_collect.sar_scene, "load_land_mask", return_value=None), \
                mock.patch.object(sar_collect, "process", side_effect=process) as p, \
                mock.patch.object(sar_collect.sar_places, "refresh", return_value={}), \
                mock.patch("builtins.print") as out:
            code = sar_collect.main([])
        return code, p.call_count, " ".join(str(c) for c in out.call_args_list)

    def test_an_old_failure_is_retried_and_reported_but_not_red(self):
        code, calls, out = self.run_main([10], OSError("truncated"))
        self.assertEqual((code, calls), (0, 1))
        self.assertIn("::warning::S10", out)
        self.assertIn("truncated", out)

    def test_an_outage_is_red_because_the_new_scene_fails_too(self):
        self.assertEqual(self.run_main([10, 1], OSError("down"))[:2], (1, 2))


if __name__ == "__main__":
    unittest.main(verbosity=2)
