"""Save a daily snapshot of every published data file into archive/ (committed to the repo).

Run once a day by the scheduled job (see .github/workflows/update.yml), right
after the normal pipeline run. Why:
  1. History for later. Each snapshot already holds a day or more of readings
     (tides: last 24 h observed; flow: last 30 h; Bonneville: 14 days), so one
     snapshot per day adds up to a continuous record. It's needed for accuracy
     checks (Stage 7) and anything predictive.
  2. Keeps the schedule alive. GitHub disables scheduled jobs in a public repo
     after 60 days without a commit. This daily commit prevents that.

Layout: archive/YYYY/MM/DD/<source_id>.json.gz (gzip shrinks the JSON about 10x).
Read one back with:  python -c "import gzip,json;print(json.load(gzip.open('path')))"

Usage: python -m pipeline.archive   (after python -m pipeline.run has filled web/data/)
"""

import gzip
import shutil
from datetime import datetime, timezone

from pipeline import config

ARCHIVE_DIR = config.REPO_ROOT / "archive"


def snapshot(now: datetime | None = None) -> list[str]:
    """Copy web/data/*.json into today's archive folder as .json.gz. Returns files written."""
    now = now or datetime.now(timezone.utc)
    day_dir = ARCHIVE_DIR / now.strftime("%Y/%m/%d")       # UTC date folders
    day_dir.mkdir(parents=True, exist_ok=True)
    written = []
    for src in sorted(config.OUTPUT_DIR.glob("*.json")):
        dest = day_dir / f"{src.stem}.json.gz"
        with src.open("rb") as fin, gzip.open(dest, "wb") as fout:
            shutil.copyfileobj(fin, fout)                   # stream copy, compressing on the way
        written.append(str(dest.relative_to(config.REPO_ROOT)))
    return written


if __name__ == "__main__":
    files = snapshot()
    print(f"archived {len(files)} files")
    for f in files:
        print("  ", f)
