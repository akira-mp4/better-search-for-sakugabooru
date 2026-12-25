"""Upscales queued videos one at a time, then exits when nothing is left."""
from __future__ import annotations

import threading
import time
import traceback
from pathlib import Path

from upscaler.config import Settings, tool_path
from upscaler.pipeline import Job, PipelineError, Progress
from upscaler.probe import ProbeError, probe
from upscaler.proc import Cancelled

from . import store, system
from .fast import EncoderFailed, EngineCrashed, EngineFailed, FastJob

NVENC_MAX = 4096        # H.264 on NVIDIA cards stops at this width and height
NVENC_MIN = 320
SMALL_TILE = 100        # for cards that run out of memory with the automatic size


def output_for(source: Path, scale: int) -> Path:
    """A free name next to the source: "clip (2x).mp4", then "clip (2x) 2.mp4" and so on."""
    n = 1
    while True:
        path = source.with_name(f"{source.stem} ({scale}x){'' if n == 1 else f' {n}'}.mp4")
        if not path.exists():
            return path
        n += 1


def make_settings(codec: str, scale: int, tile: int) -> Settings:
    s = Settings(scale=scale, tile=tile, work_dir=str(store.WORK), codec=codec)
    if codec == "libx264":
        s.preset, s.quality = "veryfast", 18
    return s


def plain_error(text: str) -> str:
    low = text.lower()
    if "not enough free space" in low:
        return "Your disk is too full to upscale this."
    if "vkcreate" in low or "vulkan" in low or "invalid gpu device" in low:
        return "Your graphics card couldn't run the upscaler. Updating its driver may help."
    if "input file not found" in low:
        return "The downloaded file was moved or deleted before it could be upscaled."
    return "The upscaler couldn't finish this video."


def upscale(job: dict, on_progress, on_start) -> Path:
    """Runs the pipeline, falling back to settings that suit weaker PCs when it has to."""
    source = Path(job["source"])
    if not source.is_file():
        raise PipelineError(f"Input file not found: {source}")
    scale = job["scale"]
    info = probe(source, ffprobe=tool_path("ffprobe"))
    sides = (info.width * scale, info.height * scale)
    nvidia = not system.MAC and max(sides) <= NVENC_MAX and min(sides) >= NVENC_MIN
    codec = "h264_nvenc" if nvidia else "libx264"
    kind, tile, crashes = FastJob, 0, 0
    while True:
        run = kind(source, Path(job["output"]), make_settings(codec, scale, tile),
                  on_progress=on_progress, on_log=store.log)
        on_start(run)
        started = time.monotonic()
        try:
            path = run.run()
            # Million pixels a second, so the browser can guess how long the next clip will take.
            job["speed"] = round(job.get("done", 0) * info.width * info.height / 1e6 / max(time.monotonic() - started, 0.1), 2)
            return path
        except PipelineError as e:
            text = str(e)
            store.log(f"{kind.__name__}, {codec}, tile {tile}: {text}")
            if isinstance(e, EngineCrashed) and crashes == 0:
                crashes += 1    # often a passing hiccup of the graphics card, and the other engine takes twice as long
            elif isinstance(e, EngineFailed):
                kind = Job
            elif codec != "libx264" and (isinstance(e, EncoderFailed) or "nvenc" in text or text.startswith("Encoding chunk")):
                codec = "libx264"
            elif kind is Job and tile == 0 and text.startswith("Real-ESRGAN"):
                tile = SMALL_TILE
            else:
                raise


def run_job(job: dict) -> None:
    job_id = job["id"]
    if not job.get("output"):
        job["output"] = str(output_for(Path(job["source"]), job["scale"]))
    job.update(state="running", error="")
    store.write(job)
    store.log(f"Start {job_id}: {job['source']} at {job['scale']}x")

    current: list[Job] = []
    finished = threading.Event()

    def watch_cancel() -> None:
        while not finished.wait(0.3):
            if store.cancel_requested(job_id) and current:
                current[-1].cancel()

    last = 0.0

    def on_progress(p: Progress) -> None:
        nonlocal last
        now = time.monotonic()
        if p.stage == "upscale" and now - last < 0.5:
            return
        last = now
        job.update(done=p.frames_done, total=p.frames_total or 0, eta=p.eta)
        store.write(job)

    def on_start(run: Job) -> None:
        if store.cancel_requested(job_id):
            raise Cancelled()
        current.append(run)

    threading.Thread(target=watch_cancel, daemon=True).start()
    try:
        path = upscale(job, on_progress, on_start)
        job.update(state="done", output=str(path), eta=None)
    except Cancelled:
        job.update(state="cancelled", eta=None)
    except (PipelineError, ProbeError, OSError) as e:
        job.update(state="failed", error=plain_error(str(e)), eta=None)
        store.log(f"Failed {job_id}: {e}")
    except Exception:
        job.update(state="failed", error=plain_error(""), eta=None)
        store.log(f"Failed {job_id}:\n{traceback.format_exc()}")
    finally:
        finished.set()
    store.write(job)
    store.clear_cancel(job_id)
    store.log(f"End {job_id}: {job['state']}")


def next_job() -> dict | None:
    # "running" with nobody running it means the PC was shut down half way. Pick it up again.
    return next((j for j in store.all_jobs() if j["state"] in store.ACTIVE), None)


def main() -> int:
    lock = store.Lock()
    if not lock.acquire(timeout=5):
        return 0
    system.stay_out_of_the_way()
    try:
        while job := next_job():
            run_job(job)
    finally:
        lock.release()
    return 0
