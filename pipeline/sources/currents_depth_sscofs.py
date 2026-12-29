"""Source: NOAA SSCOFS model: currents, salinity and water temperature BELOW the surface (5-ft steps + bottom).

Same NOAA model and files as `currents_sscofs` (read that module's docstring first),
but here we read all 10 of the model's vertical layers instead of just the top one,
plus salinity (how salty the water is) and water temperature, and turn them into:
  - current (u/v), salinity and temperature at fixed depths below the surface: 5, 10, 15 … 100 ft
  - the same in the model's bottom layer ("Bottom")
  - salinity and temperature at the surface (the surface current itself comes from currents_sscofs)

Why a separate source instead of adding this to currents_sscofs:
  - it's ~6x more data, so the phone only downloads it when Chris picks a depth or
    turns on salinity (the normal map stays as light as before)
  - if this (bigger, slower) read ever fails, the surface map is untouched
    (CLAUDE.md: "a broken source must never break another source")

How the model's layers work (FVCOM "sigma" layers): the water column at each spot is
split into 10 layers that are fixed FRACTIONS of the local water depth, not fixed feet.
NOAA stores each layer's fraction as `siglay` (−0.016 … −0.927, negative = below the
surface). So a layer's depth below the surface = −siglay × (bottom depth h + water level zeta).
In 50 ft of water the layers are ~5 ft apart; in 10 ft they're ~1 ft apart.
To get "15 ft down" we find the two layers above and below 15 ft and blend linearly.
Above the top layer's center we use the top layer; between the bottom layer's center and the
bottom we use the bottom layer; deeper than the water at that hour → no value (null).

Output shape: docs/SOURCES.md → `currents_depth_sscofs`.
"""

from datetime import datetime, timedelta, timezone

import numpy as np

from pipeline import config
from pipeline.core.envelope import utc_iso
from pipeline.core.http import FetchError, is_offline
from pipeline.core.previous import fetch_previous
# Shared helpers from the surface source: same model run finder, same remote reader, same
# 300 m display grid. Reusing them (instead of copying) keeps both maps on the identical grid.
from pipeline.sources.currents_sscofs import (apply_groups, coarse_groups, BOX, DLAT, DLON, CELL_M, FORECAST_HOURS,
                                              _cell_index, _nearest, _open_remote, _read_range,
                                              _xy_m, find_latest_cycle)

SOURCE_ID = "currents_depth_sscofs"
NAME = "Currents & salinity below the surface – NOAA SSCOFS model"
SCHEMA_VERSION = 3            # v3 (2026-12-29): bigger box + 3x3 merged squares offshore (cells.size); v2 added temperature
MAX_AGE_MINUTES = 15 * 60     # same as the surface source: runs arrive every 6 h, ~3 h late
ARCHIVE_DAILY = False         # NOAA keeps every run on AWS; re-readable any time (see SOURCES.md)
ARCHIVE_INTRADAY = False

FT_PER_M = 3.28084
LEVELS_FT = list(range(5, 101, 5))   # 5, 10 … 100 ft below the surface. Deeper water → use "Bottom".
N_LAYERS = 10                        # SSCOFS has 10 sigma layers (checked when reading)
# Speeds are stored in TENTHS OF A KNOT (not cm/s like the surface file): plenty precise for
# fishing, and the coarser numbers shrink this file from ~2.4 MB to ~1.5 MB as served (gzipped).
MS_TO_KT10 = 19.4384                 # m/s → tenths of a knot (1 m/s = 1.94384 kt)


# ---------------------------------------------------------------------------
# reading: all 10 layers of u/v (on model cells) and salinity (on model corners)
# ---------------------------------------------------------------------------

def fetch(now: datetime) -> dict:
    if is_offline():
        # Saved real subset: every 4th model cell/corner in the box, 3 hours of one run.
        # Built by tools/make_sscofs_depth_fixture.py.
        z = np.load(config.FIXTURES_DIR / "sscofs_depth_subset.npz")
        return {"cycle": datetime.fromisoformat(str(z["cycle"])), "reused": None,
                **{k: z[k] for k in z.files if k != "cycle"}}

    cycle, stem_url = find_latest_cycle(now)

    # Same run as what's already published → republish it, don't re-read ~1 GB from NOAA.
    prev = fetch_previous(f"{SOURCE_ID}.json")
    if prev and prev.get("data") and prev.get("schema_version") == SCHEMA_VERSION \
            and prev["data"].get("cycle") == utc_iso(cycle):
        return {"cycle": cycle, "reused": prev["data"]}

    try:
        first = _open_remote(f"{stem_url}.f000.nc")
        if first["u"].shape[1] != N_LAYERS:                       # guard: NOAA changed the model
            raise FetchError(f"SSCOFS now has {first['u'].shape[1]} layers (expected {N_LAYERS})")
        lonc, latc = first["lonc"][:] - 360.0, first["latc"][:]   # element (cell) centers, 0–360 → −180..180
        lon, lat = first["lon"][:] - 360.0, first["lat"][:]       # nodes (triangle corners)
        ie = np.where((lonc >= BOX["west"]) & (lonc <= BOX["east"]) &
                      (latc >= BOX["south"]) & (latc <= BOX["north"]))[0]
        inod = np.where((lon >= BOX["west"]) & (lon <= BOX["east"]) &
                        (lat >= BOX["south"]) & (lat <= BOX["north"]))[0]
        if len(ie) < 1000:
            raise FetchError(f"SSCOFS grid: only {len(ie)} cells in our box (grid changed?)")
        raw = _read_grid(first, ie, inod)
        raw.update(cycle=cycle, reused=None, lonc=lonc[ie], latc=latc[ie], lon=lon[inod], lat=lat[inod])

        times, us, vs, ss, ts, zn, ze = [], [], [], [], [], [], []
        for hh in FORECAST_HOURS:
            f = first if hh == 0 else _open_remote(f"{stem_url}.f{hh:03d}.nc")
            times.append(float(f["time"][0]))                    # seconds since 2018-01-01
            us.append(_read_range(f["u"], (0, slice(None)), ie))           # (10 layers, cells) m/s
            vs.append(_read_range(f["v"], (0, slice(None)), ie))
            ss.append(_read_range(f["salinity"], (0, slice(None)), inod))  # (10 layers, nodes) PSU
            ts.append(_read_range(f["temp"], (0, slice(None)), inod))      # (10 layers, nodes) °C
            zeta_all = f["zeta"][0, :]                    # whole-array chunk on S3 anyway (~1 MB)
            zn.append(zeta_all[inod])                     # water level at our nodes (m)
            ze.append(zeta_all[raw["_nv"]].mean(0))       # at cells = mean of their 3 corners
        raw.pop("_nv")
        raw.update(times=np.array(times), u=np.array(us), v=np.array(vs), s=np.array(ss), temp=np.array(ts),
                   zeta=np.array(zn), zeta_e=np.array(ze))
        return raw
    except FetchError:
        raise
    except Exception as exc:
        raise FetchError(f"SSCOFS depth read failed: {type(exc).__name__}: {exc}") from exc


def _read_grid(first, ie, inod) -> dict:
    """Static per-cell and per-node geometry: depth h and layer fractions.

    Cells (elements) don't store their own depth or layer fractions, so they're the
    average of their 3 corner nodes (`nv` = 1-based corner node numbers per cell)."""
    nv = _read_range(first["nv"], (slice(None),), ie) - 1          # (3, cells) 0-based node numbers
    lo, hi = int(nv.min()), int(nv.max())
    h_all = first["h"][lo:hi + 1]                                  # bottom depth (m below model datum)
    sig_all = -first["siglay"][:, lo:hi + 1]                       # (10, nodes) fractions, + = down
    h_e = h_all[nv - lo].mean(0)                                   # cell depth = mean of corners
    sig_e = sig_all[:, nv - lo].mean(1)                            # (10, cells)
    return {"h_e": h_e, "sig_e": sig_e,
            "h": _read_range(first["h"], (), inod),                # node depth
            "sig_n": -_read_range(first["siglay"], (slice(None),), inod),   # (10, nodes)
            "_nv": nv}                                            # corners, for zeta at cells (dropped later)


# ---------------------------------------------------------------------------
# vertical interpolation: model layers → fixed depths below the surface
# ---------------------------------------------------------------------------

def at_depth(values: np.ndarray, sig: np.ndarray, total_m: np.ndarray, depth_m: float) -> np.ndarray:
    """Value `depth_m` meters below the surface, from 10-layer model output.

    values:  (hours, 10, points)  e.g. u for each hour, layer, cell
    sig:     (10, points)         layer depth as a fraction of the water column (0 = top, 1 = bottom)
    total_m: (hours, points)      water column height h + zeta at each hour
    Returns (hours, points). NaN where the water is shallower than depth_m at that hour."""
    frac = depth_m / np.where(total_m > 0.05, total_m, np.nan)     # wanted depth as a fraction
    # Index of the layer just ABOVE the wanted depth (−1 = above the top layer's center).
    k = (sig[None, :, :] <= frac[:, None, :]).sum(1) - 1           # (hours, points)
    k0 = np.clip(k, 0, N_LAYERS - 1)                               # top layer if above it
    k1 = np.clip(k + 1, 0, N_LAYERS - 1)                           # bottom layer if below it
    pts = np.arange(values.shape[2])
    hrs = np.arange(values.shape[0])[:, None]
    v0, v1 = values[hrs, k0, pts], values[hrs, k1, pts]
    s0, s1 = sig[k0, pts], sig[k1, pts]
    with np.errstate(invalid="ignore", divide="ignore"):
        w = np.where(k1 > k0, (frac - s0) / (s1 - s0), 0.0)        # blend weight between the 2 layers
    out = v0 + np.clip(w, 0, 1) * (v1 - v0)
    out[~(frac <= 1.0)] = np.nan                                   # deeper than the water → no value
    return out


# ---------------------------------------------------------------------------
# regridding onto the same 300 m squares as the surface map
# ---------------------------------------------------------------------------

def _contributions(lons, lats, src_lons, src_lats, water, nx, ny, max_dist=None):
    """Which source points feed which display squares.

    Each point goes to the square it falls in. Water squares with no point of their own
    get the nearest point (that's the surface source's hole fill, so offshore squares work).
    Returns (point index array, cell index array) to use with _cell_nanmean."""
    cell = _cell_index(lons, lats, nx, ny)
    have = np.zeros(nx * ny, bool)
    have[cell[cell >= 0]] = True
    empty = np.array([c for c in water if not have[c]], dtype=int)
    pi, ci = np.where(cell >= 0)[0], cell[cell >= 0]
    if len(empty):
        iy, ix = np.divmod(empty, nx)
        centers = _xy_m(BOX["west"] + (ix + 0.5) * DLON, BOX["south"] + (iy + 0.5) * DLAT)
        near, dist = _nearest(_xy_m(src_lons, src_lats), centers)
        ok = dist <= (max_dist if max_dist is not None else np.inf)
        pi, ci = np.concatenate([pi, near[ok]]), np.concatenate([ci, empty[ok]])
    return pi, ci


def _cell_nanmean(pi, ci, values, n_cells):
    """Mean of values[..., pi] per display square ci, ignoring NaN. values: (..., points)."""
    flat = values.reshape(-1, values.shape[-1])[:, pi]
    ok = ~np.isnan(flat)
    sums = np.array([np.bincount(ci, weights=np.where(o, r, 0.0), minlength=n_cells) for r, o in zip(flat, ok)])
    cnts = np.array([np.bincount(ci, weights=o.astype(float), minlength=n_cells) for o in ok])
    with np.errstate(invalid="ignore", divide="ignore"):
        out = sums / cnts
    return out.reshape(values.shape[:-1] + (n_cells,))


def parse(raw: dict, now: datetime) -> tuple[dict, str]:
    cycle = raw["cycle"]
    age_min = (now - cycle).total_seconds() / 60
    warning = f"newest complete SSCOFS run is {age_min / 60:.0f} h old" if age_min > MAX_AGE_MINUTES else ""
    if raw.get("reused"):
        return raw["reused"], warning

    nx = int(np.ceil((BOX["east"] - BOX["west"]) / DLON))
    ny = int(np.ceil((BOX["north"] - BOX["south"]) / DLAT))
    n_cells = nx * ny

    # Water squares: the same rule as the surface map (squares holding a model cell, plus
    # empty squares whose nearest model cell is close relative to its own size).
    ecell = _cell_index(raw["lonc"], raw["latc"], nx, ny)
    exy = _xy_m(raw["lonc"], raw["latc"])
    _, spacing = _nearest(exy, exy, exclude_self=True)
    has = np.zeros(n_cells, bool)
    has[ecell[ecell >= 0]] = True
    empty = np.where(~has)[0]
    iy, ix = np.divmod(empty, nx)
    near, dist = _nearest(exy, _xy_m(BOX["west"] + (ix + 0.5) * DLON, BOX["south"] + (iy + 0.5) * DLAT))
    filled = empty[dist <= 0.75 * spacing[near] + 100]
    water = np.sort(np.concatenate([np.where(has)[0], filled]))
    if len(water) < 100:
        raise FetchError(f"SSCOFS depth: only {len(water)} water cells after regridding")

    # Point → square mappings for cells (currents) and nodes (salinity).
    epi, eci = _contributions(raw["lonc"], raw["latc"], raw["lonc"], raw["latc"], water, nx, ny)
    npi, nci = _contributions(raw["lon"], raw["lat"], raw["lon"], raw["lat"], water, nx, ny)

    total_e = raw["h_e"][None, :] + raw["zeta_e"]                  # water column at cells (hours, cells)
    total_n = raw["h"][None, :] + raw["zeta"]                      # at nodes

    # Ocean / edge squares merge 3x3 exactly like the surface file (shared helper), so both files list
    # the same squares and the app can match them by grid position.
    out_flat, size, member, group = coarse_groups(water, nx)

    def sq(values, cells=True):
        """Average point values into the output squares → (hours, n_out)."""
        pi, ci = (epi, eci) if cells else (npi, nci)
        return apply_groups(_cell_nanmean(pi, ci, values, n_cells)[..., water], member, group, len(out_flat))

    col_m = sq(total_e)                                            # water column per square per hour
    max_col_ft = np.nanmax(col_m, axis=0) * FT_PER_M               # deepest it gets during the run

    def ints(a, scale):
        return [None if np.isnan(x) else int(round(x * scale)) for x in a]

    def deg_f(a):
        """°C → whole °F (whole degrees keep the file small; plenty for fishing)."""
        return [None if np.isnan(x) else int(round(x * 9 / 5 + 32)) for x in a]

    # Bottom layer and surface salinity (index 9 / 0 of the 10 layers).
    bot_u, bot_v = sq(raw["u"][:, -1, :]), sq(raw["v"][:, -1, :])
    bot_s, top_s = sq(raw["s"][:, -1, :], False), sq(raw["s"][:, 0, :], False)
    bot_t, top_t = sq(raw["temp"][:, -1, :], False), sq(raw["temp"][:, 0, :], False)

    # Fixed depths. Each level lists only squares that are ever that deep (keeps the file small).
    levels, level_data = [], []
    for ft in LEVELS_FT:
        sel = np.where(max_col_ft >= ft)[0]
        if len(sel) == 0:
            break                                                  # nothing this deep in our box
        d = ft / FT_PER_M
        u = sq(at_depth(raw["u"], raw["sig_e"], total_e, d))[:, sel]
        v = sq(at_depth(raw["v"], raw["sig_e"], total_e, d))[:, sel]
        s = sq(at_depth(raw["s"], raw["sig_n"], total_n, d), False)[:, sel]
        tc = sq(at_depth(raw["temp"], raw["sig_n"], total_n, d), False)[:, sel]
        # A square that is dry at this depth THIS hour (tide too low) → null, even if a
        # few model points inside it were deep enough. Use the square's average column.
        dry = col_m[:, sel] * FT_PER_M < ft
        u[dry], v[dry], s[dry], tc[dry] = np.nan, np.nan, np.nan, np.nan
        levels.append({"ft": ft, "cells": sel.tolist()})
        level_data.append((u, v, s, tc))

    times = [datetime(2018, 1, 1, tzinfo=timezone.utc) + timedelta(seconds=float(t)) for t in raw["times"]]
    frames = []
    for k, t in enumerate(times):
        frames.append({
            "t": utc_iso(t),
            "s0": ints(top_s[k], 1),                               # surface salinity, PSU
            "tf0": deg_f(top_t[k]),                                # surface water temperature, °F
            "bottom": {"u": ints(bot_u[k], MS_TO_KT10), "v": ints(bot_v[k], MS_TO_KT10), "s": ints(bot_s[k], 1),
                       "tf": deg_f(bot_t[k])},
            "levels": [{"u": ints(u[k], MS_TO_KT10), "v": ints(v[k], MS_TO_KT10), "s": ints(s[k], 1),
                        "tf": deg_f(tc[k])}
                       for (u, v, s, tc) in level_data],
        })
    wy, wx = np.divmod(out_flat, nx)
    data = {
        "model": "NOAA SSCOFS (FVCOM), 10 sigma layers",
        "cycle": utc_iso(cycle),
        "grid": {"west": BOX["west"], "south": BOX["south"], "dlon": round(float(DLON), 7),
                 "dlat": round(float(DLAT), 7), "nx": nx, "ny": ny, "cell_m": CELL_M},
        "cells": {"ix": wx.tolist(), "iy": wy.tolist(),
                  "max_depth_ft": [None if np.isnan(x) else int(round(x)) for x in max_col_ft],
                  "size": size.tolist()},              # 1 = one 300 m square; 3 = 3x3 block centred here
        "levels": levels,                       # [{"ft": 5, "cells": [indexes into cells]}, ...]
        "units": {"u": "0.1 kt east", "v": "0.1 kt north", "s": "PSU (0 fresh … ~33 ocean)", "tf": "°F (whole degrees)"},
        "frames": frames,
    }
    return data, warning


def build(now: datetime) -> tuple[dict, str]:
    return parse(fetch(now), now)
