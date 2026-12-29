"""Routes for the AI alerts subsystem (server/ai_sentinel.py)."""
from __future__ import annotations

from collections.abc import Callable
from typing import Any

from fastapi import APIRouter


def make_router(get_backend: Callable[[], Any]) -> APIRouter:
    router = APIRouter()
    return router
