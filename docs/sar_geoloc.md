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
