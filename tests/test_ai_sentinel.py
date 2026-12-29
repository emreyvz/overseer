"""AI alerts: what is looked at, what a verdict may change, and what may happen on its own.
The model is a stub; the queue runs jobs only when a test says so."""
import json
import time
from types import SimpleNamespace

import cv2
import numpy as np
import pytest

from server.ai_brain import AiBrain
from server.ai_llm import DEFAULT_FEATURES, DEFAULT_LIMITS
from server.ai_sentinel import CASES_PER_HOUR, PATROL_TYPE, SKIP_TYPES, Sentinel, judge
from server.backend import Backend
from storage.database import Database


class FakeLLM:
    enabled = True
    cooling_down = False
    language_name = "English"

    def __init__(self):
        self.features, self.limits = dict(DEFAULT_FEATURES), dict(DEFAULT_LIMITS)
        self.reply, self.asked = None, []

    autonomy = property(lambda self: self.limits["autonomy"])
    calls_per_hour = images_per_hour = 1000

    def feature(self, name):
        return self.features[name]

    def structured(self, prompt, schema, *, images=None, **kw):
        self.asked.append((prompt, images))
        return self.reply(prompt) if callable(self.reply) else self.reply


class Rig:
    """The parts of Backend the sentinel touches, with a real database and brain."""
    open_case_from_alert = Backend.open_case_from_alert

    def __init__(self, tmp_path):
        self.now = time.time()
        self.db = Database(tmp_path / "t.db")
        self._snap_dir = tmp_path / "snapshots"
        self._snap_dir.mkdir()
        cv2.imwrite(str(self._snap_dir / "alert_1.jpg"), np.full((40, 60, 3), 90, np.uint8))
        self.ai, self.sent, self.jobs, self.alerts = FakeLLM(), [], [], []
        self.brain = AiBrain(self.ai, lambda m: self.sent.append(m["d"]))
        self.brain.submit = self.submit
        self._source_id, self._conn = 1, "online"
        self._source_frame_by_id = lambda sid: np.zeros((40, 60, 3), np.uint8)
        self._source_name = lambda sid: "GATE"
        self._alert_snapshot = lambda img=None: "/snapshots/alert_1.jpg"
        self.s = Sentinel(self, clock=lambda: self.now)
        self.s.ensure_thread = lambda: None

    def submit(self, feature, fn, **kw):
        if self.ai.feature(feature):
            self.jobs.append((feature, fn, kw))
        return self.ai.feature(feature)

    def _emit(self, msg):
        self.alerts.append(msg["d"])
        self.s.on_alert({**msg["d"], "uid": f"p{len(self.alerts)}"})

    def run(self):
        while self.jobs:
            self.jobs.pop(0)[1]()

    def alert(self, uid, kind="LOITERING", cam="GATE", severity="warning", **kw):
        self.s.on_alert({"uid": uid, "type": kind, "cam": cam, "severity": severity, "clip": "c.mp4",
                         "summary": f"{kind} seen", "ts": self.now * 1000,
                         "snapshot": "/snapshots/alert_1.jpg", **kw})

    def pushed(self, kind):
        return [m for m in self.sent if m["kind"] == kind]


@pytest.fixture
def rig(tmp_path):
    r = Rig(tmp_path)
    yield r
    r.s.stop()
    r.db.close()


def verdict(v="real", conf=0.9, severity="warning", **kw):
    return {"verdict": v, "confidence": conf, "severity": severity, "reason": "r", "action": None, **kw}


def test_hook_only_queues_and_leaves_some_types_alone(rig):
    for n, kind in enumerate(SKIP_TYPES):
        rig.alert(f"s{n}", kind)
    rig.alert("p", PATROL_TYPE)
    assert not rig.jobs
    rig.alert("a", severity="critical")
    rig.alert("b", "HAND RAISE", severity="info", snapshot=None)
    assert [(k["priority"], k["images"]) for _, _, k in rig.jobs] == [(0, 1), (6, 0)]
    assert not rig.ai.asked and not rig.sent        # the model runs in the job, not in the hook


def test_without_a_picture_nothing_is_called_false_or_changed(rig):
    rig.ai.reply = verdict("false", 0.99, "info")
    rig.alert("a", snapshot=None)
    rig.alert("b", cam="YARD", snapshot="/snapshots/gone.jpg")
    rig.run()
    assert [i for _, i in rig.ai.asked] == [None, None]
    for m in rig.pushed("alert_verdict"):
        assert m["verdict"] == "doubtful" and m["severity"] == "warning" and not m["applied"]


@pytest.mark.parametrize("kind,was,raw,expect", [
    ("LOITERING", "critical", verdict("false", 0.9, "info"), "warning"),       # one step only
    ("LOITERING", "critical", verdict("false", 0.7, "info"), "critical"),      # not sure enough
    ("LOITERING", "info", verdict("real", 0.7, "critical"), "critical"),       # up by any amount
    ("LOITERING", "info", verdict("doubtful", 0.9, "critical"), "info"),
    ("WEAPON DETECTED", "critical", verdict("false", 0.99, "info"), "critical"),
    ("PLATE WATCHLIST HIT", "critical", verdict("false", 0.99, "info"), "critical"),
    ("FALLING", "warning", verdict("false", 0.99, "info"), "warning"),
    ("FIGHTING", "critical", verdict("false", 0.99, "info"), "critical"),
    ("CORRELATED THREAT", "critical", verdict("false", 0.99, "info"), "critical"),
])
def test_severity_rules(kind, was, raw, expect):
    assert judge(raw, kind, was, picture=True)["severity"] == expect


def test_observe_only_suggests_a_severity(rig):
    rig.ai.reply = verdict("real", 0.9, "critical")
    rig.ai.limits["autonomy"] = "observe"
    rig.alert("a")
    rig.run()
    m = rig.pushed("alert_verdict")[0]
    assert (m["severity"], m["was"], m["applied"]) == ("critical", "warning", False)
    assert not rig.db.list_cases()


def test_a_repeat_reuses_the_verdict_unless_it_is_more_severe(rig):
    rig.ai.reply = verdict()
    rig.alert("a")
    rig.run()
    rig.now += 30
    rig.alert("b")
    assert not rig.jobs and len(rig.ai.asked) == 1
    assert [(m["uid"], m["repeat"]) for m in rig.pushed("alert_verdict")] == [("a", False), ("b", True)]
    rig.alert("c", severity="critical")
    assert len(rig.jobs) == 1
    rig.run()
    rig.now += 100
    rig.alert("d")
    assert len(rig.jobs) == 1
    assert [v["uid"] for v in rig.s.verdicts()] == ["c", "a"]


def test_case_needs_act_a_sure_real_critical_and_no_earlier_case(rig):
    rig.ai.reply = verdict("real", 0.9, "critical")
    rig.ai.limits["autonomy"] = "assist"
    rig.alert("a", severity="critical")
    rig.run()
    assert not rig.db.list_cases()
    rig.ai.limits["autonomy"] = "act"
    rig.alert("b", severity="critical", cam="YARD")
    rig.run()
    assert len(rig.db.list_cases()) == 1
    assert rig.brain.actions()[0]["action"] == "case_opened"
    rig.now += 200                                      # same type and camera, a new alert
    rig.alert("c", severity="critical", cam="YARD")
    rig.run()
    assert len(rig.db.list_cases()) == 1
    # the operator was faster
    rig.open_case_from_alert({"type": "LOITERING", "cam": "DOCK", "ts": rig.now * 1000, "clip": "x"})
    rig.alert("d", severity="critical", cam="DOCK")
    rig.run()
    assert len(rig.db.list_cases()) == 2


def test_automatic_cases_are_capped_per_hour(rig):
    rig.ai.reply = verdict("real", 0.9, "critical")
    for n in range(CASES_PER_HOUR + 3):
        rig.alert(f"a{n}", severity="critical", cam=f"CAM {n}")
    rig.run()
    assert len(rig.db.list_cases()) == CASES_PER_HOUR
    rig.now += 3601
    rig.alert("late", severity="critical", cam="LATE")
    rig.run()
    assert len(rig.db.list_cases()) == CASES_PER_HOUR + 1


def incident(members, **kw):
    return {"join": None, "title": "T", "assessment": "A", "severity": "warning", "confidence": 0.9,
            "members": members, "next_step": None, **kw}


def test_incidents_use_real_uids_take_later_alerts_and_open_one_case(rig):
    rig.ai.features["triage"] = False
    rig.alert("a")
    rig.s._maybe_incidents()
    assert not rig.jobs                                 # one alert is not an incident
    rig.alert("b", "RUNNING", cam="YARD")
    rig.ai.reply = {"incidents": [incident(["a", "ghost"]), incident(["zz", "b"])]}
    rig.s._maybe_incidents()
    rig.run()
    assert rig.s.incidents() == []                      # each has only one real member
    rig.alert("c", "RUNNING", cam="DOCK")
    rig.s._maybe_incidents()
    assert not rig.jobs                                 # at most once a minute
    rig.now += 61
    rig.ai.reply = {"incidents": [incident(["a", "b", "b", "ghost"])]}
    rig.s._maybe_incidents()
    rig.run()
    first = rig.s.incidents()[0]
    assert first["members"] == ["a", "b"] and not rig.db.list_cases()
    rig.now += 61
    rig.alert("d", "FIGHTING", cam="DOCK", severity="critical")
    rig.ai.reply = {"incidents": [incident(["c", "d"], join=first["id"], severity="critical")]}
    rig.s._maybe_incidents()
    rig.run()
    [inc] = rig.s.incidents()
    assert inc["members"] == ["a", "b", "c", "d"]
    [case] = rig.db.list_cases()
    assert inc["caseId"] == case.id and rig.pushed("incident")[-1]["caseId"] == case.id
    assert Sentinel(rig).incidents() == [inc]           # survives a restart


def test_operator_marks_reach_the_prompt(rig):
    assert rig.s.record_feedback("Loitering", "GATE", "false", "u1")
    assert not rig.s.record_feedback("LOITERING", "GATE", "maybe")
    rig.ai.reply = verdict()
    rig.alert("a")
    rig.alert("b", cam="YARD")
    rig.run()
    data = [json.loads(p.split("Data:\n", 1)[1]) for p, _ in rig.ai.asked]
    assert data[0]["operator_marks_newest_first"][0].startswith("false (")
    assert "operator_marks_newest_first" not in data[1]


def test_pictures_outside_the_snapshot_folder_are_refused(rig, tmp_path):
    secret = tmp_path / "secret.jpg"
    cv2.imwrite(str(secret), np.zeros((9, 9, 3), np.uint8))
    assert rig.s._read_snapshot("/snapshots/alert_1.jpg") is not None
    for url in ("/snapshots/../secret.jpg", f"/snapshots/{secret}", str(secret), "/snapshots/", None):
        assert rig.s._read_snapshot(url) is None


def test_patrol_is_off_by_default_and_reports_a_finding_once(rig):
    rig.s._maybe_patrol()
    assert not rig.jobs
    rig.ai.limits["patrol_minutes"] = 10                # applies without a restart
    rig.ai.reply = {"attention": True, "category": "fire_smoke", "finding": "Smoke at the door.",
                    "severity": "warning", "confidence": 0.8}
    rig.s._maybe_patrol()
    assert rig.jobs[0][2]["priority"] == 7 and rig.jobs[0][2]["images"] == 1
    rig.run()
    rig.s._maybe_patrol()
    assert not rig.jobs                                 # not due again yet
    rig.now += 601
    rig.s._maybe_patrol()
    rig.run()
    assert len(rig.ai.asked) == 2                       # looked twice, told once, never triaged
    assert [a["type"] for a in rig.alerts] == [PATROL_TYPE] and len(rig.pushed("patrol")) == 1


def test_stop_ends_the_background_thread(tmp_path):
    s = SimpleNamespace(db=Database(tmp_path / "x.db"), ai=FakeLLM())
    s.ai.limits["patrol_minutes"] = 5
    sentinel = Sentinel(s)
    thread = sentinel._thread
    assert thread.is_alive()
    sentinel.stop()
    assert not thread.is_alive()
    s.db.close()
