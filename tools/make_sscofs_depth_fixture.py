"""Build tests/fixtures/sscofs_depth_subset.npz from a REAL SSCOFS run (all 10 layers + salinity + temperature).

Reads 3 forecast hours of the newest run with the depth source's own fetch(), then keeps
every 4th model cell and corner (node) so the fixture stays small but is genuine model
output. Run from the repo root:
    python -m tools.make_sscofs_depth_fixture
Needs network access to noaa-nos-ofs-pds.s3.amazonaws.com.
"""

from datetime import datetime, timezone

import numpy as np

from pipeline import config
from pipeline.sources import currents_depth_sscofs as d

d.FORECAST_HOURS = [0, 3, 6]                  # just 3 hours for the fixture
d.fetch_previous = lambda *_: None            # always read NOAA (don't reuse the published file)
raw = d.fetch(datetime.now(timezone.utc))

E, N = slice(None, None, 4), slice(None, None, 4)       # every 4th cell / node
out = {
    "cycle": np.array(raw["cycle"].isoformat()), "times": raw["times"],
    # per model cell (element)
    "lonc": raw["lonc"][E], "latc": raw["latc"][E], "h_e": raw["h_e"][E], "sig_e": raw["sig_e"][:, E],
    "u": raw["u"][:, :, E], "v": raw["v"][:, :, E], "zeta_e": raw["zeta_e"][:, E],
    # per model corner (node)
    "lon": raw["lon"][N], "lat": raw["lat"][N], "h": raw["h"][N], "sig_n": raw["sig_n"][:, N],
    "s": raw["s"][:, :, N], "temp": raw["temp"][:, :, N], "zeta": raw["zeta"][:, N],
}
np.savez_compressed(config.FIXTURES_DIR / "sscofs_depth_subset.npz",
                    **{k: (v.astype(np.float32) if v.dtype == np.float64 and k != "times" else v)
                       for k, v in out.items()})
print("saved depth fixture for cycle", raw["cycle"], len(out["lonc"]), "cells", len(out["lon"]), "nodes")
