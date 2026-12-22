<p align="center">
  <img src="docs/brand/banner.png" width="100%" alt="FPVI — First Person VI">
</p>

<p align="center">
  <strong>Vuelo FPV acro a 400 Hz. OSD Betaflight en GPU. Hangar 3D integrado.</strong><br>
  Simulador de cuadricóptero en primera persona para <strong>PengVIn</strong>, <strong>Vodka</strong>, <strong>Tequila</strong> y <strong>larp</strong> en Linux y Windows.
</p>

<p align="center">
  <a href="https://github.com/d1ll3x3/FPVI/releases/tag/v1.2.0"><img alt="Release v1.2.0" src="https://img.shields.io/badge/release-v1.2.0-FF328F?style=flat-square&amp;labelColor=0B0B14"></a>
  <a href="https://youtu.be/H74Q8VbQqcU"><img alt="Ver tráiler en YouTube" src="https://img.shields.io/badge/%E2%96%B6%20tr%C3%A1iler-YouTube-FF328F?style=flat-square&amp;labelColor=0B0B14"></a>
  <a href="https://www.reddit.com/r/FPVI/"><img alt="Comunidad r/FPVI en Reddit" src="https://img.shields.io/badge/comunidad-r%2FFPVI-FF895B?style=flat-square&amp;labelColor=0B0B14"></a>
  <img alt="Physics 400 Hz 6-DOF" src="https://img.shields.io/badge/physics-400%20Hz%206--DOF-32E5FF?style=flat-square&amp;labelColor=0B0B14">
  <img alt="Game build 1.0.2.1" src="https://img.shields.io/badge/build-1.0.2.1-32E5FF?style=flat-square&amp;labelColor=0B0B14">
  <img alt="Radio EdgeTX / USB HID" src="https://img.shields.io/badge/radio-EdgeTX%20%2F%20USB%20HID-9955FF?style=flat-square&amp;labelColor=0B0B14">
  <a href="LICENSE"><img alt="License Freeware" src="https://img.shields.io/badge/license-Freeware-32E5FF?style=flat-square&amp;labelColor=0B0B14"></a>
</p>

<p align="center">
  <a href="README.md"><strong>English</strong></a> ·
  <a href="#trailer-oficial"><strong>▶ Tráiler</strong></a> ·
  <a href="#primer-vuelo">Primer vuelo</a> ·
  <a href="#hangar-studio">Hangar Studio</a> ·
  <a href="https://www.reddit.com/r/FPVI/"><strong>r/FPVI (Reddit)</strong></a> ·
  <a href="https://github.com/d1ll3x3/FPVI/releases">Versiones</a> ·
  <a href="https://github.com/d1ll3x3/FPVI/issues/new/choose">Informar de un fallo</a>
</p>

<p id="trailer-oficial" align="center">
  <a href="https://youtu.be/H74Q8VbQqcU">
    <img src="docs/screenshots/trailer.png" width="88%" alt="Ver el tráiler oficial de FPVI en YouTube">
  </a>
  <br>
  <sub><a href="https://youtu.be/H74Q8VbQqcU"><strong>▶ Ver el tráiler oficial de FPVI en YouTube</strong></a></sub>
</p>

## Vuela en la v1.2.0

> **Novedades de la v1.2.0** · Vuela las **carreras de drones** del propio juego con la física de FPVI, cámara más fluida en PengVIn (se mueve en todos los frames del juego), carga del mapa que sigue siempre al dron en Vodka / larp y drones que pueden rotar al rozar una superficie.
>
> Física 6-DOF limpia (*clean-room*) a 400 Hz con catálogo integrado de 104 drones / 65 piezas, anillo de poses SHM v4 sin bloqueos con reloj PLL de 5 ms, OSD Betaflight de una sola llamada en GPU, Live Studio con `F8`, Hangar 3D, app nativa de Windows `fpvi.exe` + Python 3.12.9 portátil, mandos universales, autodetección de navegador en Linux, asistente Pro Radio y audio sintetizado a 48 kHz. Sin ficheros de datos externos obligatorios.

| Plataforma | Descarga · v1.2.0 | Abrir tras extraer |
| :--- | :--- | :--- |
| **Windows** · x64 | [ZIP de Windows](https://github.com/d1ll3x3/FPVI/releases/download/v1.2.0/FPVI-v1.2.0-windows-x64.zip) | `fpvi.exe` · `abrir-hangar.bat` |
| **Linux** · x64 | [tar.gz de Linux](https://github.com/d1ll3x3/FPVI/releases/download/v1.2.0/FPVI-v1.2.0-linux-x64.tar.gz) | `./abrir-hangar.sh` · `./volar-gta.sh` |
| **Universal** · x64 | [ZIP Universal](https://github.com/d1ll3x3/FPVI/releases/download/v1.2.0/FPVI-v1.2.0-universal-x64.zip) | `fpvi.exe` · `./abrir-hangar.sh` |

[Notas de la versión](https://github.com/d1ll3x3/FPVI/releases/tag/v1.2.0) · [Sumas SHA-256](https://github.com/d1ll3x3/FPVI/releases/download/v1.2.0/SHA256SUMS.txt)

> [!IMPORTANT]
> Requiere **PengVIn** (`unstable`, mod ABI 1.4) en Linux nativo, o **Vodka / larp** (build `1.0.2.1`) en Windows o Linux con Wine/Proton. Conecta emisoras **EdgeTX / OpenTX** en modo **USB Joystick (HID)** con zona muerta de gas al `0%`. Pensado para **modo libre para un jugador**. **No incluye archivos del juego.**

## Primer vuelo

1. **Extrae y abre el Hangar.** Descomprime la versión en una carpeta propia y ejecuta `abrir-hangar.bat` (Windows) o `./abrir-hangar.sh` (Linux). Hangar Studio se abrirá localmente en tu navegador en `127.0.0.1:8765`.
2. **Calibra tu emisora.** Ve a la pestaña **Radio**, elige `EdgeTX-Mode2` o un perfil de mando, comprueba los ejes, topes e interruptor de armado en vivo y guarda tu calibración.
3. **Instala el plugin.** En Hangar Studio, selecciona tu build de **Vodka / larp / PengVIn** y pulsa **Lanzar** para instalar el plugin automáticamente — o a mano en Windows, copia `plugins/vodka/fpvi_vodka.asi`, `fpvi_host.asi` y `fpvi_vodka.ini` en la carpeta `mods\` junto a `vodka.exe` (si usas **VISE**, copia solo `fpvi_vodka.asi` y `fpvi_vodka.ini` en la carpeta `plugins\` de VISE). En Linux, ejecuta `./instalar.py instalar --raiz /ruta/al/juego`.
4. **Lanza y despega.** Lanza desde Hangar Studio (o ejecuta `volar-gta.bat` / `./volar-gta.sh`), entra en modo libre, pulsa **F4** en Vodka/larp (**F7** en PengVIn) para activar la cámara FPV y **F8** en cualquier momento para abrir Live Studio.

## Carreras de Drones en el Juego y Hangar Studio

<p align="center">
  <img src="docs/screenshots/drone-race.png" width="98%" alt="Carrera de drones del juego base volada con FPVI y OSD GPU estilo Betaflight">
  <br>
  <sub>Carrera de drones del juego base volada de forma nativa con físicas FPVI a 400 Hz y el OSD GPU estilo Betaflight</sub>
</p>

<p align="center">
  <img src="docs/screenshots/drone3d.png" width="48%" alt="Vista previa 3D en el Hangar">
  <img src="docs/screenshots/rates.png" width="48%" alt="Betaflight y 5 modelos de rates">
  <br>
  <sub><b>Izquierda:</b> Banco de trabajo 3D interactivo · <b>Derecha:</b> Curvas en vivo para rates Actual, Betaflight, Quick, KISS y Race</sub>
</p>

<p align="center">
  <img src="docs/screenshots/osd.png" width="48%" alt="Editor OSD estilo Betaflight en GPU">
  <img src="docs/screenshots/radio.png" width="48%" alt="Asistente Pro Radio de calibración">
  <br>
  <sub><b>Izquierda:</b> Diseño OSD HD/PAL/NTSC arrastrar y soltar · <b>Derecha:</b> Asistente EdgeTX/OpenTX e HID con barras en vivo</sub>
</p>

<p align="center">
  <img src="docs/screenshots/pids.png" width="48%" alt="Ajuste de PID y filtros">
  <img src="docs/screenshots/dashboard.png" width="48%" alt="Panel principal de FPVI Hangar Studio">
  <br>
  <sub><b>Izquierda:</b> Ajuste de PID, Dynamic Damping y feed-forward · <b>Derecha:</b> Panel con telemetría en vivo y lanzamiento rápido</sub>
</p>

## Características

<table>
<tr>
<td width="50%">

**Física 6-DOF a 400 Hz y Anillo de Poses**
Dinámica rígida *clean-room*, rotores de elemento de pala + cantidad de movimiento, efecto suelo, *propwash* (VRS), caída de tensión de batería y anillo `fpvi.shm` v4 *seqlock*. La cámara sigue la trayectoria simulada en tiempo real, unos 6 ms por detrás.

**Betaflight 4.2 y 5 Modelos de Rates**
Ajusta PID, Dmin, feed-forward y Dynamic Damping en curvas **Classic (Betaflight)**, **Actual**, **Quick**, **KISS** y **Race**, además de modos **Rate**, **Angle**, **Horizon** y **3D**.

**OSD GPU de Una Llamada y Live Studio F8**
OSD bitmap HD/PAL/NTSC compatible con MAX7456 dibujado en una sola llamada GPU `draw_mesh` (o capa Vulkan `VK_LAYER_FPVI_osd`). Pulsa **F8** en vuelo para abrir `PID`, `RATES`, `FEEL`, `DRONE`, `OSD` y `AUDIO`.

</td>
<td width="50%">

**Hangar 3D, Asistente Pro Radio y Audio 48 kHz**
Hangar Studio en navegador con vista 3D del dron, calibración guiada con barras en vivo y síntesis estéreo en tiempo real de motores, *propwash*, viento, pitidos de ESC e impactos (`fpvi_sonido`).

**4 Perfiles de Sincronización (`100 Hz` por defecto)**
La física siempre corre a `400 Hz`, mientras que los raycasts, OSD y enfoque escalan entre **400 Hz Raw**, **200 Hz Balanced**, **100 Hz Smooth** *(por defecto)* y **50 Hz Max FPS**.

**Multiplataforma: PengVIn · Vodka · larp**
Mod nativo de Linux para **PengVIn** (`libfpvi_camera.so`), plugins ASI para **Vodka / larp** (`fpvi_vodka.asi` + `fpvi_host.asi` GPL-3.0 opcional) y binarios nativos de Windows (`fpvi_bridge.exe`, `fpvi_sonido.exe`).

</td>
</tr>
</table>

## Controles

| Acción | Teclado (juego / piloto) | Mando / Emisora |
| :--- | :--- | :--- |
| Activar / salir cámara FPV | **F7** *(PengVIn)* / tecla configurada *(Vodka/larp)* | — |
| Abrir / cerrar Live Studio | **F8** | **L3 + R3** |
| Armar / desarmar | Interruptor en menú **F8** | Interruptor AUX **Arm** asignado |
| Modo de vuelo (Rate / Angle / Horizon) | **F8** → `FEEL` / `PID` | Interruptor AUX **Mode** asignado |
| Reiniciar dron | `r` + **Enter** en la terminal del piloto | Mantener botón de reinicio (`1,5 s`) |
| Enderezar dron volcado | **F8** o reinicio en reposo | Gas bajo (`< 6%`) + reinicio |
| Salir del piloto limpiamente | **Ctrl+C** en la terminal del piloto | — |

<details>
<summary><strong>Emisoras y mandos compatibles</strong></summary>

- **Emisoras EdgeTX / OpenTX** (RadioMaster, Jumper, FrSky, TBS, etc.) — conecta en modo **USB Joystick (HID)** y selecciona `profiles/EdgeTX-Mode2.json`. Mantén la zona muerta de gas al `0%` y verifica los topes antes de armar.
- **GameSir y mandos USB estándar** — usa `profiles/GameSir-Mode2.json` (gas en el stick izquierdo) o `profiles/GameSir-LT.json` (gas en gatillo heredado).
- **Otros controladores HID** — usa el **Asistente Pro Radio** en Hangar Studio para mapear Roll, Pitch, Yaw, Throttle, Arm, Mode y Reset, y exporta tu propio perfil JSON.

</details>

<details>
<summary><strong>Solución de problemas y perfiles de rendimiento (<code>100 Hz Smooth</code> por defecto)</strong></summary>

- **Perfiles de sincronización (`400 / 200 / 100 / 50 Hz`):** La física de vuelo permanece fija a `400 Hz` en todos los perfiles. **`100 Hz Smooth`** es el valor por defecto para un frame pacing estable y bajo uso de raycasts. Cambia a **`50 Hz Max FPS`** en zonas exigentes (reduce ~91% de sondas en cielo abierto) o a **`400 Hz Raw`** si te sobra CPU.
- **OSD invisible o con parpadeo:** Verifica que `fpvi.shm` esté en la misma sesión de usuario (`XDG_RUNTIME_DIR` en Linux). En PengVIn, GPU `draw_mesh` se usa automáticamente con respaldo `draw2d` si no está disponible.
- **La cámara se suelta a los `0,5 s`:** El plugin devuelve el control al juego si el puente deja de publicar poses. Comprueba que `volar-gta` siga activo y que el puerto `127.0.0.1:8765` esté libre.
- **Gas atascado o invertido en EdgeTX:** Confirma el modo USB HID, abre la pestaña **Radio**, repite la calibración de ejes, revisa **Invertir** y pon la zona muerta de gas a `0%`.
- **Informar de un problema:** [Abre un issue](https://github.com/d1ll3x3/FPVI/issues/new/choose) indicando tu SO, runtime (PengVIn / Vodka / larp), modelo de emisora y perfil de sincronización. Elimina rutas personales o tokens de los registros antes de publicarlos.

</details>

---

<img align="left" src="docs/brand/logo.svg" width="54" alt="Emblema de FPVI">

**Proyecto independiente de la comunidad** · [Licencia](LICENSE) · [Avisos de terceros](NOTICE.md)<br>
Comparte clips de vuelo, ajustes, montajes, dudas y comentarios en **[r/FPVI](https://www.reddit.com/r/FPVI/)**.<br>
No incluye archivos del juego. Este proyecto no está afiliado al desarrollador ni al editor del juego.
