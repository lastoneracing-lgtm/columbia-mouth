"""TEMPORARY: builds USGS Water Data API sample responses for gauge 14246900.

The structure (field names, nesting, string values, time format) is copied
exactly from a real response captured 2026-12-19 via
api.waterdata.usgs.gov/ogcapi/v1/collections/continuous/items. The values are
generated, because Claude's workspace can't download from that domain directly yet.
Replace these files with real captures once api.waterdata.usgs.gov is allowed
(see docs/ROADMAP.md), then delete this script.

Run:  python tests/fixtures/make_usgs_fixtures.py
"""
import json, math, uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).parent
NOW = datetime(2026, 12, 20, 0, 18, tzinfo=timezone.utc)   # matches config.FIXTURE_NOW
GEOM = {"type": "Point", "coordinates": [-123.183453932368, 46.1812213607103]}

def feature(param, stat, t, value, unit):
    """One GeoJSON feature in the exact shape USGS returns."""
    return {"type": "Feature", "properties": {
        "time_series_id": "94e23e3ff66c4a03bac2bd11acb8e7a8", "monitoring_location_id": "USGS-14246900",
        "parameter_code": param, "statistic_id": stat, "time": t.isoformat(),
        "value": value, "unit_of_measure": unit, "approval_status": "Provisional",
        "qualifier": None, "last_modified": (NOW - timedelta(hours=1)).isoformat(), "method_category": None},
        "id": str(uuid.uuid5(uuid.NAMESPACE_URL, param + t.isoformat())), "geometry": GEOM}

def collection(features):
    return {"type": "FeatureCollection", "features": features, "numberReturned": len(features),
            "links": [], "timeStamp": NOW.isoformat().replace("+00:00", "Z")}

def series(start, end, step):
    t = start
    while t <= end:
        yield t
        t += step

last = NOW - timedelta(hours=2, minutes=18)   # USGS telemetry lag seen live: ~2-3 h
flow = [feature("00060", "00011", t,
                str(round(175000 + 120000 * math.cos(2 * math.pi * (t - NOW).total_seconds() / 3600 / 12.42), -3)),
                "ft^3/s")
        for t in series(NOW - timedelta(hours=30), last, timedelta(minutes=5))]
filt = [feature("72137", "00003", t, str(166000 + 1000 * (i % 7)), "ft^3/s")
        for i, t in enumerate(series(NOW - timedelta(days=5), NOW - timedelta(days=1, hours=22), timedelta(hours=1)))]
turb = [feature("63680", "00011", t, f"{5.0 + 0.4 * math.sin(i / 10):.1f}", "_FNU")
        for i, t in enumerate(series(NOW - timedelta(hours=24), last, timedelta(minutes=5)))]
for name, feats in (("00060", flow), ("72137", filt), ("63680", turb)):
    (HERE / f"usgs_14246900_{name}.json").write_text(json.dumps(collection(feats)))
print(len(flow), len(filt), len(turb))
