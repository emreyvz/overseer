"""Offline text-to-speech for the AI Operator's spoken replies, via pyttsx3 (the OS speech engine:
SAPI5 on Windows, NSSpeechSynthesizer on macOS, espeak on Linux). This is a reliable fallback for
when the browser's speechSynthesis has no voices, which is common in Electron. Lazy and never fatal:
if pyttsx3 or an OS voice is unavailable it reports "disabled" and the frontend falls back to the
browser voice (or stays silent).
"""
from __future__ import annotations

import os
import re
import tempfile
import threading

from loguru import logger as log

_lock = threading.Lock()      # pyttsx3 is not thread-safe
_failed = False
#: Languages a voice of another language can still read out, badly but recognisably.
_LATIN = {"en", "tr", "es", "pt", "fr", "de"}


def available() -> bool:
    global _failed
    if _failed:
        return False
    try:
        import pyttsx3  # noqa: F401
        return True
    except Exception:  # noqa: BLE001
        _failed = True
        return False


_NAMES = {"en": "english", "tr": "turkish", "es": "spanish", "pt": "portuguese", "fr": "french",
          "de": "german", "ru": "russian", "zh": "chinese", "ja": "japanese", "ko": "korean",
          "ar": "arabic", "hi": "hindi"}


def _pick_voice(engine, lang: str | None) -> bool:
    """Use a voice of the requested language; False when none is installed. The two-letter code has
    to stand alone: "es" is also in "voices", "de" in "model"."""
    want = (lang or "en").lower()[:2]
    pat = re.compile(rf"(?<![a-z]){re.escape(want)}(?![a-z])|{_NAMES.get(want, want)}")
    try:
        for v in engine.getProperty("voices"):
            hay = " ".join(str(x) for x in (getattr(v, "languages", []) or []))
            hay = f"{hay} {getattr(v, 'id', '')} {getattr(v, 'name', '')}".lower()
            if pat.search(hay):
                engine.setProperty("voice", v.id)
                return True
    except Exception:  # noqa: BLE001
        pass
    return False


def synth(text: str, lang: str | None = None) -> bytes | None:
    """Synthesize `text` to WAV bytes (or None when unavailable)."""
    global _failed
    if not text or _failed:
        return None
    tmp = None
    try:
        import pyttsx3
        with _lock:
            engine = pyttsx3.init()
            if not _pick_voice(engine, lang) and (lang or "en")[:2] not in _LATIN:
                return None        # an English voice reads this script as silence or noise
            with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f:
                tmp = f.name
            engine.save_to_file(text, tmp)
            engine.runAndWait()
            try:
                engine.stop()
            except Exception:  # noqa: BLE001
                pass
        with open(tmp, "rb") as f:
            data = f.read()
        return data or None
    except Exception as exc:  # noqa: BLE001
        log.warning("TTS synth failed: {}", str(exc)[:200])
        _failed = True
        return None
    finally:
        if tmp:
            try:
                os.unlink(tmp)
            except OSError:
                pass
