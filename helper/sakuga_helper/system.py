"""The few things Windows and Mac do differently."""
from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

MAC = sys.platform == "darwin"
WINDOWS = sys.platform == "win32"
EXE = ".exe" if WINDOWS else ""


def data_folder() -> Path:
    """Where the job list and the log live."""
    if WINDOWS:
        return Path(os.environ.get("LOCALAPPDATA") or Path.home()) / "SakugaUpscaler"
    return Path.home() / "Library" / "Application Support" / "SakugaUpscaler"


if WINDOWS:
    import ctypes
    import msvcrt

    def lock_file(f) -> None:
        """Raises OSError when someone else has it. The system frees it if they die."""
        f.seek(0)
        msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)

    def unlock_file(f) -> None:
        f.seek(0)
        msvcrt.locking(f.fileno(), msvcrt.LK_UNLCK, 1)

    def stay_out_of_the_way() -> None:
        """Lets everything else on the PC go first. Programs started from here inherit it."""
        below_normal = 0x4000
        kernel32 = ctypes.windll.kernel32
        kernel32.GetCurrentProcess.restype = ctypes.c_void_p
        kernel32.SetPriorityClass(ctypes.c_void_p(kernel32.GetCurrentProcess()), below_normal)
else:
    import fcntl

    def lock_file(f) -> None:
        """Raises OSError when someone else has it. The system frees it if they die."""
        fcntl.flock(f.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)

    def unlock_file(f) -> None:
        fcntl.flock(f.fileno(), fcntl.LOCK_UN)

    def stay_out_of_the_way() -> None:
        """Lets everything else on the Mac go first. Programs started from here inherit it."""
        os.nice(5)


def start_detached(command: list[str], cwd: str | None) -> None:
    """Starts a program that outlives this one, and the browser."""
    options = dict(stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, close_fds=True, cwd=cwd)
    if not WINDOWS:
        subprocess.Popen(command, start_new_session=True, **options)
        return
    base = subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP
    try:
        subprocess.Popen(command, creationflags=base | subprocess.CREATE_BREAKAWAY_FROM_JOB, **options)
    except OSError:     # not allowed to leave the browser's process group; still works while it is open
        subprocess.Popen(command, creationflags=base, **options)


def show_in_folder(path: str) -> None:
    if WINDOWS:
        subprocess.Popen(f'explorer /select,"{path}"')
    else:
        subprocess.Popen(["open", "-R", path])
