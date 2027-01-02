"""Tests for the published map page.

The page is served from docs/, which GitHub Pages treats as the site root, so
it cannot reach data/ and needs its own copy of the land mask. A copy that
drifts is worse than no copy: the map would draw a coastline that no longer
matches the one the rendered snapshots are drawn on, and nothing would say so.
"""

import hashlib
import json
import re
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PAGE = ROOT / "docs" / "index.html"
SCRIPT = ROOT / "docs" / "map.js"
COMMON = ROOT / "docs" / "common.js"
MASK = ROOT / "data" / "land_mask.geojson"
MASK_COPY = ROOT / "docs" / "land_mask.geojson"


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


class LandMaskCopyTest(unittest.TestCase):
    def test_the_page_uses_the_same_coastline_as_the_snapshots(self):
        self.assertTrue(MASK_COPY.exists(), "docs/land_mask.geojson is missing")
        self.assertEqual(sha(MASK), sha(MASK_COPY),
                         "docs/land_mask.geojson has drifted from data/")

    def test_the_page_asks_for_it_by_a_path_that_resolves_from_docs(self):
        js = SCRIPT.read_text(encoding="utf-8")
        self.assertIn("fetch('land_mask.geojson')", js)
        for text in (js, PAGE.read_text(encoding="utf-8")):
            self.assertNotIn("../data/", text,
                             "docs/ is the site root; ../ escapes it")


class PageTest(unittest.TestCase):
    def setUp(self):
        self.html = PAGE.read_text(encoding="utf-8")
        # map.js and what it shares with the 3D view, as one text.
        self.js = (SCRIPT.read_text(encoding="utf-8") + chr(10)
                   + re.sub(r"^export ", "", COMMON.read_text(encoding="utf-8"), flags=re.M))
        self.both = self.html + chr(10) + self.js

    def test_the_sampling_caveat_is_on_the_page_itself(self):
        """Not only in the repository. Someone who opens the map and reads
        nothing else still has to be told."""
        for phrase in ("samples, not tracks", "not observed",
                       "unknown, not absent"):
            self.assertIn(phrase, self.html)

    def test_the_radar_caveat_is_on_the_page_itself(self):
        """The three things a radar circle is not: a ship, a track, clean
        near the shore."""
        for phrase in ("not ships", "once every two days", "one instant, not a track",
                       "recur in the same place", "Within 1&nbsp;km of the shore",
                       "AIS identity"):
            self.assertIn(phrase, self.html)

    def test_radar_detections_are_never_called_vessels_or_ships_in_a_count(self):
        """"1,633 vessels" is the sentence this project must not print."""
        self.assertIn("vessel-sized detections", self.js)
        self.assertNotRegex(self.js, r"\$\{counts\[\d\]\}</b> (vessels|ships)")

    def test_the_radar_default_matches_the_measured_threshold(self):
        sys.path.insert(0, str(ROOT / "src"))
        import sar_columns
        for js_name, py_name in (("SAR_MIN_SHORE_KM", "MAP_MIN_SHORE_KM"),
                                 ("SAR_MIN_SNR", "MAP_MIN_SNR")):
            m = re.search(rf"^const {js_name} = ([0-9.]+);$", self.js, re.M)
            self.assertIsNotNone(m, f"{js_name} is no longer a literal in map.js")
            self.assertEqual(float(m.group(1)), getattr(sar_columns, py_name))

    def test_the_radar_reads_the_detector_version_the_collector_writes(self):
        sys.path.insert(0, str(ROOT / "src"))
        import sar_places
        from sar_columns import DETECTOR_VERSION
        self.assertIn(f"const SAR_VERSIONS = ['{DETECTOR_VERSION}',", self.js)
        # The file the page switches on is the one the collector writes last.
        self.assertIn("sar/passes/${v}/passes.parquet", self.js)
        self.assertEqual(sar_places.PASSES_PATH, f"sar/passes/{DETECTOR_VERSION}/passes.parquet")
        self.assertEqual(sar_places.PLACES_PATH, f"sar/places/{DETECTOR_VERSION}/places.parquet")
        for table in ("places", "passes"):
            self.assertIn(f"${{sarPath('{table}')}}{table}.parquet", self.js)

    def test_the_recurrence_flag_matches_the_table_the_collector_writes(self):
        sys.path.insert(0, str(ROOT / "src"))
        import sar_places
        m = re.search(r"^const SAR_RECUR_M = ([0-9.]+);$", self.js, re.M)
        self.assertIsNotNone(m, "SAR_RECUR_M is no longer a literal in map.js")
        self.assertEqual(float(m.group(1)), sar_places.LINK_KM * 1000)

    def test_the_history_reads_the_table_the_collector_writes(self):
        sys.path.insert(0, str(ROOT / "src"))
        import sar_places
        m = re.search(r"const SAR_PASS_COLUMNS = \[(.*?)\];", self.js, re.S)
        asked = re.findall(r"'(\w+)'", m.group(1))
        self.assertGreater(len(asked), 5)
        self.assertLessEqual(set(asked), set(sar_places.PASS_COLUMNS))

    def test_the_radar_box_matches_the_grid(self):
        sys.path.insert(0, str(ROOT / "src"))
        import sar_columns as c
        self.assertIn(f"const SAR_BOX = [[{c.AOI_SOUTH}, {c.AOI_WEST}], "
                      f"[{c.AOI_NORTH}, {c.AOI_EAST}]];", self.js)

    def test_the_history_says_what_a_change_in_the_count_can_be(self):
        text = " ".join(self.html.split())
        for phrase in ("Not a ship count.", "within one chart only",
                       "rough sea hides targets"):
            self.assertIn(phrase, text)

    def test_the_recurrence_flag_never_says_not_a_ship(self):
        """Anchorages recur too (docs/sar_recur_s2.md): the flag may say
        "structure or anchorage", and must say the one shown may be a ship."""
        joined = re.sub(r"'\s*\+\s*'", "", self.js)       # undo 'a ' + 'b' line breaks
        self.assertIn("structure or an anchorage", joined)
        self.assertIn("may still be a ship", joined)
        self.assertIn("may still be a ship", " ".join(self.html.split()))
        flag = joined[joined.index("recurs in the same place</strong>"):
                      joined.index("may still be a ship")]
        self.assertNotIn("not", flag)

    def test_the_orange_numbers_are_the_ones_measured(self):
        """16/36/3 of 55 joins two studies: the places of the first that are
        still orange (11 fixed, 2 intermittent) and all of the second."""
        result = json.loads((ROOT / "docs" / "sar_orange_s2.json").read_text())
        new = {k: v["k"] for k, v in result["all"]["place"].items()}
        total = (new["fixed"] + 11, new["intermittent"] + 2, new["nothing"])
        self.assertEqual((total, sum(total)), ((16, 36, 3), result["n_orange"]))
        text = " ".join(self.html.split())
        for phrase in ("55か所ありました", "36か所は船など", "16か所は動かない物", "3か所は何も",
                       "There were 55 orange spots", "36 had a ship or other object",
                       "16 had something that never moved", "3 had nothing"):
            self.assertIn(phrase, text)

    def test_no_tile_provider_is_depended_on(self):
        """Every keyless dark tile service either wants a key now or will.
        The coastline this repository already ships cannot expire."""
        for host in ("basemaps.cartocdn.com", "tile.openstreetmap.org",
                     "stadiamaps.com", "mapbox.com"):
            self.assertNotIn(host, self.both)

    def test_third_party_code_is_pinned_to_an_exact_version(self):
        found = 0
        for host in (r"https://cdn\.jsdelivr\.net/npm/", r"https://unpkg\.com/"):
            for url in re.findall(host + r"([^/'\"]+)", self.both):
                self.assertRegex(url, r"@\d+\.\d+\.\d+$", f"{url} is not pinned")
                found += 1
        self.assertGreaterEqual(found, 3, "the imports vanished; this checked nothing")

    def test_the_page_says_the_radio_feed_is_over(self):
        text = " ".join(self.html.split())
        for phrase in ("No longer collected.", "aisstream.io, which closed in December 2026",
                       "いまは集めていません", "aisstream.io（2026年12月で終了）"):
            self.assertIn(phrase, text)

    def test_no_script_runs_inline(self):
        """The policy forbids inline script on purpose.

        An inline module would need 'unsafe-inline', which is exactly what
        would let an injected <img onerror=...> run — the thing the policy is
        here to stop. So the module lives in map.js.
        """
        self.assertIn('<script type="module" src="map.js">', self.html)
        self.assertNotIn('<script type="module">', self.html)

    def policy(self):
        """The directives themselves, not the prose around them. The first
        version of this test read the whole document and tripped over the word
        in its own explanatory comment."""
        m = re.search(
            r'http-equiv="Content-Security-Policy"\s+content="([^"]*)"', self.html)
        self.assertIsNotNone(m, "the page declares no Content-Security-Policy")
        return " ".join(m.group(1).split())

    def test_the_policy_allows_webassembly_but_not_eval(self):
        """hyparquet-compressors decodes through a WebAssembly module, which a
        policy without this directive blocks outright — measured, the page hung
        at "Loading positions" until it was added."""
        policy = self.policy()
        self.assertIn("'wasm-unsafe-eval'", policy)
        self.assertNotIn("'unsafe-eval'", policy.replace("'wasm-unsafe-eval'", ""))
        self.assertIn("default-src 'none'", policy)

    def test_the_policy_forbids_inline_script(self):
        """'unsafe-inline' in script-src would undo the reason for the policy."""
        script_src = [d for d in self.policy().split(";")
                      if d.strip().startswith("script-src")]
        self.assertEqual(len(script_src), 1, self.policy())
        self.assertNotIn("'unsafe-inline'", script_src[0])

    def test_values_from_the_dataset_are_escaped_before_they_become_markup(self):
        """A file name in the listing reaches the status line. Nothing outside
        this page may arrive as markup."""
        self.assertIn("const esc =", self.js)
        for expr in ("esc(e.message)", "esc(val)"):
            self.assertIn(expr, self.js)
        for expr in ("esc(e.message)}.`", "esc(label(p))", "esc(age)"):
            self.assertIn(expr, self.js)


class TransitsTest(unittest.TestCase):
    """Someone else's count, shown beside ours."""

    def setUp(self):
        self.html = " ".join(PAGE.read_text(encoding="utf-8").split())
        self.js = (ROOT / "docs" / "transits.js").read_text(encoding="utf-8")

    def test_the_page_says_whose_count_it_is_and_what_it_misses(self):
        for phrase in ("Source: </span>International Monetary Fund, PortWatch",
                       "Ships that switch their radio off are not in it",
                       "the two cannot be compared", "電波を切った船は入らない",
                       "この数とは比べられません"):
            self.assertIn(phrase, self.html)

    def test_the_policy_lets_it_reach_the_service_it_asks(self):
        host = re.search(r"const SERVICE = '(https://[^/]+)/", self.js).group(1)
        connect = re.search(r"connect-src ([^;]+);", self.html).group(1).split()
        self.assertIn(host, connect)

    def test_it_asks_for_a_summary_not_the_whole_series(self):
        self.assertIn("groupByFieldsForStatistics", self.js)
        self.assertIn("resultRecordCount: 7", self.js)
        self.assertIn("addEventListener('toggle'", self.js)

    def test_nothing_from_outside_becomes_markup(self):
        self.assertNotIn("innerHTML", self.js)


class ReplayTest(unittest.TestCase):
    def setUp(self):
        self.html = " ".join(PAGE.read_text(encoding="utf-8").replace("&nbsp;", " ").split())
        self.js = (ROOT / "docs" / "replay.js").read_text(encoding="utf-8")
        self.data = json.loads((ROOT / "docs" / "replay.json").read_text(encoding="utf-8"))

    def test_the_page_says_what_the_replay_is_not(self):
        for phrase in ("History, not now", "Dubai, hardly ever the strait",
                       "not the route sailed", "not the same as gone",
                       "Circles in two passes are not matched",
                       "nothing has been observed since"):
            self.assertIn(phrase, self.html)

    def test_the_dates_on_the_page_are_the_dates_in_the_file(self):
        self.assertEqual(self.data["start"], "2026-03-14")
        self.assertEqual(len(self.data["hours"]), 29 * 24)
        self.assertIn("14 March to 11 April 2026", self.html)

    def test_no_false_position_is_in_the_file(self):
        sys.path.insert(0, str(ROOT / "scripts"))
        import build_replay as b
        rows = [r for h in self.data["hours"] for r in h]
        self.assertGreater(len(rows), 10000)
        for i, lat, lon, speed in rows:
            self.assertLess(speed, b.MAX_SPEED_KN)
            self.assertGreater(b.metres_from(lat, lon, b.FALSE_FIX), b.FALSE_FIX_M - 10)
            self.assertLess(i, len(self.data["vessels"]))

    def test_the_builder_keeps_the_last_position_of_each_hour(self):
        sys.path.insert(0, str(ROOT / "scripts"))
        import build_replay as b
        import pandas as pd
        cols = ["mmsi", "timestamp", "latitude", "longitude", "speed",
                "ship_name", "ship_type", "flag"]
        got = b.build(pd.DataFrame([
            (1, "2026-03-14T06:50:00", 25.2, 55.0, 5.0, "A", 80.0, "PA"),
            (1, "2026-03-14T06:10:00", 25.1, 55.0, 5.0, "", None, "PA"),
            (1, "2026-03-14T06:55:00", 25.9, 55.0, 102.3, "A", 80.0, "PA"),
            (2, "2026-03-14T06:20:00", 25.5516, 55.3814, 0.0, "B", 70.0, "PA"),
        ], columns=cols))
        self.assertEqual(got["vessels"], [[1, "A", 80, "PA"]])
        self.assertEqual(got["hours"][6], [[0, 25.2, 55.0, 5.0]])
        self.assertEqual(sum(map(len, got["hours"])), 1)

    def test_vessel_names_are_escaped(self):
        for expr in ("esc(name ||", "esc(val)", "esc(text)"):
            self.assertIn(expr, self.js)


class View3dTest(unittest.TestCase):
    def setUp(self):
        self.raw = (ROOT / "docs" / "3d.html").read_text(encoding="utf-8")
        self.html = " ".join(self.raw.split())
        self.js = (ROOT / "docs" / "view3d.js").read_text(encoding="utf-8")

    def test_the_page_says_what_each_mark_is_and_what_is_not_observed(self):
        for phrase in ("over the past six hours", "History, not now", "hardly ever the strait",
                       "is drawn, not observed", "not the same as gone",
                       "not a ship count", "The bigger the disc, the longer the object",
                       "may still be a ship", "nothing was observed then",
                       "four times their true height",
                       "いまの様子ではありません", "印の数は船の数ではありません"):
            self.assertIn(phrase, self.html)

    def test_only_the_land_has_height(self):
        """Time and length once stood up as pillars; nobody could read them."""
        self.assertNotIn("Height is", self.html)
        self.assertNotIn("HOUR_KM", self.js)

    def test_it_shares_the_radar_rules_with_the_map(self):
        """A second copy of the thresholds would drift."""
        self.assertNotRegex(self.js, r"const SAR_\w+ =")
        for name in ("SAR_MIN_SHORE_KM", "SAR_MIN_SNR", "nearestPlace"):
            self.assertIn(name, self.js)

    def test_the_policy_is_as_strict_as_the_map(self):
        policy = " ".join(re.search(
            r'http-equiv="Content-Security-Policy"\s+content="([^"]*)"', self.raw).group(1).split())
        script = [d for d in policy.split(";") if d.strip().startswith("script-src")][0]
        self.assertNotIn("'unsafe-inline'", script)
        self.assertNotIn("'unsafe-eval'", script)
        self.assertIn("default-src 'none'", policy)

    def test_three_is_served_from_here_with_its_licence(self):
        name = re.search(r"from './(vendor/three-[0-9.]+\.js)'", self.js).group(1)
        head = (ROOT / "docs" / name).read_text(encoding="utf-8")[:400]
        self.assertIn("MIT License", head)

    def test_the_map_links_to_it_and_back(self):
        self.assertIn('href="3d.html"', PAGE.read_text(encoding="utf-8"))
        self.assertIn('href="./"', self.raw)

    def test_outside_values_are_escaped(self):
        for expr in ("esc(info.name)", "esc(k)", "esc(v)", "esc(passed(p))"):
            self.assertIn(expr, self.js)


class TerrainTest(unittest.TestCase):
    """docs/terrain.gz, read the way view3d.js reads it."""

    @classmethod
    def setUpClass(cls):
        import gzip
        import struct
        body = gzip.decompress((ROOT / "docs" / "terrain.gz").read_bytes())
        cls.grids, at = [], 0
        while at < len(body):
            west, north, step, columns, rows = struct.unpack_from("<3f2H", body, at)
            cls.grids.append((west, north, step, columns, rows, body[at + 16:at + 16 + columns * rows]))
            at += 16 + columns * rows
        cls.length_ok = at == len(body)

    def metres(self, lat, lon, reach, grid=1):
        west, north, step, columns, rows, code = self.grids[grid]
        r, c, k = round((north - lat) / step), round((lon - west) / step), round(reach / step)
        return max(4500 * (code[j * columns + i] / 255) ** 2
                   for j in range(r - k, r + k + 1) for i in range(c - k, c + k + 1))

    def test_the_file_is_whole(self):
        self.assertTrue(self.length_ok)
        self.assertEqual(len(self.grids), 2)

    def test_known_places_have_their_heights(self):
        # Averages over about a kilometre, so a little under the summits.
        self.assertTrue(1500 < self.metres(25.95, 56.17, .05) < 2000)   # Jebel Jais, 1,934 m
        self.assertTrue(1500 < self.metres(26.08, 56.23, .08) < 2100)   # Jebel Harim, 2,087 m
        self.assertLess(self.metres(25.0, 55.3, .05), 100)              # behind Dubai: dunes, 72 m

    def test_the_sea_has_no_relief(self):
        for lat, lon in ((26.55, 56.5), (25.5, 55.0), (25.3, 57.0)):
            self.assertEqual(self.metres(lat, lon, .1), 0)

    def test_the_page_uses_the_same_scale_and_credits_the_source(self):
        js = (ROOT / "docs" / "view3d.js").read_text(encoding="utf-8")
        builder = (ROOT / "scripts" / "build_terrain.py").read_text(encoding="utf-8")
        page = " ".join((ROOT / "docs" / "3d.html").read_text(encoding="utf-8").split())
        self.assertIn("const TOP_M = 4500;", js)
        self.assertIn("TOP_M = 4500\n", builder)
        self.assertIn("const RELIEF = 4;", js)
        self.assertIn("produced using Copernicus WorldDEM-90 © DLR e.V. 2010–2014 and © Airbus "
                      "Defence and Space GmbH 2014–2018 provided under COPERNICUS by the European "
                      "Union and ESA; all rights reserved", page)
        self.assertIn("do not incur any liability", page)


class ThemeTest(unittest.TestCase):
    PAGES = ("index.html", "3d.html")

    def text(self, name):
        return (ROOT / "docs" / name).read_text(encoding="utf-8")

    def test_both_pages_can_switch_and_set_the_theme_before_painting(self):
        for name in self.PAGES:
            html = self.text(name)
            self.assertIn('id="theme"', html)
            self.assertLess(html.index('<script src="theme.js">'), html.index("<style>"))

    def test_every_colour_a_script_asks_for_has_a_light_one(self):
        """A missing entry would be drawn as `undefined`, which is black."""
        table = re.search(r"const ON_LIGHT = \{(.*?)\n\};", self.text("common.js"), re.S).group(1)
        have = set(re.findall(r"'(#\w{6})':", table))
        asked = set()
        for name in ("common.js", "map.js", "replay.js", "view3d.js"):
            js = self.text(name)
            asked |= set(re.findall(r"tone\('(#\w{6})'\)", js))
            asked |= set(re.findall(r"const SEA = '(#\w{6})'", js))
        self.assertGreater(len(asked), 12)
        self.assertEqual(asked - have, set())

    def test_the_light_page_redefines_every_colour_variable(self):
        for name in self.PAGES:
            css = self.text(name)
            dark = re.search(r":root \{(.*?)\}", css, re.S).group(1)
            light = re.search(r':root\[data-theme="light"\] \{(.*?)\}', css, re.S).group(1)
            names = lambda block: set(re.findall(r"--([a-z-]+):", block))
            self.assertLessEqual(names(dark), names(light), name)

    def test_text_is_readable_in_both(self):
        def lum(h):
            c = [int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)]
            c = [x / 12.92 if x <= 0.03928 else ((x + 0.055) / 1.055) ** 2.4 for x in c]
            return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]

        def contrast(a, b):
            hi, lo = sorted((lum(a), lum(b)), reverse=True)
            return (hi + 0.05) / (lo + 0.05)

        for name in self.PAGES:
            for block in re.findall(r":root(?:\[data-theme=\"light\"\])? \{(.*?)\}", self.text(name), re.S):
                v = dict(re.findall(r"--([a-z-]+): (#\w{6})\b", block))
                for fg, bg in (("ink", "bg"), ("ink", "panel"), ("dim", "panel"),
                               ("accent", "panel"), ("note-ink", "note"), ("ink", "on")):
                    self.assertGreaterEqual(contrast(v[fg], v[bg]), 4.5, f"{name}: {fg} on {bg}")


if __name__ == "__main__":
    unittest.main(verbosity=2)
