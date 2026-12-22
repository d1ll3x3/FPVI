# Third-Party Notices & Credits

**FPVI — First Person VI** is an independent community project built **for** the **PengVIn**, **Vodka**, and **larp** runtimes on Linux and Windows.

All core FPVI components are clean-room implementations authored from first principles:

- **400 Hz 6-DOF Physics Core** — rigid-body dynamics, blade-element + momentum rotor model, ground effect, vortex ring state (propwash), motor/ESC/battery simulation, and Dynamic Damping.
- **Analytical Airfoil Curves** — parametric lift/drag curves with zero copied proprietary tables or curves.
- **SHM v4 Pose & OSD Ring** — lock-free seqlock shared memory (`fpvi.shm` v4, `8192` B) with a 32-slot pose ring and 5 ms PLL camera clock.
- **48 kHz Synthesized Flight Audio** — real-time stereo motor harmonics, propwash, wind, ESC arm/disarm tones, and impact synthesis (`fpvi_sonido`).
- **MAX7456-Compatible Bitmap OSD Glyphs** — clean-room HD/PAL/NTSC glyph atlas rendered via single-call GPU mesh (`draw_mesh`) and Vulkan overlay layer (`VK_LAYER_FPVI_osd`).
- **Hangar Studio, Radio Wizard & RC Pilot** — browser configurator, 3D quad preview, 5-model rate curves, EdgeTX/OpenTX & HID calibration, and cross-platform pilot (`fpvi_pilot.py`).

## Target Runtimes, Third-Party Interfaces & Tools

| Component | Usage in FPVI | License |
| :--- | :--- | :--- |
| **PengVIn** (`pengvin_mod.h`, mod ABI 1.4) | Target native Linux runtime; story-mode camera, input lock, and GPU `draw_mesh` interface. | Interface header only (not bundled) |
| **Vodka & larp** (`vise.h`, VISE plugin ABI 1.8, build `1.0.2.1`) | Target Windows and Wine/Proton runtimes supported by `fpvi_vodka.asi` and `fpvi_host.asi`. | Interface header only (not bundled) |
| **CPython 3.12 Embeddable Runtime** (`python/`) | Zero-install Python 3.12 runtime bundled inside Windows and Universal release archives for `fpvi_pilot.py` and launcher helpers. | `Python Software Foundation License Version 2` (`python/LICENSE.txt`) |
| **[d1ll3x3/larp-coop](https://github.com/d1ll3x3/larp-coop)** | Script-thread host technique adapted solely in the standalone optional `fpvi_host.asi` loader (`third_party/fpvi_host/fpvi_host.cpp`). | `GPL-3.0-or-later` |
| **Community Native Hash Catalog** | Reference native command identifiers used for camera, focus, entity, and shapetest integration. | `CC BY 4.0` |

## Separate Component License

The standalone optional ASI host loader (`fpvi_host.asi` / `third_party/fpvi_host/fpvi_host.cpp`) is licensed separately under the **GNU General Public License v3.0 or later (`GPL-3.0-or-later`)** as an independent module. See [`third_party/fpvi_host/LICENSE-GPL-3.0.txt`](third_party/fpvi_host/LICENSE-GPL-3.0.txt) and [`third_party/fpvi_host/README.md`](third_party/fpvi_host/README.md) for source and build instructions.

All other FPVI code, assets, and binaries are licensed under the **FPVI Freeware License** (see [`LICENSE`](LICENSE)).

## Disclaimer

No game files are included. Independent community project, unaffiliated with the game's developer or publisher.
