"""Source: NOAA SSCOFS ocean model: surface currents and water level, Buoy 10 to Tongue Point.

SSCOFS (Salish Sea and Columbia River Operational Forecast System) is NOAA's
3-D hydrodynamic model (FVCOM) of Puget Sound and the lower Columbia. It runs 4x
a day (cycles 03, 09, 15, 21 UTC) and forecasts 72 h ahead. Output is one ~210 MB
NetCDF file per forecast hour, for the whole domain, on AWS Open Data:
  https://noaa-nos-ofs-pds.s3.amazonaws.com/sscofs/netcdf/YYYY/MM/DD/sscofs.tCCz.YYYYMMDD.fields.fHHH.nc

We DON'T download whole files. They're uncompressed HDF5, so we read only the
bytes we need over HTTP (fsspec + h5py): the grid once (~18 MB), then for each hour
the surface u/v and water level for our box (~5 MB/hour).

Then we average the ~15,600 model cells in our box (≈94 m apart) onto a regular
~300 m grid that's light enough for a phone, and work out an "along-channel" axis per
cell so the app can color each cell ebb (outgoing) vs flood (incoming). The line
where they meet is where the flow is reversing at that hour.

New model runs only arrive every 6 h, so if the previously published file is from
the same run we republish it instead of re-reading NOAA.
Output shape: docs/SOURCES.md → `currents_sscofs`.
"""

import re
from datetime import datetime, timedelta, timezone

import numpy as np
import requests

from pipeline import config
from pipeline.core.envelope import utc_iso
from pipeline.core.http import FetchError, is_offline
from pipeline.core.previous import fetch_previous

SOURCE_ID = "currents_sscofs"
NAME = "Currents & water level – NOAA SSCOFS model"
SCHEMA_VERSION = 2                # v2 (2026-12-29): bigger box + 3x3 "coarse" squares offshore (cells.size)
MAX_AGE_MINUTES = 15 * 60     # newest usable run older than this → warning (normal: ≤ ~9 h)
# NOT archived by us: ~370 KB per run × 4/day would bloat the repo, and NOAA already keeps
# every run on AWS (back to 2024), so any past run can be re-read with this same code.
ARCHIVE_DAILY = False
ARCHIVE_INTRADAY = False

BUCKET = "https://noaa-nos-ofs-pds.s3.amazonaws.com"
PREFIX = "sscofs/netcdf"
CYCLES = (21, 15, 9, 3)                      # newest first, UTC hours
FORECAST_HOURS = list(range(0, 37))          # f000..f036 → now through ~30+ h ahead

CELL_M = 300                                 # display grid spacing in meters
LAT0 = 46.23                                 # reference latitude for meters↔degrees
DLAT = CELL_M / 111_320.0                    # degrees latitude per cell
DLON = CELL_M / (111_320.0 * np.cos(np.radians(LAT0)))   # degrees longitude per cell

# Area (lon W→E, lat S→N). v1 covered Buoy 10 → Tongue Point: west −124.12, south 46.15, 103 x 64 squares.
# v2 (2026-12-29) adds whole squares around it so every old square keeps its exact position:
#   27 squares (~8 km / 5 mi) seaward, 31 (~9 km) upriver past Tongue Point, 18 (~5 km) south, 18 north.
OLD_IX0, OLD_IY0, OLD_NX, OLD_NY = 27, 18, 103, 64      # where the v1 box sits inside the v2 grid
NX, NY = OLD_IX0 + OLD_NX + 31, OLD_IY0 + OLD_NY + 18   # 161 x 100 squares
_WEST, _SOUTH = -124.12 - OLD_IX0 * DLON, 46.15 - OLD_IY0 * DLAT
# east/north sit half a square inside the last edge so ceil((east-west)/DLON) is exactly NX despite rounding
BOX = {"west": round(_WEST, 7), "south": round(_SOUTH, 7),
       "east": _WEST + (NX - 0.5) * DLON, "north": _SOUTH + (NY - 0.5) * DLAT}
COARSE = 3     # outside the fishing area, squares are merged 3x3 (900 m): ocean currents vary slowly, saves ~40% data
MS_TO_CMS = 100.0


# ---------------------------------------------------------------------------
# finding the newest complete model run
# ---------------------------------------------------------------------------

def _list_day(day: datetime) -> set[str]:
    """Names of files on S3 for one UTC day (S3 'list objects' XML, paged by 1000)."""
    names, token = set(), None
    prefix = f"{PREFIX}/{day:%Y/%m/%d}/"
    while True:
        params = {"list-type": "2", "prefix": prefix, "max-keys": "1000"}
        if token:
            params["continuation-token"] = token
        r = requests.get(BUCKET, params=params, timeout=config.HTTP_TIMEOUT_SECONDS,
                         headers={"User-Agent": config.USER_AGENT})
        r.raise_for_status()
        names |= {k.rsplit("/", 1)[-1] for k in re.findall(r"<Key>([^<]+)</Key>", r.text)}
        m = re.search(r"<NextContinuationToken>([^<]+)</NextContinuationToken>", r.text)
        if not m:
            return names
        token = m.group(1)


def find_latest_cycle(now: datetime) -> tuple[datetime, str]:
    """Newest run (today or yesterday) whose f000..f036 files are all published.
    Returns (cycle_time_utc, url_prefix)."""
    for days_back in (0, 1):
        day = (now - timedelta(days=days_back)).replace(hour=0, minute=0, second=0, microsecond=0)
        try:
            names = _list_day(day)
        except requests.RequestException as exc:
            raise FetchError(f"SSCOFS listing failed: {exc}") from exc
        for cc in CYCLES:
            stem = f"sscofs.t{cc:02d}z.{day:%Y%m%d}.fields"
            if all(f"{stem}.f{h:03d}.nc" in names for h in FORECAST_HOURS):
                return day.replace(hour=cc), f"{BUCKET}/{PREFIX}/{day:%Y/%m/%d}/{stem}"
    raise FetchError("no complete SSCOFS run found for today or yesterday")


# ---------------------------------------------------------------------------
# reading only our box from the remote files
# ---------------------------------------------------------------------------

def _open_remote(url: str):
    """Open a remote NetCDF/HDF5 file for partial (byte-range) reads."""
    import fsspec    # imported here so the rest of the pipeline doesn't need it at import time
    import h5py
    fs = fsspec.filesystem("https", client_kwargs={"trust_env": True})
    return h5py.File(fs.open(url, "rb", block_size=2**20, cache_type="blockcache"), "r")


def _read_range(ds, sel_first, idx):
    """Read ds[..., lo:hi+1] covering all of idx in ONE contiguous request, then pick idx out.
    (Faster than fancy indexing, which h5py does element-by-element.)"""
    lo, hi = int(idx.min()), int(idx.max())
    block = ds[sel_first + (slice(lo, hi + 1),)]
    return np.asarray(block)[..., idx - lo]


def fetch(now: datetime) -> dict:
    if is_offline():
        # Saved real subset (every 4th model cell in the box, 3 hours of one run). See SOURCES.md.
        z = np.load(config.FIXTURES_DIR / "sscofs_box_subset.npz")
        return {"cycle": datetime.fromisoformat(str(z["cycle"])), "reused": None,
                **{k: z[k] for k in ("lonc", "latc", "lon", "lat", "h", "times", "u", "v", "zeta")}}

    cycle, stem_url = find_latest_cycle(now)

    # Same run as what's already published? Reuse it, no need to re-read NOAA.
    prev = fetch_previous(f"{SOURCE_ID}.json")
    if prev and prev.get("data") and prev.get("schema_version") == SCHEMA_VERSION \
            and prev["data"].get("cycle") == utc_iso(cycle):
        return {"cycle": cycle, "reused": prev["data"]}

    try:
        first = _open_remote(f"{stem_url}.f000.nc")
        lonc, latc = first["lonc"][:] - 360.0, first["latc"][:]        # file stores 0–360 longitudes
        lon, lat = first["lon"][:] - 360.0, first["lat"][:]
        ie = np.where((lonc >= BOX["west"]) & (lonc <= BOX["east"]) &
                      (latc >= BOX["south"]) & (latc <= BOX["north"]))[0]   # element (cell-center) indices
        inod = np.where((lon >= BOX["west"]) & (lon <= BOX["east"]) &
                        (lat >= BOX["south"]) & (lat <= BOX["north"]))[0]  # node (corner) indices
        if len(ie) < 1000:
            raise FetchError(f"SSCOFS grid: only {len(ie)} cells in our box (grid changed?)")
        depth = _read_range(first["h"], (), inod)
        times, us, vs, zs = [], [], [], []
        for hh in FORECAST_HOURS:
            f = first if hh == 0 else _open_remote(f"{stem_url}.f{hh:03d}.nc")
            # seconds since 2018-01-01 (the file's time units)
            times.append(float(f["time"][0]))
            us.append(_read_range(f["u"], (0, 0), ie))     # time 0, sigma layer 0 = surface
            vs.append(_read_range(f["v"], (0, 0), ie))
            zs.append(_read_range(f["zeta"], (0,), inod))
    except FetchError:
        raise
    except Exception as exc:
        raise FetchError(f"SSCOFS read failed: {type(exc).__name__}: {exc}") from exc

    return {"cycle": cycle, "reused": None,
            "lonc": lonc[ie], "latc": latc[ie], "lon": lon[inod], "lat": lat[inod], "h": depth,
            "times": np.array(times), "u": np.array(us), "v": np.array(vs), "zeta": np.array(zs)}


# ---------------------------------------------------------------------------
# regridding + ebb/flood axis
# ---------------------------------------------------------------------------

def _cell_index(lons: np.ndarray, lats: np.ndarray, nx: int, ny: int) -> np.ndarray:
    """Flat display-grid cell number for each point (-1 if outside the box)."""
    ix = np.floor((lons - BOX["west"]) / DLON).astype(int)
    iy = np.floor((lats - BOX["south"]) / DLAT).astype(int)
    ok = (ix >= 0) & (ix < nx) & (iy >= 0) & (iy < ny)
    return np.where(ok, iy * nx + ix, -1)


def _cell_mean(cell: np.ndarray, values: np.ndarray, n_cells: int) -> np.ndarray:
    """Average of values per cell (NaN where a cell has no points). values: (..., n_points)."""
    ok = cell >= 0
    counts = np.bincount(cell[ok], minlength=n_cells).astype(float)
    flat = values.reshape(-1, values.shape[-1])
    out = np.array([np.bincount(cell[ok], weights=row[ok], minlength=n_cells) for row in flat])
    with np.errstate(invalid="ignore", divide="ignore"):
        out = out / counts                                   # 0/0 → NaN for empty (land) cells
    return out.reshape(values.shape[:-1] + (n_cells,))


def _is_fine(ix: np.ndarray, iy: np.ndarray) -> np.ndarray:
    """True for squares kept at full 300 m detail: the old Buoy 10 → Tongue Point box, plus everything
    upriver of it (the river is narrow there, so little data). Ocean and the north/south edges get merged."""
    old_rows = (iy >= OLD_IY0) & (iy < OLD_IY0 + OLD_NY)
    return (ix >= OLD_IX0) & (old_rows | (ix >= OLD_IX0 + OLD_NX))


def coarse_groups(water: np.ndarray, nx: int):
    """Plan how water squares merge into 3x3 blocks outside the fine area.

    water: sorted flat indices of water squares. Blocks are aligned to multiples of 3 from the grid
    corner; a block with ANY fine square stays fully fine (so the edge between the two areas is clean).
    Returns (out_flat, size, member, group):
      out_flat: flat index of each output square (a merged block is stored at its CENTER square)
      size:     1 (normal) or 3 (merged block) per output square
      member, group: for each water square, its position in `water` and which output square it feeds
    Shared with currents_depth_sscofs so both files have identical squares."""
    iy, ix = np.divmod(water, nx)
    bx, by = ix // COARSE, iy // COARSE
    bkey = by * 100_000 + bx                                   # one number per 3x3 block
    fine_blocks = set(bkey[_is_fine(ix, iy)].tolist())
    fine = np.array([k in fine_blocks for k in bkey.tolist()], bool)
    centre = (by * COARSE + 1) * nx + bx * COARSE + 1           # center square of each block
    key = np.where(fine, water, -1 - centre)                    # fine: itself; merged: negative block id
    uniq, group = np.unique(key, return_inverse=True)
    out_flat = np.where(uniq >= 0, uniq, -1 - uniq)
    size = np.where(uniq >= 0, 1, COARSE)
    order = np.argsort(out_flat, kind="stable")                 # keep output sorted by grid position
    rank = np.empty_like(order); rank[order] = np.arange(len(order))
    return out_flat[order], size[order], np.arange(len(water)), rank[group]


def apply_groups(values: np.ndarray, member: np.ndarray, group: np.ndarray, n_out: int) -> np.ndarray:
    """Average values[..., member] into the output squares (NaN-aware). values: (..., n_water)."""
    flat = values.reshape(-1, values.shape[-1])[:, member]
    ok = ~np.isnan(flat)
    sums = np.array([np.bincount(group, weights=np.where(o, r, 0.0), minlength=n_out) for r, o in zip(flat, ok)])
    cnts = np.array([np.bincount(group, weights=o.astype(float), minlength=n_out) for o in ok])
    with np.errstate(invalid="ignore", divide="ignore"):
        out = sums / cnts
    return out.reshape(values.shape[:-1] + (n_out,))


def _xy_m(lons: np.ndarray, lats: np.ndarray) -> np.ndarray:
    """Lon/lat → local x/y in meters (flat-earth approximation, fine over 30 km)."""
    return np.column_stack(((lons - BOX["west"]) * 111_320.0 * np.cos(np.radians(LAT0)),
                            (lats - BOX["south"]) * 111_320.0))


def _nearest(src_xy: np.ndarray, dst_xy: np.ndarray, exclude_self: bool = False) -> tuple[np.ndarray, np.ndarray]:
    """For each dst point: index of and distance to the nearest src point (chunked brute force,
    no extra libraries). exclude_self: ignore zero distances (src == dst case)."""
    idx = np.empty(len(dst_xy), dtype=int)
    dist = np.empty(len(dst_xy))
    C = 250                                                    # rows at a time: keeps memory ~100 MB with the bigger box
    for s in range(0, len(dst_xy), C):
        d2 = ((dst_xy[s:s + C, None, :] - src_xy[None, :, :]) ** 2).sum(-1)
        if exclude_self:
            d2[d2 == 0] = np.inf
        idx[s:s + C] = d2.argmin(1)
        dist[s:s + C] = np.sqrt(d2[np.arange(len(d2)), idx[s:s + C]])
    return idx, dist


def _fill_holes(raw, u, v, zeta, depth, nx, ny):
    """Fill empty display squares from the nearest model cell when it's close (see parse)."""
    exy = _xy_m(raw["lonc"], raw["latc"])                      # model cell centers
    _, spacing = _nearest(exy, exy, exclude_self=True)         # each model cell's local size
    empty = np.where(np.isnan(u[0]))[0]
    if len(empty) == 0:
        return u, v, zeta, depth
    iy, ix = np.divmod(empty, nx)
    centers = _xy_m(BOX["west"] + (ix + 0.5) * DLON, BOX["south"] + (iy + 0.5) * DLAT)
    near, dist = _nearest(exy, centers)
    ok = dist <= 0.75 * spacing[near] + 100                    # close relative to that cell's size
    fill, src = empty[ok], near[ok]
    u[:, fill], v[:, fill] = raw["u"][:, src], raw["v"][:, src]
    # zeta/depth live on nodes. Use the nearest node to each filled square.
    nxy = _xy_m(raw["lon"], raw["lat"])
    nn, _ = _nearest(nxy, centers[ok])
    zeta[:, fill] = raw["zeta"][:, nn]
    depth[fill] = raw["h"][nn]
    return u, v, zeta, depth


def parse(raw: dict, now: datetime) -> tuple[dict, str]:
    cycle = raw["cycle"]
    age_min = (now - cycle).total_seconds() / 60
    warning = f"newest complete SSCOFS run is {age_min / 60:.0f} h old" if age_min > MAX_AGE_MINUTES else ""
    if raw.get("reused"):
        return raw["reused"], warning                         # same run as last time

    nx = int(np.ceil((BOX["east"] - BOX["west"]) / DLON))
    ny = int(np.ceil((BOX["north"] - BOX["south"]) / DLAT))
    n_cells = nx * ny

    ecell = _cell_index(raw["lonc"], raw["latc"], nx, ny)
    ncell = _cell_index(raw["lon"], raw["lat"], nx, ny)
    u = _cell_mean(ecell, raw["u"], n_cells)                   # (hours, cells) m/s
    v = _cell_mean(ecell, raw["v"], n_cells)
    zeta = _cell_mean(ncell, raw["zeta"], n_cells)             # m relative to model datum
    depth = _cell_mean(ncell, raw["h"][None, :], n_cells)[0]   # m below model datum

    # Fill holes: offshore the model's cells are bigger than our 300 m squares, so some
    # squares contain no model cell center. Give an empty square the value of the nearest
    # model cell IF that cell is close relative to its own size. That fills open water
    # but doesn't spill onto land, where nearby model cells are small.
    u, v, zeta, depth = _fill_holes(raw, u, v, zeta, depth, nx, ny)

    water = np.where(~np.isnan(u[0]))[0]                       # cells that contain model water
    if len(water) < 100:
        raise FetchError(f"SSCOFS: only {len(water)} water cells after regridding")
    u, v, zeta, depth = u[:, water], v[:, water], zeta[:, water], depth[water]
    # Merge ocean / edge squares 3x3 (see coarse_groups). `water` becomes the output squares' flat indices.
    water, size, member, group = coarse_groups(water, nx)
    u, v, zeta = (apply_groups(a, member, group, len(water)) for a in (u, v, zeta))
    depth = apply_groups(depth[None, :], member, group, len(water))[0]

    # Along-channel axis per cell: the direction the tide mostly flows along (principal
    # axis of the hourly u/v scatter), pointed SEAWARD so positive = ebb, negative = flood.
    # Seaward = same side as the mean (residual) flow, since river outflow dominates the surface.
    # Where the mean flow is tiny, fall back to "west is seaward" (the estuary drains west).
    du, dv = u - u.mean(0), v - v.mean(0)
    cuu, cvv, cuv = (du * du).mean(0), (dv * dv).mean(0), (du * dv).mean(0)
    theta = 0.5 * np.arctan2(2 * cuv, cuu - cvv)               # major-axis angle (radians from east)
    ax, ay = np.cos(theta), np.sin(theta)
    mu, mv = u.mean(0), v.mean(0)
    ref_x = np.where(np.hypot(mu, mv) > 0.05, mu, -1.0)       # residual flow, or west
    ref_y = np.where(np.hypot(mu, mv) > 0.05, mv, 0.0)
    flip = (ax * ref_x + ay * ref_y) < 0
    ax, ay = np.where(flip, -ax, ax), np.where(flip, -ay, ay)
    axis_deg = np.degrees(np.arctan2(ax, ay)) % 360            # compass bearing (0 = north) of "seaward"

    times = [datetime(2018, 1, 1, tzinfo=timezone.utc) + timedelta(seconds=float(s)) for s in raw["times"]]
    iy, ix = np.divmod(water, nx)

    def ints(a, scale):
        """Floats → JSON-friendly ints (cm/s, cm). NaN → None."""
        return [None if np.isnan(x) else int(round(x * scale)) for x in a]

    frames = [{"t": utc_iso(t), "u": ints(u[k], MS_TO_CMS), "v": ints(v[k], MS_TO_CMS),
               "z": ints(zeta[k], 100)} for k, t in enumerate(times)]
    data = {
        "model": "NOAA SSCOFS (FVCOM)",
        "cycle": utc_iso(cycle),
        "grid": {"west": BOX["west"], "south": BOX["south"], "dlon": round(float(DLON), 7),
                 "dlat": round(float(DLAT), 7), "nx": nx, "ny": ny, "cell_m": CELL_M},
        "cells": {"ix": ix.tolist(), "iy": iy.tolist(),
                  "depth_m": [None if np.isnan(d) else round(float(d), 1) for d in depth],
                  "seaward_deg": [int(round(a)) for a in axis_deg],
                  "size": size.tolist()},              # 1 = one 300 m square; 3 = 3x3 block centred here
        "units": {"u": "cm/s east", "v": "cm/s north", "z": "cm, model datum"},
        "frames": frames,
    }
    return data, warning


def build(now: datetime) -> tuple[dict, str]:
    return parse(fetch(now), now)
