"""Tests for the weather sources added 2026-12-26: weather_now_kast, weather_forecast_nws,
uv_epa (real saved responses) and sun_moon (calculated; checked against known almanac values)."""

from datetime import datetime, timedelta, timezone

import pytest

from pipeline.core.http import FetchError
from pipeline.sources import sun_moon, uv_epa, weather_forecast_nws, weather_now_kast

NOW = datetime(2026, 12, 26, 19, 30, tzinfo=timezone.utc)   # ~1 h after the fixtures were captured


# --- weather_now_kast (real NWS observations, 2026-12-25 17:15Z → 2026-12-26 18:20Z) ---

def test_kast_latest():
    data, warning = weather_now_kast.parse(weather_now_kast.fetch(NOW), NOW)
    L = data["latest"]
    assert warning == ""
    assert L["t"] == "2026-12-26T18:20:00Z"
    assert L["text"] == "Light Rain and Fog/Mist"
    assert L["temp_f"] == 46.4 and L["dewpoint_f"] == 42.8 and L["humidity_pct"] == 87
    assert L["feels_like_f"] == pytest.approx(40.4, abs=0.1)         # wind chill
    assert L["pressure_hpa"] == pytest.approx(1004.1, abs=0.05)
    assert L["pressure_inhg"] == pytest.approx(29.65, abs=0.005)
    assert L["visibility_mi"] == 6.0
    assert L["clouds"][0] == {"cover": "few", "base_ft": 2400}


def test_kast_pressure_trend():
    data, _ = weather_now_kast.parse(weather_now_kast.fetch(NOW), NOW)
    L = data["latest"]
    # A storm went through: down 11 hPa over 24 h, recovering fast in the last 3 h.
    assert L["pressure_change_3h_hpa"] == pytest.approx(3.4, abs=0.05)
    assert L["pressure_change_24h_hpa"] == pytest.approx(-11.2, abs=0.05)
    assert L["pressure_trend"] == "rising fast"
    ts = [p["t"] for p in data["pressure_series"]]
    assert ts == sorted(ts) and len(ts) > 100


def test_kast_trend_words():
    def raw(p_then, p_now):
        mk = lambda t, p: {"properties": {"timestamp": t, "temperature": {"value": 5}, "barometricPressure": {"value": p * 100}}}
        return {"features": [mk("2026-12-26T15:00:00+00:00", p_then), mk("2026-12-26T18:00:00+00:00", p_now)]}
    trend = lambda a, b: weather_now_kast.parse(raw(a, b), NOW)[0]["latest"]["pressure_trend"]
    assert trend(1010, 1010.5) == "steady"
    assert trend(1010, 1008) == "falling"
    assert trend(1010, 1006) == "falling fast"
    assert trend(1010, 1012) == "rising"


def test_kast_old_and_empty():
    _, warning = weather_now_kast.parse(weather_now_kast.fetch(NOW), NOW + timedelta(hours=5))
    assert "h old" in warning
    with pytest.raises(FetchError):
        weather_now_kast.parse({"features": []}, NOW)


# --- weather_forecast_nws (real grid + text forecast for PQR 79,144, 2026-12-26) ---

def test_forecast_hourly_and_periods():
    data, warning = weather_forecast_nws.parse(weather_forecast_nws.fetch(NOW), NOW)
    assert warning == ""
    h = data["hourly"]
    assert h[0]["t"] == "2026-12-26T19:00:00Z"
    assert len(h) >= 48
    assert h[0]["temp_f"] == 47.0 and h[0]["rain_chance_pct"] == 74 and h[0]["sky_pct"] == 83
    assert h[0]["weather"] == "likely light rain showers; slight chance of thunderstorms"
    assert all(x["t"] < y["t"] for x, y in zip(h, h[1:]))
    assert data["periods"][0]["name"] == "Today"
    assert data["periods"][0]["short"] == "Showers And Thunderstorms Likely"
    assert len(data["periods"]) == 14
    assert data["rain_blocks"][0] == {"t": "2026-12-26T18:00:00Z", "hours": 6, "in": 0.12}


def test_forecast_bad_response():
    with pytest.raises(FetchError):
        weather_forecast_nws.parse({"grid": {"properties": {}}, "text": {"properties": {}}}, NOW)


# --- uv_epa (real EPA responses for ZIP 97103, 2026-12-26) ---

def test_uv():
    data, warning = uv_epa.parse(uv_epa.fetch(NOW), NOW)
    assert warning == ""
    assert data["date"] == "2026-12-26" and data["uv_index"] == 0 and data["category"] == "Low"
    assert data["peak_uv"] == 1 and data["peak_t"] == "2026-12-26T19:00:00Z"     # 11 AM PST = 19Z
    assert data["hourly"][0]["t"] == "2026-12-26T15:00:00Z"                       # 7 AM PST
    assert [uv_epa.category(x) for x in (0, 3, 6, 8, 11)] == ["Low", "Moderate", "High", "Very high", "Extreme"]


def test_uv_stale_day_warns():
    _, warning = uv_epa.parse(uv_epa.fetch(NOW), NOW + timedelta(days=2))
    assert "not today" in warning


# --- sun_moon (calculated) ---

def test_sun_moon_known_values():
    data, warning = sun_moon.build(NOW)
    d0 = data["days"][0]
    assert warning == "" and d0["date"] == "2026-12-26" and len(data["days"]) == 8
    # Almanac check, Astoria area on Dec 26: sunrise ~7:57 AM PST, sunset ~4:35 PM PST (±3 min).
    sr = datetime.fromisoformat(d0["sunrise"].replace("Z", "+00:00"))
    ss = datetime.fromisoformat(d0["sunset"].replace("Z", "+00:00"))
    assert abs((sr - datetime(2026, 12, 26, 15, 57, tzinfo=timezone.utc)).total_seconds()) < 180
    assert abs((ss - datetime(2027, 12, 27, 0, 35, tzinfo=timezone.utc).replace(year=2026)).total_seconds()) < 180
    assert d0["first_light"] < d0["sunrise"] < d0["sunset"] < d0["last_light"]
    # Full moon was Dec 24 2026, so Dec 26 is a waning gibbous, mostly lit.
    assert d0["moon_phase"] == "Waning gibbous" and 80 <= d0["moon_pct_lit"] <= 95 and not d0["moon_waxing"]
    assert data["next_new_moon"] < data["next_full_moon"]


def test_solunar_periods_shape():
    data, _ = sun_moon.build(NOW)
    for day in data["days"]:
        for p in day["solunar"]:
            hours = (datetime.fromisoformat(p["end"][:-1]) - datetime.fromisoformat(p["start"][:-1])).total_seconds() / 3600
            assert (p["kind"], hours) in {("major", 2.0), ("minor", 1.0)}


@pytest.mark.parametrize("pct,waxing,name", [(0.5, True, "New moon"), (99.5, False, "Full moon"), (50, True, "First quarter"),
                                             (50, False, "Last quarter"), (20, True, "Waxing crescent"), (70, False, "Waning gibbous")])
def test_phase_names(pct, waxing, name):
    assert sun_moon.phase_name(pct, waxing) == name
