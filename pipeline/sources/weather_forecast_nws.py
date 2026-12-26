"""Source: NWS weather forecast for Warrenton/Hammond: hourly numbers + the plain-English forecast.

Two requests to api.weather.gov for the same NWS grid square (PQR 79,144, the land square at
Warrenton/Hammond, right next to the water we fish):
  1. /gridpoints/PQR/79,144: the raw hourly grid: temperature, feels-like, dew point, humidity,
     sky cover, chance of rain, rain amounts, weather type, visibility.
  2. /gridpoints/PQR/79,144/forecast: the 7-day text forecast ("Showers likely, mainly after 10am…").

Why a LAND square: the water squares the wind forecast uses (79,145 etc.) are "marine" cells
for which NWS won't produce the text forecast ("Forecasts for marine areas are not yet
supported"). Air temperature, rain and sky are the same a few hundred meters inland.

Wind is not repeated here: wind_forecast_nws covers it, on the water.
The NWS grid has no pressure forecast (that field is empty), so the barometer is observed-only
(weather_now_kast).

Output shape: docs/SOURCES.md → `weather_forecast_nws`.
"""

from datetime import datetime, timedelta, timezone

from pipeline.core.envelope import utc_iso
from pipeline.core.http import FetchError, get_json
from pipeline.core.units import c_to_f
# Same NWS "runs of values" expansion the wind forecast already uses (reused, not copied).
from pipeline.sources.wind_forecast_nws import _expand

SOURCE_ID = "weather_forecast_nws"
NAME = "Weather forecast – NWS (Warrenton/Hammond)"
SCHEMA_VERSION = 1
MAX_AGE_MINUTES = 12 * 60
ARCHIVE_INTRADAY = True        # keep a copy every 6 h like the wind forecast, for accuracy checks later

# Looked up 2026-12-26 with https://api.weather.gov/points/46.2006,-123.9446 → PQR 79,144 (Warrenton).
OFFICE, GX, GY = "PQR", 79, 144
HOURS_AHEAD = 72
MM_TO_IN = 1 / 25.4
M_TO_MI = 1 / 1609.344

WEATHER_WORDS = {"rain_showers": "rain showers", "thunderstorms": "thunderstorms", "fog": "fog", "drizzle": "drizzle",
                 "snow_showers": "snow showers", "freezing_rain": "freezing rain", "freezing_drizzle": "freezing drizzle",
                 "rain": "rain", "snow": "snow", "haze": "haze", "smoke": "smoke", "frost": "frost"}
COVERAGE_WORDS = {"slight_chance": "slight chance of", "chance": "chance of", "likely": "likely", "definite": "",
                  "isolated": "isolated", "scattered": "scattered", "numerous": "numerous", "areas": "areas of",
                  "patchy": "patchy", "widespread": "widespread", "occasional": "occasional", "periods": "periods of"}


def fetch(now: datetime) -> dict:
    base = f"https://api.weather.gov/gridpoints/{OFFICE}/{GX},{GY}"
    return {
        "grid": get_json(base, None, fixture=f"nws_grid_{OFFICE}_{GX}_{GY}.json"),
        "text": get_json(base + "/forecast", None, fixture=f"nws_forecast_{OFFICE}_{GX}_{GY}.json"),
    }


def _weather_text(items) -> str | None:
    """NWS weather entries → short words, e.g. 'likely light rain showers; patchy fog'."""
    parts = []
    for w in items or []:
        if not w or not w.get("weather"):
            continue
        words = [COVERAGE_WORDS.get(w.get("coverage") or "", w.get("coverage") or ""),
                 w.get("intensity") if w.get("intensity") not in (None, "none") else "",
                 WEATHER_WORDS.get(w["weather"], w["weather"].replace("_", " "))]
        parts.append(" ".join(x for x in words if x))
    return "; ".join(parts) or None


def parse(raw: dict, now: datetime) -> tuple[dict, str]:
    g = raw["grid"].get("properties")
    tx = raw["text"].get("properties")
    if not g or not tx or "temperature" not in g or "periods" not in tx:
        raise FetchError("NWS forecast: unexpected response (missing grid fields or text periods)")

    layers = {k: _expand(g.get(k, {})) for k in ("temperature", "apparentTemperature", "dewpoint", "relativeHumidity",
                                                 "skyCover", "probabilityOfPrecipitation", "visibility")}
    weather = _expand(g.get("weather", {}))

    # Rain amounts come as totals over 6-h blocks; keep them as blocks (spreading them per hour
    # would invent detail NWS doesn't give).
    qpf = []
    for item in g.get("quantitativePrecipitation", {}).get("values", []):
        start_s, dur_s = item["validTime"].split("/")
        start = datetime.fromisoformat(start_s).astimezone(timezone.utc)
        hours = int(dur_s.replace("PT", "").replace("H", "")) if dur_s.startswith("PT") and dur_s.endswith("H") else None
        if hours and start + timedelta(hours=hours) > now and start < now + timedelta(hours=HOURS_AHEAD):
            qpf.append({"t": utc_iso(start), "hours": hours,
                        "in": None if item["value"] is None else round(item["value"] * MM_TO_IN, 2)})

    # Start at the current hour, or at the forecast's first hour if that's later (it can't show
    # the past; this also lets the offline test run, whose clock is set before the fixture).
    first = max(now.replace(minute=0, second=0, microsecond=0), min(layers["temperature"]) if layers["temperature"] else now)
    hourly = []
    for h in range(HOURS_AHEAD):
        t = first + timedelta(hours=h)
        temp = layers["temperature"].get(t)
        if temp is None:
            continue                                                # past the end of the forecast
        vis = layers["visibility"].get(t)
        hourly.append({
            "t": utc_iso(t),
            "temp_f": c_to_f(temp),
            "feels_like_f": c_to_f(layers["apparentTemperature"].get(t)),
            "dewpoint_f": c_to_f(layers["dewpoint"].get(t)),
            "humidity_pct": layers["relativeHumidity"].get(t),
            "sky_pct": layers["skyCover"].get(t),                  # 0 clear … 100 overcast
            "rain_chance_pct": layers["probabilityOfPrecipitation"].get(t),
            "weather": _weather_text(weather.get(t)),
            "visibility_mi": None if vis is None else round(vis * M_TO_MI, 1),
        })
    if len(hourly) < 12:
        raise FetchError(f"NWS forecast: only {len(hourly)} hours of temperature data")

    periods = [{
        "name": p["name"], "start": utc_iso(datetime.fromisoformat(p["startTime"])),
        "end": utc_iso(datetime.fromisoformat(p["endTime"])), "is_day": p["isDaytime"],
        "temp_f": p["temperature"], "rain_chance_pct": (p.get("probabilityOfPrecipitation") or {}).get("value"),
        "short": p["shortForecast"], "detail": p["detailedForecast"],
    } for p in tx["periods"]]

    updated = datetime.fromisoformat(g["updateTime"])
    age_min = (now - updated).total_seconds() / 60
    warning = f"NWS forecast last updated {age_min / 60:.0f} h ago" if age_min > MAX_AGE_MINUTES else ""
    return {"office": OFFICE, "grid": [GX, GY], "place": "Warrenton / Hammond", "updated": utc_iso(updated),
            "hourly": hourly, "rain_blocks": qpf, "periods": periods}, warning


def build(now: datetime) -> tuple[dict, str]:
    return parse(fetch(now), now)
