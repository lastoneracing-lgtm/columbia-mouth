"""Shared test setup. pytest loads this automatically before any test runs."""

import json
from datetime import datetime

import pytest

from pipeline import config
from pipeline.core.http import OFFLINE_ENV_VAR


@pytest.fixture(autouse=True)
def offline(monkeypatch):
    """Every test runs in offline mode, so tests never touch the internet.
    monkeypatch undoes the change automatically after each test."""
    monkeypatch.setenv(OFFLINE_ENV_VAR, "1")


@pytest.fixture
def fixture_now() -> datetime:
    """The moment the saved samples were captured (config.FIXTURE_NOW)."""
    return datetime.fromisoformat(config.FIXTURE_NOW.replace("Z", "+00:00"))


@pytest.fixture
def load_fixture():
    """Helper: load a tests/fixtures/ JSON file by name, e.g. load_fixture('x.json')."""
    return lambda name: json.loads((config.FIXTURES_DIR / name).read_text())
