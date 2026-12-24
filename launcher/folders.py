"""Folder chooser for the Dashboard: the desktop's own dialog, and a list of folders for when there is none.

Read-only. Gives folder names, never files.
"""
import os
import shutil
import stat
import subprocess
import time
from pathlib import Path

import builds

MAX_PATH = 1024       # same limit as POST /launcher/paths
MAX_SHOWN = 400       # folders in one answer
MAX_READ = 20000      # entries looked at in one folder
MARK_TIME = 2.0       # s to look inside the folders for known programs
DIALOG_TIME = 280     # s; the bridge gives up at 300


def _folder(text):
    """Existing absolute folder with its links resolved, or None."""
    if not isinstance(text, str) or not text or len(text) > MAX_PATH or "\0" in text:
        return None
    try:
        p = Path(text)
        if not p.is_absolute():
            return None
        p = p.resolve(strict=True)
        return p if p.is_dir() else None
    except (OSError, RuntimeError, ValueError):
        return None


def places():
    """Where to start: home, its usual folders and the mounted disks."""
    out, seen = [], set()

    def add(kind, path, name=None):
        p = _folder(str(path))
        if p is not None and p not in seen:
            seen.add(p)
            out.append({"kind": kind, "name": name or p.name or str(p), "path": str(p)})

    home = Path.home()
    add("home", home)
    for name in ("Games", "Juegos", "Downloads", "Descargas"):
        add("folder", home / name)
    if builds.IS_WIN:
        for letter in "ABCDEFGHIJKLMNOPQRSTUVWXYZ":
            add("disk", f"{letter}:\\", f"{letter}:")
        return out
    user = os.environ.get("USER") or home.name
    for base in (Path("/mnt"), Path("/media") / user, Path("/run/media") / user):
        for p in builds._safe_iterdir(base):
            add("disk", p)
    add("disk", "/", "/")
    return out


def _hidden(entry):
    if entry.name.startswith((".", "$")):
        return True
    # A name that is not text could not be sent and come back the same.
    if not entry.name.isprintable():
        return True
    if not builds.IS_WIN:
        return False
    try:
        flags = entry.stat(follow_symlinks=False).st_file_attributes
    except OSError:
        return True
    return bool(flags & (stat.FILE_ATTRIBUTE_HIDDEN | stat.FILE_ATTRIBUTE_SYSTEM))


def listing(text=None):
    """Folders inside `text` (home when empty)."""
    here = _folder(text or str(Path.home()))
    if here is None:
        return {"error": "not_found", "places": places()}
    names, more = [], False
    try:
        with os.scandir(here) as entries:
            for n, e in enumerate(entries):
                if n >= MAX_READ:
                    more = True
                    break
                try:
                    if not _hidden(e) and e.is_dir():
                        names.append(e.name)
                except OSError:
                    continue
    except OSError as e:
        return {"error": "denied" if isinstance(e, PermissionError) else "unreadable",
                "path": str(here), "parent": _parent(here), "places": places()}
    names.sort(key=lambda s: (s.casefold(), s))
    # What matters is never cut: programs found first, then the rest up to the limit.
    end = time.monotonic() + MARK_TIME
    found = {}
    for name in names:
        if time.monotonic() > end:
            break
        families = builds.families_in(here / name)
        if families:
            found[name] = families
    if len(names) > MAX_SHOWN:
        more = True
        keep = set([n for n in names if n in found][:MAX_SHOWN])
        keep.update([n for n in names if n not in keep][:MAX_SHOWN - len(keep)])
        names = [n for n in names if n in keep]
    return {
        "path": str(here),
        "parent": _parent(here),
        "here": builds.families_in(here),
        "folders": [{"name": n, "path": str(here / n), "builds": found.get(n, [])}
                    for n in names],
        "more": more,
        "places": places(),
    }


def _parent(p):
    return str(p.parent) if p.parent != p else None


def dialog_command(start, title):
    """Command of the desktop's folder dialog, or None."""
    if builds.IS_WIN:
        shell = shutil.which("powershell.exe") or shutil.which("powershell")
        if not shell:
            return None
        # Texts go in the environment: nothing the page sends is ever part of the script.
        script = (
            "[Console]::OutputEncoding=[Text.Encoding]::UTF8;"
            "Add-Type -AssemblyName System.Windows.Forms;"
            "$o=New-Object System.Windows.Forms.Form -Property @{TopMost=$true;ShowInTaskbar=$false};"
            "$d=New-Object System.Windows.Forms.FolderBrowserDialog;"
            "$d.Description=$env:FPVI_TITLE;$d.SelectedPath=$env:FPVI_START;$d.ShowNewFolderButton=$false;"
            "if($d.ShowDialog($o) -eq 'OK'){[Console]::Write($d.SelectedPath)}else{exit 1}"
        )
        return [shell, "-NoProfile", "-STA", "-Command", script]
    if not (os.environ.get("WAYLAND_DISPLAY") or os.environ.get("DISPLAY")):
        return None
    zenity = shutil.which("zenity")
    kdialog = shutil.which("kdialog")
    if kdialog and (not zenity or "KDE" in os.environ.get("XDG_CURRENT_DESKTOP", "").upper()):
        return [kdialog, "--title", title, "--getexistingdirectory", start]
    if zenity:
        return [zenity, "--file-selection", "--directory", f"--title={title}",
                f"--filename={start.rstrip('/')}/"]
    return None


def choose(text=None, spanish=False):
    """Open the desktop's dialog and wait for it."""
    start = str(_folder(text) or Path.home())
    title = "Carpeta del juego" if spanish else "Game folder"
    command = dialog_command(start, title)
    if command is None:
        return {"error": "no_dialog"}
    try:
        done = subprocess.run(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL, timeout=DIALOG_TIME, check=False,
                              env={**os.environ, "FPVI_TITLE": title, "FPVI_START": start},
                              creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except subprocess.TimeoutExpired:
        return {"cancelled": True}
    except OSError:
        return {"error": "no_dialog"}
    raw = os.fsdecode(done.stdout) if not builds.IS_WIN else done.stdout.decode("utf-8", "replace")
    raw = raw.removesuffix("\n").removesuffix("\r")
    if done.returncode == 1 or (done.returncode == 0 and not raw):
        return {"cancelled": True}
    # Any other code: the dialog itself failed (no display, no portal).
    if done.returncode != 0:
        return {"error": "no_dialog"}
    picked = _folder(raw)
    return {"path": str(picked)} if picked else {"error": "not_found"}
