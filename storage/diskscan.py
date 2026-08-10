"""Fast directory walking, shared by the storage stats endpoint and the retention sweep."""
from __future__ import annotations

import os
from collections.abc import Iterator
from pathlib import Path


def iter_files(root: Path | str) -> Iterator[tuple[str, float, int]]:
    """Yield (path, mtime, size) for every file under root, via os.scandir.

    mtime and size come free from the directory enumeration on Windows, so there is no
    extra stat() syscall per file. Walking hundreds of thousands of snapshots with
    Path.rglob() + stat() froze the event loop for seconds; this does not.
    """
    stack = [str(root)]
    while stack:
        d = stack.pop()
        try:
            with os.scandir(d) as it:
                for e in it:
                    try:
                        if e.is_dir(follow_symlinks=False):
                            stack.append(e.path)
                        elif e.is_file(follow_symlinks=False):
                            st = e.stat(follow_symlinks=False)
                            yield e.path, st.st_mtime, st.st_size
                    except OSError:
                        pass
        except OSError:
            pass


def scan_stats(root: Path | str) -> tuple[int, int]:
    """(file count, total bytes) under root."""
    n = sz = 0
    for _, _, size in iter_files(root):
        n += 1
        sz += size
    return n, sz


def norm(path: Path | str) -> str:
    """Case- and separator-normalised absolute path, for comparing paths without touching
    the filesystem. Path.resolve() would be more thorough but costs a syscall per file,
    which is exactly what the snapshot tree cannot afford."""
    return os.path.normcase(os.path.abspath(str(path)))
