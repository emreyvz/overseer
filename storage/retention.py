"""Retention policy: prune old recordings/events/snapshots by age and total size."""
from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from loguru import logger

from core.config import Config
from storage.database import Database
from storage.diskscan import iter_files, norm


@dataclass(frozen=True)
class RetentionSummary:
    recordings_deleted: int
    events_deleted: int
    snapshots_deleted: int
    bytes_freed: int
    tracklets_deleted: int = 0


class RetentionPolicy:
    def __init__(self, config: Config, db: Database, snapshot_dir: Path) -> None:
        self._enabled = bool(config.get("retention.enabled", True))
        self._max_age_days = float(config.get("retention.max_age_days", 30.0))
        self._max_total_bytes = float(config.get("retention.max_total_gb", 20.0)) * 1e9
        self._tracklet_retention_days = float(
            config.get("forensic.retention_days", 7.0))
        self._interval_hours = float(config.get("retention.interval_hours", 1.0))
        self._db = db
        self._snapshot_dir = snapshot_dir

    @property
    def interval_seconds(self) -> float:
        """How often the sweep should run. Floored at a minute: a misconfigured 0 would
        spin the loop against the whole snapshot tree."""
        return max(60.0, self._interval_hours * 3600.0)

    def run_once(self, now: float) -> RetentionSummary:
        # Forensic tracklet TTL is independent of media retention.enabled and of
        # session-only mode (forensic.retention_days == 0, purged on shutdown).
        tracklets_deleted = self._prune_tracklets(now)
        if not self._enabled:
            return RetentionSummary(0, 0, 0, 0, tracklets_deleted)
        cutoff = now - self._max_age_days * 86400.0
        recs_deleted = 0
        bytes_freed = 0
        for rec in self._db.list_recordings_older_than(cutoff):
            freed = self._delete_file(Path(rec.path))
            self._db.delete_recording(rec.id)
            recs_deleted += 1
            bytes_freed += freed
        events_deleted = self._db.delete_events_older_than(cutoff)
        protected = self._protected_snapshots()
        snaps_deleted, snap_bytes = self._prune_old_snapshots(cutoff, protected)
        bytes_freed += snap_bytes

        capped_recs, capped_snaps, capped_bytes = self._prune_to_size_cap(now, protected)
        recs_deleted += capped_recs
        snaps_deleted += capped_snaps
        bytes_freed += capped_bytes
        return RetentionSummary(recs_deleted, events_deleted, snaps_deleted,
                                bytes_freed, tracklets_deleted)

    def _prune_tracklets(self, now: float) -> int:
        # retention_days <= 0 = session-only: no periodic prune here (it would
        # delete still-active tracklets mid-session); purge_session_tracklets()
        # runs on shutdown instead.
        if self._tracklet_retention_days <= 0:
            return 0
        cutoff = now - self._tracklet_retention_days * 86400.0
        # Read paths before deleting rows. Narrow accepted TOCTOU: a concurrent
        # set_tracklet_pinned() landing between this read and the row delete could
        # still unlink a crop for a tracklet just pinned; low-probability, accepted.
        for path in self._db.tracklet_snapshots_to_prune(cutoff):
            self._delete_file(Path(path))
        return self._db.prune_tracklets_older_than(cutoff)

    def purge_session_tracklets(self) -> int:
        # Session-only mode (forensic.retention_days == 0): delete ALL non-pinned
        # tracklets and their crops. Called on shutdown.
        if self._tracklet_retention_days > 0:
            return 0
        for path in self._db.unpinned_tracklet_snapshots():
            self._delete_file(Path(path))
        return self._db.purge_unpinned_tracklets()

    def _delete_file(self, path: Path) -> int:
        try:
            size = path.stat().st_size if path.exists() else 0
            if path.exists():
                path.unlink()
            return size
        except OSError:
            logger.exception("failed to delete {}", path)
            return 0

    def _unlink(self, path: str) -> bool:
        # Size is already known from the directory scan, so unlike _delete_file this
        # spends no extra stat() per file — it matters at snapshot-tree scale.
        try:
            os.unlink(path)
            return True
        except FileNotFoundError:
            return False
        except OSError:
            logger.exception("failed to delete snapshot {}", path)
            return False

    def _protected_snapshots(self) -> set[str]:
        # Crops of pinned (case-held) tracklets are evidence: exempt from both the
        # mtime sweep and the size cap, even past retention.max_age_days.
        protected: set[str] = set()
        for p in self._db.pinned_tracklet_snapshots():
            protected.add(norm(p))
            try:  # also match the symlink-resolved form the writer may have stored
                protected.add(norm(Path(p).resolve()))
            except OSError:
                pass
        return protected

    def _prune_old_snapshots(self, cutoff: float,
                             protected: set[str]) -> tuple[int, int]:
        """Delete every snapshot-tree file older than cutoff. Incident clips live in
        this tree too (snapshots/clips/*.mp4), so this matches all files, not just
        stills. Returns (count, bytes freed)."""
        if not self._snapshot_dir.exists():
            return 0, 0
        deleted = freed = 0
        for path, mtime, size in iter_files(self._snapshot_dir):
            if mtime >= cutoff or norm(path) in protected:
                continue
            if self._unlink(path):
                deleted += 1
                freed += size
        return deleted, freed

    def _prune_to_size_cap(self, now: float,
                           protected: set[str]) -> tuple[int, int, int]:
        """Enforce retention.max_total_gb as a whole-disk budget over recordings AND the
        snapshot tree, deleting oldest-first until back under the cap. Snapshots and
        clips are the bulk of what a long-running install writes, so a cap that only
        counted the recordings table could never hold the total down.
        Returns (recordings deleted, snapshots deleted, bytes freed)."""
        total = self._db.total_recordings_size()
        # (mtime, size, path, recording id or None)
        candidates: list[tuple[float, int, str, int | None]] = []
        for path, mtime, size in iter_files(self._snapshot_dir):
            total += size
            if norm(path) not in protected:
                candidates.append((mtime, size, path, None))
        if total <= self._max_total_bytes:
            return 0, 0, 0
        for rec in self._db.list_recordings_older_than(now):  # all, oldest-first
            candidates.append((rec.start_ts, rec.size_bytes, rec.path, rec.id))
        candidates.sort(key=lambda c: c[0])

        recs = snaps = freed = 0
        for _, size, path, rec_id in candidates:
            if total <= self._max_total_bytes:
                break
            self._unlink(path)
            if rec_id is None:
                snaps += 1
            else:
                self._db.delete_recording(rec_id)
                recs += 1
            total -= size
            freed += size
        return recs, snaps, freed
