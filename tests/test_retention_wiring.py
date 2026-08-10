"""The retention policy has to actually run.

It was fully implemented and unit-tested but never constructed outside the test suite:
nothing in the server ever built a RetentionPolicy or read retention.interval_hours, so
no sweep ever happened and the snapshot tree grew without bound (135 GB in three weeks
on the author's install). These tests guard the wiring, not the pruning logic.
"""
import asyncio
import os
from pathlib import Path
from types import SimpleNamespace
from typing import Iterator

import pytest

from core.config import Config, load_config
from storage.database import Database
from storage.retention import RetentionPolicy


@pytest.fixture()
def db(tmp_path: Path) -> Iterator[Database]:
    d = Database(tmp_path / "r.db")
    yield d
    d.close()


def _config(tmp_path: Path, text: str) -> Config:
    p = tmp_path / "c.yaml"
    p.write_text(text, encoding="utf-8")
    return load_config(p)


def test_interval_seconds_from_config(db: Database, tmp_path: Path) -> None:
    config = _config(tmp_path, "retention:\n  interval_hours: 2.0\n")
    assert RetentionPolicy(config, db, tmp_path).interval_seconds == 7200.0


def test_interval_seconds_has_a_floor(db: Database, tmp_path: Path) -> None:
    # A misconfigured 0 would spin the sweep loop against the whole snapshot tree.
    config = _config(tmp_path, "retention:\n  interval_hours: 0\n")
    assert RetentionPolicy(config, db, tmp_path).interval_seconds >= 60.0


def test_built_policy_targets_the_real_snapshot_tree(
    db: Database, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The policy the server builds must point at <data_dir>/snapshots, the tree the
    # snapshot writer and the storage endpoint actually use.
    import server.app as app

    now = 1_000_000.0
    data_dir = tmp_path / "data"
    old = data_dir / "snapshots" / "2026-01-01" / "old.jpg"
    old.parent.mkdir(parents=True)
    old.write_bytes(b"x" * 10)
    os.utime(old, (now - 40 * 86400, now - 40 * 86400))

    config = _config(tmp_path, "retention:\n  enabled: true\n  max_age_days: 30\n")
    monkeypatch.setattr(
        app, "backend", SimpleNamespace(config=config, db=db, data_dir=data_dir))

    policy = app.build_retention_policy()
    assert policy is not None
    policy.run_once(now)
    assert not old.exists()


def test_build_retention_policy_without_backend(
    monkeypatch: pytest.MonkeyPatch
) -> None:
    import server.app as app

    monkeypatch.setattr(app, "backend", None)
    assert app.build_retention_policy() is None


def test_startup_schedules_the_retention_sweep() -> None:
    # The actual bug: the sweep was never scheduled. Guard that startup launches it.
    import server.app as app

    async def go() -> set[str]:
        tasks = app.start_background_tasks()
        names = {t.get_name() for t in tasks}
        for t in tasks:
            t.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        return names

    assert "retention-sweep" in asyncio.run(go())
