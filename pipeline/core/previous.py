"""Download the currently published copy of a data file from the live site.

Each GitHub Actions run starts on a fresh computer with no memory of earlier
runs. To (a) fall back to the last good data when a source fails and (b) carry
"last successful update" times forward in status.json, we read the files the
previous run already published to GitHub Pages.
"""

import requests

from pipeline import config
from pipeline.core.http import is_offline


def fetch_previous(filename: str) -> dict | None:
    """Return the published JSON for web/data/<filename>, or None if unavailable.

    Never raises. If the site is down, the file doesn't exist yet (first run
    ever), or we're offline, the caller just proceeds without a fallback.
    """
    if is_offline():
        return None  # tests and local previews don't touch the live site
    url = f"{config.SITE_URL}/data/{filename}"
    try:
        response = requests.get(url, headers={"User-Agent": config.USER_AGENT},
                                timeout=config.HTTP_TIMEOUT_SECONDS)
        if response.status_code != 200:
            return None          # e.g. 404 on the very first run
        return response.json()
    except (requests.RequestException, ValueError):
        return None              # network trouble or garbled file: no fallback
