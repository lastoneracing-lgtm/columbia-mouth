"""Source: daily adult fish counts at Bonneville Dam, via Columbia River DART (Univ. of Washington).

Bonneville is ~140 river miles above the mouth, so it's not where you fish, but it's
the best daily index of how big a run is and how it's tracking. Fish at the mouth
reach Bonneville several days to a couple of weeks later. Data originates with the
US Army Corps of Engineers. Counts run live Apr–Oct. Nov–Mar they're read from video
and post a few days late.

We fetch the last 45 days this year AND the same dates last year, so the app can say
"ahead of / behind last year".
Output shape: docs/SOURCES.md → `fish_bonneville_dart`.
"""

import csv
import io
from datetime import date, datetime, timedelta

from pipeline.core.http import FetchError, get_text

SOURCE_ID = "fish_bonneville_dart"
NAME = "Bonneville Dam fish counts (DART)"
SCHEMA_VERSION = 1
MAX_AGE_MINUTES = 10 * 24 * 60     # winter video counts can lag several days

URL = "https://www.cbr.washington.edu/dart/cs/php/rpt/adult_daily.php"
DAYS = 45
# CSV column → our name. Chin = adult Chinook, JChin = jack Chinook, Stlhd = all steelhead.
SPECIES = {"Chin": "chinook", "JChin": "chinook_jack", "Coho": "coho", "JCoho": "coho_jack",
           "Stlhd": "steelhead", "WStlhd": "steelhead_wild", "Sock": "sockeye", "Shad": "shad"}


def _window(now: datetime, years_back: int) -> tuple[date, date]:
    end = now.date() - timedelta(days=1)
    start = end - timedelta(days=DAYS - 1)
    # Same calendar dates in an earlier year (Feb 29 safe: step back by 365/366 days via replace fallback)
    def shift(d):
        try:
            return d.replace(year=d.year - years_back)
        except ValueError:                       # Feb 29 → Feb 28
            return d.replace(year=d.year - years_back, day=28)
    return shift(start), shift(end)


def _query(start: date, end: date, fixture: str) -> str:
    """DART's form takes month/day plus a single year, so a window crossing New Year is fetched in two parts."""
    if start.year == end.year:
        parts = [(start, end)]
    else:
        parts = [(start, date(start.year, 12, 31)), (date(end.year, 1, 1), end)]
    texts = []
    for i, (a, b) in enumerate(parts):
        params = {"sc": "1", "outputFormat": "csv", "proj": "BON", "span": "no", "year": str(a.year),
                  "startdate": f"{a.month}/{a.day}", "enddate": f"{b.month}/{b.day}"}
        texts.append(get_text(URL, params, fixture=fixture if i == 0 else fixture.replace(".csv", f".part{i}.csv")))
    return "\n".join(texts)


def fetch(now: datetime) -> dict:
    return {"this_year": _query(*_window(now, 0), "dart_bon_adults_this.csv"),
            "last_year": _query(*_window(now, 1), "dart_bon_adults_last.csv")}


def _rows(text: str) -> list[dict]:
    """CSV rows that are real data lines (the file ends with long notes paragraphs)."""
    lines = [ln for ln in text.splitlines() if ln.startswith("Project,") or ln.startswith("Bonneville,")]
    header = next((ln for ln in lines if ln.startswith("Project,")), None)
    if header is None:
        raise FetchError("DART adult counts: no CSV header found")
    data = [ln for ln in lines if ln.startswith("Bonneville,")]
    out = []
    for rec in csv.DictReader(io.StringIO("\n".join([header] + data))):
        row = {"date": rec["Date"]}
        for col, name in SPECIES.items():
            v = (rec.get(col) or "").strip()
            row[name] = int(float(v)) if v not in ("", "NA") else None     # blank = not counted / zero
        t = (rec.get("TempC") or "").strip()
        row["temp_f"] = round(float(t) * 9 / 5 + 32, 1) if t not in ("", "NA") else None
        out.append(row)
    return out


def parse(raw: dict, now: datetime) -> tuple[dict, str]:
    this_rows = _rows(raw["this_year"])
    last_rows = _rows(raw["last_year"])
    counted = [r for r in this_rows if any(r[s] is not None for s in SPECIES.values())]
    if not counted:
        raise FetchError("DART: no Bonneville counts in the last 45 days")

    def total(rows, sp):
        return sum(r[sp] or 0 for r in rows)

    # Compare this year vs last over the SAME span of days that this year has data for.
    n = len(counted)
    last_same = last_rows[:n]
    compare = {sp: {"this_year": total(counted, sp), "last_year": total(last_same, sp)}
               for sp in ("chinook", "chinook_jack", "coho", "steelhead")}

    newest = date.fromisoformat(counted[-1]["date"])
    warning = ""
    if (now.date() - newest).days * 24 * 60 > MAX_AGE_MINUTES:
        warning = f"newest Bonneville count is from {newest}"
    data = {"location": {"id": "BON", "name": "Bonneville Dam", "river_mile": 146.1},
            "newest_date": newest.isoformat(),
            "days": counted,                         # oldest → newest
            "compare_window_days": n,
            "compare": compare}
    return data, warning


def build(now: datetime) -> tuple[dict, str]:
    return parse(fetch(now), now)
