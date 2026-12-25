"""Job settings: defaults, validation and JSON presets."""
from __future__ import annotations

import json
import os
import re
import shutil
import sys
import tempfile
from dataclasses import asdict, dataclass, fields
from pathlib import Path

APP_ROOT = Path(__file__).resolve().parent.parent
# Installed (PyInstaller) build: bundled files live in sys._MEIPASS and the install folder may be
# read-only, so user presets go to %APPDATA%. Running from source keeps everything in the project.
FROZEN = bool(getattr(sys, "frozen", False))
RESOURCE_ROOT = Path(getattr(sys, "_MEIPASS", APP_ROOT))
BUNDLED_PRESETS = RESOURCE_ROOT / "presets"
if FROZEN:
    PRESETS_DIR = Path(os.environ.get("APPDATA") or Path.home()) / "AnimeUpscaler" / "presets"
else:
    PRESETS_DIR = APP_ROOT / "presets"
LAST_SETTINGS = PRESETS_DIR / "_last.json"
DEFAULT_ENGINE_DIR = RESOURCE_ROOT / "engines" / "realesrgan-ncnn-vulkan"
ICON_PATH = RESOURCE_ROOT / "assets" / "logo.ico"


def tool_path(name: str) -> str:
    """ffmpeg/ffprobe bundled with the installed app, else whatever is on PATH."""
    bundled = RESOURCE_ROOT / "ffmpeg" / (f"{name}.exe" if sys.platform == "win32" else name)
    return str(bundled) if bundled.is_file() else name


def seed_presets() -> None:
    """First run of the installed app: copy the shipped presets into the user's preset folder."""
    if PRESETS_DIR == BUNDLED_PRESETS or not BUNDLED_PRESETS.is_dir():
        return
    PRESETS_DIR.mkdir(parents=True, exist_ok=True)
    for src in BUNDLED_PRESETS.glob("*.json"):
        dst = PRESETS_DIR / src.name
        if not src.stem.startswith("_") and not dst.exists():
            shutil.copyfile(src, dst)

# Scales each model can produce. The engine loads "<name>-x<scale>.param" for
# realesr-animevideov3 and one fixed 4x "<name>.param" for every other model.
MODEL_SCALES: dict[str, tuple[int, ...]] = {
    "realesr-animevideov3": (2, 3, 4),
    "realesrgan-x4plus-anime": (4,),
}
MODEL_LABELS: dict[str, str] = {
    "realesr-animevideov3": "AnimeVideo v3 (compact, made for video)",
    "realesrgan-x4plus-anime": "x4plus Anime (heavier model, 4x only)",
}

X26X_PRESETS = ("ultrafast", "superfast", "veryfast", "faster", "fast",
                "medium", "slow", "slower", "veryslow")
NVENC_PRESETS = ("p1", "p2", "p3", "p4", "p5", "p6", "p7")


@dataclass(frozen=True)
class Codec:
    id: str                 # ffmpeg encoder name
    label: str
    presets: tuple[str, ...]
    default_preset: str
    quality_flag: str       # "crf" (x264/x265) or "cq" (NVENC)
    hevc: bool
    tune_animation: bool    # encoder accepts "-tune animation"


CODECS: dict[str, Codec] = {
    "libx264": Codec("libx264", "H.264 (x264, CPU)", X26X_PRESETS, "medium", "crf", False, True),
    "libx265": Codec("libx265", "H.265 (x265, CPU)", X26X_PRESETS, "medium", "crf", True, True),
    "h264_nvenc": Codec("h264_nvenc", "H.264 (NVENC, GPU)", NVENC_PRESETS, "p5", "cq", False, False),
    "hevc_nvenc": Codec("hevc_nvenc", "H.265 (NVENC, GPU)", NVENC_PRESETS, "p5", "cq", True, False),
}
CONTAINERS = ("mp4", "mkv")

MIN_CHUNK, MAX_CHUNK = 10, 10000
_THREADS_RE = re.compile(r"\d{1,3}:\d{1,3}:\d{1,3}")


@dataclass
class Settings:
    model: str = "realesr-animevideov3"
    scale: int = 2
    tta: bool = False
    tile: int = 0               # 0 = engine picks from GPU memory
    gpu: int = -1               # -1 = engine default device
    threads: str = "2:2:8"      # engine load:proc:save threads (engine default 1:2:2 is CPU-starved)
    codec: str = "h264_nvenc"   # measured fastest here; x264 medium was the bottleneck on a 6-core CPU
    quality: int = 19           # CRF for x264/x265, CQ for NVENC
    preset: str = "p4"
    tune_animation: bool = True
    container: str = "mp4"
    output_dir: str = ""        # GUI queue: "" = save next to each source video
    chunk_size: int = 300       # frames per chunk on disk
    work_dir: str = ""          # "" = ".upscaler_work" next to the output file
    keep_work: bool = False
    engine_dir: str = ""        # "" = engines/realesrgan-ncnn-vulkan in the app folder

    def validate(self) -> list[str]:
        errors: list[str] = []
        scales = MODEL_SCALES.get(self.model)
        if scales is None:
            errors.append(f"Unknown model '{self.model}'.")
        elif self.scale not in scales:
            errors.append(f"{self.model} supports scale {', '.join(map(str, scales))}, not {self.scale}.")
        if self.tile != 0 and not 32 <= self.tile <= 8192:
            errors.append("Tile size must be 0 (auto) or between 32 and 8192.")
        if self.gpu < -1 or self.gpu > 63:
            errors.append("GPU must be -1 (auto) or a device index from 0 to 63.")
        if not _THREADS_RE.fullmatch(self.threads) or any(int(x) < 1 for x in self.threads.split(":")):
            errors.append("Engine threads must look like load:proc:save with each at least 1, e.g. 1:2:2.")
        codec = CODECS.get(self.codec)
        if codec is None:
            errors.append(f"Unknown codec '{self.codec}'.")
        elif self.preset not in codec.presets:
            errors.append(f"Preset '{self.preset}' is not valid for {codec.label}.")
        if not 0 <= self.quality <= 51:
            errors.append("Quality must be between 0 and 51.")
        if self.container not in CONTAINERS:
            errors.append(f"Container must be one of: {', '.join(CONTAINERS)}.")
        if not MIN_CHUNK <= self.chunk_size <= MAX_CHUNK:
            errors.append(f"Chunk size must be between {MIN_CHUNK} and {MAX_CHUNK} frames.")
        return errors

    def output_affecting(self) -> dict:
        """Fields that change the encoded chunks. A resume reuses chunks only if these match."""
        return {
            "model": self.model, "scale": self.scale, "tta": self.tta,
            "codec": self.codec, "quality": self.quality, "preset": self.preset,
            "tune_animation": self.tune_animation and CODECS[self.codec].tune_animation,
            "chunk_size": self.chunk_size,
        }

    def resolved_engine_dir(self) -> Path:
        return Path(self.engine_dir) if self.engine_dir else DEFAULT_ENGINE_DIR

    def to_dict(self) -> dict:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: object) -> "Settings":
        """Build settings from a JSON object. Missing keys keep defaults, unknown keys are ignored."""
        if not isinstance(data, dict):
            raise ValueError("Settings must be a JSON object.")
        result = cls()
        for f in fields(cls):
            if f.name not in data:
                continue
            value = data[f.name]
            default = getattr(result, f.name)
            if isinstance(default, bool):
                ok = isinstance(value, bool)
            elif isinstance(default, int):
                ok = isinstance(value, int) and not isinstance(value, bool)
            else:
                ok = isinstance(value, str)
            if not ok:
                raise ValueError(f"Setting '{f.name}' has the wrong type ({type(value).__name__}).")
            setattr(result, f.name, value)
        return result


def load_settings(path: Path) -> Settings:
    with open(path, encoding="utf-8") as f:
        return Settings.from_dict(json.load(f))


def save_settings(path: Path, settings: Settings) -> None:
    write_json_atomic(path, settings.to_dict())


def write_json_atomic(path: Path, data: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=path.name, suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def list_presets() -> list[str]:
    """User-visible preset names (files starting with '_' are internal)."""
    if not PRESETS_DIR.is_dir():
        return []
    return sorted(p.stem for p in PRESETS_DIR.glob("*.json") if not p.stem.startswith("_"))


def preset_path(name: str) -> Path:
    return PRESETS_DIR / f"{name}.json"


def sanitize_preset_name(name: str) -> str:
    cleaned = re.sub(r"[^\w\- ]+", "", name).strip()
    return cleaned.lstrip("_")[:60]
