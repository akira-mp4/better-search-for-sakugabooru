"""Mac only: tells the browsers on this Mac where the app is. On Windows the installer does this in the registry."""
from __future__ import annotations

import json
from pathlib import Path

NAME = "com.bettersearch.upscaler"
# Where each browser keeps its things, inside the user's Library/Application Support.
BROWSERS = ("Google/Chrome", "Microsoft Edge", "BraveSoftware/Brave-Browser", "Chromium", "Vivaldi")


def _files(support: Path) -> list[Path]:
    # Chrome always gets one, so it works when Chrome is installed later. The others only if they are here.
    return [support / b / "NativeMessagingHosts" / f"{NAME}.json" for b in BROWSERS if b == BROWSERS[0] or (support / b).is_dir()]


def register(manifest: Path, app: Path, support: Path) -> list[Path]:
    data = json.loads(manifest.read_text(encoding="utf-8"))
    data["path"] = str(app)     # browsers on a Mac only take a full path
    files = _files(support)
    for file in files:
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(json.dumps(data, indent=2), encoding="utf-8")
    return files


def unregister(support: Path) -> None:
    for file in _files(support):
        file.unlink(missing_ok=True)
