"""Routes for the AI analysis subsystem (server/ai_analyst.py)."""
from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable
from typing import Any

from fastapi import APIRouter
from fastapi.responses import JSONResponse

from .ai_analyst import Analyst, NoAnswer, NotEnough

log = logging.getLogger("overseer.ai.analyst")


def make_router(get_backend: Callable[[], Any]) -> APIRouter:
    router = APIRouter()

    async def run(feature: str, work: Callable[[Analyst], dict]) -> Any:
        """Always a 200 the UI can show: the result, {disabled}, {notEnough} or {error}."""
        b = get_backend()
        if b is None:
            return JSONResponse({"error": "backend down"}, status_code=503)
        if not b.ai.feature(feature):
            return {"disabled": True}
        try:
            return await asyncio.to_thread(work, b.analyst)
        except NotEnough as exc:
            return {"notEnough": str(exc)}
        except NoAnswer as exc:
            return {"error": str(exc)}
        except Exception:  # noqa: BLE001
            log.exception("AI analysis failed")
            return {"error": "THE ANALYSIS FAILED. THE LOG HAS THE DETAILS."}

    @router.get("/api/ai/insight/{kind}/{ref}")
    async def insight_stored(kind: str, ref: str) -> Any:
        """The stored explanation of one object, if there is one. Never asks the model."""
        return await run("insights", lambda a: a.stored(kind, ref) or {"none": True})

    @router.post("/api/ai/insight/{kind}/{ref}")
    async def insight(kind: str, ref: str, payload: dict[str, Any] | None = None) -> Any:
        if kind not in Analyst.KINDS:
            return {"error": "UNKNOWN KIND OF INSIGHT."}
        force = bool((payload or {}).get("force"))
        return await run("insights", lambda a: a.insight(kind, ref, force))

    @router.get("/api/ai/case/{case_id}/report")
    async def report_stored(case_id: int) -> Any:
        return await run("casework", lambda a: a.stored("case", str(case_id)) or {"none": True})

    @router.post("/api/ai/case/{case_id}/report")
    async def report(case_id: int, payload: dict[str, Any] | None = None) -> Any:
        force = bool((payload or {}).get("force"))
        return await run("casework", lambda a: a.case_report(case_id, force))

    @router.get("/api/ai/briefing")
    async def briefing(hours: int = 8, force: int = 0) -> Any:
        return await run("briefing", lambda a: a.briefing(hours, bool(force)))

    @router.post("/api/ai/ask")
    async def ask(payload: dict[str, Any]) -> Any:
        """{question, hours?, rosterOnly?}. rosterOnly returns the matching subjects without a text."""
        hours = payload.get("hours")
        hours = float(hours) if isinstance(hours, (int, float)) and hours > 0 else None
        return await run("semantic", lambda a: a.ask(
            payload.get("question", ""), hours, bool(payload.get("rosterOnly"))))

    return router
