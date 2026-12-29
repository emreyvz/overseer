"""AI alerts."""
from __future__ import annotations

from typing import Any


class Sentinel:
    def __init__(self, backend: Any) -> None:
        self.b = backend

    def on_alert(self, d: dict) -> None:
        pass

    def stop(self) -> None:
        pass
