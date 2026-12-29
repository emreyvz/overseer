"""AI operator."""
from __future__ import annotations

from typing import Any


class OperatorAgent:
    def __init__(self, backend: Any) -> None:
        self.b = backend
