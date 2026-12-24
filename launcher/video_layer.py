#!/usr/bin/env python3
"""Puts FPVI's video layer where PengVIn's Vulkan finds it: the camera filters are made there.

    python3 -B launcher/video_layer.py <data folder> [--shared]

The data folder is the XDG_DATA_HOME PengVIn runs with. With --shared it is the one of the whole session, and then the
layer only loads in programs started with FPVI_VIDEO_LAYER=1. FPVI_NO_VK_OSD=1 keeps it out everywhere.
"""
import json
import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LIBRARY = "libVkLayer_FPVI_osd.so"
MANIFEST = "VkLayer_FPVI_osd.json"


def source():
    for folder in (ROOT / "integrations/vulkan-osd/build", ROOT / "plugins/vulkan-osd"):
        if (folder / LIBRARY).is_file() and (folder / MANIFEST).is_file():
            return folder
    return None


def put(path, data, mode):
    """In one step: a game that is running keeps the file it has open."""
    if path.is_file() and path.read_bytes() == data:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, new = tempfile.mkstemp(dir=path.parent, prefix=".fpvi-")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        os.chmod(new, mode)
        os.replace(new, path)
    except BaseException:
        os.unlink(new)
        raise


def install(data_home, shared=False):
    """The manifest's path, or None if this copy of FPVI brings no layer."""
    folder = source()
    if folder is None:
        return None
    data_home = Path(data_home).absolute()
    library = data_home / "fpvi" / LIBRARY
    put(library, (folder / LIBRARY).read_bytes(), 0o755)
    manifest = json.loads((folder / MANIFEST).read_text(encoding="utf-8"))
    layer = manifest["layer"]
    layer["library_path"] = str(library)
    layer["disable_environment"] = {"FPVI_NO_VK_OSD": "1"}
    if shared:
        layer["enable_environment"] = {"FPVI_VIDEO_LAYER": "1"}
    path = data_home / "vulkan/implicit_layer.d" / MANIFEST
    put(path, (json.dumps(manifest, indent=2) + "\n").encode(), 0o644)
    return path


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    done = install(sys.argv[1], "--shared" in sys.argv[2:])
    print(done if done else "FPVI: no video layer here, so no camera filters")
