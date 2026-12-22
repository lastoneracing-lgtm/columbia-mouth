"""Tests for pipeline/sources/currents_depth_sscofs.py.

Two kinds: (1) the vertical interpolation on made-up profiles where the right answer is
known exactly, and (2) parsing a REAL SSCOFS subset (every 4th model cell/corner, 3 hours;
see tools/make_sscofs_depth_fixture.py)."""

from datetime import timedelta

import numpy as np
import pytest

from pipeline.sources import currents_depth_sscofs as src

# Layer fractions like the real model's (0 = surface, 1 = bottom), for 1 point.
SIG = np.array([0.016, 0.061, 0.127, 0.209, 0.303, 0.409, 0.525, 0.651, 0.785, 0.927])[:, None]


def profile(values):
    """(hours=1, 10 layers, points=1) array from a list of 10 layer values."""
    return np.array(values, float)[None, :, None]


def test_interpolates_between_layers():
    # Value = layer fraction × 100 → at any depth inside the layers, answer = depth/total × 100.
    vals = profile(SIG[:, 0] * 100)
    total = np.array([[20.0]])                         # 20 m of water
    got = src.at_depth(vals, SIG, total, 6.0)          # 6 m down = 0.30 of the column
    assert got[0, 0] == pytest.approx(30.0, abs=1e-6)


def test_above_top_layer_uses_top_and_below_bottom_layer_uses_bottom():
    vals = profile(range(10))
    total = np.array([[20.0]])
    assert src.at_depth(vals, SIG, total, 0.1)[0, 0] == 0      # 0.005 of column: above layer 0 center
    assert src.at_depth(vals, SIG, total, 19.5)[0, 0] == 9     # 0.975: below layer 9 center, above bottom


def test_deeper_than_water_is_nan():
    vals = profile(range(10))
    assert np.isnan(src.at_depth(vals, SIG, np.array([[3.0]]), 4.0)[0, 0])
    assert np.isnan(src.at_depth(vals, SIG, np.array([[0.0]]), 1.0)[0, 0])  # dry


@pytest.fixture
def parsed():           # function scope: conftest switches on offline mode per test
    raw = src.fetch(None)                              # offline → real fixture
    data, warning = src.parse(raw, raw["cycle"] + timedelta(hours=2))
    return raw, data, warning


def test_shape(parsed):
    _, data, warning = parsed
    assert warning == ""
    assert set(data) == {"model", "cycle", "grid", "cells", "levels", "units", "frames"}
    n = len(data["cells"]["ix"])
    assert n > 500
    assert len(data["cells"]["iy"]) == len(data["cells"]["max_depth_ft"]) == n
    assert [lv["ft"] for lv in data["levels"]][:4] == [5, 10, 15, 20]
    assert len(data["frames"]) == 3
    for f in data["frames"]:
        assert f["t"].endswith("Z")
        assert len(f["s0"]) == len(f["tf0"]) == n
        assert len(f["bottom"]["u"]) == len(f["bottom"]["v"]) == len(f["bottom"]["s"]) == len(f["bottom"]["tf"]) == n
        assert len(f["levels"]) == len(data["levels"])
        for lv, meta in zip(f["levels"], data["levels"]):
            m = len(meta["cells"])
            assert len(lv["u"]) == len(lv["v"]) == len(lv["s"]) == len(lv["tf"]) == m


def test_levels_only_list_deep_enough_cells(parsed):
    _, data, _ = parsed
    deep = data["cells"]["max_depth_ft"]
    for meta in data["levels"]:
        assert all(0 <= k < len(deep) for k in meta["cells"])
        assert all(deep[k] >= meta["ft"] - 1 for k in meta["cells"])     # (−1: rounding)
    sizes = [len(m["cells"]) for m in data["levels"]]
    assert sizes == sorted(sizes, reverse=True)                           # deeper → fewer cells


def test_values_plausible(parsed):
    _, data, _ = parsed
    for f in data["frames"]:
        for lv in [f["bottom"]] + f["levels"]:
            kt10 = np.hypot([x or 0 for x in lv["u"]], [y or 0 for y in lv["v"]])
            assert kt10.max() < 90                                        # < 9 kt
            sal = [s for s in lv["s"] if s is not None]
            assert sal and min(sal) >= 0 and max(sal) <= 36               # PSU range of fresh…ocean
            tf = [t for t in lv["tf"] if t is not None]
            assert tf and 32 <= min(tf) and max(tf) <= 80                 # °F, liquid water in our river


def test_bottom_is_saltier_than_surface(parsed):
    # Physics check on real output: salt water is heavier, so bottom ≥ surface almost everywhere.
    _, data, _ = parsed
    diffs = [b - t for f in data["frames"] for b, t in zip(f["bottom"]["s"], f["s0"])
             if b is not None and t is not None]
    assert np.median(diffs) >= 0
    assert np.mean(np.array(diffs) >= -1) > 0.95


def test_old_run_warns(parsed):
    raw, _, _ = parsed
    _, warning = src.parse(raw, raw["cycle"] + timedelta(hours=20))
    assert "h old" in warning


def test_reused_run_returns_previous(parsed):
    raw, _, _ = parsed
    prev = {"cycle": "x", "frames": []}
    data, _ = src.parse({"cycle": raw["cycle"], "reused": prev}, raw["cycle"])
    assert data is prev
