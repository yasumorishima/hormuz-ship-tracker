# Detector v2: the same detector on an image that is in the right place — plan

Written 2026-12-26, before v2 had been run on any scene. Follows
`docs/sar_geoloc.md`. Only the placing of the image changes; thresholds, land
mask, shape rules and grid stay as they are.

## What changes

1. Each tie point moves to where sea level is for its pixel:
   `(h − N) / tan(incidence)` towards the satellite, with `h` its height, `N`
   the EGM96 geoid (about −22 to −34 m here), incidence and heading from the
   scene's annotation. Nothing is fitted to our detections.
2. The image is warped through all tie points (thin plate spline) instead of
   GDAL's default second-order polynomial. Seen while planning: even with
   corrected tie points, the polynomial misses them by 20 m in the median scene
   and by up to 238 m at worst.
3. A scene whose annotation cannot be read fails and is retried. It is never
   placed the old way.

Land is then in the wrong place by its own height. That is accepted: land is
masked, and the sea is what is measured. A mountain's image leans over the
water in either version.

## What is measured, over every `ok` scene on the Hub

- **Primary**: the offset between ascending and descending detections of the
  same thing (peak of all pair differences within 600 m; strong detections, 3 km
  or more from land). v1: 510 m at 3–10 km, 26 m beyond 10 km.
  **Passes if both are under 40 m** (two grid cells).
- **Recurrence** in other slots within 100 m, 3–10 km, less chance. v1: 0.4
  points. **Passes if at least 5.6 points**, what moving v1's detections gave.
- **Reported whatever they are**: the same for each slot and beyond 10 km;
  detections per 100 km² by distance from land, v1 and v2; the number of strong
  detections per pass, v1 and v2; places flagged as recurring and how many the
  500 m chance check gives; the held-out recall off Dubai (20 of 35 with v1).
- If either test fails, v2 is not published until the reason is known.

Recall is not expected to move much: the coast there is flat and the match
radius is 300 m. The band within 1 km of land may rise or fall; no prediction.

---

## Results (2026-12-26; `scripts/sar_v2_eval.py`, raw output `docs/sar_v2.json`)

All 155 scenes, 138 `ok`, 69 passes, to 2026-12-24T14:16Z. **Both tests pass.**

| | v1 | v2 | needed |
|---|---:|---:|---:|
| ascending–descending offset, 3–10 km | 510.7 m | **12.9 m** | < 40 |
| the same, 10+ km | 37.2 m | **12.6 m** | < 40 |
| recurrence in other slots, 3–10 km, less chance | 0.5 points | **8.2 points** | ≥ 5.6 |

The plan gave the offset beyond 10 km as 26 m; that was its eastward part.

| recurrence within 100 m | v1 | chance | v2 | chance |
|---|---:|---:|---:|---:|
| 3–10 km, other slots | 1.4% (1.3–1.6) | 1.0% | 8.8% (8.2–9.3) | 0.6% |
| 3–10 km, same slot | 11.1% (10.3–11.9) | 0.8% | 11.9% (11.2–12.7) | 0.8% |
| 10+ km, other slots | 5.3% (4.5–6.2) | 0.2% | 10.5% (9.3–11.6) | 0.2% |
| 10+ km, same slot | 8.6% (7.6–9.6) | 0.2% | 10.0% (8.7–11.3) | 0.2% |

Other slots, 3–10 km, by slot, v2: 02:0x 7.2%, 02:1x 9.9%, 14:1x 9.6%, 14:2x
0.7%. **14:2x is still not explained.**

| | v1 | v2 |
|---|---:|---:|
| vessel-sized, 0.2–1 km | 49,438 | 36,036 (−27%) |
| 1–3 km | 12,411 | 12,755 (+3%) |
| 3–10 km | 13,208 | 13,066 (−1%) |
| 10+ km | 23,904 | 23,352 (−2%) |
| strong, 3 km or more, per pass | 176.2 | 176.7 |
| scored water, summed over scenes, km² | 976,567 | 976,987 |
| places flagged as recurring | 68 | 150 |
| the same after moving detections 500 m | 13 | 15 |
| held-out recall off Dubai (`sar_recall_holdout_v2.json`) | 20 of 35 | 21 of 35 |

- Within 1 km a quarter of the detections are gone: land that had been shifted
  out from under its mask is the likely reason, but which ones went was not
  looked at.
- The recall difference is one vessel and means nothing by itself.
- The flag now covers about twice as many places, many of them off Bandar
  Abbas. About one in ten would be flagged by chance. The rule asks for a fixed
  number of passes (10), so both numbers grow as passes accumulate (one chance
  place in November, 13 to 15 now): it should become a share of passes.
  (Done the same day, before v2 was published: `docs/sar_recur_flag.md`, second
  rule. v2 flags 60 places, 0.25 by chance.)

### Added afterwards, not in the plan: ships that said where they were

AIS is a second source for where things are. Of the ships found off Dubai in
both versions (20), the median distance to the nearest detection went from 83 m
to 41 m. The direction says more: of the 15 lying still in ascending
passes, ten were 67–99 m west of their detection in v1, and in v2 those ten are
within 17 m of it east–west.

Not all got closer: 7 of 20 are further away. Only three were seen from a
descending pass. One went from −66 m to +10 m; one, about 260 m long in the image and drifting at
1.1 knots, from +27 m to +87 m; and one, in a cluster of four detections, is now
matched to a different one. So AIS confirms the ascending side; the descending
side rests on the two directions agreeing.

### Limits

- Sea level is the geoid: tides and currents are left out, a few metres.
- Moving ships are still displaced along the track, by up to a few hundred
  metres. That is how the radar works, and nothing here changes it.
- Land is out of place by its own height, as planned.
