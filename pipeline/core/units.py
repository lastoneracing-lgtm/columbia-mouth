"""Small unit conversions and labels shared by sources (added in Stage 3).

The Stage 2 wind modules have their own copy of cardinal() from before this
file existed. They're left alone on purpose (working code isn't rewritten unasked).
"""

M_TO_FT = 3.28084          # meters → feet
MS_TO_KT = 1.943844        # meters/second → knots

COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
           "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"]


def cardinal(deg: float | None) -> str | None:
    """Degrees → 16-point compass label (315 → 'NW'). None stays None."""
    if deg is None:
        return None
    return COMPASS[int((deg % 360) / 22.5 + 0.5) % 16]


def c_to_f(c: float | None) -> float | None:
    """Celsius → Fahrenheit, rounded to 0.1."""
    return None if c is None else round(c * 9 / 5 + 32, 1)
