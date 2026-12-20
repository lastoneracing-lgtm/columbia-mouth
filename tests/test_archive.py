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


def test_forecast_snapshot_only_forecast_sources(tmp_path, monkeypatch):
    out = tmp_path / "data"
    out.mkdir()
    for name in ("wind_forecast_nws", "tides_astoria", "status"):
        (out / f"{name}.json").write_text("{}")
    monkeypatch.setattr(config, "OUTPUT_DIR", out)
    monkeypatch.setattr(archive, "ARCHIVE_DIR", tmp_path / "archive")
    monkeypatch.setattr(config, "REPO_ROOT", tmp_path)
    files = archive.snapshot(datetime(2026, 12, 20, 7, 17, tzinfo=timezone.utc), forecasts_only=True)
    assert files == ["archive/2026/12/20/wind_forecast_nws_0717Z.json.gz"]   # time-stamped, forecasts only


def test_opted_out_sources_not_archived(tmp_path, monkeypatch):
    out = tmp_path / "data"
    out.mkdir()
    for name in ("currents_sscofs", "tides_astoria"):
        (out / f"{name}.json").write_text("{}")
    monkeypatch.setattr(config, "OUTPUT_DIR", out)
    monkeypatch.setattr(archive, "ARCHIVE_DIR", tmp_path / "archive")
    monkeypatch.setattr(config, "REPO_ROOT", tmp_path)
    files = archive.snapshot(datetime(2026, 12, 20, 13, 17, tzinfo=timezone.utc))
    assert files == ["archive/2026/12/20/tides_astoria.json.gz"]     # currents skipped (NOAA keeps them)
