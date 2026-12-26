"""Are strong detections in the wrong place because of tie-point heights?

The plan is docs/sar_geoloc.md, committed before any height was read.

  python scripts/sar_geoloc.py --work <dir>     # writes docs/sar_geoloc.json

Reads the Hub's detections (anonymous) and each scene's annotation file, about
200 MB in all.
"""
import argparse
import json
import sys
import urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src"))
import sar_places as pl  # noqa: E402
import sar_scene  # noqa: E402
from sar_survey import _footprints  # noqa: E402

RADIUS_KM = 0.1
OFFSET_KM = 0.5
SEED = 20261226
BOOT = 1000
FIELDS = ("line", "pixel", "latitude", "longitude", "height", "incidenceAngle")


def annotation(feature) -> bytes:
    """The main annotation. The catalogue's link points at the RFI report on
    newer scenes, which sits one folder below it."""
    href = feature["assets"]["schema-product-vv"]["href"]
    href = href.replace("/rfi/", "/").replace("rfi-", "")
    with urllib.request.urlopen(sar_scene.sign(href), timeout=60) as r:
        return r.read()


def grid(feature, cache: Path):
    path = cache / f"{feature['id']}.npz"
    if not path.exists():
        for attempt in range(4):
            try:
                root = ET.fromstring(annotation(feature))
                break
            except OSError:
                if attempt == 3:
                    raise
        g = np.array([[float(p.find(n).text) for n in FIELDS]
                      for p in root.iter("geolocationGridPoint")])
        im = root.find(".//imageInformation")
        np.savez(path, g=g, heading=float(root.find(".//platformHeading").text),
                 shape=[int(im.find("numberOfLines").text), int(im.find("numberOfSamples").text)])
    z = np.load(path)
    return z["g"], float(z["heading"]), tuple(z["shape"])


class Scene:
    def __init__(self, g, heading, shape):
        from rasterio.control import GroundControlPoint
        from rasterio.transform import GCPTransformer
        from scipy.interpolate import RegularGridInterpolator
        self.shape = shape
        self.gdal = GCPTransformer([GroundControlPoint(row=a[0], col=a[1], x=a[3], y=a[2], z=a[4])
                                    for a in g])
        lines, pixels = np.unique(g[:, 0]), np.unique(g[:, 1])
        assert len(lines) * len(pixels) == len(g)
        g = g[np.lexsort((g[:, 1], g[:, 0]))].reshape(len(lines), len(pixels), len(FIELDS))
        look = np.deg2rad(heading + 90)
        away = g[..., 4] / np.tan(np.deg2rad(g[..., 5])) / 1000       # km, from the satellite
        xy = np.stack([g[..., 3] * pl.KM_PER_DEG_LON, g[..., 2] * pl.KM_PER_DEG_LAT], -1)
        sea = xy - away[..., None] * [np.sin(look), np.cos(look)]
        self.sea = RegularGridInterpolator((lines, pixels), sea, bounds_error=False, fill_value=None)

    def pixel(self, lon, lat):
        row, col = self.gdal.rowcol(np.asarray(lon, float), np.asarray(lat, float), op=lambda v: v)
        return np.asarray(row, float), np.asarray(col, float)

    def covers(self, lon, lat):
        r, c = self.pixel(lon, lat)
        return (r >= 0) & (r < self.shape[0]) & (c >= 0) & (c < self.shape[1])

    def at_sea_level(self, lon, lat):
        return self.sea(np.c_[self.pixel(lon, lat)])


def opportunities(query, target_xy, passes, slots, pass_slot, cover):
    """Per detection: (chances, hits) in passes of its own slot and of others."""
    from scipy.spatial import cKDTree
    out = {k: np.zeros((len(query), 2)) for k in ("same", "other")}
    for p, slot in pass_slot.items():
        mine = passes == p
        ask = cover[p] & ~mine
        near = np.zeros(len(query), bool)
        if mine.any():
            near = cKDTree(target_xy[mine]).query(query, distance_upper_bound=RADIUS_KM)[0] <= RADIUS_KM
        for k, sel in (("same", ask & (slots == slot)), ("other", ask & (slots != slot))):
            out[k][sel, 0] += 1
            out[k][sel & near, 1] += 1
    return out


def share(o, sel, passes, rng):
    """Hits per chance, with an interval from resampling whole passes."""
    def rate(a):
        return a[:, 1].sum() / a[:, 0].sum() if a[:, 0].sum() else float("nan")
    names = np.unique(passes[sel])
    sums = np.array([o[sel & (passes == p)].sum(0) for p in names])
    draws = sums[rng.integers(0, len(names), (BOOT, len(names)))].sum(1)
    lo, hi = np.percentile(draws[:, 1] / draws[:, 0], [2.5, 97.5])
    return {"share": round(rate(o[sel]), 4), "ci95": [round(lo, 4), round(hi, 4)],
            "chances": int(o[sel, 0].sum()), "detections": int(sel.sum())}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--work", required=True)
    ap.add_argument("--out", default=str(ROOT / "docs" / "sar_geoloc.json"))
    args = ap.parse_args()
    work = Path(args.work)
    (work / "grids").mkdir(parents=True, exist_ok=True)
    import pandas as pd
    have = work / "data" / "sar"
    if have.exists():
        det, sc = (pd.concat([pd.read_parquet(p) for p in sorted((have / k / "v1").glob("*.parquet"))])
                   for k in ("det", "scenes"))
    else:
        det, sc = pl.read_hub(work / "data", "v1")
    d = pl.strong(det, sc)
    ok = sc[sc.status == "ok"]
    feats = _footprints(list(ok.scene_id))
    with ThreadPoolExecutor(8) as ex:
        scenes = dict(zip(feats, ex.map(lambda f: Scene(*grid(f, work / "grids")), feats.values())))
    assert set(scenes) == set(ok.scene_id)

    now = pl.xy_km(d.longitude, d.latitude)
    fixed = np.zeros_like(now)
    for sid, s in scenes.items():
        m = (d.scene_id == sid).to_numpy()
        if m.any():
            fixed[m] = s.at_sea_level(d.longitude[m], d.latitude[m])
    shift = fixed - now
    passes, slots = d["pass"].to_numpy(), d.slot.to_numpy()
    pass_slot = {pl.pass_of(i): pl.slot_of(t) for i, t in zip(ok.scene_id, ok.acq_time.astype(str))}
    cover = {p: np.zeros(len(d), bool) for p in pass_slot}
    for sid, s in scenes.items():
        cover[pl.pass_of(sid)] |= s.covers(d.longitude, d.latitude)

    ang = np.random.default_rng(SEED).uniform(0, 2 * np.pi, len(d))
    away = OFFSET_KM * np.c_[np.cos(ang), np.sin(ang)]
    band = {"3-10": d.dist_to_land_km.between(3, 10, inclusive="left").to_numpy(),
            "10+": (d.dist_to_land_km >= 10).to_numpy()}
    report = {"scenes": len(scenes), "passes": len(pass_slot), "detections": len(d),
              "radius_km": RADIUS_KM, "offset_km": OFFSET_KM,
              "newest": str(ok.acq_time.max()), "shift_m": {}, "share": {}}
    for b, sel in band.items():
        m = 1000 * np.hypot(*shift[sel].T)
        report["shift_m"][b] = {f"p{q}": round(float(np.percentile(m, q)), 1) for q in (10, 50, 90, 99)}
        for o in sorted(set(d.orbit_state)) if "orbit_state" in d else []:
            e = shift[sel & (d.orbit_state == o).to_numpy()]
            report["shift_m"][b][f"median_east_{o}"] = round(float(1000 * np.median(e[:, 0])), 1)
    for name, xy in (("now", now), ("corrected", fixed), ("opposite_sign", now - shift)):
        for what, q in (("found", xy), ("chance", xy + away)):
            o = opportunities(q, xy, passes, slots, pass_slot, cover)
            for b, sel in band.items():
                for k in ("other", "same"):
                    report["share"].setdefault(b, {}).setdefault(k, {}).setdefault(name, {})[what] = \
                        share(o[k], sel, passes, np.random.default_rng(SEED))
                    if k == "other" and what == "found":
                        report["share"][b][k][name]["by_slot"] = {
                            s: share(o[k], sel & (slots == s), passes, np.random.default_rng(SEED))
                            for s in sorted(set(slots)) if (sel & (slots == s)).any()}
    Path(args.out).write_text(json.dumps(report, indent=1) + "\n")
    np.savez(work / "xy.npz", now=now, fixed=fixed)
    d.to_parquet(work / "strong.parquet")
    for b in band:
        print(b, report["shift_m"][b])
        for k in ("other", "same"):
            for n, v in report["share"][b][k].items():
                print(f"  {k:5} {n:13} {v['found']['share']:.3f} {v['found']['ci95']}  chance {v['chance']['share']:.3f}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
