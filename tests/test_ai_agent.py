"""The operator agent: the tool loop, UI round trips, confirmations and history. No network: the
model is a list of scripted replies."""
import json
import time
from types import SimpleNamespace

import numpy as np
import pytest

from events.types import Event, EventType
from server.ai_agent import KEEP_TURNS, MAX_MODEL_TURNS, OperatorAgent
from storage.database import Database


def reply(text):
    return {"role": "assistant", "content": text, "finish_reason": "stop"}


def use(*calls, finish="tool_calls"):
    """A reply that calls tools; each call is (name, args), args may be a raw string."""
    use.n += 1
    return {"role": "assistant", "content": None, "finish_reason": finish, "tool_calls": [
        {"id": f"c{use.n}_{i}", "type": "function", "function": {
            "name": name, "arguments": a if isinstance(a, str) else json.dumps(a)}}
        for i, (name, a) in enumerate(calls)]}


use.n = 0


def ui(action, **args):
    return ("ui", {"action": action, "args": args})


class FakeAI:
    def __init__(self):
        self.script, self.sent, self.off, self.limits = [], [], set(), {"language": "en"}

    def feature(self, name):
        return name not in self.off

    def converse(self, messages, tools=None, max_tokens=0):
        check_pairs(messages)
        self.sent.append(json.loads(json.dumps(messages)))
        return self.script.pop(0)

    def structured(self, prompt, schema, images=None, **kw):
        self.looked = (prompt, len(images))
        return {"answers": [{"camera": "Dock", "answer": "A white boat.", "certain": True}]}


def check_pairs(messages):
    """What a provider insists on: each reply's calls are answered right after it, all of them."""
    n = 0
    while n < len(messages):
        m = messages[n]
        assert m["role"] != "tool", "a result without its call"
        n += 1
        for c in m.get("tool_calls") or []:
            assert messages[n]["role"] == "tool" and messages[n]["tool_call_id"] == c["id"]
            json.loads(c["function"]["arguments"])
            n += 1


@pytest.fixture
def agent(tmp_path):
    db = Database(tmp_path / "t.db")
    ids = {n: db.add_source(n, f"http://{n}") for n in ("Dock", "Street")}
    b = SimpleNamespace(
        ai=FakeAI(), db=db, _source_frame_by_id=lambda sid: np.zeros((8, 8, 3), np.uint8))
    a = OperatorAgent(b)
    a.ai, a.ids = b.ai, ids
    yield a
    db.close()


def say(agent, command=None, **kw):
    return agent.turn({"session": "s", "command": command, **kw})


def last_result(agent):
    return json.loads(agent.ai.sent[-1][-1]["content"])


def test_reads_the_record_then_answers(agent):
    now = time.time()
    for cam, label in (("Dock", "blue van"), ("Street", "red car")):
        agent.b.db.add_event(Event(timestamp=now - 60, type=EventType.VEHICLE,
                                   source_id=agent.ids[cam], label=label))
    agent.ai.script = [use(("search_events", {"camera": "dock", "type": "vehicle"})),
                       reply("One van at the dock.")]
    out = say(agent, "what drove past the dock?")
    assert out["say"] == "One van at the dock." and out["done"] and out["trace"] == ["search events"]
    got = last_result(agent)
    assert got["total"] == 1 and got["events"][0]["label"] == "blue van"
    assert got["events"][0]["time"][:10] == time.strftime("%Y-%m-%d", time.localtime(now - 60))


def test_unknown_camera_and_disabled_vision_come_back_as_errors(agent):
    agent.ai.off = {"vision"}
    agent.ai.script = [use(("count_events", {"by": "hour", "camera": "Harbour"}),
                           ("look", {"question": "boats?", "cameras": ["Dock"]})), reply("No.")]
    say(agent, "look at the harbour")
    first, second = (json.loads(m["content"])["error"] for m in agent.ai.sent[-1][-2:])
    assert "Dock, Street" in first and "switched off" in second


def test_look_sends_the_named_cameras(agent):
    agent.ai.script = [use(("look", {"question": "boats?", "cameras": ["Dock", "Street"]})),
                       reply("A white boat.")]
    say(agent, "any boats?")
    assert agent.ai.looked[1] == 2 and "picture 2 is camera Street" in agent.ai.looked[0]
    assert last_result(agent)["answers"][0]["answer"] == "A white boat."


def test_ui_call_round_trip(agent):
    agent.ai.script = [use(ui("switch_camera", name="Dock"), ui("fly_away")), reply("Done.")]
    out = say(agent, "go to the dock")
    assert [(c["action"], c["args"]) for c in out["calls"]] == [("switch_camera", {"name": "Dock"})]
    out = say(agent, results=[{"id": out["calls"][0]["id"], "ok": True, "text": "switched to Dock",
                               "value": {"id": 1}}])
    assert out["say"] == "Done."
    good, bad = (json.loads(m["content"]) for m in agent.ai.sent[-1][-2:])
    assert good == {"ok": True, "result": "switched to Dock", "value": {"id": 1}}
    assert not bad["ok"] and "no action" in bad["result"]


@pytest.mark.parametrize("answer", [
    {"command": "Evet."}, {"results": "yes"}])
def test_silencing_needs_a_yes(agent, answer):
    agent.ai.script = [use(ui(" Clear_Zones "), ui("open_screen", name="alerts")), reply("Tamam.")]
    out = say(agent, "tüm bölgeleri sil")
    assert [c["action"] for c in out["calls"]] == ["open_screen"]
    out = say(agent, results=[{"id": out["calls"][0]["id"], "ok": True, "text": "opened"}])
    ask = out["confirm"]
    assert "calls" not in out and ask["question"] == "Çizili tüm bölgeler ve kuralları silinsin mi?"
    if answer.get("results"):
        answer = {"results": [{"id": ask["id"], "ok": True}]}
    out = say(agent, **answer)
    assert [c["action"] for c in out["calls"]] == ["clear_zones"] and len(agent.ai.sent) == 1
    say(agent, results=[{"id": ask["id"], "ok": True, "text": "cleared 2 zones"}])
    assert "cleared 2 zones" in agent.ai.sent[-1][-2]["content"]


def test_a_no_or_another_command_cancels(agent):
    agent.ai.script = [use(ui("acknowledge_alerts")), reply("Left them."),
                       use(ui("set_module", key="weapon", on="false")), reply("Here is the map.")]
    ask = say(agent, "acknowledge everything")["confirm"]
    assert ask["args"]["before"] <= time.time() * 1000
    assert say(agent, "no")["say"] == "Left them."
    assert "said no" in last_result(agent)["result"]
    assert say(agent, "turn off weapon detection")["confirm"]["action"] == "set_module"
    out = say(agent, "yes but show me the map first")
    assert out["say"] == "Here is the map."
    assert "moved on" in agent.ai.sent[-1][-2]["content"]


def test_loop_is_capped_and_says_what_was_done(agent):
    agent.ai.script = [use(ui("go_home")) for _ in range(MAX_MODEL_TURNS + 3)]
    out = say(agent, "go home forever")
    while out.get("calls"):
        out = say(agent, results=[{"id": out["calls"][0]["id"], "ok": True, "text": "back to the map"}])
    assert len(agent.ai.sent) == MAX_MODEL_TURNS
    assert out["done"] and "back to the map" in out["say"]
    agent.ai.script = [reply("Hi.")]
    assert say(agent, "hello")["say"] == "Hi."


def test_bad_arguments_and_cut_off_calls_do_not_run(agent):
    agent.ai.script = [use(("ui", '{"action": "go_ho')), use(ui("go_home"), finish="length"),
                       reply("Sorry.")]
    out = say(agent, "go home")
    assert out["say"] == "Sorry." and "calls" not in out
    assert "valid JSON" in last_result(agent)["result"]     # the cut off reply left no trace


def test_history_keeps_whole_turns_and_an_unchanged_prefix(agent):
    for n in range(KEEP_TURNS + 6):
        agent.ai.script = [use(("cases", {}), ("zones_and_rules", {})), reply(f"answer {n}")]
        say(agent, f"question {n}", context={"mode": "pov", "active_camera": "Dock"})
        first, second = agent.ai.sent[-2:]
        assert second[:len(first)] == first
    users = [m for m in agent.ai.sent[-1] if m["role"] == "user"]
    assert len(users) <= KEEP_TURNS and "question 17" in users[-1]["content"]
    assert agent.ai.sent[-1][0]["role"] == "system" and agent.ai.sent[-1][1] is not None
    assert agent.ai.sent[-1][1]["role"] == "user"


def test_provider_failure_and_stop_leave_a_usable_session(agent):
    agent.ai.script = [None]
    assert say(agent, "hello") == {"done": True, "failed": True}
    agent.ai.script = [use(ui("go_home")), None]
    out = say(agent, "go home")
    out = say(agent, results=[{"id": out["calls"][0]["id"], "ok": True, "text": "back to the map"}])
    assert out["failed"] and "back to the map" in out["say"]

    def stop_midway(messages, tools=None, max_tokens=0):
        agent.stop("s")
        return use(("cases", {}), ui("go_home"))
    real, agent.ai.converse = agent.ai.converse, stop_midway
    assert say(agent, "go home again") == {"done": True, "stopped": True}
    agent.ai.converse = real
    agent.ai.script = [reply("Hi.")]
    assert say(agent, "hello")["say"] == "Hi."


def test_disabled(agent):
    agent.ai.off = {"operate"}
    assert say(agent, "hello") == {"done": True, "disabled": True}
