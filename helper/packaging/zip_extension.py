"""Zips just the extension: manifest, scripts, icons and the read-me."""
import sys
import zipfile
from pathlib import Path


def main(project: str, out: str) -> None:
    root, target = Path(project), Path(out)
    target.parent.mkdir(parents=True, exist_ok=True)
    files = [root / "manifest.json", root / "README.md", *sorted((root / "src").iterdir()), *sorted((root / "icons").iterdir())]
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as z:
        for f in files:
            z.write(f, f.relative_to(root))  # no top folder: "Extract All" already makes one
    print(f"{target.name}: {len(files)} files")


if __name__ == "__main__":
    main(*sys.argv[1:])
