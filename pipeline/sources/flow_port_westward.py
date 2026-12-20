"""Source: USGS gauge 14246900, Columbia River at Port Westward near Quincy, OR (river mile 53.8).

The lowest USGS flow gauge on the Columbia. It's still tidal: flow here swings
by 100,000+ cfs within an hour and can briefly run upstream at low river flow.
So we publish three numbers:
  * flow now: the latest 5-minute reading (includes the tide's push and pull)
  * net river flow: our own average of the last 24.84 h (two full tide cycles),
    which cancels the tide out. Available within hours.
  * USGS tidally filtered flow: USGS's official tide-removed number. It's
    more precise but lags 1–2 days, because the filter needs data on both sides.
Plus turbidity (water clarity), which matters for fishing.

API: USGS Water Data OGC API (api.waterdata.usgs.gov). We deliberately do NOT
use the old waterservices.usgs.gov, which USGS shuts down on Feb 22, 2027.
Output shape: docs/SOURCES.md → `flow_port_westward`.
"""

import os
from datetime import datetime, timedelta, timezone

from pipeline.core.envelope import utc_iso
from pipeline.core.http import FetchError, get_json

SOURCE_ID = "flow_port_westward"
NAME = "River flow – Port Westward (USGS)"
SCHEMA_VERSION = 1
# USGS satellite telemetry usually posts readings 1–3 hours late, so allow more slack.
MAX_AGE_MINUTES = 5 * 60

STATION = {"id": "14246900", "name": "Columbia River at Port Westward", "river_mile": 53.8,
           "lat": 46.1812, "lon": -123.1835}

API_URL = "https://api.waterdata.usgs.gov/ogcapi/v1/collections/continuous/items"

# USGS parameter codes (the standard USGS IDs for each measurement type)
P_FLOW = "00060"            # discharge, cubic feet per second (instantaneous, tidal)
P_FLOW_FILTERED = "72137"   # discharge, tidally filtered, cfs (USGS official net flow)
P_TURBIDITY = "63680"       # turbidity, FNU (formazin nephelometric units, i.e. water cloudiness)

PAGE_LIMIT = 1000           # max features per API page
TIDAL_DAY_HOURS = 24.84     # two semidiurnal tide cycles; averaging over this cancels the tide
PLAUSIBLE_CFS = (-500_000, 1_500_000)   # negative = upstream; record high flood ~1M cfs


def _fetch_param(param: str, start: datetime, fixture: str) -> list[tuple[datetime, float]]:
    """Get all readings of one parameter since `start`, following pagination.
    Returns sorted (time, value) pairs; skips missing or non-numeric values."""
    params = {
        "monitoring_location_id": f"USGS-{STATION['id']}",
        "parameter_code": param,
        "datetime": f"{utc_iso(start)}/..",   # open-ended interval: from start to now
        "limit": PAGE_LIMIT,
        "f": "json",
    }
    key = os.environ.get("USGS_API_KEY")      # optional free key (api.data.gov) for higher rate limits
    if key:
        params["api_key"] = key

    out: list[tuple[datetime, float]] = []
    url, page = API_URL, 0
    while url and page < 5:                   # hard stop: never loop forever on a bad "next" link
        payload = get_json(url, params, fixture=fixture if page == 0 else f"{fixture}.page{page}")
        if payload.get("type") != "FeatureCollection":
            # Errors come back as {"code": ..., "description": ...}
            raise FetchError(f"USGS {param}: {payload.get('description') or 'unexpected response'}")
        for feat in payload.get("features", []):
            prop = feat.get("properties", {})
            try:
                v = float(prop["value"])                       # values arrive as strings
            except (KeyError, TypeError, ValueError):
                continue                                       # null / missing reading
            t = datetime.fromisoformat(prop["time"]).astimezone(timezone.utc)
            out.append((t, v))
        # Follow the "next" link only if this page was full; it already contains all parameters.
        nxt = next((l["href"] for l in payload.get("links", []) if l.get("rel") == "next"), None)
        full = payload.get("numberReturned", 0) >= PAGE_LIMIT
        url, params, page = (nxt, None, page + 1) if (nxt and full) else (None, None, page + 1)
    out.sort(key=lambda p: p[0])
    return out


def fetch(now: datetime) -> dict:
    return {
        "flow": _fetch_param(P_FLOW, now - timedelta(hours=30), "usgs_14246900_00060.json"),
        "filtered": _fetch_param(P_FLOW_FILTERED, now - timedelta(days=5), "usgs_14246900_72137.json"),
        "turbidity": _fetch_param(P_TURBIDITY, now - timedelta(hours=24), "usgs_14246900_63680.json"),
    }


def _net_flow(flow: list[tuple[datetime, float]]) -> dict | None:
    """Average of instantaneous flow over the most recent 24.84 h (tide cancels out).
    Returns None unless we have at least 90% coverage of that window."""
    if not flow:
        return None
    end = flow[-1][0]
    window = [v for t, v in flow if t > end - timedelta(hours=TIDAL_DAY_HOURS)]
    expected = TIDAL_DAY_HOURS * 12                  # readings every 5 min → 12 per hour
    if len(window) < 0.9 * expected:
        return None                                   # too many gaps to trust the average
    # Label it at the window's middle: that's the moment the average represents.
    center = end - timedelta(hours=TIDAL_DAY_HOURS / 2)
    return {"t": utc_iso(center), "cfs": int(round(sum(window) / len(window), -2))}


def parse(raw: dict, now: datetime) -> tuple[dict, str]:
    flow = raw["flow"]
    if not flow:
        raise FetchError("USGS returned no flow readings for the last 30 h")
    latest_t, latest_v = flow[-1]
    lo, hi = PLAUSIBLE_CFS
    if not (lo <= latest_v <= hi):
        raise FetchError(f"implausible flow {latest_v} cfs at {utc_iso(latest_t)}")

    warning = ""
    age_min = (now - latest_t).total_seconds() / 60
    if age_min > MAX_AGE_MINUTES:
        warning = f"newest USGS flow reading is {age_min / 60:.1f} h old"

    filtered = raw["filtered"][-1] if raw["filtered"] else None    # optional: lags 1–2 days
    turb = raw["turbidity"][-1] if raw["turbidity"] else None      # optional: sensor can be down

    # Chart series: keep every 3rd reading (15-min spacing). Plenty for a phone chart, 1/3 the size.
    chart = [{"t": utc_iso(t), "v": int(round(v, -2))} for t, v in flow[::3]]

    data = {
        "station": STATION,
        "units": "cfs",
        "latest": {
            "t": utc_iso(latest_t),
            "cfs": int(round(latest_v, -2)),
            "direction": "downstream" if latest_v >= 0 else "upstream",
        },
        "net_flow": _net_flow(flow),
        "tidally_filtered": {"t": utc_iso(filtered[0]), "cfs": int(round(filtered[1], -2))} if filtered else None,
        "turbidity": {"t": utc_iso(turb[0]), "fnu": round(turb[1], 1)} if turb else None,
        "flow_series": chart,
    }
    return data, warning


def build(now: datetime) -> tuple[dict, str]:
    return parse(fetch(now), now)
