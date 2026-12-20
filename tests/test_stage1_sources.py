"""Tests for Stage 1 sources: Cape Disappointment, Hammond, Port Westward flow, Bonneville."""

import json
from datetime import timedelta

import pytest

from pipeline import config
from pipeline.core.http import FetchError
from pipeline.sources import (flow_bonneville, flow_port_westward, tides_cape_disappointment,
                              tides_hammond)


# ---- Cape Disappointment (same shape as Astoria) ----------------------------

def test_cape_disappointment_shape(fixture_now):
    data, warning = tides_cape_disappointment.build(fixture_now)
    assert warning == ""
    assert data["station"]["id"] == "9440581"
    assert set(data["latest"]) == {"t", "level", "predicted", "residual", "trend", "trend_ft_per_hr"}
    assert data["observed"] and data["predicted"] and data["next_events"]


# ---- Hammond (prediction-only shape) ---------------------------------------

def test_hammond_prediction_only_shape(fixture_now):
    data, warning = tides_hammond.build(fixture_now)
    assert warning == ""
    assert set(data) == {"station", "datum", "units", "now", "next_events", "predicted"}
    assert "observed" not in data                         # no live gauge at Hammond
    assert data["now"]["trend"] in ("rising", "falling", "steady")
    # "now" must be the prediction nearest the fixture time 00:18 (6-min grid → 00:18)
    assert data["now"]["t"] == "2026-12-20T00:18:00Z"


# ---- Port Westward flow (USGS) ----------------------------------------------

def test_port_westward_shape(fixture_now):
    data, warning = flow_port_westward.build(fixture_now)
    assert warning == ""
    assert set(data) == {"station", "units", "latest", "net_flow", "tidally_filtered",
                         "turbidity", "flow_series"}
    assert data["latest"]["direction"] in ("downstream", "upstream")
    assert isinstance(data["latest"]["cfs"], int)
    # 24.84-h average of a pure tidal wave around 175,000 should land near 175,000
    assert data["net_flow"]["cfs"] == pytest.approx(175_000, rel=0.03)
    assert data["tidally_filtered"] is not None and data["turbidity"] is not None


def test_port_westward_optional_parts_can_be_missing(fixture_now, monkeypatch):
    # Turbidity sensor down and filtered flow not posted yet: still publish flow.
    real = flow_port_westward.fetch(fixture_now)
    monkeypatch.setattr(flow_port_westward, "fetch",
                        lambda now: {**real, "filtered": [], "turbidity": []})
    data, _ = flow_port_westward.build(fixture_now)
    assert data["tidally_filtered"] is None and data["turbidity"] is None
    assert data["latest"]["cfs"]


def test_port_westward_gaps_disable_net_flow(fixture_now):
    raw = flow_port_westward.fetch(fixture_now)
    raw["flow"] = raw["flow"][::2]                      # lose half the readings
    data, _ = flow_port_westward.parse(raw, fixture_now)
    assert data["net_flow"] is None                     # don't publish an untrustworthy average


def test_port_westward_api_error(fixture_now, monkeypatch):
    monkeypatch.setattr(flow_port_westward, "get_json",
                        lambda *a, **k: {"code": "InvalidParameterValue", "description": "bad"})
    with pytest.raises(FetchError, match="bad"):
        flow_port_westward.build(fixture_now)


def test_port_westward_old_data_warns(fixture_now):
    raw = flow_port_westward.fetch(fixture_now)
    _, warning = flow_port_westward.parse(raw, fixture_now + timedelta(hours=6))
    assert "h old" in warning


# ---- Bonneville (DART CSV) --------------------------------------------------

def test_bonneville_shape(fixture_now):
    data, warning = flow_bonneville.build(fixture_now)
    assert warning == ""
    assert data["latest"]["cfs"] > 20_000                 # kcfs converted to cfs
    assert len(data["daily"]) >= 7
    assert data["daily"] == sorted(data["daily"], key=lambda r: r["date"])


def test_bonneville_skips_NA_and_notes(fixture_now):
    raw = (config.FIXTURES_DIR / "dart_bon_outflow.csv").read_text()
    assert "NA" in raw and "Notes:" in raw                # the real file has both
    data, _ = flow_bonneville.parse(raw, fixture_now)
    assert all(isinstance(r["cfs"], int) for r in data["daily"])


def test_bonneville_empty_raises(fixture_now):
    with pytest.raises(FetchError):
        flow_bonneville.parse("year,mm-dd,location\nNotes:\n", fixture_now)
