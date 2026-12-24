<p align="center">
  <img src="docs/brand/banner-v2.png" width="100%" alt="FPVI">
</p>

<p align="center">
  <strong>Vuela un dron FPV de verdad por la ciudad.</strong><br>
  Un simulador acro a 400 Hz que funciona dentro del juego, para <strong>PengVIn</strong>, <strong>Vodka</strong>, <strong>Tequila</strong> y <strong>LARP</strong>.
</p>

<p align="center">
  <a href="https://github.com/d1ll3x3/FPVI/releases/tag/v2.0.0"><img alt="versión v2.0.0" src="https://img.shields.io/badge/versi%C3%B3n-v2.0.0-FF7A1A?style=for-the-badge&amp;labelColor=14100D"></a>
  <a href="https://youtu.be/H74Q8VbQqcU"><img alt="tráiler" src="https://img.shields.io/badge/%E2%96%B6-tr%C3%A1iler-E85D04?style=for-the-badge&amp;labelColor=14100D"></a>
  <a href="https://www.reddit.com/r/FPVI/"><img alt="Reddit r/FPVI" src="https://img.shields.io/badge/reddit-r%2FFPVI-FF9B5E?style=for-the-badge&amp;labelColor=14100D"></a>
  <img alt="funciona en Windows, Linux" src="https://img.shields.io/badge/funciona%20en-Windows%20%C2%B7%20Linux-B8450B?style=for-the-badge&amp;labelColor=14100D">
  <a href="LICENSE"><img alt="licencia Freeware" src="https://img.shields.io/badge/licencia-Freeware-5C4A3D?style=for-the-badge&amp;labelColor=14100D"></a>
</p>

<p align="center">
  <a href="README.md"><strong>English</strong></a> · <a href="#descarga">Descarga</a> · <a href="#primer-vuelo">Primer vuelo</a> · <a href="#controles">Controles</a> · <a href="#hangar">Hangar</a> · <a href="#ayuda">Ayuda</a> · <a href="https://github.com/d1ll3x3/FPVI/issues/new/choose">Informar de un fallo</a>
</p>

<p align="center">
  <img src="docs/screenshots/flight.webp" width="100%" alt="FPVI 2.0 en vuelo: el dron 3D de noche, puntuación de trucos, ojo de pez y freestyle">
</p>

## Novedades de la 2.0

<table>
<tr>
<td width="50%" valign="top">
<img src="docs/screenshots/drone-3d.jpg" width="100%" alt="Tu dron en 3D">
<br><strong>Tu dron en 3D</strong><br>
Míralo desde fuera con una cámara que lo sigue o con otra fija en él, de día y de noche. 18 tamaños, del whoop de 65 mm al carguero de 13 pulgadas.
</td>
<td width="50%" valign="top">
<img src="docs/screenshots/leds.jpg" width="100%" alt="LED que iluminan el mundo">
<br><strong>LED que iluminan el mundo</strong><br>
Brillan por sí mismos y dan luz de verdad en el suelo y en las paredes por las que pasas.
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img src="docs/screenshots/fisheye.jpg" width="100%" alt="Filtros de cámara">
<br><strong>Filtros de cámara</strong><br>
Lente ancha u ojo de pez y grano de película, con las hélices a la vista. Se cambian en vuelo.
</td>
<td width="50%" valign="top">
<img src="docs/screenshots/analog.jpg" width="100%" alt="Vídeo analógico">
<br><strong>Vídeo analógico</strong><br>
La imagen de unas gafas analógicas, que se rompe con la distancia y detrás de los edificios.
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img src="docs/screenshots/tricks.jpg" width="100%" alt="Puntuación de trucos">
<br><strong>Puntuación de trucos</strong><br>
Reconoce 22 trucos de freestyle por su nombre. Encadénalos en combos y guarda los puntos.
</td>
<td width="50%" valign="top">
<img src="docs/screenshots/hangar-start.png" width="100%" alt="Hangar nuevo">
<br><strong>Hangar nuevo</strong><br>
Una sola página te dice qué falta y abre el juego. También busca actualizaciones y las instala.
</td>
</tr>
</table>

**Y además**

- **Desenchufa y sigue.** El mando o la emisora se pueden desenchufar, cambiar o quedarse sin batería en vuelo, y volver a conectar.
- **Choques creíbles.** Colisiones nuevas con fricción, rebote y superficies en movimiento. La gente reacciona cuando la golpeas. Los daños son opcionales.
- **Menú F8 nuevo**, ordenado por temas, que también se maneja con el mando: se abre con **L3 + R3**.
- **Trae tu propio dron.** Pega un `diff all` de Betaflight, y revisa tus vuelos en el visor de blackbox.
- **Despega desde el suelo**, delante de ti, y un dron kamikaze de 7 pulgadas que termina a lo grande.

## Descarga

| Sistema | Archivo | Abrir |
| :--- | :--- | :--- |
| **Windows** x64 | [FPVI-v2.0.0-windows-x64.zip](https://github.com/d1ll3x3/FPVI/releases/download/v2.0.0/FPVI-v2.0.0-windows-x64.zip) | `fpvi.exe` |
| **Linux** x64 | [FPVI-v2.0.0-linux-x64.tar.gz](https://github.com/d1ll3x3/FPVI/releases/download/v2.0.0/FPVI-v2.0.0-linux-x64.tar.gz) | `./open-hangar.sh` |
| **Los dos** | [FPVI-v2.0.0-universal-x64.zip](https://github.com/d1ll3x3/FPVI/releases/download/v2.0.0/FPVI-v2.0.0-universal-x64.zip) | `fpvi.exe` · `./open-hangar.sh` |

[Notas de la versión](https://github.com/d1ll3x3/FPVI/releases/tag/v2.0.0) · [SHA-256](https://github.com/d1ll3x3/FPVI/releases/download/v2.0.0/SHA256SUMS.txt)

> [!IMPORTANT]
> Necesitas **PengVIn** (unstable, mod ABI 1.4) en Linux, o **Vodka, Tequila o LARP** con la build **1.0.2.1** del juego en Windows o Linux.
> FPVI está hecho para **un jugador**. **No incluye archivos del juego**.
> ¿Vienes de la 1.x? Descomprime la 2.0 en una carpeta nueva. Desde esta versión, el Hangar se actualiza solo.

## Primer vuelo

1. **Abre el Hangar.** Descomprime el archivo en su propia carpeta y abre `fpvi.exe` (Windows) o `./open-hangar.sh` (Linux).
2. **Conecta el mando o la emisora.** Las emisoras van en modo USB Joystick (HID). La página Radio las calibra paso a paso.
3. **Elige tu juego y pulsa Volar.** Si no aparece, usa *Elegir carpeta*. El Hangar coloca el plugin por ti.
4. **Despega.** En el modo historia, a pie, pulsa **F7** en PengVIn o **F4** en Vodka y LARP. Mantén el gas abajo un momento para armar, y a volar.

## Controles

| Acción | Teclado | Mando |
| :--- | :--- | :--- |
| Entrar y salir del dron | **F7** en PengVIn, **F4** en Vodka y LARP |  |
| Cambiar de vista: primera persona, persecución, sobre el dron | **F6** en PengVIn, **F3** en Vodka y LARP |  |
| Menú F8 | **F8** | **L3 + R3** |
| Moverse por el menú | Flechas, Intro, Esc | Cruceta, A, B, LB y RB |
| Armar, enderezar, reaparecer, modo de vuelo | Menú F8 | El botón o interruptor que asignes en la página Radio |

## Filtros de cámara

En el menú F8 (Setup) o en el Hangar. Cada uno tiene su interruptor, y todos están apagados hasta que los enciendes.

| Filtro | Qué hace |
| :--- | :--- |
| **Lente** | Curva la imagen como un gran angular, hasta ojo de pez. |
| **Granulado** | Ruido, luz quemada y colores pálidos de una cámara pequeña. |
| **Vídeo analógico** | Interferencias que crecen con la distancia, al volar bajo y con edificios en medio. |
| **Aspecto analógico** | Lo suave y rayada que se ve la imagen analógica. |
| **Potencia de vídeo** | Hasta dónde llega el vídeo: limpio hasta unos 80 m con 25 mW, 250 m con 200 mW, 400 m con 600 mW y 700 m con 1,6 W, con visión directa. *Sin límite* no lo pierde nunca. |

Funcionan en primera persona. En Windows necesitan nuestro propio cargador (`fpvi_host.asi`, que instala el Hangar) y el HDR apagado.

## Hangar

Todo se configura en un solo sitio, en español y en inglés. Los cambios de PID, rates y OSD llegan al dron mientras vuelas.

<table>
<tr>
<td width="50%" valign="top">
<img src="docs/screenshots/hangar-drone.png" width="100%" alt="Monta tu dron">
<br><strong>Monta tu dron</strong><br>
123 drones y 160 piezas, con vista 3D en directo.
</td>
<td width="50%" valign="top">
<img src="docs/screenshots/hangar-rates.png" width="100%" alt="Rates">
<br><strong>Rates</strong><br>
Betaflight, Actual, Quick, KISS y Race, con tus sticks sobre la curva.
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img src="docs/screenshots/hangar-osd.png" width="100%" alt="OSD">
<br><strong>OSD</strong><br>
Coloca 32 elementos arrastrándolos, con tres perfiles.
</td>
<td width="50%" valign="top">
<img src="docs/screenshots/hangar-radio.png" width="100%" alt="Radio">
<br><strong>Radio</strong><br>
Calibración guiada, modos de stick e interruptores.
</td>
</tr>
</table>

## Por dentro

- **Física.** Sólido rígido con seis grados de libertad a 400 Hz fijos, con rotores por elementos de pala, efecto suelo, propwash, caída de batería y un controlador de vuelo como el de Betaflight.
- **Cámara.** Se mueve una vez en cada imagen del juego y va unos pocos milisegundos por detrás del dron simulado.
- **OSD.** La pantalla de Betaflight, dibujada en la tarjeta gráfica en HD, PAL o NTSC.
- **Sonido.** Motores, viento, propwash y golpes, generados en directo a 48 kHz.

## Ayuda

<details>
<summary><strong>Emisoras y mandos</strong></summary>

- **Emisoras EdgeTX y OpenTX** (RadioMaster, Jumper, FrSky, TBS y otras): elige USB Joystick (HID) en la emisora. Deja la zona muerta del gas al 0 %.
- **Mandos**: los de Xbox, GameSir, PlayStation y Switch Pro funcionan sin calibrar, con el gas en el stick izquierdo.
- **Desenchufado en vuelo**: el dron se desarma y cae, y en el vídeo sale *NO CONTROLLER*. Vuelve a enchufar el mismo u otro. Baja el gas, o quita y pon el interruptor de armar, para seguir volando.

</details>

<details>
<summary><strong>No sale la cámara del dron</strong></summary>

- El piloto tiene que estar en marcha: abre el juego desde el Hangar con **Volar**, o pulsa *Solo el piloto*.
- Tienes que estar a pie o sentado en un vehículo, no en una escena ni en una pantalla de carga.
- En Vodka y LARP la tecla es la que sale en la página Inicio: F4 si no la cambias.

</details>

<details>
<summary><strong>No se ve el dron en 3D</strong></summary>

Con el juego cerrado, enciende *Dron desde fuera* en la página Inicio y abre el juego desde el Hangar.

</details>

<details>
<summary><strong>No va fluido</strong></summary>

- Baja primero el campo de visión en el menú F8: una vista ancha hace que el juego dibuje mucho más.
- La física va siempre a 400 Hz. El ajuste de rendimiento solo cambia cada cuánto se actualiza lo demás: prueba *50 Hz Max FPS*.
- En F8, apaga las luces LED o elige el dron sencillo.

</details>

<details>
<summary><strong>Los filtros no salen en el menú</strong></summary>

- **Windows**: apaga el HDR y deja que el Hangar instale el plugin con nuestro propio cargador. Con VISE no están disponibles.
- **PengVIn**: abre el juego una vez desde el Hangar, que instala lo que necesitan.

</details>

<details>
<summary><strong>Instalar el plugin a mano</strong></summary>

- **Vodka, Tequila y LARP**: copia `fpvi_vodka.asi`, `fpvi_host.asi`, `fpvi_vodka.ini` y la carpeta `models` de `plugins/vodka` a la carpeta `mods` junto al programa del juego. Con **VISE** (1.10 o posterior), copia todo menos `fpvi_host.asi` a su carpeta `plugins`.
- **PengVIn**: copia la carpeta `plugins/pengvin/fpvi-camera` a tu carpeta de mods. Los modelos 3D solo se colocan al abrir el juego desde el Hangar.

</details>

<details>
<summary><strong>Informar de un problema</strong></summary>

[Abre un issue](https://github.com/d1ll3x3/FPVI/issues/new/choose) con tu sistema, tu cargador y tu mando. Quita las rutas personales de los registros antes de publicarlos.

</details>

---

<p align="center">
  <img src="docs/brand/icon-v2.svg" width="72" alt="FPVI"><br>
  <strong>Proyecto independiente de la comunidad</strong> · <a href="LICENSE">Licencia</a> · <a href="NOTICE.md">Avisos de terceros</a> · <a href="https://www.reddit.com/r/FPVI/">r/FPVI</a><br>
  <sub>No incluye archivos del juego. Sin relación con el desarrollador ni el editor del juego.</sub>
</p>
