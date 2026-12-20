"""The single place where the pipeline talks to the internet.

Every source calls get_json() instead of using requests directly. That gives
us, in one spot:
  * consistent timeouts, retries and User-Agent for every source
  * "offline mode": tests and local previews read saved sample files from
    tests/fixtures/ instead of hitting the network, through the exact same code
    path the live run uses
"""

import json      # parse JSON text into Python dicts/lists
import os        # read the offline-mode environment variable and secrets for redaction
import re        # pattern matching used by redact()
import time      # sleep between retries

import requests  # the standard Python library for making web requests

from pipeline import config


class FetchError(Exception):
    """Raised when a source can't get usable data. run.py catches it, marks that
    one source as failed, and keeps going with the others."""


# Offline mode is switched on by run.py --offline or by tests, through an
# environment variable so every module sees the same setting without having
# to pass a flag through every function call.
OFFLINE_ENV_VAR = "COLUMBIA_MOUTH_OFFLINE"


def is_offline() -> bool:
    """True when we should read fixtures instead of the internet."""
    return os.environ.get(OFFLINE_ENV_VAR) == "1"


def get_json(url: str, params: dict | None = None, *, fixture: str) -> dict:
    """Fetch a URL and return its JSON body as a Python dict.

    url:     the endpoint to call
    params:  query-string parameters (requests builds the ?a=1&b=2 part for us)
    fixture: file name in tests/fixtures/ to use instead when offline. Required,
             so every request a source makes has a saved sample to test against.
    """
    text = get_text(url, params, fixture=fixture)
    try:
        return json.loads(text)
    except ValueError as exc:                      # body wasn't JSON (e.g. an HTML error page)
        raise FetchError(f"response was not JSON: {url} ({exc})") from exc


def get_text(url: str, params: dict | None = None, *, fixture: str) -> str:
    """Fetch a URL and return the body as text (for CSV and other non-JSON sources).
    Same timeouts, retries, and offline-fixture behavior as get_json()."""
    return get_bytes(url, params, fixture=fixture).decode("utf-8", errors="replace")


def get_bytes(url: str, params: dict | None = None, *, fixture: str) -> bytes:
    """Fetch a URL and return the raw body (for PDFs and other binary files).
    All the other get_* functions go through here: one place for retries and offline mode."""
    if is_offline():
        # Offline: read the saved sample and return it exactly as if it had
        # come from the network. A missing fixture is a test-setup bug, so
        # fail loudly with a clear message.
        path = config.FIXTURES_DIR / fixture
        if not path.exists():
            raise FetchError(f"offline mode: fixture not found: {path}")
        return path.read_bytes()

    wait = config.HTTP_RETRY_WAIT_SECONDS          # first pause length; doubles each retry
    last_error: Exception | None = None             # remember why the last attempt failed
    for attempt in range(1, config.HTTP_RETRIES + 1):
        try:
            response = requests.get(
                url,
                params=params,
                headers={"User-Agent": config.USER_AGENT},
                timeout=config.HTTP_TIMEOUT_SECONDS,
            )
            response.raise_for_status()   # turn 4xx/5xx HTTP codes into an exception
            return response.content       # raw bytes; get_text()/get_json() decode as needed
        except requests.RequestException as exc:
            last_error = exc                         # keep it for the final error message
            status = getattr(getattr(exc, "response", None), "status_code", None)
            if status == 404:
                break                                # missing file: retrying won't help
            if attempt < config.HTTP_RETRIES:        # don't sleep after the final attempt
                time.sleep(wait)
                wait *= 2                            # back off: 5s, 10s, ...
    # All attempts failed. Report the URL and the underlying reason, so the
    # status page message is actually useful for diagnosing the problem.
    # redact() strips secrets: requests' error text often includes the full URL
    # with ?token=..., and this message ends up on the PUBLIC status page.
    raise FetchError(redact(f"request failed after {attempt} attempt(s): {url} ({last_error})"))


# Query-string keys whose values must never appear in messages or logs.
_SECRET_PARAM = re.compile(r"(?i)\b(token|api_key|apikey|key)=([^&\s)'\"]+)")


def redact(text: str) -> str:
    """Replace secret query values with REDACTED, e.g. '...?token=abc123' → '...?token=REDACTED'.
    Also replaces any secret values set in environment variables, in case they appear elsewhere."""
    text = _SECRET_PARAM.sub(r"\1=REDACTED", text)
    for env_name in ("SYNOPTIC_TOKEN", "USGS_API_KEY"):
        secret = os.environ.get(env_name)
        if secret and len(secret) >= 8:              # don't "redact" empty/trivial strings
            text = text.replace(secret, "REDACTED")
    return text
