# Why do the 14:16 UTC passes find less?

Asked 2026-12-22, after the per-track charts went up. What is measured is the
number of strong vessel-sized detections (SNR > 20, 3 km or more from shore) in
one pass. It is not a number of ships.

## Known before this plan was written

The counts per pass, and their rank correlation with time and with sea
brightness, for all four slots (`docs/PIPELINE.md`, "Looking back over past
passes"). In slot 14:1x the count fell from about 300 in September to 226–230
in December (rank correlation with time −0.86, 17 passes). Nothing below had
been looked at.

## Plan (committed before the measurement)

Trend = slope of log(count) on time, per 30 days, from an ordinary
least-squares fit over passes. The pass is the unit. p-values are from 10,000
permutations of the pass dates.

1. **Fixed objects as the control.** The places labelled as fixed structures on
   Sentinel-2 (`docs/sar_recur_s2.json`) do not leave. Share of them with a
   strong detection within 100 m, and their median SNR, per pass.
2. **Sea.** The same fit with log(sea brightness) added.
3. **Threshold.** The same trend for SNR > 40 and SNR > 100, which a small
   change of the threshold cannot reach.
4. **Place.** Trend and absolute loss (mean of the first 6 passes minus mean of
   the last 6) per 0.3° cell.
5. **Second view.** The cells that carry the loss, counted in the other slots
   that see them.
6. **Which targets.** The loss split by length (under 100 m, 100–200, over
   200) and by whether the spot is a recurring place.

How it will be read:

- **The radar sees less** if the fixed objects' share or SNR falls with p < 0.05,
  or if the time slope loses more than half its size when the sea is added.
- **Something left** if the control is flat, the slope keeps more than half its
  size with the sea added, SNR > 40 falls too, and another slot shows a
  negative trend in the same cells with p < 0.05.
- **Undecided** otherwise, and that is what will be written.

Even in the second case it is bright objects that became fewer. Whether they
were ships, and why they left, this cannot say.

## Result (2026-12-22)

`python scripts/sar_trend.py`, 67 passes from 2026-09-10 to 12-21; every number
is in `docs/sar_trend.json`. Slopes are per 30 days with a 95% interval.

| slot | all | with sea added | SNR > 40 |
|---|---:|---:|---:|
| 02:0x | −12% (−22 to −1) | −12% (−20 to −4) | −11% |
| 02:1x | −6% (−11 to 0) | −4% (−9 to +1) | −7% |
| 14:1x | **−11% (−15 to −7)** | −11% (−15 to −8) | −10% |
| 14:2x | −5% (−19 to +11) | −5% (−15 to +7) | −4% |

- **Sea**: adding it does not move the 14:1x slope.
- **Fixed objects**: no significant change (share p = 0.32, SNR p = 0.26), but
  with 11 places the interval is wide enough to hide a fall as large as the one
  being explained. This control does not clear the radar by itself.
- **Place** does. From about 314 a pass in the first six to 239 in the last
  six, 80% of the net loss is in six 0.3° cells, and three of them fell by a
  third per month: 55.9E 26.1N (23 to 6), 56.8E 25.5N (24 to 11) and 56.2E
  25.5N (16 to 7); cells are named by their south-west corner. Elsewhere the
  slope is −4% (−11 to +3). A radar that sees less would lose them everywhere.
- **Second view**: the six cells were chosen on 14:1x alone. The other three
  slots, which had no part in the choice, fall there too: −22% (p < 0.001),
  −8% (p = 0.003) and −15% (p = 0.02). Outside them, none does.
- **Which**: all lengths fall alike (−12%, −9%, −13%). Detections at recurring
  places do not fall (16 to 19 a pass); that comparison leans towards spots
  that persist, so it supports the reading and does not prove it.

By the rule above this is **something left**, in particular places, and not a
change in what the radar can see. Two limits. The trend covers three and a half
months, so it may be the season. And these are bright objects, not ships.

## Second question: is it the season? (plan, committed before the scenes were read)

Planetary Computer has the same track for 2025. Every 14:1x scene from
2025-09-09 to 2025-12-21 goes through the shipped detector (v1, same mask,
same cuts), and the slope is fitted the same way for the whole box and for the
six cells above.

- **Season likely**: the 2025 slope over the six cells is negative with p < 0.05.
- **Not the season**: its interval lies wholly above the 2026 slope of −17%.
- **Undecided** otherwise.

The levels of the two years are reported side by side, with no rule attached.

## Result for 2025 (2026-12-22)

`python scripts/sar_trend_year.py`: 34 scenes, 17 passes from 2025-09-11 to
12-16, none unreadable, the same water to within 1%; numbers in
`docs/sar_trend_year.json`. Counts per pass are means of the first and last six
passes.

| | 2025 first, last | slope per 30 days | 2026 first, last | slope per 30 days |
|---|---:|---:|---:|---:|
| whole box | 317, 347 | +3% (+1 to +6) | 314, 239 | −11% (−15 to −7) |
| six cells | 153, 175 | **+6% (+2 to +11)** | 174, 112 | **−17% (−21 to −13)** |
| other cells | 164, 172 | +1% (−3 to +5) | 140, 127 | −4% (−11 to +3) |
| 55.9E 26.1N | 11, 11 | −1% (−14 to +13) | 23, 6 | −40% (−51 to −25) |
| 56.8E 25.5N | 31, 40 | +10% (−1 to +22) | 24, 11 | −32% (−42 to −22) |
| 56.2E 25.5N | 2, 2 | +1% (−16 to +22) | 16, 7 | −33% (−43 to −20) |
| 56.2E 27.0N | 84, 105 | +11% (+6 to +16) | 69, 59 | −6% (−11 to −1) |
| 56.5E 25.5N | 8, 9 | +11% (−6 to +32) | 26, 20 | −10% (−21 to +2) |
| 55.6E 25.8N | 16, 9 | −28% (−41 to −13) | 15, 9 | −20% (−34 to −2) |

By the rule this is **not the season**: the 2025 interval over the six cells
lies wholly above −17%. The one exception is 55.6E 25.8N, which fell in both
years. The passes alternate Sentinel-1C with 1A in 2025 and 1D in 2026; on
Sentinel-1C alone the slopes are +3% and −13%, so the satellites do not explain
it.

The two years started level (317 and 314) and ended a third apart (347 and
239). The cells do not all tell one story. At 56.2E 25.5N there was almost
nothing in 2025, so the 2026 autumn was the unusual part and the fall is a
return towards it; at 56.8E 25.5N and 56.2E 27.0N the end of 2026 is well below
the year before.

What this does not say: one earlier year is not a record of what is normal; the
objects are not identified as ships; and nothing here points to a cause.
