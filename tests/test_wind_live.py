"""Tests for pipeline/sources/wind_live.py using a real Synoptic response (captured 2026-12-20)."""

import copy
from datetime import datetime, timedelta, timezone

import pytest

from pipeline import config
from pipeline.core.http import FetchError
from pipeline.sources import wind_live as src

# The real fixture's newest observations are ~00:55 UTC; use a "now" just after that.
NOW = datetime(2026, 12, 20, 1, 0, tzinfo=timezone.utc)


@pytest.fixture
def raw(load_fixture):
    return load_fixture("synoptic_wind_timeseries.json")


def test_shape_and_station_order(raw):
    data, warning = src.parse(raw, NOW)
    assert data["units"] == "kt"
    assert [s["id"] for s in data["stations"]] == [c["id"] for c in src.STATIONS]   # config order
    for s in data["stations"]:
        assert set(s) >= {"id", "name", "short", "primary", "note", "latest", "age_min", "series", "stale"}
    cape = data["stations"][0]
    assert cape["id"] == "82SW1" and cape["latest"] is not None
    assert set(cape["latest"]) == {"t", "speed_kt", "gust_kt", "dir_deg", "dir_from"}


def test_station_without_gust_sensor(raw):
    # KAST (airport) has no gust field in the real response: gust should be None, not a crash.
    data, _ = src.parse(raw, NOW)
    kast = next(s for s in data["stations"] if s["id"] == "KAST")
    assert kast["latest"]["gust_kt"] is None
    assert kast["latest"]["speed_kt"] is not None


def test_missing_primary_station_gives_warning(raw):
    raw = copy.deepcopy(raw)
    raw["STATION"] = [s for s in raw["STATION"] if s["STID"] != "ODT76"]   # bridge sensor offline
    data, warning = src.parse(raw, NOW)
    assert "Megler" in warning
    bridge = next(s for s in data["stations"] if s["id"] == "ODT76")
    assert bridge["latest"] is None and bridge["stale"]


def test_old_hads_data_is_stale(raw):
    data, warning = src.parse(raw, NOW + timedelta(hours=3))
    cape = data["stations"][0]
    assert cape["stale"] and "Cape D" in warning


def test_api_error_message_surfaces(raw):
    bad = {"SUMMARY": {"RESPONSE_CODE": -1, "RESPONSE_MESSAGE": "Invalid token."}}
    with pytest.raises(FetchError, match="Invalid token"):
        src.parse(bad, NOW)


def test_glitch_values_are_dropped(raw):
    raw = copy.deepcopy(raw)
    st = next(s for s in raw["STATION"] if s["STID"] == "82SW1")
    st["OBSERVATIONS"]["wind_speed_set_1"][-1] = 999.0                     # sensor glitch
    data, _ = src.parse(raw, NOW)
    assert all(p["s"] < 120 for p in data["stations"][0]["series"])


def test_cardinal():
    assert src.cardinal(0) == "N" and src.cardinal(315) == "NW" and src.cardinal(359) == "N"
    assert src.cardinal(None) is None


def test_fixture_contains_no_secret():
    text = (config.FIXTURES_DIR / "synoptic_wind_timeseries.json").read_text()
    assert "token=" not in text.lower()


def test_zero_gust_treated_as_missing(raw):
    # HADS stations send gust 0.0 alongside real wind; that's "no gust data", not calm gusts.
    data, _ = src.parse(raw, NOW)
    for s in data["stations"]:
        for p in s["series"]:
            assert p["g"] is None or p["g"] >= p["s"]
