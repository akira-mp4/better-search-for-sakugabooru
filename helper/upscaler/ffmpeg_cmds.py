"""Builders for every ffmpeg command line the pipeline runs. Pure functions."""
from __future__ import annotations

import os
from fractions import Fraction
from pathlib import Path

from .config import CODECS, Settings
from .probe import VideoInfo

SWS_FLAGS = "spline+accurate_rnd+full_chroma_int"
FRAME_PATTERN = "%08d.png"
# Upscaled output is HD or larger, so it is always written and tagged as BT.709 limited range.
OUTPUT_COLOR_TAGS = ["-colorspace", "bt709", "-color_primaries", "bt709",
                     "-color_trc", "bt709", "-color_range", "tv"]
# Audio codecs the MP4 muxer takes as-is. Anything else is re-encoded to AAC.
MP4_COPY_AUDIO = frozenset({"aac", "mp3", "ac3", "eac3", "opus", "flac", "alac"})
_BASE = ["-hide_banner", "-loglevel", "error", "-nostdin"]


def fps_arg(fps: Fraction) -> str:
    return f"{fps.numerator}/{fps.denominator}"


def frame_name(index: int) -> str:
    return f"{index:08d}.png"


def image_pattern(directory: Path) -> str:
    # '%' in the folder path would be read as a pattern by the image2 demuxer.
    return os.path.join(str(directory).replace("%", "%%"), FRAME_PATTERN)


def encoded_size(width: int, height: int) -> tuple[int, int]:
    """4:2:0 video needs even dimensions; an odd upscaled edge loses its last pixel row/column."""
    return width - width % 2, height - height % 2


def aac_bitrate_k(channels: int) -> int:
    return min(64 * max(channels, 1), 512)


def decode_cmd(ffmpeg: str, info: VideoInfo, start_frame: int) -> list[str]:
    """Decode the video stream to a PNG stream on stdout, starting at output frame start_frame."""
    filters = []
    if info.vfr:
        filters.append(f"fps={fps_arg(info.fps)}")
    if start_frame > 0:
        filters.append(f"trim=start_frame={start_frame}")
    filters.append(f"scale=in_color_matrix={info.color_matrix}:in_range={info.color_range}:flags={SWS_FLAGS}")
    filters.append("format=rgb24")
    return [ffmpeg, *_BASE, "-i", info.path,
            "-map", f"0:{info.stream_index}",
            "-vf", ",".join(filters),
            "-fps_mode", "passthrough",
            "-c:v", "png", "-compression_level", "1",
            "-f", "image2pipe", "pipe:1"]


def encode_cmd(ffmpeg: str, frames_dir: Path, frame_count: int, fps: Fraction,
               settings: Settings, out_path: Path) -> list[str]:
    """Encode one chunk of upscaled PNG frames to a video-only file."""
    codec = CODECS[settings.codec]
    args = [ffmpeg, *_BASE, "-y",
            "-framerate", fps_arg(fps), "-start_number", "0", "-i", image_pattern(frames_dir),
            "-frames:v", str(frame_count),
            "-vf", ("crop=trunc(iw/2)*2:trunc(ih/2)*2:0:0,"
                    f"scale=out_color_matrix=bt709:out_range=tv:flags={SWS_FLAGS},format=yuv420p"),
            "-c:v", codec.id, "-preset", settings.preset]
    if codec.quality_flag == "crf":
        args += ["-crf", str(settings.quality)]
    else:
        args += ["-rc", "vbr", "-cq", str(settings.quality), "-b:v", "0"]
    if settings.tune_animation and codec.tune_animation:
        args += ["-tune", "animation"]
    if codec.id == "libx265":
        args += ["-x265-params", "log-level=error"]
    args += OUTPUT_COLOR_TAGS
    args += ["-an", "-sn", "-dn", str(out_path)]
    return args


def concat_list(chunk_names: list[str]) -> str:
    """ffconcat list; names are plain file names next to the list file."""
    lines = ["ffconcat version 1.0"]
    for name in chunk_names:
        lines.append("file '" + name.replace("'", "'\\''") + "'")
    return "\n".join(lines) + "\n"


def mux_cmd(ffmpeg: str, concat_path: Path, info: VideoInfo, settings: Settings, out_path: Path) -> list[str]:
    """Join the chunks and copy audio (plus subtitles and fonts for MKV) from the source."""
    args = [ffmpeg, *_BASE, "-y"]
    if info.start_offset > 0.0005:
        args += ["-itsoffset", f"{info.start_offset:.6f}"]
    args += ["-f", "concat", "-safe", "0", "-i", str(concat_path),
             "-i", info.path,
             "-map", "0:v:0"]
    for a in info.audio:
        args += ["-map", f"1:{a.index}"]
    mp4 = settings.container == "mp4"
    if not mp4:
        for s in info.subtitles:
            args += ["-map", f"1:{s.index}"]
        args += ["-map", "1:t?"]
    args += ["-map_metadata", "1", "-map_chapters", "1", "-c", "copy"]
    if mp4:
        for j, a in enumerate(info.audio):
            if a.codec not in MP4_COPY_AUDIO:
                args += [f"-c:a:{j}", "aac", f"-b:a:{j}", f"{aac_bitrate_k(a.channels)}k"]
        if CODECS[settings.codec].hevc:
            args += ["-tag:v", "hvc1"]
        args += ["-movflags", "+faststart"]
    else:
        for j, s in enumerate(info.subtitles):
            if s.codec == "mov_text":       # MP4-only text format; Matroska takes SRT
                args += [f"-c:s:{j}", "srt"]
    args.append(str(out_path))
    return args
