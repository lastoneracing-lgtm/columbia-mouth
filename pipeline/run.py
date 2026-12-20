"""Run every data source and write the files the web app reads.

Usage:
    python -m pipeline.run            # live: fetch from the real sources
    python -m pipeline.run --offline  # use saved samples in tests/fixtures/

For each source in pipeline/sources/__init__.py:
    success  → write web/data/<id>.json with status "ok" (or "warning")
    failure  → republish the last good copy from the live site as "stale",
               or write an "error" file if there is no earlier copy
Then write web/data/status.json summarizing every source.

The script exits with code 0 even when sources fail. A broken source shouldn't
stop the rest of the app from being published. Failures show on the status page.
"""

import argparse
import os
import traceback
from datetime import datetime, timezone

from pipeline import config
from pipeline.core.envelope import make_envelope, utc_iso, write_json
from pipeline.core.http import OFFLINE_ENV_VAR, redact
from pipeline.core.previous import fetch_previous
from pipeline.sources import SOURCES


def run_source(module, now: datetime, previous_status: dict) -> dict:
    """Run one source module. Never raises. Returns its line for status.json."""
    now_iso = utc_iso(now)
    prev_line = previous_status.get(module.SOURCE_ID, {})   # last run's status line, if any
    out_path = config.OUTPUT_DIR / f"{module.SOURCE_ID}.json"

    try:
        data, warning = module.build(now)                    # fetch + parse + validate
        status = "warning" if warning else "ok"
        envelope = make_envelope(source_id=module.SOURCE_ID, name=module.NAME,
                                 schema_version=module.SCHEMA_VERSION, status=status,
                                 message=warning, generated_at=now_iso, data=data)
        write_json(out_path, envelope)
        print(f"[{status}] {module.SOURCE_ID} {warning}")
        return {"source_id": module.SOURCE_ID, "name": module.NAME, "status": status,
                "message": warning, "last_attempt": now_iso, "last_success": now_iso}

    except Exception as exc:  # deliberately broad: any bug in one source must stay contained
        # redact(): never let a token/key reach status.json, which is public
        message = redact(f"{type(exc).__name__}: {exc}")
        print(f"[FAIL] {module.SOURCE_ID} {message}")
        traceback.print_exc()                                # full detail in the Actions log

        previous = fetch_previous(f"{module.SOURCE_ID}.json")
        if previous and previous.get("data") is not None:
            # Fall back: republish the last good data, clearly marked stale,
            # keeping its original generated_at so the app can show its age.
            status = "stale"
            envelope = {**previous, "status": status, "message": message}
        else:
            status = "error"                                  # nothing to fall back on
            envelope = make_envelope(source_id=module.SOURCE_ID, name=module.NAME,
                                     schema_version=module.SCHEMA_VERSION, status=status,
                                     message=message, generated_at=now_iso, data=None)
        write_json(out_path, envelope)
        return {"source_id": module.SOURCE_ID, "name": module.NAME, "status": status,
                "message": message, "last_attempt": now_iso,
                "last_success": prev_line.get("last_success")}  # carry forward from last run


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Build Columbia Mouth data files.")
    parser.add_argument("--offline", action="store_true",
                        help="read tests/fixtures/ instead of the internet")
    args = parser.parse_args(argv)
    if args.offline:
        os.environ[OFFLINE_ENV_VAR] = "1"     # get_json() checks this

    if args.offline:
        # Pretend it's the moment the fixtures were captured (see config.FIXTURE_NOW).
        now = datetime.fromisoformat(config.FIXTURE_NOW.replace("Z", "+00:00"))
    else:
        now = datetime.now(timezone.utc)

    # Last published status.json, so last_success times survive between runs.
    prev = fetch_previous("status.json") or {}
    previous_status = {line["source_id"]: line for line in prev.get("sources", [])}

    lines = [run_source(module, now, previous_status) for module in SOURCES]
    write_json(config.OUTPUT_DIR / "status.json",
               {"generated_at": utc_iso(now), "sources": lines})
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
