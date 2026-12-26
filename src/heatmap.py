"""Generate vessel traffic density heatmap from AIS position data.

Three-panel layout:
  Top-left:  Full Persian Gulf overview (hexbin density)
  Top-right: Zoomed Strait of Hormuz, mid-strait marked
  Bottom:    Infographic bar — port counts, flag distribution, ship types

Usage:
    python src/heatmap.py [--hours 96] [--output heatmap.png]
"""

import argparse
import json
import os
import sqlite3
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import matplotlib.colors as mcolors  # noqa: E402
import matplotlib.patheffects as pe  # noqa: E402
import matplotlib.patches as mpatches  # noqa: E402
import numpy as np  # noqa: E402
from shapely.geometry import shape  # noqa: E402

from ship_types import SHIP_TYPE_RANGES

DB_PATH = os.environ.get("AIS_DB_PATH", "/app/data/ais.db")
OUTPUT_DIR = Path(os.environ.get("AIS_OUTPUT_DIR", "/app/data"))

_DATA_DIR = Path(__file__).resolve().parent.parent / "data"
_GEOJSON_PATH = _DATA_DIR / "land_mask.geojson"

BG = "#080c14"
PANEL_BG = "#0c1220"
TEXT_PRIMARY = "#ddeeff"
TEXT_SECONDARY = "#8899aa"
TEXT_DIM = "#556677"
ACCENT = "#00e5ff"
WARN = "#ff6b6b"

GATE_LINES = [
    {"name": "Strait of Hormuz", "lats": [26.05, 26.65], "lons": [56.50, 56.10],
     "label_offset": (0.15, 0.0)},
    {"name": "Dubai / Jebel Ali", "lats": [25.00, 25.35], "lons": [55.20, 55.20],
     "label_offset": (-0.6, 0.0)},
    {"name": "Fujairah", "lats": [25.00, 25.30], "lons": [56.50, 56.50],
     "label_offset": (0.12, -0.15)},
]


TYPE_COLORS_BAR = {
    "Tanker": "#e65100",
    "Cargo": "#1565c0",
    "Military": "#b71c1c",
    "Sail/Pleasure": "#ad8b00",
    "Passenger": "#2e7d32",
    "Fish/Tow": "#6a1b9a",
    "Other": "#455a64",
    "HSC": "#00838f",
    "WIG": "#795548",
    "Unknown": "#37474f",
}

FLAG_NAMES = {
    "PA": "Panama", "AE": "UAE", "MH": "Marshall Is.", "LR": "Liberia",
    "KN": "St. Kitts", "SG": "Singapore", "HK": "Hong Kong", "KM": "Comoros",
    "VC": "St. Vincent", "NL": "Netherlands", "GR": "Greece", "TH": "Thailand",
    "KY": "Cayman", "KR": "S. Korea", "SA": "Saudi", "CN": "China",
    "IN": "India", "KW": "Kuwait", "PK": "Pakistan", "IR": "Iran",
}

PORT_AREAS = [
    ("Dubai / Jebel Ali", 25.05, 55.10, 0.3),
    ("Sharjah / Ajman", 25.35, 55.40, 0.2),
    ("Abu Dhabi", 24.50, 54.40, 0.3),
    ("Ras Tanura", 26.65, 50.15, 0.3),
]


def get_type_label(code):
    if code is None:
        return "Unknown"
    for r, label in SHIP_TYPE_RANGES.items():
        if code in r:
            return label
    return "Unknown"


def _load_coastline_polygons():
    try:
        with open(_GEOJSON_PATH) as f:
            data = json.load(f)
        polygons = []
        for feature in data["features"]:
            geom = shape(feature["geometry"])
            if geom.geom_type == "Polygon":
                polygons.append(geom)
            elif geom.geom_type == "MultiPolygon":
                polygons.extend(geom.geoms)
        return polygons
    except (FileNotFoundError, json.JSONDecodeError) as e:
        print(f"Warning: Could not load coastlines: {e}")
        return []


def query_all_positions(db_path, hours):
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    try:
        if hours > 0:
            rows = conn.execute("""
                SELECT latitude, longitude, speed, ship_type, flag
                FROM positions
                WHERE timestamp > datetime(
                    (SELECT MAX(timestamp) FROM positions), ? || ' hours')
                  AND (speed IS NULL OR speed < 40)
            """, (f"-{hours}",)).fetchall()
        else:
            rows = conn.execute("""
                SELECT latitude, longitude, speed, ship_type, flag
                FROM positions WHERE speed IS NULL OR speed < 40
            """).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def query_infographic_data(db_path, hours):
    """Query data for the infographic panel."""
    conn = sqlite3.connect(db_path)
    try:
        if hours > 0:
            tf = f"AND timestamp > datetime((SELECT MAX(timestamp) FROM positions), '-{hours} hours')"
        else:
            tf = ""

        # Flags
        flags = conn.execute(f"""
            SELECT flag, COUNT(DISTINCT mmsi) as cnt
            FROM positions WHERE flag IS NOT NULL AND flag != '' {tf}
            GROUP BY flag ORDER BY cnt DESC LIMIT 8
        """).fetchall()

        # Ship types
        types_raw = conn.execute(f"""
            SELECT ship_type, COUNT(DISTINCT mmsi) as cnt
            FROM positions WHERE 1=1 {tf}
            GROUP BY ship_type ORDER BY cnt DESC
        """).fetchall()
        type_agg = {}
        for code, cnt in types_raw:
            t = get_type_label(code)
            type_agg[t] = type_agg.get(t, 0) + cnt

        # Port counts
        port_counts = {}
        for name, lat, lon, r in PORT_AREAS:
            cnt = conn.execute(f"""
                SELECT COUNT(DISTINCT mmsi) FROM positions
                WHERE latitude BETWEEN ? AND ? AND longitude BETWEEN ? AND ?
                  AND (speed IS NULL OR speed < 40) {tf}
            """, (lat - r, lat + r, lon - r, lon + r)).fetchone()[0]
            port_counts[name] = cnt

        # Stats
        total = conn.execute("SELECT COUNT(*) FROM positions").fetchone()[0]
        clean = conn.execute(
            "SELECT COUNT(*) FROM positions WHERE speed IS NULL OR speed < 40"
        ).fetchone()[0]
        unique = conn.execute("SELECT COUNT(DISTINCT mmsi) FROM positions").fetchone()[0]
        earliest = conn.execute("SELECT MIN(timestamp) FROM positions").fetchone()[0]
        latest = conn.execute("SELECT MAX(timestamp) FROM positions").fetchone()[0]

        # Only the local analytics engine fills this table; without it nobody
        # looked, and a zero would be a claim.
        try:
            crossings = conn.execute(
                "SELECT COUNT(*) FROM transit_events WHERE gate_name = 'Strait of Hormuz'"
                + (" AND crossed_at > datetime((SELECT MAX(timestamp) FROM positions), ?)" if hours > 0 else ""),
                (f"-{hours} hours",) if hours > 0 else ()).fetchone()[0]
        except sqlite3.OperationalError:
            crossings = None

        return {
            "strait_crossings": crossings,
            "flags": [(r[0], r[1]) for r in flags],
            "types": sorted(type_agg.items(), key=lambda x: -x[1]),
            "ports": port_counts,
            "total": total, "clean": clean, "unique": unique,
            "anomaly": total - clean,
            "earliest": earliest, "latest": latest,
        }
    finally:
        conn.close()


def _draw_coastline(ax, coastlines):
    for poly in coastlines:
        xs, ys = poly.exterior.xy
        ax.fill(xs, ys, facecolor="#151e2e", edgecolor="#2a3a50", linewidth=0.5, zorder=2)


def _draw_gates(ax, fontsize=14, zoom=False):
    te = [pe.withStroke(linewidth=3, foreground=PANEL_BG)]
    for gate in GATE_LINES:
        ax.plot(gate["lons"], gate["lats"], color=ACCENT, linewidth=3,
                linestyle=(0, (5, 3)), zorder=8, alpha=0.9)
        ax.scatter(gate["lons"], gate["lats"], s=30, c=ACCENT,
                   edgecolors="white", linewidths=0.6, zorder=9)
        if zoom:
            ox, oy = gate["label_offset"]
            mid_lat = sum(gate["lats"]) / 2 + oy
            mid_lon = sum(gate["lons"]) / 2 + ox
            ax.text(mid_lon, mid_lat, gate["name"],
                    fontsize=fontsize, color=ACCENT, fontweight="bold",
                    ha="left", va="center", zorder=8, path_effects=te)


def _style_axis(ax):
    ax.xaxis.set_major_formatter(plt.FuncFormatter(lambda x, _: f"{x:g}\u00b0E"))
    ax.yaxis.set_major_formatter(plt.FuncFormatter(lambda y, _: f"{y:g}\u00b0N"))
    ax.tick_params(colors=TEXT_DIM, labelsize=11, length=0)
    for spine in ax.spines.values():
        spine.set_edgecolor("#1a2a3a")


def generate_heatmap(db_path=DB_PATH, output_dir=OUTPUT_DIR,
                     hours=0, filename="heatmap.png"):
    positions = query_all_positions(db_path, hours)
    info = query_infographic_data(db_path, hours)

    if not positions:
        print("No data available.")
        return None

    lats = np.array([p["latitude"] for p in positions])
    lons = np.array([p["longitude"] for p in positions])

    print(f"Generating heatmap from {len(positions):,} clean positions "
          f"({info['anomaly']:,} anomalies filtered)")

    coastlines = _load_coastline_polygons()

    # Custom colormap with better mid-range visibility
    cmap = mcolors.LinearSegmentedColormap.from_list("maritime", [
        "#0a5a96",   # one position must still be seen
        "#0077b6",   # blue
        "#00b4d8",   # cyan
        "#48cae4",   # light cyan
        "#90e0ef",   # pale cyan
        "#caf0f8",   # very pale
        "#fff176",   # yellow (high density)
        "#ffee58",   # bright yellow (peak)
    ], N=256)

    # Normalize: clip top 1% to prevent Dubai from dominating
    x_bins_full = np.linspace(47.5, 60.0, 250)
    y_bins_full = np.linspace(22.0, 30.5, 180)
    hist_preview, _, _ = np.histogram2d(lons, lats, bins=[x_bins_full, y_bins_full])
    vmax_clip = np.percentile(hist_preview[hist_preview > 0], 97)

    # ── Figure — smaller canvas = fonts take more relative space ──
    # 14x10 @ 100 DPI = 1400x1000 px → fonts are proportionally LARGE
    fig = plt.figure(figsize=(14, 10), facecolor=BG)

    # ── Top-left: Full Gulf ──
    ax1 = fig.add_axes([0.03, 0.38, 0.44, 0.48])
    ax1.set_facecolor(PANEL_BG)
    ax1.set_xlim(47.5, 60.0)
    ax1.set_ylim(22.0, 30.5)
    ax1.set_aspect("equal")

    _draw_coastline(ax1, coastlines)

    hb1 = ax1.hexbin(lons, lats, gridsize=60, cmap=cmap, mincnt=1,
                     # The map's extent, not the data's: a few positions close
                     # together would otherwise get cells too small to see.
                     extent=(47.5, 60.0, 22.0, 30.5),
                     linewidths=0.05, edgecolors=PANEL_BG, zorder=3,
                     reduce_C_function=np.sum,
                     norm=mcolors.LogNorm(vmin=1, vmax=max(vmax_clip, 10)))

    _draw_gates(ax1, fontsize=7, zoom=False)

    te = [pe.withStroke(linewidth=3, foreground=PANEL_BG)]
    for lat, lon, label, size, color in [
        (28.50, 53.00, "IRAN", 14, "#667788"),
        (23.80, 54.60, "UAE", 14, "#667788"),
        (24.20, 58.00, "OMAN", 14, "#667788"),
        (29.30, 48.30, "KUWAIT", 9, TEXT_DIM),
        (25.30, 51.20, "QATAR", 9, TEXT_DIM),
        (25.10, 55.40, "Dubai", 9, TEXT_SECONDARY),
        (27.30, 56.80, "Bandar\nAbbas", 8, TEXT_SECONDARY),
        (23.60, 58.55, "Muscat", 9, TEXT_SECONDARY),
        (26.30, 56.30, "Strait of\nHormuz", 9, ACCENT),
    ]:
        ax1.text(lon, lat, label, fontsize=size, color=color, fontweight="bold",
                 ha="center", va="center", zorder=5, path_effects=te)

    ax1.set_title("Persian Gulf \u2014 Positions Heard", fontsize=13,
                  color=TEXT_PRIMARY, pad=8, loc="left", fontweight="bold")
    _style_axis(ax1)

    # Colorbar — compact
    cbar = fig.colorbar(hb1, ax=ax1, shrink=0.5, pad=0.02, aspect=20)
    cbar.set_label("Positions", color=TEXT_SECONDARY, fontsize=9)
    cbar.ax.yaxis.set_tick_params(color=TEXT_DIM)
    cbar.ax.tick_params(which="both", labelcolor=TEXT_SECONDARY, labelsize=8)
    cbar.outline.set_edgecolor("#1a2a3a")
    plt.setp(cbar.ax.yaxis.get_ticklabels(), color=TEXT_SECONDARY, fontsize=8)

    # ── Top-right: Strait zoom ──
    ax2 = fig.add_axes([0.53, 0.38, 0.44, 0.48])
    ax2.set_facecolor(PANEL_BG)
    ax2.set_xlim(54.3, 57.3)
    ax2.set_ylim(24.5, 27.2)
    ax2.set_aspect("equal")

    _draw_coastline(ax2, coastlines)

    mask = (lons >= 54.3) & (lons <= 57.3) & (lats >= 24.5) & (lats <= 27.2)
    zoom_lons, zoom_lats = lons[mask], lats[mask]

    if len(zoom_lons) > 0:
        hist_zoom, _, _ = np.histogram2d(zoom_lons, zoom_lats,
                                         bins=[np.linspace(54.3, 57.3, 100),
                                               np.linspace(24.5, 27.2, 90)])
        vmax_zoom = np.percentile(hist_zoom[hist_zoom > 0], 95)
        ax2.hexbin(zoom_lons, zoom_lats, gridsize=50, cmap=cmap, mincnt=1,
                   extent=(54.3, 57.3, 24.5, 27.2),
                   linewidths=0.05, edgecolors=PANEL_BG, zorder=3,
                   norm=mcolors.LogNorm(vmin=1, vmax=max(vmax_zoom, 10)))

    _draw_gates(ax2, fontsize=10, zoom=True)

    for lat, lon, label, size, color in [
        (26.90, 56.60, "Bandar Abbas", 9, TEXT_SECONDARY),
        (26.60, 54.80, "IRAN", 13, "#667788"),
        (24.65, 55.60, "UAE", 12, "#667788"),
        (24.80, 57.10, "OMAN", 12, "#667788"),
    ]:
        if 54.3 <= lon <= 57.3 and 24.5 <= lat <= 27.2:
            ax2.text(lon, lat, label, fontsize=size, color=color, fontweight="bold",
                     ha="center", va="center", zorder=5, path_effects=te)

    # Mid-strait. Shore-based AIS reaches the horizon from the antenna, so
    # the middle of a strait is where a terrestrial network is least likely to
    # hear anything — but this image has never measured that, and the label
    # used to assert it as fact.
    dead_zone = mpatches.FancyBboxPatch(
        (56.05, 26.05), 0.55, 0.65, boxstyle="round,pad=0.05",
        facecolor=WARN, alpha=0.08, edgecolor=WARN,
        linewidth=1.5, linestyle="--", zorder=6,
    )
    ax2.add_patch(dead_zone)
    ax2.text(56.32, 25.93, "MID-STRAIT",
             fontsize=10, color=WARN, fontweight="bold",
             ha="center", va="bottom", zorder=7,
             path_effects=[pe.withStroke(linewidth=2, foreground=PANEL_BG)])
    ax2.text(56.32, 25.91, "coverage here not measured",
             fontsize=8, color="#cc5555", ha="center", va="top", zorder=7,
             path_effects=[pe.withStroke(linewidth=2, foreground=PANEL_BG)])

    ax2.set_title("Strait of Hormuz \u2014 Zoomed", fontsize=13,
                  color=TEXT_PRIMARY, pad=8, loc="left", fontweight="bold")
    _style_axis(ax2)

    # ── Bottom: Infographic — 3 bar charts ──

    def _style_bar_chart(ax_bar):
        ax_bar.set_facecolor(PANEL_BG)
        ax_bar.spines["top"].set_visible(False)
        ax_bar.spines["right"].set_visible(False)
        ax_bar.spines["bottom"].set_edgecolor("#1a2a3a")
        ax_bar.spines["left"].set_edgecolor("#1a2a3a")
        ax_bar.xaxis.set_visible(False)
        ax_bar.tick_params(colors=TEXT_SECONDARY, labelsize=11, pad=4)

    # --- Ports (4 items) ---
    ax_ports = fig.add_axes([0.04, 0.04, 0.24, 0.28])
    _style_bar_chart(ax_ports)
    port_names = list(info["ports"].keys())
    port_vals = list(info["ports"].values())
    bars = ax_ports.barh(port_names, port_vals, color=ACCENT, alpha=0.8, height=0.55)
    for bar, val in zip(bars, port_vals):
        if val > 0:
            ax_ports.text(bar.get_width() + max(port_vals) * 0.03, bar.get_y() + bar.get_height() / 2,
                          str(val), va="center", ha="left",
                          fontsize=13, color=TEXT_PRIMARY, fontweight="bold")
    ax_ports.set_title("Ships by Port Area", fontsize=14,
                       color=TEXT_PRIMARY, loc="left", fontweight="bold", pad=8)
    ax_ports.set_xlim(0, max(port_vals) * 1.4 if port_vals else 10)

    # --- Flags (top 6 for clarity) ---
    ax_flags = fig.add_axes([0.36, 0.04, 0.28, 0.28])
    _style_bar_chart(ax_flags)
    flag_labels = [FLAG_NAMES.get(f, f) for f, _ in info["flags"][:6]]
    flag_vals = [c for _, c in info["flags"][:6]]
    flag_colors = ["#0077b6", "#00b4d8", "#48cae4", "#90e0ef", "#ade8f4", "#caf0f8"]
    bars = ax_flags.barh(flag_labels[::-1], flag_vals[::-1],
                         color=flag_colors[:len(flag_vals)][::-1],
                         alpha=0.85, height=0.55)
    for bar, val in zip(bars, flag_vals[::-1]):
        if val > 0:
            ax_flags.text(bar.get_width() + max(flag_vals) * 0.03, bar.get_y() + bar.get_height() / 2,
                          str(val), va="center", ha="left",
                          fontsize=13, color=TEXT_PRIMARY, fontweight="bold")
    ax_flags.set_title("Ships by Flag State", fontsize=14,
                       color=TEXT_PRIMARY, loc="left", fontweight="bold", pad=8)
    ax_flags.set_xlim(0, max(flag_vals) * 1.3 if flag_vals else 10)

    # --- Ship Types (top 5) ---
    ax_types = fig.add_axes([0.70, 0.04, 0.28, 0.28])
    _style_bar_chart(ax_types)
    type_labels = [t for t, _ in info["types"] if t != "Unknown"][:5]
    type_vals = [c for t, c in info["types"] if t != "Unknown"][:5]
    type_bar_colors = [TYPE_COLORS_BAR.get(t, "#455a64") for t in type_labels]
    bars = ax_types.barh(type_labels[::-1], type_vals[::-1],
                         color=type_bar_colors[::-1], alpha=0.85, height=0.55)
    for bar, val in zip(bars, type_vals[::-1]):
        if val > 0:
            ax_types.text(bar.get_width() + max(type_vals) * 0.03, bar.get_y() + bar.get_height() / 2,
                          str(val), va="center", ha="left",
                          fontsize=13, color=TEXT_PRIMARY, fontweight="bold")
    ax_types.set_title("Ships by Type", fontsize=14,
                       color=TEXT_PRIMARY, loc="left", fontweight="bold", pad=8)
    ax_types.set_xlim(0, max(type_vals) * 1.3 if type_vals else 10)

    # ── Header ──
    hours_label = f"{hours} h up to {info['latest'][:16].replace('T', ' ')} UTC" if hours > 0 else "All data"
    period = f"{info['earliest'][:10]} \u2192 {info['latest'][:10]}"
    fig.text(0.03, 0.97,
             "Strait of Hormuz \u2014 Vessel Traffic Density",
             fontsize=18, fontweight="bold", color=TEXT_PRIMARY, va="top",
             path_effects=[pe.withStroke(linewidth=3, foreground=BG)])
    fig.text(0.03, 0.93,
             f"{hours_label}  \u2502  {len(positions):,} clean positions  \u2502  "
             f"{info['unique']} ships  \u2502  {period}",
             fontsize=11, color=TEXT_SECONDARY, va="top")

    # Key finding badge
    crossings = info["strait_crossings"]
    fig.text(0.65, 0.97,
             "Strait crossings: not computed" if crossings is None
             else f"Strait crossings detected: {crossings}",
             fontsize=16, fontweight="bold",
             color=TEXT_SECONDARY if crossings is None else WARN, va="top",
             path_effects=[pe.withStroke(linewidth=2, foreground=BG)])
    fig.text(0.65, 0.935,
             f"{info['anomaly']:,} anomalies excluded",
             fontsize=9, color="#aa5555", va="top")

    # Attribution
    fig.text(0.99, 0.005,
             "Data: aisstream.io  \u2502  github.com/yasumorishima/hormuz-ship-tracker",
             fontsize=7, color="#334455", ha="right", va="bottom")

    output_path = output_dir / filename
    fig.savefig(output_path, dpi=100, bbox_inches="tight", facecolor=fig.get_facecolor())
    plt.close(fig)

    file_size_mb = output_path.stat().st_size / (1024 * 1024)
    print(f"Heatmap saved: {output_path} ({file_size_mb:.1f} MB)")
    return output_path


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Generate vessel traffic heatmap")
    parser.add_argument("--db", default=DB_PATH)
    parser.add_argument("--output-dir", default=str(OUTPUT_DIR))
    parser.add_argument("--hours", type=int, default=0, help="Hours of data (0=all)")
    parser.add_argument("--filename", default="heatmap.png")
    args = parser.parse_args()

    generate_heatmap(
        db_path=args.db,
        output_dir=Path(args.output_dir),
        hours=args.hours,
        filename=args.filename,
    )
