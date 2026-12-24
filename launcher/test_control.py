#!/usr/bin/env python3
"""Pruebas aisladas: copia del árbol en un directorio temporal, con piloto, juego, mando y
puente falsos. No ven ni tocan los procesos reales, que tienen otra ruta."""
import contextlib
import io
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import control as c  # noqa: E402

REAL = c.RAIZ
PILOTO = '''import json, os, signal, sys, time
fin = []
signal.signal(signal.SIGTERM, lambda *_: fin.append(1))
open("argv.json", "w").write(json.dumps(sys.argv[1:]))
modo = open("modo").read()
if modo == "falla":
    print("Error: simulado", file=sys.stderr); sys.exit(1)
if modo != "mudo":
    print("Perfil\\nConectado. Ctrl+C", file=sys.stderr, flush=True)
while not fin or modo == "sordo":
    time.sleep(.02)
'''
SERIE = json.loads((REAL / "profiles/GameSir-Mode2.json").read_text())
EJES = [0, 1, 2, 3, 4, 5, 16, 17]
GAMESIR = ("/dev/input/js0", c.GAMESIR, EJES)
RADIO = ("/dev/input/js1", "FrSky Taranis", [0, 1, 2, 3])
MAPA = [{"axis": i, "min": -1, "max": 1, "invert": False} for i in range(4)]
CRAFT = {"massG": 400, "cells": 6}


class Base(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.raiz = Path(d.name).resolve()
        for nombre in ("pilot", "profiles", "build", "launcher"):
            (self.raiz / nombre).mkdir()
        shutil.copy(REAL / "fly-gta.sh", self.raiz)
        shutil.copy(REAL / "profiles/GameSir-Mode2.json", self.raiz / "profiles")
        (self.raiz / "pilot/fpvi_pilot.py").write_text(PILOTO)
        self.modo("bien")
        self.juego("sleep 30")
        servidor = socket.create_server(("127.0.0.1", 0))
        self.addCleanup(servidor.close)
        self.mandos = [GAMESIR]
        for nombre, valor in (("RAIZ", self.raiz), ("PUENTE", servidor.getsockname()),
                              ("PLAZO_JUEGO", .3), ("mandos", lambda: self.mandos),
                              ("juego_abierto", self.juego_falso_abierto)):
            p = mock.patch.object(c, nombre, valor)
            p.start()
            self.addCleanup(p.stop)
        self.addCleanup(self.limpiar)

    def limpiar(self):
        """Mata solo procesos cuyo directorio de trabajo es el temporal de esta prueba."""
        for p in c.procesos():
            with contextlib.suppress(OSError):
                if Path(os.readlink(f"/proc/{p}/cwd")) == self.raiz:
                    os.kill(p, signal.SIGKILL)

    def modo(self, texto):
        (self.raiz / "modo").write_text(texto)

    def juego(self, orden):
        ruta = self.raiz / "open-pengvin.sh"
        ruta.write_text(f"#!/usr/bin/env bash\necho x >> aperturas\n{orden}\n")
        ruta.chmod(0o755)

    def juego_falso_abierto(self):
        # El detector real también vería el juego de verdad; aquí solo cuenta el temporal.
        return any(c.guion(p, "bash") == self.raiz / "open-pengvin.sh" for p in c.procesos())

    def orden(self, *args):
        salida = io.StringIO()
        with contextlib.redirect_stdout(salida), contextlib.redirect_stderr(salida):
            codigo = c.main(list(args))
        return codigo, salida.getvalue()

    def exportar(self, **cambios):
        perfil = {**SERIE, "craft": CRAFT, **cambios}
        (self.raiz / "build/launcher-profile.json").write_text(json.dumps(perfil))
        return perfil

    def activo(self):
        return json.loads((self.raiz / "build/launcher-active.json").read_text())


class Perfiles(Base):
    def preparar(self):
        _, opciones, avisos = c.preparar_perfil()
        return self.activo(), opciones, avisos

    def test_de_serie(self):
        perfil, opciones, avisos = self.preparar()
        self.assertEqual((perfil, avisos), (SERIE, []))
        self.assertEqual(opciones, ["--js", "/dev/input/js0", "--wait-low", "--gate-world", "--hot-plug",
                                    "--right-button", "9", "--reset-button", "10", "--view-button", "3"])

    def test_exportado_compatible(self):
        ident = c.GAMESIR + " (Vendor: 3537 Product: 1010)"
        enviado = self.exportar(devices={"Otro": MAPA, ident: MAPA}, tuned=True)
        perfil, _, avisos = self.preparar()
        self.assertEqual(perfil, {**enviado, "devices": {ident: MAPA}})
        self.assertEqual(avisos, [])

    def test_exportado_de_otro_mando_conserva_el_resto(self):
        enviado = self.exportar(devices={"FrSky Taranis (Vendor: 1)": MAPA},
                                pid=[[70, 50, 40, 30, 95]] * 3, camera={"tilt": 30, "fov": 120})
        perfil, _, avisos = self.preparar()
        self.assertEqual(perfil, {**enviado, "devices": SERIE["devices"]})
        self.assertEqual(len(avisos), 1)
        for devices in ({}, None, {c.GAMESIR: MAPA[:3]}, {c.GAMESIR: [{**MAPA[0], "axis": 40}] + MAPA[1:]}):
            with self.subTest(devices=devices):
                self.exportar(devices=devices)
                self.assertEqual(self.preparar()[0]["devices"], SERIE["devices"])

    def test_otro_mando_sin_botones(self):
        self.mandos = [GAMESIR, RADIO]
        self.exportar(devices={"FrSky Taranis (Vendor: 1)": MAPA})
        self.assertEqual(self.preparar()[1], ["--js", "/dev/input/js1", "--wait-low", "--gate-world", "--hot-plug"])

    def test_exportado_no_valido(self):
        ruta = self.raiz / "build/launcher-profile.json"
        for texto in ("", "[]", "{", "[" * 50000, " " * 70000):
            ruta.write_text(texto)
            with self.subTest(texto=texto[:5]):
                perfil, _, avisos = self.preparar()
                self.assertEqual((perfil, len(avisos)), (SERIE, 1))
        for cambio in ({"pid": []}, {"rates": None}, {"camera": {"tilt": 90}}, {"craft": {"kv": 9}},
                       {"craft": "$(id)"}, {"camera": {"positions": [[0, 0]] * 5}}):
            self.exportar(**cambio)
            with self.subTest(cambio=cambio):
                self.assertEqual(self.preparar()[0], SERIE)
        ruta.unlink()
        ruta.symlink_to(self.raiz / "profiles/GameSir-Mode2.json")
        self.assertEqual(len(self.preparar()[2]), 1)

    def test_sin_mando(self):
        self.mandos = []
        self.assertEqual(self.orden("start")[0], c.SIN_PILOTO)
        self.assertEqual(c.pilotos(), [])

    def test_edgetx_matching_strategies(self):
        tx16s = ("/dev/input/js2", "RadioMaster TX16S Joystick", [0, 1, 2, 3, 4, 5])
        # Substring / OpenTX-EdgeTX naming mismatch
        p_sub = {"devices": {"OpenTX TX16S (Vendor: 1209 Product: 4f54)": MAPA}}
        self.assertEqual(c.dispositivo_compatible(p_sub, [tx16s]), (tx16s[0], tx16s[1], "OpenTX TX16S (Vendor: 1209 Product: 4f54)"))
        # USB vendor:product sysfs match even when names differ completely
        p_vid = {"devices": {"Custom EdgeTX Transmitter (Vendor: 1209 Product: 4f54)": MAPA}}
        with mock.patch.object(c, "_usb_vid_pid_from_sysfs", lambda path: ("1209", "4f54") if path == tx16s[0] else None):
            res = c.dispositivo_compatible(p_vid, [tx16s])
            self.assertEqual(res, (tx16s[0], tx16s[1], "Custom EdgeTX Transmitter (Vendor: 1209 Product: 4f54)"))
        # Non-matching devices still return None
        p_other = {"devices": {"Logitech Extreme 3D Pro": MAPA}}
        self.assertIsNone(c.dispositivo_compatible(p_other, [tx16s]))

    def test_aux_preserved_and_suppresses_warning(self):
        self.mandos = [RADIO]
        ident = "FrSky Taranis (Vendor: 0483 Product: 5710)"
        aux_map = {
            "arm": {"kind": "axis", "axis": 3, "min": -1, "max": 1},
            "turtle": {"kind": "button", "index": 0},
        }
        self.exportar(devices={ident: MAPA}, aux={ident: aux_map, "Other": {"respawn": {"kind": "button", "index": 1}}})
        perfil, opciones, avisos = self.preparar()
        self.assertEqual(perfil["aux"], {ident: aux_map})
        self.assertEqual(avisos, [])
        self.assertEqual(opciones, ["--js", "/dev/input/js1", "--wait-low", "--gate-world", "--hot-plug"])

    def test_aux_under_the_name_of_the_browser(self):
        """Nothing calibrated: the usual axes, and still the buttons the player chose."""
        self.mandos = [GAMESIR] if "GAMESIR" in globals() else [("/dev/input/js0", "GameSir T4 Kaleid", [0, 1, 2, 3, 4, 5, 16, 17])]
        name = "GameSir T4 Kaleid (STANDARD GAMEPAD Vendor: 3537 Product: 100e)"
        aux = {"arm": {"kind": "button", "index": 0, "std": True}}
        self.exportar(devices={}, aux={"Other radio": {"arm": {"kind": "button", "index": 1}}, name: aux})
        perfil, _, _ = self.preparar()
        self.assertEqual(perfil["aux"], {name: aux})

    def test_sticks_of_a_gamepad_that_is_not_calibrated(self):
        """By what the kernel calls each axis: roll, pitch, yaw and throttle of Mode 2."""
        for name, codes, axes in (("Pro Controller", [0, 1, 3, 4, 16, 17], [2, 3, 0, 1]),
                                  ("Xbox Wireless Controller", [0, 1, 2, 3, 4, 5, 16, 17], [3, 4, 0, 1]),
                                  ("8BitDo Pro 2", [0, 1, 2, 5, 16, 17], [2, 3, 0, 1])):
            with self.subTest(name=name), mock.patch.object(c, "IS_WIN", False):
                found = c._fallback_gamepad([("/dev/input/js0", name, codes)])
                self.assertEqual([m["axis"] for m in found[3]], axes)
        with mock.patch.object(c, "IS_WIN", True):  # there the numbers are our own
            for path, codes, axes in (("xinput:0", [0, 1, 2, 3, 4, 5], [3, 4, 0, 1]), ("dinput:0", [0, 1, 2, 3], [2, 3, 0, 1]),
                                      ("dinput:0", [0, 1, 2, 3, 4, 5], [2, 5, 0, 1]), ("dinput:0", [0, 1, 2, 3, 4], [3, 4, 0, 1])):
                with self.subTest(path=path, codes=codes):
                    self.assertEqual([m["axis"] for m in c._fallback_gamepad([(path, "Pro Controller", codes)])[3]], axes)

    def test_the_pilot_says_what_there_is(self):
        """After an unplugging: only the controllers it may take, and the buttons changed since it started."""
        self.mandos = [GAMESIR, RADIO]
        ident = "FrSky Taranis (Vendor: 0483 Product: 5710)"
        old, new = ({ident: {"arm": {"kind": "button", "index": n}}} for n in (0, 4))
        self.exportar(devices={ident: MAPA}, aux=old)
        _, opciones, _ = c.preparar_perfil(conectados=[RADIO], aux=new)
        self.assertEqual((opciones[1], self.activo()["aux"]), ("/dev/input/js1", new))
        self.assertEqual(c.preparar_perfil(conectados=[GAMESIR])[1][1], "/dev/input/js0")
        with self.assertRaises(c.Error):
            c.preparar_perfil(conectados=[])

    def test_edgetx_fallback_for_non_gamepad_radio(self):
        shutil.copy(REAL / "profiles/EdgeTX-Mode2.json", self.raiz / "profiles")
        self.mandos = [("/dev/input/js3", "RadioMaster Pocket", [0, 1, 2, 3, 4, 5])]
        # No exported profile, no GameSir connected -> falls back to EdgeTX-Mode2.json
        perfil, opciones, avisos = self.preparar()
        self.assertIn("EdgeTX Radio", perfil["devices"])
        self.assertEqual([m["axis"] for m in perfil["devices"]["EdgeTX Radio"]], [0, 1, 3, 2])
        self.assertEqual(opciones, ["--js", "/dev/input/js3", "--wait-low", "--gate-world", "--hot-plug"])
        self.assertTrue(any("EdgeTX" in a for a in avisos))


class Ordenes(Base):
    def test_uso(self):
        for args in ((), ("stop", "start"), ("--help",), ("start; id",), ("",)):
            with self.subTest(args=args):
                self.assertEqual(self.orden(*args)[0], c.USO)

    def test_start_y_stop(self):
        codigo, salida = self.orden("start")
        self.assertEqual(codigo, 0, salida)
        vivos = c.pilotos()
        self.assertEqual(len(vivos), 1)
        self.assertNotEqual(os.getsid(vivos[0]), os.getsid(0))
        self.assertEqual(json.loads((self.raiz / "argv.json").read_text())[:2],
                         ["--profile", str(self.raiz / "build/launcher-active.json")])
        self.assertEqual(self.orden("stop"), (0, "Piloto detenido.\n"))
        self.assertEqual((c.pilotos(), c.lanzadores()), ([], []))
        self.assertEqual(self.orden("stop"), (0, "No había ningún piloto.\n"))

    def test_start_reinicia_con_el_perfil_nuevo(self):
        self.orden("start")
        viejo = c.pilotos()
        self.exportar(camera={"tilt": 33, "fov": 120})
        codigo, salida = self.orden("start")
        self.assertEqual(codigo, 0, salida)
        self.assertIn("Piloto reiniciado", salida)
        self.assertEqual(self.activo()["camera"]["tilt"], 33)
        self.assertEqual((len(c.pilotos()), len(c.lanzadores())), (1, 1))
        self.assertNotEqual(c.pilotos(), viejo)

    def test_no_para_al_viejo_si_algo_no_sirve(self):
        self.orden("start")
        viejo = c.pilotos()
        activo = self.activo()

        def rechazado():
            codigo, salida = self.orden("start")
            self.assertEqual(codigo, c.SIN_PILOTO)
            self.assertIn("sigue en marcha", salida)
            self.assertEqual((c.pilotos(), self.activo()), (viejo, activo))
        self.exportar(rates=None)
        rechazado()
        self.exportar()
        self.mandos = []
        rechazado()
        self.mandos = [GAMESIR]
        with mock.patch.object(c, "puente_vivo", lambda: False):
            rechazado()

    def test_viejo_que_no_para_no_se_duplica(self):
        self.modo("sordo")
        self.orden("start")
        viejo = c.pilotos()
        with mock.patch.object(c, "PLAZO_PARADA", .3):
            self.assertEqual(self.orden("start")[0], c.NO_PARA)
        self.assertEqual(c.pilotos(), viejo)

    def test_stop_solo_el_nuestro(self):
        # Mismo nombre en otro directorio, y un proceso que solo menciona la ruta.
        otro = self.raiz / "build/fpvi_pilot.py"
        otro.write_text(PILOTO)
        ajenos = [subprocess.Popen(o, cwd=self.raiz, stderr=subprocess.DEVNULL) for o in (
            [sys.executable, str(otro)],
            [sys.executable, "-c", "import time; time.sleep(30)", "pilot/fpvi_pilot.py"])]
        # Uno nuestro lanzado a mano, con ruta relativa y -B.
        propio = subprocess.Popen([sys.executable, "-B", "pilot/fpvi_pilot.py"], cwd=self.raiz,
                                  stderr=subprocess.PIPE)
        propio.stderr.readline()
        self.assertEqual(c.pilotos(), [propio.pid])
        with mock.patch.object(c, "pilotos", lambda: [propio.pid] if propio.poll() is None else []):
            self.assertEqual(self.orden("stop")[0], 0)
        self.assertEqual(propio.returncode, 0)
        propio.stderr.close()
        for a in ajenos:
            self.assertIsNone(a.poll())
            a.kill()
            a.wait()

    def test_piloto_que_no_para(self):
        self.modo("sordo")
        self.assertEqual(self.orden("start")[0], 0)
        with mock.patch.object(c, "PLAZO_PARADA", .3):
            self.assertEqual(self.orden("stop")[0], c.NO_PARA)
        self.assertEqual(len(c.pilotos()), 1)  # nunca SIGKILL

    def test_piloto_que_no_arranca(self):
        self.modo("falla")
        codigo, salida = self.orden("start")
        self.assertEqual(codigo, c.SIN_PILOTO)
        self.assertIn("Error: simulado", salida)
        self.modo("mudo")
        with mock.patch.object(c, "PLAZO_INICIO", .6):
            self.assertEqual(self.orden("start")[0], c.SIN_PILOTO)
        self.assertEqual((c.pilotos(), c.lanzadores()), ([], []))

    def test_sin_puente(self):
        with mock.patch.object(c, "puente_vivo", lambda: False):
            self.assertEqual(self.orden("start")[0], c.SIN_PILOTO)
        self.assertEqual(c.lanzadores(), [])

    def test_launch_sin_duplicados(self):
        def juegos():
            return [p for p in c.procesos() if c.guion(p, "bash") == self.raiz / "open-pengvin.sh"]
        self.orden("launch")
        viejo, juego = c.pilotos(), juegos()
        codigo, salida = self.orden("launch")
        self.assertEqual(codigo, 0, salida)
        self.assertEqual(juegos(), juego)  # mismo proceso: ni cerrado ni repetido
        self.assertNotEqual(c.pilotos(), viejo)
        self.assertIn("ya estaba abierto", salida)
        self.assertEqual(len(c.pilotos()), 1)
        self.assertEqual((self.raiz / "aperturas").read_text(), "x\n")
        self.orden("stop")
        self.assertTrue(c.juego_abierto())  # stop no cierra el juego

    def test_launch_con_juego_que_falla(self):
        self.juego("echo Falta algo; exit 1")
        codigo, salida = self.orden("launch")
        self.assertEqual(codigo, c.SIN_JUEGO)
        self.assertIn("Falta algo", salida)
        self.assertEqual(len(c.pilotos()), 1)

    def test_launch_con_build(self):
        self.juego('echo "$PENGVIN_EXE|${PENGVIN_HOME:-}" > elegida; sleep 30')
        elegida = {"family": "PengVIn", "real": Path("/x/pengvin"), "home": Path("/casa")}
        with mock.patch.object(c.builds, "elegir", lambda i: elegida if i == "abc" else None):
            self.exportar(buildId="abc")
            codigo, salida = self.orden("launch")
            self.assertEqual(codigo, 0, salida)
            self.assertEqual((self.raiz / "elegida").read_text(), "/x/pengvin|/casa\n")
            # Con el juego abierto se aplica el perfil y no se abre otro, valga o no el id.
            self.exportar(buildId="otra")
            self.assertEqual(self.orden("launch")[0], 0)
        self.assertEqual((self.raiz / "aperturas").read_text(), "x\n")

    def juego_windows(self, orden):
        ruta = self.raiz / "open-windows.sh"
        ruta.write_text(f"#!/usr/bin/env bash\necho x >> aperturas\n{orden}\n")
        ruta.chmod(0o755)

    def test_launch_vodka_con_tecla(self):
        self.juego("echo pengvin >> mal; sleep 30")
        self.juego_windows('echo "$FPVI_EXE|$FPVI_FAMILIA|$FPVI_TECLA" > elegida; sleep 30')
        vodka = {"family": "Vodka", "real": Path("/x/vodka.exe"), "home": None}
        larp = {"family": "LARP", "real": Path("/x/larp.exe"), "home": None}
        for build, esperado in ((vodka, "/x/vodka.exe|vodka|F4\n"), (larp, "/x/larp.exe|larp|F4\n")):
            with self.subTest(familia=build["family"]):
                self.orden("stop")
                (self.raiz / "elegida").unlink(missing_ok=True)
                with mock.patch.object(c.builds, "elegir", lambda i, b=build: b if i == "v" else None):
                    self.exportar(buildId="v")  # sin tecla: la de fábrica
                    codigo, salida = self.orden("launch")
                    self.assertEqual(codigo, 0, salida)
                    self.assertEqual((self.raiz / "elegida").read_text(), esperado)
        self.assertFalse((self.raiz / "mal").exists())
        with mock.patch.object(c.builds, "elegir", lambda i: vodka):
            self.orden("stop")
            (self.raiz / "elegida").unlink()
            self.juego("sleep 30")
            self.exportar(buildId="v", cameraKey="F12")
            self.juego_windows('echo "$FPVI_TECLA" > elegida; sleep 30')
            self.assertEqual(self.orden("launch")[0], 0)
            self.assertEqual((self.raiz / "elegida").read_text(), "F12\n")

    def test_launch_vodka_por_su_launcher(self):
        self.juego("echo pengvin >> mal; sleep 30")
        self.juego_windows('echo "FPVI: launcher de Vodka abierto (/x); pulsa Jugar en él."; sleep 30')
        vodka = {"family": "Vodka", "real": Path("/x/vodka.exe"), "home": None}
        with mock.patch.object(c.builds, "elegir", lambda i: vodka):
            self.exportar(buildId="v")
            codigo, salida = self.orden("launch")
        self.assertEqual(codigo, 0, salida)
        self.assertIn("Launcher de Vodka abierto", salida)

    def test_launch_pengvin_gui_message(self):
        self.juego('echo "FPVI: launcher de PengVIn abierto (/x/pengvin gui); pulsa Jugar en él."; sleep 30')
        codigo, salida = self.orden("launch")
        self.assertEqual(codigo, 0, salida)
        self.assertIn("Launcher de PengVIn abierto", salida)

    def test_launch_vodka_tecla_que_choca(self):
        self.juego_windows("sleep 30")
        vodka = {"family": "Vodka", "real": Path("/x/vodka.exe"), "home": None}
        with mock.patch.object(c.builds, "elegir", lambda i: vodka):
            self.orden("start")
            viejo = c.pilotos()
            # F7 es la primera persona de Vodka; F5 a F10 también son suyas.
            for tecla in ("F7", "F5", "F6", "F8", "F9", "F10", "f4", "F13", "7", 7, ["F4"], "F4 ;"):
                self.exportar(buildId="v", cameraKey=tecla)
                with self.subTest(tecla=tecla):
                    codigo, salida = self.orden("launch")
                    self.assertEqual(codigo, c.SIN_TECLA, salida)
            self.assertEqual(c.pilotos(), viejo)

    def test_launch_con_build_no_valida(self):
        self.orden("start")
        viejo = c.pilotos()
        with mock.patch.object(c.builds, "listar", lambda: [
                {"id": "mala", "family": "PengVIn", "compatible": False, "real": Path("/x"), "home": None},
                {"id": "vodka", "family": "Vodka", "compatible": False, "real": Path("/x"), "home": None}]):
            for ident in ("/bin/sh", "mala", "vodka", "../x", 7, True, ["mala"], {"id": 1}):
                self.exportar(buildId=ident)
                with self.subTest(ident=ident):
                    self.assertEqual(self.orden("launch")[0], c.SIN_BUILD)
        self.assertEqual(c.pilotos(), viejo)
        self.assertFalse((self.raiz / "aperturas").exists())

    def test_launch_automatico(self):
        self.juego("env > entorno; sleep 30")
        for ident in (None, "", "auto"):
            self.exportar(buildId=ident)
            self.assertEqual(c.elegir_juego(), (self.raiz / "open-pengvin.sh", {}))
        limpio = {k: v for k, v in os.environ.items() if not k.startswith("PENGVIN")}
        with mock.patch.dict(os.environ, limpio, clear=True):
            self.assertEqual(self.orden("launch")[0], 0)
        self.assertNotIn("PENGVIN", (self.raiz / "entorno").read_text())

    def test_ordenes_simultaneas(self):
        fd = os.open(self.raiz / "launcher", os.O_RDONLY)
        c.fcntl.flock(fd, c.fcntl.LOCK_EX)
        self.assertEqual(self.orden("start")[0], c.OCUPADO)
        os.close(fd)


class Volar(Base):
    """fly-gta.sh cuando el puente lo ha arrancado él."""

    def probar(self, a_quien):
        falsos = self.raiz / "bin"
        falsos.mkdir()
        (falsos / "curl").write_text("#!/bin/sh\nexit 1\n")  # como si no hubiera puente
        (self.raiz / "bridge/build").mkdir(parents=True)
        puente = self.raiz / "bridge/build/fpvi_bridge"
        puente.write_text("#!/usr/bin/env bash\necho $$ > puente.pid\nexec sleep 30\n")
        for f in (falsos / "curl", puente):
            f.chmod(0o755)
        p = subprocess.Popen([str(self.raiz / "fly-gta.sh"), "profiles/GameSir-Mode2.json"],
                             cwd=self.raiz, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL, start_new_session=True,
                             env={**os.environ, "PATH": f"{falsos}:{os.environ['PATH']}"})
        fin = time.monotonic() + 5
        while not (self.raiz / "argv.json").exists() and time.monotonic() < fin:
            time.sleep(.02)
        time.sleep(.1)
        os.kill(c.pilotos()[0] if a_quien == "piloto" else p.pid, signal.SIGTERM)
        self.assertEqual(p.wait(5), 0)
        pid = int((self.raiz / "puente.pid").read_text())
        return bool(c.argumentos(pid))

    def test_stop_deja_el_puente(self):
        self.assertTrue(self.probar("piloto"))

    def test_cerrar_volar_cierra_su_puente(self):
        self.assertFalse(self.probar("volar"))


class BridgeUpdate(Base):
    def test_asegurar_puente_actualizado_no_op_without_binary(self):
        self.assertFalse(c.asegurar_puente_actualizado())

    def test_asegurar_puente_actualizado_restarts_deleted_binary(self):
        bridge_dir = self.raiz / "bridge/build"
        bridge_dir.mkdir(parents=True)
        binary = bridge_dir / "fpvi_bridge"
        # Build a tiny isolated executable copy so /proc/<pid>/exe points to `binary`.
        shutil.copy("/bin/sleep", binary)
        binary.chmod(0o755)
        proc = subprocess.Popen([str(binary), "30"], cwd=self.raiz)
        try:
            # Replace binary in place so the running process holds a deleted inode.
            binary.unlink()
            binary.write_text("#!/usr/bin/env bash\necho restarted > restarted.flag\nexec sleep 30\n")
            binary.chmod(0o755)
            self.assertTrue(c.asegurar_puente_actualizado())
            self.assertIsNotNone(proc.wait(timeout=3))
            fin = time.monotonic() + 2
            while not (self.raiz / "restarted.flag").exists() and time.monotonic() < fin:
                time.sleep(0.02)
            self.assertTrue((self.raiz / "restarted.flag").exists())
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait()


class WindowsLauncherTests(Base):
    def test_ident_matches_xinput_browser_ids(self):
        for ident in (
            "Xbox 360 Controller (XInput STANDARD GAMEPAD)",
            "GameSir-T4k (Vendor: 3537 Product: 1010)",
            "Controller (XInput STANDARD GAMEPAD)",
        ):
            with self.subTest(ident=ident):
                self.assertGreaterEqual(c._ident_matches(ident, "GameSir T4 Kaleid", "xinput:0"), 2)
        self.assertEqual(c._ident_matches("Logitech Extreme 3D Pro", "Other Stick", "xinput:0"), 0)

    def test_abrir_juego_windows_keeps_window_visible(self):
        fake_exe = self.raiz / "vodka-launcher.exe"
        fake_exe.write_bytes(b"")
        popen_calls = []

        def fake_popen(cmd, **kwargs):
            popen_calls.append((cmd, kwargs))
            return mock.Mock(pid=1234)

        detached = 0x00000008
        no_window = 0x08000000
        new_group = 0x00000200
        with (
            mock.patch.object(c, "IS_WIN", True),
            mock.patch.object(c, "juego_abierto", lambda: False),
            mock.patch.object(c, "elegir_juego", lambda: (fake_exe, {"FPVI_FAMILIA": "vodka", "FPVI_TECLA": "F4"})),
            mock.patch.object(c, "_stage_windows_mods", lambda *_: (self.raiz / "mods", {})),
            mock.patch.object(c, "_pick_windows_launcher", lambda exe, fam: exe),
            mock.patch.object(c.subprocess, "CREATE_NEW_PROCESS_GROUP", new_group, create=True),
            mock.patch.object(c.subprocess, "DETACHED_PROCESS", detached, create=True),
            mock.patch.object(c.subprocess, "CREATE_NO_WINDOW", no_window, create=True),
            mock.patch.object(c.subprocess, "Popen", fake_popen),
        ):
            msg = c.abrir_juego()
        self.assertIn("Launcher de Vodka abierto", msg)
        self.assertEqual(len(popen_calls), 1)
        flags = popen_calls[0][1]["creationflags"]
        self.assertEqual(flags, new_group)
        self.assertFalse(flags & detached)
        self.assertFalse(flags & no_window)

    def test_abrir_proceso_windows_hides_console(self):
        popen_calls = []

        def fake_popen(cmd, **kwargs):
            popen_calls.append((cmd, kwargs))
            return mock.Mock(pid=4321)

        detached = 0x00000008
        no_window = 0x08000000
        new_group = 0x00000200
        with (
            mock.patch.object(c, "IS_WIN", True),
            mock.patch.object(c.subprocess, "CREATE_NEW_PROCESS_GROUP", new_group, create=True),
            mock.patch.object(c.subprocess, "DETACHED_PROCESS", detached, create=True),
            mock.patch.object(c.subprocess, "CREATE_NO_WINDOW", no_window, create=True),
            mock.patch.object(c.subprocess, "Popen", fake_popen),
        ):
            c.abrir_proceso(["python.exe", "-B", "pilot/fpvi_pilot.py"], self.raiz / "build/test.log")
        self.assertEqual(len(popen_calls), 1)
        flags = popen_calls[0][1]["creationflags"]
        self.assertEqual(flags, no_window | new_group)
        self.assertFalse(flags & detached)


class Models(unittest.TestCase):
    def test_models_go_next_to_the_plugin(self):
        with tempfile.TemporaryDirectory() as tmp:
            root, target = Path(tmp) / "root", Path(tmp) / "mods"
            (root / "build/models").mkdir(parents=True)
            target.mkdir()
            with mock.patch.object(c, "RAIZ", root), mock.patch.dict(os.environ, {"FPVI_MODELS_DIR": ""}):
                c._stage_models(target)
                self.assertFalse((target / "models").exists())  # without a pack the game's own drone flies
                for name, data in (("fpvi.ztyp", b"types"), ("a.zdr", b"one"), ("note.txt", b"no")):
                    (root / "build/models" / name).write_bytes(data)
                c._stage_models(target)
                (root / "build/models/a.zdr").write_bytes(b"two")
                (target / "models/load.mark").write_bytes(b"")  # the plugin's own
                c._stage_models(target)
            self.assertEqual({p.name: p.read_bytes() for p in (target / "models").iterdir()}, {"fpvi.ztyp": b"types", "a.zdr": b"two", "load.mark": b""})

    def test_a_package_brings_its_own(self):
        with tempfile.TemporaryDirectory() as tmp:
            root, target = Path(tmp) / "root", Path(tmp) / "mods"
            (root / "plugins/vodka/models").mkdir(parents=True)
            target.mkdir()
            for name in ("fpvi.ztyp", "a.zdr"):
                (root / "plugins/vodka/models" / name).write_bytes(b"package")
            with mock.patch.object(c, "RAIZ", root), mock.patch.dict(os.environ, {"FPVI_MODELS_DIR": ""}):
                c._stage_models(target)
                self.assertEqual((target / "models/a.zdr").read_bytes(), b"package")
                (root / "build/models").mkdir(parents=True)
                for name in ("fpvi.ztyp", "a.zdr"):
                    (root / "build/models" / name).write_bytes(b"made here")
                c._stage_models(target)
                self.assertEqual((target / "models/a.zdr").read_bytes(), b"made here")


if __name__ == "__main__":
    unittest.main()
