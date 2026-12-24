# Third-Party Notices & Credits

**FPVI — First Person VI** is an independent community project built **for** the **PengVIn**, **Vodka**, and **larp** runtimes on Linux and Windows.

All core FPVI components are clean-room implementations authored from first principles:

- **400 Hz 6-DOF Physics Core** — rigid-body dynamics, blade-element + momentum rotor model, ground effect, vortex ring state (propwash), motor/ESC/battery simulation, and Dynamic Damping.
- **Analytical Airfoil Curves** — parametric lift/drag curves with zero copied proprietary tables or curves.
- **SHM v4 Pose & OSD Ring** — lock-free seqlock shared memory (`fpvi.shm` v4, `8192` B) with a 32-slot pose ring and 5 ms PLL camera clock.
- **48 kHz Synthesized Flight Audio** — real-time stereo motor harmonics, propwash, wind, ESC arm/disarm tones, and impact synthesis (`fpvi_sound`).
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

## 3D Model of the Craft Inside the Game

The meshes are original: `tools/build_native_models.py` computes every one from the dimensions of the craft. No mesh, texture or file of the game or of another project is included or shipped. How the game keeps a model in memory and how a script makes an object were learned from these projects, whose published notes and code were read, and in places adapted, under the MIT License below:

| Project | Used for | Copyright |
| :--- | :--- | :--- |
| **[VISE](https://github.com/letilav0/VISE)** (`scripts/stream-prop`) | The culling record of a meshlet, the range of texture coordinates, and which tables of a model and of an archetype file follow a changed mesh or name in `tools/pack_native_models.py`. That `SET_ENTITY_COMPLETELY_DISABLE_COLLISION` is unsafe over repeated use. Sharing textures the game already has between shaders (also `scripts/stream-texture`). | Copyright (c) 2026 letilav0 |
| **[vise-skate](https://github.com/xdyujx/vise-skate)** (`tools/gen`, `src/board.cpp`; only its MIT parts) | Rewriting a loaded prop within its own size, the known prop and the spots of its texture, and how an object is made, owned and removed, in `include/fpv/title_objects.hpp` and `include/fpv/native_quad_rig.hpp`. | Copyright (c) 2026 xdyujx |
| **[vicerpf](https://github.com/0x000NULL/vicerpf)** (`docs/FORMAT.md`) | The layout of models, vertex data and meshlets. | Copyright (c) 2026 Ethan Aldrich |
| **[ViceHook](https://github.com/0x000NULL/vicehook)** (`docs/SPAWNING.md`) | Asynchronous object requests and candidate mint_* names from the object list. | Copyright (c) 2026 Ethan Aldrich |
| **[Kerosene](https://github.com/ACDevkit/Kerosene)** (object list) | Names of a few props to try when the first one does not fit. | Copyright (c) 2026 ACDevkit and the Kerosene contributors |

That the game makes objects of an added model before it reports the model as loaded was learned from [vice-city-fpv](https://github.com/bwcon/vice-city-fpv), which credits LarpFPV for it. Both are GPL-3.0; none of their code is used.

> MIT License
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## Separate Component License

The standalone optional ASI host loader (`fpvi_host.asi` / `third_party/fpvi_host/fpvi_host.cpp`) is licensed separately under the **GNU General Public License v3.0 or later (`GPL-3.0-or-later`)** as an independent module. See [`third_party/fpvi_host/LICENSE-GPL-3.0.txt`](third_party/fpvi_host/LICENSE-GPL-3.0.txt) and [`third_party/fpvi_host/README.md`](third_party/fpvi_host/README.md) for source and build instructions.

All other FPVI code, assets, and binaries are licensed under the **FPVI Freeware License** (see [`LICENSE`](LICENSE)).

## Disclaimer

No game files are included. Independent community project, unaffiliated with the game's developer or publisher.
