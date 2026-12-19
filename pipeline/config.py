"""Shared settings for the whole pipeline.

Anything that more than one module needs to agree on lives here, so it only
has to change in one place.
"""

from pathlib import Path  # Path makes folder/file handling work the same on any OS

# Root of the repository: this file is pipeline/config.py, so go up two levels.
REPO_ROOT = Path(__file__).resolve().parent.parent

# Where the pipeline writes the JSON files the web app reads.
# GitHub Pages publishes the whole web/ folder, so web/data/ ends up at
# https://<site>/data/<source_id>.json
OUTPUT_DIR = REPO_ROOT / "web" / "data"

# Saved sample responses used by tests and by offline mode (--offline).
FIXTURES_DIR = REPO_ROOT / "tests" / "fixtures"

# Public address of the published app. Used to download the last good copy of
# each data file so a failed run can fall back to it (see core/previous.py).
SITE_URL = "https://lastoneracing-lgtm.github.io/columbia-mouth"

# Identifies us politely to data providers. NOAA and NWS ask that automated
# clients send a descriptive User-Agent with a way to reach the maintainer.
USER_AGENT = "columbia-mouth/0.1 (personal fishing-conditions app; github.com/lastoneracing-lgtm/columbia-mouth)"

# In offline mode the pipeline pretends it is this moment, the time the saved
# sample responses in tests/fixtures/ were captured. Otherwise the sample data
# would always look hours old and every source would show a warning.
FIXTURE_NOW = "2026-12-19T23:30:00Z"

# Network behavior shared by every source.
HTTP_TIMEOUT_SECONDS = 30   # give up on a single request after this long
HTTP_RETRIES = 3            # total attempts per request before declaring failure
HTTP_RETRY_WAIT_SECONDS = 5  # pause between attempts (doubles each retry)
