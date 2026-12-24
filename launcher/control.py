#!/usr/bin/env python3
"""Starts or stops the FPVI pilot and selected game launcher.

Invoked by the local bridge: control.py stop|start|launch, and control.py ask for the
questions of the Dashboard (JSON on stdin, JSON on stdout).
"""
import json
import os
import re
import shutil
import signal
import socket
import stat
import subprocess
import sys
import time
from pathlib import Path

IS_WIN = os.name == "nt"
if IS_WIN:
    import msvcrt
    fcntl = None
else:
    import fcntl
    msvcrt = None

sys.dont_write_bytecode = True
RAIZ = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(RAIZ / "launcher"), str(RAIZ / "pilot")]
import builds  # noqa: E402
import folders  # noqa: E402
import update  # noqa: E402
import views  # noqa: E402
import fpvi_pilot as fp  # noqa: E402

BIEN, USO, NO_PARA, SIN_PILOTO, SIN_JUEGO, OCUPADO, SIN_BUILD, SIN_TECLA = 0, 2, 3, 4, 5, 6, 7, 8
PUENTE = fp.SERVIDOR
PLAZO_PARADA = 8     # s: pilot may take ~1.5 s to close /game
PLAZO_INICIO = 8     # s until pilot connects to bridge
PLAZO_JUEGO = 2      # s during which launcher exit counts as startup failure
PLAZO_INI = 10       # s for open-windows.sh to write fpvi_vodka.ini
MAX_PERFIL = 64 * 1024
GAMESIR = "GameSir T4 Kaleid"
# Free FPVI camera keys for Vodka and LARP (Vodka uses F5-F10; F7 is its first-person view).
TECLAS = tuple(f"F{n}" for n in (1, 2, 3, 4, 11, 12))
TECLA_PREDETERMINADA = "F4"
MANDOS = Path("/dev/input")


class Error(Exception):
    def __init__(self, codigo, texto):
        super().__init__(texto)
        self.codigo = codigo


# --- Process helpers --------------------------------------------------------

def argumentos(pid):
    """Return argv of an own-UID process, or [] if inaccessible."""
    if IS_WIN:
        return []
    try:
        if os.stat(f"/proc/{pid}").st_uid != os.getuid():
            return []
        return Path(f"/proc/{pid}/cmdline").read_bytes().decode("utf-8", "replace").split("\0")[:-1]
    except OSError:
        return []


def guion(pid, interprete):
    """Resolved script path if process runs under `interprete`."""
    if IS_WIN:
        return None
    args = argumentos(pid)
    if not args or not os.path.basename(args[0]).startswith(interprete):
        return None
    script = next((a for a in args[1:] if not a.startswith("-")), None)
    try:
        return script and Path(os.readlink(f"/proc/{pid}/cwd"), script).resolve()
    except OSError:
        return None


def procesos():
    if IS_WIN:
        return []
    try:
        return [int(p) for p in os.listdir("/proc") if p.isdigit() and int(p) != os.getpid()]
    except OSError:
        return []


def _win_pid_file():
    return RAIZ / "build/launcher-pilot.pid"


def _win_audio_pid_file():
    return RAIZ / "build/launcher-audio.pid"


def _find_win_audio_exe():
    for rel in ("audio/build-win/fpvi_sound.exe", "audio/fpvi_sound.exe"):
        p = RAIZ / rel
        if p.is_file():
            return p
    return None


def _win_audio_enabled(perfil_path):
    try:
        data = json.loads(Path(perfil_path).read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return True
    if not isinstance(data, dict):
        return True
    audio = data.get("audio")
    if isinstance(audio, dict):
        return bool(audio.get("enabled", True))
    return True


def _win_orphan_audio():
    try:
        out = subprocess.check_output(
            [
                "powershell", "-NoProfile", "-Command",
                "Get-CimInstance Win32_Process | "
                "Where-Object { $_.Name -eq 'fpvi_sound.exe' } | "
                "ForEach-Object { $_.ProcessId }",
            ],
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=5,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except (OSError, subprocess.SubprocessError):
        return []
    return [int(s) for line in out.splitlines() if (s := line.strip()).isdigit()]


def _stop_win_audio():
    pf = _win_audio_pid_file()
    pids = set(_win_orphan_audio())
    try:
        pid = int(pf.read_text(encoding="utf-8").strip())
        if pid > 0:
            pids.add(pid)
    except (OSError, ValueError):
        pass
    for pid in pids:
        if _win_pid_alive(pid):
            terminar(pid)
    try:
        pf.unlink(missing_ok=True)
    except OSError:
        pass


def _win_orphan_pilots():
    try:
        out = subprocess.check_output(
            [
                "powershell", "-NoProfile", "-Command",
                "Get-CimInstance Win32_Process | "
                "Where-Object { $_.Name -like 'python*.exe' -and $_.CommandLine -like '*fpvi_pilot.py*' } | "
                "ForEach-Object { $_.ProcessId }",
            ],
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=5,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except (OSError, subprocess.SubprocessError):
        return []
    pids = []
    for line in out.splitlines():
        s = line.strip()
        if s.isdigit():
            pid = int(s)
            if pid != os.getpid():
                pids.append(pid)
    return pids


def pilotos():
    if IS_WIN:
        pf = _win_pid_file()
        pid = None
        try:
            pid = int(pf.read_text(encoding="utf-8").strip())
        except (OSError, ValueError):
            pid = None
        if pid is not None and _win_pid_alive(pid):
            return [pid]
        if pid is not None:
            try:
                pf.unlink(missing_ok=True)
            except OSError:
                pass
        return _win_orphan_pilots()
    return [p for p in procesos() if guion(p, "python") == RAIZ / "pilot/fpvi_pilot.py"]


def lanzadores():
    if IS_WIN:
        return []
    # The second is its name up to 1.2.0: a session may still be open while its files are updated.
    return [p for p in procesos() if guion(p, "bash") in (RAIZ / "fly-gta.sh", RAIZ / "volar-gta.sh")]


def _win_pid_alive(pid):
    if not isinstance(pid, int) or pid <= 0:
        return False
    try:
        import ctypes
        kernel32 = ctypes.windll.kernel32
        SYNCHRONIZE = 0x00100000
        PROCESS_QUERY_LIMITED_INFORMATION = 0x00001000
        WAIT_TIMEOUT = 0x00000102
        h = kernel32.OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
        if not h:
            return False
        try:
            return kernel32.WaitForSingleObject(h, 0) == WAIT_TIMEOUT
        finally:
            kernel32.CloseHandle(h)
    except (OSError, AttributeError):
        return False


def _win_tasklist_names():
    try:
        out = subprocess.check_output(
            ["tasklist", "/FO", "CSV", "/NH"],
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=3,
        )
    except (OSError, subprocess.SubprocessError):
        return []
    names = []
    for line in out.splitlines():
        line = line.strip()
        if line.startswith('"'):
            name = line.split('"', 2)[1].lower()
            names.append(name)
    return names


def _is_game_exe_name(name):
    low = name.lower()
    if low in ("vodka-launcher", "vodka-launcher.exe", "tequila-launcher.exe",
               "larp-launcher.exe", "larplauncher.exe", "game_scarlett_master.exe"):
        return True
    if (low.startswith("vodka") or low.startswith("tequila")) and low.endswith(".exe"):
        return True
    if low.startswith("larp") and low.endswith(".exe"):
        return True
    return False


def juego_abierto():
    if IS_WIN:
        return any(_is_game_exe_name(n) for n in _win_tasklist_names())
    for p in procesos():
        args = argumentos(p)
        if args:
            base = os.path.basename(args[0])
            if base == "pengvin" and args[1:2] in (["run"], ["gui"]):
                return True
            if _is_game_exe_name(base):
                return True
            # Detect Wine/Proton wrapping a Windows game executable.
            if base.startswith("wine"):
                for a in args[1:]:
                    if _is_game_exe_name(os.path.basename(a.replace("\\", "/"))):
                        return True
        script = guion(p, "bash")
        if script and script.name in ("pengvin-play.sh", "open-pengvin.sh", "open-windows.sh", "play.sh"):
            return True
    return False


def terminar(pid):
    """Send SIGTERM safely via pidfd on Linux (or TerminateProcess on Windows)."""
    if IS_WIN:
        try:
            import ctypes
            kernel32 = ctypes.windll.kernel32
            PROCESS_TERMINATE = 0x0001
            h = kernel32.OpenProcess(PROCESS_TERMINATE, False, int(pid))
            if h:
                try:
                    kernel32.TerminateProcess(h, 0)
                finally:
                    kernel32.CloseHandle(h)
                return
        except (OSError, AttributeError):
            pass
        try:
            os.kill(pid, signal.SIGTERM)
        except OSError:
            pass
        return
    try:
        fd = os.pidfd_open(pid)
    except OSError:
        return
    try:
        if pid in pilotos():
            signal.pidfd_send_signal(fd, signal.SIGTERM)
    except ProcessLookupError:
        pass
    finally:
        os.close(fd)


def detener():
    avisados, fin = set(), time.monotonic() + PLAZO_PARADA
    while True:
        vivos = pilotos()
        if not vivos and not lanzadores():
            if IS_WIN:
                _stop_win_audio()
                try:
                    _win_pid_file().unlink(missing_ok=True)
                except OSError:
                    pass
            return "Piloto detenido." if avisados else "No había ningún piloto."
        for pid in vivos:
            if pid not in avisados:
                terminar(pid)
                avisados.add(pid)
        if time.monotonic() > fin:
            raise Error(NO_PARA, "El piloto no se ha detenido a tiempo.")
        time.sleep(0.05)


# --- Profile & controller helpers -------------------------------------------

def leer_exportado(ruta):
    """Read bridge-saved profile JSON, or None if missing. Raises fp.Fallo if invalid."""
    if IS_WIN:
        try:
            p = Path(ruta)
            if p.is_symlink() or not p.is_file() or p.stat().st_size > MAX_PERFIL:
                if not p.exists():
                    return None
                raise fp.Fallo("no es un archivo normal, propio y de menos de 64 KiB")
            raw = p.read_bytes()
        except FileNotFoundError:
            return None
        except OSError as e:
            raise fp.Fallo(f"no se puede abrir: {e.strerror}") from e
        try:
            perfil = json.loads(raw.decode("utf-8-sig"))
        except (ValueError, RecursionError) as e:
            raise fp.Fallo("no es JSON") from e
    else:
        try:
            fd = os.open(ruta, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
        except FileNotFoundError:
            return None
        except OSError as e:
            raise fp.Fallo(f"no se puede abrir: {e.strerror}") from e
        with open(fd, "rb") as f:
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode) or st.st_uid != os.getuid() or st.st_size > MAX_PERFIL:
                raise fp.Fallo("no es un archivo normal, propio y de menos de 64 KiB")
            try:
                perfil = json.loads(f.read(MAX_PERFIL + 1).decode("utf-8-sig"))
            except (ValueError, RecursionError) as e:
                raise fp.Fallo("no es JSON") from e
    if not isinstance(perfil, dict):
        raise fp.Fallo("no es un objeto JSON")
    for comprobar in (fp.cuerpo_perfil, fp.cuerpo_montaje, fp.cuerpo_camara, fp.cuerpo_osd):
        comprobar(perfil)
    return perfil


def mandos():
    """Return [(device_path, name, axis_codes)] for connected controllers."""
    if IS_WIN:
        return fp.windows_controllers()
    lista = []
    for ruta in sorted(MANDOS.glob("js[0-9]*"), key=lambda p: (len(p.name), p.name)):
        try:
            m = fp.Mando.abrir(str(ruta))
        except fp.Fallo:
            continue
        lista.append((str(ruta), m.nombre, m.codigos))
        m.cerrar()
    return lista


_GENERIC_TOKENS = frozenset({
    "usb", "hid", "joystick", "gamepad", "controller", "standard", "vendor",
    "product", "device", "radio", "wireless", "mode", "simulator", "sim",
    "opentx", "edgetx", "frsky", "radiomaster", "jumper", "tbs", "input",
    "gamepad", "generic", "v1", "v2", "0", "1", "2", "3", "4",
})
_GAMEPAD_HINTS = (
    "gamesir", "xbox", "dualsense", "dualshock", "playstation",
    "switch pro", "pro controller", "joy-con", "nintendo", "8bitdo",
    "standard gamepad", "logitech f310", "logitech f710",
)


def _usb_vid_pid_from_id(ident):
    """Extract lowercase (vendor, product) 4-hex USB IDs from Chromium Gamepad.id."""
    if not isinstance(ident, str):
        return None
    m = re.search(r"vendor[:\s]+([0-9a-fA-F]{4})\b.*?product[:\s]+([0-9a-fA-F]{4})\b", ident, re.I)
    if m:
        return m.group(1).lower(), m.group(2).lower()
    m = re.search(r"\b([0-9a-fA-F]{4}):([0-9a-fA-F]{4})\b", ident)
    if m:
        return m.group(1).lower(), m.group(2).lower()
    return None


def _usb_vid_pid_from_sysfs(ruta_js):
    """Read Linux sysfs USB/HID vendor & product IDs for /dev/input/jsN."""
    if IS_WIN or not isinstance(ruta_js, str):
        return None
    js_name = os.path.basename(ruta_js)
    if not re.fullmatch(r"js[0-9]+", js_name):
        return None
    base = Path("/sys/class/input") / js_name / "device/id"
    try:
        vid = (base / "vendor").read_text(encoding="ascii").strip().lower().zfill(4)
        pid = (base / "product").read_text(encoding="ascii").strip().lower().zfill(4)
    except OSError:
        return None
    if re.fullmatch(r"[0-9a-f]{4}", vid) and re.fullmatch(r"[0-9a-f]{4}", pid):
        return vid, pid
    return None


def _ident_matches(ident, nombre, ruta_js):
    """Match a Chromium Gamepad.id against a joydev/OS controller name across platforms."""
    if not ident or not nombre:
        return 0
    normal_score = 0
    if ident == nombre:
        normal_score = 4
    elif ident.startswith(nombre + " (") or nombre.startswith(ident + " ("):
        normal_score = 3
    else:
        vid_pid_id = _usb_vid_pid_from_id(ident)
        if vid_pid_id is not None:
            vid_pid_dev = _usb_vid_pid_from_id(nombre) or _usb_vid_pid_from_sysfs(ruta_js)
            if vid_pid_dev is not None and vid_pid_id == vid_pid_dev:
                normal_score = 3
    id_low = ident.lower()
    nm_low = nombre.lower()
    if normal_score == 0:
        if len(nm_low) >= 4 and nm_low in id_low:
            normal_score = 2
        elif len(id_low) >= 4 and id_low in nm_low:
            normal_score = 2
        else:
            id_toks = {t for t in re.findall(r"[a-z0-9]+", id_low) if t not in _GENERIC_TOKENS and len(t) >= 4}
            nm_toks = {t for t in re.findall(r"[a-z0-9]+", nm_low) if t not in _GENERIC_TOKENS and len(t) >= 4}
            if id_toks and nm_toks and (id_toks & nm_toks):
                normal_score = 1
    if (
        isinstance(ruta_js, str)
        and ruta_js.startswith("xinput:")
        and any(tok in id_low for tok in ("xinput", "standard gamepad", "xbox", "gamesir"))
    ):
        return max(normal_score, 2)
    return normal_score


def _es_mando_gamepad(nombre):
    low = (nombre or "").lower()
    return any(h in low for h in _GAMEPAD_HINTS)


def dispositivo_compatible(perfil, conectados):
    """Return (path, name, id) for the connected controller matching profile calibration."""
    ids = perfil.get("devices")
    if not isinstance(ids, dict) or not ids:
        return None
    best = None
    best_score = 0
    for ruta, nombre, codigos in conectados:
        for ident in ids:
            score = _ident_matches(ident, nombre, ruta)
            if score <= best_score:
                continue
            try:
                _, mapa = fp.elegir_dispositivo({"devices": {ident: ids[ident]}})
                mapa = fp.ajustar_ejes(mapa, ident, codigos, ruta=ruta)
            except fp.Fallo:
                continue
            if all(m["axis"] < len(codigos) for m in mapa):
                best = (ruta, nombre, ident)
                best_score = score
    return best


def _is_virtual_stick(nombre):
    low = (nombre or "").lower()
    return "1234" in low and "bead" in low or "vjoy" in low


def _fallback_gamepad(conectados):
    """Return (path, name, id, device_map) with Mode 2 mapping for physical gamepads."""
    for ruta, nombre, codigos in conectados:
        if len(codigos) < 4 or not _es_mando_gamepad(nombre) or _is_virtual_stick(nombre):
            continue
        is_di = isinstance(ruta, str) and ruta.startswith("dinput:")
        is_xi = isinstance(ruta, str) and ruta.startswith("xinput:")
        if is_xi:
            # XInputMando axis order matches Linux joydev: 0=LX, 1=LY, 2=LT, 3=RX, 4=RY, 5=RT.
            roll_ax, pitch_ax, yaw_ax, gas_ax = 3, 4, 0, 1
        elif is_di and len(codigos) == 4:
            # 4-axis HID DirectInput gamepad (e.g. Switch Pro Controller): [0=X(LX), 1=Y(LY), 2=Z(RX), 3=Rz(RY)].
            roll_ax, pitch_ax, yaw_ax, gas_ax = 2, 3, 0, 1
        elif is_di and len(codigos) == 6:
            # 6-axis HID DirectInput gamepad (e.g. DS4/DualSense): [0=X(LX), 1=Y(LY), 2=Z(RX), 3=Rx(L2), 4=Ry(R2), 5=Rz(RY)].
            roll_ax, pitch_ax, yaw_ax, gas_ax = 2, 5, 0, 1
        elif not IS_WIN and 0 in codigos and 1 in codigos and ((3 in codigos and 4 in codigos) or (2 in codigos and 5 in codigos)):
            # The kernel says which axis is which. A controller without analogue triggers, as the Switch Pro, has
            # none between its sticks: the right one is then 2 and 3, not 3 and 4.
            right = (3, 4) if 3 in codigos and 4 in codigos else (2, 5)
            roll_ax, pitch_ax, yaw_ax, gas_ax = (codigos.index(c) for c in (*right, 0, 1))
        elif len(codigos) >= 5:
            # Standard joydev / Linux gamepad: 0=LX, 1=LY, 3=RX, 4=RY.
            roll_ax, pitch_ax, yaw_ax, gas_ax = 3, 4, 0, 1
        else:
            roll_ax, pitch_ax, yaw_ax, gas_ax = 2, 3, 0, 1
        dev_map = [
            {"axis": roll_ax, "min": -1, "max": 1, "invert": False, "deadband": 0},
            {"axis": pitch_ax, "min": -1, "max": 1, "invert": True, "deadband": 0},
            {"axis": yaw_ax, "min": -1, "max": 1, "invert": False, "deadband": 0.06},
            {"axis": gas_ax, "min": -1, "max": 1, "invert": True, "deadband": 0},
        ]
        return ruta, nombre, "Gamepad Mode 2", dev_map
    return None


def _fallback_edgetx(conectados, allow_gamepads=True):
    """Return (path, name, id, device_map) using profiles/EdgeTX-Mode2.json for 4+ axis radios."""
    edgetx_path = RAIZ / "profiles/EdgeTX-Mode2.json"
    if not edgetx_path.is_file():
        return None
    try:
        edgetx = fp.cargar_perfil(edgetx_path)
        ed_id, _ = fp.elegir_dispositivo(edgetx)
    except fp.Fallo:
        return None
    # 1. Prefer physical non-gamepad 4+ axis radios (EdgeTX / OpenTX).
    for ruta, nombre, codigos in conectados:
        if len(codigos) >= 4 and not _es_mando_gamepad(nombre) and not _is_virtual_stick(nombre):
            return ruta, nombre, ed_id, edgetx["devices"][ed_id]
    # 2. Next allow any physical 4+ axis gamepad only when explicitly permitted.
    if allow_gamepads:
        for ruta, nombre, codigos in conectados:
            if len(codigos) >= 4 and not _is_virtual_stick(nombre):
                return ruta, nombre, ed_id, edgetx["devices"][ed_id]
    # 3. Final fallback: virtual stick (never pick a physical gamepad when allow_gamepads=False).
    for ruta, nombre, codigos in conectados:
        if len(codigos) >= 4 and (allow_gamepads or not _es_mando_gamepad(nombre)):
            return ruta, nombre, ed_id, edgetx["devices"][ed_id]
    return None


def preparar_perfil(estricto=False, conectados=None, aux=None):
    """Write build/launcher-active.json and return (path, pilot_args, warnings).

    The pilot calls it as well, when its controller has been unplugged: with those it may take and
    the button bindings that have changed since it started, if any.
    """
    serie = fp.cargar_perfil(RAIZ / "profiles/GameSir-Mode2.json")
    conectados, avisos = mandos() if conectados is None else conectados, []
    try:
        perfil = leer_exportado(RAIZ / "build/launcher-profile.json")
    except fp.Fallo as e:
        if estricto:
            raise
        avisos.append(f"Perfil exportado descartado ({e}); se usa el de serie.")
        perfil = None
    if perfil is None:
        perfil = serie
    if aux is not None:
        perfil = {**perfil, "aux": aux}
    elegido = dispositivo_compatible(perfil, conectados)
    usando_edgetx = False
    if not elegido:
        elegido = dispositivo_compatible(serie, conectados)
        if elegido:
            if perfil is not serie:
                avisos.append("El perfil no trae este mando: se usan los ejes de serie del GameSir.")
            perfil = {**perfil, "devices": serie["devices"]}
        else:
            edgetx_fb = _fallback_edgetx(conectados, allow_gamepads=False)
            # Only prefer EdgeTX fallback ahead of a physical gamepad when a real non-gamepad radio is attached.
            if edgetx_fb and not _is_virtual_stick(edgetx_fb[1]):
                ruta_js, nombre, ident, ed_map = edgetx_fb
                elegido = (ruta_js, nombre, ident)
                perfil = {**perfil, "devices": {ident: ed_map}}
                usando_edgetx = True
                avisos.append("Using default EdgeTX AETR Mode 2 mapping (open Radio Studio to calibrate).")
            else:
                gp_fb = _fallback_gamepad(conectados)
                if gp_fb:
                    ruta_js, nombre, ident, gp_map = gp_fb
                    elegido = (ruta_js, nombre, ident)
                    perfil = {**perfil, "devices": {ident: gp_map}}
                    avisos.append("Using default Gamepad Mode 2 mapping (open Radio Studio to calibrate).")
                elif edgetx_fb:
                    ruta_js, nombre, ident, ed_map = edgetx_fb
                    elegido = (ruta_js, nombre, ident)
                    perfil = {**perfil, "devices": {ident: ed_map}}
                    usando_edgetx = True
                    avisos.append("Using default EdgeTX AETR Mode 2 mapping (open Radio Studio to calibrate).")
                else:
                    raise Error(SIN_PILOTO, "No hay ningún mando conectado que sirva para este perfil.")
    ruta_js, nombre, ident = elegido
    raw_aux = perfil.get("aux")
    dev_aux = None
    if isinstance(raw_aux, dict):
        # The browser may give the same controller another name than the calibration has.
        claves = [k for k in raw_aux if isinstance(raw_aux[k], dict) and raw_aux[k]]
        aux_id = ident if ident in claves else max(claves, key=lambda k: _ident_matches(k, nombre, ruta_js), default=None)
        if aux_id is not None and (aux_id == ident or _ident_matches(aux_id, nombre, ruta_js)):
            dev_aux = raw_aux[aux_id]
    perfil = {**perfil, "devices": {ident: perfil["devices"][ident]}}
    if dev_aux:
        perfil["aux"] = {aux_id: dev_aux}
    elif "aux" in perfil:
        perfil.pop("aux", None)

    destino = RAIZ / "build/launcher-active.json"
    provisional = destino.with_name(f"{destino.name}.{os.getpid()}.tmp")
    destino.parent.mkdir(exist_ok=True)
    try:
        if IS_WIN:
            provisional.write_text(json.dumps(perfil), encoding="utf-8")
        else:
            with open(os.open(provisional, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as f:
                json.dump(perfil, f)
        os.replace(provisional, destino)
    finally:
        provisional.unlink(missing_ok=True)
    opciones = ["--js", ruta_js, "--wait-low", "--gate-world", "--hot-plug"]
    if nombre == GAMESIR:
        opciones += ["--right-button", "9", "--reset-button", "10", "--view-button", "3"]
    elif not dev_aux:
        avisos.append("Este mando vuela sin botones de enderezar ni de reinicio.")
    return destino, opciones, avisos


# --- Process startup --------------------------------------------------------

def abrir_proceso(orden, registro, **entorno):
    """Spawn detached process so it survives this helper and the bridge."""
    with open(registro, "wb") as salida:
        kwargs = {
            "cwd": RAIZ,
            "stdin": subprocess.DEVNULL,
            "stdout": salida,
            "stderr": subprocess.STDOUT,
            "env": {**os.environ, **entorno},
        }
        if IS_WIN:
            kwargs["creationflags"] = (
                getattr(subprocess, "CREATE_NO_WINDOW", 0)
                | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
            )
        else:
            kwargs["start_new_session"] = True
        return subprocess.Popen(orden, **kwargs)


def puente_vivo():
    try:
        socket.create_connection(PUENTE, timeout=1).close()
        return True
    except OSError:
        return False


def _puentes_locales(binario):
    """Return own-UID PIDs executing `binario` (including stale deleted inodes)."""
    if IS_WIN:
        return []
    resuelto = binario.resolve()
    encontrados = []
    for pid in procesos():
        try:
            if os.stat(f"/proc/{pid}").st_uid != os.getuid():
                continue
            exe = f"/proc/{pid}/exe"
            objetivo = os.readlink(exe)
            ruta_limpia = objetivo.removesuffix(" (deleted)")
            if Path(ruta_limpia).resolve() != resuelto:
                continue
            encontrados.append((pid, objetivo))
        except OSError:
            continue
    return encontrados


def _puente_desactualizado(pid, objetivo, binario):
    if objetivo.endswith(" (deleted)"):
        return True
    try:
        st_proc = os.stat(f"/proc/{pid}/exe")
        st_bin = os.stat(binario)
        return (st_proc.st_dev, st_proc.st_ino) != (st_bin.st_dev, st_bin.st_ino)
    except OSError:
        return False


def _terminar_puente(pid, binario):
    """Send SIGTERM via pidfd to an own-UID stale fpvi_bridge process."""
    try:
        fd = os.pidfd_open(pid)
    except OSError:
        return
    try:
        if any(p == pid for p, _ in _puentes_locales(binario)):
            signal.pidfd_send_signal(fd, signal.SIGTERM)
    except ProcessLookupError:
        pass
    finally:
        os.close(fd)


def asegurar_puente_actualizado():
    """Restart own-UID fpvi_bridge when its running executable is stale or deleted."""
    if IS_WIN:
        return False
    binario = RAIZ / "bridge/build/fpvi_bridge"
    if not binario.is_file():
        return False
    stale = [pid for pid, obj in _puentes_locales(binario) if _puente_desactualizado(pid, obj, binario)]
    if not stale:
        return False
    for pid in stale:
        _terminar_puente(pid, binario)
    fin = time.monotonic() + PLAZO_PARADA
    while time.monotonic() < fin:
        if not any(_puente_desactualizado(p, o, binario) for p, o in _puentes_locales(binario)):
            break
        time.sleep(0.05)
    else:
        raise Error(NO_PARA, "Stale bridge process did not stop in time.")
    registro = RAIZ / "build/launcher-bridge.log"
    abrir_proceso([str(binario)], registro)
    fin = time.monotonic() + PLAZO_INICIO
    while time.monotonic() < fin:
        if puente_vivo():
            return True
        time.sleep(0.05)
    return False


def tecla_camara():
    """Camera toggle key for notices: F7 on PengVIn, cameraKey on Vodka/LARP."""
    try:
        perfil = leer_exportado(RAIZ / "build/launcher-profile.json") or {}
    except fp.Fallo:
        return "F7"
    ident = perfil.get("buildId")
    if ident in (None, "", "auto") or not isinstance(ident, str):
        return "F7"
    build = builds.elegir(ident)
    if not build or build["family"] == "PengVIn":
        return "F7"
    tecla = perfil.get("cameraKey") or TECLA_PREDETERMINADA
    return tecla if tecla in TECLAS else TECLA_PREDETERMINADA


def iniciar():
    """Start pilot, or restart it cleanly with the updated profile."""
    habia = bool(pilotos() or lanzadores())
    sigue = " El piloto anterior sigue en marcha." if habia else ""
    asegurar_puente_actualizado()
    if not puente_vivo():
        raise Error(SIN_PILOTO, "El puente no responde." + sigue)
    try:
        perfil, opciones, avisos = preparar_perfil(estricto=habia)
    except Error as e:
        raise Error(e.codigo, f"{e}{sigue}") from e
    except (fp.Fallo, OSError) as e:
        raise Error(SIN_PILOTO, f"No se puede preparar el perfil: {e}.{sigue}") from e
    detener()
    if habia and not puente_vivo():
        raise Error(SIN_PILOTO, "El puente se ha cerrado con el piloto anterior.")
    tecla = tecla_camara()
    opciones = [*opciones, "--camera-key", tecla]
    registro = RAIZ / "build/launcher-pilot.log"
    if IS_WIN:
        cmd = [sys.executable, "-B", str(RAIZ / "pilot/fpvi_pilot.py"), "--profile", str(perfil), *opciones]
        proceso = abrir_proceso(cmd, registro, FPVI_PUENTE_ACTIVO="1", FPVI_RUNTIME_DIR=fp.runtime_dir())
        _win_pid_file().write_text(str(proceso.pid), encoding="utf-8")
        audio_exe = _find_win_audio_exe()
        if audio_exe is not None and _win_audio_enabled(perfil):
            audio_log = RAIZ / "build/sound.log"
            audio_proc = abrir_proceso(
                [str(audio_exe), "--shm-tune"],
                audio_log,
                FPVI_RUNTIME_DIR=fp.runtime_dir(),
            )
            _win_audio_pid_file().write_text(str(audio_proc.pid), encoding="utf-8")
    else:
        proceso = abrir_proceso([str(RAIZ / "fly-gta.sh"), str(perfil), *opciones], registro,
                                FPVI_PUENTE_ACTIVO="1")
    fin = time.monotonic() + PLAZO_INICIO
    while time.monotonic() < fin:
        if proceso.poll() is not None:
            break
        if "\nConectado." in registro.read_text(errors="replace"):
            return " ".join([f"Piloto {'reiniciado' if habia else 'en marcha'}: activa la cámara con {tecla} y mantén el gas abajo 0,4 s para armar.", *avisos])
        time.sleep(0.05)
    else:
        detener()
    if IS_WIN:
        _stop_win_audio()
    lineas = registro.read_text(errors="replace").strip().splitlines()
    raise Error(SIN_PILOTO, "El piloto no ha arrancado. " + (lineas[-1][:300] if lineas else ""))


def _find_asi(candidates):
    for rel in candidates:
        p = RAIZ / rel
        if p.is_file():
            return p
    return None


def _detect_vise_plugins_dir(exe_dir):
    """If VISE (vise_core.dll + active xinput1_4.dll) is installed next to exe_dir, return its plugins folder."""
    if not (exe_dir / "vise_core.dll").is_file() or not (exe_dir / "xinput1_4.dll").is_file():
        return None
    plugins_rel = "plugins"
    ini_path = exe_dir / "vise.ini"
    if ini_path.is_file():
        try:
            for raw in ini_path.read_text(encoding="utf-8-sig", errors="replace").splitlines():
                line = raw.split(";", 1)[0].split("#", 1)[0].strip()
                if "=" not in line:
                    continue
                k, v = [x.strip() for x in line.split("=", 1)]
                if k.lower() == "plugins_dir" and v and not os.path.isabs(v) and ".." not in Path(v).parts:
                    plugins_rel = v
                    break
        except OSError:
            pass
    return exe_dir / plugins_rel


def _stage_models(target):
    """The 3D models next to the plugin: those made on this computer, or else those of the package."""
    chosen = os.environ.get("FPVI_MODELS_DIR", "").strip()
    folders = [Path(chosen)] if chosen else [RAIZ / "build/models", RAIZ / "plugins/vodka/models"]
    source = next((d for d in folders if any(d.glob("*.ztyp"))), None)
    if source is None:
        return
    (target / "models").mkdir(parents=True, exist_ok=True)
    for f in [*source.glob("*.zdr"), *source.glob("*.ztyp")]:
        to = target / "models" / f.name
        if not to.is_file() or to.read_bytes() != f.read_bytes():
            shutil.copy2(f, to)


def _stage_windows_mods(exe_path, familia, tecla, ident=None):
    """Stage FPVI ASI plugin(s) and fpvi_vodka.ini on native Windows (supporting VISE or standalone host)."""
    host = _find_asi(builds.ASI_HOST_CANDIDATES)
    plugin = _find_asi(builds.ASI_PLUGIN_CANDIDATES)
    if not host or not plugin:
        raise Error(SIN_JUEGO, "Missing fpvi_host.asi or fpvi_vodka.asi.")
    ini_src = _find_asi(("integrations/vodka/fpvi_vodka.ini", "plugins/vodka/fpvi_vodka.ini"))
    ini_text = ini_src.read_text(encoding="utf-8", errors="replace") if ini_src else "[fpvi]\nkey=F4\n"
    out_lines = []
    replaced = False
    for line in ini_text.splitlines():
        if line.strip().startswith("key="):
            out_lines.append(f"key={tecla}")
            replaced = True
        else:
            out_lines.append(line)
    if not replaced:
        out_lines.append(f"key={tecla}")
    ini_body = "\n".join(out_lines) + "\n"
    if ident:
        ini_body = views.ini_with(ini_body, views.windows_values(ident))

    vise_plugins = _detect_vise_plugins_dir(exe_path.parent)
    if vise_plugins is not None:
        try:
            vise_plugins.mkdir(parents=True, exist_ok=True)
            shutil.copy2(plugin, vise_plugins / "fpvi_vodka.asi")
            (vise_plugins / "fpvi_vodka.ini").write_text(ini_body, encoding="utf-8")
            _stage_models(vise_plugins)
            # Remove standalone fpvi_host.asi so VISE hosts fpvi_vodka.asi directly (with native D3D12 overlay).
            for stale in (vise_plugins / "fpvi_host.asi", exe_path.parent / "mods/fpvi_host.asi",
                          exe_path.parent / "mods/fpvi_vodka.asi", exe_path.parent / "mods/fpvi_vodka.ini"):
                try:
                    stale.unlink(missing_ok=True)
                except OSError:
                    pass
            return vise_plugins, {}
        except OSError:
            pass

    target = exe_path.parent / "mods"
    extra_env = {}
    try:
        target.mkdir(parents=True, exist_ok=True)
        probe = target / ".fpvi-write-test"
        probe.write_text("ok", encoding="utf-8")
        probe.unlink(missing_ok=True)
    except OSError:
        target = RAIZ / "build/solo-mods-windows"
        target.mkdir(parents=True, exist_ok=True)
        extra_env["LARP_MODS_DIR"] = str(target)

    shutil.copy2(host, target / "fpvi_host.asi")
    shutil.copy2(plugin, target / "fpvi_vodka.asi")
    (target / "fpvi_vodka.ini").write_text(ini_body, encoding="utf-8")
    _stage_models(target)
    return target, extra_env


def _find_larp_title_exe(pkg_dir, exe_dir):
    """Locate game_scarlett_master.exe via game-dir.txt, LARP_GAME_DIR, or sibling folders."""
    candidates = []
    for gd_file in (pkg_dir / "game-dir.txt", exe_dir / "game-dir.txt"):
        if gd_file.is_file():
            try:
                raw = gd_file.read_text(encoding="utf-8-sig", errors="replace").splitlines()
                if raw and raw[0].strip():
                    candidates.append(Path(raw[0].strip()))
            except OSError:
                pass
    env_gd = os.environ.get("LARP_GAME_DIR", "").strip()
    if env_gd:
        candidates.append(Path(os.path.expandvars(os.path.expanduser(env_gd))))
    parent = pkg_dir.parent
    if parent.is_dir():
        try:
            for entry in sorted(parent.iterdir()):
                if entry.is_dir() and entry != pkg_dir:
                    candidates.append(entry)
        except OSError:
            pass
    for folder in candidates:
        exe = folder / "game_scarlett_master.exe"
        if exe.is_file():
            return exe
    return None


def _build_windows_launch(exe_path, familia):
    """Return (cmd_list, cwd, env_extra, status_msg) for Windows Vodka/LARP builds.

    Rule: if the build has a launcher (GUI .exe or launcher.ps1), open the launcher;
    otherwise launch the game directly (launch.ps1 or `larp.exe run <title> --execute`).
    """
    exe_dir = exe_path.parent
    pkg_dir = exe_dir.parent if exe_dir.name.lower() == "bin" else exe_dir

    # 1. Official GUI launcher executable (e.g. vodka-launcher.exe, larp-launcher.exe).
    names = ("vodka-launcher.exe", "tequila-launcher.exe") if familia == "vodka" else ("larp-launcher.exe", "LarpLauncher.exe")
    for folder in (exe_dir, pkg_dir):
        for n in names:
            cand = builds.en_carpeta(folder, n)
            if cand is not None:
                label = "Vodka" if familia == "vodka" else "LARP"
                return [str(cand)], cand.parent, {}, f"Launcher de {label} abierto: pulsa Jugar en él."

    if familia == "larp":
        # 2. PowerShell GUI launcher (e.g. Larp-amd-4.6.1/bin/launcher.ps1).
        for ps_launcher in (exe_dir / "launcher.ps1", pkg_dir / "bin" / "launcher.ps1", pkg_dir / "launcher.ps1"):
            if ps_launcher.is_file():
                cmd = ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-STA", "-File", str(ps_launcher)]
                return cmd, pkg_dir, {}, "Launcher de LARP abierto: pulsa Jugar en él."

        # 3. Direct non-interactive launch script (e.g. Larp-1.3.1-amd/bin/launch.ps1; avoids .cmd pause).
        for ps_direct in (exe_dir / "launch.ps1", pkg_dir / "bin" / "launch.ps1", pkg_dir / "launch.ps1"):
            if ps_direct.is_file():
                cmd = ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(ps_direct)]
                if (pkg_dir / "series-s.cmd").is_file():
                    cmd.append("-SeriesS")
                return cmd, pkg_dir, {}, "Juego abriéndose."

        # 4. Direct larp.exe invocation when neither launcher nor launch.ps1 is present.
        title_exe = _find_larp_title_exe(pkg_dir, exe_dir)
        if title_exe is None:
            raise Error(SIN_JUEGO, "No se encontró game_scarlett_master.exe; configura game-dir.txt en la build de LARP.")
        env_extra = {
            "LARP_CACHE_DIR": str(pkg_dir / "cache"),
            "LARP_DATA_DIR": str(pkg_dir / "data"),
        }
        if (exe_dir / "dlss").is_dir():
            env_extra["LARP_DLSS_PATH"] = str(exe_dir / "dlss")
        if (exe_dir / "fsr").is_dir():
            env_extra["LARP_FSR_PATH"] = str(exe_dir / "fsr")
        cmd = [str(exe_path), "run", str(title_exe), "--execute", "--console", "series-s", "--", "-skipToIIS"]
        return cmd, pkg_dir, env_extra, "Juego abriéndose."

    # Non-LARP build without a separate launcher executable: launch directly.
    return [str(exe_path)], exe_dir, {}, "Juego abriéndose."


def _pick_windows_launcher(exe_path, familia):
    """Backward-compatible wrapper returning executable path from _build_windows_launch."""
    cmd, _, _, _ = _build_windows_launch(exe_path, familia)
    return Path(cmd[0])


def elegir_juego():
    """Return (launcher_path, env_overrides) for the selected buildId."""
    try:
        perfil = leer_exportado(RAIZ / "build/launcher-profile.json") or {}
        ident = perfil.get("buildId")
    except fp.Fallo:
        return RAIZ / "open-pengvin.sh", {}
    if ident in (None, "", "auto"):
        if IS_WIN:
            raise Error(SIN_BUILD, "Select a Vodka or LARP build first.")
        return RAIZ / "open-pengvin.sh", {}
    build = builds.elegir(ident) if isinstance(ident, str) else None
    if not build or build["family"] not in ("PengVIn", "Vodka", "LARP"):
        raise Error(SIN_BUILD, "La versión del juego elegida ya no está o no es compatible.")
    if build["family"] != "PengVIn":
        tecla = perfil.get("cameraKey") or TECLA_PREDETERMINADA
        if tecla not in TECLAS:
            raise Error(SIN_TECLA, f"La tecla {tecla!s:.8} choca con Vodka o no es válida; elige una de {', '.join(TECLAS)}.")
        familia = build["family"].lower()
        if IS_WIN:
            return Path(build["real"]), {"FPVI_EXE": str(build["real"]),
                                         "FPVI_BUILD": build.get("id") or "",
                                         "FPVI_FAMILIA": familia,
                                         "FPVI_TECLA": tecla}
        return RAIZ / "open-windows.sh", {"FPVI_EXE": str(build["real"]),
                                           "FPVI_BUILD": build.get("id") or "",
                                           "FPVI_FAMILIA": familia,
                                           "FPVI_TECLA": tecla}
    if IS_WIN:
        raise Error(SIN_BUILD, "PengVIn is only supported on Linux.")
    entorno = {"PENGVIN_EXE": str(build["real"])}
    if build["home"]:
        entorno["PENGVIN_HOME"] = str(build["home"])
    return RAIZ / "open-pengvin.sh", entorno


def lanzar_todo():
    """Validate build before restarting pilot. Never launch duplicate game instances."""
    if juego_abierto():
        return f"{iniciar()}\nEl juego ya estaba abierto."
    elegir_juego()
    print(iniciar(), flush=True)
    return abrir_juego()


def _staged_inis(exe):
    """Copies of fpvi_vodka.ini that open-windows.sh may make, with what tells a new one apart."""
    out = {}
    for p in (Path(exe).parent / "mods/fpvi_vodka.ini", RAIZ / "build/solo-mods-windows/fpvi_vodka.ini"):
        try:
            st = p.stat()
            out[p] = (st.st_mtime_ns, st.st_ino, st.st_size)
        except OSError:
            out[p] = None
    return out


def _apply_views(proceso, exe, ident, antes):
    """The script copies the ini as shipped. Put the user's choices in it, long before Wine reads it."""
    fin, previo = time.monotonic() + PLAZO_INI, antes
    while time.monotonic() < fin:
        ahora = _staged_inis(exe)
        for p, stamp in ahora.items():
            # New, not empty and the same as a moment ago: sed has finished with it.
            if stamp and stamp[2] and stamp != antes[p] and stamp == previo[p]:
                views.apply_to_ini(p, ident)
                return
        if proceso.poll() is not None:
            return
        previo = ahora
        time.sleep(0.03)


def abrir_juego():
    if juego_abierto():
        return "El juego ya estaba abierto."
    guion_juego, entorno = elegir_juego()
    registro = RAIZ / "build/launcher-game.log"
    if IS_WIN:
        familia = entorno["FPVI_FAMILIA"]
        tecla = entorno["FPVI_TECLA"]
        _, extra_env = _stage_windows_mods(guion_juego, familia, tecla, entorno.get("FPVI_BUILD"))
        launch_cmd, launch_cwd, launch_env, launch_msg = _build_windows_launch(guion_juego, familia)
        win_env = {
            **entorno,
            **extra_env,
            **launch_env,
            "FPVI_RUNTIME_DIR": fp.runtime_dir(),
            "LARP_NO_MODS": "0",
            "LARP_SAFE_MODE": "0",
        }
        with open(registro, "wb") as salida:
            subprocess.Popen(
                launch_cmd,
                cwd=launch_cwd,
                stdin=subprocess.DEVNULL,
                stdout=salida,
                stderr=subprocess.STDOUT,
                env={**os.environ, **win_env},
                creationflags=getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0),
            )
        return launch_msg

    exe, ident = entorno.get("FPVI_EXE"), entorno.get("FPVI_BUILD")
    antes = _staged_inis(exe) if ident else None
    proceso = abrir_proceso([str(guion_juego)], registro, **entorno)
    if ident:
        try:
            _apply_views(proceso, exe, ident, antes)
        except (views.Bad, OSError) as e:
            print(f"fpvi_vodka.ini: {e}", file=sys.stderr)
    try:
        proceso.wait(PLAZO_JUEGO)
    except subprocess.TimeoutExpired:
        proceso.returncode = 0
        log_text = registro.read_text(errors="replace")
        if "FPVI: launcher de PengVIn abierto" in log_text:
            return "Launcher de PengVIn abierto: pulsa Jugar en él."
        if "FPVI: launcher de Vodka abierto" in log_text:
            return "Launcher de Vodka abierto: pulsa Jugar en él."
        return "Juego abriéndose."
    lineas = registro.read_text(errors="replace").strip().splitlines()
    raise Error(SIN_JUEGO, "El juego no se ha abierto. " + (lineas[-1][:300] if lineas else ""))


def _acquire_lock():
    if IS_WIN:
        lock_path = RAIZ / "build/launcher.lock"
        lock_path.parent.mkdir(parents=True, exist_ok=True)
        fh = open(lock_path, "a+b")
        try:
            fh.seek(0)
            msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError:
            fh.close()
            raise Error(OCUPADO, "Hay otra orden en curso.") from None
        return fh
    fd = os.open(RAIZ / "launcher", os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        os.close(fd)
        raise Error(OCUPADO, "Hay otra orden en curso.") from None
    return fd


def _release_lock(lock):
    if lock is None:
        return
    if IS_WIN:
        try:
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_UNLCK, 1)
        except OSError:
            pass
        lock.close()
    else:
        os.close(lock)


def ask(raw):
    """Answer one question of the Dashboard. Never starts or stops the pilot or the game."""
    try:
        q = json.loads(raw)
    except (ValueError, RecursionError):
        q = None
    if not isinstance(q, dict):
        return {"error": "bad_request"}
    what, path = q.get("ask"), q.get("path")
    if path is not None and not isinstance(path, str):
        return {"error": "bad_request"}
    if what == "folders":
        return folders.listing(path)
    if what == "choose":
        return folders.choose(path, q.get("lang") == "es")
    if what == "update":
        install = q.get("install")
        if install is not None and not isinstance(install, str):
            return {"error": "bad_request"}
        return update.ask(install, juego_abierto)
    if what == "views":
        change = q.get("set")
        if change is None:
            return views.ask(q.get("build"), None, juego_abierto())
        cerrojo = None
        try:
            # A launch in progress is copying these files.
            cerrojo = _acquire_lock()
            return views.ask(q.get("build"), change, juego_abierto())
        except Error:
            return {"error": "busy"}
        finally:
            _release_lock(cerrojo)
    return {"error": "bad_request"}


def main(argv):
    if argv == ["ask"]:
        answer = ask(sys.stdin.buffer.read(16 * 1024 + 1))
        # Names as they are: the bridge does not read \\u escapes, and an accent would lose the answer.
        sys.stdout.buffer.write(json.dumps(answer, ensure_ascii=False).encode("utf-8", "replace") + b"\n")
        return BIEN
    acciones = {"stop": detener, "start": iniciar, "launch": lanzar_todo}
    if len(argv) != 1 or argv[0] not in acciones:
        print("Uso: control.py stop|start|launch|ask", file=sys.stderr)
        return USO
    cerrojo = None
    try:
        cerrojo = _acquire_lock()
        print(acciones[argv[0]](), flush=True)
        return BIEN
    except Error as e:
        print(e, file=sys.stderr)
        return e.codigo
    except OSError as e:
        print(f"Error: {e}", file=sys.stderr)
        return 1
    finally:
        _release_lock(cerrojo)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
