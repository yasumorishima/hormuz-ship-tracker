"""Choose and test the share in the "recurs" flag. Plan: docs/sar_recur_flag.md,
second rule.

  python scripts/sar_flag_eval.py --data <dir>    # writes docs/sar_recur_flag_v2.json

<dir> is what sar_places.read_hub leaves for v2 (its `sar/` folder is inside).
"""
import argparse
import json
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src"))
import sar_places as pl  # noqa: E402

SHARES = (0.0, 0.2, 0.3, 0.4, 0.5)
DRAWS = 20
HALF_FLOOR = 5


def flags(t, share, floor):
    return t[(t.n_passes >= floor) & (t.n_slots >= pl.MIN_SLOTS) & (t.n_passes >= share * t.n_looks)]


def one_chance(job):
    det, scenes, seed = job
    return pl.chance(det, scenes, seed=seed)


def first_rule(det, scenes, floor, seed=None):
    """The rule of November: passes counted along the whole chain."""
    d = pl.strong(det, scenes)
    xy = pl.xy_km(d.longitude, d.latitude)
    if seed is not None:
        a = np.random.default_rng(seed).uniform(0, 2 * np.pi, len(d))
        xy = xy + 0.5 * np.c_[np.cos(a), np.sin(a)]
    d["place"], d["x"], d["y"] = pl.link(xy, pl.LINK_KM), xy[:, 0], xy[:, 1]
    g = d.groupby("place")
    keep = (g["pass"].nunique() >= floor) & (g.slot.nunique() >= pl.MIN_SLOTS)
    return g[["x", "y"]].median()[keep]


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--data", required=True)
    ap.add_argument("--out", default=str(ROOT / "docs" / "sar_recur_flag_v2.json"))
    args = ap.parse_args()
    import pandas as pd
    det, sc = (pd.concat([pd.read_parquet(p) for p in
                          sorted((Path(args.data) / "sar" / k / "v2").glob("*.parquet"))])
               for k in ("det", "scenes"))
    ok = sc[sc.status == "ok"].sort_values("acq_time")
    order = list(dict.fromkeys(ok.scene_id.map(pl.pass_of)))
    half = len(order) // 2
    parts = {"first_half": (set(order[:half]), HALF_FLOOR),
             "second_half": (set(order[half:]), HALF_FLOOR), "all": (set(order), pl.MIN_PASSES)}
    report, tables = {"passes": len(order), "draws": DRAWS}, {}
    for name, (keep, floor) in parts.items():
        s = sc[sc.scene_id.map(pl.pass_of).isin(keep)]
        dd = det[det.scene_id.isin(s.scene_id)]
        real = tables[name] = pl.build(dd, s, min_passes=floor, min_share=0)
        with ProcessPoolExecutor(4) as ex:
            moved = list(ex.map(one_chance, [(dd, s, k) for k in range(DRAWS)]))
        r = report[name] = {"passes": len(keep), "floor": floor, "by_share": {}}
        for share in SHARES:
            n = len(flags(real, share, floor))
            c = float(np.mean([len(flags(m, share, floor)) for m in moved]))
            r["by_share"][str(share)] = {"flagged": n, "chance": round(c, 2),
                                         "ratio": round(c / n, 3) if n else None}
        n = len(first_rule(dd, s, floor))
        c = float(np.mean([len(first_rule(dd, s, floor, k)) for k in range(DRAWS)]))
        r["first_rule"] = {"flagged": n, "chance": round(c, 2), "ratio": round(c / n, 3)}
    fits = [s for s in SHARES
            if (report["first_half"]["by_share"][str(s)]["ratio"] or 1) <= 0.05]
    chosen = report["chosen_share"] = min(fits) if fits else None
    if chosen is not None:
        now = flags(tables["all"], chosen, pl.MIN_PASSES)
        xy = pl.xy_km(now.longitude, now.latitude)

        def near(x, y):
            return bool(len(xy)) and float(np.hypot(xy[:, 0] - x, xy[:, 1] - y).min()) <= pl.LINK_KM
        old = first_rule(det, sc, pl.MIN_PASSES)
        report["first_rule_places_kept"] = [sum(near(x, y) for x, y in old.to_numpy()), len(old)]
        sites = [p for p in json.loads((ROOT / "docs" / "sar_recur_s2.json").read_text())["points"]
                 if p["kind"] == "site"]
        report["optical"] = [{"label": p["label"], "lon": round(p["lon"], 4), "lat": round(p["lat"], 4),
                              "flagged": near(*pl.xy_km([p["lon"]], [p["lat"]])[0]),
                              "nearest_m": round(1000 * float(np.hypot(
                                  *(xy - pl.xy_km([p["lon"]], [p["lat"]])).T).min()))} for p in sites]
    Path(args.out).write_text(json.dumps(report, indent=1) + "\n")
    print(json.dumps(report, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
