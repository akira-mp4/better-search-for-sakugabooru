"""ffprobe wrapper, and parsing of its JSON into VideoInfo (parsing is pure)."""
from __future__ import annotations

import json
import re
import subprocess
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path

from .proc import NO_WINDOW, ProcessSet

# A variable-frame-rate source is converted to constant rate. If its average rate is
# within 0.2% of a standard rate, that standard rate is used.
COMMON_RATES = (Fraction(24000, 1001), Fraction(24), Fraction(25), Fraction(30000, 1001),
                Fraction(30), Fraction(50), Fraction(60000, 1001), Fraction(60), Fraction(120))
VFR_TOLERANCE = Fraction(1, 1000)
MAX_DIMENSION = 16384

# ffprobe color_space -> value for the scale filter's in_color_matrix.
_MATRIX = {
    "bt709": "bt709",
    "smpte170m": "bt601", "bt470bg": "bt601",
    "bt2020nc": "bt2020", "bt2020c": "bt2020",
    "smpte240m": "smpte240m", "fcc": "fcc",
}


class ProbeError(RuntimeError):
    pass


@dataclass(frozen=True)
class AudioStream:
    index: int
    codec: str
    channels: int
    language: str


@dataclass(frozen=True)
class SubtitleStream:
    index: int
    codec: str
    language: str


@dataclass(frozen=True)
class VideoInfo:
    path: str
    stream_index: int
    codec: str
    width: int
    height: int
    pix_fmt: str
    bit_depth: int
    fps: Fraction               # constant output rate
    vfr: bool                   # source is variable rate and is converted to `fps`
    frame_count: int | None
    frame_count_exact: bool     # counted packets of a constant-rate stream
    duration: float | None
    start_offset: float         # video start minus file start, seconds (keeps audio sync)
    color_matrix: str
    color_range: str            # "limited" or "full"
    interlaced: bool
    audio: tuple[AudioStream, ...]
    subtitles: tuple[SubtitleStream, ...]
    attachments: int


def parse_fraction(text: object) -> Fraction | None:
    if not isinstance(text, str):
        return None
    num, sep, den = text.partition("/")
    try:
        n = int(num)
        d = int(den) if sep else 1
    except ValueError:
        return None
    if n <= 0 or d <= 0:
        return None
    return Fraction(n, d)


def snap_rate(rate: Fraction) -> Fraction:
    """Nearest standard, whole-number or NTSC-style (n*1000/1001) rate within 0.2%, else the rate itself."""
    whole = Fraction(max(round(rate), 1))
    ntsc = Fraction(max(round(rate * Fraction(1001, 1000)), 1) * 1000, 1001)
    best = min((*COMMON_RATES, whole, ntsc), key=lambda c: abs(rate - c) / c)
    if abs(rate - best) / best <= Fraction(2, 1000):
        return best
    return rate.limit_denominator(1001)


def choose_frame_rate(r_rate: Fraction | None, avg_rate: Fraction | None) -> tuple[Fraction | None, bool]:
    """Pick the constant output rate. Returns (rate, is_vfr)."""
    if r_rate is None and avg_rate is None:
        return None, False
    if r_rate is None:
        return snap_rate(avg_rate), False
    if avg_rate is None:
        return r_rate, False
    if abs(r_rate - avg_rate) / r_rate <= VFR_TOLERANCE:
        return r_rate, False
    return snap_rate(avg_rate), True


def analyze_packets(pts: list[int | None], time_base: Fraction, nominal: Fraction | None
                    ) -> tuple[Fraction, bool, int, Fraction | None] | None:
    """Frame timing from the video packets' timestamps (in time_base units).

    Returns (output fps, is_vfr, output frame count, duration in seconds or None),
    or None when the timestamps are unusable. Container headers are not trusted here:
    Matroska often reports the nominal rate as the average rate even for variable-rate video.
    """
    stamps = sorted(p for p in pts if p is not None)
    if len(stamps) < 2 or len(stamps) < len(pts) * 0.99:
        return None
    deltas = [b - a for a, b in zip(stamps, stamps[1:])]
    if any(d <= 0 for d in deltas):
        return None
    mean = Fraction(stamps[-1] - stamps[0], len(stamps) - 1)
    tolerance = max(Fraction(1), mean / 100)     # one tick of rounding, or 1%
    if all(abs(d - mean) <= tolerance for d in deltas):
        measured = 1 / (mean * time_base)
        if nominal and abs(measured - nominal) / nominal <= Fraction(5, 1000):
            return nominal, False, len(pts), None
        return snap_rate(measured), False, len(pts), None
    # Variable rate: output at the dominant rate (the one most frames use), so the bulk of the
    # video keeps its motion cadence; the fps filter duplicates or drops frames elsewhere.
    median = sorted(deltas)[len(deltas) // 2]
    band = max(Fraction(1), median / 100)
    near = [d for d in deltas if abs(d - median) <= band]
    dominant = 1 / (Fraction(sum(near), len(near)) * time_base)
    if nominal and abs(dominant - nominal) / nominal <= Fraction(5, 1000):
        fps = nominal
    else:
        fps = snap_rate(dominant)
    span = (stamps[-1] - stamps[0]) * time_base + 1 / fps
    return fps, True, round(span * fps), span


def parse_packet_csv(text: str) -> list[int | None]:
    """ffprobe '-show_entries packet=pts,dts -of csv=p=0' output -> pts (dts when pts is missing)."""
    out: list[int | None] = []
    for line in text.splitlines():
        fields = line.split(",")
        if not line.strip():
            continue
        value = None
        for f in fields[:2]:
            try:
                value = int(f)
                break
            except ValueError:
                continue
        out.append(value)
    return out


def _int(value: object) -> int | None:
    try:
        return int(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None


def _float(value: object) -> float | None:
    try:
        f = float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None
    return f if f == f and abs(f) != float("inf") else None


def _bit_depth(stream: dict) -> int:
    bits = _int(stream.get("bits_per_raw_sample"))
    if bits and 1 <= bits <= 16:
        return bits
    m = re.search(r"p(\d{2})(le|be)?$", str(stream.get("pix_fmt", "")))
    return int(m.group(1)) if m else 8


def _language(stream: dict) -> str:
    tags = stream.get("tags") or {}
    return str(tags.get("language", "")) if isinstance(tags, dict) else ""


def pick_video_stream(data: dict) -> dict:
    video = next((s for s in data.get("streams") or []
                  if s.get("codec_type") == "video"
                  and not (s.get("disposition") or {}).get("attached_pic")), None)
    if video is None or _int(video.get("index")) is None:
        raise ProbeError("No video stream found.")
    return video


def parse_probe(data: dict, path: str, packets: list[int | None] | None = None) -> VideoInfo:
    """Build VideoInfo from ffprobe JSON. With the video packets' timestamps, frame rate and
    frame count are measured; without them they come from the container header."""
    streams = data.get("streams") or []
    fmt = data.get("format") or {}
    video = pick_video_stream(data)

    width, height = _int(video.get("width")), _int(video.get("height"))
    if not width or not height or not (0 < width <= MAX_DIMENSION and 0 < height <= MAX_DIMENSION):
        raise ProbeError(f"Unusable video size {video.get('width')}x{video.get('height')}.")

    r_rate = parse_fraction(video.get("r_frame_rate"))
    fps, vfr = choose_frame_rate(r_rate, parse_fraction(video.get("avg_frame_rate")))
    if fps is None:
        raise ProbeError("Could not read the frame rate.")

    duration = _float(video.get("duration")) or _float(fmt.get("duration"))
    time_base = parse_fraction(video.get("time_base"))
    timing = analyze_packets(packets, time_base, r_rate) if packets and time_base else None
    exact = False
    if timing is not None:
        fps, vfr, count, span = timing
        exact = not vfr
        if span is not None:
            duration = float(span)
    elif packets:
        count, exact = len(packets), not vfr
    elif not vfr and _int(video.get("nb_frames")):
        count = _int(video.get("nb_frames"))
    elif duration:
        count = round(duration * fps)
    else:
        count = None

    video_start = _float(video.get("start_time")) or 0.0
    file_start = _float(fmt.get("start_time"))
    if file_start is None:
        starts = [_float(s.get("start_time")) for s in streams]
        file_start = min((s for s in starts if s is not None), default=video_start)
    start_offset = max(0.0, video_start - file_start)

    matrix = _MATRIX.get(str(video.get("color_space", "")))
    if matrix is None:
        matrix = "bt709" if (width >= 1280 or height >= 720) else "bt601"
    color_range = "full" if video.get("color_range") == "pc" else "limited"

    audio = tuple(
        AudioStream(int(s["index"]), str(s.get("codec_name", "unknown")),
                    _int(s.get("channels")) or 2, _language(s))
        for s in streams if s.get("codec_type") == "audio" and _int(s.get("index")) is not None)
    subtitles = tuple(
        SubtitleStream(int(s["index"]), str(s.get("codec_name", "unknown")), _language(s))
        for s in streams if s.get("codec_type") == "subtitle" and _int(s.get("index")) is not None)
    attachments = sum(1 for s in streams if s.get("codec_type") == "attachment")

    return VideoInfo(
        path=path,
        stream_index=int(video["index"]),
        codec=str(video.get("codec_name", "unknown")),
        width=width, height=height,
        pix_fmt=str(video.get("pix_fmt", "unknown")),
        bit_depth=_bit_depth(video),
        fps=fps, vfr=vfr,
        frame_count=count, frame_count_exact=exact,
        duration=duration,
        start_offset=start_offset,
        color_matrix=matrix, color_range=color_range,
        interlaced=str(video.get("field_order", "")) in ("tt", "bb", "tb", "bt"),
        audio=audio, subtitles=subtitles, attachments=attachments,
    )


def _run(args: list[str], procs: ProcessSet | None) -> str:
    if procs is not None:
        proc = procs.popen(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    else:
        proc = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=NO_WINDOW)
    try:
        out, err = proc.communicate()
    finally:
        if procs is not None:
            procs.release(proc)
    if proc.returncode != 0:
        msg = err.decode("utf-8", "replace").strip() or f"exit code {proc.returncode}"
        raise ProbeError(f"ffprobe failed: {msg}")
    return out.decode("utf-8", "replace")


def run_ffprobe(args: list[str], procs: ProcessSet | None = None) -> dict:
    try:
        data = json.loads(_run(args, procs))
    except json.JSONDecodeError as e:
        raise ProbeError(f"ffprobe returned invalid JSON: {e}") from e
    if not isinstance(data, dict):
        raise ProbeError("ffprobe returned unexpected output.")
    return data


def probe(path: str | Path, *, ffprobe: str = "ffprobe", count_frames: bool = False,
          procs: ProcessSet | None = None) -> VideoInfo:
    """Read stream info. count_frames reads every video packet timestamp (demuxes the whole
    file) to get the exact frame count and detect variable frame rate."""
    data = run_ffprobe([ffprobe, "-v", "error", "-show_streams", "-show_format", "-of", "json", str(path)], procs)
    packets = None
    if count_frames:
        index = pick_video_stream(data)["index"]
        packets = parse_packet_csv(_run([ffprobe, "-v", "error", "-select_streams", str(index),
                                         "-show_entries", "packet=pts,dts", "-of", "csv=p=0", str(path)], procs))
        if not packets:
            raise ProbeError("The video stream has no packets.")
    return parse_probe(data, str(path), packets)


def count_video_frames(path: str | Path, *, ffprobe: str = "ffprobe", procs: ProcessSet | None = None) -> int:
    args = [ffprobe, "-v", "error", "-select_streams", "v:0", "-count_packets",
            "-show_entries", "stream=nb_read_packets", "-of", "json", str(path)]
    streams = run_ffprobe(args, procs).get("streams") or []
    count = _int(streams[0].get("nb_read_packets")) if streams else None
    if count is None:
        raise ProbeError(f"Could not count frames in {path}.")
    return count
