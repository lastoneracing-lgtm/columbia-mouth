"""Tests for pipeline/sources/currents_sscofs.py using a real SSCOFS subset
(every 4th model cell in our box, 3 forecast hours). See tools/make_sscofs_fixture.py."""

from datetime import timedelta

import numpy as np
import pytest

from pipeline.core.http import FetchError
from pipeline.sources import currents_sscofs as src


@pytest.fixture
def raw():
    return src.fetch(None)                 # offline mode → fixture; "now" unused offline


def test_shape(raw):
    now = raw["cycle"] + timedelta(hours=2)
    data, warning = src.parse(raw, now)
    assert warning == ""
    assert set(data) == {"model", "cycle", "grid", "cells", "units", "frames"}
    n = len(data["cells"]["ix"])
    assert n > 500                                                   # plenty of water cells
    assert all(len(data["cells"][k]) == n for k in ("iy", "depth_m", "seaward_deg"))
    assert len(data["frames"]) == 3
    for f in data["frames"]:
        assert len(f["u"]) == len(f["v"]) == len(f["z"]) == n
        assert f["t"].endswith("Z")


def test_cells_inside_grid(raw):
    data, _ = src.parse(raw, raw["cycle"])
    g = data["grid"]
    assert max(data["cells"]["ix"]) < g["nx"] and max(data["cells"]["iy"]) < g["ny"]
    assert min(data["cells"]["ix"]) >= 0 and min(data["cells"]["iy"]) >= 0


def test_speeds_plausible(raw):
    data, _ = src.parse(raw, raw["cycle"])
    for f in data["frames"]:
        spd = np.hypot([x or 0 for x in f["u"]], [y or 0 for y in f["v"]])   # cm/s
        assert spd.max() < 450                                     # < ~9 kt; Columbia max ebb ~7 kt


def test_seaward_axis_points_west_in_main_channel(raw):
    # Cells in the main channel between the jetties should have a seaward axis pointing roughly west.
    data, _ = src.parse(raw, raw["cycle"])
    g = data["grid"]
    lons = [g["west"] + (i + 0.5) * g["dlon"] for i in data["cells"]["ix"]]
    lats = [g["south"] + (j + 0.5) * g["dlat"] for j in data["cells"]["iy"]]
    ch = [a for a, lo, la in zip(data["cells"]["seaward_deg"], lons, lats)
          if -124.07 < lo < -124.0 and 46.24 < la < 46.27]
    assert ch, "no main-channel cells found"
    westish = [a for a in ch if 200 <= a <= 340]
    assert len(westish) / len(ch) > 0.8


def test_old_run_warns(raw):
    _, warning = src.parse(raw, raw["cycle"] + timedelta(hours=20))
    assert "h old" in warning


def test_reused_run_returns_previous(raw):
    prev = {"cycle": "x", "frames": []}
    data, _ = src.parse({"cycle": raw["cycle"], "reused": prev}, raw["cycle"])
    assert data is prev


def test_coarse_groups_merge_ocean_3x3():
    # Synthetic: every square of the v2 grid is water. Ocean squares (west of the old box) must merge into
    # 3x3 blocks stored at their center; the old fishing box must stay at full 300 m detail.
    nx, ny = src.NX, src.NY
    water = np.arange(nx * ny)
    out, size, member, group = src.coarse_groups(water, nx)
    iy, ix = np.divmod(out, nx)
    assert set(size.tolist()) == {1, 3}
    assert np.all(ix[size == 3] % 3 == 1) and np.all(iy[size == 3] % 3 == 1)        # block centers
    assert len(out) == len(np.unique(out)) and np.all(np.diff(out) > 0)               # sorted, no duplicates
    fine = size == 1
    old = (ix >= src.OLD_IX0) & (ix < src.OLD_IX0 + src.OLD_NX) & (iy >= src.OLD_IY0) & (iy < src.OLD_IY0 + src.OLD_NY)
    assert np.all(fine[old])                                                           # fishing area untouched
    assert np.bincount(group, minlength=len(out))[size == 3].max() == 9                # 9 squares per full block
    # averaging works and ignores NaN
    vals = np.ones((2, len(water))); vals[0, 0] = np.nan
    avg = src.apply_groups(vals, member, group, len(out))
    assert np.allclose(avg, 1.0)


def test_box_keeps_old_squares_in_place():
    # Old v1 square (0,0) sat at -124.12, 46.15. It must still start exactly there in the v2 grid.
    assert abs(src.BOX["west"] + src.OLD_IX0 * src.DLON - (-124.12)) < 1e-6
    assert abs(src.BOX["south"] + src.OLD_IY0 * src.DLAT - 46.15) < 1e-6
    assert int(np.ceil((src.BOX["east"] - src.BOX["west"]) / src.DLON)) == src.NX
