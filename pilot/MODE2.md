# Modo 2 con el GameSir T4 Kaleid

`profiles/GameSir-Mode2.json` tiene los mismos PID, rates y cámara que `GameSir-LT.json`,
pero el gas va en el stick izquierdo. Los gatillos no se usan.

| Canal | Palanca | Eje de js0 | Invertido |
|---|---|---|---|
| roll | derecha, horizontal | 3 (`ABS_RX`) | no |
| pitch | derecha, vertical | 4 (`ABS_RY`) | sí: arriba, morro abajo |
| yaw | izquierda, horizontal | 0 (`ABS_X`) | no, zona muerta de 0,06 |
| gas | izquierda, vertical | 1 (`ABS_Y`) | sí: abajo 0 %, centro 50 %, arriba 100 % |

**El stick vuelve al centro: si lo sueltas, el gas queda al 50 %.** Para armar hay que
mantenerlo abajo.

## Uso con PengVIn

Con el puente en marcha:

```sh
python3 -B pilot/fpvi_pilot.py --profile profiles/GameSir-Mode2.json \
  --gate-world --right-button 9 --reset-button 10
```

1. Arranca el piloto. No hace falta bajar el gas: publica la pose desarmado.
2. Pulsa la tecla de cámara en la ventana del juego (F7 en PengVIn; en Vodka y LARP, la elegida
   en el menú, F4 de fábrica).
3. Cuando salga «Juego conectado», mantén el gas abajo 0,4 s. Verás «Armado.».

## Opciones

Sin ellas, el piloto funciona como describe `README.md`.

| Opción | Efecto |
|---|---|
| `--gate-world` | Solo vuela con entorno del juego y tras 0,4 s de gas abajo |
| `--wait-low` | Al arrancar espera 0,4 s de gas abajo, sin límite de tiempo, en vez de salir |
| `--hot-plug` | Si falta el mando lo espera, y sigue con ese mismo o con otro que se enchufe |
| `--right-button N` | Endereza el dron al mantener el botón 0,6 s |
| `--camera-key TECLA` | Tecla que sale en el aviso de espera al juego (F7 de fábrica) |

### `--gate-world`

- Desarmado envía a 100 Hz `/step` con 0 ticks, gas 0 y palancas a 0: la pose se publica
  y la simulación no avanza.
- El gas abajo solo cuenta desde que `/step` responde `"world":true`. Con el stick en el
  centro no arma nunca.
- Si `world` deja de ser `true` (se apaga la cámara, caída del mapa), se desarma en el paso
  siguiente. Al volver hay que mantener otra vez el gas abajo.
- Al desarmar, el dron queda congelado con su posición y su velocidad, y las retoma al
  armar. Para empezar de cero, reinicia con R3; también funciona desarmado.
- Reiniciar descarta los contactos del juego: se desarma un momento y vuelve a armar solo
  si mantienes el gas abajo.
- Incluye la espera de `--wait-low`, que aquí no añade nada: la pose sale desde el principio.

**Necesita un puente que incluya `world` en la respuesta de `/step`** (no basta con
`/status`). Si falta o no es un booleano, avisa una vez y no arma.

#### Enlace perdido

Cualquier cliente puede enviar `/game 0`, y `/step` sigue respondiendo como si nada: el piloto
quedaba desarmado para siempre con `/status` en `"game":false`. Ahora, mientras no hay entorno,
consulta `/status` una vez por segundo (nunca volando). Si el juego está apagado o el puente
no responde:

1. Deja de enviar `/step`, para no mezclarse con la práctica de la UI.
2. Espera a que tiempo y secuencia lleven 1,5 s quietos: nadie usa la simulación.
3. Repite `/craft`, `/profile`, `/osd` y `/game`. El dron vuelve al origen, desarmado: hay que
   mantener otra vez el gas abajo.

Si el puente no vuelve en 15 s, sale con 1. Si se detiene el piloto con el juego apagado por
otro, no envía `/game 0`.

### `--right-button 9` (L3)

- Envía `2` una sola vez como último campo del siguiente `/step`.
- Con el gas por encima del 6 %, o desarmado, se descarta con un aviso y no queda pendiente.
- Es independiente de `--reset-button 10` (R3, 1,5 s) y no puede ser el mismo botón. Si
  coinciden en el mismo paso, gana el reinicio.
- Si la respuesta trae `"righted"`, se muestra si lo ha enderezado; si no, se avisa de que
  no hay confirmación. Un puente que no admite el `2` responde 400: se avisa y se sigue volando.
- Si se rechaza, el aviso añade inclinación, velocidad, `world` y, si el puente los incluye,
  `contacts`. Salen de esa misma respuesta (el estado tras avanzar sus pasos), sin más
  peticiones ni reintentos. El puente incluye `contacts` al solicitar L3 si hay datos del mundo.

## OSD

Si el perfil tiene `camera.positions`, al arrancar se envía `POST /osd` con 12 enteros:
`hud cross` y cinco pares X Y en porcentaje (3 a 97), en el orden velocidad, altitud,
voltaje, gas y tiempo. Si falla o las posiciones no son válidas, se avisa y se vuela igual.
`GameSir-Mode2.json` no las incluye, así que no cambia el OSD del puente.

## Pruebas

```sh
python3 -B pilot/test_fpvi_pilot.py
```

Todo es simulado: no usan el mando, el puente ni el juego.
