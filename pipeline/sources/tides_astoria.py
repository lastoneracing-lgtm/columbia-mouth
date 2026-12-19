"""Source: NOAA CO-OPS tide station 9439040, Astoria (Tongue Point), OR.

Provides observed water level, the predicted (tide-table) level, and upcoming
high/low tide times. Output shape is documented in docs/SOURCES.md under
`tides_astoria`. Don't change it without bumping SCHEMA_VERSION.

Why this station: it's the long-running NOAA reference station for the lower
Columbia, it sits at the upstream end of our Buoy 10 to Tongue Point area, and
later stages (depth, currents) need its water level.
"""

from datetime import datetime, timedelta, timezone

from pipeline.core.envelope import utc_iso
from pipeline.core.http import FetchError, get_json

# ---- Identity: every source module defines these four constants ----------
SOURCE_ID = "tides_astoria"                     # output file is web/data/tides_astoria.json
NAME = "Tides – Astoria (Tongue Point)"         # shown on the status page
SCHEMA_VERSION = 1                              # bump if the "data" shape changes
MAX_AGE_MINUTES = 60                            # newest reading older than this → warning

# ---- Station details ------------------------------------------------------
STATION_ID = "9439040"
STATION = {"id": STATION_ID, "name": "Astoria (Tongue Point)", "lat": 46.2073, "lon": -123.7683}

API_URL = "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter"

# Parameters shared by all three requests. MLLW is the chart datum at the
# mouth, so these levels line up with chart depths in Stage 5. GMT avoids
# daylight-saving confusion; the app converts to Pacific time.
COMMON_PARAMS = {
    "station": STATION_ID,
    "datum": "MLLW",
    "units": "english",          # feet
    "time_zone": "gmt",
    "format": "json",
    "application": "columbia-mouth",  # NOAA asks API users to identify their app
}

# Sanity limits for Astoria in feet MLLW. Real extremes are roughly -3 to +13.
# Anything outside this band is a sensor or API problem, not a real tide.
PLAUSIBLE_MIN_FT = -5.0
PLAUSIBLE_MAX_FT = 16.0

# Trend thresholds: slower than this (ft/hr) counts as "steady" (near slack/turn).
TREND_THRESHOLD_FT_PER_HR = 0.1


def _coops_time(s: str) -> datetime:
    """Convert CO-OPS time text like '2026-12-19 23:30' (GMT) to an aware UTC datetime."""
    return datetime.strptime(s, "%Y-%m-%d %H:%M").replace(tzinfo=timezone.utc)


def _check_api_error(payload: dict, what: str) -> None:
    """CO-OPS reports errors as HTTP 200 with {"error": {"message": ...}}.
    Turn that into a FetchError so run.py handles it like any other failure."""
    if "error" in payload:
        msg = payload["error"].get("message", "unknown error")
        raise FetchError(f"NOAA CO-OPS {what}: {msg}")


def _points(rows: list[dict]) -> list[tuple[datetime, float]]:
    """Turn CO-OPS rows [{"t": "...", "v": "5.123", ...}] into (time, value) pairs.
    Rows with a blank value (missing reading) are skipped."""
    out = []
    for row in rows:
        v = row.get("v", "")
        if v in ("", None):          # NOAA leaves "v" empty for missing readings
            continue
        out.append((_coops_time(row["t"]), round(float(v), 2)))
    out.sort(key=lambda p: p[0])     # make sure time order is guaranteed
    return out


def fetch(now: datetime) -> dict:
    """Make the three API calls and return the raw responses.
    Kept separate from parse() so tests can feed parse() saved samples."""
    start = now - timedelta(hours=24)                       # predictions start 24 h ago...
    begin = start.strftime("%Y%m%d %H:%M")                  # ...in CO-OPS's date format
    observed = get_json(API_URL, {**COMMON_PARAMS, "product": "water_level", "range": 24},
                        fixture="coops_9439040_water_level.json")
    predicted = get_json(API_URL, {**COMMON_PARAMS, "product": "predictions", "interval": "6",
                                   "begin_date": begin, "range": 72},      # -24 h .. +48 h
                         fixture="coops_9439040_predictions.json")
    hilo = get_json(API_URL, {**COMMON_PARAMS, "product": "predictions", "interval": "hilo",
                              "begin_date": now.strftime("%Y%m%d %H:%M"), "range": 96},
                    fixture="coops_9439040_hilo.json")
    return {"observed": observed, "predicted": predicted, "hilo": hilo}


def parse(raw: dict, now: datetime) -> tuple[dict, str]:
    """Turn raw API responses into our documented data shape.

    Returns (data, warning). warning is "" when everything looks normal.
    Raises FetchError when the data is unusable.
    """
    _check_api_error(raw["observed"], "water_level")
    _check_api_error(raw["predicted"], "predictions")
    _check_api_error(raw["hilo"], "high/low predictions")

    observed = _points(raw["observed"].get("data", []))       # observations live under "data"
    predicted = _points(raw["predicted"].get("predictions", []))  # predictions live under "predictions"
    if not observed:
        raise FetchError("NOAA returned no water level observations")
    if not predicted:
        raise FetchError("NOAA returned no tide predictions")

    # --- Validate the newest reading -------------------------------------
    latest_t, latest_v = observed[-1]
    if not (PLAUSIBLE_MIN_FT <= latest_v <= PLAUSIBLE_MAX_FT):
        raise FetchError(f"implausible water level {latest_v} ft at {utc_iso(latest_t)}")

    warning = ""
    age_min = (now - latest_t).total_seconds() / 60
    if age_min > MAX_AGE_MINUTES:
        # Still publish it (it's the best we have) but flag it on the status page.
        warning = f"newest NOAA reading is {age_min:.0f} min old"

    # --- Trend: compare to the reading closest to 30 minutes earlier ------
    trend, rate = "steady", 0.0
    earlier = [p for p in observed if 20 <= (latest_t - p[0]).total_seconds() / 60 <= 40]
    if earlier:
        # pick the one nearest to exactly 30 min back
        t0, v0 = min(earlier, key=lambda p: abs((latest_t - p[0]).total_seconds() - 1800))
        hours = (latest_t - t0).total_seconds() / 3600
        rate = round((latest_v - v0) / hours, 2)               # feet per hour
        if rate > TREND_THRESHOLD_FT_PER_HR:
            trend = "rising"
        elif rate < -TREND_THRESHOLD_FT_PER_HR:
            trend = "falling"

    # --- Predicted level at the time of the newest reading ----------------
    # Both series are on a 6-minute grid, so the nearest prediction is within 3 min.
    pred_t, pred_v = min(predicted, key=lambda p: abs((p[0] - latest_t).total_seconds()))
    pred_at_latest = pred_v if abs((pred_t - latest_t).total_seconds()) <= 360 else None
    residual = round(latest_v - pred_at_latest, 2) if pred_at_latest is not None else None

    # --- Upcoming highs and lows ------------------------------------------
    next_events = []
    for row in raw["hilo"].get("predictions", []):
        t = _coops_time(row["t"])
        if t > now:                                    # only future events
            next_events.append({"t": utc_iso(t), "type": row.get("type", "?"),
                                "level": round(float(row["v"]), 2)})
    next_events = next_events[:6]                      # about 1.5 days of tides

    data = {
        "station": STATION,
        "datum": "MLLW",
        "units": "ft",
        "latest": {
            "t": utc_iso(latest_t),
            "level": latest_v,
            "predicted": pred_at_latest,
            "residual": residual,                      # + = higher than the tide table
            "trend": trend,
            "trend_ft_per_hr": rate,
        },
        "next_events": next_events,
        "observed": [{"t": utc_iso(t), "v": v} for t, v in observed],
        "predicted": [{"t": utc_iso(t), "v": v} for t, v in predicted],
    }
    return data, warning


def build(now: datetime) -> tuple[dict, str]:
    """Entry point called by run.py: fetch, then parse. Returns (data, warning)."""
    return parse(fetch(now), now)
