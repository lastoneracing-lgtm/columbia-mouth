"""Source: NOAA CO-OPS tide predictions for Hammond, OR (station 9439011).

Hammond is the main Buoy 10 launch, and its tide table is what many local
anglers go by. NOAA publishes **predictions only** here; there's no live gauge
(checked 2026-12-19: water_level returns "No data was found"). So this uses the
prediction-only shape (docs/SOURCES.md → `tides_hammond`).
"""

from datetime import datetime

from pipeline.core import coops

SOURCE_ID = "tides_hammond"
NAME = "Tide table – Hammond (predicted)"
SCHEMA_VERSION = 1
MAX_AGE_MINUTES = 24 * 60     # predictions don't go stale quickly

STATION = {"id": "9439011", "name": "Hammond", "lat": 46.2017, "lon": -123.9450}


def parse(raw: dict, now: datetime) -> tuple[dict, str]:
    return coops.parse_predicted_only(raw, now, station=STATION)


def build(now: datetime) -> tuple[dict, str]:
    return parse(coops.fetch(STATION["id"], now, observed=False), now)
