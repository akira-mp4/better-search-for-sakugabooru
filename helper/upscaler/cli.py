"""Command-line entry point: python -m upscaler.cli INPUT [-o OUTPUT] [options]."""
from __future__ import annotations

import argparse
import sys
import threading
import time
from pathlib import Path

from . import __version__
from .config import CODECS, CONTAINERS, MODEL_SCALES, PRESETS_DIR, Settings, load_settings
from .engine import EngineError, locate
from .pipeline import Job, PipelineError, Progress, default_output_path, format_duration
from .proc import Cancelled


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="upscaler", description="Upscale anime video with Real-ESRGAN and export MP4 or MKV.")
    p.add_argument("input", nargs="?", help="video file to upscale")
    p.add_argument("-o", "--output", help="output file (.mp4 or .mkv); default: <input>_<scale>x.<container>")
    p.add_argument("--settings", help="JSON settings file, or the name of a preset in presets/")
    p.add_argument("--model", choices=list(MODEL_SCALES))
    p.add_argument("--scale", type=int)
    p.add_argument("--tta", action="store_true", default=None, help="test-time augmentation (much slower)")
    p.add_argument("--tile", type=int, help="engine tile size, 0 = auto")
    p.add_argument("--gpu", type=int, help="GPU index, -1 = auto")
    p.add_argument("--threads", help="engine load:proc:save threads, e.g. 2:2:8")
    p.add_argument("--codec", choices=list(CODECS))
    p.add_argument("--quality", type=int, help="CRF (x264/x265) or CQ (NVENC), 0-51, lower is better")
    p.add_argument("--preset", help="encoder preset (ultrafast..veryslow for x264/x265, p1..p7 for NVENC)")
    p.add_argument("--no-tune", action="store_true", help="do not use -tune animation")
    p.add_argument("--container", choices=CONTAINERS)
    p.add_argument("--chunk-size", type=int)
    p.add_argument("--work-dir")
    p.add_argument("--keep-work", action="store_true", default=None)
    p.add_argument("--engine-dir")
    p.add_argument("-y", "--overwrite", action="store_true", help="replace an existing output file")
    p.add_argument("--list-models", action="store_true", help="show the models the engine has and exit")
    p.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    return p


def resolve_settings(args: argparse.Namespace) -> Settings:
    if args.settings:
        path = Path(args.settings)
        if not path.suffix and not path.exists():
            path = PRESETS_DIR / f"{args.settings}.json"
        s = load_settings(path)
    else:
        s = Settings()
    for name in ("model", "scale", "tta", "tile", "gpu", "threads", "quality",
                 "chunk_size", "work_dir", "keep_work", "engine_dir"):
        value = getattr(args, name)
        if value is not None:
            setattr(s, name, value)
    if args.model and args.scale is None and s.scale not in MODEL_SCALES[args.model]:
        s.scale = MODEL_SCALES[args.model][-1]
    if args.codec:
        s.codec = args.codec
        if args.preset is None and s.preset not in CODECS[s.codec].presets:
            s.preset = CODECS[s.codec].default_preset
    if args.preset is not None:
        s.preset = args.preset
    if args.no_tune:
        s.tune_animation = False
    if args.container:
        s.container = args.container
    elif args.output:
        suffix = Path(args.output).suffix.lower().lstrip(".")
        if suffix in CONTAINERS:
            s.container = suffix
    return s


class ConsoleReporter:
    def __init__(self) -> None:
        self._last = 0.0
        self._line = False

    def progress(self, p: Progress) -> None:
        now = time.monotonic()
        if p.stage == "done" or (p.stage == "upscale" and now - self._last < 0.5):
            return
        self._last = now
        if p.stage == "upscale":
            total = f"/{p.frames_total}" if p.frames_total else ""
            chunks = f"/{p.chunks_total}" if p.chunks_total else ""
            text = (f"Upscaling {p.frames_done}{total} frames  {p.fps:5.2f} fps  ETA {format_duration(p.eta)}"
                    f"  chunks encoded {p.chunks_encoded}{chunks}")
        else:
            text = p.message
        sys.stderr.write("\r" + text.ljust(100)[:100])
        sys.stderr.flush()
        self._line = True

    def log(self, message: str) -> None:
        if self._line:
            sys.stderr.write("\n")
            self._line = False
        sys.stderr.write(message + "\n")
        sys.stderr.flush()


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        settings = resolve_settings(args)
    except (OSError, ValueError) as e:
        parser.error(f"could not load settings: {e}")

    if args.list_models:
        try:
            engine = locate(settings.resolved_engine_dir())
        except EngineError as e:
            print(e, file=sys.stderr)
            return 1
        for name, scales in engine.models.items():
            print(f"{name}: scales {', '.join(map(str, scales))}")
        return 0

    if not args.input:
        parser.error("an input video is required")
    errors = settings.validate()
    if errors:
        parser.error("; ".join(errors))
    source = Path(args.input)
    output = Path(args.output) if args.output else default_output_path(source, settings.scale, settings.container)

    reporter = ConsoleReporter()
    job = Job(source, output, settings, overwrite=args.overwrite,
              on_progress=reporter.progress, on_log=reporter.log)
    outcome: dict = {}

    def target() -> None:
        try:
            outcome["path"] = job.run()
        except BaseException as e:   # reported by the main thread below
            outcome["error"] = e

    worker = threading.Thread(target=target, name="upscale-job")
    worker.start()
    try:
        while worker.is_alive():
            worker.join(0.2)
    except KeyboardInterrupt:
        reporter.log("Stopping...")
        job.cancel()
        worker.join()

    error = outcome.get("error")
    if error is None:
        reporter.log(f"Done: {outcome['path']}")
        return 0
    if isinstance(error, Cancelled):
        return 130
    if isinstance(error, PipelineError):
        reporter.log(f"Error: {error}")
        return 1
    raise error


if __name__ == "__main__":
    sys.exit(main())
