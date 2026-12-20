"""Save a daily snapshot of every published data file into archive/ (committed to the repo).

Run once a day by the scheduled job (see .github/workflows/update.yml), right
after the normal pipeline run. Why:
  1. History for later. Each snapshot already holds a day or more of readings
     (tides: last 24 h observed; flow: last 30 h; Bonneville: 14 days), so one
     snapshot per day adds up to a continuous record. It's needed for accuracy
     checks (Stage 7) and anything predictive.
  2. Keeps the schedule alive. GitHub disables scheduled jobs in a public repo
     after 60 days without a commit. This daily commit prevents that.

Two kinds of snapshot:
  * daily (13:17 UTC): every data file → archive/YYYY/MM/DD/<source_id>.json.gz
  * forecast (01:17, 07:17, 19:17 UTC): only forecast sources (modules with
    ARCHIVE_INTRADAY = True) → archive/YYYY/MM/DD/<source_id>_HHMMZ.json.gz
    Forecasts change every few hours and each issue matters for accuracy checks
    (a 6-hour-ahead forecast vs a 24-hour-ahead one). Observations don't need this,
    since their daily snapshot already covers 24+ hours.
Gzip shrinks the JSON about 10x.
Read one back with:  python -c "import gzip,json;print(json.load(gzip.open('path')))"

Usage (after python -m pipeline.run has filled web/data/):
    python -m pipeline.archive             # daily: everything
    python -m pipeline.archive --forecasts # forecast sources only, time-stamped
"""

import argparse
import gzip
import shutil
from datetime import datetime, timezone

from pipeline import config
from pipeline.sources import SOURCES

ARCHIVE_DIR = config.REPO_ROOT / "archive"


def skipped_source_ids() -> set[str]:
    """Sources that opt OUT of archiving entirely (ARCHIVE_DAILY = False), e.g. big model
    output that the provider already archives (currents_sscofs)."""
    return {m.SOURCE_ID for m in SOURCES if getattr(m, "ARCHIVE_DAILY", True) is False}


def forecast_source_ids() -> set[str]:
    """IDs of sources that opt in to the extra forecast snapshots."""
    return {m.SOURCE_ID for m in SOURCES if getattr(m, "ARCHIVE_INTRADAY", False)}


def snapshot(now: datetime | None = None, forecasts_only: bool = False) -> list[str]:
    """Copy web/data/*.json into today's archive folder as .json.gz. Returns files written.
    forecasts_only=True: just the forecast sources, with the UTC time in the file name."""
    now = now or datetime.now(timezone.utc)
    day_dir = ARCHIVE_DIR / now.strftime("%Y/%m/%d")       # UTC date folders
    day_dir.mkdir(parents=True, exist_ok=True)
    wanted = forecast_source_ids() if forecasts_only else None
    skipped = skipped_source_ids()
    written = []
    for src in sorted(config.OUTPUT_DIR.glob("*.json")):
        if src.stem in skipped:
            continue                                        # provider archives it; see the source module
        if wanted is not None and src.stem not in wanted:
            continue                                        # not a forecast source
        suffix = now.strftime("_%H%MZ") if forecasts_only else ""   # e.g. wind_forecast_nws_0717Z
        dest = day_dir / f"{src.stem}{suffix}.json.gz"
        with src.open("rb") as fin, gzip.open(dest, "wb") as fout:
            shutil.copyfileobj(fin, fout)                   # stream copy, compressing on the way
        written.append(str(dest.relative_to(config.REPO_ROOT)))
    return written


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Archive published data files.")
    parser.add_argument("--forecasts", action="store_true", help="forecast sources only, time-stamped")
    args = parser.parse_args()
    files = snapshot(forecasts_only=args.forecasts)
    print(f"archived {len(files)} files")
    for f in files:
        print("  ", f)
