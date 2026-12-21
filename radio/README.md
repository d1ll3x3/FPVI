# radio.js

Entrada de emisoras USB (FrSky QX7) y mandos para la interfaz web FPVI, sobre la Gamepad API. Script clásico, sin dependencias y sin UI.

```html
<script src="radio.js"></script>
```

## API (`window.Radio`)

| Método | Devuelve |
|---|---|
| `list()` | `[{index, id, axes, buttons}]` de los dispositivos conectados; `axes` y `buttons` son cantidades |
| `read(index)` | `{axes: number[], buttons: number[]}`, o `null` si no existe |
| `normalize(value, min, center, max, invert, deadband)` | número entre -1 y 1 |
| `csv(rows)` | texto CSV |

- `index` es el que da `list()`, no la posición en el array.
- Los ejes van crudos (normalmente -1..1); los botones, de 0 a 1.
- Si la API no existe o está bloqueada, `list()` devuelve `[]` y `read()` devuelve `null`.

### normalize

- `min`, `center` y `max` son la calibración en unidades crudas, con `min <= center <= max`. Cada lado se escala por separado.
- `invert` cambia el signo.
- `deadband` es una fracción (0 a 1) del recorrido a cada lado del centro. Fuera de ella la salida se reescala desde 0, sin saltos.
- Devuelve 0 si algún número no es finito, si la calibración está desordenada o si el lado usado tiene recorrido cero.

Para el acelerador, usar `center = (min + max) / 2` y `deadband = 0`.

### csv

Cada fila es `[time, roll, pitch, yaw, throttle]`: tiempo en segundos (>= 0) y canales de 1000 a 2000.

- Salida con cabecera `time,roll,pitch,yaw,throttle`, separador `,`, decimal `.`, saltos `\n`.
- `time` se redondea a 6 decimales y los canales a 3.
- Lanza `TypeError` (forma incorrecta) o `RangeError` (valor fuera de rango). No recorta ni corrige.
- No comprueba que el tiempo sea creciente.
- Devuelve texto; guardar o descargar el archivo es cosa de quien lo llama.

## Hotplug

`list()` y `read()` consultan el navegador en cada llamada, así que conectar o desconectar se refleja sin reiniciar nada. Para reaccionar al momento, escuchar `gamepadconnected` y `gamepaddisconnected` en `window`.

## Ejemplo de captura

```js
const device = Radio.list()[0];
const rows = [];
const start = performance.now();
// Ejemplo de mapeo: comprobar qué eje es cada canal en tu equipo.
const map = { roll: 0, pitch: 1, throttle: 2, yaw: 3 };

function sample() {
  const state = device && Radio.read(device.index);
  if (!state) return; // desconectado: fin de la captura
  const channel = (name) =>
    1500 + 500 * Radio.normalize(state.axes[map[name]], -1, 0, 1, false, 0);
  rows.push([(performance.now() - start) / 1000,
    channel('roll'), channel('pitch'), channel('yaw'), channel('throttle')]);
  requestAnimationFrame(sample);
}
requestAnimationFrame(sample);

// Al terminar: const text = Radio.csv(rows);
```

## Uso con la QX7 y mandos

- Conectar la QX7 encendida por USB y elegir el modo joystick si la emisora lo pregunta.
- El navegador no muestra el dispositivo hasta que hay actividad: pulsar un botón o mover un control.
- El orden de los ejes y botones depende del firmware, sistema operativo y navegador. Hace falta mapeo y calibración en la interfaz.
- La Gamepad API requiere un contexto seguro (HTTPS o `localhost`) en los navegadores actuales.

## Tests

```sh
node --test
```

Usan un `navigator.getGamepads` simulado; no sustituyen la prueba con el hardware real en un navegador.
