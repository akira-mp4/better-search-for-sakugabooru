"""The job list, kept as one small JSON file per job.

The browser starts and stops the messenger (host.py) as it likes, so the real work happens in a
separate worker. The two only ever talk through these files.
"""
from __future__ import annotations

import json
import os
import re
import time
from pathlib import Path

from upscaler.config import write_json_atomic

from . import system

HOME = Path(os.environ.get("SAKUGA_UPSCALER_HOME") or system.data_folder())
JOBS = HOME / "jobs"
WORK = HOME / "work"
LOG = HOME / "log.txt"
LOCK = HOME / "worker.lock"

ID_RE = re.compile(r"[A-Za-z0-9_-]{1,64}")
ACTIVE = ("queued", "running")
KEEP_SECONDS = 30 * 24 * 3600


def _retry(action):
    """Windows refuses to replace a file while someone is reading it. Try again for a moment."""
    for _ in range(40):
        try:
            return action()
        except PermissionError:
            time.sleep(0.025)
    return action()


def job_path(job_id: str) -> Path:
    if not ID_RE.fullmatch(job_id):
        raise ValueError("bad job id")
    return JOBS / f"{job_id}.json"


def read(job_id: str) -> dict | None:
    try:
        return _retry(lambda: json.loads(job_path(job_id).read_text(encoding="utf-8")))
    except (FileNotFoundError, json.JSONDecodeError):
        return None


def write(job: dict) -> None:
    _retry(lambda: write_json_atomic(job_path(job["id"]), job))


def all_jobs() -> list[dict]:
    if not JOBS.is_dir():
        return []
    jobs = [read(p.stem) for p in JOBS.glob("*.json") if ID_RE.fullmatch(p.stem)]
    return sorted((j for j in jobs if j), key=lambda j: j["created"])


def _cancel_flag(job_id: str) -> Path:
    return job_path(job_id).with_suffix(".cancel")


def request_cancel(job_id: str) -> None:
    if read(job_id):
        _cancel_flag(job_id).touch()


def cancel_requested(job_id: str) -> bool:
    return _cancel_flag(job_id).exists()


def clear_cancel(job_id: str) -> None:
    _cancel_flag(job_id).unlink(missing_ok=True)


def forget_old() -> None:
    """Drop records of jobs that ended long ago. The videos themselves are not touched."""
    now = time.time()
    for job in all_jobs():
        if job["state"] not in ACTIVE and now - job["created"] > KEEP_SECONDS:
            job_path(job["id"]).unlink(missing_ok=True)
            clear_cancel(job["id"])


class Lock:
    """Held by the one worker that is allowed to run. The system frees it if the worker dies."""

    def __init__(self, path: Path = LOCK) -> None:
        self.path = path
        self._file = None

    def acquire(self, timeout: float = 0) -> bool:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        f = open(self.path, "a+b")
        end = time.monotonic() + timeout
        while True:
            try:
                system.lock_file(f)
                self._file = f
                return True
            except OSError:
                if time.monotonic() >= end:
                    f.close()
                    return False
                time.sleep(0.1)

    def release(self) -> None:
        if self._file:
            system.unlock_file(self._file)
            self._file.close()
            self._file = None


def worker_running() -> bool:
    lock = Lock()
    if lock.acquire():
        lock.release()
        return False
    return True


def log(message: str) -> None:
    try:
        HOME.mkdir(parents=True, exist_ok=True)
        if LOG.exists() and LOG.stat().st_size > 1_000_000:
            os.replace(LOG, LOG.with_suffix(".old.txt"))
        with open(LOG, "a", encoding="utf-8") as f:
            f.write(time.strftime("%Y-%m-%d %H:%M:%S ") + message.rstrip() + "\n")
    except OSError:
        pass
