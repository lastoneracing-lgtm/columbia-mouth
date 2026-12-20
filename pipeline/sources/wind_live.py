"""Source: live wind at stations around the mouth, via the Synoptic Weather API.

Synoptic (api.synopticdata.com) collects weather stations from many networks
(NOAA, ODOT, airports...) into one API. One request gets every station we want.
Needs the free token in the SYNOPTIC_TOKEN secret.

Stations were chosen with tools/probe_synoptic.py on 2026-12-19. Chris fishes
between Cape Disappointment and the Megler Bridge.
Output shape: docs/SOURCES.md → `wind_live`.

Fallback if Synoptic ever stops being free: the two HADS stations (82SW1, 3CLO3)
are also published by NOAA HADS, and ODT76 by ODOT TripCheck.
"""

import os
from datetime import datetime, timezone

from pipeline.core.envelope import utc_iso
from pipeline.core.http import FetchError, get_json, is_offline

SOURCE_ID = "wind_live"
NAME = "Wind – live stations (Synoptic)"
SCHEMA_VERSION = 1
MAX_AGE_MINUTES = 120        # see per-station limits below; this is the general one

API_URL = "https://api.synopticdata.com/v2/stations/timeseries"

# Stations, in display order. "primary" ones get big readouts in the app.
# max_age: HADS stations measure every 15 min but upload in hourly batches over
# satellite, so up to ~75 min of delay is normal for them.
STATIONS = [
    {"id": "82SW1", "name": "Cape Disappointment", "short": "Cape D", "primary": True, "max_age": 120,
     "note": "NOAA HADS station on the headland (~120 ft up). Exposed to ocean wind. Hourly uploads."},
    {"id": "3CLO3", "name": "Clatsop Spit", "short": "Clatsop Spit", "primary": True, "max_age": 120,
     "note": "NOAA HADS station on the south side of the entrance. Hourly uploads."},
    {"id": "ODT76", "name": "Astoria-Megler Bridge", "short": "Megler Br.", "primary": True, "max_age": 45,
     "note": "ODOT sensor on the bridge, well above the water. Likely reads stronger than at the surface."},
    {"id": "ASTO3", "name": "Astoria (NOAA tide station)", "short": "Astoria", "primary": False, "max_age": 45,
     "note": "NOAA sensor at the Tongue Point tide gauge."},
    {"id": "OD206", "name": "Tongue Point (US30)", "short": "Tongue Pt", "primary": False, "max_age": 45,
     "note": "ODOT roadside sensor."},
    {"id": "KAST", "name": "Astoria Airport", "short": "KAST", "primary": False, "max_age": 45,
     "note": "Airport ASOS. Sheltered location, often reads lighter than the river."},
]

HISTORY_MINUTES = 6 * 60     # how much recent history to include for each station's mini chart
PLAUSIBLE_KT = (0, 120)      # anything outside is a sensor glitch

COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
           "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"]


def cardinal(deg: float | None) -> str | None:
    """Degrees (direction the wind comes FROM) → 16-point compass label, e.g. 315 → 'NW'."""
    if deg is None:
        return None
    return COMPASS[int((deg % 360) / 22.5 + 0.5) % 16]


def fetch(now: datetime) -> dict:
    token = os.environ.get("SYNOPTIC_TOKEN", "")
    if not token and not is_offline():
        raise FetchError("SYNOPTIC_TOKEN secret is not set (GitHub → Settings → Secrets → Actions)")
    params = {
        "stid": ",".join(s["id"] for s in STATIONS),
        "recent": HISTORY_MINUTES,                         # minutes of history to return
        "vars": "wind_speed,wind_gust,wind_direction",
        "units": "english,speed|kts",                      # knots, the boating standard
        "obtimezone": "utc",
        "token": token,
    }
    return get_json(API_URL, params, fixture="synoptic_wind_timeseries.json")


def _clean(v, lo=None, hi=None):
    """Return v as a float rounded to 0.1, or None if missing/out of range."""
    if v is None:
        return None
    try:
        v = float(v)
    except (TypeError, ValueError):
        return None
    if lo is not None and not (lo <= v <= hi):
        return None
    return round(v, 1)


def parse(raw: dict, now: datetime) -> tuple[dict, str]:
    summary = raw.get("SUMMARY", {})
    if summary.get("RESPONSE_CODE") != 1:
        # Synoptic reports problems (bad token, usage limit, ...) here, not via HTTP codes.
        raise FetchError(f"Synoptic: {summary.get('RESPONSE_MESSAGE', 'unknown error')}")

    by_id = {s.get("STID"): s for s in raw.get("STATION") or []}
    lo, hi = PLAUSIBLE_KT
    out_stations, problems = [], []
    for cfg in STATIONS:
        st = by_id.get(cfg["id"])
        entry = {k: cfg[k] for k in ("id", "name", "short", "primary", "note")}
        entry["latest"], entry["age_min"], entry["series"] = None, None, []
        if st:
            entry["lat"], entry["lon"] = float(st["LATITUDE"]), float(st["LONGITUDE"])
            obs = st.get("OBSERVATIONS") or {}
            times = obs.get("date_time", [])
            spd = obs.get("wind_speed_set_1", [None] * len(times))      # each var is a list parallel to times
            gst = obs.get("wind_gust_set_1", [None] * len(times))       # some stations have no gust sensor
            drn = obs.get("wind_direction_set_1", [None] * len(times))
            series = []
            for i, t in enumerate(times):
                s = _clean(spd[i], lo, hi)
                if s is None:                                           # skip readings with no valid speed
                    continue
                d = _clean(drn[i], 0, 360)
                g = _clean(gst[i], lo, hi)
                # A gust can't be lower than the steady wind. The HADS stations send
                # gust=0 when they have no gust value, so treat that as missing.
                if g is not None and g < s:
                    g = None
                series.append({"t": utc_iso(datetime.fromisoformat(t.replace("Z", "+00:00"))),
                               "s": s, "g": g, "d": d})
            entry["series"] = series
            if series:
                last = series[-1]
                entry["latest"] = {"t": last["t"], "speed_kt": last["s"], "gust_kt": last["g"],
                                   "dir_deg": last["d"], "dir_from": cardinal(last["d"])}
                age = (now - datetime.fromisoformat(last["t"].replace("Z", "+00:00"))).total_seconds() / 60
                entry["age_min"] = max(0, round(age))   # clamp: station clocks can run slightly ahead
        entry["stale"] = entry["latest"] is None or entry["age_min"] > cfg["max_age"]
        if entry["stale"] and cfg["primary"]:
            problems.append(f"{cfg['short']} " + ("no data" if entry["latest"] is None
                                                  else f"{entry['age_min']} min old"))
        out_stations.append(entry)

    if not any(s["latest"] for s in out_stations):
        raise FetchError("Synoptic returned no wind readings for any station")
    warning = ("stale: " + ", ".join(problems)) if problems else ""
    return {"units": "kt", "stations": out_stations}, warning


def build(now: datetime) -> tuple[dict, str]:
    return parse(fetch(now), now)
