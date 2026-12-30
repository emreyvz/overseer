"""Offline speech-to-text for the AI Operator, via TinyASR (https://github.com/dkaraush/tinyasr).

A small native library (about 1 MB, built by .github/workflows/tinyasr.yml) plus one voice pack of
30 to 40 MB per language group. It runs on the CPU in well under a second per command, so it never
competes with the vision models for the GPU, and no audio leaves the machine.

Only the pack of the language in use is fetched: at first launch (match.tools.export_models), when
the language changes, or at the latest with the first voice command. The other packs are optional
and live in the Operator's voice settings. Nothing here is fatal: without a pack the feature reports
"disabled" and the Operator stays usable by typing.
"""
from __future__ import annotations

import ctypes as C
import hashlib
import io
import json
import os
import platform
import shutil
import threading
import wave
import zlib
from pathlib import Path
from typing import Any, NamedTuple

import numpy as np
from loguru import logger as log

_DIR = Path(os.environ.get("OVERSEER_STT_DIR", "models/voice"))
_OLD_DIR = Path("models/whisper")            # what versions before TinyASR downloaded

# Everything is pinned to one revision and checked against its SHA-256 before it is used.
_PACK_URL = ("https://huggingface.co/TelegramMessenger/TinyASR/resolve/"
             "0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239/models/")
_LIB_URL = "https://github.com/emreyvz/overseer/releases/download/asr-v1/"


class Pack(NamedTuple):
    langs: tuple[str, ...]                   # interface languages it serves
    size: int                                # download size in bytes
    sha256: str


PACKS: dict[str, Pack] = {
    # English is also in en-es-it-pt, but this pack makes clearly fewer mistakes, above all in noise.
    "en-ru-uk": Pack(("en", "ru"), 33400935,
                     "5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53"),
    "tr-az": Pack(("tr",), 31313496,
                  "8c24de3262e4615cb0734a32be7ebf9e48eaddf60d9a9bfd4f95d16bb0691a78"),
    "en-es-it-pt": Pack(("es", "pt"), 32201841,
                        "7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20"),
    "fr-de": Pack(("fr", "de"), 32274593,
                  "bad824503ae2250abab9004e36e863746e540209e01200a2294314e185a6b226"),
    "zh": Pack(("zh",), 37248428,
               "533cd1ccf30fc6f4e0308dfa81f80f0323bacc51a927c1850a24e7a8e176bb59"),
    "ja": Pack(("ja",), 38764152,
               "a45ae9ceefd835f445129186d305162ee40a2c7603b2c8bd762e4a51cbb303d7"),
    "ko": Pack(("ko",), 37771646,
               "90628502ceb88b0d06f7d47a0d01f2a2c5be7ff5df940050c8a58837396a24f0"),
    "ar": Pack(("ar",), 31288180,
               "ab77dcb6a17fd2b4b0d0ecf1534f6b1147ab28dbabcd6e5a4c4340bdd5eeb4e3"),
    "hi-mr-ur": Pack(("hi",), 31845582,
                     "e3e961db0dfb0fc7508b70015280a1e7aae97d5a458840ca08b7d475e59a94ed"),
}
_VAD = ("silero_vad.onnx", 1936861,
        "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13")

_LIBS: dict[tuple[str, str], tuple[str, str]] = {
    ("windows", "x64"): ("tinyasr-1-windows-x64.dll",
                         "98d1b847d1842bd368d91619ad6d3ee9863ece1551c0713b9f3731645aba3619"),
    ("linux", "x64"): ("tinyasr-1-linux-x64.so",
                         "6a5418c32347086b994ebe668c889f0bcbbfbb86cc598f1b50a6da9153c0b2f9"),
    ("linux", "arm64"): ("tinyasr-1-linux-arm64.so",
                         "ae5a5ccc81df82b83037fd79c5df4f850a3c03ec981127c49ac779abaca4631b"),
    ("darwin", "x64"): ("tinyasr-1-macos.dylib",
                         "3507bc70952842024b97fbeb3eb37e5cf77e2f98a1902981f472c49f29a13572"),
    ("darwin", "arm64"): ("tinyasr-1-macos.dylib",
                         "3507bc70952842024b97fbeb3eb37e5cf77e2f98a1902981f472c49f29a13572"),
}


def _machine() -> tuple[str, str]:
    arch = {"amd64": "x64", "x86_64": "x64", "aarch64": "arm64"}
    m = platform.machine().lower()
    return platform.system().lower(), arch.get(m, m)


def pack_of(lang: str | None) -> str:
    """The voice pack that understands an interface language (English when it is unknown)."""
    return next((name for name, p in PACKS.items() if lang in p.langs), "en-ru-uk")


# ---- downloads ----------------------------------------------------------------------------

_progress: dict[str, float] = {}             # pack -> 0..1 while it downloads
_errors: dict[str, bool] = {}                # pack -> its last download failed
_fetching = threading.Lock()                 # one download at a time; a second caller waits for it
_state = threading.Lock()


def _fetch(url: str, sha256: str, dst: Path, size: int = 0, pack: str = "") -> None:
    """Stream url to dst, unpacking .gz on the way. dst appears only when the checksum is right."""
    import requests
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_name(dst.name + ".part")
    digest, got = hashlib.sha256(), 0
    unzip = zlib.decompressobj(31) if url.endswith(".gz") else None
    try:
        with requests.get(url, stream=True, timeout=30) as r, open(tmp, "wb") as f:
            r.raise_for_status()
            for chunk in r.raw.stream(1 << 18, decode_content=False):
                digest.update(chunk)
                got += len(chunk)
                f.write(unzip.decompress(chunk) if unzip else chunk)
                if pack:
                    _progress[pack] = min(got / size, 0.99)
            if unzip:
                f.write(unzip.flush())
        if digest.hexdigest() != sha256:
            raise ValueError(f"checksum of {dst.name} does not match")
        tmp.replace(dst)
    finally:
        tmp.unlink(missing_ok=True)


def _lib_path() -> Path | None:
    own = os.environ.get("OVERSEER_STT_LIB")     # a library you built yourself
    if own:
        return Path(own)
    entry = _LIBS.get(_machine())
    return _DIR / entry[0] if entry else None


def supported() -> bool:
    return _lib_path() is not None


def installed(pack: str) -> bool:
    return (_DIR / f"{pack}.tzf").is_file()


def _ready(pack: str) -> bool:
    lib = _lib_path()
    return bool(lib and lib.is_file() and (_DIR / _VAD[0]).is_file() and installed(pack))


def download(pack: str) -> bool:
    """Fetch whatever this pack still needs, blocking. False when that is not possible."""
    if _ready(pack):
        _progress.pop(pack, None)
        return True
    lib = _lib_path()
    if lib is None:
        return False
    with _state:
        _progress.setdefault(pack, 0.0)
        _errors.pop(pack, None)
    try:
        with _fetching:
            if not lib.is_file():
                name, sha = _LIBS[_machine()]
                _fetch(_LIB_URL + name, sha, lib)
            if not (_DIR / _VAD[0]).is_file():
                _fetch(f"{_PACK_URL}{_VAD[0]}.gz", _VAD[2], _DIR / _VAD[0])
            if not installed(pack):
                log.info("downloading voice pack '{}' (one time)...", pack)
                p = PACKS[pack]
                _fetch(f"{_PACK_URL}{pack}.tzf.gz", p.sha256, _DIR / f"{pack}.tzf", p.size, pack)
        return True
    except Exception as exc:  # noqa: BLE001
        log.warning("voice pack '{}' could not be downloaded: {}", pack, str(exc)[:200])
        _errors[pack] = True
        return False
    finally:
        _progress.pop(pack, None)


def start_download(pack: str) -> None:
    """Fetch a pack in the background; status() reports how far it is."""
    with _state:
        if _ready(pack) or pack in _progress or not supported():
            return
        _progress[pack] = 0.0
    threading.Thread(target=download, args=(pack,), daemon=True, name=f"voice-{pack}").start()


def remove(pack: str) -> None:
    _engine.forget(pack)
    (_DIR / f"{pack}.tzf").unlink(missing_ok=True)


def _old_models() -> list[Path]:
    return [p for p in _OLD_DIR.glob("models--*--faster-whisper-*") if p.is_dir()]


def remove_old_models() -> None:
    """Delete the Whisper models earlier versions downloaded. Only called when the user asks."""
    for p in _old_models():
        shutil.rmtree(p, ignore_errors=True)


def status() -> dict[str, Any]:
    old = sum(f.stat().st_size for p in _old_models() for f in p.rglob("*")
              if f.is_file() and not f.is_symlink())
    return {
        "supported": supported(),
        "old_mb": round(old / 1e6),
        "packs": [{"id": name, "langs": p.langs, "mb": round(p.size / 1e6),
                   "installed": installed(name), "progress": _progress.get(name),
                   "failed": _errors.get(name, False)} for name, p in PACKS.items()],
    }


# ---- the recogniser -----------------------------------------------------------------------

def _bind(path: Path) -> C.CDLL:
    lib = C.CDLL(str(path.resolve()))
    ptr, text, err = C.c_void_p, C.c_char_p, (C.c_char_p, C.c_size_t)
    for name, res, args in (
        ("load_file", ptr, (text, text, *err)),
        ("free", None, (ptr,)),
        ("set_threads", None, (ptr, C.c_uint32)),
        ("file_new", ptr, (ptr, text, C.c_uint32, *err)),
        ("file_set_context", None, (ptr, text, text, text, C.c_float)),
        ("file_push", None, (ptr, C.POINTER(C.c_float), C.c_size_t)),
        ("file_finish", None, (ptr,)),
        ("file_next", text, (ptr,)),
        ("file_free", None, (ptr,)),
        ("session_new", ptr, (ptr, text, ptr, C.c_uint32, C.c_int, *err)),
        ("session_set_context", None, (ptr, text, text, text, C.c_float)),
        ("session_push", text, (ptr, C.POINTER(C.c_float), C.c_size_t)),
        ("session_free", None, (ptr,)),
    ):
        fn = getattr(lib, "tinyasr_" + name)
        fn.restype, fn.argtypes = res, args
    return lib


class _Engine:
    """Holds the pack of the last language used (about 60 MB of memory)."""

    def __init__(self) -> None:
        self._lib: C.CDLL | None = None
        self._pack = ""
        self._models: int | None = None
        self._sessions: set[int] = set()     # live ones; they end when their pack is unloaded
        self._lock = threading.Lock()

    def forget(self, pack: str) -> None:
        with self._lock:
            if self._pack == pack:
                self._unload()

    def _unload(self) -> None:
        if self._lib is not None and self._models:
            for session in self._sessions:
                self._lib.tinyasr_session_free(session)
            self._sessions.clear()
            self._lib.tinyasr_free(self._models)
        self._models, self._pack = None, ""

    def _load(self, pack: str) -> None:
        if self._pack == pack:
            return
        self._unload()
        if self._lib is None:
            path = _lib_path()
            assert path is not None
            self._lib = _bind(path)
        err = C.create_string_buffer(512)
        models = self._lib.tinyasr_load_file(
            str((_DIR / f"{pack}.tzf").resolve()).encode(), str((_DIR / _VAD[0]).resolve()).encode(),
            err, len(err))
        if not models:
            raise RuntimeError(err.value.decode("utf-8", "replace"))
        # More than a few threads gains little and would take cores from the video analysis.
        self._lib.tinyasr_set_threads(models, min(4, os.cpu_count() or 1))
        self._models, self._pack = models, pack

    def run(self, pcm: np.ndarray, lang: str, pack: str, names: str) -> str:
        with self._lock:
            self._load(pack)
            lib = self._lib
            assert lib is not None
            err = C.create_string_buffer(512)
            job = lib.tinyasr_file_new(self._models, lang.encode(), 0, err, len(err))
            if not job:
                raise RuntimeError(err.value.decode("utf-8", "replace"))
            try:
                if names:
                    lib.tinyasr_file_set_context(job, names.encode(), None, None, 0.0)
                lib.tinyasr_file_push(job, pcm.ctypes.data_as(C.POINTER(C.c_float)), len(pcm))
                lib.tinyasr_file_finish(job)
                words: list[dict[str, Any]] = []
                while (piece := lib.tinyasr_file_next(job)) is not None:
                    words += json.loads(piece)
            finally:
                lib.tinyasr_file_free(job)
        return _join(words)

    def open(self, lang: str, pack: str, names: str) -> int:
        """Start recognising live audio; feed the returned session with push()."""
        with self._lock:
            self._load(pack)
            assert self._lib is not None
            err = C.create_string_buffer(512)
            session = self._lib.tinyasr_session_new(self._models, lang.encode(), None, 0, 0, err, len(err))
            if not session:
                raise RuntimeError(err.value.decode("utf-8", "replace"))
            if names:
                self._lib.tinyasr_session_set_context(session, names.encode(), None, None, 0.0)
            self._sessions.add(session)
            return int(session)

    def push(self, session: int, pcm: np.ndarray) -> list[dict[str, Any]]:
        with self._lock:
            if self._lib is None or session not in self._sessions:
                return []
            events = self._lib.tinyasr_session_push(
                session, pcm.ctypes.data_as(C.POINTER(C.c_float)), len(pcm))
            return json.loads(events) if events else []

    def close(self, session: int) -> None:
        with self._lock:
            if self._lib is not None and session in self._sessions:
                self._sessions.remove(session)
                self._lib.tinyasr_session_free(session)


def _join(words: list[dict[str, Any]]) -> str:
    """Chinese and Korean come in pieces of a word, marked as written without a space before."""
    text = "".join(("" if w.get("join") else " ") + w["text"] for w in words)
    return " ".join(text.split())


_engine = _Engine()


def decode_wav(audio: bytes) -> np.ndarray | None:
    """A 16-bit PCM WAV (what the client sends, already 16 kHz mono) as float32 at 16 kHz."""
    try:
        with wave.open(io.BytesIO(audio), "rb") as w:
            channels, width, rate = w.getnchannels(), w.getsampwidth(), w.getframerate()
            raw = w.readframes(w.getnframes())
    except (wave.Error, EOFError):
        return None
    if width != 2 or not rate:
        return None
    pcm = np.frombuffer(raw[:len(raw) // (2 * channels) * 2 * channels], dtype="<i2")
    pcm = pcm.reshape(-1, channels).mean(axis=1, dtype="float32") / 32768.0
    if rate != 16000 and len(pcm):
        at = np.arange(0, len(pcm), rate / 16000)
        pcm = np.interp(at, np.arange(len(pcm)), pcm)
    return np.ascontiguousarray(pcm, dtype="float32")


def transcribe(pcm: np.ndarray, lang: str | None = None, names: list[str] | None = None) -> str | None:
    """What was said, "" for silence, or None when the voice pack is not available.
    names (cameras and the like) make the recogniser prefer these spellings."""
    pack = pack_of(lang)
    if not download(pack):
        return None
    try:
        return _engine.run(pcm, _code(lang, pack), pack, _hints(names))
    except Exception as exc:  # noqa: BLE001
        log.warning("speech-to-text failed: {}", str(exc)[:200])
        return None


def _code(lang: str | None, pack: str) -> str:
    return lang if lang in PACKS[pack].langs else "en"


def _hints(names: list[str] | None) -> str:
    return ", ".join(names or [])[:400]


class Live:
    """Words while they are being spoken. Only a preview: the command that runs is transcribed from
    the whole recording afterwards, so losing this one costs nothing but the preview."""

    def __init__(self, session: int) -> None:
        self._session = session
        self._sure: list[dict[str, Any]] = []
        self._last: dict[str, Any] = {}

    @classmethod
    def open(cls, lang: str | None = None, names: list[str] | None = None) -> Live | None:
        """Waits for the voice pack when it is missing; None when it is not available."""
        pack = pack_of(lang)
        if not download(pack):
            return None
        try:
            return cls(_engine.open(_code(lang, pack), pack, _hints(names)))
        except Exception as exc:  # noqa: BLE001
            log.warning("live speech-to-text failed: {}", str(exc)[:200])
            return None

    def push(self, audio: bytes) -> dict[str, Any] | None:
        """Add 16-bit 16 kHz mono samples. The text so far when it changed; its first "sure"
        characters are final, the rest may still be rewritten."""
        pcm = np.frombuffer(audio[:len(audio) // 2 * 2], dtype="<i2").astype("float32") / 32768.0
        said = None
        for event in _engine.push(self._session, pcm) if len(pcm) else []:
            if event["type"] == "commit":
                self._sure += event["words"]
                rest: list[dict[str, Any]] = []
            elif event["type"] == "partial":
                rest = event["open"] + event["tail"]
            else:
                continue
            said = {"text": _join(self._sure + rest), "sure": len(_join(self._sure))}
        if said is None or said == self._last:
            return None
        self._last = said
        return said

    def close(self) -> None:
        _engine.close(self._session)
