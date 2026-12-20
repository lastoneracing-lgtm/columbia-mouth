"""Source: NOAA CO-OPS tide station 9439040, Astoria (Tongue Point), OR.

Observed water level, predicted (tide-table) level, and upcoming highs/lows.
Output shape: docs/SOURCES.md → `tides_astoria`. Bump SCHEMA_VERSION if it changes.

Why this station: it's NOAA's long-running reference gauge for the lower
Columbia, at the upstream end of our Buoy 10 to Tongue Point area. Later stages
(depth, currents) use its water level.

The fetch/parse logic is shared with other CO-OPS stations in pipeline/core/coops.py.
"""

from datetime import datetime

from pipeline.core import coops

# ---- Identity: every source module defines these four constants ----------
SOURCE_ID = "tides_astoria"                     # output file: web/data/tides_astoria.json
NAME = "Tides – Astoria (Tongue Point)"         # shown on the status page
SCHEMA_VERSION = 1                              # bump if the "data" shape changes
MAX_AGE_MINUTES = 60                            # newest reading older than this → warning

STATION = {"id": "9439040", "name": "Astoria (Tongue Point)", "lat": 46.2073, "lon": -123.7683}

# Sanity band in feet MLLW. Real extremes are roughly -3 to +13 here.
PLAUSIBLE_FT = (-5.0, 16.0)


def parse(raw: dict, now: datetime) -> tuple[dict, str]:
    """Raw NOAA responses → our data shape. Separate from fetch() so tests can use fixtures."""
    return coops.parse_observed(raw, now, station=STATION, plausible=PLAUSIBLE_FT,
                                max_age_minutes=MAX_AGE_MINUTES)


def build(now: datetime) -> tuple[dict, str]:
    """Entry point called by run.py: fetch, then parse. Returns (data, warning)."""
    return parse(coops.fetch(STATION["id"], now), now)
