"""The update button: what it accepts, what it changes, and that a failure changes nothing. No network."""
import hashlib
import io
import json
import re
import sys
import tarfile
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import control as c  # noqa: E402
import update as u  # noqa: E402
from version import VERSION  # noqa: E402

BASE = {"ui/index.html": b"old page", "bridge/build/fpvi_bridge": b"old bridge", "launcher/gone.py": b"gone",
        "profiles/A.json": b"{}", "profiles/B.json": b"{}", "plugins/vodka/fpvi_vodka.ini": b"key=F4\n"}
NEXT = {"ui/index.html": b"new page", "bridge/build/fpvi_bridge": b"new bridge", "launcher/new.py": b"new",
        "profiles/A.json": b'{"a":1}', "profiles/B.json": b'{"b":1}', "plugins/vodka/fpvi_vodka.ini": b"key=F4\nmore=1\n"}


def listing(files, version, platform="linux-x64"):
    return json.dumps({"version": version, "platform": platform,
                       "files": {n: hashlib.sha256(d).hexdigest() for n, d in files.items()}}).encode()


def archive(files, kind="tar"):
    out = io.BytesIO()
    if kind == "zip":
        with zipfile.ZipFile(out, "w") as z:
            for n, d in files.items():
                z.writestr("FPVI/" + n, d)
    else:
        with tarfile.open(fileobj=out, mode="w:gz") as t:
            for n, d in files.items():
                i = tarfile.TarInfo("FPVI/" + n)
                i.size, i.mode = len(d), 0o755 if "bridge" in n else 0o644
                t.addfile(i, io.BytesIO(d))
    return out.getvalue()


class Base(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name) / "FPVI"
        self.write(self.root, {**BASE, u.LIST: listing(BASE, "1.0.0"), "build/launcher-profile.json": b"mine"})
        for p in (mock.patch.object(u, "ROOT", self.root), mock.patch.object(u, "start_helper")):
            self.helper = p.start()
            self.addCleanup(p.stop)

    @staticmethod
    def write(root, files):
        for n, d in files.items():
            (root / n).parent.mkdir(parents=True, exist_ok=True)
            (root / n).write_bytes(d)

    def tree(self):
        return {p.relative_to(self.root).as_posix(): p.read_bytes() for p in self.root.rglob("*")
                if p.is_file() and not p.is_relative_to(self.root / "build/update")}

    def online(self, package, version="1.1.0", platform="linux-x64", **change):
        name = f"FPVI-v{version}-{platform}" + (".tar.gz" if platform == "linux-x64" else ".zip")
        asset = {"name": name, "size": len(package), "digest": "sha256:" + hashlib.sha256(package).hexdigest(),
                 "browser_download_url": f"https://github.com/{u.REPO}/releases/download/v{version}/{name}", **change}
        info = json.dumps({"tag_name": "v" + version, "assets": [asset]}).encode()
        return mock.patch.object(u, "open_url", lambda url: io.BytesIO(info if url == u.LATEST else package))


class Question(Base):
    def test_look_and_install(self):
        package = archive({**NEXT, u.LIST: listing(NEXT, "1.1.0")})
        with self.online(package):
            a = u.ask(None, lambda: False)
            self.assertEqual((a["version"], a["latest"], a["newer"], a["can"], a["size"]), ("1.0.0", "1.1.0", True, True, len(package)))
            before = self.tree()
            self.assertTrue(u.ask("1.1.0", lambda: False).get("started"))
        self.assertEqual(self.tree(), before)  # only the helper changes anything
        self.helper.assert_called_once()
        self.assertEqual(sorted(p.name for p in u.work().iterdir()), ["new", "result.json"])

    def test_not_now(self):
        package = archive({**NEXT, u.LIST: listing(NEXT, "1.1.0")})
        with self.online(package):
            self.assertEqual(u.ask("1.1.0", lambda: True)["error"], "game_open")
            self.assertEqual(u.ask("1.2.0", lambda: False)["error"], "changed")
        with self.online(package, version="1.0.0"):
            self.assertFalse(u.ask(None, lambda: False)["newer"])
            self.assertEqual(u.ask("1.0.0", lambda: False)["error"], "changed")
        with self.online(package, version="0.9.0"):  # never back
            self.assertEqual(u.ask("0.9.0", lambda: False)["error"], "changed")
        self.helper.assert_not_called()

    def test_a_checkout_is_never_touched(self):
        package = archive({**NEXT, u.LIST: listing(NEXT, "9.9.9")})
        (self.root / ".git").mkdir()
        with self.online(package, version="9.9.9"):
            a = u.ask(None, lambda: False)
            self.assertEqual((a["version"], a["can"], a["newer"]), (VERSION, False, True))
            self.assertEqual(u.ask("9.9.9", lambda: False)["error"], "changed")
        self.helper.assert_not_called()

    def test_bad_downloads(self):
        good = {**NEXT, u.LIST: listing(NEXT, "1.1.0")}
        link = io.BytesIO()
        with tarfile.open(fileobj=link, mode="w:gz") as t:
            i = tarfile.TarInfo("FPVI/ui/link")
            i.type, i.linkname = tarfile.SYMTYPE, "/etc"
            t.addfile(i)
        cases = {
            "not the announced file": (archive(good), {"digest": "sha256:" + "0" * 64}),
            "longer": (archive(good), {"size": 10}),
            "not an archive": (b"hello", {}),
            "no list": (archive(NEXT), {}),
            "other version": (archive({**NEXT, u.LIST: listing(NEXT, "1.3.0")}), {}),
            "other system": (archive({**NEXT, u.LIST: listing(NEXT, "1.1.0", "windows-x64")}), {}),
            "changed file": (archive({**good, "ui/index.html": b"x"}), {}),
            "file not listed": (archive({**good, "ui/extra.js": b"x"}), {}),
            "outside": (archive({**good, "../../evil": b"x"}), {}),
            "a link": (link.getvalue(), {}),
        }
        before = self.tree()
        for what, (package, change) in cases.items():
            with self.subTest(what), self.online(package, **change):
                self.assertEqual(u.ask("1.1.0", lambda: False).get("error"), "damaged")
                self.assertFalse((u.work() / "new").exists())
        with self.online(archive(good), digest=None):
            self.assertEqual(u.ask("1.1.0", lambda: False)["error"], "changed")
        self.assertEqual(self.tree(), before)
        self.assertFalse((self.root.parent / "evil").exists())
        self.helper.assert_not_called()

    def test_offline(self):
        with mock.patch.object(u, "open_url", side_effect=OSError):
            self.assertEqual(u.ask(None, lambda: False)["error"], "offline")
        with mock.patch.object(u, "open_url", lambda url: io.BytesIO(b"<html>")):
            self.assertEqual(u.ask(None, lambda: False)["error"], "offline")

    def test_only_those_hosts(self):
        for url in ("https://api.github.com/x", "https://github.com/x", "https://release-assets.githubusercontent.com/x"):
            self.assertTrue(u.allowed(url))
        for url in ("http://github.com/x", "https://github.com.evil.example/x", "https://evilgithubusercontent.com/x", "file:///etc/passwd"):
            self.assertFalse(u.allowed(url))
            with self.assertRaises(u.Failed):
                u.open_url(url)

    def test_names(self):
        for name in ("/etc/x", "../x", "a/../b", "a//b", "a\\b", "C:/x", "build/x", ".git/config", "a/b.", "", "a\nb", None):
            self.assertFalse(u.safe_name(name), name)
        self.assertTrue(u.safe_name("bridge/build/fpvi_bridge"))

    def test_control_passes_it_on(self):
        with mock.patch.object(c.update, "ask", return_value={"ok": 1}) as ask:
            self.assertEqual(c.ask(b'{"ask":"update","install":"1.1.0"}'), {"ok": 1})
            ask.assert_called_once_with("1.1.0", c.juego_abierto)
        self.assertEqual(c.ask(b'{"ask":"update","install":3}'), {"error": "bad_request"})


class Apply(Base):
    def setUp(self):
        super().setUp()
        self.new, self.old = u.work() / "new", u.work() / "old"
        self.write(self.new, {**NEXT, u.LIST: listing(NEXT, "1.1.0")})

    def test_all_in_place(self):
        (self.root / "profiles/B.json").write_bytes(b'{"mine":1}')
        (self.root / "profiles/My own.json").write_bytes(b"{}")
        (self.root / "plugins/vodka/fpvi_vodka.ini").write_bytes(b"key=F2\n")
        version, kept = u.apply(self.root, self.new, self.old)
        self.assertEqual((version, kept), ("1.1.0", ["plugins/vodka/fpvi_vodka.ini", "profiles/B.json"]))
        now = self.tree()
        self.assertEqual(now, {**NEXT, u.LIST: listing(NEXT, "1.1.0"), "build/launcher-profile.json": b"mine",
                               "profiles/B.json": b'{"mine":1}', "profiles/My own.json": b"{}", "plugins/vodka/fpvi_vodka.ini": b"key=F2\n"})
        self.assertEqual((self.old / "ui/index.html").read_bytes(), b"old page")
        self.assertEqual(u.installed(self.root)["version"], "1.1.0")

    def test_every_failure_leaves_what_there_was(self):
        before = self.tree()
        real, steps = u.os.replace, 0
        with mock.patch.object(u.os, "replace", side_effect=lambda a, b: real(a, b)) as counted:
            u.apply(self.root, self.new, self.old)
            steps = counted.call_count
        self.assertGreater(steps, 8)
        for fail in range(steps):
            with self.subTest(step=fail), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                self.write(root, before)
                self.write(root / "build/update/new", {**NEXT, u.LIST: listing(NEXT, "1.1.0")})
                count = 0

                def broken(a, b):
                    nonlocal count
                    count += 1
                    if count == fail + 1:
                        raise OSError("disk")
                    return real(a, b)
                with mock.patch.object(u.os, "replace", broken), self.assertRaises(OSError):
                    u.apply(root, root / "build/update/new", root / "build/update/old")
                now = {p.relative_to(root).as_posix(): p.read_bytes() for p in root.rglob("*")
                       if p.is_file() and not p.is_relative_to(root / "build/update")}
                self.assertEqual(now, before)

    def test_links_are_not_followed(self):
        if u.IS_WIN:
            self.skipTest("links")
        away = self.root.parent / "away"
        (self.root / "ui").rename(away)
        (self.root / "ui").symlink_to(away)
        with self.assertRaises(u.Failed):
            u.apply(self.root, self.new, self.old)
        self.assertEqual((away / "index.html").read_bytes(), b"old page")

    def test_zip(self):
        with tempfile.TemporaryDirectory() as tmp:
            package = Path(tmp) / "p.zip"
            package.write_bytes(archive({**NEXT, u.LIST: listing(NEXT, "1.1.0", "windows-x64")}, "zip"))
            u.unpack(package, Path(tmp) / "out")
            self.assertEqual(u.check(Path(tmp) / "out", "1.1.0", "windows-x64")["version"], "1.1.0")


class Version(unittest.TestCase):
    def test_the_same_everywhere(self):
        root = Path(__file__).resolve().parent.parent
        for name, pattern in (("CMakeLists.txt", r"project\(fpvi VERSION ([\d.]+)"), ("integrations/pengvin/mod.toml", r'version = "([\d.]+)"')):
            if (root / name).is_file():
                self.assertEqual(re.search(pattern, (root / name).read_text())[1], VERSION, name)


if __name__ == "__main__":
    unittest.main()
