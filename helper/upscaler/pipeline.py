"""The upscale job: probe, then chunked decode -> upscale -> encode, then join, mux and verify.

Disk use stays bounded: at most one chunk of source frames and three chunks of upscaled
frames exist at once. Encoding runs on its own thread so it overlaps the next upscale.
Each finished chunk is recorded in manifest.json, so a cancelled job resumes where it stopped.
"""
from __future__ import annotations

import dataclasses
import hashlib
import json
import os
import queue
import re
import shutil
import subprocess
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO, Callable

from .config import Settings, tool_path, write_json_atomic
from .engine import Engine, EngineError, build_cmd, locate
from .ffmpeg_cmds import MP4_COPY_AUDIO, concat_list, decode_cmd, encode_cmd, encoded_size, frame_name, mux_cmd
from .pngio import PngStreamError, png_file_size, read_png_frame
from .probe import ProbeError, VideoInfo, count_video_frames, probe
from .proc import Cancelled, ProcessSet, tail_text

MANIFEST_VERSION = 1
POLL_SECONDS = 0.5
_CHUNK_FILE_RE = re.compile(r"chunk_(\d{5})\.mp4")


class PipelineError(RuntimeError):
    pass


@dataclass
class Progress:
    stage: str                      # "probe", "upscale", "finalize", "done"
    frames_done: int = 0
    frames_total: int | None = None
    fps: float = 0.0                # upscale speed in this run
    eta: float | None = None        # seconds
    chunks_encoded: int = 0
    chunks_total: int | None = None
    message: str = ""


def default_output_path(source: Path, scale: int, container: str) -> Path:
    return source.with_name(f"{source.stem}_{scale}x.{container}")


def format_duration(seconds: float | None) -> str:
    if seconds is None or seconds != seconds or seconds < 0 or seconds == float("inf"):
        return "--:--"
    total = int(round(seconds))
    hours, rest = divmod(total, 3600)
    minutes, secs = divmod(rest, 60)
    return f"{hours}:{minutes:02d}:{secs:02d}" if hours else f"{minutes:02d}:{secs:02d}"


def chunk_file_name(index: int) -> str:
    return f"chunk_{index:05d}.mp4"


def frames_dir_name(index: int) -> str:
    return f"frames_{index:05d}"


def input_warnings(info: VideoInfo, container: str) -> list[str]:
    notes = []
    if info.bit_depth > 8:
        notes.append(f"The source is {info.bit_depth}-bit; frames are processed and exported as 8-bit.")
    if info.vfr:
        notes.append(f"Variable frame rate source; the output is constant {float(info.fps):.3f} fps.")
    if info.interlaced:
        notes.append("The source is interlaced and is not deinterlaced; combing will be upscaled too.")
    if container == "mp4":
        if info.subtitles:
            notes.append(f"MP4 output drops {len(info.subtitles)} subtitle track(s). Choose MKV to keep them.")
        for n, a in enumerate(info.audio, 1):
            if a.codec not in MP4_COPY_AUDIO:
                notes.append(f"Audio track {n} ({a.codec}) is re-encoded to AAC for MP4.")
    return notes


def fingerprint(source: Path, settings: Settings) -> str:
    st = source.stat()
    data = {"v": MANIFEST_VERSION, "src": os.path.normcase(str(source)), "size": st.st_size,
            "mtime_ns": st.st_mtime_ns, "settings": settings.output_affecting()}
    return hashlib.sha256(json.dumps(data, sort_keys=True).encode("utf-8")).hexdigest()


def reusable_chunks(manifest: object, fp: str, chunk_size: int, existing: set[str]) -> list[dict]:
    """Finished chunks a resume can keep: same fingerprint, contiguous from 0, file present."""
    if (not isinstance(manifest, dict) or manifest.get("fingerprint") != fp
            or manifest.get("chunk_size") != chunk_size):
        return []
    chunks = manifest.get("chunks")
    if not isinstance(chunks, list):
        return []
    done: list[dict] = []
    for i, c in enumerate(chunks):
        if not isinstance(c, dict) or c.get("index") != i:
            break
        frames = c.get("frames")
        if not isinstance(frames, int) or isinstance(frames, bool) or not 0 < frames <= chunk_size:
            break
        if chunk_file_name(i) not in existing:
            break
        done.append({"index": i, "frames": frames})
        if frames < chunk_size:          # a short chunk is always the last one
            break
    return done


def _short_stem(stem: str) -> str:
    return re.sub(r"[^\w\-]+", "_", stem)[:40] or "video"


def _read_json(path: Path) -> object:
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def _dir_bytes(path: Path) -> int:
    return sum(e.stat().st_size for e in os.scandir(path) if e.is_file())


def _count_files(path: Path) -> int:
    try:
        return sum(1 for _ in os.scandir(path))
    except OSError:
        return 0


def _size_text(n: int) -> str:
    return f"{n / 1e9:.1f} GB" if n >= 1e9 else f"{n / 1e6:.0f} MB"


def _unlink(path: Path) -> None:
    try:
        path.unlink()
    except OSError:
        pass


class Job:
    def __init__(self, source: str | Path, output: str | Path, settings: Settings, *,
                 overwrite: bool = False, ffmpeg: str | None = None, ffprobe: str | None = None,
                 on_progress: Callable[[Progress], None] | None = None,
                 on_log: Callable[[str], None] | None = None) -> None:
        self.source = Path(source)
        self.output = Path(output)
        self.settings = dataclasses.replace(settings)
        self.overwrite = overwrite
        self.ffmpeg = ffmpeg or tool_path("ffmpeg")
        self.ffprobe = ffprobe or tool_path("ffprobe")
        self._on_progress = on_progress
        self._on_log = on_log
        self._procs = ProcessSet()
        self._cancel = threading.Event()     # user cancel
        self._stop = threading.Event()       # internal stop of the encoder thread after an error
        self._encoder_error: BaseException | None = None
        self._lock = threading.Lock()
        self._state = Progress("probe")
        self._chunks: list[dict] = []
        self._manifest: dict = {}

    # ---- public -------------------------------------------------------------------------

    def cancel(self) -> None:
        self._cancel.set()
        self._procs.kill_all()

    def run(self) -> Path:
        try:
            return self._run()
        except Cancelled:
            self._log("Cancelled. Finished chunks are kept: start the same job again to resume.")
            raise
        except Exception as e:
            if self._cancel.is_set():
                self._log("Cancelled. Finished chunks are kept: start the same job again to resume.")
                raise Cancelled() from e
            if isinstance(e, (ProbeError, EngineError)):
                raise PipelineError(str(e)) from e
            raise
        finally:
            self._procs.kill_all()

    # ---- reporting ----------------------------------------------------------------------

    def _emit(self, **changes) -> None:
        with self._lock:
            self._state = dataclasses.replace(self._state, **changes)
            snapshot = self._state
        if self._on_progress:
            self._on_progress(snapshot)

    def _log(self, message: str) -> None:
        if self._on_log:
            self._on_log(message)

    def _check(self) -> None:
        if self._cancel.is_set():
            raise Cancelled()
        err = self._encoder_error
        if err is not None:
            raise err

    # ---- main flow ----------------------------------------------------------------------

    def _run(self) -> Path:
        s = self.settings
        errors = s.validate()
        if errors:
            raise PipelineError("\n".join(errors))
        for tool in (self.ffmpeg, self.ffprobe):
            if shutil.which(tool) is None:
                raise PipelineError(f"{tool} was not found. Install ffmpeg and make sure it is on PATH.")
        src = self.source.resolve()
        if not src.is_file():
            raise PipelineError(f"Input file not found: {src}")
        out = self.output.resolve()
        if out.suffix.lower() != f".{s.container}":
            raise PipelineError(f"The output file name must end in .{s.container}.")
        if os.path.normcase(str(out)) == os.path.normcase(str(src)):
            raise PipelineError("The output file is the same as the input file.")
        if out.exists() and not self.overwrite:
            raise PipelineError(f"The output file already exists: {out}")
        engine = locate(s.resolved_engine_dir())
        if s.scale not in engine.models.get(s.model, ()):
            raise PipelineError(f"Model files for {s.model} at {s.scale}x are missing in {engine.root / 'models'}.")
        if s.codec.endswith("_nvenc"):
            self._check_nvenc(s.codec)

        self._emit(stage="probe", message="Reading video info...")
        info = probe(src, ffprobe=self.ffprobe, count_frames=True, procs=self._procs)
        self._check()
        self._describe(info)

        out.parent.mkdir(parents=True, exist_ok=True)
        fp = fingerprint(src, s)
        work_root = Path(s.work_dir) if s.work_dir else out.parent / ".upscaler_work"
        work = work_root / f"{_short_stem(src.stem)}-{fp[:12]}"
        logs = work / "logs"
        logs.mkdir(parents=True, exist_ok=True)
        manifest_path = work / "manifest.json"
        existing = {p.name for p in work.iterdir() if p.is_file() and p.stat().st_size > 0}
        self._chunks = reusable_chunks(_read_json(manifest_path), fp, s.chunk_size, existing)
        self._clean_stale(work, len(self._chunks))
        self._manifest = {"version": MANIFEST_VERSION, "fingerprint": fp, "source": str(src),
                          "chunk_size": s.chunk_size, "settings": s.output_affecting()}
        self._save_manifest(manifest_path)

        total = info.frame_count
        done_frames = sum(c["frames"] for c in self._chunks)
        self._emit(stage="upscale", frames_done=done_frames, frames_total=total,
                   chunks_encoded=len(self._chunks),
                   chunks_total=-(-total // s.chunk_size) if total else None,
                   message="Upscaling...")
        if self._chunks:
            self._log(f"Resuming: reusing {len(self._chunks)} finished chunk(s), {done_frames} frames.")
        all_done = bool(self._chunks) and self._chunks[-1]["frames"] < s.chunk_size
        if not all_done:
            self._process_chunks(info, engine, work, logs, manifest_path, done_frames)
        self._check()

        total_frames = sum(c["frames"] for c in self._chunks)
        if total_frames == 0:
            raise PipelineError("The decoder produced no frames.")
        if info.frame_count_exact and info.frame_count != total_frames:
            self._log(f"Warning: the source has {info.frame_count} video packets "
                      f"but {total_frames} frames were decoded.")
        self._finalize(info, work, logs, out, total_frames)

        if s.keep_work:
            self._log(f"Work files kept in {work}")
        else:
            shutil.rmtree(work, ignore_errors=True)
            try:
                work_root.rmdir()        # only succeeds when no other job left files there
            except OSError:
                pass
        self._emit(stage="done", frames_done=total_frames, frames_total=total_frames,
                   eta=0.0, message=f"Saved {out}")
        return out

    def _check_nvenc(self, codec: str) -> None:
        """Encode one blank frame so a missing NVIDIA GPU or driver fails now, not after upscaling."""
        proc = self._procs.popen([self.ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin",
                                  "-f", "lavfi", "-i", "color=c=black:s=320x240:r=24", "-frames:v", "1",
                                  "-c:v", codec, "-f", "null", "-"],
                                 stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        try:
            _, err = proc.communicate()
        finally:
            self._procs.release(proc)
        self._check()
        if proc.returncode != 0:
            detail = err.decode("utf-8", "replace").strip().splitlines()
            raise PipelineError(f"{codec} is not available on this PC (it needs an NVIDIA GPU and driver). "
                                "Choose an x264 or x265 codec instead."
                                + (f"\n{detail[0]}" if detail else ""))

    def _describe(self, info: VideoInfo) -> None:
        frames = f"{info.frame_count} frames" if info.frame_count else "unknown frame count"
        audio = ", ".join(f"{a.codec} {a.channels}ch" for a in info.audio) or "none"
        self._log(f"Input: {info.width}x{info.height}, {float(info.fps):.3f} fps, {frames}, "
                  f"{info.codec} {info.bit_depth}-bit, audio: {audio}, subtitles: {len(info.subtitles)}")
        w, h = encoded_size(info.width * self.settings.scale, info.height * self.settings.scale)
        self._log(f"Output: {w}x{h}")
        for note in input_warnings(info, self.settings.container):
            self._log("Note: " + note)

    def _clean_stale(self, work: Path, keep: int) -> None:
        """Remove leftovers of an interrupted run that the resume will redo."""
        for entry in work.iterdir():
            name = entry.name
            if entry.is_dir() and name.startswith("frames_"):
                shutil.rmtree(entry, ignore_errors=True)
            elif name.endswith(".part.mp4") or name == "chunks.ffconcat":
                _unlink(entry)
            else:
                m = _CHUNK_FILE_RE.fullmatch(name)
                if m and int(m.group(1)) >= keep:
                    _unlink(entry)

    def _save_manifest(self, path: Path) -> None:
        write_json_atomic(path, {**self._manifest, "chunks": list(self._chunks)})

    # ---- chunk loop ---------------------------------------------------------------------

    def _process_chunks(self, info: VideoInfo, engine: Engine, work: Path, logs: Path,
                        manifest_path: Path, start_frame: int) -> None:
        s = self.settings
        q: queue.Queue = queue.Queue(maxsize=1)
        encoder = threading.Thread(target=self._encoder_loop, args=(q, info, work, logs, manifest_path),
                                   name="chunk-encoder", daemon=True)
        encoder.start()
        ok = False
        decode_log = logs / "decode.log"
        try:
            with open(decode_log, "wb") as dlog:
                dec = self._procs.popen(decode_cmd(self.ffmpeg, info, start_frame),
                                        stdout=subprocess.PIPE, stderr=dlog, bufsize=1 << 20)
                try:
                    index = len(self._chunks)
                    frames_done = start_frame
                    run_start = time.monotonic()
                    run_frames = 0
                    first = True
                    while True:
                        self._check()
                        chunk_dir = work / frames_dir_name(index)
                        shutil.rmtree(chunk_dir, ignore_errors=True)
                        in_dir, out_dir = chunk_dir / "in", chunk_dir / "out"
                        in_dir.mkdir(parents=True)
                        out_dir.mkdir()
                        n = self._read_frames(dec.stdout, in_dir, s.chunk_size, decode_log)
                        if n == 0:
                            shutil.rmtree(chunk_dir, ignore_errors=True)
                            break
                        self._upscale(engine, in_dir, out_dir, n, index, logs,
                                      frames_done, run_frames, run_start, first)
                        self._check_frames(out_dir, n, info.width * s.scale, info.height * s.scale)
                        in_bytes = _dir_bytes(in_dir)
                        shutil.rmtree(in_dir)
                        if first:
                            self._check_disk(work, in_bytes, _dir_bytes(out_dir))
                            first = False
                        frames_done += n
                        run_frames += n
                        self._put(q, (index, chunk_dir, n))
                        index += 1
                        if n < s.chunk_size:
                            break
                    dec.stdout.close()
                    rc = dec.wait()
                finally:
                    if dec.poll() is None:
                        dec.kill()
                        dec.wait()
                    self._procs.release(dec)
            self._check()
            if rc != 0:
                raise PipelineError(f"ffmpeg failed while decoding the input (exit code {rc}):\n"
                                    + tail_text(decode_log))
            ok = True
        finally:
            self._stop_encoder(q, encoder, graceful=ok)
        self._check()

    def _read_frames(self, stream: BinaryIO, in_dir: Path, limit: int, decode_log: Path) -> int:
        n = 0
        while n < limit:
            try:
                data = read_png_frame(stream)
            except PngStreamError as e:
                self._check()
                raise PipelineError(f"The decoder output broke off ({e}).\n{tail_text(decode_log)}") from e
            if data is None:
                break
            (in_dir / frame_name(n)).write_bytes(data)
            n += 1
        self._check()
        return n

    def _upscale(self, engine: Engine, in_dir: Path, out_dir: Path, n: int, index: int, logs: Path,
                 frames_before: int, run_frames_before: int, run_start: float, first: bool) -> None:
        log_path = logs / f"engine_{index:05d}.log"
        with open(log_path, "wb") as lf:
            proc = self._procs.popen(build_cmd(engine, in_dir, out_dir, self.settings),
                                     cwd=engine.root, stdout=lf, stderr=subprocess.STDOUT)
            try:
                while True:
                    try:
                        rc = proc.wait(timeout=POLL_SECONDS)
                        break
                    except subprocess.TimeoutExpired:
                        pass
                    self._check()
                    written = _count_files(out_dir)
                    self._report_upscale(frames_before + written, run_frames_before + written, run_start)
            finally:
                if proc.poll() is None:
                    proc.kill()
                    proc.wait()
                self._procs.release(proc)
        self._check()
        if rc != 0:
            raise PipelineError(f"Real-ESRGAN failed with exit code {rc}:\n{tail_text(log_path)}")
        if first:
            # The engine starts its log with one "[<index> <GPU name>] ..." line per device detail.
            gpu = next((line.split("]")[0] + "]" for line in tail_text(log_path, 10_000).splitlines()
                        if line.startswith("[")), None)
            if gpu:
                self._log(f"Engine GPU: {gpu}")
        self._report_upscale(frames_before + n, run_frames_before + n, run_start)

    def _report_upscale(self, done_total: int, done_run: int, run_start: float) -> None:
        elapsed = time.monotonic() - run_start
        fps = done_run / elapsed if elapsed > 0 and done_run > 0 else 0.0
        total = self._state.frames_total
        eta = max(total - done_total, 0) / fps if fps > 0 and total else None
        self._emit(frames_done=done_total, fps=fps, eta=eta)

    def _check_frames(self, out_dir: Path, n: int, width: int, height: int) -> None:
        expected = [frame_name(i) for i in range(n)]
        present = sorted(e.name for e in os.scandir(out_dir))
        if present != expected:
            missing = sorted(set(expected) - set(present))
            extra = sorted(set(present) - set(expected))
            detail = (f"; missing {missing[0]}" if missing else "") + (f"; unexpected {extra[0]}" if extra else "")
            raise PipelineError(f"Real-ESRGAN wrote {len(present)} of {n} frames{detail}. "
                                "If GPU memory ran out, set a smaller tile size.")
        for name in expected:
            try:
                size = png_file_size(out_dir / name)
            except (OSError, PngStreamError) as e:
                raise PipelineError(f"Upscaled frame {name} is unreadable: {e}") from e
            if size != (width, height):
                raise PipelineError(f"Upscaled frame {name} is {size[0]}x{size[1]}, expected {width}x{height}.")

    def _check_disk(self, work: Path, in_bytes: int, out_bytes: int) -> None:
        free = shutil.disk_usage(work).free
        # Peak is one source chunk plus three upscaled chunks; one upscaled chunk is on disk now.
        needed = in_bytes + 2 * out_bytes
        self._log(f"One chunk on disk: {_size_text(in_bytes)} source frames, "
                  f"{_size_text(out_bytes)} upscaled frames.")
        if free < needed:
            raise PipelineError(f"Not enough free space in {work}: about {_size_text(needed)} more is needed "
                                f"for frame chunks and {_size_text(free)} is free. "
                                "Lower the chunk size or choose another work folder.")

    def _put(self, q: queue.Queue, item: tuple) -> None:
        while True:
            self._check()
            try:
                q.put(item, timeout=POLL_SECONDS)
                return
            except queue.Full:
                continue

    def _stop_encoder(self, q: queue.Queue, encoder: threading.Thread, graceful: bool) -> None:
        if not graceful:
            self._stop.set()
            try:
                while True:
                    q.get_nowait()
            except queue.Empty:
                pass
            self._procs.kill_all()
        while encoder.is_alive():
            try:
                q.put(None, timeout=POLL_SECONDS)
                break
            except queue.Full:
                continue
        encoder.join()
        if graceful and self._encoder_error is not None:
            raise self._encoder_error

    def _encoder_loop(self, q: queue.Queue, info: VideoInfo, work: Path, logs: Path, manifest_path: Path) -> None:
        s = self.settings
        try:
            while True:
                item = q.get()
                if item is None or self._stop.is_set() or self._cancel.is_set():
                    return
                index, chunk_dir, n = item
                part = work / f"chunk_{index:05d}.part.mp4"
                log_path = logs / f"encode_{index:05d}.log"
                with open(log_path, "wb") as lf:
                    proc = self._procs.popen(encode_cmd(self.ffmpeg, chunk_dir / "out", n, info.fps, s, part),
                                             stdout=subprocess.DEVNULL, stderr=lf)
                    try:
                        rc = proc.wait()
                    finally:
                        self._procs.release(proc)
                if self._stop.is_set() or self._cancel.is_set():
                    return
                if rc != 0:
                    raise PipelineError(f"Encoding chunk {index} failed with exit code {rc}:\n{tail_text(log_path)}")
                written = count_video_frames(part, ffprobe=self.ffprobe, procs=self._procs)
                if written != n:
                    raise PipelineError(f"Chunk {index}: the encoder wrote {written} frames, expected {n}.")
                os.replace(part, work / chunk_file_name(index))
                shutil.rmtree(chunk_dir, ignore_errors=True)
                self._chunks.append({"index": index, "frames": n})
                self._save_manifest(manifest_path)
                self._emit(chunks_encoded=len(self._chunks))
        except Exception as e:   # handed to the main thread, which raises it
            if not (self._stop.is_set() or self._cancel.is_set()):
                self._encoder_error = e

    # ---- join, mux, verify --------------------------------------------------------------

    def _finalize(self, info: VideoInfo, work: Path, logs: Path, out: Path, total_frames: int) -> None:
        s = self.settings
        self._emit(stage="finalize", eta=None, message="Joining chunks and adding audio...")
        list_path = work / "chunks.ffconcat"
        list_path.write_text(concat_list([chunk_file_name(c["index"]) for c in self._chunks]), encoding="utf-8")
        tmp = out.with_name(f"{out.stem}.partial{out.suffix}")
        log_path = logs / "mux.log"
        with open(log_path, "wb") as lf:
            proc = self._procs.popen(mux_cmd(self.ffmpeg, list_path, info, s, tmp),
                                     stdout=subprocess.DEVNULL, stderr=lf)
            try:
                rc = proc.wait()
            finally:
                self._procs.release(proc)
        self._check()
        if rc != 0:
            _unlink(tmp)
            raise PipelineError(f"Joining the chunks failed with exit code {rc}:\n{tail_text(log_path)}")

        self._emit(message="Checking the output file...")
        result = probe(tmp, ffprobe=self.ffprobe, procs=self._procs)
        frames = count_video_frames(tmp, ffprobe=self.ffprobe, procs=self._procs)
        want_w, want_h = encoded_size(info.width * s.scale, info.height * s.scale)
        problems = []
        if (result.width, result.height) != (want_w, want_h):
            problems.append(f"size {result.width}x{result.height} instead of {want_w}x{want_h}")
        if frames != total_frames:
            problems.append(f"{frames} frames instead of {total_frames}")
        if len(result.audio) != len(info.audio):
            problems.append(f"{len(result.audio)} audio tracks instead of {len(info.audio)}")
        if problems:
            raise PipelineError("The output file failed its check: " + "; ".join(problems)
                                + f". It was left at {tmp}")
        os.replace(tmp, out)
        src_dur = f"{info.duration:.3f}s" if info.duration else "unknown"
        out_dur = f"{result.duration:.3f}s" if result.duration else "unknown"
        self._log(f"Output checked: {result.width}x{result.height}, {frames} frames, "
                  f"{len(result.audio)} audio track(s), duration {out_dur} (source {src_dur}).")
