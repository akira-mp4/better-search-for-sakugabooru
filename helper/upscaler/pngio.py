"""Minimal PNG handling: split an ffmpeg image2pipe stream into files and read image sizes."""
from __future__ import annotations

from pathlib import Path
from typing import BinaryIO

PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
MAX_CHUNK_LENGTH = 0x7FFFFFFF          # PNG spec limit for one chunk
MAX_FRAME_BYTES = 1 << 30              # reject garbage streams instead of buffering forever


class PngStreamError(ValueError):
    pass


def _read_exact(stream: BinaryIO, n: int) -> bytes:
    data = stream.read(n)
    if len(data) == n:
        return data
    parts = [data]
    got = len(data)
    while got < n:
        more = stream.read(n - got)
        if not more:
            raise PngStreamError(f"stream ended inside a PNG frame ({got} of {n} bytes)")
        parts.append(more)
        got += len(more)
    return b"".join(parts)


def read_png_frame(stream: BinaryIO) -> bytes | None:
    """Read one whole PNG file from a concatenated PNG stream. Returns None at a clean end of stream."""
    first = stream.read(8)
    if not first:
        return None
    if len(first) < 8:
        first += _read_exact(stream, 8 - len(first))
    if first != PNG_SIGNATURE:
        raise PngStreamError("stream is not a PNG sequence")
    parts = [first]
    total = 8
    while True:
        header = _read_exact(stream, 8)
        length = int.from_bytes(header[:4], "big")
        if length > MAX_CHUNK_LENGTH:
            raise PngStreamError("invalid PNG chunk length")
        body = _read_exact(stream, length + 4)   # data + CRC
        total += 8 + len(body)
        if total > MAX_FRAME_BYTES:
            raise PngStreamError("PNG frame larger than 1 GiB")
        parts.append(header)
        parts.append(body)
        if header[4:8] == b"IEND":
            return b"".join(parts)


def png_size(header: bytes) -> tuple[int, int]:
    """Width and height from the first 24 bytes of a PNG file."""
    if len(header) < 24 or header[:8] != PNG_SIGNATURE or header[12:16] != b"IHDR":
        raise PngStreamError("not a PNG file")
    return int.from_bytes(header[16:20], "big"), int.from_bytes(header[20:24], "big")


def png_file_size(path: Path) -> tuple[int, int]:
    with open(path, "rb") as f:
        return png_size(f.read(24))
