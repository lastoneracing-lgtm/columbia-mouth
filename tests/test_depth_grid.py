"""Sanity checks on the committed depth grid (web/depth/), built by tools/build_depth_grid.py.
Guards against a broken rebuild or a corrupted file getting published."""

import json

import numpy as np
from PIL import Image

from pipeline import config

DEPTH_DIR = config.REPO_ROOT / "web" / "depth"


def _load():
    meta = json.loads((DEPTH_DIR / "depth.json").read_text())
    px = np.array(Image.open(DEPTH_DIR / "depth.png").convert("RGBA")).astype(int)
    depth_m = np.where(px[..., 3] > 0, (px[..., 0] * 256 + px[..., 1]) / 100 - 20, np.nan)
    return meta, depth_m


def test_png_matches_metadata():
    meta, depth = _load()
    assert depth.shape == (meta["grid"]["ny"], meta["grid"]["nx"])
    assert meta["encoding"]["datum"].startswith("depth below MLLW")


def test_depths_plausible():
    _, depth = _load()
    water = depth[~np.isnan(depth)]
    assert 0.3 < water.size / depth.size < 0.95            # mix of water and land
    assert 15 < np.nanmax(depth) < 80                       # mouth channel ~17 m dredged, deeper holes ok
    assert np.nanmin(depth) >= -4.01                        # "land" cutoff applied


def test_bar_channel_is_deep():
    # Between the jetties the dredged channel is ~55 ft (~17 m). Somewhere near there must be >15 m.
    meta, depth = _load()
    g = meta["grid"]
    r0, r1 = int((g["north"] - 46.27) / g["dlat"]), int((g["north"] - 46.24) / g["dlat"])
    c0, c1 = int((-124.08 - g["west"]) / g["dlon"]), int((-124.03 - g["west"]) / g["dlon"])
    assert np.nanmax(depth[r0:r1, c0:c1]) > 15


# ---- the wide base-map grid (depth_outer.png, 100 m, added 2026-12-29) ----

def test_outer_grid_matches_metadata_and_covers_inner():
    meta = json.loads((DEPTH_DIR / "depth_outer.json").read_text())
    px = np.array(Image.open(DEPTH_DIR / "depth_outer.png").convert("RGBA")).astype(int)
    g, inner = meta["grid"], json.loads((DEPTH_DIR / "depth.json").read_text())["grid"]
    assert px.shape[:2] == (g["ny"], g["nx"])
    # the wide grid must fully contain the detailed one (the app draws the detailed one on top)
    assert g["west"] <= inner["west"] and g["north"] >= inner["north"]
    assert g["west"] + g["nx"] * g["dlon"] >= inner["west"] + inner["nx"] * inner["dlon"]
    assert g["north"] - g["ny"] * g["dlat"] <= inner["north"] - inner["ny"] * inner["dlat"]
    # the app's scroll limits (MAP_BOX in web/app/js/map.js) are this box: keep them in sync
    js = (config.REPO_ROOT / "web" / "app" / "js" / "map.js").read_text()
    assert f'west: {g["west"]}' in js and f'north: {g["north"]}' in js


def test_outer_grid_has_ocean_and_land():
    px = np.array(Image.open(DEPTH_DIR / "depth_outer.png").convert("RGBA")).astype(int)
    water = px[..., 3] > 0
    assert 0.25 < water.mean() < 0.75
    assert water[:, :20].mean() > 0.95                       # west edge is open ocean
