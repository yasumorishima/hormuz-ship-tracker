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
