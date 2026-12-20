"""Tests for pipeline/sources/wind_forecast_nws.py using real NWS grid responses
(captured 2026-12-20 ~01:00 UTC, trimmed to the wind fields we use)."""

import copy
from datetime import datetime, timedelta, timezone

import pytest

from pipeline.core.http import FetchError
from pipeline.sources import wind_forecast_nws as src

NOW = datetime(2026, 12, 20, 1, 5, tzinfo=timezone.utc)


@pytest.fixture
def raw():
    return src.fetch(NOW)            # offline mode → reads the three fixtures


def test_shape(raw):
    data, warning = src.parse(raw, NOW)
    assert warning == ""
    assert [p["id"] for p in data["points"]] == ["mouth", "hammond", "bridge"]
    for p in data["points"]:
        assert p["hourly"][0]["t"] == "2026-12-20T01:00:00Z"        # starts at the current hour
        assert len(p["hourly"]) == src.HOURS_AHEAD + 1               # hourly, no gaps, 48 h ahead
        h = p["hourly"][0]
        assert set(h) == {"t", "speed_kt", "gust_kt", "dir_deg", "dir_from"}
        assert h["gust_kt"] is None or h["gust_kt"] >= h["speed_kt"]


def test_kmh_converted_to_knots(raw):
    raw = copy.deepcopy(raw)
    props = raw["mouth"]["properties"]
    props["windSpeed"]["values"] = [{"validTime": "2026-12-20T00:00:00+00:00/P3D", "value": 18.52}]
    data, _ = src.parse(raw, NOW)
    assert data["points"][0]["hourly"][0]["speed_kt"] == 10.0        # 18.52 km/h = 10 kt


@pytest.mark.parametrize("dur,hours", [("PT1H", 1), ("PT3H", 3), ("P1D", 24), ("P1DT6H", 30), ("P7DT7H", 175)])
def test_duration_parsing(dur, hours):
    assert src._duration_hours(dur) == hours


def test_nws_error_payload(raw):
    raw = copy.deepcopy(raw)
    raw["bridge"] = {"title": "Not Found", "detail": "Data Unavailable For Requested Point"}
    with pytest.raises(FetchError, match="Data Unavailable"):
        src.parse(raw, NOW)


def test_old_forecast_warns(raw):
    _, warning = src.parse(raw, NOW + timedelta(hours=14))
    assert "updated" in warning
