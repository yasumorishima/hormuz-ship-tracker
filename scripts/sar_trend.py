"""Why one track of radar passes finds less: the measurements in docs/sar_trend.md.

    python scripts/sar_trend.py --data DIR      # DIR as sar_places.read_hub leaves it

Counts are strong vessel-sized detections per pass, never ships.
"""

import argparse
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src"))

import sar_places as places  # noqa: E402

SLOT = "14:1"
CELL_DEG = 0.3
DRAWS = 10_000


def read(data: Path, kind: str) -> pd.DataFrame:
    return pd.concat([pd.read_parquet(p) for p in sorted((data / "sar" / kind / "v1").glob("*.parquet"))],
                     ignore_index=True)


def slope(t, y, sea=None) -> dict:
    """OLS slope of y on t (per 30 days), its 95% interval, and a permutation p.

    With `sea`, that column is in the fit and the residuals of the sea-only fit
    are what is permuted."""
    from scipy.stats import t as student
    rng = np.random.default_rng(20261222)
    base = np.c_[np.ones(len(t))] if sea is None else np.c_[np.ones(len(t)), sea]
    x = np.c_[base, t]
    pick = np.linalg.pinv(x)[-1]
    b = float(pick @ y)
    fitted = base @ np.linalg.lstsq(base, y, rcond=None)[0]
    null = np.array([pick @ (fitted + rng.permutation(y - fitted)) for _ in range(DRAWS)])
    resid = y - x @ np.linalg.lstsq(x, y, rcond=None)[0]
    df = len(t) - x.shape[1]
    half = student.ppf(0.975, df) * np.sqrt(resid @ resid / df * (pick @ pick))
    return {"slope": b, "lo": b - half, "hi": b + half,
            "p": (1 + int((np.abs(null) >= abs(b) - 1e-12).sum())) / (DRAWS + 1)}


def percent(r: dict) -> dict:
    """A slope of log(count) as % per 30 days."""
    out = {k: round(100 * (float(np.exp(r[k])) - 1), 1) for k in ("slope", "lo", "hi")}
    return {**out, "p": round(r["p"], 4)}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", type=Path, required=True)
    ap.add_argument("--out", type=Path)
    args = ap.parse_args(argv)
    det, scenes = read(args.data, "det"), read(args.data, "scenes")
    passes = places.build_passes(det, scenes).set_index("pass")
    when = pd.to_datetime(passes.acq_time, format="ISO8601")
    passes["t"] = (when - when.min()).dt.total_seconds() / 86400 / 30
    s = places.strong(det, scenes)
    s["cell"] = [f"{55.6 + CELL_DEG * int((x - 55.6) // CELL_DEG):.1f}E {25.5 + CELL_DEG * int((y - 25.5) // CELL_DEG):.1f}N"
                 for x, y in zip(s.longitude, s.latitude)]
    slots = sorted(passes.slot.unique())

    def trend(d, slot, sea=False):
        q = passes[passes.slot == slot]
        n = d.groupby("pass").size().reindex(q.index).fillna(0).to_numpy(float)
        return percent(slope(q.t.to_numpy(), np.log(n + 0.5),
                             np.log(q.sea_median_dn.to_numpy(float)) if sea else None))

    def each_slot(d, sea=False):
        # A slot that does not see the place has nothing to say about it.
        seen = d["pass"].map(passes.slot).value_counts()
        return {k: trend(d, k, sea) for k in slots
                if seen.get(k, 0) >= (passes.slot == k).sum()}

    out = {"passes": len(passes), "first": passes.acq_time.iloc[0], "last": passes.acq_time.iloc[-1],
           "all": each_slot(s), "all_with_sea": each_slot(s, True),
           "snr_over": {str(k): each_slot(s[s.snr > k]) for k in (40, 100)}}

    # Fixed objects, as labelled on Sentinel-2.
    labelled = json.loads((ROOT / "docs" / "sar_recur_s2.json").read_text(encoding="utf-8"))["points"]
    fixed = [p for p in labelled if p["kind"] == "site" and p["label"] == "fixed"]
    at = places.xy_km([p["lon"] for p in fixed], [p["lat"] for p in fixed])
    out["fixed"] = {"n": len(fixed)}
    for k in slots:
        q = passes[passes.slot == k]
        share, snr = [], []
        for pid in q.index:
            d = s[s["pass"] == pid]
            gap = np.linalg.norm(places.xy_km(d.longitude, d.latitude)[:, None] - at[None], axis=2)
            hit = gap.min(axis=0) <= places.LINK_KM
            share.append(hit.mean())
            snr.append(np.median(np.log(d.snr.to_numpy()[gap.argmin(axis=0)][hit])) if hit.any() else np.nan)
        if np.isfinite(snr).all():
            out["fixed"][k] = {"mean_share": round(float(np.mean(share)), 2),
                               "share": {a: round(b, 3) for a, b in slope(q.t.to_numpy(), np.array(share)).items()},
                               "snr": percent(slope(q.t.to_numpy(), np.array(snr)))}

    # Where, and which.
    ids = list(passes.index[passes.slot == SLOT])
    a = s[s["pass"].isin(ids)]

    def ends(d):
        return [round(float(d["pass"].isin(w).sum() / 6), 1) for w in (ids[:6], ids[-6:])]

    cells = pd.DataFrame([{"cell": c, "first6": ends(d)[0], "last6": ends(d)[1],
                           "loss": float(d["pass"].isin(ids[:6]).sum() - d["pass"].isin(ids[-6:]).sum()) / 6}
                          for c, d in a.groupby("cell")]).sort_values("loss", ascending=False)
    top = cells[cells.loss.cumsum() - cells.loss < 0.8 * cells.loss.sum()]
    out["ends"] = ends(a)
    out["cells"] = [{**r, "loss": round(r["loss"], 1), "trend": each_slot(s[s.cell == r["cell"]])}
                    for r in top.to_dict("records")]
    inside = s.cell.isin(top.cell)
    out["top_cells"] = {"trend": each_slot(s[inside]), "with_sea": each_slot(s[inside], True)}
    out["other_cells"] = each_slot(s[~inside])
    known = places.build(det, scenes)
    known = known[known.recurring]
    gap = np.linalg.norm(places.xy_km(a.longitude, a.latitude)[:, None]
                         - places.xy_km(known.longitude, known.latitude)[None], axis=2).min(axis=1)
    out["groups"] = {name: {"ends": ends(a[k]), "trend": trend(a[k], SLOT)} for name, k in (
        ("under 100 m", a.length_m < 100), ("100-200 m", (a.length_m >= 100) & (a.length_m < 200)),
        ("200 m and over", a.length_m >= 200),
        ("at a recurring place", gap <= places.LINK_KM), ("elsewhere", gap > places.LINK_KM))}
    text = json.dumps(out, indent=1)
    if args.out:
        args.out.write_text(text + "\n", encoding="utf-8")
    print(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
