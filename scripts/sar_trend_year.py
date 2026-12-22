"""The same track one year earlier: the second question in docs/sar_trend.md.

    python scripts/sar_trend_year.py --fetch 2025 --data DIR25      # runs the detector, writes nothing to the Hub
    python scripts/sar_trend_year.py --compare DIR25 DIR26 --out docs/sar_trend_year.json

DIR26 is what sar_places.read_hub downloads. Scenes are read three at a time.
"""

import argparse
import json
import sys
from concurrent.futures import ProcessPoolExecutor
from functools import partial
from pathlib import Path

import numpy as np
import pandas as pd
import pyarrow.parquet as pq

import sar_trend as trend

import sar_detect  # noqa: E402
import sar_places  # noqa: E402
import sar_scene  # noqa: E402
import sar_store  # noqa: E402
from sar_columns import MASK_SOURCE  # noqa: E402


def one(out: Path, scene: dict) -> str:
    paths = [out / sar_store.det_path(scene["scene_id"]), out / sar_store.scene_path(scene["scene_id"])]
    if paths[1].exists():
        return f"{scene['scene_id']} already there"
    image, covered = sar_scene.read_scene(scene["href"])
    found, stats, status = [], {}, "no_overlap"
    if covered >= 0.02:                       # sar_collect.MIN_COVERED
        found, stats = sar_detect.detect(image, sar_scene.load_land_mask(), sar_scene.aoi_grid()[0],
                                         sar_scene.pixel_metres())
        status = "ok"
    row = sar_store.scene_row(scene, stats, covered, 0.0, status=status, mask_source=MASK_SOURCE)
    tables = (sar_store._table(sar_store.decorate(found, scene), sar_store.DETECTION_SCHEMA),
              sar_store._table([row], sar_store.SCENE_SCHEMA))
    for path, table in zip(paths, tables):
        path.parent.mkdir(parents=True, exist_ok=True)
        pq.write_table(table, path)
    return f"{scene['acq_time']} {status} {covered:.2f} {row['n_vessel_sized']}"


def fetch(year: int, out: Path) -> None:
    # Start times 14:15 to 14:17: the track wanders by a minute between satellites.
    scenes = [s for s in sar_scene.search(f"{year}-09-09T00:00:00Z", f"{year}-12-22T00:00:00Z")
              if s["scene_id"][26:30] in ("1415", "1416", "1417")]
    with ProcessPoolExecutor(3) as pool:
        for line in pool.map(partial(one, out), scenes):
            print(line, flush=True)


def compare(dirs: list[Path]) -> dict:
    told = json.loads((trend.ROOT / "docs" / "sar_trend.json").read_text(encoding="utf-8"))
    top = [c["cell"] for c in told["cells"]]
    out = {}
    for data in dirs:
        det, scenes = trend.read(data, "det"), trend.read(data, "scenes")
        p = sar_places.build_passes(det, scenes).set_index("pass")
        # The first slice of the 2025 passes can start at 14:15:59.
        p = p[[t[11:16] in ("14:15", "14:16", "14:17") for t in p.acq_time]]
        when = pd.to_datetime(p.acq_time, format="ISO8601")
        t = ((when - when.min()).dt.total_seconds() / 86400 / 30).to_numpy()
        s = sar_places.strong(det, scenes)
        s = s[s["pass"].isin(p.index)]
        cell = pd.Series([f"{55.6 + 0.3 * int((x - 55.6) // 0.3):.1f}E {25.5 + 0.3 * int((y - 25.5) // 0.3):.1f}N"
                          for x, y in zip(s.longitude, s.latitude)], index=s.index)
        groups = {"all": cell.notna(), "six cells": cell.isin(top), "other cells": ~cell.isin(top),
                  **{c: cell == c for c in top}}
        year = {"passes": list(p.index)}
        for name, keep in groups.items():
            n = s[keep].groupby("pass").size().reindex(p.index).fillna(0).to_numpy(float)
            year[name] = {"counts": n.astype(int).tolist(), "first6": round(float(n[:6].mean()), 1),
                          "last6": round(float(n[-6:].mean()), 1),
                          "trend": trend.percent(trend.slope(t, np.log(n + 0.5)))}
            c = np.array([i.startswith("S1C") for i in p.index])
            if name in ("all", "six cells"):
                year[name]["trend_s1c_only"] = trend.percent(trend.slope(t[c], np.log(n[c] + 0.5)))
        out[p.acq_time.iloc[0][:4]] = year
    return out


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--fetch", type=int, metavar="YEAR")
    ap.add_argument("--data", type=Path)
    ap.add_argument("--compare", type=Path, nargs=2)
    ap.add_argument("--out", type=Path)
    args = ap.parse_args(argv)
    if args.fetch:
        fetch(args.fetch, args.data)
    if args.compare:
        text = json.dumps(compare(args.compare), indent=1)
        if args.out:
            args.out.write_text(text + "\n", encoding="utf-8")
        print(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
