"""Zips just the extension: manifest, scripts, icons and the read-me.

Pass --store to omit the "key" field from manifest.json for the Chrome Web Store.
"""
import json
import sys
import zipfile
from pathlib import Path


def main(project: str, out: str, *, store: bool = False) -> None:
    root, target = Path(project), Path(out)
    target.parent.mkdir(parents=True, exist_ok=True)
    files = [root / "manifest.json", root / "README.md", *sorted((root / "src").iterdir()), *sorted((root / "icons").iterdir())]
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as z:
        for f in files:
            rel = f.relative_to(root)  # no top folder: "Extract All" already makes one
            if store and f.name == "manifest.json":
                manifest = json.loads(f.read_text(encoding="utf-8"))
                manifest.pop("key", None)
                manifest.pop("browser_specific_settings", None)
                if isinstance(manifest.get("background"), dict):
                    manifest["background"].pop("scripts", None)
                z.writestr(str(rel), json.dumps(manifest, indent=2) + "\n")
            else:
                z.write(f, rel)
    print(f"{target.name}: {len(files)} files")


if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if a != "--store"]
    main(*args, store="--store" in sys.argv[1:])
