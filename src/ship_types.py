"""AIS ship type codes, as the published images and tables name them.

One copy, because the three it replaces all called sailing and pleasure craft
(36, 37) "Military" and put the military code (35) under fishing: in December
2026 the published charts showed three yachts as three warships.
Codes 38 and 39 are reserved by the standard and stay "Other".
"""

SHIP_TYPE_RANGES = {
    range(20, 30): "WIG",
    range(30, 35): "Fish/Tow",
    range(35, 36): "Military",
    range(36, 38): "Sail/Pleasure",
    range(38, 40): "Other",
    range(40, 50): "HSC",
    range(60, 70): "Passenger",
    range(70, 80): "Cargo",
    range(80, 90): "Tanker",
    range(90, 100): "Other",
}
