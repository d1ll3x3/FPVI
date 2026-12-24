#!/usr/bin/env python3
"""Lists installed PengVIn, Vodka, and LARP builds portably across Linux and Windows.

Read-only: never executes discovered binaries.

    python3 -B launcher/builds.py                     -> JSON inventory
    python3 -B launcher/builds.py --default-pengvin   -> default compatible PengVIn path
"""
import hashlib
import json
import mmap
import os
import re
import shlex
import shutil
import stat
import sys
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent
IS_WIN = os.name == "nt"
# Optional override hook for isolated tests; never hardcoded to a personal/host path.
PERF = None
SYSTEM_BINS = ("/usr/bin", "/usr/local/bin", "/opt/pengvin", "/opt/PengVIn")
NOMBRE = "pengvin"
# Markers present in any PengVIn build with native (.so) mod loader support.
MARCAS = (b"pengvin_mod_entry", b"mod.toml", b"title.mods")
MSVC = "target/x86_64-pc-windows-msvc/release"
MAX_CUSTOM_PATHS = 16
DIR_KEYWORDS = ("larp", "pengvin", "vodka", "tequila", "juegos", "games")

ASI = ("integrations/larp/build/fpvi_host.asi", "integrations/vodka/build/fpvi_vodka.asi")
ASI_HOST_CANDIDATES = (
    "integrations/larp/build/fpvi_host.asi",
    "plugins/vodka/fpvi_host.asi",
    "plugins/larp/fpvi_host.asi",
)
ASI_PLUGIN_CANDIDATES = (
    "integrations/vodka/build/fpvi_vodka.asi",
    "plugins/vodka/fpvi_vodka.asi",
    "plugins/larp/fpvi_vodka.asi",
)

IGNORED_EXES = {
    "vodka-launcher.exe",
    "tequila-launcher.exe",
    "larp-launcher.exe",
    "larplauncher.exe",
    "game_scarlett_master.exe",
    "crashpad_handler.exe",
}
IGNORED_EXE_SUBSTRS = ("setup", "install", "uninstall", "unins0", "updater", "vcredist", "dxsetup")


def leer(ruta):
    try:
        with open(ruta, encoding="utf-8", errors="replace") as f:
            return f.read(64 * 1024)
    except OSError:
        return ""


def _safe_iterdir(path):
    try:
        return sorted(path.iterdir())
    except OSError:
        return []


def _is_dir(path):
    try:
        return path.is_dir()
    except OSError:
        return False


def _is_file(path):
    try:
        return path.is_file()
    except OSError:
        return False


def custom_paths_file():
    return RAIZ / "build/launcher-paths.json"


def load_custom_paths():
    """Load validated user-saved custom search directories from build/launcher-paths.json."""
    text = leer(custom_paths_file())
    if not text:
        return []
    try:
        data = json.loads(text)
    except (ValueError, RecursionError):
        return []
    items = data.get("paths") if isinstance(data, dict) else data
    if not isinstance(items, list):
        return []
    out, seen = [], set()
    for raw in items:
        if not isinstance(raw, str) or not raw.strip():
            continue
        try:
            p = Path(os.path.expandvars(os.path.expanduser(raw.strip()))).resolve()
        except (OSError, RuntimeError):
            continue
        if p in seen or not _is_dir(p):
            continue
        seen.add(p)
        out.append(p)
        if len(out) >= MAX_CUSTOM_PATHS:
            break
    return out


def env_search_roots():
    """Search roots derived from explicit environment overrides."""
    roots = []
    if PERF is not None:
        roots.append(Path(PERF))
    raw_list = os.environ.get("FPVI_SEARCH_PATHS", "")
    for item in raw_list.split(os.pathsep):
        item = item.strip()
        if item:
            roots.append(Path(os.path.expandvars(os.path.expanduser(item))))
    for var in ("FPVI_LARP_PERF",):
        v = os.environ.get(var, "").strip()
        if v:
            roots.append(Path(os.path.expandvars(os.path.expanduser(v))))
    for var in ("FPVI_PENGVIN_PLAY", "FPVI_LARP_PLAY"):
        v = os.environ.get(var, "").strip()
        if v:
            roots.append(Path(os.path.expandvars(os.path.expanduser(v))).parent)
    return roots


def _matches_keyword(name):
    low = name.lower()
    return any(k in low for k in DIR_KEYWORDS)


def mount_search_roots():
    """Discover game/build directories dynamically across Linux mounts or Windows drives."""
    out = []
    if IS_WIN:
        for letter in "CDEFGHIJKLMNOPQRSTUVWXYZ":
            drive = Path(f"{letter}:\\")
            if not _is_dir(drive):
                continue
            for entry in _safe_iterdir(drive):
                if _is_dir(entry) and _matches_keyword(entry.name):
                    out.append(entry)
        return out

    home = Path.home()
    user = os.environ.get("USER") or home.name
    for base in (Path("/mnt"), Path("/run/media") / user, Path("/media") / user):
        if not _is_dir(base):
            continue
        for lvl1 in _safe_iterdir(base):
            if not _is_dir(lvl1):
                continue
            if _matches_keyword(lvl1.name):
                out.append(lvl1)
            for lvl2 in _safe_iterdir(lvl1):
                if _is_dir(lvl2) and _matches_keyword(lvl2.name):
                    out.append(lvl2)
    return out


def _dedupe_existing(paths):
    out, seen = [], set()
    for p in paths:
        try:
            if not _is_dir(p):
                continue
            rp = p.resolve()
        except (OSError, RuntimeError):
            continue
        if rp in seen:
            continue
        seen.add(rp)
        out.append(rp)
    return out


def search_roots():
    """All portable root folders to inspect for PengVIn, Vodka, and LARP builds."""
    home = Path.home()
    raw = [*env_search_roots(), *load_custom_paths()]
    if IS_WIN:
        for var in ("LOCALAPPDATA", "USERPROFILE", "ProgramFiles", "ProgramFiles(x86)"):
            v = os.environ.get(var, "").strip()
            if v:
                raw.append(Path(v))
        try:
            import winreg
            for key_path in (r"Software\VODKA", r"Software\Tequila"):
                try:
                    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key_path) as k:
                        inst, _ = winreg.QueryValueEx(k, "InstallDir")
                        if isinstance(inst, str) and inst.strip():
                            raw.append(Path(inst.strip()))
                except OSError:
                    pass
        except ImportError:
            pass
        raw.extend([
            home,
            home / "Downloads",
            home / "Desktop",
            home / "Games",
            home / "Juegos",
        ])
    else:
        raw.extend([
            home,
            home / "Downloads",
            home / "Descargas",
            home / "Games",
            home / "Juegos",
        ])
    raw.extend(mount_search_roots())
    return _dedupe_existing(raw)


def perf_roots():
    """Container roots that may hold pengvin*-target/, pengvin-home*/, proton/, or play.sh."""
    raw = [*env_search_roots(), *load_custom_paths()]
    for r in mount_search_roots():
        raw.append(r)
    return _dedupe_existing(raw)


def lanzador():
    """Optional pengvin-play.sh override or auto-discovered helper."""
    env = os.environ.get("FPVI_PENGVIN_PLAY", "").strip()
    if env:
        return Path(os.path.expandvars(os.path.expanduser(env)))
    for root in perf_roots():
        cand = root / "pengvin-play.sh"
        if _is_file(cand):
            return cand
    return None


def predeterminada():
    """Default PengVIn path: PENGVIN_EXE or path referenced by pengvin-play.sh, else None."""
    env_exe = os.environ.get("PENGVIN_EXE", "").strip()
    if env_exe:
        return Path(os.path.expandvars(os.path.expanduser(env_exe)))
    play = lanzador()
    if play is not None:
        m = re.search(r"PENGVIN_EXE:-\$here/([\w./-]+)\}", leer(play))
        if m:
            return play.parent / m[1]
        cand = play.parent / "pengvin-test-target/release/pengvin"
        if _is_file(cand):
            return cand
    return None


def candidatas():
    """(label, path) pairs for PengVIn candidates in preference order."""
    if IS_WIN:
        return
    casa = Path.home()
    datos = Path(os.environ.get("XDG_DATA_HOME") or casa / ".local/share")
    pref = predeterminada()
    if pref is not None:
        yield f"PengVIn · {pref.parent.parent.parent.name if pref.parent.name == 'release' else pref.parent.name}", pref

    roots = perf_roots()
    for root in roots:
        for patron in ("pengvin*-target/release/pengvin", "pengvin*/target/release/pengvin", "release/pengvin", NOMBRE):
            for p in sorted(root.glob(patron)):
                label_part = p.relative_to(root).parts[0] if p != root / NOMBRE else root.name
                yield f"PengVIn · {label_part}", p

    # GUI installations: `current` points to the active version.
    gui_bases = []
    for root in roots:
        gui_bases.extend(sorted(root.glob("pengvin-home*/data/PengVIn")))
    gui_bases.append(datos / "PengVIn")
    for base in gui_bases:
        yield etiqueta_gui(base / "current"), base / "current" / NOMBRE
        for p in sorted(base.glob("versions/*/pengvin"), reverse=True):
            yield etiqueta_gui(p.parent), p

    for carpeta in (casa / ".local/bin", casa / ".cargo/bin", *map(Path, SYSTEM_BINS)):
        yield f"PengVIn · {carpeta}", carpeta / NOMBRE

    for base in (casa, casa / "Games", casa / "Juegos", casa / "Downloads", casa / "Descargas"):
        if _is_dir(base):
            for p in sorted(base.glob("[Pp]eng[Vv][Ii]n*/target/release/pengvin")):
                yield f"PengVIn · {p.relative_to(base).parts[0]}", p

    desktop_dirs = [datos / "applications"]
    for root in roots:
        desktop_dirs.extend(root.glob("pengvin-home*/data/applications"))
    for carpeta in desktop_dirs:
        if not _is_dir(carpeta):
            continue
        for escritorio in sorted(carpeta.glob("*[Pp]eng[Vv][Ii]n*.desktop")):
            for orden in re.findall(r"^Exec=(.+)$", leer(escritorio), re.M):
                try:
                    programa = Path(shlex.split(orden)[0])
                except (ValueError, IndexError):
                    continue
                if programa.is_absolute() and programa.name == NOMBRE:
                    yield "PengVIn · shortcut", programa


def etiqueta_gui(version):
    canal = leer(version / "channel").split()
    if len(canal) == 2 and re.fullmatch(r"[a-z]{1,20}", canal[0]) and re.fullmatch(r"[0-9a-f]{40}", canal[1]):
        return f"PengVIn GUI · {canal[0]} {canal[1][:8]}"
    return "PengVIn GUI"


def segura(ruta):
    """Only the owner or root may modify the file or replace it in its directory."""
    if IS_WIN:
        return True
    for p in (ruta, ruta.parent):
        st = os.stat(p)
        if st.st_uid not in (0, os.getuid()) or st.st_mode & stat.S_IWOTH:
            return False
    return True


def marcas(ruta, st, cache):
    """True if the binary supports native PengVIn mods. Cached by stat signature."""
    clave = f"{ruta}|{st.st_dev}|{st.st_ino}|{st.st_size}|{st.st_mtime_ns}|{st.st_ctime_ns}"
    if type(cache.get(clave)) is not bool:
        with open(ruta, "rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as m:
            cache[clave] = all(m.find(x) >= 0 for x in MARCAS)
    return cache[clave]


def examinar(ruta, cache):
    """Return compatibility reason code; 'ok' if runnable via `pengvin gui`."""
    if IS_WIN:
        return "not_a_binary"
    try:
        st = os.stat(ruta)
        if ruta.name != NOMBRE or not stat.S_ISREG(st.st_mode):
            return "not_a_binary"
        if not segura(ruta):
            return "unsafe_permissions"
        if not os.access(ruta, os.X_OK):
            return "not_executable"
        with open(ruta, "rb") as f:
            cabecera = f.read(20)
        # 64-bit little-endian x86-64 ELF.
        if cabecera[:6] != b"\x7fELF\x02\x01" or cabecera[18:20] != b"\x3e\x00":
            return "not_a_binary"
        if not marcas(ruta, st, cache):
            return "no_mod_support"
    except (OSError, ValueError):
        return "unreadable"
    return "ok"


# --- Vodka and LARP (Windows PE64 executables) ------------------------------

def _is_ignored_exe(name):
    low = name.lower()
    if low in IGNORED_EXES:
        return True
    return any(tok in low for tok in IGNORED_EXE_SUBSTRS)


def _has_game_markers(folder):
    """True if folder looks like a Vodka/LARP runtime directory."""
    if any(_is_dir(folder / d) for d in ("shader-replace", "fsr", "dlss")):
        return True
    try:
        return any(p.is_file() and p.name.lower().startswith("dstorage") and p.suffix.lower() == ".dll"
                   for p in folder.iterdir())
    except OSError:
        return False


def _candidate_dirs():
    """Deduplicated directories from search roots (including direct custom folders and 1-level subdirs)."""
    out, seen = [], set()
    for base in search_roots():
        for cand in (base, *_safe_iterdir(base)):
            if not _is_dir(cand):
                continue
            try:
                rc = cand.resolve()
            except (OSError, RuntimeError):
                continue
            if rc in seen:
                continue
            seen.add(rc)
            out.append(rc)
    return out


def carpetas(patron):
    """Subdirectories matching glob pattern across all portable search roots."""
    seen = set()
    for base in search_roots():
        try:
            matches = sorted(p for p in base.glob(patron) if _is_dir(p))
        except OSError:
            continue
        for p in matches:
            try:
                rp = p.resolve()
            except (OSError, RuntimeError):
                continue
            if rp in seen:
                continue
            seen.add(rp)
            yield rp


def families_in(folder):
    """Families whose program is in this folder, by name only. Cheap: for marking a list of folders."""
    out = set()
    try:
        with os.scandir(folder) as entries:
            for n, e in enumerate(entries):
                if n >= 2000:
                    break
                low = e.name.lower()
                if low == NOMBRE and not IS_WIN and e.is_file():
                    out.add("PengVIn")
                elif low.startswith(NOMBRE) and low.endswith("-target") and not IS_WIN:
                    if _is_file(Path(e.path) / "release" / NOMBRE):
                        out.add("PengVIn")
                elif low.endswith(".exe") and not _is_ignored_exe(low):
                    if low.startswith(("vodka", "tequila")):
                        out.add("Vodka")
                    elif low.startswith("larp"):
                        out.add("LARP")
                elif low == "bin" and e.is_dir():
                    if en_carpeta(Path(e.path), "larp.exe"):
                        out.add("LARP")
    except OSError:
        pass
    # Vodka ships a copy of larp.exe.
    if "Vodka" in out:
        out.discard("LARP")
    return [f for f in ("PengVIn", "Vodka", "LARP") if f in out]


def candidatas_vodka():
    seen_dirs = set()
    reg_dirs = []
    if IS_WIN:
        try:
            import winreg
            for key_path in (r"Software\VODKA", r"Software\Tequila"):
                try:
                    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key_path) as k:
                        inst, _ = winreg.QueryValueEx(k, "InstallDir")
                        if isinstance(inst, str) and inst.strip():
                            p = Path(inst.strip())
                            if _is_dir(p):
                                reg_dirs.append(p.resolve())
                except OSError:
                    pass
        except ImportError:
            pass
    cand_folders = [
        *reg_dirs,
        *carpetas("*[Vv][Oo][Dd][Kk][Aa]*"),
        *carpetas("*[Tt][Ee][Qq][Uu][Ii][Ll][Aa]*"),
        *load_custom_paths(),
    ]
    for carpeta in cand_folders:
        if carpeta in seen_dirs:
            continue
        seen_dirs.add(carpeta)
        for lugar in (carpeta, carpeta / "bin", carpeta / MSVC):
            if not _is_dir(lugar):
                continue
            for p in _safe_iterdir(lugar):
                if not p.is_file():
                    continue
                low = p.name.lower()
                if (low.startswith("vodka") or low.startswith("tequila")) and low.endswith(".exe") and not _is_ignored_exe(low):
                    yield f"Vodka · {carpeta.name}/{p.name}", p


def candidatas_larp():
    home = Path.home()
    data = Path(os.environ.get("XDG_DATA_HOME") or home / ".local/share")
    raw_dirs = []
    for root in perf_roots():
        for p in _safe_iterdir(root):
            if _is_dir(p) and (_is_dir(p / "target") or _has_game_markers(p) or "larp" in p.name.lower() or "lmb" in p.name.lower()):
                raw_dirs.append(p)
    raw_dirs.extend(load_custom_paths())
    raw_dirs.extend(carpetas("*[Ll][Aa][Rr][Pp]*"))
    raw_dirs.extend(carpetas("*[Ll][Mm][Bb]*"))
    if _is_dir(data / "XSEmu/runners"):
        raw_dirs.extend(sorted((data / "XSEmu/runners").glob("*/app")))
    for d in _candidate_dirs():
        if _has_game_markers(d):
            raw_dirs.append(d)

    seen_dirs = set()
    for carpeta in raw_dirs:
        try:
            rc = carpeta.resolve()
        except (OSError, RuntimeError):
            continue
        if rc in seen_dirs:
            continue
        # Vodka directories also drop a copy of larp.exe; skip them here.
        low_name = rc.name.lower()
        if low_name.startswith(("vodka", "tequila", NOMBRE)):
            continue
        seen_dirs.add(rc)
        nombre = f"XSEmu {rc.parent.name}" if rc.name == "app" else rc.name
        is_larp_dir = ("larp" in low_name or "lmb" in low_name or rc.name == "app")
        has_markers = _has_game_markers(rc)

        for lugar in (rc, rc / "bin", rc / "run/bin", rc / MSVC, rc / "src" / MSVC):
            if not _is_dir(lugar):
                continue
            for p in _safe_iterdir(lugar):
                if not p.is_file():
                    continue
                low = p.name.lower()
                if _is_ignored_exe(low):
                    continue
                if low.startswith("vodka") or low.endswith(".dll"):
                    continue
                if low.endswith(".exe") and (
                    low.startswith("larp")
                    or "larp" in low
                    or (has_markers and is_larp_dir)
                    or (has_markers and lugar == rc)
                ):
                    yield f"LARP · {nombre}/{p.name}", p
        if _is_dir(rc / "target"):
            for p in sorted((rc / "target").glob("larp.exe.*")):
                if p.is_file():
                    yield f"LARP · {nombre}/{p.name}", p


def es_pe64(ruta):
    with open(ruta, "rb") as f:
        cabecera = f.read(64)
        if len(cabecera) < 64 or cabecera[:2] != b"MZ":
            return False
        f.seek(int.from_bytes(cabecera[60:64], "little"))
        return f.read(6) == b"PE\0\0\x64\x86"


def en_carpeta(carpeta, nombre):
    """Case-insensitive file lookup inside a directory."""
    target = nombre.lower()
    for p in _safe_iterdir(carpeta):
        if p.name.lower() == target and p.is_file():
            return p
    return None


def asi_present():
    """True if both fpvi_host.asi and fpvi_vodka.asi exist (compiled build or packaged)."""
    has_host = any(_is_file(RAIZ / rel) for rel in ASI_HOST_CANDIDATES)
    has_plugin = any(_is_file(RAIZ / rel) for rel in ASI_PLUGIN_CANDIDATES)
    return has_host and has_plugin


def find_proton_dirs():
    """Find available Proton installations containing files/bin/wine."""
    candidates = []
    env_proton = os.environ.get("PROTON_DIR", "").strip()
    if env_proton:
        candidates.append(Path(os.path.expandvars(os.path.expanduser(env_proton))))
    home = Path.home()
    data = Path(os.environ.get("XDG_DATA_HOME") or home / ".local/share")
    scan_parents = [
        data / "Steam/steamapps/common",
        home / ".steam/steam/steamapps/common",
        data / "Steam/compatibilitytools.d",
        home / ".steam/root/compatibilitytools.d",
        data / "proton",
        *(r / "proton" for r in perf_roots()),
    ]
    for parent in scan_parents:
        if _is_dir(parent):
            for entry in _safe_iterdir(parent):
                if _is_dir(entry) and "proton" in entry.name.lower():
                    candidates.append(entry)
    out = []
    for c in candidates:
        if _is_file(c / "files/bin/wine") and os.access(c / "files/bin/wine", os.X_OK):
            out.append(c)
    return out


def lanzador_windows():
    """Auto-discovered play.sh (FPVI_LARP_PLAY or inside perf_roots()), or None."""
    env = os.environ.get("FPVI_LARP_PLAY", "").strip()
    if env:
        return Path(os.path.expandvars(os.path.expanduser(env)))
    for root in perf_roots():
        cand = root / "play.sh"
        if _is_file(cand):
            return cand
    return None


def find_windows_runner(exe_path=None):
    """Return True/path on Linux if any runner (play.sh, vodka-launcher, Proton, or wine) exists."""
    play = lanzador_windows()
    if play is not None and _is_file(play) and os.access(play, os.X_OK):
        return play
    if exe_path is not None:
        for anc in list(exe_path.parents)[:3]:
            cand = anc / "play.sh"
            if _is_file(cand) and os.access(cand, os.X_OK):
                return cand
    vl_env = os.environ.get("FPVI_VODKA_LAUNCHER", "").strip()
    vl_dirs = [Path(vl_env)] if vl_env else []
    vl_dirs.append(RAIZ / "build/vodka-launcher")
    if exe_path is not None:
        vl_dirs.append(exe_path.parent)
    for d in vl_dirs:
        cand = d / "vodka-launcher"
        if _is_file(cand) and os.access(cand, os.X_OK):
            return cand
    protons = find_proton_dirs()
    if protons:
        return protons[0]
    wine = shutil.which("wine")
    if wine:
        return Path(wine)
    return None


def examinar_windows(ruta, _cache):
    """Validate Vodka/LARP PE64 build, FPVI .asi plugins, and cross-platform runner availability."""
    try:
        if not es_pe64(ruta):
            return "not_a_binary"
        if not asi_present():
            return "host_missing"
        if not IS_WIN and find_windows_runner(ruta) is None:
            return "launcher_missing"
    except OSError:
        return "unreadable"
    return "ok"


FAMILIAS = (
    ("PengVIn", candidatas, examinar),
    ("Vodka", candidatas_vodka, examinar_windows),
    ("LARP", candidatas_larp, examinar_windows),
)


def ruta_cache():
    return RAIZ / "build/launcher-builds-cache.json"


def cargar_cache():
    try:
        datos = json.loads(leer(ruta_cache()))
    except (ValueError, RecursionError):
        return {}
    return datos if isinstance(datos, dict) else {}


def guardar_cache(cache):
    destino = ruta_cache()
    provisional = destino.with_name(f"{destino.name}.{os.getpid()}.tmp")
    try:
        destino.parent.mkdir(parents=True, exist_ok=True)
        if IS_WIN:
            provisional.write_text(json.dumps(cache), encoding="utf-8")
        else:
            with open(os.open(provisional, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as f:
                json.dump(cache, f)
        os.replace(provisional, destino)
    except OSError:
        try:
            provisional.unlink(missing_ok=True)
        except OSError:
            pass


def casa_de(real):
    """Detect portable PENGVIN_HOME for a PengVIn build; None for standard system installs."""
    for p in real.parents:
        if p.name.startswith("pengvin-home"):
            return p
    for p in real.parents:
        if p == p.parent:
            break
        for sib in ("pengvin-home-test", "pengvin-home"):
            cand = p / sib
            if _is_dir(cand):
                try:
                    rel_parts = real.relative_to(p).parts[:-1]
                except ValueError:
                    continue
                if any(part.lower().startswith("pengvin") for part in rel_parts):
                    return cand
    return None


def listar():
    """Discovered builds deduplicated by inode/file id. `real` and `home` are internal."""
    previa = cargar_cache()
    cache, builds, vistas = dict(previa), [], set()
    pref = predeterminada()
    try:
        por_defecto = pref.resolve() if pref is not None else None
    except (OSError, RuntimeError):
        por_defecto = None
    for familia, buscar, comprobar in FAMILIAS:
        for etiqueta, ruta in buscar():
            try:
                real = ruta.resolve(strict=True)
                st = os.stat(real)
            except (OSError, RuntimeError):
                continue
            key = (st.st_dev, st.st_ino) if st.st_ino else str(real)
            if key in vistas:
                continue
            vistas.add(key)
            motivo = comprobar(real, cache)
            # Hash the unresolved path so GUI updates preserve the saved buildId.
            builds.append({
                "id": hashlib.sha256(os.fsencode(ruta)).hexdigest()[:16],
                "family": familia,
                "label": etiqueta,
                "path": str(ruta),
                "compatible": motivo == "ok",
                "reason": motivo,
                "default": familia == "PengVIn" and por_defecto is not None and real == por_defecto,
                "real": real,
                "home": casa_de(real) if familia == "PengVIn" else None,
            })
    if cache != previa:
        guardar_cache(cache)
    return builds


def elegir(ident):
    """Rescan and validate; returns a matching compatible build or None."""
    return next((b for b in listar() if b["id"] == ident and b["compatible"]), None)


def default_pengvin():
    """Return path to the default compatible PengVIn binary, or None."""
    found = [b for b in listar() if b["family"] == "PengVIn" and b["compatible"]]
    if not found:
        return None
    picked = next((b for b in found if b["default"]), found[0])
    return str(picked["real"])


def main(argv=None):
    args = sys.argv[1:] if argv is None else list(argv)
    if args == ["--default-pengvin"]:
        path = default_pengvin()
        if path:
            print(path)
            return 0
        return 1
    publicos = ("id", "family", "label", "path", "compatible", "reason", "default")
    print(json.dumps({"version": 1, "builds": [{k: b[k] for k in publicos} for b in listar()]},
                     ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
