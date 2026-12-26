"""Collect one window from aisstream.io and store it on the Hub.

The stream only pushes, so there is no way to ask it for "the current fleet".
What a scheduled job can do is open the connection for a while and keep one
position per vessel every two minutes — a sample, with nothing between windows.

  python src/window_collect.py --seconds 180 --probe    # measure, upload nothing
  python src/window_collect.py --seconds 1800           # measure and upload
"""

import argparse
import asyncio
import json
import logging
import os
import sys
import time
from datetime import datetime, timezone

import websockets

from ais_parse import (HOME_BBOX, POSITION_INTERVAL_SEC, STREAM_URL, StreamParser,
                       subscribe_message)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("window_collect")

# How long to wait before reconnecting inside a window. The first retry has
# to be short relative to the window — a flat 5 s ate the whole remainder of a
# short one — but it has to grow, or a rejected key becomes a connection storm
# against a free service: 180 attempts per window, 96 windows a day.
RECONNECT_BACKOFF_SEC = 1.0
RECONNECT_BACKOFF_MAX_SEC = 15.0

# The library's own default is 10 s and is not bounded by anything we set, so
# a peer that accepts the connection and never answers the handshake would
# hold a short window past its deadline. Measured: a stalled handshake raises
# TimeoutError after exactly this long. TimeoutError subclasses OSError, so
# the existing handler already catches it.
#
# The cap was 10 s until 2026-11-28. aisstream's handshake had become slower
# than that: collect runs 356-358 (11-25/26) and 363-364 (11-27/28) logged
# "timed out during opening handshake" nine times per window and 0 rows,
# while from a cloud sandbox the same handshake, tried nine times in a row,
# completed in 11.8-23.6 s six times and took over 30 s three times. 45 s still leaves a 180 s window
# three or four attempts, and is still bounded by the window (`remaining`).
HANDSHAKE_TIMEOUT_SEC = 45.0

# An empty window looks the same whether the Gulf has no receivers or the whole
# feed has stopped. 2026-12-23 to 12-25: eleven windows of thirty minutes in a
# row, subscription confirmed, nothing sent, and no way to tell which. So an
# empty window is followed by a short look at the whole world: counted, never
# stored. 19,261 positions came in 180 s on 2026-09-16, so a feed that works
# answers in seconds.
WORLD_BBOX = [[-90.0, -180.0], [90.0, 180.0]]
WORLD_CHECK_SEC = 20.0
WORLD_ENOUGH = 100


async def collect_window(api_key: str, seconds: float) -> tuple[list[tuple], dict]:
    """Hold the connection for `seconds`, then return the rows and the counters."""
    # A vessel is kept every two minutes, as in the archive; a window shorter
    # than that yields one row per vessel.
    parser = StreamParser(position_interval_sec=min(seconds, POSITION_INTERVAL_SEC))
    rows: list[tuple] = []
    deadline = time.monotonic() + seconds
    reconnects = 0
    connect_errors = 0
    frame_errors = 0

    while time.monotonic() < deadline:
        remaining = deadline - time.monotonic()
        try:
            async with websockets.connect(
                STREAM_URL,
                open_timeout=min(HANDSHAKE_TIMEOUT_SEC, max(0.1, remaining)),
            ) as ws:
                await ws.send(subscribe_message(api_key))
                logger.info("connected — %.0fs left in window", remaining)
                while True:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        break
                    try:
                        raw = await asyncio.wait_for(ws.recv(), timeout=remaining)
                    except asyncio.TimeoutError:
                        break
                    try:
                        row = parser.feed(raw)
                    except Exception as e:
                        # One malformed frame must not cost the whole window.
                        frame_errors += 1
                        logger.warning("frame error: %s", e)
                        continue
                    if row is not None:
                        rows.append(row)
        except (websockets.exceptions.WebSocketException, OSError) as e:
            # Counted whether or not there is time to try again, so that an
            # empty window says which kind of empty it was: never connected,
            # or connected and silent. TimeoutError from a stalled handshake
            # arrives here too — it subclasses OSError.
            connect_errors += 1
            left = deadline - time.monotonic()
            if left <= 0:
                logger.warning("connection ended at the deadline (%s)", e)
                break
            reconnects += 1
            logger.warning("connection lost (%s) — retry %d", e, reconnects)
            backoff = RECONNECT_BACKOFF_SEC * 2 ** (reconnects - 1)
            await asyncio.sleep(min(backoff, RECONNECT_BACKOFF_MAX_SEC, left))

    summary = parser.summary()
    summary["where"] = coverage(parser.coords)
    summary["rows"] = len(rows)
    # COLUMNS starts with mmsi; a 30-minute window holds a vessel many times.
    summary["vessels_kept"] = len({row[0] for row in rows})
    summary["reconnects"] = reconnects
    summary["connect_errors"] = connect_errors
    summary["frame_errors"] = frame_errors
    summary["window_sec"] = seconds
    return rows, summary


async def positions_worldwide(api_key: str) -> int | None:
    """How many positions the feed sends for the whole world, up to
    WORLD_ENOUGH, in WORLD_CHECK_SEC. None if that could not be asked."""
    count = 0
    confirmed = False
    try:
        async with websockets.connect(STREAM_URL, open_timeout=HANDSHAKE_TIMEOUT_SEC) as ws:
            await ws.send(subscribe_message(api_key, WORLD_BBOX))
            deadline = time.monotonic() + WORLD_CHECK_SEC
            while count < WORLD_ENOUGH and (left := deadline - time.monotonic()) > 0:
                try:
                    kind = json.loads(await asyncio.wait_for(ws.recv(), timeout=left)).get("MessageType")
                except asyncio.TimeoutError:
                    break
                confirmed |= kind == "SubscriptionConfirmation"
                count += kind == "PositionReport"
    except (websockets.exceptions.WebSocketException, OSError, ValueError, AttributeError) as e:
        # A diagnosis must never cost the run that asked for it.
        logger.warning("worldwide check failed: %s", type(e).__name__)
    return count if count or confirmed else None


def why_empty(worldwide: int | None) -> str:
    if worldwide is None:
        return ("the check of the whole world could not be made, so whether the feed "
                "is down or only silent here is unknown")
    if worldwide:
        return (f"the feed works elsewhere ({worldwide} positions worldwide in at most "
                f"{WORLD_CHECK_SEC:.0f} s), so it has no coverage here right now")
    return (f"the feed sent nothing for the whole world either in {WORLD_CHECK_SEC:.0f} s: "
            "aisstream itself is down, and this window says nothing about the Gulf")


def coverage(coords) -> dict:
    """Where the feed actually had something to say.

    A count alone cannot distinguish "the box is not being applied" from
    "there are no receivers left in this water", and those call for opposite
    responses.
    """
    if not coords:
        return {}
    (lat0, lon0), (lat1, lon1) = HOME_BBOX
    inside = sum(1 for la, lo in coords
                 if min(lat0, lat1) <= la <= max(lat0, lat1)
                 and min(lon0, lon1) <= lo <= max(lon0, lon1))
    cells: dict[str, int] = {}
    for la, lo in coords:
        cell = f"{int(la // 10) * 10}N/{int(lo // 10) * 10}E"
        cells[cell] = cells.get(cell, 0) + 1
    busiest = sorted(cells.items(), key=lambda kv: -kv[1])[:8]
    return {
        "positions": len(coords),
        "inside_the_strait_box": inside,
        "lat_range": [min(c[0] for c in coords), max(c[0] for c in coords)],
        "lon_range": [min(c[1] for c in coords), max(c[1] for c in coords)],
        "busiest_10deg_cells": dict(busiest),
    }


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--seconds", type=float, default=180.0,
                    help="how long to hold the connection (default: 180)")
    ap.add_argument("--probe", action="store_true",
                    help="report what the window saw and upload nothing")
    ap.add_argument("--min-rows", type=int, default=1,
                    help="fail if the window yielded fewer rows than this, "
                         "unless the stream simply had nothing to send")
    args = ap.parse_args()

    api_key = os.environ.get("AISSTREAM_API_KEY")
    if not api_key:
        print("AISSTREAM_API_KEY is not set", file=sys.stderr)
        return 2

    started = datetime.now(timezone.utc)
    rows, summary = asyncio.run(collect_window(api_key, args.seconds))
    summary["started_utc"] = started.isoformat()
    confirmed = summary["message_types"].get("SubscriptionConfirmation", 0)
    if confirmed and not summary["position_reports"]:
        summary["worldwide_check"] = asyncio.run(positions_worldwide(api_key))

    # Report what the window saw before attempting the upload: a failed
    # upload must not take the measurement with it.
    print(json.dumps(summary, indent=2, sort_keys=True))

    if not args.probe and rows:
        import hf_store
        print(json.dumps({"shard": hf_store.upload_rows(rows, started)}, indent=2))

    if len(rows) >= args.min_rows:
        return 0

    # An empty window has two very different causes and only one of them is
    # ours. If the subscription was confirmed and the stream then sent no
    # positions, that is not ours: no receivers in this water — measured
    # 2026-09-16: 19,261 positions worldwide in 180 s, none inside the strait.
    # Reddening every fifteen minutes over someone else's coverage teaches us
    # to stop reading the runs.
    # The same holds when the only positions it sent were on land (run 372,
    # 2026-11-30: one position, dropped by the land filter, and the run went
    # red): the filter did its job and the sea had nothing to report.
    if confirmed and summary["position_reports"] == summary["dropped_on_land"]:
        reason = (why_empty(summary["worldwide_check"]) if "worldwide_check" in summary
                  else "the few positions it did send were on land")
        print("::warning::the subscription was confirmed and the stream sent no "
              f"positions at sea for this area: {reason}. Not a fault in this pipeline",
              file=sys.stderr)
        return 0

    print(f"window yielded {len(rows)} rows (< {args.min_rows})", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
