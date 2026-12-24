import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import video_layer


class VideoLayer(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        built = self.dir / "root/plugins/vulkan-osd"
        built.mkdir(parents=True)
        (built / video_layer.LIBRARY).write_bytes(b"one")
        (built / video_layer.MANIFEST).write_bytes((video_layer.ROOT / "integrations/vulkan-osd" / video_layer.MANIFEST).read_bytes())
        self.built = built
        patch = mock.patch.object(video_layer, "ROOT", self.dir / "root")
        patch.start()
        self.addCleanup(patch.stop)

    def test_install_and_update(self):
        data = self.dir / 'da "ta'
        path = video_layer.install(data)
        layer = json.loads(path.read_text())["layer"]
        self.assertEqual(path, data / "vulkan/implicit_layer.d" / video_layer.MANIFEST)
        self.assertEqual(Path(layer["library_path"]).read_bytes(), b"one")
        self.assertEqual(layer["disable_environment"], {"FPVI_NO_VK_OSD": "1"})  # the loader refuses it without
        self.assertNotIn("enable_environment", layer)
        (self.built / video_layer.LIBRARY).write_bytes(b"two")
        video_layer.install(data)
        self.assertEqual(Path(layer["library_path"]).read_bytes(), b"two")
        self.assertEqual([p.name for p in Path(layer["library_path"]).parent.iterdir()], [video_layer.LIBRARY])

    def test_shared_folder_asks_for_a_variable(self):
        layer = json.loads(video_layer.install(self.dir / "d", shared=True).read_text())["layer"]
        self.assertEqual(layer["enable_environment"], {"FPVI_VIDEO_LAYER": "1"})

    def test_nothing_to_install(self):
        (self.built / video_layer.LIBRARY).unlink()
        self.assertIsNone(video_layer.install(self.dir / "d"))
        self.assertFalse((self.dir / "d").exists())


if __name__ == "__main__":
    unittest.main()
