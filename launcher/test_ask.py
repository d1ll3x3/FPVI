#!/usr/bin/env python3
"""control.py ask: folders, folder window and craft views, all inside a temp tree. Opens no window."""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import builds as b  # noqa: E402
import control as c  # noqa: E402
import folders as f  # noqa: E402
import views as v  # noqa: E402

TOML = ("# mine\naspect = 1.7777777777777777\ncraft_in_view = true  # keep\nother = \"craft_in_view = true\"\n"
        "\n[extra]\noutside_view = 3\n")


class Base(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.base = Path(d.name).resolve()
        self.home, self.root = self.base / "home", self.base / "fpvi"
        for p in (self.home, self.root / "build", self.root / "launcher", self.root / "integrations/vodka"):
            p.mkdir(parents=True)
        (self.root / "integrations/vodka/fpvi_vodka.ini").write_text(
            "; note\n[fpvi]\nkey=F4\noutside_view=1\n; about\ncraft_in_view=1\nview_key=F3\n")
        self.open = False
        clean = {k: x for k, x in os.environ.items()
                 if k not in ("PENGVIN_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "DISPLAY", "WAYLAND_DISPLAY")}
        for p in (mock.patch.object(b, "RAIZ", self.root), mock.patch.object(c, "RAIZ", self.root),
                  mock.patch.object(c, "juego_abierto", lambda: self.open),
                  mock.patch.object(b, "listar", lambda: self.builds),
                  mock.patch.dict(os.environ, {**clean, "HOME": str(self.home), "USER": "nobody-here"}, clear=True)):
            p.start()
            self.addCleanup(p.stop)
        self.builds = [
            self.build("p", "PengVIn", self.base / "games/pengvin", default=True, home=self.base / "games/pengvin-home"),
            self.build("w", "Vodka", self.base / "games/vodka/vodka.exe"),
            self.build("x", "LARP", self.base / "games/larp/larp.exe", compatible=False),
        ]

    @staticmethod
    def build(ident, family, real, default=False, home=None, compatible=True):
        return {"id": ident, "family": family, "real": real, "path": str(real), "home": home,
                "compatible": compatible, "default": default}

    def ask(self, **question):
        return json.loads(json.dumps(c.ask(json.dumps(question).encode())))


class Questions(Base):
    def test_only_known_ones(self):
        for raw in (b"", b"[]", b"{", b'{"ask":"stop"}', b'{"ask":"folders","path":3}', b"[" * 9000):
            with self.subTest(raw=raw[:20]):
                self.assertEqual(c.ask(raw), {"error": "bad_request"})


class Folders(Base):
    def test_names_only_and_marks(self):
        for name in ("beta", "Alpha", ".hidden", "Vodka 1", "deep/bin", "peng"):
            (self.home / name).mkdir(parents=True)
        (self.home / "a file").write_text("x")
        (self.home / "Vodka 1/vodka.exe").write_text("")
        (self.home / "Vodka 1/larp.exe").write_text("")
        (self.home / "deep/bin/larp.exe").write_text("")
        (self.home / "peng/pengvin").write_text("")
        a = self.ask(ask="folders")
        self.assertEqual([x["name"] for x in a["folders"]], ["Alpha", "beta", "deep", "peng", "Vodka 1"])
        self.assertEqual({x["name"]: x["builds"] for x in a["folders"] if x["builds"]},
                         {"deep": ["LARP"], "peng": ["PengVIn"], "Vodka 1": ["Vodka"]})
        self.assertEqual((a["path"], a["parent"], a["here"], a["more"]), (str(self.home), str(self.base), [], False))
        self.assertEqual(self.ask(ask="folders", path=str(self.home / "peng"))["here"], ["PengVIn"])
        self.assertEqual(a["places"][0], {"kind": "home", "name": "home", "path": str(self.home)})

    def test_bad_paths(self):
        (self.home / "file").write_text("x")
        for path in ("relative", "../..", str(self.home / "none"), str(self.home / "file"), "/a\0b", "/" + "x" * 2000):
            with self.subTest(path=path[:20]):
                self.assertEqual(self.ask(ask="folders", path=path)["error"], "not_found")

    def test_links_are_shown_as_what_they_are(self):
        (self.base / "real/in").mkdir(parents=True)
        (self.home / "link").symlink_to(self.base / "real")
        (self.home / "loop").symlink_to(self.home / "loop")
        (self.home / "gone").symlink_to(self.base / "nothing")
        self.assertEqual([x["name"] for x in self.ask(ask="folders")["folders"]], ["link"])
        self.assertEqual(self.ask(ask="folders", path=str(self.home / "link"))["path"], str(self.base / "real"))

    @unittest.skipIf(os.geteuid() == 0, "root reads everything")
    def test_no_permission(self):
        shut = self.home / "shut"
        shut.mkdir(mode=0)
        self.addCleanup(shut.chmod, 0o700)
        a = self.ask(ask="folders", path=str(shut))
        self.assertEqual((a["error"], a["parent"]), ("denied", str(self.home)))
        self.assertEqual([x["name"] for x in self.ask(ask="folders")["folders"]], ["shut"])

    def test_huge_folder_keeps_the_program(self):
        for i in range(f.MAX_SHOWN + 50):
            (self.home / f"d{i:04}").mkdir()
        (self.home / "zz").mkdir()
        (self.home / "zz/vodka.exe").write_text("")
        a = self.ask(ask="folders")
        self.assertTrue(a["more"])
        self.assertEqual(len(a["folders"]), f.MAX_SHOWN)
        self.assertEqual(a["folders"][-1]["builds"], ["Vodka"])
        with mock.patch.object(f, "MAX_READ", 10):
            self.assertLessEqual(len(self.ask(ask="folders")["folders"]), 10)


class Window(Base):
    def program(self, name, body):
        d = self.base / "bin"
        d.mkdir(exist_ok=True)
        (d / name).write_text("#!/bin/sh\n" + body)
        (d / name).chmod(0o755)
        os.environ.update(PATH=f"{d}:/usr/bin:/bin", DISPLAY=":fake")
        return d

    def test_without_a_desktop(self):
        self.assertEqual(self.ask(ask="choose"), {"error": "no_dialog"})

    def test_answers(self):
        picked = self.home / "with space\nand line"
        picked.mkdir()
        self.program("zenity", f'printf "%s\\n" "$@" >{self.base}/args; cat {self.base}/say; exit $(cat {self.base}/code)')
        for say, code, answer in ((f"{picked}\n", 0, {"path": str(picked)}), ("", 1, {"cancelled": True}),
                                  ("/nowhere-at-all\n", 0, {"error": "not_found"}), ("", 255, {"error": "no_dialog"})):
            (self.base / "say").write_text(say)
            (self.base / "code").write_text(str(code))
            with self.subTest(code=code, say=say), mock.patch.object(f.shutil, "which",
                    lambda n: str(self.base / "bin/zenity") if n == "zenity" else None):
                self.assertEqual(self.ask(ask="choose", path="--help", lang="es"), answer)
        # A path that is not a folder never reaches the program.
        args = (self.base / "args").read_text()
        self.assertIn(f"--filename={self.home}/\n", args)
        self.assertNotIn("--help", args)

    def test_command_for_each_desktop(self):
        def command(found, desktop):
            os.environ.update(DISPLAY=":fake", XDG_CURRENT_DESKTOP=desktop)
            with mock.patch.object(f.shutil, "which", lambda n: n if n in found else None):
                got = f.dialog_command("/x", "t")
            return got and got[0]
        self.assertEqual(command({"zenity", "kdialog"}, "KDE"), "kdialog")
        self.assertEqual(command({"zenity", "kdialog"}, "Hyprland"), "zenity")
        self.assertEqual(command({"kdialog"}, "GNOME"), "kdialog")
        self.assertIsNone(command(set(), "GNOME"))


class Views(Base):
    def setUp(self):
        super().setUp()
        self.mods = self.base / "mods here"
        self.file = self.mods / ".pengvin/config/fpvi-camera.toml"
        self.file.parent.mkdir(parents=True)
        self.file.write_text(TOML)
        self.file.chmod(0o640)
        config = self.base / "games/pengvin-home/config/PengVIn/config.toml"
        config.parent.mkdir(parents=True)
        config.write_text(f'[title]\nmods = "{self.mods}"\n')

    def test_read(self):
        a = self.ask(ask="views", build="auto")
        self.assertEqual(a, {"family": "PengVIn", "running": False, "keys": {"craft_in_view": "F5", "outside_view": "F6"},
                             "values": {"craft_in_view": True, "outside_view": False}})
        self.assertEqual(self.file.read_text(), TOML)
        for ident in ("none", "x", 3, ["p"]):
            self.assertEqual(self.ask(ask="views", build=ident), {"error": "no_build"})

    def test_write_keeps_the_rest(self):
        a = self.ask(ask="views", build="p", set={"craft_in_view": False, "outside_view": True})
        self.assertEqual(a["values"], {"craft_in_view": False, "outside_view": True})
        self.assertEqual(self.file.read_text(), TOML.replace("craft_in_view = true  #", "craft_in_view = false  #")
                         .replace("[extra]", "outside_view = true\n[extra]"))
        self.assertEqual(self.file.stat().st_mode & 0o777, 0o640)
        self.assertEqual([p.name for p in self.file.parent.iterdir()], [self.file.name])

    def test_new_file_and_line_ends(self):
        self.file.unlink()
        self.ask(ask="views", build="p", set={"outside_view": True})
        self.assertEqual(self.file.read_text(), "outside_view = true\n")
        self.file.write_bytes(b"aspect = 1.5\r\ncraft_in_view = true")
        self.ask(ask="views", build="p", set={"craft_in_view": False, "outside_view": True})
        self.assertEqual(self.file.read_bytes(), b"aspect = 1.5\r\ncraft_in_view = false\r\noutside_view = true\r\n")

    def test_never_while_a_game_is_open(self):
        self.open = True
        a = self.ask(ask="views", build="p", set={"craft_in_view": False})
        self.assertEqual((a["error"], a["running"], a["values"]["craft_in_view"]), ("running", True, True))
        self.assertEqual(self.file.read_text(), TOML)
        self.ask(ask="views", build="w", set={"craft_in_view": False})
        self.assertFalse((self.root / "build/launcher-views.json").exists())

    def test_refused(self):
        for change in ({}, [], {"aspect": True}, {"craft_in_view": 1}, {"craft_in_view": "false"}, {"direct_camera": True}):
            with self.subTest(change=change):
                self.assertEqual(self.ask(ask="views", build="p", set=change)["error"], "bad_request")
        for text in ("craft_in_view = ", "\xff", "a" * 70000):
            self.file.write_bytes(text.encode("latin-1"))
            with self.subTest(text=text[:20]):
                self.assertEqual(self.ask(ask="views", build="p", set={"craft_in_view": False})["error"], "bad_file")
                self.assertEqual(self.file.read_bytes(), text.encode("latin-1"))
        self.file.write_text(TOML)
        lock = c._acquire_lock()
        try:
            self.assertEqual(self.ask(ask="views", build="p", set={"craft_in_view": False}), {"error": "busy"})
        finally:
            c._release_lock(lock)

    def test_vodka_waits_for_the_launch(self):
        self.assertEqual(self.ask(ask="views", build="w")["values"], {"craft_in_view": True, "outside_view": True})
        staged = self.base / "games/vodka/mods/fpvi_vodka.ini"
        staged.parent.mkdir(parents=True)
        staged.write_text("[fpvi]\r\nkey=F2\r\ncraft_in_view=1\r\n", newline="")
        self.ask(ask="views", build="w", set={"craft_in_view": False})
        self.assertEqual(staged.read_bytes(), b"[fpvi]\r\noutside_view=1\r\nkey=F2\r\ncraft_in_view=0\r\n")
        self.assertEqual(self.ask(ask="views", build="w")["values"], {"craft_in_view": False, "outside_view": True})

    def test_launch_script_copy_is_completed(self):
        self.ask(ask="views", build="w", set={"craft_in_view": False})
        script = self.root / "open-windows.sh"
        # As the real one: copies the shipped file with another key, then runs the game.
        script.write_text('#!/bin/bash\nmkdir -p "$(dirname "$FPVI_EXE")/mods"\nsleep .2\n'
                          'sed "s/^key=.*/key=$FPVI_TECLA/" integrations/vodka/fpvi_vodka.ini '
                          '>"$(dirname "$FPVI_EXE")/mods/fpvi_vodka.ini"\nexec sleep 1.5\n')
        script.chmod(0o755)
        (self.root / "build/launcher-profile.json").write_text("{}")
        env = {"FPVI_EXE": str(self.builds[1]["real"]), "FPVI_BUILD": "w", "FPVI_FAMILIA": "vodka", "FPVI_TECLA": "F2"}
        with mock.patch.object(c, "elegir_juego", lambda: (script, env)), mock.patch.object(c, "PLAZO_JUEGO", .2):
            c.abrir_juego()
        text = (self.base / "games/vodka/mods/fpvi_vodka.ini").read_text()
        self.assertEqual(text, "; note\n[fpvi]\nkey=F2\noutside_view=1\n; about\ncraft_in_view=0\nview_key=F3\n")


class CommandLine(unittest.TestCase):
    def test_names_with_accents_reach_the_bridge(self):
        """Its JSON reader has no \\u escapes: the answer carries the letters themselves."""
        with tempfile.TemporaryDirectory() as tmp:
            for name in ("Vídeos", "ゲーム", "a b"):
                (Path(tmp) / name).mkdir()
            (Path(tmp) / "line\nbreak").mkdir()
            question = json.dumps({"ask": "folders", "path": tmp}, ensure_ascii=False).encode()
            done = subprocess.run([sys.executable, "-B", str(c.RAIZ / "launcher/control.py"), "ask"],
                                  input=question, stdout=subprocess.PIPE, timeout=20, check=True)
            self.assertNotIn(b"\\u", done.stdout)
            names = [x["name"] for x in json.loads(done.stdout)["folders"]]
            self.assertEqual(sorted(names), sorted(["Vídeos", "ゲーム", "a b"]))

    def test_stdin_to_stdout(self):
        done = subprocess.run([sys.executable, "-B", str(c.RAIZ / "launcher/control.py"), "ask"],
                              input=b'{"ask":"nothing"}', stdout=subprocess.PIPE, timeout=20, check=True)
        self.assertEqual(json.loads(done.stdout), {"error": "bad_request"})


if __name__ == "__main__":
    unittest.main()
