"""Source: Bonneville Dam daily average outflow, via Columbia River DART (Univ. of Washington).

What the dam is releasing upstream. Water takes roughly 1–2 days to reach the
mouth, so this hints at where river flow is heading. DART posts daily averages
with about a 1-day lag. Note the Willamette and other rivers join below
Bonneville, so flow at the mouth is always more than this.

Upstream data comes from the US Army Corps of Engineers, republished by DART as CSV.
Output shape: docs/SOURCES.md → `flow_bonneville`.
"""

import csv
import io
from datetime import date, datetime, timedelta

from pipeline.core.http import FetchError, get_text

SOURCE_ID = "flow_bonneville"
NAME = "Bonneville Dam outflow (DART)"
SCHEMA_VERSION = 1
MAX_AGE_MINUTES = 3 * 24 * 60     # daily data, ~1 day lag; warn if newest day is >3 days old

URL = "https://www.cbr.washington.edu/dart/cs/php/rpt/mg.php"
PLAUSIBLE_CFS = (20_000, 800_000)


def fetch(now: datetime) -> str:
    start = (now - timedelta(days=14)).date()
    # DART's query form takes month/day plus a year. If the 14-day window crosses
    # New Year, ask for both years (DART returns one row per year/date).
    years = sorted({start.year, now.year})
    params = [("sc", "1"), ("mgconfig", "river"), ("outputFormat", "csvSingle"),
              ("loc[]", "BON"), ("data[]", "Outflow"),
              ("startdate", start.strftime("%m/%d")), ("enddate", now.strftime("%m/%d")),
              ("avgyear", "0"), ("consolidate", "1")]
    if len(years) == 2:
        # Window spans New Year: ask for the whole calendar range of both years. Filtered in parse().
        params = [p for p in params if p[0] not in ("startdate", "enddate")] + \
                 [("startdate", "01/01"), ("enddate", "12/31")]
    params += [("year[]", str(y)) for y in years]
    # requests accepts a list of (key, value) pairs, which allows repeated keys like year[].
    return get_text(URL, params, fixture="dart_bon_outflow.csv")


def parse(raw: str, now: datetime) -> tuple[dict, str]:
    rows = []
    # Only lines that look like data rows ("2026,12-18,BON,..."). The file ends with notes.
    data_lines = [ln for ln in raw.splitlines() if ln[:4].isdigit() and ",BON," in ln]
    for rec in csv.reader(io.StringIO("\n".join(data_lines))):
        year, mmdd, _loc, _param, unit, _dtype, value = rec[:7]
        if value in ("NA", ""):                            # future / not-yet-posted days
            continue
        month, day = (int(x) for x in mmdd.split("-"))
        d = date(int(year), month, day)
        if not (now.date() - timedelta(days=14) <= d <= now.date()):
            continue                                        # outside our window (New Year case)
        cfs = float(value) * 1000 if unit.lower() == "kcfs" else float(value)
        rows.append((d, cfs))
    rows.sort()
    if not rows:
        raise FetchError("DART returned no Bonneville outflow values")

    latest_d, latest_cfs = rows[-1]
    lo, hi = PLAUSIBLE_CFS
    if not (lo <= latest_cfs <= hi):
        raise FetchError(f"implausible Bonneville outflow {latest_cfs:.0f} cfs on {latest_d}")

    warning = ""
    age_days = (now.date() - latest_d).days
    if age_days * 24 * 60 > MAX_AGE_MINUTES:
        warning = f"newest Bonneville value is {age_days} days old"

    # Change vs. 3 days earlier: is the dam releasing more or less?
    by_date = dict(rows)
    prev = by_date.get(latest_d - timedelta(days=3))
    data = {
        "location": {"id": "BON", "name": "Bonneville Dam", "river_mile": 146.1},
        "units": "cfs",
        "latest": {"date": latest_d.isoformat(), "cfs": int(round(latest_cfs, -2)),
                   "change_3day_cfs": int(round(latest_cfs - prev, -2)) if prev is not None else None},
        "daily": [{"date": d.isoformat(), "cfs": int(round(c, -2))} for d, c in rows],
    }
    return data, warning


def build(now: datetime) -> tuple[dict, str]:
    return parse(fetch(now), now)
