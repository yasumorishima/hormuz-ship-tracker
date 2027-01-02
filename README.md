# Strait of Hormuz — Maritime Monitor

Sentinel-1 radar detections in the Strait of Hormuz, one pass every day or two, and the AIS record of the Persian Gulf and Gulf of Oman that ended when its feed closed in December 2026.
A radar detection is a bright object the size of a vessel; the number of them is not a ship count.
Collection, storage and publishing all run on free hosted infrastructure — GitHub Actions and a Hugging Face dataset, no machine of our own. See **[docs/PIPELINE.md](docs/PIPELINE.md)**.

**[Open the live map](https://yasumorishima.github.io/hormuz-ship-tracker/)** · **[Open it in 3D](https://yasumorishima.github.io/hormuz-ship-tracker/3d.html)** — both run in the browser, on a phone too, in a light or a dark theme.

| Radar in the strait, 18 December 2026 | Ships off Dubai, 16 March 2026 |
|---|---|
| [![Radar detections in the Strait of Hormuz drawn as discs on the sea](docs/images/3d_radar.png)](https://yasumorishima.github.io/hormuz-ship-tracker/3d.html) | [![Ships off Dubai with a line for where each was over the past six hours](docs/images/3d_ships.png)](https://yasumorishima.github.io/hormuz-ship-tracker/3d.html) |
| Each disc is a bright object the size of a vessel, **not a ship count**; the bigger, the longer. Orange ones recur in the same place. | An arrow is a ship on the move, a disc one that stayed put, and the line is its past six hours. **History, not now.** |

> [!IMPORTANT]
> **The AIS feed closed on 31 December 2026. What is left here is radar.**
> aisstream.io, the free feed this project listened to, [has shut down](https://aisstream.io/):
> its address no longer resolves and its keys no longer work. The last window that
> got through was on 30 December, the last ship heard on the 23rd, and nothing
> new will be added until there is another feed.
>
> Little is lost for the strait itself, which that feed hardly ever saw.
> Measured 2026-09-16 and 09-17: three minutes of the **whole world** returned
> 9,500–12,300 vessels, **none inside the strait**. From 6 October to 23
> December it gave 2,877 positions from 675 vessels, three quarters of them
> around Dubai, and **47 positions from 36 vessels inside the strait
> (55.8–57.5E, 25.8–27.0N)**, the last of them on 21 October.
>
> The map page also shows **the IMF's daily count of cargo ships and tankers through
> the strait**
> ([PortWatch](https://portwatch.imf.org/pages/chokepoint6)): about 86 a day in
> 2025 and about 3 in December 2026. It counts AIS, so ships that switch it off
> are missing, and it cannot be compared with the radar detections here.
>
> **The radar collector goes on every day.** It needs nobody to be listening
> and nothing to be transmitting — see [Radar](#radar-when-nobody-is-listening) below.

### At a Glance — 14–18 March 2026

| Positions | Vessels | Strait Transit | Top Port | Top Flag | Top Type |
|---:|---:|---:|---|---|---|
| 43,000+ | 384 | **0** | Dubai / Jebel Ali (196) | Panama (63) | Tanker (81) |

**[View full statistics →](docs/STATS.md)** — daily breakdown, hourly traffic pattern, top ships, flag states, destinations *(the last day any ship was heard, 23 December 2026)*. The table above was counted on the Raspberry Pi over its first five days; it went on to 11 April, and the whole collection (175,773 positions) is `positions.parquet` in the [dataset](https://huggingface.co/datasets/yasumorishima/hormuz-ais). Transit counts are not computed on the hosted path — see [docs/PIPELINE.md](docs/PIPELINE.md).

## Radar, when nobody is listening

AIS is a broadcast: no receiver nearby, no data. Sentinel-1 is a radar
satellite, so it sees a steel hull on dark water whether or not the ship is
transmitting — including the ships that would rather not be seen, which in
this strait is not a hypothetical.

A pass comes **about once every two days** (two satellites), the imagery is
free and needs no account: **162 scenes from 2026-09-09 to 12-29** so far
(checked against the catalogue on 2026-12-31: none missing up to that date). A 200 km box is
cut out of each 702 MB file by byte range, and vessel-sized bright objects are
picked out against a local background. The [live map](https://yasumorishima.github.io/hormuz-ship-tracker/)
draws the latest pass, and a time slider plays through the earlier ones,
with a chart per satellite track of how the count has moved. A second slider
plays **ship movements hour by hour**, from the weeks AIS was collected round
the clock (14 March to 11 April 2026) — off Dubai, hardly ever in the strait.
The same two are in [3D](https://yasumorishima.github.io/hormuz-ship-tracker/3d.html),
beside the real mountains, drawn four times too tall (Copernicus DEM).

> [!NOTE]
> **Positions near the shore were wrong until 27 December 2026. They are now
> corrected, for every date.** Within 10 km of land, circles were typically about 200 m out,
> because the heights of nearby mountains leaked into the placing of the image.
> With that fixed, the same objects seen from opposite directions agree to 13 m
> instead of 511 m. Every scene since September has been processed again.
> How it was found and checked:
> [docs/sar_geoloc.md](docs/sar_geoloc.md), [docs/sar_v2.md](docs/sar_v2.md).
> The figures below were measured before the correction unless they say so.

What a circle on that map is not: **a ship count, or a track**. It is one
instant, and a bright object the size of a vessel. Within 1 km of the shore
terrain is mixed in, so that band is off by default, and so are the weak
detections further out, which the radar's second (VH) channel rarely confirms
(4–9%, against 83–93% for the strong ones and 0.5–0.6% at random points). And a strong
detection out at sea is often **in the same place pass after pass**. The map
draws such spots in orange ("structure or anchorage"): on the corrected
positions a spot has to show up in ten passes and in a fifth of those that could
see it ([docs/sar_recur_flag.md](docs/sar_recur_flag.md)). All 55 of them on
2 January 2027 were checked against Sentinel-2 optical images from four dates:
36 held a ship or other object lying differently from date to date, 16 something
that never moved (11 of them in one offshore oil field) and 3 nothing. Off
Bandar Abbas they are mostly ships at anchor
([docs/sar_orange_s2.md](docs/sar_orange_s2.md)).

Checked against AIS itself, off Dubai — the one patch of water where this
repository's own archive is dense — on passes the threshold was not chosen on:
**20 of 35 vessels AIS placed in scored water were found** within 300 m (57%,
95% interval 39–74%; 24 of 24 on the two scenes the threshold was tuned on).
Most of the misses were AIS positions that cannot be real — hundreds of
vessels reporting one point — and without them it was 20 of 27. On the corrected
positions it is 21 of 35, which is no real difference. That is the
full detector: with the map's default cut (3 km or more from shore, strong ones
only) it was **3 of 17**, before and after, so an empty patch of the map is not empty water. It
measures recall only — an unmatched radar detection may be a buoy, a rig, or a
ship with its transponder off, and this data cannot tell them apart.

The first thing the history showed is a fall. On the track that sees most of
the box, strong detections went **from about 314 a pass over the first six
passes to 239 over the last six** (10 September to 21 December), 11% a month; counted
again on the corrected positions, to 24 December, from 317 to 235. It is not the sea state,
it is concentrated in a few places, and the other tracks see it there too; on
the same track a year earlier the count rose slightly, so it is not simply the
season. These are bright objects and not a ship count, one earlier year is not
a baseline, and nothing here says why. The plan was written before the
measurement: [docs/sar_trend.md](docs/sar_trend.md).

The hard part is not finding bright things on dark water; it is not calling
the land a ship. Ten kilometres out, the coarse coastline the AIS side uses
and a 10 m one agree — 0.97 against 0.84 detections per 100 km². Within a
kilometre of the shore they do not: **163 against 36**. That file, the
detector, what is stored and what is not claimed are all in
**[docs/PIPELINE.md](docs/PIPELINE.md)**. Precision in the strait — how many
detections are ships — has not been measured; that needs AIS there, which is
the thing missing.

A change to the detector is judged by **which detections it changes and at
which step**, not by how many it ends with: `scripts/sar_diff.py` re-runs two
settings (or the shipped detector against what it stored) on the same real
scenes and groups every difference by kind, stage, distance band, SNR and pass
geometry ([docs/sar_diff.md](docs/sar_diff.md)).

## Key Findings — AIS, 14–18 March 2026

- **0 confirmed Strait of Hormuz crossings** — no vessel was detected crossing the gate line during that collection. Absence of a detection is not evidence that no crossing happened
- **Coverage is terrestrial** — shore-based AIS reaches the horizon from the antenna, tens of nautical miles. The strait is about 33 km (21 miles) wide at its narrowest and wider along most of its length; **how much of it this data actually sees has not been measured**. Satellite AIS would answer that and is not free
- **~17% of AIS data is anomalous** — speed 102.3 kn (protocol "not available" sentinel) and 40-99 kn (receiver glitches) produce false position jumps
- **Dubai / Jebel Ali dominates traffic** — 196 unique ships detected near the port, with Panama (63), UAE (45), and Marshall Islands (40) as top flag states
- **Tankers (81) and cargo (67)** are the most common vessel types
- **Karachi-bound traffic detected** — at least 1 vessel (CSTAR VOYAGER) bound for Pakistan observed in the western Gulf

> **Live map:** [yasumorishima.github.io/hormuz-ship-tracker](https://yasumorishima.github.io/hormuz-ship-tracker/) — reads the dataset in your browser, no server of ours in the path.
>
> **Data:** Published as a public Hugging Face Dataset → [yasumorishima/hormuz-ais](https://huggingface.co/datasets/yasumorishima/hormuz-ais).

## Architecture

```
aisstream.io (WebSocket, sampled by GitHub Actions; closed 31 December 2026)
  → Land Filter (Natural Earth 10m + Shapely)
  → Parquet shards on the Hugging Face dataset (record of truth)
  → SQLite and rendering (snapshot, heatmap, stats), by hand since the feed closed

Sentinel-1 radar (daily, GitHub Actions, no credentials)
  → Planetary Computer STAC + byte-range read of the GRD COG
  → Image placed at sea level (the scene's own tie points, EGM96 geoid)
  → Water mask (ESA WorldCover 10m) → local background + 10σ → blobs → shape
  → Detections, scenes and recurring places on the Hugging Face dataset
  → Live map reads the latest pass, or any past one, in the browser (GitHub Pages)

A watcher opens an issue when a scheduled workflow fails twice in a row, or when
no scheduled run of it has started for 48 hours.

Local Docker only — not part of the hosted pipeline:
  → Analytics Engine (5-min cycle)
      ├─ Multi-gate transit detection (3 gates)
      ├─ Vessel state classification
      ├─ AIS anomaly filtering (speed >= 40 kn rejected)
      └─ Transit deduplication (6-hour window)
  → FastAPI Server (port 8002)
      ├─ Live dashboard (Leaflet.js + Chart.js)
      ├─ Animated replay (/replay)
      ├─ 18 REST API endpoints
      └─ Data quality API
  → Visualization generators
      ├─ Heatmap (hexbin, 3-panel infographic)
      ├─ Timelapse GIF (interpolated movement)
      └─ Transit report (map + table)
```

## The local dashboard, built for live AIS

From here to the end of Quick Start is the dashboard you can run yourself with Docker. It
was written for a live AIS stream, which ended on 31 December 2026: without
another feed it shows stored data only. The hosted side uses only the density
heatmap from it, when the images are redrawn by hand.

### What it works out

- **Strait transit rate** — virtual gate lines detect vessels entering/leaving the Persian Gulf and major ports
- **Vessel state** — anchored, maneuvering, transiting (speed-based + geofence classification)
- **Anchorage congestion** — 11 named zones (Fujairah, Dubai, Bandar Abbas, etc.) with vessel counts
- **Waiting fleet** — vessels stationary for 6h+ / 24h+ (indicates disruption)
- **Flag state & destination analysis** — MMSI-based country detection, AIS destination normalization
- **Situation assessment** — data-driven status: NO TRANSIT / LIMITED / ACTIVE
- **AIS data quality** — anomaly classification, false transit filtering, known glitch source tracking

### Visualization Tools

#### Traffic Density Heatmap (`src/heatmap.py`)
3-panel layout: full Gulf hexbin + zoomed strait + infographic bars (ports, flags, ship types). Anomalous positions pre-filtered.

```bash
docker exec hormuz-tracker python3 src/heatmap.py --hours 0 --filename heatmap.png
```

#### Timelapse GIF (`src/timelapse.py`)
Animated GIF with smooth interpolated vessel movement, trails, and transit counters. Land-aware interpolation prevents ships from crossing peninsulas.

![Vessel Movement Timelapse](docs/timelapse.gif)

*March 2026, off Dubai.*

```bash
docker exec hormuz-tracker python3 src/timelapse.py --hours 24 --interval 10 --trail 90 --fps 10
```

#### Transit Report (`src/transit_report.py`)
Map + table showing gate crossings with ship details (name, type, flag, speed, destination), plus Karachi-bound vessel tracking.

![Transit Report](docs/transit_report.png)

*14–18 March 2026. The type "Military" in this old image is a labelling mistake, since fixed: those are sailing and pleasure craft (AIS codes 36 and 37).*

#### Animated Replay (`/replay`)
Browser-based Leaflet.js playback with play/pause, speed control (0.25x–16x), timeline scrubbing, and transit ship panel. Keyboard shortcuts: Space (play), arrows (step), +/- (speed).

### AIS data quality

Anomalies in the AIS data are tracked and marked:

| Anomaly | Cause | Count (typical) |
|---|---|---|
| Speed = 102.3 kn | AIS protocol sentinel (10-bit 0x3FF = "not available") | ~8% of positions |
| Speed 40–99 kn | Coastal receiver decode error or signal mixup | ~9% of positions |
| Position jump > 0.5° | AIS spoofing, multipath interference, or GPS drift | Filtered in analytics |

- Anomalous vessels shown in **red with dashed border** on the live dashboard
- Vessel popup shows **DATA QUALITY WARNING** with specific issue description
- Transit detection rejects any crossing where either position has speed >= 40 kn
- `GET /api/analytics/data-quality` returns full quality summary with known glitch sources

### Features

- Vessel positions, live while a feed is connected (30-sec refresh), with type/state color coding
- **3 virtual gate lines**: Strait of Hormuz, Dubai/Jebel Ali Approach, Fujairah Approach
- **Transit event detection** (INBOUND/OUTBOUND) with 6-hour deduplication and anomaly filtering
- Hourly transit chart (Chart.js, stacked IN/OUT)
- **Data-driven situation report** — severity and description auto-generated from traffic patterns
- Anchorage zone congestion monitoring (11 defined zones)
- Flag state distribution (MMSI MID → 100+ countries)
- Destination normalization (40+ AIS variants → canonical port names)
- Land mask filtering (Natural Earth 10m polygons)
- Track history visualization (6-hour trail per vessel)
- **Ship profile API** — full position history and transit events per MMSI

### API endpoints

| Endpoint | Description |
|---|---|
| `GET /` | Live map + analytics dashboard |
| `GET /replay` | Animated vessel movement replay (Leaflet.js) |
| `GET /api/latest` | Latest position per vessel (last 30 min) with anomaly flags |
| `GET /api/tracks/{mmsi}?hours=6` | Position history for a vessel |
| `GET /api/stats` | Active vessels, type breakdown |
| `GET /api/ship/{mmsi}/profile` | Full ship profile with position history and transits |
| `GET /api/analytics/transits?hours=24&gate=` | Transit events (optional gate filter) |
| `GET /api/analytics/transit-ships?gate=` | Detailed list of ships that crossed gate lines |
| `GET /api/analytics/hourly?hours=48&gate=` | Hourly transit counts for charting |
| `GET /api/analytics/states` | Vessel state classification |
| `GET /api/analytics/blockade` | Waiting fleet, anchored ratio, situation assessment |
| `GET /api/analytics/flags?hours=24` | Flag state distribution |
| `GET /api/analytics/destinations?hours=24` | Destination distribution |
| `GET /api/analytics/gate` | Gate lines, anchorage zones, danger zone, crisis timeline |
| `GET /api/analytics/data-quality` | AIS anomaly counts, known glitch sources, quality notes |
| `GET /api/analytics/summary` | Comprehensive daily summary |
| `GET /api/replay/frames?hours=96` | Position data bucketed by time for animated replay |

### Quick Start

```bash
git clone https://github.com/yasumorishima/hormuz-ship-tracker.git
cd hormuz-ship-tracker

cp .env.example .env
# The live collector needs an aisstream.io key, and aisstream.io closed on
# 31 December 2026: without another feed the dashboard shows stored data only.

docker-compose up -d --build
# Open http://localhost:8002

# First run: fix historical data (timestamps, flags, destinations)
docker exec hormuz-tracker python src/migrate.py
```

## Tech Stack

- Python 3.12 / FastAPI / uvicorn / aiosqlite
- WebSocket client (aisstream.io)
- SQLite (positions + transit_events + analytics_state)
- Leaflet.js + Chart.js + CARTO dark tiles
- matplotlib + Pillow + NumPy (visualization generators)
- Shapely + Natural Earth 10m (land filtering)
- GitHub Actions (radar collection, the dataset, the map) — no self-hosted machine
- Hugging Face Datasets (parquet, record of truth)
- Docker (optional, for running the live dashboard locally)

## What is still open

- **How many of the radar detections are ships** has not been measured in the strait; it needs AIS there
- **Another AIS feed**: the ones tried on 31 December 2026, and why none is used for positions, are in [docs/PIPELINE.md](docs/PIPELINE.md#looking-for-another-feed)
- **Strong detections 3–10 km out on one satellite track** hardly ever recur on the others; the reason is not known

## Data sources

Radar: contains modified Copernicus Sentinel data (2026), via Microsoft Planetary Computer. Water mask: ESA WorldCover 10 m v200, CC BY 4.0. Coastline: Natural Earth. Mountains in 3D: Copernicus DEM.
Transit count on the map page: International Monetary Fund, [PortWatch](https://portwatch.imf.org/pages/chokepoint6).
Ship position data: aisstream.io (a free WebSocket API over terrestrial AIS receivers, closed on 31 December 2026).
Terrestrial AIS coverage is limited in open water — satellite AIS (paid) provides more complete coverage mid-strait.

## Related

Part of the [Realtime Open Data](https://github.com/yasumorishima/realtime-open-data) project collection.

## License

MIT
