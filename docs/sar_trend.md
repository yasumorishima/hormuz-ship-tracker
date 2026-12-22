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
