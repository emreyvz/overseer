"""The server must not outlive the desktop window, and must close down exactly once."""
from __future__ import annotations

import json
import subprocess
import sys
import threading
from pathlib import Path

import pytest

import server.app as app_mod
from tests.test_languages import LANGS

ROOT = Path(__file__).resolve().parent.parent


class FakeBackend:
    def __init__(self) -> None:
        self.shutdowns = 0

    def shutdown(self) -> None:
        self.shutdowns += 1


@pytest.fixture
def fake(monkeypatch: pytest.MonkeyPatch) -> FakeBackend:
    b = FakeBackend()
    monkeypatch.setattr(app_mod, "backend", b)
    monkeypatch.setattr(app_mod, "build_retention_policy", lambda: None)
    monkeypatch.setattr(app_mod, "_closed", threading.Lock())
    return b


def test_closing_twice_releases_everything_once(fake: FakeBackend) -> None:
    app_mod._close()
    app_mod._close()
    assert fake.shutdowns == 1


def test_server_stops_when_the_window_process_dies(
    fake: FakeBackend, monkeypatch: pytest.MonkeyPatch
) -> None:
    exits: list[int] = []
    monkeypatch.setattr(app_mod.os, "_exit", exits.append)
    window = subprocess.Popen([sys.executable, "-c", "input()"], stdin=subprocess.PIPE)
    watch = threading.Thread(target=app_mod._exit_with_parent, args=(window.pid, 0.05), daemon=True)
    watch.start()
    watch.join(timeout=0.5)
    assert watch.is_alive() and not exits        # the window is open: keep serving
    window.kill()
    window.wait()
    watch.join(timeout=10)
    assert exits == [0] and fake.shutdowns == 1


def test_startup_screen_speaks_every_language() -> None:
    text = json.loads((ROOT / "web/electron/splash-text.json").read_text(encoding="utf-8"))
    assert set(text) == set(LANGS)
    for lang, entries in text.items():
        assert entries.keys() == text["en"].keys(), lang
        for key, value in entries.items():
            for var in ("{label}", "{s}", "{error}", "{dir}"):
                assert (var in value) == (var in text["en"][key]), (lang, key, var)
