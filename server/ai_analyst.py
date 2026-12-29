"""AI analysis."""
from __future__ import annotations

from typing import Any


class Analyst:
    def __init__(self, backend: Any) -> None:
        self.b = backend

    def on_alert(self, d: dict) -> None:
        pass

    def on_divergence(self, d: dict) -> None:
        pass

    def on_grain(self, d: dict) -> None:
        pass
