"""Real-ESRGAN ncnn-vulkan engine: locate the binary and models, build its command line."""
from __future__ import annotations

import sys
from dataclasses import dataclass
from pathlib import Path

from .config import MODEL_SCALES, Settings

EXE_NAME = "realesrgan-ncnn-vulkan.exe" if sys.platform == "win32" else "realesrgan-ncnn-vulkan"
# Passed to -m relative to the engine folder: the engine rejects a model path that does not
# contain "models" and builds model file paths in a fixed 256-character buffer.
MODELS_SUBDIR = "models"
ENGINE_RELEASE = "realesrgan-ncnn-vulkan-20220424-windows.zip"
ENGINE_RELEASE_URL = ("https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/"
                      + ENGINE_RELEASE)


class EngineError(RuntimeError):
    pass


@dataclass(frozen=True)
class Engine:
    root: Path
    exe: Path
    models: dict[str, tuple[int, ...]]   # models present on disk -> scales available


def model_files(name: str, scale: int) -> tuple[str, str]:
    stem = f"{name}-x{scale}" if name == "realesr-animevideov3" else name
    return f"{stem}.param", f"{stem}.bin"


def locate(engine_dir: Path) -> Engine:
    exe = engine_dir / EXE_NAME
    if not exe.is_file():
        raise EngineError(
            f"Real-ESRGAN engine not found: {exe}\n"
            f"Download {ENGINE_RELEASE} from {ENGINE_RELEASE_URL} and extract it into {engine_dir}")
    models_dir = engine_dir / MODELS_SUBDIR
    found: dict[str, tuple[int, ...]] = {}
    for name, scales in MODEL_SCALES.items():
        present = tuple(s for s in scales
                        if all((models_dir / f).is_file() for f in model_files(name, s)))
        if present:
            found[name] = present
    if not found:
        raise EngineError(f"No supported model files found in {models_dir}.")
    return Engine(engine_dir, exe, found)


def build_cmd(engine: Engine, in_dir: Path, out_dir: Path, settings: Settings) -> list[str]:
    """Command line for one folder of frames. Run it with cwd=engine.root."""
    args = [str(engine.exe),
            "-i", str(in_dir), "-o", str(out_dir),
            "-m", MODELS_SUBDIR, "-n", settings.model, "-s", str(settings.scale),
            "-t", str(settings.tile), "-j", settings.threads, "-f", "png"]
    if settings.gpu >= 0:
        args += ["-g", str(settings.gpu)]
    if settings.tta:
        args.append("-x")
    return args
