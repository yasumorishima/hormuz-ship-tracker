"""Build docs/replay.json: the 2026-03/04 AIS archive, one position per vessel per hour.

The archive (positions.parquet on the Hugging Face dataset) is the only stretch
in which AIS was collected round the clock, so it is the only one the map can
play hour by hour. It is finished and does not grow; this runs by hand:

    python scripts/build_replay.py positions.parquet docs/replay.json

What is dropped, and why:
- speed missing or 40 kn and more: the same rule as the map and the snapshots.
- positions within FALSE_FIX_M of 25.5516 N 55.3814 E: 323 MMSIs reported that
  one point, which cannot be ships (docs/sar_recall_holdout.md).
"""

import json
import sys

import numpy as np
import pandas as pd

FALSE_FIX = (25.5516, 55.3814)
FALSE_FIX_M = 300
MAX_SPEED_KN = 40


def metres_from(lat, lon, point):
    return 1000 * np.hypot((lat - point[0]) * 110.95,
                           (lon - point[1]) * 111.32 * np.cos(np.radians(point[0])))


def last_text(values):
    kept = [v for v in values if isinstance(v, str) and v.strip()]
    return kept[-1].strip() if kept else ""


def build(df):
    df = df.copy()
    df["t"] = pd.to_datetime(df["timestamp"], format="ISO8601", utc=True)
    df = df.sort_values("t", kind="stable")
    false_fix = metres_from(df.latitude, df.longitude, FALSE_FIX) <= FALSE_FIX_M
    keep = df[(df.speed < MAX_SPEED_KN) & ~false_fix & df.latitude.notna() & df.longitude.notna()]
    start = keep.t.min().floor("D")
    keep = keep.assign(hour=((keep.t - start) // pd.Timedelta(hours=1)).astype(int))
    last = keep.groupby(["mmsi", "hour"], as_index=False).tail(1)

    vessels, index = [], {}
    for mmsi, g in keep.groupby("mmsi"):
        types = g.ship_type.dropna()
        types = types[types > 0]
        index[mmsi] = len(vessels)
        vessels.append([int(mmsi), last_text(g.ship_name),
                        int(types.iloc[-1]) if len(types) else 0, last_text(g.flag)])

    days = int(last.hour.max()) // 24 + 1
    hours = [[] for _ in range(days * 24)]
    for r in last.sort_values(["hour", "mmsi"]).itertuples():
        hours[r.hour].append([index[r.mmsi], round(r.latitude, 4), round(r.longitude, 4),
                              round(r.speed, 1)])
    return {"start": start.strftime("%Y-%m-%d"), "vessels": vessels, "hours": hours}


if __name__ == "__main__":
    source, target = sys.argv[1:3]
    replay = build(pd.read_parquet(source))
    with open(target, "w", encoding="utf-8") as f:
        json.dump(replay, f, separators=(",", ":"), ensure_ascii=False)
        f.write("\n")
    n = [len(h) for h in replay["hours"]]
    print(f"{len(replay['vessels'])} vessels, {len(n)} hours, {sum(n)} positions, "
          f"{n.count(0)} hours without one")
