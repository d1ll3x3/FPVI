# launcher — iniciar y detener desde el puente

```sh
python3 -B launcher/control.py stop|start|launch
```

Lo ejecuta el puente (`POST /launcher/...`) con esa única palabra. No acepta nada más: rutas,
opciones y órdenes son fijas y no pasan por ningún intérprete.

| Acción | Efecto |
|---|---|
| `stop` | SIGTERM solo a `pilot/fpvi_pilot.py` de este directorio y espera hasta 8 s. Nunca SIGKILL. No cierra el juego ni el puente |
| `start` | inicia `fly-gta.sh` en segundo plano y espera a que el piloto se conecte. Si ya hay uno, lo reinicia con el perfil nuevo (ver abajo) |
| `launch` | `start` y después `open-pengvin.sh`, salvo que el juego ya esté abierto |

| Código | Significado |
|---|---|
| 0 | hecho, o ya estaba así |
| 1 | error del sistema |
| 2 | argumento no válido |
| 3 | el piloto no se ha detenido a tiempo; no se inicia otro |
| 4 | el piloto no ha arrancado: puente, mando o perfil. Si lo rechaza la validación, el anterior sigue |
| 5 | el juego no se ha abierto; el piloto sigue en marcha |
| 6 | hay otra orden en curso |
| 7 | `launch`: la build elegida no está en la lista o ya no es compatible. No se toca nada |

Una línea por paso en stdout; los errores, en stderr. **Quien lo llame no debe bloquearse
esperándolo**: el piloto necesita que el puente responda para arrancar y para cerrar.

## Reinicio con un piloto en marcha

`start` y `launch` comprueban primero puente, perfil y mando. Solo si todo sirve detienen el
piloto anterior, esperan a que salga e inician el nuevo; el juego no se toca. El dron vuelve al
origen y hay que armar otra vez. Con un piloto en marcha, un perfil exportado no válido es un
error (4), no se cambia por el de serie. Si el nuevo falla después de parar el anterior, no
queda ninguno.

## Qué perfil se usa

1. `build/launcher-profile.json`, que guarda el puente, si es un archivo normal, propio, de
   64 KiB como mucho y con PID, rates, cámara, OSD y `craft` válidos. Si algo falla, se descarta
   entero y, si no hay piloto en marcha, se usa `profiles/GameSir-Mode2.json`.
2. Ejes: los del perfil cuyo nombre coincida con un mando conectado. Si ninguno sirve pero está
   el GameSir, se usan los ejes de serie y **se conserva lo demás** (PID, rates, cámara,
   componentes, sonido). Sin ningún mando compatible, código 4.
3. L3 y R3 (botones 9 y 10) solo se activan con el GameSir.

El resultado se guarda en `build/launcher-active.json`; el exportado no se modifica. Los
registros son `build/launcher-pilot.log` y `build/launcher-game.log`, del último inicio. La lista
de builds guarda además `build/launcher-builds-cache.json`. No se crea ni se borra nada más en
`build/`.

## Qué PengVIn se abre

```sh
python3 -B launcher/builds.py
```

```json
{"version":1,"builds":[{"id":"e9edf758228ac070","family":"PengVIn","label":"PengVIn · larp-perf",
 "path":"/…/pengvin","compatible":true,"reason":"ok","default":true}]}
```

- `id`: opaco. Sale de la ruta de instalación, así que elegir la de la GUI vale también tras
  actualizarse.
- `default`: la que abre `pengvin-play.sh` por sí solo (o `PENGVIN_EXE`, si está definida).
- `reason`: `ok`, `no_mod_support`, `not_a_binary`, `not_executable`, `unsafe_permissions`
  (otros usuarios pueden modificarla), `unreadable` o `launcher_missing` (falta
  `pengvin-play.sh`). Solo con `ok` es `compatible`.
- `family`: `PengVIn`, `Vodka` o `LARP`. Las dos últimas se listan con su propia comprobación:
  - Vodka y LARP (misma comprobación): `host_missing` (no están compilados `fpvi_host.asi` y
    `fpvi_vodka.asi`; ver `integrations/larp/`) o `launcher_missing` (falta el `play.sh`
    ejecutable de larp-perf, o `FPVI_LARP_PLAY`). Si no, `ok`: `control.py` las abre con
    `open-windows.sh`, con la tecla `cameraKey` del perfil (F1 a F4, F11 o F12; F4 de fábrica,
    porque Vodka usa F5 a F10). Cualquier otra tecla da el código 8. Vodka 0.9.0-rc.4 ya se ha
    probado así con el juego real; las demás builds de LARP, no.
  - Una familia nueva se añade en `FAMILIAS`, en `builds.py`.

PengVIn se busca en la carpeta local de `larp-perf` (`FPVI_LARP_PERF` o las rutas añadidas en el Dashboard; compiladas e instaladas por la GUI), `~/.local`, `~/.cargo/bin`,
`~/PengVIn*/target/release`, `/usr/bin`, `/usr/local/bin`, `/opt/pengvin` y los accesos directos.
Vodka
y LARP, en `larp-perf`, los discos de juegos, la carpeta personal, Descargas y los *runners* de
XSEmu. Los intermedios de cargo no se listan. **No ejecuta ningún binario**: mira que sea ELF x86-64 y que
contenga el cargador de mods. Eso no demuestra que la ABI sea la del mod; si no lo es, PengVIn
rechaza el mod al cargarlo.

`launch` lee `buildId` del perfil exportado. Si falta, es `null`, vacío o `"auto"`, decide
`pengvin-play.sh`. Si no, repite la búsqueda y la comprobación y pasa `PENGVIN_EXE` (y
`PENGVIN_HOME` en las de la GUI) a `open-pengvin.sh`. Una ruta o un id desconocido dan 7. Con el
juego ya abierto no se cambia de build. `start` lo ignora.

## Preguntas de la página de inicio

```sh
echo '{"ask":"folders"}' | python3 -B launcher/control.py ask
```

Lee un JSON por stdin y contesta con otro por stdout; no inicia ni detiene nada. El puente lo lanza
con `POST /launcher/ask`, que contesta `{"busy":true,"job":N}`; el resultado se recoge con
`GET /launcher/ask` (`{"busy":false,"job":N,"answer":{…}}`). Solo una pregunta a la vez (409 si hay
otra) y `{"ask":"cancel"}` la corta, con su ventana si la hay.

| Pregunta | Respuesta |
|---|---|
| `folders`, `path` | carpetas que hay en `path` (o en la personal): solo nombres, con la familia si dentro hay un programa conocido. `folders.py` |
| `choose`, `path`, `lang` | abre la ventana de carpetas del escritorio (zenity, kdialog o la de Windows) y da la elegida, `cancelled` o `no_dialog`. `folders.py` |
| `views`, `build`, `set` | lee o cambia `craft_in_view` y `outside_view` de esa build. `views.py` |

`views` no escribe nada con un juego abierto (`running`) ni con otra orden en curso (`busy`). En
PengVIn cambia solo esas líneas de `<mods>/.pengvin/config/fpvi-camera.toml`. En Vodka y LARP lo
elegido queda en `build/launcher-views.json`, porque `open-windows.sh` copia `fpvi_vodka.ini` de nuevo
en cada inicio; `control.py` lo pone en esa copia.

## Pruebas

```sh
python3 -B launcher/test_control.py
python3 -B launcher/test_builds.py
python3 -B launcher/test_ask.py
```

Usan una copia temporal con piloto, juego, mando y puente falsos.
