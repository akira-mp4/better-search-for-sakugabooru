"""Writes the file that tells browsers where the app is and which extension may use it."""
import base64
import hashlib
import json
import sys
from pathlib import Path


def extension_id(key: str) -> str:
    digest = hashlib.sha256(base64.b64decode(key)).hexdigest()[:32]
    return "".join(chr(ord("a") + int(c, 16)) for c in digest)


def main(manifest: str, out: str) -> None:
    meta = json.loads(Path(manifest).read_text(encoding="utf-8"))
    ident = extension_id(meta["key"])
    origins = [
        f"chrome-extension://{ident}/",
        "chrome-extension://ekdclppihlmnokdaagagpianpialbllk/",  # Chrome Web Store
    ]
    target = Path(out)
    target.parent.mkdir(parents=True, exist_ok=True)
    base = {
        "name": target.stem,
        "description": "Upscales clips downloaded with Better Search for Sakugabooru",
        "path": "SakugaUpscaler.exe",
        "type": "stdio",
    }
    target.write_text(json.dumps({**base, "allowed_origins": origins}, indent=2), encoding="utf-8")
    gecko_id = meta.get("browser_specific_settings", {}).get("gecko", {}).get("id")
    if gecko_id:
        firefox_target = target.with_suffix(".firefox.json")
        firefox_target.write_text(json.dumps({**base, "allowed_extensions": [gecko_id]}, indent=2), encoding="utf-8")
    print(ident)


if __name__ == "__main__":
    main(*sys.argv[1:])
