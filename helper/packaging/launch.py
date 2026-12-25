"""Entry point for the packaged app (PyInstaller)."""
import sys

from sakuga_helper.__main__ import main

sys.exit(main(sys.argv[1:]))
