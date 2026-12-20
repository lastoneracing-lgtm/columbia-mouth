"""Tests for pipeline/run.py failure handling: a broken source must stay contained."""

import json
import types

import pytest

from pipeline import config, run
from pipeline.core.envelope import make_envelope


def fake_source(build):
    """A minimal stand-in source module with the required constants."""
    return types.SimpleNamespace(SOURCE_ID="fake", NAME="Fake source", SCHEMA_VERSION=1,
                                 MAX_AGE_MINUTES=60, build=build)


def broken_build(now):
    raise RuntimeError("upstream exploded")


@pytest.fixture
def out_dir(tmp_path, monkeypatch):
    """Write outputs to a temporary folder instead of web/data/."""
    monkeypatch.setattr(config, "OUTPUT_DIR", tmp_path)
    return tmp_path


def test_failure_without_previous_writes_error(out_dir, fixture_now, monkeypatch):
    monkeypatch.setattr(run, "fetch_previous", lambda name: None)       # no earlier copy exists
    line = run.run_source(fake_source(broken_build), fixture_now, {})
    assert line["status"] == "error"
    assert "upstream exploded" in line["message"]
    written = json.loads((out_dir / "fake.json").read_text())
    assert written["status"] == "error" and written["data"] is None


def test_failure_with_previous_republishes_stale(out_dir, fixture_now, monkeypatch):
    old = make_envelope(source_id="fake", name="Fake source", schema_version=1, status="ok",
                        message="", generated_at="2026-12-19T20:00:00Z", data={"x": 1})
    monkeypatch.setattr(run, "fetch_previous", lambda name: old)
    prev_status = {"fake": {"last_success": "2026-12-19T20:00:00Z"}}
    line = run.run_source(fake_source(broken_build), fixture_now, prev_status)
    assert line["status"] == "stale"
    assert line["last_success"] == "2026-12-19T20:00:00Z"              # carried forward
    written = json.loads((out_dir / "fake.json").read_text())
    assert written["data"] == {"x": 1}                                   # old data kept
    assert written["generated_at"] == "2026-12-19T20:00:00Z"             # original age kept


def test_warning_status(out_dir, fixture_now):
    line = run.run_source(fake_source(lambda now: ({"x": 1}, "looks odd")), fixture_now, {})
    assert line["status"] == "warning" and line["message"] == "looks odd"


def test_full_offline_run_writes_all_files(out_dir):
    assert run.main(["--offline"]) == 0
    status = json.loads((out_dir / "status.json").read_text())
    assert [s["status"] for s in status["sources"]] == ["ok"] * len(status["sources"])
    for s in status["sources"]:
        assert (out_dir / f"{s['source_id']}.json").exists()


def test_envelope_rejects_bad_status():
    with pytest.raises(ValueError):
        make_envelope(source_id="x", name="x", schema_version=1, status="OK",
                      message="", generated_at="", data=None)


def test_secrets_are_redacted_from_public_messages(out_dir, fixture_now, monkeypatch):
    # A failing request's error text can contain the full URL with ?token=... ;
    # status.json is public, so the token must never appear there.
    monkeypatch.setenv("SYNOPTIC_TOKEN", "supersecret12345")
    def leaky_build(now):
        raise RuntimeError("401 for url: https://api.synopticdata.com/v2/x?stid=A&token=supersecret12345&vars=w")
    monkeypatch.setattr(run, "fetch_previous", lambda name: None)
    line = run.run_source(fake_source(leaky_build), fixture_now, {})
    assert "supersecret12345" not in line["message"]
    assert "token=REDACTED" in line["message"]
    assert "supersecret12345" not in (out_dir / "fake.json").read_text()
