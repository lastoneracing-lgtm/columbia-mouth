"""TEMPORARY: generates synthetic NOAA CO-OPS sample responses for station 9439040.

Why this exists: Claude's workspace couldn't reach api.tidesandcurrents.noaa.gov
when the project started, so tests use made-up data in NOAA's exact JSON format.
Delete this script and replace the three coops_9439040_*.json files with real
captured responses once that domain is reachable (see docs/ROADMAP.md).

Run:  python tests/fixtures/make_synthetic_coops.py
"""

import json
import math
from datetime import datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).parent
NOW = datetime(2026, 12, 19, 23, 30, tzinfo=timezone.utc)  # must match config.FIXTURE_NOW


def tide(t: datetime) -> float:
    """Rough Astoria-like mixed tide (feet MLLW) from three main tidal constituents."""
    h = (t - datetime(2026, 1, 1, tzinfo=timezone.utc)).total_seconds() / 3600
    return (4.4
            + 3.3 * math.cos(2 * math.pi * h / 12.42)          # M2, principal lunar semidiurnal
            + 1.4 * math.cos(2 * math.pi * h / 23.93 + 1.0)    # K1, lunisolar diurnal
            + 0.9 * math.cos(2 * math.pi * h / 25.82 + 2.0))   # O1, lunar diurnal


def fmt(t: datetime) -> str:
    return t.strftime("%Y-%m-%d %H:%M")   # CO-OPS GMT time format


meta = {"id": "9439040", "name": "Astoria", "lat": "46.2073", "lon": "-123.7683"}

# Observed: last 24 h at 6-min steps, latest reading 6 min before NOW,
# running 0.4 ft above prediction (typical winter high-flow residual), one gap.
obs, t = [], NOW - timedelta(hours=24)
while t <= NOW - timedelta(minutes=6):
    v = "" if t == NOW - timedelta(hours=10) else f"{tide(t) + 0.4 + 0.03 * math.sin(t.minute):.3f}"
    obs.append({"t": fmt(t), "v": v, "s": "0.010", "f": "0,0,0,0", "q": "p"})
    t += timedelta(minutes=6)
(HERE / "coops_9439040_water_level.json").write_text(json.dumps({"metadata": meta, "data": obs}, indent=1))

# Predictions: -24 h .. +48 h at 6-min steps.
pred, t = [], NOW - timedelta(hours=24)
while t <= NOW + timedelta(hours=48):
    pred.append({"t": fmt(t), "v": f"{tide(t):.3f}"})
    t += timedelta(minutes=6)
(HERE / "coops_9439040_predictions.json").write_text(json.dumps({"predictions": pred}, indent=1))

# High/low: local extrema of the same curve, NOW .. +96 h, 1-min resolution.
hilo, t, step = [], NOW, timedelta(minutes=1)
while t <= NOW + timedelta(hours=96):
    a, b, c = tide(t - step), tide(t), tide(t + step)
    if b > a and b >= c:
        hilo.append({"t": fmt(t), "v": f"{b:.3f}", "type": "H"})
    elif b < a and b <= c:
        hilo.append({"t": fmt(t), "v": f"{b:.3f}", "type": "L"})
    t += step
(HERE / "coops_9439040_hilo.json").write_text(json.dumps({"predictions": hilo}, indent=1))
print(f"wrote 3 fixtures: {len(obs)} obs, {len(pred)} predictions, {len(hilo)} hi/lo")
