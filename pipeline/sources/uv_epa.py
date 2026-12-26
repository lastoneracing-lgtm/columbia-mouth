"""Source: UV index forecast for Astoria (ZIP 97103), from EPA's Envirofacts service.

This is the official U.S. UV Index forecast, made by NOAA's Climate Prediction Center and
published by the EPA. Two small requests:
  - hourly: today's forecast UV for each hour (EPA times are LOCAL Pacific clock times,
    e.g. "Dec/26/2026 01 PM")
  - daily: the day's peak UV index plus an alert flag (unusually high UV for the time of year)

UV is low most of the year at the mouth (cloud and latitude), but summer days on the water
with reflection off it can burn fast, so it's worth one line.

Output shape: docs/SOURCES.md → `uv_epa`.
"""

from datetime import datetime
from zoneinfo import ZoneInfo

from pipeline.core.envelope import utc_iso
from pipeline.core.http import FetchError, get_json

SOURCE_ID = "uv_epa"
NAME = "UV index forecast – EPA / NOAA (Astoria)"
SCHEMA_VERSION = 1
MAX_AGE_MINUTES = 26 * 60     # the forecast is issued once a day for that day

ZIP = "97103"                 # Astoria
BASE = "https://data.epa.gov/efservice"
PACIFIC = ZoneInfo("America/Los_Angeles")


def category(uv: float | None) -> str | None:
    """WHO / EPA UV categories."""
    if uv is None:
        return None
    return "Low" if uv < 3 else "Moderate" if uv < 6 else "High" if uv < 8 else "Very high" if uv < 11 else "Extreme"


def fetch(now: datetime) -> dict:
    return {
        "hourly": get_json(f"{BASE}/getEnvirofactsUVHOURLY/ZIP/{ZIP}/JSON", None, fixture=f"epa_uv_hourly_{ZIP}.json"),
        "daily": get_json(f"{BASE}/getEnvirofactsUVDAILY/ZIP/{ZIP}/JSON", None, fixture=f"epa_uv_daily_{ZIP}.json"),
    }


def parse(raw: dict, now: datetime) -> tuple[dict, str]:
    hourly_raw, daily_raw = raw.get("hourly"), raw.get("daily")
    if not isinstance(hourly_raw, list) or not hourly_raw:
        raise FetchError("EPA UV: no hourly forecast returned")
    hourly = []
    for row in hourly_raw:
        # "Dec/26/2026 01 PM" in Pacific clock time → UTC.
        local = datetime.strptime(row["DATE_TIME"], "%b/%d/%Y %I %p").replace(tzinfo=PACIFIC)
        hourly.append({"t": utc_iso(local), "uv": row["UV_VALUE"]})
    hourly.sort(key=lambda x: x["t"])
    day = daily_raw[0] if isinstance(daily_raw, list) and daily_raw else {}
    peak = max(h["uv"] for h in hourly)
    peak_t = next(h["t"] for h in hourly if h["uv"] == peak)
    daily_uv = int(day["UV_INDEX"]) if day.get("UV_INDEX") not in (None, "") else peak
    date = datetime.strptime(day["DATE"], "%b/%d/%Y").date().isoformat() if day.get("DATE") else \
        datetime.fromisoformat(hourly[0]["t"].replace("Z", "+00:00")).astimezone(PACIFIC).date().isoformat()
    data = {
        "zip": ZIP, "city": "Astoria", "date": date,                 # Pacific date the forecast is for
        "uv_index": daily_uv, "category": category(daily_uv),
        "alert": str(day.get("UV_ALERT", "0")) != "0",               # EPA: unusually high for the season
        "peak_uv": peak, "peak_t": peak_t,
        "hourly": hourly,
    }
    today = now.astimezone(PACIFIC).date().isoformat()
    warning = "" if date >= today else f"UV forecast is for {date}, not today"
    return data, warning


def build(now: datetime) -> tuple[dict, str]:
    return parse(fetch(now), now)
