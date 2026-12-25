"""Heights of the land for the 3D page -> docs/terrain.gz. Run by hand.

Source: Copernicus DEM GLO-90, public, no account. Two grids of node heights
over the same land as docs/land_mask.geojson: 0.04 degrees everywhere, 0.01
degrees around the strait. One byte a node, 255 * sqrt(metres / TOP_M), row by
row from the north-west; 0 is "draw the flat land instead" and is given to
every node that has sea next to it, so the coastline on screen stays the one
the rest of the site draws.

    python scripts/build_terrain.py
"""
import gzip
import json
import os
import struct
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import rasterio
from rasterio.enums import Resampling
from rasterio.features import rasterize
from rasterio.transform import from_origin

ROOT = Path(__file__).resolve().parent.parent
WEST, SOUTH, EAST, NORTH = 47, 21, 61, 31.5
CELL = 0.005                       # the mosaic both grids are averaged from
TOP_M = 4500
GRIDS = [                          # west, north, step, columns, rows
    (47.0, 31.5, 0.04, 351, 263),
    (54.2, 28.3, 0.01, 441, 441),
]
URL = ("https://copernicus-dem-90m.s3.amazonaws.com/Copernicus_DSM_COG_30_N{0:02d}_00_E{1:03d}_00_DEM/"
       "Copernicus_DSM_COG_30_N{0:02d}_00_E{1:03d}_00_DEM.tif")


def tile(at):
    lat, lon = at
    n = round(1 / CELL)
    for attempt in range(4):
        try:
            with rasterio.open(URL.format(lat, lon)) as src:
                return at, src.read(1, out_shape=(n, n), resampling=Resampling.average)
        except rasterio.errors.RasterioIOError as e:
            if "404" in str(e) or "does not exist" in str(e):
                return at, None    # all sea
            if attempt == 3:
                raise


def mosaic():
    n = round(1 / CELL)
    out = np.zeros((11 * n, 14 * n), "float32")
    tiles = [(lat, lon) for lat in range(21, 32) for lon in range(47, 61)]
    with ThreadPoolExecutor(16) as pool:
        for (lat, lon), z in pool.map(tile, tiles):
            if z is None:
                continue
            r, c = (31 - lat) * n, (lon - 47) * n
            out[r:r + n, c:c + n] = z
    return out                     # its north edge is 32 N


def node_means(z, west, north, step, columns, rows):
    """The mean height of the cell around each node."""
    half = max(1, round(step / CELL / 2))
    padded = np.pad(z, half, mode="edge")
    total = np.pad(padded.cumsum(0, "float64").cumsum(1), ((1, 0), (1, 0)))
    r = np.round((32 - north + np.arange(rows) * step) / CELL).astype(int).clip(0, z.shape[0])[:, None]
    c = np.round((west - WEST + np.arange(columns) * step) / CELL).astype(int).clip(0, z.shape[1])[None, :]
    k = 2 * half
    return (total[r + k, c + k] - total[r, c + k] - total[r + k, c] + total[r, c]) / k ** 2


def inland(shapes, west, north, step, columns, rows):
    """Nodes whose eight neighbours, and all between, are land."""
    fine = 4
    t = from_origin(west - step, north + step, step / fine, step / fine)
    sea = rasterize(shapes, ((rows + 2) * fine, (columns + 2) * fine), transform=t) == 0
    # the edge of the drawn land is not a coast
    lat = north + step - (np.arange(sea.shape[0]) + .5) * step / fine
    lon = west - step + (np.arange(sea.shape[1]) + .5) * step / fine
    sea[(lat > NORTH) | (lat < SOUTH), :] = False
    sea[:, (lon < WEST) | (lon > EAST)] = False
    total = np.pad(sea.cumsum(0).cumsum(1), ((1, 0), (1, 0)))
    r = (np.arange(rows) * fine)[:, None]
    c = (np.arange(columns) * fine)[None, :]
    k = 2 * fine
    return total[r + k, c + k] - total[r, c + k] - total[r + k, c] + total[r, c] == 0


def meet(h, g, outer, og):
    """Give the edge of the inner grid the outer one's heights: no gap between."""
    ratio = round(og[2] / g[2])
    r0, c0 = round((og[1] - g[1]) / og[2]), round((g[0] - og[0]) / og[2])
    r1, c1 = r0 + (g[4] - 1) // ratio, c0 + (g[3] - 1) // ratio
    along = lambda line, n: np.interp(np.arange(n) / ratio, np.arange(len(line)), line)
    h[0], h[-1] = along(outer[r0, c0:c1 + 1], g[3]), along(outer[r1, c0:c1 + 1], g[3])
    h[:, 0], h[:, -1] = along(outer[r0:r1 + 1, c0], g[4]), along(outer[r0:r1 + 1, c1], g[4])


def main():
    shapes = [f["geometry"] for f in json.loads((ROOT / "docs/land_mask.geojson").read_text())["features"]]
    z = mosaic()
    body, first = b"", None
    for g in GRIDS:
        h = node_means(z, *g)
        h[~inland(shapes, *g)] = 0
        if first is None:
            first = h
        else:
            meet(h, g, first, GRIDS[0])
        code = np.round(255 * np.sqrt(h.clip(0, TOP_M) / TOP_M)).astype("uint8")
        body += struct.pack("<3f2H", g[0], g[1], g[2], g[3], g[4]) + code.tobytes()
        print(f"{g}: highest {h.max():.0f} m, land {np.mean(code > 0):.0%}")
    out = ROOT / "docs/terrain.gz"
    out.write_bytes(gzip.compress(body, 9, mtime=0))
    print(f"{out.name}: {len(body):,} -> {out.stat().st_size:,} bytes")


if __name__ == "__main__":
    os.environ.setdefault("GDAL_DISABLE_READDIR_ON_OPEN", "EMPTY_DIR")
    sys.exit(main())
