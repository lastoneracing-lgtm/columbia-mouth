"""Source: Oregon (ODFW) Buoy 10 daily catch estimates, from ODFW's season PDF.

ODFW posts one PDF per season, updated during the Aug–Sept fishery:
    https://www.dfw.state.or.us/fish/OSCRP/CRM/sport_fishery_updates/docs/B10_<YEAR>.pdf
Each day has: estimated boats, angler trips, Chinook/coho/steelhead kept, catch
per angler, and released fish. Weekly "Total" rows let us self-check the parsing.
Those daily rows are BOAT anglers only. Bank anglers on Clatsop Spit are a single
season-total line near the bottom of the report (some years don't have it).

These are fishery-wide numbers for the Oregon side (ODFW's estimates from creel
sampling). They have NO location within the Buoy 10 area. Where fish were caught
will have to come from Chris's own log (Stage 7).

Why not Washington's numbers too: WDFW's Buoy 10 page blocks automated access
(HTTP 403 for scripts), and WDFW's open-data creel datasets don't include Buoy 10
(checked 2026-12-19). We don't work around blocks. See DECISIONS.md.

Off-season (most of the year) the newest available season is shown, labeled complete.
Output shape: docs/SOURCES.md → `fish_buoy10_odfw`.
"""

import io
import re
from datetime import date, datetime

from pipeline.core.envelope import utc_iso
from pipeline.core.http import FetchError, get_bytes

SOURCE_ID = "fish_buoy10_odfw"
NAME = "Buoy 10 catch – Oregon (ODFW)"
SCHEMA_VERSION = 2                    # 2: added season.released and season.bank
MAX_AGE_MINUTES = 400 * 24 * 60    # seasonal data; staleness is judged by in-season logic below

URL = "https://www.dfw.state.or.us/fish/OSCRP/CRM/sport_fishery_updates/docs/B10_{year}.pdf"
MONTHS = {"Jul": 7, "Aug": 8, "Sep": 9, "Oct": 10, "Nov": 11, "Dec": 12}

# A data row: date like "16-Aug" (ODFW sometimes uses the Unicode hyphen ‐ or a dash –)
# followed by exactly 13 numbers: boats, trips, kept C/Co/St/Total, per-angler C/Co/St/Total,
# released C/Co/St.
NUM = r"[\d,]+(?:\.\d+)?"
ROW_RE = re.compile(rf"(?:^|\s)(\d{{1,2}})[-‐–]({'|'.join(MONTHS)})\s+((?:{NUM}\s+){{12}}{NUM})(?:\s|$)")
TOTAL_RE = re.compile(rf"(?:^|\s)Total\s+((?:{NUM}\s+){{12}}{NUM})(?:\s|$)")

# The bank-angler season line. No boats column, so 12 numbers: trips, kept C/Co/St/Total,
# per-angler C/Co/St/Total, released C/Co/St.
BANK_RE = re.compile(rf"Clatsop Spit\s+((?:{NUM}\s+){{11}}{NUM})(?:\s|$)")


def _nums(s: str) -> list[float]:
    return [float(x.replace(",", "")) for x in s.split()]


def fetch(now: datetime) -> dict:
    """Try this year's PDF, then last year's (off-season or before the first report is posted)."""
    errors = []
    for year in (now.year, now.year - 1):
        try:
            return {"year": year,
                    "pdf": get_bytes(URL.format(year=year), None, fixture=f"odfw_B10_{year}.pdf")}
        except FetchError as exc:
            errors.append(str(exc))
    raise FetchError("no ODFW Buoy 10 report for this year or last: " + " | ".join(errors))


def _lines(pdf_bytes: bytes) -> list[str]:
    """Text lines rebuilt from word positions. Plain text extraction interleaves the
    characters where a 'Week NN' label spans two rows, so words are grouped by height."""
    import pdfplumber                      # imported here: only this source needs it
    out = []
    with pdfplumber.open(io.BytesIO(pdf_bytes)) as pdf:
        for page in pdf.pages:
            buckets = {}
            for w in page.extract_words(x_tolerance=1.5, y_tolerance=2):
                buckets.setdefault(round(w["top"] / 3), []).append(w)
            for key in sorted(buckets):
                out.append(" ".join(w["text"] for w in sorted(buckets[key], key=lambda w: w["x0"])))
    return out


def parse(raw: dict, now: datetime) -> tuple[dict, str]:
    year = raw["year"]
    lines = _lines(raw["pdf"])
    if not any("Buoy 10" in ln for ln in lines[:5]):
        raise FetchError("ODFW PDF doesn't look like a Buoy 10 catch summary")

    days, weeks, current = {}, [], []          # current = day rows since the last Total row
    mismatches = []
    for ln in lines:
        m = ROW_RE.search(ln)
        if m:
            d = date(year, MONTHS[m.group(2)], int(m.group(1)))
            v = _nums(m.group(3))
            row = {"date": d.isoformat(), "boats": int(v[0]), "trips": int(v[1]),
                   "chinook_kept": int(v[2]), "coho_kept": int(v[3]), "steelhead_kept": int(v[4]),
                   "total_kept": int(v[5]),
                   "chinook_per_angler": v[6], "coho_per_angler": v[7], "total_per_angler": v[9],
                   "chinook_released": int(v[10]), "coho_released": int(v[11]), "steelhead_released": int(v[12])}
            days[row["date"]] = row
            current.append(row)
            continue
        t = TOTAL_RE.search(ln)
        if t and current:
            v = _nums(t.group(1))
            wk = {"start": current[0]["date"], "end": current[-1]["date"], "boats": int(v[0]),
                  "trips": int(v[1]), "chinook_kept": int(v[2]), "coho_kept": int(v[3]),
                  "total_kept": int(v[5]), "total_per_angler": v[9]}
            # Self-check: daily rows must add up to ODFW's weekly total (allow rounding slack).
            if abs(sum(r["total_kept"] for r in current) - wk["total_kept"]) > 3:
                mismatches.append(f"{wk['start']}..{wk['end']}")
            weeks.append(wk)
            current = []

    if not days:
        raise FetchError(f"ODFW {year} Buoy 10 PDF: no daily rows found (format changed?)")
    rows = [days[k] for k in sorted(days)]
    # ODFW pads the season with zero-effort days (e.g. all of late October). "Last day" = last day fished.
    active = [r for r in rows if r["trips"] > 0] or rows
    last_day = date.fromisoformat(active[-1]["date"])
    # In season = we're in Aug–Sep of this report's year, or within a week of its newest row.
    in_season = (year == now.year) and ((now.date() - last_day).days <= 7)
    season = {
        "year": year,
        "status": "in season" if in_season else "season complete",
        "first_day": active[0]["date"], "last_day": active[-1]["date"],
        "trips": sum(r["trips"] for r in rows),
        "chinook_kept": sum(r["chinook_kept"] for r in rows),
        "coho_kept": sum(r["coho_kept"] for r in rows),
        "steelhead_kept": sum(r["steelhead_kept"] for r in rows),
    }
    season["per_angler"] = round((season["chinook_kept"] + season["coho_kept"] + season["steelhead_kept"])
                                 / max(1, season["trips"]), 2)
    # Released fish for the season (boats), added up from the daily rows.
    season["released"] = {sp: sum(r[f"{sp}_released"] for r in rows) for sp in ("chinook", "coho", "steelhead")}
    # Clatsop Spit bank anglers, or None if this year's report has no such line.
    season["bank"] = None
    for ln in lines:
        b = BANK_RE.search(ln)
        if b:
            v = _nums(b.group(1))
            season["bank"] = {"trips": int(v[0]), "chinook_kept": int(v[1]), "coho_kept": int(v[2]),
                              "steelhead_kept": int(v[3]), "chinook_released": int(v[9]),
                              "coho_released": int(v[10]), "steelhead_released": int(v[11])}
            break
    warning = ("daily rows don't add up to ODFW weekly totals for " + ", ".join(mismatches)) if mismatches else ""
    if year == now.year and 8 <= now.month <= 9 and (now.date() - last_day).days > 4:
        warning = (warning + "; " if warning else "") + f"newest ODFW day is {last_day} (report not updated?)"
    return {"source_url": URL.format(year=year), "season": season, "weeks": weeks, "days": rows}, warning


def build(now: datetime) -> tuple[dict, str]:
    return parse(fetch(now), now)
