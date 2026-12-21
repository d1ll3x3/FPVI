#!/usr/bin/env python3
"""Isolated build-discovery tests with fake binaries inside a temp tree. Nothing is executed."""
import contextlib
import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import builds as b  # noqa: E402

ELF = b"\x7fELF\x02\x01" + bytes(12) + b"\x3e\x00"
CON_MODS = ELF + b"pengvin_mod_entry\0mod.toml title.mods"
PE = b"MZ" + bytes(58) + (64).to_bytes(4, "little") + b"PE\0\0\x64\x86"
GUI = "pengvin-home-test/data/PengVIn"


class Builds(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        base = Path(d.name).resolve()
        self.base = base
        self.perf, self.casa, self.juegos = base / "perf", base / "casa", base / "juegos"
        self.perf.mkdir()
        self.casa.mkdir()
        self.juegos.mkdir()
        (base / "fpvi/build").mkdir(parents=True)
        self.archivo(self.perf / "pengvin-play.sh",
                     b'bin=${PENGVIN_EXE:-$here/pengvin-test-target/release/pengvin}; x\n')
        limpio = {k: v for k, v in os.environ.items()
                  if k not in ("PENGVIN_EXE", "XDG_DATA_HOME", "FPVI_PENGVIN_PLAY",
                               "FPVI_LARP_PLAY", "FPVI_LARP_PERF", "FPVI_SEARCH_PATHS",
                               "PROTON_DIR", "FPVI_VODKA_LAUNCHER")}
        for p in (
            mock.patch.object(b, "PERF", self.perf),
            mock.patch.object(b, "SYSTEM_BINS", ()),
            mock.patch.object(b, "RAIZ", base / "fpvi"),
            mock.patch.object(b, "mount_search_roots", lambda: [self.juegos] if self.juegos.is_dir() else []),
            mock.patch.dict(os.environ, {
                **limpio,
                "HOME": str(self.casa),
                "FPVI_SEARCH_PATHS": str(self.juegos),
            }, clear=True),
        ):
            p.start()
            self.addCleanup(p.stop)

    def archivo(self, ruta, datos=CON_MODS, modo=0o755):
        ruta.parent.mkdir(parents=True, exist_ok=True)
        ruta.write_bytes(datos)
        ruta.chmod(modo)
        return ruta

    def gui(self, version="aaa"):
        exe = self.archivo(self.perf / GUI / "versions" / version / "pengvin")
        (exe.parent / "channel").write_text("unstable " + "3ede4a79" * 5 + "\n")
        actual = self.perf / GUI / "current"
        actual.unlink(missing_ok=True)
        actual.symlink_to(f"versions/{version}")
        return exe

    def test_sin_nada(self):
        self.assertEqual(b.listar(), [])

    def test_locales_y_gui(self):
        propia = self.archivo(self.perf / "pengvin-test-target/release/pengvin")
        exe = self.gui()
        self.archivo(self.perf / "pengvin-test-target/release/build/pengvin/x/out/pengvin")
        una, otra = b.listar()
        # Portable sibling home detection: both builds inside perf see pengvin-home-test.
        self.assertEqual((una["path"], una["default"], una["home"]),
                         (str(propia), True, self.perf / "pengvin-home-test"))
        self.assertEqual((otra["label"], otra["real"], otra["default"], otra["home"]),
                         ("PengVIn GUI · unstable 3ede4a79", exe, False, self.perf / "pengvin-home-test"))
        self.assertTrue(una["compatible"] and otra["compatible"])

    def test_system_pengvin_home_is_none(self):
        sys_bin = self.archivo(self.casa / ".local/bin/pengvin")
        entry = next(x for x in b.listar() if x["real"] == sys_bin)
        self.assertIsNone(entry["home"])
        self.assertTrue(entry["compatible"])

    def test_id_estable_al_actualizar(self):
        self.gui()
        antes = b.listar()[0]["id"]
        nueva = self.gui("bbb")
        self.assertEqual(b.elegir(antes)["real"], nueva)

    def test_home_y_accesos(self):
        self.archivo(self.casa / ".local/bin/pengvin")
        suelta = self.archivo(self.casa / "juegos/pengvin")
        for nombre, orden in (("a", f'"{suelta}" run'), ("b", "/bin/sh -c pengvin"), ("c", '"mal')):
            self.archivo(self.casa / f".local/share/applications/pengvin-{nombre}.desktop",
                         f"[Desktop Entry]\nExec={orden}\n".encode(), 0o644)
        self.assertEqual([x["real"] for x in b.listar()], [self.casa / ".local/bin/pengvin", suelta])

    def test_motivos_pengvin_gui_no_play_sh_required(self):
        ruta = self.perf / "pengvin-test-target/release/pengvin"
        for datos, modo, motivo in (
            (CON_MODS, 0o755, "ok"),
            (ELF + b"nada", 0o755, "no_mod_support"),
            (CON_MODS, 0o644, "not_executable"),
            (CON_MODS, 0o757, "unsafe_permissions"),
            (b"#!/bin/sh\n", 0o755, "not_a_binary"),
            (b"", 0o755, "not_a_binary"),
        ):
            with self.subTest(motivo=motivo):
                self.archivo(ruta, datos, modo)
                build, = b.listar()
                self.assertEqual((build["reason"], build["compatible"]), (motivo, motivo == "ok"))
                self.assertEqual(b.elegir(build["id"]) is not None, motivo == "ok")
        # pengvin gui is built-in: removing pengvin-play.sh still keeps the binary "ok".
        self.archivo(ruta)
        (self.perf / "pengvin-play.sh").unlink()
        self.assertEqual(b.listar()[0]["reason"], "ok")
        self.assertEqual(b.default_pengvin(), str(ruta))

    def test_enlace_a_otro_programa(self):
        ruta = self.casa / ".local/bin/pengvin"
        ruta.parent.mkdir(parents=True)
        ruta.symlink_to(self.archivo(self.casa / "otro"))
        self.assertEqual(b.listar()[0]["reason"], "not_a_binary")

    def test_cache_se_invalida(self):
        ruta = self.archivo(self.perf / "pengvin-test-target/release/pengvin")
        ident = b.listar()[0]["id"]
        self.assertTrue(b.ruta_cache().exists())
        self.archivo(ruta, ELF + b"x" * (len(CON_MODS) - len(ELF)))  # same size
        self.assertIsNone(b.elegir(ident))
        for texto in ("[]", "{", '{"a":1}'):
            b.ruta_cache().write_text(texto)
            self.assertEqual(b.listar()[0]["reason"], "no_mod_support")

    def motivos(self, familia):
        return {str(x["real"].relative_to(self.base)): x["reason"]
                for x in b.listar() if x["family"] == familia}

    def asi(self, packaged=False):
        if packaged:
            self.archivo(b.RAIZ / "plugins/vodka/fpvi_host.asi", PE)
            self.archivo(b.RAIZ / "plugins/vodka/fpvi_vodka.asi", PE)
        else:
            for a in b.ASI:
                self.archivo(b.RAIZ / a, PE)

    def test_vodka(self):
        exe = self.archivo(self.perf / "vodka/vodka.exe", PE)
        self.archivo(self.perf / "vodka/vodka-launcher.exe", PE)
        self.archivo(self.perf / "vodka/larp.exe", PE)
        self.archivo(self.perf / "vodka-src" / b.MSVC / "vodka.exe", b"MZ")
        self.assertEqual(self.motivos("Vodka"), {"perf/vodka/vodka.exe": "host_missing",
                                                 f"perf/vodka-src/{b.MSVC}/vodka.exe": "not_a_binary"})
        self.assertEqual(self.motivos("LARP"), {})
        # Packaged ASI also satisfies host check!
        self.asi(packaged=True)
        with mock.patch.object(b.shutil, "which", return_value=None), \
             mock.patch.object(b, "find_proton_dirs", return_value=[]):
            self.assertEqual(self.motivos("Vodka")["perf/vodka/vodka.exe"], "launcher_missing")
            self.archivo(self.perf / "play.sh", b"#!/bin/sh\n")
            vodka = next(x for x in b.listar() if x["real"] == exe)
            self.assertEqual((vodka["reason"], vodka["compatible"], vodka["default"]), ("ok", True, False))
            self.assertEqual(b.elegir(vodka["id"])["real"], exe)
            # Without play.sh, wine fallback in PATH is still "ok".
            (self.perf / "play.sh").unlink()
            self.assertEqual(self.motivos("Vodka")["perf/vodka/vodka.exe"], "launcher_missing")
        with mock.patch.object(b.shutil, "which", return_value="/usr/bin/wine"), \
             mock.patch.object(b, "find_proton_dirs", return_value=[]):
            self.assertEqual(self.motivos("Vodka")["perf/vodka/vodka.exe"], "ok")

    def test_larp_all_variants(self):
        lugares = [
            f"perf/src/{b.MSVC}/larp.exe",
            "perf/src/target/larp.exe.antes",
            "juegos/Larp-9.9-amd/bin/larp.exe",
            "casa/Descargas/LARP-nueva/larp.exe",
            "casa/.local/share/XSEmu/runners/larp/app/bin/larp.exe",
            f"casa/larp-test/src/{b.MSVC}/larp.exe",
            "juegos/custom-lmb-build/my_lmb.exe",
            "juegos/renamed-deriv/renamed_emu.exe",
        ]
        for lugar in lugares:
            self.archivo(self.base / lugar, PE, 0o644)
        # Runtime markers identify derivative builds alongside shader-replace/ or dstorage*.dll.
        (self.base / "juegos/custom-lmb-build/shader-replace").mkdir(parents=True)
        self.archivo(self.base / "juegos/renamed-deriv/dstorage.dll", PE, 0o644)
        self.archivo(self.casa / "Descargas/LARP-mod/mods/larp_coop.dll", PE)
        self.archivo(self.base / "juegos/renamed-deriv/game_scarlett_master.exe", PE, 0o644)
        self.archivo(self.base / "juegos/renamed-deriv/crashpad_handler.exe", PE, 0o644)
        self.assertEqual(self.motivos("LARP"), dict.fromkeys(lugares, "host_missing"))
        self.assertFalse(any(x["compatible"] or x["default"] for x in b.listar()))
        self.asi()
        self.archivo(self.perf / "play.sh", b"#!/bin/sh\n")
        self.assertEqual(self.motivos("LARP"), dict.fromkeys(lugares, "ok"))
        self.assertFalse(any(x["default"] for x in b.listar()))

    def test_json_and_cli_default(self):
        ruta = self.archivo(self.perf / "pengvin-test-target/release/pengvin")
        salida = io.StringIO()
        with contextlib.redirect_stdout(salida):
            self.assertEqual(b.main([]), 0)
        datos = json.loads(salida.getvalue())
        self.assertEqual(set(datos["builds"][0]), {"id", "family", "label", "path", "compatible", "reason", "default"})
        salida2 = io.StringIO()
        with contextlib.redirect_stdout(salida2):
            self.assertEqual(b.main(["--default-pengvin"]), 0)
        self.assertEqual(salida2.getvalue().strip(), str(ruta))


if __name__ == "__main__":
    unittest.main()
