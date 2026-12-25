# -*- mode: python ; coding: utf-8 -*-
# Build with packaging\build.ps1 or packaging/build_mac.sh, which set the two folders below.
import os
import sys
from pathlib import Path

ROOT = Path(SPECPATH).parent
ENGINE = Path(os.environ["SAKUGA_ENGINE_DIR"])
FFMPEG = Path(os.environ["SAKUGA_FFMPEG_DIR"])
INTO = "engines/realesrgan-ncnn-vulkan"

WINDOWS = sys.platform == "win32"
EXE_END = ".exe" if WINDOWS else ""

datas = [(str(ENGINE / name), INTO) for name in (("realesrgan-ncnn-vulkan.exe", "vcomp140.dll") if WINDOWS else ("realesrgan-ncnn-vulkan",))]
datas += [(str(f), INTO + "/models") for f in (ENGINE / "models").glob("realesr-animevideov3-x*")]
datas += [(str(ROOT / "build" / "engine" / f"SakugaEngine{EXE_END}"), "fast")]
datas += [(str(f), "fast/models") for f in (ROOT / "engine" / "models").glob("*.onnx" if WINDOWS else "*.weights")]
datas += [(str(FFMPEG / name), "ffmpeg") for name in (f"ffmpeg{EXE_END}", f"ffprobe{EXE_END}")]

a = Analysis(
    [str(ROOT / "packaging" / "launch.py")],
    pathex=[str(ROOT)],
    datas=datas,
    excludes=["tkinter", "unittest", "pydoc", "PIL", "numpy", "cv2", "PySide6", "shiboken6", "ssl", "setuptools"],
)
pyz = PYZ(a.pure)
# A console program: that is what gives the browser a stdin and stdout to talk through. It is started hidden.
looks = dict(icon=str(ROOT / "packaging" / "icon.ico"), version=str(ROOT / "packaging" / "version_info.txt")) if WINDOWS else {}
exe = EXE(pyz, a.scripts, [], exclude_binaries=True, name="SakugaUpscaler", console=True, upx=False, **looks)
coll = COLLECT(exe, a.binaries, a.datas, name="SakugaUpscaler", upx=False)
