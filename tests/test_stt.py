"""Offline speech-to-text: voice packs, their download, and the audio that goes in."""
from __future__ import annotations

import asyncio
import gzip
import hashlib
import io
import wave
from pathlib import Path

import numpy as np
import pytest
import requests

import server.app as app_mod
from match.tools import export_models
from server import stt
from tests.test_languages import LANGS


def wav(pcm: np.ndarray, rate: int = 16000, channels: int = 1) -> bytes:
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(channels)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes((pcm * 32767).astype("<i2").tobytes())
    return out.getvalue()


@pytest.fixture
def web(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> dict[str, bytes]:
    """An empty voice folder, and the files a fake network serves by name."""
    files = {"lib": b"library", "silero_vad.onnx.gz": gzip.compress(b"vad"),
             "tr-az.tzf.gz": gzip.compress(b"turkish" * 1000)}
    digest = {k: hashlib.sha256(v).hexdigest() for k, v in files.items()}
    monkeypatch.setattr(stt, "_DIR", tmp_path / "voice")
    monkeypatch.setattr(stt, "_OLD_DIR", tmp_path / "whisper")
    monkeypatch.delenv("OVERSEER_STT_LIB", raising=False)
    monkeypatch.setattr(stt, "_LIBS", {stt._machine(): ("lib", digest["lib"])})
    monkeypatch.setattr(stt, "_VAD", ("silero_vad.onnx", 1, digest["silero_vad.onnx.gz"]))
    monkeypatch.setitem(stt.PACKS, "tr-az", stt.Pack(("tr",), 100, digest["tr-az.tzf.gz"]))

    class Reply:
        def __init__(self, body: bytes) -> None:
            self.raw = self
            self.body = body

        def __enter__(self):
            return self

        def __exit__(self, *_):
            return None

        def raise_for_status(self) -> None: ...

        def stream(self, _size: int, decode_content: bool = True):
            assert not decode_content
            yield self.body[:10]
            yield self.body[10:]

    def get(url: str, **_):
        name = url.rsplit("/", 1)[1]
        if name not in files:
            raise requests.ConnectionError("offline")
        return Reply(files[name])
    monkeypatch.setattr(requests, "get", get)
    return files


def state(pack: str) -> dict:
    return next(p for p in stt.status()["packs"] if p["id"] == pack)


def test_every_language_has_one_pack():
    served = [lang for p in stt.PACKS.values() for lang in p.langs]
    assert sorted(served) == sorted(LANGS)
    assert stt.pack_of("tr") == "tr-az" and stt.pack_of(None) == stt.pack_of("en")


def test_only_the_wanted_pack_is_downloaded(web):
    assert stt.download("tr-az")
    assert (stt._DIR / "tr-az.tzf").read_bytes() == b"turkish" * 1000
    assert {f.name for f in stt._DIR.iterdir()} == {"lib", "silero_vad.onnx", "tr-az.tzf"}
    assert state("tr-az")["installed"] and state("tr-az")["progress"] is None
    web.clear()                                   # everything is there: works offline from now on
    assert stt.download("tr-az")
    stt.remove("tr-az")
    assert not state("tr-az")["installed"]


def test_a_damaged_download_is_thrown_away(web):
    web["tr-az.tzf.gz"] = gzip.compress(b"something else")
    assert not stt.download("tr-az")
    assert {f.name for f in stt._DIR.iterdir()} == {"lib", "silero_vad.onnx"}
    assert state("tr-az")["failed"] and state("tr-az")["progress"] is None


def test_offline_reports_no_pack_instead_of_failing(web):
    web.clear()
    assert stt.transcribe(np.zeros(160, "float32"), "tr") is None


def test_first_launch_fetches_the_chosen_language_only(web, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("OVERSEER_LANG", "tr")
    assert "downloaded 'tr-az'" in export_models._export_voice()
    monkeypatch.delenv("OVERSEER_LANG")
    monkeypatch.setattr(export_models, "_system_language", lambda: "ja")
    assert "already present" in export_models._export_voice()     # a pack was chosen before


def test_old_whisper_models_go_only_when_asked_and_nothing_else(web):
    old = stt._OLD_DIR / "models--Systran--faster-whisper-small"
    other = stt._OLD_DIR / "my-notes"
    for d in (old, other):
        d.mkdir(parents=True)
        (d / "f").write_bytes(b"x" * 2_000_000)
    assert stt.status()["old_mb"] == 2
    stt.remove_old_models()
    assert not old.exists() and other.exists()


def test_wav_is_brought_to_16_khz_mono():
    second = np.sin(np.arange(48000) / 48000 * 2 * np.pi * 440)
    pcm = stt.decode_wav(wav(np.repeat(second, 2), rate=48000, channels=2))
    assert pcm is not None and pcm.dtype == np.float32 and abs(len(pcm) - 16000) <= 1
    assert abs(float(np.abs(pcm).max()) - 1) < 0.01
    assert stt.decode_wav(b"\x1aE\xdf\xa3 webm") is None and stt.decode_wav(b"") is None


def test_pieces_of_a_word_are_joined():
    assert stt._join([{"text": "세"}, {"text": "트", "join": True}, {"text": "먼"},
                      {"text": "저", "join": True}]) == "세트 먼저"
    assert stt._join([]) == ""


def test_unknown_packs_are_refused():
    for call in (app_mod.api_voice_get, app_mod.api_voice_remove):
        assert asyncio.run(call("../config")).status_code == 404
