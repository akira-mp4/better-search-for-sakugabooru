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
    ident = extension_id(json.loads(Path(manifest).read_text(encoding="utf-8"))["key"])
    # Add the Chrome Web Store's ID here too if the extension is ever published there.
    origins = [f"chrome-extension://{ident}/"]
    target = Path(out)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps({
        "name": target.stem, "description": "Upscales clips downloaded with Better Search for Sakugabooru",
        "path": "SakugaUpscaler.exe", "type": "stdio", "allowed_origins": origins,
    }, indent=2), encoding="utf-8")
    print(ident)


if __name__ == "__main__":
    main(*sys.argv[1:])
