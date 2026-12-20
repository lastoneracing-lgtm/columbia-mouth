"""Source: NOAA CO-OPS tide station 9440581, Cape Disappointment, WA.

Live gauge right at the river entrance (inside the north jetty). Comparing it
with Astoria shows how the tide moves up the estuary. Same output shape as
tides_astoria (docs/SOURCES.md).

Note: NOAA's per-reading spread ("s" field) is larger here than at Astoria
because ocean swell reaches the gauge. Single readings can be noisy.
"""

from datetime import datetime

from pipeline.core import coops

SOURCE_ID = "tides_cape_disappointment"
NAME = "Tides – Cape Disappointment"
SCHEMA_VERSION = 1
MAX_AGE_MINUTES = 60

STATION = {"id": "9440581", "name": "Cape Disappointment", "lat": 46.2810, "lon": -124.0463}

# Sanity band in feet MLLW. Range is a bit larger than at Astoria (ocean-facing).
PLAUSIBLE_FT = (-5.0, 15.0)


def parse(raw: dict, now: datetime) -> tuple[dict, str]:
    return coops.parse_observed(raw, now, station=STATION, plausible=PLAUSIBLE_FT,
                                max_age_minutes=MAX_AGE_MINUTES)


def build(now: datetime) -> tuple[dict, str]:
    return parse(coops.fetch(STATION["id"], now), now)
