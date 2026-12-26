"""Did placing the image at sea level work? The plan is docs/sar_v2.md.

  python scripts/sar_v2_eval.py --work <dir>     # writes docs/sar_v2.json

<dir>/data and <dir>/v2 hold the Hub's `sar/` layout for v1 and v2, and
<dir>/grids the tie points scripts/sar_geoloc.py leaves.
"""
import argparse
import json
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT / "src"), str(ROOT / "scripts")]
import sar_geoloc as sg  # noqa: E402
import sar_places as pl  # noqa: E402

PAIR_KM, CELL_M = 0.6, 40
BANDS = {"3-10": (3, 10), "10+": (10, 1e9)}
RATE_BANDS = {"0.2-1": (0.2, 1), "1-3": (1, 3), **BANDS}


def direction_offset(up, down):
    """Median ascending-minus-descending offset around the commonest one, in m."""
    from scipy.spatial import cKDTree
    near = cKDTree(down).query_ball_point(up, PAIR_KM)
    e = 1000 * np.concatenate([up[i] - down[j] for i, j in enumerate(near) if j])
    edges = np.arange(-600, 601, CELL_M)
    h, x, y = np.histogram2d(e[:, 0], e[:, 1], bins=edges)
    i, j = np.unravel_index(h.argmax(), h.shape)
    m = np.hypot(e[:, 0] - x[i] - CELL_M / 2, e[:, 1] - y[j] - CELL_M / 2) < 1.5 * CELL_M
    east, north = np.median(e[m], 0)
    return {"east_m": round(float(east), 1), "north_m": round(float(north), 1),
            "size_m": round(float(np.hypot(east, north)), 1),
            "peak_pairs": int(h.max()), "typical_cell": float(np.median(h[h > 0]))}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--work", required=True)
    ap.add_argument("--out", default=str(ROOT / "docs" / "sar_v2.json"))
    args = ap.parse_args()
    work = Path(args.work)
    import pandas as pd
    tables = {}
    for v, base in (("v1", work / "data" / "sar"), ("v2", work / "v2" / "sar")):
        tables[v] = [pd.concat([pd.read_parquet(p) for p in sorted((base / k / v).glob("*.parquet"))])
                     for k in ("det", "scenes")]
    ids = {v: set(t[1].scene_id) for v, t in tables.items()}
    if ids["v1"] != ids["v2"]:
        raise SystemExit(f"not the same scenes: {len(ids['v1'] ^ ids['v2'])} differ")
    report = {"radius_km": sg.RADIUS_KM}
    footprints = {}
    for v, (det, sc) in tables.items():
        ok = sc[sc.status == "ok"]
        for i in ok.scene_id:
            if i not in footprints:
                z = np.load(work / "grids" / f"{i}.npz")
                footprints[i] = sg.Scene(z["g"], float(z["heading"]), tuple(z["shape"]))
        d = pl.strong(det, sc)
        xy = pl.xy_km(d.longitude, d.latitude)
        up = d.slot.str.startswith("14").to_numpy()
        passes, slots = d["pass"].to_numpy(), d.slot.to_numpy()
        pass_slot = {pl.pass_of(i): pl.slot_of(t)
                     for i, t in zip(ok.scene_id, ok.acq_time.astype(str))}
        cover = {p: np.zeros(len(d), bool) for p in pass_slot}
        for i in ok.scene_id:
            cover[pl.pass_of(i)] |= footprints[i].covers(d.longitude, d.latitude)
        ang = np.random.default_rng(sg.SEED).uniform(0, 2 * np.pi, len(d))
        away = sg.OFFSET_KM * np.c_[np.cos(ang), np.sin(ang)]
        o = {w: sg.opportunities(q, xy, passes, slots, pass_slot, cover)
             for w, q in (("found", xy), ("chance", xy + away))}
        r = report[v] = {"scenes_ok": len(ok), "passes": len(pass_slot), "strong": len(d),
                         "strong_per_pass": round(len(d) / len(pass_slot), 1),
                         "scored_water_km2": round(float(ok.scored_water_km2.sum())),
                         "offset": {}, "recurrence": {}}
        for b, (lo, hi) in BANDS.items():
            sel = d.dist_to_land_km.between(lo, hi, inclusive="left").to_numpy()
            r["offset"][b] = direction_offset(xy[sel & up], xy[sel & ~up])
            r["recurrence"][b] = {k: {w: sg.share(o[w][k], sel, passes, np.random.default_rng(sg.SEED))
                                      for w in o} for k in ("other", "same")}
            r["recurrence"][b]["other_by_slot"] = {
                s: {w: sg.share(o[w]["other"], sel & (slots == s), passes,
                                np.random.default_rng(sg.SEED)) for w in o}
                for s in sorted(set(slots))}
        vs = det[det.scene_id.isin(ok.scene_id) & det.vessel_sized.astype(bool)]
        r["vessel_sized_by_km"] = {b: int(vs.dist_to_land_km.between(lo, hi, inclusive="left").sum())
                                   for b, (lo, hi) in RATE_BANDS.items()}
        r["places_recurring"] = int(pl.build(det, sc).recurring.sum())
        r["places_recurring_chance"] = int(pl.chance(det, sc).recurring.sum())
    Path(args.out).write_text(json.dumps(report, indent=1, default=float) + "\n")
    for v in tables:
        r = report[v]
        print(v, {k: r[k] for k in r if k not in ("offset", "recurrence")})
        for b in BANDS:
            f = r["recurrence"][b]
            print("  ", b, "offset", r["offset"][b])
            for k in ("other", "same"):
                print("     ", k, f[k]["found"]["share"], f[k]["found"]["ci95"], "chance", f[k]["chance"]["share"])
            print("      other by slot", {s: (q["found"]["share"], q["chance"]["share"])
                                          for s, q in f["other_by_slot"].items()})
    return 0


if __name__ == "__main__":
    sys.exit(main())
