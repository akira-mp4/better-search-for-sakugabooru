"""The quick way to upscale a clip: decoder -> SakugaEngine -> encoder, all running at once.

Frames go straight from one program to the next, and never touch the disk. It draws the same picture as
upscaler.pipeline.Job (same model, same weights), which stays as the fallback for PCs where the engine can't run.
"""
from __future__ import annotations

import os
import subprocess
import threading
import time
from pathlib import Path

from upscaler.config import APP_ROOT, CODECS, FROZEN, RESOURCE_ROOT
from upscaler.ffmpeg_cmds import _BASE, MP4_COPY_AUDIO, OUTPUT_COLOR_TAGS, SWS_FLAGS, aac_bitrate_k, encoded_size, fps_arg
from upscaler.pipeline import Job, PipelineError, _unlink
from upscaler.probe import count_video_frames, probe
from upscaler.proc import tail_text

from . import system

_NAME = f"SakugaEngine{system.EXE}"
ENGINE = RESOURCE_ROOT / "fast" / _NAME if FROZEN else APP_ROOT / "build" / "engine" / _NAME
MODELS = RESOURCE_ROOT / "fast" / "models" if FROZEN else APP_ROOT / "engine" / "models"


class EngineFailed(PipelineError):
    """The engine can't run on this computer, or gave up part way."""


class EngineCrashed(EngineFailed):
    """The engine died without saying why it can't work here, so a second try may well succeed."""


class EncoderFailed(PipelineError):
    """The video encoder can't run on this PC, or gave up part way."""


def decode_cmd(ffmpeg: str, info) -> list[str]:
    filters = [f"fps={fps_arg(info.fps)}"] if info.vfr else []
    filters += [f"scale=in_color_matrix={info.color_matrix}:in_range={info.color_range}:flags={SWS_FLAGS}", "format=rgb24"]
    return [ffmpeg, *_BASE, "-i", info.path, "-map", f"0:{info.stream_index}", "-vf", ",".join(filters),
            "-fps_mode", "passthrough", "-f", "rawvideo", "pipe:1"]


def encode_cmd(ffmpeg: str, info, settings, out: Path) -> list[str]:
    codec = CODECS[settings.codec]
    size = f"{info.width * settings.scale}x{info.height * settings.scale}"
    args = [ffmpeg, *_BASE, "-y"]
    if info.start_offset > 0.0005:
        args += ["-itsoffset", f"{info.start_offset:.6f}"]
    args += ["-f", "rawvideo", "-pix_fmt", "rgb24", "-s", size, "-framerate", fps_arg(info.fps), "-i", "pipe:0", "-i", info.path, "-map", "0:v:0"]
    for a in info.audio:
        args += ["-map", f"1:{a.index}"]
    args += ["-map_metadata", "1", "-map_chapters", "1",
             "-vf", ("crop=trunc(iw/2)*2:trunc(ih/2)*2:0:0,"
                     f"scale=out_color_matrix=bt709:out_range=tv:flags={SWS_FLAGS},format=yuv420p"),
             "-c:v", codec.id, "-preset", settings.preset]
    if codec.quality_flag == "crf":
        args += ["-crf", str(settings.quality)]
    else:
        args += ["-rc", "vbr", "-cq", str(settings.quality), "-b:v", "0"]
    if settings.tune_animation and codec.tune_animation:
        args += ["-tune", "animation"]
    args += OUTPUT_COLOR_TAGS + ["-c:a", "copy"]
    for j, a in enumerate(info.audio):
        if a.codec not in MP4_COPY_AUDIO:
            args += [f"-c:a:{j}", "aac", f"-b:a:{j}", f"{aac_bitrate_k(a.channels)}k"]
    return args + ["-movflags", "+faststart", str(out)]


class FastJob(Job):
    """Same way in and out as Job. Only MP4 output."""

    def _run(self) -> Path:
        s = self.settings
        src, out = self.source.resolve(), self.output.resolve()
        model = MODELS / f"realesr-animevideov3-x{s.scale}.{'weights' if system.MAC else 'onnx'}"
        if not src.is_file():
            raise PipelineError(f"Input file not found: {src}")
        if out.exists():
            raise PipelineError(f"The output file already exists: {out}")
        if not ENGINE.is_file() or not model.is_file():
            raise EngineFailed(f"The engine is missing: {ENGINE}")
        if s.codec.endswith("_nvenc"):
            try:
                self._check_nvenc(s.codec)
            except PipelineError as e:
                raise EncoderFailed(str(e)) from e
        info = probe(src, ffprobe=self.ffprobe, count_frames=True, procs=self._procs)
        self._check()
        self._describe(info)
        self._emit(stage="upscale", frames_total=info.frame_count)
        logs = Path(s.work_dir)
        logs.mkdir(parents=True, exist_ok=True)
        tmp = out.with_name(f"{out.stem}.partial.mp4")
        try:
            frames = self._stream(info, model, logs, tmp)
            self._emit(stage="finalize", eta=None)
            self._check_result(info, tmp, frames)
            os.replace(tmp, out)
        except BaseException:
            _unlink(tmp)
            raise
        self._emit(stage="done", frames_done=frames, frames_total=frames, eta=0.0)
        return out

    def _stream(self, info, model: Path, logs: Path, tmp: Path) -> int:
        s, popen = self.settings, self._procs.popen
        started = time.monotonic()
        seen = {"done": 0}
        notes: list[str] = []
        procs = []

        def listen(stream) -> None:
            for raw in stream:
                line = raw.decode("utf-8", "replace").strip()
                kind, _, rest = line.partition(": ")
                if kind == "done":
                    seen["done"] = int(rest)
                    fps = seen["done"] / max(time.monotonic() - started, 0.001)
                    left = max((info.frame_count or 0) - seen["done"], 0)
                    self._emit(frames_done=seen["done"], fps=fps, eta=left / fps if info.frame_count and fps else None)
                elif kind in ("card", "reused", "error"):
                    notes.append(line)

        with open(logs / "decode.log", "wb") as dlog, open(logs / "encode.log", "wb") as elog:
            try:
                dec = popen(decode_cmd(self.ffmpeg, info), stdout=subprocess.PIPE, stderr=dlog)
                procs.append(dec)
                eng = popen([str(ENGINE), str(model), str(info.width), str(info.height), str(s.scale)],
                            stdin=dec.stdout, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
                procs.append(eng)
                enc = popen(encode_cmd(self.ffmpeg, info, s, tmp), stdin=eng.stdout, stdout=subprocess.DEVNULL, stderr=elog)
                procs.append(enc)
                # Only the programs themselves may hold the pipes, or none would notice another one ending.
                dec.stdout.close()
                eng.stdout.close()
                ears = threading.Thread(target=listen, args=(eng.stderr,), daemon=True)
                ears.start()
                codes = [p.wait() for p in (enc, eng, dec)]
                ears.join(5)
            finally:
                for p in procs:
                    if p.poll() is None:
                        p.kill()
                        p.wait()
                    self._procs.release(p)
        self._check()
        self._log("; ".join(notes) + f"; {time.monotonic() - started:.1f}s")
        problem = next((n for n in notes if n.startswith("error")), "")
        if codes[0] != 0:
            raise EncoderFailed(f"Encoding failed with exit code {codes[0]}: {tail_text(logs / 'encode.log')}")
        if codes[1] != 0:
            kind = EngineFailed if problem and "crash" not in problem else EngineCrashed
            raise kind(f"The engine stopped with exit code {codes[1]}: {problem}")
        if codes[2] != 0:
            raise PipelineError(f"Decoding failed with exit code {codes[2]}: {tail_text(logs / 'decode.log')}")
        return count_video_frames(tmp, ffprobe=self.ffprobe, procs=self._procs)

    def _check_result(self, info, tmp: Path, frames: int) -> None:
        result = probe(tmp, ffprobe=self.ffprobe, procs=self._procs)
        want = encoded_size(info.width * self.settings.scale, info.height * self.settings.scale)
        if frames == 0 or (result.width, result.height) != want or len(result.audio) != len(info.audio):
            raise EngineFailed(f"The result failed its check: {frames} frames, {result.width}x{result.height}, {len(result.audio)} audio tracks")
        if info.frame_count_exact and abs(frames - info.frame_count) > 1:
            self._log(f"Warning: {frames} frames written, the source has {info.frame_count}.")
