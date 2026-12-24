"""Updates an unpacked FPVI release from its public page, only when the player asks.

control.py ask: look up the latest release; download it, check it and leave it in build/update/new.
update.py apply PID: started by that question on its own. Stops the pilot and the service, puts the new
files in place, keeps the old ones in build/update/old, and starts the service again. Whatever fails,
the files that were there come back.

Only packages carry launcher/release.json, the list of their files. Without it (a checkout) nothing is
ever installed. Settings are in build/, which no package has; profiles and .ini files that the player
has changed stay as they are.
"""
import hashlib
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tarfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path, PurePosixPath

sys.dont_write_bytecode = True
from version import VERSION  # noqa: E402

IS_WIN = os.name == "nt"
ROOT = Path(__file__).resolve().parent.parent
REPO = "d1ll3x3/FPVI"
LATEST = f"https://api.github.com/repos/{REPO}/releases/latest"
LIST = "launcher/release.json"
PLATFORMS = ("linux-x64", "windows-x64", "universal-x64")
MAX_INFO, MAX_PACKAGE, MAX_UNPACKED, MAX_FILES = 1 << 20, 200 << 20, 600 << 20, 5000
DOWNLOAD_TIME = 240  # s; the bridge gives up at 300
NUMBER = re.compile(r"v?(\d{1,4})\.(\d{1,4})\.(\d{1,4})")
SHA = re.compile(r"[0-9a-f]{64}")


class Failed(Exception):
    """Its text is a code for the page."""


def number(text):
    m = NUMBER.fullmatch(text) if isinstance(text, str) else None
    return tuple(map(int, m.groups())) if m else None


def sha_of(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for part in iter(lambda: f.read(1 << 20), b""):
            h.update(part)
    return h.hexdigest()


# --- The package that is installed and the new one --------------------------------------------------

def safe_name(name):
    """A plain relative path with nothing special for either system."""
    if not isinstance(name, str) or not name or len(name) > 300 or not name.isprintable() or set(name) & set('\\:*?"<>|'):
        return False
    parts = name.split("/")
    return all(p and p not in (".", "..") and p == p.rstrip(". ") for p in parts) and parts[0] not in ("build", ".git")


def read_list(root):
    """{"version", "platform", "files": {name: sha256}} of a package, or None."""
    try:
        data = json.loads((root / LIST).read_text(encoding="utf-8"))
        files = data["files"]
        good = (number(data["version"]) and data["platform"] in PLATFORMS and 0 < len(files) <= MAX_FILES and
                all(safe_name(n) and isinstance(s, str) and SHA.fullmatch(s) for n, s in files.items()))
        return data if good else None
    except (OSError, ValueError, KeyError, TypeError, AttributeError, RecursionError):
        return None


def installed(root=None):
    root = root or ROOT
    return None if (root / ".git").exists() else read_list(root)


# --- Network ----------------------------------------------------------------------------------------

def allowed(url):
    u = urllib.parse.urlsplit(url)
    host = u.hostname or ""
    return u.scheme == "https" and (host in ("api.github.com", "github.com") or host.endswith(".githubusercontent.com"))


class _Redirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not allowed(newurl):
            raise Failed("damaged")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def open_url(url):
    if not allowed(url):
        raise Failed("damaged")
    req = urllib.request.Request(url, headers={"User-Agent": "FPVI-update", "Accept": "application/vnd.github+json, */*"})
    return urllib.request.build_opener(_Redirects).open(req, timeout=15)


def latest():
    """{"version", "assets": {name: (url, size, sha256)}} of the newest release."""
    try:
        with open_url(LATEST) as r:
            raw = r.read(MAX_INFO + 1)
    except urllib.error.HTTPError as e:
        raise Failed("limit" if e.code in (403, 429) else "offline") from None
    except OSError:
        raise Failed("offline") from None
    try:
        data = json.loads(raw)
        if len(raw) > MAX_INFO or not number(data["tag_name"]):
            raise ValueError
        assets = {}
        for a in data["assets"]:
            kind, _, digest = (a.get("digest") or "").partition(":")
            if kind == "sha256" and SHA.fullmatch(digest):
                assets[a["name"]] = (a["browser_download_url"], int(a["size"]), digest)
        return {"version": ".".join(map(str, number(data["tag_name"]))), "assets": assets}
    except (ValueError, KeyError, TypeError, AttributeError, RecursionError):
        raise Failed("offline") from None


def package_for(release, platform):
    end = ".tar.gz" if platform == "linux-x64" else ".zip"
    return release["assets"].get(f"FPVI-v{release['version']}-{platform}{end}")


def download(asset, to):
    url, size, digest = asset
    if not 0 < size <= MAX_PACKAGE:
        raise Failed("damaged")
    limit, got, h = time.monotonic() + DOWNLOAD_TIME, 0, hashlib.sha256()
    try:
        with open_url(url) as r, open(to, "wb") as f:
            while part := r.read(1 << 18):
                got += len(part)
                if got > size:
                    raise Failed("damaged")
                if time.monotonic() > limit:
                    raise Failed("offline")
                h.update(part)
                f.write(part)
    except urllib.error.URLError:
        raise Failed("offline") from None
    if got != size or h.hexdigest() != digest:
        raise Failed("damaged")


# --- Unpacking --------------------------------------------------------------------------------------

def unpack(archive, to):
    """Regular files only, without the folder that holds them all."""
    total, seen = 0, set()

    def put(name, size, source, mode):
        nonlocal total
        inner = "/".join(PurePosixPath(name).parts[1:])
        total += size
        if not safe_name(inner) or inner.lower() in seen or total > MAX_UNPACKED or len(seen) >= MAX_FILES:
            raise Failed("damaged")
        seen.add(inner.lower())
        path = to / inner
        path.parent.mkdir(parents=True, exist_ok=True)
        with open(path, "xb") as f:
            shutil.copyfileobj(source, f)
        if path.stat().st_size != size:
            raise Failed("damaged")
        path.chmod(0o755 if mode & 0o100 else 0o644)

    try:
        if archive.name.endswith(".zip"):
            with zipfile.ZipFile(archive) as z:
                for i in z.infolist():
                    if not i.is_dir():
                        with z.open(i) as src:
                            put(i.filename, i.file_size, src, i.external_attr >> 16)
        else:
            with tarfile.open(archive, "r:gz") as t:
                for m in t:
                    if m.isdir():
                        continue
                    if not m.isreg():
                        raise Failed("damaged")
                    put(m.name, m.size, t.extractfile(m), m.mode)
    except (tarfile.TarError, zipfile.BadZipFile, EOFError, FileExistsError, NotImplementedError, RuntimeError):
        raise Failed("damaged") from None


def check(new, version, platform):
    """The unpacked package is the one announced, whole and with nothing else in it."""
    data = read_list(new)
    if not data or data["version"] != version or data["platform"] != platform:
        raise Failed("damaged")
    found = {p.relative_to(new).as_posix() for p in new.rglob("*") if p.is_file()}
    if found != set(data["files"]) | {LIST} or any(sha_of(new / n) != s for n, s in data["files"].items()):
        raise Failed("damaged")
    return data


# --- Putting it in place ----------------------------------------------------------------------------

def players_own(name):
    return name.endswith(".ini") or name.startswith("profiles/")


def plan(root, old, new):
    """[(name, "put" or "drop")] and the files of the player that stay."""
    steps, kept = [], []
    for name, sha in sorted(new["files"].items()):
        path = root / name
        now = sha_of(path) if path.is_file() else None
        if now == sha:
            continue
        if now and players_own(name) and now != old["files"].get(name):
            kept.append(name)
            continue
        steps.append((name, "put"))
    for name, sha in sorted(old["files"].items()):
        path = root / name
        if name not in new["files"] and path.is_file() and sha_of(path) == sha:
            steps.append((name, "drop"))
    steps.append((LIST, "put"))  # last: it says which version this is
    return steps, kept


def _plain(root, name):
    """No link on the way: a file is only ever changed inside the package's own folder."""
    path = root
    for part in name.split("/"):
        path = path / part
        if path.is_symlink():
            raise Failed("failed")
    return path


def _move(source, to, tries=20):
    to.parent.mkdir(parents=True, exist_ok=True)
    for left in range(tries, -1, -1):
        try:
            return os.replace(source, to)
        except PermissionError:  # Windows: something still has it open
            if not left:
                raise
            time.sleep(0.25)


def apply(root, new_dir, old_dir):
    """Every file or none. Files move aside, they are never written over: a program in use keeps its own."""
    old, new = installed(root), read_list(new_dir)
    if not old or not new:
        raise Failed("failed")
    steps, kept = plan(root, old, new)
    for name, _ in steps:
        _plain(root, name)
    done = []
    try:
        for name, what in steps:
            path = root / name
            if path.exists():
                _move(path, old_dir / name)
                done.append((name, "moved"))
            if what == "put":
                _move(new_dir / name, path)
                done.append((name, "new"))
    except BaseException:
        for name, what in reversed(done):
            if what == "new":
                _move(root / name, new_dir / name)
            else:
                _move(old_dir / name, root / name)
        raise
    return new["version"], kept


# --- The question of the page -----------------------------------------------------------------------

def work():
    return ROOT / "build/update"


def _result(value=None):
    path = work() / "result.json"
    if value is not None:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(value), encoding="utf-8")
        os.replace(tmp, path)
        return value
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except (OSError, ValueError):
        return None


def _clear(path):
    if path.is_dir() and not path.is_symlink():
        shutil.rmtree(path)


def start_helper(bridge):
    """In its own session: the service that started us is about to stop."""
    options = {"creationflags": subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP} if IS_WIN else {"start_new_session": True}
    with open(work() / "update.log", "ab") as log:
        subprocess.Popen([sys.executable, "-B", str(ROOT / "launcher/update.py"), "apply", str(bridge)],
                         cwd=ROOT, stdin=subprocess.DEVNULL, stdout=log, stderr=log, **options)


def ask(install, game_open):
    """What the page wants to know, or the start of an update to the version it was shown."""
    mine = installed()
    answer = {"version": mine["version"] if mine else VERSION, "can": bool(mine)}
    if install == "result":
        return {**answer, "last": _result()}
    try:
        release = latest()
        newer = number(release["version"]) > number(answer["version"])
        asset = package_for(release, mine["platform"]) if mine else None
        answer |= {"latest": release["version"], "newer": newer, "size": asset[1] if asset else 0}
        if install is None:
            return answer
        if not mine or not newer or not asset or install != release["version"]:
            return {**answer, "error": "changed"}
        if game_open():
            return {**answer, "error": "game_open"}
        new = work() / "new"
        _clear(new)
        new.mkdir(parents=True)
        archive = work() / asset[0].rsplit("/", 1)[-1]
        try:
            download(asset, archive)
            unpack(archive, new)
            check(new, release["version"], mine["platform"])
        except BaseException:
            _clear(new)
            raise
        finally:
            archive.unlink(missing_ok=True)
        _result({"state": "working", "to": release["version"]})
        start_helper(os.getppid())
        return {**answer, "started": True}
    except Failed as e:
        return {**answer, "error": str(e)}
    except OSError as e:
        print(f"update: {e}", file=sys.stderr)
        return {**answer, "error": "failed"}


# --- The helper -------------------------------------------------------------------------------------

def bridge_program(root=None):
    return (root or ROOT) / ("bridge/build-win/fpvi_bridge.exe" if IS_WIN else "bridge/build/fpvi_bridge")


def is_our_bridge(pid):
    if IS_WIN:
        out = subprocess.run(["tasklist", "/FI", f"PID eq {pid}", "/FO", "CSV", "/NH"], capture_output=True, text=True,
                             errors="replace", creationflags=subprocess.CREATE_NO_WINDOW).stdout
        return '"fpvi_bridge.exe"' in out.lower()
    try:
        return Path(os.readlink(f"/proc/{pid}/exe")) == bridge_program().resolve()
    except OSError:
        return False


def stop_bridge(pid):
    if not is_our_bridge(pid):
        raise Failed("failed")
    os.kill(pid, signal.SIGTERM)
    limit = time.monotonic() + 8
    while is_our_bridge(pid):
        if time.monotonic() > limit:
            raise Failed("failed")
        time.sleep(0.05)


def start_bridge():
    options = {"creationflags": subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP} if IS_WIN else {"start_new_session": True}
    with open(ROOT / "build/hangar-service.log", "ab") as log:
        subprocess.Popen([str(bridge_program())], cwd=ROOT, stdin=subprocess.DEVNULL, stdout=log, stderr=log, **options)


def helper(pid):
    import control  # before anything moves: the modules in use are the old ones
    time.sleep(0.7)  # the page gets its answer first
    result, stopped, lock = {"state": "failed"}, False, None
    try:
        lock = control._acquire_lock()  # no launch copies these files meanwhile
        if control.juego_abierto():
            raise Failed("game_open")
        control.detener()
        stop_bridge(pid)
        stopped = True
        old = work() / "old"
        _clear(old)
        version, kept = apply(ROOT, work() / "new", old)
        result = {"state": "done", "version": version, "kept": kept}
        _clear(work() / "new")
    except Failed as e:
        result = {"state": "failed", "error": str(e)}
    except Exception as e:  # noqa: BLE001 - the service has to come back whatever happened
        print(f"update: {type(e).__name__}: {e}", file=sys.stderr)
        result = {"state": "failed", "error": "failed"}
    finally:
        control._release_lock(lock)
        _result(result)
        if stopped:
            start_bridge()


if __name__ == "__main__":
    if len(sys.argv) != 3 or sys.argv[1] != "apply" or not sys.argv[2].isdigit() or not installed():
        sys.exit(2)
    helper(int(sys.argv[2]))
