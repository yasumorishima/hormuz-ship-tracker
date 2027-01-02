# What is at the orange spots nobody has looked at? — plan

Written 2027-01-02, **before** any optical image of these places was fetched.
Results are added underneath; anything changed after seeing them is listed
there as a deviation. Follows `docs/sar_recur_s2.md`, which looked at the 15
most frequent places of detector v1. Since v2 most of the map's orange spots
lie in the crowded water off Bandar Abbas, and hardly any of those were among
the 15.

## What is measured

What optical images on other days show **at a place** the map paints orange.
It is a label of the place, not of a radar detection.

- **fixed**: an object in the centre box on every usable date, with the same
  shape, heading and position each time. A ship laid up for four months would
  look the same, so "fixed" means "did not move", not "is a structure".
- **intermittent**: an object in the centre box on at least one date, but not
  the same on every date.
- **nothing**: no object in the centre box on any usable date.

An object that only touches the box counts as in it. A wake or foam does not
count as an object.

## Places and controls

- **Places**: every row with `recurring` true in the Hub's
  `sar/places/v2/places.parquet` as it stood on 2027-01-02, except those
  within 100 m of one of the 15 places already labelled.
- **Controls**: one per place, drawn at random (fixed seed) in the same 5 km
  cell, at least 3 km from land and at least 500 m from every orange place.
  Unlike last time, a control may be near other detections: the question is
  whether an orange spot differs from ordinary water *in the same anchorage*.

## Imagery

- Sentinel-2 L2A on Planetary Computer, 2026-09-01 to 2026-12-31.
- **One date from each calendar month**: the one with the least cloud over the
  chip, and under 10% cloud or cloud shadow. Last time the four clearest dates
  were used, which can fall in one week, when a ship at anchor looks fixed.
- Fewer than 3 usable dates is reported as "no imagery".
- Chip 800 m × 800 m, true colour, 10 m, centre box 300 m, one stretch for all.

## Labelling (blind)

Places and controls are shuffled under random codes. Reader 1 is this session.
Reader 2 is a separate agent that gets only the images, mirrored and under
other codes, and the definitions above; it is not told what the places are,
that there are controls, or what reader 1 said. The key is not read until both
sets of labels are saved. Reader 1's labels are the result; agreement (raw and
Cohen's κ) and every disagreement are reported.

## Reported, and what it would mean

1. Places and controls by label, with 95% intervals. Places close together are
   not independent, so the intervals are too narrow; that is said with them.
2. The same for the places off Bandar Abbas alone (north of 26.8° N).
3. Reading, fixed now:
   - "fixed" clearly above controls (intervals apart): part of the orange
     there is things that do not move.
   - "intermittent" clearly above controls: orange marks favoured berths.
   - neither apart: off Bandar Abbas the colour says no more than "ships
     anchor around here", and the map must say so.
4. The map's wording is updated to what was found. The rule for the colour is
   not changed on this result.
