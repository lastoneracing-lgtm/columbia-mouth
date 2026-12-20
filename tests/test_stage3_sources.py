"""Tests for Stage 3: NWS bar forecast, NDBC wave buoys, Coast Guard bar status.
All fixtures are real responses captured 2026-12-20 ~01:23 UTC."""

import copy
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest

from pipeline.core.http import FetchError
from pipeline.sources import bar_forecast_nws, bar_status_uscg, waves_buoys

NOW = datetime(2026, 12, 20, 1, 25, tzinfo=timezone.utc)
PACIFIC = ZoneInfo("America/Los_Angeles")


# ---- NWS bar forecast ---------------------------------------------------------

def test_bar_forecast_shape():
    data, warning = bar_forecast_nws.build(NOW)
    assert warning == ""
    assert set(data) == {"zone", "issued", "headlines", "general_seas", "ebbs", "alerts", "raw_text"}
    assert len(data["ebbs"]) == 3
    second = data["ebbs"][1]
    assert second["strength"] == "strong" and second["current_kt"] == 5.6
    assert (second["seas_min_ft"], second["seas_max_ft"]) == (12, 14)
    assert data["general_seas"]["min_ft"] == 15
    assert any("GALE WARNING" in h for h in data["headlines"])
    assert all(a["onset"].endswith("Z") for a in data["alerts"])


def test_ebb_time_resolution():
    # Issued Sat 2:14 PM PST. "1242 AM Sunday" → Sun 00:42 PST = 08:42 UTC.
    data, _ = bar_forecast_nws.build(NOW)
    assert data["ebbs"][0]["t"] == "2026-12-20T08:42:00Z"


@pytest.mark.parametrize("hhmm,ampm,day,expect_local", [
    ("1200", "PM", "SATURDAY", "2026-12-19 12:00"),   # noon same day
    ("1205", "AM", "SUNDAY", "2026-12-20 00:05"),     # just after midnight
    ("930", "PM", "FRIDAY", "2026-12-25 21:30"),      # weekday already passed this week → next week
])
def test_resolve_time_edge_cases(hhmm, ampm, day, expect_local):
    issued_local = datetime(2026, 12, 19, 14, 14, tzinfo=PACIFIC)       # a Saturday
    t = bar_forecast_nws._resolve_time(hhmm, ampm, day, issued_local)
    assert t.astimezone(PACIFIC).strftime("%Y-%m-%d %H:%M") == expect_local


def test_bar_forecast_missing_zone_raises():
    raw = bar_forecast_nws.fetch(NOW)
    raw = copy.deepcopy(raw)
    raw["product"]["productText"] = raw["product"]["productText"].replace("PZZ210", "PZZ999")
    with pytest.raises(FetchError, match="PZZ210"):
        bar_forecast_nws.parse(raw, NOW)


def test_bar_forecast_old_warns():
    _, warning = bar_forecast_nws.parse(bar_forecast_nws.fetch(NOW), NOW + timedelta(hours=20))
    assert "issued" in warning


# ---- NDBC buoys -------------------------------------------------------------------

def test_buoys_shape_and_units():
    data, warning = waves_buoys.build(NOW)
    assert warning == ""
    clatsop, offshore = data["buoys"]
    assert clatsop["id"] == "46243" and offshore["id"] == "46029"
    assert clatsop["latest"]["wave_ft"] > 1                      # meters converted to feet
    assert clatsop["latest"]["wind_kt"] is None                  # Clatsop Spit buoy has no wind sensor
    assert offshore["latest"]["wind_kt"] is not None
    assert clatsop["spectral"]["steepness"] in ("SWELL", "AVERAGE", "STEEP", "VERY_STEEP", "VERY STEEP")
    assert clatsop["series"] == sorted(clatsop["series"], key=lambda r: r["t"])   # oldest → newest


def test_buoys_skip_missing_values():
    raw = waves_buoys.fetch(NOW)
    lines = raw["46029"]["txt"].splitlines()
    # Blank out the newest row's wave height: parser must fall back to the next row that has one.
    parts = lines[2].split()
    parts[8] = "MM"
    lines[2] = " ".join(parts)
    raw["46029"]["txt"] = "\n".join(lines)
    data, _ = waves_buoys.parse(raw, NOW)
    assert data["buoys"][1]["latest"]["wave_ft"] is not None


def test_buoys_bad_file_raises():
    raw = waves_buoys.fetch(NOW)
    raw["46243"]["txt"] = "<html>Service unavailable</html>"
    with pytest.raises(FetchError):
        waves_buoys.parse(raw, NOW)


def test_buoys_stale_warning():
    _, warning = waves_buoys.parse(waves_buoys.fetch(NOW), NOW + timedelta(hours=3))
    assert "min old" in warning


# ---- Coast Guard bar status ----------------------------------------------------

def test_uscg_shape_and_areas():
    data, warning = bar_status_uscg.build(NOW)
    assert warning == ""
    L = data["latest"]
    assert L["t"] == "2026-12-20T01:01:26Z"                     # 17:01:26 PST → UTC
    assert L["restricted"] is True
    assert "A-JETTY" in L["recreational"]
    areas = {a["area"]: a for a in L["areas"]}
    assert areas["Main Channel"]["max_ft"] == 14 and not areas["Main Channel"]["breaks"]
    assert areas["Peacock Spit"]["breaks"]


def test_uscg_history_accumulates(monkeypatch):
    raw = bar_status_uscg.fetch(NOW)
    old = {"t": "2026-12-19T21:00:00Z", "status": "Restricted", "restricted": True,
           "conditions": "earlier", "areas": []}
    too_old = {**old, "t": "2026-12-01T00:00:00Z"}
    raw["previous"] = {"schema_version": 1, "data": {"history": [too_old, old]}}
    data, _ = bar_status_uscg.parse(raw, NOW)
    times = [h["t"] for h in data["history"]]
    assert times == ["2026-12-19T21:00:00Z", "2026-12-20T01:01:26Z"]   # old kept, >7 days dropped, new added
    data2, _ = bar_status_uscg.parse({**raw, "previous": {"schema_version": 1, "data": data}}, NOW)
    assert len(data2["history"]) == 2                                 # same report not added twice


def test_uscg_missing_bar_raises():
    raw = bar_status_uscg.fetch(NOW)
    raw["xml"] = raw["xml"].replace("Cape Disappointment", "Somewhere Else")
    with pytest.raises(FetchError):
        bar_status_uscg.parse(raw, NOW)


@pytest.mark.parametrize("text,expected", [
    ("MAIN CHANNEL 4 TO 6 FEET", [("Main Channel", 4, 6, False)]),
    ("CLATSOP SPIT 8-10 FT WITH OCCASIONAL BREAKS, MIDDLE GROUNDS 2-4 FEET",
     [("Clatsop Spit", 8, 10, True), ("Middle Grounds", 2, 4, False)]),
    ("BAR IS CALM", []),
])
def test_uscg_area_variants(text, expected):
    got = [(a["area"], a["min_ft"], a["max_ft"], a["breaks"]) for a in bar_status_uscg._parse_areas(text)]
    assert got == expected
