"""Checks that the engine draws the right picture: the same one the Windows engine drew when the answers were saved.

python engine/check.py           compares (exit code 1 when something is off)
python engine/check.py --save    saves new answers
"""
import subprocess
import sys
import zlib
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from sakuga_helper import system  # noqa: E402
from sakuga_helper.fast import ENGINE, MODELS  # noqa: E402

ANSWERS = Path(__file__).resolve().parent / "answers"
WIDTH, HEIGHT = 96, 64
MOST, AVERAGE = 10, 0.6     # cards round differently


def frame(shift: int) -> bytes:
    """Flat colours, hard lines, a soft gradient and fine detail."""
    out = bytearray()
    for y in range(HEIGHT):
        for x in range(WIDTH):
            u = x + shift
            if (u - 30) ** 2 + (y - 32) ** 2 < 300:
                c = (230, 60, 80) if (u - 30) ** 2 + (y - 32) ** 2 < 240 else (10, 10, 20)
            elif u > 60:
                c = (u * 2 % 256, y * 3, 200) if y < 32 else ((255, 255, 255) if (u // 2 + y // 3) % 2 else (40, 90, 60))
            else:
                c = (90, 160, 235) if (u + 2 * y) % 37 > 1 else (15, 20, 30)
            out += bytes(c)
    return bytes(out)


def main() -> int:
    save = "--save" in sys.argv
    frames = [frame(0), frame(0), frame(5)]
    bad = 0
    for scale in (2, 3, 4):
        model = MODELS / f"realesr-animevideov3-x{scale}.{'weights' if system.MAC else 'onnx'}"
        done = subprocess.run([str(ENGINE), str(model), str(WIDTH), str(HEIGHT), str(scale)], input=b"".join(frames), capture_output=True)
        size = WIDTH * HEIGHT * 3 * scale * scale
        notes = [n for n in done.stderr.decode("utf-8", "replace").splitlines() if n.startswith(("card", "reused", "error"))]
        if done.returncode != 0 or len(done.stdout) != size * 3:
            print(f"BAD {scale}x: exit code {done.returncode}, {len(done.stdout)} of {size * 3} bytes. {'; '.join(notes)}")
            bad += 1
            continue
        got = done.stdout[:size] + done.stdout[2 * size:]
        file = ANSWERS / f"x{scale}.z"
        if save:
            ANSWERS.mkdir(exist_ok=True)
            file.write_bytes(zlib.compress(got, 9))
        want = zlib.decompress(file.read_bytes())
        apart = [abs(a - b) for a, b in zip(got, want)]
        most, average = max(apart), sum(apart) / len(apart)
        held = done.stdout[:size] == done.stdout[size:2 * size]
        good = most <= MOST and average <= AVERAGE and held
        bad += not good
        print(f"{'ok ' if good else 'BAD'} {scale}x: biggest difference {most} of 255, average {average:.3f}, repeated frame {'the same' if held else 'DIFFERENT'}. {'; '.join(notes)}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
