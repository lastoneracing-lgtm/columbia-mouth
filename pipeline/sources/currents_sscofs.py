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
SCHEMA_VERSION = 1
MAX_AGE_MINUTES = 15 * 60     # newest usable run older than this → warning (normal: ≤ ~9 h)
# NOT archived by us: ~370 KB per run × 4/day would bloat the repo, and NOAA already keeps
# every run on AWS (back to 2024), so any past run can be re-read with this same code.
ARCHIVE_DAILY = False
ARCHIVE_INTRADAY = False

BUCKET = "https://noaa-nos-ofs-pds.s3.amazonaws.com"
PREFIX = "sscofs/netcdf"
CYCLES = (21, 15, 9, 3)                      # newest first, UTC hours
FORECAST_HOURS = list(range(0, 37))          # f000..f036 → now through ~30+ h ahead

# Area: Buoy 10 / outside the jetties east to Tongue Point (lon W→E, lat S→N).
BOX = {"west": -124.12, "east": -123.72, "south": 46.15, "north": 46.32}
CELL_M = 300                                 # display grid spacing in meters
LAT0 = 46.23                                 # reference latitude for meters↔degrees
DLAT = CELL_M / 111_320.0                    # degrees latitude per cell
DLON = CELL_M / (111_320.0 * np.cos(np.radians(LAT0)))   # degrees longitude per cell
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


def _xy_m(lons: np.ndarray, lats: np.ndarray) -> np.ndarray:
    """Lon/lat → local x/y in meters (flat-earth approximation, fine over 30 km)."""
    return np.column_stack(((lons - BOX["west"]) * 111_320.0 * np.cos(np.radians(LAT0)),
                            (lats - BOX["south"]) * 111_320.0))


def _nearest(src_xy: np.ndarray, dst_xy: np.ndarray, exclude_self: bool = False) -> tuple[np.ndarray, np.ndarray]:
    """For each dst point: index of and distance to the nearest src point (chunked brute force,
    no extra libraries). exclude_self: ignore zero distances (src == dst case)."""
    idx = np.empty(len(dst_xy), dtype=int)
    dist = np.empty(len(dst_xy))
    for s in range(0, len(dst_xy), 1000):                      # 1000 rows at a time keeps memory small
        d2 = ((dst_xy[s:s + 1000, None, :] - src_xy[None, :, :]) ** 2).sum(-1)
        if exclude_self:
            d2[d2 == 0] = np.inf
        idx[s:s + 1000] = d2.argmin(1)
        dist[s:s + 1000] = np.sqrt(d2[np.arange(len(d2)), idx[s:s + 1000]])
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
                  "seaward_deg": [int(round(a)) for a in axis_deg]},
        "units": {"u": "cm/s east", "v": "cm/s north", "z": "cm, model datum"},
        "frames": frames,
    }
    return data, warning


def build(now: datetime) -> tuple[dict, str]:
    return parse(fetch(now), now)
