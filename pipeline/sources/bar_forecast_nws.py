"""Source: NWS Columbia River Bar forecast (zone PZZ210) plus active marine warnings.

NWS Portland writes a special bar forecast inside its Coastal Waters Forecast
(product type CWF). It gives general seas, then predicted seas for each of the
next three ebbs, because the ebb current running out against incoming swell is
what makes the bar dangerous. Text example:
    .SECOND EBB...Strong ebb current of 5.6 kt at 118 PM Sunday. Seas 12 to 14 ft.
We parse that text into structured data (times, current speed, seas range) and
add the active warnings/advisories for the zone (Small Craft, Gale, Hazardous Seas...).

Both come from api.weather.gov (one provider, so one source module).
Output shape: docs/SOURCES.md → `bar_forecast_nws`.
"""

import re
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from pipeline.core.envelope import utc_iso
from pipeline.core.http import FetchError, get_json

SOURCE_ID = "bar_forecast_nws"
NAME = "Bar forecast – NWS (PZZ210)"
SCHEMA_VERSION = 1
MAX_AGE_MINUTES = 18 * 60     # issued ~2-4x a day; older than 18 h is suspicious
ARCHIVE_INTRADAY = True       # forecast: archive every 6 h for accuracy checks

ZONE = "PZZ210"
PACIFIC = ZoneInfo("America/Los_Angeles")     # forecast text times are local
LIST_URL = "https://api.weather.gov/products/types/CWF/locations/PQR"
ALERTS_URL = f"https://api.weather.gov/alerts/active/zone/{ZONE}"

WEEKDAYS = ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY"]

# "Very strong ebb current of 7.15 kt at 520 AM Wednesday. Seas 10 ft."
EBB_RE = re.compile(
    r"(?P<strength>very strong|strong)?\s*ebb current of (?P<kt>[\d.]+) kt at "
    r"(?P<hhmm>\d{1,4}) (?P<ampm>AM|PM) (?P<day>[A-Z]+)", re.I)
# "Seas 12 to 14 ft." / "Seas 10 ft." / "Seas near 7 ft" / "seas to 9 to 10 feet"
SEAS_RE = re.compile(r"(\d+)(?:\s*to\s*(\d+))?\s*(?:ft|feet)", re.I)


def fetch(now: datetime) -> dict:
    listing = get_json(LIST_URL, None, fixture="nws_cwf_list.json")
    graph = listing.get("@graph") or []
    if not graph:
        raise FetchError("NWS: no Coastal Waters Forecast products listed for PQR")
    product = get_json(graph[0]["@id"] if "@id" in graph[0] else f"https://api.weather.gov/products/{graph[0]['id']}",
                       None, fixture="nws_cwf_product.json")
    alerts = get_json(ALERTS_URL, None, fixture="nws_alerts_pzz210.json")
    return {"product": product, "alerts": alerts}


def _zone_block(text: str) -> str:
    """Cut the PZZ210 section out of the whole product (from its header to the next '$$')."""
    start = text.find(f"{ZONE}-")
    if start < 0:
        raise FetchError(f"NWS CWF product has no {ZONE} section")
    end = text.find("$$", start)
    return text[start:end if end > 0 else None]


def _resolve_time(hhmm: str, ampm: str, day: str, issued_local: datetime) -> datetime | None:
    """'118', 'PM', 'Sunday' + issuance time → aware UTC datetime.
    The weekday is the first one on/after the issuance date (forecasts only look ahead)."""
    day = day.upper()
    if day not in WEEKDAYS:
        return None                                     # e.g. "tonight": can't place it, skip time
    hhmm = hhmm.zfill(4)                                # '118' → '0118'
    hour, minute = int(hhmm[:2]) % 12, int(hhmm[2:])    # 12 AM → 0
    if ampm.upper() == "PM":
        hour += 12
    days_ahead = (WEEKDAYS.index(day) - issued_local.weekday()) % 7
    d = (issued_local + timedelta(days=days_ahead)).date()
    local = datetime(d.year, d.month, d.day, hour, minute, tzinfo=PACIFIC)
    return local.astimezone(timezone.utc)


def _seas(text: str) -> tuple[int | None, int | None]:
    """First 'N to M ft' or 'N ft' in a text → (min, max)."""
    m = SEAS_RE.search(text)
    if not m:
        return None, None
    lo = int(m.group(1))
    return lo, int(m.group(2)) if m.group(2) else lo


def _what(description: str) -> str:
    """Pull the '* WHAT...' paragraph out of an alert description (the useful one-line summary)."""
    m = re.search(r"\*\s*WHAT\.\.\.(.*?)(?:\n\s*\n|\n\*|\Z)", description or "", re.S)
    text = m.group(1) if m else (description or "")
    return " ".join(text.split())[:400]


def parse(raw: dict, now: datetime) -> tuple[dict, str]:
    product = raw["product"]
    text = product.get("productText") or ""
    issued = datetime.fromisoformat(product["issuanceTime"]).astimezone(timezone.utc)
    block = _zone_block(text)
    flat = " ".join(block.split())                       # one line, single spaces: easier regexes

    # Headlines like "...HAZARDOUS SEAS WARNING IN EFFECT THROUGH SUNDAY AFTERNOON..."
    head_part = flat.split(".IN THE MAIN CHANNEL")[0]
    headlines = [h.strip() for h in re.findall(r"\.\.\.([A-Z][A-Z0-9 ,'/:-]+?)\.\.\.", head_part)]

    # Sections: ".GENERAL SEAS...", ".FIRST EBB...", ... up to the next ".WORD" heading
    sections = dict(re.findall(r"\.(GENERAL SEAS|FIRST EBB|SECOND EBB|THIRD EBB)\.\.\.(.*?)(?=\s\.[A-Z]{3,}|$)", flat))
    if "GENERAL SEAS" not in sections and not any("EBB" in k for k in sections):
        raise FetchError("NWS bar forecast: couldn't find GENERAL SEAS or EBB sections")

    issued_local = issued.astimezone(PACIFIC)
    gen_text = sections.get("GENERAL SEAS", "").strip()
    gen_min, gen_max = _seas(gen_text)

    ebbs = []
    for label in ("FIRST EBB", "SECOND EBB", "THIRD EBB"):
        sec = sections.get(label)
        if not sec:
            continue
        m = EBB_RE.search(sec)
        seas_text = sec.split("Seas", 1)[1].strip(" .") if "Seas" in sec else ""
        smin, smax = _seas("Seas " + seas_text) if seas_text else (None, None)
        t = _resolve_time(m["hhmm"], m["ampm"], m["day"], issued_local) if m else None
        ebbs.append({
            "label": label.title(),                                   # "Second Ebb"
            "t": utc_iso(t) if t else None,                           # time of max ebb current
            "current_kt": float(m["kt"]) if m else None,
            "strength": (m["strength"] or "").lower() or None if m else None,   # "strong", "very strong", None
            "seas_min_ft": smin, "seas_max_ft": smax,
            "text": sec.strip(),
        })

    def _z(ts):
        """Alert times come with offsets like -08:00. Normalize to our UTC 'Z' format."""
        return utc_iso(datetime.fromisoformat(ts)) if ts else None

    alerts = []
    for f in (raw["alerts"].get("features") or []):
        p = f.get("properties", {})
        alerts.append({"event": p.get("event"), "severity": p.get("severity"),
                       "onset": _z(p.get("onset")), "ends": _z(p.get("ends") or p.get("expires")),
                       "what": _what(p.get("description"))})
    alerts.sort(key=lambda a: a["onset"] or "")

    warning = ""
    age_min = (now - issued).total_seconds() / 60
    if age_min > MAX_AGE_MINUTES:
        warning = f"bar forecast issued {age_min / 60:.0f} h ago"

    data = {
        "zone": ZONE,
        "issued": utc_iso(issued),
        "headlines": headlines,
        "general_seas": {"text": gen_text, "min_ft": gen_min, "max_ft": gen_max},
        "ebbs": ebbs,
        "alerts": alerts,
        "raw_text": block.strip(),               # the full NWS wording, shown on demand in the app
    }
    return data, warning


def build(now: datetime) -> tuple[dict, str]:
    return parse(fetch(now), now)
