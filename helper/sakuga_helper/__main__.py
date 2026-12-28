import sys
from pathlib import Path

from . import browsers, host, system, worker


def _from_browser(argv: list[str]) -> bool:
    return any(
        a.startswith("chrome-extension://")
        or (a.endswith(".json") and browsers.NAME in Path(a).name)
        for a in argv
    )


def main(argv: list[str]) -> int:
    if "--worker" in argv:
        return worker.main()
    if _from_browser(argv):
        return host.main()
    if system.MAC and ("--register" in argv or "--unregister" in argv):
        support = Path.home() / "Library" / "Application Support"
        if "--unregister" in argv:
            browsers.unregister(support)
        else:
            app = Path(sys.executable).resolve()
            for file in browsers.register(app.with_name(f"{browsers.NAME}.json"), app, support):
                print(file)
        return 0
    print("Sakuga Upscaler is installed. There is nothing to open here:")
    print("it starts by itself when you download a clip with the browser extension.")
    if sys.stdin and sys.stdin.isatty():
        input("Press Enter to close.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
