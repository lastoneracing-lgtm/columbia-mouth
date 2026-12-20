"""Tests for pipeline/archive.py (daily snapshot)."""

import gzip
import json
from datetime import datetime, timezone

from pipeline import archive, config


def test_snapshot_writes_gzipped_copies(tmp_path, monkeypatch):
    out = tmp_path / "data"
    out.mkdir()
    (out / "tides_astoria.json").write_text(json.dumps({"source_id": "tides_astoria", "data": {"x": 1}}))
    (out / "status.json").write_text(json.dumps({"sources": []}))
    monkeypatch.setattr(config, "OUTPUT_DIR", out)                   # read from temp data folder
    monkeypatch.setattr(archive, "ARCHIVE_DIR", tmp_path / "archive")  # write to temp archive
    monkeypatch.setattr(config, "REPO_ROOT", tmp_path)

    files = archive.snapshot(datetime(2026, 12, 20, 13, 17, tzinfo=timezone.utc))
    assert files == ["archive/2026/12/20/status.json.gz", "archive/2026/12/20/tides_astoria.json.gz"]
    restored = json.load(gzip.open(tmp_path / files[1]))
    assert restored["data"] == {"x": 1}                               # round-trips exactly
