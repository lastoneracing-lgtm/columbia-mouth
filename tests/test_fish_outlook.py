"""Checks web/fish/outlook.json (built by tools/build_fish_outlook.py) so a bad rebuild
can't reach the app: full season, sensible numbers, and the tide estimate still beating
the simple "last few days" average."""

import json
from datetime import date, timedelta
from pathlib import Path

OUTLOOK = json.loads((Path(__file__).parents[1] / "web" / "fish" / "outlook.json").read_text())


def test_every_day_of_the_season():
    y = OUTLOOK["season"]
    want = [(date(y, 8, 1) + timedelta(n)).isoformat() for n in range(61)]     # Aug 1 to Sep 30
    assert list(OUTLOOK["days"]) == want
    for d in OUTLOOK["days"].values():
        assert 0 < d["typical"] < 4                       # fish per angler
        assert 0.6 < d["factor"] < 1.5                    # tide timing is a nudge, not a multiplier of 3
        assert d["high_h"] is None or 5 <= d["high_h"] <= 17


def test_tide_estimate_still_helps():
    t = OUTLOOK["test"]                                   # if this fails after a rebuild, drop the tide factor
    assert t["days_tested"] > 150
    assert t["avg_miss_recent_tide"] < t["avg_miss_recent"]


def test_runs_and_history():
    assert {r["name"] for r in OUTLOOK["runs"]} >= {"Fall Chinook", "Coho"}
    assert OUTLOOK["history"][-1]["year"] == OUTLOOK["season"] - 1
