"""The background half of the AI layer: a small, budgeted job queue.

Subsystems (alert triage, divergence explanations, ...) hand their work to `AiBrain.submit` and
carry on. Nothing here is on the detection or alert path: an alert reaches the operator before a
model has looked at it, and when the provider is off, over budget or failing, jobs are dropped
and the app behaves exactly as it does without AI.
"""
from __future__ import annotations

import itertools
import logging
import queue
import threading
import time
from collections import deque
from collections.abc import Callable
from typing import Any

log = logging.getLogger("overseer.ai.brain")

#: What the AI may do on its own. Every level includes the ones before it.
#:   observe - annotate only (verdicts, explanations)
#:   assist  - also change how an alert is ranked and grouped
#:   act     - also take reversible actions: open a case, switch a detector on
#: Deleting, silencing or acknowledging is never automatic at any level.
AUTONOMY = ("observe", "assist", "act")

#: Share of the hourly budget that only urgent jobs (priority <= URGENT) may use.
_RESERVED = 0.2
URGENT = 1
_HOUR = 3600.0


class AiBrain:
    def __init__(self, llm: Any, emit: Callable[[dict], None], *, workers: int = 2,
                 max_queue: int = 40, clock: Callable[[], float] = time.time) -> None:
        self.llm = llm
        self._emit = emit
        self._clock = clock
        self._q: queue.PriorityQueue = queue.PriorityQueue(maxsize=max_queue)
        self._seq = itertools.count()
        self._lock = threading.Lock()
        self._keys: set[str] = set()                    # queued or running, so a job isn't doubled
        self._calls: deque[float] = deque()             # start times of the last hour's jobs
        self._images: deque[tuple[float, int]] = deque()
        self._actions: deque[dict] = deque(maxlen=200)  # audit trail of what the AI did
        self._done = self._dropped = 0
        self._stop = threading.Event()
        self._workers = workers
        self._threads: list[threading.Thread] = []

    # ---- jobs ------------------------------------------------------------------------------
    def submit(self, feature: str, fn: Callable[[], Any], *, key: str | None = None,
               priority: int = 5, images: int = 0) -> bool:
        """Queue `fn` for a background worker. False means it will not run (feature off, same key
        already pending, over budget, queue full); the caller needs no fallback beyond not having
        the AI's result. Lower `priority` runs first; `images` is how many pictures it uploads."""
        if self._stop.is_set() or not self.llm.feature(feature):
            return False
        with self._lock:
            if key is not None and key in self._keys:
                return False
            if not self._affordable(priority, images):
                self._dropped += 1
                return False
            try:
                self._q.put_nowait((priority, next(self._seq), feature, key, images, fn))
            except queue.Full:
                self._dropped += 1
                return False
            if key is not None:
                self._keys.add(key)
            self._ensure_workers()
        return True

    def _affordable(self, priority: int, images: int) -> bool:
        now = self._clock()
        while self._calls and now - self._calls[0] > _HOUR:
            self._calls.popleft()
        while self._images and now - self._images[0][0] > _HOUR:
            self._images.popleft()
        share = 1.0 if priority <= URGENT else 1.0 - _RESERVED
        if len(self._calls) + 1 > self.llm.calls_per_hour * share:
            return False
        used = sum(n for _, n in self._images)
        return images == 0 or used + images <= self.llm.images_per_hour * share

    def _ensure_workers(self) -> None:
        while len(self._threads) < self._workers:
            t = threading.Thread(target=self._loop, name=f"AiBrain{len(self._threads)}", daemon=True)
            self._threads.append(t)
            t.start()

    def _loop(self) -> None:
        while not self._stop.is_set():
            try:
                priority, _seq, feature, key, images, fn = self._q.get(timeout=0.5)
            except queue.Empty:
                continue
            try:
                with self._lock:
                    # checked again: several jobs may have been queued against the same allowance
                    ok = self._affordable(priority, images) and not self.llm.cooling_down
                    if ok:
                        now = self._clock()
                        self._calls.append(now)
                        if images:
                            self._images.append((now, images))
                    else:
                        self._dropped += 1
                if ok and self.llm.feature(feature):
                    fn()
                    with self._lock:
                        self._done += 1
            except Exception:  # noqa: BLE001
                log.warning("AI job %s failed", feature, exc_info=True)
            finally:
                with self._lock:
                    self._keys.discard(key)
                self._q.task_done()

    # ---- authority and audit ---------------------------------------------------------------
    def may(self, level: str) -> bool:
        """Whether the operator's autonomy setting allows something needing `level`."""
        return AUTONOMY.index(self.llm.autonomy) >= AUTONOMY.index(level)

    def push(self, kind: str, **data: Any) -> None:
        """Send one AI message to the UI (websocket type 'ai')."""
        self._emit({"t": "ai", "d": {"kind": kind, "ts": self._clock() * 1000, **data}})

    def record_action(self, action: str, text: str, **data: Any) -> dict:
        """Log something the AI did on its own, and tell the operator about it."""
        row = {"ts": self._clock() * 1000, "action": action, "text": text, **data}
        self._actions.appendleft(row)
        self.push("action", **{k: v for k, v in row.items() if k != "ts"})
        return row

    def actions(self, limit: int = 50) -> list[dict]:
        return list(self._actions)[:limit]

    def status(self) -> dict:
        with self._lock:
            self._affordable(0, 0)      # drops entries older than an hour
            return {"queued": self._q.qsize(), "done": self._done, "dropped": self._dropped,
                    "callsHour": len(self._calls), "callsMax": self.llm.calls_per_hour,
                    "imagesHour": sum(n for _, n in self._images),
                    "imagesMax": self.llm.images_per_hour, "autonomy": self.llm.autonomy,
                    "coolingDown": self.llm.cooling_down, "usage": self.llm.usage()}

    def stop(self) -> None:
        self._stop.set()
