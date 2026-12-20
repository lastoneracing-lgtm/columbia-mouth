"""Source: Coast Guard bar observation and restrictions for the Columbia River Bar.

Coast Guard Station Cape Disappointment watchstanders observe the bar and post
the restriction status plus wave heights by area ("MAIN CHANNEL 12-14 FEET,
MIDDLE GROUNDS 8-10 FEET, PEACOCK SPIT 16-18 FEET WITH BREAKS..."). NWS Portland
republishes all Oregon/Washington bars in one XML file, which is what we read.
Updated every few hours, or when conditions or restrictions change.

These are human observations of the actual bar, so they're the best "what was it
really like" record we have. To keep them, each run adds the new observation to a
rolling history (read back from the previously published file), so the daily
archive captures every report.

The free-text conditions are written by different people in slightly different
styles, so the per-area parsing is best effort and the original text is always kept.
Output shape: docs/SOURCES.md → `bar_status_uscg`.
"""

import re
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from pipeline.core.envelope import utc_iso
from pipeline.core.http import FetchError, get_text
from pipeline.core.previous import fetch_previous

SOURCE_ID = "bar_status_uscg"
NAME = "Bar status – Coast Guard (Cape Disappointment)"
SCHEMA_VERSION = 1
MAX_AGE_MINUTES = 8 * 60      # usually updated every ~4 h; 8 h without a report is worth flagging

URL = "https://www.weather.gov/source/pqr/barcams/AllBars.xml"
BAR_NAME = "Cape Disappointment"       # the entry for the Columbia River Bar in AllBars.xml
PACIFIC = ZoneInfo("America/Los_Angeles")
HISTORY_DAYS = 7                       # how many days of past reports to keep in the file

# Named areas of the Columbia bar as the Coast Guard writes them.
AREAS = ["MAIN CHANNEL", "MIDDLE GROUNDS", "PEACOCK SPIT", "CLATSOP SPIT", "BUOY 10", "JETTY A"]
AREA_RE = re.compile(
    r"(?P<area>" + "|".join(AREAS) + r")\s*(?:IS\s*)?(?P<lo>\d+)\s*(?:-|TO)\s*(?P<hi>\d+)\s*(?:FEET|FOOT|FT)"
    r"(?P<rest>[^,.]*)", re.I)


def fetch(now: datetime) -> dict:
    return {"xml": get_text(URL, None, fixture="uscg_allbars.xml"),
            "previous": fetch_previous(f"{SOURCE_ID}.json")}   # for the rolling history (None offline)


def _parse_areas(conditions: str) -> list[dict]:
    """'MAIN CHANNEL 12-14 FEET, PEACOCK SPIT 16-18 FEET WITH BREAKS' →
    [{"area": "Main Channel", "min_ft": 12, "max_ft": 14, "breaks": False}, ...]"""
    out = []
    for m in AREA_RE.finditer(conditions or ""):
        out.append({"area": m["area"].title(), "min_ft": int(m["lo"]), "max_ft": int(m["hi"]),
                    "breaks": "BREAK" in (m["rest"] or "").upper()})
    return out


def parse(raw: dict, now: datetime) -> tuple[dict, str]:
    try:
        root = ET.fromstring(raw["xml"])
    except ET.ParseError as exc:
        raise FetchError(f"Coast Guard bar XML could not be parsed: {exc}") from exc

    node = next((b for b in root.iter("barstatus") if (b.findtext("name") or "").strip() == BAR_NAME), None)
    if node is None:
        raise FetchError(f"Coast Guard bar XML has no '{BAR_NAME}' entry")

    # Time is local Pacific, e.g. "12/19/2026 17:01:26"
    local = datetime.strptime(node.findtext("time").strip(), "%m/%d/%Y %H:%M:%S").replace(tzinfo=PACIFIC)
    observed = local.astimezone(timezone.utc)
    status = (node.findtext("status") or "").strip()                   # "Restricted" / "No Restrictions"
    restr = (node.findtext("restrictions") or "").strip()
    conditions = " ".join((node.findtext("conditions") or "").split())

    # restrictions look like "Recreational:<text> / Uninspected Passenger Vessels:<text>"
    rec = unins = None
    for part in restr.split(" / "):
        key, _, val = part.partition(":")
        if key.strip().lower().startswith("recreational"):
            rec = val.strip() or None
        elif key.strip().lower().startswith("uninspected"):
            unins = val.strip() or None

    current = {
        "t": utc_iso(observed),
        "status": status,
        "restricted": status.lower().startswith("restrict"),
        "recreational": rec,
        "uninspected_passenger": unins,
        "conditions": conditions,
        "areas": _parse_areas(conditions),
    }

    # Rolling history: previous reports + this one, de-duplicated by time, last 7 days.
    history = []
    prev = raw.get("previous") or {}
    if prev.get("data") and prev.get("schema_version") == SCHEMA_VERSION:
        history = prev["data"].get("history", [])
    if not any(h["t"] == current["t"] for h in history):
        history.append({k: current[k] for k in ("t", "status", "restricted", "conditions", "areas")})
    cutoff = utc_iso(now - timedelta(days=HISTORY_DAYS))
    history = sorted((h for h in history if h["t"] >= cutoff), key=lambda h: h["t"])

    warning = ""
    age_min = (now - observed).total_seconds() / 60
    if age_min > MAX_AGE_MINUTES:
        warning = f"last Coast Guard report is {age_min / 60:.0f} h old"
    return {"bar": "Columbia River Bar", "latest": current, "history": history}, warning


def build(now: datetime) -> tuple[dict, str]:
    return parse(fetch(now), now)
