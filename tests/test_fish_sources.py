"""Tests for Stage 6 fish sources, using real files: ODFW Buoy 10 PDFs (2025, 2026) and
DART Bonneville daily counts (captured 2026-12-20)."""

from datetime import date, datetime, timezone

import pytest

from pipeline import config
from pipeline.core.http import FetchError
from pipeline.sources import fish_bonneville_dart as dart
from pipeline.sources import fish_buoy10_odfw as odfw

NOW = datetime(2026, 12, 20, 2, 30, tzinfo=timezone.utc)


# ---- ODFW Buoy 10 --------------------------------------------------------------

def test_odfw_2026_shape_and_totals():
    data, warning = odfw.build(NOW)
    assert warning == ""                                   # every week's days add up to ODFW's Total row
    s = data["season"]
    assert s["year"] == 2026 and s["status"] == "season complete"
    assert s["first_day"] == "2026-08-01"
    assert s["chinook_kept"] > 10_000 and s["coho_kept"] > 10_000
    assert len(data["weeks"]) >= 8
    day = data["days"][0]
    assert day == {**day, "date": "2026-08-01", "boats": 453, "trips": 1589, "chinook_kept": 404, "coho_kept": 226}


def test_odfw_2025_unicode_hyphen_dates():
    # The 2025 PDF writes dates with a Unicode hyphen (1‐Aug) and spans 4 pages.
    now = datetime(2025, 12, 1, tzinfo=timezone.utc)
    data, warning = odfw.build(now)
    assert data["season"]["year"] == 2025 and warning == ""
    assert data["days"][0]["date"] == "2025-08-01"


def test_odfw_falls_back_to_last_year(monkeypatch):
    # In January the new season's PDF doesn't exist yet: use last year's.
    real = odfw.get_bytes
    def fake(url, params, fixture):
        if "2027" in url:
            raise FetchError("request failed after 1 attempt(s): ... 404")
        return real(url, params, fixture=fixture)
    monkeypatch.setattr(odfw, "get_bytes", fake)
    raw = odfw.fetch(datetime(2027, 1, 15, tzinfo=timezone.utc))
    assert raw["year"] == 2026


def test_odfw_weekly_mismatch_warns(monkeypatch):
    raw = odfw.fetch(NOW)
    real_lines = odfw._lines
    def tampered(pdf):
        lines = real_lines(pdf)
        return [ln.replace("1-Aug 453 1,589 404 226 0 630", "1-Aug 453 1,589 404 226 0 999", 1) for ln in lines]
    monkeypatch.setattr(odfw, "_lines", tampered)
    _, warning = odfw.parse(raw, NOW)
    assert "don't add up" in warning


def test_odfw_wrong_pdf_raises(monkeypatch):
    monkeypatch.setattr(odfw, "_lines", lambda pdf: ["Some other report", "nothing here"])
    with pytest.raises(FetchError):
        odfw.parse({"year": 2026, "pdf": b""}, NOW)


# ---- DART Bonneville ------------------------------------------------------------

def test_dart_shape_and_compare():
    data, warning = dart.build(NOW)
    assert warning == ""
    assert data["newest_date"] <= "2026-12-19"
    assert data["days"] == sorted(data["days"], key=lambda r: r["date"])
    for sp in ("chinook", "chinook_jack", "coho", "steelhead"):
        c = data["compare"][sp]
        assert c["this_year"] >= 0 and c["last_year"] >= 0
    assert set(data["days"][-1]) >= {"date", "chinook", "coho", "steelhead", "temp_f"}


def test_dart_window_crosses_new_year():
    a, b = dart._window(datetime(2027, 1, 10, tzinfo=timezone.utc), 0)
    assert a.year == 2026 and b == date(2027, 1, 9)
    a2, b2 = dart._window(datetime(2027, 1, 10, tzinfo=timezone.utc), 1)
    assert (a2.year, b2.year) == (2025, 2026)


def test_dart_notes_only_raises():
    with pytest.raises(FetchError):
        dart.parse({"this_year": "Notes: nothing", "last_year": "Notes"}, NOW)
