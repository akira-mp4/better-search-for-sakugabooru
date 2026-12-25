"""The messenger the browser talks to (Chrome "native messaging": length-prefixed JSON on stdin/stdout).

In:  add {id, path, scale} | cancel {id} | show {id} | list
Out: hello {version} | job {id, state, pct, eta, speed, error, file} | gone {id}
"""
from __future__ import annotations

import json
import struct
import sys
import threading
import time
from pathlib import Path

from . import __version__, store, system

POLL_SECONDS = 0.5
MAX_MESSAGE = 1 << 20
SOURCE_TYPES = {".mp4", ".webm"}
SCALES = (2, 3, 4)
MAX_WORKER_STARTS = 3


def read_message(stream) -> dict | None:
    head = stream.read(4)
    if len(head) < 4:
        return None
    size = struct.unpack("=I", head)[0]
    if size > MAX_MESSAGE:
        return None
    body = stream.read(size)
    if len(body) < size:
        return None
    message = json.loads(body.decode("utf-8"))
    return message if isinstance(message, dict) else {}


def worker_command() -> list[str]:
    if getattr(sys, "frozen", False):
        return [sys.executable, "--worker"]
    return [sys.executable, "-m", "sakuga_helper", "--worker"]


def start_worker() -> None:
    frozen = getattr(sys, "frozen", False)
    system.start_detached(worker_command(), None if frozen else str(Path(__file__).resolve().parent.parent))


def view(job: dict) -> dict:
    total = job.get("total") or 0
    return {"type": "job", "id": job["id"], "state": job["state"],
            "pct": min(100, int(100 * job.get("done", 0) / total)) if total else 0,
            "eta": job.get("eta"), "speed": job.get("speed"), "error": job.get("error", ""),
            "file": Path(job["output"]).name if job.get("output") else ""}


class Host:
    def __init__(self, stdin, stdout, launch=start_worker) -> None:
        self._in, self._out = stdin, stdout
        self._launch = launch
        self._write_lock = threading.Lock()
        self._sent: dict[str, dict] = {}
        self._starts = 0
        self._last_start = 0.0
        self._closed = threading.Event()

    def send(self, message: dict) -> None:
        data = json.dumps(message).encode("utf-8")
        with self._write_lock:
            self._out.write(struct.pack("=I", len(data)) + data)
            self._out.flush()

    def add(self, message: dict) -> None:
        job_id, scale, path = message.get("id"), message.get("scale"), Path(str(message.get("path", "")))
        if not isinstance(job_id, str) or not store.ID_RE.fullmatch(job_id):
            return
        if store.read(job_id):      # the browser is only asking again, after a restart
            self._sent.pop(job_id, None)
            self.tick()
            return
        problem = ""
        if scale not in SCALES:
            problem = "That upscale size isn't supported."
        elif not path.is_absolute() or path.suffix.lower() not in SOURCE_TYPES or not path.is_file():
            problem = "The downloaded file couldn't be found."
        if problem:
            self.send({"type": "job", "id": job_id, "state": "failed", "pct": 0, "eta": None, "error": problem, "file": ""})
            return
        store.clear_cancel(job_id)
        store.write({"id": job_id, "source": str(path), "output": "", "scale": scale, "state": "queued",
                     "done": 0, "total": 0, "eta": None, "error": "", "created": time.time()})
        self._starts = 0
        self.tick()

    def cancel(self, job_id: str) -> None:
        job = store.read(job_id)
        if not job or job["state"] not in store.ACTIVE:
            return
        store.request_cancel(job_id)

    def show(self, job_id: str) -> None:
        job = store.read(job_id)
        if job and job["output"] and Path(job["output"]).is_file():
            system.show_in_folder(job["output"])
        else:
            self.send({"type": "gone", "id": job_id})

    def tick(self) -> None:
        """Passes on whatever changed, and makes sure someone is working when there is work."""
        jobs = store.all_jobs()
        for job in jobs:
            now = view(job)
            if self._sent.get(job["id"]) != now:
                self._sent[job["id"]] = now
                self.send(now)
        waiting = [j for j in jobs if j["state"] in store.ACTIVE]
        if not waiting:
            return
        if store.worker_running():
            self._starts = 0
        elif time.monotonic() - self._last_start > 3:
            if self._starts >= MAX_WORKER_STARTS:
                for job in waiting:
                    store.write({**job, "state": "failed", "error": "The upscaler couldn't start."})
                return
            self._starts += 1
            self._last_start = time.monotonic()
            self._launch()

    def _poll(self) -> None:
        while not self._closed.wait(POLL_SECONDS):
            try:
                self.tick()
            except OSError as e:
                store.log(f"messenger: {e}")

    def run(self) -> int:
        store.forget_old()
        self.send({"type": "hello", "version": __version__})
        self.tick()
        threading.Thread(target=self._poll, daemon=True).start()
        while (message := read_message(self._in)) is not None:
            kind, job_id = message.get("type"), message.get("id")
            if kind == "add":
                self.add(message)
            elif kind == "list":
                self._sent.clear()
                self.tick()
            elif isinstance(job_id, str) and store.ID_RE.fullmatch(job_id):
                if kind == "cancel":
                    self.cancel(job_id)
                elif kind == "show":
                    self.show(job_id)
        self._closed.set()
        return 0


def main() -> int:
    return Host(sys.stdin.buffer, sys.stdout.buffer).run()
