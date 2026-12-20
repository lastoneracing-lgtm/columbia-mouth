"""Source: wave buoys at and off the mouth, from NOAA NDBC realtime files.

  * 46243 Clatsop Spit (Scripps CDIP Waverider), right at the bar approach. The
    closest real wave measurement to where you are. Waves only, no wind.
  * 46029 Columbia River Bar (NDBC), 20 nm offshore. Incoming swell before the
    bar changes it, plus offshore wind.

Each buoy has two plain-text files:
  <id>.txt   standard data: total wave height, periods, direction, wind, water temp
  <id>.spec  "spectral" summary: total waves split into SWELL (long-period, from far
             away) and WIND WAVES (short-period local chop), plus NDBC's steepness
             rating (SWELL / AVERAGE / STEEP / VERY STEEP)
That split answers "is it swell or chop?" Note that buoy readings do NOT include
the extra steepening from the ebb current on the bar. Compare with the per-ebb
bar forecast and the Coast Guard observations.
Output shape: docs/SOURCES.md → `waves_buoys`.
"""

from datetime import datetime, timedelta, timezone

from pipeline.core.envelope import utc_iso
from pipeline.core.http import FetchError, get_text
from pipeline.core.units import M_TO_FT, MS_TO_KT, c_to_f, cardinal

SOURCE_ID = "waves_buoys"
NAME = "Wave buoys – Clatsop Spit & offshore (NDBC)"
SCHEMA_VERSION = 1
MAX_AGE_MINUTES = 90          # both report every 10–30 min

BUOYS = [
    {"id": "46243", "name": "Clatsop Spit buoy", "lat": 46.216, "lon": -124.128,
     "note": "Scripps CDIP buoy at the bar approach. Closest wave measurement to the bar. No wind sensor."},
    {"id": "46029", "name": "Offshore (20 nm W)", "lat": 46.163, "lon": -124.487,
     "note": "NDBC buoy 20 nm offshore. Swell arriving before the bar changes it."},
]
BASE = "https://www.ndbc.noaa.gov/data/realtime2"
SERIES_HOURS = 24


def _rows(text: str) -> list[dict]:
    """Parse an NDBC realtime file into dicts keyed by the header names.
    Line 1 = column names (starts with '#'), line 2 = units, then data, NEWEST FIRST.
    'MM' means missing."""
    lines = [ln for ln in text.splitlines() if ln.strip()]
    if len(lines) < 3 or not lines[0].startswith("#"):
        raise FetchError("NDBC: unexpected file format (no header line)")
    cols = lines[0].lstrip("#").split()
    out = []
    for ln in lines[2:]:
        if ln.startswith("#"):
            continue
        parts = ln.split()
        if len(parts) != len(cols):
            continue                                    # malformed line: skip it
        row = dict(zip(cols, parts))
        row["_t"] = datetime(int(row["YY"]), int(row["MM"]), int(row["DD"]),
                             int(row["hh"]), int(row["mm"]), tzinfo=timezone.utc)
        out.append(row)
    return out


def _num(row: dict, key: str) -> float | None:
    v = row.get(key)
    if v in (None, "MM"):
        return None
    try:
        return float(v)
    except ValueError:
        return None


def _first_with(rows: list[dict], key: str) -> dict | None:
    """Newest row that actually has a value for `key` (46029 alternates wind-only and wave rows)."""
    return next((r for r in rows if _num(r, key) is not None), None)


def fetch(now: datetime) -> dict:
    return {b["id"]: {"txt": get_text(f"{BASE}/{b['id']}.txt", None, fixture=f"ndbc_{b['id']}.txt"),
                      "spec": get_text(f"{BASE}/{b['id']}.spec", None, fixture=f"ndbc_{b['id']}.spec")}
            for b in BUOYS}


def parse(raw: dict, now: datetime) -> tuple[dict, str]:
    out, problems = [], []
    for cfg in BUOYS:
        std = _rows(raw[cfg["id"]]["txt"])
        spec = _rows(raw[cfg["id"]]["spec"])
        wave_row = _first_with(std, "WVHT")
        entry = {**cfg, "latest": None, "spectral": None, "series": [], "stale": True}
        if wave_row:
            wind_row = _first_with(std, "WSPD")
            temp_row = _first_with(std, "WTMP")
            wv = _num(wave_row, "WVHT")
            entry["latest"] = {
                "t": utc_iso(wave_row["_t"]),
                "wave_ft": round(wv * M_TO_FT, 1),                     # significant wave height
                "dom_period_s": _num(wave_row, "DPD"),                 # period of the biggest energy
                "avg_period_s": _num(wave_row, "APD"),
                "wave_dir_deg": _num(wave_row, "MWD"),                 # direction waves come FROM
                "wave_dir_from": cardinal(_num(wave_row, "MWD")),
                "wind_kt": round(_num(wind_row, "WSPD") * MS_TO_KT, 1) if wind_row else None,
                "gust_kt": round(_num(wind_row, "GST") * MS_TO_KT, 1) if wind_row and _num(wind_row, "GST") is not None else None,
                "wind_dir_from": cardinal(_num(wind_row, "WDIR")) if wind_row else None,
                "water_temp_f": c_to_f(_num(temp_row, "WTMP")) if temp_row else None,
            }
            age = (now - wave_row["_t"]).total_seconds() / 60
            entry["stale"] = age > MAX_AGE_MINUTES
            if entry["stale"]:
                problems.append(f"{cfg['id']} waves {age:.0f} min old")
        else:
            problems.append(f"{cfg['id']} no wave data")

        sp = _first_with(spec, "SwH")
        if sp:
            entry["spectral"] = {
                "t": utc_iso(sp["_t"]),
                "swell_ft": round(_num(sp, "SwH") * M_TO_FT, 1),
                "swell_period_s": _num(sp, "SwP"),
                "swell_dir_from": sp.get("SwD") if sp.get("SwD") != "MM" else None,
                "windwave_ft": round(_num(sp, "WWH") * M_TO_FT, 1) if _num(sp, "WWH") is not None else None,
                "windwave_period_s": _num(sp, "WWP"),
                "windwave_dir_from": sp.get("WWD") if sp.get("WWD") != "MM" else None,
                "steepness": sp.get("STEEPNESS") if sp.get("STEEPNESS") not in ("MM", "N/A") else None,
            }

        cutoff = now - timedelta(hours=SERIES_HOURS)
        entry["series"] = [{"t": utc_iso(r["_t"]), "wave_ft": round(_num(r, "WVHT") * M_TO_FT, 1)}
                           for r in reversed(std)                       # oldest → newest for charts
                           if r["_t"] >= cutoff and _num(r, "WVHT") is not None]
        out.append(entry)

    if not any(b["latest"] for b in out):
        raise FetchError("NDBC: no wave data from either buoy")
    return {"units": {"height": "ft", "wind": "kt", "temp": "F"}, "buoys": out}, \
        ("; ".join(problems) if problems else "")


def build(now: datetime) -> tuple[dict, str]:
    return parse(fetch(now), now)
