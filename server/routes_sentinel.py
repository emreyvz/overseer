"""Routes for the AI alerts subsystem (server/ai_sentinel.py)."""
from __future__ import annotations

from collections.abc import Callable
from typing import Any

from fastapi import APIRouter
from fastapi.responses import JSONResponse


def make_router(get_backend: Callable[[], Any]) -> APIRouter:
    router = APIRouter()

    @router.get("/api/ai/verdicts")
    def api_ai_verdicts(limit: int = 300) -> Any:
        """What the AI made of past alerts, newest first."""
        b = get_backend()
        return b.sentinel.verdicts(limit) if b is not None else []

    @router.get("/api/ai/incidents")
    def api_ai_incidents() -> Any:
        """Alerts the AI grouped into incidents, most recently changed first."""
        b = get_backend()
        if b is None:
            return []
        b.sentinel.ensure_thread()      # the UI is up, so patrol settings may change from here on
        return b.sentinel.incidents()

    @router.post("/api/ai/feedback")
    def api_ai_feedback(payload: dict[str, Any]) -> Any:
        """The operator's own real/false mark on an alert; the AI sees it in later triage."""
        b = get_backend()
        if b is None:
            return JSONResponse({"error": "backend down"}, status_code=503)
        ok = b.sentinel.record_feedback(payload.get("type"), payload.get("cam"),
                                        payload.get("verdict"), payload.get("uid"))
        return {"ok": True} if ok else JSONResponse({"error": "bad feedback"}, status_code=400)

    return router
