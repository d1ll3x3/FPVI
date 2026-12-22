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
GAS_MANTENIDO = 0.4          # s de gas en reposo que piden --wait-low y --gate-world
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


def windows_controllers():
    """Enumerate Windows XInput and winmm controllers without external dependencies."""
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
    try:
        winmm = ctypes.WinDLL("winmm")
        caps_cls, _ = _winmm_structs()
        count = int(winmm.joyGetNumDevs())
        for idx in range(min(count, 16)):
            caps = caps_cls()
            if winmm.joyGetDevCapsW(idx, ctypes.byref(caps), ctypes.sizeof(caps)) == 0:
                name = caps.szPname or f"Joystick {idx}"
                num_axes = max(1, min(6, int(caps.wNumAxes)))
                found.append((f"winmm:{idx}", name, list(range(num_axes))))
    except OSError:
        pass
    return found


class Mando:
    """Lector no bloqueante de eventos joydev (o XInput/winmm en Windows)."""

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
            if isinstance(ruta, str) and ruta.startswith("winmm:"):
                idx = int(ruta.split(":", 1)[1])
                winmm = ctypes.WinDLL("winmm")
                caps_cls, _ = _winmm_structs()
                caps = caps_cls()
                if winmm.joyGetDevCapsW(idx, ctypes.byref(caps), ctypes.sizeof(caps)) != 0:
                    raise Fallo(f"Joystick {idx} unavailable")
                return WinMMMando(idx, caps.szPname, caps, winmm)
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


def ajustar_ejes(mapa, ident, codigos, manual=None):
    """Pasa los ejes del navegador a los de jsN.

    Con «STANDARD GAMEPAD» Chromium reordena: 0-3 son X, Y, RX y RY, y los gatillos
    dejan de contar como ejes. En el resto de dispositivos la numeración coincide.
    """
    if manual is None:
        if "STANDARD GAMEPAD" not in ident:
            return mapa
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
            if raw_world is True:
                if not self.mundo:
                    aviso(f"Juego conectado: mantén el gas {self.reposo.donde} "
                          f"{GAS_MANTENIDO:g} s para armar.")
                self.mundo = True
            elif raw_world is False and not self.abierta:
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
            if poller is not None:
                poller.poll(SHM_PERIODO_MS)
            else:
                time.sleep(SHM_PERIODO_MS / 1000.0)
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
        mapa = ajustar_ejes(mapa, ident, mando.codigos, a.axes)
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
