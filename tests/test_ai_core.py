"""The shared AI core: checked JSON replies, retries, limits, and the budgeted job queue.
No network: requests.post is replaced."""
import json
import threading

import pytest
import requests

from server.ai_brain import AiBrain
from server.ai_llm import DEFAULT_FEATURES, DEFAULT_LIMITS, LLMClient, schema_error, strict_schema

SCHEMA = {"type": "object", "properties": {
    "verdict": {"type": "string", "enum": ["real", "false"]},
    "note": {"type": ["string", "null"]}}}


class Reply:
    def __init__(self, content="", status=200, headers=None):
        self.status_code, self.text, self.headers = status, str(content), headers or {}
        self._content = content

    def json(self):
        return {"choices": [{"message": {"content": self._content}, "finish_reason": "stop"}],
                "usage": {"prompt_tokens": 10, "completion_tokens": 3}}


@pytest.fixture
def llm(monkeypatch):
    c = LLMClient()
    c.base, c.key, c.model, c.vision_model = "https://api.anthropic.com/v1", "k", "claude-x", "claude-x"
    c.features, c.limits = dict(DEFAULT_FEATURES), dict(DEFAULT_LIMITS)
    c.sent = []
    c.replies = []

    def post(url, json=None, **kw):  # noqa: A002
        c.sent.append(json)
        r = c.replies.pop(0)
        if isinstance(r, Exception):
            raise r
        return r
    monkeypatch.setattr("server.ai_llm.requests.post", post)
    monkeypatch.setattr("server.ai_llm.time.sleep", lambda s: None)
    return c


GOOD = json.dumps({"verdict": "real", "note": None})


def test_structured_sends_a_strict_schema_and_returns_the_object(llm):
    llm.replies = [Reply(GOOD)]
    assert llm.structured("q", SCHEMA) == {"verdict": "real", "note": None}
    sent = llm.sent[0]["response_format"]["json_schema"]
    assert sent["strict"] and sent["schema"]["additionalProperties"] is False
    assert sent["schema"]["required"] == ["verdict", "note"]


def test_structured_repairs_once_then_gives_up(llm):
    llm.replies = [Reply('{"verdict": "maybe", "note": null}'), Reply(GOOD)]
    assert llm.structured("q", SCHEMA)["verdict"] == "real"
    assert "verdict must be one of" in llm.sent[1]["messages"][-1]["content"]
    llm.replies = [Reply("no"), Reply("still no")]
    assert llm.structured("q", SCHEMA) is None


def test_refused_schema_falls_back_to_words_and_is_remembered(llm):
    llm.replies = [Reply("bad field", 400), Reply(GOOD), Reply(GOOD)]
    assert llm.structured("q", SCHEMA)["verdict"] == "real"
    assert "JSON Schema" in llm.sent[1]["messages"][0]["content"]
    llm.structured("q2", SCHEMA)
    assert "response_format" not in llm.sent[2]


def test_cache_returns_a_copy_without_a_second_call(llm):
    llm.replies = [Reply(GOOD)]
    llm.structured("q", SCHEMA, cache_s=60)["verdict"] = "changed"
    assert llm.structured("q", SCHEMA, cache_s=60)["verdict"] == "real"
    assert len(llm.sent) == 1 and llm.usage()["cached"] == 1


def test_temporary_failures_are_retried_and_refusals_are_not(llm):
    llm.replies = [Reply("busy", 529), requests.ConnectionError("reset"), Reply("hi")]
    assert llm.chat("q") == "hi"
    llm.replies = [Reply("bad key", 401)]
    assert llm.chat("q") is None and not llm.replies


def test_repeated_failures_pause_background_work(llm):
    assert not llm.cooling_down
    for _ in range(3):
        llm.replies = [Reply("bad key", 401)]
        llm.chat("q")
    assert llm.cooling_down


def test_limits_are_clamped_and_unknown_values_ignored():
    got = LLMClient._clean_limits(
        {"autonomy": "god", "calls_per_hour": -5, "images_per_hour": "9", "language": "tr", "x": 1})
    assert got == {**DEFAULT_LIMITS, "calls_per_hour": 0, "images_per_hour": 9, "language": "tr"}


def test_schema_error_names_the_place():
    s = strict_schema({"type": "object", "properties": {
        "items": {"type": "array", "items": {"type": "integer"}}}})
    assert schema_error({"items": [1, "x"]}, s) == "reply.items[1] must be integer"
    assert schema_error({}, s) == "reply.items is missing"
    assert schema_error({"items": [True]}, s) is not None


def test_nullable_choice_is_sent_in_a_form_providers_accept():
    s = strict_schema({"type": ["string", "null"], "enum": ["person", None]})
    assert s == {"anyOf": [{"type": "string", "enum": ["person"]}, {"type": "null"}]}
    assert schema_error(None, s) is None and schema_error("person", s) is None
    assert schema_error("dog", s) is not None


def _brain(llm, **limits):
    llm.limits = {**DEFAULT_LIMITS, **limits}
    out = []
    return AiBrain(llm, out.append, workers=1), out


def test_brain_runs_a_job_once_per_key(llm):
    brain, _ = _brain(llm)
    gate, ran = threading.Event(), []
    assert brain.submit("triage", lambda: (gate.wait(5), ran.append(1)), key="a")
    assert not brain.submit("triage", lambda: ran.append(2), key="a")
    gate.set()
    brain._q.join()
    assert ran == [1]
    brain.stop()


def test_brain_respects_budget_and_keeps_a_reserve_for_urgent_jobs(llm):
    brain, _ = _brain(llm, calls_per_hour=5, images_per_hour=2)
    ran = []
    for _ in range(8):
        brain.submit("triage", lambda: ran.append(1))
        brain._q.join()
    assert len(ran) == 4                                   # one of five kept back
    assert not brain.submit("triage", lambda: None, priority=0, images=3)
    assert brain.submit("triage", lambda: ran.append(1), priority=0)
    brain._q.join()
    assert len(ran) == 5
    brain.stop()


def test_brain_ignores_disabled_features_and_survives_a_crash(llm):
    brain, _ = _brain(llm)
    llm.features["triage"] = False
    assert not brain.submit("triage", lambda: None)
    ran = []
    brain.submit("insights", lambda: 1 / 0)
    brain.submit("insights", lambda: ran.append(1))
    brain._q.join()
    assert ran == [1]
    brain.stop()


def test_autonomy_levels_and_audit(llm):
    brain, out = _brain(llm, autonomy="assist")
    assert brain.may("observe") and brain.may("assist") and not brain.may("act")
    brain.record_action("case_opened", "opened a case", caseId=3)
    assert out[0]["t"] == "ai" and out[0]["d"]["kind"] == "action" and out[0]["d"]["caseId"] == 3
    assert brain.actions()[0]["text"] == "opened a case"
