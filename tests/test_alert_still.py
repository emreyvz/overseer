"""An alert's picture comes from the camera the alert names, not from the one on screen."""
from types import SimpleNamespace

from server.backend import Backend


def _backend(frames):
    b = Backend.__new__(Backend)
    b._source_id = 1
    b.db = SimpleNamespace(list_sources=lambda: [
        SimpleNamespace(id=1, name="Gate"), SimpleNamespace(id=2, name="Yard")])
    b._source_name = lambda sid: {1: "Gate", 2: "Yard"}.get(sid, "")
    b._source_frame = lambda s: frames.get(s.id)
    b._alert_snapshot = lambda img=None: "active" if img is None else img
    return b


def test_active_camera_uses_the_live_frame():
    b = _backend({})
    assert b._camera_still("Gate") == "active" and b._camera_still(None) == "active"


def test_other_camera_uses_its_own_frame_or_none():
    assert _backend({2: "yard"})._camera_still("Yard") == "yard"
    assert _backend({})._camera_still("Yard") is None
    assert _backend({})._camera_still("Gone") is None


def test_alerts_raised_without_a_rule_are_stored_once(tmp_path):
    b = Backend(data_dir=tmp_path)
    b.ai.features = {}
    cam = b.db.add_source("Yard", "x")
    d = {"ts": 5000.0, "severity": "critical", "type": "WEAPON", "summary": "seen", "cam": "Yard",
         "snapshot": "/snapshots/a.jpg", "clip": "c"}
    b._emit({"t": "alert", "d": d})
    b._emit({"t": "alert", "d": {**d, "ts": 9000.0, "stored": True}})
    rows = b.db.list_alerts()
    assert [(a.event_type, a.source_id, a.timestamp) for a in rows] == [("WEAPON", cam, 5.0)]
    b.shutdown()
