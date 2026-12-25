"""Uses the packaged app exactly like a browser does: python packaging/smoke.py <app folder> [--small]

--small takes a tiny clip, for computers with very slow graphics.
"""
import json
import os
import struct
import subprocess
import sys
import tempfile
import time
from pathlib import Path


def main(folder: str, small: bool) -> int:
    width, height, length = (320, 180, 0.5) if small else (854, 480, 2)
    app = Path(folder).resolve()
    exe = ".exe" if sys.platform == "win32" else ""
    tools = app / "_internal" / "ffmpeg"
    work = Path(tempfile.mkdtemp(prefix="sakuga-smoke-"))
    clip = work / "clip (é) #1.mp4"
    subprocess.run([str(tools / f"ffmpeg{exe}"), "-v", "error", "-f", "lavfi", "-i", f"testsrc2=s={width}x{height}:r=24:d={length}", "-f", "lavfi", "-i", f"sine=d={length}",
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", str(clip)], check=True)
    home = work / "home"
    browser = subprocess.Popen([str(app / f"SakugaUpscaler{exe}"), "chrome-extension://smoke/"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                               env={**os.environ, "SAKUGA_UPSCALER_HOME": str(home)})
    ask = json.dumps({"type": "add", "id": "smoke", "path": str(clip), "scale": 2}).encode()
    browser.stdin.write(struct.pack("=I", len(ask)) + ask)
    browser.stdin.flush()
    started, last = time.monotonic(), {}
    while last.get("state") not in ("done", "failed") and time.monotonic() - started < 300:
        head = browser.stdout.read(4)
        if len(head) < 4:
            break
        message = json.loads(browser.stdout.read(struct.unpack("=I", head)[0]))
        last = message if message["type"] == "job" else last
    seconds = time.monotonic() - started
    browser.stdin.close()
    browser.wait(20)
    log = (home / "log.txt").read_text(encoding="utf-8") if (home / "log.txt").exists() else "(no log)"
    size = ""
    if last.get("state") == "done":
        size = subprocess.run([str(tools / f"ffprobe{exe}"), "-v", "error", "-show_entries", "stream=codec_name,width,height", "-of", "csv=p=0",
                               str(work / last["file"])], capture_output=True, text=True).stdout.split()
    good = size == [f"h264,{width * 2},{height * 2}", "aac"]
    fast = "reused:" in log
    print(f"{'ok ' if good and fast else 'BAD'} {last.get('state')} at {last.get('pct', 0)}% in {seconds:.1f}s, {size}, {'fast engine' if fast else 'SLOW ENGINE'}")
    if not (good and fast):
        print(log)
    return 0 if good and fast else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1], "--small" in sys.argv))
