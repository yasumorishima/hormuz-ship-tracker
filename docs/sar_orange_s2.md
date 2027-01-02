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

---

## Results (2027-01-02; raw output `docs/sar_orange_s2.json`)

On that day 55 places were orange; 13 had been labelled in November, leaving
42 places and 42 controls. All 84 had a usable date in each of the four months.

| | fixed | intermittent | nothing |
|---|---:|---:|---:|
| **places** (42) | 5 (4–26%) | **34** (66–91%) | 3 (1–19%) |
| controls (42) | 0 (0–8%) | 6 (5–28%) | 36 (72–95%) |
| places off Bandar Abbas (37) | 4 (3–25%) | **31** (68–94%) | 2 (1–18%) |
| their controls (37) | 0 (0–9%) | 6 (6–32%) | 31 (68–94%) |

Reader 1's labels. Intervals are 95% and too narrow, because neighbouring
places can share a ship. The two readers agreed on 83 of 84 (κ = 0.98); the
one difference is 56.116 E 27.093 N, "nothing" to reader 1 and "intermittent"
to reader 2.

### What this says

- **An orange spot marks something real.** An object was in the box at 39 of
  42 places, against 6 of 42 controls in the same water.
- **Off Bandar Abbas it is mostly ships at anchor**, not structures:
  "intermittent" is clearly above its controls, which the plan reads as
  favoured berths. "Fixed" is not clearly above (the intervals overlap).
- The five fixed places are the five seen in the most passes of the 42, in all
  or all but one of the passes that could see them: 56.543 E 27.065 N,
  56.249 E 27.028 N, 56.217 E 27.081 N, 56.076 E 27.033 N and, in the Gulf of
  Oman, 57.242 E 25.846 N. Two of them have the outline of a ship that has not
  moved in four months, so "fixed" is not "a structure".
- With the 13 from November (11 fixed, 2 intermittent), all 55 are labelled:
  **16 fixed, 36 intermittent, 3 nothing.** The two studies chose their dates
  differently.

### Seen while labelling, not planned

At 21 of the 42 places a ship of the same colour and length was in the chip on
all four dates, from September to December, turned a different way each time,
as one ship swinging at its anchor would be. Reader 1 listed these before the
key was read; nobody repeated it. At 10 m two similar ships look the same, so
this is a hint that many of these spots are **one ship staying for months**
rather than a berth used by many, not a finding.

### Limits

- Four moments in four months. What lay there between them is not known.
- Only clear days, always at about the same time of day.
- It labels places. It does not turn the orange circles into a count of ships.
- The code for choosing and scoring was not changed after the images were seen.
