"""The standard wrapper ("envelope") around every data file the app reads.

Every web/data/<source_id>.json has the same outer fields, so the web app and
the status page can handle any source the same way. Only the inner "data"
field differs per source (documented in docs/SOURCES.md).
"""

import json
from datetime import datetime, timezone
from pathlib import Path

# The only allowed status values. Meanings are in docs/ARCHITECTURE.md.
STATUSES = ("ok", "warning", "stale", "error")


def utc_iso(dt: datetime) -> str:
    """Format a datetime as UTC ISO-8601 with a trailing Z, e.g. 2026-12-19T23:30:00Z.
    Every time value in our data files uses this one format."""
    return dt.astimezone(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def make_envelope(*, source_id: str, name: str, schema_version: int, status: str,
                  message: str, generated_at: str, data: dict | None) -> dict:
    """Build the envelope dict. Keyword-only arguments (the *) make every call
    spell out each field, which prevents mixing up the order."""
    if status not in STATUSES:
        # Catch typos like "OK" or "failed" during testing, not on the phone.
        raise ValueError(f"invalid status {status!r}; must be one of {STATUSES}")
    return {
        "source_id": source_id,
        "name": name,
        "schema_version": schema_version,
        "status": status,
        "message": message,
        "generated_at": generated_at,
        "data": data,
    }


def write_json(path: Path, obj: dict) -> None:
    """Write a dict to disk as compact JSON, creating the folder if needed.
    Compact (no indentation) keeps files small for phones on cell service."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, separators=(",", ":")))
