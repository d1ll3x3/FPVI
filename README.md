<p align="center">
  <img src="docs/brand/banner-v2.png" width="100%" alt="FPVI">
</p>

<p align="center">
  <strong>Fly a real FPV drone through the city.</strong><br>
  A 400 Hz acro simulator that runs inside the game, for <strong>PengVIn</strong>, <strong>Vodka</strong>, <strong>Tequila</strong> and <strong>LARP</strong>.
</p>

<p align="center">
  <a href="https://github.com/d1ll3x3/FPVI/releases/tag/v2.0.0"><img alt="release v2.0.0" src="https://img.shields.io/badge/release-v2.0.0-FF7A1A?style=for-the-badge&amp;labelColor=14100D"></a>
  <a href="https://youtu.be/H74Q8VbQqcU"><img alt="trailer" src="https://img.shields.io/badge/%E2%96%B6-trailer-E85D04?style=for-the-badge&amp;labelColor=14100D"></a>
  <a href="https://www.reddit.com/r/FPVI/"><img alt="Reddit r/FPVI" src="https://img.shields.io/badge/reddit-r%2FFPVI-FF9B5E?style=for-the-badge&amp;labelColor=14100D"></a>
  <img alt="runs on Windows, Linux" src="https://img.shields.io/badge/runs%20on-Windows%20%C2%B7%20Linux-B8450B?style=for-the-badge&amp;labelColor=14100D">
  <a href="LICENSE"><img alt="license Freeware" src="https://img.shields.io/badge/license-Freeware-5C4A3D?style=for-the-badge&amp;labelColor=14100D"></a>
</p>

<p align="center">
  <a href="README.es.md"><strong>Español</strong></a> · <a href="#download">Download</a> · <a href="#first-flight">First flight</a> · <a href="#controls">Controls</a> · <a href="#hangar">Hangar</a> · <a href="#help">Help</a> · <a href="https://github.com/d1ll3x3/FPVI/issues/new/choose">Report a bug</a>
</p>

<p align="center">
  <img src="docs/screenshots/flight.webp" width="100%" alt="FPVI 2.0 in flight: the 3D drone at night, trick score, fisheye lens and freestyle">
</p>

## New in 2.0

<table>
<tr>
<td width="50%" valign="top">
<img src="docs/screenshots/drone-3d.jpg" width="100%" alt="Your drone in 3D">
<br><strong>Your drone in 3D</strong><br>
See it from outside with a camera that follows it or one fixed to it, by day and by night. 18 sizes, from a 65 mm whoop to a 13 inch lifter.
</td>
<td width="50%" valign="top">
<img src="docs/screenshots/leds.jpg" width="100%" alt="LEDs that light the world">
<br><strong>LEDs that light the world</strong><br>
They shine by themselves and cast real light on the ground and on the walls you fly past.
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img src="docs/screenshots/fisheye.jpg" width="100%" alt="Camera filters">
<br><strong>Camera filters</strong><br>
Wide or fisheye lens and film grain, with the propellers in view. Change them in flight.
</td>
<td width="50%" valign="top">
<img src="docs/screenshots/analog.jpg" width="100%" alt="Analog video">
<br><strong>Analog video</strong><br>
The picture of analog goggles, which breaks up with distance and behind buildings.
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img src="docs/screenshots/tricks.jpg" width="100%" alt="Trick score">
<br><strong>Trick score</strong><br>
22 freestyle tricks are recognised by name. Chain them into combos and bank the points.
</td>
<td width="50%" valign="top">
<img src="docs/screenshots/hangar-start.png" width="100%" alt="New Hangar">
<br><strong>New Hangar</strong><br>
One page tells you what is missing and starts the game. It also looks for updates and installs them.
</td>
</tr>
</table>

**Also new**

- **Unplug and go on.** The controller or radio can be unplugged, swapped or run out of battery in flight, and plugged in again.
- **Contact that feels right.** New collisions with friction, rebound and moving surfaces. People react when you hit them. Damage is optional.
- **A new F8 menu**, sorted by subject, which also works with a gamepad: **L3 + R3** opens it.
- **Bring your own quad.** Paste a Betaflight `diff all`, and look at your flights in the blackbox viewer.
- **Take off from the ground** in front of you, and a 7 inch kamikaze drone that ends with a bang.

## Download

| System | File | Open |
| :--- | :--- | :--- |
| **Windows** x64 | [FPVI-v2.0.0-windows-x64.zip](https://github.com/d1ll3x3/FPVI/releases/download/v2.0.0/FPVI-v2.0.0-windows-x64.zip) | `fpvi.exe` |
| **Linux** x64 | [FPVI-v2.0.0-linux-x64.tar.gz](https://github.com/d1ll3x3/FPVI/releases/download/v2.0.0/FPVI-v2.0.0-linux-x64.tar.gz) | `./open-hangar.sh` |
| **Both** | [FPVI-v2.0.0-universal-x64.zip](https://github.com/d1ll3x3/FPVI/releases/download/v2.0.0/FPVI-v2.0.0-universal-x64.zip) | `fpvi.exe` · `./open-hangar.sh` |

[Release notes](https://github.com/d1ll3x3/FPVI/releases/tag/v2.0.0) · [SHA-256](https://github.com/d1ll3x3/FPVI/releases/download/v2.0.0/SHA256SUMS.txt)

> [!IMPORTANT]
> You need **PengVIn** (unstable, mod ABI 1.4) on Linux, or **Vodka, Tequila or LARP** with game build **1.0.2.1** on Windows or Linux.
> FPVI is made for **single player**. It holds **no game files**.
> Coming from 1.x? Unpack 2.0 into a new folder. From this version on, the Hangar updates itself.

## First flight

1. **Open the Hangar.** Unpack the file into its own folder and open `fpvi.exe` (Windows) or `./open-hangar.sh` (Linux).
2. **Connect your controller or radio.** Radios go in USB Joystick (HID) mode. The Radio page calibrates them step by step.
3. **Choose your game and press Fly.** If it is not found, use *Choose folder*. The Hangar puts the plugin in place for you.
4. **Take off.** In story mode, on foot, press **F7** in PengVIn or **F4** in Vodka and LARP. Hold the throttle down for a moment to arm, and fly.

## Controls

| Action | Keyboard | Controller |
| :--- | :--- | :--- |
| Drone camera on and off | **F7** in PengVIn, **F4** in Vodka and LARP |  |
| Change view: first person, chase, on the drone | **F6** in PengVIn, **F3** in Vodka and LARP |  |
| F8 menu | **F8** | **L3 + R3** |
| Move in the menu | Arrows, Enter, Esc | D-pad, A, B, LB and RB |
| Arm, turtle, respawn, flight mode | F8 menu | Any button or switch you assign in the Radio page |

## Camera filters

In the F8 menu (Setup) or in the Hangar. Each one has its own switch, and all are off until you turn them on.

| Filter | What it does |
| :--- | :--- |
| **Lens** | Bends the picture like a wide lens, up to a fisheye. |
| **Grain** | Noise, burnt light and pale colours of a small camera. |
| **Analog video** | Interference that grows with distance, low flight and buildings in between. |
| **Analog look** | How soft and lined the analog picture is. |
| **Video power** | How far the video reaches: about 80 m clean at 25 mW, 250 m at 200 mW, 400 m at 600 mW and 700 m at 1.6 W, in sight. *Off* never loses it. |

They work in first person. On Windows they need our own loader (`fpvi_host.asi`, which the Hangar installs) and HDR off.

## Hangar

Everything is set up in one place, in English and Spanish. Changes to PIDs, rates and OSD reach the drone while you fly.

<table>
<tr>
<td width="50%" valign="top">
<img src="docs/screenshots/hangar-drone.png" width="100%" alt="Build your drone">
<br><strong>Build your drone</strong><br>
123 drones and 160 parts, with a live 3D view.
</td>
<td width="50%" valign="top">
<img src="docs/screenshots/hangar-rates.png" width="100%" alt="Rates">
<br><strong>Rates</strong><br>
Betaflight, Actual, Quick, KISS and Race, with your sticks on the curve.
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img src="docs/screenshots/hangar-osd.png" width="100%" alt="OSD">
<br><strong>OSD</strong><br>
Drag 32 elements into place, with three profiles.
</td>
<td width="50%" valign="top">
<img src="docs/screenshots/hangar-radio.png" width="100%" alt="Radio">
<br><strong>Radio</strong><br>
Guided calibration, stick modes and switches.
</td>
</tr>
</table>

## Under the hood

- **Physics.** Rigid body in six degrees of freedom at a fixed 400 Hz, with blade element rotors, ground effect, propwash, battery sag and a flight controller after Betaflight.
- **Camera.** It moves once in every picture of the game and stays a few milliseconds behind the simulated drone.
- **OSD.** The Betaflight display, drawn on the graphics card in HD, PAL or NTSC.
- **Sound.** Motors, wind, propwash and impacts, made live at 48 kHz.

## Help

<details>
<summary><strong>Radios and controllers</strong></summary>

- **EdgeTX and OpenTX radios** (RadioMaster, Jumper, FrSky, TBS and others): choose USB Joystick (HID) on the radio. Leave the throttle deadband at 0 %.
- **Gamepads**: Xbox, GameSir, PlayStation and Switch Pro work without calibration, with the throttle on the left stick.
- **Unplugged in flight**: the drone is disarmed and falls, and *NO CONTROLLER* shows in the video. Plug the same one in again, or another one. Lower the throttle, or switch arming off and on, to fly again.

</details>

<details>
<summary><strong>The drone camera does not come out</strong></summary>

- The pilot has to be running: start the game from the Hangar with **Fly**, or press *Start pilot only*.
- Be on foot or seated in a vehicle, not in a cutscene or a loading screen.
- In Vodka and LARP the key is the one shown on the Start page, F4 unless you change it.

</details>

<details>
<summary><strong>The 3D drone does not show</strong></summary>

With the game closed, turn on *Drone from outside* on the Start page and start the game from the Hangar.

</details>

<details>
<summary><strong>It is not smooth</strong></summary>

- Lower the field of view in the F8 menu first: a wide view makes the game draw much more.
- Physics always run at 400 Hz. The *Performance in game* setting only changes how often the rest is updated: try *50 Hz Max FPS*.
- In F8, switch off the LED lights or choose the simple drone.

</details>

<details>
<summary><strong>The filters are not in the menu</strong></summary>

- **Windows**: turn HDR off and let the Hangar install the plugin with our own loader. They are not available under VISE.
- **PengVIn**: start the game once from the Hangar, which installs what they need.

</details>

<details>
<summary><strong>Install the plugin by hand</strong></summary>

- **Vodka, Tequila and LARP**: copy `fpvi_vodka.asi`, `fpvi_host.asi`, `fpvi_vodka.ini` and the folder `models` from `plugins/vodka` into the `mods` folder next to the game's program. With **VISE** (1.10 or newer), copy all but `fpvi_host.asi` into its `plugins` folder.
- **PengVIn**: copy the folder `plugins/pengvin/fpvi-camera` into your mods folder. The 3D models go in only when the game is started from the Hangar.

</details>

<details>
<summary><strong>Report a problem</strong></summary>

[Open an issue](https://github.com/d1ll3x3/FPVI/issues/new/choose) with your system, your loader and your controller. Take personal paths out of the logs before you post them.

</details>

---

<p align="center">
  <img src="docs/brand/icon-v2.svg" width="72" alt="FPVI"><br>
  <strong>Independent community project</strong> · <a href="LICENSE">License</a> · <a href="NOTICE.md">Third-party notices</a> · <a href="https://www.reddit.com/r/FPVI/">r/FPVI</a><br>
  <sub>No game files are included. Not affiliated with the developer or publisher of the game.</sub>
</p>
