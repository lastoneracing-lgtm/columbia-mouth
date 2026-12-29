"""One-time builder: NOAA BlueTopo bathymetry → web/depth/depth.png + web/depth/depth.json.

Run from the repo root (needs rasterio, numpy, pillow, pyogrio, shapely, and network access to
noaa-ocs-nationalbathymetry-pds.s3.amazonaws.com):
    python -m tools.build_depth_grid            # inner 50 m grid → depth.png / depth.json
    python -m tools.build_depth_grid outer      # wide 100 m base map → depth_outer.png / depth_outer.json

Two grids (2026-12-29): the 50 m inner grid covers the fishing area (Buoy 10 → Tongue Point) in detail;
the 100 m OUTER grid is the wide, phone-shaped base map (ocean, coast, more river and land) drawn underneath.
For the outer grid the tiles are read from their built-in reduced-resolution copies ("overviews"), so the
download is a few MB per tile instead of the full 4 m data.

What it does:
  1. Reads the BlueTopo tile index (GeoPackage) and finds the tiles covering our box.
  2. Reads each tile's Elevation band at full 4 m resolution and resamples onto our 50 m
     lat/lon grid, keeping the SHALLOWEST value in each 50 m square (Resampling.max on
     elevation). A shoal is never hidden by averaging. (~8 MB download per tile.)
  3. Converts NAVD88 elevation → depth below MLLW (chart datum) using the MLLW–NAVD88
     offsets NOAA publishes at three tide stations, blended by longitude.
  4. Packs depth into a PNG (no extra library needed in the browser):
       value = round((depth_m + 20) * 100)   → centimeters, offset so drying flats (negative depth) fit
       R = value // 256, G = value % 256, B = 0, A = 255 for water, A = 0 for land/no data
     The browser decodes it with canvas getImageData.

Bathymetry changes slowly, but the mouth shoals and gets dredged. Re-run this when BlueTopo
updates (the tile index lists delivery dates) or at least once a season.
"""

import json
import os
from datetime import datetime, timezone

import numpy as np

from pipeline import config

BUCKET = "https://noaa-ocs-nationalbathymetry-pds.s3.amazonaws.com"
LAT0 = 46.23
# name → (box, cell size m, which overview to read: None = full resolution, 1 = ~16 m, 2 = ~32 m …)
GRIDS = {
    "depth": ({"west": -124.12, "east": -123.72, "south": 46.15, "north": 46.32}, 50, None),   # the v1 currents box
    # roughly phone-shaped (≈1.75 tall : 1 wide): Seaside → Willapa Bay, 8–10 km of ocean, upriver past Svensen
    "depth_outer": ({"west": -124.25, "east": -123.59, "south": 45.84, "north": 46.64}, 100, 2),
}
BOX, CELL_M, OVERVIEW = GRIDS["depth"]        # set per run by main()
DLAT = CELL_M / 111_320.0
DLON = CELL_M / (111_320.0 * np.cos(np.radians(LAT0)))

# MLLW height relative to NAVD88 (m) at tide stations, from NOAA CO-OPS datums (epoch 1983–2001),
# fetched 2026-12-19: MLLW − NAVD88 for 9440581 Cape Disappointment, 9439011 Hammond, 9439040 Astoria.
MLLW_IN_NAVD88 = [(-124.0463, -0.141), (-123.9450, -0.017), (-123.7683, 0.066)]

OFFSET_M = 20.0          # encoding offset so depths down to −20 m (i.e. land/flats up to 20 m) fit
LAND_ABOVE_MLLW_M = 4.0  # anything higher than this above MLLW is treated as land (never wet)

OUT_DIR = config.REPO_ROOT / "web" / "depth"


def tile_list():
    """BlueTopo tiles intersecting BOX: [(tile, url, delivered)] from the newest tile index."""
    import re
    import pyogrio
    import requests
    listing = requests.get(BUCKET, params={"list-type": "2", "prefix": "BlueTopo/_BlueTopo_Tile_Scheme/"},
                           timeout=60).text
    gpkg = sorted(re.findall(r"<Key>([^<]+\.gpkg)</Key>", listing))[-1]          # newest index file
    path = "/tmp/bluetopo_scheme.gpkg"
    with open(path, "wb") as f:
        f.write(requests.get(f"{BUCKET}/{gpkg}", timeout=300).content)
    meta, _, geom, fields = pyogrio.raw.read(path, bbox=(BOX["west"], BOX["south"], BOX["east"], BOX["north"]))
    names = list(meta["fields"])
    rows = [{n: fields[j][i] for j, n in enumerate(names)} for i in range(len(geom))]
    return [(r["tile"], r["GeoTIFF_Link"], str(r["Delivered_Date"])) for r in rows if r["GeoTIFF_Link"]], gpkg


def main(name="depth"):
    global BOX, CELL_M, OVERVIEW, DLAT, DLON
    BOX, CELL_M, OVERVIEW = GRIDS[name]
    DLAT = CELL_M / 111_320.0
    DLON = CELL_M / (111_320.0 * np.cos(np.radians(LAT0)))
    import rasterio
    from rasterio.transform import from_origin
    from rasterio.warp import Resampling, reproject
    from PIL import Image

    os.environ.setdefault("GDAL_CURL_CA_BUNDLE", os.environ.get("SSL_CERT_FILE", ""))
    nx = int(np.ceil((BOX["east"] - BOX["west"]) / DLON))
    ny = int(np.ceil((BOX["north"] - BOX["south"]) / DLAT))
    dst_transform = from_origin(BOX["west"], BOX["north"], DLON, DLAT)       # row 0 = NORTH edge
    elev = np.full((ny, nx), np.nan, dtype="float32")                        # NAVD88 elevation, m

    tiles, index_name = tile_list()
    print(f"{len(tiles)} tiles from {index_name}")
    for tile, url, delivered in tiles:
        opts = {} if OVERVIEW is None else {"overview_level": OVERVIEW}   # reduced-resolution copy for the wide grid
        with rasterio.open(f"/vsicurl/{url}", **opts) as src:
            band = src.read(1)                                                # full 4 m Elevation band
            part = np.full((ny, nx), np.nan, dtype="float32")
            reproject(band, part, src_transform=src.transform, src_crs=src.crs, src_nodata=np.nan,
                      dst_transform=dst_transform, dst_crs="EPSG:4269", dst_nodata=np.nan,
                      resampling=Resampling.max)                              # shallowest (highest) wins
            elev = np.fmax(elev, part)                                        # merge tiles, ignoring NaN
        print(f"  {tile} ({delivered})")

    # NAVD88 elevation → depth below MLLW. MLLW offset blended by longitude between the stations.
    lons = BOX["west"] + (np.arange(nx) + 0.5) * DLON
    st_lon, st_off = zip(*MLLW_IN_NAVD88)
    mllw = np.interp(lons, st_lon, st_off)[None, :]                         # (1, nx), broadcast over rows
    depth = mllw - elev                                                       # + = below MLLW (water)
    water = ~np.isnan(depth) & (depth > -LAND_ABOVE_MLLW_M)

    value = np.clip(np.round((np.nan_to_num(depth) + OFFSET_M) * 100), 0, 65535).astype(np.uint32)
    rgba = np.zeros((ny, nx, 4), dtype=np.uint8)
    rgba[..., 0] = value // 256
    rgba[..., 1] = value % 256
    rgba[..., 3] = np.where(water, 255, 0)
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    Image.fromarray(rgba, "RGBA").save(OUT_DIR / f"{name}.png", optimize=True)

    meta = {
        "source": "NOAA BlueTopo (Office of Coast Survey), CC0",
        "tile_index": index_name,
        "tiles": [{"tile": t, "delivered": d} for t, _, d in tiles],
        "built": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "grid": {"west": BOX["west"], "north": BOX["north"], "dlon": round(float(DLON), 8),
                 "dlat": round(float(DLAT), 8), "nx": nx, "ny": ny, "cell_m": CELL_M, "row0": "north"},
        "encoding": {"value": "R*256+G", "depth_m": "value/100 - 20", "alpha0": "land/no data",
                     "datum": "depth below MLLW (negative = dries at MLLW)", "aggregation": "shallowest in cell"},
        "mllw_in_navd88": [{"lon": lo, "m": off} for lo, off in MLLW_IN_NAVD88],
    }
    (OUT_DIR / f"{name}.json").write_text(json.dumps(meta, indent=1))
    d = depth[water]
    print(f"grid {nx}x{ny}, water cells {water.sum()}, depth range {d.min():.1f} to {d.max():.1f} m, "
          f"png {(OUT_DIR / f'{name}.png').stat().st_size // 1024} KB")


if __name__ == "__main__":
    import sys
    main("depth_outer" if sys.argv[1:] == ["outer"] else "depth")
