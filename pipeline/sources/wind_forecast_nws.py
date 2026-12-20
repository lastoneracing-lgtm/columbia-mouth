"""Source: NWS hourly wind forecast for three spots on the river (api.weather.gov gridpoints).

The National Weather Service publishes its official forecast on a ~2.5 km grid.
We read the raw grid data (not the text forecast) for three cells along Chris's
water and turn it into an hourly list for the next 48 h:
  * mouth:   between Cape Disappointment and Clatsop Spit (pairs with live 82SW1/3CLO3)
  * hammond: off Hammond / Desdemona Sands
  * bridge:  at the Astoria-Megler Bridge (pairs with live ODT76)
Putting the forecast next to live readings shows how far off it runs on the
river. Over time the archive lets us measure that bias.
Output shape: docs/SOURCES.md → `wind_forecast_nws`.
"""

import re
from datetime import datetime, timedelta, timezone

from pipeline.core.envelope import utc_iso
from pipeline.core.http import FetchError, get_json

SOURCE_ID = "wind_forecast_nws"
NAME = "Wind forecast – NWS"
SCHEMA_VERSION = 1
MAX_AGE_MINUTES = 12 * 60     # NWS updates the grid several times a day; >12 h old is suspicious
ARCHIVE_INTRADAY = True       # also archive every 6 h (see pipeline/archive.py), for forecast-accuracy checks

# Grid cells were looked up once with https://api.weather.gov/points/<lat>,<lon> on
# 2026-12-19 (office PQR = NWS Portland). If NWS ever re-grids and these return 404,
# redo that lookup and update gridX/gridY here.
POINTS = [
    {"id": "mouth", "name": "Mouth (Cape D–Clatsop Spit)", "lat": 46.255, "lon": -124.03,
     "office": "PQR", "x": 77, "y": 147, "pairs_with": "82SW1"},
    {"id": "hammond", "name": "Off Hammond", "lat": 46.225, "lon": -123.94,
     "office": "PQR", "x": 79, "y": 145, "pairs_with": "3CLO3"},
    {"id": "bridge", "name": "Megler Bridge", "lat": 46.215, "lon": -123.86,
     "office": "PQR", "x": 82, "y": 144, "pairs_with": "ODT76"},
]

HOURS_AHEAD = 48
KMH_PER_KT = 1.852            # NWS grid speeds are km/h; 1 knot = 1.852 km/h

COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
           "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"]


def cardinal(deg):
    return None if deg is None else COMPASS[int((deg % 360) / 22.5 + 0.5) % 16]


def _duration_hours(iso_dur: str) -> int:
    """ISO-8601 duration like 'PT3H', 'P1D', 'P1DT6H' → whole hours."""
    m = re.fullmatch(r"P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:\d+M)?)?", iso_dur)
    if not m:
        raise FetchError(f"NWS: unexpected duration {iso_dur!r}")
    days, hours = int(m.group(1) or 0), int(m.group(2) or 0)
    return max(1, days * 24 + hours)


def _expand(layer: dict) -> dict[datetime, float]:
    """NWS stores each field as runs: {"validTime": "2026-12-20T01:00:00+00:00/PT3H", "value": 12.9}
    meaning that value holds for 3 hours. Expand to one value per whole hour."""
    hourly = {}
    for item in layer.get("values", []):
        start_s, dur_s = item["validTime"].split("/")
        start = datetime.fromisoformat(start_s).astimezone(timezone.utc)
        for h in range(_duration_hours(dur_s)):
            hourly[start + timedelta(hours=h)] = item["value"]      # value may be None
    return hourly


def fetch(now: datetime) -> dict:
    raw = {}
    for p in POINTS:
        url = f"https://api.weather.gov/gridpoints/{p['office']}/{p['x']},{p['y']}"
        raw[p["id"]] = get_json(url, None, fixture=f"nws_grid_{p['office']}_{p['x']}_{p['y']}.json")
    return raw


def parse(raw: dict, now: datetime) -> tuple[dict, str]:
    start = now.replace(minute=0, second=0, microsecond=0)          # current whole hour
    hours = [start + timedelta(hours=h) for h in range(HOURS_AHEAD + 1)]
    out_points, oldest_update = [], None
    for p in POINTS:
        payload = raw[p["id"]]
        props = payload.get("properties")
        if not props:
            # NWS errors look like {"title": ..., "detail": ...} (e.g. 404 after a re-grid)
            raise FetchError(f"NWS {p['id']}: {payload.get('detail') or payload.get('title') or 'no properties'}")
        for field in ("windSpeed", "windDirection"):
            if not props.get(field, {}).get("values"):
                raise FetchError(f"NWS {p['id']}: missing {field}")
        speed, gust, direction = (_expand(props.get(f, {})) for f in ("windSpeed", "windGust", "windDirection"))

        def kt(v):
            return None if v is None else round(v / KMH_PER_KT, 1)

        hourly = []
        for h in hours:
            s = kt(speed.get(h))
            if s is None:
                continue                                    # past the end of the forecast
            d = direction.get(h)
            g = kt(gust.get(h))
            hourly.append({"t": utc_iso(h), "speed_kt": s,
                           "gust_kt": g if (g is not None and g >= s) else None,
                           "dir_deg": d, "dir_from": cardinal(d)})
        if not hourly:
            raise FetchError(f"NWS {p['id']}: no forecast hours from now on")

        updated = datetime.fromisoformat(props["updateTime"]).astimezone(timezone.utc)
        oldest_update = updated if oldest_update is None else min(oldest_update, updated)
        out_points.append({"id": p["id"], "name": p["name"], "lat": p["lat"], "lon": p["lon"],
                           "grid": f"{p['office']}/{p['x']},{p['y']}", "pairs_with": p["pairs_with"],
                           "updated": utc_iso(updated), "hourly": hourly})

    warning = ""
    age_min = (now - oldest_update).total_seconds() / 60
    if age_min > MAX_AGE_MINUTES:
        warning = f"NWS forecast last updated {age_min / 60:.0f} h ago"
    return {"units": "kt", "points": out_points}, warning


def build(now: datetime) -> tuple[dict, str]:
    return parse(fetch(now), now)
