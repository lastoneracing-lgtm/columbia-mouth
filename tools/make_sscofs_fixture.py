"""Build tests/fixtures/sscofs_box_subset.npz from a REAL SSCOFS run.

Keeps every 4th model cell/node inside our box and 3 forecast hours, so the
fixture stays small (~100 KB) but is genuine model output. Run from the repo root:
    python -m tools.make_sscofs_fixture
Needs network access to noaa-nos-ofs-pds.s3.amazonaws.com.
"""

from datetime import datetime, timezone

import numpy as np

from pipeline import config
from pipeline.sources import currents_sscofs as c

now = datetime.now(timezone.utc)
cycle, stem = c.find_latest_cycle(now)
c.FORECAST_HOURS = [0, 3, 6]                       # just 3 hours for the fixture
# fetch() would reuse the published file if the cycle matches, so read directly:
first = c._open_remote(f"{stem}.f000.nc")
lonc, latc = first["lonc"][:] - 360.0, first["latc"][:]
lon, lat = first["lon"][:] - 360.0, first["lat"][:]
B = c.BOX
ie = np.where((lonc >= B["west"]) & (lonc <= B["east"]) & (latc >= B["south"]) & (latc <= B["north"]))[0][::4]
inod = np.where((lon >= B["west"]) & (lon <= B["east"]) & (lat >= B["south"]) & (lat <= B["north"]))[0][::4]
times, us, vs, zs = [], [], [], []
for hh in c.FORECAST_HOURS:
    f = first if hh == 0 else c._open_remote(f"{stem}.f{hh:03d}.nc")
    times.append(float(f["time"][0]))
    us.append(c._read_range(f["u"], (0, 0), ie))
    vs.append(c._read_range(f["v"], (0, 0), ie))
    zs.append(c._read_range(f["zeta"], (0,), inod))
np.savez_compressed(config.FIXTURES_DIR / "sscofs_box_subset.npz",
                    cycle=np.array(cycle.isoformat()), lonc=lonc[ie], latc=latc[ie], lon=lon[inod], lat=lat[inod],
                    h=c._read_range(first["h"], (), inod), times=np.array(times),
                    u=np.array(us), v=np.array(vs), zeta=np.array(zs))
print("saved fixture for cycle", cycle, len(ie), "cells", len(inod), "nodes")
