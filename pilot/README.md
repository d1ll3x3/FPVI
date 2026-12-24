# pilot — volar FPVI en segundo plano

Cliente para Linux que lee una emisora o mando en `/dev/input/jsN` y pilota el
simulador a través del puente local (`127.0.0.1:8765`). No necesita el navegador ni
tener el foco. Python 3, solo biblioteca estándar.

## Uso

1. En la UI, pestaña **Emisora**: asigna los cuatro ejes, calibra y pulsa guardar
   para descargar `FPVI.json`.
2. Arranca el puente y **detén el vuelo en el navegador**: hay una sola simulación
   compartida y los dos moverían el mismo dron.
3. Con el gas abajo:

```sh
python3 pilot/fpvi_pilot.py --js /dev/input/js0 --profile ~/Downloads/FPVI.json
```

| Opción | Uso |
|---|---|
| `--profile JSON` | perfil exportado (obligatorio) |
| `--js RUTA` | joystick; por defecto `/dev/input/js0` |
| `--device ID` | id del dispositivo en el perfil, completo o un fragmento único. Solo hace falta si hay varios |
| `--axes R,P,Y,G` | ejes de jsN para roll, pitch, yaw y gas, **desde 0**. Sustituye los ejes del perfil; conserva calibración, inversión y zona muerta |
| `--reset-button N` | botón de jsN, **desde 0**, que reinicia el dron al mantenerlo 1,5 s. Por defecto, ninguno |

Para dejarlo en segundo plano y terminarlo después:

```sh
nohup python3 pilot/fpvi_pilot.py --profile FPVI.json > pilot.log 2>&1 &
kill %1        # o kill PID
```

Termina de forma ordenada con Ctrl+C, SIGTERM o al cerrar la terminal (salvo con
`nohup`). Código de salida: 0 si lo detienes tú, 1 si hubo un error, 2 si los
argumentos no son válidos.

## Reiniciar tras un accidente

Baja el gas y usa una de estas dos opciones:

- **Terminal**: escribe `r` y pulsa Enter en la terminal del piloto. Solo se lee esa
  terminal, nunca el teclado global. No funciona si el piloto está en segundo plano
  (`&`, `nohup`) o si su entrada no es una terminal.
- **Botón**: arranca con `--reset-button N` y mantenlo pulsado 1,5 s. `jstest` muestra
  los números. Elige uno que no uses en el juego, porque el juego también lo recibe.

El dron vuelve al suelo en el origen con `reset=1` en el siguiente `/step`. La sesión y
la cámara siguen activas: no se repiten `/profile` ni `/game`.

- Con el gas por encima del 6 % la petición se descarta con un aviso y no queda
  pendiente: baja el gas y repítela.
- Cada pulsación cuenta una vez. Para repetir, suelta el botón y vuelve a mantenerlo.
- Lo pulsado antes de empezar a volar no cuenta.

## GameSir T4 Kaleid en Modo 2

El acceso **FPVI · GameSir (Modo 2)** y `reiniciar-gamesir.sh` usan
`profiles/GameSir-Mode2.json` con
`--right-button 9 --reset-button 10 --wait-low --gate-world --hot-plug`. Los gatillos no se usan.

| Control | Acción |
|---|---|
| Stick izquierdo, vertical | gas: abajo 0 %, centro 50 %, arriba 100 % |
| Stick izquierdo, horizontal | yaw |
| Stick derecho | roll y pitch |
| L3 (stick izquierdo) 0,6 s, con el gas abajo | endereza el dron |
| R3 (stick derecho) 1,5 s, con el gas abajo | reinicia el dron en el origen |
| La tecla de cámara en el juego | activa o quita la cámara (F7 en PengVIn; F4 o la elegida en Vodka y LARP) |

El stick vuelve solo al centro, que es medio gas. Por eso **la tecla de cámara no basta para volar**: tras
activar la cámara, mantén el stick izquierdo abajo un momento (0,4 s) para armar. Hay que
repetirlo cada vez que se quite y se vuelva a activar la cámara. L3 y R3 también exigen el
stick izquierdo abajo mientras los pulsas.

## Sonido opcional

`fly-gta.sh` lanza `audio/sound.sh` junto al piloto si el perfil contiene:

```json
"audio": {"enabled": true, "volume": 0.5, "motors": 0.8, "wind": 0.4}
```

Por defecto no hay sonido: `enabled` debe ser exactamente `true` y los tres valores,
números de 0 a 1. Si alguno falta o no es válido, o no existe `audio/sound.sh`, avisa y
vuela sin sonido. Si el sonido falla, el vuelo continúa.

Al terminar el piloto se cierran el sonido y el puente que haya arrancado el propio
script. Un puente que ya estuviera en marcha no se toca. `fpvi_pilot.py` por sí solo no
lanza sonido.

## Zona muerta

Cada canal del perfil admite `deadband`, una fracción de 0 a 0,25 del medio recorrido
(0 si falta). Es la «Zona muerta» de **Emisora**, donde se indica en porcentaje:

```json
{"axis": 3, "min": -1, "max": 1, "invert": false, "deadband": 0.05}
```

Usa la fórmula de `radio/radio.js`: dentro de la zona la salida es 0 y fuera se
reescala, sin salto y conservando el recorrido completo. En el gas actúa alrededor del
50 %, no abajo; lo normal es dejarlo a 0.

## Qué hace

1. Valida el perfil y lee el mando durante 0,5 s. Con el gas por encima del 6 % sale
   sin contactar con el servidor.
2. Si el perfil tiene `craft`, `POST /craft` con `massG cells capacityMah kv diameterIn
   pitchIn blades` (lo que falte: 315 4 1300 2500 5.1 4.6 3), más un `1` final si
   `craft.emulate` es `true`. Sin `craft` no se envía y el puente conserva el último.
   Después, `POST /profile` con 19 campos: PID, rates y doble rotación; con `tuned: true`
   añade `Dmin FF` por eje. Reinicia el dron.
3. `POST /game` con `1 inclinación fov`, tomados de `camera` (10 y 110 si faltan).
4. `POST /step` a 100 Hz con 4 pasos de 400 Hz por ciclo. El primero reinicia en el
   suelo y vuelve a comprobar el gas. Un acumulador sobre el reloj monotónico recupera
   los ciclos perdidos, hasta 40 pasos por petición; lo que pase de 100 ms se descarta.
5. Al salir, `POST /game` con `0`.

Con `--hot-plug` (el lanzador lo pasa siempre, y pide `--gate-world`) el mando se puede
desenchufar y volver a enchufar, o cambiar por otro: mientras falta, el dron está desarmado y
cae, y el juego y la cámara siguen. Busca cada 0,5 s; el mismo mando, o uno recién enchufado,
entra al momento, y uno que ya estaba puesto, a los 3 s. Para volver a armar hay que bajar el
gas, o quitar y poner el interruptor de armar.

Sin `--hot-plug`, si se desconecta el mando, o si el servidor da un error o tarda más de 1,5 s, deja de
enviar pasos y sale. La simulación queda congelada, porque solo avanza con `/step`. No
se reconecta solo: vuelve a lanzarlo con el gas abajo. Con `--gate-world` sí se recupera:
ver «Enlace perdido» en `MODE2.md`.

Solo puede haber un piloto por sesión (`$XDG_RUNTIME_DIR/fpvi-pilot.lock`): el segundo sale
con 1 sin contactar con el puente, para no apagarle el juego al primero al terminar.

## Orden de los ejes

El perfil guarda la numeración del navegador. Al arrancar se muestra la que se usará.

- **Emisoras** (QX7 y similares): se usa la misma numeración.
- **Mandos con `STANDARD GAMEPAD` en el id** (Chromium): el navegador reordena los
  ejes. Se convierten solos si el mando declara X, Y, RX y RY; si no, pide `--axes`.
- **Firefox**: también puede reordenar algunos mandos, pero su id no lo indica.
  Compruébalo y usa `--axes` si no coincide.

`jstest /dev/input/js0` (paquete `joyutils` o `linuxconsole`) muestra los ejes desde 0.

## Límites

- Requiere que el puente tenga `POST /game`. Si responde 404, actualízalo y recompílalo.
- `/dev/input/jsN` solo informa de cambios: se detecta la desconexión USB, pero no una
  emisora que siga conectada sin responder.
- Con `kill -9` no se envía el cierre. Hazlo a mano:
  `curl -d 0 http://127.0.0.1:8765/game`
- Se suponen pasos de 2,5 ms, como en la UI. Con datos de 2 ms (`frame_physics` =
  `High`) el vuelo iría al 80 % de la velocidad.
- Si no hay permiso para abrir el joystick, revisa las reglas udev o el grupo `input`.

## Pruebas

```sh
python3 -B pilot/test_fpvi_pilot.py
```

El mando es una tubería y el servidor, uno falso en un puerto libre: no abren
dispositivos reales ni usan el puerto 8765. No sustituyen una prueba con la emisora.

## Modo de vuelo

`flightMode` en el perfil: 0 Rate (o ausente), 1 Angle, 2 Horizon, 3 3D. En 3D el gas en reposo es
el **centro** (±5 %): se arma, reinicia y endereza con el gas centrado, y desarmado se envía 0,5. Si
el puente no admite el modo, el piloto no vuela. Contrato en `qa/modos.md`; componentes con ids, en
`qa/catalog.md`.
