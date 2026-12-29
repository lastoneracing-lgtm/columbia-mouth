"""Build web/fish/outlook.json: the season outlook and "expected bite" numbers.

Run once each winter (and when new forecasts come out):
    python -m tools.build_fish_outlook

Why a hand-run tool and not a scheduled source: everything here changes a few times a
year at most (forecasts, past seasons) or is known far ahead (tide predictions).
It also re-runs the accuracy test and prints it, so a yearly rebuild shows whether
the tide pattern still holds with another season of data.
"""

import json                      # write the output file
from datetime import date, datetime, timedelta

import numpy as np               # the curve fitting
import requests                  # download ODFW reports and NOAA tide predictions

from pipeline.sources import fish_buoy10_odfw as odfw   # reuse the tested ODFW PDF reader

DATA_YEARS = (2023, 2024, 2025, 2026)   # seasons with a daily ODFW report (add new ones here)
SEASON = 2027                           # the season the app should predict
TIDE_STATION = "9439040"                # NOAA Astoria (Tongue Point)
NO_HIGH = 17.8                          # hour used on days with no high tide between 5 AM and 5 PM
MIN_TRIPS = 100                         # ignore days with too few anglers to give a fair rate
OUT = "web/fish/outlook.json"

# ---- Typed in by hand from the agencies' reports. Update when new ones come out. ------------
# River-mouth forecasts, in fish. None = not released / not final.
RUNS = [
    # name,                 2026 forecast, 2026 actual, 2027 forecast
    ("Fall Chinook",            636500,      None,        None),
    ("Coho",                    358700,      None,        None),
    ("Spring Chinook",          228700,      205573,      206100),
    ("Summer Chinook",          41000,       39872,       31200),
    ("Sockeye",                 274900,      75042,       121200),
]
RUNS_NOTE = ("2027 fall Chinook and coho forecasts aren't out yet (usually late winter). "
             "2026 fall totals aren't final; the September estimate for fall Chinook was 657,000.")
# Buoy 10 season totals, BOTH states, kept fish: 2021-25 from Table 25 of the 2026 Fall Joint Staff
# Report; 2026 is ODFW's preliminary year-end harvest summary. (year, angler trips, Chinook, coho)
HISTORY = [(2021, 105865, 20789, 37031), (2022, 85975, 28748, 8953), (2023, 79802, 18630, 10136),
           (2024, 102324, 18653, 35520), (2025, 109548, 33254, 43612), (2026, 132623, 33283, 64490)]


def daily_rows(year: int) -> list[dict]:
    """One dict per day from ODFW's report: angler trips and fish hooked (kept + released).
    2024's report lists only the anglers sampled, which is fine for a per-angler rate."""
    pdf = requests.get(odfw.URL.format(year=year), timeout=60)
    pdf.raise_for_status()                                  # stop loudly if the report is missing
    days = {}
    for line in odfw._lines(pdf.content):
        m = odfw.ROW_RE.search(line)                        # same row pattern the live source uses
        if not m:
            continue
        d = date(year, odfw.MONTHS[m.group(2)], int(m.group(1)))
        v = odfw._nums(m.group(3))                          # boats, trips, kept..., released...
        if v[1] >= MIN_TRIPS and 0 <= (d - date(year, 8, 1)).days <= 60:     # Aug 1 to Sep 30
            days[d] = {"date": d, "year": year, "doy": (d - date(year, 8, 1)).days,
                       "rate": (v[2] + v[3] + v[10] + v[11]) / v[1]}          # Chinook + coho per angler
    return [days[d] for d in sorted(days)]


def high_tides(year: int) -> dict:
    """{date: clock hour of the first high tide between 5 AM and 5 PM Pacific}."""
    r = requests.get("https://api.tidesandcurrents.noaa.gov/api/prod/datagetter", timeout=60, params={
        "product": "predictions", "station": TIDE_STATION, "datum": "MLLW", "interval": "hilo",
        "begin_date": f"{year}0801", "end_date": f"{year}0930", "time_zone": "lst_ldt",
        "units": "english", "format": "json"})
    r.raise_for_status()
    out = {}
    for p in r.json()["predictions"]:
        t = datetime.fromisoformat(p["t"])
        hour = t.hour + t.minute / 60
        if p["type"] == "H" and 5 <= hour <= 17:
            out.setdefault(t.date(), hour)                  # keep the first one of the day
    return out


def waves(hour: float) -> list[float]:
    """Turn a clock hour into a smooth repeating shape (a tide cycle is 12.42 hours)."""
    a = 2 * np.pi * hour / 12.42
    return [1.0, float(np.sin(a)), float(np.cos(a))]


def detrend(rows: list[dict]) -> np.ndarray:
    """How good or bad each day was COMPARED WITH what's normal for that year, date and weekday.
    This stops "late August is better" or "weekends are busier" from being mistaken for a tide effect."""
    y = np.log(np.array([r["rate"] for r in rows]) + 0.05)
    x = (np.array([r["doy"] for r in rows]) - 30) / 30
    cols = [np.array([r["year"] == yr for r in rows]) * x ** k for yr in DATA_YEARS for k in range(4)]
    cols += [np.array([r["date"].weekday() == w for r in rows], float) for w in range(1, 7)]
    base = np.column_stack(cols)
    return y - base @ np.linalg.lstsq(base, y, rcond=None)[0]


def fit(rows, resid, tides, keep) -> np.ndarray:
    """Least-squares fit of the tide-timing curve using only the rows where keep is True."""
    X = np.array([waves(tides[r["year"]].get(r["date"], NO_HIGH)) for r in rows])
    return np.linalg.lstsq(X[keep], resid[keep], rcond=None)[0]


def backtest(rows, resid, tides) -> dict:
    """Predict each season using a tide curve learned only from the OTHER seasons."""
    years = np.array([r["year"] for r in rows])
    miss = {"recent": [], "recent_tide": []}
    for yr in DATA_YEARS:
        coef = fit(rows, resid, tides, years != yr)
        factor = lambda r: float(np.exp(coef @ waves(tides[yr].get(r["date"], NO_HIGH))))
        season = [r for r in rows if r["year"] == yr]
        for i in range(1, len(season)):
            now, past = season[i], season[max(0, i - 5):i]  # the five fishing days before
            miss["recent"].append(abs(now["rate"] - np.mean([p["rate"] for p in past])))
            guess = np.mean([p["rate"] / factor(p) for p in past]) * factor(now)
            miss["recent_tide"].append(abs(now["rate"] - guess))
    return {"avg_miss_recent": round(float(np.mean(miss["recent"])), 3),
            "avg_miss_recent_tide": round(float(np.mean(miss["recent_tide"])), 3),
            "days_tested": len(miss["recent"]),
            "mean_rate": round(float(np.mean([r["rate"] for r in rows])), 2)}


def main() -> None:
    rows = [r for yr in DATA_YEARS for r in daily_rows(yr)]
    tides = {yr: high_tides(yr) for yr in (*DATA_YEARS, SEASON)}
    resid = detrend(rows)
    coef = fit(rows, resid, tides, np.ones(len(rows), bool))   # final curve uses every season
    test = backtest(rows, resid, tides)

    days = {}                                               # the season being predicted
    d = date(SEASON, 8, 1)
    while d <= date(SEASON, 9, 30):
        doy = (d - date(SEASON, 8, 1)).days
        near = [r["rate"] for r in rows if abs(r["doy"] - doy) <= 5]   # same time of year, past seasons
        hour = tides[SEASON].get(d)
        days[d.isoformat()] = {
            "typical": round(float(np.mean(near)), 2),
            "high_h": round(hour, 2) if hour is not None else None,
            "factor": round(float(np.exp(coef @ waves(NO_HIGH if hour is None else hour))), 2)}
        d += timedelta(days=1)

    out = {"built": date.today().isoformat(), "season": SEASON, "data_years": list(DATA_YEARS),
           "test": test, "days": days,
           "runs": [{"name": n, "fc_prev": a, "actual_prev": b, "fc": c} for n, a, b, c in RUNS],
           "runs_note": RUNS_NOTE,
           "history": [{"year": y, "trips": t, "chinook": c, "coho": o} for y, t, c, o in HISTORY]}
    with open(OUT, "w") as f:
        json.dump(out, f, indent=1)
    print("accuracy test:", test)
    print("tide curve:", [round(float(c), 4) for c in coef])


if __name__ == "__main__":
    main()
