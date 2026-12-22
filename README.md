<p align="center">
  <img src="docs/brand/banner.png" width="100%" alt="FPVI — First Person VI">
</p>

<p align="center">
  <strong>400 Hz acro FPV flight. Betaflight GPU OSD. Built-in 3D Hangar.</strong><br>
  First-person quadcopter simulator for <strong>PengVIn</strong>, <strong>Vodka</strong>, <strong>Tequila</strong> and <strong>larp</strong> on Linux and Windows.
</p>

<p align="center">
  <a href="https://github.com/d1ll3x3/FPVI/releases/tag/v1.2.0"><img alt="Release v1.2.0" src="https://img.shields.io/badge/release-v1.2.0-FF328F?style=flat-square&amp;labelColor=0B0B14"></a>
  <a href="https://youtu.be/H74Q8VbQqcU"><img alt="Watch Trailer on YouTube" src="https://img.shields.io/badge/%E2%96%B6%20trailer-YouTube-FF328F?style=flat-square&amp;labelColor=0B0B14"></a>
  <a href="https://www.reddit.com/r/FPVI/"><img alt="Community r/FPVI on Reddit" src="https://img.shields.io/badge/community-r%2FFPVI-FF895B?style=flat-square&amp;labelColor=0B0B14"></a>
  <img alt="Physics 400 Hz 6-DOF" src="https://img.shields.io/badge/physics-400%20Hz%206--DOF-32E5FF?style=flat-square&amp;labelColor=0B0B14">
  <img alt="Game build 1.0.2.1" src="https://img.shields.io/badge/build-1.0.2.1-32E5FF?style=flat-square&amp;labelColor=0B0B14">
  <img alt="Radio EdgeTX / USB HID" src="https://img.shields.io/badge/radio-EdgeTX%20%2F%20USB%20HID-9955FF?style=flat-square&amp;labelColor=0B0B14">
  <a href="LICENSE"><img alt="License Freeware" src="https://img.shields.io/badge/license-Freeware-32E5FF?style=flat-square&amp;labelColor=0B0B14"></a>
</p>

<p align="center">
  <a href="README.es.md"><strong>Español</strong></a> ·
  <a href="#official-trailer"><strong>▶ Trailer</strong></a> ·
  <a href="#first-flight">First flight</a> ·
  <a href="#hangar-studio">Hangar Studio</a> ·
  <a href="https://www.reddit.com/r/FPVI/"><strong>r/FPVI (Reddit)</strong></a> ·
  <a href="https://github.com/d1ll3x3/FPVI/releases">Releases</a> ·
  <a href="https://github.com/d1ll3x3/FPVI/issues/new/choose">Report a bug</a>
</p>

<p id="official-trailer" align="center">
  <a href="https://youtu.be/H74Q8VbQqcU">
    <img src="docs/screenshots/trailer.png" width="88%" alt="Watch the official FPVI gameplay trailer on YouTube">
  </a>
  <br>
  <sub><a href="https://youtu.be/H74Q8VbQqcU"><strong>▶ Watch the official FPVI gameplay trailer on YouTube</strong></a></sub>
</p>

## Fly v1.2.0

> **New in v1.2.0** · Fly the game's own **drone races** with FPVI physics, a smoother camera on PengVIn that moves in every game frame, map streaming that keeps following the drone on Vodka / larp, and quads that can still rotate while touching a surface.
>
> Clean-room 400 Hz 6-DOF flight physics with built-in 104-drone / 65-part catalog, lock-free SHM v4 pose ring with 5 ms PLL camera clock, single-call Betaflight GPU OSD, `F8` Live Studio, 3D Hangar, native Windows `fpvi.exe` + portable Python 3.12.9, universal controllers, Linux browser auto-detection, Pro Radio Wizard, and 48 kHz synthesized flight audio. Zero external data files required.

| Platform | Download · v1.2.0 | Open after extracting |
| :--- | :--- | :--- |
| **Windows** · x64 | [Windows ZIP](https://github.com/d1ll3x3/FPVI/releases/download/v1.2.0/FPVI-v1.2.0-windows-x64.zip) | `fpvi.exe` · `abrir-hangar.bat` |
| **Linux** · x64 | [Linux tar.gz](https://github.com/d1ll3x3/FPVI/releases/download/v1.2.0/FPVI-v1.2.0-linux-x64.tar.gz) | `./abrir-hangar.sh` · `./volar-gta.sh` |
| **Universal** · x64 | [Universal ZIP](https://github.com/d1ll3x3/FPVI/releases/download/v1.2.0/FPVI-v1.2.0-universal-x64.zip) | `fpvi.exe` · `./abrir-hangar.sh` |

[Release notes](https://github.com/d1ll3x3/FPVI/releases/tag/v1.2.0) · [SHA-256 checksums](https://github.com/d1ll3x3/FPVI/releases/download/v1.2.0/SHA256SUMS.txt)

> [!IMPORTANT]
> Requires **PengVIn** (`unstable`, mod ABI 1.4) on native Linux, or **Vodka / larp** (build `1.0.2.1`) on Windows or Linux with Wine/Proton. Connect **EdgeTX / OpenTX** radios in **USB Joystick (HID)** mode with `0%` throttle deadband. Designed for **single-player free roam**. **No game files are included.**

## First flight

1. **Extract & open Hangar.** Unzip the release into its own folder and run `abrir-hangar.bat` (Windows) or `./abrir-hangar.sh` (Linux). Hangar Studio opens locally in your browser on `127.0.0.1:8765`.
2. **Calibrate your radio.** Open the **Radio** tab, select `EdgeTX-Mode2` or a gamepad profile, verify live stick axes, endpoints, and arm switch, and save your calibration.
3. **Install the plugin.** In Hangar Studio, select your **Vodka / larp / PengVIn** build and click **Launch** to stage plugins automatically — or on Windows, copy `plugins/vodka/fpvi_vodka.asi`, `fpvi_host.asi`, and `fpvi_vodka.ini` into the `mods\` folder beside `vodka.exe` (if using **VISE**, copy only `fpvi_vodka.asi` and `fpvi_vodka.ini` into VISE's `plugins\` folder). On Linux, run `./instalar.py instalar --raiz /path/to/game`.
4. **Launch & take off.** Launch from Hangar Studio (or run `volar-gta.bat` / `./volar-gta.sh`), enter single-player free roam, press **F4** on Vodka/larp (**F7** on PengVIn) to enter FPV, and **F8** anytime to open Live Studio.

## In-Game Drone Races & Hangar Studio

<p align="center">
  <img src="docs/screenshots/drone-race.png" width="98%" alt="Base-game drone race flown in FPVI with live Betaflight-style GPU OSD">
  <br>
  <sub>Base-game drone race flown natively with 400 Hz FPVI physics and the full Betaflight-style GPU OSD</sub>
</p>

<p align="center">
  <img src="docs/screenshots/drone3d.png" width="48%" alt="3D Hangar quad preview">
  <img src="docs/screenshots/rates.png" width="48%" alt="Betaflight and 5 rate models">
  <br>
  <sub><b>Left:</b> Interactive 3D Hangar workbench · <b>Right:</b> Live curves for Actual, Betaflight, Quick, KISS &amp; Race rates</sub>
</p>

<p align="center">
  <img src="docs/screenshots/osd.png" width="48%" alt="Betaflight-style GPU OSD editor">
  <img src="docs/screenshots/radio.png" width="48%" alt="Pro Radio calibration wizard">
  <br>
  <sub><b>Left:</b> Drag-and-drop HD/PAL/NTSC OSD layout · <b>Right:</b> EdgeTX/OpenTX &amp; HID calibration wizard with live bars</sub>
</p>

<p align="center">
  <img src="docs/screenshots/pids.png" width="48%" alt="PID and filter tuning">
  <img src="docs/screenshots/dashboard.png" width="48%" alt="FPVI Hangar Studio dashboard">
  <br>
  <sub><b>Left:</b> PID, Dynamic Damping &amp; feed-forward tuning · <b>Right:</b> Dashboard with live telemetry &amp; quick launch</sub>
</p>

## Features

<table>
<tr>
<td width="50%">

**400 Hz 6-DOF Physics & Pose Ring**
Clean-room rigid-body dynamics, blade-element + momentum rotors, ground effect, propwash (VRS), battery sag, and a lock-free `fpvi.shm` v4 seqlock ring. The camera follows the simulated path in real time, about 6 ms behind.

**Betaflight 4.2 & 5 Rate Models**
Tune PID, Dmin, feed-forward, and Dynamic Damping across **Classic (Betaflight)**, **Actual**, **Quick**, **KISS**, and **Race** curves — plus **Rate**, **Angle**, **Horizon**, and **3D** modes.

**Single-Call GPU OSD & F8 Live Studio**
Crisp MAX7456-compatible HD/PAL/NTSC bitmap OSD drawn in a single GPU `draw_mesh` call (or `VK_LAYER_FPVI_osd` Vulkan layer). Press **F8** in flight for live `PID`, `RATES`, `FEEL`, `DRONE`, `OSD`, and `AUDIO` tabs.

</td>
<td width="50%">

**3D Hangar, Pro Radio Wizard & 48 kHz Audio**
Browser-based Hangar Studio with 3D quad preview, guided radio setup with live channel bars, and real-time stereo motor harmonics, propwash, wind, ESC beeps, and crash impacts (`fpvi_sonido`).

**4 In-Game Sync Profiles (`100 Hz` default)**
Physics always runs at `400 Hz`, while world raycasts, OSD updates, and focus streaming scale across **400 Hz Raw**, **200 Hz Balanced**, **100 Hz Smooth** *(default)*, and **50 Hz Max FPS** to cut GPU/CPU overhead.

**Cross-Platform PengVIn · Vodka · larp**
Native Linux mod for **PengVIn** (`libfpvi_camera.so`), ASI plugins for **Vodka / larp** (`fpvi_vodka.asi` + optional GPL-3.0 `fpvi_host.asi`), and native Windows binaries (`fpvi_bridge.exe`, `fpvi_sonido.exe`).

</td>
</tr>
</table>

## Controls

| Action | Keyboard (in-game / pilot) | Gamepad / Radio |
| :--- | :--- | :--- |
| Toggle FPV camera | **F7** *(PengVIn)* / configured key *(Vodka/larp)* | — |
| Open / close Live Studio | **F8** | **L3 + R3** |
| Arm / disarm | Toggle in **F8** menu | Mapped **Arm** AUX switch |
| Flight mode (Rate / Angle / Horizon) | **F8** → `FEEL` / `PID` | Mapped **Mode** AUX switch |
| Reset / respawn quad | `r` + **Enter** in pilot terminal | Hold mapped reset button (`1.5 s`) |
| Right inverted quad | **F8** or pilot reset when stationary | Lower throttle (`< 6%`) + reset |
| Exit pilot cleanly | **Ctrl+C** in pilot terminal | — |

<details>
<summary><strong>Supported Radios &amp; Controllers</strong></summary>

- **EdgeTX / OpenTX Radios** (RadioMaster, Jumper, FrSky, TBS, etc.) — connect via **USB Joystick (HID)** mode and choose `profiles/EdgeTX-Mode2.json`. Keep throttle deadband at `0%` and verify endpoints before arming.
- **GameSir &amp; Standard USB Gamepads** — use `profiles/GameSir-Mode2.json` (throttle on left stick) or `profiles/GameSir-LT.json` (legacy trigger throttle).
- **Custom HID Controllers** — run the **Pro Radio Wizard** in Hangar Studio to map Roll, Pitch, Yaw, Throttle, Arm, Mode, and Reset channels, then export your own JSON profile.

</details>

<details>
<summary><strong>Troubleshooting &amp; Performance Profiles (<code>100 Hz Smooth</code> default)</strong></summary>

- **Sync Profiles (`400 / 200 / 100 / 50 Hz`):** Core flight physics stays locked at `400 Hz` in every profile. **`100 Hz Smooth`** is the default for steady frame pacing and low raycast overhead. Switch to **`50 Hz Max FPS`** for demanding areas (cuts open-sky probes by ~91%), or **`400 Hz Raw`** if you have CPU headroom to spare.
- **OSD not visible or flickering:** Confirm `fpvi.shm` is running on the same user session (`XDG_RUNTIME_DIR` on Linux). In PengVIn, GPU `draw_mesh` is used automatically with a clean `draw2d` fallback if unavailable.
- **Camera releases after `0.5 s`:** The plugin auto-releases control back to the game if the bridge stops publishing poses. Check that `volar-gta` is still running and port `127.0.0.1:8765` is free.
- **EdgeTX throttle stuck or reversed:** Confirm the radio is in USB HID mode, open the **Radio** tab, re-run axis calibration, check **Invert**, and set throttle deadband to `0%`.
- **Reporting issues:** [Open an issue](https://github.com/d1ll3x3/FPVI/issues/new/choose) with your OS, runtime (PengVIn / Vodka / larp), radio model, and sync profile. Remove any personal paths or tokens from logs before posting.

</details>

---

<img align="left" src="docs/brand/logo.svg" width="54" alt="FPVI emblem">

**Independent community project** · [License](LICENSE) · [Third-party notices](NOTICE.md)<br>
Share flight clips, tunes, builds, questions, and feedback on **[r/FPVI](https://www.reddit.com/r/FPVI/)**.<br>
No game files are included. This project is unaffiliated with the game's developer and publisher.
