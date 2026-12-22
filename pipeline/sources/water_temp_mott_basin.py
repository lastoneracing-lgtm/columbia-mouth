"""Source: measured water temperature + salinity at SATURN-04, Mott Basin (by Tongue Point).

The only live in-river water-temperature sensor we found between the mouth and Tongue Point
(checked 2026-12-21; see docs/SOURCES.md for what else was checked and why it isn't used).
It's a research station of CMOP (Oregon Health & Science University's Center for Coastal
Margin Observation & Prediction), now operated with the Columbia River Inter-Tribal Fish
Commission (CRITFC). The sensor is ~1 ft (30 cm) below the surface in Mott Basin, a side
basin just east of Tongue Point, so it's a surface reading at the upriver end of our area,
not the main channel. Use it to sanity-check the model's surface temperature there.

Data comes from their ERDDAP server (a standard scientific data server). The sensor logs every
15 s; we ask ERDDAP for one reading per 15 minutes over the last 48 h. Transmissions are
gappy (some days have only a few hours), so expect holes and a few hours of lag.

Output shape: docs/SOURCES.md → `water_temp_mott_basin`.
"""

import csv
import io
import urllib.parse
from datetime import datetime, timedelta

from pipeline.core.envelope import utc_iso
from pipeline.core.http import FetchError, get_text
from pipeline.core.units import c_to_f

SOURCE_ID = "water_temp_mott_basin"
NAME = "Water temp – Mott Basin by Tongue Point (CMOP SATURN-04)"
SCHEMA_VERSION = 1
MAX_AGE_MINUTES = 12 * 60          # it often lags a few hours and has gaps; warn after 12 h

DATASET_URL = "https://critfcweb.ohsu.edu/erddap/tabledap/saturn04_30_B_CT.csv"
GOOD_QC = {"0", "1", "2"}          # ERDDAP flags: 0 not checked, 1 good, 2 probably good (3+ = suspect/bad)
PLAUSIBLE_C = (-1.0, 30.0)         # river water temperature sanity range
WINDOW_H = 48


def fetch(now: datetime) -> str:
    start = utc_iso(now - timedelta(hours=WINDOW_H))
    # ERDDAP queries are not key=value pairs ("time>=..." and a function call), so the query
    # string is built by hand and URL-encoded here rather than passed to requests as params.
    query = ("time,latitude,longitude,depth2,temperature,temperature_qc,salinity,salinity_qc"
             f"&time>={start}&orderByClosest(\"time/15minutes\")")
    url = DATASET_URL + "?" + urllib.parse.quote(query, safe="=&,()")
    try:
        return get_text(url, None, fixture="erddap_saturn04_ct.csv")
    except FetchError as exc:
        # ERDDAP answers 404 when there are simply no readings in the window (station quiet).
        if "404" in str(exc):
            raise FetchError(f"no Mott Basin readings in the last {WINDOW_H} h (station not transmitting)") from exc
        raise


def parse(raw: str, now: datetime) -> tuple[dict, str]:
    rows = list(csv.reader(io.StringIO(raw)))
    if len(rows) < 3 or rows[0][:1] != ["time"]:
        raise FetchError("ERDDAP response doesn't look like the expected CSV")
    head = rows[0]
    col = {name: head.index(name) for name in ("time", "latitude", "longitude", "depth2",
                                               "temperature", "temperature_qc", "salinity", "salinity_qc")}
    series = []
    for r in rows[2:]:                     # row 1 is units
        if len(r) < len(head) or r[col["temperature_qc"]] not in GOOD_QC:
            continue
        try:
            tc = float(r[col["temperature"]])
        except ValueError:
            continue
        if not PLAUSIBLE_C[0] <= tc <= PLAUSIBLE_C[1]:
            continue                       # sensor glitch (ERDDAP ranges show values like 1731)
        sal = r[col["salinity"]]
        sal_ok = r[col["salinity_qc"]] in GOOD_QC and sal not in ("", "NaN")
        series.append({"t": r[col["time"]],
                       "temp_f": round(c_to_f(tc), 1),
                       "salinity": round(float(sal), 1) if sal_ok else None})
    if not series:
        raise FetchError("no good-quality Mott Basin readings in the response")
    series.sort(key=lambda x: x["t"])
    first = rows[2]
    latest = series[-1]
    age_min = (now - datetime.fromisoformat(latest["t"].replace("Z", "+00:00"))).total_seconds() / 60
    warning = f"newest Mott Basin reading is {age_min / 60:.0f} h old" if age_min > MAX_AGE_MINUTES else ""
    temps = [x["temp_f"] for x in series]
    data = {
        "station": "SATURN-04",
        "place": "Mott Basin, just east of Tongue Point",
        "lat": float(first[col["latitude"]]), "lon": float(first[col["longitude"]]),
        "depth_ft": round(float(first[col["depth2"]]) / 30.48, 1),     # depth2 is in cm
        "latest": latest,
        "min_f": min(temps), "max_f": max(temps),
        "series": series,                  # 15-min readings, oldest first, gaps where none
    }
    return data, warning


def build(now: datetime) -> tuple[dict, str]:
    return parse(fetch(now), now)
