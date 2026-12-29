"""Routes for the AI analysis subsystem (server/ai_analyst.py)."""
from __future__ import annotations

from collections.abc import Callable
from typing import Any

from fastapi import APIRouter


def make_router(get_backend: Callable[[], Any]) -> APIRouter:
    router = APIRouter()
    return router
