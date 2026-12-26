"""Process every Sentinel-1 scene over the strait that has not been done yet.

    python src/sar_collect.py --hours 504
    python src/sar_collect.py --hours 504 --dry-run    # no Hub write
    python src/sar_collect.py --hours 504 --redo       # do them again

Runs to completion whatever the sea is doing: a scene that only clips the
corner of the AOI, or one with no vessels in it, still gets a scene row. The
only way a scene comes round again is if this never finished for it.
"""

import argparse
import json
import logging
import sys
import time
from datetime import datetime, timedelta, timezone

import sar_detect
import sar_places
import sar_scene
import sar_store
from sar_columns import MASK_SOURCE

logger = logging.getLogger("sar_collect")

# Under this there is not enough of the AOI in the scene to be worth the
# arithmetic, but it is still recorded so it is not fetched again.
MIN_COVERED = 0.02

# Three weeks. The window used to be 72 hours with four scenes a run, newest
# first, and that lost a scene for good: the first real run on 2026-09-17 found
# five, did the newest four, and by the next day the fifth
# (S1D 2026-09-15T02:14:05Z) was older than the window. Searching costs one
# request whatever the window, and scenes already done are skipped, so a long
# window only costs anything when there is something to catch up on.
DEFAULT_HOURS = 504.0
DEFAULT_MAX_SCENES = 6

# A new detector version starts with nothing on the Hub, and has to go back to
# the first scene the old one did. Until its tables exist the window reaches
# there and a run takes more: about two runs for the 155 scenes of the first
# such change. The tables are what the map switches on (docs/common.js
# `useVersion`), so they are not written until every scene has been tried;
# until then the map stays with the old version, whole, instead of showing a
# new one with holes.
BACKFILL_FROM = "2026-09-09T00:00:00+00:00"
BACKFILL_SCENES = 90
# Scenes that may fail and still let the switch happen: one unreadable file
# must not hold it up, an outage must.
BACKFILL_MAX_FAILED = 3

# A scene that fails is retried on every run until it leaves the window, and
# used to turn all of those runs red: one broken file, three weeks of failures
# hiding anything else that broke. So it is red while it is new enough to be
# news, quiet (but still retried, and still listed) in between, and red again
# in its last days, when what is about to happen is a permanent gap. An outage
# stays red throughout: a pass arrives every two days or so, so there is always
# a new scene failing.
RED_WHILE_NEW_DAYS = 5.0
RED_BEFORE_LOST_DAYS = 2.0


def failure_is_red(acq_time: str | None, now: datetime, window_hours: float) -> bool:
    """Whether a scene that failed should fail the run. Unknown age is red."""
    try:
        taken = datetime.fromisoformat(str(acq_time).replace("Z", "+00:00"))
        age_days = (now - taken).total_seconds() / 86400
    except (ValueError, TypeError):
        return True
    return (age_days < RED_WHILE_NEW_DAYS
            or age_days > window_hours / 24 - RED_BEFORE_LOST_DAYS)


def select(scenes: list[dict], already: set[str], max_scenes: int) -> list[dict]:
    """The scenes to do this run: not done yet, oldest first, at most `max_scenes`.

    Oldest first because the oldest is the one about to leave the window. Taking
    the newest would starve it whenever a run has more to do than it may, which
    is exactly the day after an outage. A scene that can never be read costs one
    slot per run until it ages out; it does not block the others, because a
    failure moves on to the next scene.
    """
    todo = [s for s in scenes if s["scene_id"] not in already]
    todo.sort(key=lambda s: s["acq_time"] or "")
    return todo[:max_scenes]


def process(scene: dict, land, dry_run: bool = False, token: str | None = None) -> dict:
    started = time.monotonic()
    image, covered = sar_scene.read_scene(scene["href"])
    if covered < MIN_COVERED:
        row = sar_store.scene_row(scene, {}, covered, time.monotonic() - started,
                                  status="no_overlap", mask_source=MASK_SOURCE)
        detections = []
    else:
        detections, stats = sar_detect.detect(image, land, sar_scene.aoi_grid()[0],
                                              sar_scene.pixel_metres())
        row = sar_store.scene_row(scene, stats, covered, time.monotonic() - started,
                                  status="ok", mask_source=MASK_SOURCE)
        detections = sar_store.decorate(detections, scene)
    if not dry_run:
        sar_store.upload(scene["scene_id"], detections, row, token=token)
    return row


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--hours", type=float, default=DEFAULT_HOURS,
                    help="how far back to look for scenes")
    ap.add_argument("--max-scenes", type=int, default=DEFAULT_MAX_SCENES,
                    help="stop after this many, so one run cannot sit for an hour")
    ap.add_argument("--dry-run", action="store_true", help="process but do not upload")
    ap.add_argument("--redo", action="store_true",
                    help="process scenes already done, overwriting their files")
    args = ap.parse_args(argv)

    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
    now = datetime.now(timezone.utc)
    # A dry run still reads the ledger (the listing needs no token), so it
    # shows what the scheduled run would do rather than the oldest scenes in
    # the window. Only --redo ignores it; to redo everything in the window,
    # pass a --max-scenes larger than the window holds (about 30 in three weeks).
    files = sar_store.list_files()
    already = set() if args.redo else sar_store.processed(files)
    # Built here from what is already on the Hub, so a table the map has just
    # started to read does not wait for the next satellite pass to exist.
    tables_missing = not {sar_places.PLACES_PATH, sar_places.PASSES_PATH} <= set(files)
    if tables_missing:
        since = now - datetime.fromisoformat(BACKFILL_FROM)
        args.hours = max(args.hours, since.total_seconds() / 3600)
        args.max_scenes = max(args.max_scenes, BACKFILL_SCENES)
    start = (now - timedelta(hours=args.hours)).isoformat(timespec="seconds")
    scenes = sar_scene.search(start, now.isoformat(timespec="seconds"))
    todo = select(scenes, already, args.max_scenes)
    pending = len([s for s in scenes if s["scene_id"] not in already])
    logger.info("%d scenes in the window, %d already done, %d to do, %d left for later",
                len(scenes), len(scenes) - pending, len(todo), pending - len(todo))

    summary = {"window_hours": args.hours, "scenes_found": len(scenes),
               "scenes_processed": 0, "dry_run": args.dry_run,
               "rows": [], "failed": []}
    if not todo and (args.dry_run or not tables_missing):
        # Not an error: the satellites pass every couple of days, so most runs
        # legitimately have nothing to do.
        print(json.dumps(summary, indent=2))
        return 0

    land = sar_scene.load_land_mask() if todo else None
    for scene in todo:
        logger.info("processing %s (%s)", scene["scene_id"], scene["acq_time"])
        try:
            row = process(scene, land, dry_run=args.dry_run)
        except Exception as exc:                      # noqa: BLE001
            # Carry on to the next scene rather than ending the run. `todo` is
            # oldest first, so a scene that can never be read would otherwise
            # sit at the head of the queue and block everything behind it for
            # as long as it stays inside the window. Nothing is written for it,
            # so it is retried rather than recorded as done.
            logger.error("%s failed: %s", scene["scene_id"], exc)
            red = failure_is_red(scene["acq_time"], now, args.hours)
            summary["failed"].append({"scene_id": scene["scene_id"], "red": red,
                                      "error": f"{type(exc).__name__}: {exc}"})
            if not red:
                # stderr: stdout is the JSON summary the workflow keeps.
                print(f"::warning::{scene['scene_id']} still cannot be read; "
                      "it is retried every run until it leaves the window",
                      file=sys.stderr)
            continue
        summary["rows"].append({k: row[k] for k in (
            "scene_id", "acq_time", "orbit_state", "aoi_covered_frac",
            "scored_water_km2", "sea_median_dn", "n_candidates", "n_vessel_sized",
            "runtime_s", "status")})
        summary["scenes_processed"] += 1

    # The map's "recurs here" flag and its history of passes are built from
    # every detection on the Hub, so they are rebuilt whenever a scene was
    # written. A failure here is a failed run: a stale table would quietly
    # flag yesterday's places.
    backfilling = tables_missing and (pending > len(todo)
                                      or len(summary["failed"]) > BACKFILL_MAX_FAILED)
    if backfilling:
        summary["backfill_left"] = pending - summary["scenes_processed"]
    if (summary["scenes_processed"] or tables_missing) and not backfilling and not args.dry_run:
        try:
            summary["places"] = sar_places.refresh()
        except Exception as exc:                      # noqa: BLE001
            logger.error("places table not rebuilt: %s", exc)
            summary["failed"].append({"scene_id": "sar_places", "red": True,
                                      "error": f"{type(exc).__name__}: {exc}"})

    print(json.dumps(summary, indent=2, default=str))
    # Red even if other scenes went through: a run that silently drops one
    # scene a day is how a gap gets old enough to fall out of the window for
    # good. `failure_is_red` says which failures are old news.
    return 1 if any(f["red"] for f in summary["failed"]) else 0


if __name__ == "__main__":
    sys.exit(main())
