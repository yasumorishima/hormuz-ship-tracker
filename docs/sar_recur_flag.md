# A "recurs here" flag on the map — decision record

Written 2026-11-23, before the flag was built or its effect on the map was
seen. If anything here is changed after seeing the result, the change is
listed at the bottom with the reason.

## What the flag says, and what it does not

It says: **this spot has had a strong radar detection in many passes, seen
from more than one acquisition geometry.** On the map it reads "recurs in
the same place — a structure or an anchorage".

It does not say "not a ship". The optical check (`docs/sar_recur_s2.md`) found
the most-recurring places are mostly platforms (11 of 15) but also anchorages
(3, plus 1 that is probably one). At an anchorage the ship in the latest pass
is a real ship.

## Rule (fixed here)

- **Detections that count:** `vessel_sized`, SNR > 20, `dist_to_land_km` ≥ 3
  — the map's default layer. Scenes with status `ok` only.
- **Place:** single-linkage of those detections at **100 m**, over every pass
  on the Hub (the same rule as `sar_recur_s2`). Its position is the median of
  its detections.
- **Flagged:** a place seen in **at least 10 distinct passes** and from **at
  least 2 acquisition slots** (`sar_survey.geometry_of`).
  - 10 is a judgement, not a fitted number. Every place the optical check
    looked at had 20–33 passes, and all were structures or anchorages. 10 is
    half that, and still far above chance (below).
  - Two slots keeps out what recurs only within one geometry: the 3–10 km
    slot-bound detections whose cause is still unknown (`sar_ambiguity`).
    Those must not be called a structure.
- **On the map:** a detection in the latest pass within **100 m** of a flagged
  place is drawn in a different colour. Its popup gives the place's pass count
  and slots, and the status line counts flagged detections separately.
  Nothing is hidden by the flag.

## Chance check (to be run once, reported below)

Each strong detection is moved 500 m in a random direction (fixed seed), and
the same linking and rule are applied. The number of flagged "places" that
gives is the chance level. If it is not near zero, the threshold is wrong and
the flag does not ship.

## Where it is computed

`src/sar_places.py` builds `sar/places/v1/places.parquet` from every
detection on the Hub. `sar-collect.yml` rebuilds it after any run that wrote
a scene. The map reads that one file rather than every pass, so its load does
not grow with the archive. If the file is missing or unreadable, the map
draws as before and says the flag is unavailable.

## Chance check — result (2026-11-23, 94 `ok` scenes, 47 passes)

- **Real detections:** 886 places seen in two or more passes; **36 flagged**.
  Those 36 include all 15 of the optical check's places.
- **Every detection moved 500 m at random:** **1 flagged**, with at most 11
  passes.

Near zero, so the threshold stands and the flag ships. The one chance place
is expected: a dense anchorage can still link shifted points from different
passes within 100 m.

---

# Second rule, for detector v2 — decision record

Written 2026-12-26, before any version of the new rule was tried. Known at this
point: under the rule above v2 flags 150 places, and 15 when every detection is
moved 500 m; v1 gave 36 and 1 in November, 68 and 13 now.

## What is wrong with the first rule

1. **Ten passes is a fixed number.** With twice as many passes, chance reaches
   it more easily. It has to be a share of the passes that could see the place.
2. **Passes are counted along the whole chain.** Single linkage joins
   neighbours within 100 m, so in a crowded anchorage one "place" can stretch
   for hundreds of metres, and passes that hit different ends count together.
   The flag claims something about one spot.

## The new rule

- Places are linked as before; the centre is the median of the detections.
- `n_passes` and `n_slots` count only passes with a detection **within 100 m of
  the centre**, the distance the map uses.
- `n_looks` is the number of passes of those slots. Passes of one slot see the
  same water, so this is how many could have seen it. Slots that never found
  anything there are not counted, whether or not they looked.
- **Flagged**: at least 10 passes, at least 2 slots, and
  `n_passes / n_looks` at least **S**.

## How S is chosen, and what would stop it

Candidates 0, 0.2, 0.3, 0.4, 0.5. On the **first half** of the passes in time,
with the 10-pass floor lowered to 5 because there are half as many: the smallest
S at which places flagged after moving every detection 500 m (mean of 20 random
draws) are at most **5%** of those flagged. Then S is fixed and the same share is
measured on the **second half**, which played no part.

- Passes if the second half is also at most 5%. If not, that is reported and the
  rule ships only if it is still better than the first rule on the same half.
- Reported whatever they are: the counts on all passes, how many of the first
  rule's places stay, and whether the 11 fixed structures of
  `docs/sar_recur_s2.md` are still flagged. Losing any of them is a failure.

## Results (2026-12-26; `scripts/sar_flag_eval.py`, raw output `docs/sar_recur_flag_v2.json`)

69 passes of v2. "Chance" is the mean of 20 random 500 m moves.

| | passes | first rule | S = 0 | **S = 0.2** | S = 0.3 |
|---|---:|---:|---:|---:|---:|
| first half (chose S; floor 5) | 34 | 179, chance 22.4 (12.5%) | 144, 9.2 (6.4%) | **139, 6.4 (4.6%)** | 92, 1.0 (1.1%) |
| second half (test; floor 5) | 35 | 167, chance 13.5 (8.1%) | 133, 5.9 (4.4%) | **128, 3.4 (2.7%)** | 88, 0.7 (0.8%) |
| all (floor 10) | 69 | 150, chance 17.2 (11.4%) | 63, 0.6 (1.0%) | **60, 0.25 (0.4%)** | 46, 0.0 |

**S = 0.2, and it passes.** All 11 fixed structures of the optical check are
still flagged. Of its three anchorages, two are flagged and the one off
Fujairah (56.415 E 25.589 N) no longer is; nor is the site labelled "nothing"
(56.553 E 26.965 N). All 60 places were among the first rule's 150.

With all passes, most of the gain comes from counting near the centre (150 to
63), not from the share (63 to 60). The share is there for later: as passes
add up, 10 becomes easy to reach and a fifth does not.

A place that loses the flag is not cleared of anything. At a crowded anchorage
ships return to the area, not to the same 100 m, and the flag no longer says so.
