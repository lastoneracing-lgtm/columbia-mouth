"""Tests for pipeline/sources/tides_astoria.py using saved NOAA samples."""

from datetime import timedelta

import pytest

from pipeline.core.http import FetchError
from pipeline.sources import tides_astoria as src


def raw_from_fixtures(load_fixture):
    """The three raw responses, exactly as fetch() would return them."""
    return {
        "observed": load_fixture("coops_9439040_water_level.json"),
        "predicted": load_fixture("coops_9439040_predictions.json"),
        "hilo": load_fixture("coops_9439040_hilo.json"),
    }


def test_build_produces_documented_shape(fixture_now):
    # build() goes through fetch() → get_json() → fixtures, the same path the live run takes.
    data, warning = src.build(fixture_now)
    assert warning == ""
    assert set(data) == {"station", "datum", "units", "latest", "next_events", "observed", "predicted"}
    latest = data["latest"]
    assert set(latest) == {"t", "level", "predicted", "residual", "trend", "trend_ft_per_hr"}
    assert latest["t"].endswith("Z")                                  # UTC format rule
    assert latest["trend"] in ("rising", "falling", "steady")
    # residual must equal observed − predicted
    assert latest["residual"] == pytest.approx(latest["level"] - latest["predicted"], abs=0.011)


def test_blank_readings_are_skipped(fixture_now, load_fixture):
    raw = raw_from_fixtures(load_fixture)
    blanks = sum(1 for r in raw["observed"]["data"] if r["v"] == "")
    assert blanks >= 1                                              # fixture includes a gap on purpose
    data, _ = src.parse(raw, fixture_now)
    assert len(data["observed"]) == len(raw["observed"]["data"]) - blanks


def test_next_events_are_future_and_limited(fixture_now):
    data, _ = src.build(fixture_now)
    assert 1 <= len(data["next_events"]) <= 6
    assert all(e["t"] > "2026-12-19T23:30:00Z" for e in data["next_events"])
    assert all(e["type"] in ("H", "L") for e in data["next_events"])


def test_api_error_payload_raises(fixture_now, load_fixture):
    raw = raw_from_fixtures(load_fixture)
    raw["observed"] = {"error": {"message": "No data was found."}}   # how NOAA reports errors
    with pytest.raises(FetchError, match="No data was found"):
        src.parse(raw, fixture_now)


def test_implausible_level_raises(fixture_now, load_fixture):
    raw = raw_from_fixtures(load_fixture)
    raw["observed"]["data"][-1]["v"] = "99.0"                        # sensor garbage
    with pytest.raises(FetchError, match="implausible"):
        src.parse(raw, fixture_now)


def test_old_data_gives_warning(fixture_now, load_fixture):
    raw = raw_from_fixtures(load_fixture)
    data, warning = src.parse(raw, fixture_now + timedelta(hours=3))  # pretend 3 h later
    assert "min old" in warning
    assert data["latest"]["level"] is not None                       # still publishes the data
