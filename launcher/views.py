"""The two settings of the camera plugin that show the craft: `craft_in_view` and `outside_view`.

PengVIn keeps them in <mods>/.pengvin/config/fpvi-camera.toml. Vodka and LARP read fpvi_vodka.ini,
which is written again at each launch: what the user chose waits in build/launcher-views.json.
"""
import json
import os
import re
from pathlib import Path

try:
    import tomllib
except ImportError:  # Python 3.10: these settings are then only changed in flight
    tomllib = None

import builds

KEYS = ("craft_in_view", "outside_view")
MAX_FILE = 64 * 1024
MOD = "fpvi-camera"
# Defaults of the plugin itself, for a file that does not exist yet.
PENGVIN = {"craft_in_view": True, "outside_view": False}
FLIGHT_KEYS = {"PengVIn": {"craft_in_view": "F5", "outside_view": "F6"}}
INI = ("integrations/vodka/fpvi_vodka.ini", "plugins/vodka/fpvi_vodka.ini")


class Bad(Exception):
    """The file is not what it should be: it is left alone."""


def _read(path):
    """Text of a normal file of this user, None if there is none."""
    try:
        if not path.exists():
            return None
        st = path.stat()
        if not path.is_file() or st.st_size > MAX_FILE or (not builds.IS_WIN and st.st_uid != os.getuid()):
            raise Bad(path.name)
        with open(path, encoding="utf-8", newline="") as f:
            return f.read()
    except (OSError, UnicodeDecodeError) as e:
        raise Bad(path.name) from e


def _write(path, text):
    """Replace the file in one step, keeping its permissions. A link keeps pointing at it."""
    path = path.resolve()
    tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        mode = path.stat().st_mode & 0o777 if path.exists() else 0o644
        with open(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode), "w",
                  encoding="utf-8", newline="") as f:
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
        if not builds.IS_WIN:
            os.chmod(tmp, mode)
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


# --- PengVIn ----------------------------------------------------------------

def pengvin_file(build):
    """Settings file of the camera plugin, found the way open-pengvin.sh finds the mods folder."""
    home = build.get("home") or os.environ.get("PENGVIN_HOME")
    if home:
        config, data = Path(home) / "config", Path(home) / "data"
    else:
        config = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")
        data = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share")
    title = _toml(_read(config / "PengVIn/config.toml") or "", "config.toml").get("title")
    mods = title.get("mods") if isinstance(title, dict) else None
    if isinstance(mods, str) and mods.strip():
        mods = Path(os.path.expandvars(os.path.expanduser(mods.strip())))
    else:
        mods = data / "PengVIn/mods"
    if not mods.is_absolute():
        raise Bad("config.toml")
    return mods / ".pengvin/config" / f"{MOD}.toml"


def _toml(text, name=f"{MOD}.toml"):
    if tomllib is None:
        raise Bad(name)
    try:
        return tomllib.loads(text)
    except tomllib.TOMLDecodeError as e:
        raise Bad(name) from e


def toml_with(text, values):
    """`text` with the given true/false keys changed and every other line as it was."""
    before = _toml(text)
    end = "\r\n" if "\r\n" in text else "\n"
    lines = text.splitlines(keepends=True)
    for key, on in values.items():
        word = "true" if on else "false"
        table = next((i for i, l in enumerate(lines) if l.lstrip().startswith("[")), len(lines))
        for i in range(table):
            m = re.match(rf"(\s*{key}\s*=\s*)(true|false)\b(.*)", lines[i], re.S)
            if m:
                lines[i] = m[1] + word + m[3]
                break
        else:
            if table and not lines[table - 1].endswith(("\n", "\r")):
                lines[table - 1] += end
            lines.insert(table, f"{key} = {word}{end}")
    out = "".join(lines)
    if _toml(out) != {**before, **values}:
        raise Bad(f"{MOD}.toml")
    return out


# --- Vodka and LARP ---------------------------------------------------------

def _choices_file():
    return builds.RAIZ / "build/launcher-views.json"


def _choices():
    try:
        data = json.loads(_read(_choices_file()) or "{}")
    except (Bad, ValueError, RecursionError):
        return {}
    return data if isinstance(data, dict) else {}


def _ini_values(text):
    out = {}
    for key in KEYS:
        m = re.search(rf"^{key}[ \t]*=[ \t]*([01])[ \t]*\r?$", text, re.M)
        if m:
            out[key] = m[1] == "1"
    return out


def ini_with(text, values):
    """`text` with the given 0/1 keys of [fpvi] changed and every other line as it was."""
    end = "\r\n" if "\r\n" in text else "\n"
    for key, on in values.items():
        line = f"{key}={int(on)}"
        text, n = re.subn(rf"^{key}[ \t]*=[^\r\n]*", line, text, count=1, flags=re.M)
        if n:
            continue
        text, n = re.subn(r"^(\[fpvi\][^\r\n]*)", rf"\1{end}{line}", text, count=1, flags=re.M | re.I)
        if not n:
            text = f"[fpvi]{end}{line}{end}{text}"
    return text


def windows_values(ident):
    """What the plugin will read at the next launch of this build."""
    shipped = {}
    for rel in INI:
        if (builds.RAIZ / rel).is_file():
            shipped = _ini_values((builds.RAIZ / rel).read_text(encoding="utf-8", errors="replace"))
            break
    chosen = _choices().get(ident)
    chosen = chosen if isinstance(chosen, dict) else {}
    # Without the keys the plugin shows the craft and has no outside view.
    return {**PENGVIN, **shipped, **{k: chosen[k] for k in KEYS if type(chosen.get(k)) is bool}}


def apply_to_ini(path, ident):
    """Put this build's choices in a copy of fpvi_vodka.ini just made for a launch."""
    text = _read(path)
    if text is None:
        return
    new = ini_with(text, windows_values(ident))
    if new != text:
        _write(path, new)


# --- Both -------------------------------------------------------------------

def find(ident):
    """The selected build; without a choice, the one that opens by itself."""
    if ident in (None, "", "auto"):
        ready = [b for b in builds.listar() if b["family"] == "PengVIn" and b["compatible"]]
        return next((b for b in ready if b["default"]), ready[0] if ready else None)
    return builds.elegir(ident) if isinstance(ident, str) else None


def ask(ident, change, running):
    """Read the settings of a build, or change some of them. `running`: is a game open?"""
    build = find(ident)
    if build is None:
        return {"error": "no_build"}
    family = build["family"]
    out = {"family": family, "running": running, "keys": FLIGHT_KEYS.get(family, {"outside_view": "F3"})}
    if change is not None and (not isinstance(change, dict) or not change or
                               any(k not in KEYS or type(v) is not bool for k, v in change.items())):
        return {**out, "error": "bad_request"}
    try:
        if family == "PengVIn":
            path = pengvin_file(build)
            text = _read(path) or ""
            now = {k: v if type(v) is bool else PENGVIN[k]
                   for k in KEYS for v in [_toml(text).get(k)]}
            if change and not running:
                _write(path, toml_with(text, change))
                now.update(change)
        else:
            now = windows_values(build["id"])
            if change and not running:
                now.update(change)
                _write(_choices_file(), json.dumps({**_choices(), build["id"]: now}))
                staged = build["real"].parent / "mods/fpvi_vodka.ini"
                if staged.is_file():
                    apply_to_ini(staged, build["id"])
    except (Bad, OSError):
        return {**out, "error": "bad_file"}
    out["values"] = now
    if change and running:
        out["error"] = "running"
    return out
