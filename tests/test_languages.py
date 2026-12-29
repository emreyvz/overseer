"""One list of languages across the interface, the AI replies, the agent and the voices."""
import json
import re
from pathlib import Path

from server import ai_agent, tts
from server.ai_llm import _LANG_NAMES

WEB = Path(__file__).resolve().parent.parent / "web" / "src"
LANGS = set(re.findall(r"^  (\w\w): \{ name:", (WEB / "lib" / "i18n.ts").read_text("utf-8"), re.M))


def test_every_part_knows_the_same_languages():
    assert len(LANGS) == 12
    assert set(_LANG_NAMES) == set(ai_agent._TEXT) == set(tts._NAMES) == LANGS
    assert {p.stem for p in (WEB / "locales").glob("*.json")} == LANGS - {"en"}


def test_agent_sentences_keep_their_placeholders():
    def slots(s):
        return set(re.findall(r"\{(\w+)\}", s))
    for lang, text in ai_agent._TEXT.items():
        assert text.keys() == ai_agent._TEXT["en"].keys(), lang
        for k, s in text.items():
            assert slots(s) == slots(ai_agent._TEXT["en"][k]), (lang, k)


def test_yes_and_no_are_never_confused():
    yes = ["yes please", "evet", "sí", "sim", "oui", "ja", "да", "确认", "はい", "네", "نعم", "हाँ", "ठीक है"]
    no = ["no", "hayır", "não", "non", "nein", "нет", "取消", "いいえ", "아니요", "لا", "नहीं"]
    for w in yes:
        assert ai_agent._only(ai_agent._YES, w) and not ai_agent._only(ai_agent._NO, w), w
    for w in no:
        assert ai_agent._only(ai_agent._NO, w) and not ai_agent._only(ai_agent._YES, w), w
    assert not ai_agent._only(ai_agent._YES, "sí pero primero muéstrame las zonas")


def test_language_of_a_request():
    for lang, text in {
        "en": "show me all alerts", "tr": "bana son alarmları göster", "es": "muéstrame las alertas de la cámara",
        "pt": "mostre os alertas da câmera, não os antigos", "fr": "montre les alertes de la caméra",
        "de": "zeige mir alle Alarme und die Kamera", "ru": "покажи все тревоги", "zh": "显示所有警报",
        "ja": "アラートを表示して", "ko": "모든 알림을 보여줘", "ar": "اعرض كل التنبيهات", "hi": "सभी अलर्ट दिखाओ",
    }.items():
        assert ai_agent._language(text, "en") == lang, text
    assert ai_agent._language("CAM 305", "de") == "de"


class _Engine:
    def __init__(self, *ids):
        self.voices = [type("V", (), {"id": i, "name": "", "languages": []})() for i in ids]
        self.used = None

    def getProperty(self, _):  # noqa: N802
        return self.voices

    def setProperty(self, _, value):  # noqa: N802
        self.used = value


def test_voice_is_picked_by_whole_language_code():
    base = r"HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Speech\Voices\Tokens\TTS_MS_"
    en, de = base + "EN-US_ZIRA_11.0", base + "DE-DE_HEDDA_11.0"
    e = _Engine(en, de)
    assert tts._pick_voice(e, "de") and e.used == de
    assert tts._pick_voice(e, None) and e.used == en
    assert not tts._pick_voice(_Engine(en), "es")      # "voicES" is not Spanish
    assert not tts._pick_voice(_Engine(en), "ar")      # nor is "softwARe" Arabic


def test_saving_the_language_keeps_an_env_connection(monkeypatch, tmp_path):
    from server import ai_llm
    monkeypatch.setattr(ai_llm, "__file__", str(tmp_path / "server" / "ai_llm.py"))
    monkeypatch.setattr(ai_llm, "_CFG_PATHS", [str(tmp_path / "config" / "ai_secret.json")])
    monkeypatch.setenv("OVERSEER_AI_BASE", "http://127.0.0.1:9/v1")
    c = ai_llm.LLMClient()
    c.save_config({"limits": {"language": "ja"}})
    assert c.language_name == "Japanese" and c.base == "http://127.0.0.1:9/v1"
    assert "Japanese" in c._reply_in
    saved = json.loads((tmp_path / "config" / "ai_secret.json").read_text("utf-8"))
    assert saved["limits"]["language"] == "ja"
