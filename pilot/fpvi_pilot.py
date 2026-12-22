#!/usr/bin/env python3
"""Vuela FPVI en segundo plano desde una emisora o mando /dev/input/jsN. Ver README.md."""
import argparse
import errno
import http.client
import json
import math
import mmap
import os
import re
import select
import signal
import struct
import sys
import threading
import time

IS_WIN = os.name == "nt"
if IS_WIN:
    import ctypes
    import msvcrt
    fcntl = None
else:
    import fcntl
    ctypes = None
    msvcrt = None

SERVIDOR = ("127.0.0.1", 8765)
ESPERA_HTTP = 1.5            # s, como la UI
PERIODO = 10_000_000         # ns: 100 Hz (HTTP fallback)
SHM_PERIODO_MS = 4           # ms: 250 Hz (SHM v3 fast path)
PASOS_POR_CICLO = 4          # pasos de 400 Hz
MAX_CICLOS = 10              # 40 pasos, el máximo de /step

# Shared memory v4 layout (matches include/fpv/ipc.hpp static_asserts)
SHM_MAGIC = 0x53565046
SHM_VERSION = 4
SHM_SIZE = 8192
SHM_FLAGS_OFF = 8
SHM_BRIDGE_HB_OFF = 16
SHM_CONSUMER_HB_OFF = 24
SHM_POSE_GEN_OFF = 64
SHM_POSE_CURR_SEQ_OFF = 72 + 152  # offsetof(poses) + sizeof(PosePayload)
SHM_CONTACT_GEN_OFF = 384
SHM_CONTACT_SEQ_OFF = 392
SHM_RC_GEN_OFF = 1984
SHM_RC_INPUT_OFF = 1992
SHM_RC_STRUCT = struct.Struct("<QQ4fBBBBI")  # 40 bytes
SHM_FLAG_BRIDGE_ACTIVE = 1 << 0
SHM_FLAG_CONSUMER_ATTACHED = 1 << 1
SHM_FLAG_CAMERA_FLYING = 1 << 2
SHM_FLAG_WAITING_FOR_GAS = 1 << 3
SHM_FLAG_SHM_RC_ACTIVE = 1 << 8
SHM_FLAG_CUSTOM_SPAWN_SET = 1 << 9
SHM_FLAG_MENU_PAUSE_ACTIVE = 1 << 10
SHM_CONTACT_MAX_LAG = 120
SHM_SEQLOCK_RETRIES = 16
SHM_CONSUMER_TIMEOUT_NS = 600_000_000
SHM_BRIDGE_TIMEOUT_NS = 2_000_000_000
CAM_OFF_DISARM_S = 0.250
ARM_TOGGLE_GRACE_S = 0.600
GAS_BAJO = 0.06              # mismo umbral que la UI
ASENTAMIENTO = 0.5           # s de lectura antes de comprobar el gas
PULSACION = 1.5              # s que hay que mantener el botón de reinicio
PULSACION_ENDEREZAR = 0.6    # s para el botón de enderezar
GAS_MANTENIDO = 0.2          # s de gas en reposo que piden --wait-low y --gate-world
NEUTRO_3D = 0.05             # semiancho del centro del gas en 3D, el del puente
RATE, TRES_D = 0, 3          # modos de POST /mode
VIGILANCIA = 1.0             # s entre consultas de /status mientras no hay entorno
LIBRE = 1.5                  # s sin actividad ajena antes de recuperar el juego
RECONEXION = 15              # s que se espera a un puente que ha dejado de responder
NADA, REINICIAR, ENDEREZAR = 0, 1, 2  # /step and SHM command codes
CMD_CYCLE_OSD = 3
CMD_CYCLE_PID = 4
CMD_SET_SPAWN = 5
CMD_TOGGLE_ARM = 7
PULSACION_ARM = 0.05
AUX_SLOTS = ("arm", "turtle", "respawn", "set_spawn", "flight_mode", "cycle_pid", "cycle_osd")
FLIGHT_MODE_CYCLE = (0, 2, 1)  # Acro -> Horizon -> Angle -> Acro
DEADBAND_MAX = 0.25          # mismo límite que la UI
CANALES = ("roll", "pitch", "yaw", "gas")

# <linux/joystick.h>
EVENTO = struct.Struct("=IhBB")  # tiempo, valor, tipo, número
BOTON, EJE, INICIAL = 0x01, 0x02, 0x80


def _ior(numero, tam):
    return 2 << 30 | tam << 16 | ord("j") << 8 | numero


class Fallo(Exception):
    """Error previsto; su texto se muestra al usuario."""


class Rechazo(Fallo):
    """El servidor ha respondido, pero con un estado distinto de 200."""

    def __init__(self, texto, estado):
        super().__init__(texto)
        self.estado = estado


def aviso(texto):
    try:
        print(texto, file=sys.stderr, flush=True)
    except (OSError, ValueError):
        pass  # terminal cerrada: no debe impedir la parada


# --- Perfil ---------------------------------------------------------------

def _numero(v, lo, hi, nombre, entero=True):
    if (isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v)
            or not lo <= v <= hi or (entero and v != int(v))):
        raise Fallo(f"Perfil: {nombre} debe ser un {'entero' if entero else 'número'} "
                    f"entre {lo} y {hi}, no {v!r}")
    return int(v) if v == int(v) else v


def _filas(perfil, clave, columnas):
    filas = perfil.get(clave)
    if (not isinstance(filas, list) or len(filas) != 3
            or any(not isinstance(f, list) or len(f) < columnas for f in filas)):
        raise Fallo(f"Perfil: «{clave}» debe tener 3 filas de al menos {columnas} valores")
    return [f[:columnas] for f in filas]


def cuerpo_perfil(perfil):
    """Los 19 campos de POST /profile, o 25 (D_min y FF por eje) si `tuned` es true."""
    campos = [_numero(v, 0, 255, "PID") for f in _filas(perfil, "pid", 3) for v in f]
    for fila in _filas(perfil, "rates", 3):
        campos += [_numero(v, 0, hi, n) for v, hi, n in
                   zip(fila, (255, 100, 99), ("RC Rate", "Expo", "Super"))]
    campos.append(int(bool(perfil.get("doubleRotation"))))
    if perfil.get("tuned") is True:
        campos += [_numero(v, 0, hi, n) for f in _filas(perfil, "pid", 5)
                   for v, hi, n in zip(f[3:], (255, 2000), ("D_min", "FF"))]
    return " ".join(map(str, campos))


# POST /craft, en orden: clave, mínimo, máximo, valor si falta, entero. Límites de bridge/README.md.
MONTAJE = (("massG", 150, 1200, 315, False), ("cells", 2, 6, 4, True),
           ("capacityMah", 450, 6000, 1300, False), ("kv", 1000, 3500, 2500, False),
           ("diameterIn", 3, 7, 5.1, False), ("pitchIn", 2, 6, 4.6, False),
           ("blades", 2, 4, 3, True))
GRUPOS = ("battery", "esc", "motor", "prop", "frame")


def cuerpo_montaje(perfil):
    """Cuerpo de POST /craft (qa/catalog.md); None si el perfil no trae componentes.

    7 números, más un 1 si emula la batería; con `modelId` o `parts`, la forma larga con ids.
    """
    if "craft" not in perfil:
        return None
    craft = perfil["craft"]
    if not isinstance(craft, dict):
        raise Fallo("Perfil: «craft» no es un objeto")
    if "modelId" in craft or "parts" in craft:
        piezas = craft.get("parts", {})
        if not isinstance(piezas, dict):
            raise Fallo("Perfil: «craft.parts» no es un objeto")
        # Con ids valen también los valores propios de la pieza: los límites los comprueba el puente.
        campos = [_numero(craft.get(k, v), 0, 1e6, f"craft.{k}", entero)
                  for k, _, _, v, entero in MONTAJE]
        campos += [int(craft.get("emulate") is True),
                   _numero(craft.get("modelId", 0), 0, 1e6, "craft.modelId")]
        campos += [_numero(piezas.get(g, 0), 0, 1e6, f"craft.parts.{g}") for g in GRUPOS]
    else:
        campos = [_numero(craft.get(k, v), lo, hi, f"craft.{k}", entero)
                  for k, lo, hi, v, entero in MONTAJE]
        if craft.get("emulate") is True:
            campos.append(1)
    return " ".join(map(str, campos))


def modo_vuelo(perfil):
    """`flightMode`: 0 Rate, 1 Angle, 2 Horizon, 3 3D. Ver qa/modos.md."""
    return _numero(perfil.get("flightMode", RATE), RATE, TRES_D, "flightMode")


def cuerpo_camara(perfil):
    camara = perfil.get("camera", {})
    if not isinstance(camara, dict):
        raise Fallo("Perfil: «camera» no es un objeto")
    tilt = _numero(camara.get("tilt", 10), 0, 65, "la inclinación", entero=False)
    fov = _numero(camara.get("fov", 110), 65, 155, "el FOV", entero=False)
    return f"1 {tilt} {fov}"


def cuerpo_osd(perfil):
    """POST /osd payload (JSON for `camera.bf`, 16 ints for `camera.sim`, else 12/44 ints)."""
    camara = perfil.get("camera", {})
    if not isinstance(camara, dict):
        return None
    if "bf" in camara:
        bf = camara["bf"]
        if not isinstance(bf, dict):
            raise Fallo("Invalid Betaflight OSD config")
        payload = {"bf": 1}
        for clave in ("hud", "cross"):
            valor = camara.get(clave, bf.get(clave, True))
            if not isinstance(valor, bool):
                raise Fallo(f"Invalid OSD boolean field: {clave}")
            payload[clave] = valor
        for clave, lo, hi in (
            ("format", 0, 2), ("profile", 0, 2), ("font", 0, 3), ("stickMode", 1, 4),
            ("warnCell", 250, 420), ("critCell", 250, 420), ("warnMah", 0, 20000),
            ("warnFly", 0, 3600),
        ):
            if clave in bf:
                payload[clave] = _numero(bf[clave], lo, hi, f"bf.{clave}")
        for clave in ("imperial", "postStats", "groundSpeed"):
            if clave in bf:
                if not isinstance(bf[clave], bool):
                    raise Fallo(f"Invalid OSD boolean field: bf.{clave}")
                payload[clave] = bf[clave]
        for clave in ("craft", "pilot"):
            if clave in bf:
                texto = bf[clave]
                if not isinstance(texto, str) or len(texto) > 16:
                    raise Fallo(f"Invalid OSD text field: bf.{clave}")
                payload[clave] = texto
        if "elems" in bf:
            elems = bf["elems"]
            if not isinstance(elems, list) or len(elems) != 32:
                raise Fallo("Invalid OSD elems list (expected 32 slots)")
            limpio = []
            for slot in elems:
                if not isinstance(slot, list) or len(slot) != 4:
                    raise Fallo("Invalid OSD elem slot (expected [col,row,mask,flags])")
                limpio.append([_numero(x, 0, 255, "bf.elems") for x in slot])
            payload["elems"] = limpio
        return json.dumps(payload, ensure_ascii=True, separators=(",", ":"))
    if "sim" in camara:
        sim = camara["sim"]
        bounds = (
            (1, 4), (0, 1), (0, 1), (0, 6), (0, 3), (0, 1), (1, 4),
            (0, 2), (0, 1), (0, 1), (0, 1), (0, 1), (0, 0), (0, 0),
        )
        if not isinstance(sim, list) or len(sim) != len(bounds):
            raise Fallo("Invalid sim HUD config")
        campos = []
        for clave in ("hud", "cross"):
            valor = camara.get(clave, True)
            if not isinstance(valor, bool):
                raise Fallo(f"Perfil: «{clave}» debe ser true o false, no {valor!r}")
            campos.append(int(valor))
        campos += [_numero(x, lo, hi, "sim HUD config") for x, (lo, hi) in zip(sim, bounds)]
        return " ".join(map(str, campos))
    if "positions" not in camara:
        return None
    pares = camara["positions"]
    if (not isinstance(pares, list) or len(pares) != 5
            or any(not isinstance(par, list) or len(par) != 2 for par in pares)):
        raise Fallo("Perfil: «positions» debe tener 5 pares de porcentajes")
    campos = []
    for clave in ("hud", "cross"):
        valor = camara.get(clave, True)
        if not isinstance(valor, bool):
            raise Fallo(f"Perfil: «{clave}» debe ser true o false, no {valor!r}")
        campos.append(int(valor))
    campos += [_numero(v, 3, 97, "la posición del OSD") for par in pares for v in par]
    if "layout" in camara:
        layout = camara["layout"]
        limits = [131071, 2, 1, 2, 3, 2, 42, 1, 1, 1] + [97]*22
        if not isinstance(layout, list) or len(layout) != len(limits):
            raise Fallo("Invalid OSD layout")
        campos += [_numero(x, 0 if i < 10 else 3, limits[i], "OSD layout")
                   for i, x in enumerate(layout)]
    return " ".join(map(str, campos))


def elegir_dispositivo(perfil, pedido=None):
    """Devuelve (id, mapa). `pedido` es el id completo o un fragmento único."""
    todos = perfil.get("devices")
    if not isinstance(todos, dict) or not todos:
        raise Fallo("El perfil no tiene dispositivos: abre Receptor en la UI y exporta de nuevo")
    if pedido is None:
        ids = list(todos)
        problema = "Hay varios dispositivos; elige uno con --device"
    elif pedido in todos:
        ids = [pedido]
    else:
        ids = [i for i in todos if pedido and pedido.lower() in i.lower()]
        problema = f"--device {pedido!r} no identifica un único dispositivo"
    if len(ids) != 1:
        raise Fallo(problema + ":\n" + "\n".join(f"  {i}" for i in todos))
    mapa = todos[ids[0]]
    if not isinstance(mapa, list) or len(mapa) != 4 or not all(isinstance(m, dict) for m in mapa):
        raise Fallo("Perfil: el dispositivo debe tener cuatro canales")
    limpio = []
    for nombre, m in zip(CANALES, mapa):
        eje = _numero(m.get("axis"), 0, 63, f"el eje de {nombre}")
        lo = _numero(m.get("min"), -2, 2, f"min de {nombre}", entero=False)
        hi = _numero(m.get("max"), -2, 2, f"max de {nombre}", entero=False)
        if lo >= hi:
            raise Fallo(f"Perfil: calibración vacía o invertida en {nombre}; repítela en Receptor")
        zona = _numero(m.get("deadband", 0), 0, DEADBAND_MAX, f"deadband de {nombre}",
                       entero=False)
        entry = {"axis": eje, "min": lo, "max": hi, "invert": bool(m.get("invert")),
                 "deadband": zona}
        if "center" in m and m["center"] is not None:
            ctr = _numero(m["center"], -2, 2, f"center of {nombre}", entero=False)
            if not (lo < ctr < hi):
                raise Fallo(f"Profile: center of {nombre} must be strictly between min and max")
            entry["center"] = ctr
        limpio.append(entry)
    if len({m["axis"] for m in limpio}) != 4:
        raise Fallo("Asigna cuatro ejes distintos en Receptor")
    return ids[0], limpio


def cargar_perfil(ruta):
    try:
        with open(ruta, encoding="utf-8-sig") as f:
            perfil = json.load(f)
    except (OSError, ValueError) as e:
        raise Fallo(f"No se puede leer el perfil {ruta}: {e}") from e
    if not isinstance(perfil, dict):
        raise Fallo("El perfil no es un objeto JSON")
    return perfil


# --- Mando ----------------------------------------------------------------

def parsear_aux(perfil, ident):
    """Validate optional profile.aux[ident] bindings for buttons and 2/3-pos axes."""
    todos = perfil.get("aux")
    if not isinstance(todos, dict):
        return {}
    crudo = todos.get(ident)
    if not isinstance(crudo, dict):
        return {}
    limpio = {}
    for slot in AUX_SLOTS:
        b = crudo.get(slot)
        if not isinstance(b, dict):
            continue
        kind = b.get("kind")
        if kind == "button":
            try:
                idx = _numero(b.get("index"), 0, 255, f"aux.{slot}.index", entero=True)
            except Fallo:
                continue
            limpio[slot] = {"kind": "button", "index": idx}
        elif kind == "axis":
            try:
                eje = _numero(b.get("axis"), 0, 63, f"aux.{slot}.axis", entero=True)
                lo = _numero(b.get("min", -1), -2, 2, f"aux.{slot}.min", entero=False)
                hi = _numero(b.get("max", 1), -2, 2, f"aux.{slot}.max", entero=False)
            except Fallo:
                continue
            if lo >= hi:
                continue
            limpio[slot] = {"kind": "axis", "axis": eje, "min": lo, "max": hi,
                            "invert": bool(b.get("invert", False))}
    return limpio


def _aux_axis_norm(raw, binding):
    lo, hi = binding["min"], binding["max"]
    mid = (lo + hi) / 2.0
    half = (hi - lo) / 2.0
    if half <= 0:
        return 0.0
    u = max(-1.0, min(1.0, (raw - mid) / half))
    return -u if binding.get("invert") else u


class AuxController:
    """Evaluates AUX button and 2/3-position axis bindings at loop rate."""

    def __init__(self, bindings, initial_mode=RATE):
        self.bindings = dict(bindings or {})
        self._prev_btn = {}
        self._prev_zone = {}
        self.flight_mode = initial_mode if initial_mode in FLIGHT_MODE_CYCLE else RATE

    def _btn_down(self, mando, idx):
        return idx in mando.pulsados

    def _zone_2pos(self, slot, u):
        prev = self._prev_zone.get(slot)
        if u >= 0.25:
            return "high"
        if u <= -0.25:
            return "low"
        return prev if prev in ("low", "high") else "low"

    def _zone_3pos(self, slot, u):
        prev = self._prev_zone.get(slot)
        if u < -0.33:
            return "low"
        if u > 0.33:
            return "high"
        if -0.25 <= u <= 0.25:
            return "mid"
        return prev or "mid"

    def sync_initial(self, mando):
        self._prev_btn.clear()
        self._prev_zone.clear()
        for slot, b in self.bindings.items():
            if b["kind"] == "button":
                self._prev_btn[slot] = self._btn_down(mando, b["index"])
            elif b["kind"] == "axis" and b["axis"] in mando.ejes:
                u = _aux_axis_norm(mando.ejes[b["axis"]], b)
                if slot == "flight_mode":
                    self._prev_zone[slot] = self._zone_3pos(slot, u)
                    self.flight_mode = {"low": 0, "mid": 2, "high": 1}[self._prev_zone[slot]]
                else:
                    self._prev_zone[slot] = self._zone_2pos(slot, u)

    def poll(self, mando):
        ev = {
            "arm_toggle": False,
            "arm_switch": None,
            "arm_switch_state": None,
            "turtle": False,
            "respawn": False,
            "set_spawn": False,
            "cycle_pid": False,
            "cycle_osd": False,
            "flight_mode": None,
        }
        for slot, b in self.bindings.items():
            if b["kind"] == "button":
                down = self._btn_down(mando, b["index"])
                prev = self._prev_btn.get(slot, False)
                self._prev_btn[slot] = down
                if down and not prev:
                    if slot == "arm":
                        ev["arm_toggle"] = True
                    elif slot == "flight_mode":
                        idx = FLIGHT_MODE_CYCLE.index(self.flight_mode) if self.flight_mode in FLIGHT_MODE_CYCLE else 0
                        self.flight_mode = FLIGHT_MODE_CYCLE[(idx + 1) % len(FLIGHT_MODE_CYCLE)]
                        ev["flight_mode"] = self.flight_mode
                    elif slot in ev:
                        ev[slot] = True
            elif b["kind"] == "axis" and b["axis"] in mando.ejes:
                u = _aux_axis_norm(mando.ejes[b["axis"]], b)
                prev = self._prev_zone.get(slot)
                if slot == "flight_mode":
                    zone = self._zone_3pos(slot, u)
                    self._prev_zone[slot] = zone
                    if prev is not None and zone != prev:
                        mode = {"low": 0, "mid": 2, "high": 1}[zone]
                        self.flight_mode = mode
                        ev["flight_mode"] = mode
                elif slot == "arm":
                    zone = self._zone_2pos(slot, u)
                    self._prev_zone[slot] = zone
                    state = (zone == "high")
                    ev["arm_switch_state"] = state
                    if prev is not None and zone != prev:
                        ev["arm_switch"] = state
                else:
                    zone = self._zone_2pos(slot, u)
                    self._prev_zone[slot] = zone
                    if prev is not None and zone == "high" and prev != "high":
                        ev[slot] = True
        return ev


def normalizar(valor, m):
    """Radio.normalize from radio/radio.js, honoring optional asymmetric `center` (subtrim)."""
    if m.get("center") is not None:
        centro = m["center"]
        medio = (m["max"] - centro) if valor >= centro else (centro - m["min"])
        if medio <= 0:
            return 0.0
    else:
        centro, medio = (m["min"] + m["max"]) / 2, (m["max"] - m["min"]) / 2
    v = max(-1.0, min(1.0, (valor - centro) / medio))
    zona = m.get("deadband", 0)
    if abs(v) <= zona:
        return 0.0
    # Reescalado: la salida arranca en 0 al salir de la zona muerta.
    v = math.copysign((abs(v) - zona) / (1 - zona), v)
    return -v if m["invert"] else v


def runtime_dir():
    """Return universal private runtime directory on POSIX and Windows."""
    override = os.environ.get("FPVI_RUNTIME_DIR", "").strip()
    if override:
        base = os.path.expandvars(os.path.expanduser(override))
        if os.path.isabs(base):
            try:
                os.makedirs(base, mode=0o700, exist_ok=True)
            except OSError:
                pass
            return base
    if IS_WIN:
        local = os.environ.get("LOCALAPPDATA", "").strip()
        base = os.path.join(local, "FPVI", "runtime") if local else os.path.join(
            os.environ.get("TEMP", os.getcwd()), "fpvi-runtime"
        )
        try:
            os.makedirs(base, exist_ok=True)
        except OSError:
            pass
        return base
    xdg = os.environ.get("XDG_RUNTIME_DIR", "").strip()
    if xdg and os.path.isabs(xdg):
        return xdg
    fallback = f"/tmp/fpvi-{os.getuid()}"
    try:
        os.makedirs(fallback, mode=0o700, exist_ok=True)
        os.chmod(fallback, 0o700)
    except OSError:
        pass
    return fallback


class _WinControllerBase:
    """Base interface matching Mando for zero-dependency Windows controllers."""

    def __init__(self, nombre, codigos, botones=16):
        self.fd = None
        self.nombre = nombre
        self.codigos = list(codigos)
        self.botones = botones
        self.ejes = {}
        self.pulsados = {}
        self._prev_buttons = 0

    def cerrar(self):
        pass

    def _update_buttons(self, mask):
        now = time.monotonic()
        changed = mask ^ self._prev_buttons
        for idx in range(self.botones):
            bit = 1 << idx
            if changed & bit:
                if mask & bit:
                    self.pulsados[idx] = now
                else:
                    self.pulsados.pop(idx, None)
        self._prev_buttons = mask

    def canales(self, mapa):
        rc = []
        for nombre, m in zip(CANALES, mapa):
            if m["axis"] not in self.ejes:
                raise Fallo(f"Controller is missing axis {m['axis'] + 1} assigned to {nombre}")
            rc.append(normalizar(self.ejes[m["axis"]], m))
        rc[3] = (rc[3] + 1) / 2
        return rc

    def mantenido(self, boton, duracion=None):
        duracion = PULSACION if duracion is None else duracion
        desde = self.pulsados.get(boton)
        if desde is None or time.monotonic() - desde < duracion:
            return False
        del self.pulsados[boton]
        return True


def _load_xinput():
    if not IS_WIN or ctypes is None:
        return None
    for dll_name in ("xinput1_4", "xinput1_3", "xinput9_1_0"):
        try:
            return ctypes.WinDLL(dll_name)
        except OSError:
            continue
    return None


def _xinput_structs():
    import ctypes

    class XINPUT_GAMEPAD(ctypes.Structure):
        _fields_ = [
            ("wButtons", ctypes.c_ushort),
            ("bLeftTrigger", ctypes.c_ubyte),
            ("bRightTrigger", ctypes.c_ubyte),
            ("sThumbLX", ctypes.c_short),
            ("sThumbLY", ctypes.c_short),
            ("sThumbRX", ctypes.c_short),
            ("sThumbRY", ctypes.c_short),
        ]

    class XINPUT_STATE(ctypes.Structure):
        _fields_ = [
            ("dwPacketNumber", ctypes.c_uint),
            ("Gamepad", XINPUT_GAMEPAD),
        ]

    return XINPUT_STATE


class XInputMando(_WinControllerBase):
    """Zero-dependency Windows XInput reader via ctypes."""

    # Map XInput wButtons bits to Linux joydev button indices.
    _BUTTON_MAP = (
        (12, 0),   # A
        (13, 1),   # B
        (14, 2),   # X
        (15, 3),   # Y
        (8, 4),    # LB
        (9, 5),    # RB
        (5, 6),    # Back
        (4, 7),    # Start
        (10, 8),   # Guide
        (6, 9),    # LThumb / L3
        (7, 10),   # RThumb / R3
        (0, 11),   # DUp
        (1, 12),   # DDown
        (2, 13),   # DLeft
        (3, 14),   # DRight
    )

    def __init__(self, index, dll):
        # Match Linux joydev axis order: [ABS_X, ABS_Y, ABS_Z, ABS_RX, ABS_RY, ABS_RZ].
        super().__init__("GameSir T4 Kaleid", [0, 1, 2, 3, 4, 5], 16)
        self.index = index
        self._dll = dll
        self._state_cls = _xinput_structs()

    def leer(self):
        import ctypes

        st = self._state_cls()
        res = self._dll.XInputGetState(self.index, ctypes.byref(st))
        if res != 0:
            raise Fallo("Controller disconnected")
        gp = st.Gamepad
        self.ejes[0] = max(-1.0, min(1.0, gp.sThumbLX / 32767.0))       # Yaw / LX
        self.ejes[1] = max(-1.0, min(1.0, -gp.sThumbLY / 32767.0))      # Throttle / LY (+1 down, -1 up)
        self.ejes[2] = (gp.bLeftTrigger / 255.0) * 2.0 - 1.0            # LT
        self.ejes[3] = max(-1.0, min(1.0, gp.sThumbRX / 32767.0))       # Roll / RX
        self.ejes[4] = max(-1.0, min(1.0, -gp.sThumbRY / 32767.0))      # Pitch / RY (+1 down, -1 up)
        self.ejes[5] = (gp.bRightTrigger / 255.0) * 2.0 - 1.0           # RT
        raw = gp.wButtons
        mapped = 0
        for src_bit, dst_idx in self._BUTTON_MAP:
            if raw & (1 << src_bit):
                mapped |= 1 << dst_idx
        self._update_buttons(mapped)


def _winmm_structs():
    class JOYCAPSW(ctypes.Structure):
        _fields_ = [
            ("wMid", ctypes.c_ushort),
            ("wPid", ctypes.c_ushort),
            ("szPname", ctypes.c_wchar * 32),
            ("wXmin", ctypes.c_uint),
            ("wXmax", ctypes.c_uint),
            ("wYmin", ctypes.c_uint),
            ("wYmax", ctypes.c_uint),
            ("wZmin", ctypes.c_uint),
            ("wZmax", ctypes.c_uint),
            ("wNumButtons", ctypes.c_uint),
            ("wPeriodMin", ctypes.c_uint),
            ("wPeriodMax", ctypes.c_uint),
            ("wRmin", ctypes.c_uint),
            ("wRmax", ctypes.c_uint),
            ("wUmin", ctypes.c_uint),
            ("wUmax", ctypes.c_uint),
            ("wVmin", ctypes.c_uint),
            ("wVmax", ctypes.c_uint),
            ("wCaps", ctypes.c_uint),
            ("wMaxAxes", ctypes.c_uint),
            ("wNumAxes", ctypes.c_uint),
            ("wMaxButtons", ctypes.c_uint),
            ("szRegKey", ctypes.c_wchar * 32),
            ("szOEMVxD", ctypes.c_wchar * 260),
        ]

    class JOYINFOEX(ctypes.Structure):
        _fields_ = [
            ("dwSize", ctypes.c_uint),
            ("dwFlags", ctypes.c_uint),
            ("dwXpos", ctypes.c_uint),
            ("dwYpos", ctypes.c_uint),
            ("dwZpos", ctypes.c_uint),
            ("dwRpos", ctypes.c_uint),
            ("dwUpos", ctypes.c_uint),
            ("dwVpos", ctypes.c_uint),
            ("dwButtons", ctypes.c_uint),
            ("dwButtonNumber", ctypes.c_uint),
            ("dwPOV", ctypes.c_uint),
            ("dwReserved1", ctypes.c_uint),
            ("dwReserved2", ctypes.c_uint),
        ]

    return JOYCAPSW, JOYINFOEX


class WinMMMando(_WinControllerBase):
    """Zero-dependency Windows winmm joystick reader via ctypes."""

    JOY_RETURNALL = 0x00FF

    def __init__(self, index, name, caps, winmm):
        num_axes = max(1, min(6, int(caps.wNumAxes)))
        super().__init__(name or f"Joystick {index}", list(range(num_axes)), max(1, int(caps.wNumButtons)))
        self.index = index
        self._winmm = winmm
        self._caps = caps
        _, self._info_cls = _winmm_structs()

    @staticmethod
    def _norm_u(val, lo, hi):
        if hi <= lo:
            return 0.0
        return max(-1.0, min(1.0, ((val - lo) / (hi - lo)) * 2.0 - 1.0))

    def leer(self):
        info = self._info_cls()
        info.dwSize = ctypes.sizeof(info)
        info.dwFlags = self.JOY_RETURNALL
        res = self._winmm.joyGetPosEx(self.index, ctypes.byref(info))
        if res != 0:
            raise Fallo("Controller disconnected")
        c = self._caps
        vals = [
            self._norm_u(info.dwXpos, c.wXmin, c.wXmax),
            self._norm_u(info.dwYpos, c.wYmin, c.wYmax),
            self._norm_u(info.dwZpos, c.wZmin, c.wZmax),
            self._norm_u(info.dwRpos, c.wRmin, c.wRmax),
            self._norm_u(info.dwUpos, c.wUmin, c.wUmax),
            self._norm_u(info.dwVpos, c.wVmin, c.wVmax),
        ]
        for i in range(len(self.codigos)):
            self.ejes[i] = vals[i]
        self._update_buttons(info.dwButtons)


def _win_oem_joystick_name(vid, pid, fallback=""):
    """Resolve real USB HID product name from Windows MediaProperties OEM registry."""
    if not IS_WIN or not vid or not pid:
        return fallback
    try:
        import winreg
    except ImportError:
        return fallback
    key_rel = rf"System\CurrentControlSet\Control\MediaProperties\PrivateProperties\Joystick\OEM\VID_{vid:04X}&PID_{pid:04X}"
    for root in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
        try:
            with winreg.OpenKey(root, key_rel) as k:
                val, _ = winreg.QueryValueEx(k, "OEMName")
                if isinstance(val, str) and val.strip():
                    return val.strip()
        except OSError:
            continue
    return fallback


def _format_win_usb_name(base_name, vid, pid):
    clean = (base_name or "").strip()
    if vid and pid:
        suffix = f"(Vendor: {vid:04x} Product: {pid:04x})"
        if suffix.lower() not in clean.lower():
            return f"{clean} {suffix}".strip()
    return clean


_DINPUT8_CACHE = None


def _dinput8_classes():
    global _DINPUT8_CACHE
    if _DINPUT8_CACHE is not None:
        return _DINPUT8_CACHE
    from ctypes import wintypes

    class GUID(ctypes.Structure):
        _fields_ = [
            ("Data1", ctypes.c_uint32),
            ("Data2", ctypes.c_uint16),
            ("Data3", ctypes.c_uint16),
            ("Data4", ctypes.c_ubyte * 8),
        ]

    def make_guid(d1, d2, d3, *b):
        return GUID(d1, d2, d3, (ctypes.c_ubyte * 8)(*b))

    class DIDEVICEINSTANCEW(ctypes.Structure):
        _fields_ = [
            ("dwSize", wintypes.DWORD),
            ("guidInstance", GUID),
            ("guidProduct", GUID),
            ("dwDevType", wintypes.DWORD),
            ("tszInstanceName", wintypes.WCHAR * 260),
            ("tszProductName", wintypes.WCHAR * 260),
            ("guidFFDriver", GUID),
            ("wUsagePage", wintypes.WORD),
            ("wUsage", wintypes.WORD),
        ]

    class DIDEVCAPS(ctypes.Structure):
        _fields_ = [
            ("dwSize", wintypes.DWORD),
            ("dwFlags", wintypes.DWORD),
            ("dwDevType", wintypes.DWORD),
            ("dwAxes", wintypes.DWORD),
            ("dwButtons", wintypes.DWORD),
            ("dwPOVs", wintypes.DWORD),
            ("dwFFSamplePeriod", wintypes.DWORD),
            ("dwFFMinTimeResolution", wintypes.DWORD),
            ("dwFirmwareRevision", wintypes.DWORD),
            ("dwHardwareRevision", wintypes.DWORD),
            ("dwFFDriverVersion", wintypes.DWORD),
        ]

    class DIJOYSTATE(ctypes.Structure):
        _fields_ = [
            ("lX", ctypes.c_long),
            ("lY", ctypes.c_long),
            ("lZ", ctypes.c_long),
            ("lRx", ctypes.c_long),
            ("lRy", ctypes.c_long),
            ("lRz", ctypes.c_long),
            ("rglSlider", ctypes.c_long * 2),
            ("rgdwPOV", wintypes.DWORD * 4),
            ("rgbButtons", ctypes.c_ubyte * 32),
        ]

    class DIOBJECTDATAFORMAT(ctypes.Structure):
        _fields_ = [
            ("pguid", ctypes.POINTER(GUID)),
            ("dwOfs", wintypes.DWORD),
            ("dwType", wintypes.DWORD),
            ("dwFlags", wintypes.DWORD),
        ]

    class DIDATAFORMAT(ctypes.Structure):
        _fields_ = [
            ("dwSize", wintypes.DWORD),
            ("dwObjSize", wintypes.DWORD),
            ("dwFlags", wintypes.DWORD),
            ("dwDataSize", wintypes.DWORD),
            ("dwNumObjs", wintypes.DWORD),
            ("rgodf", ctypes.POINTER(DIOBJECTDATAFORMAT)),
        ]

    class DIDEVICEOBJECTINSTANCEW(ctypes.Structure):
        _fields_ = [
            ("dwSize", wintypes.DWORD),
            ("guidType", GUID),
            ("dwOfs", wintypes.DWORD),
            ("dwType", wintypes.DWORD),
            ("dwFlags", wintypes.DWORD),
            ("tszName", wintypes.WCHAR * 260),
            ("dwFFMaxForce", wintypes.DWORD),
            ("dwFFForceResolution", wintypes.DWORD),
            ("wCollectionNumber", wintypes.WORD),
            ("wUsagePage", wintypes.WORD),
            ("wUsage", wintypes.WORD),
            ("wDimension", wintypes.WORD),
            ("wExponent", wintypes.WORD),
            ("wReportId", wintypes.WORD),
        ]

    _DINPUT8_CACHE = (
        GUID, make_guid, DIDEVICEINSTANCEW, DIDEVCAPS, DIJOYSTATE, DIOBJECTDATAFORMAT, DIDATAFORMAT,
        DIDEVICEOBJECTINSTANCEW,
    )
    return _DINPUT8_CACHE


def _dinput8_axis_slots(pdev):
    """Return sorted real DIJOYSTATE axis slot indices (0=X,1=Y,2=Z,3=Rx,4=Ry,5=Rz,6=S0,7=S1)."""
    from ctypes import wintypes

    GUID, _, _, _, _, _, _, DIDEVICEOBJECTINSTANCEW = _dinput8_classes()
    guid_to_slot = {
        (0xA36D02E0, 0xC9F3, 0x11CF): 0,  # X
        (0xA36D02E1, 0xC9F3, 0x11CF): 1,  # Y
        (0xA36D02E2, 0xC9F3, 0x11CF): 2,  # Z
        (0xA36D02F4, 0xC9F3, 0x11CF): 3,  # Rx
        (0xA36D02F5, 0xC9F3, 0x11CF): 4,  # Ry
        (0xA36D02E3, 0xC9F3, 0x11CF): 5,  # Rz
    }
    dv = ctypes.cast(ctypes.cast(pdev, ctypes.POINTER(ctypes.c_void_p))[0], ctypes.POINTER(ctypes.c_void_p))
    ENUM_OBJ_CB = ctypes.WINFUNCTYPE(wintypes.BOOL, ctypes.POINTER(DIDEVICEOBJECTINSTANCEW), ctypes.c_void_p)
    EnumObjects = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p, ENUM_OBJ_CB, ctypes.c_void_p, wintypes.DWORD)(dv[4])
    slots = []
    slider_slot = 6

    @ENUM_OBJ_CB
    def _ocb(lpdoi, _):
        nonlocal slider_slot
        g = lpdoi.contents.guidType
        key = (g.Data1, g.Data2, g.Data3)
        if key in guid_to_slot:
            s = guid_to_slot[key]
            if s not in slots:
                slots.append(s)
        elif key == (0xA36D02E4, 0xC9F3, 0x11CF) and slider_slot <= 7:  # Slider0 / Slider1
            slots.append(slider_slot)
            slider_slot += 1
        return 1

    if EnumObjects(pdev, _ocb, None, 0x00000003) != 0:  # DIDFT_AXIS = 0x3
        return []
    return sorted(slots)


def _dinput8_enumerate():
    """Return [(inst, full_name, vid, pid, num_axes, num_buttons, axis_slots)] for attached DirectInput8 devices."""
    if not IS_WIN or ctypes is None:
        return []
    from ctypes import wintypes

    GUID, make_guid, DIDEVICEINSTANCEW, DIDEVCAPS, _, _, _, _ = _dinput8_classes()
    iid = make_guid(0xBF798031, 0x483A, 0x4DA2, 0xAA, 0x99, 0x5D, 0x64, 0xED, 0x36, 0x97, 0x00)
    dinput8 = ctypes.WinDLL("dinput8")
    kernel32 = ctypes.WinDLL("kernel32")
    kernel32.GetModuleHandleW.restype = ctypes.c_void_p
    kernel32.GetModuleHandleW.argtypes = [wintypes.LPCWSTR]
    dinput8.DirectInput8Create.argtypes = [
        ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(GUID), ctypes.POINTER(ctypes.c_void_p), ctypes.c_void_p,
    ]
    dinput8.DirectInput8Create.restype = ctypes.c_long
    pdi = ctypes.c_void_p()
    if dinput8.DirectInput8Create(kernel32.GetModuleHandleW(None), 0x0800, ctypes.byref(iid), ctypes.byref(pdi), None) != 0 or not pdi.value:
        return []
    vtbl = ctypes.cast(ctypes.cast(pdi, ctypes.POINTER(ctypes.c_void_p))[0], ctypes.POINTER(ctypes.c_void_p))
    ENUM_CB = ctypes.WINFUNCTYPE(wintypes.BOOL, ctypes.POINTER(DIDEVICEINSTANCEW), ctypes.c_void_p)
    EnumDevices = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p, wintypes.DWORD, ENUM_CB, ctypes.c_void_p, wintypes.DWORD)(vtbl[4])
    CreateDevice = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p, ctypes.POINTER(GUID), ctypes.POINTER(ctypes.c_void_p), ctypes.c_void_p)(vtbl[3])
    ReleaseDI = ctypes.WINFUNCTYPE(ctypes.c_ulong, ctypes.c_void_p)(vtbl[2])

    raw_list = []

    @ENUM_CB
    def _cb(lpddi, _):
        raw_list.append(DIDEVICEINSTANCEW.from_buffer_copy(lpddi.contents))
        return 1

    try:
        EnumDevices(pdi, 4, _cb, None, 1)  # DI8DEVCLASS_GAMECTRL=4, DIEDFL_ATTACHEDONLY=1
        results = []
        for inst in raw_list:
            vid = inst.guidProduct.Data1 & 0xFFFF
            pid = (inst.guidProduct.Data1 >> 16) & 0xFFFF
            num_axes, num_btns = 8, 32
            axis_slots = []
            pdev = ctypes.c_void_p()
            if CreateDevice(pdi, ctypes.byref(inst.guidInstance), ctypes.byref(pdev), None) == 0 and pdev.value:
                dv = ctypes.cast(ctypes.cast(pdev, ctypes.POINTER(ctypes.c_void_p))[0], ctypes.POINTER(ctypes.c_void_p))
                # IDirectInputDevice8W: IUnknown(0..2), GetCapabilities(3), EnumObjects(4).
                GetCap = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p, ctypes.POINTER(DIDEVCAPS))(dv[3])
                ReleaseDev = ctypes.WINFUNCTYPE(ctypes.c_ulong, ctypes.c_void_p)(dv[2])
                caps = DIDEVCAPS()
                caps.dwSize = ctypes.sizeof(DIDEVCAPS)
                if GetCap(pdev, ctypes.byref(caps)) == 0:
                    if caps.dwAxes > 0:
                        num_axes = max(1, min(8, int(caps.dwAxes)))
                    if caps.dwButtons > 0:
                        num_btns = max(1, min(32, int(caps.dwButtons)))
                axis_slots = _dinput8_axis_slots(pdev)
                if axis_slots:
                    num_axes = len(axis_slots)
                ReleaseDev(pdev)
            if not axis_slots:
                axis_slots = list(range(num_axes))
            base_name = (inst.tszProductName or inst.tszInstanceName or "").strip()
            base_name = _win_oem_joystick_name(vid, pid, base_name) or "USB Joystick"
            full_name = _format_win_usb_name(base_name, vid, pid)
            results.append((inst, full_name, vid, pid, num_axes, num_btns, axis_slots))
        return results
    finally:
        ReleaseDI(pdi)


class DirectInputMando(_WinControllerBase):
    """Zero-dependency Windows DirectInput8 reader matching Chromium HID axis order (X,Y,Z,Rx,Ry,Rz,Slider0,Slider1)."""

    def __init__(self, target_index):
        from ctypes import wintypes

        GUID, make_guid, _, _, DIJOYSTATE, DIOBJECTDATAFORMAT, DIDATAFORMAT, _ = _dinput8_classes()
        entries = _dinput8_enumerate()
        if target_index < 0 or target_index >= len(entries):
            raise Fallo(f"DirectInput controller {target_index} unavailable")
        inst, full_name, _, _, num_axes, num_btns, axis_slots = entries[target_index]
        # Expose only real physical axes reported by DirectInput EnumObjects,
        # compacted in standard DIJOYSTATE order (X,Y,Z,Rx,Ry,Rz,Slider0,Slider1)
        # so missing axes (e.g. Rx/Ry on a 4-axis Switch Pro Controller) never emit -1.0.
        self._axis_slots = list(axis_slots) if axis_slots else list(range(max(1, min(num_axes, 8))))
        super().__init__(full_name, list(range(len(self._axis_slots))), max(16, num_btns))

        iid = make_guid(0xBF798031, 0x483A, 0x4DA2, 0xAA, 0x99, 0x5D, 0x64, 0xED, 0x36, 0x97, 0x00)
        dinput8 = ctypes.WinDLL("dinput8")
        kernel32 = ctypes.WinDLL("kernel32")
        kernel32.GetModuleHandleW.restype = ctypes.c_void_p
        kernel32.GetModuleHandleW.argtypes = [wintypes.LPCWSTR]
        dinput8.DirectInput8Create.argtypes = [
            ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(GUID), ctypes.POINTER(ctypes.c_void_p), ctypes.c_void_p,
        ]
        dinput8.DirectInput8Create.restype = ctypes.c_long

        self._pdi = ctypes.c_void_p()
        if dinput8.DirectInput8Create(kernel32.GetModuleHandleW(None), 0x0800, ctypes.byref(iid), ctypes.byref(self._pdi), None) != 0:
            raise Fallo("DirectInput8 initialization failed")
        vtbl = ctypes.cast(ctypes.cast(self._pdi, ctypes.POINTER(ctypes.c_void_p))[0], ctypes.POINTER(ctypes.c_void_p))
        CreateDevice = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p, ctypes.POINTER(GUID), ctypes.POINTER(ctypes.c_void_p), ctypes.c_void_p)(vtbl[3])
        self._release_di = ctypes.WINFUNCTYPE(ctypes.c_ulong, ctypes.c_void_p)(vtbl[2])

        self._pdev = ctypes.c_void_p()
        if CreateDevice(self._pdi, ctypes.byref(inst.guidInstance), ctypes.byref(self._pdev), None) != 0 or not self._pdev.value:
            self._release_di(self._pdi)
            self._pdi = ctypes.c_void_p()
            raise Fallo(f"Cannot open controller {full_name}")

        dv = ctypes.cast(ctypes.cast(self._pdev, ctypes.POINTER(ctypes.c_void_p))[0], ctypes.POINTER(ctypes.c_void_p))
        SetDF = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p, ctypes.POINTER(DIDATAFORMAT))(dv[11])
        SetCoop = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD)(dv[13])
        self._acquire = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p)(dv[7])
        self._unacquire = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p)(dv[8])
        self._get_state = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p, wintypes.DWORD, ctypes.c_void_p)(dv[9])
        self._poll = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p)(dv[25])
        self._release_dev = ctypes.WINFUNCTYPE(ctypes.c_ulong, ctypes.c_void_p)(dv[2])
        self._state_cls = DIJOYSTATE

        guids = [
            make_guid(0xA36D02E0, 0xC9F3, 0x11CF, 0xBF, 0xC7, 0x44, 0x45, 0x53, 0x54, 0x00, 0x00),  # X
            make_guid(0xA36D02E1, 0xC9F3, 0x11CF, 0xBF, 0xC7, 0x44, 0x45, 0x53, 0x54, 0x00, 0x00),  # Y
            make_guid(0xA36D02E2, 0xC9F3, 0x11CF, 0xBF, 0xC7, 0x44, 0x45, 0x53, 0x54, 0x00, 0x00),  # Z
            make_guid(0xA36D02F4, 0xC9F3, 0x11CF, 0xBF, 0xC7, 0x44, 0x45, 0x53, 0x54, 0x00, 0x00),  # Rx
            make_guid(0xA36D02F5, 0xC9F3, 0x11CF, 0xBF, 0xC7, 0x44, 0x45, 0x53, 0x54, 0x00, 0x00),  # Ry
            make_guid(0xA36D02E3, 0xC9F3, 0x11CF, 0xBF, 0xC7, 0x44, 0x45, 0x53, 0x54, 0x00, 0x00),  # Rz
            make_guid(0xA36D02E4, 0xC9F3, 0x11CF, 0xBF, 0xC7, 0x44, 0x45, 0x53, 0x54, 0x00, 0x00),  # Slider0
            make_guid(0xA36D02E4, 0xC9F3, 0x11CF, 0xBF, 0xC7, 0x44, 0x45, 0x53, 0x54, 0x00, 0x00),  # Slider1
        ]
        self._guids = guids
        pov_guid = make_guid(0xA36D02F2, 0xC9F3, 0x11CF, 0xBF, 0xC7, 0x44, 0x45, 0x53, 0x54, 0x00, 0x00)
        self._pov_guid = pov_guid
        objs = []
        for i, g in enumerate(self._guids):
            objs.append(DIOBJECTDATAFORMAT(ctypes.pointer(g), i * 4, 0x80FFFF03, 0))
        for i in range(4):
            objs.append(DIOBJECTDATAFORMAT(ctypes.pointer(self._pov_guid), 32 + i * 4, 0x80FFFF10, 0))
        for i in range(32):
            objs.append(DIOBJECTDATAFORMAT(None, 48 + i, 0x80FFFF0C, 0))
        self._obj_arr = (DIOBJECTDATAFORMAT * len(objs))(*objs)
        self._df = DIDATAFORMAT(
            ctypes.sizeof(DIDATAFORMAT), ctypes.sizeof(DIOBJECTDATAFORMAT),
            1, ctypes.sizeof(DIJOYSTATE), len(objs), self._obj_arr,
        )
        if SetDF(self._pdev, ctypes.byref(self._df)) != 0:
            self.cerrar()
            raise Fallo(f"Failed to set DirectInput data format for {full_name}")
        SetCoop(self._pdev, None, 0x0000000A)  # DISCL_NONEXCLUSIVE | DISCL_BACKGROUND
        self._acquire(self._pdev)

    def cerrar(self):
        if getattr(self, "_pdev", None) and self._pdev.value:
            try:
                self._unacquire(self._pdev)
                self._release_dev(self._pdev)
            except OSError:
                pass
            self._pdev = ctypes.c_void_p()
        if getattr(self, "_pdi", None) and self._pdi.value:
            try:
                self._release_di(self._pdi)
            except OSError:
                pass
            self._pdi = ctypes.c_void_p()

    @staticmethod
    def _norm_di(val):
        return max(-1.0, min(1.0, (val / 65535.0) * 2.0 - 1.0))

    def leer(self):
        self._poll(self._pdev)
        st = self._state_cls()
        hr = self._get_state(self._pdev, ctypes.sizeof(st), ctypes.byref(st))
        if hr != 0:
            self._acquire(self._pdev)
            self._poll(self._pdev)
            hr = self._get_state(self._pdev, ctypes.sizeof(st), ctypes.byref(st))
            if hr != 0:
                raise Fallo("Controller disconnected")
        raw_axes = (
            st.lX, st.lY, st.lZ, st.lRx, st.lRy, st.lRz, st.rglSlider[0], st.rglSlider[1],
        )
        for i, slot in enumerate(self._axis_slots):
            self.ejes[i] = self._norm_di(raw_axes[slot])
        mask = 0
        for idx in range(min(32, self.botones)):
            if st.rgbButtons[idx] & 0x80:
                mask |= (1 << idx)
        self._update_buttons(mask)


class SwitchProHidMando(_WinControllerBase):
    """Direct raw-HID reader for Nintendo Switch Pro Controller (057e:2009) on Windows.

    Chromium/WebView2 switches 057e:2009 into proprietary Nintendo Report 0x30
    (12-bit packed sticks at bytes 6..11), which Windows dinput8.dll cannot parse.
    Reading raw HID packets directly guarantees 1:1 axis parity with navigator.getGamepads():
      axis 0 = LX (-1 left  .. +1 right)
      axis 1 = LY (-1 up    .. +1 down)
      axis 2 = RX (-1 left  .. +1 right)
      axis 3 = RY (-1 up    .. +1 down)
    Also handles simple HID Report 0x3F (16-bit LE sticks at bytes 4..11).
    """

    # Chromium nintendo_controller.cc fallback calibration constants.
    _CAL_CENTER = 2048.0
    _CAL_HALF_SPAN = 1500.0
    _REPORT_FULL = frozenset({0x21, 0x30, 0x31, 0x32, 0x33})

    def __init__(self, nombre, hid_path):
        super().__init__(nombre, [0, 1, 2, 3], 18)
        from ctypes import wintypes

        self.hid_path = hid_path
        self._lock = threading.Lock()
        self._latest_axes = (0.0, 0.0, 0.0, 0.0)
        self._latest_btns = 0
        self._report_id = None
        self._raw_sticks = None
        self._error = None
        self._stop = False
        self._ready = threading.Event()
        self._kernel32 = ctypes.WinDLL("kernel32")
        self._kernel32.CreateFileW.restype = ctypes.c_void_p
        self._kernel32.CreateFileW.argtypes = [
            wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p,
            wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p,
        ]
        self._kernel32.ReadFile.argtypes = [
            ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD,
            ctypes.POINTER(wintypes.DWORD), ctypes.c_void_p,
        ]
        self._kernel32.CancelIoEx.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
        self._kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
        self._handle = self._kernel32.CreateFileW(
            hid_path, 0x80000000, 3, None, 3, 0, None  # GENERIC_READ, SHARE_RW, OPEN_EXISTING
        )
        if not self._handle or self._handle == ctypes.c_void_p(-1).value:
            self._handle = None
            raise Fallo(f"Cannot open Switch Pro HID device {hid_path}")
        self._thread = threading.Thread(target=self._reader_loop, name="fpvi-switch-hid", daemon=True)
        self._thread.start()
        self._ready.wait(timeout=0.3)
        self.ejes = {0: 0.0, 1: 0.0, 2: 0.0, 3: 0.0}
        self.leer()

    @classmethod
    def _norm_12bit(cls, raw, invert=False):
        v = max(-1.0, min(1.0, (raw - cls._CAL_CENTER) / cls._CAL_HALF_SPAN))
        return -v if invert else v

    @staticmethod
    def _norm_u16(raw):
        return max(-1.0, min(1.0, (raw / 65535.0) * 2.0 - 1.0))

    @classmethod
    def _parse_report(cls, b):
        if not b:
            return None
        rid = b[0]
        if rid in cls._REPORT_FULL and len(b) >= 12:
            lx = b[6] | ((b[7] & 0x0F) << 8)
            ly = (b[7] >> 4) | (b[8] << 4)
            rx = b[9] | ((b[10] & 0x0F) << 8)
            ry = (b[10] >> 4) | (b[11] << 4)
            # In Nintendo 0x30 reports, Y increases UP; negate to match Chromium (-1 up, +1 down).
            axes = (
                cls._norm_12bit(lx, invert=False),
                cls._norm_12bit(ly, invert=True),
                cls._norm_12bit(rx, invert=False),
                cls._norm_12bit(ry, invert=True),
            )
            br, bs, bl = b[3], b[4], b[5]
            mask = 0
            for cond, idx in (
                (br & 0x04, 0),   # B
                (br & 0x08, 1),   # A
                (br & 0x01, 2),   # Y
                (br & 0x02, 3),   # X
                (bl & 0x40, 4),   # L
                (br & 0x40, 5),   # R
                (bl & 0x80, 6),   # ZL
                (br & 0x80, 7),   # ZR
                (bs & 0x01, 8),   # Minus
                (bs & 0x02, 9),   # Plus
                (bs & 0x08, 10),  # LStick
                (bs & 0x04, 11),  # RStick
                (bl & 0x02, 12),  # DPad Up
                (bl & 0x01, 13),  # DPad Down
                (bl & 0x08, 14),  # DPad Left
                (bl & 0x04, 15),  # DPad Right
                (bs & 0x10, 16),  # Home
                (bs & 0x20, 17),  # Capture
            ):
                if cond:
                    mask |= 1 << idx
            return rid, (lx, ly, rx, ry), axes, mask
        if rid == 0x3F and len(b) >= 12:
            lx, ly, rx, ry = struct.unpack_from("<HHHH", b, 4)
            axes = (
                cls._norm_u16(lx),
                cls._norm_u16(ly),
                cls._norm_u16(rx),
                cls._norm_u16(ry),
            )
            b1, b2, hat = b[1], b[2], b[3]
            mask = 0
            for cond, idx in (
                (b1 & 0x01, 0), (b1 & 0x02, 1), (b1 & 0x04, 2), (b1 & 0x08, 3),
                (b1 & 0x10, 4), (b1 & 0x20, 5), (b1 & 0x40, 6), (b1 & 0x80, 7),
                (b2 & 0x01, 8), (b2 & 0x02, 9), (b2 & 0x04, 10), (b2 & 0x08, 11),
                (hat in (0, 1, 7), 12), (hat in (3, 4, 5), 13),
                (hat in (5, 6, 7), 14), (hat in (1, 2, 3), 15),
                (b2 & 0x10, 16), (b2 & 0x20, 17),
            ):
                if cond:
                    mask |= 1 << idx
            return rid, (lx, ly, rx, ry), axes, mask
        return None

    def _reader_loop(self):
        from ctypes import wintypes

        buf = (ctypes.c_ubyte * 64)()
        got = wintypes.DWORD(0)
        while not self._stop:
            ok = self._kernel32.ReadFile(self._handle, buf, 64, ctypes.byref(got), None)
            if not ok:
                if not self._stop:
                    with self._lock:
                        self._error = "Controller disconnected"
                    self._ready.set()
                break
            parsed = self._parse_report(bytes(buf[:got.value]))
            if parsed is not None:
                rid, raw_sticks, axes, mask = parsed
                with self._lock:
                    self._report_id = rid
                    self._raw_sticks = raw_sticks
                    self._latest_axes = axes
                    self._latest_btns = mask
                self._ready.set()

    def leer(self):
        with self._lock:
            err = self._error
            axes = self._latest_axes
            mask = self._latest_btns
        if err:
            raise Fallo(err)
        for i in range(4):
            self.ejes[i] = axes[i]
        self._update_buttons(mask)

    def cerrar(self):
        self._stop = True
        h = getattr(self, "_handle", None)
        if h:
            self._handle = None
            try:
                self._kernel32.CancelIoEx(h, None)
            except OSError:
                pass
            try:
                self._kernel32.CloseHandle(h)
            except OSError:
                pass
        th = getattr(self, "_thread", None)
        if th is not None and th.is_alive():
            th.join(timeout=0.3)


def _find_hid_paths(target_vid, target_pid):
    """Return Windows HID device interface paths matching (VID, PID)."""
    if not IS_WIN or ctypes is None:
        return []
    from ctypes import wintypes

    class GUID(ctypes.Structure):
        _fields_ = [
            ("Data1", ctypes.c_uint32),
            ("Data2", ctypes.c_uint16),
            ("Data3", ctypes.c_uint16),
            ("Data4", ctypes.c_ubyte * 8),
        ]

    class SP_DEVICE_INTERFACE_DATA(ctypes.Structure):
        _fields_ = [
            ("cbSize", wintypes.DWORD),
            ("InterfaceClassGuid", GUID),
            ("Flags", wintypes.DWORD),
            ("Reserved", ctypes.c_void_p),
        ]

    try:
        hid = ctypes.WinDLL("hid")
        setupapi = ctypes.WinDLL("setupapi")
    except OSError:
        return []
    setupapi.SetupDiGetClassDevsW.restype = ctypes.c_void_p
    setupapi.SetupDiEnumDeviceInterfaces.argtypes = [
        ctypes.c_void_p, ctypes.c_void_p, ctypes.POINTER(GUID), wintypes.DWORD,
        ctypes.POINTER(SP_DEVICE_INTERFACE_DATA),
    ]
    setupapi.SetupDiGetDeviceInterfaceDetailW.argtypes = [
        ctypes.c_void_p, ctypes.POINTER(SP_DEVICE_INTERFACE_DATA), ctypes.c_void_p,
        wintypes.DWORD, ctypes.POINTER(wintypes.DWORD), ctypes.c_void_p,
    ]
    setupapi.SetupDiDestroyDeviceInfoList.argtypes = [ctypes.c_void_p]
    hid.HidD_GetHidGuid.argtypes = [ctypes.POINTER(GUID)]

    hid_guid = GUID()
    hid.HidD_GetHidGuid(ctypes.byref(hid_guid))
    dev_info = setupapi.SetupDiGetClassDevsW(ctypes.byref(hid_guid), None, None, 0x12)
    if not dev_info or dev_info == ctypes.c_void_p(-1).value:
        return []
    needle = f"vid_{target_vid:04x}&pid_{target_pid:04x}"
    paths = []
    try:
        idx = 0
        while True:
            did = SP_DEVICE_INTERFACE_DATA()
            did.cbSize = ctypes.sizeof(SP_DEVICE_INTERFACE_DATA)
            if not setupapi.SetupDiEnumDeviceInterfaces(dev_info, None, ctypes.byref(hid_guid), idx, ctypes.byref(did)):
                break
            idx += 1
            req = wintypes.DWORD(0)
            setupapi.SetupDiGetDeviceInterfaceDetailW(dev_info, ctypes.byref(did), None, 0, ctypes.byref(req), None)
            if req.value < 8:
                continue
            buf = ctypes.create_string_buffer(req.value)
            ctypes.cast(buf, ctypes.POINTER(wintypes.DWORD))[0] = 8 if ctypes.sizeof(ctypes.c_void_p) == 8 else 6
            if not setupapi.SetupDiGetDeviceInterfaceDetailW(dev_info, ctypes.byref(did), buf, req.value, None, None):
                continue
            p = ctypes.wstring_at(ctypes.addressof(buf) + 4)
            if needle in p.lower():
                paths.append(p)
    finally:
        setupapi.SetupDiDestroyDeviceInfoList(dev_info)
    return paths


def windows_controllers():
    """Enumerate attached Windows XInput, DirectInput8 (8-axis HID/EdgeTX), and winmm controllers."""
    if not IS_WIN or ctypes is None:
        return []
    found = []
    xinput = _load_xinput()
    if xinput is not None:
        st_cls = _xinput_structs()
        for idx in range(4):
            st = st_cls()
            try:
                if xinput.XInputGetState(idx, ctypes.byref(st)) == 0:
                    found.append((f"xinput:{idx}", "GameSir T4 Kaleid", [0, 1, 2, 3, 4, 5]))
            except OSError:
                break
    dinput_ok = False
    try:
        di_entries = _dinput8_enumerate()
        real_devs, virtual_devs = [], []
        for idx, (_, full_name, vid, pid, num_axes, _, axis_slots) in enumerate(di_entries):
            axis_count = len(axis_slots) if axis_slots else max(1, min(num_axes, 8))
            item = (f"dinput:{idx}", full_name, list(range(axis_count)))
            # Sort vJoy (1234:bead) and virtual drivers after physical USB radios/controllers.
            if (vid, pid) == (0x1234, 0xBEAD) or "vjoy" in full_name.lower():
                virtual_devs.append(item)
            else:
                real_devs.append(item)
            dinput_ok = True
        found.extend(real_devs)
        found.extend(virtual_devs)
    except OSError:
        pass
    if not dinput_ok:
        try:
            winmm = ctypes.WinDLL("winmm")
            caps_cls, info_cls = _winmm_structs()
            count = int(winmm.joyGetNumDevs())
            for idx in range(min(count, 16)):
                caps = caps_cls()
                if winmm.joyGetDevCapsW(idx, ctypes.byref(caps), ctypes.sizeof(caps)) != 0:
                    continue
                info = info_cls()
                info.dwSize = ctypes.sizeof(info)
                info.dwFlags = WinMMMando.JOY_RETURNALL
                if winmm.joyGetPosEx(idx, ctypes.byref(info)) != 0:
                    continue
                base = _win_oem_joystick_name(int(caps.wMid), int(caps.wPid), caps.szPname) or f"Joystick {idx}"
                name = _format_win_usb_name(base, int(caps.wMid), int(caps.wPid))
                num_axes = max(1, min(6, int(caps.wNumAxes)))
                found.append((f"winmm:{idx}", name, list(range(num_axes))))
        except OSError:
            pass
    return found


class Mando:
    """Lector no bloqueante de eventos joydev (o XInput/DirectInput8/winmm en Windows)."""

    def __init__(self, fd, nombre="", codigos=(), botones=None):
        self.fd, self.nombre, self.codigos = fd, nombre, list(codigos)
        self.botones = botones  # cantidad, o None si no se conoce
        self.ejes = {}
        self.pulsados = {}  # botón: instante en que se pulsó
        os.set_blocking(fd, False)
        self._poll = select.poll()
        self._poll.register(fd, 0)  # HUP and ERR are always reported

    @classmethod
    def abrir(cls, ruta):
        if IS_WIN:
            if isinstance(ruta, str) and ruta.startswith("xinput:"):
                xinput = _load_xinput()
                if xinput is None:
                    raise Fallo("XInput unavailable")
                return XInputMando(int(ruta.split(":", 1)[1]), xinput)
            if isinstance(ruta, str) and ruta.startswith("dinput:"):
                idx = int(ruta.split(":", 1)[1])
                entries = _dinput8_enumerate()
                if 0 <= idx < len(entries):
                    _, full_name, vid, pid, _, _, _ = entries[idx]
                    if (vid, pid) == (0x057E, 0x2009):
                        hid_paths = _find_hid_paths(0x057E, 0x2009)
                        for hp in hid_paths:
                            try:
                                return SwitchProHidMando(full_name, hp)
                            except Fallo:
                                continue
                return DirectInputMando(idx)
            if isinstance(ruta, str) and ruta.startswith("winmm:"):
                idx = int(ruta.split(":", 1)[1])
                winmm = ctypes.WinDLL("winmm")
                caps_cls, info_cls = _winmm_structs()
                caps = caps_cls()
                if winmm.joyGetDevCapsW(idx, ctypes.byref(caps), ctypes.sizeof(caps)) != 0:
                    raise Fallo(f"Joystick {idx} unavailable")
                info = info_cls()
                info.dwSize = ctypes.sizeof(info)
                info.dwFlags = WinMMMando.JOY_RETURNALL
                if winmm.joyGetPosEx(idx, ctypes.byref(info)) != 0:
                    raise Fallo(f"Joystick {idx} disconnected")
                base = _win_oem_joystick_name(int(caps.wMid), int(caps.wPid), caps.szPname) or f"Joystick {idx}"
                name = _format_win_usb_name(base, int(caps.wMid), int(caps.wPid))
                return WinMMMando(idx, name, caps, winmm)
            raise Fallo(f"Unsupported Windows controller path: {ruta}")
        try:
            fd = os.open(ruta, os.O_RDONLY | os.O_NONBLOCK | os.O_CLOEXEC)
        except OSError as e:
            raise Fallo(f"No se puede abrir {ruta}: {e.strerror}") from e
        try:
            nombre = fcntl.ioctl(fd, _ior(0x13, 128), bytes(128))
            cantidad = fcntl.ioctl(fd, _ior(0x11, 1), bytes(1))[0]
            codigos = fcntl.ioctl(fd, _ior(0x32, 64), bytes(64))[:cantidad]
            botones = fcntl.ioctl(fd, _ior(0x12, 1), bytes(1))[0]
        except OSError as e:
            os.close(fd)
            raise Fallo(f"{ruta} no es un joystick /dev/input/jsN") from e
        return cls(fd, nombre.split(b"\0")[0].decode("utf-8", "replace"), codigos, botones)

    def cerrar(self):
        os.close(self.fd)

    def leer(self):
        """Procesa todo lo pendiente; lanza Fallo si el dispositivo ha desaparecido."""
        while True:
            try:
                datos = os.read(self.fd, EVENTO.size * 64)
            except BlockingIOError:
                break
            except OSError as e:
                raise Fallo(f"Emisora desconectada ({errno.errorcode.get(e.errno, e.errno)})") from e
            if not datos or len(datos) % EVENTO.size:
                raise Fallo("Emisora desconectada")
            for _, valor, tipo, numero in EVENTO.iter_unpack(datos):
                if tipo & ~INICIAL == EJE:
                    self.ejes[numero] = max(-1.0, valor / 32767)
                elif tipo == BOTON and valor:
                    self.pulsados[numero] = time.monotonic()
                elif tipo & ~INICIAL == BOTON:
                    # Soltado, o estado inicial: si ya estaba pulsado, hay que soltarlo antes.
                    self.pulsados.pop(numero, None)
        if self._poll.poll(0):
            raise Fallo("Emisora desconectada")

    def canales(self, mapa):
        """[roll, pitch, yaw, gas], con la misma normalización que la UI."""
        rc = []
        for nombre, m in zip(CANALES, mapa):
            if m["axis"] not in self.ejes:
                raise Fallo(f"El mando no tiene el eje {m['axis'] + 1}, asignado a {nombre}")
            rc.append(normalizar(self.ejes[m["axis"]], m))
        rc[3] = (rc[3] + 1) / 2
        return rc

    def mantenido(self, boton, duracion=None):
        """Cierto una sola vez por pulsación, al cumplirse `duracion` (PULSACION si falta)."""
        duracion = PULSACION if duracion is None else duracion
        desde = self.pulsados.get(boton)
        if desde is None or time.monotonic() - desde < duracion:
            return False
        del self.pulsados[boton]
        return True


class Terminal:
    """Líneas «r» de la terminal del propio proceso. No cambia su modo ni captura teclas.

    En segundo plano no lee nada: main() ignora SIGTTIN y la lectura falla con EIO.
    """

    def __init__(self, fd=None):
        self.fd = self.sondeo = None
        if IS_WIN:
            return
        try:
            fd = sys.stdin.fileno() if fd is None else fd
            if not os.isatty(fd):
                return
        except (AttributeError, OSError, ValueError):
            return  # sin entrada estándar
        self.fd, self.sondeo = fd, select.poll()
        self.sondeo.register(fd, select.POLLIN)

    def pedido(self):
        """Lee lo pendiente sin bloquear; cierto si alguna línea es «r»."""
        hay = False
        while self.sondeo and any(e & select.POLLIN for _, e in self.sondeo.poll(0)):
            try:
                linea = os.read(self.fd, 4096)  # la terminal entrega una línea por lectura
            except OSError:
                break
            if not linea:
                break
            hay |= linea.strip().lower() == b"r"
        return hay


def ajustar_ejes(mapa, ident, codigos, manual=None, ruta=None):
    """Pasa los ejes del navegador a los de jsN / DirectInput.

    Con «STANDARD GAMEPAD» Chromium reordena: 0-3 son X, Y, RX y RY, y los gatillos
    dejan de contar como ejes. En el resto de dispositivos la numeración coincide.
    """
    if manual is None:
        if "STANDARD GAMEPAD" not in ident:
            return mapa
        if isinstance(ruta, str) and ruta.startswith("dinput:"):
            # DirectInputMando exposes real physical axes in Chromium HID order:
            # 4-axis (e.g. Switch Pro Controller): [0=X(LX), 1=Y(LY), 2=Z(RX), 3=Rz(RY)]
            # 6-axis (e.g. DS4/DualSense): [0=X(LX), 1=Y(LY), 2=Z(RX), 3=Rx(L2), 4=Ry(R2), 5=Rz(RY)]
            if codigos == [0, 1, 2, 3]:
                return [dict(m) for m in mapa]
            if codigos == [0, 1, 2, 3, 4, 5]:
                orden = (0, 1, 2, 5)
                return [{**m, "axis": orden[m["axis"]]} if 0 <= m["axis"] < 4 else dict(m) for m in mapa]
            return [dict(m) for m in mapa]
        try:
            orden = [codigos.index(c) for c in (0, 1, 3, 4)]  # ABS_X, Y, RX, RY
            manual = [orden[m["axis"]] for m in mapa]
        except (ValueError, IndexError):
            raise Fallo("No se puede deducir el orden de ejes de este mando; "
                        "indícalo con --axes (ver README)") from None
    return [{**m, "axis": eje} for m, eje in zip(mapa, manual)]


# --- Servidor y bucle -----------------------------------------------------

class Cliente:
    def __init__(self, direccion):
        self.http = http.client.HTTPConnection(*direccion, timeout=ESPERA_HTTP)

    def post(self, ruta, cuerpo):
        ctype = "application/json" if cuerpo.startswith("{") else "text/plain"
        return self.pedir("POST", ruta, cuerpo.encode("ascii"), {"Content-Type": ctype})

    def estado(self):
        return objeto(self.pedir("GET", "/status"))

    def pedir(self, metodo, ruta, cuerpo=None, cabeceras={}):
        """Devuelve el cuerpo de la respuesta; lanza Fallo si no es un 200."""
        try:
            self.http.request(metodo, ruta, cuerpo, cabeceras)
            r = self.http.getresponse()
            datos = r.read()
        except (OSError, http.client.HTTPException) as e:
            self.cerrar()
            raise Fallo(f"Sin respuesta de FPVI en {ruta}: {str(e) or type(e).__name__}") from e
        if r.status != 200:
            pista = ("; actualiza y recompila el puente"
                     if (ruta, r.status) in (("/game", 404), ("/craft", 404)) else "")
            raise Rechazo(f"FPVI rechazó {ruta} ({r.status}): "
                          f"{datos.decode('utf-8', 'replace')[:200]}{pista}", r.status)
        return datos

    def cerrar(self):
        self.http.close()


class Reloj:
    """Acumulador: convierte tiempo monotónico (ns) en ciclos enteros de 4 pasos."""

    def __init__(self, ahora):
        self.previo, self.resto = ahora, 0

    def pasos(self, ahora):
        self.resto += ahora - self.previo
        self.previo = ahora
        ciclos, self.resto = divmod(self.resto, PERIODO)
        # Un atasco de más de 100 ms no se recupera, para no saltar de golpe.
        return PASOS_POR_CICLO * min(ciclos, MAX_CICLOS)

    def proximo(self):
        return self.previo + PERIODO - self.resto


class Reposo:
    """Posición del gas sin empuje: abajo, o en el centro si el modo es 3D."""

    def __init__(self, modo=RATE):
        self.centro = modo == TRES_D
        self.neutro = 0.5 if self.centro else 0.0
        self.pide = "centra el gas" if self.centro else "baja el gas"
        self.donde = "centrado" if self.centro else "abajo"

    def __call__(self, gas):
        return abs(gas - 0.5) <= NEUTRO_3D if self.centro else gas <= GAS_BAJO


def comprobar_gas(gas, reposo):
    if not reposo(gas):
        raise Fallo(f"{reposo.pide.capitalize()} antes de armar (está al {gas:.0%})")


def objeto(datos):
    """El objeto JSON de una respuesta, o {} si no lo es."""
    try:
        valor = json.loads(datos)
    except (ValueError, RecursionError):
        return {}
    return valor if isinstance(valor, dict) else {}


class GasBajo:
    """Cierto cuando el gas lleva GAS_MANTENIDO segundos seguidos en reposo."""

    def __init__(self, reposo):
        self.reposo, self.desde = reposo, None

    def olvidar(self):
        self.desde = None

    def cumplido(self, gas):
        ahora = time.monotonic()
        if not self.reposo(gas):
            self.desde = None
            return False
        if self.desde is None:
            self.desde = ahora
        return ahora - self.desde >= GAS_MANTENIDO


def esperar_gas_bajo(mando, mapa, parar, reposo):
    """Espera sin límite de tiempo; falso si hay que terminar."""
    bajo = GasBajo(reposo)
    aviso(f"{reposo.pide.capitalize()} y mantenlo {reposo.donde} {GAS_MANTENIDO:g} s para empezar.")
    while not parar():
        mando.leer()
        if bajo.cumplido(mando.canales(mapa)[3]):
            return True
        time.sleep(0.01)
    return False


class Puerta:
    """--gate-world: solo deja volar con entorno del juego y tras mantener el gas en reposo."""

    def __init__(self, reposo, tecla="F7", latch_armed=False):
        self.abierta = self.mundo = self.avisado = False
        self.reposo, self.bajo = reposo, GasBajo(reposo)
        self.latch_armed = latch_armed
        self.manual_disarm = False
        self._cam_off_since = None
        self._arm_grace_until = 0.0
        aviso(f"Desarmado: esperando al juego. Pulsa {tecla} en su ventana.")

    def toggle_manual_arm(self):
        self.manual_disarm = not self.manual_disarm
        self._arm_grace_until = time.monotonic() + ARM_TOGGLE_GRACE_S
        self._cam_off_since = None
        aviso("Manual disarm enabled." if self.manual_disarm else "Manual disarm cleared.")
        return not self.manual_disarm

    def pasa(self, gas):
        if self.manual_disarm:
            return False
        # El gas solo cuenta desde que hay entorno: lo bajado antes de la cámara no arma.
        if not self.abierta and self.mundo and self.bajo.cumplido(gas):
            self.abierta = True
            self._cam_off_since = None
            aviso("Armado.")
        return self.abierta

    def respuesta(self, datos):
        """Actualiza el estado con la respuesta de /step o SHM. Sin un `world` válido no se vuela."""
        if self.latch_armed:
            now = time.monotonic()
            cam = datos.get("camera_flying")
            raw_world = datos.get("world")
            # None indicates transient seqlock contention; preserve prior mundo state.
            ready = (raw_world is True) or (cam is True)
            if ready:
                if not self.mundo:
                    aviso(f"Juego conectado: mantén el gas {self.reposo.donde} "
                          f"{GAS_MANTENIDO:g} s para armar.")
                self.mundo = True
            elif raw_world is False and cam is not True and not self.abierta:
                if self.mundo:
                    aviso("Desarmado: sin entorno del juego. Esperando a que vuelva.")
                self.mundo = False
                self.bajo.olvidar()
            if self.abierta:
                # Once armed in SHM mode, NEVER disarm due to contact lag.
                # Only disarm if camera_flying() stays False > 250 ms (outside toggle grace).
                if now < self._arm_grace_until:
                    self._cam_off_since = None
                elif cam is False:
                    if self._cam_off_since is None:
                        self._cam_off_since = now
                    elif now - self._cam_off_since >= CAM_OFF_DISARM_S:
                        aviso("Desarmado: cámara inactiva > 250 ms. Esperando a que vuelva.")
                        self.abierta = False
                        self.mundo = False
                        self._cam_off_since = None
                        self.bajo.olvidar()
                elif cam is True:
                    self._cam_off_since = None
            return
        mundo = datos.get("world")
        if not isinstance(mundo, bool) and not self.avisado:
            self.avisado = True
            aviso("Aviso: /step no informa de «world» y sin él no se arma; "
                  "actualiza y recompila el puente.")
        mundo = mundo is True
        if mundo and not self.mundo:
            aviso(f"Juego conectado: mantén el gas {self.reposo.donde} "
                  f"{GAS_MANTENIDO:g} s para armar.")
        elif self.mundo and not mundo:
            aviso("Desarmado: sin entorno del juego. Esperando a que vuelva.")
            self.abierta = False
        if not mundo:
            self.bajo.olvidar()
        self.mundo = mundo


def enviar_osd(cliente, perfil):
    """El OSD es opcional: ningún fallo suyo impide volar."""
    try:
        osd = cuerpo_osd(perfil)
        if osd is not None:
            cliente.post("/osd", osd)
    except Fallo as e:
        aviso(f"Aviso: OSD sin configurar. {e}")


def diagnostico_enderezar(datos):
    """Estado del dron en la misma respuesta de /step; omite lo que falte o no sea válido."""
    def vector(clave, n):
        v = datos.get(clave)
        if (isinstance(v, list) and len(v) == n
                and all(type(x) in (int, float) and abs(x) < 1e6 for x in v)):
            return v
        return None

    partes = []
    q = vector("quaternion", 4)  # w x y z, cuerpo -> mundo (Y arriba)
    if q and abs(math.hypot(*q) - 1) < 0.01:
        arriba = 1 - 2 * (q[1] ** 2 + q[3] ** 2) / sum(x * x for x in q)
        partes.append(f"inclinación {math.degrees(math.acos(max(-1, min(1, arriba)))):.0f}°")
    v = vector("velocity", 3)
    if v:
        partes.append(f"velocidad {math.hypot(*v):.2f} m/s (vertical {v[1]:+.2f})")
    mundo = datos.get("world")
    if isinstance(mundo, bool):
        partes.append(f"mundo {'sí' if mundo else 'no'}")
    contactos = datos.get("contacts")
    if type(contactos) is int and 0 <= contactos <= 8:
        partes.append(f"contactos {contactos}")
    return ", ".join(partes)


def avisar_enderezado(datos):
    enderezado = datos.get("righted")
    if enderezado is True:
        aviso("Dron enderezado.")
    elif enderezado is False:
        estado = diagnostico_enderezar(datos)
        aviso("El simulador no ha enderezado el dron." + (f" Estado: {estado}." if estado else ""))
    elif "righted" in datos:
        aviso("Aviso: respuesta de enderezar no válida; no se sabe si se ha hecho.")
    else:
        aviso("Enderezar enviado; el puente no confirma el resultado.")


def configurar(cliente, perfil):
    """Todo lo que el puente olvida al reiniciarse. /game va al final: publica la pose."""
    montaje = cuerpo_montaje(perfil)
    if montaje is not None:
        cliente.post("/craft", montaje)
    cliente.post("/profile", cuerpo_perfil(perfil))  # deja el modo en Rate
    modo = modo_vuelo(perfil)
    if modo != RATE:
        # Sin confirmación no se vuela: en 3D el mismo gas significa otra cosa.
        cliente.post("/mode", str(modo))
    enviar_osd(cliente, perfil)


def juego_apagado(cliente):
    """Cierto si el puente dice que /game está desactivado. Solo lee."""
    try:
        return cliente.estado().get("game") is False
    except Rechazo:
        return False  # un puente sin /status no permite saberlo


def esperar_libre(cliente, mando, terminal, parar):
    """Espera, sin enviar /step, a que nadie más use la simulación. Falso si hay que terminar.

    La práctica de la UI y otros clientes hacen avanzar el tiempo o la secuencia.
    """
    limite, previa, desde = time.monotonic() + RECONEXION, None, 0
    while not parar():
        mando.leer()
        terminal.pedido()
        try:
            estado = cliente.estado()
        except Rechazo:
            raise
        except Fallo:
            if time.monotonic() > limite:
                raise
            previa = None
        else:
            ahora = time.monotonic()
            limite = ahora + RECONEXION
            telemetria = estado.get("telemetry")
            huella = (estado.get("sequence"),
                      telemetria.get("time") if isinstance(telemetria, dict) else None)
            if huella != previa:
                previa, desde = huella, ahora
            elif ahora - desde >= LIBRE:
                mando.pulsados.clear()  # lo pulsado durante la espera no cuenta
                return True
        time.sleep(0.1)
    return False


class ShmRcWriter:
    """Zero-HTTP SHM v4 RC input writer matching include/fpv/ipc.hpp byte-for-byte."""

    def __init__(self, path):
        self.path = path
        self._file = None
        if IS_WIN:
            self._file = open(path, "r+b")
            self.fd = self._file.fileno()
            try:
                if os.fstat(self.fd).st_size < SHM_SIZE:
                    raise OSError(errno.EINVAL, "fpvi.shm too small")
                self.mm = mmap.mmap(self.fd, SHM_SIZE, access=mmap.ACCESS_WRITE)
            except Exception:
                self._file.close()
                raise
        else:
            self.fd = os.open(path, os.O_RDWR | os.O_NOFOLLOW | os.O_CLOEXEC)
            try:
                st = os.fstat(self.fd)
                if st.st_size < SHM_SIZE:
                    raise OSError(errno.EINVAL, "fpvi.shm too small")
                self.mm = mmap.mmap(self.fd, SHM_SIZE, access=mmap.ACCESS_WRITE)
            except Exception:
                os.close(self.fd)
                raise
        try:
            magic, version, flags = struct.unpack_from("<III", self.mm, 0)
            if magic != SHM_MAGIC or version != SHM_VERSION or not (flags & SHM_FLAG_BRIDGE_ACTIVE):
                raise ValueError("incompatible fpvi.shm")
        except Exception:
            self.mm.close()
            if self._file is not None:
                self._file.close()
            else:
                os.close(self.fd)
            raise
        self.seq = 0
        self.active = False

    @classmethod
    def try_open(cls, path=None):
        if path is None:
            base = runtime_dir()
            if not base or not os.path.isabs(base):
                return None
            path = os.path.join(base, "fpvi.shm")
        try:
            return cls(path)
        except (OSError, ValueError):
            return None

    def _set_rc_flag(self, on):
        flags = struct.unpack_from("<I", self.mm, SHM_FLAGS_OFF)[0]
        new_flags = (flags | SHM_FLAG_SHM_RC_ACTIVE) if on else (flags & ~SHM_FLAG_SHM_RC_ACTIVE)
        struct.pack_into("<I", self.mm, SHM_FLAGS_OFF, new_flags)

    def write(self, rc, armed, command=0, waiting_for_gas=False, active=True):
        self.seq += 1
        g = struct.unpack_from("<Q", self.mm, SHM_RC_GEN_OFF)[0]
        if g & 1:
            g += 1
        struct.pack_into("<Q", self.mm, SHM_RC_GEN_OFF, g + 1)
        SHM_RC_STRUCT.pack_into(
            self.mm, SHM_RC_INPUT_OFF,
            self.seq, time.time_ns(),
            float(rc[0]), float(rc[1]), float(rc[2]), float(rc[3]),
            1 if armed else 0, int(command) & 0xFF,
            1 if waiting_for_gas else 0, 1 if active else 0, 0,
        )
        struct.pack_into("<Q", self.mm, SHM_RC_GEN_OFF, g + 2)
        if active != self.active:
            self._set_rc_flag(active)
            self.active = active

    def bridge_alive(self):
        magic, version, flags = struct.unpack_from("<III", self.mm, 0)
        if magic != SHM_MAGIC or version != SHM_VERSION or not (flags & SHM_FLAG_BRIDGE_ACTIVE):
            return False
        hb = struct.unpack_from("<Q", self.mm, SHM_BRIDGE_HB_OFF)[0]
        now = time.time_ns()
        return hb > 0 and (now - hb) < SHM_BRIDGE_TIMEOUT_NS

    def _read_u64_seqlock(self, gen_off, val_off, retries=SHM_SEQLOCK_RETRIES):
        for _ in range(retries):
            g1 = struct.unpack_from("<Q", self.mm, gen_off)[0]
            if g1 == 0 or (g1 & 1):
                continue
            val = struct.unpack_from("<Q", self.mm, val_off)[0]
            g2 = struct.unpack_from("<Q", self.mm, gen_off)[0]
            if g1 == g2:
                return val
        return None

    def camera_flying(self):
        flags = struct.unpack_from("<I", self.mm, SHM_FLAGS_OFF)[0]
        if not (flags & SHM_FLAG_CONSUMER_ATTACHED):
            return False
        now = time.time_ns()
        chb = struct.unpack_from("<Q", self.mm, SHM_CONSUMER_HB_OFF)[0]
        if chb == 0 or (now - chb) >= SHM_CONSUMER_TIMEOUT_NS:
            return False
        return bool(flags & SHM_FLAG_CAMERA_FLYING)

    def world_connected(self):
        flags = struct.unpack_from("<I", self.mm, SHM_FLAGS_OFF)[0]
        if not (flags & SHM_FLAG_CONSUMER_ATTACHED):
            return False
        now = time.time_ns()
        chb = struct.unpack_from("<Q", self.mm, SHM_CONSUMER_HB_OFF)[0]
        if chb == 0 or (now - chb) >= SHM_CONSUMER_TIMEOUT_NS:
            return False
        pseq = self._read_u64_seqlock(SHM_POSE_GEN_OFF, SHM_POSE_CURR_SEQ_OFF)
        if pseq is None:
            return None
        cseq = self._read_u64_seqlock(SHM_CONTACT_GEN_OFF, SHM_CONTACT_SEQ_OFF)
        if cseq is None:
            return None
        return cseq <= pseq <= cseq + SHM_CONTACT_MAX_LAG

    def pose_seq(self):
        seq = self._read_u64_seqlock(SHM_POSE_GEN_OFF, SHM_POSE_CURR_SEQ_OFF)
        return seq if seq is not None else struct.unpack_from("<Q", self.mm, SHM_POSE_CURR_SEQ_OFF)[0]

    def close(self):
        try:
            if self.active:
                self.write([0.0, 0.0, 0.0, 0.0], False, 0, False, active=False)
            else:
                self._set_rc_flag(False)
        except (OSError, ValueError):
            pass
        try:
            self.mm.close()
        finally:
            if self._file is not None:
                self._file.close()
            else:
                os.close(self.fd)


def enviar_modo_vuelo(direccion, modo):
    """Send live flight mode change to POST /live (best-effort on switch transition)."""
    c = Cliente(direccion)
    try:
        c.post("/live", json.dumps({"flightMode": int(modo)}, separators=(",", ":")))
    except Fallo as e:
        aviso(f"Warning: could not update flightMode to {modo}: {e}")
    finally:
        c.cerrar()


def _volar_shm(shm, mando, mapa, reposo, parar, terminal, boton, enderezar,
               esperar_bajo, puerta, arm_boton=None, aux_ctrl=None, on_flight_mode=None):
    """250 Hz SHM v4 RC flight loop (0 HTTP /step calls during flight)."""
    poller = None
    if not IS_WIN and mando.fd is not None:
        poller = select.poll()
        poller.register(mando.fd, select.POLLIN)
        if terminal.fd is not None:
            poller.register(terminal.fd, select.POLLIN)
    primero = True
    manual_disarm = False
    pending_cmd = NADA
    pending_until = 0.0
    pending_pose_seq = 0
    last_stick_move = time.monotonic()
    prev_rc = None
    if aux_ctrl is not None:
        aux_ctrl.sync_initial(mando)
        arm_b = aux_ctrl.bindings.get("arm")
        if arm_b and arm_b["kind"] == "axis" and arm_b["axis"] in mando.ejes:
            init_high = _aux_axis_norm(mando.ejes[arm_b["axis"]], arm_b) >= 0.25
            manual_disarm = not init_high
            if puerta is not None:
                puerta.manual_disarm = manual_disarm
    if puerta is not None:
        puerta.latch_armed = True
    try:
        while not parar():
            if not shm.bridge_alive():
                return False  # bridge stopped or restarted
            mando.leer()
            rc = mando.canales(mapa)
            if primero and esperar_bajo and not reposo(rc[3]):
                shm.write([0.0, 0.0, 0.0, reposo.neutro], False, NADA, True, active=True)
                if not esperar_gas_bajo(mando, mapa, parar, reposo):
                    return True
                mando.pulsados.clear()
                if aux_ctrl is not None:
                    aux_ctrl.sync_initial(mando)
                continue
            if primero and puerta is None:
                comprobar_gas(rc[3], reposo)
            if puerta is not None:
                puerta.respuesta({
                    "world": shm.world_connected(),
                    "camera_flying": shm.camera_flying(),
                })
            aux_ev = aux_ctrl.poll(mando) if aux_ctrl is not None else None
            if aux_ev and aux_ev["flight_mode"] is not None and on_flight_mode is not None:
                on_flight_mode(aux_ev["flight_mode"])

            pide_arm_btn = (mando.mantenido(arm_boton, PULSACION_ARM) if arm_boton is not None else False) or bool(aux_ev and aux_ev["arm_toggle"])
            arm_sw_flip = aux_ev["arm_switch"] if aux_ev else None
            if pide_arm_btn:
                if puerta is not None:
                    puerta.toggle_manual_arm()
                    manual_disarm = puerta.manual_disarm
                else:
                    manual_disarm = not manual_disarm
            elif arm_sw_flip is not None:
                want_disarm = not arm_sw_flip
                if want_disarm != manual_disarm:
                    manual_disarm = want_disarm
                    if puerta is not None:
                        puerta.manual_disarm = manual_disarm
                        puerta._arm_grace_until = time.monotonic() + ARM_TOGGLE_GRACE_S
                        puerta._cam_off_since = None
                    aviso("AUX arm switch: ARMED." if arm_sw_flip else "AUX arm switch: DISARMED.")
            elif aux_ev and aux_ev["arm_switch_state"] is not None:
                # Keep manual_disarm enforced whenever 2-pos AUX arm switch is low
                if not aux_ev["arm_switch_state"]:
                    manual_disarm = True
                    if puerta is not None:
                        puerta.manual_disarm = True

            armado = (not manual_disarm) and (puerta is None or puerta.pasa(rc[3]))
            waiting = puerta is not None and not armado and not manual_disarm

            pide_reinicio = terminal.pedido() | mando.mantenido(boton) | bool(aux_ev and aux_ev["respawn"])
            pide_enderezar = mando.mantenido(enderezar, PULSACION_ENDEREZAR) | bool(aux_ev and aux_ev["turtle"])
            pide_set_spawn = bool(aux_ev and aux_ev["set_spawn"])
            pide_cycle_pid = bool(aux_ev and aux_ev["cycle_pid"])
            pide_cycle_osd = bool(aux_ev and aux_ev["cycle_osd"])
            orden = REINICIAR if primero else NADA
            if primero:
                pass
            elif pide_arm_btn or arm_sw_flip is not None:
                orden = CMD_TOGGLE_ARM
            elif pide_reinicio:
                if reposo(rc[3]):
                    orden = REINICIAR
                aviso("Dron reiniciado." if orden else
                      f"Reinicio descartado: {reposo.pide} (está al {rc[3]:.0%}) y repite.")
            elif pide_enderezar:
                if not armado:
                    aviso("Enderezar descartado: el dron está desarmado.")
                elif not reposo(rc[3]):
                    aviso(f"Enderezar descartado: {reposo.pide} (está al {rc[3]:.0%}) y repite.")
                else:
                    orden = ENDEREZAR
            elif pide_set_spawn:
                orden = CMD_SET_SPAWN
                aviso("AUX: custom spawn set.")
            elif pide_cycle_pid:
                orden = CMD_CYCLE_PID
                aviso("AUX: cycle PID profile.")
            elif pide_cycle_osd:
                orden = CMD_CYCLE_OSD
                aviso("AUX: cycle OSD profile.")

            now_m = time.monotonic()
            if prev_rc is None or any(abs(a - b) > 1e-4 for a, b in zip(rc, prev_rc)):
                last_stick_move = now_m
                prev_rc = list(rc)
            if orden != NADA:
                pending_cmd = orden
                pending_until = now_m + 0.020
                pending_pose_seq = shm.pose_seq()
            elif pending_cmd != NADA:
                if shm.pose_seq() != pending_pose_seq or now_m >= pending_until:
                    pending_cmd = NADA

            out_rc = rc if armado else [0.0, 0.0, 0.0, reposo.neutro]
            shm.write(out_rc, armado, pending_cmd, waiting, active=True)
            primero = False
            active_flight = (
                armado or (puerta is None) or shm.camera_flying() or (pending_cmd != NADA)
            )
            recent_stick = (now_m - last_stick_move) < 0.5
            period_ms = SHM_PERIODO_MS if (active_flight or recent_stick) else 25
            if poller is not None:
                poller.poll(period_ms)
            else:
                time.sleep(period_ms / 1000.0)
        return True
    finally:
        shm.close()


def volar(mando, mapa, perfil, direccion, parar, terminal=None, boton=None,
          enderezar=None, esperar_bajo=False, con_mundo=False, tecla="F7", arm_boton=None,
          ident=None):
    """Vuela hasta que parar() sea cierto o algo falle. Siempre envía /game 0."""
    terminal = terminal or Terminal()
    cuerpo_perfil(perfil), cuerpo_montaje(perfil)  # valida antes de contactar
    camara, reposo = cuerpo_camara(perfil), Reposo(modo_vuelo(perfil))
    aux_bindings = {}
    if ident is not None:
        aux_bindings = parsear_aux(perfil, ident)
    elif isinstance(perfil.get("aux"), dict) and len(perfil.get("devices", {})) == 1:
        only_id = next(iter(perfil["devices"]))
        aux_bindings = parsear_aux(perfil, only_id)
    aux_ctrl = AuxController(aux_bindings, initial_mode=modo_vuelo(perfil)) if aux_bindings else None
    on_fm = (lambda m: enviar_modo_vuelo(direccion, m)) if aux_ctrl else None
    # El estado inicial del kernel puede ser antiguo: hay que dar tiempo a un informe nuevo.
    fin = time.monotonic() + ASENTAMIENTO
    while time.monotonic() < fin:
        if parar():
            return
        mando.leer()
        time.sleep(0.01)
    mando.leer()
    # Con con_mundo no se mira el gas aquí: hay que publicar la pose ya, desarmado.
    esperar_bajo = esperar_bajo and not con_mundo
    if esperar_bajo:
        if not esperar_gas_bajo(mando, mapa, parar, reposo):
            return
    elif not con_mundo:
        comprobar_gas(mando.canales(mapa)[3], reposo)

    cliente = Cliente(direccion)
    perdido = apagado = False  # apagado: lo ha hecho otro cliente y no hay nada que cerrar
    try:
        configurar(cliente, perfil)
        try:
            cliente.post("/game", camara)
            aviso("Conectado. Ctrl+C o SIGTERM para terminar." if con_mundo else
                  "Volando. Ctrl+C o SIGTERM para terminar.")
            if terminal.fd is not None:
                aviso(f"Reinicio: r y Enter, con el gas {reposo.donde}.")
            if boton is not None:
                aviso(f"Reinicio: mantén el botón {boton} {PULSACION:g} s, con el gas {reposo.donde}.")
            if enderezar is not None:
                aviso(f"Enderezar: mantén el botón {enderezar} {PULSACION_ENDEREZAR:g} s, "
                      f"con el gas {reposo.donde}.")
            puerta = Puerta(reposo, tecla) if con_mundo else None
            # Lo pulsado antes de volar no cuenta.
            mando.leer()
            mando.pulsados.clear()
            terminal.pedido()
            shm = ShmRcWriter.try_open()
            if shm is not None:
                ok = _volar_shm(shm, mando, mapa, reposo, parar, terminal, boton, enderezar,
                                esperar_bajo, puerta, arm_boton=arm_boton,
                                aux_ctrl=aux_ctrl, on_flight_mode=on_fm)
                if ok or not puerta:
                    return
                aviso(f"Desarmado: puente perdido. Reintentando hasta {RECONEXION:g} s.")
                perdido = True
            if aux_ctrl is not None:
                aux_ctrl.sync_initial(mando)
            reloj, primero = Reloj(time.monotonic_ns()), True
            vigilar = time.monotonic() + VIGILANCIA
            while not parar():
                if perdido:
                    if not esperar_libre(cliente, mando, terminal, parar):
                        break
                    try:
                        configurar(cliente, perfil)
                        cliente.post("/game", camara)
                    except Rechazo:
                        raise
                    except Fallo:
                        continue  # el puente ha vuelto a caer: esperar_libre pone el límite
                    aviso("Enlace recuperado. El dron vuelve al origen.")
                    perdido = apagado = False
                    puerta = Puerta(reposo, tecla)
                    reloj, primero = Reloj(time.monotonic_ns()), True
                    vigilar = time.monotonic() + VIGILANCIA
                time.sleep(max(0, reloj.proximo() - time.monotonic_ns()) / 1e9)
                pasos = reloj.pasos(time.monotonic_ns())
                if not pasos:
                    continue
                mando.leer()
                rc = mando.canales(mapa)
                if primero and esperar_bajo and not reposo(rc[3]):
                    # Se ha movido el gas mientras se conectaba: vuelve a esperar.
                    if not esperar_gas_bajo(mando, mapa, parar, reposo):
                        break
                    mando.pulsados.clear()
                    reloj = Reloj(time.monotonic_ns())
                    continue
                if primero and not con_mundo:
                    comprobar_gas(rc[3], reposo)
                armado = puerta is None or puerta.pasa(rc[3])
                aux_ev = aux_ctrl.poll(mando) if aux_ctrl is not None else None
                if aux_ev and aux_ev["flight_mode"] is not None and on_fm is not None:
                    on_fm(aux_ev["flight_mode"])
                if aux_ev and aux_ev["arm_switch"] is not None:
                    if puerta is not None:
                        puerta.manual_disarm = not aux_ev["arm_switch"]
                elif aux_ev and aux_ev["arm_toggle"]:
                    if puerta is not None:
                        puerta.toggle_manual_arm()
                if puerta is not None and puerta.manual_disarm:
                    armado = False
                # Se consumen siempre las tres peticiones: ninguna queda pendiente.
                pide_reinicio = terminal.pedido() | mando.mantenido(boton) | bool(aux_ev and aux_ev["respawn"])
                pide_enderezar = mando.mantenido(enderezar, PULSACION_ENDEREZAR) | bool(aux_ev and aux_ev["turtle"])
                orden = REINICIAR if primero else NADA
                if primero:
                    pass
                elif pide_reinicio:
                    # Con gas alto se descarta; no queda pendiente para cuando baje.
                    if reposo(rc[3]):
                        orden = REINICIAR
                    aviso("Dron reiniciado." if orden else
                          f"Reinicio descartado: {reposo.pide} (está al {rc[3]:.0%}) y repite.")
                elif pide_enderezar:
                    if not armado:
                        aviso("Enderezar descartado: el dron está desarmado.")
                    elif not reposo(rc[3]):
                        aviso(f"Enderezar descartado: {reposo.pide} (está al {rc[3]:.0%}) y repite.")
                    else:
                        orden = ENDEREZAR
                if not armado:
                    pasos, rc = 0, [0.0, 0.0, 0.0, reposo.neutro]
                try:
                    respuesta = cliente.post("/step", f"{pasos} "
                                             + " ".join(f"{v:.6f}" for v in rc) + f" {orden}")
                except Rechazo as e:
                    # Un puente sin esta orden responde 400 y no avanza: se sigue volando.
                    if orden != ENDEREZAR or e.estado != 400:
                        raise
                    aviso(f"No se ha podido enderezar. {e}")
                    continue
                except Fallo as e:
                    if not puerta:
                        raise
                    aviso(f"Desarmado: {e}. Reintentando hasta {RECONEXION:g} s.")
                    perdido = True
                    continue
                primero = False
                if puerta or orden == ENDEREZAR:
                    estado = objeto(respuesta)
                    if orden == ENDEREZAR:
                        avisar_enderezado(estado)
                    if puerta:
                        puerta.respuesta(estado)
                # /step no dice si /game sigue activo. Con entorno lo está seguro; sin él se
                # pregunta de vez en cuando, y solo desarmado: nunca durante el vuelo.
                if puerta and not puerta.mundo and time.monotonic() >= vigilar:
                    vigilar = time.monotonic() + VIGILANCIA
                    try:
                        perdido = apagado = juego_apagado(cliente)
                    except Fallo:
                        perdido = True
                    if apagado:
                        aviso("Otro cliente ha desactivado el juego. Se recuperará cuando nadie "
                              "use la simulación.")
                    elif perdido:
                        aviso(f"El puente no responde. Reintentando hasta {RECONEXION:g} s.")
        finally:
            # Conexión nueva: la anterior puede haber quedado a medias.
            cierre = Cliente(direccion)
            try:
                if not apagado:
                    cierre.post("/game", "0")
            except Fallo as e:
                aviso(f"Aviso: no se pudo desactivar el juego. {e}")
            finally:
                cierre.cerrar()
    finally:
        cliente.cerrar()


def _ejes(texto):
    if not re.fullmatch(r"[0-9]{1,2}(,[0-9]{1,2}){3}", texto):
        raise argparse.ArgumentTypeError("se esperan cuatro números: roll,pitch,yaw,gas")
    ejes = [int(x) for x in texto.split(",")]
    if len(set(ejes)) != 4:
        raise argparse.ArgumentTypeError("los cuatro ejes deben ser distintos")
    return ejes


def _boton(texto):
    if not re.fullmatch(r"[0-9]{1,3}", texto) or int(texto) > 255:
        raise argparse.ArgumentTypeError("se espera un número de botón entre 0 y 255")
    return int(texto)


def ruta_cerrojo():
    base = runtime_dir()
    return os.path.join(base, "fpvi-pilot.lock") if base and os.path.isabs(base) else None


def tomar_cerrojo(ruta):
    """Un solo piloto por sesión: el segundo pisaría al primero y al salir le apagaría /game."""
    if IS_WIN:
        try:
            fh = open(ruta, "a+b")
        except OSError as e:
            raise Fallo(f"Cannot create lock {ruta}: {e}") from e
        try:
            fh.seek(0)
            msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError:
            fh.close()
            raise Fallo("Another pilot instance is already running; stop it first.") from None
        return fh
    try:
        fd = os.open(ruta, os.O_RDWR | os.O_CREAT | os.O_CLOEXEC | os.O_NOFOLLOW, 0o600)
    except OSError as e:
        raise Fallo(f"No se puede crear {ruta}: {e.strerror}") from e
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        os.close(fd)
        raise Fallo("Ya hay otro piloto en marcha; detenlo antes.") from None
    return fd  # se libera al cerrarlo, también si el proceso muere


def main(argv=None, *, abrir=Mando.abrir, direccion=SERVIDOR, terminal=None, cerrojo=None):
    p = argparse.ArgumentParser(description="Vuela FPVI en segundo plano desde una emisora o mando.")
    p.add_argument("--js", default="/dev/input/js0", metavar="RUTA",
                   help="joystick (por defecto, %(default)s)")
    p.add_argument("--profile", required=True, metavar="JSON", help="perfil exportado por la UI")
    p.add_argument("--device", metavar="ID",
                   help="id del dispositivo en el perfil, o un fragmento único")
    p.add_argument("--axes", type=_ejes, metavar="R,P,Y,G",
                   help="ejes de jsN, desde 0, en lugar de los del perfil")
    p.add_argument("--reset-button", type=_boton, metavar="N",
                   help=f"botón de jsN, desde 0, que reinicia el dron al mantenerlo "
                        f"{PULSACION:g} s con el gas abajo (por defecto, ninguno)")
    p.add_argument("--right-button", type=_boton, metavar="N",
                   help=f"botón de jsN, desde 0, que endereza el dron al mantenerlo "
                        f"{PULSACION_ENDEREZAR:g} s con el gas abajo (por defecto, ninguno)")
    p.add_argument("--arm-button", type=_boton, metavar="N",
                   help="joystick button index (0..255) that toggles manual arm/disarm (command=7)")
    p.add_argument("--wait-low", action="store_true",
                   help=f"al arrancar, espera a que el gas lleve {GAS_MANTENIDO:g} s abajo "
                        "en lugar de salir si está alto")
    p.add_argument("--gate-world", action="store_true",
                   help="publica la pose desarmado y solo vuela con entorno del juego (cámara) "
                        f"y tras {GAS_MANTENIDO:g} s de gas abajo; si se pierde, vuelve a esperar")
    p.add_argument("--camera-key", default="F7", metavar="TECLA",
                   help="tecla que se muestra en el aviso de espera al juego (por defecto, F7)")
    a = p.parse_args(argv)
    if a.right_button is not None and a.right_button == a.reset_button:
        p.error("--right-button y --reset-button deben ser botones distintos")
    if a.arm_button is not None and a.arm_button in (a.reset_button, a.right_button):
        p.error("--arm-button must be distinct from --reset-button and --right-button")

    detener = False

    def al_recibir(*_):
        nonlocal detener
        detener = True

    previos = {}
    sigs = [signal.SIGINT, signal.SIGTERM]
    if hasattr(signal, "SIGHUP"):
        sigs.append(signal.SIGHUP)
    for s in sigs:
        if hasattr(signal, "SIGHUP") and s == signal.SIGHUP and signal.getsignal(s) == signal.SIG_IGN:
            continue  # lanzado con nohup
        previos[s] = signal.signal(s, al_recibir)
    # Lanzado con «&», leer la terminal debe fallar y no detener el proceso.
    if hasattr(signal, "SIGTTIN"):
        previos[signal.SIGTTIN] = signal.signal(signal.SIGTTIN, signal.SIG_IGN)
    mando = fd_cerrojo = None
    try:
        perfil = cargar_perfil(a.profile)
        ident, mapa = elegir_dispositivo(perfil, a.device)
        js_path = a.js
        if IS_WIN and js_path == "/dev/input/js0":
            found = windows_controllers()
            if not found:
                raise Fallo("No controller detected on Windows")
            id_low = ident.lower()
            picked = next(
                (ruta for ruta, nombre, _ in found
                 if nombre and (nombre.lower() in id_low or id_low in nombre.lower())),
                found[0][0],
            )
            js_path = picked
        mando = abrir(js_path)
        mapa = ajustar_ejes(mapa, ident, mando.codigos, a.axes, ruta=js_path)
        for boton in (a.reset_button, a.right_button, a.arm_button):
            if None not in (boton, mando.botones) and boton >= mando.botones:
                raise Fallo(f"El mando no tiene el botón {boton}: "
                            f"tiene {mando.botones}, numerados desde 0")
        aviso(f"{js_path}: {mando.nombre or 'sin nombre'}\nPerfil: {ident}\nEjes jsN: "
              + ", ".join(f"{n}={m['axis']}" for n, m in zip(CANALES, mapa)))
        if cerrojo:
            fd_cerrojo = tomar_cerrojo(cerrojo)
        volar(mando, mapa, perfil, direccion, lambda: detener, terminal, a.reset_button,
              a.right_button, a.wait_low, a.gate_world, a.camera_key, a.arm_button, ident=ident)
        aviso("Vuelo terminado.")
        return 0
    except Fallo as e:
        aviso(f"Error: {e}")
        return 1
    finally:
        if mando:
            mando.cerrar()
        if fd_cerrojo is not None:
            if IS_WIN and hasattr(fd_cerrojo, "close"):
                try:
                    fd_cerrojo.seek(0)
                    msvcrt.locking(fd_cerrojo.fileno(), msvcrt.LK_UNLCK, 1)
                except OSError:
                    pass
                fd_cerrojo.close()
            else:
                os.close(fd_cerrojo)
        for s, previo in previos.items():
            signal.signal(s, previo)


if __name__ == "__main__":
    sys.exit(main(cerrojo=ruta_cerrojo()))
