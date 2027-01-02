"""Optical look at the orange places not checked before: chips, then scoring.

    python scripts/sar_orange_s2.py --work DIR --places places.parquet
    python scripts/sar_orange_s2.py --work DIR --score

Implements docs/sar_orange_s2.md (committed before this was run). Writes
`sheets1/` and `sheets2/` (montages under random codes) and `key.json`, which
is not to be read until `labels1.json` and `labels2.json` are both saved.
Needs requirements-test.txt plus pandas and Pillow; nothing secret.
"""

import argparse
import json
import logging
import math
import random
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT / "src"), str(ROOT / "scripts")]

import sar_places as sp  # noqa: E402
import sar_recur_s2 as first  # noqa: E402
import sar_scene  # noqa: E402

SEED = 20270102
MONTHS = ("2026-09", "2026-10", "2026-11", "2026-12")
MIN_DATES = 3
KNOWN_KM = 0.1
CONTROL_CLEAR_KM = 0.5
NORTH = 26.8
CATS = ["fixed", "intermittent", "nothing"]
PER_SHEET = 5
first.PERIOD = "2026-09-01T00:00:00Z/2026-12-31T23:59:59Z"
first.SCALE = 3


def pick_points(places_file):
    from scipy import ndimage
    from scipy.spatial import cKDTree
    orange = pd.read_parquet(places_file).query("recurring")
    known = [p for p in json.loads((ROOT / "docs/sar_recur_s2.json").read_text())["points"]
             if p["kind"] == "site"]
    xy = sp.xy_km(orange.longitude, orange.latitude)
    seen = cKDTree(sp.xy_km([p["lon"] for p in known], [p["lat"] for p in known]))
    new = orange[seen.query(xy)[0] > KNOWN_KM]
    dist_km = ndimage.distance_transform_edt(
        ~sar_scene.load_land_mask(), sampling=sar_scene.pixel_metres()) / 1000
    grid = sar_scene.aoi_grid()[0]
    tree = cKDTree(xy)
    rng = np.random.default_rng(SEED)
    points = []
    for r in new.itertuples():
        points.append({"kind": "place", "lon": r.longitude, "lat": r.latitude,
                       "passes": int(r.n_passes), "looks": int(r.n_looks),
                       "slots": r.slots, "snr_median": round(float(r.snr_median), 1)})
        cell = np.floor(sp.xy_km([r.longitude], [r.latitude])[0] / first.CELL_KM) * first.CELL_KM
        for _ in range(10000):
            x, y = cell + rng.uniform(0, first.CELL_KM, 2)
            lon, lat = x / sp.KM_PER_DEG_LON, y / sp.KM_PER_DEG_LAT
            col, row = (math.floor(v) for v in ~grid * (lon, lat))
            if (0 <= row < dist_km.shape[0] and 0 <= col < dist_km.shape[1]
                    and dist_km[row, col] >= 3 and tree.query([x, y])[0] >= CONTROL_CLEAR_KM):
                points.append({"kind": "control", "lon": lon, "lat": lat})
                break
        else:
            raise SystemExit(f"no water for a control near {r.longitude}, {r.latitude}")
    return points, len(orange)


def chips_for(pt):
    """The clearest usable date of each month."""
    px = first.CHIP_M // 10
    best = {}
    for f in first.s2_items(pt["lon"], pt["lat"]):
        scl = first.read_chip(f["assets"]["SCL"]["href"], pt["lon"], pt["lat"], first.CHIP_M, px)
        bad = float(np.isin(scl, first.BAD_SCL).mean())
        month = f["properties"]["datetime"][:7]
        rank = (bad, f["properties"]["eo:cloud_cover"], f["id"])
        if bad < first.MAX_BAD and (month not in best or rank < best[month][0]):
            best[month] = (rank, f)
    out = []
    for month in MONTHS:
        if month in best:
            (bad, *_), f = best[month]
            rgb = [first.read_chip(f["assets"][b]["href"], pt["lon"], pt["lat"], first.CHIP_M, px)
                   for b in ("B04", "B03", "B02")]
            out.append({"date": f["properties"]["datetime"][:10], "bad": round(bad, 3),
                        "rgb": np.dstack(rgb).astype(np.float32)})
    return out


def sheets(entries, folder):
    """entries: (code, montage) in code order, PER_SHEET to an image."""
    from PIL import Image, ImageDraw
    folder.mkdir(parents=True, exist_ok=True)
    for n in range(0, len(entries), PER_SHEET):
        part = entries[n:n + PER_SHEET]
        h = part[0][1].size[1] + 20
        sheet = Image.new("RGB", (max(m.size[0] for _, m in part), h * len(part)), (0, 0, 0))
        for i, (code, m) in enumerate(part):
            ImageDraw.Draw(sheet).text((4, i * h + 3), str(code), fill=(255, 255, 0), font_size=14)
            sheet.paste(m, (0, i * h + 20))
        sheet.save(folder / f"{n // PER_SHEET:02d}.png")


def build(work, places_file):
    points, n_orange = pick_points(places_file)
    logging.info("%d orange, %d points", n_orange, len(points))
    first.signed("")                      # one token before the threads start
    with ThreadPoolExecutor(8) as pool:
        chips = list(pool.map(chips_for, points))
    rnd = random.Random(SEED)
    key = {}
    for reader, mirror in (("1", False), ("2", True)):
        entries = []
        for i, code in enumerate(rnd.sample(range(100, 1000), len(points))):
            key[f"{reader}/{code}"] = i
            if len(chips[i]) >= MIN_DATES:
                entries.append((code, first.montage(chips[i], mirror)))
        sheets(sorted(entries, key=lambda e: e[0]), work / f"sheets{reader}")
    for pt, c in zip(points, chips):
        pt["dates"] = [x["date"] for x in c]
    (work / "key.json").write_text(json.dumps({"n_orange": n_orange, "points": points, "key": key}))
    logging.info("usable points: %d", sum(len(c) >= MIN_DATES for c in chips))


def interval(k, n):
    from scipy.stats import beta
    return [round(float(beta.ppf(0.025, k, n - k + 1)) if k else 0.0, 3),
            round(float(beta.ppf(0.975, k + 1, n - k)) if k < n else 1.0, 3)]


def score(work):
    saved = json.loads((work / "key.json").read_text())
    points = saved["points"]
    for reader in "12":
        for code, label in json.loads((work / f"labels{reader}.json").read_text()).items():
            if label not in CATS:
                raise SystemExit(f"{reader}/{code}: {label}")
            points[saved["key"][f"{reader}/{code}"]][f"reader{reader}"] = label
    used = [p for p in points if len(p["dates"]) >= MIN_DATES]
    if any("reader1" not in p or "reader2" not in p for p in used):
        raise SystemExit("some points have no label")

    def table(rows, reader):
        return {kind: {c: {"k": (k := sum(r[reader] == c for r in sel)), "n": len(sel),
                           "ci95": interval(k, len(sel))} for c in CATS}
                for kind in ("place", "control")
                if (sel := [r for r in rows if r["kind"] == kind])}

    a, b = [p["reader1"] for p in used], [p["reader2"] for p in used]
    north = [p for p in used if p["lat"] >= NORTH]
    return {"plan": "docs/sar_orange_s2.md", "n_orange": saved["n_orange"],
            "no_imagery": len(points) - len(used),
            "all": table(used, "reader1"), "north": table(north, "reader1"),
            "all_reader2": table(used, "reader2"), "north_reader2": table(north, "reader2"),
            "agreement": {"n": len(used),
                          "raw": round(sum(x == y for x, y in zip(a, b)) / len(used), 3),
                          "kappa": first.kappa(a, b, CATS)},
            "points": points}


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--work", required=True, type=Path)
    ap.add_argument("--places", type=Path)
    ap.add_argument("--score", action="store_true")
    args = ap.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    if args.score:
        out = score(args.work)
        (ROOT / "docs/sar_orange_s2.json").write_text(json.dumps(out, indent=1) + "\n")
        print(json.dumps({k: v for k, v in out.items() if k != "points"}, indent=1))
    else:
        build(args.work, args.places)


if __name__ == "__main__":
    main()
