"""Source: current weather at Astoria airport (KAST), from the NWS observations API.

KAST (Astoria Regional Airport, Warrenton) is the official weather station closest to the
water we fish: it sits on the south shore between Hammond and Astoria. It reports every
~20 min and on any significant change. We take the last ~26 h so we can show the newest
reading AND how the barometer has moved (anglers care about falling vs rising pressure).

Wind is NOT taken from here: wind_live already has KAST plus the on-the-water stations.

Output shape: docs/SOURCES.md → `weather_now_kast`.
"""

from datetime import datetime, timedelta

from pipeline.core.envelope import utc_iso
from pipeline.core.http import FetchError, get_json
from pipeline.core.units import c_to_f

SOURCE_ID = "weather_now_kast"
NAME = "Weather now – Astoria airport (NWS KAST)"
SCHEMA_VERSION = 1
MAX_AGE_MINUTES = 3 * 60       # it reports at least hourly; 3 h without a report = something's wrong

URL = "https://api.weather.gov/stations/KAST/observations"
HPA_TO_INHG = 0.0295300        # 1 hectopascal = 0.02953 inches of mercury
M_TO_MI = 1 / 1609.344
M_TO_FT = 3.28084
MM_TO_IN = 1 / 25.4

# Barometer trend words for the change over the last 3 hours (hPa). These follow the usual
# marine-forecast wording: under 1 hPa/3 h is "steady"; 3+ hPa/3 h is a fast change, which
# usually means weather on the way.
STEADY_HPA, FAST_HPA = 1.0, 3.0
CLOUD_WORDS = {"SKC": "clear", "CLR": "clear", "FEW": "few", "SCT": "scattered", "BKN": "broken", "OVC": "overcast",
               "VV": "sky hidden (fog)"}


def _val(props: dict, key: str):
    """NWS wraps numbers as {"unitCode": ..., "value": x}; return x (or None)."""
    v = props.get(key)
    return v.get("value") if isinstance(v, dict) else None


def fetch(now: datetime) -> dict:
    start = utc_iso(now - timedelta(hours=26))
    return get_json(URL, {"start": start}, fixture="nws_obs_KAST.json")


def parse(raw: dict, now: datetime) -> tuple[dict, str]:
    obs = []
    for feat in raw.get("features", []):
        p = feat.get("properties", {})
        if not p.get("timestamp"):
            continue
        t = datetime.fromisoformat(p["timestamp"])
        obs.append((t, p))
    if not obs:
        raise FetchError("KAST: no observations returned")
    obs.sort(key=lambda x: x[0])                                   # oldest → newest

    # Newest report that actually has a temperature (special reports can be partial).
    with_temp = [(t, p) for t, p in obs if _val(p, "temperature") is not None]
    if not with_temp:
        raise FetchError("KAST: no observation with a temperature in the last 26 h")
    t_last, p = with_temp[-1]

    temp_c = _val(p, "temperature")
    feels_c = _val(p, "windChill") if _val(p, "windChill") is not None else _val(p, "heatIndex")
    vis_m = _val(p, "visibility")
    precip_mm = _val(p, "precipitationLastHour")
    clouds = [{"cover": CLOUD_WORDS.get(c.get("amount"), c.get("amount")),
               "base_ft": None if (c.get("base") or {}).get("value") is None
               else int(round(c["base"]["value"] * M_TO_FT, -2))}            # nearest 100 ft
              for c in (p.get("cloudLayers") or [])]

    # Barometer: station pressure ("barometricPressure", Pa). KAST is ~3 m above sea level,
    # so this is within a fraction of a hPa of sea-level pressure.
    pres = [(t, _val(q, "barometricPressure") / 100.0) for t, q in obs if _val(q, "barometricPressure")]
    latest_p = pres[-1] if pres else None

    def change_over(hours):
        """Pressure change (hPa) from ~`hours` ago to the newest reading, or None."""
        if not latest_p:
            return None
        target = latest_p[0] - timedelta(hours=hours)
        cands = [x for x in pres if abs((x[0] - target).total_seconds()) <= 45 * 60]
        if not cands:
            return None
        then = min(cands, key=lambda x: abs((x[0] - target).total_seconds()))
        return round(latest_p[1] - then[1], 1)

    d3 = change_over(3)
    if d3 is None:
        trend = None
    elif abs(d3) < STEADY_HPA:
        trend = "steady"
    else:
        trend = ("rising" if d3 > 0 else "falling") + (" fast" if abs(d3) >= FAST_HPA else "")

    latest = {
        "t": utc_iso(t_last),
        "text": p.get("textDescription") or None,                 # e.g. "Light Rain and Fog/Mist"
        "temp_f": c_to_f(temp_c),
        "feels_like_f": c_to_f(feels_c) if feels_c is not None else c_to_f(temp_c),
        "dewpoint_f": c_to_f(_val(p, "dewpoint")),
        "humidity_pct": None if _val(p, "relativeHumidity") is None else round(_val(p, "relativeHumidity")),
        "pressure_hpa": None if not latest_p else round(latest_p[1], 1),
        "pressure_inhg": None if not latest_p else round(latest_p[1] * HPA_TO_INHG, 2),
        "pressure_t": None if not latest_p else utc_iso(latest_p[0]),
        "pressure_change_3h_hpa": d3,
        "pressure_change_24h_hpa": change_over(24),
        "pressure_trend": trend,                                   # steady / rising / falling (+ " fast")
        "visibility_mi": None if vis_m is None else round(vis_m * M_TO_MI, 1),
        "clouds": clouds,
        "precip_last_hour_in": None if precip_mm is None else round(precip_mm * MM_TO_IN, 2),
    }
    data = {
        "station": "KAST", "name": "Astoria airport (Warrenton)", "lat": 46.157, "lon": -123.883,
        "latest": latest,
        # Last ~26 h for small charts: pressure (hPa) and temperature (°F).
        "pressure_series": [{"t": utc_iso(t), "hpa": round(v, 1)} for t, v in pres],
        "temp_series": [{"t": utc_iso(t), "f": c_to_f(_val(q, "temperature"))} for t, q in with_temp],
    }
    age_min = (now - t_last).total_seconds() / 60
    warning = f"newest KAST report is {age_min / 60:.1f} h old" if age_min > MAX_AGE_MINUTES else ""
    return data, warning


def build(now: datetime) -> tuple[dict, str]:
    return parse(fetch(now), now)
