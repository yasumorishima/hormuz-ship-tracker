#!/bin/bash
# Fetch what the page needs into <work>: the public dataset files it reads, and
# the CDN libraries, at the versions the page names (headless Chromium cannot
# reach either through the cloud proxy). No secret is used.
# Usage: bash .claude/skills/verify/setup.sh <work>    (from the repo root)
set -euo pipefail
repo=$PWD; mkdir -p "$1/hub" "$1/lib"; work=$(cd "$1" && pwd)
ver() { grep -rhoE "$1@[0-9.]+" "$repo/docs/index.html" "$repo/docs/common.js" | head -1; }
cd "$work/lib"
[ -f package.json ] || npm init -y >/dev/null
npm install --silent --no-audit --no-fund "$(ver leaflet)" "$(ver hyparquet)" "$(ver hyparquet-compressors)" esbuild@0.24.0
for m in hyparquet hyparquet-compressors; do
  echo "export * from '$m'" | npx esbuild --bundle --format=esm --log-level=error --outfile="$m.js"
done
cd "$work"
python3 - "$work" <<'P'
import concurrent.futures as cf, json, pathlib, subprocess, sys
import pyarrow.parquet as pq
work = pathlib.Path(sys.argv[1]); hub = work / "hub"
base = "https://huggingface.co/"
name = "datasets/yasumorishima/hormuz-ais"
curl = lambda *a: subprocess.run(["curl", "-sSfL", "--retry", "4", *a], check=True, capture_output=True).stdout
url, paths = f"{base}api/{name}/tree/main?recursive=true", []
while url:                                   # the listing is paged
    head = work / "head.txt"
    paths += [e["path"] for e in json.loads(curl("-D", str(head), url)) if e["type"] == "file"]
    url = next((part.split("<")[1].split(">")[0] for line in head.read_text().splitlines()
                if line.lower().startswith("link:") for part in line.split(",") if 'rel="next"' in part), None)
newest = [max(p for p in paths if p.startswith(d)) for d in ("raw/", "daily/") if any(p.startswith(d) for p in paths)]
want = [p for p in paths if p.startswith("sar/")] + newest
def get(p):
    f = hub / p; f.parent.mkdir(parents=True, exist_ok=True)
    if not f.exists() or not p.startswith(("sar/det/", "sar/scenes/")):   # those two never change
        curl("-o", str(f), f"{base}{name}/resolve/main/{p}")
with cf.ThreadPoolExecutor(12) as ex: list(ex.map(get, want))
(work / "listing.json").write_text(json.dumps([{"type": "file", "path": p} for p in want]))
# What the page should draw, counted here from the detections themselves and
# not from the table the page reads: 3 km or more from shore and SNR over 20.
truth = []
# The page reads the newest version whose passes table is on the Hub.
ver = next(v for v in ("v2", "v1") if (hub / f"sar/passes/{v}/passes.parquet").exists())
for r in pq.read_table(hub / f"sar/passes/{ver}/passes.parquet").to_pylist():
    n, ids = 0, r["scene_ids"]
    for i in ids.split(",") if isinstance(ids, str) else ids:
        for d in pq.read_table(hub / f"sar/det/{ver}/{i.strip()}.parquet").to_pylist():
            n += bool(d["vessel_sized"] and d["dist_to_land_km"] >= 3 and d["snr"] > 20)
    truth.append({"at": str(r["acq_time"]).replace("T", " ")[:16], "n": n})
truth.sort(key=lambda t: t["at"])
(work / "truth.json").write_text(json.dumps(truth))
print(f"{len(want)} files, {len(truth)} passes, newest {truth[-1]}")
P
