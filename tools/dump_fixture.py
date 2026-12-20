"""Print a source's RAW live response so it can be saved as a test fixture.

Used when Claude's workspace can't reach an API directly but GitHub can.
Run via Actions tab → "Probe Synoptic stations" (with dump enabled), then copy
the JSON between the markers into tests/fixtures/<name>.json.

Usage: python -m tools.dump_fixture wind_live   (run from the repo root)
Secrets are redacted from the output.
"""

import importlib
import json
import sys
from datetime import datetime, timezone

from pipeline.core.http import redact

name = sys.argv[1]
module = importlib.import_module(f"pipeline.sources.{name}")
raw = module.fetch(datetime.now(timezone.utc))          # live fetch, no parsing
print("=====FIXTURE-BEGIN=====")
print(redact(json.dumps(raw)))
print("=====FIXTURE-END=====")
