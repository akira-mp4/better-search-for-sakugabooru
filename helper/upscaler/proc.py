"""Child process helpers: no console windows, and kill-all on cancel."""
from __future__ import annotations

import subprocess
import sys
import threading
from pathlib import Path

NO_WINDOW = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0


class Cancelled(Exception):
    """The job was cancelled by the user."""


class ProcessSet:
    """Tracks running child processes so one cancel can kill all of them."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._procs: set[subprocess.Popen] = set()
        self._closed = False

    def popen(self, args: list[str], **kwargs) -> subprocess.Popen:
        with self._lock:
            if self._closed:
                raise Cancelled()
            proc = subprocess.Popen(args, creationflags=NO_WINDOW, **kwargs)
            self._procs.add(proc)
            return proc

    def release(self, proc: subprocess.Popen) -> None:
        with self._lock:
            self._procs.discard(proc)

    def kill_all(self) -> None:
        with self._lock:
            self._closed = True
            procs = list(self._procs)
        for proc in procs:
            if proc.poll() is None:
                try:
                    proc.kill()
                except OSError:
                    pass


def tail_text(path: Path, max_lines: int = 25) -> str:
    """Last non-empty lines of a log file, for error messages."""
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""
    lines = [line for line in text.splitlines() if line.strip()]
    return "\n".join(lines[-max_lines:])
