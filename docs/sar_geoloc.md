# Do strong detections recur in one slot only because their positions are wrong? — preregistration

Written 2026-12-26, before any geolocation height was read. What had been seen
at this point: a list of the places 3–10 km from land that strong detections
return to from one slot only. Many come in pairs, one from an ascending and one
from a descending slot, at the same latitude and 200–700 m apart, with the
ascending one always to the east. That is why this is being tested, so the
pairs themselves are not evidence for it.

## The idea

A Sentinel-1 GRD image is placed on the map by a coarse grid of tie points, each
with a height. If the height used over the water is not that of the water
(mountains near the coast leak in through interpolation), a target at sea level
is put too far from the satellite by `h / tan(incidence)`. The satellite looks
right: ascending passes look east, so the target moves east; descending passes
look west, so it moves west. One object then sits in two places, each seen from
one direction only.

## What is measured

**Construct.** The horizontal error of a sea-level target in our detections, as
predicted from the product's own tie-point heights and incidence angles
(annotation `geolocationGridPoint`), and whether removing it brings the
detections of different slots together.

- **Prediction**: for every strong `vessel_sized` detection (SNR > 20, 3 km or
  more from land) in every `ok` scene, `h` and incidence are interpolated from
  the scene's grid at the detection. The shift is `h / tan(incidence)` along the
  scene's ground-range direction. The grid's heights are not fitted to anything.
- **Primary**: the share of strong detections 3–10 km from land that recur
  within 100 m in a pass of another slot, before and after the correction.
  Only passes whose own detections or grid cover the point count as chances.
- **Controls**: (a) the correction with the opposite sign, (b) each query point
  moved 500 m in a random direction (the chance level), before and after.
- **Also reported**: the same share within the slot, the band 10 km and more,
  each slot, and the size of the shift.

## What would count as what

- **Confirmed** if the other-slot share, less chance, at least doubles in the
  3–10 km band, and the opposite sign does not raise it. The positions are then
  wrong on the map, and the reading of tie points is to be fixed.
- **Rejected** if it rises by less than a quarter of itself.
- Anything between: partly, and the remainder stays unexplained.
- Intervals are by resampling whole passes, not detections.
- "The same place" still does not mean "not a ship": anchorages recur too.

### Amendment, still before any height was read

Our reader hands the tie points to GDAL, which fits one smooth polynomial
through all of them; the error at a detection is therefore not simply the
height at that spot. So the prediction is made in two steps: the detection goes
back to its image pixel through the same GDAL transform, and forward to the
ground through tie points that have each been moved to sea level
(`(h − sea level) / tan(incidence)` towards the satellite), interpolated
between them. Sea level is relative to the same surface as the heights; which
one that is gets read off the tie points over open water.

---

## Results (2026-12-26; `scripts/sar_geoloc.py`, raw output `docs/sar_geoloc.json`)

138 `ok` scenes, 69 passes, to 2026-12-24T14:16Z, detector v1. 12,157 strong
detections 3 km or more from land. Share of chances (a detection, and a pass of
another slot that saw the spot) with a strong detection within 100 m. Intervals
resample whole passes.

| band | | other slots | chance | same slot | chance |
|---|---|---:|---:|---:|---:|
| 3–10 km | as published | 1.4% (1.3–1.6) | 1.0% | 11.1% | 0.8% |
| | **corrected** | **6.3%** (5.8–6.8) | 0.7% | 11.9% | 0.7% |
| | opposite sign | 1.3% (1.2–1.4) | 0.7% | 9.8% | 0.8% |
| 10+ km | as published | 5.3% (4.5–6.2) | 0.2% | 8.6% | 0.2% |
| | **corrected** | **8.1%** (7.2–9.1) | 0.2% | 9.9% | 0.2% |
| | opposite sign | 4.1% (3.4–4.8) | 0.3% | 7.6% | 0.2% |

**Confirmed**, by the rule above: at 3–10 km the share less chance goes from
0.4 to 5.6 points, and the opposite sign leaves it near nothing. Same-slot
recurrence barely moves, as it should: a slot repeats its own error.

The cause is visible in the tie points. Over open water their height is 0. One
that falls on a mountain carries the mountain: 610 m by Khasab, up to 1,600 m
behind the Iranian coast. GDAL's one smooth polynomial through all of them then
drags the sea beside the coast.

**How far off the map is**: median 209 m at 3–10 km (90th percentile 319 m,
99th 383 m) and 79 m beyond 10 km (249 m, 412 m). Ascending passes are too far
east near the coast, descending ones too far west.

By slot, corrected, 3–10 km: 02:0x 6.8%, 02:1x 6.9%, 14:1x 6.6%, but 14:2x only
0.4% → 0.6%. That slot sees the west of the box, off the UAE; what it sees
there is not explained by this.

### Found afterwards, not in the plan

With the correction, ascending detections still lie 94 m east and 4 m north of
descending ones, the same at 3–10 km, beyond 10 km and in the oil field. A
constant offset is what a wrong sea level gives. The heights are above the
WGS84 ellipsoid, and the sea here is about 32 m below it (EGM96, 23–34 m
across the box). For the oil field and the 02:1x and 14:1x slots that predicts
about 90 m between the two directions. EGM96 was not fitted to our data, but
this comparison was made after seeing the 94 m.

### What it changes

- "Bound to the viewing geometry" (`sar_survey`, 2026-11-07) was, to a large
  part, one object put in two places. What is left at 3–10 km (corrected: 6.3%
  in other slots against 11.9% in the same one) is an upper limit on the part
  still unexplained, because the 94 m offset is not removed in this table.
- The orange "recurs" flag asks for two slots within 100 m, so near the coast
  it has been missing places.
- Positions and distances to land in `sar/det/v1/` carry the error. The land
  mask was applied to the shifted image, so the band within 1 km is affected
  most.
- Azimuth ambiguity (`sar_ambiguity.md`) and the optical check
  (`sar_recur_s2.md`) compared or looked within 150–300 m of positions that
  could be off by that much. The oil field was off by little; the "nothing"
  site at 56.553 E 26.965 N, with a ship 300–500 m away on every date, is what
  this error would look like. It has not been looked at again.
- The recall test off Dubai matched within 300 m on a flat coast; not redone.
