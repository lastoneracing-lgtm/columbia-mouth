"""Tests for pipeline/sources/water_temp_mott_basin.py, using a real saved ERDDAP response
(SATURN-04, 2026-12-18 00:18Z → 2026-12-20 00:18Z, one reading per 15 min)."""

from datetime import datetime, timedelta, timezone

import pytest

from pipeline.core.http import FetchError
from pipeline.sources import water_temp_mott_basin as src

NOW = datetime(2026, 12, 20, 0, 18, tzinfo=timezone.utc)


def test_parses_real_fixture():
    data, warning = src.parse(src.fetch(NOW), NOW)
    assert warning == ""
    assert data["station"] == "SATURN-04"
    assert data["lat"] == pytest.approx(46.2036, abs=1e-3) and data["lon"] == pytest.approx(-123.7586, abs=1e-3)
    assert data["depth_ft"] == pytest.approx(1.0, abs=0.1)             # 30 cm sensor
    assert len(data["series"]) == 34
    assert data["latest"]["t"] == "2026-12-19T23:56:51Z"
    assert data["latest"]["temp_f"] == pytest.approx(47.8, abs=0.05)   # 8.7803 °C
    assert data["latest"]["salinity"] == pytest.approx(0.9, abs=0.05)
    assert data["min_f"] <= data["latest"]["temp_f"] <= data["max_f"]
    ts = [x["t"] for x in data["series"]]
    assert ts == sorted(ts)


def test_drops_bad_qc_and_glitches():
    raw = ("time,latitude,longitude,depth2,temperature,temperature_qc,salinity,salinity_qc\n"
           "UTC,degrees_north,degrees_east,cm,degree_C,,1,\n"
           "2026-12-19T22:00:00Z,46.2,-123.76,30.0,8.0,2,1.0,2\n"
           "2026-12-19T22:15:00Z,46.2,-123.76,30.0,1731.0,2,1.0,2\n"   # glitch value
           "2026-12-19T22:30:00Z,46.2,-123.76,30.0,9.0,4,1.0,2\n"      # flagged bad
           "2026-12-19T22:45:00Z,46.2,-123.76,30.0,8.5,1,NaN,9\n")     # salinity missing
    data, _ = src.parse(raw, NOW)
    assert [x["temp_f"] for x in data["series"]] == [46.4, 47.3]
    assert data["series"][-1]["salinity"] is None


def test_old_reading_warns():
    _, warning = src.parse(src.fetch(NOW), NOW + timedelta(hours=20))
    assert "h old" in warning


def test_garbage_raises():
    with pytest.raises(FetchError):
        src.parse("<html>error</html>", NOW)
