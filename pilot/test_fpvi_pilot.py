#!/usr/bin/env python3
"""Pruebas simuladas: el mando es una tubería y el servidor, uno falso en puerto libre."""
import contextlib
import copy
import io
import json
import math
import os
import signal
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

import fpvi_pilot as fp

QX7 = "FrSky Taranis (Vendor: 0483 Product: 5710)"
XBOX = "Xbox 360 Controller (STANDARD GAMEPAD Vendor: 045e Product: 028e)"
MAPA = [{"axis": e, "invert": i, "min": -1, "max": 1}
        for e, i in ((0, False), (1, True), (3, False), (2, False))]
PERFIL = {"pid": [[60, 45, 35, 25, 90], [61, 46, 36, 25, 90], [100, 45, 0, 20, 90]],
          "rates": [[100, 10, 70], [101, 11, 71], [102, 12, 72]],
          "devices": {QX7: MAPA}, "doubleRotation": True,
          "camera": {"fov": 120, "tilt": 25, "hud": True, "cross": True}}
RAPIDO = mock.patch.object(fp, "ASENTAMIENTO", 0.03)


_runtime = None
_RUNTIME_VARS = ("XDG_RUNTIME_DIR", "FPVI_RUNTIME_DIR")
_real_runtime = {name: os.environ.get(name) for name in _RUNTIME_VARS}


def setUpModule():
    """Never the player's own runtime directory: a pilot under test would fly their live drone."""
    global _runtime
    _runtime = tempfile.TemporaryDirectory()  # mode 0700
    os.environ.pop("FPVI_RUNTIME_DIR", None)
    os.environ["XDG_RUNTIME_DIR"] = _runtime.name


def tearDownModule():
    for name, value in _real_runtime.items():
        if value is None:
            os.environ.pop(name, None)
        else:
            os.environ[name] = value
    _runtime.cleanup()


class Servidor(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self):
        self.peticiones, self.fallos, self.gancho = [], {}, lambda ruta, cuerpo: None
        self.estado = lambda ruta, cuerpo: 200     # estado variable, si no está en fallos
        self.datos = lambda ruta, cuerpo: b'{"ok":true}'
        self.consultas, self.consulta = 0, lambda ruta: None  # GET; None es un 404
        super().__init__(("127.0.0.1", 0), Manejador)
        threading.Thread(target=self.serve_forever, args=(0.01,), daemon=True).start()

    def de(self, ruta):
        return [c for r, c in self.peticiones if r == ruta]


class Manejador(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    disable_nagle_algorithm = True

    def do_GET(self):
        self.server.consultas += 1
        estado = self.server.consulta(self.path)
        self.send_response(200 if estado is not None else 404)
        datos = json.dumps(estado).encode()
        self.send_header("Content-Length", str(len(datos)))
        self.end_headers()
        self.wfile.write(datos)

    def do_POST(self):
        cuerpo = self.rfile.read(int(self.headers["Content-Length"])).decode()
        self.server.peticiones.append((self.path, cuerpo))
        self.server.gancho(self.path, cuerpo)
        estado = self.server.fallos.get(self.path) or self.server.estado(self.path, cuerpo)
        self.send_response(estado)
        datos = self.server.datos(self.path, cuerpo) if estado == 200 else b'{"error":"simulado"}'
        self.send_header("Content-Length", str(len(datos)))
        self.end_headers()
        self.wfile.write(datos)

    def log_message(self, *_):
        pass


class Puro(unittest.TestCase):
    def test_cuerpos(self):
        self.assertEqual(fp.SERVIDOR, ("127.0.0.1", 8765))
        self.assertEqual(fp.cuerpo_perfil(PERFIL),
                         "60 45 35 61 46 36 100 45 0 100 10 70 101 11 71 102 12 72 1")
        self.assertEqual(fp.cuerpo_camara(PERFIL), "1 25 120")
        self.assertEqual(fp.cuerpo_camara({}), "1 10 110")

    def test_perfil_invalido(self):
        for ruta, valor in ((("pid", 0, 0), 256), (("pid", 0, 0), 1.5), (("pid", 0, 0), None),
                            (("pid", 0, 0), True), (("rates", 1, 2), 100), (("pid",), []),
                            (("rates",), None)):
            p = copy.deepcopy(PERFIL)
            nodo = p
            for k in ruta[:-1]:
                nodo = nodo[k]
            nodo[ruta[-1]] = valor
            with self.subTest(ruta=ruta, valor=valor), self.assertRaises(fp.Fallo):
                fp.cuerpo_perfil(p)
        for camara in ({"tilt": 66}, {"fov": 64}, {"fov": float("nan")}, []):
            with self.subTest(camara=camara), self.assertRaises(fp.Fallo):
                fp.cuerpo_camara({"camera": camara})

    def test_eleccion_de_dispositivo(self):
        dos = {"devices": {QX7: MAPA, XBOX: MAPA}}
        self.assertEqual(fp.elegir_dispositivo(PERFIL)[0], QX7)
        self.assertEqual(fp.elegir_dispositivo(dos, XBOX)[0], XBOX)
        self.assertEqual(fp.elegir_dispositivo(dos, "taranis")[0], QX7)
        for perfil, pedido in ((dos, None), (dos, "vendor"), (dos, ""), (PERFIL, "otro"),
                               ({"devices": {}}, None), ({}, None)):
            with self.subTest(pedido=pedido), self.assertRaises(fp.Fallo):
                fp.elegir_dispositivo(perfil, pedido)

    def test_mapa_invalido(self):
        for cambio in ({"axis": 1}, {"axis": -1}, {"min": 1}, {"max": None}):
            mapa = copy.deepcopy(MAPA)
            mapa[0].update(cambio)
            with self.subTest(cambio=cambio), self.assertRaises(fp.Fallo):
                fp.elegir_dispositivo({"devices": {QX7: mapa}})

    def test_ejes_estandar_y_manuales(self):
        ejes = lambda m: [x["axis"] for x in m]
        xpad = [0, 1, 2, 3, 4, 5, 16, 17]
        self.assertEqual(ejes(fp.ajustar_ejes(MAPA, QX7, xpad)), [0, 1, 3, 2])
        self.assertEqual(ejes(fp.ajustar_ejes(MAPA, XBOX, xpad)), [0, 1, 4, 3])
        self.assertEqual(ejes(fp.ajustar_ejes(MAPA, XBOX, [], [5, 6, 7, 8])), [5, 6, 7, 8])
        with self.assertRaises(fp.Fallo):
            fp.ajustar_ejes(MAPA, XBOX, [0, 1, 2, 5])

    def test_reloj(self):
        ms = 1_000_000
        r = fp.Reloj(0)
        self.assertEqual(r.pasos(9 * ms), 0)
        self.assertEqual(r.proximo(), 10 * ms)
        self.assertEqual(r.pasos(12 * ms), 4)     # sobran 2 ms
        self.assertEqual(r.proximo(), 20 * ms)    # sin deriva
        self.assertEqual(r.pasos(45 * ms), 12)    # recupera ciclos perdidos
        self.assertEqual(r.pasos(5000 * ms), 40)  # límite de /step
        self.assertEqual(r.pasos(5010 * ms), 4)   # el atasco se descarta
        r = fp.Reloj(0)
        self.assertEqual(sum(r.pasos(t * 3_333_333) for t in range(1, 3001)), 3996)


class ConMando(unittest.TestCase):
    def setUp(self):
        fd, self.w = os.pipe()
        self.mando = fp.Mando(fd, "simulado")
        self.addCleanup(self.desconectar)

    def eje(self, numero, valor, tipo=fp.EJE):
        os.write(self.w, fp.EVENTO.pack(0, round(valor * 32767), tipo, numero))

    def desconectar(self):
        if self.w is not None:
            os.close(self.w)
            self.w = None

    def reposo(self, gas=-1):
        for n, v in enumerate((0, 0, gas, 0)):
            self.eje(n, v, fp.EJE | fp.INICIAL)


class Entrada(ConMando):
    def setUp(self):
        super().setUp()
        self.addCleanup(self.mando.cerrar)

    def test_canales(self):
        self.reposo()
        self.eje(0, .5)
        self.eje(1, 1)
        self.eje(2, 0)
        self.eje(3, -1)
        self.eje(0, 1, 0x01)  # botón: se ignora
        self.mando.leer()
        for a, b in zip(self.mando.canales(MAPA), (.5, -1, -1, .5)):
            self.assertAlmostEqual(a, b, places=4)

    def test_calibracion(self):
        mapa = copy.deepcopy(MAPA)
        mapa[0].update(min=-.5, max=.9)
        self.reposo()
        self.eje(0, .55)
        self.mando.leer()
        self.assertAlmostEqual(self.mando.canales(mapa)[0], .5, places=4)
        self.eje(0, 1)
        self.mando.leer()
        self.assertEqual(self.mando.canales(mapa)[0], 1)

    def test_perdida_y_eje_ausente(self):
        self.eje(0, 0)
        self.mando.leer()
        with self.assertRaises(fp.Fallo):
            self.mando.canales(MAPA)
        with mock.patch.object(fp.os, "read", side_effect=OSError(19, "ENODEV")):
            with self.assertRaisesRegex(fp.Fallo, "desconectada.*ENODEV"):
                self.mando.leer()
        self.desconectar()
        with self.assertRaisesRegex(fp.Fallo, "desconectada"):
            self.mando.leer()


class ConServidor(ConMando):
    def setUp(self):
        super().setUp()
        self.srv = Servidor()
        self.addCleanup(self.srv.server_close)
        self.addCleanup(self.srv.shutdown)
        f = tempfile.NamedTemporaryFile("w", suffix=".json")
        self.addCleanup(f.close)
        json.dump(PERFIL, f)
        f.flush()
        self.ruta = f.name

    def ejecutar(self, *extra):
        salida = io.StringIO()
        with contextlib.redirect_stderr(salida):
            codigo = fp.main(["--profile", self.ruta, *extra], abrir=lambda _: self.mando,
                             direccion=self.srv.server_address)
        return codigo, salida.getvalue()

    def al_paso(self, n, accion):
        def gancho(ruta, _):
            if ruta == "/step" and len(self.srv.de("/step")) == n:
                accion()
        self.srv.gancho = gancho


@RAPIDO
class Vuelo(ConServidor):
    def test_vuelo_completo_y_sigterm(self):
        self.reposo()
        tiempos = []

        def gancho(ruta, _):
            if ruta != "/step":
                return
            tiempos.append(time.monotonic())
            if len(tiempos) == 20:
                self.eje(2, 0)
            if len(tiempos) == 60:
                os.kill(os.getpid(), signal.SIGTERM)
        self.srv.gancho = gancho
        antes = signal.getsignal(signal.SIGTERM)
        codigo, salida = self.ejecutar()
        self.assertEqual(codigo, 0, salida)
        self.assertEqual(signal.getsignal(signal.SIGTERM), antes)
        self.assertEqual([r for r, _ in self.srv.peticiones[:3]], ["/profile", "/game", "/step"])
        self.assertEqual(len(self.srv.de("/profile")[0].split()), 19)
        self.assertEqual(self.srv.de("/game"), ["1 25 120", "0"])
        self.assertEqual(self.srv.peticiones[-1], ("/game", "0"))
        pasos = [[float(x) for x in c.split()] for c in self.srv.de("/step")]
        for p in pasos:
            self.assertEqual(len(p), 6)
            self.assertIn(p[0], range(4, 41, 4))
            self.assertTrue(all(-1 <= v <= 1 for v in p[1:4]) and 0 <= p[4] <= 1)
        self.assertEqual([p[5] for p in pasos], [1] + [0] * (len(pasos) - 1))
        self.assertEqual((pasos[0][4], pasos[-1][4]), (0, .5))
        # 400 pasos por segundo real, con margen de dos ciclos.
        real = (tiempos[-1] - tiempos[0]) * 400
        self.assertAlmostEqual(sum(p[0] for p in pasos[1:len(tiempos)]), real, delta=8)

    def test_gas_alto_no_contacta(self):
        self.reposo(gas=0)
        codigo, salida = self.ejecutar()
        self.assertEqual((codigo, self.srv.peticiones), (1, []))
        self.assertIn("Baja el gas", salida)

    def test_gas_sube_antes_del_primer_paso(self):
        self.reposo()
        self.srv.gancho = lambda ruta, c: self.eje(2, 1) if c.startswith("1 ") else None
        self.assertEqual(self.ejecutar()[0], 1)
        self.assertEqual(self.srv.de("/step"), [])
        self.assertEqual(self.srv.de("/game"), ["1 25 120", "0"])

    def test_perdida_en_vuelo(self):
        self.reposo()
        self.al_paso(5, self.desconectar)
        codigo, salida = self.ejecutar()
        self.assertEqual(codigo, 1)
        self.assertIn("desconectada", salida)
        self.assertEqual(len(self.srv.de("/step")), 5)
        self.assertEqual(self.srv.peticiones[-1], ("/game", "0"))

    def test_error_del_servidor(self):
        for ruta, juego in (("/step", ["1 25 120", "0"]), ("/profile", []),
                            ("/game", ["1 25 120", "0"])):
            with self.subTest(ruta=ruta):
                self.srv.peticiones.clear()
                self.srv.fallos = {ruta: 404}
                self.reposo()
                codigo, salida = self.ejecutar()
                self.assertEqual(codigo, 1)
                self.assertIn(f"rechazó {ruta} (404)", salida)
                self.assertEqual(self.srv.de("/game"), juego)
                fd, w = os.pipe()  # main cierra el mando
                self.desconectar()
                self.w, self.mando = w, fp.Mando(fd, "simulado")
        self.mando.cerrar()

    def test_servidor_que_no_responde(self):
        self.reposo()
        self.al_paso(3, lambda: time.sleep(.4))
        with mock.patch.object(fp, "ESPERA_HTTP", .15):
            codigo, salida = self.ejecutar()
        self.assertEqual(codigo, 1)
        self.assertIn("Sin respuesta", salida)
        self.assertEqual(len(self.srv.de("/step")), 3)
        self.assertEqual(self.srv.peticiones[-1], ("/game", "0"))


class Deadband(unittest.TestCase):
    def test_formula(self):
        m = {"axis": 0, "min": -1, "max": 1, "invert": False, "deadband": .2}
        # Mismos valores que daría Radio.normalize(x, -1, 0, 1, invert, .2).
        for x, y in ((0, 0), (.2, 0), (-.2, 0), (.6, .5), (-.6, -.5), (1, 1), (-1, -1), (1.5, 1)):
            for signo in (1, -1):
                with self.subTest(x=x, signo=signo):
                    self.assertAlmostEqual(
                        fp.normalizar(x, {**m, "invert": signo < 0}), signo * y)
        # Calibración asimétrica: centro .2, medio recorrido .7.
        m.update(min=-.5, max=.9)
        self.assertEqual(fp.normalizar(.3, m), 0)
        self.assertAlmostEqual(fp.normalizar(.2 + .7 * .6, m), .5)
        # Sin zona muerta no cambia nada.
        m.update(min=-1, max=1, deadband=0)
        self.assertEqual(fp.normalizar(.01, m), .01)

    def test_perfil(self):
        def mapa(**cambio):
            m = copy.deepcopy(MAPA)
            m[1].update(cambio)
            return fp.elegir_dispositivo({"devices": {QX7: m}})[1]
        self.assertEqual([m["deadband"] for m in mapa()], [0, 0, 0, 0])
        for v in (0, .05, .25):
            self.assertEqual([m["deadband"] for m in mapa(deadband=v)], [0, v, 0, 0])
        self.assertEqual(fp.ajustar_ejes(mapa(deadband=.1), QX7, [], [5, 6, 7, 8])[1]["deadband"],
                         .1)
        for v in (-.01, .26, 5, None, "0.1", True, float("nan")):
            with self.subTest(v=v), self.assertRaisesRegex(fp.Fallo, "deadband de pitch"):
                mapa(deadband=v)


class ConTerminal(ConServidor):
    """Mando y servidor simulados; la terminal es una pseudoterminal propia."""

    def setUp(self):
        super().setUp()
        self.pty, esclavo = os.openpty()
        self.addCleanup(os.close, self.pty)
        self.addCleanup(os.close, esclavo)
        self.terminal = fp.Terminal(esclavo)

    def ejecutar(self, *extra):
        salida = io.StringIO()
        with contextlib.redirect_stderr(salida):
            codigo = fp.main(["--profile", self.ruta, *extra], abrir=lambda _: self.mando,
                             direccion=self.srv.server_address, terminal=self.terminal)
        return codigo, salida.getvalue()

    def boton(self, valor, tipo=fp.BOTON, numero=4):
        os.write(self.w, fp.EVENTO.pack(0, valor, tipo, numero))

    def guion(self, acciones, fin=60):
        """Ejecuta cada acción al recibir ese número de /step y termina en `fin`."""
        acciones = {**acciones, fin: lambda: os.kill(os.getpid(), signal.SIGTERM)}

        def gancho(ruta, _):
            if ruta == "/step":
                acciones.get(len(self.srv.de("/step")), lambda: None)()
        self.srv.gancho = gancho


@RAPIDO
@mock.patch.object(fp, "PULSACION", .1)
class Reinicio(ConTerminal, Vuelo):
    def reinicios(self):
        """Posición (desde 1) de los /step con reset=1, comprobando que la sesión se mantiene."""
        self.assertEqual(len(self.srv.de("/profile")), 1)
        self.assertEqual(self.srv.de("/game"), ["1 25 120", "0"])
        self.assertEqual(self.srv.peticiones[-1], ("/game", "0"))
        pasos = [c.split() for c in self.srv.de("/step")]
        for p in pasos:
            if p[5] == "1":
                self.assertLessEqual(float(p[4]), fp.GAS_BAJO)
        return [i for i, p in enumerate(pasos, 1) if p[5] == "1"]

    def test_terminal_gas_bajo(self):
        self.reposo()
        self.guion({10: lambda: os.write(self.pty, b"r\n"),
                    20: lambda: os.write(self.pty, b"x\nrr\n\n"),
                    30: lambda: os.write(self.pty, b"R\n")})
        codigo, salida = self.ejecutar()
        self.assertEqual(codigo, 0, salida)
        self.assertEqual(self.reinicios(), [1, 11, 31])
        self.assertEqual(salida.count("Dron reiniciado."), 2)

    def test_terminal_gas_alto_se_descarta(self):
        self.reposo()
        self.guion({10: lambda: self.eje(2, 0),
                    20: lambda: os.write(self.pty, b"r\n"),
                    30: lambda: self.eje(2, -1),
                    40: lambda: os.write(self.pty, b"r\n")})
        codigo, salida = self.ejecutar()
        self.assertEqual(codigo, 0, salida)
        self.assertEqual(self.reinicios(), [1, 41])
        self.assertIn("Reinicio descartado: baja el gas (está al 50%)", salida)

    def test_boton_una_vez_por_pulsacion(self):
        self.reposo()
        self.guion({10: lambda: self.boton(1), 50: lambda: self.boton(0),
                    55: lambda: self.boton(1)}, fin=90)
        codigo, salida = self.ejecutar("--reset-button", "4")
        self.assertEqual(codigo, 0, salida)
        r = self.reinicios()
        self.assertEqual(len(r), 3, r)
        self.assertTrue(10 < r[1] <= 50 and 55 < r[2], r)

    def test_boton_gas_alto_se_descarta(self):
        self.reposo()
        self.guion({5: lambda: self.eje(2, 0), 10: lambda: self.boton(1),
                    40: lambda: self.eje(2, -1)}, fin=80)
        codigo, salida = self.ejecutar("--reset-button", "4")
        self.assertEqual(codigo, 0, salida)
        self.assertEqual(self.reinicios(), [1])  # sigue pulsado al bajar el gas
        self.assertEqual(salida.count("Reinicio descartado"), 1)

    def test_boton_que_no_reinicia(self):
        corta = {10: lambda: self.boton(1), 13: lambda: self.boton(0)}
        # Soltar y volver a pulsar entre dos lecturas no suma como una sola pulsación.
        cortada = {10: lambda: self.boton(1), 16: lambda: (self.boton(0), self.boton(1)),
                   22: lambda: self.boton(0)}
        larga = {10: lambda: self.boton(1)}
        otro = {10: lambda: self.boton(1, numero=5)}
        for nombre, acciones, extra in (
                ("corta", corta, ["--reset-button", "4"]),
                ("cortada", cortada, ["--reset-button", "4"]),
                ("otro botón", otro, ["--reset-button", "4"]),
                ("desactivado", larga, [])):
            with self.subTest(nombre):
                self.srv.peticiones.clear()
                self.reposo()
                self.guion(acciones, fin=40)
                codigo, salida = self.ejecutar(*extra)
                self.assertEqual(codigo, 0, salida)
                self.assertEqual(self.reinicios(), [1])
                fd, w = os.pipe()  # main cierra el mando
                self.desconectar()
                self.w, self.mando = w, fp.Mando(fd, "simulado")
        self.mando.cerrar()

    def test_lo_pulsado_antes_de_volar_no_cuenta(self):
        self.reposo()
        self.boton(1, fp.BOTON | fp.INICIAL)
        self.boton(1, numero=5)
        os.write(self.pty, b"r\n")
        self.guion({}, fin=40)
        codigo, salida = self.ejecutar("--reset-button", "5")
        self.assertEqual(codigo, 0, salida)
        self.assertEqual(self.reinicios(), [1])

    def test_perdida_del_mando_con_reinicio_pendiente(self):
        self.reposo()
        self.boton(0)

        def perder():
            os.write(self.pty, b"r\n")
            self.desconectar()
        self.guion({5: lambda: self.boton(1), 10: perder})
        codigo, salida = self.ejecutar("--reset-button", "4")
        self.assertEqual(codigo, 1)
        self.assertIn("desconectada", salida)
        self.assertEqual(self.reinicios(), [1])
        self.assertEqual(len(self.srv.de("/step")), 10)

    def test_boton_inexistente(self):
        self.reposo()
        self.mando.botones = 4
        codigo, salida = self.ejecutar("--reset-button", "4")
        self.assertEqual((codigo, self.srv.peticiones), (1, []))
        self.assertIn("no tiene el botón 4", salida)

    def test_opcion_invalida(self):
        for v in ("-1", "a", "256"):
            with self.subTest(v=v), self.assertRaises(SystemExit) as e:
                self.ejecutar("--reset-button=" + v)
            self.assertEqual(e.exception.code, 2)
        self.mando.cerrar()

    def test_deadband_en_step(self):
        perfil = copy.deepcopy(PERFIL)
        perfil["devices"][QX7][0]["deadband"] = .2
        with open(self.ruta, "w") as f:
            json.dump(perfil, f)
        self.reposo()
        self.eje(0, .1)
        self.guion({5: lambda: self.eje(0, .6)}, fin=10)
        self.assertEqual(self.ejecutar()[0], 0)
        roll = [float(c.split()[1]) for c in self.srv.de("/step")]
        self.assertEqual(roll[0], 0)
        self.assertAlmostEqual(roll[-1], .5, places=3)


RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class Modo2(ConMando):
    """El perfil real del GameSir, con la numeración de ejes verificada."""

    def setUp(self):
        super().setUp()
        self.addCleanup(self.mando.cerrar)
        leer = lambda n: fp.cargar_perfil(os.path.join(RAIZ, "profiles", n))
        self.perfil, self.lt = leer("GameSir-Mode2.json"), leer("GameSir-LT.json")
        ident, mapa = fp.elegir_dispositivo(self.perfil)
        self.mapa = fp.ajustar_ejes(mapa, ident, [0, 1, 2, 3, 4, 5, 16, 17])

    def rc(self, **ejes):
        for n in range(6):
            self.eje(n, ejes.get(f"e{n}", -1 if n in (2, 5) else 0))
        self.mando.leer()
        return self.mando.canales(self.mapa)

    def test_mismos_ajustes_que_lt(self):
        for clave in ("pid", "rates", "camera"):
            self.assertEqual(self.perfil[clave], self.lt[clave])
        self.assertEqual([m["axis"] for m in self.mapa], [3, 4, 0, 1])
        self.assertEqual([m["deadband"] for m in self.mapa], [0, 0, .06, 0])

    def test_palancas(self):
        # En Linux, arriba es negativo.
        self.assertEqual(self.rc(), [0, 0, 0, .5])
        self.assertEqual(self.rc(e1=1)[3], 0)
        self.assertEqual(self.rc(e1=-1)[3], 1)
        self.assertEqual(self.rc(e3=1), [1, 0, 0, .5])
        self.assertEqual(self.rc(e4=-1), [0, 1, 0, .5])
        self.assertEqual(self.rc(e0=1), [0, 0, 1, .5])
        self.assertEqual(self.rc(e0=.05)[2], 0)
        self.assertEqual(self.rc(e2=1, e5=1), [0, 0, 0, .5])  # gatillos


class Osd(unittest.TestCase):
    POS = [[10, 85], [10, 92], [90, 92], [90, 85], [90, 8]]

    def test_cuerpo(self):
        cuerpo = lambda **c: fp.cuerpo_osd({"camera": c})
        self.assertEqual(cuerpo(hud=True, cross=False, positions=self.POS),
                         "1 0 10 85 10 92 90 92 90 85 90 8")
        self.assertEqual(cuerpo(positions=self.POS)[:4], "1 1 ")
        self.assertIsNone(cuerpo(hud=True))
        self.assertIsNone(fp.cuerpo_osd({}))
        for c in ({"positions": None}, {"positions": self.POS[:4]}, {"positions": [[1]] * 5},
                  {"positions": [[2, 50]] * 5}, {"positions": [[50, 98]] * 5},
                  {"positions": [[50.5, 50]] * 5}, {"positions": self.POS, "hud": "no"}):
            with self.subTest(c=c), self.assertRaises(fp.Fallo):
                cuerpo(**c)

    def test_sim_hud_and_poll_reuse(self):
        sim = [1, 0, 1, 5, 3, 1, 2, 1, 1, 1, 1, 1, 0, 0]
        self.assertEqual(fp.cuerpo_osd({"camera": {"hud": True, "cross": False, "sim": sim}}),
                         "1 0 " + " ".join(map(str, sim)))
        self.assertEqual(fp.cuerpo_osd({"camera": {"sim": sim}})[:4], "1 1 ")
        for bad in (sim[:-1], [*sim, 0], [5, *sim[1:]], [*sim[:3], 7, *sim[4:]],
                    [*sim[:12], 1, 0], "nope"):
            with self.subTest(bad=bad), self.assertRaises(fp.Fallo):
                fp.cuerpo_osd({"camera": {"sim": bad}})
        r_fd, w_fd = os.pipe()
        try:
            m = fp.Mando(r_fd, "sim")
            first = m._poll
            m.leer()
            m.leer()
            self.assertIs(m._poll, first)
            m.cerrar()
        finally:
            os.close(w_fd)

    def test_bf_osd_json(self):
        elems = [[i % 30, i // 2, 7, 1] for i in range(32)]
        bf = {
            "format": 0, "profile": 1, "imperial": True, "font": 2,
            "postStats": True, "groundSpeed": False, "stickMode": 2,
            "warnCell": 350, "critCell": 330, "warnMah": 1100, "warnFly": 180,
            "craft": "FPVI TEST", "pilot": "PILOT", "elems": elems,
        }
        raw = fp.cuerpo_osd({"camera": {"hud": True, "cross": False, "bf": bf}})
        self.assertTrue(raw.startswith("{"))
        self.assertNotIn(" ", raw.replace("FPVI TEST", "FPVI_TEST"))
        parsed = json.loads(raw)
        self.assertEqual(parsed["bf"], 1)
        self.assertIs(parsed["hud"], True)
        self.assertIs(parsed["cross"], False)
        self.assertEqual(parsed["format"], 0)
        self.assertEqual(parsed["profile"], 1)
        self.assertIs(parsed["imperial"], True)
        self.assertEqual(parsed["craft"], "FPVI TEST")
        self.assertEqual(parsed["elems"], elems)
        for bad in (
            "nope",
            {"format": 3},
            {"stickMode": 5},
            {"imperial": 1},
            {"craft": "A" * 17},
            {"elems": elems[:31]},
            {"elems": [[0, 0, 0]] * 32},
        ):
            with self.subTest(bad=bad), self.assertRaises(fp.Fallo):
                fp.cuerpo_osd({"camera": {"bf": bad}})


@RAPIDO
@mock.patch.object(fp, "PULSACION", .3)
@mock.patch.object(fp, "PULSACION_ENDEREZAR", .1)
@mock.patch.object(fp, "GAS_MANTENIDO", .1)
class NuevasOpciones(ConTerminal):
    """--right-button, --wait-low, --gate-world y OSD. `reposo` y `eje(2, …)` mueven el gas."""

    ORDENES = ("--right-button", "9", "--reset-button", "10")

    def pasos(self):
        return [[float(x) for x in c.split()] for c in self.srv.de("/step")]

    def ordenes(self, valor):
        return [i for i, p in enumerate(self.pasos(), 1) if p[5] == valor]

    def volar(self, acciones, *extra, fin=60, codigo=0):
        self.guion(acciones, fin=fin)
        obtenido, salida = self.ejecutar(*extra)
        self.assertEqual(obtenido, codigo, salida)
        self.assertEqual(self.srv.de("/game")[-1:], ["0"])
        return salida

    def responder(self, **campos):
        self.srv.datos = lambda ruta, _: json.dumps(campos if ruta == "/step" else {}).encode()

    # --- Enderezar

    def test_enderezar_una_vez(self):
        for datos, texto in (({"righted": True}, "Dron enderezado."),
                             ({"righted": False}, "no ha enderezado"),
                             ({"righted": 1}, "no válida"), ({}, "no confirma")):
            with self.subTest(datos=datos):
                self.srv.peticiones.clear()
                self.responder(**datos)
                self.reposo()
                salida = self.volar({10: lambda: self.boton(1, numero=9)}, *self.ORDENES)
                self.assertEqual(len(self.ordenes(2)), 1)
                self.assertGreater(self.ordenes(2)[0], 10)
                self.assertEqual(self.ordenes(1), [1])
                self.assertEqual(salida.count(texto), 1)
                fd, w = os.pipe()  # main cierra el mando
                self.desconectar()
                self.w, self.mando = w, fp.Mando(fd, "simulado")
        self.mando.cerrar()

    def test_enderezar_rechazado_muestra_estado(self):
        self.responder(righted=False, quaternion=[math.cos(math.radians(25)), 0, 0,
                                                  math.sin(math.radians(25))],
                       velocity=[3, -0.5, 4], world=True, contacts=2)
        self.reposo()
        salida = self.volar({10: lambda: self.boton(1, numero=9)}, *self.ORDENES)
        self.assertEqual(salida.count("no ha enderezado el dron. Estado: inclinación 50°, velocidad "
                                      "5.02 m/s (vertical -0.50), mundo sí, contactos 2."), 1)
        self.assertEqual(len(self.ordenes(2)), 1)  # sin reintento
        self.assertEqual(self.srv.de("/status"), [])  # ni peticiones de más

    def test_diagnostico_enderezar_parcial(self):
        for datos, texto in (
                ({}, ""), ({"world": False}, "mundo no"),
                ({"quaternion": [0, 0, 0, 1]}, "inclinación 180°"),
                ({"quaternion": [1, 0, 0, 0], "contacts": 0}, "inclinación 0°, contactos 0"),
                ({"quaternion": [0, 0, 0, 0], "velocity": [1, None, 0], "world": 1,
                  "contacts": True}, ""),
                ({"quaternion": "1000", "velocity": [math.nan, 0, math.inf], "contacts": -1}, ""),
                ({"velocity": [10 ** 400, 0, 0]}, "")):
            with self.subTest(datos=str(datos)[:60]):
                self.assertEqual(fp.diagnostico_enderezar(datos), texto)

    def test_enderezar_gas_alto_se_descarta(self):
        self.reposo()
        salida = self.volar({5: lambda: self.eje(2, 0), 10: lambda: self.boton(1, numero=9),
                             40: lambda: self.eje(2, -1)}, *self.ORDENES, fin=80)
        self.assertEqual(self.ordenes(2), [])
        self.assertEqual(salida.count("Enderezar descartado: baja el gas (está al 50%)"), 1)

    def test_enderezar_pulsacion_corta(self):
        self.reposo()
        self.volar({10: lambda: self.boton(1, numero=9), 13: lambda: self.boton(0, numero=9)},
                   *self.ORDENES)
        self.assertEqual(self.ordenes(2), [])

    def test_enderezar_y_reiniciar_son_independientes(self):
        self.reposo()
        self.volar({10: lambda: (self.boton(1, numero=9), self.boton(1, numero=10))},
                   *self.ORDENES, fin=80)
        self.assertEqual(len(self.ordenes(2)), 1)
        self.assertEqual(len(self.ordenes(1)), 2)
        self.assertLess(self.ordenes(2)[0], self.ordenes(1)[1])

    def test_puente_que_no_sabe_enderezar(self):
        self.reposo()
        self.srv.estado = lambda ruta, c: 400 if ruta == "/step" and c.endswith(" 2") else 200
        salida = self.volar({10: lambda: self.boton(1, numero=9)}, *self.ORDENES)
        self.assertEqual(len(self.ordenes(2)), 1)
        self.assertGreater(len(self.pasos()), self.ordenes(2)[0])
        self.assertIn("No se ha podido enderezar", salida)

    def test_botones_no_validos(self):
        with self.assertRaises(SystemExit) as e:
            self.ejecutar("--right-button", "4", "--reset-button", "4")
        self.assertEqual(e.exception.code, 2)
        self.mando.botones = 9
        self.assertEqual(self.ejecutar("--right-button", "9")[0], 1)
        self.assertEqual(self.srv.peticiones, [])

    # --- --wait-low

    def temporizar(self, *acciones):
        for t, accion in acciones:
            h = threading.Timer(t, accion)
            h.start()
            self.addCleanup(h.join)

    def test_espera_gas_bajo(self):
        self.reposo(gas=0)  # stick centrado
        vistas = []
        self.temporizar((.15, lambda: self.eje(2, -1)), (.2, lambda: self.eje(2, 0)),
                        (.4, lambda: (vistas.append(len(self.srv.peticiones)),
                                      self.eje(2, -1))))
        inicio = time.monotonic()
        self.volar({}, "--wait-low", fin=10)
        self.assertEqual(vistas, [0])  # una bajada breve no basta
        self.assertGreater(time.monotonic() - inicio, .5)
        self.assertEqual(self.pasos()[0][4:], [0, 1])

    def test_espera_interrumpida(self):
        self.reposo(gas=0)
        self.temporizar((.3, lambda: os.kill(os.getpid(), signal.SIGTERM)))
        self.assertEqual(self.ejecutar("--wait-low")[0], 0)
        self.assertEqual(self.srv.peticiones, [])

    def test_espera_de_nuevo_si_sube_al_conectar(self):
        self.reposo()
        self.temporizar((.5, lambda: self.eje(2, -1)))
        self.guion({}, fin=10)
        seguir = self.srv.gancho

        def gancho(ruta, cuerpo):
            if cuerpo.startswith("1 25"):
                self.eje(2, 0)
            seguir(ruta, cuerpo)
        self.srv.gancho = gancho
        codigo, salida = self.ejecutar("--wait-low")
        self.assertEqual(codigo, 0, salida)
        self.assertEqual(self.pasos()[0][4:], [0, 1])

    # --- --gate-world

    def mundo(self, valor):
        self.responder(world=valor)

    def desarmado(self, pasos):
        self.assertTrue(pasos)
        for p in pasos:
            self.assertEqual(p[:5], [0] * 5)

    def test_puerta_centrado_nunca_arma(self):
        self.reposo(gas=0)
        self.eje(0, 1)
        self.mundo(False)
        self.volar({20: lambda: self.mundo(True)}, "--gate-world", "--wait-low")
        self.desarmado(self.pasos())
        self.assertEqual(self.ordenes(1), [1])

    def test_puerta_ciclo_completo(self):
        self.reposo(gas=0)  # la pose se publica sin haber bajado el gas
        self.mundo(False)
        salida = self.volar({
            10: lambda: self.eje(2, -1),    # bajo, pero aún sin entorno
            40: lambda: self.mundo(True),   # F7
            70: lambda: self.eje(2, 0),
            90: lambda: self.mundo(False),  # F7 otra vez, con gas al 50 %
            110: lambda: self.mundo(True),
            140: lambda: self.eje(2, -1)}, "--gate-world", fin=170)
        pasos = self.pasos()
        vuelo = [i for i, p in enumerate(pasos, 1) if p[0]]
        primera = [i for i in vuelo if i <= 90]
        segunda = [i for i in vuelo if i > 90]
        self.assertTrue(45 < primera[0] <= 70, vuelo)
        self.assertEqual(primera, list(range(primera[0], 91)))
        self.assertEqual(pasos[89][4], .5)
        self.assertTrue(145 < segunda[0] <= 170, vuelo)
        self.assertLessEqual(pasos[primera[0] - 1][4], fp.GAS_BAJO)
        self.assertLessEqual(pasos[segunda[0] - 1][4], fp.GAS_BAJO)
        self.desarmado(pasos[:primera[0] - 1] + pasos[90:segunda[0] - 1])
        self.assertLessEqual(max(p[0] for p in pasos), 40)
        self.assertEqual(self.ordenes(1), [1])
        self.assertEqual(salida.count("Armado."), 2)

    def test_puerta_exige_world_booleano(self):
        for datos in (b'{"ok":true}', b'{"world":1}', b'[]', b'no', b'{"world":"true"}'):
            with self.subTest(datos=datos):
                self.srv.peticiones.clear()
                self.srv.datos = lambda *_, d=datos: d
                self.reposo()
                salida = self.volar({}, "--gate-world", fin=25)
                self.desarmado(self.pasos())
                self.assertEqual(salida.count("no informa de «world»"), 1)
                fd, w = os.pipe()  # main cierra el mando
                self.desconectar()
                self.w, self.mando = w, fp.Mando(fd, "simulado")
        self.mando.cerrar()

    def test_puerta_botones_en_espera(self):
        self.reposo()
        self.mundo(False)
        salida = self.volar({5: lambda: (self.boton(1, numero=9), self.boton(1, numero=10))},
                            "--gate-world", *self.ORDENES)
        self.desarmado(self.pasos())
        self.assertEqual(self.ordenes(2), [])
        self.assertEqual(len(self.ordenes(1)), 2)  # reiniciar sí vale desarmado
        self.assertIn("Enderezar descartado: el dron está desarmado", salida)

    def test_puerta_sigue_armada_si_se_rechaza_enderezar(self):
        self.reposo()
        self.mundo(True)
        self.srv.estado = lambda ruta, c: 400 if ruta == "/step" and c.endswith(" 2") else 200
        self.volar({30: lambda: self.boton(1, numero=9)}, "--gate-world", *self.ORDENES)
        self.assertEqual(len(self.ordenes(2)), 1)
        self.assertTrue(all(p[0] for p in self.pasos()[self.ordenes(2)[0]:]))

    # --- Enlace perdido

    def enlace(self):
        """Puente simulado con estado: /game, tiempo y secuencia, como el real."""
        self.e = e = {"game": False, "world": False, "sequence": 0, "telemetry": {"time": 0}}

        def datos(ruta, cuerpo):
            if ruta == "/game":
                e["game"] = cuerpo != "0"
            elif ruta == "/step":
                e["sequence"] += e["game"]
                e["telemetry"]["time"] += int(cuerpo.split()[0]) * .0025
                return json.dumps({"world": e["world"] and e["game"]}).encode()
            return b'{"ok":true}'
        self.srv.datos, self.srv.consulta = datos, lambda ruta: e
        for nombre, valor in (("VIGILANCIA", .1), ("LIBRE", .3), ("RECONEXION", 1)):
            parche = mock.patch.object(fp, nombre, valor)
            parche.start()
            self.addCleanup(parche.stop)

    def rutas(self):
        return [r for r, _ in self.srv.peticiones]

    def test_recupera_juego_apagado_por_otro(self):
        self.reposo()
        self.enlace()
        self.e["world"] = True
        # Armado y volando; otro cliente envía /game 0.
        salida = self.volar({70: lambda: self.e.update(game=False)}, "--gate-world", fin=180)
        self.assertEqual(self.srv.de("/game"), ["1 25 120", "1 25 120", "0"])
        self.assertEqual(len(self.srv.de("/profile")), 2)
        self.assertEqual(salida.count("Otro cliente ha desactivado"), 1)
        self.assertEqual(salida.count("Enlace recuperado"), 1)
        self.assertEqual(salida.count("Armado."), 2)
        pasos, segundo = self.pasos(), self.ordenes(1)[1]
        self.assertTrue(any(p[0] for p in pasos[:70]))
        # Tras recuperar hay que volver a mantener el gas abajo: no sale volando solo.
        self.desarmado(pasos[71:segundo + 8])

    def test_no_consulta_en_vuelo(self):
        self.reposo()
        self.enlace()
        self.e["world"] = True
        self.volar({}, "--gate-world", fin=120)
        self.assertEqual(self.srv.consultas, 0)

    def test_no_compite_con_la_practica(self):
        self.reposo()
        self.enlace()
        practica = []

        def practicar():
            self.e["game"] = False

            def bucle():
                for _ in range(80):  # 0,8 s, mucho más que LIBRE
                    self.e["telemetry"]["time"] += .01
                    practica.append(len(self.srv.peticiones))
                    time.sleep(.01)
            threading.Thread(target=bucle, daemon=True).start()
        self.volar({20: practicar}, "--gate-world", fin=60)
        # Desde que se detecta (VIGILANCIA) hasta que acaba la práctica no se envía nada.
        self.assertEqual(len(practica), 80)
        self.assertEqual(practica[25], practica[-1])
        self.assertEqual(self.srv.de("/game"), ["1 25 120", "1 25 120", "0"])

    def test_parada_durante_la_practica(self):
        self.reposo()
        self.enlace()

        def apagar():
            self.e["game"] = False
            threading.Timer(.4, os.kill, (os.getpid(), signal.SIGTERM)).start()
        with mock.patch.object(fp, "LIBRE", 60):
            self.volar_sin_cierre({20: apagar})
        self.assertEqual(self.srv.de("/game"), ["1 25 120"])  # no toca lo que ya no es suyo

    def volar_sin_cierre(self, acciones):
        self.guion(acciones, fin=10 ** 6)
        codigo, salida = self.ejecutar("--gate-world")
        self.assertEqual(codigo, 0, salida)
        return salida

    def test_puente_reiniciado(self):
        self.reposo()
        self.enlace()

        def caer():
            self.srv.peticiones.append(("caida", ""))
            hasta = time.monotonic() + .4
            self.e.update(game=False, sequence=0)
            normal = self.srv.get_request

            def rechazar():
                conexion, origen = normal()
                if time.monotonic() < hasta:
                    conexion.close()
                    raise OSError("caído")
                return conexion, origen
            self.srv.get_request = rechazar
            raise ConnectionResetError  # corta la conexión en curso
        with mock.patch.object(self.srv, "handle_error", lambda *_: None):
            salida = self.volar({20: caer}, "--gate-world", fin=70)
        self.assertIn("Sin respuesta", salida)
        self.assertEqual(salida.count("Enlace recuperado"), 1)
        rutas = self.rutas()
        tras = rutas[rutas.index("caida") + 1:]
        self.assertEqual(tras[:3], ["/profile", "/game", "/step"])

    def test_puente_que_no_vuelve(self):
        self.reposo()
        self.enlace()
        self.guion({20: lambda: self.srv.server_close()}, fin=10 ** 6)

        def caer(ruta):
            raise ConnectionResetError
        self.srv.consulta = caer
        inicio = time.monotonic()
        with mock.patch.object(self.srv, "handle_error", lambda *_: None):
            codigo, salida = self.ejecutar("--gate-world")
        self.assertEqual(codigo, 1, salida)
        self.assertLess(time.monotonic() - inicio, 5)

    # --- Componentes y ajuste fino

    def test_craft_antes_de_game(self):
        with open(self.ruta, "w") as f:
            json.dump({**PERFIL, "tuned": True, "craft": {"massG": 280.5, "cells": 6}}, f)
        self.reposo()
        self.volar({}, fin=5)
        self.assertEqual(self.rutas()[:4], ["/craft", "/profile", "/game", "/step"])
        self.assertEqual(self.srv.de("/craft"), ["280.5 6 1300 2500 5.1 4.6 3"])
        self.assertEqual(self.srv.de("/profile")[0].split()[18:],
                         ["1", "25", "90", "25", "90", "20", "90"])

    def test_craft_no_valido(self):
        self.assertIsNone(fp.cuerpo_montaje({}))
        self.assertEqual(fp.cuerpo_montaje({"craft": {}}), "315 4 1300 2500 5.1 4.6 3")
        for emula, cola in ((True, " 1"), (False, ""), (1, ""), ("true", ""), (None, "")):
            self.assertEqual(fp.cuerpo_montaje({"craft": {"emulate": emula}}),
                             "315 4 1300 2500 5.1 4.6 3" + cola)
        for craft in (None, [], {"massG": 0}, {"cells": 4.5}, {"kv": "2500"}, {"blades": True},
                      {"pitchIn": math.nan}, {"massG": -1}):
            with self.subTest(craft=craft), self.assertRaises(fp.Fallo):
                fp.cuerpo_montaje({"craft": craft})
        self.assertEqual(len(fp.cuerpo_perfil({**PERFIL, "tuned": 1}).split()), 19)
        with self.assertRaises(fp.Fallo):
            fp.cuerpo_perfil({**PERFIL, "tuned": True, "pid": [[1, 2, 3]] * 3})

    def test_craft_con_ids(self):
        craft = {"massG": 22, "cells": 1, "capacityMah": 300, "kv": 19000, "diameterIn": 1.25,
                 "pitchIn": 1.5, "blades": 4, "modelId": 41, "emulate": True,
                 "parts": {"frame": 504, "battery": 110, "motor": 304}}
        self.assertEqual(fp.cuerpo_montaje({"craft": craft}),
                         "22 1 300 19000 1.25 1.5 4 1 41 110 0 304 0 504")
        self.assertEqual(fp.cuerpo_montaje({"craft": {"parts": {}}}),
                         "315 4 1300 2500 5.1 4.6 3 0 0 0 0 0 0 0")
        for mal in ({"parts": []}, {"modelId": "25"}, {"modelId": 1.5}, {"modelId": -1},
                    {"parts": {"esc": True}}, {"parts": {}, "cells": 4.5}, {"parts": {}, "kv": math.nan}):
            with self.subTest(mal=mal), self.assertRaises(fp.Fallo):
                fp.cuerpo_montaje({"craft": mal})
        with self.assertRaises(fp.Fallo):  # sin ids siguen los límites de siempre
            fp.cuerpo_montaje({"craft": {"kv": 41000}})

    # --- Modos de vuelo

    def modo(self, valor):
        with open(self.ruta, "w") as f:
            json.dump({**PERFIL, "flightMode": valor}, f)

    def test_modo_en_orden(self):
        self.modo(1)
        self.reposo()
        self.volar({}, fin=5)
        self.assertEqual(self.rutas()[:4], ["/profile", "/mode", "/game", "/step"])
        self.assertEqual(self.srv.de("/mode"), ["1"])

    def test_modo_rate_no_se_envia(self):
        self.modo(0)
        self.reposo()
        self.volar({}, fin=5)
        self.assertNotIn("/mode", self.rutas())
        self.assertEqual(fp.modo_vuelo({}), 0)

    def test_modo_no_valido(self):
        for valor in (4, -1, 1.5, "3", True, None):
            with self.subTest(valor=valor), self.assertRaises(fp.Fallo):
                fp.modo_vuelo({"flightMode": valor})

    def test_puente_sin_modos_no_vuela(self):
        self.modo(3)
        self.reposo(gas=0)
        self.srv.fallos["/mode"] = 404
        codigo, _ = self.ejecutar()
        self.assertEqual(codigo, 1)
        self.assertNotIn("/game", self.rutas())
        self.assertEqual(self.srv.de("/step"), [])

    def test_3d_arma_solo_centrado(self):
        self.modo(3)
        self.reposo(gas=-1)  # abajo es reversa a fondo, no reposo
        self.mundo(True)
        salida = self.volar({}, "--gate-world", fin=80)
        self.assertNotIn("Armado.", salida)
        self.assertEqual({c.rsplit(" ", 1)[0] for c in self.srv.de("/step")},
                         {"0 0.000000 0.000000 0.000000 0.500000"})

    def test_3d_ciclo_con_puerta(self):
        self.modo(3)
        self.reposo(gas=0)
        self.mundo(True)
        salida = self.volar({70: lambda: self.eje(2, -1), 90: lambda: self.mundo(False)},
                            "--gate-world", fin=120)
        self.assertEqual(salida.count("Armado."), 1)
        self.assertIn("gas centrado", salida)
        pasos = [c.split() for c in self.srv.de("/step")]
        self.assertEqual(pasos[0][0], "0")
        vuelo = [float(p[4]) for p in pasos if p[0] != "0"]
        self.assertAlmostEqual(vuelo[0], 0.5, places=2)
        self.assertEqual(min(vuelo), 0)  # la reversa llega al puente
        self.assertEqual(pasos[-1][:5], ["0", "0.000000", "0.000000", "0.000000", "0.500000"])

    def botones_3d(self, gas):
        self.modo(3)
        self.reposo(gas=0)
        return self.volar({10: lambda: self.eje(2, gas), 20: lambda: self.boton(1, numero=9),
                           50: lambda: self.boton(0, numero=9), 60: lambda: self.boton(1, numero=10)},
                          *self.ORDENES, fin=100)

    def test_3d_botones_con_gas_centrado(self):
        salida = self.botones_3d(0)
        self.assertEqual((len(self.ordenes(2)), len(self.ordenes(1))), (1, 2), salida)

    def test_3d_botones_con_gas_abajo_se_descartan(self):
        salida = self.botones_3d(-1)
        self.assertEqual((self.ordenes(2), self.ordenes(1)), ([], [1]), salida)
        self.assertEqual(salida.count("centra el gas"), 2, salida)

    def test_3d_sin_puerta_exige_centro(self):
        self.modo(3)
        self.reposo(gas=-1)
        codigo, salida = self.ejecutar()
        self.assertEqual((codigo, self.srv.peticiones), (1, []))
        self.assertIn("Centra el gas", salida)

    def test_un_solo_piloto(self):
        with tempfile.TemporaryDirectory() as d:
            ruta = os.path.join(d, "cerrojo")
            fd = fp.tomar_cerrojo(ruta)
            salida = io.StringIO()
            with contextlib.redirect_stderr(salida):
                codigo = fp.main(["--profile", self.ruta], abrir=lambda _: self.mando,
                                 direccion=self.srv.server_address, cerrojo=ruta)
            self.assertEqual((codigo, self.srv.peticiones), (1, []))
            self.assertIn("Ya hay otro piloto", salida.getvalue())
            os.close(fd)
            os.close(fp.tomar_cerrojo(ruta))

    # --- OSD

    def test_osd_al_inicio(self):
        cuerpo = "1 1 10 85 10 92 90 92 90 85 90 8"
        for posiciones, fallo, enviados in ((Osd.POS, None, [cuerpo]), (Osd.POS, 404, [cuerpo]),
                                            ([[0, 0]] * 5, None, [])):
            with self.subTest(posiciones=posiciones, fallo=fallo):
                self.srv.peticiones.clear()
                self.srv.fallos = {"/osd": fallo}
                perfil = copy.deepcopy(PERFIL)
                perfil["camera"]["positions"] = posiciones
                with open(self.ruta, "w") as f:
                    json.dump(perfil, f)
                self.reposo()
                salida = self.volar({}, fin=5)
                self.assertEqual(self.srv.de("/osd"), enviados)
                self.assertGreaterEqual(len(self.pasos()), 5)
                self.assertEqual("OSD sin configurar" in salida,
                                 bool(fallo) or not enviados)
                fd, w = os.pipe()  # main cierra el mando
                self.desconectar()
                self.w, self.mando = w, fp.Mando(fd, "simulado")
        self.mando.cerrar()

    def test_osd_que_no_responde(self):
        perfil = copy.deepcopy(PERFIL)
        perfil["camera"]["positions"] = Osd.POS
        with open(self.ruta, "w") as f:
            json.dump(perfil, f)
        self.reposo()
        self.guion({}, fin=5)
        seguir = self.srv.gancho
        self.srv.gancho = lambda r, c: time.sleep(.4) if r == "/osd" else seguir(r, c)
        with mock.patch.object(fp, "ESPERA_HTTP", .15):
            codigo, salida = self.ejecutar()
        self.assertEqual(codigo, 0, salida)
        self.assertGreaterEqual(len(self.pasos()), 5)


class ShmRcV3(ConServidor):
    """Zero-HTTP SHM v3 RC writer: exact byte layout and 0 /step calls during flight."""

    def test_shm_v3_zero_http_steps(self):
        import mmap, struct
        with tempfile.TemporaryDirectory() as tmp:
            shm_path = os.path.join(tmp, "fpvi.shm")
            with open(shm_path, "wb") as f:
                f.write(b"\x00" * fp.SHM_SIZE)
            seen = []

            started = threading.Event()

            def create_shm(ruta, _cuerpo):
                if ruta == "/game" and _cuerpo != "0":
                    with open(shm_path, "r+b") as sf:
                        mm = mmap.mmap(sf.fileno(), fp.SHM_SIZE)
                        struct.pack_into("<IIII", mm, 0, fp.SHM_MAGIC, fp.SHM_VERSION,
                                         fp.SHM_FLAG_BRIDGE_ACTIVE, os.getpid())
                        struct.pack_into("<Q", mm, fp.SHM_BRIDGE_HB_OFF, time.time_ns())
                        mm.close()
                    started.set()
            self.srv.gancho = create_shm

            def sample_shm():
                started.wait(2.0)
                deadline = time.monotonic() + 1.0
                while time.monotonic() < deadline:
                    with open(shm_path, "rb") as sf:
                        mm = mmap.mmap(sf.fileno(), fp.SHM_SIZE, access=mmap.ACCESS_READ)
                        try:
                            gen = struct.unpack_from("<Q", mm, fp.SHM_RC_GEN_OFF)[0]
                            if gen >= 2 and gen % 2 == 0:
                                rec = fp.SHM_RC_STRUCT.unpack_from(mm, fp.SHM_RC_INPUT_OFF)
                                flags = struct.unpack_from("<I", mm, fp.SHM_FLAGS_OFF)[0]
                                seen.append((flags, rec))
                                if len(seen) >= 3:
                                    break
                        finally:
                            mm.close()
                    time.sleep(0.01)
                os.kill(os.getpid(), signal.SIGTERM)

            self.reposo()
            self.eje(0, 0.5)
            t = threading.Thread(target=sample_shm, daemon=True)
            t.start()
            with mock.patch.dict(os.environ, {"XDG_RUNTIME_DIR": tmp}):
                codigo, salida = self.ejecutar()
            t.join(2)
            self.assertEqual(codigo, 0, salida)
            self.assertEqual(self.srv.de("/step"), [])
            self.assertEqual(self.srv.de("/game"), ["1 25 120", "0"])
            self.assertTrue(seen)
            flags0, rec0 = seen[-1]
            self.assertTrue(flags0 & fp.SHM_FLAG_SHM_RC_ACTIVE)
            seq, pub_ns, r, p, y, thr, armed, _cmd, wait, active, pad = rec0
            self.assertGreater(seq, 0)
            self.assertGreater(pub_ns, 0)
            self.assertAlmostEqual(r, 0.5, places=3)
            self.assertAlmostEqual(thr, 0.0, places=3)
            self.assertEqual((armed, wait, active, pad), (1, 0, 1, 0))
            with open(shm_path, "rb") as sf:
                mm = mmap.mmap(sf.fileno(), fp.SHM_SIZE, access=mmap.ACCESS_READ)
                try:
                    flags_end = struct.unpack_from("<I", mm, fp.SHM_FLAGS_OFF)[0]
                    rec_end = fp.SHM_RC_STRUCT.unpack_from(mm, fp.SHM_RC_INPUT_OFF)
                    self.assertFalse(flags_end & fp.SHM_FLAG_SHM_RC_ACTIVE)
                    self.assertEqual(rec_end[9], 0)  # active == 0 on exit
                finally:
                    mm.close()

    def test_v4_seqlock_retry_and_latch_armed(self):
        import mmap, struct
        self.assertEqual(fp.SHM_VERSION, 4)
        self.assertEqual(fp.SHM_CONTACT_MAX_LAG, 120)
        with tempfile.TemporaryDirectory() as tmp:
            shm_path = os.path.join(tmp, "fpvi.shm")
            with open(shm_path, "wb") as f:
                f.write(b"\x00" * fp.SHM_SIZE)
            with open(shm_path, "r+b") as sf:
                mm = mmap.mmap(sf.fileno(), fp.SHM_SIZE)
                struct.pack_into("<IIII", mm, 0, fp.SHM_MAGIC, fp.SHM_VERSION,
                                 fp.SHM_FLAG_BRIDGE_ACTIVE | fp.SHM_FLAG_CONSUMER_ATTACHED | fp.SHM_FLAG_CAMERA_FLYING,
                                 os.getpid())
                struct.pack_into("<Q", mm, fp.SHM_BRIDGE_HB_OFF, time.time_ns())
                struct.pack_into("<Q", mm, fp.SHM_CONSUMER_HB_OFF, time.time_ns())
                struct.pack_into("<Q", mm, fp.SHM_POSE_GEN_OFF, 2)
                struct.pack_into("<Q", mm, fp.SHM_POSE_CURR_SEQ_OFF, 150)
                struct.pack_into("<Q", mm, fp.SHM_CONTACT_GEN_OFF, 2)
                struct.pack_into("<Q", mm, fp.SHM_CONTACT_SEQ_OFF, 50)  # lag=100 <= 120
                mm.close()
            w = fp.ShmRcWriter(shm_path)
            try:
                self.assertIs(w.world_connected(), True)
                self.assertIs(w.camera_flying(), True)
                # Lag=121 returns False.
                struct.pack_into("<Q", w.mm, fp.SHM_CONTACT_SEQ_OFF, 29)
                self.assertIs(w.world_connected(), False)
                # Odd pose_gen retries and returns None instead of spuriously False.
                struct.pack_into("<Q", w.mm, fp.SHM_POSE_GEN_OFF, 3)
                self.assertIsNone(w.world_connected())
                # Clearing SHM_FLAG_CAMERA_FLYING reports camera_flying() False.
                flags = struct.unpack_from("<I", w.mm, fp.SHM_FLAGS_OFF)[0]
                struct.pack_into("<I", w.mm, fp.SHM_FLAGS_OFF, flags & ~fp.SHM_FLAG_CAMERA_FLYING)
                self.assertIs(w.camera_flying(), False)
            finally:
                w.close()

        # Puerta with latch_armed=True never disarms on contact lag, only on camera_flying False > 250 ms.
        with mock.patch.object(fp, "GAS_MANTENIDO", 0.02):
            p = fp.Puerta(fp.Reposo(fp.RATE), latch_armed=True)
            p.respuesta({"world": True, "camera_flying": True})
            self.assertFalse(p.pasa(0.0))
            time.sleep(0.03)
            self.assertTrue(p.pasa(0.0))
            # Contact lag (world=False, camera_flying=True) MUST stay armed!
            p.respuesta({"world": False, "camera_flying": True})
            self.assertTrue(p.pasa(0.5))
            # Seqlock contention (world=None) MUST stay armed!
            p.respuesta({"world": None, "camera_flying": True})
            self.assertTrue(p.pasa(0.5))
            # Transient camera_flying=False < 250 ms stays armed.
            p.respuesta({"world": True, "camera_flying": False})
            time.sleep(0.08)
            p.respuesta({"world": True, "camera_flying": False})
            self.assertTrue(p.pasa(0.5))
            # Sustained camera_flying=False > 250 ms disarms.
            time.sleep(0.22)
            p.respuesta({"world": True, "camera_flying": False})
            self.assertFalse(p.pasa(0.5))

            # Manual arm/disarm toggle.
            p.respuesta({"world": True, "camera_flying": True})
            self.assertFalse(p.pasa(0.0))
            time.sleep(0.03)
            self.assertTrue(p.pasa(0.0))
            self.assertFalse(p.toggle_manual_arm())
            self.assertFalse(p.pasa(0.0))
            self.assertTrue(p.toggle_manual_arm())
            self.assertTrue(p.pasa(0.0))

        # Round 21: Puerta(latch_armed=True) arms smoothly when camera_flying=True even if
        # world flickers False due to contact lag, and still auto-disarms after CAM_OFF_DISARM_S.
        with mock.patch.object(fp, "GAS_MANTENIDO", 0.02):
            p = fp.Puerta(fp.Reposo(fp.RATE), latch_armed=True)
            p.respuesta({"world": False, "camera_flying": True})
            self.assertFalse(p.pasa(0.0))
            time.sleep(0.015)
            p.respuesta({"world": False, "camera_flying": True})
            time.sleep(0.015)
            self.assertTrue(p.pasa(0.0))
            p.respuesta({"world": False, "camera_flying": False})
            time.sleep(fp.CAM_OFF_DISARM_S + 0.03)
            p.respuesta({"world": False, "camera_flying": False})
            self.assertFalse(p.pasa(0.0))

    def test_v4_arm_button_sends_arm(self):
        import mmap, struct
        with tempfile.TemporaryDirectory() as tmp:
            shm_path = os.path.join(tmp, "fpvi.shm")
            with open(shm_path, "wb") as f:
                f.write(b"\x00" * fp.SHM_SIZE)
            cmds = []
            started = threading.Event()

            def create_shm(ruta, cuerpo):
                if ruta == "/game" and cuerpo != "0":
                    with open(shm_path, "r+b") as sf:
                        mm = mmap.mmap(sf.fileno(), fp.SHM_SIZE)
                        struct.pack_into("<IIII", mm, 0, fp.SHM_MAGIC, fp.SHM_VERSION,
                                         fp.SHM_FLAG_BRIDGE_ACTIVE, os.getpid())
                        struct.pack_into("<Q", mm, fp.SHM_BRIDGE_HB_OFF, time.time_ns())
                        mm.close()
                    started.set()
            self.srv.gancho = create_shm

            def driver():
                started.wait(2.0)
                time.sleep(0.05)
                # Without the gate it flies from the start: the first press disarms and the second one arms.
                for down, hold in ((1, 0.12), (0, 0.05), (1, 0)):
                    os.write(self.w, fp.EVENTO.pack(0, down, fp.BOTON, 6))
                    time.sleep(hold)
                deadline = time.monotonic() + 1.0
                while time.monotonic() < deadline:
                    with open(shm_path, "rb") as sf:
                        mm = mmap.mmap(sf.fileno(), fp.SHM_SIZE, access=mmap.ACCESS_READ)
                        try:
                            gen = struct.unpack_from("<Q", mm, fp.SHM_RC_GEN_OFF)[0]
                            if gen >= 2 and gen % 2 == 0:
                                rec = fp.SHM_RC_STRUCT.unpack_from(mm, fp.SHM_RC_INPUT_OFF)
                                cmds.append(rec[7])
                                if fp.CMD_ARM in cmds:
                                    break
                        finally:
                            mm.close()
                    time.sleep(0.005)
                os.kill(os.getpid(), signal.SIGTERM)

            self.reposo()
            t = threading.Thread(target=driver, daemon=True)
            t.start()
            with mock.patch.dict(os.environ, {"XDG_RUNTIME_DIR": tmp}):
                codigo, salida = self.ejecutar("--arm-button", "6")
            t.join(2)
            self.assertEqual(codigo, 0, salida)
            self.assertIn(fp.CMD_ARM, cmds)


class SinTerminal(unittest.TestCase):
    def test_entrada_que_no_es_terminal(self):
        r, w = os.pipe()
        self.addCleanup(os.close, r)
        self.addCleanup(os.close, w)
        os.write(w, b"r\n")
        self.assertFalse(fp.Terminal(r).pedido())
        with mock.patch.object(fp.sys, "stdin", None):
            self.assertFalse(fp.Terminal().pedido())


class SubtrimAndAux(unittest.TestCase):
    def test_center_subtrim_validation_and_normalization(self):
        mapa = [
            {"axis": 0, "min": -0.9, "center": 0.1, "max": 0.9, "invert": False, "deadband": 0},
            {"axis": 1, "min": -1.0, "center": -0.2, "max": 1.0, "invert": True, "deadband": 0.1},
            {"axis": 3, "min": -1.0, "max": 1.0, "invert": False, "deadband": 0},
            {"axis": 2, "min": -1.0, "max": 1.0, "invert": False, "deadband": 0},
        ]
        _, limpio = fp.elegir_dispositivo({"devices": {QX7: mapa}})
        self.assertEqual(limpio[0]["center"], 0.1)
        self.assertEqual(limpio[1]["center"], -0.2)
        self.assertNotIn("center", limpio[2])  # omitted center stays omitted

        # Asymmetric center maps exact center->0, min->-1, max->+1
        self.assertAlmostEqual(fp.normalizar(0.1, limpio[0]), 0.0)
        self.assertAlmostEqual(fp.normalizar(-0.9, limpio[0]), -1.0)
        self.assertAlmostEqual(fp.normalizar(0.9, limpio[0]), 1.0)
        self.assertAlmostEqual(fp.normalizar(0.5, limpio[0]), 0.5)   # halfway from 0.1 to 0.9
        self.assertAlmostEqual(fp.normalizar(-0.4, limpio[0]), -0.5) # halfway from 0.1 to -0.9

        # Invalid center rejected
        for bad in (-0.9, 0.9, 1.5, -1.5, float("nan"), True, "0"):
            m_bad = copy.deepcopy(mapa)
            m_bad[0]["center"] = bad
            with self.subTest(bad=bad), self.assertRaises(fp.Fallo):
                fp.elegir_dispositivo({"devices": {QX7: m_bad}})

    def test_edgetx_profile_valid(self):
        path = os.path.join(os.path.dirname(os.path.dirname(__file__)), "profiles", "EdgeTX-Mode2.json")
        perfil = fp.cargar_perfil(path)
        self.assertEqual(perfil["stickMode"], 2)
        fp.cuerpo_perfil(perfil)
        fp.cuerpo_camara(perfil)
        ident, mapa = fp.elegir_dispositivo(perfil)
        self.assertEqual(ident, "EdgeTX Radio")
        self.assertEqual([m["axis"] for m in mapa], [0, 1, 3, 2])
        self.assertTrue(all(m["deadband"] == 0 for m in mapa))

    def test_parsear_aux_and_controller(self):
        perfil = {
            "aux": {
                QX7: {
                    "arm": {"kind": "axis", "axis": 4, "min": -1, "max": 1, "invert": False},
                    "flight_mode": {"kind": "axis", "axis": 5, "min": -1, "max": 1},
                    "turtle": {"kind": "button", "index": 1},
                    "respawn": {"kind": "button", "index": 2},
                    "set_spawn": {"kind": "axis", "axis": 6, "min": -1, "max": 1},
                    "cycle_pid": {"kind": "button", "index": 3},
                    "cycle_osd": {"kind": "button", "index": 4},
                    "bogus": {"kind": "button", "index": 1},
                }
            }
        }
        parsed = fp.parsear_aux(perfil, QX7)
        self.assertEqual(set(parsed.keys()), set(fp.AUX_SLOTS))

        # Invalid bindings ignored
        bad_parsed = fp.parsear_aux({"aux": {QX7: {
            "arm": {"kind": "button", "index": 999},
            "turtle": {"kind": "axis", "axis": 4, "min": 1, "max": -1},
            "respawn": {"kind": "unknown"},
        }}}, QX7)
        self.assertEqual(bad_parsed, {})

        class FakeMando:
            def __init__(self):
                self.ejes = {4: -1.0, 5: -1.0, 6: -1.0}
                self.pulsados = {}

        m = FakeMando()
        ctrl = fp.AuxController(parsed, initial_mode=0)
        ctrl.sync_initial(m)
        ev0 = ctrl.poll(m)
        self.assertFalse(ev0["arm_switch_state"])
        self.assertIsNone(ev0["arm_switch"])
        self.assertIsNone(ev0["flight_mode"])

        # Flip arm HIGH, flight_mode MID (Horizon=2), set_spawn HIGH, press turtle & cycle_pid
        m.ejes[4] = 1.0
        m.ejes[5] = 0.0
        m.ejes[6] = 1.0
        m.pulsados[1] = 1.0
        m.pulsados[3] = 1.0
        ev1 = ctrl.poll(m)
        self.assertIs(ev1["arm_switch"], True)
        self.assertTrue(ev1["arm_switch_state"])
        self.assertEqual(ev1["flight_mode"], 2)
        self.assertTrue(ev1["set_spawn"])
        self.assertTrue(ev1["turtle"])
        self.assertTrue(ev1["cycle_pid"])
        self.assertFalse(ev1["respawn"])
        self.assertFalse(ev1["cycle_osd"])

        # Next poll with same inputs emits no duplicate edges
        ev2 = ctrl.poll(m)
        self.assertIsNone(ev2["arm_switch"])
        self.assertIsNone(ev2["flight_mode"])
        self.assertFalse(ev2["set_spawn"])
        self.assertFalse(ev2["turtle"])
        self.assertFalse(ev2["cycle_pid"])

        # Flip flight_mode HIGH (Angle=1), arm LOW
        m.ejes[4] = -1.0
        m.ejes[5] = 1.0
        m.pulsados[4] = 2.0
        ev3 = ctrl.poll(m)
        self.assertIs(ev3["arm_switch"], False)
        self.assertEqual(ev3["flight_mode"], 1)
        self.assertTrue(ev3["cycle_osd"])

    def test_aux_flight_mode_button_cycle(self):
        class FakeMando:
            def __init__(self):
                self.ejes = {}
                self.pulsados = {}

        m = FakeMando()
        ctrl = fp.AuxController({"flight_mode": {"kind": "button", "index": 0}}, initial_mode=0)
        ctrl.sync_initial(m)
        seen = []
        for _ in range(3):
            m.pulsados[0] = 1.0
            seen.append(ctrl.poll(m)["flight_mode"])
            m.pulsados.clear()
            ctrl.poll(m)
        self.assertEqual(seen, [2, 1, 0])  # Acro -> Horizon -> Angle -> Acro

    def test_volar_shm_aux_commands(self):
        import struct

        class FakeShm:
            def __init__(self):
                self.writes = []
            def bridge_alive(self): return True
            def menu_open(self): return False
            def world_connected(self): return True
            def camera_flying(self): return True
            def pose_seq(self): return 1
            def write(self, rc, armed, command=0, waiting_for_gas=False, active=True):
                self.writes.append((list(rc), armed, command))
            def close(self): pass

        class StepMando:
            def __init__(self):
                self.fd = None
                self.step = 0
                self.ejes = {0: 0.0, 1: 0.0, 2: -1.0, 3: 0.0, 4: -1.0, 5: -1.0}
                self.pulsados = {}
            def leer(self):
                self.step += 1
                if self.step == 2:
                    self.ejes[4] = 1.0    # arm HIGH -> cmd 7
                    self.ejes[5] = 0.0    # flight mode MID -> Horizon (2)
                elif self.step == 3:
                    self.pulsados[2] = 1.0  # set_spawn -> cmd 5
                elif self.step == 4:
                    self.pulsados.clear()
                    self.pulsados[3] = 2.0  # cycle_pid -> cmd 4
                elif self.step == 5:
                    self.pulsados.clear()
                    self.pulsados[4] = 3.0  # cycle_osd -> cmd 3
            def canales(self, mapa):
                return [0.0, 0.0, 0.0, 0.0]
            def mantenido(self, boton, duracion=None):
                return False

        class NoTerm:
            fd = None
            def pedido(self): return False

        shm = FakeShm()
        mando = StepMando()
        fm_calls = []
        aux_ctrl = fp.AuxController({
            "arm": {"kind": "axis", "axis": 4, "min": -1, "max": 1},
            "flight_mode": {"kind": "axis", "axis": 5, "min": -1, "max": 1},
            "set_spawn": {"kind": "button", "index": 2},
            "cycle_pid": {"kind": "button", "index": 3},
            "cycle_osd": {"kind": "button", "index": 4},
        })
        stop_calls = {"n": 0}
        def parar():
            stop_calls["n"] += 1
            return stop_calls["n"] > 5

        with mock.patch.object(fp, "SHM_PERIODO_MS", 1):
            ok = fp._volar_shm(
                shm, mando, MAPA, fp.Reposo(0), parar, NoTerm(), None, None,
                False, None, aux_ctrl=aux_ctrl, on_flight_mode=fm_calls.append,
            )
        self.assertTrue(ok)
        cmds = [c for _, _, c in shm.writes]
        self.assertIn(fp.CMD_ARM, cmds)
        self.assertIn(fp.CMD_SET_SPAWN, cmds)
        self.assertIn(fp.CMD_CYCLE_PID, cmds)
        self.assertIn(fp.CMD_CYCLE_OSD, cmds)
        self.assertEqual(fm_calls, [2])


class BotonesDelMando(unittest.TestCase):
    """Arm, turtle and the rest from a gamepad, whose buttons spring back, and from a radio's switches."""

    STD = "GameSir T4 Kaleid (STANDARD GAMEPAD Vendor: 3537 Product: 100e)"
    XPAD = [0x130, 0x131, 0x133, 0x134, 0x136, 0x137, 0x13A, 0x13B, 0x13C, 0x13D, 0x13E]

    class Pad:
        fd, codigos = None, [0, 1, 2, 3, 4, 5, 0x10, 0x11]

        def __init__(self, guion=(), gas=0.0):
            self.codigos_boton = list(BotonesDelMando.XPAD)
            self.ejes = {i: -1.0 if i in (2, 5) else 0.0 for i in range(8)}
            self.pulsados, self.guion, self.paso, self.gas = {}, list(guion), -1, gas

        def leer(self):
            self.paso += 1
            if self.paso < len(self.guion):
                self.guion[self.paso](self)

        def canales(self, mapa):
            return [0.0, 0.0, 0.0, self.gas]

        def mantenido(self, boton, duracion=None):
            return self.pulsados.pop(boton, None) is not None if boton is not None else False

    class Shm:
        def __init__(self, camara=lambda n: True, menu=lambda n: False):
            self.escrito, self.camara, self.menu = [], camara, menu
        def bridge_alive(self): return True
        def menu_open(self): return self.menu(len(self.escrito))
        def world_connected(self): return self.camara(len(self.escrito))
        def camera_flying(self): return self.camara(len(self.escrito))
        def pose_seq(self): return len(self.escrito)
        def close(self): pass
        def write(self, rc, armed, command=0, waiting_for_gas=False, active=True):
            self.escrito.append((rc[3], armed, command, waiting_for_gas))

    def volar(self, pad, aux, camara=lambda n: True, vivo=None, **k):
        shm, n = self.Shm(camara, k.get("menu", lambda n: False)), iter(range(10 ** 6))
        ctrl = fp.AuxController(fp.traducir_aux(fp.parsear_aux({"aux": {self.STD: aux}}, self.STD), self.STD, pad))
        terminal = type("T", (), {"fd": None, "pedido": lambda s: False})()
        with mock.patch.object(fp, "SHM_PERIODO_MS", 0), mock.patch.object(fp, "aviso"), mock.patch.object(fp, "CAM_OFF_DISARM_S", 0), \
                mock.patch.object(fp, "ARM_TOGGLE_GRACE_S", 0):
            fp._volar_shm(shm, pad, MAPA, fp.Reposo(0), lambda: next(n) >= len(pad.guion), terminal, k.get("reset"), k.get("right"),
                          False, fp.Puerta(fp.Reposo(0)), aux_ctrl=ctrl if aux else None, view_button=k.get("view"), aux_vivo=vivo)
        return shm.escrito

    @staticmethod
    def nada(pad): pass

    @staticmethod
    def pulsa(i):
        return lambda pad: pad.pulsados.__setitem__(i, 1.0)

    @staticmethod
    def suelta(i):
        return lambda pad: pad.pulsados.pop(i, None)

    @staticmethod
    def gas(v):
        return lambda pad: setattr(pad, "gas", v)

    def test_numeros_del_navegador(self):
        pad = self.Pad()
        def uno(i, **k):
            return fp.traducir_aux({"arm": {"kind": "button", "index": i, **k}}, self.STD, pad).get("arm")
        self.assertEqual([uno(i)["index"] for i in (0, 3, 5, 8, 9, 10, 11, 16)], [0, 3, 5, 6, 7, 9, 10, 8])
        self.assertEqual([(uno(i)["axis"], uno(i)["invert"]) for i in (6, 7, 12, 13, 14, 15)],
                         [(2, False), (5, False), (7, True), (7, False), (6, True), (6, False)])
        # A radio keeps its own numbers.
        self.assertEqual(fp.traducir_aux({"arm": {"kind": "button", "index": 9}}, "FrSky Taranis", pad)["arm"]["index"], 9)
        self.assertEqual(fp.traducir_aux({"arm": {"kind": "button", "index": 9, "std": True}}, "045e-028e-Pad", pad)["arm"]["index"], 7)

    def test_boton_arma_y_desarma(self):
        for i, js in ((0, 0), (11, 10)):
            p, s = self.pulsa(js), self.suelta(js)
            out = self.volar(self.Pad([self.nada, self.nada, p, self.nada, s, self.nada, p, s]), {"arm": {"kind": "button", "index": i}})
            self.assertEqual([a for _, a, _, _ in out], [False, False, True, True, True, True, False, False])
            self.assertIn(fp.CMD_ARM, [c for _, _, c, _ in out])
            self.assertNotIn(fp.CMD_TOGGLE_ARM, [c for _, _, c, _ in out])

    def test_gatillo_como_boton(self):
        def eje(v): return lambda pad: pad.ejes.__setitem__(2, v)
        out = self.volar(self.Pad([self.nada, eje(1.0), eje(-1.0), self.nada, eje(1.0)]), {"arm": {"kind": "button", "index": 6}})
        self.assertEqual([a for _, a, _, _ in out], [False, True, True, True, False])

    def test_interruptor_sigue_su_posicion(self):
        p, s = self.pulsa(1), self.suelta(1)
        out = self.volar(self.Pad([self.nada, p, self.nada, s, self.nada, p]), {"arm": {"kind": "button", "index": 1, "hold": True}})
        self.assertEqual([a for _, a, _, _ in out], [False, True, True, False, False, True])

    def test_gas_cortado_hasta_bajarlo(self):
        """The throttle of a gamepad rests half way: arming, turtle and respawn work, and nothing jumps."""
        aux = {"arm": {"kind": "button", "index": 0}, "turtle": {"kind": "button", "index": 1}, "respawn": {"kind": "button", "index": 2}}
        out = self.volar(self.Pad([self.nada, self.pulsa(0), self.nada, self.gas(0.0), self.gas(0.5), self.pulsa(1), self.nada,
                                   self.gas(0.0), self.gas(0.6), self.pulsa(2), self.nada], gas=0.46), aux)
        self.assertEqual([g for g, *_ in out], [0, 0, 0, 0, 0.5, 0, 0, 0, 0.6, 0, 0])
        self.assertEqual([w for *_, w in out], [False, True, True, False, False, True, True, False, False, True, True])
        self.assertTrue(all(a for _, a, _, _ in out[1:]))
        self.assertEqual((out[5][2], out[9][2]), (fp.ENDEREZAR, fp.REINICIAR))

    def test_turtle_desarmado(self):
        out = self.volar(self.Pad([self.nada, self.pulsa(1)]), {"arm": {"kind": "button", "index": 0}, "turtle": {"kind": "button", "index": 1}})
        self.assertEqual(out[-1][1:3], (False, fp.ENDEREZAR))

    def test_fuera_de_la_camara(self):
        p, s = self.pulsa(0), self.suelta(0)
        guion = [self.nada, p, s, p, s] + [self.nada] * 5 + [p]
        out = self.volar(self.Pad(guion), {"arm": {"kind": "button", "index": 0}}, camara=lambda n: 2 < n < 6 or n > 8)
        armado = [a for _, a, _, _ in out]
        self.assertEqual(armado[:5], [False, False, False, True, True])  # the first press had no camera
        self.assertFalse(any(armado[7:10]))  # a new flight waits for the button again
        self.assertTrue(armado[10])

    def test_con_el_menu_abierto(self):
        """The shoulder buttons change its page: they must not arm. A switch still does what it says."""
        p, u = self.pulsa(4), self.suelta(4)
        guion = [self.nada, p, u, p, self.nada, u, p, self.nada]
        out = self.volar(self.Pad(guion), {"arm": {"kind": "button", "index": 4}}, menu=lambda n: n < 4)
        self.assertEqual([a for _, a, _, _ in out], [False] * 6 + [True, True])  # one held from the menu does not count
        out = self.volar(self.Pad([self.nada, self.pulsa(9), self.suelta(9), self.pulsa(9)]), {}, right=9, menu=lambda n: n < 3)
        self.assertEqual([c for _, _, c, _ in out].count(fp.ENDEREZAR), 1)
        out = self.volar(self.Pad([self.nada, p, self.nada, u]), {"arm": {"kind": "button", "index": 4, "hold": True}}, menu=lambda n: True)
        self.assertEqual([a for _, a, _, _ in out], [False, True, True, False])

    def test_los_botones_de_serie_ceden(self):
        out = self.volar(self.Pad([self.nada, self.pulsa(3), self.nada]), {"arm": {"kind": "button", "index": 3}}, view=3)
        self.assertNotIn(fp.CMD_VIEW, [c for _, _, c, _ in out])
        self.assertTrue(out[-1][1])

    def test_cambio_en_vuelo(self):
        with tempfile.TemporaryDirectory() as tmp:
            ruta = os.path.join(tmp, "launcher-aux.json")
            vivo = fp.AuxVivo(ruta)
            pad = self.Pad()
            self.assertIsNone(vivo.nuevo(self.STD, pad))
            def escribe(texto):
                with open(ruta, "w") as f: f.write(texto)
                vivo._cuando = 0
            escribe(json.dumps({self.STD: {"turtle": {"kind": "button", "index": 11}}}))
            self.assertEqual(vivo.nuevo("GameSir T4 Kaleid", pad), {"turtle": {"kind": "button", "index": 10}})
            vivo._cuando = 0
            self.assertIsNone(vivo.nuevo("GameSir T4 Kaleid", pad))  # only once
            escribe("{broken, and longer")
            self.assertIsNone(vivo.nuevo("GameSir T4 Kaleid", pad))

    def test_sin_botones_todo_como_antes(self):
        out = self.volar(self.Pad([self.nada, self.pulsa(9), self.nada]), {}, right=9)
        self.assertIn(fp.ENDEREZAR, [c for _, _, c, _ in out])


class XInputMappingTests(unittest.TestCase):
    """Verify Windows XInput axes and buttons match Linux joydev 1:1."""

    def _make_fake_dll(self, lx=0, ly=0, rx=0, ry=0, lt=0, rt=0, buttons=0):
        class FakeDll:
            def XInputGetState(self, idx, state_ptr):
                st = state_ptr._obj
                st.dwPacketNumber = 1
                st.Gamepad.wButtons = buttons
                st.Gamepad.bLeftTrigger = lt
                st.Gamepad.bRightTrigger = rt
                st.Gamepad.sThumbLX = lx
                st.Gamepad.sThumbLY = ly
                st.Gamepad.sThumbRX = rx
                st.Gamepad.sThumbRY = ry
                return 0
        return FakeDll()

    def test_gamesir_mode2_axes_and_triggers(self):
        perfil = fp.cargar_perfil(Path(__file__).resolve().parent.parent / "profiles/GameSir-Mode2.json")
        ident, mapa = fp.elegir_dispositivo(perfil)
        m = fp.XInputMando(0, self._make_fake_dll())
        self.assertEqual(m.codigos, [0, 1, 2, 3, 4, 5])
        adj = fp.ajustar_ejes(mapa, ident, m.codigos)

        # Stick down (sThumbLY = -32767) -> gas == 0.0, LT untouched -> ejes[2] == -1.0
        m._dll = self._make_fake_dll(lx=0, ly=-32767, rx=0, ry=0, lt=0, rt=0)
        m.leer()
        self.assertEqual(m.ejes[2], -1.0)
        self.assertEqual(m.ejes[5], -1.0)
        roll, pitch, yaw, gas = m.canales(adj)
        self.assertAlmostEqual(gas, 0.0, places=5)
        self.assertAlmostEqual(roll, 0.0, places=5)
        self.assertAlmostEqual(pitch, 0.0, places=5)
        self.assertAlmostEqual(yaw, 0.0, places=5)

        # Stick up (sThumbLY = +32767) -> gas == 1.0, right-stick-right -> roll == +1.0, right-stick-up -> pitch == +1.0
        m._dll = self._make_fake_dll(lx=32767, ly=32767, rx=32767, ry=32767, lt=0, rt=255)
        m.leer()
        roll, pitch, yaw, gas = m.canales(adj)
        self.assertAlmostEqual(gas, 1.0, places=5)
        self.assertAlmostEqual(roll, 1.0, places=5)
        self.assertAlmostEqual(pitch, 1.0, places=5)
        self.assertAlmostEqual(yaw, 1.0, places=5)
        self.assertEqual(m.ejes[2], -1.0)
        self.assertEqual(m.ejes[5], 1.0)

        # int16 min (-32768) clamps cleanly to +1.0 down -> gas == 0.0
        m._dll = self._make_fake_dll(lx=0, ly=-32768, rx=0, ry=-32768)
        m.leer()
        self.assertEqual(m.ejes[1], 1.0)
        self.assertEqual(m.ejes[4], 1.0)
        self.assertAlmostEqual(m.canales(adj)[3], 0.0, places=5)

    def test_xbox_standard_gamepad_browser_profile(self):
        ident = "Xbox 360 Controller (XInput STANDARD GAMEPAD)"
        mapa = [
            {"axis": 2, "min": -1, "max": 1, "invert": False},  # Roll -> RX (3)
            {"axis": 3, "min": -1, "max": 1, "invert": True},   # Pitch -> RY (4)
            {"axis": 0, "min": -1, "max": 1, "invert": False},  # Yaw -> LX (0)
            {"axis": 1, "min": -1, "max": 1, "invert": True},   # Thr -> LY (1)
        ]
        m = fp.XInputMando(0, self._make_fake_dll(lx=0, ly=-32767, rx=32767, ry=32767, lt=0))
        adj = fp.ajustar_ejes(mapa, ident, m.codigos)
        self.assertEqual([x["axis"] for x in adj], [3, 4, 0, 1])

        m.leer()
        roll, pitch, yaw, gas = m.canales(adj)
        self.assertAlmostEqual(gas, 0.0, places=5)
        self.assertAlmostEqual(roll, 1.0, places=5)
        self.assertAlmostEqual(pitch, 1.0, places=5)
        self.assertAlmostEqual(yaw, 0.0, places=5)
        self.assertEqual(m.ejes[2], -1.0)

        m._dll = self._make_fake_dll(lx=0, ly=32767, rx=32767, ry=32767, lt=0)
        m.leer()
        roll, pitch, yaw, gas = m.canales(adj)
        self.assertAlmostEqual(gas, 1.0, places=5)
        self.assertAlmostEqual(roll, 1.0, places=5)
        self.assertAlmostEqual(pitch, 1.0, places=5)

    def test_button_remapping_matches_joydev(self):
        # L3 (bit 6 -> btn 9), R3 (bit 7 -> btn 10), A (bit 12 -> btn 0), DUp (bit 0 -> btn 11)
        mask = (1 << 6) | (1 << 7) | (1 << 12) | (1 << 0)
        m = fp.XInputMando(0, self._make_fake_dll(buttons=mask))
        m.leer()
        self.assertEqual(set(m.pulsados.keys()), {0, 9, 10, 11})

        # All mapped buttons verify 1:1
        expected = {
            12: 0, 13: 1, 14: 2, 15: 3, 8: 4, 9: 5, 5: 6, 4: 7,
            10: 8, 6: 9, 7: 10, 0: 11, 1: 12, 2: 13, 3: 14,
        }
        for src_bit, dst_btn in expected.items():
            m2 = fp.XInputMando(0, self._make_fake_dll(buttons=1 << src_bit))
            m2.leer()
            self.assertEqual(list(m2.pulsados.keys()), [dst_btn])


class Desenchufar(unittest.TestCase):
    """--hot-plug: the controller goes and comes back, or another one takes its place."""

    class Pad:
        fd, codigos, codigos_boton, botones = None, [0, 1, 2, 3], [], 12

        def __init__(self, nombre, gas=0.0):
            self.nombre, self.gas = nombre, gas
            self.vivo, self.cerrado = True, False
            self.ejes, self.pulsados = {0: 0.0, 1: 0.0, 2: -1.0, 3: 0.0}, {}

        def leer(self):
            if not self.vivo:
                raise fp.MandoPerdido("fuera")

        def canales(self, mapa):
            return [0.1, 0.0, 0.0, self.gas]

        def mantenido(self, boton, duracion=None):
            return self.pulsados.pop(boton, None) is not None

        def cerrar(self):
            self.cerrado = True

    class Shm(BotonesDelMando.Shm):
        vivo = True

        def bridge_alive(self):
            return self.vivo

    def setUp(self):
        self.puestos = {}  # name: Pad, what is plugged in
        self.avisos = []
        for nombre, valor in (("SHM_PERIODO_MS", 1), ("BUSQUEDA", .01), ("ESPERA_MISMO", .3), ("GAS_MANTENIDO", .02),
                              ("aviso", self.avisos.append)):
            p = mock.patch.object(fp, nombre, valor)
            p.start()
            self.addCleanup(p.stop)

    def enchufar(self, nombre, gas=0.0):
        self.puestos[nombre] = self.Pad(nombre, gas)
        return self.puestos[nombre]

    def quitar(self, nombre):
        self.puestos.pop(nombre).vivo = False

    def montar(self, grupo):
        pad = self.puestos[grupo[0][1]]
        if pad.nombre == "raro":
            raise fp.Fallo("no sirve")
        aux = {"aux": {pad.nombre: self.aux}} if self.aux else {}
        return fp.Equipo(pad, MAPA, pad.nombre, aux, reinicio=5)

    def volar(self, *guion, aux=None, plazo=5):
        """guion: (condition over what has been written, action), one after the other."""
        self.aux = aux
        self.shm = shm = self.Shm()
        listar = lambda: [(f"/dev/input/js{n}", p, [0, 1, 2, 3]) for n, p in enumerate(self.puestos)]
        self.mando = mando = fp.MandoEnchufable(self.montar(listar()), listar, self.montar)
        pasos, fin = list(guion), time.monotonic() + plazo

        def parar():
            self.assertLess(time.monotonic(), fin, (shm.escrito[-1:], len(pasos), self.avisos))
            if pasos and shm.escrito and pasos[0][0](shm.escrito[-1]):
                pasos.pop(0)[1]()
            return not pasos
        terminal = type("T", (), {"fd": None, "pedido": lambda s: False})()
        ctrl = fp.AuxController(aux) if aux else None
        self.puerta = fp.Puerta(fp.Reposo(0))
        return fp._volar_shm(shm, mando, MAPA, fp.Reposo(0), parar, terminal, 5, None, False, self.puerta, aux_ctrl=ctrl)

    ARMADO = staticmethod(lambda e: e[1])
    SIN = staticmethod(lambda e: e[3] == fp.SIN_MANDO)
    ESPERA_GAS = staticmethod(lambda e: not e[1] and e[3] is True)
    nada = staticmethod(lambda: None)

    def test_vuelve_el_mismo(self):
        viejo = self.enchufar("radio")
        self.assertTrue(self.volar((self.ARMADO, lambda: self.quitar("radio")),
                                   (self.SIN, lambda: self.enchufar("radio", gas=.8)),
                                   (self.ESPERA_GAS, lambda: setattr(self.puestos["radio"], "gas", 0.0)),
                                   (self.ARMADO, self.nada)))
        self.assertTrue(viejo.cerrado)
        # While there is none: disarmed, throttle at rest. The drone is not put back at the start.
        for gas, armado, orden, espera in self.shm.escrito:
            if espera == fp.SIN_MANDO:
                self.assertEqual((gas, armado, orden), (0.0, False, fp.NADA))
        n = next(i for i, e in enumerate(self.shm.escrito) if e[3] == fp.SIN_MANDO)
        self.assertNotIn(fp.REINICIAR, [e[2] for e in self.shm.escrito[n:]])
        # With the throttle up nothing starts.
        self.assertFalse(any(e[1] and e[0] > 0 for e in self.shm.escrito[n:]))

    def test_otro_recien_enchufado_entra_sin_esperar(self):
        self.enchufar("Pro Controller")
        with mock.patch.object(fp, "ESPERA_MISMO", 60):
            self.volar((self.ARMADO, lambda: self.quitar("Pro Controller")),
                       (self.SIN, lambda: self.enchufar("GameSir")), (self.ARMADO, self.nada))
        self.assertEqual((self.mando.principal, self.mando.prestado), ("GameSir", False))

    def test_el_que_ya_estaba_espera_y_devuelve_el_sitio(self):
        self.enchufar("radio")
        self.enchufar("GameSir")
        t = {}
        self.volar((self.ARMADO, lambda: (self.quitar("radio"), t.update(a=time.monotonic()))),
                   (self.ESPERA_GAS, lambda: t.update(b=time.monotonic())),
                   (self.ARMADO, lambda: self.assertTrue(self.mando.prestado)),
                   # Back while the other flies: it goes on, until disarmed.
                   (self.ARMADO, lambda: self.enchufar("radio")),
                   (self.ARMADO, lambda: setattr(self.puerta, "manual_disarm", True)),
                   (self.SIN, self.nada),
                   (lambda e: e[3] != fp.SIN_MANDO, self.nada), plazo=8)
        self.assertGreater(t["b"] - t["a"], .29)
        self.assertEqual((self.mando.mando.nombre, self.mando.prestado), ("radio", False))

    def test_uno_que_no_sirve_no_estorba(self):
        self.enchufar("radio")
        self.volar((self.ARMADO, lambda: self.quitar("radio")),
                   (self.SIN, lambda: self.enchufar("raro")),
                   (self.SIN, lambda: self.enchufar("radio")), (self.ARMADO, self.nada))
        self.assertEqual(self.mando.mando.nombre, "radio")

    def test_vuelve_con_el_interruptor_de_armar_subido(self):
        aux = {"arm": {"kind": "axis", "axis": 2, "min": -1.0, "max": 1.0, "invert": False}}
        poner = lambda v: lambda: self.puestos["radio"].ejes.__setitem__(2, v)

        def subida():
            self.enchufar("radio").ejes[2] = 1.0
        self.enchufar("radio")
        self.volar((lambda e: True, poner(1.0)), (self.ARMADO, lambda: self.quitar("radio")), (self.SIN, subida),
                   (lambda e: e[3] is False, self.nada), aux=aux)
        n = len(self.shm.escrito) - 1
        while self.shm.escrito[n][3] != fp.SIN_MANDO:
            n -= 1
        self.assertFalse(any(e[1] for e in self.shm.escrito[n:]))
        # It arms once it has been down.
        self.enchufar("radio")
        self.volar((lambda e: True, poner(1.0)), (self.ARMADO, lambda: self.quitar("radio")), (self.SIN, subida),
                   (lambda e: e[3] is False, poner(-1.0)), (lambda e: True, poner(1.0)), (self.ARMADO, self.nada), aux=aux)

    def test_el_hilo_que_lo_abre_no_termina(self):
        """On Windows what it was reading would be cancelled, and the controller would stay mute."""
        hilos = []
        self.enchufar("radio")
        with mock.patch.object(self, "montar", side_effect=lambda g, m=self.montar: (hilos.append(threading.current_thread()), m(g))[1]):
            self.volar((self.ARMADO, lambda: self.quitar("radio")), (self.SIN, lambda: self.enchufar("radio")),
                       (self.ARMADO, lambda: self.quitar("radio")), (self.SIN, lambda: self.enchufar("radio")),
                       (self.ARMADO, self.nada))
        self.assertEqual(len(hilos), 3)  # the first is the start
        self.assertIs(hilos[1], hilos[2])
        self.assertTrue(hilos[1].is_alive())

    def test_puente_caido_o_parada_mientras_falta(self):
        self.enchufar("radio")
        self.assertFalse(self.volar((self.ARMADO, lambda: self.quitar("radio")),
                                    (self.SIN, lambda: setattr(self.shm, "vivo", False)), (lambda e: False, self.nada)))
        self.enchufar("radio")
        self.assertTrue(self.volar((self.ARMADO, lambda: self.quitar("radio")), (self.SIN, self.nada)))

    def test_solo_con_gate_world(self):
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            fp.main(["--profile", "x", "--hot-plug"])


if __name__ == "__main__":
    unittest.main()
