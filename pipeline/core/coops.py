"""Shared helpers for NOAA CO-OPS tide stations (api.tidesandcurrents.noaa.gov).

Several sources (Astoria, Cape Disappointment, Hammond) use the same NOAA API,
so the fetch/parse logic lives here once. Each station module in
pipeline/sources/ supplies only its station details and limits.

Moved here from tides_astoria.py in Stage 1 (see docs/DECISIONS.md). The
Astoria output didn't change.

Two output shapes:
  * parse_observed(): stations with a live gauge (observed + predicted)
  * parse_predicted_only(): stations with tide predictions but no live gauge
Both are documented in docs/SOURCES.md.
"""

from datetime import datetime, timedelta, timezone

from pipeline.core.envelope import utc_iso
from pipeline.core.http import FetchError, get_json

API_URL = "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter"

# Parameters shared by every request. MLLW is the chart datum at the mouth, so
# levels line up with chart depths in Stage 5. GMT avoids daylight-saving
# confusion; the web app converts to Pacific time.
COMMON_PARAMS = {
    "datum": "MLLW",
    "units": "english",               # feet
    "time_zone": "gmt",
    "format": "json",
    "application": "columbia-mouth",  # NOAA asks API users to identify their app
}

# Slower than this (ft/hr) counts as "steady", i.e. near a high/low turn.
TREND_THRESHOLD_FT_PER_HR = 0.1


# ---------------------------------------------------------------------------
# small helpers
# ---------------------------------------------------------------------------

def coops_time(s: str) -> datetime:
    """Convert CO-OPS time text like '2026-12-19 23:30' (GMT) to an aware UTC datetime."""
    return datetime.strptime(s, "%Y-%m-%d %H:%M").replace(tzinfo=timezone.utc)


def check_api_error(payload: dict, what: str) -> None:
    """CO-OPS reports errors as HTTP 200 with {"error": {"message": ...}}.
    Turn that into a FetchError so run.py handles it like any other failure."""
    if "error" in payload:
        msg = payload["error"].get("message", "unknown error")
        raise FetchError(f"NOAA CO-OPS {what}: {msg}")


def points(rows: list[dict]) -> list[tuple[datetime, float]]:
    """Turn CO-OPS rows [{"t": "...", "v": "5.123", ...}] into sorted (time, value) pairs.
    Rows with a blank value (missing reading) are skipped."""
    out = []
    for row in rows:
        v = row.get("v", "")
        if v in ("", None):          # NOAA leaves "v" empty for missing readings
            continue
        out.append((coops_time(row["t"]), round(float(v), 2)))
    out.sort(key=lambda p: p[0])     # guarantee time order
    return out


def upcoming_events(hilo_payload: dict, now: datetime, limit: int = 6) -> list[dict]:
    """Future high/low tides from a hilo predictions response (about 1.5 days for limit=6)."""
    events = []
    for row in hilo_payload.get("predictions", []):
        t = coops_time(row["t"])
        if t > now:                                       # only events still ahead
            events.append({"t": utc_iso(t), "type": row.get("type", "?"),
                           "level": round(float(row["v"]), 2)})
    return events[:limit]


def series(pts: list[tuple[datetime, float]]) -> list[dict]:
    """(time, value) pairs → [{"t": "...Z", "v": 1.23}], the chart format the app reads."""
    return [{"t": utc_iso(t), "v": v} for t, v in pts]


# ---------------------------------------------------------------------------
# fetching
# ---------------------------------------------------------------------------

def fetch(station_id: str, now: datetime, *, observed: bool = True) -> dict:
    """Make the CO-OPS calls for one station and return the raw responses.

    observed=False skips the water_level request (prediction-only stations).
    Fixture names follow coops_<station>_<product>.json in tests/fixtures/.
    """
    base = {**COMMON_PARAMS, "station": station_id}
    begin = (now - timedelta(hours=24)).strftime("%Y%m%d %H:%M")   # predictions start 24 h ago
    raw = {
        "predicted": get_json(API_URL, {**base, "product": "predictions", "interval": "6",
                                        "begin_date": begin, "range": 72},   # -24 h .. +48 h
                              fixture=f"coops_{station_id}_predictions.json"),
        "hilo": get_json(API_URL, {**base, "product": "predictions", "interval": "hilo",
                                   "begin_date": now.strftime("%Y%m%d %H:%M"), "range": 96},
                         fixture=f"coops_{station_id}_hilo.json"),
    }
    if observed:
        raw["observed"] = get_json(API_URL, {**base, "product": "water_level", "range": 24},
                                   fixture=f"coops_{station_id}_water_level.json")
    return raw


# ---------------------------------------------------------------------------
# parsing
# ---------------------------------------------------------------------------

def parse_observed(raw: dict, now: datetime, *, station: dict, plausible: tuple[float, float],
                   max_age_minutes: int) -> tuple[dict, str]:
    """Parse a live-gauge station. Returns (data, warning); raises FetchError if unusable.

    station:   {"id", "name", "lat", "lon"} copied into the output
    plausible: (min_ft, max_ft) sanity band for this station
    """
    check_api_error(raw["observed"], "water_level")
    check_api_error(raw["predicted"], "predictions")
    check_api_error(raw["hilo"], "high/low predictions")

    observed = points(raw["observed"].get("data", []))        # observations live under "data"
    predicted = points(raw["predicted"].get("predictions", []))
    if not observed:
        raise FetchError("NOAA returned no water level observations")
    if not predicted:
        raise FetchError("NOAA returned no tide predictions")

    # --- Validate the newest reading -------------------------------------
    latest_t, latest_v = observed[-1]
    lo, hi = plausible
    if not (lo <= latest_v <= hi):
        raise FetchError(f"implausible water level {latest_v} ft at {utc_iso(latest_t)}")

    warning = ""
    age_min = (now - latest_t).total_seconds() / 60
    if age_min > max_age_minutes:
        # Still publish it (best we have) but flag it on the status page.
        warning = f"newest NOAA reading is {age_min:.0f} min old"

    # --- Trend: compare to the reading closest to 30 minutes earlier ------
    trend, rate = "steady", 0.0
    earlier = [p for p in observed if 20 <= (latest_t - p[0]).total_seconds() / 60 <= 40]
    if earlier:
        t0, v0 = min(earlier, key=lambda p: abs((latest_t - p[0]).total_seconds() - 1800))
        hours = (latest_t - t0).total_seconds() / 3600
        rate = round((latest_v - v0) / hours, 2)              # feet per hour
        if rate > TREND_THRESHOLD_FT_PER_HR:
            trend = "rising"
        elif rate < -TREND_THRESHOLD_FT_PER_HR:
            trend = "falling"

    # --- Predicted level at the time of the newest reading ----------------
    # Both series are on a 6-minute grid, so the nearest prediction is within 3 min.
    pred_t, pred_v = min(predicted, key=lambda p: abs((p[0] - latest_t).total_seconds()))
    pred_at_latest = pred_v if abs((pred_t - latest_t).total_seconds()) <= 360 else None
    residual = round(latest_v - pred_at_latest, 2) if pred_at_latest is not None else None

    data = {
        "station": station,
        "datum": "MLLW",
        "units": "ft",
        "latest": {
            "t": utc_iso(latest_t),
            "level": latest_v,
            "predicted": pred_at_latest,
            "residual": residual,                 # + = water higher than the tide table
            "trend": trend,
            "trend_ft_per_hr": rate,
        },
        "next_events": upcoming_events(raw["hilo"], now),
        "observed": series(observed),
        "predicted": series(predicted),
    }
    return data, warning


def parse_predicted_only(raw: dict, now: datetime, *, station: dict) -> tuple[dict, str]:
    """Parse a prediction-only station (no live gauge). Returns (data, warning)."""
    check_api_error(raw["predicted"], "predictions")
    check_api_error(raw["hilo"], "high/low predictions")
    predicted = points(raw["predicted"].get("predictions", []))
    if not predicted:
        raise FetchError("NOAA returned no tide predictions")

    # Predicted level right now: nearest 6-minute prediction to the current time.
    t_now, v_now = min(predicted, key=lambda p: abs((p[0] - now).total_seconds()))
    # Predicted trend from the slope over the surrounding 30 minutes.
    before = [p for p in predicted if now - timedelta(minutes=15) <= p[0] <= now]
    after = [p for p in predicted if now <= p[0] <= now + timedelta(minutes=15)]
    rate = 0.0
    if before and after:
        (ta, va), (tb, vb) = before[0], after[-1]
        hours = (tb - ta).total_seconds() / 3600
        rate = round((vb - va) / hours, 2) if hours > 0 else 0.0
    trend = ("rising" if rate > TREND_THRESHOLD_FT_PER_HR
             else "falling" if rate < -TREND_THRESHOLD_FT_PER_HR else "steady")

    data = {
        "station": station,
        "datum": "MLLW",
        "units": "ft",
        "now": {"t": utc_iso(t_now), "level": v_now, "trend": trend, "trend_ft_per_hr": rate},
        "next_events": upcoming_events(raw["hilo"], now),
        "predicted": series(predicted),
    }
    return data, ""
