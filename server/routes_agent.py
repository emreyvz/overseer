"""Routes for the AI operator subsystem (server/ai_agent.py)."""
from __future__ import annotations

import asyncio
from collections.abc import Callable
from typing import Any

from fastapi import APIRouter
from fastapi.responses import JSONResponse


def make_router(get_backend: Callable[[], Any]) -> APIRouter:
    router = APIRouter()

    @router.post("/api/ai/agent/turn")
    async def agent_turn(payload: dict[str, Any]) -> Any:
        """One exchange with the operator agent: a command, or the results of the UI actions it
        asked for. A model failure is a normal 200 with failed=true."""
        b = get_backend()
        if b is None:
            return JSONResponse({"error": "backend down"}, status_code=503)
        return await asyncio.to_thread(b.agent.turn, payload)

    @router.post("/api/ai/agent/stop")
    async def agent_stop(payload: dict[str, Any]) -> Any:
        """End the running turn of a session after its current step."""
        b = get_backend()
        if b is None:
            return JSONResponse({"error": "backend down"}, status_code=503)
        b.agent.stop(str(payload.get("session") or "default")[:64])
        return {"ok": True}

    return router
